> 归属：[开发工具](../README.md)

# common：仓内自隔离与原生 CDP 共享底座

本目录存放 `webview` 开发与验证工具共用的零第三方依赖 Node ESM 共享模块（产品源码不依赖本目录）。

## `localinst/` 模块组成

- `paths.mjs`：跨平台规范路径比较、文本归一化与路径包含关系判定；
- `ports.mjs`：本地回环空闲端口预占、端口占用模拟与停机后端口关闭核验；
- `sentinel.mjs`：构造临时哨兵主目录环境变量，停机后硬核验零越界写入；
- `git-guard.mjs`：记录仓库 `git status` 快照与禁止落盘目录检查（默认 `data`、`webview2`、`webview2-dev-console`），确保源码树零污染；
- `process.mjs`：跨平台受管子进程启动、Win32 进程树彻底回收、进程与可见顶层窗口巡检；
- `session.mjs`：将隔离根目录、哨兵环境、端口池与工作区守卫封装为统一隔离会话生命周期；
- `cdp.mjs`：基于 Node 22+ 原生 `fetch` / `WebSocket` 的零依赖 CDP 驱动，支持无头 Chromium/Edge 轻量界面验收与 Tauri WebView2 桌面实机挂载；
- `index.mjs`：统一导出入口。

## 自测

```powershell
node scripts/run-eucli-actions.mjs atom-test-localinst
```

<!-- edm-dep: .dev-tools/common/localinst/index.mjs @ bbe4f9c26c5c -->
