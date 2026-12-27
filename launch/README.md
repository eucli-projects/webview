> 归属：[仓库总入口](../README.md)

# launch：启动配置与多实例自隔离参数

让同一个 App 在一台机器上同时跑多份、互不干扰，不依赖任何外部租约或容器工具。

## 优先级

全部隔离参数严格遵守 **`CLI > Env > launch.local.json > 默认值`**，显式传入非法值一律当场报错退出，不静默回落默认值。

## 桌面壳参数（`webview.exe`）

| CLI 参数 | 环境变量 | `launch.local.json` 字段 | 作用 | 不写时 |
| --- | --- | --- | --- | --- |
| `--instance <name>` | `WEBVIEW_INSTANCE` | `instance` | 实例名，追加到程序标识与托盘文案后区分实例 | 默认标识 |
| `--data-dir <absPath>` | `WEBVIEW_DATA_DIR` | `dataDir` | 实例根目录（绝对路径），其下放 `data/`（含收藏、`browser/`、`browser-profiles/`、`browser-downloads/`、`app.json`）与 `single-instance.json` | 程序本体旁边 |
| `--backend-port <port>` | `WEBVIEW_BACKEND_PORT` | `backendPort` | 固定 Go 侧车回环监听端口（`0` 动态分配，或 `1024-65535`） | `0`（动态端口） |
| `--cdp-port <port>` | `WEBVIEW_CDP_PORT` | `cdpPort` | 主窗口及默认浏览空间 WebView2 远程调试端口（`1024-65535`，通过 Host API 直接注入，兼容提权环境） | 不附加 |
| — | `WEBVIEW_DEV_SERVER_PORT` | `devServerPort` | 开发期前端开发服务器端口（`1-65535`） | `1440` |

> `webview` 启动时会主动清除可能从外部继承的 `WEBVIEW2_USER_DATA_FOLDER`，并把默认浏览器空间（`data/browser`）与多账号身份空间（`data/browser-profiles/<space_id>`）收口在实例数据目录内；隔离模式下不读取 `%APPDATA%` 也不搬迁 `%LOCALAPPDATA%` 历史浏览器数据。

## Go 侧车参数（`webview-backend`）

| CLI 参数 | 环境变量 | 作用 | 默认值 |
| --- | --- | --- | --- |
| `-data-dir <path>` | `FW_APP_DATA_DIR` | 侧车数据目录，启动时抢占互斥文件锁 `.webview.lock`（冲突立即报 `WEBVIEW_DATA_DIR_IN_USE`） | 必填 |
| `-token <secret>` | `FW_APP_SESSION_TOKEN` | 本机 WebSocket 鉴权令牌 | 必填 |
| `-port <port>` | `FW_APP_PORT` | 回环监听端口（`0` 动态分配，或 `1024-65535`；端口冲突立即失败退出） | `0` |

## 文件与生效路径

- `launch.example.json`：示例，进 git。花括号里的是占位，开分支时由分支工具替换成该分支的值。
- `launch.local.json`：真正生效的那份，不进 git。
- `pnpm run build:resources`（开发启动与开发构建都会执行）把 `launch.local.json` 复制到开发程序本体旁边；本地没有这份文件时，同时清掉本体旁边残留的旧副本。
- `pnpm run dev`（vite 配置）与 `pnpm run tauri:dev` 都按 `WEBVIEW_DEV_SERVER_PORT` / `devServerPort` 对齐前端开发服务器端口；可通过 `WEBVIEW_VITE_CACHE_DIR` 隔离 Vite 缓存目录。
- 正式发版包从不包含 `launch.local.json`。

## 仓内自隔离验证

仓内提供零外部依赖的公共隔离运行时（`.dev-tools/common/node-cdp/` 与纯 Go `.dev-tools/common/localinst/`）与验证原子：

- [`verify-app-isolation`](../.dev-tools/general-verification-tools/verify-app-isolation/README.md)：真实侧车与桌面双实例并发、目录锁冲突、端口冲突、参数优先级、停机清零与哨兵零越界；
- [`verify-app-testdata`](../.dev-tools/general-verification-tools/verify-app-testdata/README.md)：双端测试数据生成器真机端到端验收；
- [`verify-ui-light`](../.dev-tools/general-verification-tools/verify-ui-light/README.md) / [`verify-ui-property`](../.dev-tools/general-verification-tools/verify-ui-property/README.md)：原生 CDP 轻量快检与随机属性探索；
- [`verify-desktop-silent`](../.dev-tools/general-verification-tools/verify-desktop-silent/README.md)：真机静默隐藏窗口与原生 CDP 全栈验收。

<!-- edm-dep: launch/launch.example.json @ ac25fc38bc7d -->
