//! 浏览栈显示、隐藏、关闭、静默销毁与全屏切换生命周期。

use tauri::Manager;

use super::bounds::rect_intersects;
use super::{
    active_content_window, apply_bar_window_layout, apply_bottom_rounded_corners,
    apply_stack_bounds_to_content, bar_window, browser_stack_exists, browser_stack_set_closing,
    browser_stack_set_suppress_hide, content_windows, current_stack_bounds, emit_pages_updated,
    hide_main_window, load_browser_window_bounds_from_config, persist_browser_window_bounds,
    reset_bar_panel, restore_browser_stack_bounds_or_center, save_browser_stack_bounds_if_valid,
    show_main_window, BrowserWindowState, BROWSER_BAR_HEIGHT, DEFAULT_STACK_HEIGHT,
    DEFAULT_STACK_WIDTH, HIDDEN_POSITION_THRESHOLD,
};

/// 恢复 bar 位置（记忆优先，其次按记忆尺寸居中）。
pub(crate) fn browser_stack_restore_or_center_bar(app: &tauri::AppHandle) {
    let Some(bar) = bar_window(app) else {
        return;
    };
    let state = app.state::<BrowserWindowState>();
    let saved_pos = state.last_position.lock().ok().and_then(|g| *g);
    if let Some(pos) = saved_pos {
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
        let monitors = bar.available_monitors().unwrap_or_default();
        let on_screen = monitors.is_empty()
            || monitors.iter().any(|m| {
                let wa = *m.work_area();
                rect_intersects(
                    pos,
                    size,
                    wa.position,
                    tauri::PhysicalSize::new(wa.size.width, wa.size.height),
                )
            });
        if on_screen {
            let _ = bar.set_position(pos);
            return;
        }
    }

    let saved_total = state
        .last_bounds
        .lock()
        .ok()
        .and_then(|g| *g)
        .map(|(_, size)| size)
        .or_else(|| load_browser_window_bounds_from_config(app).map(|(_, size)| size))
        .unwrap_or(tauri::PhysicalSize::new(
            DEFAULT_STACK_WIDTH,
            DEFAULT_STACK_HEIGHT,
        ));

    let monitor = bar
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| bar.current_monitor().ok().flatten());
    if let Some(m) = monitor {
        let wa = *m.work_area();
        let x = wa.position.x + ((wa.size.width as i32 - saved_total.width as i32) / 2);
        let y = wa.position.y + ((wa.size.height as i32 - saved_total.height as i32) / 2);
        let _ = bar.set_position(tauri::PhysicalPosition::new(x, y));
    } else {
        let _ = bar.center();
    }
}

/// 把指定页面显示为当前页面（应用窗口形态并聚焦）。
pub(crate) fn show_page_window(app: &tauri::AppHandle, label: &str) {
    let Some(target) = app.get_webview_window(label) else {
        return;
    };
    let state = app.state::<BrowserWindowState>();
    let fullscreen = state.fullscreen.lock().ok().map(|g| *g).unwrap_or(false);
    if fullscreen {
        let _ = apply_fullscreen_bounds(app, &target);
    } else if let Some((pos, total)) = current_stack_bounds(app) {
        apply_stack_bounds_to_content(app, &target, pos, total);
    }
    let _ = target.show();
    let _ = target.set_focus();
}

pub(crate) fn browser_stack_show(app: &tauri::AppHandle) {
    if !browser_stack_exists(app) {
        return;
    }
    // 显示浏览栈即接管会话：快捷键此后作用于浏览栈。
    let state = app.state::<BrowserWindowState>();
    if let Ok(mut g) = state.active.lock() {
        *g = true;
    }
    hide_main_window(app);
    browser_stack_set_suppress_hide(app, 800);
    browser_stack_restore_or_center_bar(app);

    let fullscreen = state.fullscreen.lock().ok().map(|g| *g).unwrap_or(false);
    if fullscreen {
        let _ = browser_stack_apply_fullscreen(app, true);
        return;
    }

    if let Some(active) = active_content_window(app) {
        if let Some((pos, total)) = current_stack_bounds(app) {
            apply_stack_bounds_to_content(app, &active, pos, total);
        }
        apply_bottom_rounded_corners(&active, 16.0);
    }
    apply_bar_window_layout(app, None);
    if let Some(bar) = bar_window(app) {
        let _ = bar.show();
    }
    if let Some(active) = active_content_window(app) {
        let _ = active.show();
        let _ = active.set_focus();
    }
}

pub(crate) fn browser_stack_hide(app: &tauri::AppHandle) {
    let Some(bar) = bar_window(app) else {
        return;
    };

    save_browser_stack_bounds_if_valid(app);
    let state = app.state::<BrowserWindowState>();
    persist_browser_window_bounds(app, &state);

    if let Ok(pos) = bar.outer_position() {
        if pos.x > HIDDEN_POSITION_THRESHOLD && pos.y > HIDDEN_POSITION_THRESHOLD {
            if let Ok(mut g) = state.last_position.lock() {
                *g = Some(pos);
            }
        }
    }

    reset_bar_panel(app);

    for content in content_windows(app) {
        let _ = content.set_position(tauri::PhysicalPosition::new(-10000, -10000));
        let _ = content.hide();
    }
    let _ = bar.set_position(tauri::PhysicalPosition::new(-10000, -10000));
    let _ = bar.hide();
}

pub(crate) fn browser_stack_hide_to_main(app: &tauri::AppHandle) {
    // 回主窗口：收起浏览栈但保留页面；会话交接给主窗口（快捷键此后作用于主窗口），
    // 再次点击「返回网页」会重新接管会话。失焦收起与「隐藏」不改变会话归属。
    browser_stack_hide(app);
    let state = app.state::<BrowserWindowState>();
    if let Ok(mut g) = state.active.lock() {
        *g = false;
    }
    show_main_window(app);
}

pub(crate) fn browser_stack_end_session(app: &tauri::AppHandle) {
    browser_stack_hide(app);
    let state = app.state::<BrowserWindowState>();
    if let Ok(mut g) = state.active.lock() {
        *g = false;
    }
    if let Ok(mut g) = state.fullscreen.lock() {
        *g = false;
    }
    if let Ok(mut g) = state.restore_bounds.lock() {
        *g = None;
    };
}

pub(crate) fn browser_stack_close(app: &tauri::AppHandle) {
    // “关闭浏览”应当真正销毁 WebView：否则只是 hide，会导致网页音频继续播放。
    browser_stack_set_closing(app, true);
    browser_stack_end_session(app);
    dispose_stack_windows(app);
    show_main_window(app);
}

/// 浏览栈处于隐藏态时的静默收尾：销毁窗口与状态，但不唤起主窗口。
pub(crate) fn browser_stack_dispose_silently(app: &tauri::AppHandle) {
    browser_stack_set_closing(app, true);
    browser_stack_end_session(app);
    dispose_stack_windows(app);
}

fn dispose_stack_windows(app: &tauri::AppHandle) {
    let windows: Vec<tauri::WebviewWindow> = std::iter::once(bar_window(app))
        .flatten()
        .chain(content_windows(app))
        .collect();

    {
        let state = app.state::<BrowserWindowState>();
        if let Ok(mut g) = state.pages.lock() {
            g.clear();
        };
        if let Ok(mut g) = state.active_label.lock() {
            *g = None;
        };
    }

    for window in windows {
        let _ = window.destroy();
    }

    crate::browser_downloads::cleanup_all_closed(app);
    emit_pages_updated(app);
}

pub(crate) fn apply_fullscreen_bounds(
    app: &tauri::AppHandle,
    content: &tauri::WebviewWindow,
) -> Result<(), String> {
    let bar = bar_window(app).ok_or_else(|| "顶部栏窗口不存在".to_string())?;
    reset_bar_panel(app);

    let monitor = bar
        .current_monitor()
        .map_err(|e| format!("读取显示器信息失败: {e}"))?
        .or_else(|| bar.primary_monitor().ok().flatten())
        .ok_or_else(|| "无法获取显示器信息".to_string())?;

    let wa = *monitor.work_area();
    let scale = monitor.scale_factor();
    let bar_h = (BROWSER_BAR_HEIGHT * scale).round().max(1.0) as u32;
    let content_h = wa.size.height.saturating_sub(bar_h).max(1);

    let _ = bar.set_position(wa.position);
    apply_bar_window_layout(app, Some(wa.size.width));

    let _ = content.set_position(tauri::PhysicalPosition::new(
        wa.position.x,
        wa.position.y + bar_h as i32,
    ));
    let _ = content.set_size(tauri::PhysicalSize::new(wa.size.width, content_h));
    apply_bottom_rounded_corners(content, 16.0);
    Ok(())
}

pub(crate) fn browser_stack_apply_fullscreen(
    app: &tauri::AppHandle,
    enable: bool,
) -> Result<(), String> {
    let bar = bar_window(app).ok_or_else(|| "顶部栏窗口不存在".to_string())?;
    let content = active_content_window(app).ok_or_else(|| "浏览窗口不存在".to_string())?;

    let state = app.state::<BrowserWindowState>();

    let _ = bar.unmaximize();
    let _ = content.unmaximize();

    if enable {
        if let Ok(mut g) = state.restore_bounds.lock() {
            if g.is_none() {
                let (pos, total) = current_stack_bounds(app).unwrap_or_else(|| {
                    (
                        state
                            .last_position
                            .lock()
                            .ok()
                            .and_then(|g| *g)
                            .unwrap_or(tauri::PhysicalPosition::new(0, 0)),
                        tauri::PhysicalSize::new(DEFAULT_STACK_WIDTH, DEFAULT_STACK_HEIGHT),
                    )
                });
                *g = Some((pos, total));
            }
        };

        if let Ok(mut g) = state.fullscreen.lock() {
            *g = true;
        }
        if let Err(error) = apply_fullscreen_bounds(app, &content) {
            if let Ok(mut g) = state.fullscreen.lock() {
                *g = false;
            }
            return Err(error);
        }
        browser_stack_set_suppress_hide(app, 1200);
        let _ = bar.show();
        let _ = content.show();
        let _ = content.set_focus();
        return Ok(());
    }

    let restore = state.restore_bounds.lock().ok().and_then(|g| *g);
    let (pos, total) = if let Some(v) = restore {
        v
    } else {
        let pos = state
            .last_position
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or(tauri::PhysicalPosition::new(0, 0));
        (
            pos,
            tauri::PhysicalSize::new(DEFAULT_STACK_WIDTH, DEFAULT_STACK_HEIGHT),
        )
    };

    if let Ok(mut g) = state.fullscreen.lock() {
        *g = false;
    }
    restore_browser_stack_bounds_or_center(app, &bar, &content, pos, total);
    if let Ok(mut g) = state.restore_bounds.lock() {
        *g = None;
    }
    browser_stack_set_suppress_hide(app, 800);
    let _ = bar.show();
    let _ = content.show();
    let _ = content.set_focus();
    Ok(())
}
