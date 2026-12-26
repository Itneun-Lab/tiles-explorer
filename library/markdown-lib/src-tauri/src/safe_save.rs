use std::{fs, io::{self, Write}, path::Path};

pub(crate) fn save(path: &Path, content: &[u8], expected: Option<&str>) -> io::Result<()> {
    save_with(path, expected, &mut |file| file.write_all(content))
}

fn save_with(path: &Path, expected: Option<&str>, write: &mut dyn FnMut(&mut fs::File) -> io::Result<()>) -> io::Result<()> {
    let path = if path.exists() { fs::canonicalize(path)? } else { path.to_path_buf() };
    let parent = path.parent().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Missing parent"))?;
    let mut staged = tempfile::NamedTempFile::new_in(parent)?;
    write(staged.as_file_mut())?;
    if let Ok(metadata) = fs::metadata(&path) { staged.as_file().set_permissions(metadata.permissions())?; }
    staged.as_file().sync_all()?;
    if let Some(expected) = expected {
        if fs::read_to_string(&path)? != expected {
            return Err(io::Error::new(io::ErrorKind::Other, "파일이 외부에서 변경되었습니다. 원본을 보존했습니다. 다른 이름으로 저장하세요."));
        }
    }
    // tempfile uses atomic replacement on Windows; write failures never truncate the original.
    if expected.is_some() {
        staged.persist(&path).map_err(|error| error.error)?;
    } else {
        staged.persist_noclobber(&path).map_err(|error| io::Error::new(error.error.kind(),
            format!("새 파일 저장 실패: {}. 이미 존재하는 파일은 덮어쓰지 않습니다. 다른 이름을 선택하세요.", error.error)))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_write_keeps_original_and_removes_partial_staging() {
        let dir = tempfile::tempdir().unwrap(); let path = dir.path().join("original.md");
        fs::write(&path, b"original").unwrap();
        let result = save_with(&path, Some("original"), &mut |file| { file.write_all(b"partial")?; Err(io::Error::new(io::ErrorKind::Other,"disk full")) });
        assert!(result.is_err()); assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[test]
    fn external_changes_are_preserved_and_successful_save_replaces_complete_content() {
        let dir = tempfile::tempdir().unwrap(); let path = dir.path().join("original.md");
        fs::write(&path, b"external edit").unwrap();
        assert!(save(&path, b"new", Some("old")).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"external edit");
        save(&path,b"new",Some("external edit")).unwrap(); assert_eq!(fs::read(&path).unwrap(),b"new");
    }
    #[test]
    fn new_document_never_overwrites_a_concurrently_created_file() {
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("new.md");
        fs::write(&path,b"another app").unwrap();assert!(save(&path,b"my document",None).is_err());
        assert_eq!(fs::read(&path).unwrap(),b"another app");
        let fresh=dir.path().join("fresh.md");save(&fresh,b"new",None).unwrap();assert_eq!(fs::read(&fresh).unwrap(),b"new");
    }

}
