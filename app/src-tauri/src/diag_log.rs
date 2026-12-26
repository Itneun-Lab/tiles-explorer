//! Diagnostic log: a small text file that tells afterwards what went wrong — each start (version,
//! WebView2 runtime), Rust panics, WebView2 process failures, and the errors, warnings and freezes
//! the page reports through `diag_log`. It never holds file contents, terminal text or clipboard
//! data: the page sends only short messages of its own errors (which can name a path).
//!
//! `<local app data>\logs\diagnostic.log`. The main window moves a log over 1MB to `diagnostic.1.log`
//! when it starts; document-viewer processes append to the same file. One line per event.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

const ROTATE_BYTES: u64 = 1024 * 1024;
const MAX_MESSAGE_CHARS: usize = 2000;
/// Page reports per process: enough for a bad session, small enough that a loop cannot fill the disk.
const MAX_PAGE_LINES: usize = 500;

static FILE: OnceLock<PathBuf> = OnceLock::new();
static WRITE: Mutex<()> = Mutex::new(());
static PAGE_LINES: AtomicUsize = AtomicUsize::new(0);

/// Opens the log in `dir`, writes the start line and records panics from here on.
pub fn init(dir: &Path, role: &str, version: &str) {
    let _ = std::fs::create_dir_all(dir);
    let file = dir.join("diagnostic.log");
    if role == "main" {
        rotate(&file, ROTATE_BYTES);
    }
    if FILE.set(file).is_err() {
        return;
    }
    write("info", "app", &format!("start {role} {version}, WebView2 {}", webview2_version()));
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // Not through `write`: a panic while it holds the lock would wait on itself.
        append(&line("error", "panic", &info.to_string()));
        previous(info);
    }));
}

fn rotate(file: &Path, limit: u64) {
    if std::fs::metadata(file).map(|info| info.len() > limit).unwrap_or(false) {
        let _ = std::fs::rename(file, file.with_file_name("diagnostic.1.log"));
    }
}

/// One line: control characters (line breaks included) become spaces, and a long message is cut.
fn clean(message: &str, limit: usize) -> String {
    let mut text: String = message.chars().take(limit).map(|c| if c.is_control() { ' ' } else { c }).collect();
    if message.chars().nth(limit).is_some() {
        text.push('…');
    }
    text
}

fn line(level: &str, source: &str, message: &str) -> String {
    format!("{} {:>6} {:<5} {}: {}\n", timestamp(), std::process::id(), level, clean(source, 60), clean(message, MAX_MESSAGE_CHARS))
}

fn append(text: &str) {
    let Some(file) = FILE.get() else { return };
    if let Ok(mut out) = std::fs::OpenOptions::new().create(true).append(true).open(file) {
        let _ = out.write_all(text.as_bytes());
    }
}

pub fn write(level: &str, source: &str, message: &str) {
    let text = line(level, source, message);
    let _guard = WRITE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    append(&text);
}

/// The page's own errors, warnings and freezes (see app/src/diagnostics.ts).
#[tauri::command]
pub async fn diag_log(level: String, source: String, message: String) {
    let count = PAGE_LINES.fetch_add(1, Ordering::Relaxed);
    if count > MAX_PAGE_LINES {
        return;
    }
    if count == MAX_PAGE_LINES {
        write("warn", "page", "이번 실행의 화면 기록이 상한에 닿아 더는 남기지 않습니다");
        return;
    }
    let level = match level.as_str() { "error" | "warn" => level.as_str(), _ => "info" };
    write(level, &format!("page:{source}"), &message);
}

#[cfg(windows)]
fn timestamp() -> String {
    let now = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03}", now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond, now.wMilliseconds)
}

#[cfg(not(windows))]
fn timestamp() -> String {
    format!("{:?}", std::time::SystemTime::now())
}

#[cfg(windows)]
fn webview2_version() -> String {
    use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
    let mut raw = windows_core::PWSTR::null();
    match unsafe { GetAvailableCoreWebView2BrowserVersionString(windows_core::PCWSTR::null(), &mut raw) } {
        Ok(()) => webview2_com::take_pwstr(raw),
        Err(error) => format!("알 수 없음({error})"),
    }
}

#[cfg(not(windows))]
fn webview2_version() -> String {
    "-".into()
}

/// Records WebView2 process failures: the page's renderer or a frame's (the HTML viewer) exiting,
/// hanging or running out of memory, and the GPU or browser process exiting.
#[cfg(windows)]
pub fn watch_webview(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|platform| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_REASON,
        };
        use webview2_com::{take_pwstr, ProcessFailedEventHandler};
        use windows_core::Interface;
        let register = || -> windows_core::Result<()> {
            let core = platform.controller().CoreWebView2()?;
            let handler = ProcessFailedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let mut text = format!("process failed: {}", failed_kind(kind.0));
                if let Ok(more) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                    let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                    let mut code = 0i32;
                    let mut description = windows_core::PWSTR::null();
                    let _ = more.Reason(&mut reason);
                    let _ = more.ExitCode(&mut code);
                    let _ = more.ProcessDescription(&mut description);
                    text += &format!(", {}, exit code {code:#x}", failed_reason(reason.0));
                    let description = take_pwstr(description);
                    if !description.is_empty() {
                        text += &format!(", {description}");
                    }
                }
                write("error", "webview2", &text);
                Ok(())
            }));
            let mut token = 0i64;
            core.add_ProcessFailed(&handler, &mut token)
        };
        if let Err(error) = register() {
            write("warn", "webview2", &format!("프로세스 실패 감시를 걸지 못함: {error}"));
        }
    })
}

#[cfg(windows)]
fn failed_kind(kind: i32) -> String {
    match kind {
        0 => "browser process exited".into(),
        1 => "render process exited".into(),
        2 => "render process unresponsive".into(),
        3 => "frame render process exited".into(),
        4 => "utility process exited".into(),
        5 => "sandbox helper process exited".into(),
        6 => "GPU process exited".into(),
        other => format!("kind {other}"),
    }
}

#[cfg(windows)]
fn failed_reason(reason: i32) -> String {
    match reason {
        0 => "unexpected".into(),
        1 => "unresponsive".into(),
        2 => "terminated".into(),
        3 => "crashed".into(),
        4 => "launch failed".into(),
        5 => "out of memory".into(),
        6 => "profile deleted".into(),
        other => format!("reason {other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_stays_on_one_line_and_is_cut_when_long() {
        assert_eq!(clean("a\r\nb\tc", 10), "a  b c");
        assert_eq!(clean("한글로 된 아주 긴 메시지", 5), "한글로 된…");
        assert_eq!(clean("짧음", 5), "짧음");
        let text = line("error", "page:window", "TypeError: x\n    at f");
        assert!(text.ends_with("error page:window: TypeError: x     at f\n"), "{text}");
        assert_eq!(text.matches('\n').count(), 1);
    }

    #[test]
    fn a_large_log_is_moved_aside_at_start_and_a_small_one_is_kept() {
        let dir = std::env::temp_dir().join(format!("diag-log-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("diagnostic.log");
        std::fs::write(&file, "x".repeat(20)).unwrap();
        rotate(&file, 100);
        assert!(file.exists());
        rotate(&file, 10);
        assert!(!file.exists());
        assert_eq!(std::fs::read_to_string(dir.join("diagnostic.1.log")).unwrap().len(), 20);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
