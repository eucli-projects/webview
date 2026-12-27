#!/usr/bin/env node
// verify-ui-light：轻量快检档界面自动化验收原子（零外部依赖原生 CDP + 仓内自隔离会话）。
//
// 在临时隔离会话内编译（或复用）最新 Go 侧车并拉起 dev-web-harness，用无头 Chromium/Edge
// 经原生 CDP 驱动真实页面，完成侧车 WebSocket 握手、分组与网址收藏创建、刷新后的持久化回环、
// 零控制台/未捕获异常校验与截图留证；结束后硬核验端口关闭、哨兵主目录零越界与源码工作区零污染。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  addInitScript,
  attachPageTarget,
  captureScreenshot,
  collectDiagnostics,
  createSession,
  evaluate,
  launchHeadlessBrowser,
  navigate,
  reload,
  reserveLoopbackPort,
  resolveBrowserExecutable,
  samePath,
  setViewport,
  waitForCondition,
  waitForPageTarget,
} from '../../common/node-cdp/index.mjs'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
// 从 .dev-tools/general-verification-tools/verify-ui-light/ 上溯 3 级即仓库根。
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const HARNESS_SCRIPT = path.join(REPO_ROOT, 'scripts', 'dev-web-harness.mjs')
const IS_WINDOWS = process.platform === 'win32'

const SIDECAR_EXE_NAME = IS_WINDOWS ? 'webview-backend.exe' : 'webview-backend'
const SCREENSHOT_NAME = 'ui-light-verified.png'
const REPORT_NAME = 'verify-ui-light.report.json'
const MIN_SCREENSHOT_BYTES = 1024
const DEV_ENDPOINT_TIMEOUT_MS = 60000
const DEV_ENDPOINT_REQUEST_TIMEOUT_MS = 5000
const BACKEND_HEALTH_TIMEOUT_MS = 15000

const HELP_TEXT = `轻量快检档界面自动化验收（verify-ui-light）

用法：
  node .dev-tools/general-verification-tools/verify-ui-light/run.mjs [选项]

选项：
  --backend-exe <path>  复用指定 ${SIDECAR_EXE_NAME}；缺省在临时隔离会话内现场编译
  -h, --help            显示本帮助
`

function log(message) {
  process.stdout.write(`[verify-ui-light] ${message}\n`)
}

function errorText(error) {
  return String(error?.message || error || '未知错误')
}

export function parseArgs(argv = []) {
  const options = { backendExe: '', help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--backend-exe') {
      const value = argv[index + 1]
      if (!value || value.startsWith('-')) throw new Error('参数 --backend-exe 缺少取值')
      options.backendExe = value
      index += 1
      continue
    }
    if (arg === '-h' || arg === '--help') {
      options.help = true
      continue
    }
    throw new Error(`未知参数：${arg}；使用 --help 查看用法`)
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

async function waitForDevEndpoint(webPort, dataDir, harnessProc) {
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
      const cacheControl = String(response.headers.get('cache-control') || '').toLowerCase()
      if (!cacheControl.includes('no-store')) {
        throw new Error(`开发端点 Cache-Control 不是 no-store：${cacheControl || '(空)'}`)
      }
      const payload = await response.json()
      const url = String(payload?.url || '')
      const token = String(payload?.token || '')
      if (!url.startsWith('ws://127.0.0.1:')) throw new Error(`开发端点 url 不合法：${url || '(空)'}`)
      if (!token) throw new Error('开发端点 token 为空')
      if (!samePath(payload?.dataDir, dataDir)) {
        throw new Error(`开发端点 dataDir 与隔离目录不一致：${payload?.dataDir} != ${dataDir}`)
      }
      return { url, token, dataDir: String(payload.dataDir) }
    },
    { timeoutMs: DEV_ENDPOINT_TIMEOUT_MS, intervalMs: 250 },
  )
}

function requestBackendHealth(url, token) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    target.searchParams.set('token', token)
    const timer = setTimeout(() => {
      try {
        socket.close()
      } catch {
        // 连接已关闭时无需处理。
      }
      reject(new Error(`Go 侧车 reference.health 超时（${BACKEND_HEALTH_TIMEOUT_MS}ms）`))
    }, BACKEND_HEALTH_TIMEOUT_MS)
    const socket = new WebSocket(target)
    let settled = false

    const settle = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        // 连接已关闭时无需处理。
      }
      if (error) reject(error)
      else resolve(value)
    }

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ id: 'verify-ui-light-health', type: 'request', method: 'reference.health', params: {} }))
    })
    socket.addEventListener('message', (event) => {
      let frame = null
      try {
        frame = JSON.parse(String(event.data))
      } catch (error) {
        settle(new Error(`Go 侧车响应不是合法 JSON：${errorText(error)}`))
        return
      }
      if (frame?.id !== 'verify-ui-light-health') return
      if (frame?.type !== 'response' || frame?.ok !== true) {
        settle(new Error(`Go 侧车 reference.health 失败：${JSON.stringify(frame)}`))
        return
      }
      settle(null, frame.result)
    })
    socket.addEventListener('error', () => {
      settle(new Error('Go 侧车 WebSocket 连接失败'))
    })
  })
}

const INIT_ERROR_CAPTURE_SCRIPT = `
window.__verifyUiLightErrors = []
window.addEventListener('error', (event) => {
  window.__verifyUiLightErrors.push('error: ' + String(event.message || event.error))
})
window.addEventListener('unhandledrejection', (event) => {
  window.__verifyUiLightErrors.push('unhandledrejection: ' + String(event.reason))
})
`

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

async function fillInputByLabel(connection, scopeSelector, labelText, value) {
  const filled = await evaluate(
    connection,
    `(() => {
      const root = document.querySelector(${JSON.stringify(scopeSelector)})
      if (!root) return false
      const labels = Array.from(root.querySelectorAll('label'))
      const targetLabel = labels.find(l => (l.textContent || '').replace(/\\*$/u, '').trim() === ${JSON.stringify(labelText)})
      let input = null
      if (targetLabel && targetLabel.htmlFor) {
        input = document.getElementById(targetLabel.htmlFor)
      }
      if (!input && targetLabel) {
        input = targetLabel.closest('.MuiFormControl-root')?.querySelector('input, textarea') || null
      }
      if (!input) return false
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
      if (typeof input.focus === 'function') input.focus()
      if (setter) setter.call(input, ${JSON.stringify(value)})
      else input.value = ${JSON.stringify(value)}
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`,
  )
  if (filled !== true) throw new Error(`未找到表单输入框（label=${labelText}）`)
}

async function waitForPageReady(connection) {
  return waitForCondition(
    '收藏主界面就绪',
    async () => {
      const state = await evaluate(
        connection,
        `(() => {
          const text = document.body ? (document.body.innerText || '') : ''
          const buttons = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null)
          const groupBtn = buttons.find(b => /新分组|编辑分组/.test((b.textContent || '').trim()))
          const addBtn = buttons.find(b => (b.textContent || '').trim() === '新增')
          const settingsBtn = buttons.find(b => (b.textContent || '').trim() === '设置')
          const search = document.querySelector('input[placeholder="按名称或网址搜索"]')
          const noFailure = !text.includes('收藏数据不可用') && !text.includes('数据文件需要处理') && !text.includes('正在加载收藏数据')
          return {
            ready: Boolean(groupBtn && addBtn && !addBtn.disabled && settingsBtn && search && noFailure),
            noFailure,
            addEnabled: Boolean(addBtn) && !addBtn.disabled,
          }
        })()`,
      )
      return state?.ready === true ? state : null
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

async function waitForVisibleText(connection, expectedText, timeoutMs = 15000) {
  return waitForCondition(
    `页面出现文本「${expectedText}」`,
    async () => {
      const found = await evaluate(
        connection,
        `(() => {
          const text = document.body ? (document.body.innerText || '') : ''
          return text.includes(${JSON.stringify(expectedText)})
        })()`,
      )
      return found === true
    },
    { timeoutMs, intervalMs: 150 },
  )
}

async function runVerification(options) {
  const session = createSession('webview-ui-light', { repoRoot: REPO_ROOT })
  let browser = null
  let connection = null
  let diagnostics = null
  let keepOnFailure = false

  const screenshotPath = path.join(session.evidenceDir, SCREENSHOT_NAME)
  const checks = {
    endpoint: false,
    backendHealth: false,
    topbarReady: false,
    groupCreated: false,
    itemCreated: false,
    persistedAfterReload: false,
    consoleErrors: null,
    pageErrors: null,
    windowErrors: null,
    screenshotBytes: 0,
  }
  let webPort = null
  let failure = null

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

    const endpoint = await waitForDevEndpoint(webPort, session.dataDir, harnessProc)
    const backendPort = Number(new URL(endpoint.url).port)
    if (Number.isInteger(backendPort) && backendPort > 0) session.trackPort(backendPort)
    checks.endpoint = true
    log(`开发端点校验通过：${endpoint.url}`)

    const health = await requestBackendHealth(endpoint.url, endpoint.token)
    if (health?.ok !== true || !samePath(health?.dataDir, session.dataDir)) {
      throw new Error(`Go 侧车 reference.health 返回异常：${JSON.stringify(health)}`)
    }
    checks.backendHealth = true
    log('Go 侧车 reference.health 鉴权与隔离目录校验通过')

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
    await waitForPageReady(connection)
    checks.topbarReady = true

    // 创建分组：烟测分组-01
    await clickButtonInScope(connection, null, '(t) => /新分组|编辑分组/.test(t)', '新分组/编辑分组')
    await waitForDialog(connection, true)
    const hasNewBtn = await evaluate(
      connection,
      `Boolean(Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => (b.textContent || '').trim() === '新建'))`,
    )
    if (hasNewBtn) {
      await clickButtonInScope(connection, '[role="dialog"]', '(t) => t === "新建"', '新建')
    }
    await fillInputByLabel(connection, '[role="dialog"]', '分组名称', '烟测分组-01')
    await clickButtonInScope(connection, '[role="dialog"]', '(t) => t === "保存"', '保存')
    await waitForDialog(connection, false)
    await waitForVisibleText(connection, '烟测分组-01')
    checks.groupCreated = true

    // 新增网址收藏：示例站点 -> https://example.com
    await clickButtonInScope(connection, null, '(t) => t === "新增"', '新增')
    await waitForDialog(connection, true)
    await fillInputByLabel(connection, '[role="dialog"]', '名称', '示例站点')
    await fillInputByLabel(connection, '[role="dialog"]', '网址', 'https://example.com')
    await clickButtonInScope(connection, '[role="dialog"]', '(t) => t === "添加"', '添加')
    await waitForDialog(connection, false)
    await waitForVisibleText(connection, '示例站点')
    checks.itemCreated = true

    // 刷新页面核验持久化回环
    await reload(connection)
    await waitForPageReady(connection)
    await waitForVisibleText(connection, '示例站点', 30000)
    await waitForVisibleText(connection, '烟测分组-01', 30000)
    checks.persistedAfterReload = true

    const windowErrors = await evaluate(
      connection,
      'Array.isArray(window.__verifyUiLightErrors) ? window.__verifyUiLightErrors : []',
    )
    checks.pageErrors = diagnostics.pageErrors.length
    checks.windowErrors = Array.isArray(windowErrors) ? windowErrors.length : 0
    checks.consoleErrors = diagnostics.consoleErrors.length
    if (checks.pageErrors > 0 || checks.windowErrors > 0) {
      throw new Error(`页面存在未捕获异常：${JSON.stringify({ pageErrors: diagnostics.pageErrors, windowErrors })}`)
    }
    if (checks.consoleErrors > 0) {
      throw new Error(`页面存在 console error：${JSON.stringify(diagnostics.consoleErrors)}`)
    }

    checks.screenshotBytes = await captureScreenshot(connection, screenshotPath)
    if (checks.screenshotBytes <= MIN_SCREENSHOT_BYTES) {
      throw new Error(`截图缺失或过小（${checks.screenshotBytes} 字节）`)
    }
    log(`证据校验通过：截图 ${checks.screenshotBytes} 字节，异常与控制台错误均为 0`)

    diagnostics.dispose()
    diagnostics = null
    connection.close()
    connection = null
    await browser.close()
    browser = null

    await session.stopAll()
    await session.assertTrackedPortsClosed()
    session.assertSentinelClean('verify-ui-light')
    session.assertWorkspaceClean('verify-ui-light')

    const report = {
      ok: true,
      sessionId: session.id,
      driver: 'native-cdp',
      dataDir: session.dataDir,
      evidenceDir: session.evidenceDir,
      webPort,
      checks,
      error: null,
      timestamp: new Date().toISOString(),
    }
    session.writeEvidenceJson(REPORT_NAME, report)
    log(`PASS：轻量快检档全部验收项通过（session=${session.id}）`)
    return 0
  } catch (error) {
    failure = error
    keepOnFailure = true
    const report = {
      ok: false,
      sessionId: session.id,
      driver: 'native-cdp',
      dataDir: session.dataDir,
      evidenceDir: session.evidenceDir,
      webPort,
      checks,
      error: errorText(failure),
      timestamp: new Date().toISOString(),
    }
    const reportPath = session.writeEvidenceJson(REPORT_NAME, report)
    process.stderr.write(`[verify-ui-light] 错误：${errorText(failure)}\n`)
    process.stderr.write(`[verify-ui-light] 留证报告：${reportPath}\n`)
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
    process.stdout.write(HELP_TEXT)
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
      process.stderr.write(`[verify-ui-light] 错误：${errorText(error)}\n`)
      process.exitCode = 1
    })
}
