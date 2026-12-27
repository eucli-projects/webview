import assert from 'node:assert/strict'
import test from 'node:test'
import { isAppPageUrl, parseArgs } from './run.mjs'

test('verify-desktop-silent: parseArgs handles defaults, flags, and rejects invalid arguments', () => {
  assert.deepEqual(parseArgs([]), { appDir: '', buildIfMissing: false, help: false })
  assert.deepEqual(parseArgs(['--app-dir', 'pkg', '--build-if-missing']), {
    appDir: 'pkg',
    buildIfMissing: true,
    help: false,
  })
  assert.deepEqual(parseArgs(['--help']), { appDir: '', buildIfMissing: false, help: true })
  assert.throws(() => parseArgs(['--app-dir']), /缺少取值/)
  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
})

test('verify-desktop-silent: isAppPageUrl identifies Tauri and loopback app pages only', () => {
  assert.equal(isAppPageUrl('http://tauri.localhost/'), true)
  assert.equal(isAppPageUrl('http://127.0.0.1:1440/'), true)
  assert.equal(isAppPageUrl('about:blank'), false)
  assert.equal(isAppPageUrl('https://example.com/'), false)
})
