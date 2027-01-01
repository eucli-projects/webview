// 开发期收藏桥接：只由 Vite `configureServer` 装载，绝不进入正式构建产物。
//
// 把前端真实调用的 `collections.*` 方法落到租约隔离目录下的
// `dev-collections-workspace.json`，返回结构与 Rust 版收藏引擎的
// `WorkspaceView` / `CollectionsHealth` / `IdentityInfo[]` 保持一致。

import fs from 'node:fs'
import path from 'node:path'
import { clearUnusedSite, createLoginSpace, listLoginSpaces, removeLoginSpace, resolveLoginSpace, saveLoginSpace } from './dev-login-spaces.mjs'

const STORE_FILE_NAME = 'dev-collections-workspace.json'
const SEED_COLLECTIONS_FILE_NAME = 'collections.json'
const MAX_REQUEST_BYTES = 4 * 1024 * 1024
const SCHEMA_VERSION = 1
const DATA_VERSION = 2
const DEFAULT_ICON_LAYOUT = { rowGap: 0, columnGap: 0, iconScale: 0.75 }
const MAX_LAYOUT_COORD = 2000
const MAX_GROUP_NAME_CHARS = 40
const MAX_ITEM_NAME_CHARS = 80
const MAX_CONTAINER_NAME_CHARS = 80

class BridgeError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BridgeError'
  }
}

function fail(message) {
  throw new BridgeError(message)
}

function asObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} 必须是对象`)
  return value
}

function trimText(value, maxChars) {
  return String(value ?? '').trim().slice(0, maxChars)
}

function safeId(value, maxChars) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, maxChars)
}

function nowText() {
  return new Date().toISOString()
}

function normalizeLayout(value, label) {
  if (value === null || value === undefined) return undefined
  const layout = asObject(value, label)
  const x = Number(layout.x)
  const y = Number(layout.y)
  if (!Number.isInteger(x) || x < 0 || x > MAX_LAYOUT_COORD) fail(`${label}.x 必须是 0 到 ${MAX_LAYOUT_COORD} 的整数`)
  if (!Number.isInteger(y) || y < 0 || y > MAX_LAYOUT_COORD) fail(`${label}.y 必须是 0 到 ${MAX_LAYOUT_COORD} 的整数`)
  return { x, y }
}

function normalizeIcon(value, label) {
  if (value === null || value === undefined) return undefined
  const icon = asObject(value, label)
  const kind = trimText(icon.kind, 16).toLowerCase()
  if (kind === 'color') {
    const color = trimText(icon.color, 32)
    if (!color) fail(`${label}.color 不能为空`)
    return { kind, color }
  }
  if (kind === 'image') fail(`${label}：开发桥接不支持图片图标，请使用颜色图标或留空`)
  fail(`${label}.kind 不受支持：${kind || '(空)'}`)
}

function normalizeUrlTarget(value) {
  const target = asObject(value, 'item.target')
  const kind = trimText(target.kind, 16).toLowerCase()
  const url = trimText(target.url, 2048)
  if (kind !== 'url') fail('item.target.kind 必须是 url')
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    fail('item.target.url 必须是有效的 http 或 https 网址')
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    fail('item.target.url 必须是有效的 http 或 https 网址')
  }
  return { kind, url }
}

function nextPageOrder(workspace, groupId) {
  let maxOrder = -1
  for (const item of workspace.items) {
    if (item.groupId === groupId && item.pageOrder > maxOrder) maxOrder = item.pageOrder
  }
  for (const container of workspace.containers) {
    if (container.groupId === groupId && container.pageOrder > maxOrder) maxOrder = container.pageOrder
  }
  return maxOrder + 1
}

function renumberPageOrder(workspace, groupId) {
  const entries = [
    ...workspace.items
      .filter(item => item.groupId === groupId && !item.containerId)
      .map((item, index) => ({ kind: 'item', index, pageOrder: item.pageOrder })),
    ...workspace.containers
      .filter(container => container.groupId === groupId)
      .map((container, index) => ({ kind: 'container', index, pageOrder: container.pageOrder })),
  ]
  entries.sort((left, right) => left.pageOrder - right.pageOrder || left.index - right.index)
  entries.forEach((entry, order) => {
    if (entry.kind === 'item') workspace.items[entry.index].pageOrder = order
    else workspace.containers[entry.index].pageOrder = order
  })
}

function repairUiStateSelection(doc) {
  const current = doc.uiState.groupId
  if (current && doc.workspace.groups.some(group => group.id === current)) return
  doc.uiState.groupId = doc.workspace.groups[0]?.id || ''
}

function findContainer(workspace, containerId) {
  return workspace.containers.find(container => container.id === containerId)
}

function normalizeLoadedDoc(value) {
  const doc = asObject(value, '工作区数据')
  if (doc.schemaVersion !== SCHEMA_VERSION || doc.dataVersion !== DATA_VERSION) {
    fail(`工作区数据版本不受支持（schema ${doc.schemaVersion} / data ${doc.dataVersion}）`)
  }
  const workspace = asObject(doc.workspace, '工作区数据.workspace')
  if (!Array.isArray(workspace.groups) || !Array.isArray(workspace.items) || !Array.isArray(workspace.containers)) {
    fail('工作区数据缺少 groups / items / containers 数组')
  }
  const desktop = asObject(workspace.desktop, '工作区数据.workspace.desktop')
  desktop.iconLayout = desktop.iconLayout && typeof desktop.iconLayout === 'object'
    ? desktop.iconLayout
    : { ...DEFAULT_ICON_LAYOUT }
  doc.uiState = doc.uiState && typeof doc.uiState === 'object' ? doc.uiState : { groupId: '' }
  doc.uiState.groupId = String(doc.uiState.groupId || '')
  return doc
}

function createInitialDoc() {
  return {
    schemaVersion: SCHEMA_VERSION,
    dataVersion: DATA_VERSION,
    workspace: {
      groups: [],
      items: [],
      containers: [],
      desktop: { iconLayout: { ...DEFAULT_ICON_LAYOUT } },
    },
    uiState: { groupId: '' },
    updatedAt: nowText(),
  }
}

function createWorkspaceStore(dataDir) {
  const storePath = path.join(dataDir, STORE_FILE_NAME)
  const seedPath = path.join(dataDir, SEED_COLLECTIONS_FILE_NAME)
  let doc = load()

  function load() {
    if (!fs.existsSync(storePath)) {
      if (fs.existsSync(seedPath)) {
        const seedText = fs.readFileSync(seedPath, 'utf8')
        try {
          const seeded = normalizeLoadedDoc(JSON.parse(seedText))
          persist(seeded)
          return seeded
        } catch (error) {
          fail(`开发收藏初始数据不可用（${seedPath}）：${error.message}`)
        }
      }
      const initial = createInitialDoc()
      persist(initial)
      return initial
    }
    const text = fs.readFileSync(storePath, 'utf8')
    try {
      return normalizeLoadedDoc(JSON.parse(text))
    } catch (error) {
      fail(`开发收藏数据不可用（${storePath}）：${error.message}`)
    }
  }

  function persist(nextDoc) {
    nextDoc.updatedAt = nowText()
    const tmpPath = `${storePath}.tmp`
    fs.writeFileSync(tmpPath, `${JSON.stringify(nextDoc, null, 2)}\n`, 'utf8')
    fs.renameSync(tmpPath, storePath)
  }

  function view() {
    return {
      schemaVersion: doc.schemaVersion,
      dataVersion: doc.dataVersion,
      groups: doc.workspace.groups,
      items: doc.workspace.items,
      containers: doc.workspace.containers,
      desktop: doc.workspace.desktop,
      uiState: doc.uiState,
    }
  }

  function mutate(mutator) {
    // 与 Rust 写事务一致：在副本上变更，成功后才原子落盘并替换内存事实源。
    const next = structuredClone(doc)
    mutator(next)
    repairUiStateSelection(next)
    persist(next)
    doc = next
    return view()
  }

  return { storePath, view, mutate, identities: () => listLoginSpaces(doc) }
}

function addGroup(store, params) {
  const payload = asObject(params, 'params')
  const input = asObject(payload.group, 'group')
  const id = safeId(input.id, 32) || `group-${Date.now()}`
  const name = trimText(input.name, MAX_GROUP_NAME_CHARS)
  if (!name) fail('分组名称不能为空')
  return store.mutate(doc => {
    if (doc.workspace.groups.some(group => group.id === id)) fail(`分组已存在：${id}`)
    doc.workspace.groups.push({ id, name })
  })
}

function updateGroup(store, params) {
  const payload = asObject(params, 'params')
  const input = asObject(payload.group, 'group')
  const id = safeId(input.id, 32)
  const name = trimText(input.name, MAX_GROUP_NAME_CHARS)
  if (!id) fail('分组标识不能为空')
  if (!name) fail('分组名称不能为空')
  return store.mutate(doc => {
    const group = doc.workspace.groups.find(current => current.id === id)
    if (!group) fail(`分组不存在：${id}`)
    group.name = name
  })
}

function removeGroup(store, params) {
  const payload = asObject(params, 'params')
  const id = safeId(payload.id, 32)
  if (!id) fail('分组标识不能为空')
  return store.mutate(doc => {
    const index = doc.workspace.groups.findIndex(group => group.id === id)
    if (index < 0) fail(`分组不存在：${id}`)
    doc.workspace.groups.splice(index, 1)
    const targetGroupId = doc.workspace.groups[0]?.id || ''
    const movedCount = doc.workspace.items.filter(item => item.groupId === id).length
      + doc.workspace.containers.filter(container => container.groupId === id).length
    if (!targetGroupId && movedCount > 0) fail('不能删除最后一个非空分组')
    let nextOrder = nextPageOrder(doc.workspace, targetGroupId)
    const now = Date.now()
    const nowIso = nowText()
    for (const item of doc.workspace.items) {
      if (item.groupId !== id) continue
      item.groupId = targetGroupId
      item.pageOrder = nextOrder
      item.containerId = undefined
      item.containerLayout = undefined
      item.layout = undefined
      item.updatedAt = nowIso
      item.updatedAtMs = now
      nextOrder += 1
    }
    for (const container of doc.workspace.containers) {
      if (container.groupId !== id) continue
      container.groupId = targetGroupId
      container.pageOrder = nextOrder
      container.layout = undefined
      container.updatedAt = nowIso
      container.updatedAtMs = now
      nextOrder += 1
    }
    if (targetGroupId) renumberPageOrder(doc.workspace, targetGroupId)
  })
}

function saveGroupOrder(store, params) {
  const payload = asObject(params, 'params')
  const rawOrder = payload.groupOrder
  if (!Array.isArray(rawOrder)) fail('groupOrder 必须是数组')
  return store.mutate(doc => {
    if (rawOrder.length !== doc.workspace.groups.length) fail('groupOrder 必须恰好包含全部一次')
    const ordered = []
    const seen = new Set()
    for (const raw of rawOrder) {
      const id = String(raw ?? '').trim()
      if (!id) fail('groupOrder 分组标识不能为空')
      if (seen.has(id)) fail(`groupOrder 分组重复：${id}`)
      const group = doc.workspace.groups.find(current => current.id === id)
      if (!group) fail(`groupOrder 分组不存在：${id}`)
      seen.add(id)
      ordered.push(group)
    }
    doc.workspace.groups = ordered
  })
}

function normalizeItemInput(input, doc, allowNewId) {
  const now = Date.now()
  const nowIso = nowText()
  const id = String(input.id ?? '').trim() || (allowNewId ? `${now}` : '')
  if (!id) fail('条目标识不能为空')
  const target = normalizeUrlTarget(input.target)
  let name = trimText(input.name, MAX_ITEM_NAME_CHARS)
  if (!name) name = trimText(new URL(target.url).hostname, MAX_ITEM_NAME_CHARS)
  if (!name || name === '.') fail('条目名称不能为空')
  const groupId = String(input.groupId ?? '').trim()
  if (!doc.workspace.groups.some(group => group.id === groupId)) fail(`有效分组标识不能为空：${groupId}`)
  const containerId = String(input.containerId ?? '').trim()
  if (containerId) {
    const container = findContainer(doc.workspace, containerId)
    if (!container) fail(`收纳夹不存在：${containerId}`)
    if (container.groupId !== groupId) fail(`收纳夹分组不匹配：${containerId}`)
  }
  const layout = normalizeLayout(input.layout, 'item.layout')
  const containerLayout = normalizeLayout(input.containerLayout, 'item.containerLayout')
  if (!containerId && containerLayout) fail('item.containerLayout 需要 containerId')
  const item = {
    id,
    name,
    target,
    groupId,
    pageOrder: nextPageOrder(doc.workspace, groupId),
    createdAt: String(input.createdAt ?? '').trim() || nowIso,
    updatedAt: String(input.updatedAt ?? '').trim() || nowIso,
    createdAtMs: Number.isInteger(input.createdAtMs) && input.createdAtMs > 0 ? input.createdAtMs : now,
    updatedAtMs: Number.isInteger(input.updatedAtMs) && input.updatedAtMs > 0 ? input.updatedAtMs : now,
  }
  if (containerId) item.containerId = containerId
  if (layout) item.layout = layout
  if (containerLayout) item.containerLayout = containerLayout
  const previous = allowNewId ? undefined : doc.workspace.items.find(current => current.id === id)
  const browserSpaceId = resolveLoginSpace(doc, input, item, previous)
  if (browserSpaceId) item.browserSpaceId = browserSpaceId
  const icon = normalizeIcon(input.icon, 'item.icon')
  if (icon) item.icon = icon
  return item
}

function addItem(store, params) {
  const payload = asObject(params, 'params')
  const input = asObject(payload.item, 'item')
  return store.mutate(doc => {
    const item = normalizeItemInput(input, doc, true)
    if (doc.workspace.items.some(current => current.id === item.id)) fail(`条目已存在：${item.id}`)
    doc.workspace.items.push(item)
  })
}

function updateItem(store, params) {
  const payload = asObject(params, 'params')
  const input = asObject(payload.item, 'item')
  return store.mutate(doc => {
    const next = normalizeItemInput(input, doc, false)
    const index = doc.workspace.items.findIndex(item => item.id === next.id)
    if (index < 0) fail(`条目不存在：${next.id}`)
    const existing = doc.workspace.items[index]
    next.createdAt = existing.createdAt
    next.createdAtMs = existing.createdAtMs
    if (next.groupId === existing.groupId) {
      next.pageOrder = existing.pageOrder
      if (next.containerId === undefined) next.containerId = existing.containerId
      if (!next.layout) next.layout = existing.layout
      if (!next.containerLayout) next.containerLayout = existing.containerLayout
    }
    doc.workspace.items[index] = next
  })
}

function addIdentity(store, params) {
  const { id, name } = asObject(params, 'params')
  return store.mutate(doc => {
    const source = doc.workspace.items.find(item => item.id === id)
    if (!source) fail(`条目不存在：${id}`)
    const now = Date.now()
    let serial = 1
    while (doc.workspace.items.some(item => item.id === `${now}-identity-${serial}`)) serial++
    doc.workspace.items.push(normalizeItemInput({
      id: `${now}-identity-${serial}`, target: source.target, groupId: source.groupId, icon: source.icon,
      name: trimText(name, MAX_ITEM_NAME_CHARS) || `${source.name} · 新身份`, independentBrowserSpace: true,
    }, doc, true))
  })
}

function removeItem(store, params) {
  const payload = asObject(params, 'params')
  const id = String(payload.id ?? '').trim()
  if (!id) fail('条目标识不能为空')
  return store.mutate(doc => {
    const index = doc.workspace.items.findIndex(item => item.id === id)
    if (index < 0) fail(`条目不存在：${id}`)
    const [removed] = doc.workspace.items.splice(index, 1)
    if (payload.deleteBrowserSpace) clearUnusedSite(doc, removed.browserSpaceId)
  })
}

function normalizeContainerInput(input, doc, allowNewId) {
  const now = Date.now()
  const nowIso = nowText()
  const id = String(input.id ?? '').trim() || (allowNewId ? `container-${now}` : '')
  if (!id) fail('收纳夹标识不能为空')
  const name = trimText(input.name, MAX_CONTAINER_NAME_CHARS)
  if (!name) fail('收纳夹名称不能为空')
  const groupId = String(input.groupId ?? '').trim()
  if (!doc.workspace.groups.some(group => group.id === groupId)) fail(`有效分组标识不能为空：${groupId}`)
  const container = {
    id,
    name,
    groupId,
    pageOrder: nextPageOrder(doc.workspace, groupId),
    createdAt: String(input.createdAt ?? '').trim() || nowIso,
    updatedAt: String(input.updatedAt ?? '').trim() || nowIso,
    createdAtMs: Number.isInteger(input.createdAtMs) && input.createdAtMs > 0 ? input.createdAtMs : now,
    updatedAtMs: Number.isInteger(input.updatedAtMs) && input.updatedAtMs > 0 ? input.updatedAtMs : now,
  }
  const layout = normalizeLayout(input.layout, 'container.layout')
  if (layout) container.layout = layout
  return container
}

function addContainer(store, params) {
  const payload = asObject(params, 'params')
  const input = asObject(payload.container, 'container')
  return store.mutate(doc => {
    const container = normalizeContainerInput(input, doc, true)
    if (doc.workspace.containers.some(current => current.id === container.id)) fail(`收纳夹已存在：${container.id}`)
    doc.workspace.containers.push(container)
  })
}

function updateContainer(store, params) {
  const payload = asObject(params, 'params')
  const input = asObject(payload.container, 'container')
  return store.mutate(doc => {
    const next = normalizeContainerInput(input, doc, false)
    const index = doc.workspace.containers.findIndex(container => container.id === next.id)
    if (index < 0) fail(`收纳夹不存在：${next.id}`)
    const existing = doc.workspace.containers[index]
    next.createdAt = existing.createdAt
    next.createdAtMs = existing.createdAtMs
    next.groupId = existing.groupId
    next.pageOrder = existing.pageOrder
    if (!next.layout) next.layout = existing.layout
    doc.workspace.containers[index] = next
  })
}

function removeContainer(store, params) {
  const payload = asObject(params, 'params')
  const id = String(payload.id ?? '').trim()
  if (!id) fail('收纳夹标识不能为空')
  return store.mutate(doc => {
    const index = doc.workspace.containers.findIndex(container => container.id === id)
    if (index < 0) fail(`收纳夹不存在：${id}`)
    doc.workspace.containers.splice(index, 1)
    const now = Date.now()
    const nowIso = nowText()
    for (const item of doc.workspace.items) {
      if (item.containerId !== id) continue
      item.containerId = undefined
      item.containerLayout = undefined
      item.updatedAt = nowIso
      item.updatedAtMs = now
    }
  })
}

function saveDesktopLayouts(store, params) {
  const payload = asObject(params, 'params')
  const groupId = String(payload.groupId ?? '').trim()
  if (!groupId) fail('分组标识不能为空')
  const patches = payload.items
  if (!Array.isArray(patches)) fail('items 必须是数组')
  if (patches.length === 0) return store.view()
  return store.mutate(doc => {
    if (!doc.workspace.groups.some(group => group.id === groupId)) fail(`分组不存在：${groupId}`)
    const updates = patches.map(patch => {
      const entry = asObject(patch, '桌面布局补丁')
      const kind = trimText(entry.kind, 16).toLowerCase()
      const id = String(entry.id ?? '').trim()
      if ((kind !== 'item' && kind !== 'container') || !id) fail('桌面布局补丁需要合法的 kind 与 id')
      return { kind, id, layout: normalizeLayout(entry.layout, '桌面布局补丁.layout') }
    })
    const now = Date.now()
    const nowIso = nowText()
    const found = new Set()
    for (const update of updates) {
      const key = `${update.kind}:${update.id}`
      if (update.kind === 'item') {
        const item = doc.workspace.items.find(current => current.id === update.id && current.groupId === groupId && !current.containerId)
        if (!item) continue
        item.layout = update.layout
        item.updatedAt = nowIso
        item.updatedAtMs = now
        found.add(key)
      } else {
        const container = doc.workspace.containers.find(current => current.id === update.id && current.groupId === groupId)
        if (!container) continue
        container.layout = update.layout
        container.updatedAt = nowIso
        container.updatedAtMs = now
        found.add(key)
      }
    }
    for (const update of updates) {
      const key = `${update.kind}:${update.id}`
      if (!found.has(key)) fail(`桌面条目不存在：${key}`)
    }
    renumberPageOrder(doc.workspace, groupId)
  })
}

function saveUiState(store, params) {
  const payload = asObject(params, 'params')
  const uiState = asObject(payload.uiState, 'uiState')
  const groupId = safeId(uiState.groupId, 32)
  store.mutate(doc => {
    if (groupId) {
      if (!doc.workspace.groups.some(group => group.id === groupId)) fail(`uiState.groupId 不存在：${groupId}`)
      doc.uiState.groupId = groupId
      return
    }
    if (doc.workspace.groups.length > 0) fail('uiState.groupId 不能为空')
    doc.uiState.groupId = ''
  })
  return { groupId: store.view().uiState.groupId }
}

function dispatch(store, method, params) {
  switch (method) {
    case 'collections.health':
      return {
        ok: true,
        dataDir: path.dirname(store.storePath),
        time: nowText(),
        data: { ok: true, schemaVersion: SCHEMA_VERSION, dataVersion: DATA_VERSION },
      }
    case 'collections.workspace.get':
      return store.view()
    case 'collections.ui-state.get':
      return { groupId: store.view().uiState.groupId }
    case 'collections.ui-state.save':
      return saveUiState(store, params)
    case 'collections.identity.list':
      return store.identities()
    case 'collections.identity.create': {
      let spaceId
      store.mutate(doc => { spaceId = createLoginSpace(doc, params) })
      return spaceId
    }
    case 'collections.identity.save':
      store.mutate(doc => saveLoginSpace(doc, params))
      return null
    case 'collections.identity.remove':
      store.mutate(doc => removeLoginSpace(doc, params.spaceId))
      return null
    case 'collections.items.add-identity':
      return addIdentity(store, params)
    case 'collections.groups.add':
      return addGroup(store, params)
    case 'collections.groups.update':
      return updateGroup(store, params)
    case 'collections.groups.remove':
      return removeGroup(store, params)
    case 'collections.groups.order.save':
      return saveGroupOrder(store, params)
    case 'collections.items.add':
      return addItem(store, params)
    case 'collections.items.update':
      return updateItem(store, params)
    case 'collections.items.remove':
      return removeItem(store, params)
    case 'collections.containers.add':
      return addContainer(store, params)
    case 'collections.containers.update':
      return updateContainer(store, params)
    case 'collections.containers.remove':
      return removeContainer(store, params)
    case 'collections.desktop.layout.save':
      return saveDesktopLayouts(store, params)
    default:
      fail(`开发收藏桥接不支持的方法：${method}`)
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    let tooLarge = false
    const chunks = []
    req.on('data', chunk => {
      if (tooLarge) return
      size += chunk.length
      if (size > MAX_REQUEST_BYTES) {
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) {
        reject(new BridgeError('请求体超过上限'))
        return
      }
      const text = Buffer.concat(chunks).toString('utf8')
      try {
        resolve(JSON.parse(text || '{}'))
      } catch {
        reject(new BridgeError('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

function writeJson(res, statusCode, payload) {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

/**
 * 创建开发收藏桥接中间件。必须在 Vite `configureServer` 内挂载。
 * @param {{ dataDir: string }} options 租约隔离数据目录
 */
export function createDevCollectionsBridge(options) {
  const dataDir = String(options?.dataDir || '').trim()
  if (!dataDir) throw new Error('开发收藏桥接缺少 dataDir')
  fs.mkdirSync(dataDir, { recursive: true })
  const store = createWorkspaceStore(dataDir)

  return async function devCollectionsBridge(req, res) {
    if (req.method !== 'POST') {
      writeJson(res, 405, { ok: false, error: { message: '开发收藏桥接只接受 POST' } })
      return
    }
    try {
      const payload = asObject(await readJsonBody(req), '请求体')
      const method = String(payload.method || '').trim()
      if (!method) fail('请求缺少 method')
      const result = await dispatch(store, method, payload.params)
      writeJson(res, 200, { ok: true, result })
    } catch (error) {
      writeJson(res, 200, {
        ok: false,
        error: { message: String(error?.message || error || '开发收藏桥接请求失败') },
      })
    }
  }
}
