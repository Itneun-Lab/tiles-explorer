use std::path::{Component, Path, PathBuf, Prefix};

fn resolve_directory(initial: Option<&str>, home: Option<PathBuf>) -> Result<PathBuf, String> {
    let path = match initial.filter(|path| !path.is_empty()) {
        Some(path) => PathBuf::from(path),
        None => home.ok_or("기본 사용자 폴더를 찾을 수 없습니다. 작업 폴더를 선택하세요.")?,
    };
    if !path.is_absolute() || path.as_os_str().to_string_lossy().contains('\0') || !path.is_dir() {
        return Err(format!(
            "유효한 절대 작업 폴더가 아닙니다: {}",
            path.display()
        ));
    }
    Ok(path)
}
/// cmd.exe only starts in a folder with a drive letter. Given a network folder (`\\server\share`) it
/// prints a warning and starts in C:\Windows instead, where an AI CLI's line would then run. Other
/// shells (PowerShell) start there fine.
pub(crate) fn check_shell_directory(shell_bin: &str, cwd: &Path) -> Result<(), String> {
    let is_cmd = Path::new(shell_bin)
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("cmd.exe") || name.eq_ignore_ascii_case("cmd"));
    let drive = matches!(cwd.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)));
    if is_cmd && !drive {
        return Err(format!(
            "CMD는 네트워크 경로를 작업 폴더로 쓸 수 없습니다: {}. 드라이브 문자로 연결한 경로에서 열거나 PowerShell을 쓰세요.",
            cwd.display()
        ));
    }
    Ok(())
}
pub(crate) fn directory(initial: Option<&str>) -> Result<PathBuf, String> {
    let home =
        std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    resolve_directory(initial, home)
}
pub(crate) fn shell_result(code: isize) -> Result<(), String> {
    if code <= 32 {
        Err(format!(
            "관리자 터미널 실행이 취소되었거나 실패했습니다 (code {code})."
        ))
    } else {
        Ok(())
    }
}

#[cfg(windows)]
pub(crate) fn open_admin(initial: Option<&str>, kind: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let cwd = directory(initial)?;
    let directory: Vec<u16> = cwd.as_os_str().encode_wide().chain(Some(0)).collect();
    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }
    let _com = ComGuard(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok());
    let verb: Vec<u16> = "runas\0".encode_utf16().collect();
    let (file, params) = admin_command(kind)?;
    check_shell_directory(&file, &cwd)?;
    let file: Vec<u16> = file.encode_utf16().chain(Some(0)).collect();
    // The directory is data, never interpolated into a `cd` command.
    let params: Vec<u16> = params.encode_utf16().chain(Some(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR(params.as_ptr()),
            PCWSTR(directory.as_ptr()),
            SW_SHOWNORMAL,
        )
    };
    shell_result(result.0 as isize)
}

/// The program and its arguments for the elevated terminal. The program is a System32 file by full
/// path: ShellExecuteW looks a bare name up in `lpDirectory` (the project folder) first, which would
/// run a downloaded project's `cmd.exe` with administrator rights.
fn admin_command(kind: &str) -> Result<(String, &'static str), String> {
    let (program, params) = match kind {
        "cmd" => (crate::cli_launch::trusted_shell("cmd.exe"), "/D /K"),
        "powershell" => (crate::cli_launch::trusted_shell("powershell.exe"), "-NoExit"),
        _ => return Err("관리자 실행은 CMD와 PowerShell만 지원합니다.".into()),
    };
    Ok((program, params))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_path_defaults_to_home_and_bad_paths_fail_without_process_launch() {
        let home = std::env::temp_dir();
        let before = std::env::current_dir().unwrap();
        assert_eq!(resolve_directory(None, Some(home.clone())).unwrap(), home);
        assert_eq!(
            resolve_directory(Some(""), Some(home.clone())).unwrap(),
            home
        );
        assert!(resolve_directory(None, None).is_err());
        assert!(resolve_directory(Some("relative"), Some(home.clone())).is_err());
        assert!(resolve_directory(Some("C:\\invalid\0trailing"), None).is_err());
        assert_eq!(std::env::current_dir().unwrap(), before);
    }
    #[test]
    fn cmd_refuses_a_folder_without_a_drive_letter_and_powershell_does_not() {
        let cmd = crate::cli_launch::trusted_shell("cmd.exe");
        let powershell = crate::cli_launch::trusted_shell("powershell.exe");
        for folder in [r"\\server\share\project", r"\\?\UNC\server\share", r"\\?\C:\project", r"\\.\C:\project"] {
            let error = check_shell_directory(&cmd, Path::new(folder)).unwrap_err();
            assert!(error.contains(folder), "{error}");
            assert!(check_shell_directory("cmd", Path::new(folder)).is_err(), "{folder}");
            assert!(check_shell_directory(&powershell, Path::new(folder)).is_ok(), "{folder}");
        }
        for folder in [r"C:\project", r"Z:\mapped share\project"] {
            assert!(check_shell_directory(&cmd, Path::new(folder)).is_ok(), "{folder}");
        }
    }
    #[test]
    fn shell_cancellation_and_failures_are_not_reported_as_success() {
        for code in [0, 2, 3, 5, 8, 26, 31, 32] {
            assert!(shell_result(code).is_err());
        }
        for code in [33, 42, 1024] {
            assert!(shell_result(code).is_ok());
        }
    }
    #[test]
    fn admin_uses_selected_shell_and_does_not_interpolate_directory_in_arguments() {
        let (cmd, params) = admin_command("cmd").unwrap();
        assert!(cmd.to_ascii_lowercase().ends_with(r"\system32\cmd.exe") && std::path::Path::new(&cmd).is_absolute(), "{cmd}");
        assert_eq!(params, "/D /K");
        let (powershell, params) = admin_command("powershell").unwrap();
        assert!(powershell.to_ascii_lowercase().ends_with(r"\windowspowershell\v1.0\powershell.exe") && std::path::Path::new(&powershell).is_absolute(), "{powershell}");
        assert_eq!(params, "-NoExit");
        assert!(admin_command("claude").is_err());
    }
}
