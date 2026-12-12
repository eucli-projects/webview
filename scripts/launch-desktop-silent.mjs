#!/usr/bin/env node
// launch-desktop-silent：完整静默实机档的桌面启动器。
//
// 绝不修改源应用目录：把源 app_dir 完整复制到租约临时目录，写入合法的
// launch.local.json（实例名 + 隔离数据目录），再以隐藏动作拉起真实
// webview.exe，并开放租约分配的 WebView2 远程调试端口。

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const IS_WINDOWS = process.platform === 'win32'
const INSTANCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

let child = null
let shuttingDown = false

function log(message) {
  process.stdout.write(`[launch-desktop-silent] ${message}\n`)
}

function fail(message) {
  process.stderr.write(`[launch-desktop-silent] ${message}\n`)
  process.exit(1)
}

function requiredEnv(name) {
  const value = String(process.env[name] ?? '').trim()
  if (!value) fail(`缺少必需环境变量：${name}`)
  return value
}

function killTree(pid) {
  if (!pid) return
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    return
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // 进程已退出时无需处理。
  }
}

function shutdown(exitCode) {
  if (shuttingDown) return
  shuttingDown = true
  if (child?.pid) killTree(child.pid)
  process.exit(exitCode)
}

function main() {
  const appDir = path.resolve(requiredEnv('WEBVIEW_SILENT_APP_DIR'))
  const tempDir = path.resolve(requiredEnv('WEBVIEW_SILENT_TEMP_DIR'))
  const dataDir = path.resolve(requiredEnv('WEBVIEW_SILENT_DATA_DIR'))
  const instance = requiredEnv('WEBVIEW_SILENT_INSTANCE')
  const cdpPort = Number(requiredEnv('WEBVIEW_SILENT_CDP_PORT'))

  if (!INSTANCE_PATTERN.test(instance)) fail(`实例名不合法：${instance}`)
  if (!Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65535) fail(`CDP 端口不合法：${cdpPort}`)
  if (!path.isAbsolute(dataDir)) fail(`隔离数据目录必须是绝对路径：${dataDir}`)
  if (!fs.existsSync(appDir) || !fs.statSync(appDir).isDirectory()) fail(`应用目录不存在：${appDir}`)

  const runDir = path.join(tempDir, 'app')
  fs.rmSync(runDir, { recursive: true, force: true })
  log(`复制应用目录：${appDir} -> ${runDir}`)
  fs.cpSync(appDir, runDir, { recursive: true })

  const launchConfigPath = path.join(runDir, 'launch.local.json')
  fs.writeFileSync(launchConfigPath, `${JSON.stringify({ instance, dataDir }, null, 2)}\n`, 'utf8')

  const executablePath = path.join(runDir, 'webview.exe')
  if (!fs.existsSync(executablePath)) fail(`应用入口不存在：${executablePath}`)

  const poisonWebviewDir = path.join(tempDir, 'poison-webview2-env')
  log(`静默拉起桌面客户端：${executablePath}（CDP ${cdpPort}）`)
  child = spawn(executablePath, ['--fw-launched', '--fw-action', 'hide'], {
    cwd: tempDir,
    env: {
      ...process.env,
      // 模拟宿主或外部环境注入 WEBVIEW2_USER_DATA_FOLDER，验证 webview 不会被劫持到错误目录。
      WEBVIEW2_USER_DATA_FOLDER: poisonWebviewDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort}`,
    },
    stdio: 'inherit',
    windowsHide: true,
  })

  child.on('error', error => {
    fail(`桌面客户端无法启动：${error.message}`)
  })
  child.on('exit', code => {
    if (shuttingDown) return
    process.stderr.write(`[launch-desktop-silent] 桌面客户端提前退出（退出码 ${code ?? 'null'}）\n`)
    shutdown(code && code > 0 ? code : 1)
  })
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
process.on('SIGHUP', () => shutdown(0))

try {
  main()
} catch (error) {
  fail(String(error?.message || error))
}
