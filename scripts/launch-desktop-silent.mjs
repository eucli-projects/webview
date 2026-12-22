#!/usr/bin/env node
// launch-desktop-silent：完整静默实机档的桌面启动器。
//
// 纯 Node ESM、零第三方依赖；支持 CLI 参数与环境变量（优先级 CLI > Env），绝不改写源应用目录。
// 把源 appDir 完整复制到隔离临时目录，直接通过 CLI 参数（--instance / --data-dir / --cdp-port /
// --fw-launched --fw-action hide）静默拉起真实 webview.exe，并注入毒化 WEBVIEW2_USER_DATA_FOLDER
// 验证其不会被劫持到错误目录。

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

function parseCliArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    const readVal = (flag) => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${flag} 缺少取值`)
      i += 1
      return argv[i]
    }
    if (token === '--app-dir') out.appDir = readVal('--app-dir')
    else if (token.startsWith('--app-dir=')) out.appDir = token.slice('--app-dir='.length)
    else if (token === '--temp-dir') out.tempDir = readVal('--temp-dir')
    else if (token.startsWith('--temp-dir=')) out.tempDir = token.slice('--temp-dir='.length)
    else if (token === '--data-dir') out.dataDir = readVal('--data-dir')
    else if (token.startsWith('--data-dir=')) out.dataDir = token.slice('--data-dir='.length)
    else if (token === '--instance') out.instance = readVal('--instance')
    else if (token.startsWith('--instance=')) out.instance = token.slice('--instance='.length)
    else if (token === '--cdp-port') out.cdpPort = readVal('--cdp-port')
    else if (token.startsWith('--cdp-port=')) out.cdpPort = token.slice('--cdp-port='.length)
    else throw new Error(`未知参数：${token}`)
  }
  return out
}

function readRequired(cliVal, envName) {
  const value = cliVal !== undefined ? String(cliVal).trim() : String(process.env[envName] ?? '').trim()
  if (!value) fail(`缺少必需配置（CLI 或环境变量 ${envName}）`)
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
  const cli = parseCliArgs(process.argv.slice(2))
  const appDir = path.resolve(readRequired(cli.appDir, 'WEBVIEW_SILENT_APP_DIR'))
  const tempDir = path.resolve(readRequired(cli.tempDir, 'WEBVIEW_SILENT_TEMP_DIR'))
  const dataDir = path.resolve(readRequired(cli.dataDir, 'WEBVIEW_SILENT_DATA_DIR'))
  const instance = readRequired(cli.instance, 'WEBVIEW_SILENT_INSTANCE')
  const cdpPort = Number(readRequired(cli.cdpPort, 'WEBVIEW_SILENT_CDP_PORT'))

  if (!INSTANCE_PATTERN.test(instance)) fail(`实例名不合法：${instance}`)
  if (!Number.isInteger(cdpPort) || cdpPort < 1024 || cdpPort > 65535) fail(`CDP 端口不合法（需位于 1024-65535）：${cdpPort}`)
  if (!path.isAbsolute(dataDir)) fail(`隔离数据目录必须是绝对路径：${dataDir}`)
  if (!fs.existsSync(appDir) || !fs.statSync(appDir).isDirectory()) fail(`应用目录不存在：${appDir}`)

  const runDir = path.join(tempDir, 'app')
  const poisonWebviewDir = path.join(tempDir, 'poison-webview2-env')
  fs.rmSync(runDir, { recursive: true, force: true })
  fs.rmSync(poisonWebviewDir, { recursive: true, force: true })
  log(`复制应用目录：${appDir} -> ${runDir}`)
  fs.cpSync(appDir, runDir, { recursive: true })

  const executablePath = path.join(runDir, 'webview.exe')
  if (!fs.existsSync(executablePath)) fail(`应用入口不存在：${executablePath}`)

  log(`静默拉起桌面客户端：${executablePath}（CDP ${cdpPort}）`)
  child = spawn(
    executablePath,
    [
      '--instance',
      instance,
      '--data-dir',
      dataDir,
      '--cdp-port',
      String(cdpPort),
      '--fw-launched',
      '--fw-action',
      'hide',
    ],
    {
      cwd: runDir,
      env: {
        ...process.env,
        // 模拟宿主或外部环境注入 WEBVIEW2_USER_DATA_FOLDER，验证 webview 不会被劫持到错误目录。
        WEBVIEW2_USER_DATA_FOLDER: poisonWebviewDir,
      },
      stdio: 'inherit',
      windowsHide: true,
    },
  )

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
