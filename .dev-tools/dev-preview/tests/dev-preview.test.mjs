import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { isPortListening, terminateProcessTree } from '../../common/localinst/index.mjs'
import { CliUsageError, DEFAULT_PRESET, PRESETS, parseArgs } from '../args.mjs'
import { buildCleanLaunchEnv, hasAppPackage } from '../runner.mjs'
import { restoreSchemaDir, snapshotSchemaDir, withSchemaGuard } from '../schema-guard.mjs'

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..', '..')
const RUN_SCRIPT = path.resolve(TEST_DIR, '..', 'run.mjs')
const DEV_PACKAGE_DIR = path.join(REPO_ROOT, 'dist-app', 'v5-windows-dev', 'package')

test('parseArgs handles defaults, all registered presets, and standard flags', () => {
  assert.equal(DEFAULT_PRESET, 'showcase')
  assert.deepEqual(PRESETS, ['showcase', 'fresh-empty', 'stress-collections', 'none'])

  const defaults = parseArgs([])
  assert.equal(defaults.help, false)
  assert.equal(defaults.preset, 'showcase')
  assert.equal(defaults.presetExplicit, false)
  assert.equal(defaults.instance, '')
  assert.equal(defaults.dataDir, '')
  assert.equal(defaults.keepData, false)
  assert.equal(defaults.noBuild, false)
  assert.equal(defaults.exe, '')
  assert.equal(defaults.headless, false)
  assert.equal(defaults.cdpPort, 0)
  assert.equal(defaults.readyFile, '')
  assert.equal(defaults.stopOnStdinEof, false)

  for (const preset of PRESETS) {
    const parsed = parseArgs(['--preset', preset])
    assert.equal(parsed.preset, preset)
    assert.equal(parsed.presetExplicit, true)
  }

  const combined = parseArgs([
    '--preset=stress-collections',
    '--instance',
    'preview_01.test-a',
    '--data-dir',
    path.join(os.tmpdir(), 'webview-explicit-data'),
    '--keep-data',
    '--no-build',
    '--exe',
    path.join(os.tmpdir(), 'webview.exe'),
    '--headless',
    '--cdp-port=29222',
    '--ready-file',
    path.join(os.tmpdir(), 'ready.json'),
    '--stop-on-stdin-eof',
  ])
  assert.equal(combined.preset, 'stress-collections')
  assert.equal(combined.presetExplicit, true)
  assert.equal(combined.instance, 'preview_01.test-a')
  assert.equal(combined.dataDir, path.resolve(path.join(os.tmpdir(), 'webview-explicit-data')))
  assert.equal(combined.keepData, true)
  assert.equal(combined.noBuild, true)
  assert.equal(combined.exe, path.resolve(path.join(os.tmpdir(), 'webview.exe')))
  assert.equal(combined.headless, true)
  assert.equal(combined.cdpPort, 29222)
  assert.equal(combined.readyFile, path.resolve(path.join(os.tmpdir(), 'ready.json')))
  assert.equal(combined.stopOnStdinEof, true)
})

test('parseArgs rejects forbidden protocol flags, app-foreign flags, invalid ports, and unknown flags', () => {
  const badArgLists = [
    ['--describe'],
    ['--dep', 'foo=bar'],
    ['--box-url', 'http://127.0.0.1:18765'],
    ['--box-key', 'k'],
    ['--cdp-port', '80'],
    ['--cdp-port', '1023'],
    ['--cdp-port', '65536'],
    ['--cdp-port', '-1'],
    ['--cdp-port', 'abc'],
    ['--cdp-port', '12.5'],
    ['--cdp-port'],
    ['--preset', 'not-a-preset'],
    ['--preset='],
    ['--instance', '../bad'],
    ['--exe='],
    ['--data-dir='],
    ['--ready-file='],
    ['--unknown-flag'],
    ['--headless=true'],
    ['--no-build=1'],
    ['--keep-data=true'],
    ['--stop-on-stdin-eof=true'],
  ]

  for (const argv of badArgLists) {
    assert.throws(
      () => parseArgs(argv),
      CliUsageError,
      `预期拒绝非法参数：${argv.join(' ')}`,
    )
  }
})

test('buildCleanLaunchEnv strips WebView2, webview, and sidecar host env overrides', () => {
  const cleaned = buildCleanLaunchEnv({
    PATH: 'C:\\Windows\\System32',
    WEBVIEW2_USER_DATA_FOLDER: 'C:\\poison\\webview2',
    webview2_user_data_folder: 'C:\\poison\\lower',
    WEBVIEW_INSTANCE: 'host-inst',
    WEBVIEW_DATA_DIR: 'C:\\poison\\data',
    WEBVIEW_BACKEND_PORT: '19999',
    WEBVIEW_CDP_PORT: '19222',
    FW_APP_SESSION_TOKEN: 'host-token',
    FW_APP_DATA_DIR: 'C:\\poison\\sidecar',
    FW_APP_PORT: '18888',
    CUSTOM_SAFE_VAR: 'keep-me',
  })
  assert.equal(cleaned.WEBVIEW2_USER_DATA_FOLDER, undefined)
  assert.equal(cleaned.webview2_user_data_folder, undefined)
  assert.equal(cleaned.WEBVIEW_INSTANCE, undefined)
  assert.equal(cleaned.WEBVIEW_DATA_DIR, undefined)
  assert.equal(cleaned.WEBVIEW_BACKEND_PORT, undefined)
  assert.equal(cleaned.WEBVIEW_CDP_PORT, undefined)
  assert.equal(cleaned.FW_APP_SESSION_TOKEN, undefined)
  assert.equal(cleaned.FW_APP_DATA_DIR, undefined)
  assert.equal(cleaned.FW_APP_PORT, undefined)
  assert.equal(cleaned.CUSTOM_SAFE_VAR, 'keep-me')
  assert.equal(cleaned.PATH, 'C:\\Windows\\System32')
})

test('schema-guard restores modified/deleted json files and removes newly created json files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webview-schema-guard-test-'))
  try {
    const originalFile = path.join(tmpDir, 'desktop-schema.json')
    const deletedFile = path.join(tmpDir, 'acl-manifests.json')
    const createdFile = path.join(tmpDir, 'newly-generated.json')
    const nonJsonFile = path.join(tmpDir, 'keep.txt')

    const originalBytes = Buffer.from('{\n  "version": 1\n}\n', 'utf8')
    const deletedBytes = Buffer.from('{"acl":true}\n', 'utf8')
    fs.writeFileSync(originalFile, originalBytes)
    fs.writeFileSync(deletedFile, deletedBytes)
    fs.writeFileSync(nonJsonFile, 'untouched', 'utf8')

    const snapshot = snapshotSchemaDir(tmpDir)
    fs.writeFileSync(originalFile, '{"version":999,"mutated":true}', 'utf8')
    fs.rmSync(deletedFile)
    fs.writeFileSync(createdFile, '{"created":true}', 'utf8')

    const outcome = restoreSchemaDir(snapshot)
    assert.deepEqual(outcome.restored.sort(), ['acl-manifests.json', 'desktop-schema.json'])
    assert.deepEqual(outcome.removed, ['newly-generated.json'])
    assert.deepEqual(fs.readFileSync(originalFile), originalBytes)
    assert.deepEqual(fs.readFileSync(deletedFile), deletedBytes)
    assert.equal(fs.existsSync(createdFile), false)
    assert.equal(fs.readFileSync(nonJsonFile, 'utf8'), 'untouched')

    await assert.rejects(
      () =>
        withSchemaGuard(tmpDir, async () => {
          fs.writeFileSync(originalFile, '{"corrupted":true}', 'utf8')
          fs.writeFileSync(createdFile, '{"extra":true}', 'utf8')
          throw new Error('simulated-build-failure')
        }),
      /simulated-build-failure/,
    )
    assert.deepEqual(fs.readFileSync(originalFile), originalBytes)
    assert.equal(fs.existsSync(createdFile), false)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

const hasBuiltDevPackage = process.platform === 'win32' && hasAppPackage(DEV_PACKAGE_DIR)

test(
  'real headless dev-preview emits plain JSON stdout line, serves live CDP, and tears down cleanly on stdin EOF',
  { skip: !hasBuiltDevPackage, timeout: 120_000 },
  async () => {
    const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webview-dev-preview-it-'))
    const readyFile = path.join(scratchDir, 'ready.json')

    const child = spawn(
      process.execPath,
      [
        RUN_SCRIPT,
        '--no-build',
        '--headless',
        '--stop-on-stdin-eof',
        '--ready-file',
        readyFile,
      ],
      {
        cwd: REPO_ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    )

    let stdoutBuf = ''
    let stderrBuf = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk
    })

    const exitPromise = new Promise((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }))
    })

    try {
      const readyLine = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(`等待 stdout JSON 就绪行超时\nstdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`),
          )
        }, 90_000)

        const onData = (chunk) => {
          stdoutBuf += chunk
          const newlineIndex = stdoutBuf.indexOf('\n')
          if (newlineIndex !== -1) {
            const firstLine = stdoutBuf.slice(0, newlineIndex).replace(/\r$/u, '')
            clearTimeout(timer)
            child.stdout.off('data', onData)
            resolve(firstLine)
          }
        }

        child.stdout.on('data', onData)
        exitPromise.then(({ code, signal }) => {
          clearTimeout(timer)
          child.stdout.off('data', onData)
          reject(
            new Error(
              `dev-preview 在输出 JSON 前退出（code=${code} signal=${signal}）\nstdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`,
            ),
          )
        })
      })

      const readyInfo = JSON.parse(readyLine)
      assert.deepEqual(Object.keys(readyInfo).sort(), [
        'app',
        'branch',
        'cdpPort',
        'cdpUrl',
        'dataDir',
        'headless',
        'instance',
        'pid',
        'preset',
      ])
      assert.equal(readyInfo.app, 'webview')
      assert.equal(readyInfo.preset, 'showcase')
      assert.equal(readyInfo.headless, true)
      assert.equal(typeof readyInfo.branch, 'string')
      assert.ok(readyInfo.branch.length > 0)
      assert.equal(typeof readyInfo.instance, 'string')
      assert.ok(readyInfo.instance.length > 0)
      assert.equal(Number.isInteger(readyInfo.pid) && readyInfo.pid > 0, true)

      const cdpPort = readyInfo.cdpPort
      assert.equal(Number.isInteger(cdpPort) && cdpPort >= 1024 && cdpPort <= 65535, true)
      assert.equal(readyInfo.cdpUrl, `http://127.0.0.1:${cdpPort}`)

      assert.equal(fs.existsSync(readyFile), true)
      const fileInfo = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
      assert.deepEqual(fileInfo, readyInfo)

      assert.equal(fs.existsSync(readyInfo.dataDir), true)
      assert.equal(
        fs.existsSync(path.join(readyInfo.dataDir, 'data', '.testdata-manifest.json')),
        true,
      )
      assert.equal(
        fs.existsSync(path.join(readyInfo.dataDir, 'data', 'collections.json')),
        true,
      )

      const versionRes = await fetch(`${readyInfo.cdpUrl}/json/version`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      })
      assert.equal(versionRes.ok, true)

      const listRes = await fetch(`${readyInfo.cdpUrl}/json/list`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      })
      assert.equal(listRes.ok, true)
      const targets = await listRes.json()
      assert.equal(
        Array.isArray(targets) && targets.some((t) => t.type === 'page' && t.webSocketDebuggerUrl),
        true,
      )

      // 触发 stdin EOF 优雅关闭。
      child.stdin.end()
      const exitInfo = await Promise.race([
        exitPromise,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error(`等待 dev-preview 退出超时\nstderr:\n${stderrBuf}`)),
            30_000,
          ),
        ),
      ])

      assert.equal(exitInfo.code, 0, `非零退出码：${exitInfo.code}\nstderr:\n${stderrBuf}`)

      // stdout 只能有唯一的纯 JSON 单行，绝无前缀或构建/诊断杂音。
      const nonEmptyStdoutLines = stdoutBuf
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean)
      assert.equal(nonEmptyStdoutLines.length, 1)
      assert.equal(nonEmptyStdoutLines[0], readyLine)

      assert.equal(await isPortListening(cdpPort), false, `退出后 CDP 端口 ${cdpPort} 仍在监听`)
      assert.equal(
        fs.existsSync(readyInfo.dataDir),
        false,
        `退出后自动创建的临时实例目录未被删除：${readyInfo.dataDir}`,
      )
      assert.equal(
        fs.existsSync(path.dirname(readyInfo.dataDir)),
        false,
        `退出后临时运行根目录未被删除：${path.dirname(readyInfo.dataDir)}`,
      )
    } finally {
      if (child.exitCode === null && child.pid) {
        terminateProcessTree(child.pid)
      }
      fs.rmSync(scratchDir, { recursive: true, force: true })
    }
  },
)
