import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import '../topics/base.mjs'
import '../topics/collections-showcase.mjs'
import '../presets.mjs'
import { clean } from '../engine/lifecycle.mjs'
import { readManifest } from '../engine/manifest.mjs'
import { readSettings } from '../engine/go-io.mjs'
import {
  DEFAULT_GROUP_ID,
  DEFAULT_GROUP_NAME,
  readCollections,
} from '../engine/collections-io.mjs'
import { generate } from '../engine/runner.mjs'
import { REPO_ROOT, createTempDir, readJson } from './test-helpers.mjs'

const BATCH_ONE_BASE_TIME_MS = Date.UTC(2026, 0, 1) + 86400000
const BATCH_ONE_BASE_TIME_ISO = new Date(BATCH_ONE_BASE_TIME_MS).toISOString()

function readBytes(outDir, name) {
  return fs.readFileSync(path.join(outDir, name))
}

test('fresh → append → reset → clean 全生命周期', (t) => {
  const workspace = createTempDir(t, 'lifecycle')
  const outDir = path.join(workspace, 'out')
  const metaPath = path.join(outDir, '_meta.json')
  const migrationsPath = path.join(outDir, '_migrations.json')
  const settingsPath = path.join(outDir, 'settings.json')
  const collectionsPath = path.join(outDir, 'collections.json')

  // fresh：在不存在目录中铺设必备基底。
  const fresh = generate({ outDir })
  assert.equal(fresh.ok, true)
  assert.equal(fresh.mode, 'fresh')
  assert.equal(fresh.batchIndex, 1)
  assert.equal(fresh.batchPrefix, 'b001')
  assert.equal(fresh.preset, 'fresh-empty')
  assert.deepEqual(fresh.topics, ['base'])
  assert.equal(fresh.reused, false)
  assert.deepEqual(fresh.counts, {
    base: { meta: 1, migrations: 1, settings: 1, collections: 1 },
  })

  assert.deepEqual(readJson(metaPath), {
    schemaVersion: fresh.contract.go.schemaVersion,
    dataVersion: fresh.contract.go.dataVersion,
    updatedAt: BATCH_ONE_BASE_TIME_ISO,
  })
  assert.deepEqual(readJson(migrationsPath), {
    schemaVersion: fresh.contract.go.schemaVersion,
    dataVersion: fresh.contract.go.dataVersion,
    applied: [],
  })
  const freshSettings = readSettings(outDir)
  assert.equal(freshSettings.message, 'Hello from webview')
  assert.equal(freshSettings.updatedAt, BATCH_ONE_BASE_TIME_ISO)

  const freshCollections = readCollections(outDir)
  assert.equal(freshCollections.schemaVersion, fresh.contract.collections.schemaVersion)
  assert.equal(freshCollections.dataVersion, fresh.contract.collections.dataVersion)
  assert.deepEqual(freshCollections.workspace.groups, [
    { id: DEFAULT_GROUP_ID, name: DEFAULT_GROUP_NAME },
  ])
  assert.deepEqual(freshCollections.workspace.items, [])
  assert.deepEqual(freshCollections.workspace.containers, [])
  assert.deepEqual(freshCollections.uiState, { groupId: DEFAULT_GROUP_ID })
  assert.equal(freshCollections.updatedAt, BATCH_ONE_BASE_TIME_ISO)

  const freshManifest = readManifest(outDir)
  assert.equal(freshManifest.tool, 'webview-testdata')
  assert.equal(freshManifest.batches.length, 1)
  assert.equal(freshManifest.batches[0].mode, 'fresh')
  assert.deepEqual(freshManifest.batches[0].topics, ['base'])

  // append 仅 base：批次顺延，且绝不复写既有文件。
  const beforeBytes = {
    meta: readBytes(outDir, '_meta.json'),
    migrations: readBytes(outDir, '_migrations.json'),
    settings: readBytes(outDir, 'settings.json'),
    collections: readBytes(outDir, 'collections.json'),
  }
  const appendBase = generate({ outDir, mode: 'append' })
  assert.equal(appendBase.batchIndex, 2)
  assert.equal(appendBase.batchPrefix, 'b002')
  assert.equal(appendBase.reused, true)
  assert.deepEqual(appendBase.counts, {
    base: { meta: 0, migrations: 0, settings: 0, collections: 0 },
  })
  assert.ok(appendBase.notes.some((note) => note.includes('复用已有基底文件')))
  assert.ok(readBytes(outDir, '_meta.json').equals(beforeBytes.meta))
  assert.ok(readBytes(outDir, '_migrations.json').equals(beforeBytes.migrations))
  assert.ok(readBytes(outDir, 'settings.json').equals(beforeBytes.settings))
  assert.ok(readBytes(outDir, 'collections.json').equals(beforeBytes.collections))

  // append 展示主题：批次前缀保证新增条目互不冲突，既有条目保留。
  const appendShowcase = generate({ outDir, mode: 'append', preset: 'showcase' })
  assert.equal(appendShowcase.batchIndex, 3)
  assert.equal(appendShowcase.batchPrefix, 'b003')
  const merged = readCollections(outDir)
  assert.equal(merged.workspace.groups.length, 3)
  assert.equal(merged.workspace.items.length, 18)
  assert.equal(merged.workspace.containers.length, 3)
  assert.ok(merged.workspace.groups.some((group) => group.id === 'group-b003-work'))
  assert.ok(merged.workspace.groups.some((group) => group.id === 'group-b003-study'))
  assert.ok(merged.workspace.items.some((item) => item.id === 'item-b003-docs'))
  assert.equal(readSettings(outDir).message, 'webview 展示数据（b003）')
  assert.equal(merged.uiState.groupId, 'group-b003-work')
  assert.equal(merged.workspace.desktop.wallpaper.presets.length, 2)

  const appendedManifest = readManifest(outDir)
  assert.deepEqual(
    appendedManifest.batches.map((batch) => batch.batchPrefix),
    ['b001', 'b002', 'b003'],
  )

  // reset：清空重建，批次回到 1，收藏与侧车配置回到全新基底。
  const reset = generate({ outDir, mode: 'reset' })
  assert.equal(reset.ok, true)
  assert.equal(reset.mode, 'reset')
  assert.equal(reset.batchIndex, 1)
  assert.equal(reset.batchPrefix, 'b001')
  assert.equal(readSettings(outDir).message, 'Hello from webview')
  assert.equal(readCollections(outDir).workspace.groups.length, 1)
  const resetManifest = readManifest(outDir)
  assert.equal(resetManifest.batches.length, 1)
  assert.equal(resetManifest.batches[0].mode, 'reset')
  assert.equal(resetManifest.batches[0].batchIndex, 1)

  // clean：仅凭本工具合法清单递归删除。
  const cleaned = clean({ outDir, root: REPO_ROOT })
  assert.deepEqual(cleaned, {
    ok: true,
    outDir: path.resolve(outDir),
    tool: 'webview-testdata',
    batches: 1,
  })
  assert.equal(fs.existsSync(outDir), false)
})

test('fresh 接受已存在的空目录', (t) => {
  const workspace = createTempDir(t, 'empty-fresh')
  const outDir = path.join(workspace, 'empty')
  fs.mkdirSync(outDir)
  const result = generate({ outDir })
  assert.equal(result.batchIndex, 1)
  assert.equal(fs.existsSync(path.join(outDir, '.testdata-manifest.json')), true)
})

test('append 的基准时间随批次序号推进且保持确定性', (t) => {
  const workspace = createTempDir(t, 'batch-time')
  const outDir = path.join(workspace, 'out')
  generate({ outDir })
  const append = generate({ outDir, mode: 'append', preset: 'showcase' })
  assert.equal(append.batchIndex, 2)
  assert.equal(
    Number(readJson(path.join(outDir, '.testdata-manifest.json')).batches[1].batchIndex),
    2,
  )
  // append 不复写 _meta.json，基准时间只在 fresh/reset 产物中体现。
  assert.equal(
    readJson(path.join(outDir, '_meta.json')).updatedAt,
    BATCH_ONE_BASE_TIME_ISO,
  )
  const collections = readCollections(outDir)
  assert.ok(collections.workspace.items.every((item) => item.createdAtMs === BATCH_ONE_BASE_TIME_MS + 86400000))
})
