pub mod commands {
    use serde::{Deserialize, Serialize};
    use std::path::Path;
    use std::time::UNIX_EPOCH;
    use walkdir::WalkDir;

    use media_core::formats::is_image;

    #[derive(Serialize, Deserialize, Clone)]
    #[serde(rename_all = "camelCase")]
    pub struct ImageEntry {
        pub path: String,
        pub name: String,
        pub size: u64,
        pub modified_ms: u64,
        pub width: Option<u32>,
        pub height: Option<u32>,
        pub is_gif: bool,
    }

    fn file_to_entry(path: &Path) -> Option<ImageEntry> {
        let meta = std::fs::metadata(path).ok()?;
        if !meta.is_file() { return None; }
        let name = path.file_name()?.to_string_lossy().into_owned();
        let size = meta.len();
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let ext = path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_default();
        let is_gif = ext == "gif";

        Some(ImageEntry {
            path: path.to_string_lossy().into_owned(),
            name,
            size,
            modified_ms,
            width: None,
            height: None,
            is_gif,
        })
    }

    /// List all images in a directory (non-recursive).
    ///
    /// `async fn` + `spawn_blocking` — 이 명령은 원래 동기(non-async) 함수였는데,
    /// Tauri v2 에서 동기 명령은 메인(UI) 스레드에서 그대로 실행된다. 사진이 많은
    /// 폴더(수천 장)에서 `read_dir`+`metadata()` 스캔이 메인 스레드를 붙잡아 앱
    /// 전체가 멈춘 것처럼 보이는 버그였다 — file-explorer-lib 의 `list_directory`
    /// 와 동일한 패턴으로 블로킹 스레드풀로 옮긴다.
    #[tauri::command]
    pub async fn list_images(dir: String) -> Result<Vec<ImageEntry>, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let dir_path = Path::new(&dir);
            if !dir_path.is_dir() {
                return Err(format!("Not a directory: {}", dir));
            }

            let mut entries: Vec<ImageEntry> = std::fs::read_dir(dir_path)
                .map_err(|e| e.to_string())?
                .filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| p.is_file() && is_image(p))
                .filter_map(|p| file_to_entry(&p))
                .collect();

            entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
            Ok(entries)
        })
        .await
        .map_err(|e| format!("join: {}", e))?
    }

    /// Given a file path, list all sibling images in the same directory.
    #[tauri::command]
    pub async fn list_images_from_file(file_path: String) -> Result<Vec<ImageEntry>, String> {
        let p = Path::new(&file_path);
        let dir = p.parent().ok_or("No parent directory")?;
        list_images(dir.to_string_lossy().into_owned()).await
    }

    /// Recursively list images (for deep folder scans).
    #[tauri::command]
    pub async fn list_images_recursive(dir: String, max: usize) -> Result<Vec<ImageEntry>, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let mut entries: Vec<ImageEntry> = WalkDir::new(&dir)
                .max_depth(6)
                .into_iter()
                .filter_map(|e| e.ok())
                .map(|e| e.into_path())
                .filter(|p| p.is_file() && is_image(p))
                .filter_map(|p| file_to_entry(&p))
                .take(max)
                .collect();

            entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
            Ok(entries)
        })
        .await
        .map_err(|e| format!("join: {}", e))?
    }
}

pub use media_core::handle_thumb_request;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    media_core::prune_thumb_cache(14);
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("thumb", |_ctx, request, responder| {
            handle_thumb_request(request, responder)
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_images,
            commands::list_images_from_file,
            commands::list_images_recursive,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
