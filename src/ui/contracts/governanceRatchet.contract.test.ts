import { describe, expect, it } from 'vitest'
import {
  collectCalls,
  collectForbiddenGlobalRefs,
  collectModuleReferenceHits,
  formatLocations,
  loadContractSourceFiles,
} from '../../testing/sourceContractScan'

// 界面渲染层治理棘轮（只允许下降）。
//
// 背景：ESLint 的 no-restricted-syntax 会按文件清单放行历史存量，若只靠配置，
// 历史清单文件内部仍可能继续偷增 useEffect / 原生定时器调用。本契约用 AST
// 扫描全仓非测试源码，把当前精确调用总数钉死，任何增量都会失败。
//
// 基线生成方式（TypeScript AST 精确扫描）：
//   1. loadContractSourceFiles() 读取 src/ 下全部非测试源码；
//   2. collectCalls 基于 TypeScript AST 收集 CallExpression，注释与字符串不会误命中；
//   3. useEffect 计数 = 方法名为 useEffect 的调用（含 React.useEffect 命名空间写法）；
//   4. 定时器计数 = 方法名为 setTimeout / setInterval / requestAnimationFrame /
//      requestIdleCallback 的调用。
//
// 更新流程（禁止放宽）：清理一处历史调用后，只能把基线调小；不允许为了让新代码
// 通过而调大基线。新代码请用渲染期派生计算、key 重置、事件回调、useSyncExternalStore
// 或受控底层调度封装替代。
const USE_EFFECT_BASELINE = 41
const IMPERATIVE_TIMER_BASELINE = 4

const IMPERATIVE_TIMER_NAMES = new Set([
  'setTimeout',
  'setInterval',
  'requestAnimationFrame',
  'requestIdleCallback',
])

const FORBIDDEN_BROWSER_STORAGE_GLOBALS = new Set([
  'localStorage',
  'sessionStorage',
  'indexedDB',
])

// 受控 Tauri 适配文件：与 eslint.config.mjs 的 CONTROLLED_TAURI_FILES 保持一致。
const CONTROLLED_TAURI_FILES = new Set([
  'src/collections/collectionsClient.ts',
  'src/collections/CollectionsPage.tsx',
  'src/collections/MainTopbar.tsx',
  'src/App.tsx',
  'src/assetUrl.ts',
  'src/BrowserBarApp.tsx',
  'src/main.tsx',
])

describe('契约·界面渲染层治理棘轮', () => {
  const files = loadContractSourceFiles()

  it('扫描器本身能读到生产源码（防止路径失效后静默通过）', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  it('useEffect 调用总数不得高于基线', () => {
    const hits = collectCalls(files, (call) => call.name === 'useEffect')
    const detail = hits.length ? `\n当前 useEffect 调用（共 ${hits.length} 次）：\n${formatLocations(hits)}` : ''
    expect(
      hits.length,
      `useEffect 调用总数超过基线 ${USE_EFFECT_BASELINE}（当前 ${hits.length}）。\n` +
        '不得调大基线；请改用渲染期派生计算、key 重置、事件回调或 ' +
        'useSyncExternalStore / 受控底层封装。' +
        detail,
    ).toBeLessThanOrEqual(USE_EFFECT_BASELINE)
  })

  it('原生命令式定时器调用总数不得高于基线', () => {
    const hits = collectCalls(files, (call) => IMPERATIVE_TIMER_NAMES.has(call.name))
    const detail = hits.length ? `\n当前定时器调用（共 ${hits.length} 次）：\n${formatLocations(hits)}` : ''
    expect(
      hits.length,
      `原生命令式定时器调用总数超过基线 ${IMPERATIVE_TIMER_BASELINE}（当前 ${hits.length}）。\n` +
        '不得调大基线；请改用事件驱动、状态流转或受控底层调度封装。' +
        detail,
    ).toBeLessThanOrEqual(IMPERATIVE_TIMER_BASELINE)
  })

  it('受控适配文件之外不得导入 @tauri-apps/*', () => {
    const hits = collectModuleReferenceHits(files, '@tauri-apps/')
      .filter((hit) => !CONTROLLED_TAURI_FILES.has(hit.relPath))
    const detail = hits.length ? `\n当前越权导入（共 ${hits.length} 处）：\n${formatLocations(hits)}` : ''
    expect(
      hits.length,
      '受控适配文件之外出现 @tauri-apps/* 导入。只有 eslint.config.mjs 中登记的 7 个' +
        '受控适配文件允许导入；系统能力请通过受控适配文件暴露的函数调用。' +
        detail,
    ).toBe(0)
  })

  it('生产源码不得使用 localStorage / sessionStorage / indexedDB 持久化状态', () => {
    const hits = collectForbiddenGlobalRefs(files, FORBIDDEN_BROWSER_STORAGE_GLOBALS)
    const detail = hits.length ? `\n当前违规位置（共 ${hits.length} 处）：\n${formatLocations(hits)}` : ''
    expect(
      hits.length,
      '禁止在前端生产源码使用易失浏览器存储保存配置或状态；所有持久设置必须由桌面端数据目录原子落盘。' +
        detail,
    ).toBe(0)
  })

  it('易失浏览器存储静态扫描器本身能准确拦截违规并忽略注释与字面量', () => {
    const synthetic = [
      {
        relPath: 'src/synthetic.ts',
        text: [
          '// localStorage.setItem("comment", "ignored")',
          'const label = "sessionStorage"',
          'const meta = { indexedDB: true }',
          'localStorage.setItem("k", "v")',
          'window.sessionStorage.getItem("k")',
          'globalThis["indexedDB"].open("db")',
        ].join('\n'),
      },
    ]
    const hits = collectForbiddenGlobalRefs(synthetic, FORBIDDEN_BROWSER_STORAGE_GLOBALS)
    expect(hits.map(hit => hit.line)).toEqual([4, 5, 6])
  })
})
