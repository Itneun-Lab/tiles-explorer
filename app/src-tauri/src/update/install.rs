//! Whether this copy may update itself, and starting resources\..\install-update.ps1 to do it after the app
//! has ended. The script backs up the install folder and the app's registry keys, runs the update installer
//! (`/P /UPDATE`: progress window only, no shortcut or WebView2 changes), puts the previous version back when
//! that fails, and starts the app again.

use super::store::Store;
use std::path::{Path, PathBuf};

pub const SCRIPT: &str = include_str!("install-update.ps1");
const SCRIPT_NAME: &str = "install-update.ps1";
/// Set by the script on the app it starts again: bring the window to the front (a process started from a
/// background one may not take the foreground, and Windows would leave it behind other windows).
pub const RELAUNCH_ENV: &str = "TILES_UPDATE_RELAUNCH";
/// The same as [`RELAUNCH_ENV`] on a start as administrator, which gets no variables from its starter; such a
/// start also never installs or hands an install over.
pub const RELAUNCH_ARG: &str = "--update-relaunched";
/// A copy with normal rights an administrator's copy started to install the downloaded update; the app opens
/// as administrator again afterwards.
pub const FROM_ADMIN_ARG: &str = "--update-from-admin";
/// `--update-wait=<pid>`: the copy that started this one ends right after; wait for it before anything else
/// (it holds the single-instance lock until then).
pub const WAIT_ARG: &str = "--update-wait=";

/// The arguments for a copy started from this one.
pub fn handed_args(kind: &str) -> String { format!("{kind} {WAIT_ARG}{}", std::process::id()) }
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\tiles-explorer";

/// What decides whether this copy installs updates itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Copy {
    pub main_role: bool,
    pub release_build: bool,
    /// Test harnesses run the app with their own WebView2 profile.
    pub own_profile: bool,
    /// The installer's uninstall entry (HKCU) points at the folder this exe runs from.
    pub installed_here: bool,
}

impl Copy {
    /// Other copies (a dev build, a test run, a copied folder) only link to the release page.
    pub fn can_install(&self) -> bool {
        self.main_role && self.release_build && !self.own_profile && self.installed_here
    }
}

/// `InstallLocation` as the installer writes it (in quotes), compared with the exe's folder.
pub fn same_folder(install_location: &str, exe_dir: &Path) -> bool {
    let normalize = |text: &str| text.trim().trim_matches('"').trim_end_matches(['\\', '/']).replace('/', "\\").to_lowercase();
    let wanted = normalize(install_location);
    if wanted.is_empty() { return false; }
    if wanted == normalize(&exe_dir.to_string_lossy()) { return true; }
    // 8.3 names, symbolic links: compare where both really are.
    match (std::fs::canonicalize(install_location.trim().trim_matches('"')), std::fs::canonicalize(exe_dir)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

pub fn installed_here(exe: &Path) -> bool {
    let Some(dir) = exe.parent() else { return false };
    read_hkcu_string(UNINSTALL_KEY, "InstallLocation").is_some_and(|location| same_folder(&location, dir))
}

#[cfg(windows)]
fn wide(text: &str) -> Vec<u16> { text.encode_utf16().chain(std::iter::once(0)).collect() }

#[cfg(windows)]
fn read_hkcu_string(key: &str, value: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    let (key, value) = (wide(key), wide(value));
    let mut size = 0u32;
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(value.as_ptr()), RRF_RT_REG_SZ, None, None, Some(&mut size)).ok().ok()?;
        let mut buffer = vec![0u16; (size as usize).div_ceil(2) + 1];
        let mut size = (buffer.len() * 2) as u32;
        RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(value.as_ptr()), RRF_RT_REG_SZ, None, Some(buffer.as_mut_ptr() as *mut _), Some(&mut size)).ok().ok()?;
        let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
        Some(String::from_utf16_lossy(&buffer[..len]))
    }
}

#[cfg(not(windows))]
fn read_hkcu_string(_key: &str, _value: &str) -> Option<String> { None }

/// Running as administrator. Such an app hands installs to a copy with normal rights.
#[cfg(windows)]
pub fn is_elevated() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() { return false; }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut size = 0u32;
        let ok = GetTokenInformation(token, TokenElevation, Some(&mut elevation as *mut _ as _), std::mem::size_of::<TOKEN_ELEVATION>() as u32, &mut size);
        let _ = CloseHandle(token);
        ok.is_ok() && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
pub fn is_elevated() -> bool { false }

/// Another process with this exe's file name is running (a document viewer is the same exe). The installer
/// ends every such process of the user by name, so a start never installs while one is open. It can't end
/// one running as administrator, so an administrator's copy never hands over while one is open either.
pub fn other_copies_running(exe: &Path) -> bool {
    let own = std::process::id();
    exe_running(exe, |pid| pid != own)
}

/// Whether a process with this exe's file name and an id `wanted` accepts is listed. True when the list can't
/// be read. The process list, not `OpenProcess`: a copy with normal rights may not open one run as administrator.
#[cfg(windows)]
fn exe_running(exe: &Path, wanted: impl Fn(u32) -> bool) -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    let Some(name) = exe.file_name().map(|n| n.to_string_lossy().to_lowercase()) else { return false };
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return true };
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut found = false;
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            if wanted(entry.th32ProcessID) && String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase() == name {
                found = true;
                break;
            }
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        found
    }
}

#[cfg(not(windows))]
fn exe_running(_exe: &Path, _wanted: impl Fn(u32) -> bool) -> bool { false }

/// Waits until the copy `pid` of this exe has ended. False: it still runs after `timeout`.
pub fn wait_for_exit(exe: &Path, pid: u32, timeout: std::time::Duration) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    while exe_running(exe, |p| p == pid) {
        if std::time::Instant::now() > deadline { return false; }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    true
}

/// Rights for [`start_app`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rights {
    /// The user's normal rights: the desktop's Explorer is asked to start it, and what Explorer starts runs
    /// with its rights. With UAC off there are no lower rights, and the copy runs as administrator too.
    Normal,
    /// Through the UAC prompt.
    Administrator,
}

/// Fixed text; the values arrive in environment variables, never in the command.
const START_NORMAL: &str = "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; \
    $h = 0; $w = (New-Object -ComObject Shell.Application).Windows().FindWindowSW(0, $null, 8, [ref]$h, 1); \
    if ($null -eq $w) { exit 3 }; \
    $w.Document.Application.ShellExecute($env:TILES_START_EXE, $env:TILES_START_ARGS, $env:TILES_START_DIR, 'open', 1)";
const START_ADMINISTRATOR: &str = "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; \
    Start-Process -FilePath $env:TILES_START_EXE -ArgumentList $env:TILES_START_ARGS -WorkingDirectory $env:TILES_START_DIR -Verb RunAs";

/// Starts the app (`exe args`) with other rights and returns once it has been asked to start (for
/// `Administrator`, once the UAC prompt is answered). `args` must not be empty.
pub fn start_app(exe: &Path, args: &str, rights: Rights) -> Result<(), String> {
    let dir = exe.parent().ok_or("설치 폴더를 알 수 없습니다.")?;
    let powershell = system32()?.join(r"WindowsPowerShell\v1.0\powershell.exe");
    let (script, timeout) = match rights {
        Rights::Normal => (START_NORMAL, std::time::Duration::from_secs(30)),
        Rights::Administrator => (START_ADMINISTRATOR, std::time::Duration::from_secs(10 * 60)),
    };
    let mut command = std::process::Command::new(&powershell);
    command
        .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .current_dir(dir)
        .env("TILES_START_EXE", exe)
        .env("TILES_START_ARGS", args)
        .env("TILES_START_DIR", dir)
        // As for the install script: Windows PowerShell 5.1 would load PowerShell 7 modules and fail.
        .env_remove("PSModulePath")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| format!("PowerShell을 시작하지 못했습니다: {e}"))?;
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(match (rights, status.code()) {
                (Rights::Normal, Some(3)) => "바탕 화면 탐색기를 찾지 못했습니다.".into(),
                (Rights::Normal, _) => format!("탐색기에 실행을 요청하지 못했습니다({status})."),
                (Rights::Administrator, _) => "관리자 권한 실행을 취소했거나 실행하지 못했습니다.".into(),
            }),
            Ok(None) if std::time::Instant::now() > deadline => {
                let _ = child.kill();
                return Err("앱을 시작하지 못했습니다(시간 초과).".into());
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
            Err(error) => return Err(format!("앱을 시작하지 못했습니다: {error}")),
        }
    }
}

/// The script holds `installing.lock` open without sharing for as long as it works.
pub fn install_running(store: &Store) -> bool {
    let path = store.lock_path();
    if !path.exists() { return false; }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const ERROR_SHARING_VIOLATION: i32 = 32;
        match std::fs::OpenOptions::new().read(true).share_mode(0).open(&path) {
            Ok(_) => false,
            Err(error) => error.raw_os_error() == Some(ERROR_SHARING_VIOLATION),
        }
    }
    #[cfg(not(windows))]
    { false }
}

pub struct Job<'a> {
    pub store: &'a Store,
    pub exe: &'a Path,
    pub version: &'a str,
    pub sha256: &'a str,
    /// Start the app again as administrator (a copy an administrator's copy handed the install to).
    pub elevate_after: bool,
}

/// Starts the script and waits until it holds the lock; the caller then ends the app. The script waits for
/// this process to end before it changes anything.
pub fn start_script(job: &Job) -> Result<(), String> {
    let installer = job.store.installer_path(job.version);
    if !installer.is_file() { return Err("받아 둔 설치 파일이 없습니다.".into()); }
    let install_dir = job.exe.parent().ok_or("설치 폴더를 알 수 없습니다.")?;
    std::fs::create_dir_all(&job.store.dir).map_err(|e| format!("업데이트 폴더를 만들지 못했습니다: {e}"))?;
    let script = job.store.dir.join(SCRIPT_NAME);
    std::fs::write(&script, SCRIPT).map_err(|e| format!("설치 스크립트를 쓰지 못했습니다: {e}"))?;
    let powershell = system32()?.join(r"WindowsPowerShell\v1.0\powershell.exe");

    let module_path = std::env::var_os("PSModulePath");
    let mut command = std::process::Command::new(&powershell);
    command
        .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(&script)
        .current_dir(&job.store.dir)
        .env("TILES_UPDATE_PID", std::process::id().to_string())
        .env("TILES_UPDATE_INSTALLER", &installer)
        .env("TILES_UPDATE_SHA256", job.sha256)
        .env("TILES_UPDATE_VERSION", job.version)
        .env("TILES_UPDATE_DIR", install_dir)
        .env("TILES_UPDATE_EXE", job.exe)
        .env("TILES_UPDATE_STATE_DIR", &job.store.dir)
        .env("TILES_UPDATE_HAD_PSMODULEPATH", if module_path.is_some() { "1" } else { "0" })
        .env("TILES_UPDATE_PSMODULEPATH", module_path.clone().unwrap_or_default())
        .env("TILES_UPDATE_ELEVATE", if job.elevate_after { "1" } else { "0" })
        // Windows PowerShell 5.1 would load PowerShell 7 modules from a PSModulePath set by pwsh and fail; the
        // script puts the original back before it starts the app again.
        .env_remove("PSModulePath")
        .env_remove(RELAUNCH_ENV)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let mut child = spawn_detached(&mut command)?;

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    loop {
        if install_running(job.store) { return Ok(()); }
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("설치 스크립트가 바로 끝났습니다({status}). {}", log_tail(job.store)));
        }
        if std::time::Instant::now() > deadline {
            let _ = child.kill();
            return Err("설치 스크립트가 시작되지 않았습니다.".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

#[cfg(windows)]
fn spawn_detached(command: &mut std::process::Command) -> Result<std::process::Child, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    // Out of any job the app runs in (a terminal host may end its job, and the app with it).
    command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB);
    match command.spawn() {
        Ok(child) => Ok(child),
        Err(_) => {
            command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
            command.spawn().map_err(|e| format!("설치 스크립트를 시작하지 못했습니다: {e}"))
        }
    }
}

#[cfg(not(windows))]
fn spawn_detached(_command: &mut std::process::Command) -> Result<std::process::Child, String> {
    Err("Windows에서만 지원합니다.".into())
}

#[cfg(windows)]
fn system32() -> Result<PathBuf, String> {
    let mut buffer = [0u16; 260];
    let len = unsafe { windows::Win32::System::SystemInformation::GetSystemDirectoryW(Some(&mut buffer)) } as usize;
    if len == 0 || len >= buffer.len() { return Err("시스템 폴더를 알 수 없습니다.".into()); }
    Ok(PathBuf::from(String::from_utf16_lossy(&buffer[..len])))
}

#[cfg(not(windows))]
fn system32() -> Result<PathBuf, String> { Err("Windows에서만 지원합니다.".into()) }

/// The last lines of update.log, for an error message.
pub fn log_tail(store: &Store) -> String {
    let text = std::fs::read_to_string(store.dir.join("update.log")).unwrap_or_default();
    let lines: Vec<&str> = text.lines().rev().take(3).collect();
    lines.into_iter().rev().collect::<Vec<_>>().join(" / ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_installed_release_main_window_installs() {
        let installed = Copy { main_role: true, release_build: true, own_profile: false, installed_here: true };
        assert!(installed.can_install());
        assert!(!Copy { main_role: false, ..installed }.can_install(), "a document viewer");
        assert!(!Copy { release_build: false, ..installed }.can_install(), "a dev build");
        assert!(!Copy { own_profile: true, ..installed }.can_install(), "a test harness profile");
        assert!(!Copy { installed_here: false, ..installed }.can_install(), "a copied folder");
    }

    #[test]
    fn install_location_matches_with_quotes_case_and_slashes() {
        let dir = Path::new(r"C:\Users\me\AppData\Local\tiles-explorer");
        assert!(same_folder(r#""C:\Users\me\AppData\Local\tiles-explorer""#, dir));
        assert!(same_folder(r"c:\users\ME\appdata\local\tiles-explorer\", dir));
        assert!(same_folder("C:/Users/me/AppData/Local/tiles-explorer", dir));
        assert!(!same_folder(r"C:\Users\me\AppData\Local\tiles-explorer-old", dir));
        assert!(!same_folder("", dir));
        assert!(!same_folder("\"\"", dir));
    }

    #[test]
    fn the_lock_counts_only_while_held_without_sharing() {
        let dir = std::env::temp_dir().join(format!("tiles-update-lock-{}", std::process::id()));
        let store = Store::new(&dir);
        assert!(!install_running(&store), "no lock file");
        std::fs::create_dir_all(&store.dir).unwrap();
        std::fs::write(store.lock_path(), "").unwrap();
        assert!(!install_running(&store), "a lock file left behind");
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let held = std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(store.lock_path()).unwrap();
            assert!(install_running(&store));
            drop(held);
            assert!(!install_running(&store));
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_script_stays_ascii() {
        assert!(SCRIPT.is_ascii(), "Windows PowerShell 5.1 reads a BOM-less script in the ANSI code page");
    }
}
