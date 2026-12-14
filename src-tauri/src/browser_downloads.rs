use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
#[cfg(not(windows))]
use tauri::webview::DownloadEvent;
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent};
use tauri::{Emitter, Manager};

use crate::app_config;
use crate::browser_stack::{now_ms, BROWSER_BAR_WINDOW_LABEL};
use crate::data_dir;
use crate::util::is_http_url;

pub(crate) const DEFAULT_DOWNLOADS_DIR_NAME: &str = "browser-downloads";
pub(crate) const DOWNLOAD_RECORDS_FILE_NAME: &str = "browser-downloads.json";
pub(crate) const BROWSER_DOWNLOADS_UPDATED_EVENT: &str = "browser:downloads-updated";
pub(crate) const BROWSER_DOWNLOAD_SETTINGS_UPDATED_EVENT: &str =
    "browser:download-settings-updated";

const HELPER_WINDOW_LABEL_PREFIX: &str = "browser-dl-";
const MAX_STORED_RECORDS: usize = 200;
const MAX_STORED_URL_LEN: usize = 2048;
const MAX_DATA_URL_SUMMARY_LEN: usize = 120;
const FALLBACK_FILENAME: &str = "download";
const SPEED_SAMPLE_MIN_MS: u64 = 250;
const PROGRESS_EMIT_MIN_MS: u64 = 150;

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
struct HelperWindowMeta {
    parent_label: String,
    download_started: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct LiveDownloadProgress {
    pub(crate) bytes_received: u64,
    pub(crate) total_bytes: Option<u64>,
    pub(crate) speed_bytes_per_sec: Option<u64>,
    last_sample_bytes: u64,
    last_sample_ms: u64,
    last_emit_ms: u64,
}

#[derive(Default)]
struct DownloadsStore {
    loaded_data_dir: Option<PathBuf>,
    records: Vec<DownloadRecord>,
    reserved_paths: HashSet<String>,
    live_progress: HashMap<String, LiveDownloadProgress>,
    helper_windows: HashMap<String, HelperWindowMeta>,
}

#[derive(Default)]
pub(crate) struct BrowserDownloadsState {
    store: Mutex<DownloadsStore>,
    next_seq: AtomicU64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NewWindowAction {
    HttpNavigate,
    BlobNavigate,
    DataDownload,
    BlankPopupHelper,
    Ignore,
    ExternalOpen,
}

// ── 纯函数：路径、文件名、进度速率与新窗口路由 ─────────────────────────────────

pub(crate) fn default_download_dir_for(data_dir: &Path) -> PathBuf {
    data_dir.join(DEFAULT_DOWNLOADS_DIR_NAME)
}

pub(crate) fn records_file_for(data_dir: &Path) -> PathBuf {
    data_dir.join(DOWNLOAD_RECORDS_FILE_NAME)
}

pub(crate) fn update_progress_sample(
    progress: &mut LiveDownloadProgress,
    bytes_received: u64,
    total_bytes: Option<u64>,
    now: u64,
) -> bool {
    if let Some(total) = total_bytes.filter(|&v| v > 0) {
        progress.total_bytes = Some(total);
    }
    progress.bytes_received = bytes_received;

    if progress.last_sample_ms == 0 {
        progress.last_sample_ms = now;
        progress.last_sample_bytes = bytes_received;
    } else {
        let elapsed_ms = now.saturating_sub(progress.last_sample_ms);
        if elapsed_ms >= SPEED_SAMPLE_MIN_MS {
            let delta = bytes_received.saturating_sub(progress.last_sample_bytes);
            let instant_bps = delta.saturating_mul(1000) / elapsed_ms;
            progress.speed_bytes_per_sec = Some(match progress.speed_bytes_per_sec {
                Some(prev) if prev > 0 => (prev.saturating_mul(65) + instant_bps.saturating_mul(35)) / 100,
                _ => instant_bps,
            });
            progress.last_sample_bytes = bytes_received;
            progress.last_sample_ms = now;
        }
    }

    let finished_size = progress
        .total_bytes
        .is_some_and(|total| bytes_received >= total);
    let should_emit = progress.last_emit_ms == 0
        || finished_size
        || now.saturating_sub(progress.last_emit_ms) >= PROGRESS_EMIT_MIN_MS;
    if should_emit {
        progress.last_emit_ms = now;
    }
    should_emit
}

pub(crate) fn parse_new_window_action(url: &tauri::Url) -> NewWindowAction {
    let raw = url.as_str().trim();
    if is_http_url(raw) {
        return NewWindowAction::HttpNavigate;
    }
    match url.scheme().to_ascii_lowercase().as_str() {
        "blob" => NewWindowAction::BlobNavigate,
        "data" => NewWindowAction::DataDownload,
        "about" => {
            if url.path().eq_ignore_ascii_case("blank") {
                NewWindowAction::BlankPopupHelper
            } else {
                NewWindowAction::Ignore
            }
        }
        "javascript" => NewWindowAction::Ignore,
        _ => NewWindowAction::ExternalOpen,
    }
}

pub(crate) fn build_data_url_download_script(url: &str) -> Result<String, String> {
    let url_js = serde_json::to_string(url).map_err(|e| format!("序列化下载地址失败: {e}"))?;
    Ok(format!(
        r#"(function () {{
  try {{
    const a = document.createElement('a');
    a.href = {url_js};
    a.download = '';
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();
  }} catch (_) {{}}
}})();"#
    ))
}

pub(crate) fn sanitize_download_filename(raw: &str) -> String {
    let leaf = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let mut cleaned = String::with_capacity(leaf.len());
    for ch in leaf.chars() {
        let forbidden = matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            || ch.is_control();
        cleaned.push(if forbidden { '_' } else { ch });
    }
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return FALLBACK_FILENAME.to_string();
    }
    let (stem, _) = split_filename_stem_ext(trimmed);
    if is_windows_reserved_name(&stem) {
        return format!("_{trimmed}");
    }
    trimmed.to_string()
}

fn is_windows_reserved_name(stem: &str) -> bool {
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn split_filename_stem_ext(name: &str) -> (String, String) {
    if let Some(dot) = name.rfind('.') {
        if dot > 0 && dot + 1 < name.len() {
            return (name[..dot].to_string(), name[dot..].to_string());
        }
    }
    (name.to_string(), String::new())
}

pub(crate) fn derive_suggested_filename(destination: &Path, url: Option<&tauri::Url>) -> String {
    if let Some(name) = destination.file_name().and_then(|n| n.to_str()) {
        let sanitized = sanitize_download_filename(name);
        if sanitized != FALLBACK_FILENAME || name.eq_ignore_ascii_case(FALLBACK_FILENAME) {
            return sanitized;
        }
    }
    if let Some(segment) = url
        .and_then(|u| u.path_segments())
        .and_then(|mut segments| segments.rfind(|s| !s.is_empty()))
    {
        let decoded = decode_percent_lossy(segment);
        let sanitized = sanitize_download_filename(&decoded);
        if sanitized != FALLBACK_FILENAME {
            return sanitized;
        }
    }
    FALLBACK_FILENAME.to_string()
}

fn decode_percent_lossy(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

pub(crate) fn normalize_path_key(path: &Path) -> String {
    let clean = normalize_explorer_path(path);
    #[cfg(windows)]
    {
        clean.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        clean
    }
}

pub(crate) fn normalize_explorer_path(path: &Path) -> String {
    let raw = path.display().to_string();
    #[cfg(windows)]
    {
        let stripped = raw
            .strip_prefix(r"\\?\UNC\")
            .map(|rest| format!(r"\\{rest}"))
            .or_else(|| raw.strip_prefix(r"\\?\").map(str::to_string))
            .unwrap_or(raw);
        stripped.replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        raw
    }
}

pub(crate) fn resolve_unique_download_path(
    dir: &Path,
    filename: &str,
    reserved: &HashSet<String>,
) -> PathBuf {
    let safe_name = sanitize_download_filename(filename);
    let candidate = dir.join(&safe_name);
    if !candidate.exists() && !reserved.contains(&normalize_path_key(&candidate)) {
        return candidate;
    }
    let (stem, ext) = split_filename_stem_ext(&safe_name);
    for index in 1..=9999u32 {
        let numbered = format!("{stem} ({index}){ext}");
        let next = dir.join(numbered);
        if !next.exists() && !reserved.contains(&normalize_path_key(&next)) {
            return next;
        }
    }
    dir.join(format!("{stem}-{}{ext}", now_ms()))
}

pub(crate) fn summarize_raw_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 5 && trimmed[..5].eq_ignore_ascii_case("data:") {
        let header = trimmed.split(',').next().unwrap_or("data:");
        return truncate_chars(header, MAX_DATA_URL_SUMMARY_LEN);
    }
    truncate_chars(trimmed, MAX_STORED_URL_LEN)
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    if input.chars().count() <= max_chars {
        return input.to_string();
    }
    input.chars().take(max_chars).collect()
}

pub(crate) fn reconcile_interrupted_on_load(records: &mut [DownloadRecord], now: u64) -> bool {
    let mut changed = false;
    for record in records.iter_mut() {
        if matches!(record.status, DownloadStatus::InProgress | DownloadStatus::Paused) {
            record.status = DownloadStatus::Failed;
            record.finished_at_ms = Some(now);
            record.error = Some("下载在上次退出时中断".to_string());
            changed = true;
        }
    }
    changed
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

fn read_records_file(path: &Path) -> Vec<DownloadRecord> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<PersistedDownloadsDoc>(&text)
        .map(|doc| doc.records)
        .unwrap_or_default()
}

fn write_records_file(path: &Path, records: &[DownloadRecord]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建下载记录目录失败: {e}"))?;
    }
    let doc = PersistedDownloadsDoc {
        records: records.iter().take(MAX_STORED_RECORDS).cloned().collect(),
    };
    let payload = serde_json::to_string_pretty(&doc)
        .map_err(|e| format!("序列化下载记录失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, format!("{payload}\n"))
        .and_then(|()| std::fs::rename(&tmp, path))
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

fn next_helper_label(state: &BrowserDownloadsState) -> String {
    let seq = state
        .next_seq
        .fetch_add(1, Ordering::Relaxed)
        .saturating_add(1);
    format!("{HELPER_WINDOW_LABEL_PREFIX}{seq}")
}

fn begin_download(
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
fn update_download_progress(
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
fn set_download_paused(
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
fn set_download_resumed(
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

struct DownloadFinishInfo<'a> {
    download_id: Option<&'a str>,
    owner_label: &'a str,
    is_helper: bool,
    raw_url: &'a str,
    path: Option<&'a Path>,
    success: bool,
    failure_message: Option<String>,
}

fn finish_download(app: &tauri::AppHandle, info: DownloadFinishInfo<'_>) {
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
        destroy_window_async(app.clone(), owner_label.to_string());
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

fn find_matching_in_progress(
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

fn destroy_window_async(app: tauri::AppHandle, label: String) {
    tauri::async_runtime::spawn(async move {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.destroy();
        }
    });
}

// ── Windows 原生 WebView2 下载接管（实时字节进度、速率、取消） ───────────────────

#[cfg(windows)]
mod win_webview2 {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::path::PathBuf;

    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2DownloadOperation, ICoreWebView2_4, COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON,
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED,
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED, COREWEBVIEW2_DOWNLOAD_STATE,
        COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED, COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS,
    };
    use webview2_com::{
        take_pwstr, BytesReceivedChangedEventHandler, DownloadStartingEventHandler,
        StateChangedEventHandler,
    };
    use windows::core::{Interface, BOOL, HSTRING, PWSTR};

    use super::{
        begin_download, finish_download, normalize_explorer_path, set_download_paused,
        set_download_resumed, update_download_progress, DownloadFinishInfo,
    };

    thread_local! {
        static ACTIVE_OPERATIONS: RefCell<HashMap<String, ICoreWebView2DownloadOperation>> =
            RefCell::new(HashMap::new());
    }

    fn register_operation(id: String, op: ICoreWebView2DownloadOperation) {
        ACTIVE_OPERATIONS.with(|ops| {
            ops.borrow_mut().insert(id, op);
        });
    }

    fn unregister_operation(id: &str) {
        ACTIVE_OPERATIONS.with(|ops| {
            ops.borrow_mut().remove(id);
        });
    }

    pub(super) fn pause_operation(app: &tauri::AppHandle, id: String) -> Result<(), String> {
        let _ = app.run_on_main_thread(move || {
            let op = ACTIVE_OPERATIONS.with(|ops| ops.borrow().get(&id).cloned());
            if let Some(op) = op {
                unsafe {
                    let _ = op.Pause();
                }
            }
        });
        Ok(())
    }

    pub(super) fn resume_operation(app: &tauri::AppHandle, id: String) -> Result<(), String> {
        let _ = app.run_on_main_thread(move || {
            let op = ACTIVE_OPERATIONS.with(|ops| ops.borrow().get(&id).cloned());
            if let Some(op) = op {
                unsafe {
                    let mut can_resume = BOOL::from(false);
                    if op.CanResume(&mut can_resume).is_ok() && can_resume.as_bool() {
                        let _ = op.Resume();
                    }
                }
            }
        });
        Ok(())
    }

    pub(super) fn cancel_operation(
        app: &tauri::AppHandle,
        id: String,
        owner_label: String,
        raw_url: String,
        was_paused: bool,
    ) -> Result<(), String> {
        let app_handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let op = ACTIVE_OPERATIONS.with(|ops| ops.borrow().get(&id).cloned());
            if let Some(op) = op {
                unsafe {
                    let _ = op.Cancel();
                }
            }
            if was_paused {
                unregister_operation(&id);
                finish_download(
                    &app_handle,
                    DownloadFinishInfo {
                        download_id: Some(&id),
                        owner_label: &owner_label,
                        is_helper: false,
                        raw_url: &raw_url,
                        path: None,
                        success: false,
                        failure_message: Some("已取消".to_string()),
                    },
                );
            }
        });
        Ok(())
    }

    fn read_total_bytes(op: &ICoreWebView2DownloadOperation) -> Option<u64> {
        let mut total: i64 = -1;
        unsafe {
            let _ = op.TotalBytesToReceive(&mut total);
        }
        (total > 0).then_some(total as u64)
    }

    fn read_bytes_received(op: &ICoreWebView2DownloadOperation) -> u64 {
        let mut received: i64 = 0;
        unsafe {
            let _ = op.BytesReceived(&mut received);
        }
        received.max(0) as u64
    }

    pub(super) fn attach_download_handler(
        app: &tauri::AppHandle,
        window: &tauri::WebviewWindow,
        owner_label: &str,
        is_helper: bool,
    ) {
        let app_handle = app.clone();
        let owner = owner_label.to_string();
        let _ = window.with_webview(move |platform_webview| {
            let controller = platform_webview.controller();
            unsafe {
                let Ok(core) = controller.CoreWebView2() else {
                    return;
                };
                let Ok(webview4) = core.cast::<ICoreWebView2_4>() else {
                    return;
                };
                let mut token: i64 = 0;
                let _ = webview4.add_DownloadStarting(
                    &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else {
                            return Ok(());
                        };
                        let operation = args.DownloadOperation()?;
                        let uri = {
                            let mut raw = PWSTR::null();
                            operation.Uri(&mut raw)?;
                            take_pwstr(raw)
                        };
                        let suggested_path = {
                            let mut raw = PWSTR::null();
                            args.ResultFilePath(&mut raw)?;
                            PathBuf::from(take_pwstr(raw))
                        };
                        let initial_total = read_total_bytes(&operation);

                        let Some((download_id, final_path)) = begin_download(
                            &app_handle,
                            &owner,
                            is_helper,
                            &uri,
                            &suggested_path,
                            initial_total,
                        ) else {
                            args.SetCancel(true)?;
                            return Ok(());
                        };

                        let target_hstring = HSTRING::from(normalize_explorer_path(&final_path));
                        args.SetResultFilePath(&target_hstring)?;
                        args.SetHandled(true)?;

                        register_operation(download_id.clone(), operation.clone());

                        let app_progress = app_handle.clone();
                        let id_progress = download_id.clone();
                        let mut bytes_token: i64 = 0;
                        let _ = operation.add_BytesReceivedChanged(
                            &BytesReceivedChangedEventHandler::create(Box::new(move |op, _| {
                                let Some(op) = op else {
                                    return Ok(());
                                };
                                let received = read_bytes_received(&op);
                                let total = read_total_bytes(&op);
                                update_download_progress(&app_progress, &id_progress, received, total);
                                Ok(())
                            })),
                            &mut bytes_token,
                        );

                        let app_state = app_handle.clone();
                        let owner_state = owner.clone();
                        let id_state = download_id;
                        let mut state_token: i64 = 0;
                        let _ = operation.add_StateChanged(
                            &StateChangedEventHandler::create(Box::new(move |op, _| {
                                let Some(op) = op else {
                                    return Ok(());
                                };
                                let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                                op.State(&mut state)?;
                                if state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                                    let received = read_bytes_received(&op);
                                    let total = read_total_bytes(&op);
                                    set_download_resumed(&app_state, &id_state, received, total);
                                    return Ok(());
                                }
                                let success = state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED;
                                if !success {
                                    let mut reason =
                                        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON::default();
                                    let _ = op.InterruptReason(&mut reason);
                                    if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED {
                                        let received = read_bytes_received(&op);
                                        let total = read_total_bytes(&op);
                                        set_download_paused(&app_state, &id_state, received, total);
                                        return Ok(());
                                    }
                                    unregister_operation(&id_state);
                                    let op_uri = {
                                        let mut raw = PWSTR::null();
                                        op.Uri(&mut raw)?;
                                        take_pwstr(raw)
                                    };
                                    let failure_reason = if reason
                                        == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED
                                    {
                                        Some("已取消".to_string())
                                    } else {
                                        Some("下载未完成或中断".to_string())
                                    };
                                    finish_download(
                                        &app_state,
                                        DownloadFinishInfo {
                                            download_id: Some(&id_state),
                                            owner_label: &owner_state,
                                            is_helper,
                                            raw_url: &op_uri,
                                            path: None,
                                            success: false,
                                            failure_message: failure_reason,
                                        },
                                    );
                                    return Ok(());
                                }
                                unregister_operation(&id_state);
                                let op_uri = {
                                    let mut raw = PWSTR::null();
                                    op.Uri(&mut raw)?;
                                    take_pwstr(raw)
                                };
                                let result_path = {
                                    let mut raw = PWSTR::null();
                                    op.ResultFilePath(&mut raw)?;
                                    Some(PathBuf::from(take_pwstr(raw)))
                                };
                                finish_download(
                                    &app_state,
                                    DownloadFinishInfo {
                                        download_id: Some(&id_state),
                                        owner_label: &owner_state,
                                        is_helper,
                                        raw_url: &op_uri,
                                        path: result_path.as_deref(),
                                        success: true,
                                        failure_message: None,
                                    },
                                );
                                Ok(())
                            })),
                            &mut state_token,
                        );

                        Ok(())
                    })),
                    &mut token,
                );
            }
        });
    }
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

// ── 临时弹窗辅助窗口（打通 about:blank 异步重定向 / POST 下载） ─────────────────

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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "fw-webview-downloads-test-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn default_download_dir_lives_inside_app_data_dir() {
        assert_eq!(
            default_download_dir_for(Path::new("app/data")),
            PathBuf::from("app/data/browser-downloads")
        );
    }

    #[test]
    fn updates_live_progress_speed_and_throttles_emits() {
        let mut progress = LiveDownloadProgress {
            bytes_received: 0,
            total_bytes: Some(1_000_000),
            speed_bytes_per_sec: None,
            last_sample_bytes: 0,
            last_sample_ms: 1000,
            last_emit_ms: 1000,
        };
        assert!(!update_progress_sample(&mut progress, 50_000, Some(1_000_000), 1050));
        assert!(update_progress_sample(&mut progress, 250_000, Some(1_000_000), 1500));
        assert_eq!(progress.bytes_received, 250_000);
        assert_eq!(progress.speed_bytes_per_sec, Some(500_000));
        assert!(update_progress_sample(&mut progress, 1_000_000, Some(1_000_000), 1520));
    }

    #[test]
    fn sanitizes_unsafe_and_reserved_filenames() {
        assert_eq!(sanitize_download_filename("report:2026?.pdf"), "report_2026_.pdf");
        assert_eq!(sanitize_download_filename("../dir/hello.txt"), "hello.txt");
        assert_eq!(sanitize_download_filename("trailing... "), "trailing");
        assert_eq!(sanitize_download_filename("CON.txt"), "_CON.txt");
        assert_eq!(sanitize_download_filename("   "), "download");
    }

    #[test]
    fn derives_filename_from_destination_then_url_with_percent_decoding() {
        let url = tauri::Url::parse("https://example.com/files/%E6%B5%8B%E8%AF%95%201.pdf").unwrap();
        assert_eq!(
            derive_suggested_filename(Path::new("C:/Downloads/custom-name.zip"), Some(&url)),
            "custom-name.zip"
        );
        assert_eq!(
            derive_suggested_filename(Path::new(""), Some(&url)),
            "测试 1.pdf"
        );
    }

    #[test]
    fn resolves_unique_download_path_across_disk_and_reserved_paths() {
        let dir = temp_dir("unique-path");
        let first = dir.join("report.pdf");
        std::fs::write(&first, b"existing").unwrap();

        let mut reserved = HashSet::new();
        reserved.insert(normalize_path_key(&dir.join("report (1).pdf")));

        let resolved = resolve_unique_download_path(&dir, "report.pdf", &reserved);
        assert_eq!(resolved, dir.join("report (2).pdf"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn routes_new_window_schemes_for_download_compatibility() {
        assert_eq!(
            parse_new_window_action(&tauri::Url::parse("https://example.com/a.zip").unwrap()),
            NewWindowAction::HttpNavigate
        );
        assert_eq!(
            parse_new_window_action(&tauri::Url::parse("blob:https://example.com/123").unwrap()),
            NewWindowAction::BlobNavigate
        );
        assert_eq!(
            parse_new_window_action(&tauri::Url::parse("data:text/plain;base64,SGk=").unwrap()),
            NewWindowAction::DataDownload
        );
        assert_eq!(
            parse_new_window_action(&tauri::Url::parse("about:blank").unwrap()),
            NewWindowAction::BlankPopupHelper
        );
        assert_eq!(
            parse_new_window_action(&tauri::Url::parse("javascript:void(0)").unwrap()),
            NewWindowAction::Ignore
        );
        assert_eq!(
            parse_new_window_action(&tauri::Url::parse("mailto:test@example.com").unwrap()),
            NewWindowAction::ExternalOpen
        );
    }

    #[test]
    fn summarizes_large_data_url_without_bloating_storage() {
        let huge = format!("data:text/csv;base64,{}", "A".repeat(5000));
        let summary = summarize_raw_url(&huge);
        assert_eq!(summary, "data:text/csv;base64");
    }

    #[test]
    fn persists_and_reconciles_interrupted_records_on_reload() {
        let dir = temp_dir("persist-reload");
        let file = records_file_for(&dir);
        let records = vec![
            DownloadRecord {
                id: "dl-1".to_string(),
                file_name: "done.zip".to_string(),
                file_path: dir.join("done.zip").display().to_string(),
                url: "https://example.com/done.zip".to_string(),
                status: DownloadStatus::Completed,
                bytes_size: Some(42),
                started_at_ms: 100,
                finished_at_ms: Some(200),
                error: None,
                page_label: "browser-1".to_string(),
            },
            DownloadRecord {
                id: "dl-2".to_string(),
                file_name: "half.zip".to_string(),
                file_path: dir.join("half.zip").display().to_string(),
                url: "https://example.com/half.zip".to_string(),
                status: DownloadStatus::InProgress,
                bytes_size: None,
                started_at_ms: 300,
                finished_at_ms: None,
                error: None,
                page_label: "browser-1".to_string(),
            },
        ];

        write_records_file(&file, &records).unwrap();
        let mut reloaded = read_records_file(&file);
        assert_eq!(reloaded.len(), 2);
        assert!(reconcile_interrupted_on_load(&mut reloaded, 999));
        assert_eq!(reloaded[0].status, DownloadStatus::Completed);
        assert_eq!(reloaded[1].status, DownloadStatus::Failed);
        assert_eq!(reloaded[1].finished_at_ms, Some(999));
        assert!(reloaded[1].error.is_some());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn matches_in_progress_download_by_path_before_url() {
        let records = vec![
            DownloadRecord {
                id: "dl-2".to_string(),
                file_name: "file (1).bin".to_string(),
                file_path: r"C:\data\browser-downloads\file (1).bin".to_string(),
                url: "https://example.com/file.bin".to_string(),
                status: DownloadStatus::InProgress,
                bytes_size: None,
                started_at_ms: 20,
                finished_at_ms: None,
                error: None,
                page_label: "browser-1".to_string(),
            },
            DownloadRecord {
                id: "dl-1".to_string(),
                file_name: "file.bin".to_string(),
                file_path: r"C:\data\browser-downloads\file.bin".to_string(),
                url: "https://example.com/file.bin".to_string(),
                status: DownloadStatus::InProgress,
                bytes_size: None,
                started_at_ms: 10,
                finished_at_ms: None,
                error: None,
                page_label: "browser-1".to_string(),
            },
        ];

        let target_key = normalize_path_key(Path::new(r"C:\data\browser-downloads\file.bin"));
        assert_eq!(
            find_matching_in_progress(
                &records,
                "browser-1",
                Some(&target_key),
                "https://example.com/file.bin"
            ),
            Some(1)
        );
    }
}
