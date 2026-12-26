mod safe_save;
pub mod commands {
    use std::fs;

    /// 파일 전체를 문자열로 읽는다. 텍스트/마크다운/JSON/Diff 뷰어가 모두 이
    /// 명령을 쓴다(호스트 앱 포함).
    ///
    /// `async fn` + `spawn_blocking` — Tauri v2 에서 동기 명령은 메인(UI)
    /// 스레드에서 실행된다. 로컬 파일은 순간이지만 클라우드 가상 드라이브
    /// (구글 드라이브 G:\ 등)의 콜드 파일은 읽기가 hydration(네트워크 다운로드)
    /// 으로 수 초씩 블로킹돼 파일 하나 여는 데 앱 전체가 멈춘다. 큰 파일
    /// (뷰어 상한 5MB)도 마찬가지.
    #[tauri::command]
    pub async fn read_file(path: String) -> Result<String, String> {
        tauri::async_runtime::spawn_blocking(move || {
            fs::read_to_string(&path).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("작업 스레드 오류: {}", e))?
    }

    /// 파일 저장. 읽기와 같은 이유로 블로킹 스레드풀에서 수행한다 —
    /// 클라우드 드라이브 저장은 업로드까지 동반해 더 오래 걸릴 수 있다.
    #[tauri::command]
    pub async fn write_file(path: String, content: String, expected_content: Option<String>) -> Result<(), String> {
        tauri::async_runtime::spawn_blocking(move || {
            super::safe_save::save(std::path::Path::new(&path), content.as_bytes(), expected_content.as_deref()).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("작업 스레드 오류: {}", e))?
    }

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct TextFileResult {
        pub content: String,
        /// max_bytes 에서 잘렸는지 — 뷰어가 "일부만 표시" 안내를 띄우는 데 쓴다.
        pub truncated: bool,
        /// 실제로 사용한 디코딩("utf-8" | "euc-kr" | "utf-8(대체문자)").
        pub encoding: String,
    }

    /// **읽기 전용 뷰어용** 텍스트 읽기 — 바이트 상한과 인코딩 폴백이 있다.
    ///
    /// `read_file` 과 분리한 이유: read_file 은 마크다운 에디터의 저장 경로에도
    /// 쓰이므로 거기서 내용을 자르면 저장 시 파일이 잘려 저장된다. 상한은
    /// 읽기 전용 표시에만 적용해야 안전하다.
    ///
    /// 두 가지를 해결한다:
    ///  1) 상한을 **읽는 단계**에서 적용 — 기존 뷰어는 파일 전체를 읽어 IPC 로
    ///     넘긴 뒤 JS 에서 잘랐다. 2GB 로그를 열면 메모리가 그만큼 튀고,
    ///     클라우드 드라이브에서는 전체를 내려받았다.
    ///  2) UTF-8 이 아니면 CP949(EUC-KR)로 재시도 — `read_to_string` 은 비-UTF-8
    ///     에서 하드 에러라, 레거시 한글 .txt/.log/.csv 가 "valid UTF-8 아님"
    ///     으로 아예 열리지 않았다.
    #[tauri::command]
    pub async fn read_text_file(path: String, max_bytes: usize) -> Result<TextFileResult, String> {
        use std::io::Read;
        tauri::async_runtime::spawn_blocking(move || {
            let file = fs::File::open(&path).map_err(|e| e.to_string())?;
            // 상한 + 1 바이트까지 읽어 "잘렸는지"를 판별한다.
            let mut buf = Vec::new();
            let mut handle = file.take(max_bytes as u64 + 1);
            handle.read_to_end(&mut buf).map_err(|e| e.to_string())?;

            let truncated = buf.len() > max_bytes;
            if truncated {
                buf.truncate(max_bytes);
            }

            // UTF-8 우선. 잘린 경우 끝의 불완전한 멀티바이트 시퀀스는 정상이므로
            // 유효한 접두부까지만 사용한다.
            let (content, encoding) = match std::str::from_utf8(&buf) {
                Ok(s) => (s.to_owned(), "utf-8".to_string()),
                Err(e) if truncated && e.error_len().is_none() => {
                    // 끝이 잘려서 생긴 불완전 시퀀스 — 유효 부분까지만.
                    let valid = e.valid_up_to();
                    (
                        String::from_utf8_lossy(&buf[..valid]).into_owned(),
                        "utf-8".to_string(),
                    )
                }
                Err(_) => {
                    // 진짜 UTF-8 이 아님 → CP949(EUC-KR) 로 재시도.
                    let (decoded, _, had_errors) = encoding_rs::EUC_KR.decode(&buf);
                    if had_errors {
                        (
                            String::from_utf8_lossy(&buf).into_owned(),
                            "utf-8(대체문자)".to_string(),
                        )
                    } else {
                        (decoded.into_owned(), "euc-kr".to_string())
                    }
                }
            };

            Ok(TextFileResult { content, truncated, encoding })
        })
        .await
        .map_err(|e| format!("작업 스레드 오류: {}", e))?
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            commands::read_file,
            commands::write_file,
            commands::read_text_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
