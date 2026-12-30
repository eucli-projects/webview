> 归属：[开发工具总索引](../README.md)

# general-verification-tools：应用栈与原生 CDP 验证插件

本目录存放 `webview` 专属的插件式验证原子（与 `.dev-tools/cmd/` 中的纯 Go `eucli-test-base@0.8.0` 通用底座互补）。每颗原子零外部托管依赖、基于仓内自隔离会话（`../common/node-cdp/`）与原生 CDP 运行，自带离线单测，并统一通过仓根 `eucli-run.json` 编排。

## 插件原子清单

| 原子 | 入口 | 职责 |
| --- | --- | --- |
| [`verify-app-lint`](verify-app-lint/README.md) | `node .dev-tools/general-verification-tools/verify-app-lint/run.mjs` | 前端与 Rust 静态检查插槽：`tsc --noEmit`、类型感知 ESLint（含悬空 Promise、禁空 `catch` 与 4 条渲染层治理规则）、Rust `cargo clippy --all-targets -- -D warnings`；`--rust-test` 复用同一零污染保护执行 Rust 单测 |
| [`verify-app-isolation`](verify-app-isolation/README.md) | `node .dev-tools/general-verification-tools/verify-app-isolation/run.mjs` | 真实 Go 侧车与真实 Windows Tauri 桌面双开并发隔离、目录锁冲突（`WEBVIEW_DATA_DIR_IN_USE`）、端口冲突拒绝、`CLI > Env > launch.local.json` 优先级、停机清零与哨兵零越界 |
| [`verify-app-testdata`](verify-app-testdata/README.md) | `node .dev-tools/general-verification-tools/verify-app-testdata/run.mjs` | `webview` 双端测试数据真机端到端验收：真实 Go 侧车 IPC + Vite 开发收藏桥接核验、冻结异常样本反证与 `clean` 安全回收 |
| [`verify-ui-light`](verify-ui-light/README.md) | `node .dev-tools/general-verification-tools/verify-ui-light/run.mjs` | 轻量快检档界面验收：仓内自隔离托管 Go 侧车与 Vite 开发服务器，无头 Chromium/Edge 经原生 CDP 完成核心交互、持久化回环、异常计数与截图报告 |
| [`verify-ui-property`](verify-ui-property/README.md) | `node .dev-tools/general-verification-tools/verify-ui-property/run.mjs` | 界面级随机属性探索：确定性 Mulberry32 伪随机序列经原生 CDP 驱动无头浏览器多步随机交互，逐步校验硬不变量并留证复现种子、轨迹与故障截图 |
| [`verify-desktop-silent`](verify-desktop-silent/README.md) | `node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs` | 完整静默实机档：仓内自隔离托管真实 Tauri 客户端，核验隐藏窗口、WebView2 隔离目录（`data/browser`）、原生 CDP 运行时、进程树清零与端口关闭 |

## `eucli-run` 封装入口

底层原子统一由仓根 `eucli-run.json` 的 `atom-*` 动作声明，通过纯 Go 动作执行器 `go -C .dev-tools run ./cmd/run-actions --root .. <动作名>` 或 `eucli-run` 驱动（本地与云端 CI 共享同一入口）：

| 封装 | 编排动作 | 用途 |
| --- | --- | --- |
| `verify-static-readonly` | `--parallel`：`atom-static-lint` / `atom-secret-scan` / `atom-doc-check` / `atom-verify-ssot` / `atom-verify-lint-baseline` / `atom-verify-timeout-baseline` / `atom-test-system` / `atom-version-check` | 只读静态门禁有界并发组（Go 静态检查、密钥扫描、文档一跳门禁、单一事实源、Lint/超时基线、体系元自检与版本一致性） |
| `verify-static` | `verify-static-readonly` → `atom-app-lint` | 全栈静态门禁：先并发跑完只读门禁，再串行执行含临时占位清理的前端/Rust 检查 |
| `verify-unit` | `atom-test-devtools` → `atom-test-go` → `atom-test-rust` → `atom-test-build` → `atom-test-unit` → `atom-test-ui-scripts` → `atom-test-property` → `atom-test-app-plugins` | 纯 Go 底座、Go 侧车、Rust、构建脚本、Vitest 单测与治理棘轮、界面脚本、属性测试与应用插件全量单测 |
| `verify-ui-fast` | `atom-ui-light` → `atom-ui-property` | 界面快速回归：轻量快检档 + 随机属性探索 |
| `verify-fast` | `verify-static` → `verify-unit` | 本地快速全检：静态门禁 + 全量离线单测与属性测试 |
| `verify-instances` | `ci-route`（默认路由至云端 CI） | 默认接管/触发云端 CI 全量自隔离真机验证 |
| `verify-instances-local` | `atom-verify-isolation` → `atom-verify-testdata` → `atom-verify-repro-build` → `atom-verify-benchmark` → `verify-placeholders` → `atom-app-isolation` → `atom-app-testdata` → `verify-ui-fast` → `atom-desktop-silent` | 本机兜底与 Windows 云端 CI `package` 后实际执行的底座+应用真机验收 |
| `verify-all` | `ci-route`（默认路由至云端 CI） | 默认接管/触发云端 CI 整仓全量闭环 |
| `verify-all-local` | `verify-static` → `verify-unit` → `verify-instances-local` | 本机兜底的整仓全量闭环 |

## 自测

```powershell
go -C .dev-tools run ./cmd/run-actions --root .. atom-test-app-plugins
```

<!-- edm-dep: eucli-run.json @ 7bd7cf143d26 -->
