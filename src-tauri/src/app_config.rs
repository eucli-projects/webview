use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde_json::{Map, Value};

const APP_CONFIG_FILE: &str = "app.json";

/// webview 倍速设置键（app.json）
pub(crate) const WEBVIEW_SETTINGS_KEY: &str = "webview";
/// 浏览栈窗口边界键（app.json）
pub(crate) const BROWSER_WINDOW_BOUNDS_KEY: &str = "browserWindowBounds";
/// 浏览栈图钉置顶偏好键（app.json）
pub(crate) const BROWSER_WINDOW_PINNED_KEY: &str = "browserWindowPinned";
/// 浏览器下载设置键（app.json）
pub(crate) const BROWSER_DOWNLOADS_SETTINGS_KEY: &str = "browserDownloads";
/// 单机模式主窗口边界键（app.json）
pub(crate) const MAIN_WINDOW_BOUNDS_KEY: &str = "mainWindowBounds";

fn config_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub(crate) fn app_config_path_for(data_dir: &Path) -> PathBuf {
    data_dir.join(APP_CONFIG_FILE)
}

pub(crate) fn app_config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_config_path_for(&crate::data_dir::resolve_data_dir(app)?))
}

fn read_config_map_unlocked(path: &Path) -> Result<Map<String, Value>, String> {
    let content = match std::fs::read_to_string(path) {
        Ok(content) => content,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Map::new()),
        Err(error) => return Err(format!("读取应用配置失败 {}: {error}", path.display())),
    };
    let parsed: Value = serde_json::from_str(&content)
        .map_err(|error| format!("解析应用配置失败 {}: {error}", path.display()))?;
    match parsed {
        Value::Object(map) => Ok(map),
        _ => Err(format!("应用配置根节点必须是对象: {}", path.display())),
    }
}

/// 严格读取指定路径的配置对象：文件不存在返回空 map；读取或解析失败返回错误。
pub(crate) fn read_config_map_at(path: &Path) -> Result<Map<String, Value>, String> {
    let _guard = config_lock().lock().unwrap_or_else(|e| e.into_inner());
    read_config_map_unlocked(path)
}

/// 读取配置 map；不存在或损坏时返回空 map（只读降级，不覆盖损坏原文件）。
pub(crate) fn read_app_config_map(app: &tauri::AppHandle) -> Map<String, Value> {
    let path = match app_config_path(app) {
        Ok(path) => path,
        Err(error) => {
            eprintln!("[webview][app-config] 解析配置路径失败: {error}");
            return Map::new();
        }
    };
    match read_config_map_at(&path) {
        Ok(map) => map,
        Err(error) => {
            eprintln!("[webview][app-config] {error}");
            Map::new()
        }
    }
}

/// 串行读取-修改-原子写回指定路径的配置 map；现有文件损坏或非对象时拒绝覆盖。
pub(crate) fn update_config_map_at<T>(
    path: &Path,
    update: impl FnOnce(&mut Map<String, Value>) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = config_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut map = read_config_map_unlocked(path)?;
    let result = update(&mut map)?;
    let payload = serde_json::to_string_pretty(&Value::Object(map))
        .map_err(|e| format!("序列化应用配置失败: {e}"))?;
    crate::util::write_file_atomic(path, format!("{payload}\n").as_bytes())?;
    Ok(result)
}

/// 串行读取-修改-原子写回应用配置 map。
pub(crate) fn update_app_config_map<T>(
    app: &tauri::AppHandle,
    update: impl FnOnce(&mut Map<String, Value>) -> Result<T, String>,
) -> Result<T, String> {
    let path = app_config_path(app)?;
    update_config_map_at(&path, update)
}
