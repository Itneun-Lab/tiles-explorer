use std::{ffi::OsString, fs, path::{Component, Path, PathBuf, Prefix}};

pub(crate) fn validate_name(name: &str) -> Result<(), String> {
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|suffix| ["1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³"].contains(&suffix));
    if name.is_empty() || name == "." || name == ".."
        || name.ends_with(['.', ' ']) || device
        || name.chars().any(|ch| ch.is_control() || ['/', '\\', ':', '<', '>', '"', '|', '?', '*'].contains(&ch)) {
        return Err("사용할 수 없는 이름입니다. \\ / : * ? \" < > | 문자, 끝의 마침표·공백, CON 같은 예약 이름은 쓸 수 없습니다.".to_string());
    }
    Ok(())
}

/// Win32 path normalisation drops trailing dots and spaces from a component, so an ordinary call on
/// `report.` acts on its sibling `report`. Recycling, copying and archiving refuse such paths.
pub(crate) fn has_trailing_dot_or_space(path: &Path) -> bool {
    path.components().any(|part| matches!(part, Component::Normal(name)
        if matches!(name.as_encoded_bytes().last(), Some(b'.' | b' '))))
}

/// For commands that hand paths to the Windows shell or clipboard, which would act on the sibling.
pub(crate) fn refuse_trailing_dot_or_space<'a>(paths: impl IntoIterator<Item = &'a str>) -> Result<(), String> {
    match paths.into_iter().find(|p| has_trailing_dot_or_space(Path::new(p))) {
        Some(path) => Err(format!("이름이 마침표나 공백으로 끝나는 항목(또는 그런 폴더 안의 항목)은 이 작업에 쓸 수 없습니다. Windows가 이름이 비슷한 다른 항목으로 처리합니다. 이름을 바꾼 뒤 다시 시도하세요: {path}")),
        None => Ok(()),
    }
}

/// The `\\?\` form of an absolute path, which Windows takes literally.
/// `None` for roots, relative or device paths, `.`, `..` and NUL.
fn exact_path(raw: &str) -> Option<PathBuf> {
    if raw.contains('\0') { return None; }
    let raw = raw.replace('/', r"\");
    // Checked on the text: `Path::components` drops `.`, which would make `dir\.` delete `dir`.
    if raw.split('\\').any(|segment| segment == "." || segment == "..") { return None; }
    let path = Path::new(&raw);
    if !path.is_absolute() || path.file_name().is_none() { return None; }
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else { return None };
    let mut exact = match prefix.kind() {
        Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => OsString::from(format!(r"\\?\{}:", drive as char)),
        Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
            let mut unc = OsString::from(r"\\?\UNC\");
            unc.push(server);
            unc.push(r"\");
            unc.push(share);
            unc
        }
        // `\\?\GLOBALROOT\...`, `\\?\pipe\...`, `\\.\...`: device namespaces, never a listed item.
        Prefix::Verbatim(_) | Prefix::DeviceNS(_) => return None,
    };
    for part in parts {
        if let Component::Normal(name) = part {
            exact.push(r"\");
            exact.push(name);
        }
    }
    Some(exact.into())
}

/// Checks every path before anything is deleted and returns the exact paths to act on.
pub(crate) fn validate_delete_paths(paths: &[String]) -> Result<Vec<PathBuf>, String> {
    if paths.is_empty() { return Err("삭제할 항목이 없습니다.".into()); }
    paths.iter().map(|raw| {
        let exact = exact_path(raw).ok_or_else(|| format!("루트 또는 잘못된 경로는 삭제할 수 없습니다: {raw}"))?;
        // Inside `folder.` the list showed `folder`'s items (the listing normalises), so the exact path
        // could name an item that was never shown.
        if exact.parent().is_some_and(has_trailing_dot_or_space) {
            return Err(format!("이름 끝이 마침표나 공백인 폴더 안의 항목은 지울 수 없습니다. 폴더 이름을 바꾼 뒤 다시 시도하세요: {raw}"));
        }
        // Not canonicalize: it would resolve `report.` to its sibling `report`.
        fs::symlink_metadata(&exact).map_err(|e| format!("삭제 경로 확인 실패: {raw}: {e}"))?;
        Ok(exact)
    }).collect()
}

pub(crate) fn create_unique(parent: &Path, name: &str, directory: bool) -> Result<PathBuf, String> {
    validate_name(name)?;
    if !parent.is_absolute() || !parent.is_dir() { return Err("유효한 상위 폴더가 필요합니다.".into()); }
    for index in 1..=1000 {
        let candidate = if index == 1 { parent.join(name) } else {
            let (stem, extension) = if directory { (name, None) } else {
                match name.rfind('.') { Some(dot) if dot > 0 => (&name[..dot], Some(&name[dot..])), _ => (name, None) }
            };
            parent.join(format!("{stem} ({index}){}", extension.unwrap_or("")))
        };
        let result = if directory { fs::create_dir(&candidate) } else {
            fs::OpenOptions::new().write(true).create_new(true).open(&candidate).map(|_| ())
        };
        match result {
            Ok(()) => return Ok(candidate),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("만들기 실패: {e}")),
        }
    }
    Err("사용 가능한 이름이 없습니다.".into())
}

#[cfg(all(test,windows))]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let path=std::env::temp_dir().join(format!("tiles-safety-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir(&path).unwrap(); path
    }
    #[test]
    fn roots_relative_and_parent_traversal_are_rejected_before_any_deletion() {
        for path in [r"C:\",r"D:\",r"\\server\share",r"\\server\share\","",r"relative.txt",r"C:\folder\..\file"] {
            assert!(validate_delete_paths(&[path.into()]).is_err(),"{path}");
        }
        let dir=fixture();let file=dir.join("keep.txt");fs::write(&file,b"keep").unwrap();
        assert!(validate_delete_paths(&[file.to_string_lossy().into_owned(),r"C:\".into()]).is_err());
        assert_eq!(fs::read(&file).unwrap(),b"keep");assert!(validate_delete_paths(&[file.to_string_lossy().into_owned()]).is_ok());
    }
    #[test]
    fn delete_paths_become_exact_verbatim_paths() {
        for (raw, exact) in [
            (r"C:\dir\report.", r"\\?\C:\dir\report."),
            ("C:/dir /report. ", r"\\?\C:\dir \report. "),
            (r"\\server\share\dir\report.", r"\\?\UNC\server\share\dir\report."),
            (r"\\?\C:\dir\report.", r"\\?\C:\dir\report."),
            (r"\\?\UNC\server\share/report.", r"\\?\UNC\server\share\report."),
        ] {
            assert_eq!(exact_path(raw).unwrap().as_os_str(), exact, "{raw}");
        }
        for raw in [r"\\?\C:\", r"\\?\UNC\server\share", r"\\.\C:\dir\file", r"C:file", "C:\\a\0b",
            r"C:\dir\folder.\.", r"C:\dir\.\file", r"C:\dir\..\file", r"\\?\C:\dir\..\file",
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\file", r"\\?\pipe\name"] {
            assert!(exact_path(raw).is_none(), "{raw:?}");
        }
    }
    #[test]
    fn items_inside_a_trailing_dot_folder_are_not_deleted() {
        let dir = fixture();
        let exact = |path: &Path| format!(r"\\?\{}", path.display());
        let folder = dir.join("folder.");
        fs::create_dir(exact(&folder)).unwrap();
        fs::write(exact(&folder.join("a.txt")), b"hidden").unwrap();
        let error = validate_delete_paths(&[folder.join("a.txt").to_string_lossy().into_owned()]).unwrap_err();
        assert!(error.contains("폴더 안의 항목"), "{error}");
        assert_eq!(fs::read(exact(&folder.join("a.txt"))).unwrap(), b"hidden");
        // The folder itself can still be deleted exactly.
        assert!(validate_delete_paths(&[folder.to_string_lossy().into_owned()]).is_ok());
        fs::remove_dir_all(exact(&dir)).unwrap();
    }
    #[test]
    fn trailing_dot_or_space_is_detected_in_any_component() {
        for path in [r"C:\dir\report.", r"C:\dir\report ", r"C:\folder.\file", r"C:\folder \file", r"\\server\share\a...", r"\\?\C:\dir\report."] {
            assert!(has_trailing_dot_or_space(Path::new(path)), "{path}");
        }
        for path in [r"C:\", r"C:\dir\report", r"C:\.git\ a.txt", r"C:\dir\report\", r"\\server\share\a.b"] {
            assert!(!has_trailing_dot_or_space(Path::new(path)), "{path}");
        }
    }
    #[test]
    fn creation_collisions_and_invalid_names_never_change_existing_data() {
        let dir=fixture();let old=dir.join("Existing.txt");fs::write(&old,b"original").unwrap();
        let new=create_unique(&dir,"existing.txt",false).unwrap();assert_ne!(new,old);assert_eq!(fs::read(old).unwrap(),b"original");
        for name in ["..",r"..\bad",r"C:\bad","CON.txt","bad.","bad/child"] {assert!(create_unique(&dir,name,false).is_err());}
        assert!(create_unique(&dir,"folder",true).unwrap().is_dir());assert!(create_unique(&dir,"folder",true).unwrap().is_dir());
    }
}
