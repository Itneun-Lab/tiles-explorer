pub mod commands {
    use serde::{Deserialize, Serialize};
    use std::path::{Path, PathBuf};
    use std::time::UNIX_EPOCH;

    use media_core::formats::{is_video, is_ogg_video, read_media_header};

    #[derive(Serialize, Deserialize, Clone)]
    #[serde(rename_all = "camelCase")]
    pub struct VideoEntry {
        pub path: String,
        pub name: String,
        pub size: u64,
        pub modified_ms: u64,
        pub ext: String,
    }

    #[tauri::command]
    pub async fn probe_ogg_video(path: String) -> Result<bool, String> {
        tauri::async_runtime::spawn_blocking(move || is_ogg_video(&read_media_header(Path::new(&path))))
            .await.map_err(|e| e.to_string())
    }

    fn file_to_entry(path: &Path) -> Option<VideoEntry> {
        let meta = std::fs::metadata(path).ok()?;
        if !meta.is_file() {
            return None;
        }
        let name = path.file_name()?.to_string_lossy().into_owned();
        let size = meta.len();
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_default();

        Some(VideoEntry { path: path.to_string_lossy().into_owned(), name, size, modified_ms, ext })
    }

    /// Opens `path` with the program Windows has chosen for its type. The player offers this for a video
    /// WebView2 cannot play (AVI, MKV, WMV, FLV, HEVC without the codec, ...).
    #[tauri::command]
    pub async fn open_with_default_app(path: String) -> Result<(), String> {
        // The shell can wait on a cloud drive that has to download the file first.
        tauri::async_runtime::spawn_blocking(move || {
            let path = PathBuf::from(&path);
            if !path.is_absolute() || !path.is_file() {
                return Err(format!("열 수 있는 파일이 아닙니다: {}", path.display()));
            }
            // Only video files: the shell would also run an .exe or a script handed to this command.
            if !is_video(&path) {
                return Err(format!("영상 파일이 아닙니다: {}", path.display()));
            }
            tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| format!("기본 앱으로 열지 못했습니다: {e}"))
        })
        .await
        .map_err(|e| format!("join: {}", e))?
    }

    /// Older versions re-encoded videos WebView2 could not play into `%TEMP%\tiles-explorer-transcode`
    /// and nothing ever cleaned up after them. Files of that kind are removed; nothing else is touched.
    pub fn remove_legacy_transcode_cache() {
        remove_legacy_transcode_files(&std::env::temp_dir().join("tiles-explorer-transcode"));
    }

    fn remove_legacy_transcode_files(dir: &Path) {
        if std::fs::symlink_metadata(dir).map_or(true, |meta| !meta.is_dir() || is_link(&meta)) {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if !legacy_transcode_name(name) {
                continue;
            }
            if std::fs::symlink_metadata(entry.path()).is_ok_and(|meta| meta.is_file() && !is_link(&meta)) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
        // Only an empty folder goes; anything left in it stays.
        let _ = std::fs::remove_dir(dir);
    }

    fn is_link(meta: &std::fs::Metadata) -> bool {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            meta.file_attributes() & 0x400 != 0
        }
        #[cfg(not(windows))]
        {
            meta.file_type().is_symlink()
        }
    }

    /// `<hex>.mp4` (the finished copy) or `<hex>.<process id>.<number>.part.mp4` (one being written).
    fn legacy_transcode_name(name: &str) -> bool {
        let parts: Vec<&str> = name.split('.').collect();
        let hex = |text: &str| (1..=16).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_hexdigit());
        let number = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
        match parts.as_slice() {
            [stem, "mp4"] => hex(stem),
            [stem, pid, seq, "part", "mp4"] => hex(stem) && number(pid) && number(seq),
            _ => false,
        }
    }

    /// `async fn` + `spawn_blocking` — 이 명령은 원래 동기 함수였는데, Tauri v2 에서
    /// 동기 명령은 메인(UI) 스레드에서 그대로 실행된다. 영상이 많은 폴더에서
    /// `read_dir`+`metadata()` 스캔이 메인 스레드를 붙잡아 앱 전체가 멈춘 것처럼
    /// 보이는 버그였다(파일 위 다른 명령들과 동일한 패턴으로 정렬).
    #[tauri::command]
    pub async fn list_videos(dir: String, include_file: Option<String>) -> Result<Vec<VideoEntry>, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let dir_path = Path::new(&dir);
            if !dir_path.is_dir() {
                return Err(format!("Not a directory: {}", dir));
            }
            let mut entries: Vec<VideoEntry> = std::fs::read_dir(dir_path)
                .map_err(|e| e.to_string())?
                .filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| p.is_file() && (is_video(p) || include_file.as_ref().is_some_and(|f| Path::new(f) == p)))
                .filter_map(|p| file_to_entry(&p))
                .collect();
            entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
            Ok(entries)
        })
        .await
        .map_err(|e| format!("join: {}", e))?
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_the_files_the_old_transcoder_wrote_count_as_its_cache() {
            for name in ["9f3a0c1d2b4e5f60.mp4", "1a.mp4", "9f3a0c1d2b4e5f60.1234.7.part.mp4"] {
                assert!(legacy_transcode_name(name), "{name}");
            }
            for name in ["movie.mp4", "notes.txt", "9f3a0c1d2b4e5f60.MP4x", "9f3a0c1d2b4e5f60.mkv", ".mp4", "9f3a0c1d2b4e5f600.mp4", "9f3a.12.part.mp4", "9f3a.x.7.part.mp4", "sub/9f3a.mp4"] {
                assert!(!legacy_transcode_name(name), "{name}");
            }
        }

        fn scratch(name: &str) -> PathBuf {
            let stamp = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!("tiles-video-test-{name}-{}-{stamp}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            dir
        }

        #[test]
        fn cleanup_removes_only_the_old_transcoders_files_and_the_folder_only_when_empty() {
            let dir = scratch("legacy");
            let (copy, part) = (dir.join("9f3a0c1d2b4e5f60.mp4"), dir.join("9f3a0c1d2b4e5f60.4321.7.part.mp4"));
            let (own, folder) = (dir.join("my holiday.mp4"), dir.join("sub"));
            for file in [&copy, &part, &own] {
                std::fs::write(file, b"bytes").unwrap();
            }
            std::fs::create_dir(&folder).unwrap();
            std::fs::write(folder.join("9f3a0c1d2b4e5f60.mp4"), b"inside a folder: not recursed into").unwrap();
            remove_legacy_transcode_files(&dir);
            assert!(!copy.exists() && !part.exists());
            assert!(own.is_file() && folder.join("9f3a0c1d2b4e5f60.mp4").is_file(), "anything else stays");
            assert!(dir.is_dir(), "a folder with other content is kept");
            std::fs::remove_file(&own).unwrap();
            std::fs::remove_dir_all(&folder).unwrap();
            std::fs::write(&copy, b"bytes").unwrap();
            remove_legacy_transcode_files(&dir);
            assert!(!dir.exists(), "emptied by the cleanup: the folder goes too");
            remove_legacy_transcode_files(&dir); // nothing there: no panic
        }

        #[cfg(windows)]
        #[test]
        fn cleanup_does_not_follow_a_junction_to_another_folder() {
            let target = scratch("junction-target");
            let victim = target.join("9f3a0c1d2b4e5f60.mp4");
            std::fs::write(&victim, b"not the old cache").unwrap();
            let link = std::env::temp_dir().join(format!("tiles-video-test-link-{}", std::process::id()));
            let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(&target).output().unwrap();
            assert!(made.status.success(), "mklink /J failed: {}", String::from_utf8_lossy(&made.stdout));
            remove_legacy_transcode_files(&link);
            assert!(victim.is_file(), "the linked folder's files are left alone");
            std::fs::remove_dir(&link).unwrap(); // removes the junction only
            std::fs::remove_dir_all(&target).unwrap();
        }

        #[test]
        fn opening_needs_an_absolute_path_of_an_existing_file() {
            let missing = tauri::async_runtime::block_on(open_with_default_app(r"C:\no\such\folder\clip.mkv".into()));
            assert!(missing.unwrap_err().contains("열 수 있는 파일이 아닙니다"));
            let relative = tauri::async_runtime::block_on(open_with_default_app("clip.mkv".into()));
            assert!(relative.is_err());
            let folder = tauri::async_runtime::block_on(open_with_default_app(std::env::temp_dir().to_string_lossy().into_owned()));
            assert!(folder.is_err(), "a folder is not a video to open");
        }

        #[test]
        fn opening_refuses_files_that_are_not_videos() {
            let dir = std::env::temp_dir().join(format!("video-lib-open-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let program = dir.join("run.exe");
            std::fs::write(&program, b"MZ").unwrap();
            let result = tauri::async_runtime::block_on(open_with_default_app(program.to_string_lossy().into_owned()));
            let _ = std::fs::remove_file(&program);
            let _ = std::fs::remove_dir(&dir);
            assert!(result.unwrap_err().contains("영상 파일이 아닙니다"), "an .exe must never be handed to the shell");
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("thumb", |_ctx, request, responder| {
            media_core::handle_thumb_request(request, responder)
        })
        .register_asynchronous_uri_scheme_protocol("media", |_ctx, request, responder| {
            media_core::handle_media_request(request, responder)
        })
        .setup(|_app| {
            std::thread::spawn(commands::remove_legacy_transcode_cache);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_videos,
            commands::probe_ogg_video,
            commands::open_with_default_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
