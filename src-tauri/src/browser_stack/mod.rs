use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

use crate::app_config;

mod bounds;
mod lifecycle;

#[cfg(test)]
mod browser_stack_test;

pub(crate) use bounds::{
    apply_bottom_rounded_corners, apply_stack_bounds_to_content, apply_top_rounded_corners,
    current_stack_bounds, load_browser_window_bounds_from_config, persist_browser_window_bounds,
    restore_browser_stack_bounds_or_center, save_browser_stack_bounds_if_valid,
    schedule_persist_browser_window_bounds,
};
#[cfg(test)]
pub(crate) use bounds::{
    load_browser_window_bounds_from_data_dir, save_browser_window_bounds_to_data_dir,
};
pub(crate) use lifecycle::{
    apply_fullscreen_bounds, browser_stack_apply_fullscreen, browser_stack_close,
    browser_stack_dispose_silently, browser_stack_hide, browser_stack_hide_to_main,
    browser_stack_restore_or_center_bar, browser_stack_show, show_page_window,
};

pub(crate) const BROWSER_BAR_WINDOW_LABEL: &str = "browser_bar";
pub(crate) const BROWSER_PAGE_LABEL_PREFIX: &str = "browser-";
pub(crate) const WEBVIEW_SETTINGS_UPDATED_EVENT: &str = "webview:settings-updated";
pub(crate) const BROWSER_PAGES_UPDATED_EVENT: &str = "browser:pages-updated";
pub(crate) const BROWSER_BAR_HEIGHT: f64 = 40.0;
pub(crate) const BROWSER_STACK_TOTAL_HEIGHT: f64 = 605.0;
pub(crate) const BROWSER_BAR_PANEL_MAX_HEIGHT: f64 = 480.0;

pub(super) const HIDDEN_POSITION_THRESHOLD: i32 = -9000;
pub(super) const MIN_CONTENT_SIZE: u32 = 200;
pub(super) const MIN_WINDOW_HEIGHT: u32 = 200;
pub(crate) const DEFAULT_STACK_WIDTH: u32 = 1020;
pub(crate) const DEFAULT_STACK_HEIGHT: u32 = BROWSER_STACK_TOTAL_HEIGHT as u32;

/// 页面图标与收藏条目图标同构（kind: color / image）。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserPageIcon {
    #[serde(default = "default_icon_kind")]
    pub(crate) kind: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) color: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) asset_id: String,
}

fn default_icon_kind() -> String {
    "color".to_string()
}

/// 浏览栈里一个已打开的页面：内容窗口 + 收藏条目信息。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserPage {
    pub(crate) label: String,
    pub(crate) name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) icon: Option<BrowserPageIcon>,
    #[serde(default = "default_page_rate")]
    pub(crate) rate: f64,
    /// 页面使用的登录空间标识（空 = 默认共享空间）。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) space_id: String,
}

fn default_page_rate() -> f64 {
    1.0
}

/// 页面列表事件与查询的统一载荷。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserPagesPayload {
    pub(crate) pages: Vec<BrowserPage>,
    pub(crate) active_label: Option<String>,
}

/// 浏览栈状态机：顶部栏 + 一组页面窗口（内容窗口）。
pub(crate) struct BrowserWindowState {
    pub(crate) active: Mutex<bool>,
    pub(crate) pages: Mutex<Vec<BrowserPage>>,
    pub(crate) active_label: Mutex<Option<String>>,
    pub(crate) next_page_seq: AtomicU64,
    /// 顶部栏下拉面板：None = 收起，Some(逻辑高度) = 展开。
    pub(crate) bar_panel: Mutex<Option<f64>>,
    pub(crate) last_position: Mutex<Option<tauri::PhysicalPosition<i32>>>,
    pub(crate) suppress_hide_until_ms: Mutex<u64>,
    pub(crate) fullscreen: Mutex<bool>,
    pub(crate) restore_bounds:
        Mutex<Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)>>,
    pub(crate) pinned: Mutex<bool>,
    pub(crate) closing: Mutex<bool>,
    pub(crate) last_bounds: Mutex<Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)>>,
    pub(crate) save_seq: AtomicU64,
}

impl Default for BrowserWindowState {
    fn default() -> Self {
        Self {
            active: Mutex::new(false),
            pages: Mutex::new(Vec::new()),
            active_label: Mutex::new(None),
            next_page_seq: AtomicU64::new(0),
            bar_panel: Mutex::new(None),
            last_position: Mutex::new(None),
            suppress_hide_until_ms: Mutex::new(0),
            fullscreen: Mutex::new(false),
            restore_bounds: Mutex::new(None),
            pinned: Mutex::new(false),
            closing: Mutex::new(false),
            last_bounds: Mutex::new(None),
            save_seq: AtomicU64::new(0),
        }
    }
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_else(|_| Duration::from_millis(0))
        .as_millis() as u64
}

// ── 页面集合访问 ─────────────────────────────────────────────────────────────

pub(crate) fn next_page_label(app: &tauri::AppHandle) -> String {
    let state = app.state::<BrowserWindowState>();
    let seq = state
        .next_page_seq
        .fetch_add(1, Ordering::Relaxed)
        .saturating_add(1);
    format!("{BROWSER_PAGE_LABEL_PREFIX}{seq}")
}

pub(crate) fn register_page(app: &tauri::AppHandle, page: BrowserPage) {
    let state = app.state::<BrowserWindowState>();
    if let Ok(mut g) = state.pages.lock() {
        g.push(page);
    };
}

pub(crate) fn set_active_page(app: &tauri::AppHandle, label: Option<String>) {
    let state = app.state::<BrowserWindowState>();
    if let Ok(mut g) = state.active_label.lock() {
        *g = label;
    };
}

pub(crate) fn active_page_label(app: &tauri::AppHandle) -> Option<String> {
    let state = app.state::<BrowserWindowState>();
    state
        .active_label
        .lock()
        .ok()
        .and_then(|g| g.clone())
}

pub(crate) fn page_labels(app: &tauri::AppHandle) -> Vec<String> {
    let state = app.state::<BrowserWindowState>();
    state
        .pages
        .lock()
        .map(|g| g.iter().map(|p| p.label.clone()).collect())
        .unwrap_or_default()
}

pub(crate) fn has_pages(app: &tauri::AppHandle) -> bool {
    let state = app.state::<BrowserWindowState>();
    state
        .pages
        .lock()
        .map(|g| !g.is_empty())
        .unwrap_or(false)
}

pub(crate) fn pages_payload(app: &tauri::AppHandle) -> BrowserPagesPayload {
    let state = app.state::<BrowserWindowState>();
    let pages = state.pages.lock().map(|g| g.clone()).unwrap_or_default();
    let active_label = active_page_label(app);
    BrowserPagesPayload {
        pages,
        active_label,
    }
}

pub(crate) fn emit_pages_updated(app: &tauri::AppHandle) {
    let payload = pages_payload(app);
    let _ = app.emit_to(
        tauri::EventTarget::webview_window(BROWSER_BAR_WINDOW_LABEL),
        BROWSER_PAGES_UPDATED_EVENT,
        payload.clone(),
    );
    let _ = app.emit_to(
        tauri::EventTarget::webview_window("main"),
        BROWSER_PAGES_UPDATED_EVENT,
        payload,
    );
}

/// 同步指定页面的倍速事实。
pub(crate) fn browser_stack_set_page_rate(app: &tauri::AppHandle, label: &str, rate: f64) {
    let state = app.state::<BrowserWindowState>();
    if let Ok(mut pages) = state.pages.lock() {
        if let Some(page) = pages.iter_mut().find(|p| p.label == label) {
            page.rate = rate;
        }
    };
}

/// 同步当前页面的倍速事实（前端在速率变化时写回，供切换页面时还原显示）。
pub(crate) fn browser_stack_set_active_page_rate(app: &tauri::AppHandle, rate: f64) {
    let Some(label) = active_page_label(app) else {
        return;
    };
    browser_stack_set_page_rate(app, &label, rate);
}

/// 查询指定页面当前记录的倍速（用于页面刷新或跳转后恢复速率）。
pub(crate) fn page_rate_for_label(app: &tauri::AppHandle, label: &str) -> Option<f64> {
    let state = app.state::<BrowserWindowState>();
    state
        .pages
        .lock()
        .ok()
        .and_then(|pages| pages.iter().find(|p| p.label == label).map(|p| p.rate))
}

pub(crate) fn bar_window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(BROWSER_BAR_WINDOW_LABEL)
}

pub(crate) fn active_content_window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    let label = active_page_label(app)?;
    app.get_webview_window(&label)
}

pub(crate) fn content_windows(app: &tauri::AppHandle) -> Vec<tauri::WebviewWindow> {
    page_labels(app)
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .collect()
}

fn window_is_active_page(app: &tauri::AppHandle, window: &tauri::WebviewWindow) -> bool {
    active_page_label(app).as_deref() == Some(window.label())
}

// ── 主窗口联动（app 语义：主窗口与浏览栈互斥可见） ─────────────────────────────

pub(super) fn hide_main_window(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
}

/// 浏览栈激活期间收起主窗口（open 等入口复用）。
pub(crate) fn browser_stack_hide_main_window(app: &tauri::AppHandle) {
    hide_main_window(app);
}

pub(super) fn show_main_window(app: &tauri::AppHandle) {
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    let state = app.state::<Arc<crate::fw_window::FwWindowState>>();
    crate::fw_window::show_and_focus(&main, &state);
}

// ── 窗口事件钩子（从宿主 app.rs 同语义移植，按窗口挂载） ────────────────────────

/// 为浏览栈窗口挂载事件钩子：联动位置、防误关、失焦自动隐藏、边界持久化。
pub(crate) fn attach_browser_stack_window_events(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    is_bar: bool,
) {
    let window_for_event = window.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Moved(_) => {
            if !is_bar && !window_is_active_page(&app, &window_for_event) {
                return;
            }
            sync_sibling_position(&app, is_bar);
            save_browser_stack_bounds_if_valid(&app);
            schedule_persist_browser_window_bounds(&app);
        }
        tauri::WindowEvent::Resized(_) => {
            if is_bar {
                bounds::apply_bar_corner_shape(&window_for_event, bar_panel_is_open(&app));
                save_browser_stack_bounds_if_valid(&app);
                schedule_persist_browser_window_bounds(&app);
            } else if window_is_active_page(&app, &window_for_event) {
                sync_bar_size(&app);
                apply_bottom_rounded_corners(&window_for_event, 16.0);
                save_browser_stack_bounds_if_valid(&app);
                schedule_persist_browser_window_bounds(&app);
            }
        }
        tauri::WindowEvent::CloseRequested { api, .. } => {
            if browser_stack_is_closing(&app) {
                return;
            }
            api.prevent_close();
            browser_stack_hide_to_main(&app);
        }
        tauri::WindowEvent::Focused(focused) => {
            if *focused {
                return;
            }
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(120)).await;
                if browser_stack_is_closing(&app)
                    || browser_stack_is_pinned(&app)
                    || browser_stack_is_focused(&app)
                    || browser_stack_should_suppress_hide(&app)
                {
                    return;
                }
                // 失焦收起后直接退场，不再回退主窗口（焦点留在此前点击处），
                // 由快捷键/托盘/顶部栏按钮按需唤起下一层。
                browser_stack_hide(&app);
            });
        }
        tauri::WindowEvent::Destroyed => {
            if is_bar || browser_stack_is_closing(&app) {
                return;
            }
            let label = window_for_event.label().to_string();
            handle_page_window_destroyed(&app, &label);
        }
        _ => {}
    });
}

/// 页面窗口被销毁（非我方 close_page 路径）时收敛页面集合。
fn handle_page_window_destroyed(app: &tauri::AppHandle, label: &str) {
    let state = app.state::<BrowserWindowState>();
    let was_tracked = state
        .pages
        .lock()
        .map(|g| g.iter().any(|p| p.label == label))
        .unwrap_or(false);
    if !was_tracked {
        return;
    }
    let _ = browser_stack_close_page(app, label);
}

fn sync_sibling_position(app: &tauri::AppHandle, is_bar: bool) {
    let (Some(bar), Some(content)) = (bar_window(app), active_content_window(app)) else {
        return;
    };
    let bar_h = browser_stack_bar_height_px(&bar);
    if is_bar {
        if let Ok(p) = bar.outer_position() {
            let desired = tauri::PhysicalPosition::new(p.x, p.y + bar_h as i32);
            if content.outer_position().ok() != Some(desired) {
                let _ = content.set_position(desired);
            }
        }
    } else if let Ok(p) = content.outer_position() {
        let desired = tauri::PhysicalPosition::new(p.x, p.y - bar_h as i32);
        if bar.outer_position().ok() != Some(desired) {
            let _ = bar.set_position(desired);
        }
    }
}

fn sync_bar_size(app: &tauri::AppHandle) {
    let (Some(_bar), Some(content)) = (bar_window(app), active_content_window(app)) else {
        return;
    };
    let content_w = content.inner_size().ok().map(|s| s.width).unwrap_or(0);
    if content_w > 0 {
        apply_bar_window_layout(app, Some(content_w));
    }
}

// ── 窗口状态查询/变更 ──────────────────────────────────────────────────────────

pub(crate) fn browser_stack_set_always_on_top(app: &tauri::AppHandle, enable: bool) {
    if let Some(w) = bar_window(app) {
        let _ = w.set_always_on_top(enable);
    }
    for content in content_windows(app) {
        let _ = content.set_always_on_top(enable);
    }
}

pub(crate) fn browser_stack_is_pinned(app: &tauri::AppHandle) -> bool {
    let state = app.state::<BrowserWindowState>();
    state.pinned.lock().ok().map(|g| *g).unwrap_or(false)
}

pub(crate) fn load_browser_window_pinned_from_data_dir(data_dir: &Path) -> bool {
    let path = app_config::app_config_path_for(data_dir);
    let Ok(map) = app_config::read_config_map_at(&path) else {
        return false;
    };
    map.get(app_config::BROWSER_WINDOW_PINNED_KEY)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

pub(crate) fn save_browser_window_pinned_to_data_dir(
    data_dir: &Path,
    pinned: bool,
) -> Result<(), String> {
    let path = app_config::app_config_path_for(data_dir);
    app_config::update_config_map_at(&path, |map| {
        map.insert(
            app_config::BROWSER_WINDOW_PINNED_KEY.to_string(),
            serde_json::Value::Bool(pinned),
        );
        Ok(())
    })
}

/// 启动或切换数据目录时从持久配置还原图钉置顶偏好。
pub(crate) fn hydrate_pinned_from_config(app: &tauri::AppHandle) {
    let pinned = crate::data_dir::resolve_data_dir(app)
        .map(|dir| load_browser_window_pinned_from_data_dir(&dir))
        .unwrap_or(false);
    let state = app.state::<BrowserWindowState>();
    if let Ok(mut g) = state.pinned.lock() {
        *g = pinned;
    }
    if pinned {
        browser_stack_set_always_on_top(app, true);
    }
}

/// 原子持久化后再更新内存图钉状态，保证磁盘与内存事实一致。
pub(crate) fn browser_stack_set_pinned(
    app: &tauri::AppHandle,
    pinned: bool,
) -> Result<bool, String> {
    let data_dir = crate::data_dir::resolve_data_dir(app)?;
    save_browser_window_pinned_to_data_dir(&data_dir, pinned)?;
    let state = app.state::<BrowserWindowState>();
    let mut g = state
        .pinned
        .lock()
        .map_err(|_| "浏览窗口状态锁定失败".to_string())?;
    *g = pinned;
    drop(g);
    if pinned {
        browser_stack_set_always_on_top(app, true);
    }
    Ok(pinned)
}

pub(crate) fn bar_panel_is_open(app: &tauri::AppHandle) -> bool {
    bar_panel_state(app).is_some()
}

fn bar_panel_state(app: &tauri::AppHandle) -> Option<f64> {
    let state = app.state::<BrowserWindowState>();
    state.bar_panel.lock().ok().and_then(|g| *g)
}

/// 顶部栏窗口尺寸的唯一机制：条高固定 + 下拉面板展开高度，宽度可按需同步。
pub(super) fn apply_bar_window_layout(app: &tauri::AppHandle, width_px: Option<u32>) {
    let Some(bar) = bar_window(app) else {
        return;
    };
    let scale = bar.scale_factor().unwrap_or(1.0).max(0.0001);
    let width = width_px
        .or_else(|| bar.inner_size().ok().map(|s| s.width))
        .unwrap_or_else(|| (DEFAULT_STACK_WIDTH as f64 * scale).round() as u32);
    let (open, panel_height) = match bar_panel_state(app) {
        Some(height) => (true, height),
        None => (false, 0.0),
    };
    let height_logical = BROWSER_BAR_HEIGHT + if open { panel_height } else { 0.0 };
    let _ = bar.set_size(tauri::LogicalSize::new(width as f64 / scale, height_logical));
    bounds::apply_bar_corner_shape(&bar, open);
}

/// 条高恒为 BROWSER_BAR_HEIGHT（按缩放换算）；下拉面板展开时窗口临时增高不参与计算。
pub(crate) fn browser_stack_bar_height_px(bar: &tauri::WebviewWindow) -> u32 {
    let scale = bar.scale_factor().unwrap_or(1.0);
    (BROWSER_BAR_HEIGHT * scale).round().max(1.0) as u32
}

pub(crate) fn browser_stack_exists(app: &tauri::AppHandle) -> bool {
    bar_window(app).is_some() && has_pages(app)
}

/// 唤醒偏好：浏览栈存在且处于“活跃”会话时，应唤浏览栈而非主窗口。
pub(crate) fn browser_stack_preferred(app: &tauri::AppHandle) -> bool {
    if !browser_stack_exists(app) {
        return false;
    }
    app.state::<BrowserWindowState>()
        .active
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(false)
}

pub(crate) fn browser_stack_is_focused(app: &tauri::AppHandle) -> bool {
    if let Some(bar) = bar_window(app) {
        if bar.is_focused().ok().unwrap_or(false) {
            return true;
        }
    }
    content_windows(app)
        .iter()
        .any(|w| w.is_focused().ok().unwrap_or(false))
}

pub(crate) fn browser_stack_is_visible(app: &tauri::AppHandle) -> bool {
    let bar_visible = bar_window(app)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let active_visible = active_content_window(app)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    bar_visible && active_visible
}

pub(crate) fn browser_stack_set_suppress_hide(app: &tauri::AppHandle, duration_ms: u64) {
    let state = app.state::<BrowserWindowState>();
    let until = now_ms().saturating_add(duration_ms);
    if let Ok(mut g) = state.suppress_hide_until_ms.lock() {
        *g = (*g).max(until);
    };
}

pub(crate) fn browser_stack_should_suppress_hide(app: &tauri::AppHandle) -> bool {
    let state = app.state::<BrowserWindowState>();
    let until = state
        .suppress_hide_until_ms
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(0);
    now_ms() < until
}

pub(crate) fn browser_stack_is_closing(app: &tauri::AppHandle) -> bool {
    let state = app.state::<BrowserWindowState>();
    state.closing.lock().ok().map(|g| *g).unwrap_or(false)
}

pub(crate) fn browser_stack_set_closing(app: &tauri::AppHandle, closing: bool) {
    let state = app.state::<BrowserWindowState>();
    if let Ok(mut g) = state.closing.lock() {
        *g = closing;
    };
}

// ── 页面切换 / 单页关闭 / 排序 / 面板高度 ──────────────────────────────────────

pub(crate) fn browser_stack_activate_page(
    app: &tauri::AppHandle,
    label: &str,
) -> Result<(), String> {
    let state = app.state::<BrowserWindowState>();
    let exists = state
        .pages
        .lock()
        .map(|g| g.iter().any(|p| p.label == label))
        .unwrap_or(false);
    if !exists {
        return Err(format!("页面不存在: {label}"));
    }

    let stack_visible = bar_window(app)
        .map(|bar| bar.is_visible().unwrap_or(false))
        .unwrap_or(false);

    if active_page_label(app).as_deref() == Some(label) {
        if !stack_visible {
            return Ok(());
        }
        if let Some(window) = app.get_webview_window(label) {
            if !window.is_visible().unwrap_or(false) {
                show_page_window(app, label);
            }
        }
        return Ok(());
    }

    if stack_visible {
        browser_stack_set_suppress_hide(app, 800);
        save_browser_stack_bounds_if_valid(app);

        if let Some(old) = active_content_window(app) {
            let _ = old.hide();
        }
    }
    set_active_page(app, Some(label.to_string()));
    if stack_visible {
        show_page_window(app, label);
    }
    emit_pages_updated(app);
    Ok(())
}

pub(crate) fn browser_stack_close_page(app: &tauri::AppHandle, label: &str) -> Result<(), String> {
    let state = app.state::<BrowserWindowState>();
    let (was_active, next_active, empty) = {
        let mut pages = state
            .pages
            .lock()
            .map_err(|_| "页面列表锁定失败".to_string())?;
        let Some(index) = pages.iter().position(|p| p.label == label) else {
            return Err(format!("页面不存在: {label}"));
        };
        pages.remove(index);
        let active = state.active_label.lock().ok().and_then(|g| g.clone());
        let was_active = active.as_deref() == Some(label);
        let next_active = if was_active && !pages.is_empty() {
            Some(pages[index.min(pages.len() - 1)].label.clone())
        } else {
            None
        };
        (was_active, next_active, pages.is_empty())
    };

    if let Some(window) = app.get_webview_window(label) {
        let _ = window.destroy();
    }
    crate::browser_downloads::cleanup_for_closed_page(app, label);

    let stack_visible = bar_window(app)
        .map(|bar| bar.is_visible().unwrap_or(false))
        .unwrap_or(false);

    if empty {
        if stack_visible {
            browser_stack_close(app);
        } else {
            browser_stack_dispose_silently(app);
        }
        return Ok(());
    }

    if was_active {
        if let Some(next) = next_active {
            set_active_page(app, Some(next.clone()));
            if stack_visible {
                browser_stack_set_suppress_hide(app, 800);
                show_page_window(app, &next);
            }
        }
    }
    emit_pages_updated(app);
    Ok(())
}

pub(crate) fn reorder_pages_by_labels(
    pages: &mut Vec<BrowserPage>,
    labels: &[String],
) -> Result<bool, String> {
    if labels.len() != pages.len() {
        return Err("页面顺序数量与当前已打开页面不匹配".to_string());
    }
    let index_by_label: HashMap<&str, usize> = pages
        .iter()
        .enumerate()
        .map(|(index, page)| (page.label.as_str(), index))
        .collect();
    let mut seen = HashSet::with_capacity(labels.len());
    let mut ordered_indices = Vec::with_capacity(labels.len());
    for raw in labels {
        let label = raw.trim();
        if label.is_empty() {
            return Err("页面标识不能为空".to_string());
        }
        if !seen.insert(label) {
            return Err(format!("页面顺序包含重复项: {label}"));
        }
        let Some(&index) = index_by_label.get(label) else {
            return Err(format!("页面不存在: {label}"));
        };
        ordered_indices.push(index);
    }

    if ordered_indices.iter().enumerate().all(|(pos, &idx)| pos == idx) {
        return Ok(false);
    }

    let mut slots: Vec<Option<BrowserPage>> = pages.drain(..).map(Some).collect();
    for idx in ordered_indices {
        if let Some(page) = slots[idx].take() {
            pages.push(page);
        }
    }
    Ok(true)
}

pub(crate) fn browser_stack_reorder_pages(
    app: &tauri::AppHandle,
    labels: &[String],
) -> Result<(), String> {
    let changed = {
        let state = app.state::<BrowserWindowState>();
        let mut pages = state
            .pages
            .lock()
            .map_err(|_| "页面列表锁定失败".to_string())?;
        reorder_pages_by_labels(&mut pages, labels)?
    };
    if changed {
        emit_pages_updated(app);
    }
    Ok(())
}

/// 顶部栏下拉面板：展开时窗口在条高之上临时增高，收起时复位。
pub(crate) fn browser_stack_set_bar_panel(
    app: &tauri::AppHandle,
    open: bool,
    panel_height: f64,
) -> Result<(), String> {
    if bar_window(app).is_none() {
        return Err("顶部栏窗口不存在".to_string());
    }
    let extra = panel_height.clamp(0.0, BROWSER_BAR_PANEL_MAX_HEIGHT);
    let open = open && extra > 0.0;

    let state = app.state::<BrowserWindowState>();
    if let Ok(mut g) = state.bar_panel.lock() {
        *g = if open { Some(extra) } else { None };
    };
    apply_bar_window_layout(app, None);
    Ok(())
}

pub(crate) fn reset_bar_panel(app: &tauri::AppHandle) {
    if !bar_panel_is_open(app) {
        return;
    }
    let state = app.state::<BrowserWindowState>();
    if let Ok(mut g) = state.bar_panel.lock() {
        *g = None;
    };
    apply_bar_window_layout(app, None);
}
