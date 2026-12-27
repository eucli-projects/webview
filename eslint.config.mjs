// webview 的 ESLint v9 Flat Config。
//
// 三条治理规则在此固化为硬性拦截：
//   1. 受控 Tauri 适配隔离：只有 src/collections/collectionsClient.ts 等 8 个
//      既有受控适配文件可以导入 @tauri-apps/*；
//   2. 禁止新增 useEffect：存量历史调用按精确文件清单登记，清单外的任何文件
//      一写就报错；
//   3. 禁止新增原生命令式定时器：setTimeout / setInterval / requestAnimationFrame /
//      requestIdleCallback 的直接调用与属性调用一律拦截。
//
// 历史存量清单由 TypeScript AST 对 src/ 非测试源码精确扫描生成，禁止用目录
// 通配符扩大豁免。清理某个文件后必须从清单中删除，并由
// src/ui/contracts/governanceRatchet.contract.test.ts 的全仓计数棘轮兜底。
import js from '@eslint/js'
import tseslint from 'typescript-eslint'

const SOURCE_FILES = ['src/**/*.{ts,tsx}']
const TEST_FILES = ['src/**/*.test.{ts,tsx}', 'src/testing/**']

// 受控 Tauri 适配文件：仅这些既有文件允许导入 @tauri-apps/*。
const CONTROLLED_TAURI_FILES = [
  'src/collections/collectionsClient.ts',
  'src/collections/CollectionsPage.tsx',
  'src/collections/MainTopbar.tsx',
  'src/App.tsx',
  'src/assetUrl.ts',
  'src/BrowserBarApp.tsx',
  'src/main.tsx',
]

const TAURI_IMPORT_MESSAGE =
  '禁止在受控适配文件之外直接导入 @tauri-apps/*（规则依据：《TS/React 静态治理规则》受控适配隔离）。系统能力请通过 src/collections/collectionsClient.ts 等受控适配文件暴露的函数调用，不要直接依赖 Tauri API。'

const USE_EFFECT_IMPORT_MESSAGE =
  '禁止从 react 导入 useEffect（规则依据：《TS/React 静态治理规则》禁止新增 useEffect）。请在渲染期派生计算、用 key 重置状态、放到事件回调，或通过 useSyncExternalStore / 受控订阅封装处理外部状态。'

const USE_EFFECT_CALL_MESSAGE =
  '禁止新增 useEffect 调用（规则依据：《TS/React 静态治理规则》禁止新增 useEffect）。请在渲染期派生计算、用 key 重置状态、放到事件回调，或通过 useSyncExternalStore / 受控订阅封装处理外部状态。'

const TIMER_CALL_MESSAGE =
  '禁止新增原生命令式定时器 setTimeout / setInterval / requestAnimationFrame / requestIdleCallback（规则依据：《TS/React 静态治理规则》事件驱动优先）。请改用事件通知、状态流转或受控调度封装。'

const BROWSER_STORAGE_MESSAGE =
  '禁止在生产代码使用易失浏览器存储 localStorage / sessionStorage / indexedDB 持久化配置或状态；所有需要跨重启保留的数据必须经由桌面端受控数据目录原子落盘。'

// 规则 1：受控 Tauri 适配隔离。
const tauriImportRestriction = [
  'error',
  {
    patterns: [{ group: ['@tauri-apps/*'], message: TAURI_IMPORT_MESSAGE }],
  },
]

// 规则 2：禁止从 react 命名导入 useEffect。
//
// no-restricted-imports 的 importNames 会把 `import * as React from 'react'`
// 整体判为违规（规则语义如此），本仓大量文件使用 React 命名空间导入，会造成
// 成片误报。因此用 ImportSpecifier 选择器精确拦截 `import { useEffect }`，
// 保持同样的拦截强度，又不误伤命名空间导入；调用侧由下面的语法规则双保险。
const useEffectImportSyntaxRestriction = [
  'error',
  {
    selector: 'ImportDeclaration[source.value="react"] > ImportSpecifier[imported.name="useEffect"]',
    message: USE_EFFECT_IMPORT_MESSAGE,
  },
]

// 规则 2：禁止调用 useEffect（含 React.useEffect 命名空间写法）。
const useEffectSyntaxRestriction = [
  ...useEffectImportSyntaxRestriction,
  {
    selector: 'CallExpression[callee.name="useEffect"]',
    message: USE_EFFECT_CALL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name="useEffect"]',
    message: USE_EFFECT_CALL_MESSAGE,
  },
]

// 规则 3：禁止直接调用原生命令式定时器。
const timerSyntaxRestriction = [
  'error',
  {
    selector: 'CallExpression[callee.name=/^(setTimeout|setInterval|requestAnimationFrame|requestIdleCallback)$/]',
    message: TIMER_CALL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name=/^(setTimeout|setInterval|requestAnimationFrame|requestIdleCallback)$/]',
    message: TIMER_CALL_MESSAGE,
  },
]

// 规则 4：禁止生产代码使用易失浏览器存储（localStorage / sessionStorage / indexedDB）。
const browserStorageGlobalsRestriction = [
  'error',
  { name: 'localStorage', message: BROWSER_STORAGE_MESSAGE },
  { name: 'sessionStorage', message: BROWSER_STORAGE_MESSAGE },
  { name: 'indexedDB', message: BROWSER_STORAGE_MESSAGE },
]

const browserStorageSyntaxRestriction = [
  {
    selector:
      'MemberExpression[object.name=/^(window|globalThis|self)$/][property.name=/^(localStorage|sessionStorage|indexedDB)$/]',
    message: BROWSER_STORAGE_MESSAGE,
  },
  {
    selector:
      'MemberExpression[computed=true][object.name=/^(window|globalThis|self)$/][property.value=/^(localStorage|sessionStorage|indexedDB)$/]',
    message: BROWSER_STORAGE_MESSAGE,
  },
]

// 历史存量清单：仅登记当前确实存在对应调用的文件（TypeScript AST 精确扫描）。
const USE_EFFECT_HISTORY_FILES = [
  'src/App.tsx',
  'src/BrowserBarApp.tsx',
  'src/collections/CollectionsPage.tsx',
  'src/collections/ConfirmDialog.tsx',
  'src/collections/ContainerOverlay.tsx',
  'src/collections/DesktopWallpaperSettings.tsx',
  'src/collections/DesktopWallpaperViewEditorDialog.tsx',
  'src/collections/IdentityDetailDialog.tsx',
  'src/collections/SettingsDialog.tsx',
  'src/collections/VideoSpeedSection.tsx',
  'src/collections/folder-grid/useMuuriFolderGrid.ts',
  'src/collections/shared/desktop-grid/drag/dragModifiers.ts',
  'src/collections/useCollectionShortcutNavigation.ts',
  'src/collections/useIdentityRegistry.ts',
  'src/collections/webIconDiscoverySession.ts',
]

const TIMER_HISTORY_FILES = [
  'src/collections/CollectionsPage.tsx',
  'src/collections/DesktopWallpaperViewEditorDialog.tsx',
  'src/collections/folder-grid/useMuuriFolderGrid.ts',
]

const useEffectHistorySet = new Set(USE_EFFECT_HISTORY_FILES)
const timerHistorySet = new Set(TIMER_HISTORY_FILES)
const ONLY_USE_EFFECT_HISTORY_FILES = USE_EFFECT_HISTORY_FILES.filter((file) => !timerHistorySet.has(file))
const ONLY_TIMER_HISTORY_FILES = TIMER_HISTORY_FILES.filter((file) => !useEffectHistorySet.has(file))
const BOTH_HISTORY_FILES = USE_EFFECT_HISTORY_FILES.filter((file) => timerHistorySet.has(file))

// 空集合不生成 files 为空的配置块（ESLint 要求 files 非空）。
function historyConfig(files, rules) {
  return files.length > 0 ? [{ files, rules }] : []
}

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'dist-app/**',
      'node_modules/**',
      'src-tauri/**',
      'backend-go/**',
      '.tmp/**',
      'scripts/**',
      '.dev-tools/**',
    ],
  },
  {
    files: SOURCE_FILES,
    ...js.configs.recommended,
  },
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: SOURCE_FILES })),
  {
    files: SOURCE_FILES,
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: {
      // 存量代码里的 eslint-disable 注释针对的是本配置未启用的规则，
      // 不开 reportUnusedDisableDirectives 以免产生与治理无关的噪声。
      reportUnusedDisableDirectives: 'off',
    },
    rules: {
      // 历史代码收敛优先于风格统一：先把真缺陷与治理规则变成 error。
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      'no-empty': ['error', { allowEmptyCatch: false }],
    },
  },
  // 规则 4 全局禁令覆盖所有非测试生产源码。
  {
    files: SOURCE_FILES,
    ignores: TEST_FILES,
    rules: {
      'no-restricted-globals': browserStorageGlobalsRestriction,
    },
  },
  // 未登记在历史清单中的文件：四条治理规则全部硬拦截。
  {
    files: SOURCE_FILES,
    ignores: [...TEST_FILES, ...USE_EFFECT_HISTORY_FILES, ...TIMER_HISTORY_FILES],
    rules: {
      'no-restricted-imports': tauriImportRestriction,
      'no-restricted-syntax': [
        ...useEffectSyntaxRestriction,
        ...timerSyntaxRestriction,
        ...browserStorageSyntaxRestriction,
      ],
    },
  },
  // 只有 useEffect 历史：useEffect 放行，其余三条治理规则继续硬拦截。
  ...historyConfig(ONLY_USE_EFFECT_HISTORY_FILES, {
    'no-restricted-imports': tauriImportRestriction,
    'no-restricted-syntax': [...timerSyntaxRestriction, ...browserStorageSyntaxRestriction],
  }),
  // 只有定时器历史：定时器放行，其余三条治理规则继续硬拦截。
  ...historyConfig(ONLY_TIMER_HISTORY_FILES, {
    'no-restricted-imports': tauriImportRestriction,
    'no-restricted-syntax': [...useEffectSyntaxRestriction, ...browserStorageSyntaxRestriction],
  }),
  // 两类历史都有：保留 Tauri 适配隔离与易失浏览器存储禁用。
  ...historyConfig(BOTH_HISTORY_FILES, {
    'no-restricted-imports': tauriImportRestriction,
    'no-restricted-syntax': ['error', ...browserStorageSyntaxRestriction],
  }),
  // 受控 Tauri 适配文件只豁免 @tauri-apps/* 导入，其余治理规则照常。
  {
    files: CONTROLLED_TAURI_FILES,
    rules: {
      'no-restricted-imports': 'off',
    },
  },
)
