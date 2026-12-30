# webview

Fast Window v5 独立桌面应用：网址收藏桌面 + 内嵌多页面浏览栈（Tauri v2 壳 + React/Vite 前端 + Go sidecar 架构），对齐 `eucli-repo-base@0.1.0` 与 `eucli-test-base@0.8.0` 纯标准库 Go 开发治理底座。

**职责边界**
- 负责：以桌面图标、分组与收纳夹管理网址收藏（仅限网址一类），支持多账号独立登录空间、网页视频倍速、内嵌下载管理与多页面浏览；宿主快捷命令动态映射当前收藏桌面全部图标。
- 不负责：本地文件/文件夹收藏（由 `folders` 负责），也不负责人工维护远程发布凭据（商店化封装、校验、GitHub Release 发布与商店目录更新由本仓 GitHub Actions 云端发布流程 `.github/workflows/release.yml` 依托 `eucli-projects/fast-window-release-workflows` 完成，零外部私有 CLI 依赖）。

## 场景速查（先用现成工具，不另起炉灶）

- **本地看桌面效果 / 联调**：用 [dev-preview](.dev-tools/dev-preview/README.md) 一键拉起隔离桌面实例（支持自动灌入 `showcase` / `fresh-empty` / `stress-collections` 预设、分配 CDP 端口与静默模式），不散装起进程。
- **造测试数据**：业务双端收藏与壁纸数据优先用 [eucli-testdata（应用双端）](.dev-tools/eucli-testdata/README.md)（纯 Go 底座契约工具见 [cmd/eucli-testdata](.dev-tools/cmd/eucli-testdata/README.md)），缺场景往生成器里补，不手拼假数据。
- **改动验收**：统一经 [run-actions](.dev-tools/cmd/run-actions/README.md) 驱动 `eucli-run.json` 动作（轻检跑本机 `verify-static` / `verify-unit` / `verify-fast`，重型真机 `verify-instances` / `verify-all` 默认经 [ci-route](.dev-tools/cmd/ci-route/README.md) 走云端 CI）。

## 完整总目录

### 一、开发与本机配置（[文档总索引](docs/README.md)）

| 章节 | 干嘛的 | 什么时候翻阅 |
| --- | --- | --- |
| [开发、构建与测试](docs/development.md) | 本地启动、Go sidecar / Tauri 构建、全量自动化验证动作与云端 CI 协作流 | 初次接手、本地开发、跑验证或提 PR 时 |
| [开发配置 (`dev/`)](dev/README.md) | 本机编译产物与发版包输出目录覆盖规则 | 需要把构建/打包输出改到自定义目录时 |
| [启动配置 (`launch/`)](launch/README.md) | 同机多实例自隔离参数（CLI / 环境变量 / `launch.local.json`）与端口覆盖规则 | 本机多分支或同时运行多份实例时 |

### 二、纯 Go 治理底座、本地预览与双端造数（[开发工具总索引](.dev-tools/README.md)）

| 工具 / 模块 | 干嘛的 | 什么时候翻阅 |
| --- | --- | --- |
| [共享支撑底座 (`common/`)](.dev-tools/common/README.md) | 纯标准库 Go 公共底座（`toolutil`/`localinst`/`testdatagen`/`ciroute`/`actionrunner`/`preview`）与原生 CDP 支撑（`node-cdp/`） | 维护或新增验证原子、造数主题与原生 CDP 自动化脚本时 |
| [跨平台动作执行器 (`run-actions`)](.dev-tools/cmd/run-actions/README.md) | 读取 `eucli-run.json` 顺序或有界并发编排薄封装动作，防循环调用并透传退出码 | 本地或云端 CI 触发组合验证动作时 |
| [云端 CI 路由器 (`ci-route`)](.dev-tools/cmd/ci-route/README.md) | 重型验证默认云端 CI 路由器（自动接管/触发云端，保留 `*-local` 本机兜底） | 理解或排查 `verify-all` / `verify-instances` 路由行为时 |
| [底座测试数据生成器 (`cmd/eucli-testdata`)](.dev-tools/cmd/eucli-testdata/README.md) | 纯标准库 Go 确定性造数引擎命令行（验证 `testdatagen` 契约与生命周期） | 核验底座造数契约或扩展纯 Go 造数主题时 |
| [双端测试数据生成器 (`eucli-testdata/`)](.dev-tools/eucli-testdata/README.md) | `webview` 双端（Rust 收藏 + Go 侧车）确定性造数工具：空收藏、展示态、大规模书签、定向注入与冻结异常样本 | 铺设可复现收藏、壁纸与侧车测试数据时 |
| [本地隔离预览启动器 (`dev-preview`)](.dev-tools/dev-preview/README.md) | 按预设灌数、分配 CDP 端口、支持静默启动与退出回收的隔离桌面预览启动器 | 一键拉起本地隔离桌面预览或联调时 |

### 三、基础底座验证原子（`eucli-test-base@0.8.0` 纯标准库 Go）

| 验证原子 | 干嘛的 | 覆盖边界 |
| --- | --- | --- |
| [verify-static-lint](.dev-tools/cmd/verify-static-lint/README.md) | Go 静态门禁原子 | `.dev-tools` 与 `backend-go` 的 `gofmt`、`go build`、`go vet`、`golangci-lint`（14 项 v2 基线 + `depguard` + `forbidigo`） |
| [verify-secret-scan](.dev-tools/cmd/verify-secret-scan/README.md) | 静态密钥扫描原子 | 工作区、暂存区与全量历史 `gitleaks` 脱敏扫描及运行时陷阱负向反证 |
| [verify-doc-check](.dev-tools/cmd/verify-doc-check/README.md) | 静态文档体检原子 | `edm` 严格模式死链、野文档、根 `README.md` 一跳硬门禁与双项负向反证 |
| [verify-ssot](.dev-tools/cmd/verify-ssot/README.md) | 单一事实源通用基线与定制引导原子 | 跨清单版本一致性基线检查并输出五类单一事实源核查方向 |
| [verify-lint-baseline](.dev-tools/cmd/verify-lint-baseline/README.md) | 多栈严格 Lint 配置基线与定制引导原子 | 递归校验 Rust（`src-tauri/Cargo.toml`）、TypeScript（`tsconfig.json`/`eslint.config.mjs`）严格 Lint 基线（`LINT-09/10`） |
| [verify-timeout-baseline](.dev-tools/cmd/verify-timeout-baseline/README.md) | 防硬编码超时反模式基线与定制引导原子 | 全仓扫描非测试 Go 与 JS/TS 裸写硬编码超时字面量（`AP-01`） |
| [verify-test-system](.dev-tools/cmd/verify-test-system/README.md) | 测试体系合规元自检原子 | 技术栈无关硬规范（导入隔离 `ISO-01/02/03`、单文件行数上限 `SIZE-01`、模板印记 `TPL-01`、工作流 `CI-01/02`、Lint/密钥/Git/文档门禁） |
| [verify-isolation](.dev-tools/cmd/verify-isolation/README.md) | 底座自隔离与进程树自检原子 | 并发隔离、目录锁与端口冲突拒绝、参数优先级、孙进程树清零与工作区零污染 |
| [verify-testdata](.dev-tools/cmd/verify-testdata/README.md) | 底座造数契约自检原子 | 确定性字节指纹、`--append` 防重保旧、受保护路径守卫与 `clean` 安全回收 |
| [verify-repro-build](.dev-tools/cmd/verify-repro-build/README.md) | 可复现构建验收原子 | 双独立缓存核验 `backend-go` 侧车 SHA-256 逐字节一致及 `--help` 探针 |
| [verify-benchmark](.dev-tools/cmd/verify-benchmark/README.md) | 性能基准与基线回归原子 | 预热 + 多轮采样中位数/P95 绝对耗时阈值与基线 JSON 回归退化双重门禁 |

### 四、按仓裁剪后的可运行占位入口（`verify-placeholders`）

下列入口保留自 `eucli-test-base@0.8.0` 并接入 `verify-instances-local`，对应 `webview` 尚待专项固化的风险主题（已由现有单测/棘轮覆盖的 `verify-frontend-governance`、`verify-functional` 及不适用的 `verify-extension-install` 已按规范裁剪）：

| 占位入口 | 对应主题 | 什么时候翻阅 |
| --- | --- | --- |
| [verify-service-auth](.dev-tools/cmd/verify-service-auth/README.md) | 服务启动与鉴权访问隔离 | 深化 `backend-go` 侧车冷启动、缺/错令牌拒接与探活不泄密专项验收时 |
| [verify-data-migration](.dev-tools/cmd/verify-data-migration/README.md) | 数据迁移与故障恢复安全 | 补齐跨版本收藏/配置升级、中断恢复与备份回滚专项验收时 |
| [verify-subprocess-safety](.dev-tools/cmd/verify-subprocess-safety/README.md) | 子进程限流与进程树安全终止 | 补齐侧车与辅助子进程输出截断、防洪与整棵进程树清理专项验收时 |
| [verify-security-policy](.dev-tools/cmd/verify-security-policy/README.md) | 安全策略判定验证 | 补齐外链、下载路径清洗与网页图标抓取安全策略绕过/防误杀测试时 |
| [verify-build-cache](.dev-tools/cmd/verify-build-cache/README.md) | 云端构建缓存配置与同仓互通 | 固化日常 CI 与发版流跨栈缓存键一致性核查时 |
| [verify-path-centralization](.dev-tools/cmd/verify-path-centralization/README.md) | 路径与文件名函数化归口（去硬拼接） | 收敛跨端业务文件名与路径构造入口并补齐静态门禁时 |
| [verify-visual-tokens](.dev-tools/cmd/verify-visual-tokens/README.md) | 视觉色号与间距设计令牌化（去硬编码） | 收敛界面样式色号与间距为设计令牌并补齐静态门禁时 |

### 五、应用栈与原生 CDP 桌面实机插件原子（[应用验证插件](.dev-tools/general-verification-tools/README.md)）

| 验证原子 | 干嘛的 | 覆盖边界 |
| --- | --- | --- |
| [verify-app-lint](.dev-tools/general-verification-tools/verify-app-lint/README.md) | 前端与 Rust 静态检查插槽 | `tsc`、类型感知 ESLint（含悬空 Promise、禁空 `catch` 与 4 条渲染层治理规则）、Rust `clippy`（`deny` 基线）与 `--rust-test` |
| [verify-app-isolation](.dev-tools/general-verification-tools/verify-app-isolation/README.md) | 真实侧车与桌面双开隔离自检 | 双侧车/双桌面并发隔离、目录锁冲突（`WEBVIEW_DATA_DIR_IN_USE`）、端口冲突与参数优先级 |
| [verify-app-testdata](.dev-tools/general-verification-tools/verify-app-testdata/README.md) | 双端测试数据真机端到端验收 | 真实 Go 侧车 IPC + 开发收藏桥接核验、冻结异常样本反证与 `clean` 安全回收 |
| [verify-ui-light](.dev-tools/general-verification-tools/verify-ui-light/README.md) | 轻量快检档界面验收（真机） | 隔离 Vite + 真实侧车 + 无头浏览器原生 CDP 核心交互与持久化回环 |
| [verify-ui-property](.dev-tools/general-verification-tools/verify-ui-property/README.md) | 界面级随机属性探索（真机） | 确定性 Mulberry32 原生 CDP 多步随机交互、硬不变量校验与故障留证 |
| [verify-desktop-silent](.dev-tools/general-verification-tools/verify-desktop-silent/README.md) | 完整静默实机档桌面验收（真机） | 真实 Tauri 桌面程序 + WebView2 隔离目录与原生 CDP、隐藏窗口与进程树清零 |

## 发布（Release）

- **默认方式（云端发布）**：手动触发 `.github/workflows/release.yml`（依托 `eucli-projects/fast-window-release-workflows`，零外部私有 CLI 依赖）。预演执行 `gh workflow run release.yml -f dry_run=true`，正式发布执行 `gh workflow run release.yml`；成品会发布到本仓 GitHub Releases，并自动更新 `eucli-projects/fast-window-plugins-download` 的 `catalog.json`（组织公开仓自动继承 `INDEX_REPO_TOKEN`）。
- **可选方式（本地发布）**：仅在明确要求本地执行时，先运行 `pnpm run build:app:package` 产出原始成品包，再使用同一套零依赖 Layer-2 `eucli-projects/fast-window-release-workflows` 引擎执行 `node <fast-window-release-workflows>/bin/fw-release.mjs app --core <release-workflows> --repo . --app-dir . --raw-zip <zip> --dry-run`（移除 `--dry-run` 为正式执行），不使用已退役的旧版外部发布 CLI。

<!-- edm-dep: eucli-run.json @ 4a3759cd80a6 -->
