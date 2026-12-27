//! 临时弹窗辅助窗口与新窗口下载路由（打通 about:blank 异步重定向 / POST 下载）。

use std::path::Path;
use std::sync::atomic::Ordering;

use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent};
use tauri::Manager;

use crate::browser_stack::now_ms;
use crate::data_dir;
use crate::util::is_http_url;

use super::{
    attach_window_download_handler, build_data_url_download_script, emit_downloads_updated,
    normalize_path_key, parse_new_window_action, records_file_for, write_records_file,
    BrowserDownloadsState, DownloadStatus, DownloadsStore, HelperWindowMeta, NewWindowAction,
    HELPER_WINDOW_LABEL_PREFIX,
};

#[cfg(not(windows))]
use super::handle_download_event;

fn next_helper_label(state: &BrowserDownloadsState) -> String {
    let seq = state
        .next_seq
        .fetch_add(1, Ordering::Relaxed)
        .saturating_add(1);
    format!("{HELPER_WINDOW_LABEL_PREFIX}{seq}")
}

pub(super) fn destroy_window_async(app: tauri::AppHandle, label: String) {
    tauri::async_runtime::spawn(async move {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.destroy();
        }
    });
}

pub(crate) fn spawn_blank_popup_helper(
    app: &tauri::AppHandle,
    parent_label: &str,
    features: NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    let Ok(blank_url) = "about:blank".parse::<tauri::Url>() else {
        return NewWindowResponse::Deny;
    };
    let state = app.state::<BrowserDownloadsState>();
    let helper_label = next_helper_label(&state);
    if let Ok(mut store) = state.store.lock() {
        store.helper_windows.insert(
            helper_label.clone(),
            HelperWindowMeta {
                parent_label: parent_label.to_string(),
                download_started: false,
            },
        );
    }

    let app_for_load = app.clone();
    let label_for_load = helper_label.clone();
    let parent_for_load = parent_label.to_string();
    let app_for_new_win = app.clone();
    let parent_for_new_win = parent_label.to_string();

    let builder = tauri::WebviewWindowBuilder::new(
        app,
        &helper_label,
        tauri::WebviewUrl::External(blank_url),
    )
    .window_features(features)
    .title("webview-download-helper")
    .visible(false)
    .skip_taskbar(true)
    .decorations(false)
    .position(-10000.0, -10000.0)
    .inner_size(1.0, 1.0)
    .on_permission_request(|_, kind| match kind {
        tauri::webview::PermissionKind::AutomaticDownloads => {
            tauri::webview::PermissionResponse::Allow
        }
        _ => tauri::webview::PermissionResponse::Default,
    })
    .on_page_load(move |_webview, payload| {
        if payload.event() != PageLoadEvent::Finished {
            return;
        }
        handle_helper_page_loaded(
            &app_for_load,
            &label_for_load,
            &parent_for_load,
            payload.url(),
        );
    })
    .on_new_window(move |url, _features| {
        route_non_helper_new_window(&app_for_new_win, &parent_for_new_win, url)
    });

    #[cfg(not(windows))]
    let builder = {
        let app_for_download = app.clone();
        let label_for_download = helper_label.clone();
        builder.on_download(move |_webview, event| {
            handle_download_event(&app_for_download, &label_for_download, true, event)
        })
    };

    match builder.build() {
        Ok(window) => {
            attach_window_download_handler(app, &window, &helper_label, true);
            let app_for_destroy = app.clone();
            let label_for_destroy = helper_label.clone();
            window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    cleanup_single_helper_state(&app_for_destroy, &label_for_destroy);
                }
            });
            NewWindowResponse::Create { window }
        }
        Err(_) => {
            if let Ok(mut store) = state.store.lock() {
                store.helper_windows.remove(&helper_label);
            }
            NewWindowResponse::Deny
        }
    }
}

fn handle_helper_page_loaded(
    app: &tauri::AppHandle,
    helper_label: &str,
    parent_label: &str,
    url: &tauri::Url,
) {
    if !is_http_url(url.as_str()) {
        return;
    }
    let should_forward = {
        let state = app.state::<BrowserDownloadsState>();
        let Ok(mut store) = state.store.lock() else {
            return;
        };
        let started = store
            .helper_windows
            .get(helper_label)
            .map(|meta| meta.download_started)
            .unwrap_or(true);
        if started {
            false
        } else {
            store.helper_windows.remove(helper_label);
            true
        }
    };

    if should_forward {
        if let Some(parent) = app.get_webview_window(parent_label) {
            let _ = parent.navigate(url.clone());
        }
        destroy_window_async(app.clone(), helper_label.to_string());
    }
}

pub(crate) fn route_non_helper_new_window(
    app: &tauri::AppHandle,
    target_page_label: &str,
    url: tauri::Url,
) -> NewWindowResponse<tauri::Wry> {
    match parse_new_window_action(&url) {
        NewWindowAction::HttpNavigate | NewWindowAction::BlobNavigate => {
            if let Some(window) = app.get_webview_window(target_page_label) {
                let _ = window.navigate(url);
            }
        }
        NewWindowAction::DataDownload => {
            if let Some(window) = app.get_webview_window(target_page_label) {
                if let Ok(script) = build_data_url_download_script(url.as_str()) {
                    let _ = window.eval(&script);
                }
            }
        }
        NewWindowAction::ExternalOpen => {
            let _ = open::that(url.as_str());
        }
        NewWindowAction::BlankPopupHelper | NewWindowAction::Ignore => {}
    }
    NewWindowResponse::Deny
}

fn cleanup_single_helper_state(app: &tauri::AppHandle, helper_label: &str) {
    let changed = {
        let state = app.state::<BrowserDownloadsState>();
        let Ok(mut store) = state.store.lock() else {
            return;
        };
        store.helper_windows.remove(helper_label);
        mark_owner_in_progress_interrupted(app, &mut store, helper_label)
    };
    if changed {
        emit_downloads_updated(app);
    }
}

pub(crate) fn cleanup_for_closed_page(app: &tauri::AppHandle, page_label: &str) {
    let (helpers_to_destroy, changed) = {
        let state = app.state::<BrowserDownloadsState>();
        let Ok(mut store) = state.store.lock() else {
            return;
        };
        let helpers: Vec<String> = store
            .helper_windows
            .iter()
            .filter(|(_, meta)| meta.parent_label == page_label)
            .map(|(label, _)| label.clone())
            .collect();
        for helper in &helpers {
            store.helper_windows.remove(helper);
        }
        let mut changed = mark_owner_in_progress_interrupted(app, &mut store, page_label);
        for helper in &helpers {
            if mark_owner_in_progress_interrupted(app, &mut store, helper) {
                changed = true;
            }
        }
        (helpers, changed)
    };
    for helper in helpers_to_destroy {
        if let Some(window) = app.get_webview_window(&helper) {
            let _ = window.destroy();
        }
    }
    if changed {
        emit_downloads_updated(app);
    }
}

pub(crate) fn cleanup_all_closed(app: &tauri::AppHandle) {
    let (helpers_to_destroy, changed) = {
        let state = app.state::<BrowserDownloadsState>();
        let Ok(mut store) = state.store.lock() else {
            return;
        };
        let store_ref = &mut *store;
        let helpers: Vec<String> = store_ref
            .helper_windows
            .drain()
            .map(|(label, _)| label)
            .collect();
        let now = now_ms();
        let mut changed = false;
        for record in &mut store_ref.records {
            if matches!(record.status, DownloadStatus::InProgress | DownloadStatus::Paused) {
                store_ref
                    .reserved_paths
                    .remove(&normalize_path_key(Path::new(&record.file_path)));
                store_ref.live_progress.remove(&record.id);
                record.status = DownloadStatus::Failed;
                record.finished_at_ms = Some(now);
                record.error = Some("浏览窗口已关闭，下载中断".to_string());
                changed = true;
            }
        }
        if changed {
            if let Ok(data_dir) = data_dir::resolve_data_dir(app) {
                let _ = write_records_file(&records_file_for(&data_dir), &store_ref.records);
            }
        }
        (helpers, changed)
    };
    for helper in helpers_to_destroy {
        if let Some(window) = app.get_webview_window(&helper) {
            let _ = window.destroy();
        }
    }
    if changed {
        emit_downloads_updated(app);
    }
}

fn mark_owner_in_progress_interrupted(
    app: &tauri::AppHandle,
    store: &mut DownloadsStore,
    owner_label: &str,
) -> bool {
    let now = now_ms();
    let mut changed = false;
    let DownloadsStore {
        records,
        reserved_paths,
        live_progress,
        ..
    } = store;
    for record in records.iter_mut() {
        if record.page_label == owner_label
            && matches!(record.status, DownloadStatus::InProgress | DownloadStatus::Paused)
        {
            reserved_paths.remove(&normalize_path_key(Path::new(&record.file_path)));
            live_progress.remove(&record.id);
            record.status = DownloadStatus::Failed;
            record.finished_at_ms = Some(now);
            record.error = Some("页面已关闭，下载中断".to_string());
            changed = true;
        }
    }
    if changed {
        if let Ok(data_dir) = data_dir::resolve_data_dir(app) {
            let _ = write_records_file(&records_file_for(&data_dir), records);
        }
    }
    changed
}
