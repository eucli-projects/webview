import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import '../topics/base.mjs'
import '../topics/bulk-bookmarks.mjs'
import '../topics/collections-showcase.mjs'
import '../topics/custom-inject.mjs'
import '../presets.mjs'
import {
  DEFAULT_GROUP_ID,
  assetFilePath,
  readCollections,
  validateCollectionsDoc,
} from '../engine/collections-io.mjs'
import { readSettings } from '../engine/go-io.mjs'
import { generate } from '../engine/runner.mjs'
import { TestDataError } from '../engine/errors.mjs'
import {
  PNG_SIGNATURE,
  createTempDir,
  assertPngFile,
  assertSameTree,
} from './test-helpers.mjs'

function makeOutDir(t, prefix) {
  return path.join(createTempDir(t, prefix), 'out')
}

function allAssetIds(doc) {
  const ids = []
  for (const item of doc.workspace.items) {
    if (item.icon?.kind === 'image') ids.push(item.icon.assetId)
  }
  for (const preset of doc.workspace.desktop.wallpaper?.presets ?? []) {
    ids.push(preset.assetId)
  }
  return ids
}

test('showcase：多分组、容器、Web 收藏、桌面网格与合法 PNG 资产', (t) => {
  const outDir = makeOutDir(t, 'showcase-fresh')
  const result = generate({ outDir, preset: 'showcase', seed: 20261211 })

  assert.deepEqual(result.topics, ['base', 'collections-showcase'])
  assert.deepEqual(result.counts['collections-showcase'], {
    groups: 2,
    containers: 3,
    items: 18,
    wallpapers: 2,
    icons: 3,
  })

  const doc = readCollections(outDir)
  assert.equal(validateCollectionsDoc(doc, result.contract), true)
  assert.equal(doc.workspace.groups.length, 3)
  assert.equal(doc.workspace.containers.length, 3)
  assert.equal(doc.workspace.items.length, 18)

  const groupsById = new Map(doc.workspace.groups.map((group) => [group.id, group]))
  for (const id of ['group-b001-work', 'group-b001-study']) {
    assert.ok(groupsById.has(id), `缺少展示分组：${id}`)
    assert.match(groupsById.get(id).name, /b001/u)
  }
  assert.equal(groupsById.get(DEFAULT_GROUP_ID).name, '默认')

  const itemIds = new Set(doc.workspace.items.map((item) => item.id))
  assert.equal(itemIds.size, 18)
  const portal = doc.workspace.items.find((item) => item.id === 'item-b001-portal')
  assert.ok(portal)
  assert.equal(portal.containerId, 'container-b001-links')
  assert.equal(portal.icon.kind, 'image')
  assert.match(portal.icon.assetId, /^icons\/[0-9a-f]{40}\.png$/u)
  const colorItem = doc.workspace.items.find((item) => item.id === 'item-b001-example')
  assert.equal(colorItem.icon.kind, 'color')
  assert.match(colorItem.icon.color, /^#[0-9A-F]{6}$/u)
  assert.equal(colorItem.browserSpaceId, 'space-1767312000000')
  for (const item of doc.workspace.items) {
    assert.equal(item.target.kind, 'url')
    assert.match(item.target.url, /^https:\/\//u)
    assert.ok(item.createdAtMs > 0)
    if (item.layout) {
      assert.ok(item.layout.x >= 0 && item.layout.x <= 10)
      assert.ok(item.layout.y >= 0 && item.layout.y <= 10)
    }
    if (item.containerLayout) {
      assert.ok(item.containerLayout.x >= 0 && item.containerLayout.x <= 10)
      assert.ok(item.containerLayout.y >= 0 && item.containerLayout.y <= 10)
    }
  }

  const wallpaper = doc.workspace.desktop.wallpaper
  assert.equal(wallpaper.presets.length, 2)
  assert.ok(wallpaper.presets.some((preset) => preset.id === wallpaper.activeId))
  assert.ok(doc.uiState.groupId === 'group-b001-work')
  assert.match(readSettings(outDir).message, /b001/u)

  for (const assetId of allAssetIds(doc)) {
    const buffer = assertPngFile(assetFilePath(outDir, assetId))
    assert.ok(buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE))
  }
})

test('showcase：append 批次隔离、uiState 保持且壁纸按内容哈希复用', (t) => {
  const outDir = makeOutDir(t, 'showcase-append')
  generate({ outDir, preset: 'showcase', seed: 20261211 })
  const before = readCollections(outDir)

  const appended = generate({ outDir, mode: 'append', preset: 'showcase', seed: 20261211 })
  assert.equal(appended.batchIndex, 2)
  assert.equal(appended.batchPrefix, 'b002')
  const after = readCollections(outDir)

  assert.equal(after.workspace.groups.length, 5)
  assert.equal(after.workspace.items.length, 36)
  assert.equal(after.workspace.containers.length, 6)
  assert.ok(after.workspace.items.some((item) => item.id === 'item-b002-docs'))
  assert.ok(after.workspace.items.some((item) => item.id === 'item-b001-docs'))
  assert.equal(after.uiState.groupId, before.uiState.groupId)
  assert.equal(after.workspace.desktop.wallpaper.presets.length, 4)
  // 日间与夜间壁纸内容跨批次相同，按内容哈希寻址只落两张文件。
  assert.equal(fs.readdirSync(path.join(outDir, 'assets', 'wallpapers')).length, 2)
  assert.equal(readSettings(outDir).message, 'webview 展示数据（b002）')
  assert.equal(validateCollectionsDoc(after, appended.contract), true)
})

test('bulk-bookmarks：scale 线性放缩、计数准确且逐字节确定', (t) => {
  const workspace = createTempDir(t, 'bulk-scale')
  const outOne = path.join(workspace, 'one')
  const outTwo = path.join(workspace, 'two')
  const outOneAgain = path.join(workspace, 'one-again')

  const one = generate({ outDir: outOne, preset: 'stress-collections', seed: 7, scale: 1 })
  const two = generate({ outDir: outTwo, preset: 'stress-collections', seed: 7, scale: 2 })
  generate({ outDir: outOneAgain, preset: 'stress-collections', seed: 7, scale: 1 })

  assert.deepEqual(one.counts['bulk-bookmarks'], { groups: 2, items: 12 })
  assert.deepEqual(two.counts['bulk-bookmarks'], { groups: 4, items: 24 })
  assert.equal(one.counts['collections-showcase'].items, 18)
  assert.equal(two.counts['collections-showcase'].items, 18)

  const docOne = readCollections(outOne)
  const docTwo = readCollections(outTwo)
  assert.equal(docOne.workspace.groups.length, 5)
  assert.equal(docTwo.workspace.groups.length, 7)
  assert.equal(docOne.workspace.items.length, 30)
  assert.equal(docTwo.workspace.items.length, 42)
  assert.ok(docTwo.workspace.groups.some((group) => group.id === 'group-b001-bulk-004'))
  assert.ok(docTwo.workspace.items.some((item) => item.id === 'item-b001-bulk-004-06'))
  assert.equal(validateCollectionsDoc(docOne, one.contract), true)
  assert.equal(validateCollectionsDoc(docTwo, two.contract), true)
  assertSameTree(outOne, outOneAgain)
})

test('custom-inject：settings 与收藏定向注入、重复批次去重且保留既有内容', (t) => {
  const outDir = makeOutDir(t, 'custom-inject')
  const spec = {
    settings: { message: 'verified-ok' },
    collections: {
      groups: [{ id: 'custom-e2e-group', name: '定向注入分组' }],
      items: [
        {
          id: 'custom-e2e-item',
          name: '定向注入条目',
          url: 'https://custom.example/e2e',
          groupId: 'custom-e2e-group',
        },
      ],
    },
  }

  const first = generate({
    outDir,
    preset: 'showcase',
    topics: ['custom-inject'],
    customSpecRaw: JSON.stringify(spec),
  })
  assert.deepEqual(first.counts['custom-inject'], { groups: 1, items: 1, settings: 1 })
  const afterFirst = readCollections(outDir)
  assert.ok(afterFirst.workspace.groups.some((group) => group.id === 'custom-e2e-group'))
  const injected = afterFirst.workspace.items.find((item) => item.id === 'custom-e2e-item')
  assert.ok(injected)
  assert.equal(injected.groupId, 'custom-e2e-group')
  assert.equal(injected.name, '定向注入条目')
  assert.equal(injected.target.url, 'https://custom.example/e2e')
  assert.equal(readSettings(outDir).message, 'verified-ok')
  assert.equal(validateCollectionsDoc(afterFirst, first.contract), true)

  const collectionsBytes = fs.readFileSync(path.join(outDir, 'collections.json'))
  const repeated = generate({
    outDir,
    mode: 'append',
    topics: ['custom-inject'],
    customSpecRaw: JSON.stringify(spec),
  })
  assert.deepEqual(repeated.counts['custom-inject'], { groups: 0, items: 0, settings: 1 })
  assert.ok(repeated.notes.some((note) => note.includes('去重跳过') || note.includes('无新增内容')))
  assert.ok(fs.readFileSync(path.join(outDir, 'collections.json')).equals(collectionsBytes))
})

test('custom-inject：未给分组标识时落入默认分组', (t) => {
  const outDir = makeOutDir(t, 'custom-inject-default-group')
  generate({
    outDir,
    topics: ['custom-inject'],
    customSpecRaw: JSON.stringify({
      collections: {
        items: [{ name: '默认分组条目', url: 'https://default.example/item' }],
      },
    }),
  })
  const doc = readCollections(outDir)
  const item = doc.workspace.items.find((entry) => entry.name === '默认分组条目')
  assert.ok(item)
  assert.equal(item.groupId, DEFAULT_GROUP_ID)
})

test('custom-inject：非法规格显式报错并回滚输出目录', (t) => {
  const workspace = createTempDir(t, 'custom-inject-errors')
  const cases = [
    { name: 'missing-raw', raw: null, pattern: /custom-inject 需要/u },
    { name: 'empty-object', raw: '{}', pattern: /规格为空/u },
    { name: 'invalid-json', raw: '{invalid', pattern: /不是合法 JSON/u },
    {
      name: 'unknown-top-key',
      raw: JSON.stringify({ settings: { message: 'x' }, extra: {} }),
      pattern: /未知字段/u,
    },
    {
      name: 'unknown-settings-key',
      raw: JSON.stringify({ settings: { message: 'x', extra: true } }),
      pattern: /未知字段/u,
    },
    {
      name: 'empty-message',
      raw: JSON.stringify({ settings: { message: '   ' } }),
      pattern: /settings.message/u,
    },
    {
      name: 'invalid-url',
      raw: JSON.stringify({ collections: { items: [{ name: 'x', url: 'not-a-url' }] } }),
      pattern: /有效的 http 或 https 网址/u,
    },
    {
      name: 'unknown-group',
      raw: JSON.stringify({
        collections: { items: [{ name: 'x', url: 'https://x.example/', groupId: 'missing' }] },
      }),
      pattern: /不存在的分组/u,
    },
  ]

  for (const item of cases) {
    const outDir = path.join(workspace, item.name)
    assert.throws(
      () => generate({ outDir, topics: ['custom-inject'], customSpecRaw: item.raw }),
      (error) => error instanceof TestDataError && item.pattern.test(error.message) && error.message.includes('示例'),
      `${item.name} 未按其语义显式报错`,
    )
    assert.equal(fs.existsSync(outDir), false, `${item.name} 失败后应回滚输出目录`)
  }
})
