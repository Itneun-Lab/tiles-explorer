use std::path::{Path, PathBuf};

pub(crate) fn directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || path.as_os_str().to_string_lossy().contains('\0') || !path.is_dir() {
        return Err(format!("유효한 절대 작업 폴더가 아닙니다: {}", path.display()));
    }
    Ok(path.to_path_buf())
}

pub(crate) fn working_directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || path.as_os_str().to_string_lossy().contains('\0') {
        return Err("실행 대상은 절대 파일 경로여야 합니다.".into());
    }
    let metadata = std::fs::metadata(path).map_err(|e| format!("실행 대상 확인 실패: {e}"))?;
    if metadata.is_dir() { return Ok(path.to_path_buf()); }
    path.parent().map(Path::to_path_buf).ok_or_else(|| "작업 폴더를 찾을 수 없습니다.".into())
}

#[cfg(windows)]
pub(crate) fn open(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SHELLEXECUTEINFOW, SEE_MASK_NOASYNC};
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let cwd = working_directory(path)?;
    let file: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let directory: Vec<u16> = cwd.as_os_str().encode_wide().chain(Some(0)).collect();
    struct ComGuard(bool);
    impl Drop for ComGuard { fn drop(&mut self) { if self.0 { unsafe { CoUninitialize() }; } } }
    let _com = ComGuard(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok());
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    // Wait for shell dispatch before releasing the worker's COM apartment.
    info.fMask = SEE_MASK_NOASYNC;
    info.lpFile = PCWSTR(file.as_ptr());
    info.lpDirectory = PCWSTR(directory.as_ptr());
    info.nShow = SW_SHOWNORMAL.0;
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| format!("파일 열기 실패: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launch_uses_each_files_parent_without_changing_the_app_working_directory() {
        let before=std::env::current_dir().unwrap();
        let stamp=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base=std::fs::canonicalize(std::env::temp_dir()).unwrap();
        let root=base.join(format!("tiles-launch-test-{}-{stamp}",std::process::id()));
        std::fs::create_dir_all(root.join("한글 & space/second")).unwrap();
        for name in ["한글 & space/tool.exe","한글 & space/second/document.pdf"] {
            let file=root.join(name);std::fs::write(&file,b"fixture, never executed").unwrap();
            let cwd=working_directory(&file).unwrap();
            assert_eq!(cwd,file.parent().unwrap());
            std::fs::write(cwd.join("relative-output.txt"),b"saved in launch folder").unwrap();
            assert!(file.parent().unwrap().join("relative-output.txt").is_file());
        }
        assert_eq!(working_directory(&root).unwrap(),root);
        assert_eq!(directory(&root).unwrap(),root);
        assert!(directory(&root.join("한글 & space/tool.exe")).is_err());
        assert!(directory(Path::new("relative")).is_err());
        assert!(working_directory(Path::new("relative.exe")).is_err());
        assert!(working_directory(&root.join("missing.exe")).is_err());
        assert_eq!(std::env::current_dir().unwrap(),before);
        assert_eq!(root.parent(),Some(base.as_path()));
        std::fs::remove_dir_all(root).unwrap();
    }
}
