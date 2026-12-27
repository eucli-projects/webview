use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
#[cfg(not(windows))]
use tauri::webview::DownloadEvent;
use tauri::{Emitter, Manager};

use crate::app_config;
use crate::browser_stack::{now_ms, BROWSER_BAR_WINDOW_LABEL};
use crate::data_dir;

mod helpers;
mod naming;
#[cfg(windows)]
mod win_webview2;

#[cfg(test)]
mod browser_downloads_test;

pub(crate) use helpers::{
    cleanup_all_closed, cleanup_for_closed_page, route_non_helper_new_window,
    spawn_blank_popup_helper,
};
pub(crate) use naming::{
    build_data_url_download_script, default_download_dir_for, derive_suggested_filename,
    normalize_explorer_path, normalize_path_key, parse_new_window_action,
    reconcile_interrupted_on_load, records_file_for, resolve_unique_download_path,
    summarize_raw_url, update_progress_sample, NewWindowAction,
};
#[cfg(test)]
use naming::sanitize_download_filename;

pub(crate) const DEFAULT_DOWNLOADS_DIR_NAME: &str = "browser-downloads";
pub(crate) const DOWNLOAD_RECORDS_FILE_NAME: &str = "browser-downloads.json";
pub(crate) const BROWSER_DOWNLOADS_UPDATED_EVENT: &str = "browser:downloads-updated";
pub(crate) const BROWSER_DOWNLOAD_SETTINGS_UPDATED_EVENT: &str =
    "browser:download-settings-updated";

pub(super) const HELPER_WINDOW_LABEL_PREFIX: &str = "browser-dl-";
const MAX_STORED_RECORDS: usize = 200;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
struct DownloadSettingsConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    download_dir: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserDownloadSettings {
    pub(crate) download_dir: String,
    pub(crate) default_download_dir: String,
    pub(crate) custom_download_dir: Option<String>,
    pub(crate) is_custom: bool,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DownloadStatus {
    InProgress,
    Paused,
    Completed,
    Failed,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadRecord {
    pub(crate) id: String,
    pub(crate) file_name: String,
    pub(crate) file_path: String,
    #[serde(default)]
    pub(crate) url: String,
    pub(crate) status: DownloadStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) bytes_size: Option<u64>,
    pub(crate) started_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) finished_at_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) error: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) page_label: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadItemView {
    pub(crate) id: String,
    pub(crate) file_name: String,
    pub(crate) file_path: String,
    pub(crate) url: String,
    pub(crate) status: DownloadStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) bytes_size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) bytes_received: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) total_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) speed_bytes_per_sec: Option<u64>,
    pub(crate) started_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) finished_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) error: Option<String>,
    pub(crate) file_exists: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserDownloadsPayload {
    pub(crate) items: Vec<DownloadItemView>,
    pub(crate) active_count: usize,
    pub(crate) download_dir: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PersistedDownloadsDoc {
    records: Vec<DownloadRecord>,
}

#[derive(Clone, Debug)]
pub(super) struct HelperWindowMeta {
    pub(super) parent_label: String,
    pub(super) download_started: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct LiveDownloadProgress {
    pub(crate) bytes_received: u64,
    pub(crate) total_bytes: Option<u64>,
    pub(crate) speed_bytes_per_sec: Option<u64>,
    pub(super) last_sample_bytes: u64,
    pub(super) last_sample_ms: u64,
    pub(super) last_emit_ms: u64,
}

#[derive(Default)]
pub(super) struct DownloadsStore {
    pub(super) loaded_data_dir: Option<PathBuf>,
    pub(super) records: Vec<DownloadRecord>,
    pub(super) reserved_paths: HashSet<String>,
    pub(super) live_progress: HashMap<String, LiveDownloadProgress>,
    pub(super) helper_windows: HashMap<String, HelperWindowMeta>,
}

#[derive(Default)]
pub(crate) struct BrowserDownloadsState {
    pub(super) store: Mutex<DownloadsStore>,
    pub(super) next_seq: AtomicU64,
}

// ── 设置读写 ─────────────────────────────────────────────────────────────────

pub(crate) fn load_settings(app: &tauri::AppHandle) -> Result<BrowserDownloadSettings, String> {
    let data_dir = data_dir::resolve_data_dir(app)?;
    let default_dir = default_download_dir_for(&data_dir);
    let config = read_settings_config(app);
    let custom_dir = config
        .download_dir
        .map(|raw| raw.trim().to_string())
        .filter(|raw| !raw.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    let (effective, custom_display, is_custom) = match custom_dir {
        Some(custom) => {
            let text = custom.display().to_string();
            (text.clone(), Some(text), true)
        }
        None => (default_dir.display().to_string(), None, false),
    };
    Ok(BrowserDownloadSettings {
        download_dir: effective,
        default_download_dir: default_dir.display().to_string(),
        custom_download_dir: custom_display,
        is_custom,
    })
}

pub(crate) fn set_custom_download_dir(
    app: &tauri::AppHandle,
    dir: &Path,
) -> Result<BrowserDownloadSettings, String> {
    if !dir.is_absolute() {
        return Err("下载目录必须是绝对路径".to_string());
    }
    data_dir::ensure_writable_dir(dir)?;
    let normalized = normalize_explorer_path(dir);
    write_settings_config(
        app,
        DownloadSettingsConfig {
            download_dir: Some(normalized),
        },
    )?;
    let next = load_settings(app)?;
    emit_all_updates(app);
    Ok(next)
}

pub(crate) fn reset_download_dir(app: &tauri::AppHandle) -> Result<BrowserDownloadSettings, String> {
    write_settings_config(app, DownloadSettingsConfig { download_dir: None })?;
    let next = load_settings(app)?;
    emit_all_updates(app);
    Ok(next)
}

fn read_settings_config(app: &tauri::AppHandle) -> DownloadSettingsConfig {
    let map = app_config::read_app_config_map(app);
    let Some(value) = map.get(app_config::BROWSER_DOWNLOADS_SETTINGS_KEY).cloned() else {
        return DownloadSettingsConfig::default();
    };
    serde_json::from_value(value).unwrap_or_default()
}

fn write_settings_config(
    app: &tauri::AppHandle,
    config: DownloadSettingsConfig,
) -> Result<(), String> {
    app_config::update_app_config_map(app, |map| {
        if config.download_dir.is_none() {
            map.remove(app_config::BROWSER_DOWNLOADS_SETTINGS_KEY);
        } else {
            let value = serde_json::to_value(config)
                .map_err(|e| format!("序列化下载设置失败: {e}"))?;
            map.insert(app_config::BROWSER_DOWNLOADS_SETTINGS_KEY.to_string(), value);
        }
        Ok(())
    })
}

// ── 记录持久化 ────────────────────────────────────────────────────────────────

fn ensure_store_loaded(app: &tauri::AppHandle, store: &mut DownloadsStore) -> Result<PathBuf, String> {
    let data_dir = data_dir::resolve_data_dir(app)?;
    if store.loaded_data_dir.as_deref() == Some(data_dir.as_path()) {
        return Ok(data_dir);
    }
    let mut records = read_records_file(&records_file_for(&data_dir));
    if reconcile_interrupted_on_load(&mut records, now_ms()) {
        let _ = write_records_file(&records_file_for(&data_dir), &records);
    }
    store.records = records;
    store.reserved_paths.clear();
    store.live_progress.clear();
    store.loaded_data_dir = Some(data_dir.clone());
    Ok(data_dir)
}

pub(super) fn read_records_file(path: &Path) -> Vec<DownloadRecord> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<PersistedDownloadsDoc>(&text)
        .map(|doc| doc.records)
        .unwrap_or_default()
}

pub(super) fn write_records_file(path: &Path, records: &[DownloadRecord]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建下载记录目录失败: {e}"))?;
    }
    let doc = PersistedDownloadsDoc {
        records: records.iter().take(MAX_STORED_RECORDS).cloned().collect(),
    };
    let payload = serde_json::to_string_pretty(&doc)
        .map_err(|e| format!("序列化下载记录失败: {e}"))?;
    crate::util::write_file_atomic(path, format!("{payload}\n").as_bytes())
        .map_err(|e| format!("写入下载记录失败: {e}"))
}

fn to_item_view(
    record: &DownloadRecord,
    live_progress: &HashMap<String, LiveDownloadProgress>,
) -> DownloadItemView {
    let file_exists = record.status == DownloadStatus::Completed
        && !record.file_path.is_empty()
        && Path::new(&record.file_path).is_file();
    let live = if matches!(
        record.status,
        DownloadStatus::InProgress | DownloadStatus::Paused
    ) {
        live_progress.get(&record.id)
    } else {
        None
    };
    DownloadItemView {
        id: record.id.clone(),
        file_name: record.file_name.clone(),
        file_path: record.file_path.clone(),
        url: record.url.clone(),
        status: record.status,
        bytes_size: record.bytes_size,
        bytes_received: live.map(|p| p.bytes_received),
        total_bytes: live.and_then(|p| p.total_bytes),
        speed_bytes_per_sec: live.and_then(|p| p.speed_bytes_per_sec),
        started_at_ms: record.started_at_ms,
        finished_at_ms: record.finished_at_ms,
        error: record.error.clone(),
        file_exists,
    }
}

fn build_payload(
    records: &[DownloadRecord],
    live_progress: &HashMap<String, LiveDownloadProgress>,
    download_dir: String,
) -> BrowserDownloadsPayload {
    let items: Vec<DownloadItemView> = records
        .iter()
        .map(|record| to_item_view(record, live_progress))
        .collect();
    let active_count = items
        .iter()
        .filter(|item| item.status == DownloadStatus::InProgress)
        .count();
    BrowserDownloadsPayload {
        items,
        active_count,
        download_dir,
    }
}

pub(crate) fn list_downloads(app: &tauri::AppHandle) -> Result<BrowserDownloadsPayload, String> {
    let settings = load_settings(app)?;
    let state = app.state::<BrowserDownloadsState>();
    let mut store = state
        .store
        .lock()
        .map_err(|_| "下载状态锁定失败".to_string())?;
    let _ = ensure_store_loaded(app, &mut store)?;
    Ok(build_payload(
        &store.records,
        &store.live_progress,
        settings.download_dir,
    ))
}

pub(crate) fn emit_downloads_updated(app: &tauri::AppHandle) {
    let Ok(payload) = list_downloads(app) else {
        return;
    };
    let _ = app.emit_to(
        tauri::EventTarget::webview_window(BROWSER_BAR_WINDOW_LABEL),
        BROWSER_DOWNLOADS_UPDATED_EVENT,
        payload.clone(),
    );
    let _ = app.emit_to(
        tauri::EventTarget::webview_window("main"),
        BROWSER_DOWNLOADS_UPDATED_EVENT,
        payload,
    );
}

pub(crate) fn emit_all_updates(app: &tauri::AppHandle) {
    if let Ok(settings) = load_settings(app) {
        let _ = app.emit_to(
            tauri::EventTarget::webview_window("main"),
            BROWSER_DOWNLOAD_SETTINGS_UPDATED_EVENT,
            settings.clone(),
        );
        let _ = app.emit_to(
            tauri::EventTarget::webview_window(BROWSER_BAR_WINDOW_LABEL),
            BROWSER_DOWNLOAD_SETTINGS_UPDATED_EVENT,
            settings,
        );
    }
    emit_downloads_updated(app);
}

// ── 下载生命周期核心（供 Windows 原生 WebView2 与非 Windows 共用） ──────────────

fn next_download_id(state: &BrowserDownloadsState) -> String {
    let seq = state
        .next_seq
        .fetch_add(1, Ordering::Relaxed)
        .saturating_add(1);
    format!("dl-{}-{seq}", now_ms())
}

pub(super) fn begin_download(
    app: &tauri::AppHandle,
    owner_label: &str,
    is_helper: bool,
    raw_url: &str,
    suggested_destination: &Path,
    initial_total_bytes: Option<u64>,
) -> Option<(String, PathBuf)> {
    let parsed_url = tauri::Url::parse(raw_url).ok();
    let suggested = derive_suggested_filename(suggested_destination, parsed_url.as_ref());
    let url_summary = summarize_raw_url(raw_url);
    let state = app.state::<BrowserDownloadsState>();
    let id = next_download_id(&state);

    let settings = match load_settings(app) {
        Ok(settings) => settings,
        Err(error) => {
            record_immediate_failure(app, id, suggested, String::new(), url_summary, owner_label, error);
            return None;
        }
    };
    let target_dir = PathBuf::from(&settings.download_dir);
    if let Err(error) = data_dir::ensure_writable_dir(&target_dir) {
        record_immediate_failure(
            app,
            id,
            suggested,
            target_dir.display().to_string(),
            url_summary,
            owner_label,
            error,
        );
        return None;
    }

    let now = now_ms();
    let final_path = {
        let Ok(mut store) = state.store.lock() else {
            return None;
        };
        let Ok(data_dir) = ensure_store_loaded(app, &mut store) else {
            return None;
        };
        let unique = resolve_unique_download_path(&target_dir, &suggested, &store.reserved_paths);
        let final_name = unique
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| suggested.clone());
        store.reserved_paths.insert(normalize_path_key(&unique));
        if is_helper {
            if let Some(meta) = store.helper_windows.get_mut(owner_label) {
                meta.download_started = true;
            }
        }
        store.live_progress.insert(
            id.clone(),
            LiveDownloadProgress {
                bytes_received: 0,
                total_bytes: initial_total_bytes.filter(|&v| v > 0),
                speed_bytes_per_sec: None,
                last_sample_bytes: 0,
                last_sample_ms: now,
                last_emit_ms: now,
            },
        );
        store.records.insert(
            0,
            DownloadRecord {
                id: id.clone(),
                file_name: final_name,
                file_path: normalize_explorer_path(&unique),
                url: url_summary,
                status: DownloadStatus::InProgress,
                bytes_size: None,
                started_at_ms: now,
                finished_at_ms: None,
                error: None,
                page_label: owner_label.to_string(),
            },
        );
        store.records.truncate(MAX_STORED_RECORDS);
        let _ = write_records_file(&records_file_for(&data_dir), &store.records);
        unique
    };

    emit_downloads_updated(app);
    Some((id, final_path))
}

#[cfg(windows)]
pub(super) fn update_download_progress(
    app: &tauri::AppHandle,
    id: &str,
    bytes_received: u64,
    total_bytes: Option<u64>,
) {
    let should_emit = {
        let state = app.state::<BrowserDownloadsState>();
        let Ok(mut store) = state.store.lock() else {
            return;
        };
        let Some(progress) = store.live_progress.get_mut(id) else {
            return;
        };
        update_progress_sample(progress, bytes_received, total_bytes, now_ms())
    };
    if should_emit {
        emit_downloads_updated(app);
    }
}

#[cfg(windows)]
pub(super) fn set_download_paused(
    app: &tauri::AppHandle,
    id: &str,
    bytes_received: u64,
    total_bytes: Option<u64>,
) {
    let changed = {
        let state = app.state::<BrowserDownloadsState>();
        let Ok(mut store) = state.store.lock() else {
            return;
        };
        let Ok(data_dir) = ensure_store_loaded(app, &mut store) else {
            return;
        };
        if let Some(progress) = store.live_progress.get_mut(id) {
            progress.bytes_received = bytes_received;
            if let Some(total) = total_bytes.filter(|&v| v > 0) {
                progress.total_bytes = Some(total);
            }
            progress.speed_bytes_per_sec = None;
        }
        let mut updated = false;
        if let Some(record) = store.records.iter_mut().find(|r| r.id == id) {
            if record.status == DownloadStatus::InProgress {
                record.status = DownloadStatus::Paused;
                record.error = None;
                updated = true;
            }
        }
        if updated {
            let _ = write_records_file(&records_file_for(&data_dir), &store.records);
        }
        updated
    };
    if changed {
        emit_downloads_updated(app);
    }
}

#[cfg(windows)]
pub(super) fn set_download_resumed(
    app: &tauri::AppHandle,
    id: &str,
    bytes_received: u64,
    total_bytes: Option<u64>,
) {
    let changed = {
        let state = app.state::<BrowserDownloadsState>();
        let Ok(mut store) = state.store.lock() else {
            return;
        };
        let Ok(data_dir) = ensure_store_loaded(app, &mut store) else {
            return;
        };
        let now = now_ms();
        if let Some(progress) = store.live_progress.get_mut(id) {
            progress.bytes_received = bytes_received;
            if let Some(total) = total_bytes.filter(|&v| v > 0) {
                progress.total_bytes = Some(total);
            }
            progress.speed_bytes_per_sec = None;
            progress.last_sample_bytes = bytes_received;
            progress.last_sample_ms = now;
            progress.last_emit_ms = now;
        }
        let mut updated = false;
        if let Some(record) = store.records.iter_mut().find(|r| r.id == id) {
            if record.status == DownloadStatus::Paused {
                record.status = DownloadStatus::InProgress;
                record.error = None;
                updated = true;
            }
        }
        if updated {
            let _ = write_records_file(&records_file_for(&data_dir), &store.records);
        }
        updated
    };
    if changed {
        emit_downloads_updated(app);
    }
}

pub(super) struct DownloadFinishInfo<'a> {
    pub(super) download_id: Option<&'a str>,
    pub(super) owner_label: &'a str,
    pub(super) is_helper: bool,
    pub(super) raw_url: &'a str,
    pub(super) path: Option<&'a Path>,
    pub(super) success: bool,
    pub(super) failure_message: Option<String>,
}

pub(super) fn finish_download(app: &tauri::AppHandle, info: DownloadFinishInfo<'_>) {
    let DownloadFinishInfo {
        download_id,
        owner_label,
        is_helper,
        raw_url,
        path,
        success,
        failure_message,
    } = info;
    let url_summary = summarize_raw_url(raw_url);
    let path_key = path.map(normalize_path_key);
    let now = now_ms();
    let should_destroy_helper = {
        let state = app.state::<BrowserDownloadsState>();
        let Ok(mut store) = state.store.lock() else {
            return;
        };
        let Ok(data_dir) = ensure_store_loaded(app, &mut store) else {
            return;
        };

        let matched_index = download_id
            .and_then(|id| {
                store.records.iter().position(|r| {
                    r.id == id
                        && matches!(r.status, DownloadStatus::InProgress | DownloadStatus::Paused)
                })
            })
            .or_else(|| {
                find_matching_in_progress(
                    &store.records,
                    owner_label,
                    path_key.as_deref(),
                    &url_summary,
                )
            });

        if let Some(index) = matched_index {
            let record_id = store.records[index].id.clone();
            let old_key = normalize_path_key(Path::new(&store.records[index].file_path));
            store.reserved_paths.remove(&old_key);
            store.live_progress.remove(&record_id);

            let record = &mut store.records[index];
            if success {
                if let Some(finished_path) = path.filter(|p| !p.as_os_str().is_empty()) {
                    record.file_path = normalize_explorer_path(finished_path);
                    if let Some(name) = finished_path.file_name() {
                        record.file_name = name.to_string_lossy().to_string();
                    }
                }
                record.bytes_size = std::fs::metadata(&record.file_path).ok().map(|m| m.len());
                record.status = DownloadStatus::Completed;
                record.error = None;
            } else {
                record.status = DownloadStatus::Failed;
                record.error = Some(failure_message.unwrap_or_else(|| "下载未完成或已取消".to_string()));
            }
            record.finished_at_ms = Some(now);
            let _ = write_records_file(&records_file_for(&data_dir), &store.records);
        }

        if is_helper {
            let has_more_active = store.records.iter().any(|r| {
                r.page_label == owner_label
                    && matches!(r.status, DownloadStatus::InProgress | DownloadStatus::Paused)
            });
            if !has_more_active {
                store.helper_windows.remove(owner_label);
                true
            } else {
                false
            }
        } else {
            false
        }
    };

    emit_downloads_updated(app);

    if should_destroy_helper {
        helpers::destroy_window_async(app.clone(), owner_label.to_string());
    }
}

fn record_immediate_failure(
    app: &tauri::AppHandle,
    id: String,
    file_name: String,
    file_path: String,
    url: String,
    page_label: &str,
    error: String,
) {
    let state = app.state::<BrowserDownloadsState>();
    let now = now_ms();
    if let Ok(mut store) = state.store.lock() {
        if let Ok(data_dir) = ensure_store_loaded(app, &mut store) {
            store.records.insert(
                0,
                DownloadRecord {
                    id,
                    file_name,
                    file_path,
                    url,
                    status: DownloadStatus::Failed,
                    bytes_size: None,
                    started_at_ms: now,
                    finished_at_ms: Some(now),
                    error: Some(error),
                    page_label: page_label.to_string(),
                },
            );
            store.records.truncate(MAX_STORED_RECORDS);
            let _ = write_records_file(&records_file_for(&data_dir), &store.records);
        }
    }
    emit_downloads_updated(app);
}

#[cfg(not(windows))]
pub(crate) fn handle_download_event(
    app: &tauri::AppHandle,
    owner_label: &str,
    is_helper: bool,
    event: DownloadEvent<'_>,
) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            if let Some((_, final_path)) =
                begin_download(app, owner_label, is_helper, url.as_str(), destination, None)
            {
                *destination = final_path;
                true
            } else {
                false
            }
        }
        DownloadEvent::Finished { url, path, success } => {
            finish_download(
                app,
                DownloadFinishInfo {
                    download_id: None,
                    owner_label,
                    is_helper,
                    raw_url: url.as_str(),
                    path: path.as_deref(),
                    success,
                    failure_message: None,
                },
            );
            true
        }
        _ => true,
    }
}

pub(super) fn find_matching_in_progress(
    records: &[DownloadRecord],
    owner_label: &str,
    path_key: Option<&str>,
    url_summary: &str,
) -> Option<usize> {
    if let Some(key) = path_key {
        if let Some(idx) = records.iter().position(|r| {
            r.status == DownloadStatus::InProgress
                && normalize_path_key(Path::new(&r.file_path)) == key
        }) {
            return Some(idx);
        }
    }
    records
        .iter()
        .position(|r| {
            r.status == DownloadStatus::InProgress
                && r.page_label == owner_label
                && r.url == url_summary
        })
        .or_else(|| {
            records
                .iter()
                .position(|r| r.status == DownloadStatus::InProgress && r.url == url_summary)
        })
        .or_else(|| {
            records
                .iter()
                .position(|r| r.status == DownloadStatus::InProgress && r.page_label == owner_label)
        })
}

pub(crate) fn attach_window_download_handler(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    owner_label: &str,
    is_helper: bool,
) {
    #[cfg(windows)]
    win_webview2::attach_download_handler(app, window, owner_label, is_helper);
    #[cfg(not(windows))]
    {
        let _ = (app, window, owner_label, is_helper);
    }
}

pub(crate) fn pause_download(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    let record = find_record(app, id)?;
    if record.status != DownloadStatus::InProgress {
        return Ok(());
    }
    #[cfg(windows)]
    {
        win_webview2::pause_operation(app, id.to_string())
    }
    #[cfg(not(windows))]
    {
        Err("当前平台暂不支持暂停下载".to_string())
    }
}

pub(crate) fn resume_download(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    let record = find_record(app, id)?;
    if record.status != DownloadStatus::Paused {
        return Ok(());
    }
    #[cfg(windows)]
    {
        win_webview2::resume_operation(app, id.to_string())
    }
    #[cfg(not(windows))]
    {
        Err("当前平台暂不支持继续下载".to_string())
    }
}

pub(crate) fn cancel_download(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    let record = find_record(app, id)?;
    if !matches!(
        record.status,
        DownloadStatus::InProgress | DownloadStatus::Paused
    ) {
        return Ok(());
    }
    #[cfg(windows)]
    {
        win_webview2::cancel_operation(
            app,
            id.to_string(),
            record.page_label,
            record.url,
            record.status == DownloadStatus::Paused,
        )
    }
    #[cfg(not(windows))]
    {
        Err("当前平台暂不支持取消进行中的下载".to_string())
    }
}

// ── 文件打开 / 定位 / 记录管理 ────────────────────────────────────────────────

fn find_record(app: &tauri::AppHandle, id: &str) -> Result<DownloadRecord, String> {
    let state = app.state::<BrowserDownloadsState>();
    let mut store = state
        .store
        .lock()
        .map_err(|_| "下载状态锁定失败".to_string())?;
    let _ = ensure_store_loaded(app, &mut store)?;
    store
        .records
        .iter()
        .find(|r| r.id == id)
        .cloned()
        .ok_or_else(|| "下载记录不存在".to_string())
}

pub(crate) fn open_download_file(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    let record = find_record(app, id)?;
    if record.status != DownloadStatus::Completed {
        return Err("该下载尚未完成，无法打开".to_string());
    }
    let path = Path::new(&record.file_path);
    if !path.is_file() {
        emit_downloads_updated(app);
        return Err("文件已删除或已被移动".to_string());
    }
    open::that(path).map_err(|e| format!("打开文件失败: {e}"))
}

pub(crate) fn reveal_download_file(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    let record = find_record(app, id)?;
    let path = Path::new(&record.file_path);
    if path.exists() {
        return reveal_in_file_manager(path);
    }
    if let Some(parent) = path.parent().filter(|p| p.is_dir()) {
        emit_downloads_updated(app);
        return open::that(parent).map_err(|e| format!("打开所在文件夹失败: {e}"));
    }
    emit_downloads_updated(app);
    Err("文件及所在目录已不存在".to_string())
}

pub(crate) fn open_download_dir(app: &tauri::AppHandle) -> Result<(), String> {
    let settings = load_settings(app)?;
    let dir = PathBuf::from(&settings.download_dir);
    data_dir::ensure_writable_dir(&dir)?;
    open::that(&dir).map_err(|e| format!("打开下载目录失败: {e}"))
}

pub(crate) fn remove_download_record(
    app: &tauri::AppHandle,
    id: &str,
) -> Result<BrowserDownloadsPayload, String> {
    let settings = load_settings(app)?;
    let payload = {
        let state = app.state::<BrowserDownloadsState>();
        let mut store = state
            .store
            .lock()
            .map_err(|_| "下载状态锁定失败".to_string())?;
        let data_dir = ensure_store_loaded(app, &mut store)?;
        if let Some(index) = store.records.iter().position(|r| r.id == id) {
            if matches!(
                store.records[index].status,
                DownloadStatus::InProgress | DownloadStatus::Paused
            ) {
                return Err("未结束的下载任务请先取消再移除".to_string());
            }
            store.records.remove(index);
            write_records_file(&records_file_for(&data_dir), &store.records)?;
        }
        build_payload(&store.records, &store.live_progress, settings.download_dir)
    };
    emit_downloads_updated(app);
    Ok(payload)
}

pub(crate) fn clear_download_records(
    app: &tauri::AppHandle,
) -> Result<BrowserDownloadsPayload, String> {
    let settings = load_settings(app)?;
    let payload = {
        let state = app.state::<BrowserDownloadsState>();
        let mut store = state
            .store
            .lock()
            .map_err(|_| "下载状态锁定失败".to_string())?;
        let data_dir = ensure_store_loaded(app, &mut store)?;
        store
            .records
            .retain(|r| matches!(r.status, DownloadStatus::InProgress | DownloadStatus::Paused));
        write_records_file(&records_file_for(&data_dir), &store.records)?;
        build_payload(&store.records, &store.live_progress, settings.download_dir)
    };
    emit_downloads_updated(app);
    Ok(payload)
}

#[cfg(windows)]
fn reveal_in_file_manager(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    let clean = normalize_explorer_path(path);
    if clean.contains('"') {
        return Err("文件路径包含非法引号，无法在资源管理器中定位".to_string());
    }
    std::process::Command::new("explorer.exe")
        .raw_arg(format!("/select,\"{clean}\""))
        .spawn()
        .map_err(|e| format!("在资源管理器中打开失败: {e}"))?;
    Ok(())
}

#[cfg(not(windows))]
fn reveal_in_file_manager(path: &Path) -> Result<(), String> {
    let target = path.parent().unwrap_or(path);
    open::that(target).map_err(|e| format!("打开所在文件夹失败: {e}"))
}
