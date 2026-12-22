use tauri::{Emitter, Manager};

use crate::browser_data::BrowserDataDir;
use crate::browser_downloads::{self, BrowserDownloadSettings, BrowserDownloadsPayload, NewWindowAction};
use crate::browser_stack::{
    self, active_content_window, apply_bottom_rounded_corners, apply_fullscreen_bounds,
    apply_top_rounded_corners, bar_window, browser_stack_apply_fullscreen, browser_stack_close,
    browser_stack_hide, browser_stack_is_pinned, browser_stack_restore_or_center_bar,
    browser_stack_set_pinned, browser_stack_set_suppress_hide, browser_stack_show,
    content_windows, current_stack_bounds, emit_pages_updated, load_browser_window_bounds_from_config,
    next_page_label, register_page, reset_bar_panel, restore_browser_stack_bounds_or_center,
    set_active_page, BrowserPage, BrowserPageIcon, BrowserPagesPayload, BrowserWindowState,
    BROWSER_BAR_HEIGHT, BROWSER_BAR_WINDOW_LABEL, BROWSER_STACK_TOTAL_HEIGHT, DEFAULT_STACK_HEIGHT,
    DEFAULT_STACK_WIDTH, WEBVIEW_SETTINGS_UPDATED_EVENT,
};
use crate::util::is_http_url;
use crate::webview_settings::{self, WebviewSettings};

// ── 浏览栈命令 ───────────────────────────────────────────────────────────────

#[tauri::command]
pub(crate) async fn open_browser_window(
    app: tauri::AppHandle,
    url: String,
    name: Option<String>,
    icon: Option<BrowserPageIcon>,
) -> Result<(), String> {
    open_browser_window_impl(app, url, name.unwrap_or_default(), icon, String::new()).await
}

pub(crate) async fn open_browser_window_impl(
    app: tauri::AppHandle,
    url: String,
    name: String,
    icon: Option<BrowserPageIcon>,
    space_id: String,
) -> Result<(), String> {
    let mut u = url.trim().to_string();
    if u.chars().any(|c| c.is_whitespace()) {
        return Err("url 不允许包含空白字符，请先进行 URL 编码（例如空格用 %20）".to_string());
    }
    if u.contains('\\') {
        u = u.replace('\\', "/");
    }
    if !is_http_url(&u) {
        return Err("url 必须以 http(s):// 开头".to_string());
    }

    let parsed = tauri::Url::parse(&u).map_err(|e| format!("url 解析失败: {e}"))?;
    let page_name = normalize_page_name(&name, &u);

    {
        let state = app.state::<BrowserWindowState>();
        if let Ok(mut g) = state.active.lock() {
            *g = true;
        };
        if let Ok(mut g) = state.closing.lock() {
            *g = false;
        };
    }
    browser_stack_set_suppress_hide(&app, 1500);

    // 初次打开：把主窗口位置作为浏览栈初始落点，并尝试恢复上次的窗口形态。
    if bar_window(&app).is_none() {
        if let Some(main) = app.get_webview_window("main") {
            if let Ok(pos) = main.outer_position() {
                if pos.x > -9000 && pos.y > -9000 {
                    let state = app.state::<BrowserWindowState>();
                    if let Ok(mut g) = state.last_position.lock() {
                        *g = Some(pos);
                    };
                }
            }
        }
        let state = app.state::<BrowserWindowState>();
        let has_bounds = state
            .last_bounds
            .lock()
            .ok()
            .map(|g| g.is_some())
            .unwrap_or(false);
        if !has_bounds {
            if let Some(bounds) = load_browser_window_bounds_from_config(&app) {
                if let Ok(mut g) = state.last_bounds.lock() {
                    *g = Some(bounds);
                };
            }
        }
    }

    let settings = webview_settings::load(&app);
    let video_script = webview_settings::browser_video_injection_script(&settings.video)?;
    let page_rate =
        webview_settings::clamp_video_rate(settings.video.default_rate, settings.video.max_rate);

    if bar_window(&app).is_none() {
        create_browser_bar_window(&app)?;
        browser_stack_restore_or_center_bar(&app);
    } else if let Some(bar) = bar_window(&app) {
        // 隐藏状态下再次打开收藏：先恢复 bar 位置，再让新页面沿用记忆形态。
        if !bar.is_visible().unwrap_or(false) {
            browser_stack_restore_or_center_bar(&app);
        }
    }
    reset_bar_panel(&app);

    // 新页面形态：活跃窗口实时形态优先，其次 bar 实际位置 + 记忆尺寸。
    let (pos, total) = resolve_new_page_bounds(&app);
    let fullscreen = app
        .state::<BrowserWindowState>()
        .fullscreen
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(false);

    let label = next_page_label(&app);
    let content = create_page_window(&app, &label, parsed, video_script, &space_id)?;
    browser_stack::attach_browser_stack_window_events(app.clone(), content.clone(), false);

    let Some(bar) = bar_window(&app) else {
        let _ = content.destroy();
        return Err("顶部栏窗口不存在".to_string());
    };
    if fullscreen {
        let _ = apply_fullscreen_bounds(&app, &content);
    } else {
        restore_browser_stack_bounds_or_center(&app, &bar, &content, pos, total);
    }

    if let Some(old) = active_content_window(&app) {
        let _ = old.hide();
    }

    register_page(
        &app,
        BrowserPage {
            label: label.clone(),
            name: page_name,
            icon,
            rate: page_rate,
            space_id: space_id.clone(),
        },
    );
    set_active_page(&app, Some(label));

    apply_bottom_rounded_corners(&content, 16.0);
    apply_top_rounded_corners(&bar, 16.0);
    browser_stack::browser_stack_hide_main_window(&app);
    let _ = bar.show();

    let _ = content.show();
    let _ = content.set_focus();
    emit_pages_updated(&app);
    Ok(())
}

fn normalize_page_name(name: &str, url: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        url.trim().to_string()
    } else {
        trimmed.to_string()
    }
}

fn resolve_new_page_bounds(
    app: &tauri::AppHandle,
) -> (tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>) {
    if active_content_window(app).is_some() {
        if let Some(bounds) = current_stack_bounds(app) {
            return bounds;
        }
    }

    let state = app.state::<BrowserWindowState>();
    let size = state
        .last_bounds
        .lock()
        .ok()
        .and_then(|g| *g)
        .map(|(_, size)| size)
        .unwrap_or(tauri::PhysicalSize::new(
            DEFAULT_STACK_WIDTH,
            DEFAULT_STACK_HEIGHT,
        ));
    let pos = bar_window(app)
        .and_then(|bar| bar.outer_position().ok())
        .unwrap_or(tauri::PhysicalPosition::new(0, 0));
    (pos, size)
}

/// 浏览窗口的数据空间：空标识 = 默认共享空间（会话固定目录）；非空 = 对应身份空间。
fn apply_browser_space<'a>(
    app: &tauri::AppHandle,
    mut builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>,
    space_id: &str,
) -> Result<tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>, String> {
    if space_id.is_empty() {
        // 默认空间与主窗口共享同一 WebView2 用户数据目录，须沿用主窗口合并后的额外浏览器参数
        // （含 --cdp-port 远程调试参数），避免同目录环境参数不一致触发 WebView2 状态冲突。
        let base_args = app
            .config()
            .app
            .windows
            .iter()
            .find(|w| w.label == "main")
            .and_then(|w| w.additional_browser_args.as_deref());
        if let Some(args) = crate::fw_window::merge_additional_browser_args(
            base_args,
            crate::launch_config::current().cdp_port(),
        ) {
            builder = builder.additional_browser_args(&args);
        }
        return Ok(match app.state::<BrowserDataDir>().path() {
            Some(dir) => builder.data_directory(dir.to_path_buf()),
            None => builder,
        });
    }
    let dir = crate::browser_data::ensure_identity_dir(app, space_id)?;
    Ok(builder.data_directory(dir))
}

fn create_browser_bar_window(app: &tauri::AppHandle) -> Result<(), String> {
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        BROWSER_BAR_WINDOW_LABEL,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("webview")
    .inner_size(DEFAULT_STACK_WIDTH as f64, BROWSER_BAR_HEIGHT)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false);
    let bar = apply_browser_space(app, builder, "")?
        .build()
        .map_err(|e| format!("创建顶部栏窗口失败: {e}"))?;

    browser_stack::attach_browser_stack_window_events(app.clone(), bar, true);
    Ok(())
}

fn create_page_window(
    app: &tauri::AppHandle,
    label: &str,
    url: tauri::Url,
    video_script: String,
    space_id: &str,
) -> Result<tauri::WebviewWindow, String> {
    let app_content_events = app.clone();
    let app_page_load = app.clone();
    let content_label = label.to_string();
    let page_load_label = label.to_string();
    let builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::External(url))
        .title("webview")
        .initialization_script(video_script)
        .on_page_load(move |window, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            let latest = webview_settings::load(&app_page_load);
            let page_rate = browser_stack::page_rate_for_label(&app_page_load, &page_load_label);
            if let Ok(script) =
                webview_settings::browser_video_sync_config_script(&latest.video, page_rate)
            {
                let _ = window.eval(&script);
            }
        })
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::AutomaticDownloads => {
                tauri::webview::PermissionResponse::Allow
            }
            _ => tauri::webview::PermissionResponse::Default,
        })
        .on_new_window(move |url, features| {
            if browser_downloads::parse_new_window_action(&url) == NewWindowAction::BlankPopupHelper
            {
                return browser_downloads::spawn_blank_popup_helper(
                    &app_content_events,
                    &content_label,
                    features,
                );
            }
            browser_downloads::route_non_helper_new_window(&app_content_events, &content_label, url)
        })
        .inner_size(
            DEFAULT_STACK_WIDTH as f64,
            (BROWSER_STACK_TOTAL_HEIGHT - BROWSER_BAR_HEIGHT).max(200.0),
        )
        .resizable(true)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false);
    #[cfg(not(windows))]
    let builder = {
        let app_download = app.clone();
        let download_label = label.to_string();
        builder.on_download(move |_webview, event| {
            browser_downloads::handle_download_event(&app_download, &download_label, false, event)
        })
    };
    let window = apply_browser_space(app, builder, space_id)?
        .build()
        .map_err(|e| format!("创建浏览窗口失败: {e}"))?;
    browser_downloads::attach_window_download_handler(app, &window, label, false);
    Ok(window)
}

#[tauri::command]
pub(crate) async fn close_browser_window(app: tauri::AppHandle) -> Result<(), String> {
    browser_stack_close(&app);
    Ok(())
}

#[tauri::command]
pub(crate) async fn hide_browser_stack(app: tauri::AppHandle) -> Result<(), String> {
    browser_stack::browser_stack_hide(&app);
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_stack_return_to_main(app: tauri::AppHandle) -> Result<(), String> {
    browser_stack::browser_stack_hide_to_main(&app);
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_stack_show_active(app: tauri::AppHandle) -> Result<(), String> {
    browser_stack_show(&app);
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_stack_pages(
    app: tauri::AppHandle,
) -> Result<BrowserPagesPayload, String> {
    Ok(browser_stack::pages_payload(&app))
}

#[tauri::command]
pub(crate) async fn browser_stack_activate_page(
    app: tauri::AppHandle,
    label: String,
) -> Result<(), String> {
    let label = label.trim();
    if label.is_empty() {
        return Err("label 不能为空".to_string());
    }
    browser_stack::browser_stack_activate_page(&app, label)
}

#[tauri::command]
pub(crate) async fn browser_stack_close_page(
    app: tauri::AppHandle,
    label: String,
) -> Result<(), String> {
    let label = label.trim();
    if label.is_empty() {
        return Err("label 不能为空".to_string());
    }
    browser_stack::browser_stack_close_page(&app, label)
}

#[tauri::command]
pub(crate) async fn browser_stack_reorder_pages(
    app: tauri::AppHandle,
    labels: Vec<String>,
) -> Result<(), String> {
    browser_stack::browser_stack_reorder_pages(&app, &labels)
}

#[tauri::command]
pub(crate) async fn browser_stack_set_bar_panel(
    app: tauri::AppHandle,
    open: bool,
    panel_height: f64,
) -> Result<(), String> {
    browser_stack::browser_stack_set_bar_panel(&app, open, panel_height)
}

#[tauri::command]
pub(crate) async fn browser_stack_set_active_rate(
    app: tauri::AppHandle,
    rate: f64,
) -> Result<(), String> {
    let settings = webview_settings::load(&app);
    let clamped = webview_settings::clamp_video_rate(rate, settings.video.max_rate);
    browser_stack::browser_stack_set_active_page_rate(&app, clamped);
    Ok(())
}

#[tauri::command]
pub(crate) async fn host_back(app: tauri::AppHandle) -> Result<(), String> {
    browser_stack_hide(&app);
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_go_back(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = active_content_window(&app) {
        let _ = w.eval("history.back()");
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_go_forward(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = active_content_window(&app) {
        let _ = w.eval("history.forward()");
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_reload(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = active_content_window(&app) {
        let _ = w.eval("location.reload()");
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_stack_toggle_fullscreen(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<BrowserWindowState>();
    let next = state.fullscreen.lock().ok().map(|g| !*g).unwrap_or(true);
    browser_stack_apply_fullscreen(&app, next)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_stack_get_pinned(app: tauri::AppHandle) -> Result<bool, String> {
    Ok(browser_stack_is_pinned(&app))
}

#[tauri::command]
pub(crate) async fn browser_stack_toggle_pinned(app: tauri::AppHandle) -> Result<bool, String> {
    let next = !browser_stack_is_pinned(&app);
    browser_stack_set_pinned(&app, next)
}

// ── 视频倍速命令 ─────────────────────────────────────────────────────────────

pub(crate) fn broadcast_webview_settings(app: &tauri::AppHandle) {
    let latest = webview_settings::load(app);
    sync_webview_settings_to_windows(app, &latest);
}

fn sync_webview_settings_to_windows(app: &tauri::AppHandle, next: &WebviewSettings) {
    let pages = browser_stack::pages_payload(app).pages;
    if pages.is_empty() {
        if let Ok(script) = webview_settings::browser_video_sync_config_script(&next.video, None) {
            for w in content_windows(app) {
                let _ = w.eval(&script);
            }
        }
    } else {
        // 记录即真相：按各页已调速率夹取到新上限后同步最新快捷键与配置。
        for page in pages {
            let rate = webview_settings::clamp_video_rate(page.rate, next.video.max_rate);
            if let Some(w) = app.get_webview_window(&page.label) {
                if let Ok(script) =
                    webview_settings::browser_video_sync_config_script(&next.video, Some(rate))
                {
                    let _ = w.eval(&script);
                }
            }
            browser_stack::browser_stack_set_page_rate(app, &page.label, rate);
        }
    }

    let _ = app.emit_to(
        tauri::EventTarget::webview_window(BROWSER_BAR_WINDOW_LABEL),
        WEBVIEW_SETTINGS_UPDATED_EVENT,
        next.clone(),
    );
    let _ = app.emit_to(
        tauri::EventTarget::webview_window("main"),
        WEBVIEW_SETTINGS_UPDATED_EVENT,
        next.clone(),
    );
}

#[tauri::command]
pub(crate) fn get_webview_settings(app: tauri::AppHandle) -> WebviewSettings {
    webview_settings::load(&app)
}

#[tauri::command]
pub(crate) fn set_webview_settings(
    app: tauri::AppHandle,
    settings: WebviewSettings,
) -> Result<WebviewSettings, String> {
    let next = webview_settings::save(&app, settings)?;
    sync_webview_settings_to_windows(&app, &next);
    Ok(next)
}

fn video_rate_apply_script(rate: f64) -> String {
    format!(
        r#"(function () {{
  try {{
    if (window.__fastwindowVideoSpeedToggleState) {{
      window.__fastwindowVideoSpeedToggleState.activeKey = null;
      window.__fastwindowVideoSpeedToggleState.prevRate = null;
    }}
    if (typeof window.__fastwindowVideoSpeedApplyRate === 'function') {{
      window.__fastwindowVideoSpeedApplyRate({rate});
      return;
    }}
    const list = document.querySelectorAll('video');
    for (const v of list) {{
      try {{
        v.playbackRate = {rate};
        v.defaultPlaybackRate = {rate};
      }} catch (_) {{}}
    }}
    window.__fastwindowVideoSpeedCurrentRate = {rate};
  }} catch (_) {{}}
}})();"#
    )
}

#[tauri::command]
pub(crate) fn browser_video_set_rate(app: tauri::AppHandle, rate: f64) -> Result<(), String> {
    let settings = webview_settings::load(&app);
    let r = webview_settings::clamp_video_rate(rate, settings.video.max_rate);

    let Some(w) = active_content_window(&app) else {
        return Ok(());
    };

    let _ = w.eval(video_rate_apply_script(r));
    Ok(())
}

#[tauri::command]
pub(crate) fn browser_video_toggle_preset(
    app: tauri::AppHandle,
    shortcut: String,
    rate: f64,
) -> Result<(), String> {
    let key = shortcut.trim();
    if key.is_empty() {
        return Err("shortcut 不能为空".to_string());
    }
    let settings = webview_settings::load(&app);
    let r = webview_settings::clamp_video_rate(rate, settings.video.max_rate);

    let Some(w) = active_content_window(&app) else {
        return Ok(());
    };

    let key_js = serde_json::to_string(&key).map_err(|e| format!("序列化快捷键失败: {e}"))?;
    let js = format!(
        r#"(function () {{
  try {{
    if (typeof window.__fastwindowVideoSpeedTogglePreset === 'function') {{
      window.__fastwindowVideoSpeedTogglePreset({key_js}, {r});
      return;
    }}
    if (typeof window.__fastwindowVideoSpeedApplyRate === 'function') {{
      window.__fastwindowVideoSpeedApplyRate({r});
      return;
    }}
    const list = document.querySelectorAll('video');
    for (const v of list) {{
      try {{
        v.playbackRate = {r};
        v.defaultPlaybackRate = {r};
      }} catch (_) {{}}
    }}
    window.__fastwindowVideoSpeedCurrentRate = {r};
  }} catch (_) {{}}
}})();"#,
    );
    let _ = w.eval(&js);
    Ok(())
}

#[tauri::command]
pub(crate) fn window_start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| format!("拖拽失败: {e}"))
}

// ── 浏览器下载命令 ───────────────────────────────────────────────────────────

#[tauri::command]
pub(crate) fn get_browser_download_settings(
    app: tauri::AppHandle,
) -> Result<BrowserDownloadSettings, String> {
    browser_downloads::load_settings(&app)
}

#[tauri::command]
pub(crate) fn pick_browser_download_dir(
    app: tauri::AppHandle,
) -> Result<Option<BrowserDownloadSettings>, String> {
    let Some(path) = crate::native_dialog::run_file_dialog(&app, |dialog| {
        dialog.set_title("选择浏览器下载目录").pick_folder()
    })?
    else {
        return Ok(None);
    };
    browser_downloads::set_custom_download_dir(&app, &path).map(Some)
}

#[tauri::command]
pub(crate) fn reset_browser_download_dir(
    app: tauri::AppHandle,
) -> Result<BrowserDownloadSettings, String> {
    browser_downloads::reset_download_dir(&app)
}

#[tauri::command]
pub(crate) fn open_browser_download_dir(app: tauri::AppHandle) -> Result<(), String> {
    browser_downloads::open_download_dir(&app)
}

#[tauri::command]
pub(crate) fn browser_downloads_list(
    app: tauri::AppHandle,
) -> Result<BrowserDownloadsPayload, String> {
    browser_downloads::list_downloads(&app)
}

#[tauri::command]
pub(crate) fn browser_download_open_file(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("下载记录 id 不能为空".to_string());
    }
    browser_downloads::open_download_file(&app, id)
}

#[tauri::command]
pub(crate) fn browser_download_reveal_file(
    app: tauri::AppHandle,
    id: String,
) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("下载记录 id 不能为空".to_string());
    }
    browser_downloads::reveal_download_file(&app, id)
}

#[tauri::command]
pub(crate) fn browser_download_remove(
    app: tauri::AppHandle,
    id: String,
) -> Result<BrowserDownloadsPayload, String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("下载记录 id 不能为空".to_string());
    }
    browser_downloads::remove_download_record(&app, id)
}

#[tauri::command]
pub(crate) fn browser_download_pause(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("下载记录 id 不能为空".to_string());
    }
    browser_downloads::pause_download(&app, id)
}

#[tauri::command]
pub(crate) fn browser_download_resume(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("下载记录 id 不能为空".to_string());
    }
    browser_downloads::resume_download(&app, id)
}

#[tauri::command]
pub(crate) fn browser_download_cancel(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("下载记录 id 不能为空".to_string());
    }
    browser_downloads::cancel_download(&app, id)
}

#[tauri::command]
pub(crate) fn browser_downloads_clear(
    app: tauri::AppHandle,
) -> Result<BrowserDownloadsPayload, String> {
    browser_downloads::clear_download_records(&app)
}
