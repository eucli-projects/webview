use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::Manager;

const CONFIG_FILE: &str = "webview-settings.json";
const WRITE_TEST_FILE: &str = ".webview-write-test";

fn settings_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DataDirStatus {
    pub(crate) data_dir: String,
    pub(crate) default_data_dir: String,
    pub(crate) configured_data_dir: Option<String>,
    pub(crate) writable: bool,
    pub(crate) error: Option<String>,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReferenceSettings {
    pub(crate) data_dir: Option<String>,
    /// 用户切换数据目录后，记录本次会话浏览器数据所在位置；下次启动完成搬迁后清除。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) pending_browser_data_dir: Option<String>,
}

pub(crate) fn default_data_dir() -> Result<PathBuf, String> {
    crate::app_layout::default_data_dir()
}

pub(crate) fn resolve_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(overridden) = crate::launch_config::current().data_dir_override() {
        return Ok(overridden.join("data"));
    }
    if let Some(configured) = load_settings(app)?
        .data_dir
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
    {
        return Ok(configured);
    }
    default_data_dir()
}

pub(crate) fn data_dir_status(
    app: &tauri::AppHandle,
    runtime_error: Option<String>,
) -> Result<DataDirStatus, String> {
    if let Some(overridden) = crate::launch_config::current().data_dir_override() {
        let data_dir = overridden.join("data");
        let writable_result = ensure_writable_dir(&data_dir);
        let writable_error = writable_result.as_ref().err().cloned();
        let display = data_dir.display().to_string();
        return Ok(DataDirStatus {
            data_dir: display.clone(),
            default_data_dir: display.clone(),
            configured_data_dir: Some(display),
            writable: writable_result.is_ok() && runtime_error.is_none(),
            error: runtime_error.or(writable_error),
        });
    }
    let settings = load_settings(app)?;
    let configured = settings
        .data_dir
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty());
    let default_data_dir = default_data_dir()?;
    let data_dir = configured
        .clone()
        .unwrap_or_else(|| default_data_dir.clone());
    let writable_result = ensure_writable_dir(&data_dir);
    let writable_error = writable_result.as_ref().err().cloned();
    Ok(DataDirStatus {
        data_dir: data_dir.display().to_string(),
        default_data_dir: default_data_dir.display().to_string(),
        configured_data_dir: configured.map(|path| path.display().to_string()),
        writable: writable_result.is_ok() && runtime_error.is_none(),
        error: runtime_error.or(writable_error),
    })
}

pub(crate) fn save_data_dir(
    app: &tauri::AppHandle,
    data_dir: &Path,
    pending_browser_data_dir: Option<&Path>,
) -> Result<(), String> {
    ensure_writable_dir(data_dir)?;
    let config_path = settings_path(app)?;
    save_reference_settings_at(&config_path, data_dir, pending_browser_data_dir)
}

pub(crate) fn pending_browser_data_dir(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    if crate::launch_config::current().data_dir_override().is_some() {
        return Ok(None);
    }
    Ok(load_settings(app)?
        .pending_browser_data_dir
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty()))
}

pub(crate) fn clear_pending_browser_data_dir(app: &tauri::AppHandle) -> Result<(), String> {
    if crate::launch_config::current().data_dir_override().is_some() {
        return Ok(());
    }
    let config_path = settings_path(app)?;
    clear_pending_browser_data_dir_at(&config_path)
}

pub(crate) fn ensure_writable_dir(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path)
        .map_err(|e| format!("数据目录不可创建: {} ({e})", path.display()))?;
    let test_path = path.join(WRITE_TEST_FILE);
    std::fs::write(&test_path, b"ok")
        .map_err(|e| format!("数据目录不可写: {} ({e})", path.display()))?;
    let _ = std::fs::remove_file(test_path);
    Ok(())
}

pub(crate) fn load_reference_settings_at(path: &Path) -> Result<ReferenceSettings, String> {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    load_reference_settings_unlocked(path)
}

pub(crate) fn save_reference_settings_at(
    path: &Path,
    data_dir: &Path,
    pending_browser_data_dir: Option<&Path>,
) -> Result<(), String> {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    let settings = ReferenceSettings {
        data_dir: Some(data_dir.display().to_string()),
        pending_browser_data_dir: pending_browser_data_dir
            .map(|p| p.display().to_string()),
    };
    write_reference_settings_unlocked(path, &settings)
}

pub(crate) fn clear_pending_browser_data_dir_at(path: &Path) -> Result<(), String> {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut settings = load_reference_settings_unlocked(path)?;
    if settings.pending_browser_data_dir.is_none() {
        return Ok(());
    }
    settings.pending_browser_data_dir = None;
    write_reference_settings_unlocked(path, &settings)
}

fn load_reference_settings_unlocked(path: &Path) -> Result<ReferenceSettings, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(ReferenceSettings::default()),
        Err(error) => return Err(format!("读取数据目录配置失败: {error}")),
    };
    serde_json::from_str(&text).map_err(|e| format!("解析数据目录配置失败: {e}"))
}

fn write_reference_settings_unlocked(
    config_path: &Path,
    settings: &ReferenceSettings,
) -> Result<(), String> {
    let payload =
        serde_json::to_string_pretty(settings).map_err(|e| format!("序列化配置失败: {e}"))?;
    crate::util::write_file_atomic(config_path, format!("{payload}\n").as_bytes())
        .map_err(|e| format!("保存数据目录配置失败: {e}"))
}

fn load_settings(app: &tauri::AppHandle) -> Result<ReferenceSettings, String> {
    let path = settings_path(app)?;
    load_reference_settings_at(&path)
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join(CONFIG_FILE))
        .map_err(|e| format!("读取 App 配置目录失败: {e}"))
}
