> 归属：[应用验证插件](../README.md)

# verify-app-isolation：真实侧车与桌面双开隔离自检器

零外部工具依赖，直接基于仓内自隔离会话（`.dev-tools/common/node-cdp`）与真实二进制验证 `webview` 的全栈多实例隔离契约：

1. **同机双实例并发隔离**：并发启动两份 Go 侧车（及 Windows 真机双桌面副本），校验端口不冲突、数据目录各自收口（`<dataDir>/data`、`<dataDir>/data/browser`、`<dataDir>/data/browser-downloads`、`<dataDir>/single-instance.json`）、跨实例令牌 401 拒绝、写入互不串扰、静默隐藏窗口可见数为 0、毒化 `WEBVIEW2_USER_DATA_FOLDER` 不生效；
2. **数据目录互斥锁冲突**：向运行中侧车的数据目录再启第二份进程，断言非零退出并报 `WEBVIEW_DATA_DIR_IN_USE`，且不破坏原有实例；
3. **端口冲突显式拒绝**：预先占用回环端口再显式传 `-port`，断言非零退出且不输出 ready 帧；
4. **参数覆盖优先级**：逐级验证 `CLI > Env > launch.local.json > 默认值`（同时覆盖 Go 侧车与 Tauri 桌面壳），确认被覆盖层目录不会被误创建；
5. **停机清零与零越界**：验证全部被跟踪端口关闭、残留进程数为 0、哨兵用户主目录（`HOME` / `XDG_*` / `APPDATA` / `LOCALAPPDATA`）零写入、源码工作区零污染。

## 入口

```powershell
node .dev-tools/general-verification-tools/verify-app-isolation/run.mjs
node .dev-tools/general-verification-tools/verify-app-isolation/run.mjs --sidecar-only
node .dev-tools/general-verification-tools/verify-app-isolation/run.mjs --app-dir dist-app/v5-windows/package
go -C .dev-tools run ./cmd/run-actions --root .. atom-app-isolation
```
