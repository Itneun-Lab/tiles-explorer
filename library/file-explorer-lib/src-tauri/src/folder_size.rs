//! Folder size for the Properties dialog: totals for everything inside a folder.
//! Links below the chosen folder (symbolic links, junctions) are counted but not followed, like the
//! copy walk: a junction can point back up the tree. The walk checks for cancellation at every entry.

use serde::Serialize;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone, Copy, Default, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderSize {
    pub bytes: u64,
    pub files: u64,
    pub folders: u64,
    /// Folders and entries below the chosen one that could not be read (access denied, removed
    /// meanwhile). They are left out of the totals.
    pub unreadable: u64,
}

/// `check_cancel` returns `Err` (kind `Interrupted`) to stop; that error is returned as is.
/// `on_progress` sees the running totals after each entry. A chosen folder that can't be listed is
/// an error; anything unreadable below it only adds to `unreadable`.
pub fn measure(
    root: &Path,
    check_cancel: &dyn Fn() -> io::Result<()>,
    on_progress: &mut dyn FnMut(&FolderSize),
) -> io::Result<FolderSize> {
    let mut total = FolderSize::default();
    let mut pending: Vec<PathBuf> = Vec::new();
    // The chosen folder is read even when it is itself a link: the user picked it.
    list(root, &mut total, &mut pending, check_cancel, on_progress)?;
    // A stack, not recursion: deep trees can't overflow the thread's stack.
    while let Some(dir) = pending.pop() {
        match list(&dir, &mut total, &mut pending, check_cancel, on_progress) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::Interrupted => return Err(error),
            Err(_) => total.unreadable += 1,
        }
    }
    Ok(total)
}

fn list(
    dir: &Path,
    total: &mut FolderSize,
    pending: &mut Vec<PathBuf>,
    check_cancel: &dyn Fn() -> io::Result<()>,
    on_progress: &mut dyn FnMut(&FolderSize),
) -> io::Result<()> {
    check_cancel()?;
    let mut entries = UntilError::new(fs::read_dir(dir)?);
    for entry in &mut entries {
        check_cancel()?;
        // Type and size come from the directory listing itself, so no file is opened.
        let Ok(kind) = entry.file_type() else { total.unreadable += 1; continue; };
        if kind.is_symlink() {
            if is_folder_link(&kind) { total.folders += 1; } else { total.files += 1; }
        } else if kind.is_dir() {
            total.folders += 1;
            pending.push(entry.path());
        } else {
            total.files += 1;
            match entry.metadata() {
                Ok(metadata) => total.bytes += metadata.len(),
                Err(_) => total.unreadable += 1,
            }
        }
        on_progress(total);
    }
    if entries.failed {
        // The rest of this folder could not be listed.
        total.unreadable += 1;
    }
    Ok(())
}

/// The entries of one listing, up to its first error. After an error std's Windows `ReadDir` asks
/// `FindNextFileW` again, which can keep failing (a share that drops mid-listing): reading on past
/// it would spin.
struct UntilError<I> {
    inner: I,
    failed: bool,
}

impl<I> UntilError<I> {
    fn new(inner: I) -> Self { Self { inner, failed: false } }
}

impl<T, I: Iterator<Item = io::Result<T>>> Iterator for UntilError<I> {
    type Item = T;
    fn next(&mut self) -> Option<T> {
        if self.failed { return None; }
        match self.inner.next()? {
            Ok(item) => Some(item),
            Err(_) => { self.failed = true; None }
        }
    }
}

#[cfg(windows)]
fn is_folder_link(kind: &fs::FileType) -> bool {
    use std::os::windows::fs::FileTypeExt;
    kind.is_symlink_dir()
}

#[cfg(not(windows))]
fn is_folder_link(_kind: &fs::FileType) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn tempdir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tiles-folder-size-{}-{}-{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn never() -> io::Result<()> { Ok(()) }

    #[test]
    fn nested_tree_gives_exact_totals_and_reports_progress() {
        let root = tempdir("nested");
        fs::write(root.join("a.bin"), vec![0u8; 1000]).unwrap();
        fs::create_dir_all(root.join("sub").join("deeper")).unwrap();
        fs::write(root.join("sub").join("b.bin"), vec![0u8; 2000]).unwrap();
        fs::write(root.join("sub").join("deeper").join("c.bin"), vec![0u8; 3000]).unwrap();
        fs::create_dir(root.join("empty")).unwrap();
        let mut seen = Vec::new();
        let total = measure(&root, &never, &mut |sofar| seen.push(*sofar)).unwrap();
        assert_eq!(total, FolderSize { bytes: 6000, files: 3, folders: 3, unreadable: 0 });
        assert_eq!(seen.len(), 6, "one progress call per entry");
        assert_eq!(seen.last(), Some(&total));
        assert!(seen.windows(2).all(|pair| pair[0].bytes <= pair[1].bytes));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn empty_folder_is_zero_and_a_missing_folder_is_an_error() {
        let root = tempdir("empty");
        assert_eq!(measure(&root, &never, &mut |_| {}).unwrap(), FolderSize::default());
        let missing = root.join("gone");
        assert_eq!(measure(&missing, &never, &mut |_| {}).unwrap_err().kind(), io::ErrorKind::NotFound);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_listing_that_keeps_failing_ends_at_its_first_error() {
        let mut calls = 0;
        let listing = std::iter::from_fn(|| {
            calls += 1;
            Some(if calls <= 2 { Ok(calls) } else { Err(io::Error::other("network name deleted")) })
        });
        let mut entries = UntilError::new(listing);
        assert_eq!((&mut entries).collect::<Vec<_>>(), vec![1, 2]);
        assert!(entries.failed);
        assert_eq!(entries.next(), None);
        assert_eq!(calls, 3, "the failing listing is not asked again");
    }

    #[test]
    fn cancel_stops_between_entries() {
        let root = tempdir("cancel");
        for i in 0..50 {
            let dir = root.join(format!("d{i}"));
            fs::create_dir(&dir).unwrap();
            fs::write(dir.join("f.txt"), b"12345").unwrap();
        }
        let entries = Cell::new(0u32);
        let stop_after_ten = || if entries.get() >= 10 {
            Err(io::Error::new(io::ErrorKind::Interrupted, "Cancelled"))
        } else {
            Ok(())
        };
        let error = measure(&root, &stop_after_ten, &mut |_| entries.set(entries.get() + 1)).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Interrupted);
        assert_eq!(entries.get(), 10, "no entry is read after the cancel");
        fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn junction_below_the_folder_is_counted_but_not_followed_while_a_chosen_junction_is_read() {
        let base = tempdir("junction");
        let outside = base.join("outside");
        let root = base.join("root");
        fs::create_dir(&outside).unwrap();
        fs::create_dir(&root).unwrap();
        fs::write(outside.join("big.bin"), vec![0u8; 4096]).unwrap();
        fs::write(root.join("small.bin"), vec![0u8; 10]).unwrap();
        let link = root.join("link");
        let output = std::process::Command::new("cmd.exe").args(["/d", "/c", "mklink", "/J"])
            .arg(&link).arg(&outside).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        assert_eq!(measure(&root, &never, &mut |_| {}).unwrap(), FolderSize { bytes: 10, files: 1, folders: 1, unreadable: 0 });
        // Properties of the junction itself: its contents, like Windows Explorer.
        assert_eq!(measure(&link, &never, &mut |_| {}).unwrap(), FolderSize { bytes: 4096, files: 1, folders: 0, unreadable: 0 });
        fs::remove_dir(&link).unwrap(); // removes the link only
        assert!(outside.join("big.bin").exists());
        fs::remove_dir_all(&base).unwrap();
    }
}
