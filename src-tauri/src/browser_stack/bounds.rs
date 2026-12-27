//! 浏览栈窗口形态、边界持久化与 Windows 圆角区域裁剪。

use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::app_config;

use super::{
    active_content_window, apply_bar_window_layout, bar_window, browser_stack_bar_height_px,
    browser_stack_restore_or_center_bar, BrowserWindowState, BROWSER_BAR_HEIGHT,
    HIDDEN_POSITION_THRESHOLD, MIN_CONTENT_SIZE, MIN_WINDOW_HEIGHT,
};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedWindowBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

/// 当前窗口形态：bar 位置 + 总尺寸（条高 + 内容高）；实时数据优先，其次记忆。
pub(crate) fn current_stack_bounds(
    app: &tauri::AppHandle,
) -> Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)> {
    if let (Some(bar), Some(content)) = (bar_window(app), active_content_window(app)) {
        let pos = bar.outer_position().ok();
        let size = content.inner_size().ok();
        let visible = content.is_visible().ok().unwrap_or(false);
        if visible {
            if let (Some(pos), Some(size)) = (pos, size) {
                if pos.x > HIDDEN_POSITION_THRESHOLD
                    && pos.y > HIDDEN_POSITION_THRESHOLD
                    && size.width >= MIN_CONTENT_SIZE
                    && size.height >= 150
                {
                    let bar_h = browser_stack_bar_height_px(&bar);
                    return Some((
                        pos,
                        tauri::PhysicalSize::new(size.width, bar_h.saturating_add(size.height)),
                    ));
                }
            }
        }
    }

    let state = app.state::<BrowserWindowState>();
    state.last_bounds.lock().ok().and_then(|g| *g)
}

/// 把窗口形态应用到内容窗口（位置换算为 bar 下方）。
pub(crate) fn apply_stack_bounds_to_content(
    app: &tauri::AppHandle,
    content: &tauri::WebviewWindow,
    pos: tauri::PhysicalPosition<i32>,
    total: tauri::PhysicalSize<u32>,
) {
    let bar_h = bar_window(app)
        .map(|bar| browser_stack_bar_height_px(&bar))
        .unwrap_or_else(|| (BROWSER_BAR_HEIGHT * content.scale_factor().unwrap_or(1.0)) as u32);
    let content_h = total.height.saturating_sub(bar_h).max(1);
    let _ = content.set_position(tauri::PhysicalPosition::new(pos.x, pos.y + bar_h as i32));
    let _ = content.set_size(tauri::PhysicalSize::new(total.width, content_h));
}

pub(crate) fn remember_stack_bounds(
    app: &tauri::AppHandle,
    pos: tauri::PhysicalPosition<i32>,
    total: tauri::PhysicalSize<u32>,
) {
    let state = app.state::<BrowserWindowState>();
    if state.fullscreen.lock().ok().map(|g| *g).unwrap_or(false) {
        return;
    }
    if let Ok(mut g) = state.last_bounds.lock() {
        *g = Some((pos, total));
    };
}

fn parse_persisted_window_bounds(
    map: &serde_json::Map<String, serde_json::Value>,
) -> Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)> {
    let raw = map.get(app_config::BROWSER_WINDOW_BOUNDS_KEY)?.clone();
    let parsed = serde_json::from_value::<PersistedWindowBounds>(raw).ok()?;

    if parsed.x <= HIDDEN_POSITION_THRESHOLD || parsed.y <= HIDDEN_POSITION_THRESHOLD {
        return None;
    }
    if parsed.width < MIN_WINDOW_HEIGHT || parsed.height < MIN_WINDOW_HEIGHT {
        return None;
    }
    if parsed.width > 20000 || parsed.height > 20000 {
        return None;
    }

    Some((
        tauri::PhysicalPosition::new(parsed.x, parsed.y),
        tauri::PhysicalSize::new(parsed.width, parsed.height),
    ))
}

pub(crate) fn load_browser_window_bounds_from_data_dir(
    data_dir: &Path,
) -> Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)> {
    let path = app_config::app_config_path_for(data_dir);
    let map = app_config::read_config_map_at(&path).ok()?;
    parse_persisted_window_bounds(&map)
}

pub(crate) fn save_browser_window_bounds_to_data_dir(
    data_dir: &Path,
    pos: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
) -> Result<(), String> {
    if pos.x <= HIDDEN_POSITION_THRESHOLD
        || pos.y <= HIDDEN_POSITION_THRESHOLD
        || size.width < MIN_WINDOW_HEIGHT
        || size.height < MIN_WINDOW_HEIGHT
    {
        return Ok(());
    }
    let bounds = PersistedWindowBounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    };
    let v = serde_json::to_value(bounds).map_err(|e| format!("序列化浏览窗边界失败: {e}"))?;
    let path = app_config::app_config_path_for(data_dir);
    app_config::update_config_map_at(&path, |map| {
        map.insert(app_config::BROWSER_WINDOW_BOUNDS_KEY.to_string(), v);
        Ok(())
    })
}

pub(crate) fn load_browser_window_bounds_from_config(
    app: &tauri::AppHandle,
) -> Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)> {
    let data_dir = crate::data_dir::resolve_data_dir(app).ok()?;
    load_browser_window_bounds_from_data_dir(&data_dir)
}

pub(crate) fn persist_browser_window_bounds(
    app: &tauri::AppHandle,
    state: &BrowserWindowState,
) {
    let saved = state.last_bounds.lock().ok().and_then(|g| *g);
    let Some((pos, size)) = saved else {
        return;
    };
    let Ok(data_dir) = crate::data_dir::resolve_data_dir(app) else {
        return;
    };
    let _ = save_browser_window_bounds_to_data_dir(&data_dir, pos, size);
}

pub(crate) fn schedule_persist_browser_window_bounds(app: &tauri::AppHandle) {
    let state = app.state::<BrowserWindowState>();
    let next = state
        .save_seq
        .fetch_add(1, Ordering::Relaxed)
        .saturating_add(1);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(350)).await;
        let state = app.state::<BrowserWindowState>();
        if state.save_seq.load(Ordering::Relaxed) != next {
            return;
        }
        persist_browser_window_bounds(&app, &state);
    });
}

pub(crate) fn save_browser_stack_bounds_if_valid(app: &tauri::AppHandle) {
    let state = app.state::<BrowserWindowState>();
    if state.fullscreen.lock().ok().map(|g| *g).unwrap_or(false) {
        return;
    }

    let (Some(bar), Some(content)) = (bar_window(app), active_content_window(app)) else {
        return;
    };

    let Ok(pos) = bar.outer_position() else {
        return;
    };
    if pos.x <= HIDDEN_POSITION_THRESHOLD || pos.y <= HIDDEN_POSITION_THRESHOLD {
        return;
    }

    let Ok(content_size) = content.inner_size() else {
        return;
    };
    if content_size.width < MIN_CONTENT_SIZE || content_size.height < 150 {
        return;
    }

    let bar_h = browser_stack_bar_height_px(&bar);
    let total = tauri::PhysicalSize::new(
        content_size.width,
        bar_h.saturating_add(content_size.height),
    );

    if let Ok(mut g) = state.last_bounds.lock() {
        *g = Some((pos, total));
    };
}

pub(crate) fn restore_browser_stack_bounds_or_center(
    app: &tauri::AppHandle,
    bar: &tauri::WebviewWindow,
    content: &tauri::WebviewWindow,
    pos: tauri::PhysicalPosition<i32>,
    total: tauri::PhysicalSize<u32>,
) {
    let monitors = bar.available_monitors().unwrap_or_default();
    let mut next_pos = pos;
    let mut next_total = total;

    if !monitors.is_empty() {
        let mut intersected: Option<tauri::PhysicalRect<i32, u32>> = None;
        for m in &monitors {
            let wa = *m.work_area();
            if rect_intersects(
                next_pos,
                next_total,
                wa.position,
                tauri::PhysicalSize::new(wa.size.width, wa.size.height),
            ) {
                intersected = Some(wa);
                break;
            }
        }

        if let Some(wa) = intersected {
            let max_w = wa.size.width.max(1);
            let max_h = wa.size.height.max(1);
            next_total =
                tauri::PhysicalSize::new(next_total.width.min(max_w), next_total.height.min(max_h));

            let min_x = wa.position.x;
            let min_y = wa.position.y;
            let max_x = wa.position.x + wa.size.width as i32 - next_total.width as i32;
            let max_y = wa.position.y + wa.size.height as i32 - next_total.height as i32;
            next_pos = tauri::PhysicalPosition::new(
                clamp_i32(next_pos.x, min_x, max_x),
                clamp_i32(next_pos.y, min_y, max_y),
            );
        } else if let Some(m) = bar
            .primary_monitor()
            .ok()
            .flatten()
            .or_else(|| bar.current_monitor().ok().flatten())
        {
            let wa = *m.work_area();
            let max_w = wa.size.width.max(1);
            let max_h = wa.size.height.max(1);
            next_total = tauri::PhysicalSize::new(
                next_total.width.min(max_w),
                next_total.height.min(max_h),
            );
            let x = wa.position.x + ((wa.size.width as i32 - next_total.width as i32) / 2);
            let y = wa.position.y + ((wa.size.height as i32 - next_total.height as i32) / 2);
            next_pos = tauri::PhysicalPosition::new(x, y);
        } else {
            let _ = bar.center();
            if let Ok(p) = bar.outer_position() {
                next_pos = p;
            }
        }
    }

    let bar_h = browser_stack_bar_height_px(bar);
    if next_total.height <= bar_h.saturating_add(50) || next_total.width < 200 {
        browser_stack_restore_or_center_bar(app);
        return;
    }

    remember_stack_bounds(app, next_pos, next_total);

    let content_h = next_total.height.saturating_sub(bar_h).max(1);
    let _ = bar.set_position(next_pos);
    apply_bar_window_layout(app, Some(next_total.width));

    let _ = content.set_position(tauri::PhysicalPosition::new(
        next_pos.x,
        next_pos.y + bar_h as i32,
    ));
    let _ = content.set_size(tauri::PhysicalSize::new(next_total.width, content_h));
}

pub(super) fn rect_intersects(
    pos: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    other_pos: tauri::PhysicalPosition<i32>,
    other_size: tauri::PhysicalSize<u32>,
) -> bool {
    let pos2 = tauri::PhysicalPosition::new(
        pos.x.saturating_add(size.width as i32),
        pos.y.saturating_add(size.height as i32),
    );
    let other_pos2 = tauri::PhysicalPosition::new(
        other_pos.x.saturating_add(other_size.width as i32),
        other_pos.y.saturating_add(other_size.height as i32),
    );
    !(pos2.x <= other_pos.x
        || pos2.y <= other_pos.y
        || other_pos2.x <= pos.x
        || other_pos2.y <= pos.y)
}

fn clamp_i32(value: i32, min: i32, max: i32) -> i32 {
    value.max(min).min(max)
}

// ── Windows 圆角特技（统一内核：按形态裁剪窗口区域） ────────────────────────────

#[cfg(windows)]
#[derive(Clone, Copy, PartialEq)]
enum CornerShape {
    /// 顶部圆角、底部平边（贴在内容窗口上方）。
    Top,
    /// 底部圆角、顶部平边（贴在顶部栏下方）。
    Bottom,
    /// 四角圆角（下拉面板展开时）。
    All,
}

#[cfg(windows)]
fn apply_rounded_corners_impl(
    window: &tauri::WebviewWindow,
    radius_dip: f64,
    shape: CornerShape,
) {
    use windows::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, GDI_REGION_TYPE,
        RGN_OR,
    };

    let hwnd = match window.hwnd() {
        Ok(v) => v,
        Err(_) => return,
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = match window.outer_size() {
        Ok(v) => v,
        Err(_) => return,
    };

    let w = size.width as i32;
    let h = size.height as i32;
    if w <= 0 || h <= 0 {
        return;
    }

    let mut r = (radius_dip * scale).round() as i32;
    r = r.max(0).min(w / 2).min(h / 2);

    unsafe {
        if r == 0 {
            let _ = SetWindowRgn(hwnd, None, true);
            return;
        }

        let round = CreateRoundRectRgn(0, 0, w + 1, h + 1, r * 2, r * 2);
        if round.0.is_null() {
            return;
        }

        if shape == CornerShape::All {
            if SetWindowRgn(hwnd, Some(round), true) == 0 {
                let _ = DeleteObject(round.into());
            }
            return;
        }

        // 与圆角相对的平边矩形：顶部圆角时平边贴底，底部圆角时平边贴顶。
        let flat = if shape == CornerShape::Top {
            CreateRectRgn(0, h - r, w + 1, h + 1)
        } else {
            CreateRectRgn(0, 0, w + 1, r + 1)
        };
        if flat.0.is_null() {
            let _ = DeleteObject(round.into());
            return;
        }
        let combined = CreateRectRgn(0, 0, 0, 0);
        if combined.0.is_null() {
            let _ = DeleteObject(round.into());
            let _ = DeleteObject(flat.into());
            return;
        }

        let ok = CombineRgn(Some(combined), Some(round), Some(flat), RGN_OR);
        let _ = DeleteObject(round.into());
        let _ = DeleteObject(flat.into());
        if ok == GDI_REGION_TYPE(0) {
            let _ = DeleteObject(combined.into());
            return;
        }

        if SetWindowRgn(hwnd, Some(combined), true) == 0 {
            let _ = DeleteObject(combined.into());
        }
    }
}

#[cfg(windows)]
pub(crate) fn apply_bottom_rounded_corners(window: &tauri::WebviewWindow, radius_dip: f64) {
    apply_rounded_corners_impl(window, radius_dip, CornerShape::Bottom);
}

#[cfg(windows)]
pub(crate) fn apply_top_rounded_corners(window: &tauri::WebviewWindow, radius_dip: f64) {
    apply_rounded_corners_impl(window, radius_dip, CornerShape::Top);
}

#[cfg(windows)]
pub(crate) fn apply_all_rounded_corners(window: &tauri::WebviewWindow, radius_dip: f64) {
    apply_rounded_corners_impl(window, radius_dip, CornerShape::All);
}

#[cfg(not(windows))]
pub(crate) fn apply_bottom_rounded_corners(_window: &tauri::WebviewWindow, _radius_dip: f64) {}

#[cfg(not(windows))]
pub(crate) fn apply_top_rounded_corners(_window: &tauri::WebviewWindow, _radius_dip: f64) {}

#[cfg(not(windows))]
pub(crate) fn apply_all_rounded_corners(_window: &tauri::WebviewWindow, _radius_dip: f64) {}

pub(super) fn apply_bar_corner_shape(bar: &tauri::WebviewWindow, panel_open: bool) {
    if panel_open {
        apply_all_rounded_corners(bar, 16.0);
    } else {
        apply_top_rounded_corners(bar, 16.0);
    }
}
