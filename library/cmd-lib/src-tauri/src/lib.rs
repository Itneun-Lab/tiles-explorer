use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};
mod cli_launch;
mod job;
mod launch;

/// Length of the part of `bytes` that ends on a whole UTF-8 character. A read from the PTY can stop
/// in the middle of a character (Korean takes three bytes); decoding that cut showed U+FFFD (�) in
/// the middle of Korean output. The cut-off bytes are kept for the next read. Bytes that can never
/// complete a character are not held back, so broken input still comes out (as �) instead of stalling.
fn complete_utf8_len(bytes: &[u8]) -> usize {
    let n = bytes.len();
    for back in 1..=n.min(3) {
        let byte = bytes[n - back];
        if byte & 0xC0 == 0x80 { continue; } // continuation byte: look further back
        let needs = match byte { 0xC2..=0xDF => 2, 0xE0..=0xEF => 3, 0xF0..=0xF4 => 4, _ => 1 };
        return if needs > back { n - back } else { n };
    }
    n
}

/// A variable of the environment the terminal's programs get. portable-pty builds each PTY environment
/// from the registry (machine PATH, then the user's), so a CLI installed while the app runs is found in
/// a new tab; the availability check uses the same values instead of the app's own copy from when it
/// started.
fn terminal_env(name: &str) -> Option<std::ffi::OsString> {
    CommandBuilder::new("cmd.exe").get_env(name).map(|value| value.to_owned())
}

#[cfg(test)]
fn terminal_path() -> Option<std::ffi::OsString> {
    terminal_env("PATH")
}

// ─── PTY state ─────────────────────────────────────────────────────────────

/// Most input bytes one tab may have waiting. A program that does not read its input (a big paste
/// into a busy program, pasted again and again) would otherwise grow the queue without end.
pub(crate) const INPUT_BACKLOG_LIMIT: usize = 16 * 1024 * 1024;
/// Start of `pty_write`'s error when the backlog is full; the terminal shows a notice for it.
pub const INPUT_BACKLOG_ERROR: &str = "input-backlog";

/// Keystrokes and pastes, in order, for one tab's input thread. Writing to the pipe can block for
/// as long as the program does not read its input; with a queue that wait never holds the tab
/// map, another tab or an async worker.
pub(crate) struct InputQueue {
    tx: std::sync::mpsc::Sender<Vec<u8>>,
    /// Bytes sent to the thread and not yet written (or given up).
    waiting: Arc<std::sync::atomic::AtomicUsize>,
}

impl InputQueue {
    /// Starts the input thread. Dropping the queue ends the thread once the pipe has taken - or
    /// refused, after the console closed - what was already queued.
    pub(crate) fn start(id: &str, mut writer: Box<dyn Write + Send>) -> std::io::Result<(Self, std::thread::JoinHandle<()>)> {
        use std::sync::atomic::Ordering;
        let (tx, queue) = std::sync::mpsc::channel::<Vec<u8>>();
        let waiting = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let left = waiting.clone();
        let thread = std::thread::Builder::new()
            .name(format!("pty-input-{id}"))
            .spawn(move || {
                for chunk in queue {
                    let written = writer.write_all(&chunk).and_then(|()| writer.flush()).is_ok();
                    left.fetch_sub(chunk.len(), Ordering::SeqCst);
                    if !written { break; }
                }
            })?;
        Ok((Self { tx, waiting }, thread))
    }

    /// Queues one write whole, or refuses it whole when the backlog would pass the limit: dropping
    /// part of a paste could run a cut-off command. One write larger than the limit still goes
    /// when nothing is waiting.
    pub(crate) fn push(&self, bytes: Vec<u8>) -> Result<(), String> {
        use std::sync::atomic::Ordering;
        let waiting = self.waiting.load(Ordering::SeqCst);
        if waiting > 0 && waiting + bytes.len() > INPUT_BACKLOG_LIMIT {
            return Err(format!("{INPUT_BACKLOG_ERROR}: {waiting} bytes are still waiting"));
        }
        let len = bytes.len();
        self.waiting.fetch_add(len, Ordering::SeqCst);
        self.tx.send(bytes).map_err(|_| {
            self.waiting.fetch_sub(len, Ordering::SeqCst);
            "터미널 입력이 닫혔습니다".to_string()
        })
    }

    #[cfg(test)]
    fn waiting(&self) -> usize {
        self.waiting.load(std::sync::atomic::Ordering::SeqCst)
    }
}

pub struct PtyHandle {
    /// This tab's input (see InputQueue). Dropped after the Drop below ends the shell, and before
    /// the master: closing the console then breaks a write stuck on a program that does not read.
    pub(crate) input: InputQueue,
    pub(crate) master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    /// Killer handle obtained from `child.clone_killer()` right after spawn.
    /// Letting the master+writer drop normally usually closes the PTY and
    /// causes cmd.exe to exit, but a misbehaved child (or one that ignores
    /// disconnect) could orphan otherwise. We explicitly kill on Drop as
    /// belt-and-suspenders. Mutex<Option<...>> so Drop can `take()` it.
    pub(crate) killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    /// Everything the tab's shell started (job.rs). None when the job could not be made.
    #[cfg(windows)]
    pub(crate) job: Option<job::ProcessJob>,
}

impl Drop for PtyHandle {
    fn drop(&mut self) {
        // Explicit kill before the master/writer cascade. ChildKiller::kill
        // is idempotent on already-exited processes — the Result is ignored
        // either way. If the child already exited cleanly (e.g., user typed
        // `exit`), this is a no-op.
        let killer = match self.killer.lock() { Ok(mut killer) => killer.take(), Err(poisoned) => poisoned.into_inner().take() };
        if let Some(mut k) = killer {
            let _ = k.kill();
        }
        // Then the console programs the shell left behind (a hidden dev server, a background shell).
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.end_console_members();
        }
    }
}

pub type PtyMap = Arc<Mutex<HashMap<String, PtyHandle>>>;

/// Create a fresh PtyMap. Use from a consumer's `tauri::Builder.manage(...)`.
pub fn new_pty_state() -> PtyMap {
    Arc::new(Mutex::new(HashMap::new()))
}

/// How long the app's exit waits for the tabs to end before it goes on without them.
const EXIT_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// Ends every tab: each shell and the console programs it started (PtyHandle's Drop; ai-explorer-web
/// `ec3bd8b`). What a tab starts belongs to the tab and ends with it, also when the whole app ends -
/// closing the window, the tray's 종료, `app.exit`. Without this the exit left a hidden dev server or a
/// background shell running. Tabs end side by side. Nothing here may hold the exit longer than `wait` in
/// all: the tab map is only tried (a command holding it would otherwise block the exit for good), and a
/// tab that does not finish in time (closing a console can block) is left behind. Returns how many tabs
/// were taken from the map.
pub fn end_all_terminals(map: &PtyMap, wait: std::time::Duration) -> usize {
    let deadline = std::time::Instant::now() + wait;
    let handles: Vec<PtyHandle> = loop {
        match map.try_lock() {
            Ok(mut map) => break map.drain().map(|(_, handle)| handle).collect(),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => break poisoned.into_inner().drain().map(|(_, handle)| handle).collect(),
            Err(std::sync::TryLockError::WouldBlock) => {
                if std::time::Instant::now() >= deadline {
                    eprintln!("[cmd-lib] 탭 목록이 {}초 안에 풀리지 않아 탭 정리를 건너뜁니다", wait.as_secs_f32());
                    return 0;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
    };
    let count = handles.len();
    let (done, finished) = std::sync::mpsc::channel();
    for handle in handles {
        let done = done.clone();
        // A failed spawn drops the closure, and the handle with it, on this thread: ended all the same.
        let _ = std::thread::Builder::new().name("pty-shutdown".into()).spawn(move || {
            drop(handle);
            let _ = done.send(());
        });
    }
    drop(done);
    for _ in 0..count {
        if finished.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())).is_err() { break; }
    }
    count
}

/// For the app's `RunEvent::Exit`: ends every tab of `app` (see [`end_all_terminals`]).
pub fn shutdown_terminals<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(map) = app.try_state::<PtyMap>() {
        end_all_terminals(&map, EXIT_WAIT);
    }
}

// ─── Commands ──────────────────────────────────────────────────────────────

pub mod commands {
    use super::*;

#[tauri::command]
pub async fn pty_create(
    app: AppHandle,
    id: String,
    initial_path: Option<String>,
    cols: u16,
    rows: u16,
    // 실행할 셸/인자. 없으면 기존처럼 인자 없는 cmd.exe. 프런트(resolveShell)가
    // cmd/powershell/AI CLI 별 셸+인자를 계산해 넘긴다.
    shell: Option<String>,
    args: Option<Vec<String>>,
) -> Result<(), String> {
    // Reject if a PTY with this id already exists — prevents orphaning during
    // React Strict Mode double-mount or rapid recreate races.
    {
        let state = app.state::<PtyMap>();
        if state.lock().unwrap().contains_key(&id) {
            return Ok(());
        }
    }

    // The shell from System32, TERM/COLORTERM, and the CLI's full path (cli_launch.rs). Walks PATH
    // (a network share in it can be slow), so off the async threads.
    let cwd = launch::directory(initial_path.as_deref())?;
    launch::check_shell_directory(&cli_launch::trusted_shell(shell.as_deref().unwrap_or("cmd.exe")), &cwd)?;
    let (cmd, shell_bin) = tauri::async_runtime::spawn_blocking(move || cli_launch::tab_command(shell.as_deref(), args, cwd, None))
        .await
        .map_err(|e| format!("터미널 시작 준비 오류: {e}"))?;
    // The same id may have been created while the command was being prepared (double mount).
    if app.state::<PtyMap>().lock().unwrap().contains_key(&id) {
        return Ok(());
    }

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    // Spawn command on slave side; slave can be dropped after spawn.
    // We DO keep a `ChildKiller` clone so the handle can guarantee process
    // termination in its Drop impl — `_child` itself drops here but the
    // killer is independent and stays alive in PtyHandle.
    let child = pair
        .slave
        .spawn_command(cmd)
        // Prefix the error so the frontend can recognize spawn failures
        // (vs. e.g. write/resize errors) and show a tailored message.
        .map_err(|e| format!("spawn {} failed: {}", shell_bin, e))?;
    let killer = child.clone_killer();
    // Join the shell to the tab's job right away, so the programs it starts are in it too.
    #[cfg(windows)]
    let job = child.as_raw_handle().and_then(|process| job::ProcessJob::for_process(windows::Win32::Foundation::HANDLE(process as _)));
    drop(child); // only `killer` needs to outlive this scope

    // Acquire reader and writer from master before storing
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| e.to_string())?;

    let writer = pair
        .master
        .take_writer()
        .map_err(|e| e.to_string())?;

    // One input thread per tab writes queued input in arrival order (InputQueue).
    let (input, _input_thread) = InputQueue::start(&id, writer).map_err(|e| e.to_string())?;
    let master: Arc<Mutex<Box<dyn MasterPty + Send>>> =
        Arc::new(Mutex::new(pair.master));

    // Spawn reader thread → emit pty-data-{id} and pty-exit-{id}
    {
        let app = app.clone();
        let id_clone = id.clone();
        std::thread::spawn(move || {
            let mut reader: Box<dyn Read + Send> = reader;
            let mut buf = [0u8; 4096];
            // Bytes of a character the last read cut in two (see complete_utf8_len).
            let mut pending: Vec<u8> = Vec::new();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        pending.extend_from_slice(&buf[..n]);
                        let whole = complete_utf8_len(&pending);
                        if whole == 0 { continue; }
                        let s = String::from_utf8_lossy(&pending[..whole]).into_owned();
                        pending.drain(..whole);
                        let _ = app.emit(&format!("pty-data-{}", id_clone), s);
                    }
                }
            }
            if !pending.is_empty() {
                let _ = app.emit(&format!("pty-data-{}", id_clone), String::from_utf8_lossy(&pending).into_owned());
            }
            let _ = app.emit(&format!("pty-exit-{}", id_clone), 0u32);
        });
    }

    let state = app.state::<PtyMap>();
    state
        .lock()
        .unwrap()
        .insert(id, PtyHandle {
            input, master, killer: Mutex::new(Some(killer)),
            #[cfg(windows)]
            job,
        });

    Ok(())
}

#[tauri::command]
pub async fn pty_write(app: AppHandle, id: String, data: String) -> Result<(), String> {
    // Queued, never written here: a program that is not reading its input (a big paste into it)
    // used to block this call while holding the tab map, so typing in every other tab waited.
    let state = app.state::<PtyMap>();
    let map = state.lock().unwrap();
    if let Some(h) = map.get(&id) {
        h.input.push(data.into_bytes())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn pty_resize(
    app: AppHandle,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let state = app.state::<PtyMap>();
    // Only the tab's master is taken under the map lock. Resizing can block (the console is busy), and
    // the app's exit needs the map to end the tabs: it must not wait for a resize.
    let master = match state.lock() { Ok(map) => map.get(&id).map(|h| h.master.clone()), Err(poisoned) => poisoned.into_inner().get(&id).map(|h| h.master.clone()) };
    if let Some(master) = master {
        let master = master.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn pty_kill(app: AppHandle, id: String) -> Result<(), String> {
    let state = app.state::<PtyMap>();
    // Take the tab out first and end it after the map is unlocked: ending its programs reads their
    // program files, and other terminals must not wait for that.
    let handle = match state.lock() { Ok(mut map) => map.remove(&id), Err(poisoned) => poisoned.into_inner().remove(&id) };
    if let Some(handle) = handle {
        let _ = tauri::async_runtime::spawn_blocking(move || drop(handle)).await;
    }
    Ok(())
}

// ─── Windows elevation ─────────────────────────────────────────────────────

#[cfg(windows)]
fn is_elevated() -> bool {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elev = TOKEN_ELEVATION::default();
        let mut ret_len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elev as *mut _ as _),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        );
        let _ = windows::Win32::Foundation::CloseHandle(token);
        ok.is_ok() && elev.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
fn is_elevated() -> bool {
    false
}

#[tauri::command]
pub fn check_elevation() -> bool {
    is_elevated()
}

/// Open an elevated cmd.exe in a new popup window via ShellExecuteW("runas").
#[tauri::command]
pub async fn open_admin_terminal(initial_path: Option<String>, shell_kind: Option<String>) -> Result<(), String> {
    #[cfg(windows)]
    {
        return tauri::async_runtime::spawn_blocking(move || crate::launch::open_admin(initial_path.as_deref(),shell_kind.as_deref().unwrap_or("cmd")))
            .await.map_err(|error| format!("관리자 터미널 작업 오류: {error}"))?;
    }
    #[cfg(not(windows))]
    {
        let _ = (initial_path,shell_kind);
        Err("Windows only".into())
    }
}

/// AI CLI 설치 여부 감지 — 탭이 시작할 때와 같은 PATH 조회(cli_launch::locate)로 판단한다:
/// 터미널이 받는 PATH(레지스트리에서 새로 읽은 값, terminal_env)를 현재 폴더 없이
/// 훑으므로, 설치 프로그램이 PATH 에 새 폴더를 추가해도 앱을 다시 켜지 않고 인식되고,
/// "설치됨"이 탭이 실제로 실행할 파일과 어긋나지 않는다(where.exe 는 자기 현재 폴더를
/// 먼저 본다). 미설치 시 cmd 에러 문자열 대신 UI 가 "(설치 필요)" 표시와 설치 안내를
/// 띄우기 위한 것(ai-explorer toolAvailability 이식).
/// 값: true 설치됨, false 없음, null 알 수 없음(PATH 의 응답 없는 네트워크 경로 등으로
/// 3초 안에 판단하지 못함 — 프런트는 "없음"으로 막지도, 오래 캐시하지도 않는다).
/// 프론트가 5분 캐시를 관리하므로 여기는 매 호출 실제 조회.
#[tauri::command]
pub async fn check_cli_installed(
    names: Vec<String>,
) -> Result<std::collections::HashMap<String, Option<bool>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(cli_launch::installed(&names, terminal_env("PATH"), terminal_env("PATHEXT"), cli_launch::LOOKUP_TIMEOUT))
    })
    .await
    .map_err(|e| format!("join: {}", e))?
}

} // end pub mod commands

#[cfg(test)]
mod output_tests {
    use super::{complete_utf8_len, terminal_path};

    /// Splits `text` into reads of `size` bytes and decodes them the way the PTY reader does.
    fn decode_in_reads(text: &[u8], size: usize) -> String {
        let (mut pending, mut out) = (Vec::new(), String::new());
        for read in text.chunks(size) {
            pending.extend_from_slice(read);
            let whole = complete_utf8_len(&pending);
            out.push_str(&String::from_utf8_lossy(&pending[..whole]));
            pending.drain(..whole);
        }
        out.push_str(&String::from_utf8_lossy(&pending));
        out
    }

    #[test]
    fn a_character_cut_between_two_reads_comes_out_whole() {
        let text = "가나다 abc 한글 출력 😀 끝".as_bytes();
        for size in 1..=7 { assert_eq!(decode_in_reads(text, size), "가나다 abc 한글 출력 😀 끝", "reads of {size} bytes"); }
    }

    #[test]
    fn only_an_unfinished_character_at_the_end_is_held_back() {
        let han = "한".as_bytes(); // ED 95 9C
        assert_eq!(complete_utf8_len(b"abc"), 3);
        assert_eq!(complete_utf8_len(&han[..1]), 0);
        assert_eq!(complete_utf8_len(&han[..2]), 0);
        assert_eq!(complete_utf8_len(han), 3);
        assert_eq!(complete_utf8_len(&[b'a', han[0], han[1]]), 1);
        assert_eq!(complete_utf8_len("😀".as_bytes().get(..3).unwrap()), 0);
    }

    #[test]
    fn broken_bytes_are_not_held_back() {
        // A stray continuation byte or a byte that never starts a character comes out as � at once.
        assert_eq!(complete_utf8_len(&[b'a', 0x80]), 2);
        assert_eq!(complete_utf8_len(&[b'a', 0xFF]), 2);
        assert_eq!(complete_utf8_len(&[0x80, 0x80, 0x80]), 3);
        assert_eq!(decode_in_reads(&[b'a', 0xFF, b'b'], 1), "a\u{FFFD}b");
    }

    /// Changes this process's PATH, so it runs alone: the check must not use the app's own PATH.
    #[test]
    #[cfg(windows)]
    #[ignore = "changes the process PATH; run alone with --ignored"]
    fn the_availability_check_does_not_use_the_app_s_own_path() {
        let own = std::env::var_os("PATH");
        std::env::set_var("PATH", r"C:\only-in-the-app-path");
        let path = terminal_path().map(|p| p.to_string_lossy().to_lowercase());
        if let Some(own) = own { std::env::set_var("PATH", own); }
        let path = path.expect("PATH");
        assert!(!path.contains("only-in-the-app-path"), "{path}");
        assert!(path.contains(r"\windows\system32"), "{path}");
    }

    #[test]
    #[cfg(windows)]
    #[ignore = "benchmark; run with --ignored --nocapture"]
    fn terminal_path_and_install_check_timing() {
        let started = std::time::Instant::now();
        for _ in 0..20 { terminal_path(); }
        println!("terminal_path: {:?} each", started.elapsed() / 20);
        let started = std::time::Instant::now();
        let found = tauri::async_runtime::block_on(super::commands::check_cli_installed(vec!["claude".into(), "codex".into(), "agy".into(), "npm".into()])).unwrap();
        println!("check_cli_installed(4 names): {:?} {found:?}", started.elapsed());
    }

    #[test]
    #[cfg(windows)]
    fn the_availability_check_sees_the_terminal_path() {
        let path = terminal_path().expect("PATH").to_string_lossy().to_lowercase();
        assert!(path.contains(r"\windows\system32"), "{path}");
    }
}

#[cfg(test)]
mod input_queue_tests {
    use super::{InputQueue, INPUT_BACKLOG_ERROR, INPUT_BACKLOG_LIMIT};
    use std::io::Write;
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::{Duration, Instant};

    /// A pipe whose reader is not reading until `open` is called; then it takes everything.
    #[derive(Clone, Default)]
    struct Gate(Arc<(Mutex<(bool, usize)>, Condvar)>);
    impl Gate {
        fn open(&self) { self.0 .0.lock().unwrap().0 = true; self.0 .1.notify_all(); }
        fn written(&self) -> usize { self.0 .0.lock().unwrap().1 }
    }
    impl Write for Gate {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            let (lock, wake) = &*self.0;
            let mut state = wake.wait_while(lock.lock().unwrap(), |state| !state.0).unwrap();
            state.1 += buf.len();
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
    }

    fn until(what: &str, done: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(5);
        while !done() { assert!(Instant::now() < end, "timed out: {what}"); std::thread::sleep(Duration::from_millis(5)); }
    }

    #[test]
    fn a_full_backlog_refuses_whole_writes_and_takes_them_again_once_drained() {
        let gate = Gate::default();
        let (queue, thread) = InputQueue::start("t", Box::new(gate.clone())).unwrap();
        let mb = 1024 * 1024;
        queue.push(vec![b'a'; 10 * mb]).unwrap();
        assert_eq!(queue.waiting(), 10 * mb, "the stuck write still counts");

        let refused = queue.push(vec![b'b'; 7 * mb]).unwrap_err();
        assert!(refused.starts_with(INPUT_BACKLOG_ERROR), "{refused}");
        assert_eq!(queue.waiting(), 10 * mb, "nothing of the refused write was queued");
        queue.push(vec![b'c'; 1024]).unwrap();
        assert_eq!(queue.waiting(), 10 * mb + 1024, "a write that still fits is taken");

        gate.open();
        until("queue drained", || queue.waiting() == 0);
        assert_eq!(gate.written(), 10 * mb + 1024, "every taken byte was written, the refused ones never");
        queue.push(vec![b'd'; 7 * mb]).unwrap();
        until("second write", || queue.waiting() == 0);

        drop(queue);
        until("input thread ended", || thread.is_finished());
    }

    #[test]
    fn one_write_over_the_limit_still_goes_when_nothing_waits() {
        let gate = Gate::default();
        gate.open();
        let (queue, thread) = InputQueue::start("t", Box::new(gate.clone())).unwrap();
        queue.push(vec![b'x'; INPUT_BACKLOG_LIMIT + 1]).unwrap();
        until("written", || gate.written() == INPUT_BACKLOG_LIMIT + 1);
        drop(queue);
        until("input thread ended", || thread.is_finished());
    }
}

#[cfg(test)]
mod conpty_tests {
    use portable_pty::{native_pty_system, CommandBuilder, PtySize};
    use std::io::{Read, Write};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    /// Key encodings sent by the terminal's ProxyInput (win32Input.ts). ConPTY must turn each into a
    /// key event, so a byte reader receives exactly the byte, never the escape text.
    const WIN32_CTRL_J: &str = "\x1b[74;36;10;1;8;1_\x1b[74;36;10;0;8;1_";
    const WIN32_ESCAPE: &str = "\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_";
    const WIN32_SHIFT_ENTER: &str = "\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_";

    /// Runs node in raw mode (how claude reads the keyboard) in a PTY opened like `pty_create`, sends
    /// `input`, and returns the bytes node received as hex groups `<..>`.
    fn node_receives(input: &str) -> String {
        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 100, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut cmd = CommandBuilder::new("node.exe");
        cmd.args(["-e", "process.stdin.setRawMode(true);process.stdout.write('READY\\n');process.stdin.on('data',d=>{process.stdout.write('<'+d.toString('hex')+'>');if(d.includes(0x71))process.exit(0)})"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) { if n == 0 || tx.send(buf[..n].to_vec()).is_err() { break; } }
        });
        let mut out = Vec::new();
        let wait_for = |out: &mut Vec<u8>, needle: &str, rx: &mpsc::Receiver<Vec<u8>>| {
            let until = Instant::now() + Duration::from_secs(15);
            while !String::from_utf8_lossy(out).contains(needle) && Instant::now() < until {
                if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(100)) { out.extend(chunk); }
            }
        };
        wait_for(&mut out, "READY", &rx);
        out.clear();
        writer.write_all(input.as_bytes()).unwrap();
        writer.flush().unwrap();
        std::thread::sleep(Duration::from_millis(500));
        writer.write_all(b"q").unwrap();
        writer.flush().unwrap();
        wait_for(&mut out, "<71>", &rx);
        let _ = child.kill();
        let text = String::from_utf8_lossy(&out).into_owned();
        let groups: Vec<&str> = text.match_indices('<').filter_map(|(i, _)| text[i + 1..].split_once('>').map(|(hex, _)| hex)).collect();
        groups.join(" ")
    }

    /// Runs PowerShell reading console key records (as codex does) and returns `Key,Modifiers,Char`
    /// for each key it gets from `input`.
    fn key_records(input: &str) -> String {
        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 120, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut cmd = CommandBuilder::new("powershell.exe");
        cmd.args(["-NoProfile", "-Command", "[Console]::Out.Write('READY'); while($true){$k=[Console]::ReadKey($true); [Console]::Out.Write('<'+$k.Key+','+$k.Modifiers+','+[int]$k.KeyChar+'>'); if($k.KeyChar -eq 'q'){break}}"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) { if n == 0 || tx.send(buf[..n].to_vec()).is_err() { break; } }
        });
        let mut out = Vec::new();
        let wait_for = |out: &mut Vec<u8>, needle: &str| {
            let until = Instant::now() + Duration::from_secs(20);
            while !String::from_utf8_lossy(out).contains(needle) && Instant::now() < until {
                if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(100)) { out.extend(chunk); }
            }
        };
        wait_for(&mut out, "READY");
        out.clear();
        writer.write_all(input.as_bytes()).unwrap();
        writer.flush().unwrap();
        std::thread::sleep(Duration::from_millis(800));
        writer.write_all(b"q").unwrap();
        writer.flush().unwrap();
        wait_for(&mut out, ",113>");
        let _ = child.kill();
        let text = String::from_utf8_lossy(&out).into_owned();
        let records: Vec<&str> = text.match_indices('<').filter_map(|(i, _)| text[i + 1..].split_once('>').map(|(r, _)| r)).filter(|r| r.matches(',').count() == 2).collect();
        records.join(" ")
    }

    #[test]
    #[ignore = "needs a real ConPTY and PowerShell; run with --ignored --nocapture"]
    fn a_key_event_reader_sees_ctrl_j_and_escape_only_when_sent_as_key_events() {
        for (name, input) in [("raw LF", "\n"), ("win32 Ctrl+J", WIN32_CTRL_J), ("raw ESC", "\x1b"), ("win32 Escape", WIN32_ESCAPE), ("raw CR", "\r"), ("win32 Shift+Enter", WIN32_SHIFT_ENTER)] {
            println!("{name:18} -> {}", key_records(input));
        }
        assert!(key_records(WIN32_CTRL_J).starts_with("J,Control,10"));
        assert!(key_records(WIN32_ESCAPE).starts_with("Escape,0,27"));
        assert!(key_records(WIN32_SHIFT_ENTER).starts_with("Enter,Shift,13"));
    }

    #[test]
    #[ignore = "needs node.exe on PATH and a real ConPTY; run with --ignored"]
    fn win32_key_events_reach_a_raw_mode_reader_as_plain_bytes() {
        let ctrl_j = node_receives(WIN32_CTRL_J);
        let escape = node_receives(WIN32_ESCAPE);
        let shift_enter = node_receives(WIN32_SHIFT_ENTER);
        let raw_lf = node_receives("\n");
        let raw_esc = node_receives("\x1b");
        println!("ctrl_j={ctrl_j:?} escape={escape:?} shift_enter={shift_enter:?} raw_lf={raw_lf:?} raw_esc={raw_esc:?}");
        assert_eq!(ctrl_j, "0a 71");
        assert_eq!(escape, "1b 71");
        assert_eq!(shift_enter, "0d 71");
    }

    /// Closing a tab while its input thread is stuck writing to a program that does not read its
    /// input (ping) must still end that thread: ending the program and closing the console, as
    /// PtyHandle's drop does, breaks the pipe under the stuck write.
    #[test]
    #[ignore = "needs a real ConPTY; run with --ignored --nocapture"]
    fn closing_a_tab_ends_an_input_thread_stuck_on_a_program_that_does_not_read() {
        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 100, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut cmd = CommandBuilder::new("ping.exe");
        cmd.args(["-n", "120", "127.0.0.1"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        std::thread::spawn(move || { let mut buf = [0u8; 4096]; while matches!(reader.read(&mut buf), Ok(n) if n > 0) {} });
        let (queue, thread) = super::InputQueue::start("stuck", pair.master.take_writer().unwrap()).unwrap();
        for _ in 0..32 { queue.push(vec![b'a'; 256 * 1024]).unwrap(); }
        std::thread::sleep(Duration::from_secs(2));
        let waiting = queue.waiting();
        println!("still waiting after 2 s: {waiting} bytes");
        assert!(waiting > 0, "ping does not read its input, so the write should be stuck");

        let closed = Instant::now();
        let _ = child.kill();
        drop(queue);
        drop(pair.master);
        while !thread.is_finished() && closed.elapsed() < Duration::from_secs(10) { std::thread::sleep(Duration::from_millis(20)); }
        println!("input thread ended {:?} after closing", closed.elapsed());
        assert!(thread.is_finished(), "the input thread is still stuck after closing the tab");
    }
}

#[cfg(test)]
mod shutdown_tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn ending_no_terminals_is_instant_and_leaves_the_map_usable() {
        let map = new_pty_state();
        let started = Instant::now();
        assert_eq!(end_all_terminals(&map, Duration::from_secs(5)), 0);
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(map.lock().unwrap().is_empty());
    }

    #[test]
    fn a_map_that_stays_locked_does_not_hold_the_exit() {
        // A command stuck while holding the tab map must not make the exit wait for it.
        let map = new_pty_state();
        let held = map.clone();
        let (locked_tx, locked) = std::sync::mpsc::channel::<()>();
        let (release, released) = std::sync::mpsc::channel::<()>();
        let holder = std::thread::spawn(move || {
            let _guard = held.lock().unwrap();
            locked_tx.send(()).unwrap();
            let _ = released.recv();
        });
        locked.recv().unwrap();
        let started = Instant::now();
        assert_eq!(end_all_terminals(&map, Duration::from_millis(300)), 0);
        let took = started.elapsed();
        assert!(took >= Duration::from_millis(250) && took < Duration::from_secs(3), "tried for the limit, then gave up: {took:?}");
        release.send(()).unwrap();
        holder.join().unwrap();
        assert_eq!(end_all_terminals(&map, Duration::from_millis(300)), 0, "free again: an empty map");
    }

    /// The app's exit: every tab's shell ends, and so does a console program it started hidden (the
    /// way a dev server outlives its shell), as when one tab is closed. Starts a hidden ping.
    #[test]
    #[cfg(windows)]
    #[ignore = "needs a real ConPTY and starts a hidden ping for a few seconds; run with --ignored --nocapture"]
    fn ending_all_terminals_ends_each_shell_and_the_hidden_programs_it_started() {
        use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
        use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 100, pixel_width: 0, pixel_height: 0 }).unwrap();
        // The shell stays open (Start-Sleep) like a tab's shell does.
        let mut cmd = CommandBuilder::new("powershell.exe");
        cmd.args(["-NoProfile", "-Command", "$p=Start-Process ping.exe -ArgumentList '-n','60','127.0.0.1' -WindowStyle Hidden -PassThru; 'PING='+$p.Id+';'; Start-Sleep 60"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        let killer = child.clone_killer();
        let job = job::ProcessJob::for_process(HANDLE(child.as_raw_handle().unwrap() as _)).expect("job");
        let mut reader = pair.master.try_clone_reader().unwrap();
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || { let mut b = [0u8; 4096]; while let Ok(n) = reader.read(&mut b) { if n == 0 || tx.send(b[..n].to_vec()).is_err() { break; } } });
        let mut out = String::new();
        let until = Instant::now() + Duration::from_secs(20);
        let ping = loop {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(100)) { out.push_str(&String::from_utf8_lossy(&chunk)); }
            if let Some(rest) = out.split("PING=").nth(1) {
                let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
                if rest.len() > digits.len() { break digits.parse::<u32>().unwrap(); }
            }
            assert!(Instant::now() < until, "no ping id in: {out}");
        };
        let (input, _thread) = InputQueue::start("shutdown", pair.master.take_writer().unwrap()).unwrap();
        let map = new_pty_state();
        map.lock().unwrap().insert("tab".into(), PtyHandle {
            input, master: Arc::new(Mutex::new(pair.master)), killer: Mutex::new(Some(killer)), job: Some(job),
        });
        let watch = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, ping) }.unwrap();
        assert_eq!(unsafe { WaitForSingleObject(watch, 300) }, WAIT_TIMEOUT, "the hidden program runs before the exit");
        assert!(child.try_wait().unwrap().is_none(), "the shell runs before the exit");

        let started = Instant::now();
        assert_eq!(end_all_terminals(&map, Duration::from_secs(5)), 1);
        println!("ended 1 tab in {:?}", started.elapsed());
        assert!(map.lock().unwrap().is_empty(), "the map is emptied");
        assert_eq!(unsafe { WaitForSingleObject(watch, 5000) }, WAIT_OBJECT_0, "the hidden program ended with the exit");
        let until = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() { assert!(Instant::now() < until, "the shell is still running"); std::thread::sleep(Duration::from_millis(20)); }
        unsafe { let _ = CloseHandle(watch); }
    }
}

// ─── App entry ─────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let pty_map: PtyMap = new_pty_state();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(pty_map)
        .invoke_handler(tauri::generate_handler![
            commands::pty_create,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            commands::check_elevation,
            commands::open_admin_terminal,
            commands::check_cli_installed,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                shutdown_terminals(app);
            }
        });
}
