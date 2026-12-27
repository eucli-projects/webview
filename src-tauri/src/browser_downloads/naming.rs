//! 纯函数：下载路径、文件名清洗、进度速率采样与新窗口协议路由。

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::browser_stack::now_ms;
use crate::util::is_http_url;

use super::{
    DownloadRecord, DownloadStatus, LiveDownloadProgress, DEFAULT_DOWNLOADS_DIR_NAME,
    DOWNLOAD_RECORDS_FILE_NAME,
};

const MAX_STORED_URL_LEN: usize = 2048;
const MAX_DATA_URL_SUMMARY_LEN: usize = 120;
const FALLBACK_FILENAME: &str = "download";
const SPEED_SAMPLE_MIN_MS: u64 = 250;
const PROGRESS_EMIT_MIN_MS: u64 = 150;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NewWindowAction {
    HttpNavigate,
    BlobNavigate,
    DataDownload,
    BlankPopupHelper,
    Ignore,
    ExternalOpen,
}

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
