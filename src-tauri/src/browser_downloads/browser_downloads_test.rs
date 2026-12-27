use std::collections::HashSet;
use std::path::{Path, PathBuf};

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
