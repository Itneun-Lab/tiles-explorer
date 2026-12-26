//! One-item file transfer. Preparation never overwrites the destination.
//! Rollback failures retain recovery files and include their path in the error.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

pub(crate) fn exists(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

// fs::rename on Windows replaces existing files. A race must fail, not clobber
// a newly created destination or a file occupying the rollback location.
#[cfg(windows)]
pub(crate) fn rename_absent(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};
    // Canonicalize only parents: preserve the link itself, and obtain Windows
    // extended-length paths for MoveFileExW just as std::fs does internally.
    let absolute = |path: &Path| -> io::Result<PathBuf> {
        let parent = path
            .parent()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Missing parent"))?;
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Missing filename"))?;
        Ok(fs::canonicalize(parent)?.join(name))
    };
    let from: Vec<u16> = absolute(from)?
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let to: Vec<u16> = absolute(to)?
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    unsafe {
        MoveFileExW(
            PCWSTR(from.as_ptr()),
            PCWSTR(to.as_ptr()),
            MOVE_FILE_FLAGS(0),
        )
    }
    .map_err(|_| io::Error::last_os_error())
}

#[cfg(not(windows))]
pub(crate) fn rename_absent(_from: &Path, _to: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "File transfers require Windows",
    ))
}

fn cross_device(e: &io::Error) -> bool {
    e.raw_os_error() == Some(if cfg!(windows) { 17 } else { 18 })
}

pub(crate) fn remove_entry(path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    // Never recursively traverse a directory link during cleanup.
    if metadata.file_type().is_symlink() {
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileTypeExt;
            if metadata.file_type().is_symlink_dir() {
                return fs::remove_dir(path);
            }
        }
        fs::remove_file(path)
    } else if metadata.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

/// What a cross-volume move left at its source.
#[derive(Default)]
struct Leftovers {
    paths: Vec<PathBuf>,
    error: Option<io::Error>,
}

impl Leftovers {
    fn keep(&mut self, path: &Path, error: Option<io::Error>) {
        self.paths.push(path.to_path_buf());
        if self.error.is_none() { self.error = error; }
    }
}

/// Removes one file or empty folder, read-only ones included.
fn remove_one(path: &Path, metadata: &fs::Metadata) -> io::Result<()> {
    let permissions = metadata.permissions();
    if permissions.readonly() {
        let mut writable = permissions.clone();
        writable.set_readonly(false);
        fs::set_permissions(path, writable)?;
    }
    let result = if metadata.is_dir() { fs::remove_dir(path) } else { fs::remove_file(path) };
    if result.is_err() && permissions.readonly() {
        let _ = fs::set_permissions(path, permissions);
    }
    result
}

/// Equal write times. FAT (2 s) and exFAT (10 ms) destinations store them rounded.
fn same_write_time(source: &fs::Metadata, copy: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const TEN_MS: u64 = 100_000; // in 100 ns units
        let (source, copy) = (source.last_write_time(), copy.last_write_time());
        source == copy || (copy % TEN_MS == 0 && source.abs_diff(copy) <= 20_000_000)
    }
    #[cfg(not(windows))]
    { source.modified().ok() == copy.modified().ok() }
}

/// Bottom-up: a file goes only if `dst` holds a file of the same size and write time and it has not
/// been written since the copy started; a folder only once empty. Everything else stays. Links are not followed.
fn remove_copied(src: &Path, dst: &Path, copy_started: SystemTime, left: &mut Leftovers) {
    let metadata = match fs::symlink_metadata(src) {
        Ok(metadata) => metadata,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return,
        Err(e) => return left.keep(src, Some(e)),
    };
    if metadata.file_type().is_symlink() {
        return left.keep(src, None);
    }
    if metadata.is_dir() {
        let entries = match fs::read_dir(src).and_then(|entries| entries.collect::<io::Result<Vec<_>>>()) {
            Ok(entries) => entries,
            Err(e) => return left.keep(src, Some(e)),
        };
        let kept_before = left.paths.len();
        for entry in entries {
            let name = entry.file_name();
            // Such a name can only have appeared during the copy, and would alias its sibling here.
            if crate::file_safety::has_trailing_dot_or_space(Path::new(&name)) {
                left.keep(&entry.path(), None);
            } else {
                remove_copied(&entry.path(), &dst.join(&name), copy_started, left);
            }
        }
        if left.paths.len() > kept_before { return; }
        // A folder created after the copy passed by is not in the destination.
        if !dst.is_dir() { return left.keep(src, None); }
    } else {
        // CopyFileEx gives the copy its source's write time, on the source's own clock. A source written
        // or replaced since then, or copied by the share-mode fallback (no time, no streams), no longer
        // matches. `copy_started` adds this PC's clock, for a write within the same time stamp.
        let copied = fs::symlink_metadata(dst).is_ok_and(|copy| copy.is_file() && copy.len() == metadata.len()
            && same_write_time(&metadata, &copy));
        let unchanged = metadata.modified().is_ok_and(|modified| modified < copy_started);
        if !copied || !unchanged { return left.keep(src, None); }
    }
    if let Err(e) = remove_one(src, &metadata) {
        left.keep(src, Some(e));
    }
}

/// Source cleanup after a cross-volume move. The copy saw only what existed while it ran, so this
/// deletes what the published destination holds and reports the rest instead of removing the tree.
fn remove_copied_source(src: &Path, dst: &Path, copy_started: SystemTime) -> io::Result<()> {
    let mut left = Leftovers::default();
    match fs::symlink_metadata(src) {
        // The user moved a link itself: its content was copied, and only the link goes.
        Ok(metadata) if metadata.file_type().is_symlink() => {
            if let Err(e) = remove_entry(src) { left.keep(src, Some(e)); }
        }
        _ => remove_copied(src, dst, copy_started, &mut left),
    }
    if left.paths.is_empty() { return Ok(()); }
    let examples = left.paths.iter().take(3).map(|p| p.display().to_string()).collect::<Vec<_>>().join(", ");
    let cause = left.error.map(|e| format!(" 첫 오류: {e}.")).unwrap_or_default();
    Err(io::Error::new(io::ErrorKind::Other, format!(
        "'{}'에 복사는 완료했지만 원본을 지우지 못했습니다: 복사본과 다르거나(복사 중에 생기거나 바뀐 항목) 삭제할 수 없는 항목 {}개를 남겨 두었습니다. 예: {examples}.{cause} 남은 원본을 확인하세요: {}",
        dst.display(), left.paths.len(), src.display())))
}

struct Stage {
    directory: PathBuf,
    payload: PathBuf,
    backup: PathBuf,
    moved_source: bool,
    backed_up: bool,
}

impl Stage {
    fn new(destination: &Path) -> io::Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let parent = destination.parent().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "Missing destination parent")
        })?;
        // create_dir reserves the staging name, including across app instances.
        for _ in 0..1000 {
            let directory = parent.join(format!(
                ".tiles-transfer-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&directory) {
                Ok(()) => {
                    return Ok(Self {
                        payload: directory.join("payload"),
                        backup: directory.join("backup"),
                        directory,
                        moved_source: false,
                        backed_up: false,
                    })
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "Cannot reserve transfer staging directory",
        ))
    }

    fn rollback(
        &mut self,
        src: &Path,
        dst: &Path,
        error: io::Error,
        rename: &mut dyn FnMut(&Path, &Path) -> io::Result<()>,
    ) -> io::Error {
        let mut failures = Vec::new();
        if self.backed_up {
            match rename(&self.backup, dst) {
                Ok(()) => self.backed_up = false,
                Err(e) => failures.push(format!(
                    "기존 대상 복구 실패: {e}; 백업: {}",
                    self.backup.display()
                )),
            }
        }
        if self.moved_source {
            match rename(&self.payload, src) {
                Ok(()) => self.moved_source = false,
                Err(e) => failures.push(format!(
                    "원본 복구 실패: {e}; 원본 보관 위치: {}",
                    self.payload.display()
                )),
            }
        }
        if failures.is_empty() {
            error
        } else {
            // Do not report Interrupted: callers turn that into plain "Cancelled",
            // which would hide the only recovery path from the user.
            io::Error::new(
                io::ErrorKind::Other,
                format!("{error}; {}", failures.join("; ")),
            )
        }
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        // A panic or failed rollback must never delete the only surviving copy.
        if !self.moved_source && !self.backed_up {
            let _ = fs::remove_dir_all(&self.directory);
        }
    }
}

/// Returns true when a same-volume rename avoided copying.
pub(crate) fn transfer(
    src: &Path,
    dst: &Path,
    replace: bool,
    moving: bool,
    check_cancel: &dyn Fn() -> io::Result<()>,
    copy: &mut dyn FnMut(&Path, &Path) -> io::Result<()>,
) -> io::Result<bool> {
    transfer_with(
        src,
        dst,
        replace,
        moving,
        check_cancel,
        copy,
        &mut rename_absent,
    )
}

pub(crate) fn transfer_with(
    src: &Path,
    dst: &Path,
    replace: bool,
    moving: bool,
    check_cancel: &dyn Fn() -> io::Result<()>,
    copy: &mut dyn FnMut(&Path, &Path) -> io::Result<()>,
    rename: &mut dyn FnMut(&Path, &Path) -> io::Result<()>,
) -> io::Result<bool> {
    // Reject source/destination aliasing and ancestor replacement independently
    // of the UI's conflict preflight. Both parents must already exist.
    let source = fs::canonicalize(src)?;
    let parent = fs::canonicalize(dst.parent().ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidInput, "Missing destination parent")
    })?)?;
    let target =
        parent.join(dst.file_name().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "Missing destination name")
        })?);
    let target = fs::canonicalize(&target).unwrap_or(target);
    if source.starts_with(&target) || (src.is_dir() && parent.starts_with(&source)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Source and destination overlap",
        ));
    }
    if replace && dst.is_dir() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput,
            "기존 폴더 전체 교체는 지원하지 않습니다. 둘 다 유지하거나 별도 폴더에 복사하세요."));
    }
    check_cancel()?;
    let mut stage = Stage::new(dst)?;
    fs::write(
        stage.directory.join("recovery.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "source": src, "destination": dst, "moving": moving,
            "payload": "payload", "previousDestination": "backup"
        }))?,
    )?;
    // Cross-volume move = Windows Explorer's copy-then-delete: the copy is staged and
    // published first, and the source is removed only after the destination is in place.
    let mut copied_for_move = false;
    let mut copy_started = SystemTime::UNIX_EPOCH;
    let prepare = (|| {
        if moving {
            match rename(src, &stage.payload) {
                Ok(()) => {
                    stage.moved_source = true;
                    return Ok(());
                }
                Err(e) if cross_device(&e) => copied_for_move = true,
                Err(e) => return Err(e),
            }
        }
        copy_started = SystemTime::now();
        copy(src, &stage.payload)
    })();
    if let Err(e) = prepare {
        return Err(stage.rollback(src, dst, e, rename));
    }

    let commit = (|| {
        check_cancel()?;
        if replace && dst.is_dir() { return Err(io::Error::new(io::ErrorKind::InvalidInput, "기존 폴더를 교체할 수 없습니다.")); }
        if replace && exists(dst)? {
            rename(dst, &stage.backup)?;
            stage.backed_up = true;
        }
        rename(&stage.payload, dst)
    })();
    if let Err(e) = commit {
        return Err(stage.rollback(src, dst, e, rename));
    }
    let renamed = stage.moved_source;
    stage.moved_source = false;
    // Same-volume moves publish the renamed source; cross-volume moves published a copy.
    if stage.backed_up {
        remove_entry(&stage.backup).map_err(|e| {
            io::Error::new(
                io::ErrorKind::Other,
                format!(
                    "대상 '{}'에 작업 완료했지만 이전 파일 정리 실패: {e}; 백업: {}",
                    dst.display(),
                    stage.backup.display()
                ),
            )
        })?;
        stage.backed_up = false;
    }
    if copied_for_move {
        // The destination is complete; whatever cannot be removed safely stays at the source.
        remove_copied_source(src, dst, copy_started)?;
    }
    Ok(renamed)
}

/// Prepare a complete new archive/folder, then publish without replacing anything.
pub(crate) fn publish_new(
    destination: &Path, directory: bool,
    build: &mut dyn FnMut(&Path) -> io::Result<()>,
) -> io::Result<PathBuf> {
    if !destination.is_absolute() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Archive output requires an absolute path"));
    }
    let mut stage = Stage::new(destination)?;
    if !directory { stage.payload = stage.directory.join("payload.zip"); }
    build(&stage.payload)?;
    let name = destination.file_name().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Missing output name"))?.to_string_lossy();
    let (stem, ext) = if directory { (name.as_ref(), String::new()) } else {
        (destination.file_stem().and_then(|s| s.to_str()).unwrap_or(&name),
         destination.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default())
    };
    for index in 1..=1000 {
        let target = if index == 1 { destination.to_path_buf() } else {
            destination.with_file_name(format!("{stem} ({index}){ext}"))
        };
        match rename_absent(&stage.payload, &target) {
            Ok(()) => return Ok(target),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "No available output name"))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn archive_relative_outputs_are_rejected_before_any_build_or_staging() {
        for path in ["file.zip", "tiles-never-created-for-test/output.zip"] {
            let mut called=false;
            let result=publish_new(Path::new(path),false,&mut |_| { called=true; Ok(()) });
            assert_eq!(result.unwrap_err().kind(),io::ErrorKind::InvalidInput);
            assert!(!called);
        }
    }
    use std::cell::Cell;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "tiles-transfer-tests-{}-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&path).unwrap();
            fs::write(path.join("src"), b"new data").unwrap();
            fs::write(path.join("dst"), b"original data").unwrap();
            Self(path)
        }
        fn src(&self) -> PathBuf {
            self.0.join("src")
        }
        fn dst(&self) -> PathBuf {
            self.0.join("dst")
        }
        fn recovery(&self) -> Vec<PathBuf> {
            fs::read_dir(&self.0)
                .unwrap()
                .map(|e| e.unwrap().path())
                .filter(|p| {
                    p.file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with(".tiles-transfer-")
                })
                .collect()
        }
        fn unchanged(&self) {
            assert_eq!(fs::read(self.src()).unwrap(), b"new data");
            assert_eq!(fs::read(self.dst()).unwrap(), b"original data");
            assert!(self.recovery().is_empty());
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn copy(src: &Path, dst: &Path) -> io::Result<()> {
        fs::copy(src, dst).map(|_| ())
    }
    fn failure() -> io::Error {
        io::Error::new(io::ErrorKind::PermissionDenied, "injected failure")
    }
    fn cancelled() -> io::Error {
        io::Error::new(io::ErrorKind::Interrupted, "Cancelled")
    }

    #[test]
    fn copy_publishes_completed_data_and_removes_backup() {
        let f = Fixture::new();
        assert!(!transfer(&f.src(), &f.dst(), true, false, &|| Ok(()), &mut copy).unwrap());
        assert_eq!(fs::read(f.src()).unwrap(), b"new data");
        assert_eq!(fs::read(f.dst()).unwrap(), b"new data");
        assert!(f.recovery().is_empty());
    }

    #[test]
    fn partial_copy_failure_and_cancellation_preserve_original_destination() {
        for kind in [io::ErrorKind::Other, io::ErrorKind::Interrupted] {
            let f = Fixture::new();
            let error = transfer(
                &f.src(),
                &f.dst(),
                true,
                false,
                &|| Ok(()),
                &mut |_, dst| {
                    fs::write(dst, b"partial")?;
                    Err(io::Error::new(kind, "injected mid-copy stop"))
                },
            )
            .unwrap_err();
            assert_eq!(error.kind(), kind);
            f.unchanged();
        }
    }

    #[test]
    fn cancellation_after_copy_prevents_publication() {
        let f = Fixture::new();
        let cancel = Cell::new(false);
        assert!(transfer(
            &f.src(),
            &f.dst(),
            true,
            false,
            &|| if cancel.get() {
                Err(cancelled())
            } else {
                Ok(())
            },
            &mut |src, dst| {
                copy(src, dst)?;
                cancel.set(true);
                Ok(())
            }
        )
        .is_err());
        f.unchanged();
    }

    #[test]
    fn fast_move_skips_copy_and_publishes_source() {
        let f = Fixture::new();
        assert!(transfer(
            &f.src(),
            &f.dst(),
            true,
            true,
            &|| Ok(()),
            &mut |_, _| panic!("same-volume move must not copy")
        )
        .unwrap());
        assert!(!f.src().exists());
        assert_eq!(fs::read(f.dst()).unwrap(), b"new data");
        assert!(f.recovery().is_empty());
    }

    #[test]
    fn cancelled_fast_move_restores_source() {
        let f = Fixture::new();
        let checks = Cell::new(0);
        let error = transfer(
            &f.src(),
            &f.dst(),
            true,
            true,
            &|| {
                checks.set(checks.get() + 1);
                if checks.get() > 1 {
                    Err(cancelled())
                } else {
                    Ok(())
                }
            },
            &mut copy,
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Interrupted);
        f.unchanged();
    }

    #[test]
    fn failed_publication_rolls_back_target_and_moved_source() {
        for moving in [false, true] {
            let f = Fixture::new();
            assert!(transfer_with(
                &f.src(),
                &f.dst(),
                true,
                moving,
                &|| Ok(()),
                &mut copy,
                &mut |src, dst| {
                    if src.file_name().unwrap() == "payload" && dst == f.dst() {
                        Err(failure())
                    } else {
                        rename_absent(src, dst)
                    }
                }
            )
            .is_err());
            f.unchanged();
        }
    }

    #[test]
    fn failed_rollback_reports_and_retains_backup_without_clobbering_new_file() {
        let f = Fixture::new();
        let error = transfer_with(
            &f.src(),
            &f.dst(),
            true,
            true,
            &|| Ok(()),
            &mut copy,
            &mut |src, dst| {
                if src.file_name().unwrap() == "payload" && dst == f.dst() {
                    fs::write(dst, b"external file")?;
                    Err(cancelled())
                } else {
                    rename_absent(src, dst)
                }
            },
        )
        .unwrap_err();
        let recovery = f.recovery();
        assert_eq!(recovery.len(), 1);
        assert_eq!(
            fs::read(recovery[0].join("backup")).unwrap(),
            b"original data"
        );
        assert_eq!(fs::read(f.src()).unwrap(), b"new data");
        assert_eq!(fs::read(f.dst()).unwrap(), b"external file");
        assert_ne!(error.kind(), io::ErrorKind::Interrupted);
        assert!(error
            .to_string()
            .contains(&recovery[0].display().to_string()));
    }

    #[test]
    fn failed_source_rollback_keeps_only_surviving_source_in_stage() {
        let f = Fixture::new();
        let error = transfer_with(
            &f.src(),
            &f.dst(),
            true,
            true,
            &|| Ok(()),
            &mut copy,
            &mut |src, dst| {
                if src.file_name().unwrap() == "payload" && dst == f.dst() {
                    fs::write(f.src(), b"new external source")?;
                    Err(failure())
                } else {
                    rename_absent(src, dst)
                }
            },
        )
        .unwrap_err();
        let recovery = f.recovery();
        assert_eq!(recovery.len(), 1);
        assert_eq!(fs::read(recovery[0].join("payload")).unwrap(), b"new data");
        assert_eq!(fs::read(f.src()).unwrap(), b"new external source");
        assert_eq!(fs::read(f.dst()).unwrap(), b"original data");
        assert!(error
            .to_string()
            .contains(&recovery[0].display().to_string()));
    }

    #[test]
    fn no_replace_refuses_existing_and_racing_destinations() {
        let f = Fixture::new();
        assert!(transfer(&f.src(), &f.dst(), false, false, &|| Ok(()), &mut copy).is_err());
        f.unchanged();
        fs::remove_file(f.dst()).unwrap();
        assert!(
            transfer(&f.src(), &f.dst(), false, true, &|| Ok(()), &mut |_, _| Ok(
                ()
            ))
            .is_ok()
        );
        // Repeat as copy, create a competitor after preparation starts.
        fs::write(f.src(), b"new data").unwrap();
        fs::remove_file(f.dst()).unwrap();
        assert!(transfer(
            &f.src(),
            &f.dst(),
            false,
            false,
            &|| Ok(()),
            &mut |src, dst| {
                copy(src, dst)?;
                fs::write(f.dst(), b"external file")
            }
        )
        .is_err());
        assert_eq!(fs::read(f.dst()).unwrap(), b"external file");
        assert_eq!(fs::read(f.src()).unwrap(), b"new data");
        assert!(f.recovery().is_empty());
    }

    /// Cross-volume rename fails with ERROR_NOT_SAME_DEVICE (17); simulate it for `src` only.
    fn cross_volume<'a>(f: &'a Fixture) -> impl FnMut(&Path, &Path) -> io::Result<()> + 'a {
        move |src, dst| if src == f.src() { Err(io::Error::from_raw_os_error(17)) } else { rename_absent(src, dst) }
    }

    #[test]
    fn cross_volume_move_copies_publishes_then_removes_the_source() {
        let f = Fixture::new();
        let renamed = transfer_with(&f.src(), &f.dst(), true, true, &|| Ok(()), &mut copy, &mut cross_volume(&f)).unwrap();
        assert!(!renamed);
        assert_eq!(fs::read(f.dst()).unwrap(), b"new data");
        assert!(!f.src().exists());
        assert!(f.recovery().is_empty());
    }

    #[test]
    fn cross_volume_move_failure_or_cancel_before_publish_keeps_source_and_destination() {
        for error in [failure(), cancelled()] {
            let f = Fixture::new();
            let kind = error.kind();
            let mut error = Some(error);
            let result = transfer_with(&f.src(), &f.dst(), true, true, &|| Ok(()),
                &mut |_, _| Err(error.take().unwrap()), &mut cross_volume(&f));
            assert_eq!(result.unwrap_err().kind(), kind);
            f.unchanged();
        }
    }

    #[test]
    fn cross_volume_move_with_undeletable_source_keeps_both_copies() {
        use std::os::windows::fs::OpenOptionsExt;
        let f = Fixture::new();
        // Readable but not deletable while this handle is open (no FILE_SHARE_DELETE).
        let lock = fs::OpenOptions::new().read(true).share_mode(1).open(f.src()).unwrap();
        let error = transfer_with(&f.src(), &f.dst(), true, true, &|| Ok(()), &mut copy, &mut cross_volume(&f)).unwrap_err();
        drop(lock);
        assert!(error.to_string().contains("원본을 지우지 못했습니다"), "{error}");
        assert_eq!(fs::read(f.src()).unwrap(), b"new data");
        assert_eq!(fs::read(f.dst()).unwrap(), b"new data");
        assert!(f.recovery().is_empty());
    }

    #[test]
    fn locked_target_never_loses_either_file() {
        use std::os::windows::fs::OpenOptionsExt;
        let f = Fixture::new();
        let _lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(f.dst())
            .unwrap();
        assert!(transfer(&f.src(), &f.dst(), true, true, &|| Ok(()), &mut copy).is_err());
        f.unchanged();
    }

    #[test]
    fn archive_publication_preserves_existing_outputs_and_failed_builds_publish_nothing() {
        let f = Fixture::new(); let desired=f.0.join("archive.zip");
        fs::write(&desired,b"existing archive").unwrap();
        let actual=publish_new(&desired,false,&mut |stage| fs::write(stage,b"new archive")).unwrap();
        assert_eq!(fs::read(&desired).unwrap(),b"existing archive"); assert_eq!(fs::read(actual).unwrap(),b"new archive");
        let folder=f.0.join("unpacked");fs::create_dir(&folder).unwrap();fs::write(folder.join("keep"),b"keep").unwrap();
        let actual=publish_new(&folder,true,&mut |stage| {fs::create_dir(stage)?;fs::write(stage.join("new"),b"new")}).unwrap();
        assert_eq!(fs::read(folder.join("keep")).unwrap(),b"keep");assert!(actual.join("new").exists());
        let failed=f.0.join("failed");assert!(publish_new(&failed,true,&mut |stage| {fs::create_dir(stage)?;fs::write(stage.join("partial"),b"partial")?;Err(failure())}).is_err());
        assert!(!failed.exists());assert!(f.recovery().is_empty());
    }

    #[test]
    fn same_path_and_ancestor_or_descendant_transfer_are_rejected() {
        let f = Fixture::new();
        assert!(transfer(&f.src(), &f.src(), true, true, &|| Ok(()), &mut copy).is_err());
        let folder = f.0.join("folder");
        fs::create_dir(&folder).unwrap();
        fs::create_dir(folder.join("child")).unwrap();
        assert!(transfer(
            &folder,
            &folder.join("child/copy"),
            true,
            false,
            &|| Ok(()),
            &mut copy
        )
        .is_err());
        assert!(transfer(
            &folder.join("child"),
            &folder,
            true,
            true,
            &|| Ok(()),
            &mut copy
        )
        .is_err());
        f.unchanged();
    }
}
