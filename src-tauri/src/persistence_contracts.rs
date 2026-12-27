//! 持久化防丢失与静态源码治理契约测试。
//!
//! 锁定两类防线：
//! 1. 静态源码守卫：禁止生产代码在受控原子写工具与可写探针之外裸调 `fs::write`，
//!    禁止绕过 `app_config` 直接访问 `app.json`，禁止 `resolve_data_dir(...).unwrap_or_default()`。
//! 2. 动态持久化回归：共享配置并发写不丢键、损坏文件拒绝覆写、原子写无残留、
//!    视频倍速与快捷键重启往返、页面刷新配置同步脚本、图钉置顶与单机主窗边界持久化、
//!    数据目录指向配置原子往返。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;

use serde_json::json;
use tauri::{PhysicalPosition, PhysicalSize};

use crate::app_config::{
    self, BROWSER_DOWNLOADS_SETTINGS_KEY, BROWSER_WINDOW_BOUNDS_KEY, BROWSER_WINDOW_PINNED_KEY,
    MAIN_WINDOW_BOUNDS_KEY, WEBVIEW_SETTINGS_KEY,
};
use crate::browser_stack;
use crate::data_dir;
use crate::fw_window;
use crate::webview_settings::{
    self, WebviewSettings, WebviewVideoSettings, WebviewVideoSpeedPreset,
};

static TEMP_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

fn fresh_temp_dir(tag: &str) -> PathBuf {
    let seq = TEMP_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "fw-webview-persist-{tag}-{}-{seq}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).expect("read src dir") {
        let entry = entry.expect("dir entry");
        let path = entry.path();
        if path.is_dir() {
            collect_rs_files(&path, out);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

fn relative_src_path(src_dir: &Path, file: &Path) -> String {
    file.strip_prefix(src_dir)
        .unwrap_or(file)
        .to_string_lossy()
        .replace('\\', "/")
}

fn production_rust_part(text: &str) -> &str {
    text.split("#[cfg(test)]").next().unwrap_or(text)
}

fn strip_line_comment(line: &str) -> &str {
    line.split("//").next().unwrap_or("")
}

fn is_test_only_rust_file(rel: &str) -> bool {
    rel == "persistence_contracts.rs"
        || rel == "collections/business_tests.rs"
        || rel.starts_with("collections/business_tests/")
        || rel.ends_with("_test.rs")
        || rel.ends_with("_tests.rs")
}

fn scan_raw_fs_write_violations(rel: &str, text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for (index, line) in production_rust_part(text).lines().enumerate() {
        let code = strip_line_comment(line);
        if !code.contains("fs::write(") {
            continue;
        }
        let allowed_atomic_impl = rel == "util.rs";
        let allowed_write_probe = rel == "data_dir.rs" && code.contains("&test_path");
        if !allowed_atomic_impl && !allowed_write_probe {
            out.push(format!("{rel}:{}: {}", index + 1, line.trim()));
        }
    }
    out
}

fn scan_direct_app_json_violations(rel: &str, text: &str) -> Vec<String> {
    if rel == "app_config.rs" {
        return Vec::new();
    }
    let mut out = Vec::new();
    for (index, line) in production_rust_part(text).lines().enumerate() {
        if strip_line_comment(line).contains("\"app.json\"") {
            out.push(format!("{rel}:{}: {}", index + 1, line.trim()));
        }
    }
    out
}

fn scan_resolve_data_dir_fallback_violations(rel: &str, text: &str) -> Vec<String> {
    let prod = production_rust_part(text);
    let lines: Vec<&str> = prod.lines().collect();
    let mut out = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if !strip_line_comment(line).contains("resolve_data_dir") {
            continue;
        }
        let window = lines[i..(i + 3).min(lines.len())]
            .iter()
            .map(|l| strip_line_comment(l))
            .collect::<Vec<_>>()
            .join(" ");
        if window.contains(".unwrap_or_default()") {
            out.push(format!("{rel}:{}: {}", i + 1, line.trim()));
        }
    }
    out
}

// ── 静态源码治理规则 ─────────────────────────────────────────────────────────

#[test]
fn production_rust_sources_forbid_raw_fs_write_outside_atomic_helper() {
    let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    collect_rs_files(&src_dir, &mut files);
    files.sort();

    let mut violations = Vec::new();
    for file in files {
        let rel = relative_src_path(&src_dir, &file);
        if is_test_only_rust_file(&rel) {
            continue;
        }
        let text = fs::read_to_string(&file).expect("read rust source");
        violations.extend(scan_raw_fs_write_violations(&rel, &text));
    }

    assert!(
        violations.is_empty(),
        "禁止在生产代码中直接调用非原子 fs::write 覆写文件，请统一使用 util::write_file_atomic：\n{}",
        violations.join("\n")
    );
}

#[test]
fn production_rust_sources_forbid_direct_app_json_access_outside_app_config() {
    let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    collect_rs_files(&src_dir, &mut files);
    files.sort();

    let mut violations = Vec::new();
    for file in files {
        let rel = relative_src_path(&src_dir, &file);
        if is_test_only_rust_file(&rel) {
            continue;
        }
        let text = fs::read_to_string(&file).expect("read rust source");
        violations.extend(scan_direct_app_json_violations(&rel, &text));
    }

    assert!(
        violations.is_empty(),
        "禁止绕过 app_config 直接读写 app.json：\n{}",
        violations.join("\n")
    );
}

#[test]
fn production_rust_sources_forbid_resolve_data_dir_unwrap_or_default() {
    let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    collect_rs_files(&src_dir, &mut files);
    files.sort();

    let mut violations = Vec::new();
    for file in files {
        let rel = relative_src_path(&src_dir, &file);
        if is_test_only_rust_file(&rel) {
            continue;
        }
        let text = fs::read_to_string(&file).expect("read rust source");
        violations.extend(scan_resolve_data_dir_fallback_violations(&rel, &text));
    }

    assert!(
        violations.is_empty(),
        "禁止对 resolve_data_dir 使用 unwrap_or_default() 静默退回当前工作目录：\n{}",
        violations.join("\n")
    );
}

#[test]
fn rust_static_scanners_catch_synthetic_violations() {
    let sample = r#"
fn bad() {
    // std::fs::write("ignored", b"ok");
    std::fs::write("settings.json", b"{}").unwrap();
    let p = resolve_data_dir(app)
        .unwrap_or_default()
        .join("app.json");
}
#[cfg(test)]
mod tests {
    fn ok() {
        std::fs::write("fixture.json", b"{}").unwrap();
    }
}
"#;
    assert_eq!(scan_raw_fs_write_violations("foo.rs", sample).len(), 1);
    assert_eq!(scan_direct_app_json_violations("foo.rs", sample).len(), 1);
    assert_eq!(
        scan_resolve_data_dir_fallback_violations("foo.rs", sample).len(),
        1
    );
}

// ── 共享配置 app.json 原子性与并发安全 ──────────────────────────────────────

#[test]
fn app_config_round_trip_preserves_all_registered_keys() {
    let dir = fresh_temp_dir("app-config-keys");
    let path = app_config::app_config_path_for(&dir);

    app_config::update_config_map_at(&path, |map| {
        map.insert(
            WEBVIEW_SETTINGS_KEY.to_string(),
            json!({ "video": { "defaultRate": 1.5 } }),
        );
        Ok(())
    })
    .expect("write webview");

    app_config::update_config_map_at(&path, |map| {
        map.insert(
            BROWSER_WINDOW_BOUNDS_KEY.to_string(),
            json!({ "x": 100, "y": 120, "width": 1020, "height": 680 }),
        );
        Ok(())
    })
    .expect("write browser bounds");

    app_config::update_config_map_at(&path, |map| {
        map.insert(
            BROWSER_DOWNLOADS_SETTINGS_KEY.to_string(),
            json!({ "downloadDir": "D:/Downloads" }),
        );
        Ok(())
    })
    .expect("write downloads");

    app_config::update_config_map_at(&path, |map| {
        map.insert(BROWSER_WINDOW_PINNED_KEY.to_string(), json!(true));
        Ok(())
    })
    .expect("write pinned");

    app_config::update_config_map_at(&path, |map| {
        map.insert(
            MAIN_WINDOW_BOUNDS_KEY.to_string(),
            json!({ "x": 200, "y": 150, "width": 980, "height": 640 }),
        );
        Ok(())
    })
    .expect("write main bounds");

    let map = app_config::read_config_map_at(&path).expect("read config");
    assert!(map.contains_key(WEBVIEW_SETTINGS_KEY));
    assert!(map.contains_key(BROWSER_WINDOW_BOUNDS_KEY));
    assert!(map.contains_key(BROWSER_DOWNLOADS_SETTINGS_KEY));
    assert_eq!(map.get(BROWSER_WINDOW_PINNED_KEY), Some(&json!(true)));
    assert!(map.contains_key(MAIN_WINDOW_BOUNDS_KEY));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn app_config_concurrent_writes_never_wipe_video_speed_or_other_keys() {
    let dir = fresh_temp_dir("app-config-concurrent");
    let path = Arc::new(app_config::app_config_path_for(&dir));

    let initial_video = WebviewSettings {
        video: WebviewVideoSettings {
            default_rate: 1.25,
            max_rate: 8.0,
            presets: vec![
                WebviewVideoSpeedPreset {
                    label: "二倍速".to_string(),
                    rate: 2.0,
                    shortcut: Some("KeyQ".to_string()),
                },
                WebviewVideoSpeedPreset {
                    label: "三倍速".to_string(),
                    rate: 3.0,
                    shortcut: Some("control+KeyE".to_string()),
                },
            ],
        },
    };
    webview_settings::save_to_data_dir(&dir, initial_video).expect("seed video speed");
    app_config::update_config_map_at(&path, |map| {
        map.insert(
            BROWSER_DOWNLOADS_SETTINGS_KEY.to_string(),
            json!({ "downloadDir": "E:/CustomDownloads" }),
        );
        Ok(())
    })
    .expect("seed downloads");

    let mut handles = Vec::new();
    for worker in 0..6u32 {
        let path_cloned = Arc::clone(&path);
        handles.push(thread::spawn(move || {
            for step in 0..30u32 {
                let key = match worker % 3 {
                    0 => BROWSER_WINDOW_BOUNDS_KEY,
                    1 => MAIN_WINDOW_BOUNDS_KEY,
                    _ => BROWSER_WINDOW_PINNED_KEY,
                };
                let value = if key == BROWSER_WINDOW_PINNED_KEY {
                    json!(step % 2 == 0)
                } else {
                    json!({
                        "x": 100 + (worker * 10 + step) as i32,
                        "y": 120 + step as i32,
                        "width": 1020 + step,
                        "height": 640 + step,
                    })
                };
                app_config::update_config_map_at(&path_cloned, |map| {
                    map.insert(key.to_string(), value);
                    Ok(())
                })
                .expect("concurrent update should never fail");
            }
        }));
    }

    for handle in handles {
        handle.join().expect("worker joined");
    }

    let reloaded_video = webview_settings::load_from_data_dir(&dir);
    assert_eq!(reloaded_video.video.default_rate, 1.25);
    assert_eq!(reloaded_video.video.max_rate, 8.0);
    assert_eq!(reloaded_video.video.presets.len(), 2);
    assert_eq!(
        reloaded_video.video.presets[0].shortcut.as_deref(),
        Some("KeyQ")
    );
    assert_eq!(
        reloaded_video.video.presets[1].shortcut.as_deref(),
        Some("control+KeyE")
    );

    let map = app_config::read_config_map_at(&path).expect("final map parseable");
    assert_eq!(
        map.get(BROWSER_DOWNLOADS_SETTINGS_KEY),
        Some(&json!({ "downloadDir": "E:/CustomDownloads" }))
    );
    assert!(map.contains_key(BROWSER_WINDOW_BOUNDS_KEY));
    assert!(map.contains_key(MAIN_WINDOW_BOUNDS_KEY));
    assert!(map.contains_key(BROWSER_WINDOW_PINNED_KEY));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn app_config_refuses_to_overwrite_corrupt_or_non_object_file() {
    let dir = fresh_temp_dir("app-config-corrupt");
    let path = app_config::app_config_path_for(&dir);

    let corrupt = "{ \"webview\": { broken json";
    fs::write(&path, corrupt).expect("seed corrupt json");

    let err = app_config::update_config_map_at(&path, |map| {
        map.insert(BROWSER_WINDOW_BOUNDS_KEY.to_string(), json!({ "x": 1 }));
        Ok(())
    });
    assert!(err.is_err(), "损坏配置必须报错拒绝覆盖");
    assert_eq!(
        fs::read_to_string(&path).expect("read intact"),
        corrupt,
        "拒绝覆盖后必须保留原始损坏文件内容"
    );

    let non_object = "[1, 2, 3]";
    fs::write(&path, non_object).expect("seed non-object json");
    let err2 = app_config::update_config_map_at(&path, |map| {
        map.insert(BROWSER_WINDOW_PINNED_KEY.to_string(), json!(true));
        Ok(())
    });
    assert!(err2.is_err(), "非对象 JSON 根同样必须报错拒绝覆盖");
    assert_eq!(fs::read_to_string(&path).expect("read intact"), non_object);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn app_config_atomic_write_leaves_no_temp_files() {
    let dir = fresh_temp_dir("app-config-no-tmp");
    let path = app_config::app_config_path_for(&dir);

    app_config::update_config_map_at(&path, |map| {
        map.insert(BROWSER_WINDOW_PINNED_KEY.to_string(), json!(true));
        Ok(())
    })
    .expect("atomic write");

    let names: Vec<String> = fs::read_dir(&dir)
        .expect("read dir")
        .map(|entry| entry.expect("entry").file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(names, vec!["app.json".to_string()]);

    let _ = fs::remove_dir_all(&dir);
}

// ── 视频倍速与快捷键持久化及刷新同步 ────────────────────────────────────────

#[test]
fn webview_settings_round_trip_survives_restart_with_shortcuts() {
    let dir = fresh_temp_dir("video-roundtrip");
    let input = WebviewSettings {
        video: WebviewVideoSettings {
            default_rate: 1.5,
            max_rate: 6.0,
            presets: vec![
                WebviewVideoSpeedPreset {
                    label: " ".to_string(),
                    rate: 2.0,
                    shortcut: Some(" KeyQ ".to_string()),
                },
                WebviewVideoSpeedPreset {
                    label: "极速".to_string(),
                    rate: 4.0,
                    shortcut: Some("control + shift + KeyD".to_string()),
                },
            ],
        },
    };

    let saved = webview_settings::save_to_data_dir(&dir, input).expect("save video settings");
    assert_eq!(saved.video.presets[0].label, "2x");
    assert_eq!(saved.video.presets[0].shortcut.as_deref(), Some("KeyQ"));
    assert_eq!(
        saved.video.presets[1].shortcut.as_deref(),
        Some("control+shift+KeyD")
    );

    // 模拟冷重启：直接重新从磁盘目录读取。
    let reloaded = webview_settings::load_from_data_dir(&dir);
    assert_eq!(reloaded.video.default_rate, 1.5);
    assert_eq!(reloaded.video.max_rate, 6.0);
    assert_eq!(reloaded.video.presets.len(), 2);
    assert_eq!(reloaded.video.presets[0].label, "2x");
    assert_eq!(reloaded.video.presets[0].rate, 2.0);
    assert_eq!(reloaded.video.presets[0].shortcut.as_deref(), Some("KeyQ"));
    assert_eq!(reloaded.video.presets[1].label, "极速");
    assert_eq!(reloaded.video.presets[1].rate, 4.0);
    assert_eq!(
        reloaded.video.presets[1].shortcut.as_deref(),
        Some("control+shift+KeyD")
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn webview_settings_duplicate_or_invalid_shortcut_rejects_without_clobbering_disk() {
    let dir = fresh_temp_dir("video-invalid-preserve");
    let valid = WebviewSettings {
        video: WebviewVideoSettings {
            default_rate: 1.0,
            max_rate: 16.0,
            presets: vec![WebviewVideoSpeedPreset {
                label: "二倍".to_string(),
                rate: 2.0,
                shortcut: Some("KeyQ".to_string()),
            }],
        },
    };
    webview_settings::save_to_data_dir(&dir, valid).expect("seed valid");

    let duplicate = WebviewSettings {
        video: WebviewVideoSettings {
            default_rate: 1.0,
            max_rate: 16.0,
            presets: vec![
                WebviewVideoSpeedPreset {
                    label: "A".to_string(),
                    rate: 2.0,
                    shortcut: Some("KeyQ".to_string()),
                },
                WebviewVideoSpeedPreset {
                    label: "B".to_string(),
                    rate: 3.0,
                    shortcut: Some("KeyQ".to_string()),
                },
            ],
        },
    };
    assert!(webview_settings::save_to_data_dir(&dir, duplicate).is_err());

    let invalid = WebviewSettings {
        video: WebviewVideoSettings {
            default_rate: 1.0,
            max_rate: 16.0,
            presets: vec![WebviewVideoSpeedPreset {
                label: "坏键".to_string(),
                rate: 2.0,
                shortcut: Some("control+".to_string()),
            }],
        },
    };
    assert!(webview_settings::save_to_data_dir(&dir, invalid).is_err());

    let reloaded = webview_settings::load_from_data_dir(&dir);
    assert_eq!(reloaded.video.presets.len(), 1);
    assert_eq!(reloaded.video.presets[0].shortcut.as_deref(), Some("KeyQ"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn webview_settings_sync_script_updates_config_and_clamps_rate_on_reload() {
    let video = WebviewVideoSettings {
        default_rate: 1.25,
        max_rate: 4.0,
        presets: vec![WebviewVideoSpeedPreset {
            label: "三倍".to_string(),
            rate: 3.0,
            shortcut: Some("KeyE".to_string()),
        }],
    };
    let script = webview_settings::browser_video_sync_config_script(&video, Some(2.5))
        .expect("build sync script");

    assert!(script.contains("__fastwindowVideoSpeedConfig"));
    assert!(script.contains("KeyE"));
    assert!(script.contains("2.5"));
    assert!(script.contains("__fastwindowVideoSpeedApplyRate"));
}

// ── 浏览栈图钉置顶、浏览窗边界、单机主窗边界与数据目录配置 ──────────────────

#[test]
fn browser_stack_pinned_persists_across_restart_and_coexists_with_video_speed() {
    let dir = fresh_temp_dir("pinned-roundtrip");
    let video = WebviewSettings {
        video: WebviewVideoSettings {
            default_rate: 1.5,
            max_rate: 8.0,
            presets: vec![WebviewVideoSpeedPreset {
                label: "快进".to_string(),
                rate: 2.5,
                shortcut: Some("KeyW".to_string()),
            }],
        },
    };
    webview_settings::save_to_data_dir(&dir, video).expect("save video");

    assert!(!browser_stack::load_browser_window_pinned_from_data_dir(&dir));
    browser_stack::save_browser_window_pinned_to_data_dir(&dir, true).expect("save pinned true");
    assert!(browser_stack::load_browser_window_pinned_from_data_dir(&dir));

    browser_stack::save_browser_window_pinned_to_data_dir(&dir, false).expect("save pinned false");
    assert!(!browser_stack::load_browser_window_pinned_from_data_dir(&dir));

    // 图钉切换后，原有视频倍速快捷键完好无损。
    let reloaded_video = webview_settings::load_from_data_dir(&dir);
    assert_eq!(reloaded_video.video.presets.len(), 1);
    assert_eq!(reloaded_video.video.presets[0].shortcut.as_deref(), Some("KeyW"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn browser_stack_bounds_persists_and_rejects_hidden_or_tiny_bounds() {
    let dir = fresh_temp_dir("browser-bounds");
    let pos = PhysicalPosition::new(160, 90);
    let size = PhysicalSize::new(1180, 720);

    browser_stack::save_browser_window_bounds_to_data_dir(&dir, pos, size)
        .expect("save browser bounds");
    assert_eq!(
        browser_stack::load_browser_window_bounds_from_data_dir(&dir),
        Some((pos, size))
    );

    // 隐藏态坐标 (-10000, -10000) 或过小尺寸不应被当作有效边界恢复。
    let path = app_config::app_config_path_for(&dir);
    app_config::update_config_map_at(&path, |map| {
        map.insert(
            BROWSER_WINDOW_BOUNDS_KEY.to_string(),
            json!({ "x": -10000, "y": -10000, "width": 1020, "height": 640 }),
        );
        Ok(())
    })
    .expect("write hidden bounds");
    assert_eq!(
        browser_stack::load_browser_window_bounds_from_data_dir(&dir),
        None
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn main_window_bounds_persists_across_restart_and_clamps_to_work_area() {
    let dir = fresh_temp_dir("main-bounds");
    let pos = PhysicalPosition::new(240, 140);
    let size = PhysicalSize::new(1100, 760);

    fw_window::save_main_window_bounds_to_data_dir(&dir, pos, size).expect("save main bounds");
    assert_eq!(
        fw_window::load_main_window_bounds_from_data_dir(&dir),
        Some((pos, size))
    );

    // 掉屏坐标（例如外接副屏拔掉后）必须自动拉回主屏工作区。
    let monitors = vec![(PhysicalPosition::new(0, 0), PhysicalSize::new(1920, 1080))];
    let (clamped_pos, clamped_size) = fw_window::clamp_main_window_bounds_to_work_area(
        PhysicalPosition::new(3200, 120),
        PhysicalSize::new(1100, 760),
        &monitors,
    );
    assert!(clamped_pos.x >= 0 && clamped_pos.x + clamped_size.width as i32 <= 1920);
    assert!(clamped_pos.y >= 0 && clamped_pos.y + clamped_size.height as i32 <= 1080);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn data_dir_reference_settings_round_trips_atomically_and_clears_pending() {
    let dir = fresh_temp_dir("data-dir-settings");
    let config_path = dir.join("webview-settings.json");

    data_dir::save_reference_settings_at(
        &config_path,
        Path::new("E:/MyWebviewData"),
        Some(Path::new("E:/OldWebviewData")),
    )
    .expect("save data dir settings");

    let loaded = data_dir::load_reference_settings_at(&config_path).expect("load settings");
    assert_eq!(loaded.data_dir.as_deref(), Some("E:/MyWebviewData"));
    assert_eq!(
        loaded.pending_browser_data_dir.as_deref(),
        Some("E:/OldWebviewData")
    );

    data_dir::clear_pending_browser_data_dir_at(&config_path).expect("clear pending");
    let after_clear =
        data_dir::load_reference_settings_at(&config_path).expect("load after clear");
    assert_eq!(after_clear.data_dir.as_deref(), Some("E:/MyWebviewData"));
    assert_eq!(after_clear.pending_browser_data_dir, None);

    // 原子写后目录内不应残留临时文件。
    let names: Vec<String> = fs::read_dir(&dir)
        .expect("read dir")
        .map(|entry| entry.expect("entry").file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(names, vec!["webview-settings.json".to_string()]);

    let _ = fs::remove_dir_all(&dir);
}
