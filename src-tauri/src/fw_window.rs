use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

use crate::app_config;

const FOCUS_HIDE_DELAY_MS: u64 = 120;
const BOUNDS_REPORT_DELAY_MS: u64 = 350;
const HIDDEN_POSITION_THRESHOLD: i32 = -9000;
const MIN_WINDOW_WIDTH: u32 = 320;
const MIN_WINDOW_HEIGHT: u32 = 220;
const MAX_WINDOW_DIMENSION: u32 = 20000;
const RUNTIME_COMMAND_EVENT: &str = "fw-app-command";

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedMainWindowBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeCommandPayload {
    command: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FwLaunchInfo {
    pub(crate) launched: bool,
    pub(crate) standalone: bool,
    pub(crate) mode: String,
}

#[derive(Clone)]
pub(crate) struct FwArgs {
    pub(crate) launched: bool,
    pub(crate) action: String,
    pub(crate) command: Option<String>,
    pub(crate) mode: String,
    pub(crate) x: Option<i32>,
    pub(crate) y: Option<i32>,
    pub(crate) width: Option<u32>,
    pub(crate) height: Option<u32>,
}

#[derive(Default)]
pub(crate) struct FwWindowState {
    last_window_bounds: Mutex<Option<WindowBounds>>,
    initial_action: Mutex<Option<String>>,
    initial_command: Mutex<Option<String>>,
    launch_info: Mutex<Option<FwLaunchInfo>>,
    standalone_mode: Mutex<bool>,
    bounds_report_seq: AtomicU64,
    requested_shutdown: Mutex<bool>,
}

#[derive(Clone, Copy)]
struct WindowBounds {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
}

pub(crate) fn parse_fw_args() -> FwArgs {
    let args: Vec<String> = std::env::args().collect();
    let mut fw = FwArgs {
        launched: false,
        action: "toggle".into(),
        command: None,
        mode: "default".into(),
        x: None,
        y: None,
        width: None,
        height: None,
    };

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--fw-launched" => fw.launched = true,
            "--fw-action" => {
                if i + 1 < args.len()
                    && matches!(args[i + 1].as_str(), "toggle" | "show" | "hide" | "close")
                {
                    fw.action = args[i + 1].clone();
                    i += 1;
                }
            }
            "--fw-mode" => {
                if i + 1 < args.len()
                    && matches!(args[i + 1].as_str(), "default" | "window" | "top")
                {
                    fw.mode = args[i + 1].clone();
                    i += 1;
                }
            }
            "--fw-command" if i + 1 < args.len() => {
                let command = args[i + 1].trim();
                if !command.is_empty() && !command.starts_with("--") {
                    fw.command = Some(command.to_string());
                }
                i += 1;
            }
            "--fw-x" if i + 1 < args.len() => {
                if let Ok(v) = args[i + 1].parse::<i32>() {
                    fw.x = Some(v);
                }
                i += 1;
            }
            "--fw-y" if i + 1 < args.len() => {
                if let Ok(v) = args[i + 1].parse::<i32>() {
                    fw.y = Some(v);
                }
                i += 1;
            }
            "--fw-width" if i + 1 < args.len() => {
                if let Ok(v) = args[i + 1].parse::<u32>() {
                    if v > 0 {
                        fw.width = Some(v);
                    }
                }
                i += 1;
            }
            "--fw-height" if i + 1 < args.len() => {
                if let Ok(v) = args[i + 1].parse::<u32>() {
                    if v > 0 {
                        fw.height = Some(v);
                    }
                }
                i += 1;
            }
            _ => {}
        }
        i += 1;
    }

    fw
}

/// 合并默认空间 WebView2 的额外浏览器参数，按需注入 `--remote-debugging-port`。
///
/// 主窗口与默认浏览空间窗口共享同一 WebView2 用户数据目录，须共用同一合并规则，
/// 避免同目录环境参数不一致触发 WebView2 状态冲突。
pub(crate) fn merge_additional_browser_args(
    base: Option<&str>,
    cdp_port: Option<u16>,
) -> Option<String> {
    let mut parts: Vec<String> = base
        .unwrap_or("")
        .split_whitespace()
        .map(str::to_string)
        .collect();
    #[cfg(windows)]
    if let Some(port) = cdp_port {
        parts.retain(|arg| !arg.starts_with("--remote-debugging-port="));
        parts.push(format!("--remote-debugging-port={port}"));
    }
    #[cfg(not(windows))]
    let _ = cdp_port;
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

/// 用配置里的 main 窗口定义创建主窗口，并统一附加浏览器数据目录与可选远程调试端口。
pub(crate) fn create_main_window(
    app: &tauri::AppHandle,
    data_directory: Option<&Path>,
    cdp_port: Option<u16>,
) -> Result<WebviewWindow, String> {
    let window_config = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == "main")
        .cloned()
        .ok_or_else(|| "配置中缺少 main 窗口".to_string())?;
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, &window_config)
        .map_err(|e| format!("构建主窗口失败: {e}"))?;
    if let Some(data_directory) = data_directory {
        builder = builder.data_directory(data_directory.to_path_buf());
    }
    if let Some(args) =
        merge_additional_browser_args(window_config.additional_browser_args.as_deref(), cdp_port)
    {
        builder = builder.additional_browser_args(&args);
    }
    builder.build().map_err(|e| format!("创建主窗口失败: {e}"))
}

pub(crate) fn apply_fw_args(
    app: &tauri::AppHandle,
    window: &WebviewWindow,
    args: &FwArgs,
    state: &FwWindowState,
) {
    if let Ok(mut standalone) = state.standalone_mode.lock() {
        *standalone = !args.launched;
    }
    if args.launched {
        let _ = window.set_skip_taskbar(true);
        if args.mode == "default" || args.mode == "top" {
            let _ = window.set_always_on_top(true);
        }
    } else {
        let _ = window.set_skip_taskbar(false);
        let _ = window.set_always_on_top(false);
    }
    let has_explicit_bounds =
        args.x.is_some() || args.y.is_some() || args.width.is_some() || args.height.is_some();
    if !args.launched && !has_explicit_bounds {
        restore_persisted_standalone_bounds(app, window, state);
    }
    if let (Some(x), Some(y)) = (args.x, args.y) {
        let _ = window.set_position(PhysicalPosition::new(x, y));
        remember_window_bounds_from_window(window, state);
    }
    if let (Some(w), Some(h)) = (args.width, args.height) {
        let _ = window.set_size(PhysicalSize::new(w, h));
        remember_window_bounds_from_window(window, state);
    }
    if let Ok(mut initial_action) = state.initial_action.lock() {
        *initial_action = Some(args.action.clone());
    }
    if let Ok(mut initial_command) = state.initial_command.lock() {
        *initial_command = args.command.clone();
    }
    if let Ok(mut launch_info) = state.launch_info.lock() {
        *launch_info = Some(FwLaunchInfo {
            launched: args.launched,
            standalone: !args.launched,
            mode: if args.launched {
                args.mode.clone()
            } else {
                "standalone".to_string()
            },
        });
    }

    match args.action.as_str() {
        "hide" => hide_without_animation(window, state),
        "close" => request_shutdown(window, state),
        _ => stage_initial_show(window, state),
    }
}

pub(crate) fn install_window_policy(
    app: tauri::AppHandle,
    window: &WebviewWindow,
    args: &FwArgs,
    state: Arc<FwWindowState>,
) {
    let auto_hide_on_blur = args.launched && args.mode == "default";
    let report_bounds = args.launched;
    let persist_standalone = !args.launched;
    let window_for_event = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => {
            if auto_hide_on_blur && !crate::native_dialog::has_native_dialog() {
                schedule_hide_if_unfocused(window_for_event.clone(), state.clone());
            }
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            remember_window_bounds_from_window(&window_for_event, &state);
            if report_bounds {
                schedule_window_bounds_report(window_for_event.clone(), state.clone());
            } else if persist_standalone {
                schedule_standalone_bounds_persist(
                    app.clone(),
                    window_for_event.clone(),
                    state.clone(),
                );
            }
        }
        WindowEvent::CloseRequested { .. } => {
            remember_window_bounds_from_window(&window_for_event, &state);
            if report_bounds {
                report_remembered_window_bounds(&state);
            } else if persist_standalone {
                persist_remembered_standalone_bounds(&app, &state);
            }
        }
        _ => {}
    });
}

pub(crate) fn apply_control_action(
    app: &tauri::AppHandle,
    state: &FwWindowState,
    action: &str,
    command: Option<&str>,
) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不存在".to_string())?;

    match action {
        "show" => {
            show_wake_surface(app, state);
            emit_runtime_command(&window, command)?;
            Ok(())
        }
        "hide" => {
            hide_all_surfaces(app, state);
            Ok(())
        }
        "toggle" => {
            if crate::browser_stack::browser_stack_preferred(app) {
                // 浏览会话活跃期间，快捷键只循环操纵浏览栈表面（显示↔隐藏），
                // 不再横跳回主窗口；会话结束（关闭）后才由主窗口接手快捷键。
                if crate::browser_stack::browser_stack_is_visible(app) {
                    crate::browser_stack::browser_stack_hide(app);
                } else {
                    crate::browser_stack::browser_stack_show(app);
                }
            } else if window.is_visible().unwrap_or(false) {
                hide_without_animation(&window, state);
            } else {
                show_and_focus(&window, state);
            }
            emit_runtime_command(&window, command)?;
            Ok(())
        }
        "close" => {
            request_shutdown(&window, state);
            Ok(())
        }
        _ => Err(format!("未知窗口指令: {action}")),
    }
}

/// 唤醒当前应展示的“表面”：浏览栈活跃时唤浏览栈，否则唤主窗口。
pub(crate) fn show_wake_surface(app: &tauri::AppHandle, state: &FwWindowState) {
    if crate::browser_stack::browser_stack_preferred(app) {
        crate::browser_stack::browser_stack_show(app);
    } else if let Some(window) = app.get_webview_window("main") {
        show_and_focus(&window, state);
    }
}

fn hide_all_surfaces(app: &tauri::AppHandle, state: &FwWindowState) {
    if crate::browser_stack::browser_stack_is_visible(app) {
        crate::browser_stack::browser_stack_hide(app);
    }
    if let Some(window) = app.get_webview_window("main") {
        hide_without_animation(&window, state);
    }
}

#[tauri::command]
pub(crate) fn app_ready(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<FwWindowState>>,
) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不存在".to_string())?;
    let action = state
        .initial_action
        .lock()
        .ok()
        .and_then(|value| value.clone())
        .unwrap_or_else(|| "show".to_string());

    match action.as_str() {
        "hide" => Ok(()),
        "close" => {
            request_shutdown(&window, &state);
            Ok(())
        }
        _ => {
            show_wake_surface(&app, &state);
            Ok(())
        }
    }
}

#[tauri::command]
pub(crate) fn fw_initial_command(
    state: tauri::State<'_, Arc<FwWindowState>>,
) -> Result<Option<String>, String> {
    Ok(state
        .initial_command
        .lock()
        .ok()
        .and_then(|value| value.clone()))
}

#[tauri::command]
pub(crate) fn fw_launch_info(
    state: tauri::State<'_, Arc<FwWindowState>>,
) -> Result<FwLaunchInfo, String> {
    state
        .launch_info
        .lock()
        .ok()
        .and_then(|value| value.clone())
        .ok_or_else(|| "启动信息尚未就绪".to_string())
}

pub(crate) fn hide_to_tray(
    app: &tauri::AppHandle,
    window: &WebviewWindow,
    state: &FwWindowState,
) -> tauri::Result<()> {
    remember_window_bounds_from_window(window, state);
    if is_standalone_mode(state) {
        persist_remembered_standalone_bounds(app, state);
    }
    let _ = window.set_position(PhysicalPosition::new(-10000, -10000));
    window.hide()
}

pub(crate) fn show_and_focus(window: &WebviewWindow, state: &FwWindowState) {
    show_window(window, state);
    let _ = window.show();
    let _ = window.set_focus();
}

/// 展示主窗口但不抢焦点（浏览栈失焦恢复主窗口时使用）。
pub(crate) fn show_window(window: &WebviewWindow, state: &FwWindowState) {
    restore_window_bounds(window, state);
    let _ = window.unminimize();
    let _ = window.show();
}

pub(crate) fn request_shutdown(window: &WebviewWindow, state: &FwWindowState) {
    remember_window_bounds_from_window(window, state);
    report_remembered_window_bounds(state);
    if let Ok(mut requested) = state.requested_shutdown.lock() {
        *requested = true;
    }
    let _ = window.close();
}

pub(crate) fn take_shutdown_requested(state: &FwWindowState) -> bool {
    state
        .requested_shutdown
        .lock()
        .map(|mut requested| {
            let value = *requested;
            *requested = false;
            value
        })
        .unwrap_or(false)
}

pub(crate) fn report_current_window_bounds(
    app: &tauri::AppHandle,
    window: &WebviewWindow,
    state: &FwWindowState,
) {
    remember_window_bounds_from_window(window, state);
    if is_standalone_mode(state) {
        persist_remembered_standalone_bounds(app, state);
    } else {
        report_remembered_window_bounds(state);
    }
}

pub(crate) fn load_main_window_bounds_from_data_dir(
    data_dir: &Path,
) -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>)> {
    let path = app_config::app_config_path_for(data_dir);
    let map = app_config::read_config_map_at(&path).ok()?;
    parse_persisted_main_window_bounds(&map)
}

pub(crate) fn save_main_window_bounds_to_data_dir(
    data_dir: &Path,
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> Result<(), String> {
    let bounds = WindowBounds { position, size };
    if !is_valid_window_bounds(bounds) {
        return Ok(());
    }
    let persisted = PersistedMainWindowBounds {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    };
    let value =
        serde_json::to_value(persisted).map_err(|e| format!("序列化主窗边界失败: {e}"))?;
    let path = app_config::app_config_path_for(data_dir);
    app_config::update_config_map_at(&path, |map| {
        map.insert(app_config::MAIN_WINDOW_BOUNDS_KEY.to_string(), value);
        Ok(())
    })
}

pub(crate) fn clamp_main_window_bounds_to_work_area(
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    work_areas: &[(PhysicalPosition<i32>, PhysicalSize<u32>)],
) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let Some(&(fallback_pos, fallback_size)) = work_areas.first() else {
        return (position, size);
    };
    let target_area = work_areas
        .iter()
        .copied()
        .find(|&(wa_pos, wa_size)| rects_intersect(position, size, wa_pos, wa_size));
    let (wa_pos, wa_size) = target_area.unwrap_or((fallback_pos, fallback_size));
    let width = size.width.min(wa_size.width.max(1));
    let height = size.height.min(wa_size.height.max(1));
    let clamped_size = PhysicalSize::new(width, height);
    let clamped_pos = if target_area.is_some() {
        let max_x = wa_pos.x + (wa_size.width as i32 - width as i32).max(0);
        let max_y = wa_pos.y + (wa_size.height as i32 - height as i32).max(0);
        PhysicalPosition::new(
            position.x.clamp(wa_pos.x, max_x),
            position.y.clamp(wa_pos.y, max_y),
        )
    } else {
        let x = wa_pos.x + ((wa_size.width as i32 - width as i32) / 2).max(0);
        let y = wa_pos.y + ((wa_size.height as i32 - height as i32) / 2).max(0);
        PhysicalPosition::new(x, y)
    };
    (clamped_pos, clamped_size)
}

fn parse_persisted_main_window_bounds(
    map: &serde_json::Map<String, serde_json::Value>,
) -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>)> {
    let raw = map.get(app_config::MAIN_WINDOW_BOUNDS_KEY)?.clone();
    let parsed = serde_json::from_value::<PersistedMainWindowBounds>(raw).ok()?;
    let bounds = WindowBounds {
        position: PhysicalPosition::new(parsed.x, parsed.y),
        size: PhysicalSize::new(parsed.width, parsed.height),
    };
    if !is_valid_window_bounds(bounds) {
        return None;
    }
    Some((bounds.position, bounds.size))
}

fn is_standalone_mode(state: &FwWindowState) -> bool {
    state
        .standalone_mode
        .lock()
        .ok()
        .map(|v| *v)
        .unwrap_or(false)
}

fn restore_persisted_standalone_bounds(
    app: &tauri::AppHandle,
    window: &WebviewWindow,
    state: &FwWindowState,
) {
    let Ok(data_dir) = crate::data_dir::resolve_data_dir(app) else {
        return;
    };
    let Some((pos, size)) = load_main_window_bounds_from_data_dir(&data_dir) else {
        return;
    };
    let work_areas: Vec<(PhysicalPosition<i32>, PhysicalSize<u32>)> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|monitor| {
            let wa = *monitor.work_area();
            (wa.position, PhysicalSize::new(wa.size.width, wa.size.height))
        })
        .collect();
    let (clamped_pos, clamped_size) = clamp_main_window_bounds_to_work_area(pos, size, &work_areas);
    let _ = window.set_size(clamped_size);
    let _ = window.set_position(clamped_pos);
    remember_window_bounds(
        state,
        WindowBounds {
            position: clamped_pos,
            size: clamped_size,
        },
    );
}

fn schedule_standalone_bounds_persist(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: Arc<FwWindowState>,
) {
    let seq = state
        .bounds_report_seq
        .fetch_add(1, Ordering::Relaxed)
        .saturating_add(1);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(BOUNDS_REPORT_DELAY_MS)).await;
        if state.bounds_report_seq.load(Ordering::Relaxed) != seq {
            return;
        }
        remember_window_bounds_from_window(&window, &state);
        persist_remembered_standalone_bounds(&app, &state);
    });
}

fn persist_remembered_standalone_bounds(app: &tauri::AppHandle, state: &FwWindowState) {
    let bounds = state.last_window_bounds.lock().ok().and_then(|last| *last);
    let Some(bounds) = bounds else {
        return;
    };
    let Ok(data_dir) = crate::data_dir::resolve_data_dir(app) else {
        return;
    };
    let _ = save_main_window_bounds_to_data_dir(&data_dir, bounds.position, bounds.size);
}

fn rects_intersect(
    pos: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    other_pos: PhysicalPosition<i32>,
    other_size: PhysicalSize<u32>,
) -> bool {
    let pos2_x = pos.x.saturating_add(size.width as i32);
    let pos2_y = pos.y.saturating_add(size.height as i32);
    let other2_x = other_pos.x.saturating_add(other_size.width as i32);
    let other2_y = other_pos.y.saturating_add(other_size.height as i32);
    !(pos2_x <= other_pos.x
        || pos2_y <= other_pos.y
        || other2_x <= pos.x
        || other2_y <= pos.y)
}

fn emit_runtime_command(window: &WebviewWindow, command: Option<&str>) -> Result<(), String> {
    let Some(command) = command.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(());
    };
    window
        .emit(
            RUNTIME_COMMAND_EVENT,
            RuntimeCommandPayload {
                command: command.to_string(),
            },
        )
        .map_err(|e| format!("投递运行中命令失败: {e}"))
}

fn schedule_hide_if_unfocused(window: WebviewWindow, state: Arc<FwWindowState>) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(FOCUS_HIDE_DELAY_MS)).await;
        if !window.is_visible().unwrap_or(false)
            || crate::native_dialog::has_native_dialog()
            || window.is_focused().unwrap_or(false)
        {
            return;
        }
        hide_without_animation(&window, &state);
    });
}

fn remember_window_bounds_from_window(window: &WebviewWindow, state: &FwWindowState) {
    let Ok(position) = window.outer_position() else {
        return;
    };
    let Ok(size) = window.inner_size() else {
        return;
    };
    remember_window_bounds(state, WindowBounds { position, size });
}

fn remember_window_bounds(state: &FwWindowState, bounds: WindowBounds) {
    if !is_valid_window_bounds(bounds) {
        return;
    }
    if let Ok(mut last) = state.last_window_bounds.lock() {
        *last = Some(bounds);
    }
}

fn restore_window_bounds(window: &WebviewWindow, state: &FwWindowState) {
    let bounds = state.last_window_bounds.lock().ok().and_then(|last| *last);
    if let Some(bounds) = bounds {
        let _ = window.set_size(bounds.size);
        let _ = window.set_position(bounds.position);
    }
}

fn hide_without_animation(window: &WebviewWindow, state: &FwWindowState) {
    remember_window_bounds_from_window(window, state);
    report_remembered_window_bounds(state);
    let _ = window.set_position(PhysicalPosition::new(-10000, -10000));
    let _ = window.hide();
}

fn stage_initial_show(window: &WebviewWindow, state: &FwWindowState) {
    if state
        .last_window_bounds
        .lock()
        .ok()
        .and_then(|last| *last)
        .is_none()
    {
        remember_window_bounds_from_window(window, state);
    }
    let _ = window.set_position(PhysicalPosition::new(-10000, -10000));
    let _ = window.hide();
}

fn schedule_window_bounds_report(window: WebviewWindow, state: Arc<FwWindowState>) {
    let seq = state
        .bounds_report_seq
        .fetch_add(1, Ordering::Relaxed)
        .saturating_add(1);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(BOUNDS_REPORT_DELAY_MS)).await;
        if state.bounds_report_seq.load(Ordering::Relaxed) != seq {
            return;
        }
        remember_window_bounds_from_window(&window, &state);
        report_remembered_window_bounds(&state);
    });
}

fn report_remembered_window_bounds(state: &FwWindowState) {
    let bounds = state.last_window_bounds.lock().ok().and_then(|last| *last);
    let Some(bounds) = bounds else {
        return;
    };
    if !is_valid_window_bounds(bounds) {
        return;
    }
    write_stdout_json_line(serde_json::json!({
        "type": "fw-app-window-bounds",
        "windowBounds": {
            "x": bounds.position.x,
            "y": bounds.position.y,
            "width": bounds.size.width,
            "height": bounds.size.height,
        }
    }));
}

fn is_valid_window_bounds(bounds: WindowBounds) -> bool {
    if bounds.position.x <= HIDDEN_POSITION_THRESHOLD
        || bounds.position.y <= HIDDEN_POSITION_THRESHOLD
    {
        return false;
    }
    bounds.size.width >= MIN_WINDOW_WIDTH
        && bounds.size.height >= MIN_WINDOW_HEIGHT
        && bounds.size.width <= MAX_WINDOW_DIMENSION
        && bounds.size.height <= MAX_WINDOW_DIMENSION
}

fn write_stdout_json_line(value: serde_json::Value) {
    let mut out = std::io::stdout();
    let _ = writeln!(out, "{}", value);
    let _ = out.flush();
}

#[cfg(test)]
mod tests {
    use super::merge_additional_browser_args;

    #[test]
    fn merges_cdp_port_into_additional_browser_args() {
        assert_eq!(merge_additional_browser_args(None, None), None);
        assert_eq!(
            merge_additional_browser_args(Some("--disable-features=foo"), None),
            Some("--disable-features=foo".to_string())
        );
        #[cfg(windows)]
        {
            assert_eq!(
                merge_additional_browser_args(None, Some(19222)),
                Some("--remote-debugging-port=19222".to_string())
            );
            assert_eq!(
                merge_additional_browser_args(
                    Some("--disable-features=foo --remote-debugging-port=10064"),
                    Some(19223)
                ),
                Some("--disable-features=foo --remote-debugging-port=19223".to_string())
            );
        }
    }
}
