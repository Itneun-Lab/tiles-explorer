//! Explicit check -> user review -> generation. No generation during discovery.
use super::*;
use std::sync::{Arc, OnceLock};
const MAX_FILES: usize = 20_000;
const ESTIMATE: u64 = 128 * 1024;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    id: u64,
    root: String,
    recursive: bool,
    phase: String,
    photos: u64,
    videos: u64,
    total: u64,
    processed: u64,
    generated: u64,
    reused: u64,
    skipped: u64,
    failed: u64,
    estimated_bytes: u64,
    current: String,
    warning: Option<String>,
    errors: Vec<String>,
}
struct Candidate {
    path: PathBuf,
    key: PathBuf,
    video: bool,
}
struct Manifest {
    files: Vec<Candidate>,
    checked_at: Instant,
}
pub(super) struct Job {
    progress: Progress,
    manifest: Option<Manifest>,
    cancel: Arc<AtomicBool>,
}
fn state() -> &'static Mutex<Option<Job>> {
    static STATE: OnceLock<Mutex<Option<Job>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(None))
}
static CLEARING: AtomicBool = AtomicBool::new(false);
pub(crate) struct ClearPermit;
impl Drop for ClearPermit {
    fn drop(&mut self) {
        CLEARING.store(false, Ordering::SeqCst);
    }
}
fn active(phase: &str) -> bool {
    matches!(phase, "checking" | "ready" | "generating" | "cancelling")
}
fn update(id: u64, apply: impl FnOnce(&mut Progress)) {
    if let Some(job) = state().lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        if job.progress.id == id {
            apply(&mut job.progress);
        }
    }
}
fn note(progress: &mut Progress, message: String) {
    if progress.errors.len() < 12 {
        progress.errors.push(message);
    }
}
pub(crate) fn idle_for_clear() -> Result<ClearPermit, String> {
    let guard = state().lock().unwrap_or_else(|e| e.into_inner());
    if guard
        .as_ref()
        .is_some_and(|job| active(&job.progress.phase))
    {
        return Err("진행 중인 대상 확인/생성을 먼저 취소하세요.".into());
    }
    if CLEARING.swap(true, Ordering::SeqCst) {
        return Err("캐시를 비우는 중입니다.".into());
    }
    Ok(ClearPermit)
}
pub(super) fn shutdown() {
    if let Some(job) = state().lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        job.cancel.store(true, Ordering::Relaxed);
    }
}

fn collect(
    root: &Path,
    recursive: bool,
    store: &Store,
    cancel: &AtomicBool,
    progress: &mut Progress,
    publish: &mut impl FnMut(&Progress),
) -> Result<Manifest, String> {
    fn walk(
        dir: &Path,
        depth: usize,
        recursive: bool,
        store: &Store,
        cancel: &AtomicBool,
        progress: &mut Progress,
        files: &mut Vec<Candidate>,
        publish: &mut impl FnMut(&Progress),
    ) -> Result<(), String> {
        if depth > 64 {
            return Err("폴더 깊이 제한을 넘었습니다. 더 작은 범위를 선택하세요.".into());
        }
        let entries = match std::fs::read_dir(dir) {
            Ok(value) => value,
            Err(error) => {
                if depth == 0 {
                    return Err(error.to_string());
                }
                progress.skipped += 1;
                note(progress, format!("{}: {error}", dir.display()));
                return Ok(());
            }
        };
        for entry in entries {
            if STOPPING.load(Ordering::SeqCst) || cancel.load(Ordering::Relaxed) {
                return Err("취소됨".into());
            }
            let entry = match entry {
                Ok(value) => value,
                Err(error) => {
                    progress.skipped += 1;
                    note(progress, error.to_string());
                    continue;
                }
            };
            let path = entry.path();
            let meta = match std::fs::symlink_metadata(&path) {
                Ok(value) => value,
                Err(error) => {
                    progress.skipped += 1;
                    note(progress, error.to_string());
                    continue;
                }
            };
            if linked(&meta) {
                progress.skipped += 1;
                note(
                    progress,
                    format!("연결/재분석 지점 제외: {}", path.display()),
                );
                continue;
            }
            if meta.is_dir() {
                if !recursive {
                    continue;
                }
                let canonical = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
                if [
                    &store.photo,
                    &store.video,
                    &std::env::temp_dir().join("tiles-explorer-transcode"),
                ]
                .iter()
                .any(|cache| std::fs::canonicalize(cache).ok().as_ref() == Some(&canonical))
                {
                    continue;
                }
                walk(
                    &path,
                    depth + 1,
                    recursive,
                    store,
                    cancel,
                    progress,
                    files,
                    publish,
                )?;
            } else if meta.is_file() {
                let video = super::super::formats::is_video(&path);
                if !video && !super::super::formats::is_image(&path) {
                    continue;
                }
                if files.len() >= MAX_FILES {
                    return Err("대상이 20,000개를 넘습니다. 더 작은 폴더를 선택하세요.".into());
                }
                let key = store.cached(&path, WIDTH, video)?;
                files.push(Candidate {
                    path: path.clone(),
                    key,
                    video,
                });
                if video {
                    progress.videos += 1;
                } else {
                    progress.photos += 1;
                }
                progress.total = files.len() as u64;
                progress.current = path.to_string_lossy().into_owned();
                publish(progress);
            }
        }
        Ok(())
    }
    let mut files = Vec::new();
    walk(
        root, 0, recursive, store, cancel, progress, &mut files, publish,
    )?;
    Ok(Manifest {
        files,
        checked_at: Instant::now(),
    })
}
fn warning(manifest: &Manifest, store: &Store) -> Option<String> {
    let mut missing = [0u64; 2];
    for file in &manifest.files {
        if !file.key.is_file() {
            missing[usize::from(file.video)] += 1;
        }
    }
    let used = [
        usage(&store.photo, store.limit).bytes,
        usage(&store.video, store.video_limit).bytes,
    ];
    if missing
        .iter()
        .zip(used).enumerate()
        .any(|(index, (count, used))| count.saturating_mul(ESTIMATE) > store.limit(index == 1).saturating_sub(used))
    {
        return Some(
            "예상 용량이 캐시 여유보다 큽니다. 설정에서 용량을 늘리거나 더 작은 범위를 선택하세요.".into(),
        );
    }
    if missing.iter().sum::<u64>() > 0 {
        match free_space(&std::env::temp_dir()) {
            Some(free) if free < RESERVE + missing.iter().sum::<u64>() * ESTIMATE => {
                return Some("디스크 여유 공간이 부족할 것으로 예상됩니다.".into())
            }
            None => {
                return Some(
                    "디스크 여유 공간을 확인할 수 없습니다. 대상을 다시 확인하세요.".into(),
                )
            }
            _ => {}
        }
    }
    None
}
fn validate(file: &Candidate, root: &Path, store: &Store) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(&file.path) else {
        return false;
    };
    if !meta.is_file() || linked(&meta) {
        return false;
    }
    let Ok(canonical) = std::fs::canonicalize(&file.path) else {
        return false;
    };
    if !canonical.starts_with(root) {
        return false;
    }
    let mut parent = file.path.parent();
    while let Some(dir) = parent {
        if std::fs::symlink_metadata(dir)
            .ok()
            .is_none_or(|meta| linked(&meta))
        {
            return false;
        }
        if dir == root {
            break;
        }
        parent = dir.parent();
    }
    store.cached(&file.path, WIDTH, file.video).ok().as_ref() == Some(&file.key)
}
fn generate(id: u64, root: PathBuf, manifest: Manifest, store: Store, cancel: Arc<AtomicBool>) {
    let used = Mutex::new([
        usage(&store.photo, store.limit).bytes,
        usage(&store.video, store.video_limit).bytes,
    ]);
    for file in manifest.files {
        if STOPPING.load(Ordering::SeqCst) || cancel.load(Ordering::Relaxed) {
            break;
        }
        if !validate(&file, &root, &store) {
            update(id, |p| {
                p.skipped += 1;
                p.processed += 1;
                note(
                    p,
                    format!("확인 이후 변경/이동된 파일 제외: {}", file.path.display()),
                );
            });
            continue;
        }
        update(id, |p| p.current = file.path.to_string_lossy().into_owned());
        let result = store.thumbnail_with_budget(&file.path, WIDTH, &cancel, Some(&used));
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let mut blocked = false;
        update(id, |p| {
            p.processed += 1;
            match result {
                Ok((_, true)) => p.reused += 1,
                Ok((_, false)) => p.generated += 1,
                Err(error)
                    if error.contains("용량")
                        || error.contains("여유 공간")
                        || error.contains("저장 실패") =>
                {
                    p.warning = Some(error);
                    p.phase = "blocked".into();
                    blocked = true;
                }
                Err(error) => {
                    p.failed += 1;
                    note(p, format!("{}: {error}", file.path.display()));
                }
            }
        });
        if blocked {
            return;
        }
    }
    update(id, |p| {
        p.current.clear();
        p.phase = if cancel.load(Ordering::Relaxed) || STOPPING.load(Ordering::SeqCst) {
            "cancelled"
        } else {
            "completed"
        }
        .into();
        if p.failed > 0 {
            p.warning = Some(format!(
                "{}개 파일을 생성하지 못했습니다. 실패 내역을 확인하세요.",
                p.failed
            ));
        }
    });
}

#[tauri::command]
pub async fn check_thumbnail_batch(path: String, recursive: bool) -> Result<Progress, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !Path::new(&path).is_absolute() {
            return Err("절대 폴더 경로를 선택하세요.".into());
        }
        let root = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
        if !root.is_dir() {
            return Err("폴더를 선택하세요.".into());
        }
        let store = Store::default();
        for cache in [
            &store.photo,
            &store.video,
            &std::env::temp_dir().join("tiles-explorer-transcode"),
        ] {
            if std::fs::canonicalize(cache)
                .ok()
                .is_some_and(|cache| root.starts_with(cache))
            {
                return Err("캐시 폴더 자체는 대상에서 제외합니다.".into());
            }
        }
        let mut state = state().lock().unwrap_or_else(|e| e.into_inner());
        if CLEARING.load(Ordering::SeqCst) {
            return Err("캐시 비우기가 끝난 뒤 확인하세요.".into());
        }
        if state.as_ref().is_some_and(|job| {
            matches!(
                job.progress.phase.as_str(),
                "checking" | "generating" | "cancelling"
            )
        }) {
            return Err("진행 중인 작업을 먼저 중지하세요.".into());
        }
        let id = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let cancel = Arc::new(AtomicBool::new(false));
        let progress = Progress {
            id,
            root: root.to_string_lossy().into_owned(),
            recursive,
            phase: "checking".into(),
            ..Default::default()
        };
        *state = Some(Job {
            progress: progress.clone(),
            manifest: None,
            cancel: cancel.clone(),
        });
        std::thread::spawn(move || {
            let work = std::panic::catch_unwind(|| {
                let mut summary = Progress {
                    id,
                    root: root.to_string_lossy().into_owned(),
                    recursive,
                    phase: "checking".into(),
                    ..Default::default()
                };
                let result = collect(&root, recursive, &store, &cancel, &mut summary, &mut |p| {
                    update(id, |current| *current = p.clone())
                });
                if cancel.load(Ordering::Relaxed) {
                    update(id, |p| p.phase = "cancelled".into());
                    return;
                }
                match result {
                    Ok(manifest) => {
                        summary.estimated_bytes = manifest
                            .files
                            .iter()
                            .filter(|file| !file.key.is_file())
                            .count() as u64
                            * ESTIMATE;
                        summary.warning = warning(&manifest, &store);
                        summary.current.clear();
                        summary.phase = if summary.warning.is_some() {
                            "blocked"
                        } else {
                            "ready"
                        }
                        .into();
                        let mut state = self::state().lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(job) = state.as_mut().filter(|job| job.progress.id == id) {
                            if job.cancel.load(Ordering::Relaxed) {
                                job.progress.phase = "cancelled".into();
                                return;
                            }
                            job.progress = summary;
                            job.manifest = Some(manifest);
                        }
                    }
                    Err(error) => update(id, |p| {
                        p.phase = "failed".into();
                        p.warning = Some(error);
                    }),
                }
            });
            if work.is_err() {
                update(id, |p| {
                    p.phase = "failed".into();
                    p.warning = Some("대상 확인이 중단됐습니다.".into());
                });
            }
        });
        Ok(progress)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn generate_thumbnail_batch(id: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (manifest, cancel, root) = {
            let mut state = state().lock().unwrap_or_else(|e| e.into_inner());
            let job = state
                .as_mut()
                .filter(|job| job.progress.id == id && job.progress.phase == "ready")
                .ok_or("먼저 대상을 확인한 뒤 생성하세요.")?;
            let manifest = job.manifest.as_ref().ok_or("대상을 다시 확인하세요.")?;
            if manifest.checked_at.elapsed() > Duration::from_secs(600) {
                return Err("확인 후 10분이 지났습니다. 대상을 다시 확인하세요.".into());
            }
            let manifest = job.manifest.take().unwrap();
            job.progress.phase = "generating".into();
            (
                manifest,
                job.cancel.clone(),
                PathBuf::from(&job.progress.root),
            )
        };
        let store = Store::default();
        if let Some(message) = warning(&manifest, &store) {
            update(id, |p| {
                p.phase = "blocked".into();
                p.warning = Some(message.clone());
            });
            return Err(message);
        }
        if cancel.load(Ordering::Relaxed) {
            update(id, |p| p.phase = "cancelled".into());
            return Err("취소됨".into());
        }
        std::thread::spawn(move || {
            if std::panic::catch_unwind(|| generate(id, root, manifest, store, cancel)).is_err() {
                update(id, |p| {
                    p.phase = "failed".into();
                    p.warning = Some("썸네일 생성이 중단됐습니다.".into());
                });
            }
        });
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn thumbnail_batch_status() -> Option<Progress> {
    state()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|job| job.progress.clone())
}
#[tauri::command]
pub fn cancel_thumbnail_batch(id: u64) {
    if let Some(job) = state().lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        if job.progress.id == id && active(&job.progress.phase) {
            job.cancel.store(true, Ordering::Relaxed);
            job.manifest = None;
            job.progress.phase = if job.progress.phase == "ready" {
                "cancelled"
            } else {
                "cancelling"
            }
            .into();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    static TEST_STATE: Mutex<()> = Mutex::new(());
    struct Fixture {
        root: PathBuf,
        store: Store,
    }
    impl Fixture {
        fn new() -> Self {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir()
                .join(format!("tiles-batch-test-{}-{stamp}", std::process::id()));
            std::fs::create_dir_all(&root).unwrap();
            let root = std::fs::canonicalize(root).unwrap();
            let store = Store {
                photo: root.join("photo-cache"),
                video: root.join("video-cache"),
                limit: 2 * 1024 * 1024,
                video_limit: 2 * 1024 * 1024,
            };
            safe_directory(&store.photo).unwrap();
            safe_directory(&store.video).unwrap();
            Self { root, store }
        }
        fn photo(&self, name: &str) -> PathBuf {
            let path = self.root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            image::RgbImage::from_pixel(80, 40, image::Rgb([10, 60, 90]))
                .save(&path)
                .unwrap();
            path
        }
        fn inspect(&self, recursive: bool) -> (Manifest, Progress) {
            let mut progress = Progress::default();
            let manifest = collect(
                &self.root,
                recursive,
                &self.store,
                &AtomicBool::new(false),
                &mut progress,
                &mut |_| {},
            )
            .unwrap();
            (manifest, progress)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let base = std::fs::canonicalize(std::env::temp_dir()).unwrap();
            if self.root.parent() == Some(base.as_path())
                && self
                    .root
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("tiles-batch-test-")
            {
                let _ = std::fs::remove_dir_all(&self.root);
            }
        }
    }
    #[test]
    fn checking_is_read_only_and_current_folder_is_the_default_scope() {
        let f = Fixture::new();
        f.photo("one.png");
        f.photo("nested/two.png");
        std::fs::write(f.root.join("clip.mp4"), b"fixture header only").unwrap();
        std::fs::write(f.root.join("source.ts"), b"const source = 1;").unwrap();
        f.photo("photo-cache/excluded.jpg");
        let (direct, summary) = f.inspect(false);
        assert_eq!(
            (direct.files.len(), summary.photos, summary.videos),
            (2, 1, 1)
        );
        let (recursive, summary) = f.inspect(true);
        assert_eq!(
            (recursive.files.len(), summary.photos, summary.videos),
            (3, 2, 1)
        );
        assert!(direct.files.iter().all(|file| !file.key.exists()));
        assert_eq!(std::fs::read_dir(&f.store.photo).unwrap().count(), 1);
        assert_eq!(std::fs::read_dir(&f.store.video).unwrap().count(), 0);
    }
    #[test]
    fn generation_uses_only_reviewed_files_and_skips_changes_after_review() {
        let _serial = TEST_STATE.lock().unwrap();
        let f = Fixture::new();
        let changed = f.photo("changed.png");
        f.photo("unchanged.png");
        let (manifest, mut progress) = f.inspect(false);
        image::RgbImage::new(10, 20).save(&changed).unwrap();
        let original = std::fs::read(&changed).unwrap();
        let added = f.photo("added-after-review.png");
        let cancel = Arc::new(AtomicBool::new(false));
        let id = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        progress.id = id;
        progress.phase = "generating".into();
        *state().lock().unwrap() = Some(Job {
            progress,
            manifest: None,
            cancel: cancel.clone(),
        });
        cancel_thumbnail_batch(id + 1);
        assert!(!cancel.load(Ordering::Relaxed));
        generate(id, f.root.clone(), manifest, f.store.clone(), cancel);
        let result = thumbnail_batch_status().unwrap();
        assert_eq!(
            (result.processed, result.generated, result.skipped),
            (2, 1, 1)
        );
        assert_eq!(result.phase, "completed");
        assert!(!f.store.cached(&added, WIDTH, false).unwrap().exists());
        assert_eq!(std::fs::read(changed).unwrap(), original);
        assert!(tauri::async_runtime::block_on(generate_thumbnail_batch(id)).is_err());
        *state().lock().unwrap() = None;
    }
    #[test]
    fn stale_or_cancelled_reviews_cannot_generate_and_checking_can_be_stopped() {
        let _serial = TEST_STATE.lock().unwrap();
        let f = Fixture::new();
        f.photo("photo.png");
        let (mut manifest, mut progress) = f.inspect(false);
        manifest.checked_at = Instant::now() - Duration::from_secs(601);
        let id = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        progress.id = id;
        progress.phase = "ready".into();
        *state().lock().unwrap() = Some(Job {
            progress,
            manifest: Some(manifest),
            cancel: Arc::new(AtomicBool::new(false)),
        });
        assert!(tauri::async_runtime::block_on(generate_thumbnail_batch(id))
            .unwrap_err()
            .contains("10분"));
        cancel_thumbnail_batch(id);
        assert_eq!(thumbnail_batch_status().unwrap().phase, "cancelled");
        assert!(tauri::async_runtime::block_on(generate_thumbnail_batch(id)).is_err());
        let mut progress = Progress::default();
        assert!(collect(
            &f.root,
            true,
            &f.store,
            &AtomicBool::new(true),
            &mut progress,
            &mut |_| {}
        )
        .is_err());
        assert_eq!(usage(&f.store.photo, f.store.limit).files, 0);
        *state().lock().unwrap() = None;
    }
    #[test]
    fn capacity_is_checked_before_generation_and_again_before_writing() {
        let mut f = Fixture::new();
        let photo = f.photo("one.png");
        f.photo("two.png");
        let (manifest, _) = f.inspect(false);
        f.store.limit = ESTIMATE;
        assert!(warning(&manifest, &f.store).is_some());
        let full = Mutex::new([f.store.limit, 0]);
        assert!(f
            .store
            .thumbnail_with_budget(&photo, WIDTH, &AtomicBool::new(false), Some(&full))
            .unwrap_err()
            .contains("용량"));
        assert_eq!(usage(&f.store.photo, f.store.limit).files, 0);
    }

    #[test]
    fn photo_and_video_review_budgets_are_independent() {
        let mut f = Fixture::new();
        f.photo("one.png");
        let (mut manifest, _) = f.inspect(false);
        f.store.video_limit = 0;
        assert!(warning(&manifest, &f.store).is_none(), "full video cache must not block photo generation");
        manifest.files[0].video = true;
        assert!(warning(&manifest, &f.store).is_some(), "video uses its own budget");
    }
}
