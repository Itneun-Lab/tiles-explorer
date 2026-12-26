use std::{fs, path::{Path, PathBuf, Component}};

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

pub(crate) fn validate_delete_paths(paths: &[String]) -> Result<(), String> {
    if paths.is_empty() { return Err("삭제할 항목이 없습니다.".into()); }
    for raw in paths {
        let path = Path::new(raw);
        if raw.contains('\0') || !path.is_absolute() || path.file_name().is_none()
            || path.components().any(|part| matches!(part, Component::ParentDir)) {
            return Err(format!("루트 또는 잘못된 경로는 삭제할 수 없습니다: {raw}"));
        }
        let resolved = fs::canonicalize(path).map_err(|e| format!("삭제 경로 확인 실패: {raw}: {e}"))?;
        if resolved.file_name().is_none() { return Err(format!("루트는 삭제할 수 없습니다: {raw}")); }
    }
    Ok(())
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
    fn creation_collisions_and_invalid_names_never_change_existing_data() {
        let dir=fixture();let old=dir.join("Existing.txt");fs::write(&old,b"original").unwrap();
        let new=create_unique(&dir,"existing.txt",false).unwrap();assert_ne!(new,old);assert_eq!(fs::read(old).unwrap(),b"original");
        for name in ["..",r"..\bad",r"C:\bad","CON.txt","bad.","bad/child"] {assert!(create_unique(&dir,name,false).is_err());}
        assert!(create_unique(&dir,"folder",true).unwrap().is_dir());assert!(create_unique(&dir,"folder",true).unwrap().is_dir());
    }
}
