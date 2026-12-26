use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Emitter};

mod file_transfer;
mod file_safety;
mod file_launch;
mod folder_size;

/// Lazy global cancellation registry, keyed by progress id. Frontend creates
/// an id per paste operation and can invoke `cancel_paste(id)` to flip the
/// flag; the Rust copy loop polls between files and aborts gracefully.
fn cancel_registry() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    use std::sync::OnceLock;
    static REG: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cancel_token(id: &str) -> Arc<AtomicBool> {
    let mut map = cancel_registry().lock().unwrap();
    map.entry(id.to_string())
        .or_insert_with(|| Arc::new(AtomicBool::new(false)))
        .clone()
}

struct CancelRegistration {
    id: Option<String>,
    token: Option<Arc<AtomicBool>>,
}

impl CancelRegistration {
    fn new(id: Option<String>) -> Self {
        let token = id.as_deref().map(cancel_token);
        Self { id, token }
    }
}

impl Drop for CancelRegistration {
    fn drop(&mut self) {
        if let (Some(id), Some(token)) = (&self.id, &self.token) {
            let mut registry = cancel_registry().lock().unwrap_or_else(|e| e.into_inner());
            if registry.get(id).is_some_and(|current| Arc::ptr_eq(current, token)) {
                registry.remove(id);
            }
        }
    }
}

/// Conflict resolution mode for paste operations.
#[derive(Clone, Copy, PartialEq, Eq)]
enum ConflictMode {
    /// Auto-rename to "(2)" / "복사본" form. Default.
    Rename,
    /// Overwrite the existing destination.
    Replace,
    /// Leave the existing destination alone and continue with the next item.
    Skip,
}

impl ConflictMode {
    fn parse(s: Option<&str>) -> Self {
        match s {
            Some("replace") => Self::Replace,
            Some("skip") => Self::Skip,
            _ => Self::Rename,
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PasteProgress {
    files_done: usize,
    files_total: usize,
    current: String,
    cancelled: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<u64>,
    pub extension: Option<String>,
    pub is_hidden: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub path: String,
    pub label: String,
    pub drive_type: String,
}

/// Capacity / filesystem snapshot for a single drive root. Returned by
/// `get_drive_capacity` — feeds the Properties dialog in the frontend.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DriveCapacity {
    pub path: String,
    pub label: String,
    /// e.g. "NTFS", "FAT32", "exFAT"
    pub file_system: String,
    /// Total bytes; 0 if the drive is unreachable.
    pub total_bytes: u64,
    /// Free bytes available to the current user (respects per-user quota).
    pub free_bytes: u64,
    /// Convenience derived field: total - free.
    pub used_bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SpecialFolder {
    pub name: String,
    pub path: String,
    pub kind: String,
}

pub mod commands {
    use super::*;

#[cfg(windows)]
fn get_volume_label(root_path: &str) -> Option<String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    extern "system" {
        fn GetVolumeInformationW(
            lpRootPathName: *const u16,
            lpVolumeNameBuffer: *mut u16,
            nVolumeNameSize: u32,
            lpVolumeSerialNumber: *mut u32,
            lpMaximumComponentLength: *mut u32,
            lpFileSystemFlags: *mut u32,
            lpFileSystemNameBuffer: *mut u16,
            nFileSystemNameSize: u32,
        ) -> i32;
    }

    let root_wide: Vec<u16> = OsStr::new(root_path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let mut label_buf = vec![0u16; 256];
    let mut fsname_buf = vec![0u16; 256];

    let ok = unsafe {
        GetVolumeInformationW(
            root_wide.as_ptr(),
            label_buf.as_mut_ptr(),
            label_buf.len() as u32,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            fsname_buf.as_mut_ptr(),
            fsname_buf.len() as u32,
        )
    };

    if ok != 0 {
        let end = label_buf
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(label_buf.len());
        let label = String::from_utf16_lossy(&label_buf[..end]).to_string();
        if !label.is_empty() {
            Some(label)
        } else {
            None
        }
    } else {
        None
    }
}

#[cfg(windows)]
fn get_drive_type_str(root_path: &str) -> String {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    extern "system" {
        fn GetDriveTypeW(lpRootPathName: *const u16) -> u32;
    }

    let root_wide: Vec<u16> = OsStr::new(root_path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let drive_type = unsafe { GetDriveTypeW(root_wide.as_ptr()) };

    match drive_type {
        2 => "removable".to_string(),
        3 => "fixed".to_string(),
        4 => "network".to_string(),
        5 => "cdrom".to_string(),
        6 => "ramdisk".to_string(),
        _ => "unknown".to_string(),
    }
}

#[tauri::command]
pub async fn get_drives() -> Vec<DriveInfo> {
    // 끊긴 매핑 네트워크 드라이브가 섞이면 GetDriveType/볼륨조회가 블록될 수 있어
    // 블로킹 스레드로 옮긴다(동기면 그동안 UI 멈춤).
    tauri::async_runtime::spawn_blocking(move || {
    let mut drives = Vec::new();
    for c in b'A'..=b'Z' {
        let path = format!("{}:\\", c as char);
        if Path::new(&path).exists() {
            #[cfg(windows)]
            let (label, drive_type) = {
                let letter = format!("{}:", c as char);
                let vol_label = get_volume_label(&path);
                let label = match vol_label {
                    Some(ref l) if !l.is_empty() => format!("{} ({})", l, letter),
                    _ => letter,
                };
                let drive_type = get_drive_type_str(&path);
                (label, drive_type)
            };
            #[cfg(not(windows))]
            let (label, drive_type) = (format!("{}:", c as char), "fixed".to_string());

            drives.push(DriveInfo {
                path,
                label,
                drive_type,
            });
        }
    }
    drives
    })
    .await
    .unwrap_or_default()
}

/// Capacity + filesystem info for a drive root (`C:\`, `D:\`, ...). Feeds
/// the Properties dialog. Returns zeros for `total_bytes` / `free_bytes`
/// when the drive isn't ready (e.g. empty optical / disconnected network).
#[tauri::command]
pub async fn get_drive_capacity(path: String) -> DriveCapacity {
    // 네트워크 드라이브 루트면 GetDiskFreeSpaceEx 가 블록될 수 있어 블로킹 스레드로.
    tauri::async_runtime::spawn_blocking(move || {
    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;

        // Normalize to `<letter>:\` so the Windows APIs accept it.
        let trimmed = path.trim_end_matches(|c| c == '\\' || c == '/');
        let root = format!("{}\\", trimmed);

        extern "system" {
            fn GetDiskFreeSpaceExW(
                lpDirectoryName: *const u16,
                lpFreeBytesAvailableToCaller: *mut u64,
                lpTotalNumberOfBytes: *mut u64,
                lpTotalNumberOfFreeBytes: *mut u64,
            ) -> i32;
            fn GetVolumeInformationW(
                lpRootPathName: *const u16,
                lpVolumeNameBuffer: *mut u16,
                nVolumeNameSize: u32,
                lpVolumeSerialNumber: *mut u32,
                lpMaximumComponentLength: *mut u32,
                lpFileSystemFlags: *mut u32,
                lpFileSystemNameBuffer: *mut u16,
                nFileSystemNameSize: u32,
            ) -> i32;
        }

        let wide: Vec<u16> = OsStr::new(&root)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        // --- Capacity ---
        let mut free_to_caller: u64 = 0;
        let mut total: u64 = 0;
        let mut free_total: u64 = 0;
        let _ = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_to_caller,
                &mut total,
                &mut free_total,
            )
        };

        // --- Label + filesystem name ---
        let mut label_buf = vec![0u16; 256];
        let mut fsname_buf = vec![0u16; 256];
        let info_ok = unsafe {
            GetVolumeInformationW(
                wide.as_ptr(),
                label_buf.as_mut_ptr(),
                label_buf.len() as u32,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                fsname_buf.as_mut_ptr(),
                fsname_buf.len() as u32,
            )
        };
        let (label, file_system) = if info_ok != 0 {
            let label_end = label_buf
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(label_buf.len());
            let fs_end = fsname_buf
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(fsname_buf.len());
            (
                String::from_utf16_lossy(&label_buf[..label_end]),
                String::from_utf16_lossy(&fsname_buf[..fs_end]),
            )
        } else {
            (String::new(), String::new())
        };

        return DriveCapacity {
            path: root,
            label,
            file_system,
            total_bytes: total,
            free_bytes: free_to_caller,
            used_bytes: total.saturating_sub(free_to_caller),
        };
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        DriveCapacity {
            path: String::new(),
            label: String::new(),
            file_system: String::new(),
            total_bytes: 0,
            free_bytes: 0,
            used_bytes: 0,
        }
    }
    })
    .await
    .unwrap_or_else(|_| DriveCapacity {
        path: String::new(),
        label: String::new(),
        file_system: String::new(),
        total_bytes: 0,
        free_bytes: 0,
        used_bytes: 0,
    })
}

#[tauri::command]
pub fn get_special_folders() -> Vec<SpecialFolder> {
    let mut folders = Vec::new();

    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();

    if home.is_empty() {
        return folders;
    }

    let special: &[(&str, &str, &str)] = &[
        ("바탕 화면", "Desktop", "desktop"),
        ("다운로드", "Downloads", "downloads"),
        ("문서", "Documents", "documents"),
        ("사진", "Pictures", "pictures"),
        ("음악", "Music", "music"),
        ("동영상", "Videos", "videos"),
    ];

    for (name, dir, kind) in special {
        let path = format!("{}\\{}", home, dir);
        if Path::new(&path).exists() {
            folders.push(SpecialFolder {
                name: name.to_string(),
                path,
                kind: kind.to_string(),
            });
        }
    }

    folders
}

/// Folders pinned to Windows Explorer's Quick Access (홈), in Explorer's order.
/// `None` when the shell namespace can't be read — the caller keeps its own list then.
/// Frequent (unpinned) folders are excluded so the list matches Explorer's nav pane.
#[tauri::command]
pub async fn get_quick_access_folders() -> Option<Vec<SpecialFolder>> {
    #[cfg(windows)]
    {
        // A dedicated thread owns its COM apartment; the shell enumerator can be slow
        // (network pins), so it never runs on the UI thread.
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || { let _ = tx.send(unsafe { super::quick_access::pinned_folders() }); });
        tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten()).await.ok().flatten()
    }
    #[cfg(not(windows))]
    { None }
}

/// A phone/camera connected over MTP. It has no drive letter or file-system path,
/// so the app only lists it and hands it to Windows Explorer.
#[derive(Debug, Clone, Serialize)]
pub struct PortableDevice {
    pub name: String,
    /// Shell parsing name (`::{This PC}\\?\usb#…`); only meaningful to `open_portable_device`.
    pub id: String,
}

#[cfg(windows)]
async fn run_sta<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || { let _ = tx.send(work()); });
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok()).await.ok().flatten()
}

/// Portable devices (phones, cameras) shown under 내 PC in Windows Explorer.
#[tauri::command]
pub async fn get_portable_devices() -> Vec<PortableDevice> {
    #[cfg(windows)]
    { run_sta(|| unsafe { super::portable_devices::list() }).await.unwrap_or_default() }
    #[cfg(not(windows))]
    { Vec::new() }
}

/// Opens a connected portable device in Windows Explorer. Only ids that are
/// currently listed are accepted, so this can't be used to open arbitrary shell paths.
#[tauri::command]
pub async fn open_portable_device(id: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        run_sta(move || unsafe { super::portable_devices::open(&id) }).await
            .unwrap_or_else(|| Err("작업 스레드 오류".into()))
    }
    #[cfg(not(windows))]
    { let _ = id; Err("이 운영체제에서는 지원하지 않습니다.".into()) }
}

/// Cheap change marker for drives and portable devices (drive-letter mask + count of
/// present WPD interfaces). The UI polls it and re-reads the lists only when it changes.
#[tauri::command]
pub fn device_signature() -> String {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Devices::DeviceAndDriverInstallation::{CM_Get_Device_Interface_List_SizeW, CM_GET_DEVICE_INTERFACE_LIST_PRESENT};
        use windows::Win32::Storage::FileSystem::GetLogicalDrives;
        const WPD_INTERFACE: windows::core::GUID = windows::core::GUID::from_u128(0x6ac27878_a6fa_4155_ba85_f98f491d4f33);
        let mut size = 0u32;
        let _ = CM_Get_Device_Interface_List_SizeW(&mut size, &WPD_INTERFACE, windows::core::PCWSTR::null(), CM_GET_DEVICE_INTERFACE_LIST_PRESENT);
        format!("{:x}-{}", GetLogicalDrives(), size)
    }
    #[cfg(not(windows))]
    { String::new() }
}

/// Returns directory entries in readdir order (unsorted). Sorting is
/// handled entirely on the JS side with an Intl.Collator, so the Rust
/// sort was redundant. Wrapping the synchronous read + metadata loop in
/// `spawn_blocking` moves the I/O off the Tauri async worker thread,
/// keeping the runtime responsive for other commands while a large
/// directory is being enumerated.
/// If `path` is a bare UNC server root (`\\host` or `\\host\`) with no share
/// component, returns the normalized server (`\\host`). Such a path cannot be
/// `read_dir`'d — its shares must be enumerated via the network API. Returns
/// None for normal paths, including `\\host\share\...` which read_dir handles.
#[cfg(windows)]
fn unc_server_root(path: &str) -> Option<String> {
    let p = path.replace('/', "\\");
    let rest = p.strip_prefix("\\\\")?;
    let rest = rest.trim_end_matches('\\');
    if rest.is_empty() || rest.contains('\\') {
        return None;
    }
    Some(format!("\\\\{}", rest))
}

/// Enumerate the shared folders of a UNC server — what Explorer shows when you
/// type `\\host`. Uses the WNet enumeration API (the same one Network browsing
/// uses), which works for normal users and respects share visibility.
/// Admin/special shares (names ending in `$`) are hidden, matching Explorer.
#[cfg(windows)]
fn enumerate_network_shares(server: &str) -> Result<Vec<FileEntry>, String> {
    use windows::Win32::Foundation::{ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, HANDLE, NO_ERROR};
    use windows::Win32::NetworkManagement::WNet::{
        WNetCloseEnum, WNetEnumResourceW, WNetOpenEnumW, NETRESOURCEW, RESOURCETYPE_DISK,
        RESOURCEUSAGE_CONTAINER, RESOURCE_GLOBALNET, WNET_OPEN_ENUM_USAGE,
    };
    use windows::core::PWSTR;

    let mut remote: Vec<u16> = server.encode_utf16().chain(std::iter::once(0)).collect();

    let mut netres = NETRESOURCEW::default();
    netres.dwScope = RESOURCE_GLOBALNET;
    netres.dwType = RESOURCETYPE_DISK;
    netres.dwUsage = RESOURCEUSAGE_CONTAINER.0;
    netres.lpRemoteName = PWSTR(remote.as_mut_ptr());

    let mut handle = HANDLE::default();
    // SAFETY: WNetOpenEnumW with a valid NETRESOURCEW; the handle is closed
    // before every return path below.
    let rc = unsafe {
        WNetOpenEnumW(
            RESOURCE_GLOBALNET,
            RESOURCETYPE_DISK,
            WNET_OPEN_ENUM_USAGE(0),
            Some(&netres),
            &mut handle,
        )
    };
    if rc != NO_ERROR {
        return Err(format!("네트워크 공유 열거 시작 실패 ({}): {}", server, rc.0));
    }

    let mut shares = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let mut count: u32 = u32::MAX; // 버퍼에 들어가는 만큼 모두
        let mut bufsize: u32 = buf.len() as u32;
        // SAFETY: buf holds at least `bufsize` bytes; count/bufsize are in/out.
        let rc = unsafe {
            WNetEnumResourceW(
                handle,
                &mut count,
                buf.as_mut_ptr() as *mut core::ffi::c_void,
                &mut bufsize,
            )
        };
        if rc == ERROR_NO_MORE_ITEMS {
            break;
        }
        if rc == ERROR_MORE_DATA {
            buf.resize(bufsize as usize, 0);
            continue;
        }
        if rc != NO_ERROR {
            unsafe {
                let _ = WNetCloseEnum(handle);
            }
            return Err(format!("네트워크 공유 열거 실패 ({}): {}", server, rc.0));
        }
        // SAFETY: WNet wrote `count` NETRESOURCEW structs into the buffer head.
        let items = unsafe {
            core::slice::from_raw_parts(buf.as_ptr() as *const NETRESOURCEW, count as usize)
        };
        for it in items {
            if it.lpRemoteName.is_null() {
                continue;
            }
            // SAFETY: lpRemoteName is a null-terminated wide string from WNet.
            let remote_name = unsafe { it.lpRemoteName.to_string() }.unwrap_or_default();
            if remote_name.is_empty() {
                continue;
            }
            let leaf = remote_name
                .trim_end_matches('\\')
                .rsplit('\\')
                .next()
                .unwrap_or("")
                .to_string();
            if leaf.is_empty() || leaf.ends_with('$') {
                continue; // admin/special 공유 숨김(C$, IPC$, ADMIN$ …)
            }
            shares.push(FileEntry {
                name: leaf,
                path: remote_name,
                is_dir: true,
                size: 0,
                modified: None,
                extension: None,
                is_hidden: false,
            });
        }
    }
    unsafe {
        let _ = WNetCloseEnum(handle);
    }
    Ok(shares)
}

/// Connect to a UNC network server/share with optional credentials.
/// `server` may be in `\\host` or bare `host` form; it is normalised to `\\host`.
/// Uses `WNetAddConnection2W` with `CONNECT_TEMPORARY` so the mapping does not
/// persist across reboots. Passing `None` for username/password uses the
/// current user's credentials (Kerberos / NTLM pass-through).
#[tauri::command]
pub async fn connect_network_share(
    server: String,
    username: Option<String>,
    password: Option<String>,
) -> Result<(), String> {
    // 서버가 불통이면 WNetAddConnection2W 가 OS 연결 타임아웃(수십 초)까지 블록한다.
    // 동기 명령이면 그동안 메인 스레드=UI 전체가 얼어붙으므로 블로킹 스레드로 옮긴다.
    tauri::async_runtime::spawn_blocking(move || {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::WIN32_ERROR;
        use windows::Win32::NetworkManagement::WNet::{
            WNetAddConnection2W, NETRESOURCEW, RESOURCETYPE_DISK, CONNECT_TEMPORARY,
        };
        use windows::core::PCWSTR;

        // Normalise to `\\host` — strip leading slashes/backslashes then prepend `\\`.
        let bare = server
            .trim_start_matches('\\')
            .trim_start_matches('/')
            .trim_end_matches('\\')
            .trim_end_matches('/');
        let normalized = format!("\\\\{}", bare);

        // Keep all wide buffers alive across the FFI call.
        let remote_w: Vec<u16> = normalized
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let user_w: Option<Vec<u16>> = username.as_deref().map(|u| {
            u.encode_utf16().chain(std::iter::once(0)).collect()
        });
        let pass_w: Option<Vec<u16>> = password.as_deref().map(|p| {
            p.encode_utf16().chain(std::iter::once(0)).collect()
        });

        let lp_username = user_w
            .as_ref()
            .map(|v| PCWSTR(v.as_ptr()))
            .unwrap_or(PCWSTR::null());
        let lp_password = pass_w
            .as_ref()
            .map(|v| PCWSTR(v.as_ptr()))
            .unwrap_or(PCWSTR::null());

        let mut netres = NETRESOURCEW::default();
        netres.dwType = RESOURCETYPE_DISK;
        // SAFETY: remote_w lives until after WNetAddConnection2W returns.
        netres.lpRemoteName = windows::core::PWSTR(remote_w.as_ptr() as *mut u16);
        // lpLocalName and lpProvider are null — no drive-letter mapping, no
        // provider hint.

        // SAFETY: NETRESOURCEW is fully initialised; wide buffers are kept alive.
        let rc = unsafe {
            WNetAddConnection2W(
                &netres,
                lp_password,
                lp_username,
                CONNECT_TEMPORARY,
            )
        };

        let err = WIN32_ERROR(rc.0);
        use windows::Win32::Foundation::NO_ERROR;
        if err == NO_ERROR {
            return Ok(());
        }

        let msg = match err.0 {
            1326 => "사용자 이름 또는 암호가 올바르지 않습니다".to_string(),
            5    => "접근이 거부되었습니다".to_string(),
            53   => "네트워크 경로를 찾을 수 없습니다".to_string(),
            1219 => "이미 다른 자격 증명으로 연결되어 있습니다. 기존 연결을 끊고 다시 시도하세요".to_string(),
            n    => format!("네트워크 연결 실패 (코드 {})", n),
        };
        return Err(msg);
    }
    #[cfg(not(windows))]
    {
        let _ = (server, username, password);
        Err("unsupported".to_string())
    }
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

#[tauri::command]
pub async fn list_directory(path: String) -> Result<Vec<FileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || enumerate_dir(&path, false)).await
        .map_err(|e| format!("join: {}", e))?
}

/// 폴더 트리 전용 — **하위 폴더만** 돌려준다.
///
/// 트리는 디렉터리만 쓰는데 예전에는 list_directory 로 전체 항목을 받아
/// JS 에서 걸렀다. 파일이 수천 개인 폴더(특히 NAS)에서는 그 전부를 직렬화해
/// IPC 로 넘기는 비용이 커서, 경로에 진입할 때 조상 폴더마다 그 낭비가
/// 반복됐다. 열거 자체는 어차피 전체를 훑지만 반환 페이로드가 크게 줄어든다.
#[tauri::command]
pub async fn list_subdirectories(path: String) -> Result<Vec<FileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || enumerate_dir(&path, true)).await
        .map_err(|e| format!("join: {}", e))?
}

/// 네트워크 경로 연결 미리 데우기(fire-and-forget).
///
/// 계측 결과 NAS 첫 진입 비용은 우리 열거 로직이 아니라 **SMB 세션 설정**이었다:
/// `\\host\share` 최초 호출이 open 1687ms + walk 1933ms = 3.6초인데, 연결이
/// 선 뒤 같은 폴더는 2ms. 탐색기가 빠르게 느껴지는 이유도 대개 세션이 이미
/// 서 있기 때문이다. 그래서 앱 시작 시 최근에 쓰던 네트워크 위치로 미리
/// 접속해 두면, 사용자가 클릭할 즈음엔 이미 따뜻하다.
///
/// 실패는 무시한다 — 꺼져 있는 NAS, 자격 증명 필요 등은 실제 진입 시점에
/// 기존 경로(자격 증명 대화상자 포함)가 처리한다.
#[tauri::command]
pub async fn prewarm_network_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !path.starts_with("\\\\") && !path.starts_with("//") {
            return;
        }
        // 공유 루트(\\host\share)까지만 — 하위 폴더까지 훑을 필요는 없다.
        let norm = path.replace('/', "\\");
        let parts: Vec<&str> = norm.trim_start_matches('\\').split('\\').filter(|s| !s.is_empty()).collect();
        if parts.len() < 2 {
            return;
        }
        let share = format!("\\\\{}\\{}", parts[0], parts[1]);
        let started = std::time::Instant::now();
        // metadata 한 번이면 세션이 선다(디렉터리 열거보다 훨씬 가볍다).
        let ok = std::fs::metadata(&share).is_ok();
        eprintln!(
            "[prewarm] {} ok={} {}ms",
            share,
            ok,
            started.elapsed().as_millis()
        );
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))
}

fn enumerate_dir(path: &str, dirs_only: bool) -> Result<Vec<FileEntry>, String> {
    {
        let started = std::time::Instant::now();
        // 베어 UNC 서버 루트(\\host)는 read_dir 로 열 수 없으므로 공유 목록을
        // 네트워크 API 로 열거한다(Windows 탐색기가 \\host 입력 시 보이는 것).
        #[cfg(windows)]
        if let Some(server) = unc_server_root(path) {
            return enumerate_network_shares(&server);
        }
        // Opening `folder.` would list its sibling `folder` (Win32 normalisation), and actions on what
        // is shown would then reach other items than the ones listed.
        if file_safety::has_trailing_dot_or_space(Path::new(path)) {
            return Err(format!("이름 끝이 마침표나 공백인 폴더는 열 수 없습니다. 이름을 바꾼 뒤 여세요: {path}"));
        }
        let read_dir =
            fs::read_dir(path).map_err(|e| format!("Cannot read '{}': {}", path, e))?;
        let opened = started.elapsed();

        let mut entries = Vec::new();
        for item in read_dir {
            let item = match item {
                Ok(e) => e,
                Err(_) => continue,
            };
            let metadata = match item.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };

            let is_dir = metadata.is_dir();
            if dirs_only && !is_dir {
                continue; // 트리용 — 파일은 만들지도, 넘기지도 않는다.
            }

            let name = item.file_name().to_string_lossy().to_string();
            let entry_path = item.path();
            let path_str = entry_path.to_string_lossy().to_string();
            let size = if is_dir { 0 } else { metadata.len() };
            let modified = metadata
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs());
            let extension = if is_dir {
                None
            } else {
                entry_path
                    .extension()
                    .map(|e| e.to_string_lossy().to_lowercase())
            };

            let is_hidden = {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
                    metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
                }
                #[cfg(not(windows))]
                {
                    name.starts_with('.')
                }
            };

            entries.push(FileEntry {
                name,
                path: path_str,
                is_dir,
                size,
                modified,
                extension,
                is_hidden,
            });
        }

        // 느린 열거만 로그로 남긴다(정상 경로는 조용히). open 이 크면 SMB 세션
        // 설정 비용, walk 이 크면 항목별 왕복 — 느려졌다는 제보가 오면 이 줄로
        // 어느 쪽인지 바로 가른다.
        let total = started.elapsed();
        if total.as_millis() >= 200 {
            eprintln!(
                "[list_dir] SLOW {} n={} dirs_only={} open={}ms walk={}ms total={}ms",
                path,
                entries.len(),
                dirs_only,
                opened.as_millis(),
                total.saturating_sub(opened).as_millis(),
                total.as_millis()
            );
        }

        // No server-side sort: JS owns ordering via Intl.Collator.
        Ok(entries)
    }
}

#[tauri::command]
pub fn get_parent_path(path: String) -> Option<String> {
    // Normalize separators and strip trailing backslash for UNC detection.
    let normalized: String = path.replace('/', "\\");
    let trimmed = normalized.trim_end_matches('\\');

    // UNC paths need special handling because std::path::Path::parent()
    // treats `\\server\share` as a prefix component and returns None.
    if trimmed.starts_with("\\\\") {
        // Strip the leading `\\` and split the rest on `\`.
        let rest = &trimmed[2..];
        let parts: Vec<&str> = rest.split('\\').filter(|s| !s.is_empty()).collect();
        return match parts.len() {
            0 => None, // bare `\\` → 내 PC
            1 => None, // `\\server` → 내 PC (top-level server has no parent in our nav)
            2 => {
                // `\\server\share` → go up to `\\server`
                Some(format!("\\\\{}", parts[0]))
            }
            _ => {
                // `\\server\share\a\b\...` → drop the last component
                let parent_parts = &parts[..parts.len() - 1];
                Some(format!("\\\\{}", parent_parts.join("\\")))
            }
        };
    }

    let p = Path::new(&path);
    let parent = p.parent()?;
    let s = parent.to_string_lossy().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Cheap directory-state fingerprint: `mtime_millis-entry_count`. The
/// frontend polls this every couple seconds and reloads when it changes —
/// catches files added/removed by other apps without the cost of a full
/// `list_directory` call. Mtime alone can miss same-second bursts on NTFS,
/// hence the count component.
///
/// **Performance cap (5000 entries):** counting walks every dir entry
/// (~1 syscall per file on NTFS), which on a `node_modules`-sized folder
/// adds tens of milliseconds per poll. Past the cap we short-circuit with a
/// sentinel `many` token and fall back to mtime-only change detection.
/// That misses same-second additions inside huge directories — an
/// acceptable trade since (a) those are rare in normal user workflows and
/// (b) F5 still triggers a full reload.
/// UNC(`\\server\share`) 이거나 네트워크 드라이브로 매핑된 문자(GetDriveTypeW 가
/// DRIVE_REMOTE)면 true. 네트워크 경로에서만 비용이 큰 작업을 피하는 데 쓴다.
#[cfg(windows)]
fn is_network_path(path: &str) -> bool {
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;
    // DRIVE_REMOTE(=4)는 windows 크레이트에서 Win32::System::WindowsProgramming
    // 에 있어 그 feature 를 더 켜야 한다 — 값이 고정된 단순 상수라 직접 둔다.
    const DRIVE_REMOTE: u32 = 4;
    let p = path.replace('/', "\\");
    if p.starts_with("\\\\") {
        return true;
    }
    let bytes = p.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        let root: Vec<u16> = format!("{}:\\\0", p.chars().next().unwrap_or('C'))
            .encode_utf16()
            .collect();
        return unsafe { GetDriveTypeW(windows::core::PCWSTR(root.as_ptr())) } == DRIVE_REMOTE;
    }
    false
}

#[tauri::command]
pub async fn dir_signature(path: String) -> Result<String, String> {
    // 2초마다(패널마다) 폴링되는 명령이라 반드시 블로킹 스레드로 — 동기 명령이면
    // 메인 스레드를 점유해 디렉터리가 클수록 창 이동/UI 가 주기적으로 멈춘다.
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        const COUNT_CAP: usize = 5000;
        let p = Path::new(&path);
        if !p.is_dir() {
            return Ok(String::new());
        }
        let mtime = fs::metadata(p)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);

        // 네트워크 경로(NAS/SMB)에서는 항목 수를 세지 않는다 — 세려면 폴더를
        // 통째로 재열거해야 하는데, SMB 에서는 그게 네트워크 왕복이라 2초마다
        // 반복하면 최초 로딩·썸네일 요청과 대역을 다투며 탐색기보다 훨씬 느리게
        // 느껴진다. mtime 만으로도 파일 추가/삭제는 대부분 잡히고, 놓치는
        // 같은-초 변경은 F5 로 커버된다(로컬 디스크는 종전대로 count 포함).
        #[cfg(windows)]
        if is_network_path(&path) {
            return Ok(format!("{}-net", mtime));
        }

        let iter = fs::read_dir(p).map_err(|e| e.to_string())?;
        let mut count: usize = 0;
        for _ in iter {
            count += 1;
            if count > COUNT_CAP {
                return Ok(format!("{}-many", mtime));
            }
        }
        Ok(format!("{}-{}", mtime, count))
    })
    .await
    .map_err(|e| format!("join: {}", e))?
}

/// Windows `CreateFile` share flags. We open the source with all three so
/// copies succeed even when another process has the file open exclusively
/// for write (e.g. an editor, antivirus scan, OneDrive sync).
#[cfg(windows)]
const FILE_SHARE_READ: u32 = 0x00000001;
#[cfg(windows)]
const FILE_SHARE_WRITE: u32 = 0x00000002;
#[cfg(windows)]
const FILE_SHARE_DELETE: u32 = 0x00000004;
/// `ERROR_SHARING_VIOLATION` — Windows raw error code returned when the open
/// is rejected because of incompatible sharing modes. Worth a quick retry —
/// often it's a transient lock from indexers / AV.
#[cfg(windows)]
const SHARING_VIOLATION: i32 = 32;

fn is_transient_copy_error(e: &std::io::Error) -> bool {
    use std::io::ErrorKind;
    e.kind() == ErrorKind::PermissionDenied
        || e.kind() == ErrorKind::WouldBlock
        || (cfg!(windows) && e.raw_os_error() == Some(SHARING_VIOLATION))
}

fn copy_file_share_aware(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::io;
    use std::io::Write;

    // Primary path: std `fs::copy` wraps Windows `CopyFileExW`, which preserves
    // attributes, alternate data streams, and timestamps. Try that first.
    match fs::copy(src, dst) {
        Ok(_) => return Ok(()),
        Err(e) if is_transient_copy_error(&e) => {
            // Fall through to the manual share-mode-permissive copy below.
        }
        Err(e) => return Err(e),
    }

    // Sharing-violation fallback: re-open the source with `FILE_SHARE_READ |
    // FILE_SHARE_WRITE | FILE_SHARE_DELETE` so editors / AV / indexers that
    // hold the file open can't block us. Stream via 256 KB Buf{Reader,Writer}
    // — std `io::copy` uses BufReader's capacity, so we issue ~32× fewer
    // syscalls than the default 8 KB. Retry a few times with backoff for
    // genuinely transient cases (e.g. AV scanning a brand-new file).
    const COPY_BUFFER: usize = 256 * 1024;
    let attempt = || -> io::Result<()> {
        #[cfg(windows)]
        let src_file = {
            use std::os::windows::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
                .open(src)?
        };
        #[cfg(not(windows))]
        let src_file = fs::File::open(src)?;

        let dst_file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(dst)?;
        let mut reader = io::BufReader::with_capacity(COPY_BUFFER, src_file);
        let mut writer = io::BufWriter::with_capacity(COPY_BUFFER, dst_file);
        io::copy(&mut reader, &mut writer)?;
        writer.flush()?;
        Ok(())
    };

    let mut delay_ms = 100u64;
    for _ in 0..3 {
        match attempt() {
            Ok(()) => return Ok(()),
            Err(e) if is_transient_copy_error(&e) => {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                delay_ms *= 3;
            }
            Err(e) => return Err(e),
        }
    }
    attempt()
}

/// Count the leaf files that `copy_path_inner` would actually copy for a
/// given source path. Mirrors the symlink-skip and dir-recursion logic so
/// the totals match what the copy loop will process.
fn count_files(path: &Path, is_top: bool) -> usize {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(_) => return 0,
    };
    if !is_top && meta.file_type().is_symlink() {
        return 0; // mirrors copy_path_inner skip
    }
    if path.is_dir() {
        match std::fs::read_dir(path) {
            Ok(rd) => rd
                .filter_map(|e| e.ok())
                .map(|e| count_files(&e.path(), false))
                .sum(),
            Err(_) => 0,
        }
    } else {
        1
    }
}

#[cfg(test)]
fn copy_path(src: &Path, dst: &Path) -> std::io::Result<()> {
    // Top-level entry: follow the symlink (the user explicitly picked it).
    let mut skipped_symlinks = 0u32;
    copy_path_inner(src, dst, true, &mut |_p| Ok(()), &mut skipped_symlinks, &|| Ok(()))
}

/// Recursive worker. `is_top` controls whether to follow a symlink at `src`:
///   - top:  yes (user selected the link, expects content)
///   - else: no — refuses to descend into linked dirs. Protects against (a)
///     symlink cycles, (b) Windows junctions that loop back to ancestors,
///     and (c) surprise writes outside the visible tree. The link is
///     simply skipped (not recreated either — duplicating reparse points
///     needs admin/dev-mode and isn't worth the complexity for now).
/// `on_file` is called with `src` immediately after each successful leaf-file
/// copy; returning `Err` aborts the recursion immediately (used for cancel).
fn copy_path_inner(
    src: &Path,
    dst: &Path,
    is_top: bool,
    on_file: &mut dyn FnMut(&Path) -> std::io::Result<()>,
    skipped_symlinks: &mut u32,
    check_cancel: &dyn Fn() -> std::io::Result<()>,
) -> std::io::Result<()> {
    check_cancel()?;
    let meta = fs::symlink_metadata(src)?;
    if !is_top && meta.file_type().is_symlink() {
        // 재귀 복사는 링크를 재생성하지 않고 건너뛴다(관리자 권한 필요 —
        // 지금은 구현 안 함). 호출부가 이 개수를 보고 "완전한 복사"가 아님을
        // 판단해야 한다 — 특히 move_items 크로스 드라이브 폴백이 이 값을
        // 0 인지 확인한 뒤에만 원본을 삭제한다(안 그러면 링크가 담긴 원본
        // 폴더를 지워 링크 자체가 영구 소실됐다).
        *skipped_symlinks += 1;
        return Ok(());
    }
    if src.is_dir() {
        fs::create_dir_all(dst)?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            // `report.` would be read as its sibling `report`.
            if file_safety::has_trailing_dot_or_space(Path::new(&entry.file_name())) {
                return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, format!(
                    "이름이 마침표나 공백으로 끝나는 항목이 있어 복사할 수 없습니다. 이름을 먼저 바꿔 주세요: {}",
                    entry.path().display())));
            }
            let child_dst = dst.join(entry.file_name());
            // A case-sensitive folder can hold `a.txt` and `A.txt`: one copy would overwrite the other,
            // and a move would then delete both sources.
            if file_transfer::exists(&child_dst)? {
                return Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, format!(
                    "대소문자만 다른 이름의 항목이 있어 복사할 수 없습니다: {}", entry.path().display())));
            }
            copy_path_inner(&entry.path(), &child_dst, false, on_file, skipped_symlinks, check_cancel)?;
        }
    } else {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        copy_file_share_aware(src, dst)?;
        on_file(src)?;
    }
    Ok(())
}

/// A move fallback must be a complete copy before its source may be removed.
fn copy_for_paste(
    src: &Path, dst: &Path, moving: bool,
    on_file: &mut dyn FnMut(&Path) -> std::io::Result<()>,
    check_cancel: &dyn Fn() -> std::io::Result<()>,
) -> std::io::Result<()> {
    let mut skipped = 0;
    copy_path_inner(src, dst, true, on_file, &mut skipped, check_cancel)?;
    if moving && skipped > 0 {
        return Err(std::io::Error::new(std::io::ErrorKind::Unsupported,
            format!("다른 드라이브로 이동할 수 없는 심볼릭 링크/정션이 {}개 있어 작업을 중단했습니다. 원본과 기존 대상을 보존했습니다.", skipped)));
    }
    Ok(())
}

/// Two paths refer to the same file/folder. Uses `canonicalize` so paths that
/// differ only by `.\\` segments or symlink hops still compare equal. Falls
/// back to literal string equality if canonicalization fails (e.g. one side
/// doesn't yet exist on disk).
fn same_filesystem_node(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => a == b,
    }
}

/// `child` lies inside (or equals) `ancestor`. Used to refuse copies/moves of
/// a folder into itself or one of its descendants, which would otherwise
/// recurse forever.
fn is_within(child: &Path, ancestor: &Path) -> bool {
    let c = child.canonicalize().unwrap_or_else(|_| child.to_path_buf());
    let a = ancestor.canonicalize().unwrap_or_else(|_| ancestor.to_path_buf());
    c.starts_with(&a)
}

/// Pick the next non-colliding path for a paste. Mirrors Windows Explorer:
/// - Same-folder paste appends `" - 복사본"`, then `" - 복사본 (2)"`, …
/// - Cross-folder collision appends `" (2)"`, `" (3)"`, …
/// - No collision returns `dst` unchanged.
fn next_available_name(src: &Path, dst: &Path) -> std::io::Result<PathBuf> {
    next_available_name_until(src, dst, 10_000)
}

fn next_available_name_until(src: &Path, dst: &Path, limit: u32) -> std::io::Result<PathBuf> {
    if !file_transfer::exists(dst)? {
        return Ok(dst.to_path_buf());
    }
    let parent = match dst.parent() {
        Some(p) => p.to_path_buf(),
        None => return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "Missing destination parent")),
    };
    let stem = dst
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = dst
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let same_folder = match src.parent() {
        Some(sp) => same_filesystem_node(sp, &parent),
        None => false,
    };
    let make = |suffix: &str| parent.join(format!("{}{}{}", stem, suffix, ext));

    if same_folder {
        let first = make(" - 복사본");
        if !file_transfer::exists(&first)? {
            return Ok(first);
        }
        for n in 2..limit {
            let cand = make(&format!(" - 복사본 ({})", n));
            if !file_transfer::exists(&cand)? {
                return Ok(cand);
            }
        }
    } else {
        for n in 2..limit {
            let cand = make(&format!(" ({})", n));
            if !file_transfer::exists(&cand)? {
                return Ok(cand);
            }
        }
    }
    Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "Available duplicate names exhausted"))
}

/// Pre-scan: returns the absolute paths in `destination` that would collide
/// with a same-folder-paste of `sources`. Same-folder pastes are excluded —
/// they're treated as duplicate-creation (`복사본` suffix) rather than
/// conflict, matching Windows Explorer.
#[tauri::command]
pub async fn find_paste_conflicts(sources: Vec<String>, destination: String) -> Vec<String> {
    // 붙여넣기 직전 대상 경로마다 exists/is_dir 를 조회 — 대상이 느린 네트워크면
    // 그만큼 멈추므로 블로킹 스레드로 옮긴다.
    tauri::async_runtime::spawn_blocking(move || {
    let dest_path = Path::new(&destination);
    let mut conflicts = Vec::new();
    for src_str in &sources {
        let src = Path::new(src_str);
        if let Some(sp) = src.parent() {
            if same_filesystem_node(sp, dest_path) {
                continue;
            }
        }
        if let Some(name) = src.file_name() {
            let dst = dest_path.join(name);
            // 대상에 같은 이름이 있으면 타입(파일/폴더) 무관하게 충돌로 본다 —
            // copy_items 의 resolve_destination 과 동일 판정(!same_folder && dst.exists()).
            // (이전엔 src.is_dir()==dst.is_dir() 타입 검사를 추가로 걸어, 그 검사에
            //  걸리는 충돌은 여기서 감지 실패 → 프롬프트 없이 copy_items 가 자동 " (2)"
            //  복사본을 만들었다. 외부 탐색기 복사→붙여넣기 포함 모든 동명 충돌을
            //  붙여넣기 전에 사용자에게 묻도록 정렬. 타입이 다른 동명도 Windows 처럼
            //  묻고, 덮어쓰기 선택의 책임은 사용자에게 둔다.)
            if file_transfer::exists(&dst).unwrap_or(true) {
                conflicts.push(dst.to_string_lossy().into_owned());
            }
        }
    }
    conflicts
    })
    .await
    .unwrap_or_default()
}

fn emit_progress(
    app: Option<&AppHandle>,
    progress_id: Option<&str>,
    payload: PasteProgress,
) {
    if let (Some(app), Some(id)) = (app, progress_id) {
        let _ = app.emit(&format!("paste:progress:{}", id), payload);
    }
}

/// Resolve the final destination for one item according to `mode`. Returns
/// `Ok(None)` when the item should be skipped, otherwise the path to write.
fn resolve_destination(
    src: &Path,
    dest_dir: &Path,
    mode: ConflictMode,
) -> std::io::Result<Option<PathBuf>> {
    let name = src.file_name().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "missing filename")
    })?;
    let dst = dest_dir.join(name);
    let same_folder = src.parent().is_some_and(|parent| same_filesystem_node(parent, dest_dir));
    if same_folder {
        // Same-folder paste is duplicate-creation regardless of mode.
        return next_available_name(src, &dst).map(Some);
    }
    if !file_transfer::exists(&dst)? {
        return Ok(Some(dst));
    }
    match mode {
        ConflictMode::Rename => next_available_name(src, &dst).map(Some),
        ConflictMode::Skip => Ok(None),
        ConflictMode::Replace => {
            // dst 를 지우기 전에, dst 가 src 자신이거나 src 를 담고 있는
            // 조상 폴더가 아닌지 확인한다. 예: C:\A\A 를 C:\ 에 붙여넣으면
            // dst=C:\A(이미 존재) 인데 이 안에 원본 src=C:\A\A 가 들어있다 —
            // 이 검사 없이 remove_dir_all(dst) 를 하면 원본까지 함께 영구
            // 삭제되고, 그 뒤 복사는 원본이 사라져 실패한다.
            if is_within(src, &dst) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    format!(
                        "'{}' 항목을 덮어쓰면 그 안의 원본 '{}' 항목도 함께 삭제됩니다",
                        dst.display(),
                        src.display()
                    ),
                ));
            }
            Ok(Some(dst))
        }
    }
}

#[tauri::command]
pub async fn copy_items(
    app: AppHandle, sources: Vec<String>, destination: String,
    mode: Option<String>, progress_id: Option<String>,
) -> Result<Vec<String>, String> {
    paste_items(app, sources, destination, mode, progress_id, false).await
}

#[tauri::command]
pub async fn move_items(
    app: AppHandle, sources: Vec<String>, destination: String,
    mode: Option<String>, progress_id: Option<String>,
) -> Result<Vec<String>, String> {
    paste_items(app, sources, destination, mode, progress_id, true).await
}

async fn paste_items(
    app: AppHandle, sources: Vec<String>, destination: String,
    mode: Option<String>, progress_id: Option<String>, moving: bool,
) -> Result<Vec<String>, String> {
    let conflict_mode = ConflictMode::parse(mode.as_deref());
    let registration = CancelRegistration::new(progress_id.clone());
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<String>, String> {
        // Owned by the task: every early return and unwind releases registration.
        let registration = registration;
        let check_cancel = || -> std::io::Result<()> {
            if registration.token.as_ref().is_some_and(|c| c.load(Ordering::Acquire)) {
                Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "Cancelled"))
            } else { Ok(()) }
        };
        let dest_path = Path::new(&destination);
        if !dest_path.is_dir() {
            return Err(format!("Destination is not a directory: {}", destination));
        }
        // Copy APIs normalise names: `report.` would copy `report`, and a move would then delete it.
        if let Some(bad) = sources.iter().find(|s| file_safety::has_trailing_dot_or_space(Path::new(s))) {
            return Err(format!("이름이 마침표나 공백으로 끝나는 항목(또는 그런 폴더 안의 항목)은 복사·이동할 수 없습니다. 이름을 먼저 바꿔 주세요: {bad}"));
        }
        // A drop on `folder.` would land in `folder`.
        file_safety::refuse_trailing_dot_or_space([destination.as_str()])?;
        let grand_total = sources.iter().map(|s| count_files(Path::new(s), true)).sum::<usize>().max(1);
        let progress = |done, current: String, cancelled| {
            emit_progress(Some(&app), progress_id.as_deref(), PasteProgress {
                files_done: done, files_total: grand_total, current, cancelled,
            });
        };
        progress(0, String::new(), false);
        let mut done = 0usize;
        let mut last_emit = std::time::Instant::now();
        // Final paths in the destination (after any " (2)" rename), so the UI can select what was pasted.
        let mut pasted: Vec<String> = Vec::with_capacity(sources.len());
        for src_str in &sources {
            if let Err(e) = check_cancel() {
                progress(done, src_str.clone(), true);
                return Err(e.to_string());
            }
            let src = Path::new(src_str);
            if !file_transfer::exists(src).map_err(|e| e.to_string())? {
                return Err(format!("원본 항목이 더 이상 없습니다(이미 옮겨졌거나 삭제됨): {}", src_str));
            }
            let name = src.file_name().ok_or_else(|| format!("Invalid source path: {}", src_str))?;
            let source_count = count_files(src, true);
            if moving && same_filesystem_node(src, &dest_path.join(name)) {
                done += source_count;
                progress(done, src_str.clone(), false);
                pasted.push(dest_path.join(name).to_string_lossy().into_owned());
                continue;
            }
            if src.is_dir() && is_within(dest_path, src) {
                return Err(format!("Can't transfer folder '{}' into itself or a descendant", src_str));
            }
            let final_dst = match resolve_destination(src, dest_path, conflict_mode)
                .map_err(|e| format!("Resolve error for '{}': {}", src_str, e))? {
                Some(path) => path,
                None => { done += source_count; continue; }
            };
            let mut on_file = |path: &Path| -> std::io::Result<()> {
                check_cancel()?;
                done += 1;
                if last_emit.elapsed() >= std::time::Duration::from_millis(80) || done == grand_total {
                    progress(done, path.to_string_lossy().into_owned(), false);
                    last_emit = std::time::Instant::now();
                }
                Ok(())
            };
            let mut copy = |source: &Path, target: &Path| {
                copy_for_paste(source, target, moving, &mut on_file, &check_cancel)
            };
            // Duplicate names are always no-clobber, even in Replace mode.
            let replace = conflict_mode == ConflictMode::Replace && final_dst == dest_path.join(name);
            match file_transfer::transfer(src, &final_dst, replace, moving, &check_cancel, &mut copy) {
                Ok(renamed) => {
                    if renamed { done += source_count; }
                    pasted.push(final_dst.to_string_lossy().into_owned());
                    // Publish only committed moves, including completed items
                    // when a later item fails or the operation is cancelled.
                    if moving {
                        let _ = app.emit("explorer:path-moved", serde_json::json!({
                            "oldPath": src_str, "newPath": final_dst.to_string_lossy()
                        }));
                    }
                    progress(done, src_str.clone(), false);
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {
                    progress(done, src_str.clone(), true);
                    return Err("Cancelled".to_string());
                }
                Err(e) => return Err(format!("Transfer error for '{}': {}", src_str, e)),
            }
        }
        progress(grand_total, String::new(), false);
        Ok(pasted)
    }).await.map_err(|e| format!("join: {}", e))?
}

/// Frontend cancels an in-flight paste by progress id; the long-running task
/// notices at the next file boundary and aborts.
#[tauri::command]
pub fn cancel_paste(progress_id: String) {
    if let Some(token) = cancel_registry().lock().unwrap().get(&progress_id) {
        token.store(true, Ordering::Release);
    }
}

/// Size of everything inside a folder, for the Properties dialog. The totals are the result; while
/// it runs, the totals so far go out about every 100 ms as `folder-size:progress:{request_id}`.
/// `cancel_folder_size(request_id)` stops it at the next entry, with the error "Cancelled".
#[tauri::command]
pub async fn measure_folder(app: AppHandle, path: String, request_id: String) -> Result<folder_size::FolderSize, String> {
    let registration = CancelRegistration::new(Some(request_id.clone()));
    tauri::async_runtime::spawn_blocking(move || {
        let event = format!("folder-size:progress:{}", request_id);
        let mut last_emit = std::time::Instant::now();
        measure_registered(&registration, Path::new(&path), &mut |total| {
            if last_emit.elapsed() >= std::time::Duration::from_millis(100) {
                let _ = app.emit(&event, *total);
                last_emit = std::time::Instant::now();
            }
        })
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

fn measure_registered(
    registration: &CancelRegistration, path: &Path,
    on_progress: &mut dyn FnMut(&folder_size::FolderSize),
) -> Result<folder_size::FolderSize, String> {
    let check_cancel = || -> std::io::Result<()> {
        if registration.token.as_ref().is_some_and(|token| token.load(Ordering::Acquire)) {
            Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "Cancelled"))
        } else { Ok(()) }
    };
    folder_size::measure(path, &check_cancel, on_progress).map_err(|e| {
        if e.kind() == std::io::ErrorKind::Interrupted { "Cancelled".to_string() } else { e.to_string() }
    })
}

/// Unlike `cancel_paste`, this also marks an id that is not registered yet: closing the dialog right
/// after opening it can send the cancel before the measuring task has started. A cancel that comes
/// after the task finished leaves its small entry in the registry (the dialog only cancels a
/// measurement it has not seen finish, so that takes a close in the same instant).
#[tauri::command]
pub fn cancel_folder_size(request_id: String) {
    cancel_token(&request_id).store(true, Ordering::Release);
}

#[tauri::command]
pub async fn delete_items(paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
    let targets = file_safety::validate_delete_paths(&paths)?;
    for (p, target) in paths.iter().zip(&targets) {
        file_transfer::remove_entry(target).map_err(|e| format!("삭제 오류: {p}: {e}"))?;
    }
    Ok(())
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

/// Maps a `SHFileOperationW` non-zero result to a Korean message. Codes
/// come from Windows SDK's `shellapi.h` (`DE_*` family). Unknown codes
/// fall back to the raw hex.
#[cfg(windows)]
fn humanize_shfileop_error(code: i32) -> String {
    match code {
        0x71 => "같은 파일이에요".to_string(),
        0x74 => "루트 디렉토리는 삭제할 수 없어요".to_string(),
        0x75 => "취소되었어요".to_string(),
        0x78 => "원본에 접근할 수 없어요 (다른 프로그램이 잠그고 있거나 권한 부족)".to_string(),
        0x79 => "경로가 너무 깊어요".to_string(),
        0x7C => "잘못된 경로예요".to_string(),
        0x81 => "파일 이름이 너무 길어요".to_string(),
        0x85 => "파일이 휴지통에 넣기엔 너무 커요. Shift+Delete로 영구 삭제하세요.".to_string(),
        0x86 | 0x87 | 0x88 => "원본이 CD/DVD라 휴지통으로 이동할 수 없어요".to_string(),
        // 0x10000 bit set = error originated on destination (rare for delete).
        c if c & 0x10000 != 0 => format!("대상 위치 오류 (0x{:X})", c),
        c => format!("휴지통 이동 오류 (코드 0x{:X})", c),
    }
}

/// 휴지통 이동 결과. status: "ok"(전부 이동) | "partial"(일부만) | "cancelled"(사용자가
/// 취소 — 아무것도 안 됨) | "refused"(시작 전에 거절 — 아무것도 안 됨) | "failed"(오류).
/// can_permanent: 실패 시 영구 삭제 폴백이 합리적인지.
/// 잠긴/접근 불가 같은 일시적 실패는 false — 영구 삭제로 escalate 하면 위험하고 어차피 실패.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleOutcome {
    status: String,
    message: Option<String>,
    can_permanent: bool,
}

/// Moves items to the Recycle Bin (Windows only), falls back to permanent delete on other OSes.
#[tauri::command]
pub async fn recycle_items(paths: Vec<String>) -> Result<RecycleOutcome, String> {
    // 휴지통 이동은 네트워크/대용량에서 오래 걸릴 수 있어 블로킹 스레드로.
    // SHFileOperationW 는 (IFileOperation 과 달리) COM 초기화가 필요 없는 레거시
    // API라 워커 스레드에서 안전하게 호출된다.
    tauri::async_runtime::spawn_blocking(move || {
    let targets = file_safety::validate_delete_paths(&paths)?;
    // The shell normalises names, so recycling `report.` would take `report` instead.
    if targets.iter().any(|target| file_safety::has_trailing_dot_or_space(target)) {
        return Ok(RecycleOutcome {
            status: "refused".into(),
            message: Some("이름이 마침표나 공백으로 끝나는 항목(또는 그런 폴더 안의 항목)은 휴지통으로 보낼 수 없어 아무것도 옮기지 않았습니다. Shift+Delete로 영구 삭제하거나 이름을 바꾼 뒤 다시 시도하세요.".into()),
            can_permanent: true,
        });
    }
    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::UI::Shell::{SHFileOperationW, SHFILEOPSTRUCTW};

        // Double-null-terminated concatenation of all paths
        let mut wide_paths: Vec<u16> = Vec::new();
        for p in &paths {
            wide_paths.extend(OsStr::new(p).encode_wide());
            wide_paths.push(0);
        }
        wide_paths.push(0);

        let mut op: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
        op.wFunc = 3; // FO_DELETE
        op.pFrom = windows::core::PCWSTR(wide_paths.as_ptr());
        // FILEOP_FLAGS is #[repr(transparent)] over u16; 0x0040 = FOF_ALLOWUNDO
        op.fFlags = unsafe { std::mem::transmute(0x0040u16) };

        let result = unsafe { SHFileOperationW(&mut op) };
        if result != 0 {
            // 0x75 (DE_OPCANCELLED) → user clicked No on the shell's confirm
            // dialog: nothing was deleted.
            if result == 0x75 {
                return Ok(RecycleOutcome { status: "cancelled".into(), message: None, can_permanent: false });
            }
            return Ok(RecycleOutcome {
                status: "failed".into(),
                message: Some(humanize_shfileop_error(result)),
                // 0x78 = 원본 잠김/접근 불가(일시적). 영구 삭제로 escalate 하면 위험하고
                // 같은 이유로 어차피 실패하므로 폴백을 권하지 않는다.
                can_permanent: result != 0x78,
            });
        }
        // fAnyOperationsAborted: SHFileOperationW 가 0 을 반환했지만 사용자가 중간에
        // 중단 → 일부만 이동됨. "전부 삭제됨"으로 오인하지 않도록 partial 로 알린다.
        if op.fAnyOperationsAborted.as_bool() {
            return Ok(RecycleOutcome {
                status: "partial".into(),
                message: Some("일부 항목만 휴지통으로 옮겼어요 (나머지는 취소되었거나 건너뜀).".into()),
                can_permanent: false,
            });
        }
    }
    #[cfg(not(windows))]
    { return Err("이 플랫폼에서는 안전한 휴지통 이동을 지원하지 않습니다.".into()); }
    Ok(RecycleOutcome { status: "ok".into(), message: None, can_permanent: false })
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

#[tauri::command]
pub async fn rename_item(path: String, new_name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
    if path.contains('\0') { return Err("잘못된 경로입니다.".into()); }
    file_safety::validate_name(&new_name)?;
    let src = Path::new(&path);
    let parent = src
        .parent()
        .ok_or_else(|| format!("No parent for '{}'", path))?;
    // Inside `folder.` the rename would reach the item of the same name in `folder`.
    if file_safety::has_trailing_dot_or_space(parent) {
        return Err(format!("이름 끝이 마침표나 공백인 폴더 안의 항목은 이름을 바꿀 수 없습니다: {path}"));
    }
    let dst: PathBuf = parent.join(&new_name);
    if src == dst { return Ok(path); }
    file_transfer::rename_absent(src, &dst)
        .map_err(|e| format!("Rename error '{}' -> '{}': {}", path, new_name, e))?;
    Ok(dst.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

#[tauri::command]
pub async fn create_folder(parent: String, name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
    file_safety::create_unique(Path::new(&parent), &name, true)
        .map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

#[tauri::command]
pub async fn open_item(app: tauri::AppHandle, path: String) -> Result<(), String> {
    // async + spawn_blocking — 동기 명령은 메인(UI) 스레드에서 실행되는데,
    // 클라우드 가상 드라이브(구글 드라이브 G:\ 등)의 파일은 여는 순간
    // 네트워크에서 내려받으며(hydration) ShellExecute 가 수 초~수십 초
    // 블로킹될 수 있다 — 사진 더블클릭 한 번에 앱 전체가 멈추던 원인.
    tauri::async_runtime::spawn_blocking(move || {
        // The shell would open (or run) `notes.txt` for `notes.txt.`.
        file_safety::refuse_trailing_dot_or_space([path.as_str()])?;
        #[cfg(windows)]
        { let _ = app; return file_launch::open(Path::new(&path)); }
        #[cfg(not(windows))]
        {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_path(path, None::<&str>)
            .map_err(|e| e.to_string())
        }
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

#[tauri::command]
pub async fn create_file(parent: String, name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
    file_safety::create_unique(Path::new(&parent), &name, false)
        .map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

/// Sets the OS clipboard to a `CF_HDROP` file list so Explorer and remote
/// desktop sessions can paste the copied/cut files. When `cut` is true the
/// "Preferred DropEffect" format is set to DROPEFFECT_MOVE (2), otherwise
/// DROPEFFECT_COPY (1). Both formats match what Windows Explorer puts on the
/// clipboard for Ctrl+X / Ctrl+C respectively.
///
/// HGLOBAL ownership: after a successful `SetClipboardData` the system owns
/// the HGLOBAL and will free it when the clipboard is cleared — we must NOT
/// call `GlobalFree` on those handles. We only call `GlobalFree` on the error
/// path, before `SetClipboardData` is ever called for that handle.
///
/// The clipboard sequence number is remembered after every attempt, even a
/// failed one: the in-app clipboard is the newest until something else writes
/// the Windows clipboard (see `ClipboardFiles::replaced`).
#[tauri::command]
pub fn set_clipboard_files(paths: Vec<String>, cut: bool) -> Result<(), String> {
    let result = write_clipboard_files(paths, cut);
    #[cfg(windows)]
    OWN_CLIPBOARD_SEQUENCE.store(
        unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() },
        std::sync::atomic::Ordering::SeqCst,
    );
    result
}

/// Windows clipboard sequence number right after this app last wrote (or tried
/// to write) the clipboard. 0 = not written since start.
#[cfg(windows)]
static OWN_CLIPBOARD_SEQUENCE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

fn write_clipboard_files(paths: Vec<String>, cut: bool) -> Result<(), String> {
    // Explorer pasting `report.` would copy or move `report`. Refused here, so the caller still records
    // this attempt and an older Windows clipboard is not taken for the newest.
    file_safety::refuse_trailing_dot_or_space(paths.iter().map(String::as_str))?;
    #[cfg(windows)]
    {
        use std::mem::size_of;
        use windows::Win32::Foundation::{BOOL, GlobalFree};
        use windows::Win32::System::DataExchange::{
            CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW,
            SetClipboardData,
        };
        use windows::Win32::System::Memory::{
            GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE,
        };
        use windows::Win32::System::Ole::CF_HDROP;
        use windows::Win32::UI::Shell::DROPFILES;
        use windows::core::PCWSTR;

        // An empty list clears the clipboard — used after a cut is pasted so a
        // second paste does not replay paths that were already moved.
        if paths.is_empty() {
            unsafe {
                OpenClipboard(None).map_err(|e| format!("클립보드 열기 실패: {}", e))?;
                let result = EmptyClipboard().map_err(|e| format!("클립보드 초기화 실패: {}", e));
                let _ = CloseClipboard();
                return result;
            }
        }

        // Build the double-null-terminated UTF-16 path list.
        // Each path is encoded as UTF-16 followed by a single NUL u16.
        // A final extra NUL u16 terminates the whole list.
        let mut wide_paths: Vec<u16> = Vec::new();
        for p in &paths {
            wide_paths.extend(p.encode_utf16());
            wide_paths.push(0u16); // path terminator
        }
        wide_paths.push(0u16); // list terminator

        // Total allocation = DROPFILES header + wide path bytes.
        let header_size = size_of::<DROPFILES>();
        let paths_bytes = wide_paths.len() * size_of::<u16>();
        let total_bytes = header_size + paths_bytes;

        // SAFETY: GlobalAlloc with GMEM_MOVEABLE returns a handle; we lock it
        // to get a writable pointer, copy our data, then unlock. On error paths
        // before SetClipboardData we free the handle ourselves.
        let hglobal = unsafe {
            GlobalAlloc(GMEM_MOVEABLE, total_bytes)
                .map_err(|e| format!("클립보드 메모리 할당 실패: {}", e))?
        };

        // Lock → get raw pointer → write header + paths → unlock.
        let lock_ptr = unsafe { GlobalLock(hglobal) };
        if lock_ptr.is_null() {
            unsafe { let _ = GlobalFree(hglobal); }
            return Err("클립보드 메모리 잠금 실패".to_string());
        }
        unsafe {
            // Write DROPFILES header.
            let df_ptr = lock_ptr as *mut DROPFILES;
            (*df_ptr).pFiles = header_size as u32; // offset to first path
            (*df_ptr).pt.x = 0;
            (*df_ptr).pt.y = 0;
            (*df_ptr).fNC = BOOL(0);   // FALSE — coordinates are client-relative
            (*df_ptr).fWide = BOOL(1); // TRUE  — paths are UTF-16

            // Write path data immediately after the header.
            let paths_dst = (lock_ptr as *mut u8).add(header_size) as *mut u16;
            std::ptr::copy_nonoverlapping(wide_paths.as_ptr(), paths_dst, wide_paths.len());

            let _ = GlobalUnlock(hglobal);
        }

        // Open clipboard, empty it, then set CF_HDROP.
        // CloseClipboard is called on every exit path below.
        unsafe {
            OpenClipboard(None).map_err(|e| {
                let _ = GlobalFree(hglobal);
                format!("클립보드 열기 실패: {}", e)
            })?;
        }

        // EmptyClipboard frees any existing data; from this point the system
        // expects us to either set data or close the clipboard.
        if let Err(e) = unsafe { EmptyClipboard() } {
            unsafe { let _ = CloseClipboard(); }
            unsafe { let _ = GlobalFree(hglobal); }
            return Err(format!("클립보드 초기화 실패: {}", e));
        }

        // SetClipboardData — on success the system owns hglobal, do NOT free it.
        if let Err(e) = unsafe {
            SetClipboardData(CF_HDROP.0 as u32, windows::Win32::Foundation::HANDLE(hglobal.0))
        } {
            unsafe { let _ = CloseClipboard(); }
            unsafe { let _ = GlobalFree(hglobal); }
            return Err(format!("CF_HDROP 설정 실패: {}", e));
        }

        // Set "Preferred DropEffect": DROPEFFECT_MOVE=2 for cut, DROPEFFECT_COPY=1 for copy.
        let effect_name: Vec<u16> = "Preferred DropEffect\0".encode_utf16().collect();
        let fmt_id = unsafe {
            RegisterClipboardFormatW(PCWSTR(effect_name.as_ptr()))
        };
        if fmt_id != 0 {
            // Allocate 4-byte HGLOBAL for the u32 drop effect.
            let effect_val: u32 = if cut { 2 } else { 1 };
            if let Ok(heff) = unsafe { GlobalAlloc(GMEM_MOVEABLE, size_of::<u32>()) } {
                let ep = unsafe { GlobalLock(heff) };
                if !ep.is_null() {
                    unsafe {
                        *(ep as *mut u32) = effect_val;
                        let _ = GlobalUnlock(heff);
                    }
                    // Best-effort: ignore errors on secondary format.
                    // If SetClipboardData succeeds the system owns heff — do NOT free.
                    // If it fails we own heff and must free to avoid a leak.
                    if unsafe {
                        SetClipboardData(fmt_id, windows::Win32::Foundation::HANDLE(heff.0))
                    }.is_err() {
                        unsafe { let _ = GlobalFree(heff); }
                    }
                } else {
                    unsafe { let _ = GlobalFree(heff); }
                }
            }
        }

        unsafe { let _ = CloseClipboard(); }
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = (paths, cut);
        Err("Windows 전용 기능입니다".to_string())
    }
}

/// `get_clipboard_files` 결과 — 경로 목록 + 잘라내기/복사 의도.
/// `cut`=true 는 OS 클립보드의 "Preferred DropEffect" 보조 포맷이
/// DROPEFFECT_MOVE(2) 였다는 뜻(Explorer Ctrl+X, 또는 이 앱 자신의 잘라내기가
/// 마지막으로 클립보드를 쓴 경우). 그 포맷이 아예 없으면 copy 로 간주한다.
/// `replaced`=true 는 이 앱이 마지막으로 클립보드에 쓴(또는 쓰려던) 뒤 다른 프로그램이
/// 클립보드를 바꿨다는 뜻이다. 경로가 없어도 그렇다(원격 데스크톱 파일 복사는 CF_HDROP 없이
/// 가상 파일 형식만 올린다) — 이때 앱 안 클립보드의 옛 복사를 붙여넣으면 안 된다.
#[derive(serde::Serialize)]
pub struct ClipboardFiles {
    pub paths: Vec<String>,
    pub cut: bool,
    pub replaced: bool,
}

/// Reads the current OS clipboard and returns the file paths + cut/copy intent
/// when the clipboard contains a `CF_HDROP` (Explorer-style file copy/cut).
/// Returns an empty result when the clipboard holds no file data.
#[tauri::command]
pub fn get_clipboard_files() -> Result<ClipboardFiles, String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HGLOBAL;
        use windows::Win32::System::DataExchange::{
            CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable,
            OpenClipboard, RegisterClipboardFormatW,
        };
        use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
        use windows::Win32::System::Ole::CF_HDROP;
        use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
        use windows::core::PCWSTR;

        // Read before opening: rendering a delayed format below may bump the number.
        let replaced = unsafe { GetClipboardSequenceNumber() }
            != OWN_CLIPBOARD_SEQUENCE.load(std::sync::atomic::Ordering::SeqCst);

        unsafe {
            OpenClipboard(None).map_err(|e| format!("클립보드 열기 실패: {}", e))?;
        }

        // Check availability before GetClipboardData.
        let available = unsafe { IsClipboardFormatAvailable(CF_HDROP.0 as u32) }.is_ok();
        if !available {
            unsafe { let _ = CloseClipboard(); }
            return Ok(ClipboardFiles { paths: Vec::new(), cut: false, replaced });
        }

        let hdata = unsafe {
            GetClipboardData(CF_HDROP.0 as u32)
                .map_err(|e| {
                    let _ = CloseClipboard();
                    format!("클립보드 데이터 읽기 실패: {}", e)
                })?
        };

        // SAFETY: hdata is a valid HDROP because CF_HDROP was available and
        // GetClipboardData succeeded. The handle is owned by the clipboard —
        // we must not free it or hold it after CloseClipboard.
        let hdrop = HDROP(hdata.0);

        // 0xFFFFFFFF → query file count.
        let count = unsafe { DragQueryFileW(hdrop, 0xFFFF_FFFF, None) };

        let mut result = Vec::with_capacity(count as usize);
        for i in 0..count {
            // First call: get required buffer length (return value = chars excl. NUL).
            let needed = unsafe { DragQueryFileW(hdrop, i, None) } as usize;
            if needed == 0 {
                continue;
            }
            let mut buf = vec![0u16; needed + 1];
            let written = unsafe {
                DragQueryFileW(hdrop, i, Some(buf.as_mut_slice()))
            } as usize;
            if written == 0 {
                continue;
            }
            let s = String::from_utf16_lossy(&buf[..written]);
            if !s.is_empty() {
                result.push(s.to_owned());
            }
        }

        // "Preferred DropEffect" — set_clipboard_files 가 잘라내기 시 써 두는
        // 보조 포맷(DROPEFFECT_MOVE=2)을 읽는다. Explorer 도 Ctrl+X 시 같은
        // 포맷을 쓰므로, 경로 집합이 이전과 같아도 이 값이 바뀌었으면 그
        // 사이 외부(또는 이 앱)에서 의도가 다시 바뀐 것 — 프론트가 이걸로
        // "OS 쪽이 최신"을 판단해 잘라내기한 파일을 복사로 착각해 이동시키던
        // 문제를 해결한다.
        let mut cut = false;
        let effect_name: Vec<u16> = "Preferred DropEffect\0".encode_utf16().collect();
        let fmt_id = unsafe { RegisterClipboardFormatW(PCWSTR(effect_name.as_ptr())) };
        if fmt_id != 0 && unsafe { IsClipboardFormatAvailable(fmt_id) }.is_ok() {
            if let Ok(heff) = unsafe { GetClipboardData(fmt_id) } {
                let hglobal = HGLOBAL(heff.0);
                let ptr = unsafe { GlobalLock(hglobal) };
                if !ptr.is_null() {
                    cut = unsafe { *(ptr as *const u32) } == 2;
                    unsafe { let _ = GlobalUnlock(hglobal); }
                }
            }
        }

        unsafe { let _ = CloseClipboard(); }
        return Ok(ClipboardFiles { paths: result, cut, replaced });
    }
    #[cfg(not(windows))]
    {
        Ok(ClipboardFiles { paths: Vec::new(), cut: false, replaced: false })
    }
}

// Thread-locals for IContextMenu2/3 subclassing.
// WndProc subclassing is the correct way to forward menu messages to
// IContextMenu3::HandleMenuMsg2 (preferred) / IContextMenu2::HandleMenuMsg so
// dynamic submenus (Send to, Open with, 7-Zip, Bandizip, TortoiseGit…) and
// owner-drawn items work correctly. Many third-party extensions populate their
// cascades lazily on WM_INITMENUPOPUP and expect the IContextMenu3 route —
// with only HandleMenuMsg some of them never fill, and Windows silently
// refuses to open an empty popup ("서브메뉴가 아예 안 펼쳐짐"). The menu must also
// stay alive until InvokeCommand returns (see shell_context_menu_impl).
#[cfg(windows)]
thread_local! {
    static SHELL_CTX2: std::cell::RefCell<Option<windows::Win32::UI::Shell::IContextMenu2>>
        = std::cell::RefCell::new(None);
    static SHELL_CTX3: std::cell::RefCell<Option<windows::Win32::UI::Shell::IContextMenu3>>
        = std::cell::RefCell::new(None);
    static SHELL_OLD_PROC: std::cell::Cell<isize> = std::cell::Cell::new(0);
    // Cached on first use; the main thread lives for the app lifetime so this is always valid.
    static DESKTOP_FOLDER: std::cell::RefCell<Option<windows::Win32::UI::Shell::IShellFolder>>
        = std::cell::RefCell::new(None);
}

#[cfg(windows)]
unsafe extern "system" fn shell_menu_proc(
    hwnd: windows::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR, WNDPROC,
    };
    if msg == WM_INITMENUPOPUP || msg == WM_MEASUREITEM || msg == WM_DRAWITEM || msg == WM_MENUCHAR {
        let mut handled = false;
        let mut lres = LRESULT(0);
        // IContextMenu3 우선 — HandleMenuMsg2 는 WM_MENUCHAR(키보드 니모닉)까지
        // 처리하고, 일부 확장은 이 경로로만 서브메뉴를 채운다.
        SHELL_CTX3.with(|c| {
            if let Ok(b) = c.try_borrow() {
                if let Some(cm3) = &*b {
                    handled = cm3.HandleMenuMsg2(msg, wparam, lparam, Some(&mut lres as *mut _)).is_ok();
                }
            }
        });
        // IContextMenu2 폴백. WM_MENUCHAR 는 HandleMenuMsg 로 결과를 돌려줄 수
        // 없으므로 제외(원래 wndproc 로 넘어감).
        if !handled && msg != WM_MENUCHAR {
            SHELL_CTX2.with(|c| {
                if let Ok(b) = c.try_borrow() {
                    if let Some(cm2) = &*b {
                        handled = cm2.HandleMenuMsg(msg, wparam, lparam).is_ok();
                    }
                }
            });
        }
        if handled {
            // 정석 호스트 규약: 확장이 처리한 메시지는 결과를 그대로 반환하고
            // 원래 wndproc 로 넘기지 않는다(owner-draw 결과 덮어쓰기 방지).
            return match msg {
                WM_MEASUREITEM | WM_DRAWITEM => LRESULT(1),
                WM_MENUCHAR => lres,
                _ => LRESULT(0), // WM_INITMENUPOPUP
            };
        }
    }
    let old: WNDPROC = std::mem::transmute(SHELL_OLD_PROC.with(|p| p.get()));
    CallWindowProcW(old, hwnd, msg, wparam, lparam)
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellMenuResult {
    acted: bool,
    favorite_action: Option<bool>,
    favorite_paths: Vec<String>,
    /// The picked command ran and failed (the menu itself was shown).
    invoke_error: Option<String>,
}

/// The user backed out of the command (delete → 아니요, UAC refused): not a failure.
#[cfg(windows)]
fn is_cancelled(error: &windows::core::Error) -> bool {
    error.code() == windows::Win32::Foundation::ERROR_CANCELLED.to_hresult()
}

fn favorite_verb(verb: &str) -> Option<bool> {
    if verb.eq_ignore_ascii_case("pintohome") { Some(true) }
    else if verb.eq_ignore_ascii_case("unpinfromhome") { Some(false) }
    else { None }
}

#[cfg(windows)]
unsafe fn shell_context_menu_impl(
    hwnd: windows::Win32::Foundation::HWND,
    paths: &[String],
) -> Result<ShellMenuResult, String> {
    // Empty selection is a programmer error / race (selection cleared between
    // right-click intent + menu invocation). Bail out cleanly so the unwrap
    // below on `parent_folder_opt` never trips.
    if paths.is_empty() {
        return Ok(ShellMenuResult::default());
    }
    // The shell parses `report.` as `report`: every command in that menu would hit the sibling.
    // Reported as `invoke_error` because the caller only logs an `Err`.
    if paths.iter().any(|p| file_safety::has_trailing_dot_or_space(Path::new(p))) {
        return Ok(ShellMenuResult {
            invoke_error: Some("이름이 마침표나 공백으로 끝나는 항목(또는 그런 폴더 안의 항목)은 Windows 메뉴를 열 수 없습니다. 메뉴의 명령이 이름이 비슷한 다른 항목에 적용될 수 있습니다. Shift+Delete로 영구 삭제하거나 이름을 바꾼 뒤 다시 시도하세요.".into()),
            ..ShellMenuResult::default()
        });
    }
    use windows::Win32::Foundation::POINT;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{
        IContextMenu, IContextMenu2, IContextMenu3, IShellFolder, SHBindToParent,
        SHGetDesktopFolder, CMF_EXPLORE, CMF_NORMAL, CMINVOKECOMMANDINFO,
        CMINVOKECOMMANDINFOEX, SEE_MASK_UNICODE, GCS_VERBW,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreatePopupMenu, DestroyMenu, GetCursorPos, SetWindowLongPtrW, TrackPopupMenu,
        GWLP_WNDPROC, TPM_RETURNCMD, TPM_RIGHTBUTTON,
    };
    use windows::core::{Interface, PCWSTR, PSTR};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    // Reuse the cached desktop IShellFolder — COM is already initialized on the main thread
    // by Tauri/WebView2, so we skip per-call CoInitializeEx/CoUninitialize entirely.
    let desktop: IShellFolder = DESKTOP_FOLDER.with(|c| -> windows::core::Result<IShellFolder> {
        let mut borrow = c.borrow_mut();
        if borrow.is_none() {
            *borrow = Some(SHGetDesktopFolder()?);
        }
        Ok(borrow.as_ref().unwrap().clone())
    }).map_err(|e| format!("SHGetDesktopFolder: {}", e))?;

    let mut abs_pidls: Vec<*mut ITEMIDLIST> = Vec::new();
    for p in paths {
        let wide: Vec<u16> = OsStr::new(p)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        desktop
            .ParseDisplayName(hwnd, None, PCWSTR(wide.as_ptr()), None, &mut pidl, std::ptr::null_mut())
            .map_err(|e| {
                for &ap in &abs_pidls { unsafe { CoTaskMemFree(Some(ap as *const _)); } }
                format!("ParseDisplayName '{}': {}", p, e)
            })?;
        abs_pidls.push(pidl);
    }

    let mut child_pidls: Vec<*mut ITEMIDLIST> = Vec::with_capacity(paths.len());
    let mut parent_folder_opt: Option<IShellFolder> = None;
    for &ap in &abs_pidls {
        let mut cp: *mut ITEMIDLIST = std::ptr::null_mut();
        let pf: IShellFolder = SHBindToParent(ap, Some(&mut cp)).map_err(|e| {
            for &ap2 in &abs_pidls { unsafe { CoTaskMemFree(Some(ap2 as *const _)); } }
            format!("SHBindToParent: {}", e)
        })?;
        if parent_folder_opt.is_none() { parent_folder_opt = Some(pf); }
        child_pidls.push(cp);
    }

    let parent_folder = parent_folder_opt.unwrap();
    let const_children: Vec<*const ITEMIDLIST> =
        child_pidls.iter().map(|&p| p as *const _).collect();

    let ctx_menu: IContextMenu = parent_folder
        .GetUIObjectOf(hwnd, &const_children, None)
        .map_err(|e| {
            for &ap in &abs_pidls { unsafe { CoTaskMemFree(Some(ap as *const _)); } }
            format!("GetUIObjectOf: {}", e)
        })?;

    let hmenu = CreatePopupMenu().map_err(|e| format!("CreatePopupMenu: {}", e))?;
    let base_id: u32 = 1;
    let _ = ctx_menu.QueryContextMenu(hmenu, 0, base_id, 0x7FFF, CMF_NORMAL | CMF_EXPLORE);

    let mut pt = POINT { x: 0, y: 0 };
    let _ = GetCursorPos(&mut pt);

    // Temporarily subclass hwnd so menu messages reach the extension chain —
    // WM_INITMENUPOPUP (populates "Send to", "Open with", shell-extension submenus),
    // WM_MEASUREITEM / WM_DRAWITEM (owner-drawn items from e.g. 7-Zip, Bandizip),
    // WM_MENUCHAR (keyboard mnemonics). IContextMenu3(HandleMenuMsg2) 우선,
    // 미지원 확장만 IContextMenu2 폴백.
    let cm3 = ctx_menu.cast::<IContextMenu3>().ok();
    // cm3 가 있어도 cm2 를 함께 저장 — HandleMenuMsg2 가 일부 메시지에서 Err 를
    // 돌려주는 확장에서도 proc 쪽 IContextMenu2 폴백이 실제로 동작하게 한다.
    let cm2 = ctx_menu.cast::<IContextMenu2>().ok();
    let subclassed = if cm3.is_some() || cm2.is_some() {
        SHELL_CTX3.with(|c| { *c.borrow_mut() = cm3; });
        SHELL_CTX2.with(|c| { *c.borrow_mut() = cm2; });
        let old = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, shell_menu_proc as *const () as isize);
        SHELL_OLD_PROC.with(|p| p.set(old));
        true
    } else {
        false
    };

    let cmd = TrackPopupMenu(
        hmenu, TPM_RETURNCMD | TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, None,
    ).0 as u32;

    // Menu messages are over once TrackPopupMenu returns, so the forwarding goes now.
    // The menu itself must outlive InvokeCommand, like Explorer does: items in
    // submenus filled on WM_INITMENUPOPUP (NanaZip, AI Explorer registry cascades,
    // "액세스 권한 부여", 보내기…) are looked up through the menu, and InvokeCommand
    // on a destroyed menu fails with E_FAIL (measured with a de-elevated probe).
    if subclassed {
        let old = SHELL_OLD_PROC.with(|p| p.get());
        SetWindowLongPtrW(hwnd, GWLP_WNDPROC, old);
        SHELL_CTX3.with(|c| { *c.borrow_mut() = None; });
        SHELL_CTX2.with(|c| { *c.borrow_mut() = None; });
    }

    let mut result = ShellMenuResult { acted: cmd > 0, ..Default::default() };
    let mut invoke_error = None;
    if cmd >= base_id {
        let verb_id = cmd - base_id;
        let mut verb = [0u16; 256];
        let action = if ctx_menu.GetCommandString(verb_id as usize, GCS_VERBW, None,
            PSTR(verb.as_mut_ptr() as *mut u8), verb.len() as u32).is_ok() {
            favorite_verb(&String::from_utf16_lossy(&verb[..verb.iter().position(|c| *c == 0).unwrap_or(verb.len())]))
        } else { None };
        let cwd = file_launch::working_directory(Path::new(&paths[0])).ok();
        let cwd: Vec<u16> = cwd.as_ref().map(|path| path.as_os_str().encode_wide().chain(Some(0)).collect()).unwrap_or_default();
        let mut ci: CMINVOKECOMMANDINFOEX = std::mem::zeroed();
        ci.cbSize = std::mem::size_of::<CMINVOKECOMMANDINFOEX>() as u32;
        ci.fMask = SEE_MASK_UNICODE; // SDK's CMIC_MASK_UNICODE alias.
        ci.hwnd = hwnd;
        ci.lpVerb = windows::core::PCSTR(verb_id as usize as *const u8);
        ci.lpVerbW = PCWSTR(verb_id as usize as *const u16);
        if !cwd.is_empty() { ci.lpDirectoryW = PCWSTR(cwd.as_ptr()); }
        ci.nShow = 1;
        match ctx_menu.InvokeCommand(&ci as *const _ as *const CMINVOKECOMMANDINFO) {
            Ok(()) => {
                result.favorite_action = action;
                if action.is_some() { result.favorite_paths = paths.iter().filter(|path| Path::new(path).is_dir()).cloned().collect(); }
            }
            Err(error) if is_cancelled(&error) => {}
            Err(error) => invoke_error = Some(format!("셸 명령 실행 실패: {error}")),
        }
    }
    DestroyMenu(hmenu).ok();

    for &ap in &abs_pidls { CoTaskMemFree(Some(ap as *const _)); }
    // A chosen command that failed is reported in the result, not as an error: an
    // error makes the caller show the app's own menu, as if the menu never opened.
    result.invoke_error = invoke_error;
    Ok(result)
}

/// 메인 스레드에서 클로저를 실행하고 **그 결과를 실제로 기다려** 돌려준다.
///
/// `run_on_main_thread` 는 비-메인 스레드에서 호출되면 이벤트를 큐에 넣고 즉시
/// 반환한다(tauri-runtime-wry `send_user_message`: 호출 스레드가 메인이 아니면
/// `proxy.send_event`). `#[tauri::command] async fn` 은 항상 tokio 워커에서
/// 실행되므로, 결과를 공유 뮤텍스에 담고 곧바로 읽던 기존 코드는 클로저가 돌기도
/// 전의 초기값을 읽었다 — 셸 메뉴의 "동작했음(새로고침 필요)" 플래그, 배경 메뉴의
/// `new-folder` 신호, 붙여넣기 성공/실패가 전부 무의미해졌던 원인.
///
/// 대기는 tokio 워커가 아니라 블로킹 스레드풀에서 한다 — 셸 메뉴는 모달이라
/// 사용자가 항목을 고를 때까지 몇 초~몇 분도 반환하지 않는다.
/// 클로저가 끝내 실행되지 않으면(앱 종료 등) 송신단이 drop 되어 recv 가 Err 를
/// 돌려주므로 무한 대기는 없다.
#[cfg(windows)]
async fn run_on_main_thread_result<T, F>(
    window: &tauri::WebviewWindow,
    f: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel::<T>();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(f());
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok())
        .await
        .map_err(|e| format!("작업 스레드 오류: {}", e))?
        .ok_or_else(|| "메인 스레드 작업이 완료되지 않았습니다".to_string())
}

#[tauri::command]
pub async fn show_shell_context_menu(
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<ShellMenuResult, String> {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let hwnd_val = hwnd.0 as isize;
        return run_on_main_thread_result(&window, move || unsafe {
            shell_context_menu_impl(
                windows::Win32::Foundation::HWND(hwnd_val as *mut _),
                &paths,
            )
        })
        .await?;
    }
    #[cfg(not(windows))]
    let _ = (window, paths);
    #[cfg(not(windows))]
    Ok(ShellMenuResult::default())
}

/// Pre-warms the Shell context menu pipeline for a single path.
/// Key insight: 7-Zip, Bandizip etc. register under HKCR\* (all files only, NOT folders).
/// Prewarming with a folder misses these entirely — must use a FILE path.
#[cfg(windows)]
unsafe fn prewarm_path(
    hwnd: windows::Win32::Foundation::HWND,
    desktop: &windows::Win32::UI::Shell::IShellFolder,
    target: &str,
) {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{IContextMenu, IShellFolder, SHBindToParent, CMF_EXPLORE, CMF_NORMAL};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::WindowsAndMessaging::{CreatePopupMenu, DestroyMenu};
    use windows::core::PCWSTR;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    let wide: Vec<u16> = OsStr::new(target).encode_wide().chain(std::iter::once(0)).collect();
    let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
    if desktop.ParseDisplayName(hwnd, None, PCWSTR(wide.as_ptr()), None, &mut pidl, std::ptr::null_mut()).is_err() {
        return;
    }
    let mut cp: *mut ITEMIDLIST = std::ptr::null_mut();
    let pf: IShellFolder = match SHBindToParent(pidl, Some(&mut cp)) {
        Ok(f) => f,
        Err(_) => { CoTaskMemFree(Some(pidl as *const _)); return; }
    };
    let children: Vec<*const ITEMIDLIST> = vec![cp as *const _];
    let ctx_result: windows::core::Result<IContextMenu> = pf.GetUIObjectOf(hwnd, &children, None);
    CoTaskMemFree(Some(pidl as *const _));
    if let Ok(ctx) = ctx_result {
        if let Ok(hmenu) = CreatePopupMenu() {
            let _ = ctx.QueryContextMenu(hmenu, 0, 1, 0x7FFF, CMF_NORMAL | CMF_EXPLORE);
            DestroyMenu(hmenu).ok();
        }
    }
}

/// Prewarms both file and folder extension DLLs so the first real right-click is instant.
#[cfg(windows)]
pub(super) unsafe fn prewarm_shell_impl(hwnd: windows::Win32::Foundation::HWND) {
    use windows::Win32::UI::Shell::{IShellFolder, SHGetDesktopFolder};

    let desktop = match DESKTOP_FOLDER.with(|c| -> windows::core::Result<IShellFolder> {
        let mut borrow = c.borrow_mut();
        if borrow.is_none() { *borrow = Some(SHGetDesktopFolder()?); }
        Ok(borrow.as_ref().unwrap().clone())
    }) {
        Ok(d) => d,
        Err(_) => return,
    };

    // FILE path → loads HKCR\* extensions (7-Zip, Bandizip, etc.) — this was the missing piece
    prewarm_path(hwnd, &desktop, "C:\\Windows\\notepad.exe");
    // FOLDER path → loads HKCR\Directory extensions
    prewarm_path(hwnd, &desktop, "C:\\Windows");
}

#[tauri::command]
pub async fn prewarm_shell(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let hwnd_val = hwnd.0 as isize;
        window.run_on_main_thread(move || unsafe {
            prewarm_shell_impl(windows::Win32::Foundation::HWND(hwnd_val as *mut _));
        }).map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    let _ = window;
    Ok(())
}

/// Shows the native Windows Shell background context menu for a folder
/// (empty-area right-click). Returns a string describing what the user did:
///   ""              — user dismissed the menu without picking anything
///   "acted"         — a shell verb was invoked normally (paste, 반디집,
///                     Git Bash, etc.) — caller should refresh the listing
///   "new-folder"    — user picked "새로 만들기 → 폴더". Skipped the shell
///                     InvokeCommand because that verb relies on Explorer's
///                     IShellView host. Caller should run its own folder-
///                     creation flow (inline rename UI included).
#[cfg(windows)]
unsafe fn shell_background_menu_impl(
    hwnd: windows::Win32::Foundation::HWND,
    folder_path: &str,
) -> Result<String, String> {
    file_launch::directory(Path::new(folder_path))?;
    use windows::Win32::Foundation::POINT;
    use windows::Win32::System::Com::{CoTaskMemFree, IBindCtx};
    use windows::Win32::UI::Shell::{
        IContextMenu, IContextMenu2, IContextMenu3, IShellFolder, SHGetDesktopFolder,
        CMF_EXPLORE, CMF_NORMAL,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreatePopupMenu, DestroyMenu, GetCursorPos, SetWindowLongPtrW, TrackPopupMenu,
        GWLP_WNDPROC, TPM_RETURNCMD, TPM_RIGHTBUTTON,
    };
    use windows::core::{Interface, PCWSTR};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    let desktop: IShellFolder = DESKTOP_FOLDER.with(|c| -> windows::core::Result<IShellFolder> {
        let mut borrow = c.borrow_mut();
        if borrow.is_none() {
            *borrow = Some(SHGetDesktopFolder()?);
        }
        Ok(borrow.as_ref().unwrap().clone())
    }).map_err(|e| format!("SHGetDesktopFolder: {}", e))?;

    let wide: Vec<u16> = OsStr::new(folder_path).encode_wide().chain(std::iter::once(0)).collect();
    let mut folder_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
    desktop
        .ParseDisplayName(hwnd, None, PCWSTR(wide.as_ptr()), None, &mut folder_pidl, std::ptr::null_mut())
        .map_err(|e| format!("ParseDisplayName: {}", e))?;

    let folder: IShellFolder = desktop
        .BindToObject(folder_pidl, None::<&IBindCtx>)
        .map_err(|e| {
            unsafe { CoTaskMemFree(Some(folder_pidl as *const _)); }
            format!("BindToObject: {}", e)
        })?;
    CoTaskMemFree(Some(folder_pidl as *const _));

    let ctx_menu: IContextMenu = folder
        .CreateViewObject(hwnd)
        .map_err(|e| format!("CreateViewObject IContextMenu: {}", e))?;
    // Before QueryContextMenu: handlers read the site when the menu is built.
    let site = attach_background_site(&ctx_menu, &folder, &wide);

    let hmenu = CreatePopupMenu().map_err(|e| format!("CreatePopupMenu: {}", e))?;
    let base_id: u32 = 1;
    let _ = ctx_menu.QueryContextMenu(hmenu, 0, base_id, 0x7FFF, CMF_NORMAL | CMF_EXPLORE);

    let mut pt = POINT { x: 0, y: 0 };
    let _ = GetCursorPos(&mut pt);

    let cm3 = ctx_menu.cast::<IContextMenu3>().ok();
    // cm3 가 있어도 cm2 를 함께 저장 — HandleMenuMsg2 가 일부 메시지에서 Err 를
    // 돌려주는 확장에서도 proc 쪽 IContextMenu2 폴백이 실제로 동작하게 한다.
    let cm2 = ctx_menu.cast::<IContextMenu2>().ok();
    let subclassed = if cm3.is_some() || cm2.is_some() {
        SHELL_CTX3.with(|c| { *c.borrow_mut() = cm3; });
        SHELL_CTX2.with(|c| { *c.borrow_mut() = cm2; });
        let old = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, shell_menu_proc as *const () as isize);
        SHELL_OLD_PROC.with(|p| p.set(old));
        true
    } else { false };

    let cmd = TrackPopupMenu(
        hmenu, TPM_RETURNCMD | TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, None,
    ).0 as u32;

    // Menu messages are over once TrackPopupMenu returns; the menu itself must
    // outlive InvokeCommand (see shell_context_menu_impl).
    if subclassed {
        let old = SHELL_OLD_PROC.with(|p| p.get());
        SetWindowLongPtrW(hwnd, GWLP_WNDPROC, old);
        SHELL_CTX3.with(|c| { *c.borrow_mut() = None; });
        SHELL_CTX2.with(|c| { *c.borrow_mut() = None; });
    }
    let outcome = shell_background_invoke(&ctx_menu, hwnd, cmd, base_id, &wide);
    DestroyMenu(hmenu).ok();
    if let Some(site) = site { let _ = site.SetSite(None); }
    outcome
}

/// Site for the folder background menu. Explorer hosts that menu in its folder
/// view, and some submenus fill themselves from the view: the AI Explorer
/// registry cascade and "액세스 권한 부여" ask the site for `IFolderView` and its
/// items, and without an answer they leave the submenu empty, so Windows never
/// opens it. Measured with a de-elevated probe: no site → 1→0 items; this site,
/// answering with the shown folder as the only item → 1→4 and 1→2.
#[cfg(windows)]
#[windows::core::implement(windows::Win32::System::Com::IServiceProvider)]
struct BackgroundMenuSite {
    view: windows::Win32::UI::Shell::IFolderView,
}

#[cfg(windows)]
impl windows::Win32::System::Com::IServiceProvider_Impl for BackgroundMenuSite_Impl {
    fn QueryService(
        &self,
        service: *const windows::core::GUID,
        riid: *const windows::core::GUID,
        object: *mut *mut core::ffi::c_void,
    ) -> windows::core::Result<()> {
        use windows::core::Interface;
        unsafe {
            if !object.is_null() { *object = std::ptr::null_mut(); }
            if service.is_null() || *service != windows::Win32::UI::Shell::IFolderView::IID {
                return Err(windows::Win32::Foundation::E_NOINTERFACE.into());
            }
            self.view.query(riid, object).ok()
        }
    }
}

/// The view behind [`BackgroundMenuSite`]: the shown folder, and that folder as
/// the one item the background menu acts on.
#[cfg(windows)]
#[windows::core::implement(windows::Win32::UI::Shell::IFolderView)]
struct BackgroundMenuView {
    folder: windows::Win32::UI::Shell::IShellFolder,
    item: windows::Win32::UI::Shell::IShellItem,
}

#[cfg(windows)]
impl windows::Win32::UI::Shell::IFolderView_Impl for BackgroundMenuView_Impl {
    fn GetCurrentViewMode(&self) -> windows::core::Result<u32> { Ok(windows::Win32::UI::Shell::FVM_DETAILS.0 as u32) }
    fn SetCurrentViewMode(&self, _: u32) -> windows::core::Result<()> { Err(windows::Win32::Foundation::E_NOTIMPL.into()) }
    fn GetFolder(&self, riid: *const windows::core::GUID, object: *mut *mut core::ffi::c_void) -> windows::core::Result<()> {
        use windows::core::Interface;
        unsafe { self.folder.query(riid, object).ok() }
    }
    fn Item(&self, _: i32) -> windows::core::Result<*mut windows::Win32::UI::Shell::Common::ITEMIDLIST> { Err(windows::Win32::Foundation::E_NOTIMPL.into()) }
    fn ItemCount(&self, _: &windows::Win32::UI::Shell::_SVGIO) -> windows::core::Result<i32> { Ok(1) }
    fn Items(&self, _: &windows::Win32::UI::Shell::_SVGIO, riid: *const windows::core::GUID, object: *mut *mut core::ffi::c_void) -> windows::core::Result<()> {
        use windows::core::Interface;
        unsafe {
            let items: windows::Win32::UI::Shell::IShellItemArray =
                windows::Win32::UI::Shell::SHCreateShellItemArrayFromShellItem(&self.item)?;
            items.query(riid, object).ok()
        }
    }
    fn GetSelectionMarkedItem(&self) -> windows::core::Result<i32> { Err(windows::Win32::Foundation::E_NOTIMPL.into()) }
    fn GetFocusedItem(&self) -> windows::core::Result<i32> { Err(windows::Win32::Foundation::E_NOTIMPL.into()) }
    fn GetItemPosition(&self, _: *const windows::Win32::UI::Shell::Common::ITEMIDLIST) -> windows::core::Result<windows::Win32::Foundation::POINT> { Err(windows::Win32::Foundation::E_NOTIMPL.into()) }
    fn GetSpacing(&self, _: *mut windows::Win32::Foundation::POINT) -> windows::core::Result<()> { Err(windows::Win32::Foundation::E_NOTIMPL.into()) }
    fn GetDefaultSpacing(&self) -> windows::core::Result<windows::Win32::Foundation::POINT> { Err(windows::Win32::Foundation::E_NOTIMPL.into()) }
    fn GetAutoArrange(&self) -> windows::core::Result<()> { Err(windows::Win32::Foundation::S_FALSE.into()) }
    fn SelectItem(&self, _: i32, _: u32) -> windows::core::Result<()> { Err(windows::Win32::Foundation::E_NOTIMPL.into()) }
    fn SelectAndPositionItems(&self, _: u32, _: *const *const windows::Win32::UI::Shell::Common::ITEMIDLIST, _: *const windows::Win32::Foundation::POINT, _: u32) -> windows::core::Result<()> { Err(windows::Win32::Foundation::E_NOTIMPL.into()) }
}

/// Gives the background menu a folder-view site (see [`BackgroundMenuSite`]).
/// Returns the site interface so the caller can clear it afterwards; `None`
/// when the menu takes no site or the folder has no shell item — the menu then
/// works as before, only those submenus stay empty.
#[cfg(windows)]
unsafe fn attach_background_site(
    ctx_menu: &windows::Win32::UI::Shell::IContextMenu,
    folder: &windows::Win32::UI::Shell::IShellFolder,
    folder_path: &[u16],
) -> Option<windows::Win32::System::Ole::IObjectWithSite> {
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::UI::Shell::{IFolderView, IShellItem, SHCreateItemFromParsingName};
    let with_site = ctx_menu.cast::<windows::Win32::System::Ole::IObjectWithSite>().ok()?;
    let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(folder_path.as_ptr()), None).ok()?;
    let view: IFolderView = BackgroundMenuView { folder: folder.clone(), item }.into();
    let site: windows::Win32::System::Com::IServiceProvider = BackgroundMenuSite { view }.into();
    with_site.SetSite(&site).ok()?;
    Some(with_site)
}

#[cfg(windows)]
unsafe fn shell_background_invoke(
    ctx_menu: &windows::Win32::UI::Shell::IContextMenu,
    hwnd: windows::Win32::Foundation::HWND,
    cmd: u32,
    base_id: u32,
    wide: &[u16],
) -> Result<String, String> {
    use windows::Win32::UI::Shell::{CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX, SEE_MASK_UNICODE, GCS_VERBW};
    use windows::core::{PCWSTR, PSTR};
    if cmd < base_id {
        return Ok(String::new());
    }
    let verb_id = cmd - base_id;

    // Query the canonical verb name. Explorer-host-dependent verbs (notably
    // "Folder" from the New submenu) need to be intercepted here and bounced
    // back to JS — InvokeCommand for those silently no-ops without an
    // IShellView callback, which we don't provide.
    let mut buf = [0u16; 128];
    let verb_name = if ctx_menu
        .GetCommandString(
            verb_id as usize,
            GCS_VERBW,
            None,
            PSTR(buf.as_mut_ptr() as *mut u8),
            buf.len() as u32,
        )
        .is_ok()
    {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    } else {
        String::new()
    };

    if verb_name.eq_ignore_ascii_case("Folder") || verb_name.eq_ignore_ascii_case("NewFolder") {
        // Skip shell's InvokeCommand — JS will create the folder + enter
        // rename UI through `doNewFolder`. Same end-result as Explorer's
        // expected flow, just routed through our own host.
        return Ok("new-folder".to_string());
    }

    let mut ci: CMINVOKECOMMANDINFOEX = std::mem::zeroed();
    ci.cbSize = std::mem::size_of::<CMINVOKECOMMANDINFOEX>() as u32;
    ci.fMask = SEE_MASK_UNICODE;
    ci.lpVerbW = PCWSTR(verb_id as usize as *const u16);
    ci.lpDirectoryW = PCWSTR(wide.as_ptr());
    ci.hwnd = hwnd;
    ci.lpVerb = windows::core::PCSTR(verb_id as usize as *const u8);
    ci.nShow = 1;
    // A failed command is still a shown menu: say so instead of returning an error
    // (an error makes the caller show the app's own menu).
    match ctx_menu.InvokeCommand(&ci as *const _ as *const CMINVOKECOMMANDINFO) {
        Ok(()) => Ok("acted".to_string()),
        Err(error) if is_cancelled(&error) => Ok("acted".to_string()),
        Err(error) => Ok(format!("error:셸 배경 명령 실행 실패: {error}")),
    }
}

#[tauri::command]
pub async fn show_shell_background_menu(
    window: tauri::WebviewWindow,
    folder_path: String,
) -> Result<String, String> {
    file_safety::refuse_trailing_dot_or_space([folder_path.as_str()])?;
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let hwnd_val = hwnd.0 as isize;
        return run_on_main_thread_result(&window, move || unsafe {
            shell_background_menu_impl(
                windows::Win32::Foundation::HWND(hwnd_val as *mut _),
                &folder_path,
            )
        })
        .await?;
    }
    #[cfg(not(windows))]
    let _ = (window, folder_path);
    #[cfg(not(windows))]
    Ok(String::new())
}

/// 대상 폴더 배경 컨텍스트 메뉴의 "붙여넣기" verb 를 직접 호출한다. Explorer 의 paste
/// 로직에 위임하므로 CF_HDROP(로컬 경로)뿐 아니라 FileDescriptor/FileContents 스트림
/// (RDP 원격 복사·메일 첨부·압축 내부 항목 등 가상 파일)까지 붙여넣어지고, 같은 이름
/// 충돌도 Explorer 자체 대화상자가 처리한다. CF_HDROP 가 있는 일반 복사는 프론트가
/// 별도 경로(copy_items)로 처리하므로, 이 명령은 그 경로가 빈 경우의 폴백으로만 쓴다.
#[cfg(windows)]
unsafe fn shell_paste_impl(
    hwnd: windows::Win32::Foundation::HWND,
    folder_path: &str,
) -> Result<(), String> {
    use windows::Win32::System::Com::{CoTaskMemFree, IBindCtx};
    use windows::Win32::UI::Shell::{
        IContextMenu, IShellFolder, SHGetDesktopFolder, CMF_NORMAL, CMINVOKECOMMANDINFO,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::WindowsAndMessaging::{CreatePopupMenu, DestroyMenu};
    use windows::core::{PCWSTR, PCSTR};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    let desktop: IShellFolder = DESKTOP_FOLDER.with(|c| -> windows::core::Result<IShellFolder> {
        let mut borrow = c.borrow_mut();
        if borrow.is_none() {
            *borrow = Some(SHGetDesktopFolder()?);
        }
        Ok(borrow.as_ref().unwrap().clone())
    }).map_err(|e| format!("SHGetDesktopFolder: {}", e))?;

    let wide: Vec<u16> = OsStr::new(folder_path).encode_wide().chain(std::iter::once(0)).collect();
    let mut folder_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
    desktop
        .ParseDisplayName(hwnd, None, PCWSTR(wide.as_ptr()), None, &mut folder_pidl, std::ptr::null_mut())
        .map_err(|e| format!("ParseDisplayName: {}", e))?;
    let folder: IShellFolder = desktop
        .BindToObject(folder_pidl, None::<&IBindCtx>)
        .map_err(|e| {
            CoTaskMemFree(Some(folder_pidl as *const _));
            format!("BindToObject: {}", e)
        })?;
    CoTaskMemFree(Some(folder_pidl as *const _));

    let ctx_menu: IContextMenu = folder
        .CreateViewObject(hwnd)
        .map_err(|e| format!("CreateViewObject: {}", e))?;

    // QueryContextMenu 로 배경 메뉴를 채워야 "paste" verb 가 해석된다.
    let hmenu = CreatePopupMenu().map_err(|e| format!("CreatePopupMenu: {}", e))?;
    let _ = ctx_menu.QueryContextMenu(hmenu, 0, 1, 0x7FFF, CMF_NORMAL);

    // 캐노니컬 verb "paste" 를 이름으로 호출 → Explorer 의 붙여넣기에 위임.
    let verb = b"paste\0";
    let mut ci: CMINVOKECOMMANDINFO = std::mem::zeroed();
    ci.cbSize = std::mem::size_of::<CMINVOKECOMMANDINFO>() as u32;
    ci.hwnd = hwnd;
    ci.lpVerb = PCSTR(verb.as_ptr());
    ci.nShow = 1; // SW_SHOWNORMAL
    let invoke_res = ctx_menu.InvokeCommand(&ci);
    DestroyMenu(hmenu).ok();
    invoke_res.map_err(|e| format!("Paste InvokeCommand: {}", e))?;
    Ok(())
}

/// 오른쪽 단추로 끌어 `destination` 폴더에 놓는다. Windows 탐색기와 같은 드롭 메뉴(복사·이동·
/// 바로 가기, 압축 프로그램 등)를 포인터 위치에 띄우고 고른 항목을 셸이 실행한다. 메뉴를 닫으면
/// 0을 돌려준다. 돌아온 뒤에도 셸 작업(복사, 압축)은 계속될 수 있다.
#[tauri::command]
pub async fn shell_right_drop(window: tauri::WebviewWindow, sources: Vec<String>, destination: String) -> Result<u32, String> {
    #[cfg(windows)]
    {
        if sources.is_empty() || destination.trim().is_empty() {
            return Err("놓을 항목이나 대상 폴더가 없습니다".to_string());
        }
        file_safety::refuse_trailing_dot_or_space(sources.iter().map(String::as_str).chain([destination.as_str()]))?;
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        // 메뉴는 모달 루프를 돈다 — WebView2 이벤트 처리 중이 아니라 UI 스레드 작업으로 실행한다.
        return run_on_main_thread_result(&window, move || unsafe {
            crate::external_drop::right_drop_on_folder(hwnd, &sources, &destination)
        })
        .await?;
    }
    #[cfg(not(windows))]
    {
        let _ = (window, sources, destination);
        Err("Windows 전용 기능입니다".to_string())
    }
}

/// 대상 폴더에 OS 클립보드 내용을 셸 "붙여넣기"로 붙여넣는다(원격 RDP·가상 파일 대응).
#[tauri::command]
pub async fn shell_paste_to(window: tauri::WebviewWindow, destination: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        if destination.trim().is_empty() {
            return Err("대상 폴더가 없습니다".to_string());
        }
        file_safety::refuse_trailing_dot_or_space([destination.as_str()])?;
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let hwnd_val = hwnd.0 as isize;
        return run_on_main_thread_result(&window, move || unsafe {
            shell_paste_impl(
                windows::Win32::Foundation::HWND(hwnd_val as *mut _),
                &destination,
            )
        })
        .await?;
    }
    #[cfg(not(windows))]
    {
        let _ = (window, destination);
        Ok(())
    }
}

// Windows PowerShell 5.1's Archive module can call an unavailable three-argument
// overload on .NET Framework. Staging is empty, so the compatible no-overwrite
// overload suffices; all paths remain environment data, never script source.
const EXTRACT_SCRIPT: &str = "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:TILES_ARCHIVE_SOURCE, $env:TILES_ARCHIVE_DEST)";

/// Files from this size on need zip64 fields. A little under 4 GiB, because deflate can make
/// incompressible data slightly larger than its source.
const ZIP64_FILE_SIZE: u64 = u32::MAX as u64 - 16 * 1024 * 1024;

/// Last write time as zip stores it: local time (with that date's DST rule) in DOS format.
/// Dates DOS cannot express become its default, 1980-01-01.
fn zip_modified_time(metadata: &fs::Metadata) -> zip::DateTime {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
        use windows::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
        let ticks = metadata.last_write_time();
        let file_time = FILETIME { dwLowDateTime: ticks as u32, dwHighDateTime: (ticks >> 32) as u32 };
        let (mut utc, mut local) = (SYSTEMTIME::default(), SYSTEMTIME::default());
        let converted = unsafe {
            FileTimeToSystemTime(&file_time, &mut utc).is_ok()
                && SystemTimeToTzSpecificLocalTime(None, &utc, &mut local).is_ok()
        };
        if converted {
            return zip::DateTime::from_date_and_time(
                local.wYear, local.wMonth as u8, local.wDay as u8,
                local.wHour as u8, local.wMinute as u8, local.wSecond as u8,
            ).unwrap_or_default();
        }
    }
    zip::DateTime::default()
}

/// Adds `path` and everything inside it under `name`. Links are never followed: meeting one fails
/// the whole archive rather than leaving it out silently. `stage` is our own staging folder.
fn add_to_zip(
    zip: &mut zip::ZipWriter<std::io::BufWriter<fs::File>>, path: &Path, name: &str, stage: &Path,
) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};
    let context = |e: Error| Error::new(e.kind(), format!("{}: {e}", path.display()));
    let metadata = fs::symlink_metadata(path).map_err(context)?;
    if metadata.file_type().is_symlink() {
        return Err(Error::new(ErrorKind::Unsupported,
            format!("심볼릭 링크 또는 정션은 압축할 수 없습니다: {}", path.display())));
    }
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .last_modified_time(zip_modified_time(&metadata))
        .large_file(metadata.len() >= ZIP64_FILE_SIZE);
    if !metadata.is_dir() {
        let mut file = fs::File::open(path).map_err(context)?;
        zip.start_file(name, options)?;
        std::io::copy(&mut file, zip).map_err(context)?;
        return Ok(());
    }
    zip.add_directory(name, options)?;
    for entry in fs::read_dir(path).map_err(context)? {
        let entry = entry.map_err(context)?;
        let child = entry.path();
        let file_name = entry.file_name();
        // The output folder can lie inside a source; do not pack the archive being written.
        if Some(file_name.as_os_str()) == stage.file_name() && fs::canonicalize(&child).is_ok_and(|c| c == stage) {
            continue;
        }
        if file_safety::has_trailing_dot_or_space(Path::new(&file_name)) {
            return Err(Error::new(ErrorKind::InvalidInput, format!(
                "이름이 마침표나 공백으로 끝나는 항목이 있어 압축할 수 없습니다. 이름을 먼저 바꿔 주세요: {}",
                child.display())));
        }
        let child_name = file_name.to_str().ok_or_else(|| Error::new(ErrorKind::InvalidData,
            format!("이름을 읽을 수 없는 항목이 있어 압축할 수 없습니다: {}", child.display())))?;
        add_to_zip(zip, &child, &format!("{name}/{child_name}"), stage)?;
    }
    Ok(())
}

/// Writes `sources` into the new archive `staged`, hidden and system items included.
fn write_zip(sources: &[PathBuf], staged: &Path) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind, Write};
    let invalid = |message: String| Error::new(ErrorKind::InvalidInput, message);
    let mut names = std::collections::HashSet::new();
    let mut roots = Vec::with_capacity(sources.len());
    for source in sources {
        if file_safety::has_trailing_dot_or_space(source) {
            return Err(invalid(format!(
                "이름이 마침표나 공백으로 끝나는 항목(또는 그런 폴더 안의 항목)은 압축할 수 없습니다. 이름을 먼저 바꿔 주세요: {}",
                source.display())));
        }
        let name = source.file_name().and_then(|n| n.to_str())
            .ok_or_else(|| invalid(format!("압축할 수 없는 경로입니다: {}", source.display())))?;
        if !names.insert(name.to_lowercase()) {
            return Err(invalid(format!("압축할 항목의 이름이 겹칩니다: {name}")));
        }
        roots.push((source, name));
    }
    let stage = fs::canonicalize(staged.parent().ok_or_else(|| invalid("Missing staging folder".into()))?)?;
    let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(fs::File::create_new(staged)?));
    for (source, name) in roots {
        add_to_zip(&mut zip, source, name, &stage)?;
    }
    zip.finish()?.flush()
}

#[tauri::command]
pub async fn compress_to_zip(sources: Vec<String>, output_path: String) -> Result<(), String> {
    // 대용량 압축은 오래 걸린다. 동기면 그동안 UI 멈춤 → 블로킹 스레드로.
    tauri::async_runtime::spawn_blocking(move || {
    if sources.is_empty() {
        return Err("선택된 항목이 없습니다".to_string());
    }
    // `out./a.zip` would be written into `out`.
    file_safety::refuse_trailing_dot_or_space([output_path.as_str()])?;
    let sources: Vec<PathBuf> = sources.iter().map(PathBuf::from).collect();
    file_transfer::publish_new(Path::new(&output_path), false, &mut |staged| write_zip(&sources, staged))
        .map_err(|e| format!("압축 실패 (기존 파일 보존): {e}"))?;
    Ok(())
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

#[tauri::command]
pub async fn extract_zip(zip_path: String, destination: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
    // `a.zip.` would be read as `a.zip`, and `out.` (or a folder inside it) as `out`.
    file_safety::refuse_trailing_dot_or_space([zip_path.as_str(), destination.as_str()])?;
    file_transfer::publish_new(Path::new(&destination), true, &mut |staged| {
        let mut command = std::process::Command::new("powershell.exe");
        #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
        let result = command.args(["-NoProfile", "-NonInteractive", "-Command", EXTRACT_SCRIPT])
            .env("TILES_ARCHIVE_SOURCE", &zip_path).env("TILES_ARCHIVE_DEST", staged).output()?;
        if !result.status.success() { return Err(std::io::Error::new(std::io::ErrorKind::Other, String::from_utf8_lossy(&result.stderr).to_string())); }
        Ok(())
    }).map_err(|e| format!("압축 해제 실패 (기존 파일 보존): {e}"))?;
    Ok(())
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

/// 프로세스 스폰은 블로킹 스레드풀에서 — 동기 명령은 메인(UI) 스레드에서
/// 실행되므로 wt.exe/powershell.exe 스폰이 UI 를 붙잡는다.
#[tauri::command]
pub async fn open_terminal(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_terminal_impl(path))
        .await
        .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

fn open_terminal_impl(path: String) -> Result<(), String> {
    let cwd = file_launch::directory(Path::new(&path))?;
    // Try Windows Terminal, fall back to PowerShell
    let wt = std::process::Command::new("wt.exe")
        .arg("-d")
        .arg(&path)
        .current_dir(&cwd)
        .spawn();
    if wt.is_err() {
        std::process::Command::new("powershell.exe")
            .arg("-NoExit")
            .current_dir(&cwd)
            .spawn()
            .map_err(|e| format!("터미널 열기 실패: {}", e))?;
    }
    Ok(())
}

/// Spawn a stand-alone shell process. `kind` is one of:
///   "cmd"             — cmd.exe
///   "cmd-admin"       — cmd.exe via UAC (ShellExecuteW runas)
///   "powershell"      — powershell.exe
///   "powershell-admin"— powershell.exe via UAC
/// `path` must be an existing absolute working directory.
/// 블로킹 스레드풀에서 실행 — 특히 "*-admin" 은 `ShellExecuteW("runas")` 가
/// **사용자가 UAC 동의 창에 응답할 때까지 반환하지 않는다**. 동기 명령일 때는
/// 그동안 메인(UI) 스레드가 잡혀 창 전체가 "응답 없음" 이 됐다.
///
/// ShellExecuteW 는 셸 확장으로 실행을 위임할 수 있어 COM 이 초기화된 스레드에서
/// 호출해야 한다(메인 스레드는 Tauri/WebView2 가 이미 초기화해 둔 상태였다).
/// 작업 스레드에는 우리가 직접 STA 로 초기화한다.
#[tauri::command]
pub async fn run_shell(kind: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            use windows::Win32::System::Com::{
                CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
            };
            // 이미 초기화돼 있으면(RPC_E_CHANGED_MODE 등) 그대로 진행하고,
            // 우리가 초기화한 경우에만 해제한다.
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            let did_init = hr.is_ok();
            let r = run_shell_impl(kind, path);
            if did_init {
                unsafe { CoUninitialize() };
            }
            return r;
        }
        #[cfg(not(windows))]
        run_shell_impl(kind, path)
    })
    .await
    .map_err(|e| format!("작업 스레드 오류: {}", e))?
}

fn run_shell_impl(kind: String, path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x00000010;

        let cwd = file_launch::directory(Path::new(&path))?;

        match kind.as_str() {
            "cmd" => {
                std::process::Command::new("cmd.exe")
                    .arg("/K")
                    .current_dir(&cwd)
                    .creation_flags(CREATE_NEW_CONSOLE)
                    .spawn()
                    .map_err(|e| format!("cmd 실행 실패: {}", e))?;
            }
            "powershell" => {
                std::process::Command::new("powershell.exe")
                    .arg("-NoExit")
                    .current_dir(&cwd)
                    .creation_flags(CREATE_NEW_CONSOLE)
                    .spawn()
                    .map_err(|e| format!("powershell 실행 실패: {}", e))?;
            }
            "cmd-admin" | "powershell-admin" => {
                use std::ffi::OsStr;
                use std::os::windows::ffi::OsStrExt;
                use windows::Win32::UI::Shell::ShellExecuteW;
                use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
                use windows::core::PCWSTR;

                let (file, params) = if kind == "cmd-admin" {
                    ("cmd.exe", "/K")
                } else {
                    ("powershell.exe", "-NoExit")
                };
                let to_wide = |s: &str| -> Vec<u16> {
                    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
                };
                let verb_w = to_wide("runas");
                let file_w = to_wide(file);
                let params_w = to_wide(params);
                let dir_w = to_wide(&cwd.to_string_lossy());

                unsafe {
                    let h = ShellExecuteW(
                        None,
                        PCWSTR(verb_w.as_ptr()),
                        PCWSTR(file_w.as_ptr()),
                        PCWSTR(params_w.as_ptr()),
                        PCWSTR(dir_w.as_ptr()),
                        SW_SHOWNORMAL,
                    );
                    let code = h.0 as isize;
                    if code <= 32 {
                        return Err(format!(
                            "관리자 권한 실행 취소/실패 (code {})",
                            code
                        ));
                    }
                }
            }
            _ => return Err(format!("unknown shell kind: {}", kind)),
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (kind, path);
        Err("Windows only".into())
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    /// Builds a folder's background menu like `shell_background_menu_impl`, opens
    /// every submenu the way TrackPopupMenu does (WM_INITMENUPOPUP through
    /// IContextMenu3) and returns `(submenu name, item count)`.
    #[cfg(windows)]
    unsafe fn background_submenus(folder_path: &Path, with_site: bool) -> Vec<(String, i32)> {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::{Interface, PCWSTR, PWSTR};
        use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
        use windows::Win32::System::Com::{CoInitializeEx, IBindCtx, COINIT_APARTMENTTHREADED};
        use windows::Win32::UI::Shell::Common::ITEMIDLIST;
        use windows::Win32::UI::Shell::{IContextMenu, IContextMenu3, IShellFolder, SHGetDesktopFolder, CMF_EXPLORE, CMF_NORMAL};
        use windows::Win32::UI::WindowsAndMessaging::{
            CreatePopupMenu, DestroyMenu, GetMenuItemCount, GetMenuItemInfoW, MENUITEMINFOW, MIIM_STRING, MIIM_SUBMENU, WM_INITMENUPOPUP,
        };
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let wide: Vec<u16> = folder_path.as_os_str().encode_wide().chain(Some(0)).collect();
        let desktop = SHGetDesktopFolder().unwrap();
        let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        desktop.ParseDisplayName(HWND::default(), None, PCWSTR(wide.as_ptr()), None, &mut pidl, std::ptr::null_mut()).unwrap();
        let folder: IShellFolder = desktop.BindToObject(pidl, None::<&IBindCtx>).unwrap();
        let menu: IContextMenu = folder.CreateViewObject(HWND::default()).unwrap();
        let site = if with_site { attach_background_site(&menu, &folder, &wide) } else { None };
        assert_eq!(site.is_some(), with_site, "background menu took the site");
        let hmenu = CreatePopupMenu().unwrap();
        menu.QueryContextMenu(hmenu, 0, 1, 0x7FFF, CMF_NORMAL | CMF_EXPLORE).unwrap();
        let cm3 = menu.cast::<IContextMenu3>().unwrap();
        let mut found = Vec::new();
        for index in 0..GetMenuItemCount(hmenu) {
            let mut text = [0u16; 260];
            let mut info = MENUITEMINFOW {
                cbSize: std::mem::size_of::<MENUITEMINFOW>() as u32,
                fMask: MIIM_SUBMENU | MIIM_STRING,
                dwTypeData: PWSTR(text.as_mut_ptr()),
                cch: text.len() as u32 - 1,
                ..Default::default()
            };
            if GetMenuItemInfoW(hmenu, index as u32, true, &mut info).is_err() || info.hSubMenu.is_invalid() { continue; }
            let _ = cm3.HandleMenuMsg2(WM_INITMENUPOPUP, WPARAM(info.hSubMenu.0 as usize), LPARAM(index as isize), None);
            let name = String::from_utf16_lossy(&text[..text.iter().position(|c| *c == 0).unwrap_or(0)]);
            found.push((name, GetMenuItemCount(info.hSubMenu)));
        }
        let _ = DestroyMenu(hmenu);
        if let Some(site) = site { let _ = site.SetSite(None); }
        windows::Win32::System::Com::CoTaskMemFree(Some(pidl as *const _));
        found
    }

    /// Native shell state, and an elevated process skips some handlers, so it is opt-in:
    /// run it de-elevated with `cargo test -p file-explorer-lib -- --ignored background_menu`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn background_menu_submenus_fill_with_the_folder_view_site() {
        let dir = std::env::temp_dir().join(format!("fe-bg-menu-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (without, with) = unsafe { (background_submenus(&dir, false), background_submenus(&dir, true)) };
        let _ = std::fs::remove_dir_all(&dir);
        println!("without site: {without:?}\nwith site:    {with:?}");
        // Windows never opens an empty submenu: with the site every submenu has items.
        assert!(!with.is_empty());
        assert!(with.iter().all(|(_, count)| *count > 0), "empty submenus with the site: {with:?}");
    }

    /// Top-level items of a shell menu built like the app's, as `(text, submenu item count)`;
    /// `-1` marks a plain command. Submenus are opened the way TrackPopupMenu does.
    #[cfg(windows)]
    unsafe fn menu_top_level(menu: &windows::Win32::UI::Shell::IContextMenu) -> Vec<(String, i32)> {
        use windows::core::{Interface, PWSTR};
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::Shell::{IContextMenu3, CMF_EXPLORE, CMF_NORMAL};
        use windows::Win32::UI::WindowsAndMessaging::{
            CreatePopupMenu, DestroyMenu, GetMenuItemCount, GetMenuItemInfoW, MENUITEMINFOW, MFT_SEPARATOR, MIIM_FTYPE, MIIM_STRING, MIIM_SUBMENU, WM_INITMENUPOPUP,
        };
        let hmenu = CreatePopupMenu().unwrap();
        menu.QueryContextMenu(hmenu, 0, 1, 0x7FFF, CMF_NORMAL | CMF_EXPLORE).unwrap();
        let cm3 = menu.cast::<IContextMenu3>().ok();
        let mut found = Vec::new();
        for index in 0..GetMenuItemCount(hmenu) {
            let mut text = [0u16; 260];
            let mut info = MENUITEMINFOW {
                cbSize: std::mem::size_of::<MENUITEMINFOW>() as u32,
                fMask: MIIM_SUBMENU | MIIM_STRING | MIIM_FTYPE,
                dwTypeData: PWSTR(text.as_mut_ptr()),
                cch: text.len() as u32 - 1,
                ..Default::default()
            };
            if GetMenuItemInfoW(hmenu, index as u32, true, &mut info).is_err() || (info.fType.0 & MFT_SEPARATOR.0) != 0 { continue; }
            let name = String::from_utf16_lossy(&text[..text.iter().position(|c| *c == 0).unwrap_or(0)]);
            let count = if info.hSubMenu.is_invalid() { -1 } else {
                if let Some(cm3) = &cm3 { let _ = cm3.HandleMenuMsg2(WM_INITMENUPOPUP, WPARAM(info.hSubMenu.0 as usize), LPARAM(index as isize), None); }
                GetMenuItemCount(info.hSubMenu)
            };
            found.push((name, count));
        }
        let _ = DestroyMenu(hmenu);
        found
    }

    /// Prints what the item and background menus hold for a file, a folder, the system
    /// drive and the empty area, to compare with Explorer. Opt-in and de-elevated, like the
    /// test above: `cargo test --lib -- --ignored --nocapture shell_menus_print`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn shell_menus_print_their_top_level_items() {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::System::Com::{CoInitializeEx, IBindCtx, COINIT_APARTMENTTHREADED};
        use windows::Win32::UI::Shell::Common::ITEMIDLIST;
        use windows::Win32::UI::Shell::{IContextMenu, IShellFolder, SHBindToParent, SHGetDesktopFolder};
        let dir = std::env::temp_dir().join(format!("fe-menu-probe-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.txt"), b"probe").unwrap();
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let desktop = SHGetDesktopFolder().unwrap();
            let parse = |path: &Path| {
                let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
                let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                desktop.ParseDisplayName(HWND::default(), None, PCWSTR(wide.as_ptr()), None, &mut pidl, std::ptr::null_mut()).unwrap();
                pidl
            };
            for (label, path) in [("file", dir.join("a.txt")), ("folder", dir.join("sub")), ("drive", PathBuf::from(format!("{}\\", std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()))))] {
                let pidl = parse(&path);
                let mut child: *mut ITEMIDLIST = std::ptr::null_mut();
                let parent: IShellFolder = SHBindToParent(pidl, Some(&mut child)).unwrap();
                let menu: IContextMenu = parent.GetUIObjectOf(HWND::default(), &[child as *const _], None).unwrap();
                println!("{label}: {:?}", menu_top_level(&menu));
                windows::Win32::System::Com::CoTaskMemFree(Some(pidl as *const _));
            }
            let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
            let pidl = parse(&dir);
            let folder: IShellFolder = desktop.BindToObject(pidl, None::<&IBindCtx>).unwrap();
            let menu: IContextMenu = folder.CreateViewObject(HWND::default()).unwrap();
            let site = attach_background_site(&menu, &folder, &wide);
            println!("background (site {}): {:?}", site.is_some(), menu_top_level(&menu));
            if let Some(site) = site { let _ = site.SetSite(None); }
            windows::Win32::System::Com::CoTaskMemFree(Some(pidl as *const _));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_explicit_home_pin_verbs_change_app_favorites() {
        assert_eq!(favorite_verb("pintohome"),Some(true));
        assert_eq!(favorite_verb("UnpinFromHome"),Some(false));
        for verb in ["", "open", "delete", "remove", "addtofavorites", "pintohomefile", "unpinfromtaskbar"] {
            assert_eq!(favorite_verb(verb),None);
        }
    }
    use std::fs;

    /// Tempdir helper — each test gets its own subdir under `std::env::temp_dir`,
    /// auto-cleaned by the OS over time. We don't bother with explicit cleanup
    /// to keep tests short — the temp dir self-prunes.
    fn tempdir(tag: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "tauri-lab-test-{}-{}",
            tag,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&base).unwrap();
        base
    }

    #[cfg(windows)]
    #[test]
    fn rename_refuses_existing_files_and_folders_and_path_traversal() {
        let dir = tempdir("rename_no_replace");
        let source = dir.join("source.txt");
        fs::write(&source, b"source").unwrap();
        fs::write(dir.join("target.txt"), b"target").unwrap();
        assert!(tauri::async_runtime::block_on(rename_item(source.to_string_lossy().into(), "target.txt".into())).is_err());
        assert_eq!(fs::read(&source).unwrap(), b"source");
        assert_eq!(fs::read(dir.join("target.txt")).unwrap(), b"target");
        for name in ["../escaped.txt", "bad\0name", "trailing.", "CON", "NUL.txt", "COM1", "bad?name"] {
            assert!(tauri::async_runtime::block_on(rename_item(source.to_string_lossy().into(), name.into())).is_err(), "{name:?}");
            assert_eq!(fs::read(&source).unwrap(), b"source");
        }
        fs::create_dir(dir.join("old")).unwrap();
        fs::create_dir(dir.join("existing")).unwrap();
        assert!(tauri::async_runtime::block_on(rename_item(dir.join("old").to_string_lossy().into(), "existing".into())).is_err());
        assert!(dir.join("old").is_dir());
        assert!(dir.join("existing").is_dir());
        let renamed = tauri::async_runtime::block_on(rename_item(source.to_string_lossy().into(), "SOURCE.txt".into())).unwrap();
        assert_eq!(fs::read(renamed).unwrap(), b"source");
    }

    #[cfg(windows)]
    #[test]
    fn archive_paths_are_data_not_powershell_code() {
        let dir = tempdir("archive_literal");
        let name = "\u{2019}; Write-Output INJECTED; # $(1+1) ' 한글.txt";
        let source = dir.join(name);
        fs::write(&source, b"archive regression").unwrap();
        let archive = dir.join("\u{2019} $(1+1) ' 한글.zip");
        let dest = dir.join("\u{2019} $(1+1) ' extracted");
        tauri::async_runtime::block_on(compress_to_zip(
            vec![source.to_string_lossy().into_owned()],
            archive.to_string_lossy().into_owned(),
        )).unwrap();
        assert!(archive.is_file());
        tauri::async_runtime::block_on(extract_zip(
            archive.to_string_lossy().into_owned(),
            dest.to_string_lossy().into_owned(),
        )).unwrap();
        assert_eq!(fs::read(dest.join(name)).unwrap(), b"archive regression");
    }

    #[cfg(windows)]
    #[test]
    fn archive_extraction_rejects_traversal_and_preserves_existing_destination() {
        use std::os::windows::process::CommandExt;
        let dir = tempdir("archive_extract_safety");
        let archive = dir.join("traversal.zip");
        let result = std::process::Command::new("powershell.exe")
            .creation_flags(0x08000000)
            .args(["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression; Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip = [System.IO.Compression.ZipFile]::Open($env:TILES_TEST_ZIP, [System.IO.Compression.ZipArchiveMode]::Create); try { $entry = $zip.CreateEntry('../escaped.txt'); $writer = New-Object System.IO.StreamWriter($entry.Open()); try { $writer.Write('must stay inside archive') } finally { $writer.Dispose() } } finally { $zip.Dispose() }"])
            .env("TILES_TEST_ZIP", &archive).output().unwrap();
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
        let destination = dir.join("extracted");
        assert!(tauri::async_runtime::block_on(extract_zip(archive.to_string_lossy().into(), destination.to_string_lossy().into())).is_err());
        assert!(!dir.join("escaped.txt").exists());
        assert!(!destination.exists());
        fs::create_dir(&destination).unwrap();
        fs::write(destination.join("keep.txt"), b"existing data").unwrap();
        assert!(tauri::async_runtime::block_on(extract_zip(archive.to_string_lossy().into(), destination.to_string_lossy().into())).is_err());
        assert_eq!(fs::read(destination.join("keep.txt")).unwrap(), b"existing data");
    }

    // ---- next_available_name -----------------------------------------------

    #[test]
    fn resolving_replace_does_not_delete_existing_data() {
        let dir = tempdir("resolve_replace");
        fs::create_dir(dir.join("source")).unwrap();
        fs::create_dir(dir.join("target")).unwrap();
        let src = dir.join("source/data.txt");
        let dst = dir.join("target/data.txt");
        fs::write(&src, b"new").unwrap();
        fs::write(&dst, b"original").unwrap();
        assert_eq!(resolve_destination(&src, &dir.join("target"), ConflictMode::Replace).unwrap(), Some(dst.clone()));
        assert_eq!(fs::read(dst).unwrap(), b"original");
    }

    #[test]
    fn exhausted_duplicate_names_fail_instead_of_reusing_original() {
        let dir = tempdir("name_exhausted");
        let src = dir.join("a.txt");
        fs::write(&src, b"original").unwrap();
        fs::write(dir.join("a - 복사본.txt"), b"first").unwrap();
        fs::write(dir.join("a - 복사본 (2).txt"), b"second").unwrap();
        let error = next_available_name_until(&src, &src, 3).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&src).unwrap(), b"original");
    }

    #[test]
    fn directory_replacement_is_rejected_before_copy_and_existing_children_survive() {
        let dir=tempdir("folder_replace"); let src=dir.join("src");let dst=dir.join("dst");
        fs::create_dir(&src).unwrap();fs::create_dir(&dst).unwrap();fs::write(src.join("new"),b"new").unwrap();fs::write(dst.join("old"),b"old").unwrap();
        let error=file_transfer::transfer(&src,&dst,true,false,&||Ok(()),&mut |_,_|panic!("must refuse before copy")).unwrap_err();
        assert_eq!(error.kind(),std::io::ErrorKind::InvalidInput);assert_eq!(fs::read(dst.join("old")).unwrap(),b"old");assert!(src.join("new").exists());
    }

    #[test]
    fn cancel_registration_cleans_up_on_error_and_late_cancel_does_not_leak() {
        let id = "test-cleanup-on-error".to_string();
        let early_error = || -> Result<(), ()> {
            let _registration = CancelRegistration::new(Some(id.clone()));
            cancel_paste(id.clone());
            assert!(cancel_registry().lock().unwrap()[&id].load(Ordering::Acquire));
            Err(())
        };
        assert!(early_error().is_err());
        assert!(!cancel_registry().lock().unwrap().contains_key(&id));
        cancel_paste(id.clone());
        assert!(!cancel_registry().lock().unwrap().contains_key(&id));
    }

    #[test]
    fn folder_size_cancel_works_in_every_order() {
        let dir = tempdir("folder_size_cancel");
        for name in ["a.txt", "b.txt", "c.txt"] { fs::write(dir.join(name), b"abc").unwrap(); }
        // Cancel before the measurement registers (dialog closed at once): it still stops, and nothing is left.
        let early = "test-folder-size-early".to_string();
        cancel_folder_size(early.clone());
        let registration = CancelRegistration::new(Some(early.clone()));
        assert_eq!(measure_registered(&registration, &dir, &mut |_| {}), Err("Cancelled".to_string()));
        drop(registration);
        assert!(!cancel_registry().lock().unwrap().contains_key(&early));
        // Cancel while it runs: it stops at the next entry.
        let during = "test-folder-size-during".to_string();
        let registration = CancelRegistration::new(Some(during.clone()));
        let result = measure_registered(&registration, &dir, &mut |_| cancel_folder_size(during.clone()));
        assert_eq!(result, Err("Cancelled".to_string()));
        drop(registration);
        assert!(!cancel_registry().lock().unwrap().contains_key(&during));
        // Without a cancel it gives the totals and unregisters; a cancel after that leaves only its own entry.
        let after = "test-folder-size-after".to_string();
        let registration = CancelRegistration::new(Some(after.clone()));
        assert_eq!(measure_registered(&registration, &dir, &mut |_| {}).unwrap().bytes, 9);
        drop(registration);
        assert!(!cancel_registry().lock().unwrap().contains_key(&after));
        cancel_folder_size(after.clone());
        assert!(cancel_registry().lock().unwrap().remove(&after).is_some(), "a late cancel is the known leftover");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn recursive_copy_skips_junction_without_following_or_deleting_its_target() {
        let dir = tempdir("junction_copy");
        let src = dir.join("source");
        let outside = dir.join("outside");
        let dst = dir.join("target");
        fs::create_dir(&src).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep.txt"), b"outside").unwrap();
        let link = src.join("junction");
        let output = std::process::Command::new("cmd.exe").args(["/d", "/c", "mklink", "/J"])
            .arg(&link).arg(&outside).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let mut skipped = 0;
        copy_path_inner(&src, &dst, true, &mut |_| Ok(()), &mut skipped, &|| Ok(())).unwrap();
        assert_eq!(skipped, 1);
        assert!(!dst.join("junction").exists());
        fs::write(dst.join("old.txt"), b"original target").unwrap();
        // Force the preparation path to use the production move-copy policy.
        let error = copy_for_paste(&src, &dir.join("incomplete"), true, &mut |_| Ok(()), &|| Ok(())).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::Unsupported);
        assert_eq!(fs::read(dst.join("old.txt")).unwrap(), b"original target");
        // Inspect the link itself; exists() follows the target and cannot prove
        // preservation of a link whose target is unavailable.
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        file_transfer::remove_entry(&link).unwrap();
        assert_eq!(fs::read(outside.join("keep.txt")).unwrap(), b"outside");
    }

    #[test]
    fn next_name_no_collision_returns_dst() {
        let dir = tempdir("nan_nocollide");
        let src = dir.join("source.txt");
        fs::write(&src, b"x").unwrap();
        let dst = dir.join("brand-new.txt");
        assert_eq!(next_available_name(&src, &dst).unwrap(), dst);
    }

    #[test]
    fn next_name_same_folder_uses_복사본() {
        let dir = tempdir("nan_samefolder");
        let src = dir.join("a.txt");
        fs::write(&src, b"x").unwrap();
        // Same-folder paste: target == src so it already "exists"
        let out = next_available_name(&src, &src).unwrap();
        assert_eq!(out, dir.join("a - 복사본.txt"));
    }

    #[test]
    fn next_name_same_folder_increments() {
        let dir = tempdir("nan_increment");
        let src = dir.join("a.txt");
        fs::write(&src, b"x").unwrap();
        fs::write(dir.join("a - 복사본.txt"), b"x").unwrap();
        let out = next_available_name(&src, &src).unwrap();
        assert_eq!(out, dir.join("a - 복사본 (2).txt"));
    }

    #[test]
    fn next_name_cross_folder_uses_paren_n() {
        let src_dir = tempdir("nan_xa");
        let dst_dir = tempdir("nan_xb");
        let src = src_dir.join("a.txt");
        fs::write(&src, b"x").unwrap();
        // Pre-occupy destination so we collide
        let dst = dst_dir.join("a.txt");
        fs::write(&dst, b"y").unwrap();
        let out = next_available_name(&src, &dst).unwrap();
        assert_eq!(out, dst_dir.join("a (2).txt"));
    }

    #[test]
    fn next_name_no_extension() {
        let dir = tempdir("nan_noext");
        let src = dir.join("Makefile");
        fs::write(&src, b"x").unwrap();
        let out = next_available_name(&src, &src).unwrap();
        assert_eq!(out, dir.join("Makefile - 복사본"));
    }

    #[test]
    fn next_name_leading_dot() {
        let dir = tempdir("nan_dot");
        let src = dir.join(".gitignore");
        fs::write(&src, b"x").unwrap();
        // .gitignore has no "ext" — entire name is treated as stem by file_stem
        let out = next_available_name(&src, &src).unwrap();
        assert_eq!(out, dir.join(".gitignore - 복사본"));
    }

    #[test]
    fn next_name_multi_dot() {
        let dir = tempdir("nan_multi");
        let src = dir.join("a.b.c.txt");
        fs::write(&src, b"x").unwrap();
        let out = next_available_name(&src, &src).unwrap();
        // file_stem treats last dot as ext separator: stem="a.b.c", ext=".txt"
        assert_eq!(out, dir.join("a.b.c - 복사본.txt"));
    }

    // ---- copy_path ----------------------------------------------------------

    #[test]
    fn copy_single_file_content_preserved() {
        let dir = tempdir("cp_single");
        let src = dir.join("src.bin");
        let payload: Vec<u8> = (0..1024u32).flat_map(|n| n.to_le_bytes()).collect();
        fs::write(&src, &payload).unwrap();
        let dst = dir.join("dst.bin");
        copy_path(&src, &dst).unwrap();
        let got = fs::read(&dst).unwrap();
        assert_eq!(got, payload);
    }

    #[test]
    fn copy_directory_tree_recurses() {
        let dir = tempdir("cp_tree");
        let src = dir.join("src_dir");
        fs::create_dir_all(src.join("nested/deeper")).unwrap();
        fs::write(src.join("a.txt"), b"alpha").unwrap();
        fs::write(src.join("nested/b.txt"), b"bravo").unwrap();
        fs::write(src.join("nested/deeper/c.txt"), b"charlie").unwrap();

        let dst = dir.join("dst_dir");
        copy_path(&src, &dst).unwrap();

        assert_eq!(fs::read(dst.join("a.txt")).unwrap(), b"alpha");
        assert_eq!(fs::read(dst.join("nested/b.txt")).unwrap(), b"bravo");
        assert_eq!(fs::read(dst.join("nested/deeper/c.txt")).unwrap(), b"charlie");
    }

    #[test]
    fn copy_empty_directory() {
        let dir = tempdir("cp_empty");
        let src = dir.join("empty_src");
        fs::create_dir_all(&src).unwrap();
        let dst = dir.join("empty_dst");
        copy_path(&src, &dst).unwrap();
        assert!(dst.is_dir());
        assert_eq!(fs::read_dir(&dst).unwrap().count(), 0);
    }

    // ---- get_parent_path UNC semantics --------------------------------------

    #[test]
    fn parent_of_unc_share_is_server() {
        // `\\server\share` → `\\server`
        assert_eq!(
            get_parent_path("\\\\server\\share".to_string()),
            Some("\\\\server".to_string())
        );
    }

    #[test]
    fn parent_of_unc_server_is_none() {
        // `\\server` → None (goes to 내 PC)
        assert_eq!(get_parent_path("\\\\server".to_string()), None);
    }

    #[test]
    fn parent_of_unc_deep_path() {
        // `\\server\share\a\b` → `\\server\share\a`
        assert_eq!(
            get_parent_path("\\\\server\\share\\a\\b".to_string()),
            Some("\\\\server\\share\\a".to_string())
        );
    }

    #[test]
    fn parent_of_unc_share_trailing_slash_normalised() {
        // Trailing backslash should be stripped before analysis.
        assert_eq!(
            get_parent_path("\\\\server\\share\\".to_string()),
            Some("\\\\server".to_string())
        );
    }

    #[test]
    fn parent_of_unc_share_forward_slashes() {
        // Forward slashes normalised to backslashes.
        assert_eq!(
            get_parent_path("//server/share".to_string()),
            Some("\\\\server".to_string())
        );
    }
}

#[cfg(all(test, windows))]
mod data_loss_tests {
    use super::*;
    use std::io::Read;
    use std::time::{Duration, SystemTime};
    use tauri::async_runtime::block_on;

    /// Removed through the `\\?\` form so that fixtures named `report.` go too.
    struct Dir(PathBuf);
    impl Dir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!("tiles-loss-{tag}-{}-{}", std::process::id(),
                SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) { let _ = fs::remove_dir_all(verbatim(&self.0)); }
    }
    fn verbatim(path: &Path) -> PathBuf { PathBuf::from(format!(r"\\?\{}", path.display())) }
    fn text(path: &Path) -> String { path.to_string_lossy().into_owned() }
    fn names(path: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(path).unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }
    fn set_attributes(path: &Path, attributes: u32) {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_FLAGS_AND_ATTRIBUTES};
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe { SetFileAttributesW(PCWSTR(wide.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(attributes)) }.unwrap();
    }
    const READONLY: u32 = 1;
    const HIDDEN: u32 = 2;
    const SYSTEM: u32 = 4;
    fn junction(link: &Path, target: &Path) {
        let output = std::process::Command::new("cmd.exe").args(["/d", "/c", "mklink", "/J"])
            .arg(link).arg(target).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    }
    /// Local calendar minute, through a different Windows API than the one under test.
    fn local_minute(path: &Path) -> (u16, u8, u8, u8, u8) {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
        use windows::Win32::Storage::FileSystem::FileTimeToLocalFileTime;
        use windows::Win32::System::Time::FileTimeToSystemTime;
        let ticks = fs::metadata(path).unwrap().last_write_time();
        let utc = FILETIME { dwLowDateTime: ticks as u32, dwHighDateTime: (ticks >> 32) as u32 };
        let mut local = FILETIME::default();
        let mut parts = SYSTEMTIME::default();
        unsafe {
            FileTimeToLocalFileTime(&utc, &mut local).unwrap();
            FileTimeToSystemTime(&local, &mut parts).unwrap();
        }
        (parts.wYear, parts.wMonth as u8, parts.wDay as u8, parts.wHour as u8, parts.wMinute as u8)
    }

    // ---- compress_to_zip ----------------------------------------------------

    #[test]
    fn zip_keeps_hidden_system_and_empty_entries_with_korean_names_and_local_times() {
        let dir = Dir::new("zip");
        let root = dir.0.join("자료");
        for folder in [root.clone(), root.join("숨김 폴더"), root.join("빈 폴더")] { fs::create_dir(folder).unwrap(); }
        fs::write(root.join("숨김 폴더").join("안.txt"), b"inside").unwrap();
        let secret = root.join("hidden-system.txt");
        fs::write(&secret, b"secret").unwrap();
        // Ten minutes ago (not now, and the helper's today's DST rule still applies), half way through
        // a minute, so DOS's 2 second steps cannot change the minute.
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
        let stamp = UNIX_EPOCH + Duration::from_secs((now - 600) / 60 * 60 + 30);
        fs::File::options().write(true).open(&secret).unwrap().set_modified(stamp).unwrap();
        let expected_minute = local_minute(&secret);
        set_attributes(&secret, HIDDEN | SYSTEM);
        set_attributes(&root.join("숨김 폴더"), HIDDEN | SYSTEM);
        let single = dir.0.join("낱개.txt");
        fs::write(&single, b"single").unwrap();
        let archive = dir.0.join("out.zip");
        block_on(compress_to_zip(vec![text(&root), text(&single)], text(&archive))).unwrap();

        let mut zip = zip::ZipArchive::new(fs::File::open(&archive).unwrap()).unwrap();
        let mut entries: Vec<String> = zip.file_names().map(String::from).collect();
        entries.sort();
        let mut expected = vec!["자료/", "자료/hidden-system.txt", "자료/빈 폴더/", "자료/숨김 폴더/", "자료/숨김 폴더/안.txt", "낱개.txt"];
        expected.sort();
        assert_eq!(entries, expected);
        for (name, content) in [("자료/hidden-system.txt", "secret"), ("자료/숨김 폴더/안.txt", "inside"), ("낱개.txt", "single")] {
            let mut read = String::new();
            zip.by_name(name).unwrap().read_to_string(&mut read).unwrap();
            assert_eq!(read, content, "{name}");
        }
        let time = zip.by_name("자료/hidden-system.txt").unwrap().last_modified().unwrap();
        assert_eq!((time.year(), time.month(), time.day(), time.hour(), time.minute()), expected_minute);
        drop(zip);

        // The extractor the app uses reads the same names, empty folder and time back.
        let extracted = dir.0.join("extracted");
        block_on(extract_zip(text(&archive), text(&extracted))).unwrap();
        assert!(extracted.join("자료").join("빈 폴더").is_dir());
        let restored = fs::metadata(extracted.join("자료").join("hidden-system.txt")).unwrap().modified().unwrap();
        let difference = restored.duration_since(stamp).unwrap_or_else(|e| e.duration());
        assert!(difference < Duration::from_secs(60), "{difference:?}");
    }

    #[test]
    fn zip_fails_on_a_junction_instead_of_following_or_omitting_it() {
        let dir = Dir::new("zip-link");
        let (root, outside, archive) = (dir.0.join("source"), dir.0.join("outside"), dir.0.join("out.zip"));
        fs::create_dir(&root).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep.txt"), b"outside").unwrap();
        let link = root.join("junction");
        junction(&link, &outside);
        for source in [&root, &link] {
            let error = block_on(compress_to_zip(vec![text(source)], text(&archive))).unwrap_err();
            assert!(error.contains("심볼릭 링크 또는 정션") && error.contains("junction"), "{error}");
        }
        assert_eq!(names(&dir.0), ["outside", "source"]);
        fs::remove_dir(&link).unwrap();
        assert_eq!(fs::read(outside.join("keep.txt")).unwrap(), b"outside");
    }

    #[test]
    fn zip_written_inside_its_source_skips_only_its_own_staging_folder() {
        let dir = Dir::new("zip-inside");
        let root = dir.0.join("source");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("a.txt"), b"a").unwrap();
        fs::create_dir(root.join(".tiles-transfer-user")).unwrap();
        let archive = root.join("self.zip");
        block_on(compress_to_zip(vec![text(&root)], text(&archive))).unwrap();
        let zip = zip::ZipArchive::new(fs::File::open(&archive).unwrap()).unwrap();
        let mut entries: Vec<&str> = zip.file_names().collect();
        entries.sort();
        assert_eq!(entries, ["source/", "source/.tiles-transfer-user/", "source/a.txt"]);
    }

    #[test]
    fn zip_rejects_clashing_top_level_names_and_trailing_dot_or_space_names() {
        let dir = Dir::new("zip-names");
        let archive = dir.0.join("out.zip");
        for (folder, file) in [("one", "x.txt"), ("two", "X.TXT")] {
            fs::create_dir(dir.0.join(folder)).unwrap();
            fs::write(dir.0.join(folder).join(file), folder).unwrap();
        }
        let error = block_on(compress_to_zip(
            vec![text(&dir.0.join("one").join("x.txt")), text(&dir.0.join("two").join("X.TXT"))], text(&archive))).unwrap_err();
        assert!(error.contains("이름이 겹칩니다"), "{error}");
        fs::write(verbatim(&dir.0.join("one")).join("child."), b"dot").unwrap();
        fs::write(verbatim(&dir.0).join("top "), b"space").unwrap();
        for source in [dir.0.join("one"), dir.0.join("top ")] {
            let error = block_on(compress_to_zip(vec![text(&source)], text(&archive))).unwrap_err();
            assert!(error.contains("마침표나 공백"), "{error}");
        }
        assert!(!archive.exists());
    }

    // ---- delete_items -------------------------------------------------------

    #[test]
    fn permanent_delete_removes_only_the_exact_trailing_dot_or_space_item() {
        let dir = Dir::new("delete");
        let exact = verbatim(&dir.0);
        for name in ["report", "report.", "notes", "notes "] { fs::write(exact.join(name), name).unwrap(); }
        for name in ["folder", "folder."] {
            fs::create_dir(exact.join(name)).unwrap();
            fs::write(exact.join(name).join("in."), name).unwrap();
            fs::write(exact.join(name).join("in"), name).unwrap();
        }
        let targets = ["report.", "notes ", "folder."].map(|name| text(&dir.0.join(name))).to_vec();
        block_on(delete_items(targets.clone())).unwrap();
        assert_eq!(names(&exact), ["folder", "notes", "report"]);
        assert_eq!(fs::read_to_string(exact.join("report")).unwrap(), "report");
        assert_eq!(fs::read_to_string(exact.join("notes")).unwrap(), "notes");
        assert_eq!(names(&exact.join("folder")), ["in", "in."]);
        // Once `report.` is gone, asking again must not fall through to `report`.
        assert!(block_on(delete_items(targets)).is_err());
        assert_eq!(names(&exact), ["folder", "notes", "report"]);
    }

    #[test]
    fn a_trailing_dot_folder_is_not_listed_as_its_sibling() {
        let dir = Dir::new("list");
        let exact = verbatim(&dir.0);
        for name in ["folder", "folder."] { fs::create_dir(exact.join(name)).unwrap(); }
        fs::write(exact.join("folder").join("visible"), "x").unwrap();
        let error = enumerate_dir(&text(&dir.0.join("folder.")), false).err().unwrap();
        assert!(error.contains("열 수 없습니다"), "{error}");
        assert!(enumerate_dir(&text(&dir.0.join("folder.").join("sub")), false).is_err());
        assert_eq!(enumerate_dir(&text(&dir.0.join("folder")), false).unwrap().len(), 1);
    }

    #[test]
    fn rename_acts_on_the_exact_trailing_dot_item_and_refuses_inside_such_a_folder() {
        let dir = Dir::new("rename");
        let exact = verbatim(&dir.0);
        for name in ["report", "report."] { fs::write(exact.join(name), name).unwrap(); }
        for name in ["folder", "folder."] { fs::create_dir(exact.join(name)).unwrap(); fs::write(exact.join(name).join("a.txt"), name).unwrap(); }
        block_on(rename_item(text(&dir.0.join("report.")), "report2".into())).unwrap();
        assert_eq!(fs::read_to_string(exact.join("report")).unwrap(), "report");
        assert_eq!(fs::read_to_string(exact.join("report2")).unwrap(), "report.");
        assert!(block_on(rename_item(text(&dir.0.join("folder.").join("a.txt")), "b.txt".into())).is_err());
        assert_eq!(names(&exact.join("folder")), ["a.txt"]);
    }

    // ---- cross-volume move --------------------------------------------------

    /// The production copy, with the source rename failing as it does between drives.
    fn cross_volume_move(src: &Path, dst: &Path, after_copy: &dyn Fn()) -> std::io::Result<bool> {
        file_transfer::transfer_with(src, dst, false, true, &|| Ok(()),
            &mut |from, to| {
                copy_for_paste(from, to, true, &mut |_| Ok(()), &|| Ok(()))?;
                after_copy();
                Ok(())
            },
            &mut |from, to| if from == src { Err(std::io::Error::from_raw_os_error(17)) } else { file_transfer::rename_absent(from, to) })
    }

    #[test]
    fn cross_volume_move_keeps_what_was_added_or_changed_while_copying() {
        let dir = Dir::new("move-late");
        let (src, dst) = (dir.0.join("source"), dir.0.join("target"));
        for folder in [src.clone(), src.join("sub"), src.join("locked")] { fs::create_dir(folder).unwrap(); }
        fs::write(src.join("keep.txt"), b"keep").unwrap();
        fs::write(src.join("sub").join("inner.txt"), b"inner").unwrap();
        fs::write(src.join("changed.txt"), b"before").unwrap();
        let old = |days: u64| SystemTime::now() - Duration::from_secs(days * 86_400);
        let write_dated = |path: &Path, data: &[u8], when: SystemTime| {
            fs::write(path, data).unwrap();
            fs::File::options().write(true).open(path).unwrap().set_modified(when).unwrap();
        };
        write_dated(&src.join("swapped.txt"), b"first", old(3));
        fs::write(src.join("locked").join("object"), b"object").unwrap();
        set_attributes(&src.join("locked").join("object"), READONLY);
        set_attributes(&src.join("locked"), READONLY);
        let error = cross_volume_move(&src, &dst, &|| {
            fs::write(src.join("sub").join("late.txt"), b"late").unwrap();
            fs::create_dir(src.join("late-folder")).unwrap();
            // Must not be mistaken for `keep.txt`.
            fs::write(verbatim(&src).join("keep.txt."), b"dot").unwrap();
            std::thread::sleep(Duration::from_millis(50)); // past the file clock's step
            fs::write(src.join("changed.txt"), b"after!").unwrap(); // same size
            // Replaced by another file of the same size whose time is also from before the copy.
            let other = dir.0.join("other.txt");
            write_dated(&other, b"other", old(2));
            fs::remove_file(src.join("swapped.txt")).unwrap();
            fs::rename(&other, src.join("swapped.txt")).unwrap();
        }).unwrap_err();
        let message = error.to_string();
        assert!(message.contains("복사는 완료했지만 원본을 지우지 못했습니다") && message.contains("항목 5개"), "{message}");
        assert_eq!(names(&src), ["changed.txt", "keep.txt.", "late-folder", "sub", "swapped.txt"]);
        assert_eq!(fs::read(src.join("swapped.txt")).unwrap(), b"other");
        assert_eq!(fs::read(dst.join("swapped.txt")).unwrap(), b"first");
        assert_eq!(names(&src.join("sub")), ["late.txt"]);
        assert_eq!(fs::read(src.join("changed.txt")).unwrap(), b"after!");
        assert_eq!(fs::read(dst.join("changed.txt")).unwrap(), b"before");
        assert_eq!(fs::read(dst.join("keep.txt")).unwrap(), b"keep");
        assert_eq!(fs::read(dst.join("sub").join("inner.txt")).unwrap(), b"inner");
        assert_eq!(fs::read(dst.join("locked").join("object")).unwrap(), b"object");
        assert_eq!(names(&dir.0), ["source", "target"]);
    }

    /// A real move between drives: the temp folder (C:) to this crate's `target` (another drive here).
    /// Run with `-- --ignored` on a PC whose source tree is not on the temp folder's drive.
    #[test]
    #[ignore]
    fn a_real_move_between_drives_removes_the_whole_source() {
        let dir = Dir::new("real-move");
        let src = dir.0.join("source");
        let target = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("tiles-real-move-{}", std::process::id()));
        let drive = |p: &Path| p.components().next().map(|c| c.as_os_str().to_ascii_lowercase());
        assert_ne!(drive(&src), drive(&target), "needs two drives");
        fs::create_dir_all(&target).unwrap();
        for folder in [src.clone(), src.join("sub"), src.join("empty")] { fs::create_dir(folder).unwrap(); }
        fs::write(src.join("plain.txt"), b"plain").unwrap();
        fs::write(src.join("sub").join("read-only.bin"), vec![7u8; 300_000]).unwrap();
        let old = src.join("sub").join("old.txt");
        fs::write(&old, b"old").unwrap();
        fs::File::options().write(true).open(&old).unwrap().set_modified(SystemTime::now() - Duration::from_secs(400 * 86_400)).unwrap();
        set_attributes(&src.join("sub").join("read-only.bin"), READONLY | HIDDEN);
        std::thread::sleep(Duration::from_millis(50));
        let dst = target.join("moved");
        let result = file_transfer::transfer(&src, &dst, false, true, &|| Ok(()),
            &mut |from, to| copy_for_paste(from, to, true, &mut |_| Ok(()), &|| Ok(())));
        let outcome = (result.as_ref().map_err(|e| e.to_string()).cloned(), src.exists(),
            names(&dst), dst.join("sub").exists().then(|| names(&dst.join("sub"))));
        let _ = fs::remove_dir_all(&target);
        assert_eq!(outcome.0, Ok(false), "not a rename");
        assert!(!outcome.1, "source removed");
        assert_eq!(outcome.2, ["empty", "plain.txt", "sub"]);
        assert_eq!(outcome.3.unwrap(), ["old.txt", "read-only.bin"]);
    }

    #[test]
    fn cross_volume_move_removes_read_only_files_and_folders() {
        let dir = Dir::new("move-readonly");
        let (src, dst) = (dir.0.join("source"), dir.0.join("target"));
        fs::create_dir(&src).unwrap();
        fs::create_dir(src.join("objects")).unwrap();
        fs::write(src.join("objects").join("pack"), b"pack").unwrap();
        set_attributes(&src.join("objects").join("pack"), READONLY | HIDDEN);
        set_attributes(&src.join("objects"), READONLY);
        set_attributes(&src, READONLY);
        cross_volume_move(&src, &dst, &|| {}).unwrap();
        assert!(!src.exists());
        assert_eq!(fs::read(dst.join("objects").join("pack")).unwrap(), b"pack");

        let (file, moved) = (dir.0.join("single"), dir.0.join("moved"));
        fs::write(&file, b"single").unwrap();
        set_attributes(&file, READONLY);
        cross_volume_move(&file, &moved, &|| {}).unwrap();
        assert!(!file.exists());
        assert_eq!(fs::read(&moved).unwrap(), b"single");
        assert_eq!(names(&dir.0), ["moved", "target"]);
    }

    #[test]
    fn cross_volume_move_of_a_junction_removes_only_the_link() {
        let dir = Dir::new("move-link");
        let (outside, link, dst) = (dir.0.join("outside"), dir.0.join("link"), dir.0.join("target"));
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep.txt"), b"keep").unwrap();
        junction(&link, &outside);
        cross_volume_move(&link, &dst, &|| {}).unwrap();
        assert!(fs::symlink_metadata(&link).is_err());
        assert_eq!(fs::read(outside.join("keep.txt")).unwrap(), b"keep");
        assert_eq!(fs::read(dst.join("keep.txt")).unwrap(), b"keep");
    }

    #[test]
    fn a_trailing_dot_child_refuses_copy_and_move_and_keeps_the_source() {
        let dir = Dir::new("move-dot");
        let (src, dst) = (dir.0.join("source"), dir.0.join("target"));
        fs::create_dir(&src).unwrap();
        fs::write(src.join("a"), b"plain").unwrap();
        fs::write(verbatim(&src).join("a."), b"dot").unwrap();
        fs::write(src.join("ok.txt"), b"ok").unwrap();
        let moved = cross_volume_move(&src, &dst, &|| {}).unwrap_err();
        let copied = copy_for_paste(&src, &dir.0.join("copy"), false, &mut |_| Ok(()), &|| Ok(())).unwrap_err();
        for error in [moved, copied] {
            assert!(error.to_string().contains("마침표나 공백"), "{error}");
        }
        assert!(!dst.exists());
        assert_eq!(names(&src), ["a", "a.", "ok.txt"]);
        assert_eq!(fs::read(src.join("a")).unwrap(), b"plain");
        assert_eq!(fs::read(verbatim(&src).join("a.")).unwrap(), b"dot");
        assert!(!names(&dir.0).iter().any(|name| name.starts_with(".tiles-transfer-")));
    }

    #[test]
    fn native_menu_is_refused_for_trailing_dot_or_space_names() {
        // Nothing exists at these paths, so a missing guard fails in parsing and no menu opens.
        for path in [r"C:\tiles-no-such-folder\report.", r"C:\tiles-no-such-folder \report"] {
            let result = unsafe {
                shell_context_menu_impl(windows::Win32::Foundation::HWND::default(), &[path.to_string()])
            }.unwrap();
            assert!(!result.acted && result.invoke_error.is_some(), "{path}");
        }
    }
}

} // end pub mod commands

// Public compatibility exports; implementations belong to media-core.
pub use media_core::{handle_thumb_request, handle_media_request, prune_thumb_cache, cache_commands, ThumbCacheStats, THUMB_CACHE_MAX_BYTES};
pub mod external_drop;
pub mod background_press;

#[cfg(windows)]
mod quick_access {
    use super::SpecialFolder;
    use windows::core::{w, Interface, PSTR};
    use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::PropertiesSystem::{PSGetPropertyKeyFromName, PROPERTYKEY};
    use windows::Win32::UI::Shell::{
        BHID_EnumItems, BHID_SFUIObject, IContextMenu, IEnumShellItems, IShellItem, IShellItem2,
        SHCreateItemFromParsingName, CMF_NORMAL, GCS_VERBW, SIGDN_FILESYSPATH, SIGDN_NORMALDISPLAY,
    };
    use windows::Win32::System::SystemServices::{SFGAO_FOLDER, SFGAO_STREAM};
    use windows::Win32::UI::WindowsAndMessaging::{CreatePopupMenu, DestroyMenu, GetMenuItemCount, GetMenuItemID};

    const QUICK_ACCESS: windows::core::PCWSTR = w!("shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}");

    unsafe fn display_name(item: &IShellItem, kind: windows::Win32::UI::Shell::SIGDN) -> Option<String> {
        let raw = item.GetDisplayName(kind).ok()?;
        let text = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0 as *const _));
        text
    }

    /// Pinned state: the `System.Home.IsPinned` property when the shell exposes it,
    /// otherwise whether the item's menu offers "Quick Access에서 제거"(unpinfromhome).
    unsafe fn is_pinned(item: &IShellItem, pinned_key: Option<&PROPERTYKEY>) -> bool {
        if let (Some(key), Ok(item2)) = (pinned_key, item.cast::<IShellItem2>()) {
            if let Ok(value) = item2.GetBool(key) { return value.as_bool(); }
        }
        let Ok(menu) = item.BindToHandler::<_, IContextMenu>(None, &BHID_SFUIObject) else { return false };
        let Ok(hmenu) = CreatePopupMenu() else { return false };
        let mut pinned = false;
        if menu.QueryContextMenu(hmenu, 0, 1, 0x7FFF, CMF_NORMAL).is_ok() {
            for position in 0..GetMenuItemCount(hmenu).max(0) {
                let id = GetMenuItemID(hmenu, position);
                if id == u32::MAX || id < 1 { continue; }
                let mut verb = [0u16; 64];
                if menu.GetCommandString((id - 1) as usize, GCS_VERBW, None, PSTR(verb.as_mut_ptr() as *mut u8), verb.len() as u32).is_ok() {
                    let end = verb.iter().position(|c| *c == 0).unwrap_or(verb.len());
                    if String::from_utf16_lossy(&verb[..end]).eq_ignore_ascii_case("unpinfromhome") { pinned = true; break; }
                }
            }
        }
        let _ = DestroyMenu(hmenu);
        pinned
    }

    pub(super) unsafe fn pinned_folders() -> Option<Vec<SpecialFolder>> {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let result = (|| {
            let root: IShellItem = SHCreateItemFromParsingName(QUICK_ACCESS, None).ok()?;
            let items: IEnumShellItems = root.BindToHandler(None, &BHID_EnumItems).ok()?;
            let mut key = PROPERTYKEY::default();
            let pinned_key = PSGetPropertyKeyFromName(w!("System.Home.IsPinned"), &mut key).ok().map(|_| key);
            let mut folders = Vec::new();
            loop {
                let mut batch = [None];
                if items.Next(&mut batch, None).is_err() { break; }
                let Some(item) = batch[0].take() else { break };
                // Folders only: Windows 11 Home also lists starred files, and zip archives report
                // SFGAO_FOLDER with SFGAO_STREAM. Attributes come from the shell, so a
                // disconnected network pin doesn't stall the list the way an is_dir() probe would.
                let attrs = item.GetAttributes(SFGAO_FOLDER | SFGAO_STREAM).unwrap_or_default();
                if attrs & SFGAO_FOLDER != SFGAO_FOLDER || attrs & SFGAO_STREAM == SFGAO_STREAM { continue; }
                if !is_pinned(&item, pinned_key.as_ref()) { continue; }
                // Pinned libraries, Recycle Bin etc. have no file-system path.
                let Some(path) = display_name(&item, SIGDN_FILESYSPATH) else { continue };
                let name = display_name(&item, SIGDN_NORMALDISPLAY).unwrap_or_else(|| path.clone());
                folders.push(SpecialFolder { name, path, kind: "folder".into() });
            }
            Some(folders)
        })();
        if initialized { CoUninitialize(); }
        result
    }

    #[cfg(test)]
    mod tests {
        /// Reads this machine's Quick Access — run manually: `cargo test quick_access -- --ignored --nocapture`.
        #[test]
        #[ignore]
        fn lists_pinned_quick_access_folders() {
            let folders = unsafe { super::pinned_folders() };
            println!("{folders:#?}");
            assert!(folders.is_some());
        }
    }
}

#[cfg(windows)]
mod portable_devices {
    use super::commands::PortableDevice;
    use windows::core::{w, HSTRING};
    use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::System::SystemServices::SFGAO_FOLDER;
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        BHID_EnumItems, IEnumShellItems, IShellItem, SHCreateItemFromParsingName, SHParseDisplayName, ShellExecuteExW,
        SEE_MASK_IDLIST, SHELLEXECUTEINFOW, SIGDN, SIGDN_DESKTOPABSOLUTEPARSING, SIGDN_FILESYSPATH, SIGDN_NORMALDISPLAY,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    const THIS_PC: windows::core::PCWSTR = w!("shell:::{20D04FE0-3AEA-1069-A2D8-08002B30309D}");

    unsafe fn display_name(item: &IShellItem, kind: SIGDN) -> Option<String> {
        let raw = item.GetDisplayName(kind).ok()?;
        let text = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0 as *const _));
        text
    }

    /// MTP devices are This PC children with no file-system path whose parsing name
    /// is a device interface path (`…\\?\usb#vid_…`); drives and known folders have paths.
    unsafe fn enumerate() -> Vec<PortableDevice> {
        let mut devices = Vec::new();
        let Ok(root) = SHCreateItemFromParsingName::<_, _, IShellItem>(THIS_PC, None) else { return devices };
        let Ok(items) = root.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else { return devices };
        loop {
            let mut batch = [None];
            if items.Next(&mut batch, None).is_err() { break; }
            let Some(item) = batch[0].take() else { break };
            if item.GetAttributes(SFGAO_FOLDER).unwrap_or_default() & SFGAO_FOLDER != SFGAO_FOLDER { continue; }
            if display_name(&item, SIGDN_FILESYSPATH).is_some() { continue; }
            let Some(id) = display_name(&item, SIGDN_DESKTOPABSOLUTEPARSING) else { continue };
            if !id.contains("\\\\?\\") { continue; }
            let name = display_name(&item, SIGDN_NORMALDISPLAY).unwrap_or_else(|| "휴대용 장치".into());
            devices.push(PortableDevice { name, id });
        }
        devices
    }

    pub(super) unsafe fn list() -> Vec<PortableDevice> {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let devices = enumerate();
        if initialized { CoUninitialize(); }
        devices
    }

    pub(super) unsafe fn open(id: &str) -> Result<(), String> {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let result = (|| {
            if !enumerate().iter().any(|device| device.id == id) {
                return Err("장치가 연결되어 있지 않습니다. 다시 연결한 뒤 시도해 주세요.".to_string());
            }
            let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
            SHParseDisplayName(&HSTRING::from(id), None, &mut pidl, 0, None)
                .map_err(|e| format!("장치를 찾지 못했습니다: {e}"))?;
            let mut info = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                fMask: SEE_MASK_IDLIST,
                lpIDList: pidl as *mut _,
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            let opened = ShellExecuteExW(&mut info);
            CoTaskMemFree(Some(pidl as *const _));
            opened.map_err(|e| format!("Windows 탐색기로 열지 못했습니다: {e}"))
        })();
        if initialized { CoUninitialize(); }
        result
    }

    #[cfg(test)]
    mod tests {
        /// Lists connected phones — run manually: `cargo test portable_devices -- --ignored --nocapture`.
        #[test]
        #[ignore]
        fn lists_portable_devices() {
            println!("{:#?}", unsafe { super::list() });
            println!("signature {}", super::super::commands::device_signature());
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol("thumb", |_ctx, request, responder| {
            handle_thumb_request(request, responder)
        })
        .register_asynchronous_uri_scheme_protocol("media", |_ctx, request, responder| {
            handle_media_request(request, responder)
        })
        .setup(|app| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") { external_drop::install(&window)?; }
            prune_thumb_cache(14);
            // Kick off prewarm before React even loads, from a background thread.
            // The 400ms delay ensures WebView2/HWND is fully initialized before we grab it.
            #[cfg(windows)]
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(400));
                    use tauri::Manager;
                    if let Some(window) = handle.get_webview_window("main") {
                        if let Ok(hwnd) = window.hwnd() {
                            let hwnd_val = hwnd.0 as isize;
                            let _ = window.run_on_main_thread(move || unsafe {
                                commands::prewarm_shell_impl(
                                    windows::Win32::Foundation::HWND(hwnd_val as *mut _),
                                );
                            });
                        }
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_drives,
            commands::get_drive_capacity,
            commands::get_special_folders,
            commands::get_quick_access_folders,
            commands::get_portable_devices,
            commands::open_portable_device,
            commands::device_signature,
            commands::list_directory,
            commands::list_subdirectories,
            commands::prewarm_network_path,
            commands::get_parent_path,
            commands::dir_signature,
            commands::copy_items,
            commands::move_items,
            commands::find_paste_conflicts,
            commands::cancel_paste,
            commands::measure_folder,
            commands::cancel_folder_size,
            commands::delete_items,
            commands::rename_item,
            commands::create_folder,
            commands::open_item,
            commands::open_terminal,
            commands::compress_to_zip,
            commands::extract_zip,
            commands::create_file,
            commands::show_shell_context_menu,
            commands::show_shell_background_menu,
            commands::shell_paste_to,
            commands::shell_right_drop,
            commands::prewarm_shell,
            commands::recycle_items,
            commands::connect_network_share,
            commands::set_clipboard_files,
            commands::get_clipboard_files,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
