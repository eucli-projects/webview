#!/usr/bin/env node
// verify-testdata：webview 测试数据生成器端到端验收原子（零外部租约依赖）。
//
// 场景 A：创建仓内自隔离会话（localinst）→ 用 eucli-testdata 灌入 showcase 预设并追加 custom-inject
//         → 拉起真实 dev-web-harness（真实 webview-backend.exe 与 Vite 开发收藏桥接）
//         → 经真实 WebSocket RPC 与开发桥接 HTTP 接口逐项核验 settings.json、collections.json、
//         注入项与 PNG 素材 → 停机核验端口关闭、哨兵主目录零越界与源码工作区零污染。
//
// 场景 B：用冻结异常样本反证：future-collections / corrupt-collections 必须被真实
//         开发收藏桥接拒绝，legacy-bookmarks 必须符合 migration.rs 输入契约；
//         corrupt-settings 必须让真实侧车显式报错且不静默覆盖损坏字节；
//         最后核验 eucli-testdata clean 的安全回收与非生成器目录拒绝。
//
// 协议对齐 backend-go/main.go 与 scripts/lib/dev-collections-bridge.mjs：
//   - dev 端点返回 { url, token, dataDir }，WebSocket 鉴权令牌来自该端点；
//   - 请求帧 { id, type: "request", method, params }；
//   - 响应帧 { id, type: "response", ok, result?, error? }；
//   - 收藏桥接接受 POST { method, params }，响应 { ok, result?, error? }。

import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createDevCollectionsBridge } from '../../../scripts/lib/dev-collections-bridge.mjs'
import {
  createSession,
  reserveLoopbackPort,
  samePath,
  waitForCondition,
} from '../../common/node-cdp/index.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SCRIPT_DIR = path.dirname(SCRIPT_PATH)
// 从 .dev-tools/general-verification-tools/verify-app-testdata/ 上溯 3 级即仓库根。
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const TESTDATA_CLI = path.join(REPO_ROOT, '.dev-tools', 'eucli-testdata', 'cli.mjs')
const HARNESS_SCRIPT = path.join(REPO_ROOT, 'scripts', 'dev-web-harness.mjs')

const IS_WINDOWS = process.platform === 'win32'
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const E2E_MARKER = 'verified-ok'
const E2E_GROUP_ID = 'custom-e2e-group'
const E2E_GROUP_NAME = '定向注入分组'
const E2E_ITEM_ID = 'custom-e2e-item'
const E2E_ITEM_NAME = '定向注入条目'
const E2E_ITEM_URL = 'https://custom.example/e2e'
const WALLPAPER_PRESET_COUNT = 2

const BACKEND_BUILD_TIMEOUT_MS = 180000
const COMMAND_TIMEOUT_MS = 120000
const DEV_ENDPOINT_TIMEOUT_MS = 60000
const DEV_ENDPOINT_REQUEST_TIMEOUT_MS = 5000
const RPC_CONNECT_TIMEOUT_MS = 10000
const RPC_REQUEST_TIMEOUT_MS = 10000
const SIDECAR_READY_TIMEOUT_MS = 20000

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

function log(message) {
  process.stdout.write(`[verify-testdata] ${message}\n`)
}

function warn(message) {
  process.stderr.write(`[verify-testdata] ${message}\n`)
}

function errorText(error) {
  return String(error?.message || error || '未知错误')
}

function compactOutput(text, limit = 3000) {
  const value = String(text || '').trim()
  return value.length > limit ? `${value.slice(0, limit)}…（已截断）` : value
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function runProcess(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: options.timeoutMs ?? COMMAND_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
    env: options.env ?? process.env,
  })
  if (result.error) throw new Error(`无法执行 ${command}：${errorText(result.error)}`)
  return result
}

export function parseJsonOutput(stdout, label = '命令输出') {
  const text = String(stdout ?? '').trim()
  assert(text !== '', `${label}为空，无法解析 JSON`)
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${label}不是合法 JSON：${errorText(error)}\n原文：${compactOutput(text)}`)
  }
}

function parseOptionalJson(stdout) {
  const text = String(stdout ?? '').trim()
  if (text === '') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function runTestdata(args, label, options = {}) {
  const result = runProcess(process.execPath, [TESTDATA_CLI, ...args], { timeoutMs: COMMAND_TIMEOUT_MS })
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(
      `${label}失败（退出码 ${result.status ?? 'null'}）：${compactOutput(result.stderr || result.stdout)}`,
    )
  }
  return {
    status: result.status,
    payload: options.allowFailure ? parseOptionalJson(result.stdout) : parseJsonOutput(result.stdout, label),
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
  }
}

// ---------------------------------------------------------------------------
// 可独立测试的断言与解析
// ---------------------------------------------------------------------------

export function assertHealthPayload(result, expectedDataDir) {
  assert(isPlainObject(result), 'reference.health 结果不是对象')
  assert(result.ok === true, `reference.health ok 应为 true，实际 ${String(result.ok)}`)
  assert(typeof result.time === 'string' && result.time.trim() !== '', 'reference.health time 必须是非空字符串')
  if (expectedDataDir !== undefined) {
    assert(
      samePath(result.dataDir, expectedDataDir),
      `reference.health dataDir 与隔离目录不一致：${String(result.dataDir)} ≠ ${String(expectedDataDir)}`,
    )
  }
  return { ok: result.ok, dataDir: result.dataDir, time: result.time }
}

export function assertSettingsPayload(result, expected) {
  assert(isPlainObject(result), 'reference.settings.get 结果不是对象')
  assert(
    result.schemaVersion === expected.schemaVersion,
    `settings schemaVersion 应为 ${expected.schemaVersion}，实际 ${String(result.schemaVersion)}`,
  )
  assert(
    result.dataVersion === expected.dataVersion,
    `settings dataVersion 应为 ${expected.dataVersion}，实际 ${String(result.dataVersion)}`,
  )
  assert(
    result.message === expected.message,
    `settings message 应为 ${expected.message}，实际 ${String(result.message)}`,
  )
  assert(
    typeof result.updatedAt === 'string' && result.updatedAt.trim() !== '',
    'settings updatedAt 必须是非空字符串',
  )
  return {
    schemaVersion: result.schemaVersion,
    dataVersion: result.dataVersion,
    message: result.message,
  }
}

export function assertWorkspacePayload(result, expected) {
  assert(isPlainObject(result), 'collections.workspace.get 结果不是对象')
  assert(
    result.schemaVersion === expected.schemaVersion,
    `收藏 schemaVersion 应为 ${expected.schemaVersion}，实际 ${String(result.schemaVersion)}`,
  )
  assert(
    result.dataVersion === expected.dataVersion,
    `收藏 dataVersion 应为 ${expected.dataVersion}，实际 ${String(result.dataVersion)}`,
  )
  for (const key of ['groups', 'items', 'containers']) {
    assert(Array.isArray(result[key]), `collections.workspace.get ${key} 必须是数组`)
  }
  assert(isPlainObject(result.desktop), 'collections.workspace.get desktop 必须是对象')
  assert(isPlainObject(result.uiState), 'collections.workspace.get uiState 必须是对象')

  const groupIds = new Set(result.groups.map((group) => group?.id))
  assert(groupIds.size === result.groups.length, '收藏分组标识不能重复')
  assert(
    groupIds.has(expected.showcaseGroupId),
    `缺少 showcase 分组：${expected.showcaseGroupId}`,
  )
  assert(groupIds.has(E2E_GROUP_ID), `缺少 custom-inject 分组：${E2E_GROUP_ID}`)
  assert(
    result.groups.some((group) => group?.id === E2E_GROUP_ID && group?.name === E2E_GROUP_NAME),
    `custom-inject 分组名称应为 ${E2E_GROUP_NAME}`,
  )
  assert(groupIds.has(result.uiState.groupId), `uiState.groupId 不存在：${String(result.uiState.groupId)}`)

  const itemIds = new Set(result.items.map((item) => item?.id))
  assert(itemIds.size === result.items.length, '收藏条目标识不能重复')
  assert(itemIds.has(expected.showcaseItemId), `缺少 showcase 条目：${expected.showcaseItemId}`)
  const injected = result.items.find((item) => item?.id === E2E_ITEM_ID)
  assert(injected !== undefined, `缺少 custom-inject 条目：${E2E_ITEM_ID}`)
  assert(injected.name === E2E_ITEM_NAME, `custom-inject 条目名称应为 ${E2E_ITEM_NAME}`)
  assert(injected.groupId === E2E_GROUP_ID, `custom-inject 条目分组应为 ${E2E_GROUP_ID}`)
  assert(
    injected.target?.kind === 'url' && injected.target?.url === E2E_ITEM_URL,
    `custom-inject 条目网址应为 ${E2E_ITEM_URL}`,
  )

  for (const container of result.containers) {
    assert(groupIds.has(container?.groupId), `收纳夹分组不存在：${String(container?.groupId)}`)
  }
  const wallpaper = result.desktop.wallpaper
  assert(isPlainObject(wallpaper), 'desktop.wallpaper 必须是对象')
  assert(Array.isArray(wallpaper.presets) && wallpaper.presets.length >= WALLPAPER_PRESET_COUNT, '壁纸预设数量不足')
  assert(
    wallpaper.presets.some((preset) => preset?.id === wallpaper.activeId),
    `desktop.wallpaper.activeId 不存在：${String(wallpaper.activeId)}`,
  )

  return {
    schemaVersion: result.schemaVersion,
    dataVersion: result.dataVersion,
    groups: result.groups.length,
    items: result.items.length,
    containers: result.containers.length,
    wallpapers: wallpaper.presets.length,
    uiStateGroupId: result.uiState.groupId,
  }
}

export function isPngBuffer(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length > PNG_SIGNATURE.length
    && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
}

// 收藏资产按 assets.rs 解析为 <dataDir>/assets/<assetId>。
export function assertPngAssetFiles(dataDir, assetIds) {
  assert(Array.isArray(assetIds) && assetIds.length > 0, '必须提供至少一个 PNG 资产标识')
  const files = []
  for (const assetId of assetIds) {
    assert(
      typeof assetId === 'string' && /^(icons|wallpapers)\/[0-9a-f]{40}\.png$/u.test(assetId),
      `资产标识不符合真实契约：${String(assetId)}`,
    )
    const filePath = path.join(dataDir, 'assets', ...assetId.split('/'))
    assert(fs.existsSync(filePath), `资产文件不存在：${filePath}`)
    const buffer = fs.readFileSync(filePath)
    assert(isPngBuffer(buffer), `资产文件不是合法 PNG：${filePath}`)
    files.push({ assetId, bytes: buffer.length })
  }
  return { count: files.length, files }
}

// 与 src-tauri/src/collections/migration.rs 相同：仅 http/https 且标题非空的旧书签可迁移。
export function inspectLegacyBookmarks(text) {
  let bookmarks
  try {
    bookmarks = JSON.parse(String(text ?? ''))
  } catch (error) {
    throw new Error(`旧版书签样本不是合法 JSON：${errorText(error)}`)
  }
  assert(Array.isArray(bookmarks), '旧版书签样本必须是数组')
  const valid = []
  const invalid = []
  for (const bookmark of bookmarks) {
    if (!isPlainObject(bookmark)) {
      invalid.push(bookmark)
      continue
    }
    let parsed = null
    try {
      parsed = new URL(String(bookmark.url ?? '').trim())
    } catch {
      parsed = null
    }
    const isHttp = parsed !== null && (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== ''
    const hasTitle = String(bookmark.title ?? '').trim() !== ''
    if (isHttp && hasTitle) valid.push(bookmark)
    else invalid.push(bookmark)
  }
  return { total: bookmarks.length, valid, invalid }
}

// ---------------------------------------------------------------------------
// 真实侧车 WebSocket RPC 客户端
// ---------------------------------------------------------------------------

class SidecarRpcClient {
  constructor(ws, timeoutMs) {
    this.ws = ws
    this.timeoutMs = timeoutMs
    this.pending = new Map()
    this.nextId = 1
    this.closed = false
    ws.addEventListener('message', (event) => this.handleMessage(event))
    ws.addEventListener('close', () => this.handleClose())
  }

  static connect(url, token, timeoutMs = RPC_CONNECT_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const target = `${url}?token=${encodeURIComponent(token)}`
      const ws = new WebSocket(target)
      let settled = false
      let timer = null

      const settle = (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        ws.removeEventListener('open', onOpen)
        ws.removeEventListener('error', onError)
        if (error) {
          try {
            ws.close()
          } catch {
            // 连接尚未建立时 close 可能失败，这里无需处理。
          }
          reject(error)
          return
        }
        resolve(new SidecarRpcClient(ws, RPC_REQUEST_TIMEOUT_MS))
      }
      const onOpen = () => settle(null)
      const onError = () => settle(new Error(`无法连接侧车 WebSocket：${url}`))

      timer = setTimeout(() => settle(new Error(`连接侧车 WebSocket 超时（${timeoutMs}ms）：${url}`)), timeoutMs)
      ws.addEventListener('open', onOpen)
      ws.addEventListener('error', onError)
    })
  }

  handleMessage(event) {
    const raw = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8')
    let frame = null
    try {
      frame = JSON.parse(raw)
    } catch {
      return
    }
    if (!isPlainObject(frame) || frame.type !== 'response' || typeof frame.id !== 'string') return
    const entry = this.pending.get(frame.id)
    if (!entry) return
    this.pending.delete(frame.id)
    clearTimeout(entry.timer)
    entry.resolve(frame)
  }

  handleClose() {
    this.closed = true
    const error = new Error('侧车 WebSocket 已关闭')
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }

  request(method, params = {}) {
    if (this.closed) return Promise.reject(new Error('侧车 WebSocket 已关闭'))
    const id = `verify-${this.nextId}`
    this.nextId += 1
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        reject(new Error(`RPC 超时（${this.timeoutMs}ms）：${method}`))
      }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.ws.send(JSON.stringify({ id, type: 'request', method, params }))
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new Error(`发送 RPC 失败：${errorText(error)}`))
      }
    })
  }

  close() {
    if (this.closed) return
    this.closed = true
    try {
      this.ws.close()
    } catch {
      // 已关闭的连接再次 close 可能失败，这里无需处理。
    }
    this.handleClose()
  }
}

async function requestOk(rpc, method, params, label) {
  const frame = await rpc.request(method, params)
  if (frame.ok !== true) {
    const message = frame.error?.message || '(无错误信息)'
    throw new Error(`${label} 返回错误：${message}`)
  }
  return frame.result
}

// ---------------------------------------------------------------------------
// 记录与报告
// ---------------------------------------------------------------------------

const checks = []

function recordCheck(name, detail) {
  checks.push({ name, detail })
  log(`PASS ${name}：${JSON.stringify(detail)}`)
}

// ---------------------------------------------------------------------------
// 场景 A：仓内自隔离会话 + dev-web-harness + 真实侧车 IPC 与开发收藏桥接
// ---------------------------------------------------------------------------

function generateManagedFixtures(dataDir) {
  const preset = runTestdata(
    ['generate', '--out', dataDir, '--preset', 'showcase', '--json'],
    'showcase 批次生成',
  )
  assert(preset.payload.ok === true, 'showcase 批次未返回 ok: true')
  assert(Array.isArray(preset.payload.topics), 'showcase 批次缺少 topics')
  assert(preset.payload.topics.includes('collections-showcase'), 'showcase 未展开收藏展示主题')

  const customSpec = {
    settings: { message: E2E_MARKER },
    collections: {
      groups: [{ id: E2E_GROUP_ID, name: E2E_GROUP_NAME }],
      items: [
        {
          id: E2E_ITEM_ID,
          name: E2E_ITEM_NAME,
          url: E2E_ITEM_URL,
          groupId: E2E_GROUP_ID,
        },
      ],
    },
  }
  const append = runTestdata(
    [
      'generate',
      '--out',
      dataDir,
      '--append',
      '--topics',
      'custom-inject',
      '--custom-json',
      JSON.stringify(customSpec),
      '--json',
    ],
    'custom-inject 追加批次生成',
  )
  assert(append.payload.ok === true, 'custom-inject 追加批次未返回 ok: true')
  assert(append.payload.reused === true, 'custom-inject 追加批次未复用已有基底')
  return { preset: preset.payload, append: append.payload }
}

// 开发收藏桥接的存储文件是 dev-collections-workspace.json；其文档结构与
// Rust CollectionsDoc 完全一致，因此把生成产物按桥接存储契约落一份副本。
function prepareDevBridgeStore(dataDir) {
  const source = path.join(dataDir, 'collections.json')
  assert(fs.existsSync(source), `生成产物缺少 collections.json：${source}`)
  fs.copyFileSync(source, path.join(dataDir, 'dev-collections-workspace.json'))
}

async function waitForDevEndpoint(port, expectedDataDir, harnessProc) {
  return waitForCondition(
    'dev-web 开发端点',
    async () => {
      if (harnessProc.exited()) {
        throw new Error(`dev-web-harness 提前退出：\n${harnessProc.stderr() || harnessProc.stdout()}`)
      }
      let response
      try {
        response = await fetch(`http://127.0.0.1:${port}/__webview_dev_endpoint`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(DEV_ENDPOINT_REQUEST_TIMEOUT_MS),
        })
      } catch {
        return null
      }
      if (response.status !== 200) {
        throw new Error(`开发端点状态码应为 200，实际 ${response.status}`)
      }
      const cacheControl = String(response.headers.get('cache-control') || '')
      assert(cacheControl.toLowerCase().includes('no-store'), `开发端点 Cache-Control 缺少 no-store：${cacheControl || '(空)'}`)
      const payload = await response.json()
      const url = String(payload?.url || '').trim()
      const token = String(payload?.token || '').trim()
      const dataDir = String(payload?.dataDir || '').trim()
      assert(url.startsWith('ws://127.0.0.1:'), `开发端点 url 不是本机 WebSocket 地址：${url || '(空)'}`)
      assert(token !== '', '开发端点 token 为空')
      assert(samePath(dataDir, expectedDataDir), `开发端点 dataDir 与隔离目录不一致：${dataDir} ≠ ${expectedDataDir}`)
      return { url, token, dataDir, cacheControl }
    },
    { timeoutMs: DEV_ENDPOINT_TIMEOUT_MS, intervalMs: 250 },
  )
}

async function requestWorkspace(port) {
  const response = await fetch(`http://127.0.0.1:${port}/__webview_dev_collections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'collections.workspace.get', params: {} }),
    signal: AbortSignal.timeout(RPC_REQUEST_TIMEOUT_MS),
  })
  assert(response.status === 200, `开发收藏桥接状态码应为 200，实际 ${response.status}`)
  const payload = await response.json()
  assert(payload?.ok === true, `开发收藏桥接返回错误：${compactOutput(JSON.stringify(payload))}`)
  return payload.result
}

function collectPngAssetIds(workspace) {
  const assetIds = []
  for (const item of workspace.items) {
    if (item?.icon?.kind === 'image') assetIds.push(item.icon.assetId)
  }
  for (const preset of workspace.desktop?.wallpaper?.presets ?? []) {
    assetIds.push(preset.assetId)
  }
  return [...new Set(assetIds)]
}

async function runManagedScenario(session, backendExe) {
  const managedDataDir = path.join(session.dataDir, 'managed')
  fs.mkdirSync(managedDataDir, { recursive: true })
  const fixtures = generateManagedFixtures(managedDataDir)
  prepareDevBridgeStore(managedDataDir)
  recordCheck('generate-fixtures', {
    presetTopics: fixtures.preset.topics,
    appendTopics: fixtures.append.topics,
    batchPrefix: fixtures.preset.batchPrefix,
  })

  const webPort = session.trackPort(await reserveLoopbackPort())
  const viteCacheDir = path.join(session.tempDir, 'vite-cache')
  const harnessProc = session.spawn(
    'dev-web-harness',
    process.execPath,
    [
      HARNESS_SCRIPT,
      '--web-port',
      String(webPort),
      '--data-dir',
      managedDataDir,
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

  try {
    const endpoint = await waitForDevEndpoint(webPort, managedDataDir, harnessProc)
    const backendPort = Number(new URL(endpoint.url).port)
    if (Number.isInteger(backendPort) && backendPort > 0) session.trackPort(backendPort)
    recordCheck('dev-endpoint', { url: endpoint.url, dataDir: endpoint.dataDir, webPort })

    const rpc = await SidecarRpcClient.connect(endpoint.url, endpoint.token)
    try {
      const health = await requestOk(rpc, 'reference.health', {}, 'reference.health')
      recordCheck('reference.health', assertHealthPayload(health, managedDataDir))

      const settings = await requestOk(rpc, 'reference.settings.get', {}, 'reference.settings.get')
      recordCheck(
        'reference.settings.get',
        assertSettingsPayload(settings, {
          schemaVersion: fixtures.preset.contract.go.schemaVersion,
          dataVersion: fixtures.preset.contract.go.dataVersion,
          message: E2E_MARKER,
        }),
      )
    } finally {
      rpc.close()
    }

    const workspace = await requestWorkspace(webPort)
    const workspaceSummary = assertWorkspacePayload(workspace, {
      schemaVersion: fixtures.preset.contract.collections.schemaVersion,
      dataVersion: fixtures.preset.contract.collections.dataVersion,
      showcaseGroupId: `group-${fixtures.preset.batchPrefix}-work`,
      showcaseItemId: `item-${fixtures.preset.batchPrefix}-docs`,
    })
    recordCheck('collections.workspace.get', workspaceSummary)

    const assets = assertPngAssetFiles(managedDataDir, collectPngAssetIds(workspace))
    recordCheck('png-assets', assets)
  } finally {
    await harnessProc.stop()
  }
}

// ---------------------------------------------------------------------------
// 场景 B：冻结异常样本反证与 clean 安全回收
// ---------------------------------------------------------------------------

function assertDevBridgeRejectsCollectionsFile(sourcePath, label) {
  const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webview-verify-testdata-bridge-'))
  let rejection = null
  try {
    fs.copyFileSync(sourcePath, path.join(bridgeDir, 'dev-collections-workspace.json'))
    try {
      createDevCollectionsBridge({ dataDir: bridgeDir })
    } catch (error) {
      rejection = error
    }
  } finally {
    fs.rmSync(bridgeDir, { recursive: true, force: true })
  }
  assert(rejection !== null, `${label} 未被真实开发收藏桥接拒绝`)
  return errorText(rejection)
}

function parseReadyUrl(stdoutText) {
  for (const rawLine of String(stdoutText || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    try {
      const frame = JSON.parse(line)
      if (frame?.type === 'ready') {
        const url = String(frame?.ipc?.url || '').trim()
        if (url.startsWith('ws://127.0.0.1:')) return url
      }
    } catch {
      // Ignore non-JSON output.
    }
  }
  return null
}

async function assertCorruptSettingsRejected(session, backendExe, dataDir) {
  const settingsPath = path.join(dataDir, 'settings.json')
  const originalBytes = fs.readFileSync(settingsPath)
  const token = crypto.randomBytes(32).toString('hex')

  const sidecarProc = session.spawn(
    'sidecar-corrupt-settings',
    backendExe,
    ['-data-dir', dataDir, '-token', token, '-port', '0'],
    {
      cwd: REPO_ROOT,
      env: session.isolatedEnv(),
    },
  )

  let frame = null
  let rpc = null
  try {
    const readyUrl = await waitForCondition(
      'corrupt-settings 侧车 ready 帧',
      () => {
        if (sidecarProc.exited()) {
          throw new Error(`侧车提前退出：\n${sidecarProc.stderr() || sidecarProc.stdout()}`)
        }
        return parseReadyUrl(sidecarProc.stdout())
      },
      { timeoutMs: SIDECAR_READY_TIMEOUT_MS, intervalMs: 100 },
    )
    const port = Number(new URL(readyUrl).port)
    if (Number.isInteger(port) && port > 0) session.trackPort(port)

    rpc = await SidecarRpcClient.connect(readyUrl, token)
    await requestOk(rpc, 'reference.health', {}, 'reference.health（corrupt-settings）')
    frame = await rpc.request('reference.settings.get', {})
  } catch (error) {
    const stderr = sidecarProc.stderr()
    throw new Error(`${errorText(error)}${stderr ? `\n侧车 stderr：${compactOutput(stderr)}` : ''}`)
  } finally {
    if (rpc) rpc.close()
    await sidecarProc.stop()
  }

  assert(frame?.ok === false, 'corrupt-settings 下 reference.settings.get 必须显式返回错误')
  const message = String(frame?.error?.message || '').trim()
  assert(message !== '', 'corrupt-settings 下 reference.settings.get 错误缺少 message')
  assert(
    /JSON|invalid|unexpected/iu.test(message),
    `corrupt-settings 错误文案未指向 JSON 解析失败：${message}`,
  )

  const afterBytes = fs.readFileSync(settingsPath)
  assert(afterBytes.equals(originalBytes), 'corrupt-settings 的损坏字节被侧车静默覆盖')
  return { message, bytes: originalBytes.length }
}

async function runLegacyScenario(session, backendExe) {
  const outDir = path.join(session.tempDir, 'legacy')
  const generated = runTestdata(
    ['generate', '--out', outDir, '--topics', 'corrupt-and-legacy', '--json'],
    'corrupt-and-legacy 生成',
  )
  assert(generated.payload.ok === true, 'corrupt-and-legacy 生成未返回 ok: true')
  for (const variant of ['future-collections', 'corrupt-collections', 'legacy-bookmarks', 'corrupt-settings']) {
    assert(fs.existsSync(path.join(outDir, variant)), `缺少冻结变体目录：${variant}`)
  }
  recordCheck('legacy-generate', {
    topics: generated.payload.topics,
    variants: generated.payload.counts?.['corrupt-and-legacy']?.variants,
  })

  const futureDir = path.join(outDir, 'future-collections')
  const futureText = fs.readFileSync(path.join(futureDir, 'collections.json'), 'utf8')
  const futureDoc = JSON.parse(futureText)
  assert(futureDoc.dataVersion === 999, `future-collections dataVersion 应为 999，实际 ${futureDoc.dataVersion}`)
  const futureRejection = assertDevBridgeRejectsCollectionsFile(
    path.join(futureDir, 'collections.json'),
    'future-collections',
  )
  assert(/版本不受支持/u.test(futureRejection), `future-collections 拒绝文案异常：${futureRejection}`)
  recordCheck('future-collections-rejected', { message: futureRejection })

  const corruptCollectionsDir = path.join(outDir, 'corrupt-collections')
  const corruptRejection = assertDevBridgeRejectsCollectionsFile(
    path.join(corruptCollectionsDir, 'collections.json'),
    'corrupt-collections',
  )
  assert(/不可用/u.test(corruptRejection), `corrupt-collections 拒绝文案异常：${corruptRejection}`)
  recordCheck('corrupt-collections-rejected', { message: corruptRejection })

  const legacyInspection = inspectLegacyBookmarks(
    fs.readFileSync(path.join(outDir, 'legacy-bookmarks', 'bookmarks.json'), 'utf8'),
  )
  assert(legacyInspection.total === 3, `legacy-bookmarks 样本应有 3 条，实际 ${legacyInspection.total}`)
  assert(legacyInspection.valid.length === 2, `legacy-bookmarks 合法条目应为 2，实际 ${legacyInspection.valid.length}`)
  assert(legacyInspection.invalid.length === 1, 'legacy-bookmarks 应包含 1 条被迁移器跳过的非法网址')
  recordCheck('legacy-bookmarks-contract', {
    total: legacyInspection.total,
    valid: legacyInspection.valid.length,
    invalid: legacyInspection.invalid.length,
  })

  const corrupt = await assertCorruptSettingsRejected(session, backendExe, path.join(outDir, 'corrupt-settings'))
  recordCheck('corrupt-settings-rejected', corrupt)

  const cleaned = runTestdata(['clean', '--out', outDir, '--json'], '测试数据清理')
  assert(cleaned.payload.ok === true, 'eucli-testdata clean 未返回 ok: true')
  assert(cleaned.payload.removed === true, 'eucli-testdata clean 未返回 removed: true')
  assert(!fs.existsSync(outDir), `eucli-testdata clean 后目录仍然存在：${outDir}`)
  recordCheck('clean-removed', { outDir, removed: cleaned.payload.removed })

  const plainDir = path.join(session.tempDir, 'plain-dir')
  const keepPath = path.join(plainDir, 'keep.txt')
  fs.mkdirSync(plainDir, { recursive: true })
  fs.writeFileSync(keepPath, 'keep')
  const refused = runTestdata(
    ['clean', '--out', plainDir, '--json'],
    '非生成器目录清理',
    { allowFailure: true },
  )
  assert(refused.status === 1, `非生成器目录 clean 应失败，实际退出码 ${refused.status ?? 'null'}`)
  assert(fs.readFileSync(keepPath, 'utf8') === 'keep', '非生成器目录内容被破坏')
  recordCheck('clean-refused-plain-dir', { status: refused.status })
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

async function main() {
  const startedAt = Date.now()
  const session = createSession('webview-verify-testdata', { repoRoot: REPO_ROOT })
  let keepOnFailure = false

  try {
    log(`隔离会话：${session.id}（目录 ${session.rootDir}）`)

    const exeName = IS_WINDOWS ? 'webview-backend.exe' : 'webview-backend'
    const backendExe = path.join(session.tempDir, exeName)
    log('现场编译最新 backend-go 侧车到隔离临时目录…')
    const build = spawnSync('go', ['-C', 'backend-go', 'build', '-o', backendExe, '.'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      windowsHide: true,
      timeout: BACKEND_BUILD_TIMEOUT_MS,
      env: process.env,
    })
    if (build.error) throw new Error(`无法执行 go 编译：${errorText(build.error)}`)
    if (build.status !== 0) throw new Error(`go build 失败（退出码 ${build.status ?? 'null'}）`)
    assert(fs.existsSync(backendExe) && fs.statSync(backendExe).size > 0, `go build 未产出有效侧车：${backendExe}`)
    recordCheck('backend-build', { backendExe })

    await runManagedScenario(session, backendExe)
    await runLegacyScenario(session, backendExe)

    await session.stopAll()
    await session.assertTrackedPortsClosed()
    session.assertSentinelClean('verify-testdata')
    session.assertWorkspaceClean('verify-testdata')
    recordCheck('isolation-and-workspace-clean', { sessionId: session.id })

    log(`PASS：verify-testdata 全部 ${checks.length} 项检查通过（总耗时 ${Date.now() - startedAt}ms）`)
    return 0
  } catch (error) {
    keepOnFailure = true
    warn(`失败：${errorText(error)}`)
    warn(`调试日志目录：${session.logsDir}`)
    return 1
  } finally {
    await session.close({ keepDir: keepOnFailure, verifyPorts: false })
  }
}

const invokedUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
const isMain = IS_WINDOWS
  ? invokedUrl.toLowerCase() === import.meta.url.toLowerCase()
  : invokedUrl === import.meta.url

if (isMain) {
  main().then((code) => {
    process.exitCode = code
  })
}
