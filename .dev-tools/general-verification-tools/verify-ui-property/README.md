> 归属：[长期验证原子](../README.md)

# verify-ui-property：界面级随机属性探索

零外部工具依赖：基于仓内自隔离会话（`.dev-tools/common/localinst`）与原生 CDP，在临时隔离目录内拉起真实 Go 侧车与 Vite 开发服务器，用无头 Chromium/Edge 以确定性 Mulberry32 伪随机序列连续执行多步真实界面交互，逐步校验硬不变量。

## 用法

```text
node .dev-tools/general-verification-tools/verify-ui-property/run.mjs [--seed <safeInt>] [--steps <1..500>] [--backend-exe <path>]
```

- `--seed`：伪随机种子，默认 `20261210`。动作序列只由种子与 Mulberry32 决定，可稳定复现；
- `--steps`：随机交互步数，默认 `24`，允许范围 `1..500`；
- `--backend-exe`：复用已编译的 Go 侧车；缺省时在临时隔离会话内现场执行 `go -C backend-go build` 编译最新侧车，并在结束后自动清理；
- 非法参数立即以非 0 退出。

## 动作空间

每步按固定权重从以下动作中抽取一个（`reload_page` 权重最低）：

| 动作 | 权重 | 行为 |
| --- | --- | --- |
| `fill_search` | 3 | 向搜索框填入确定性候选词，并等待输入值生效 |
| `clear_search` | 2 | 清空搜索框 |
| `open_and_close_group_dialog` | 2 | 打开分组对话框后按 `Escape` 关闭 |
| `open_and_close_settings_dialog` | 2 | 打开设置对话框后点击「完成」关闭 |
| `resize_viewport` | 2 | 在 960×640 到 1440×1000 之间调整视口 |
| `press_navigation_key` | 2 | 释放焦点后发送 `Ctrl+ArrowUp` / `Ctrl+ArrowDown` |
| `reload_page` | 1 | 刷新页面并重新等待就绪 |

## 逐步硬不变量

每步交互后立即校验：

1. 页面未捕获异常、`console error` 与 `window` 的 `error` / `unhandledrejection` 计数均为 0；
2. `MainTopbar` 的新增入口、搜索框与分组选择器仍健康挂载，主容器存在且正文非空；
3. 页面未出现「收藏数据不可用」「数据文件需要处理」「正在加载收藏数据」等加载失败提示；
4. `reload_page` 动作在刷新后重新等待页面回到 `ready` 态，再执行同一组不变量判定。

## 证据与故障复现

每次运行都会在隔离证据目录写出 `verify-ui-property.report.json`：

- 通过时：`ok: true`、`seed`、`steps`、完整的逐步 `trace`，并留存终态截图 `ui-property-final.png`（大于 1KB）；
- 失败时：立即截取故障截图 `ui-property-failure.png` 并保留证据目录，报告包含 `seed`、`failedStep`、完整 `trace` 与 `reproduceCommand`，同时向 stderr 打印可直接复现的命令并以非 0 退出。

复现失败序列：

```text
node .dev-tools/general-verification-tools/verify-ui-property/run.mjs --seed <报告中的 seed> --steps <报告中的 steps>
```

结束后硬核验：全部被跟踪端口已关闭、哨兵用户主目录零写入、源码工作区零变更。所有等待均为条件轮询，不使用盲目休眠。
