> 归属：[文档总索引](README.md)

# 开发、构建与测试

本应用采用 Tauri v2（Rust）+ React/Vite（pnpm）+ Go sidecar 架构。完整脚本清单以 `package.json` 为准，应用声明以 `fw-app.json` 为准。

如需自定义输出目录或多实例并行调试，先看 [dev/README.md](../dev/README.md) 与 [launch/README.md](../launch/README.md)。

## 常用开发与构建入口

```powershell
pnpm run tauri:dev           # 开发启动（前端端口按 WEBVIEW_DEV_SERVER_PORT / launch/launch.local.json 对齐）
pnpm run build:backend       # 编译 Go sidecar
pnpm run build:ui            # backend + vite + resources
pnpm run build:app:dev       # 装配开发态程序目录
pnpm run build:app           # 装配正式态程序目录
pnpm run apps:version:check  # 校验版本号一致性
```

## 自动化验证

本地与云端共享同一套基于仓根 `eucli-run.json` 的动作清单，既可以通过 `eucli-run` 调用，也可以直接通过仓库内置的零依赖动作执行器运行：

| 命令 | 用途 |
| --- | --- |
| `node scripts/run-eucli-actions.mjs --list` | 查看全部可用动作名 |
| `node scripts/run-eucli-actions.mjs verify-static` | 静态门禁：TS/ESLint/Go Lint/Clippy + 密钥扫描 + 文档一跳门禁 + 版本一致性 |
| `node scripts/run-eucli-actions.mjs verify-unit` | 全量单测与属性测试（构建脚本、Vitest、界面脚本、Go、Rust、属性、密钥扫描、文档体检、测试数据、隔离、`ci-route` 与 `dev-preview` 自测） |
| `node scripts/run-eucli-actions.mjs dev-preview` | 一键拉起本地隔离桌面预览实例（自动灌数与分配 CDP 端口） |
| `node scripts/run-eucli-actions.mjs package` | 正式编译并装配 Windows 商店基础成品包（zip） |
| `node scripts/run-eucli-actions.mjs verify-instances` | 默认路由到云端 CI 执行全量真机实例验收（未提交/未推送时拦截并提示） |
| `node scripts/run-eucli-actions.mjs verify-instances-local` | 本机兜底：仓内自隔离真机验证（自隔离自检 + 测试数据真机 + 界面快检与属性探索 + 桌面静默实机） |
| `node scripts/run-eucli-actions.mjs ci-status` | 查看最近 5 次云端 CI 运行状态（`gh run list --limit 5`） |
| `node scripts/run-eucli-actions.mjs ci-watch` | 按 30 秒间隔监听云端 CI 并返回退出码（`gh run watch --interval 30 --exit-status`） |
| `eucli-run run webview verify-fast` | 本地快速闭环：静态检查 + 属性单测 + 轻量界面验收 |
| `eucli-run run webview verify-all` | 默认路由到云端 CI 执行整仓全量验收（复用已有结果或按 30 秒间隔接管） |
| `eucli-run run webview verify-all-local` | 本机兜底：整仓全量验收（`verify-static` → `verify-unit` → `verify-instances-local`） |
| `eucli-run run webview testdata-list` | 查看测试数据生成器预设与主题清单 |

底层 `atom-*` 原子与上层 `verify-*` 自由叠层封装的真实契约以 `eucli-run.json` 为准；各原子职责、参数与测试数据生成器的完整用法见：

- [开发工具入口](../.dev-tools/README.md)
- [本地隔离预览启动器](../.dev-tools/dev-preview/README.md)
- [共享自隔离底座](../.dev-tools/common/README.md)
- [默认云端 CI 路由器](../.dev-tools/ci-route/README.md)
- [长期验证原子](../.dev-tools/general-verification-tools/README.md)
- [测试数据生成器](../.dev-tools/eucli-testdata/README.md)

## Windows 云端 CI 与分支协作流

仓库通过 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 在 GitHub Actions `windows-latest` 上运行全栈云端验证（直接调用 `node scripts/run-eucli-actions.mjs`）：

- **云端自动执行**：`verify-static`（静态检查、密钥扫描、文档一跳门禁、版本校验）→ `verify-unit`（全量单测、属性测试、`atom-test-doc-check`、隔离库与 `ci-route` 路由单测）→ `package`（Windows 正式编译、元数据核验与成品 zip 打包）→ `verify-instances-local`（`runner.os == 'Windows'`，双实例自隔离自检、测试数据真机、原生 CDP 界面快检/属性探索、静默桌面实机验收，避免触发 `ci-route` 防递归守卫）→ 上传 14 天构建产物。同时由独立轻量工作流 [`.github/workflows/doc-check.yml`](../.github/workflows/doc-check.yml) 调用 `eucli-doc-manager` 共享可复用工作流在十余秒内完成严格文档体检（纯 `**/*.md` 文档变更自动跳过重型 `ci.yml`）。
- **零外部托管依赖**：全部真机与界面验证已迁至仓内自隔离会话（`.dev-tools/common/localinst`）与原生 CDP，可在本地与 GitHub Actions `windows-latest` 直接无依赖运行。

推荐日常协作流程：

```powershell
# 1. 从最新 main 开独立开发分支（main 保持干净，不直接提交）
git switch main
git pull --ff-only
git switch -c feat/your-feature

# 2. 本地改完后推分支，自动触发云端 Windows CI 全检、打包与真机验证
#    推送 feat/**、fix/**、chore/**、ci/** 会自动触发工作流
git push -u origin feat/your-feature
gh run watch --interval 30 --exit-status
# 也可通过统一动作入口查看或监听云端 CI：
# node scripts/run-eucli-actions.mjs ci-status
# node scripts/run-eucli-actions.mjs ci-watch

# 3. 确认云端全绿后发起 PR 合入 main 并删除分支
gh pr create --base main --head feat/your-feature
```

<!-- edm-dep: package.json @ 07aa07e72c02 -->
<!-- edm-dep: fw-app.json @ 9cf09f299151 -->
<!-- edm-dep: eucli-run.json @ f99ef0ea2221 -->
