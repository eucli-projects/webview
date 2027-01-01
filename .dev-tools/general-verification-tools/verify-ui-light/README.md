> 归属：[应用验证插件](../README.md)

# verify-ui-light：轻量快检档界面验收

零外部工具依赖：基于仓内自隔离会话（`.dev-tools/common/node-cdp`）与原生 CDP，在临时隔离目录内拉起真实 Go 侧车与 Vite 开发服务器（含独立 Vite 缓存目录），用无头 Chromium/Edge 驱动真实页面完成核心交互与持久化回环。

## 用法

```text
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs [--backend-exe <path>]
```

- 未传 `--backend-exe` 时，在临时隔离会话内现场执行 `go -C backend-go build` 编译最新侧车，结束时自动清理；
- 可选环境变量 `FAST_WINDOW_CDP_BROWSER` / `CHROME_PATH` / `EDGE_PATH` 指定无头浏览器路径，缺省自动探测本机 Edge/Chrome。

## 验收项

1. `GET /__webview_dev_endpoint` 返回 200、`Cache-Control: no-store`、`ws://127.0.0.1:` 地址、非空令牌，且 `dataDir` 与隔离会话数据目录同址；
2. 直接经本机 WebSocket 向 `webview-backend.exe` 发送 `reference.health`，断言鉴权通过且数据目录一致；
3. 无头 Chromium/Edge 以 1280×800 经原生 CDP 打开页面，安装 `error` / `unhandledrejection` 监听；
4. `MainTopbar` 就绪，收藏页面进入 `ready`，无加载失败提示；
5. 创建分组 `烟测分组-01`，添加网址收藏 `示例站点`（`https://example.com`）与 `次要站点`（`https://example.org`），断言桌面网格渲染；
6. 真机 CDP 指针拖拽验收：将 `示例站点` 拖到空位 `(2,1)` 断言浮动预览卡出现且 `次要站点` 保持 `(1,0)` 不被牵连，再拖到 `次要站点` 位置断言干净 1 对 1 互换；
7. 刷新页面后两组数据与互换后的自由网格坐标仍在，证明隔离目录持久化生效；
8. `console error` 与未捕获异常均为 0，保存 `ui-light-verified.png`（> 1KB）与 `verify-ui-light.report.json`。

结束后硬核验：全部被跟踪端口已关闭、哨兵用户主目录零写入、源码工作区零变更。所有等待均为条件轮询，不使用盲目休眠。
