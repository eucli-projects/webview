> 归属：[长期验证原子](../README.md)

# verify-desktop-silent：完整静默实机档验收

零外部工具依赖：基于仓内自隔离会话（`.dev-tools/common/localinst`）与原生 CDP，把已装配桌面包复制到临时隔离目录，直接通过 CLI 参数（`--instance` / `--data-dir` / `--cdp-port` / `--fw-launched --fw-action hide`）静默启动真实 `webview.exe`，并接入 WebView2 远程调试端口完成全栈验收。

## 用法

```text
node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs [--app-dir <dir>] [--build-if-missing]
```

- 未传 `--app-dir` 时依次探测 `dist-app/v5-windows/package`、`dist-app/v5-windows-dev/package`；
- 均缺失且传入 `--build-if-missing` 时执行 `pnpm run build:app:dev`；
- 仅修改临时隔离副本，绝不改写源应用目录。

## 前提应用包

应用包目录必须包含 `webview.exe`（以及 `webview-backend.exe` 与前端静态资源）。启动时同时注入毒化的 `WEBVIEW2_USER_DATA_FOLDER` 环境变量，验证 `webview` 主动清除外部污染、严格把默认浏览器空间收口在 `<dataDir>/data/browser`。

## 验收项

1. `/json/version` 与 `/json/list` 出现应用页面目标（`http://tauri.localhost` 或 `http://127.0.0.1`）；
2. PowerShell + `user32.dll` 枚举运行中的 `webview.exe` 顶层窗口：可见应用窗口数为 0，`Tauri Window` 不可见，`MainWindowHandle` 为 0 或仅指向 `Tao Thread Event Target` / `IME` / `MSCTFIME UI` 基础设施窗口；
3. `msedgewebview2.exe` 进程命令行 `--user-data-dir` 严格指向 `<dataDir>/data/browser`，毒化目录与多余 `webview2/` 均未被创建；
4. `single-instance.json` 收口于 `<dataDir>/single-instance.json`，哨兵主目录（`HOME` / `XDG_*` / `APPDATA` / `LOCALAPPDATA`）零越界；
5. 原生 CDP 接入真机 WebView2：核验 `window.__TAURI_INTERNALS__` 为对象，`MainTopbar` 与收藏页面进入 `ready`，`console error` 与未捕获异常均为 0；
6. 保存 `desktop-silent-verified.png`（> 1KB）与 `verify-desktop-silent.report.json`。

结束后硬核验：路径位于隔离副本或命令行含隔离数据目录的残留进程数为 0；`127.0.0.1:<cdpPort>` 已关闭不可建连；哨兵主目录全空；源码工作区零变更。
