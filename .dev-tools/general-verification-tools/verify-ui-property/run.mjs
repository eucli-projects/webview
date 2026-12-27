#!/usr/bin/env node
// verify-ui-property：界面级随机属性探索原子（零外部依赖原生 CDP + 仓内自隔离会话）。
//
// 在临时隔离会话内编译（或复用）最新 Go 侧车并拉起 dev-web-harness，以确定性 Mulberry32 伪随机序列
// 驱动无头 Chromium/Edge 连续执行加权随机交互，逐步校验硬不变量；失败时留证最小复现种子、
// 完整动作轨迹与故障截图。全程不读取 Date.now() 或 Math.random() 生成动作。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  KEY_MAP,
  addInitScript,
  attachPageTarget,
  captureScreenshot,
  collectDiagnostics,
  createSession,
  evaluate,
  fillSelector,
  launchHeadlessBrowser,
  navigate,
  pressKey,
  reload,
  reserveLoopbackPort,
  resolveBrowserExecutable,
  setViewport,
  waitForCondition,
  waitForPageTarget,
} from '../../common/node-cdp/index.mjs'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
// 从 .dev-tools/general-verification-tools/verify-ui-property/ 上溯 3 级即仓库根。
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const HARNESS_SCRIPT = path.join(REPO_ROOT, 'scripts', 'dev-web-harness.mjs')
const IS_WINDOWS = process.platform === 'win32'

const SIDECAR_EXE_NAME = IS_WINDOWS ? 'webview-backend.exe' : 'webview-backend'
const REPRODUCE_COMMAND = 'node .dev-tools/general-verification-tools/verify-ui-property/run.mjs'
const DEFAULT_SEED = 20261210
const DEFAULT_STEPS = 24
const MIN_STEPS = 1
const MAX_STEPS = 500
const REPORT_NAME = 'verify-ui-property.report.json'
const FINAL_SCREENSHOT_NAME = 'ui-property-final.png'
const FAILURE_SCREENSHOT_NAME = 'ui-property-failure.png'
const MIN_SCREENSHOT_BYTES = 1024
const DEV_ENDPOINT_TIMEOUT_MS = 60000
const DEV_ENDPOINT_REQUEST_TIMEOUT_MS = 5000
const SEARCH_INPUT_SELECTOR = 'input[placeholder="按名称或网址搜索"]'

function log(message) {
  process.stdout.write(`[verify-ui-property] ${message}\n`)
}

function errorText(error) {
  return String(error?.message || error || '未知错误')
}

function parseSeed(raw) {
  const text = String(raw ?? '').trim()
  if (!/^-?\d+$/.test(text)) throw new Error(`--seed 必须是安全整数：${raw ?? '(空)'}`)
  const value = Number(text)
  if (!Number.isSafeInteger(value)) throw new Error(`--seed 必须是安全整数：${raw}`)
  return value
}

function parseSteps(raw) {
  const text = String(raw ?? '').trim()
  if (!/^\d+$/.test(text)) throw new Error(`--steps 必须是 ${MIN_STEPS}..${MAX_STEPS} 的整数：${raw ?? '(空)'}`)
  const value = Number(text)
  if (!Number.isInteger(value) || value < MIN_STEPS || value > MAX_STEPS) {
    throw new Error(`--steps 必须是 ${MIN_STEPS}..${MAX_STEPS} 的整数：${raw}`)
  }
  return value
}

function usageText() {
  return [
    '用法：node .dev-tools/general-verification-tools/verify-ui-property/run.mjs [选项]',
    '',
    '选项：',
    `  --seed <safeInt>      伪随机种子（默认 ${DEFAULT_SEED}）`,
    `  --steps <${MIN_STEPS}..${MAX_STEPS}>    随机交互步数（默认 ${DEFAULT_STEPS}）`,
    `  --backend-exe <path>  复用已编译的 Go 侧车（缺省在临时隔离会话内现场编译）`,
    '  -h, --help            显示本帮助',
  ].join('\n')
}

export function parseArgs(argv = []) {
  const options = { seed: DEFAULT_SEED, steps: DEFAULT_STEPS, backendExe: '', help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '-h' || arg === '--help') {
      options.help = true
      continue
    }
    if (arg === '--seed') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error('--seed 缺少取值')
      options.seed = parseSeed(value)
      index += 1
      continue
    }
    if (arg === '--steps') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error('--steps 缺少取值')
      options.steps = parseSteps(value)
      index += 1
      continue
    }
    if (arg === '--backend-exe') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) throw new Error('--backend-exe 缺少取值')
      options.backendExe = value
      index += 1
      continue
    }
    throw new Error(`未知参数：${arg}\n${usageText()}`)
  }
  return options
}

function buildBackend(tempDir) {
  const executable = path.join(tempDir, SIDECAR_EXE_NAME)
  log(`编译 Go 侧车：go -C backend-go build -o ${executable} .`)
  const result = spawnSync('go', ['-C', 'backend-go', 'build', '-o', executable, '.'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.error) throw new Error(`Go 侧车编译无法执行：${errorText(result.error)}`)
  if (result.status !== 0) throw new Error(`Go 侧车编译失败（退出码 ${result.status ?? 'null'}）`)
  if (!fs.existsSync(executable)) throw new Error(`Go 侧车编译未产出文件：${executable}`)
  return executable
}

async function waitForDevEndpoint(webPort, harnessProc) {
  const endpointUrl = `http://127.0.0.1:${webPort}/__webview_dev_endpoint`
  return waitForCondition(
    'dev-web 开发端点',
    async () => {
      if (harnessProc.exited()) {
        throw new Error(`dev-web-harness 提前退出：\n${harnessProc.stderr() || harnessProc.stdout()}`)
      }
      let response
      try {
        response = await fetch(endpointUrl, { signal: AbortSignal.timeout(DEV_ENDPOINT_REQUEST_TIMEOUT_MS) })
      } catch {
        return null
      }
      if (response.status !== 200) return null
      const payload = await response.json()
      const url = String(payload?.url || '')
      if (!url.startsWith('ws://127.0.0.1:')) throw new Error(`开发端点 url 不合法：${url || '(空)'}`)
      if (!String(payload?.token || '')) throw new Error('开发端点 token 为空')
      return payload
    },
    { timeoutMs: DEV_ENDPOINT_TIMEOUT_MS, intervalMs: 250 },
  )
}

// 确定性伪随机：Mulberry32，全程不使用时钟或 Math.random()。
export function mulberry32(seedValue) {
  let state = seedValue >>> 0
  return function nextRandom() {
    state = (state + 0x6D2B79F5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const INIT_ERROR_CAPTURE_SCRIPT = `
window.__verifyUiPropertyErrors = []
window.addEventListener('error', (event) => {
  window.__verifyUiPropertyErrors.push('error: ' + String(event.message || event.error))
})
window.addEventListener('unhandledrejection', (event) => {
  window.__verifyUiPropertyErrors.push('unhandledrejection: ' + String(event.reason))
})
`

const ACTION_SPACE = [
  { name: 'fill_search', weight: 3 },
  { name: 'clear_search', weight: 2 },
  { name: 'open_and_close_group_dialog', weight: 2 },
  { name: 'open_and_close_settings_dialog', weight: 2 },
  { name: 'resize_viewport', weight: 2 },
  { name: 'press_navigation_key', weight: 2 },
  { name: 'reload_page', weight: 1 },
]
const TOTAL_WEIGHT = ACTION_SPACE.reduce((sum, action) => sum + action.weight, 0)

function pickAction(random) {
  let ticket = random() * TOTAL_WEIGHT
  for (const action of ACTION_SPACE) {
    ticket -= action.weight
    if (ticket < 0) return action.name
  }
  return ACTION_SPACE[ACTION_SPACE.length - 1].name
}

async function waitForReady(connection) {
  return waitForCondition(
    '收藏主界面就绪',
    async () => {
      const ready = await evaluate(
        connection,
        `(() => {
          const text = document.body ? (document.body.innerText || '') : ''
          const search = document.querySelector(${JSON.stringify(SEARCH_INPUT_SELECTOR)})
          const combobox = document.querySelector('[role="combobox"]')
          const add = Array.from(document.querySelectorAll('button')).find(button => (button.textContent || '').trim() === '新增')
          return Boolean(document.querySelector('main') && search && combobox && add && !add.disabled)
            && !text.includes('收藏数据不可用')
            && !text.includes('数据文件需要处理')
            && !text.includes('正在加载收藏数据')
        })()`,
      )
      return ready === true
    },
    { timeoutMs: 30000, intervalMs: 200 },
  )
}

async function waitForDialog(connection, visible) {
  return waitForCondition(
    visible ? '对话框打开' : '对话框关闭',
    async () => {
      const open = await evaluate(
        connection,
        `(() => {
          const el = document.querySelector('[role="dialog"]')
          return Boolean(el && el.offsetParent !== null)
        })()`,
      )
      return open === visible
    },
    { timeoutMs: 15000, intervalMs: 100 },
  )
}

async function clickButtonInScope(connection, scopeSelector, matcherSource, label) {
  const clicked = await evaluate(
    connection,
    `(() => {
      const root = ${scopeSelector ? `document.querySelector(${JSON.stringify(scopeSelector)})` : 'document'}
      if (!root) return false
      const matcher = ${matcherSource}
      const btn = Array.from(root.querySelectorAll('button')).find(b => b.offsetParent !== null && !b.disabled && matcher((b.textContent || '').trim()))
      if (!btn) return false
      btn.click()
      return true
    })()`,
  )
  if (clicked !== true) throw new Error(`未找到可点击按钮：${label}`)
}

async function pressCtrlKey(connection, keyName) {
  const spec = KEY_MAP[keyName] ?? { key: keyName, code: keyName, windowsVirtualKeyCode: 0 }
  await connection.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    modifiers: 2,
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
    nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
  })
  await connection.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers: 2,
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
    nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
  })
}

async function collectInvariantProblems(connection, diagnostics) {
  const windowErrors = await evaluate(
    connection,
    'Array.isArray(window.__verifyUiPropertyErrors) ? window.__verifyUiPropertyErrors : []',
  )
  const dom = await evaluate(
    connection,
    `(() => {
      const text = document.body ? (document.body.innerText || '') : ''
      const search = document.querySelector(${JSON.stringify(SEARCH_INPUT_SELECTOR)})
      const combobox = document.querySelector('[role="combobox"]')
      const add = Array.from(document.querySelectorAll('button')).find(button => (button.textContent || '').trim() === '新增')
      const failureHints = ['收藏数据不可用', '数据文件需要处理', '正在加载收藏数据']
      return {
        hasMain: Boolean(document.querySelector('main')),
        hasTopbar: Boolean(add),
        addEnabled: Boolean(add) && !add.disabled,
        hasSearch: Boolean(search),
        hasGroupSelect: Boolean(combobox),
        failureHint: failureHints.find(hint => text.includes(hint)) || '',
        bodyTextLength: text.length,
      }
    })()`,
  )
  const problems = []
  if (diagnostics.pageErrors.length > 0) {
    problems.push(`页面未捕获异常 ${diagnostics.pageErrors.length} 条：${diagnostics.pageErrors.slice(0, 3).map((e) => e.text).join(' | ')}`)
  }
  if (diagnostics.consoleErrors.length > 0) {
    problems.push(`console error ${diagnostics.consoleErrors.length} 条：${diagnostics.consoleErrors.slice(0, 3).join(' | ')}`)
  }
  if (Array.isArray(windowErrors) && windowErrors.length > 0) {
    problems.push(`window 异常 ${windowErrors.length} 条：${windowErrors.slice(0, 3).join(' | ')}`)
  }
  if (!dom?.hasMain) problems.push('页面主容器缺失')
  if (!dom?.hasTopbar || !dom?.addEnabled) problems.push('MainTopbar 未健康挂载：新增入口缺失或不可用')
  if (!dom?.hasSearch) problems.push('搜索框缺失')
  if (!dom?.hasGroupSelect) problems.push('分组选择器缺失')
  if (dom?.failureHint) problems.push(`页面出现加载失败提示：${dom.failureHint}`)
  if (!dom?.bodyTextLength) problems.push('页面正文为空：疑似白屏')
  return problems
}

async function runVerification(options) {
  const session = createSession('webview-ui-property', { repoRoot: REPO_ROOT })
  let browser = null
  let connection = null
  let diagnostics = null
  let keepOnFailure = false

  const finalScreenshotPath = path.join(session.evidenceDir, FINAL_SCREENSHOT_NAME)
  const failureScreenshotPath = path.join(session.evidenceDir, FAILURE_SCREENSHOT_NAME)
  const trace = []
  let webPort = null
  let failedStep = null
  let failure = null

  const random = mulberry32(options.seed)
  const nextInt = (max) => Math.floor(random() * max)

  try {
    const backendExe = options.backendExe ? path.resolve(options.backendExe) : buildBackend(session.tempDir)
    if (!fs.existsSync(backendExe)) throw new Error(`Go 侧车可执行文件不存在：${backendExe}`)

    webPort = session.trackPort(await reserveLoopbackPort())
    const viteCacheDir = path.join(session.tempDir, 'vite-cache')
    const harnessProc = session.spawn(
      'dev-web-harness',
      process.execPath,
      [
        HARNESS_SCRIPT,
        '--web-port',
        String(webPort),
        '--data-dir',
        session.dataDir,
        '--temp-dir',
        session.tempDir,
        '--backend-exe',
        backendExe,
        '--vite-cache-dir',
        viteCacheDir,
      ],
      {
        cwd: REPO_ROOT,
        env: session.isolatedEnv(),
      },
    )

    const endpoint = await waitForDevEndpoint(webPort, harnessProc)
    const backendPort = Number(new URL(endpoint.url).port)
    if (Number.isInteger(backendPort) && backendPort > 0) session.trackPort(backendPort)
    log(`开发端点校验通过：${endpoint.url}`)

    const browserExe = resolveBrowserExecutable()
    browser = await launchHeadlessBrowser({
      executablePath: browserExe,
      profileDir: path.join(session.tempDir, 'headless-browser-profile'),
    })
    const targets = await waitForPageTarget(browser.port)
    connection = await attachPageTarget(targets[0])
    diagnostics = collectDiagnostics(connection)
    await addInitScript(connection, INIT_ERROR_CAPTURE_SCRIPT)
    await setViewport(connection, 1280, 800)

    await navigate(connection, `http://127.0.0.1:${webPort}/`)
    await waitForReady(connection)

    const handlers = {
      async fill_search() {
        const words = ['example', '示例', 'https', 'zzz', '收藏', 'a']
        const word = words[nextInt(words.length)]
        await fillSelector(connection, SEARCH_INPUT_SELECTOR, word)
        await waitForCondition(
          '搜索框填入生效',
          async () => {
            const current = await evaluate(
              connection,
              `document.querySelector(${JSON.stringify(SEARCH_INPUT_SELECTOR)})?.value ?? null`,
            )
            return current === word
          },
          { timeoutMs: 10000, intervalMs: 100 },
        )
        return { word }
      },
      async clear_search() {
        await fillSelector(connection, SEARCH_INPUT_SELECTOR, '')
        await waitForCondition(
          '搜索框清空生效',
          async () => {
            const current = await evaluate(
              connection,
              `document.querySelector(${JSON.stringify(SEARCH_INPUT_SELECTOR)})?.value ?? null`,
            )
            return current === ''
          },
          { timeoutMs: 10000, intervalMs: 100 },
        )
        return { cleared: true }
      },
      async open_and_close_group_dialog() {
        await clickButtonInScope(connection, null, '(t) => /新分组|编辑分组/.test(t)', '新分组/编辑分组')
        await waitForDialog(connection, true)
        await pressKey(connection, 'Escape')
        await waitForDialog(connection, false)
        return { openedAndClosed: true }
      },
      async open_and_close_settings_dialog() {
        await clickButtonInScope(connection, null, '(t) => t === "设置"', '设置')
        await waitForDialog(connection, true)
        await clickButtonInScope(connection, '[role="dialog"]', '(t) => t === "完成"', '完成')
        await waitForDialog(connection, false)
        return { openedAndClosed: true }
      },
      async resize_viewport() {
        const width = 960 + nextInt(481)
        const height = 640 + nextInt(361)
        await setViewport(connection, width, height)
        await waitForCondition(
          '视口调整后主容器健康',
          async () => {
            const ok = await evaluate(
              connection,
              `Boolean(document.querySelector('main')) && ((document.body?.innerText || '').length > 0)`,
            )
            return ok === true
          },
          { timeoutMs: 10000, intervalMs: 100 },
        )
        return { width, height }
      },
      async press_navigation_key() {
        await evaluate(
          connection,
          `(() => { const active = document.activeElement; if (active && typeof active.blur === 'function') active.blur() })()`,
        )
        const arrow = nextInt(2) === 0 ? 'ArrowUp' : 'ArrowDown'
        await pressCtrlKey(connection, arrow)
        await waitForCondition(
          '快捷键后主容器仍在',
          async () => Boolean(await evaluate(connection, `document.querySelector('main') !== null`)),
          { timeoutMs: 10000, intervalMs: 100 },
        )
        return { key: `Control+${arrow}` }
      },
      async reload_page() {
        await reload(connection)
        await waitForReady(connection)
        return { reloaded: true }
      },
    }

    for (let index = 0; index < options.steps; index += 1) {
      const action = pickAction(random)
      try {
        const detail = await handlers[action]()
        const problems = await collectInvariantProblems(connection, diagnostics)
        if (problems.length > 0) throw new Error(problems.join('；'))
        trace.push({ step: index + 1, action, detail, ok: true })
      } catch (stepError) {
        failedStep = index + 1
        trace.push({ step: index + 1, action, ok: false, error: errorText(stepError) })
        try {
          await captureScreenshot(connection, failureScreenshotPath)
        } catch {
          // 截图失败仍需返回结构化失败信息。
        }
        throw new Error(`第 ${failedStep} 步（${action}）违背硬不变量：${errorText(stepError)}`)
      }
    }

    const screenshotBytes = await captureScreenshot(connection, finalScreenshotPath)
    if (screenshotBytes <= MIN_SCREENSHOT_BYTES) {
      throw new Error(`终态截图缺失或过小（${screenshotBytes} 字节）`)
    }
    log(`证据校验通过：截图 ${screenshotBytes} 字节，轨迹 ${trace.length} 步`)

    diagnostics.dispose()
    diagnostics = null
    connection.close()
    connection = null
    await browser.close()
    browser = null

    await session.stopAll()
    await session.assertTrackedPortsClosed()
    session.assertSentinelClean('verify-ui-property')
    session.assertWorkspaceClean('verify-ui-property')

    const report = {
      ok: true,
      sessionId: session.id,
      driver: 'native-cdp',
      seed: options.seed,
      steps: options.steps,
      failedStep: null,
      trace,
      error: null,
      reproduceCommand: `${REPRODUCE_COMMAND} --seed ${options.seed} --steps ${options.steps}`,
      screenshots: {
        final: FINAL_SCREENSHOT_NAME,
        failure: null,
      },
      evidenceDir: session.evidenceDir,
      webPort,
      timestamp: new Date().toISOString(),
    }
    session.writeEvidenceJson(REPORT_NAME, report)
    log(`PASS：界面级随机属性探索 ${options.steps} 步全部通过（seed=${options.seed}, session=${session.id}）`)
    return 0
  } catch (error) {
    failure = error
    keepOnFailure = true
    const report = {
      ok: false,
      sessionId: session.id,
      driver: 'native-cdp',
      seed: options.seed,
      steps: options.steps,
      failedStep: failedStep ?? trace.length + 1,
      trace,
      error: errorText(failure),
      reproduceCommand: `${REPRODUCE_COMMAND} --seed ${options.seed} --steps ${options.steps}`,
      screenshots: {
        final: null,
        failure: fs.existsSync(failureScreenshotPath) ? FAILURE_SCREENSHOT_NAME : null,
      },
      evidenceDir: session.evidenceDir,
      webPort,
      timestamp: new Date().toISOString(),
    }
    const reportPath = session.writeEvidenceJson(REPORT_NAME, report)
    process.stderr.write(`[verify-ui-property] 失败步骤 ${report.failedStep}：${report.error}\n`)
    process.stderr.write(`[verify-ui-property] 复现命令：${report.reproduceCommand}\n`)
    process.stderr.write(`[verify-ui-property] 留证报告：${reportPath}\n`)
    return 1
  } finally {
    diagnostics?.dispose()
    connection?.close()
    if (browser) await browser.close()
    await session.close({ keepDir: keepOnFailure, verifyPorts: false })
  }
}

async function main(argv) {
  const options = parseArgs(argv)
  if (options.help) {
    process.stdout.write(`${usageText()}\n`)
    return 0
  }
  return runVerification(options)
}

const isDirectRun =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isDirectRun) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      process.stderr.write(`[verify-ui-property] 错误：${errorText(error)}\n`)
      process.exitCode = 1
    })
}
