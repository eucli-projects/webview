> 归属：[开发工具](../README.md)

# general-verification-tools：长期验证原子

本目录存放 `webview` 的长期验证工具，一个工具一个子目录。全部工具零外部托管依赖、基于仓内自隔离会话（`../common/localinst/`）与原生 CDP 运行，可独立直调，并由仓根 `eucli-run.json` 的薄封装按动作名自由叠层。

## 原子清单

| 原子 | 入口 | 职责 |
| --- | --- | --- |
| [`verify-static-lint`](verify-static-lint/README.md) | `node .dev-tools/general-verification-tools/verify-static-lint/run.mjs` | 三语言统一静态检查：`tsc --noEmit`、`eslint .`、Go `golangci-lint`、Rust `cargo clippy -- -D warnings`；`--rust-test` 复用同一零污染保护执行 Rust 单测 |
| [`verify-secret-scan`](verify-secret-scan/README.md) | `node .dev-tools/general-verification-tools/verify-secret-scan/run.mjs` | 静态密钥扫描：以仓根 `.gitleaks.toml`（继承上游默认规则集）扫描工作树、暂存区与全量历史，命中内容强制脱敏 |
| [`verify-doc-check`](verify-doc-check/README.md) | `node .dev-tools/general-verification-tools/verify-doc-check/run.mjs` | 静态文档体检：基于 `edm` 校验死链、野文档、根 `README.md` 一跳直达硬门禁（`depth-exceeded`）与全部 Git 依赖锚点 |
| [`verify-isolation`](verify-isolation/README.md) | `node .dev-tools/general-verification-tools/verify-isolation/run.mjs` | 完整自隔离自检：同机双实例并发隔离、数据目录锁冲突（`WEBVIEW_DATA_DIR_IN_USE`）、端口冲突拒绝、`CLI > Env > launch.local.json` 优先级、停机清零与哨兵零越界 |
| [`verify-ui-light`](verify-ui-light/README.md) | `node .dev-tools/general-verification-tools/verify-ui-light/run.mjs` | 轻量快检档：仓内自隔离托管 Go 侧车与 Vite 开发服务器，无头 Chromium/Edge 经原生 CDP 完成核心交互、持久化回环、异常计数与截图报告 |
| [`verify-ui-property`](verify-ui-property/README.md) | `node .dev-tools/general-verification-tools/verify-ui-property/run.mjs` | 界面级随机属性探索：以确定性 Mulberry32 伪随机序列经原生 CDP 驱动无头浏览器连续多步随机交互，逐步校验硬不变量并留证复现种子、动作轨迹与故障截图 |
| [`domainInvariants.property.test.ts`](../../src/collections/domainInvariants.property.test.ts) | `pnpm run test:property` | 代码级属性测试：固定种子 `fast-check` 对域纯函数验证幂等性、置换不变性、闭合范围与无异常崩溃；`PROPERTY_SEED` 可覆盖种子复现 |
| [`verify-desktop-silent`](verify-desktop-silent/README.md) | `node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs` | 完整静默实机档：仓内自隔离托管真实 Tauri 客户端，核验隐藏窗口、WebView2 隔离目录（`data/browser`）、原生 CDP 运行时、进程树清零与端口关闭 |
| [`verify-testdata`](verify-testdata/README.md) | `node .dev-tools/general-verification-tools/verify-testdata/run.mjs` | 测试数据端到端验收：仓内自隔离托管真实 Go 侧车与 Vite 开发收藏桥接，核验生成器产物、冻结异常样本反证与 `clean` 安全回收 |

## `eucli-run` 封装入口

底层原子统一由仓根 `eucli-run.json` 的 `atom-*` 动作声明，下列封装均通过 `node scripts/run-eucli-actions.mjs <动作名>` 直接驱动（与 GitHub Actions 云端 CI 共享同一入口），也可通过 `eucli-run` 调用：

| 封装 | 串行动作 | 用途 |
| --- | --- | --- |
| `verify-static` | `atom-static-lint` → `atom-secret-scan` → `atom-doc-check` → `atom-version-check` | 静态检查、密钥扫描、文档一跳门禁与版本一致性 |
| `verify-unit` | `atom-test-build` → `atom-test-unit` → `atom-test-ui-scripts` → `atom-test-go` → `atom-test-rust` → `atom-test-property` → `atom-test-secret-scan` → `atom-test-doc-check` → `atom-test-testdata` → `atom-test-localinst` → `atom-test-ci-route` → `atom-test-dev-preview` | 构建期测试、Vitest 单测、界面脚本单测、Go 单测、Rust 单测、属性测试、密钥扫描、文档体检、测试数据、隔离库、`ci-route` 路由与 `dev-preview` 离线单测 |
| `verify-ui-fast` | `atom-ui-light` → `atom-ui-property` | 界面快速回归：轻量快检档 + 随机属性探索 |
| `verify-instances` | `ci-route`（默认路由至云端 CI） | 默认接管/触发云端 CI 全量自隔离真机验证 |
| `verify-instances-local` | `atom-verify-isolation` → `atom-inst-testdata` → `verify-ui-fast` → `atom-desktop-silent` | 本机兜底与 Windows 云端 CI `package` 后实际执行的自隔离真机验证 |
| `verify-fast` | `verify-static` → `atom-test-property` → `atom-ui-light` | 提交前快检：静态检查、属性测试与轻量快检档 |
| `verify-all` | `ci-route`（默认路由至云端 CI） | 默认接管/触发云端 CI 整仓全量闭环 |
| `verify-all-local` | `verify-static` → `verify-unit` → `verify-instances-local` | 本机兜底的整仓全量闭环：静态、单元与全量自隔离真机验证 |

密钥扫描与文档体检相关动作：

- `atom-secret-scan`：以仓根 `.gitleaks.toml` 依次执行 `dir`、`staged`、`git` 三种范围的静态密钥扫描（默认 `all`）；
- `atom-test-secret-scan`：密钥扫描原子的参数解析、三级定位与真实 `gitleaks` 负向反证单测；
- `atom-doc-check`：调用本机 `edm` 执行全仓严格文档体检与一跳直达硬门禁；
- `atom-test-doc-check`：文档体检原子的参数解析、三级定位与真实 `edm` 两跳/死链负向反证单测。

隔离库与自隔离相关动作：

- `atom-test-localinst`：执行 `.dev-tools/common/localinst` 与 `verify-isolation` 的全部 `node:test` 单测，已纳入 `verify-unit`；
- `atom-verify-isolation`：执行完整多实例自隔离自检。

界面脚本相关动作：

- `atom-test-ui-scripts`：保留原有的 `pnpm run test:ui` 脚本，纳入 `verify-unit` 一并执行。

属性测试相关动作：

- `atom-test-property`：执行 `pnpm run test:property`，以固定种子 `20261210` 与 100 次运行驱动 `fast-check`；`PROPERTY_SEED` 可覆盖种子复现，非法值立即失败；
- `atom-ui-property`：执行界面级随机属性探索原子，支持 `--seed` 与 `--steps`，默认 24 步；失败时输出最小复现种子、完整动作轨迹与故障截图。

测试数据相关动作：

- `testdata-list`：列出测试数据生成器的预设与主题原子；
- `atom-test-testdata`：执行生成器与端到端验收原子的全部 `node:test` 单测，已纳入 `verify-unit`；
- `atom-inst-testdata`：在仓内自隔离会话中执行测试数据端到端验收。

在仓库根运行封装：

```text
node scripts/run-eucli-actions.mjs --list
node scripts/run-eucli-actions.mjs verify-static
node scripts/run-eucli-actions.mjs verify-unit
node scripts/run-eucli-actions.mjs package
node scripts/run-eucli-actions.mjs verify-instances        # 默认路由云端 CI
node scripts/run-eucli-actions.mjs verify-instances-local  # 显式本机运行

eucli-run run webview verify-static
eucli-run run webview verify-unit
eucli-run run webview verify-instances
eucli-run run webview verify-instances-local
eucli-run run webview verify-fast
eucli-run run webview verify-all
eucli-run run webview verify-all-local
```

封装统一由仓库内置零依赖执行器 `scripts/run-eucli-actions.mjs` 驱动：只按动作名从 `eucli-run.json` 取值串行执行，支持嵌套调用并阻止循环引用，失败立即透传退出码，本地与 Windows 云端 CI 共享同一套动作入口。

<!-- edm-dep: eucli-run.json @ f99ef0ea2221 -->
