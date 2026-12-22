#!/usr/bin/env node
// dev-web-harness：轻量快检档的开发桥接进程。
//
// 纯 Node ESM、零第三方依赖；支持 CLI 参数与环境变量（优先级 CLI > Env）。
// 先拉起真实 Go 侧车（WebSocket reference 服务），解析其 ready 帧后拉起 Vite 开发服务器，
// 把侧车地址、令牌、隔离数据目录与独立 Vite 缓存目录注入前端，绝不污染源码仓。

import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VITE_ENTRY = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js')
const READY_TIMEOUT_MS = 30000
const IS_WINDOWS = process.platform === 'win32'

let backend = null
let vite = null
let readyTimer = null
let shuttingDown = false

function log(message) {
  process.stdout.write(`[dev-web-harness] ${message}\n`)
}

function fail(message) {
  process.stderr.write(`[dev-web-harness] ${message}\n`)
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
    if (token === '--web-port') out.webPort = readVal('--web-port')
    else if (token.startsWith('--web-port=')) out.webPort = token.slice('--web-port='.length)
    else if (token === '--data-dir') out.dataDir = readVal('--data-dir')
    else if (token.startsWith('--data-dir=')) out.dataDir = token.slice('--data-dir='.length)
    else if (token === '--temp-dir') out.tempDir = readVal('--temp-dir')
    else if (token.startsWith('--temp-dir=')) out.tempDir = token.slice('--temp-dir='.length)
    else if (token === '--backend-exe') out.backendExe = readVal('--backend-exe')
    else if (token.startsWith('--backend-exe=')) out.backendExe = token.slice('--backend-exe='.length)
    else if (token === '--vite-cache-dir') out.viteCacheDir = readVal('--vite-cache-dir')
    else if (token.startsWith('--vite-cache-dir=')) out.viteCacheDir = token.slice('--vite-cache-dir='.length)
    else if (token === '--backend-port') out.backendPort = readVal('--backend-port')
    else if (token.startsWith('--backend-port=')) out.backendPort = token.slice('--backend-port='.length)
    else throw new Error(`未知参数：${token}`)
  }
  return out
}

function readRequired(cliVal, envName) {
  const value = cliVal !== undefined ? String(cliVal).trim() : String(process.env[envName] ?? '').trim()
  if (!value) fail(`缺少必需配置（CLI 或环境变量 ${envName}）`)
  return value
}

function readPort(cliVal, envName, { allowZero = false, optional = false } = {}) {
  const raw = cliVal !== undefined ? String(cliVal).trim() : String(process.env[envName] ?? '').trim()
  if (!raw) {
    if (optional) return null
    fail(`缺少必需端口配置（CLI 或环境变量 ${envName}）`)
  }
  const port = Number(raw)
  const valid = Number.isInteger(port) && ((port >= 1 && port <= 65535) || (allowZero && port === 0))
  if (!valid) fail(`端口配置不合法（${envName}）：${raw}`)
  return port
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
  if (readyTimer) clearTimeout(readyTimer)
  if (vite?.pid) killTree(vite.pid)
  if (backend?.pid) killTree(backend.pid)
  process.exit(exitCode)
}

function startVite(backendUrl, token, dataDir, webPort, viteCacheDir) {
  if (vite || shuttingDown) return
  if (readyTimer) {
    clearTimeout(readyTimer)
    readyTimer = null
  }
  log(`侧车就绪：${backendUrl}，启动 Vite 开发服务器 127.0.0.1:${webPort}`)
  vite = spawn(
    process.execPath,
    [VITE_ENTRY, '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        WEBVIEW_DEV_BACKEND_URL: backendUrl,
        WEBVIEW_DEV_BACKEND_TOKEN: token,
        WEBVIEW_DEV_DATA_DIR: dataDir,
        WEBVIEW_VITE_CACHE_DIR: viteCacheDir,
      },
      stdio: 'inherit',
      windowsHide: true,
    },
  )
  vite.on('error', error => {
    fail(`Vite 开发服务器无法启动：${error.message}`)
  })
  vite.on('exit', code => {
    if (shuttingDown) return
    process.stderr.write(`[dev-web-harness] Vite 开发服务器意外退出（退出码 ${code ?? 'null'}）\n`)
    shutdown(code && code > 0 ? code : 1)
  })
}

function main() {
  const cli = parseCliArgs(process.argv.slice(2))
  const webPort = readPort(cli.webPort, 'WEBVIEW_HARNESS_WEB_PORT')
  const dataDir = path.resolve(readRequired(cli.dataDir, 'WEBVIEW_HARNESS_DATA_DIR'))
  const tempDir = path.resolve(readRequired(cli.tempDir, 'WEBVIEW_HARNESS_TEMP_DIR'))
  const backendExe = path.resolve(readRequired(cli.backendExe, 'WEBVIEW_HARNESS_BACKEND_EXE'))
  const backendPort = readPort(cli.backendPort, 'WEBVIEW_HARNESS_BACKEND_PORT', {
    allowZero: true,
    optional: true,
  })
  const viteCacheDir = path.resolve(
    cli.viteCacheDir !== undefined && String(cli.viteCacheDir).trim() !== ''
      ? String(cli.viteCacheDir).trim()
      : (process.env.WEBVIEW_VITE_CACHE_DIR || path.join(tempDir, 'vite-cache')),
  )

  if (!fs.existsSync(backendExe)) fail(`Go 侧车可执行文件不存在：${backendExe}`)
  if (!fs.existsSync(VITE_ENTRY)) fail(`Vite 入口不存在，请先安装依赖：${VITE_ENTRY}`)
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(tempDir, { recursive: true })

  const token = crypto.randomBytes(32).toString('hex')
  const backendArgs = ['-data-dir', dataDir, '-token', token]
  if (backendPort !== null) {
    backendArgs.push('-port', String(backendPort))
  }
  log(`启动 Go 侧车：${backendExe}（数据目录 ${dataDir}）`)
  backend = spawn(backendExe, backendArgs, {
    cwd: REPO_ROOT,
    env: { ...process.env, FW_APP_SESSION_TOKEN: token, FW_APP_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })

  backend.on('error', error => {
    fail(`Go 侧车无法启动：${error.message}`)
  })
  backend.on('exit', code => {
    if (shuttingDown) return
    process.stderr.write(`[dev-web-harness] Go 侧车意外退出（退出码 ${code ?? 'null'}）\n`)
    shutdown(code && code > 0 ? code : 1)
  })

  readline.createInterface({ input: backend.stdout }).on('line', line => {
    let frame = null
    try {
      frame = JSON.parse(line)
    } catch {
      return
    }
    const url = frame?.type === 'ready' ? String(frame?.ipc?.url || '') : ''
    if (!url.startsWith('ws://127.0.0.1:')) return
    startVite(url, token, dataDir, webPort, viteCacheDir)
  })

  readline.createInterface({ input: backend.stderr }).on('line', line => {
    process.stderr.write(`[webview-backend] ${line}\n`)
  })

  readyTimer = setTimeout(() => {
    if (vite) return
    process.stderr.write(`[dev-web-harness] 等待 Go 侧车 ready 帧超时（${READY_TIMEOUT_MS}ms）\n`)
    shutdown(1)
  }, READY_TIMEOUT_MS)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
process.on('SIGHUP', () => shutdown(0))

try {
  main()
} catch (error) {
  fail(String(error?.message || error))
}
