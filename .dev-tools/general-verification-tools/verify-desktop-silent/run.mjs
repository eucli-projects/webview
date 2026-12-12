#!/usr/bin/env node
// verify-desktop-silent：完整静默实机档桌面验收原子。
//
// 外层：定位（或按需构建）应用包，经 eucli-inst 托管运行内层脚本，
//       结束后核验退出码、protect: clean、租约回收、进程树清零与 CDP 端口关闭。
// 内层（--inner）：核验 CDP 目标、Win32 隐藏窗口、WebView2 隔离目录，
//       接入真机 WebView2 完成运行时断言与截图报告。

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SCRIPT_DIR = path.dirname(SCRIPT_PATH)
// 从 .dev-tools/general-verification-tools/verify-desktop-silent/ 上溯 3 级即仓库根。
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const MANIFEST_PATH = 'launch/eucli-inst-desktop.toml'
const WINDOW_PROBE_PATH = path.join(SCRIPT_DIR, 'window-probe.ps1')
const IS_WINDOWS = process.platform === 'win32'
const SCREENSHOT_NAME = 'desktop-silent-verified.png'
const REPORT_NAME = 'verify-desktop-silent.report.json'
const MIN_SCREENSHOT_BYTES = 1024
const CDP_TIMEOUT_MS = 60000
const PLAYWRIGHT_SCENARIO_TIMEOUT_MS = 180000
const RESIDUAL_TIMEOUT_MS = 15000
const PORT_CLOSE_TIMEOUT_MS = 15000

class ToolError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ToolError'
  }
}

function log(message) {
  process.stdout.write(`[verify-desktop-silent] ${message}\n`)
}

function errorText(error) {
  return String(error?.message || error || '未知错误')
}

function fail(message) {
  throw new ToolError(message)
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function requiredEnv(name) {
  const value = String(process.env[name] ?? '').trim()
  if (!value) fail(`缺少必需环境变量：${name}`)
  return value
}

function readPort(primaryName, fallbackName) {
  const raw = String(process.env[primaryName] ?? process.env[fallbackName] ?? '').trim()
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`端口环境变量不合法：${raw || '(空)'}`)
  return port
}

function cmdQuote(value) {
  const raw = String(value)
  if (!raw) return '""'
  if (!/[\s"^&|<>%()]/.test(raw)) return raw
  return `"${raw.replaceAll('%', '%%').replace(/["^]/g, match => `^${match}`)}"`
}

function runViaCmd(command, args, options = {}) {
  if (!IS_WINDOWS) {
    return spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options })
  }
  const line = [command, ...args].map(cmdQuote).join(' ')
  return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], {
    encoding: 'utf8',
    windowsHide: true,
    ...options,
  })
}

// ---------------------------------------------------------------------------
// 外层：应用包定位、eucli-inst 托管与硬检查
// ---------------------------------------------------------------------------

function appDirCandidates() {
  return [
    path.join(REPO_ROOT, 'dist-app', 'v5-windows', 'package'),
    path.join(REPO_ROOT, 'dist-app', 'v5-windows-dev', 'package'),
  ]
}

function isAppDir(dir) {
  return Boolean(dir) && fs.existsSync(path.join(dir, 'webview.exe'))
}

function locateAppDir(explicitDir) {
  if (explicitDir) {
    const dir = path.resolve(explicitDir)
    if (!isAppDir(dir)) fail(`--app-dir 下缺少 webview.exe：${dir}`)
    return dir
  }
  return appDirCandidates().find(isAppDir) || ''
}

function buildAppIfMissing() {
  log('未发现可用应用包，执行 pnpm run build:app:dev（含前端构建与 Rust 编译）')
  const result = IS_WINDOWS
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'pnpm run build:app:dev'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      windowsHide: true,
    })
    : spawnSync('pnpm', ['run', 'build:app:dev'], { cwd: REPO_ROOT, stdio: 'inherit' })
  if (result.error) fail(`应用包构建无法执行：${errorText(result.error)}`)
  if (result.status !== 0) fail(`应用包构建失败（退出码 ${result.status ?? 'null'}）`)
}

function runEucliInst(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('eucli-inst', args, {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let output = ''
    child.stdout.on('data', chunk => {
      output += chunk.toString()
      process.stdout.write(chunk)
    })
    child.stderr.on('data', chunk => {
      output += chunk.toString()
      process.stderr.write(chunk)
    })
    child.on('error', reject)
    child.on('close', code => resolve({ code, output }))
  })
}

function parseRunSummary(output) {
  let leaseId = ''
  let evidenceDir = ''
  for (const rawLine of String(output).split(/\r?\n/)) {
    const line = rawLine.trim()
    const leaseMatch = line.match(/^run finished: lease\s+(\S+)/)
    if (leaseMatch) leaseId = leaseMatch[1]
    if (line.startsWith('evidence:')) evidenceDir = line.slice('evidence:'.length).trim()
  }
  return { leaseId, evidenceDir }
}

function assertLeaseReleased(leaseId) {
  const result = spawnSync('eucli-inst', ['ls', '--json'], { encoding: 'utf8', windowsHide: true })
  if (result.error) fail(`eucli-inst ls 无法执行：${errorText(result.error)}`)
  if (result.status !== 0) fail(`eucli-inst ls 失败（退出码 ${result.status ?? 'null'}）：${String(result.stderr || '').trim()}`)
  let payload = null
  try {
    payload = JSON.parse(String(result.stdout || ''))
  } catch {
    fail('eucli-inst ls 输出不是合法 JSON')
  }
  const leases = Array.isArray(payload?.data) ? payload.data : []
  if (leases.some(lease => lease?.leaseId === leaseId)) fail(`本次租约未回收：${leaseId}`)
}

function readReport(evidenceDir) {
  if (!evidenceDir) fail('eucli-inst 输出缺少 evidence 目录')
  const reportPath = path.join(evidenceDir, REPORT_NAME)
  if (!fs.existsSync(reportPath)) fail(`内层报告不存在：${reportPath}`)
  let report = null
  try {
    report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
  } catch (error) {
    fail(`内层报告不是合法 JSON：${errorText(error)}`)
  }
  if (report?.ok !== true) fail(`内层报告未通过：${JSON.stringify(report?.error || report?.checks || {})}`)
  const screenshotPath = path.join(evidenceDir, SCREENSHOT_NAME)
  if (!fs.existsSync(screenshotPath)) fail(`内层截图不存在：${screenshotPath}`)
  const screenshotBytes = fs.statSync(screenshotPath).size
  if (screenshotBytes <= MIN_SCREENSHOT_BYTES) fail(`内层截图过小（${screenshotBytes} 字节）：${screenshotPath}`)
  return { report, screenshotBytes }
}

function runPowerShell(script, env) {
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, ...env },
  })
  if (result.error) fail(`PowerShell 无法执行：${errorText(result.error)}`)
  if (result.status !== 0) fail(`PowerShell 失败（退出码 ${result.status ?? 'null'}）：${String(result.stderr || '').trim()}`)
  return String(result.stdout || '').trim()
}

function parseJsonOutput(text, label) {
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(`${label} 输出不是合法 JSON：${text.slice(0, 1000)}`)
  }
}

const RESIDUAL_PROCESS_SCRIPT = `
$prefix = [System.IO.Path]::GetFullPath($env:VERIFY_APP_DIR).TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
$dataDir = $env:VERIFY_DATA_DIR
$hits = @(Get-CimInstance Win32_Process | Where-Object {
  if ($_.ProcessId -eq $PID) { return $false }
  $path = $_.ExecutablePath
  if ($path -and ([System.IO.Path]::GetFullPath($path)).StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
  $commandLine = $_.CommandLine
  if ($commandLine -and $commandLine.IndexOf($dataDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  return $false
})
[pscustomobject]@{ count = $hits.Count; processes = @($hits | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; name = $_.Name; path = $_.ExecutablePath } }) } | ConvertTo-Json -Depth 4 -Compress
`

async function assertNoResidualProcesses(report) {
  const env = {
    VERIFY_APP_DIR: path.join(report.tempDir, 'app'),
    VERIFY_DATA_DIR: report.dataDir,
  }
  const deadline = Date.now() + RESIDUAL_TIMEOUT_MS
  let last = null
  while (Date.now() < deadline) {
    last = parseJsonOutput(runPowerShell(RESIDUAL_PROCESS_SCRIPT, env), '残留进程查询')
    if (last?.count === 0) return
    await delay(500)
  }
  fail(`租约残留进程未清零：${JSON.stringify(last)}`)
}

function canConnect(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const timer = setTimeout(() => {
      socket.destroy()
      resolve(false)
    }, 1000)
    socket.on('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve(true)
    })
    socket.on('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
  })
}

async function assertCdpPortClosed(port) {
  const deadline = Date.now() + PORT_CLOSE_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (!(await canConnect(port))) return
    await delay(500)
  }
  fail(`CDP 端口仍在监听：127.0.0.1:${port}`)
}

async function runOuter(options) {
  let appDir = locateAppDir(options.appDir)
  if (!appDir) {
    if (!options.buildIfMissing) {
      fail(`未找到应用包，请先构建或传入 --app-dir：${appDirCandidates().join(' / ')}`)
    }
    buildAppIfMissing()
    appDir = locateAppDir('')
    if (!appDir) fail('构建完成后仍未找到应用包')
  }
  log(`应用包：${appDir}`)

  const result = await runEucliInst([
    'run',
    '--manifest', MANIFEST_PATH,
    '--var', `app_dir=${appDir}`,
    '--',
    'node', SCRIPT_PATH, '--inner',
  ])
  const { leaseId, evidenceDir } = parseRunSummary(result.output)
  if (result.code !== 0) fail(`eucli-inst 托管运行失败（退出码 ${result.code ?? 'null'}）`)
  if (!String(result.output).includes('protect: clean')) fail('eucli-inst 输出缺少 protect: clean')
  if (!String(result.output).includes('内层报告：')) fail('内层报告标记缺失')
  if (!leaseId) fail('eucli-inst 输出缺少本次租约标识')

  assertLeaseReleased(leaseId)
  log(`租约已回收：${leaseId}`)

  const { report, screenshotBytes } = readReport(evidenceDir)
  log(`内层报告通过（接入方式 ${report.instrumentation}），截图 ${screenshotBytes} 字节`)

  await assertNoResidualProcesses(report)
  log('租约进程树残留数：0')
  await assertCdpPortClosed(report.cdpPort)
  log(`CDP 端口已关闭：127.0.0.1:${report.cdpPort}`)
  log('PASS：完整静默实机档全部验收项通过')
}

// ---------------------------------------------------------------------------
// 内层：CDP 目标、Win32 隐藏窗口与真机运行时
// ---------------------------------------------------------------------------

function isAppPageUrl(url) {
  return /^http:\/\/tauri\.localhost(?::\d+)?\//.test(String(url)) || /^http:\/\/127\.0\.0\.1(?::\d+)?\//.test(String(url))
}

async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw new ToolError(`HTTP ${response.status}`)
  return response.json()
}

async function waitForCdpPage(cdpPort) {
  const deadline = Date.now() + CDP_TIMEOUT_MS
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const version = await fetchJson(`http://127.0.0.1:${cdpPort}/json/version`)
      const targets = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`)
      const page = Array.isArray(targets) ? targets.find(target => target?.type === 'page' && isAppPageUrl(target.url)) : null
      if (page) return { version, page }
      lastError = new ToolError('CDP 目标列表中没有应用页面')
    } catch (error) {
      lastError = error
    }
    await delay(250)
  }
  fail(`等待 CDP 应用页面超时（${CDP_TIMEOUT_MS}ms）：${errorText(lastError)}`)
}

function runPowerShellFile(scriptPath, env) {
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, ...env },
  })
  if (result.error) fail(`PowerShell 无法执行：${errorText(result.error)}`)
  if (result.status !== 0) fail(`PowerShell 失败（退出码 ${result.status ?? 'null'}）：${String(result.stderr || '').trim()}`)
  return String(result.stdout || '').trim()
}

function assertHiddenWindow(appDir) {
  const output = runPowerShellFile(WINDOW_PROBE_PATH, { VERIFY_APP_DIR: appDir })
  const probe = parseJsonOutput(output, '隐藏窗口探针')
  if (probe?.ok !== true) fail(`隐藏窗口探针失败：${JSON.stringify(probe)}`)
  if (probe.visibleAppWindowCount !== 0) fail(`存在可见应用窗口：${JSON.stringify(probe.windows)}`)
  if (probe.tauriWindowVisible !== false) fail('Tauri Window 处于可见状态')
  if (probe.mainWindowHandlesAllowed !== true) fail(`MainWindowHandle 指向非基础设施窗口：${JSON.stringify(probe.mainWindowHandles)}`)
  return probe
}

const WEBVIEW2_PROCESS_SCRIPT = `
$hits = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" | Where-Object {
  $commandLine = $_.CommandLine
  $commandLine -and $commandLine.IndexOf($env:VERIFY_DATA_DIR, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
})
[pscustomobject]@{ count = $hits.Count } | ConvertTo-Json -Compress
`

function assertWebview2UsesLeaseDataDir(dataDir, tempDir) {
  const expectedBrowserDir = path.join(dataDir, 'data', 'browser')
  const probe = parseJsonOutput(
    runPowerShell(WEBVIEW2_PROCESS_SCRIPT, { VERIFY_DATA_DIR: expectedBrowserDir }),
    'WebView2 进程查询'
  )
  if (probe?.count < 1) {
    fail(`未找到指向默认浏览器空间（data/browser）的 msedgewebview2.exe：${expectedBrowserDir}`)
  }
  const poisonDir = path.join(tempDir, 'poison-webview2-env')
  if (fs.existsSync(poisonDir)) {
    fail(`webview 被外部 WEBVIEW2_USER_DATA_FOLDER 劫持，产生了污染目录：${poisonDir}`)
  }
  const strayWebviewDir = path.join(dataDir, 'webview2')
  if (fs.existsSync(strayWebviewDir)) {
    fail(`webview 不应在实例根目录创建多余的 webview2 目录：${strayWebviewDir}`)
  }
  return probe
}

function runPlaywright(session, args, options = {}) {
  const timeout = options.timeout ?? 60000
  return runViaCmd('playwright-cli', [`-s=${session}`, ...args], { cwd: options.cwd, timeout })
}

function assertPlaywright(result, label) {
  if (result.error) fail(`playwright-cli「${label}」无法执行：${errorText(result.error)}`)
  if (result.status !== 0) {
    const detail = `${String(result.stdout || '')}\n${String(result.stderr || '')}`.trim()
    fail(`playwright-cli「${label}」失败（退出码 ${result.status ?? 'null'}）：${detail}`)
  }
}

function parseScenarioResult(stdout) {
  const match = String(stdout || '').match(/### Result\r?\n([\s\S]*?)\r?\n### /)
  if (!match) fail(`playwright-cli 未返回场景结果：${String(stdout || '').slice(0, 2000)}`)
  try {
    return JSON.parse(match[1].trim())
  } catch (error) {
    fail(`场景结果不是合法 JSON：${errorText(error)}`)
  }
}

function parseConsoleErrorCount(stdout) {
  const match = String(stdout || '').match(/Errors:\s*(\d+)/)
  if (!match) fail(`无法解析 playwright-cli 控制台统计：${String(stdout || '').slice(0, 1000)}`)
  return Number(match[1])
}

const SCENARIO_CODE = `async page => {
  const consoleErrors = []
  const pageErrors = []
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('pageerror', error => pageErrors.push(String(error && error.message || error)))
  await page.addInitScript(() => {
    window.__verifyDesktopSilentErrors = []
    window.addEventListener('error', event => window.__verifyDesktopSilentErrors.push('error: ' + String(event.message || event.error)))
    window.addEventListener('unhandledrejection', event => window.__verifyDesktopSilentErrors.push('unhandledrejection: ' + String(event.reason)))
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => typeof window.__TAURI_INTERNALS__ === 'object', null, { timeout: 30000 })
  const topbarButton = page.getByRole('button', { name: /新分组|编辑分组/ })
  await topbarButton.waitFor({ state: 'visible', timeout: 30000 })
  await page.getByRole('button', { name: '新增', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
  await page.getByRole('button', { name: '设置', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
  await page.getByPlaceholder('按名称或网址搜索').waitFor({ state: 'visible', timeout: 30000 })
  await page.waitForFunction(() => {
    const text = document.body.innerText || ''
    if (text.includes('收藏数据不可用') || text.includes('数据文件需要处理') || text.includes('正在加载收藏数据')) return false
    const add = Array.from(document.querySelectorAll('button')).find(button => (button.textContent || '').trim() === '新增')
    return Boolean(add) && !add.disabled
  }, null, { timeout: 30000 })
  const runtime = await page.evaluate(() => ({
    url: location.href,
    tauriInternals: typeof window.__TAURI_INTERNALS__,
  }))
  const windowErrors = await page.evaluate(() => window.__verifyDesktopSilentErrors || [])
  await page.screenshot({ path: '${SCREENSHOT_NAME}', scale: 'css', type: 'png' })
  return { runtime, pageErrors, windowErrors, consoleErrors }
}
`

function readChromeDevtoolsMessage(payload) {
  const message = String(payload?.message || '')
  const match = message.match(/```json\r?\n([\s\S]*?)\r?\n```/)
  if (!match) fail(`chrome-devtools 返回格式无法解析：${message.slice(0, 1000)}`)
  try {
    return JSON.parse(match[1])
  } catch (error) {
    fail(`chrome-devtools 返回的 JSON 无法解析：${errorText(error)}`)
  }
}

function chromeDevtoolsPageId(cdpUrl) {
  const result = runViaCmd('chrome-devtools', ['list_pages', '--output-format', 'json'])
  if (result.error) fail(`chrome-devtools list_pages 无法执行：${errorText(result.error)}`)
  if (result.status !== 0) fail(`chrome-devtools list_pages 失败：${String(result.stderr || '').trim()}`)
  let payload = null
  try {
    payload = JSON.parse(String(result.stdout || ''))
  } catch (error) {
    fail(`chrome-devtools list_pages 输出不是合法 JSON：${errorText(error)}`)
  }
  const page = Array.isArray(payload?.pages) ? payload.pages.find(current => isAppPageUrl(current?.url)) : null
  if (!page) fail(`chrome-devtools 未发现应用页面：${cdpUrl}`)
  return page.id
}

// chrome-devtools 的脚本参数经 cmd.exe 传递，必须是单行且内部只用单引号。
const CHROME_DEVTOOLS_SCENARIO = `async () => { const readState = () => { const text = document.body.innerText || ''; const add = Array.from(document.querySelectorAll('button')).find(button => (button.textContent || '').trim() === '新增'); return { url: location.href, tauriInternals: typeof window.__TAURI_INTERNALS__, ready: !text.includes('收藏数据不可用') && !text.includes('数据文件需要处理') && !text.includes('正在加载收藏数据') && Boolean(add) && !add.disabled } }; const deadline = Date.now() + 30000; while (Date.now() < deadline) { const state = readState(); if (state.ready) return state; await new Promise(resolve => setTimeout(resolve, 250)) } return readState() }`

function runChromeDevtoolsScenario(cdpUrl, cdpPort, screenshotPath) {
  const start = runViaCmd('chrome-devtools', ['start', '--browserUrl', `http://127.0.0.1:${cdpPort}`])
  if (start.error) fail(`chrome-devtools start 无法执行：${errorText(start.error)}`)
  if (start.status !== 0) fail(`chrome-devtools start 失败：${String(start.stderr || '').trim()}`)
  try {
    const pageId = chromeDevtoolsPageId(cdpUrl)
    const evaluate = runViaCmd('chrome-devtools', ['evaluate_script', CHROME_DEVTOOLS_SCENARIO, '--pageId', String(pageId), '--output-format', 'json'], { timeout: 60000 })
    if (evaluate.error) fail(`chrome-devtools evaluate_script 无法执行：${errorText(evaluate.error)}`)
    if (evaluate.status !== 0) fail(`chrome-devtools evaluate_script 失败：${String(evaluate.stderr || '').trim()}`)
    let payload = null
    try {
      payload = JSON.parse(String(evaluate.stdout || ''))
    } catch (error) {
      fail(`chrome-devtools evaluate_script 输出不是合法 JSON：${errorText(error)}`)
    }
    const state = readChromeDevtoolsMessage(payload)
    const consoleMessages = runViaCmd('chrome-devtools', ['list_console_messages', String(pageId), '--types', 'error', '--output-format', 'json'])
    if (consoleMessages.error) fail(`chrome-devtools list_console_messages 无法执行：${errorText(consoleMessages.error)}`)
    if (consoleMessages.status !== 0) fail(`chrome-devtools list_console_messages 失败：${String(consoleMessages.stderr || '').trim()}`)
    let consolePayload = {}
    try {
      consolePayload = JSON.parse(String(consoleMessages.stdout || '{}'))
    } catch {
      consolePayload = {}
    }
    const messages = Array.isArray(consolePayload?.messages) ? consolePayload.messages : []
    const screenshot = runViaCmd('chrome-devtools', ['take_screenshot', String(pageId), '--filePath', screenshotPath])
    if (screenshot.error) fail(`chrome-devtools take_screenshot 无法执行：${errorText(screenshot.error)}`)
    if (screenshot.status !== 0) fail(`chrome-devtools take_screenshot 失败：${String(screenshot.stderr || '').trim()}`)
    return { state, consoleErrors: messages.length }
  } finally {
    runViaCmd('chrome-devtools', ['stop'])
  }
}

function writeReport(evidenceDir, report) {
  const reportPath = path.join(evidenceDir, REPORT_NAME)
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return reportPath
}

async function runInner() {
  if (!IS_WINDOWS) fail('完整静默实机档只支持 Windows')
  const evidenceDir = path.resolve(requiredEnv('EUCLI_INST_EVIDENCE_DIR'))
  const dataDir = path.resolve(requiredEnv('EUCLI_INST_DATA_DIR'))
  const tempDir = path.resolve(requiredEnv('EUCLI_INST_TEMP_DIR'))
  const leaseId = requiredEnv('EUCLI_INST_LEASE_ID')
  const cdpPort = readPort('EUCLI_INST_PORT_CDP', 'WEBVIEW_SILENT_CDP_PORT')
  const appDir = path.join(tempDir, 'app')
  process.chdir(evidenceDir)

  const session = `desktop-silent-${leaseId}`
  const screenshotPath = path.join(evidenceDir, SCREENSHOT_NAME)
  const scenarioPath = path.join(tempDir, 'verify-desktop-silent-scenario.js')
  const checks = {
    cdpVersion: false,
    cdpPage: false,
    hiddenWindow: false,
    webview2DataDir: false,
    tauriInternals: false,
    topbarReady: false,
    collectionsReady: false,
    consoleErrors: null,
    pageErrors: null,
    windowErrors: null,
    screenshotBytes: 0,
  }
  let failure = null
  let instrumentation = ''
  let cdpVersion = null

  try {
    const target = await waitForCdpPage(cdpPort)
    cdpVersion = target.version
    checks.cdpVersion = Boolean(cdpVersion?.Browser)
    checks.cdpPage = true
    log(`CDP 应用页面：${target.page.url}`)

    const windowProbe = assertHiddenWindow(appDir)
    checks.hiddenWindow = true
    log(`隐藏窗口核验通过：pids=${windowProbe.pids.join(',')}，可见应用窗口=${windowProbe.visibleAppWindowCount}`)

    assertWebview2UsesLeaseDataDir(dataDir, tempDir)
    checks.webview2DataDir = true
    log('WebView2 进程命令行指向租约默认浏览器空间（data/browser），未被外部环境变量劫持')

    if (!IS_WINDOWS) fail('playwright-cli attach 需要 Windows 环境')
    const probePath = path.join(tempDir, 'verify-desktop-silent-attach-probe.js')
    fs.writeFileSync(probePath, 'async page => page.url()\n', 'utf8')
    const attachResult = runPlaywright(session, ['attach', '--cdp', `http://127.0.0.1:${cdpPort}`], { cwd: evidenceDir })
    let attached = attachResult.error === undefined && attachResult.status === 0
    if (attached) {
      const probe = runPlaywright(session, ['run-code', '--filename', probePath], { cwd: evidenceDir })
      attached = probe.error === undefined && probe.status === 0
      if (!attached) {
        process.stderr.write(
          `[verify-desktop-silent] playwright attach 后探测失败，回退 chrome-devtools：` +
          `${String(probe.stdout || '')}${String(probe.stderr || '')}\n`
        )
        runPlaywright(session, ['detach'], { cwd: evidenceDir })
      }
    } else {
      process.stderr.write(
        `[verify-desktop-silent] playwright attach 失败，回退 chrome-devtools：` +
        `${String(attachResult.stdout || '')}${String(attachResult.stderr || '')}\n`
      )
    }
    fs.rmSync(probePath, { force: true })

    if (attached) {
      instrumentation = 'playwright'
      try {
        fs.writeFileSync(scenarioPath, SCENARIO_CODE, 'utf8')
        const scenarioResult = runPlaywright(session, ['run-code', '--filename', scenarioPath], {
          cwd: evidenceDir,
          timeout: PLAYWRIGHT_SCENARIO_TIMEOUT_MS,
        })
        assertPlaywright(scenarioResult, 'run-code')
        const scenario = parseScenarioResult(scenarioResult.stdout)
        checks.tauriInternals = scenario?.runtime?.tauriInternals === 'object'
        checks.topbarReady = true
        checks.collectionsReady = true
        checks.pageErrors = scenario.pageErrors.length
        checks.windowErrors = scenario.windowErrors.length
        checks.consoleErrors = scenario.consoleErrors.length
        if (!isAppPageUrl(scenario?.runtime?.url)) fail(`运行时页面地址不合法：${scenario?.runtime?.url}`)
        if (!checks.tauriInternals) fail('window.__TAURI_INTERNALS__ 不是对象')
        if (checks.pageErrors > 0 || checks.windowErrors > 0) {
          fail(`页面存在未捕获异常：${JSON.stringify({ pageErrors: scenario.pageErrors, windowErrors: scenario.windowErrors })}`)
        }
        if (checks.consoleErrors > 0) fail(`页面存在 console error：${JSON.stringify(scenario.consoleErrors)}`)
        const consoleResult = runPlaywright(session, ['console', 'error'], { cwd: evidenceDir })
        assertPlaywright(consoleResult, 'console error')
        const cliConsoleErrors = parseConsoleErrorCount(consoleResult.stdout)
        if (cliConsoleErrors > 0) fail(`playwright-cli 控制台统计到 ${cliConsoleErrors} 条 error`)
      } finally {
        runPlaywright(session, ['detach'], { cwd: evidenceDir })
      }
    } else {
      instrumentation = 'chrome-devtools'
      const fallback = runChromeDevtoolsScenario(`http://127.0.0.1:${cdpPort}`, cdpPort, screenshotPath)
      checks.tauriInternals = fallback.state?.tauriInternals === 'object'
      checks.topbarReady = Boolean(fallback.state?.ready)
      checks.collectionsReady = Boolean(fallback.state?.ready)
      checks.consoleErrors = fallback.consoleErrors
      checks.pageErrors = 0
      checks.windowErrors = 0
      if (!isAppPageUrl(fallback.state?.url)) fail(`运行时页面地址不合法：${fallback.state?.url}`)
      if (!checks.tauriInternals) fail('window.__TAURI_INTERNALS__ 不是对象')
      if (!checks.collectionsReady) fail('chrome-devtools 回退路径下收藏页面未就绪')
      if (checks.consoleErrors > 0) fail(`chrome-devtools 统计到 ${checks.consoleErrors} 条 console error`)
    }
    log(`真机运行时断言通过（接入方式 ${instrumentation}）`)
  } catch (error) {
    failure = error
  } finally {
    fs.rmSync(scenarioPath, { force: true })
  }

  if (fs.existsSync(screenshotPath)) checks.screenshotBytes = fs.statSync(screenshotPath).size
  if (!failure && checks.screenshotBytes <= MIN_SCREENSHOT_BYTES) {
    failure = new ToolError(`截图缺失或过小（${checks.screenshotBytes} 字节）`)
  }

  const report = {
    ok: !failure,
    leaseId,
    instance: String(process.env.EUCLI_INST_INSTANCE || process.env.WEBVIEW_SILENT_INSTANCE || ''),
    appDir,
    tempDir,
    dataDir,
    evidenceDir,
    cdpPort,
    cdpVersion,
    instrumentation,
    checks,
    error: failure ? errorText(failure) : null,
    timestamp: new Date().toISOString(),
  }
  const reportPath = writeReport(evidenceDir, report)
  log(`内层报告：${reportPath}`)

  if (failure) throw failure
  log('PASS：完整静默实机档内层验收全部通过')
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const options = { inner: false, appDir: '', buildIfMissing: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--inner') {
      options.inner = true
      continue
    }
    if (arg === '--build-if-missing') {
      options.buildIfMissing = true
      continue
    }
    if (arg === '--app-dir') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) fail('--app-dir 缺少取值')
      options.appDir = value
      index += 1
      continue
    }
    fail(`未知参数：${arg}\n用法：node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs [--app-dir <dir>] [--build-if-missing] [--inner]`)
  }
  return options
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.inner) {
    await runInner()
    return
  }
  await runOuter(options)
}

main().catch(error => {
  process.stderr.write(`[verify-desktop-silent] 错误：${errorText(error)}\n`)
  process.exitCode = 1
})
