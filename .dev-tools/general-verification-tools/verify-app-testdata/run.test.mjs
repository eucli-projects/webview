import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPngBuffer } from '../../eucli-testdata/engine/png.mjs'
import {
  assertHealthPayload,
  assertPngAssetFiles,
  assertSettingsPayload,
  assertWorkspacePayload,
  inspectLegacyBookmarks,
  isPngBuffer,
  parseJsonOutput,
} from './run.mjs'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const EXPECTED_DATA_DIR = path.join(os.tmpdir(), 'webview-verify-testdata-unit')
const E2E_MARKER = 'verified-ok'

function createTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webview-verify-testdata-unit-'))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function validWorkspace(overrides = {}) {
  return {
    schemaVersion: 1,
    dataVersion: 2,
    groups: [
      { id: 'group-b001-work', name: '工作收藏 b001' },
      { id: 'custom-e2e-group', name: '定向注入分组' },
    ],
    items: [
      {
        id: 'item-b001-docs',
        name: '团队文档 b001',
        target: { kind: 'url', url: 'https://docs.example.com/b001' },
        groupId: 'group-b001-work',
      },
      {
        id: 'custom-e2e-item',
        name: '定向注入条目',
        target: { kind: 'url', url: 'https://custom.example/e2e' },
        groupId: 'custom-e2e-group',
      },
    ],
    containers: [],
    desktop: {
      wallpaper: {
        activeId: 'wallpaper-b001-day',
        presets: [
          { id: 'wallpaper-b001-day', assetId: 'wallpapers/0123456789abcdef0123456789abcdef01234567.png' },
          { id: 'wallpaper-b001-night', assetId: 'wallpapers/89abcdef0123456789abcdef0123456789abcdef.png' },
        ],
      },
    },
    uiState: { groupId: 'group-b001-work' },
    ...overrides,
  }
}

const WORKSPACE_EXPECTED = {
  schemaVersion: 1,
  dataVersion: 2,
  showcaseGroupId: 'group-b001-work',
  showcaseItemId: 'item-b001-docs',
}

test('parseJsonOutput 解析单行与多行 JSON，空输出与坏 JSON 显式报错', () => {
  assert.deepEqual(parseJsonOutput('{"ok":true}\n', '单行输出'), { ok: true })
  assert.deepEqual(parseJsonOutput('{\n  "ok": true\n}\n', '多行输出'), { ok: true })

  assert.throws(() => parseJsonOutput('', '空输出'), /为空/u)
  assert.throws(() => parseJsonOutput('not-json', '坏输出'), /不是合法 JSON/u)
})

test('assertHealthPayload 校验 ok、time 与 dataDir', () => {
  const health = {
    ok: true,
    dataDir: EXPECTED_DATA_DIR,
    time: '2026-01-02T00:00:00Z',
  }
  assert.deepEqual(assertHealthPayload(health, EXPECTED_DATA_DIR), {
    ok: true,
    dataDir: EXPECTED_DATA_DIR,
    time: '2026-01-02T00:00:00Z',
  })
  assert.throws(() => assertHealthPayload({ ...health, ok: false }), /ok 应为 true/u)
  assert.throws(() => assertHealthPayload({ ...health, time: '' }), /time 必须/u)
  assert.throws(
    () => assertHealthPayload({ ...health, dataDir: path.join(os.tmpdir(), 'other') }, EXPECTED_DATA_DIR),
    /dataDir 与隔离目录不一致/u,
  )
  assert.throws(() => assertHealthPayload(null), /不是对象/u)
})

test('assertSettingsPayload 校验双端版本、message 与 updatedAt', () => {
  const expected = { schemaVersion: 1, dataVersion: 1, message: E2E_MARKER }
  const settings = { ...expected, updatedAt: '2026-01-02T00:00:00.000Z' }
  assert.deepEqual(assertSettingsPayload(settings, expected), {
    schemaVersion: 1,
    dataVersion: 1,
    message: E2E_MARKER,
  })
  assert.throws(
    () => assertSettingsPayload({ ...settings, schemaVersion: 2 }, expected),
    /schemaVersion 应为/u,
  )
  assert.throws(
    () => assertSettingsPayload({ ...settings, dataVersion: 2 }, expected),
    /dataVersion 应为/u,
  )
  assert.throws(
    () => assertSettingsPayload({ ...settings, message: 'other' }, expected),
    /message 应为/u,
  )
  assert.throws(
    () => assertSettingsPayload({ ...settings, updatedAt: '' }, expected),
    /updatedAt 必须/u,
  )
})

test('assertWorkspacePayload 校验版本、分组、注入项、uiState 与壁纸', () => {
  assert.deepEqual(assertWorkspacePayload(validWorkspace(), WORKSPACE_EXPECTED), {
    schemaVersion: 1,
    dataVersion: 2,
    groups: 2,
    items: 2,
    containers: 0,
    wallpapers: 2,
    uiStateGroupId: 'group-b001-work',
  })

  const missingGroup = validWorkspace()
  missingGroup.groups = missingGroup.groups.filter((group) => group.id !== 'custom-e2e-group')
  assert.throws(() => assertWorkspacePayload(missingGroup, WORKSPACE_EXPECTED), /缺少 custom-inject 分组/u)

  const duplicateIds = validWorkspace()
  duplicateIds.items.push({ ...duplicateIds.items[0] })
  assert.throws(() => assertWorkspacePayload(duplicateIds, WORKSPACE_EXPECTED), /条目标识不能重复/u)

  const missingItem = validWorkspace()
  missingItem.items = missingItem.items.filter((item) => item.id !== 'custom-e2e-item')
  assert.throws(() => assertWorkspacePayload(missingItem, WORKSPACE_EXPECTED), /缺少 custom-inject 条目/u)

  const wrongUrl = validWorkspace()
  wrongUrl.items.find((item) => item.id === 'custom-e2e-item').target.url = 'https://other.example/'
  assert.throws(() => assertWorkspacePayload(wrongUrl, WORKSPACE_EXPECTED), /条目网址应为/u)

  const badUiState = validWorkspace()
  badUiState.uiState.groupId = 'missing'
  assert.throws(() => assertWorkspacePayload(badUiState, WORKSPACE_EXPECTED), /uiState.groupId 不存在/u)

  const noWallpaper = validWorkspace()
  noWallpaper.desktop = {}
  assert.throws(() => assertWorkspacePayload(noWallpaper, WORKSPACE_EXPECTED), /desktop.wallpaper/u)

  const missingActive = validWorkspace()
  missingActive.desktop.wallpaper.activeId = 'missing'
  assert.throws(() => assertWorkspacePayload(missingActive, WORKSPACE_EXPECTED), /activeId 不存在/u)
})

test('isPngBuffer 与 assertPngAssetFiles 校验资产标识、存在性与 PNG 魔数', (t) => {
  const validPng = createPngBuffer({ width: 1, height: 1, color: [1, 2, 3] })
  assert.equal(isPngBuffer(validPng), true)
  assert.equal(isPngBuffer(Buffer.from('not-a-png')), false)

  const dataDir = createTempDir(t)
  const assetId = 'wallpapers/0123456789abcdef0123456789abcdef01234567.png'
  const filePath = path.join(dataDir, 'assets', 'wallpapers', path.basename(assetId))
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, validPng)

  assert.deepEqual(assertPngAssetFiles(dataDir, [assetId]), {
    count: 1,
    files: [{ assetId, bytes: validPng.length }],
  })
  assert.throws(() => assertPngAssetFiles(dataDir, []), /至少一个/u)
  assert.throws(() => assertPngAssetFiles(dataDir, ['../escape.png']), /不符合真实契约/u)
  assert.throws(
    () => assertPngAssetFiles(dataDir, ['wallpapers/89abcdef0123456789abcdef0123456789abcdef.png']),
    /资产文件不存在/u,
  )

  fs.writeFileSync(filePath, Buffer.concat([PNG_SIGNATURE, Buffer.from([1, 2, 3])]))
  assert.equal(assertPngAssetFiles(dataDir, [assetId]).count, 1)
  fs.writeFileSync(filePath, Buffer.from('not-a-png'))
  assert.throws(() => assertPngAssetFiles(dataDir, [assetId]), /不是合法 PNG/u)
})

test('inspectLegacyBookmarks 按 migration.rs 语义区分可迁移与跳过条目', () => {
  const text = JSON.stringify([
    { id: 'legacy-1', title: '旧收藏一', url: 'https://legacy.example.com/' },
    { id: 'legacy-2', title: '旧收藏二', url: 'http://legacy.example.org/path' },
    { id: 'legacy-3', title: '无效网址样本', url: 'legacy.example.com' },
  ])
  const inspection = inspectLegacyBookmarks(text)
  assert.equal(inspection.total, 3)
  assert.equal(inspection.valid.length, 2)
  assert.equal(inspection.invalid.length, 1)
  assert.equal(inspection.valid[0].title, '旧收藏一')

  assert.throws(() => inspectLegacyBookmarks('not-json'), /不是合法 JSON/u)
  assert.throws(() => inspectLegacyBookmarks('{"a":1}'), /必须是数组/u)
})
