//! On-demand image/video thumbnails and separate cache management.
pub mod batch;
pub mod settings;
#[cfg(windows)]
mod shell;
use super::{generate_thumbnail, thumb_cache_dir, thumb_cache_key};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};

const WIDTH: u32 = 512;
const RESERVE: u64 = 256 * 1024 * 1024;
static SEQUENCE: AtomicU64 = AtomicU64::new(1);
pub(crate) static WRITE_LOCK: Mutex<()> = Mutex::new(());
static DECODER: Mutex<()> = Mutex::new(());
static STOPPING: AtomicBool = AtomicBool::new(false);
static ACTIVE_FRAMES: AtomicUsize = AtomicUsize::new(0);
struct FrameActivity;
impl Drop for FrameActivity {
    fn drop(&mut self) {
        ACTIVE_FRAMES.fetch_sub(1, Ordering::SeqCst);
    }
}
pub fn shutdown() {
    STOPPING.store(true, Ordering::SeqCst);
    batch::shutdown();
    let started = Instant::now();
    while ACTIVE_FRAMES.load(Ordering::SeqCst) > 0 && started.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(10));
    }
}
fn decoder(cancel: &AtomicBool) -> Result<std::sync::MutexGuard<'static, ()>, String> {
    loop {
        if STOPPING.load(Ordering::SeqCst) || cancel.load(Ordering::Relaxed) {
            return Err("취소됨".into());
        }
        match DECODER.try_lock() {
            Ok(guard) => return Ok(guard),
            Err(std::sync::TryLockError::Poisoned(error)) => return Ok(error.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(Duration::from_millis(30))
            }
        }
    }
}

#[derive(Clone)]
struct Store {
    photo: PathBuf,
    video: PathBuf,
    limit: u64,
    video_limit: u64,
}
impl Default for Store {
    fn default() -> Self {
        let policy = settings::current();
        Self {
            photo: thumb_cache_dir(),
            video: std::env::temp_dir().join("tiles-explorer-video-thumbs"),
            limit: policy.limit(false),
            video_limit: policy.limit(true),
        }
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheUsage {
    bytes: u64,
    files: u64,
    max_bytes: u64,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCacheUsage {
    photo: CacheUsage,
    video: CacheUsage,
    free_bytes: Option<u64>,
    settings: settings::CacheSettings,
}

fn safe_directory(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if linked(&std::fs::symlink_metadata(dir).map_err(|e| e.to_string())?) {
        return Err("캐시 폴더가 연결 경로입니다".into());
    }
    Ok(())
}
pub(crate) fn linked(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}
pub(crate) fn cache_file(path: &Path) -> bool {
    path.extension().is_some_and(|e| e == "jpg")
        && path
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn usage(dir: &Path, limit: u64) -> CacheUsage {
    let mut result = CacheUsage {
        max_bytes: limit,
        ..Default::default()
    };
    if std::fs::symlink_metadata(dir)
        .ok()
        .is_some_and(|m| linked(&m))
    {
        return result;
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            if !cache_file(&entry.path()) {
                continue;
            }
            if let Ok(meta) = std::fs::symlink_metadata(entry.path()) {
                if meta.is_file() && !linked(&meta) {
                    result.bytes += meta.len();
                    result.files += 1;
                }
            }
        }
    }
    result
}
#[cfg(windows)]
fn free_space(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            path: *const u16,
            available: *mut u64,
            total: *mut u64,
            free: *mut u64,
        ) -> i32;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(available)
}
#[cfg(not(windows))]
fn free_space(_path: &Path) -> Option<u64> {
    None
}

impl Store {
    fn limit(&self, video: bool) -> u64 { if video { self.video_limit } else { self.limit } }
    fn dir(&self, video: bool) -> &Path {
        if video {
            &self.video
        } else {
            &self.photo
        }
    }
    fn cached(&self, path: &Path, width: u32, video: bool) -> Result<PathBuf, String> {
        let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
        Ok(self.dir(video).join(thumb_cache_key(
            &path.to_string_lossy(),
            &meta,
            if video { WIDTH } else { width },
        )))
    }
    fn thumbnail(
        &self,
        path: &Path,
        width: u32,
        cancel: &AtomicBool,
    ) -> Result<(Vec<u8>, bool), String> {
        self.thumbnail_with_budget(path, width, cancel, None)
    }
    fn thumbnail_with_budget(
        &self, path: &Path, width: u32, cancel: &AtomicBool,
        budget: Option<&Mutex<[u64; 2]>>,
    ) -> Result<(Vec<u8>, bool), String> {
        if cancel.load(Ordering::Relaxed) {
            return Err("취소됨".into());
        }
        let video = super::formats::is_video(path);
        if !video && !super::formats::is_image(path) {
            return Err("지원하지 않는 미디어".into());
        }
        let cached = self.cached(path, width, video)?;
        if let Ok(bytes) = std::fs::read(&cached) {
            if bytes.starts_with(&[0xff, 0xd8]) {
                return Ok((bytes, true));
            }
        }
        safe_directory(self.dir(video))?;
        // Reuse cache entries written by older versions at the current path.
        let metadata = std::fs::metadata(path).map_err(|error| error.to_string())?;
        let legacy = self.dir(video).join(super::legacy_thumb_cache_key(&path.to_string_lossy(), &metadata, if video { WIDTH } else { width }));
        if legacy != cached {
            if let Ok(bytes) = std::fs::read(&legacy) {
                if bytes.starts_with(&[0xff, 0xd8]) {
                    let _write = WRITE_LOCK.lock().unwrap_or_else(|error| error.into_inner());
                    if !cached.is_file() { let _ = std::fs::rename(&legacy, &cached); }
                    return Ok((bytes, true));
                }
            }
        }
        // Serialize the shell's thumbnail handlers and recheck after waiting: multiple tiles
        // asking for the same video must not run the same handler twice.
        let _decoder = if video { Some(decoder(cancel)?) } else { None };
        if cancel.load(Ordering::Relaxed) {
            return Err("취소됨".into());
        }
        if let Ok(bytes) = std::fs::read(&cached) {
            if bytes.starts_with(&[0xff, 0xd8]) {
                return Ok((bytes, true));
            }
        }
        let bytes = if video {
            self.shell_thumbnail(path, WIDTH, cancel)?
        } else {
            // Smaller views can derive from an existing 512px image cache
            // copy rather than decoding the large original again.
            let seed = self.cached(path, WIDTH, false)?;
            let from_seed = if width < WIDTH && seed.is_file() {
                generate_thumbnail(&seed.to_string_lossy(), width).ok()
            } else {
                None
            };
            from_seed
                .or_else(|| generate_thumbnail(&path.to_string_lossy(), width).ok())
                .map(Ok)
                .unwrap_or_else(|| {
                    // The `image` crate could not read it (HEIC, AVIF, ...): ask Windows for its thumbnail.
                    let _decoder = decoder(cancel)?;
                    self.shell_thumbnail(path, width, cancel)
                })?
        };
        if cancel.load(Ordering::Relaxed) {
            return Err("취소됨".into());
        }
        let _write = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut used = budget.map(|budget| budget.lock().unwrap_or_else(|e| e.into_inner()));
        if used.as_ref().is_some_and(|used| used[usize::from(video)].saturating_add(bytes.len() as u64) > self.limit(video)) {
            return Err("캐시 용량이 부족합니다. 설정에서 용량을 늘리거나 대상을 줄인 뒤 다시 확인하세요.".into());
        }
        if free_space(self.dir(video)).is_some_and(|free| free < RESERVE + bytes.len() as u64) {
            return Err("디스크 여유 공간이 부족합니다. 256MB 이상을 남겨야 합니다.".into());
        }
        let part = cached.with_extension(format!(
            "{}.{}.part",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        let result = std::fs::write(&part, &bytes).and_then(|_| std::fs::rename(&part, &cached));
        if result.is_ok() { if let Some(used) = used.as_mut() { used[usize::from(video)] += bytes.len() as u64; } }
        if result.is_err() {
            let _ = std::fs::remove_file(&part);
        }
        if budget.is_some() { result.map_err(|e| format!("캐시 저장 실패: {e}"))?; }
        else { super::maybe_prune_after_write(); }
        Ok((bytes, false))
    }
    /// The thumbnail Windows Explorer shows for the file, as JPEG. `ACTIVE_FRAMES` lets `shutdown` wait for
    /// the call in progress.
    fn shell_thumbnail(&self, input: &Path, width: u32, cancel: &AtomicBool) -> Result<Vec<u8>, String> {
        ACTIVE_FRAMES.fetch_add(1, Ordering::SeqCst);
        let _activity = FrameActivity;
        if STOPPING.load(Ordering::SeqCst) || cancel.load(Ordering::Relaxed) {
            return Err("취소됨".into());
        }
        #[cfg(windows)]
        {
            shell::thumbnail(input, width, cancel)
        }
        #[cfg(not(windows))]
        {
            let _ = (input, width);
            Err("Windows에서만 미리보기를 만들 수 있습니다.".into())
        }
    }
}

pub(crate) fn thumbnail(path: &str, width: u32) -> Result<Vec<u8>, String> {
    Store::default()
        .thumbnail(Path::new(path), width, &AtomicBool::new(false))
        .map(|(bytes, _)| bytes)
}

#[tauri::command]
pub async fn media_cache_stats() -> Result<MediaCacheUsage, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let store = Store::default();
        MediaCacheUsage {
            photo: usage(&store.photo, store.limit),
            video: usage(&store.video, store.video_limit),
            free_bytes: free_space(&std::env::temp_dir()),
            settings: settings::current(),
        }
    })
    .await
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn clear_media_thumbnail_cache(kind: String) -> Result<u64, String> {
    if kind != "photo" && kind != "video" {
        return Err("잘못된 캐시 종류".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _idle = batch::idle_for_clear()?;
        let _write = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let store = Store::default();
        let dir = store.dir(kind == "video");
        safe_directory(dir)?;
        let mut removed = 0;
        for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
            let path = entry.path();
            if cache_file(&path)
                && std::fs::symlink_metadata(&path)
                    .ok()
                    .is_some_and(|m| m.is_file() && !linked(&m))
            {
                std::fs::remove_file(path).map_err(|e| e.to_string())?;
                removed += 1;
            }
        }
        Ok(removed)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn prune_video(keep_days: u64) {
    let store = Store::default();
    if std::fs::symlink_metadata(&store.video)
        .ok()
        .is_some_and(|m| linked(&m))
    {
        return;
    }
    let Ok(entries) = std::fs::read_dir(&store.video) else {
        return;
    };
    let mut items = Vec::new();
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if !cache_file(&path) {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() || linked(&meta) {
            continue;
        }
        if meta
            .modified()
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| keep_days > 0 && age.as_secs() > keep_days.saturating_mul(86400))
        {
            let _ = std::fs::remove_file(path);
            continue;
        }
        total += meta.len();
        items.push((meta.modified().ok(), meta.len(), path));
    }
    items.sort_by_key(|item| item.0);
    for (_, bytes, path) in items {
        if total <= store.video_limit {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            total = total.saturating_sub(bytes);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "explicit temporary-fixture performance measurement"]
    fn thumbnail_cache_performance_fixture() {
        let f = Fixture::new();
        let photos: Vec<_> = (0..12).map(|n| f.photo(&format!("photo-{n}.png"))).collect();
        let cancel = AtomicBool::new(false);
        let started = Instant::now();
        for path in &photos { assert!(!f.store.thumbnail(path, 512, &cancel).unwrap().1); }
        let cold = started.elapsed();
        let started = Instant::now();
        for _ in 0..10 { for path in &photos { assert!(f.store.thumbnail(path, 512, &cancel).unwrap().1); } }
        let warm = started.elapsed();
        let video = f.root.join("fixture.mp4");
        std::fs::copy(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../app/tests/fixtures/mixed-video.mp4"), &video).unwrap();
        let started = Instant::now();
        assert!(!f.store.thumbnail(&video, 512, &cancel).unwrap().1);
        let video_cold = started.elapsed();
        let started = Instant::now();
        for _ in 0..30 { assert!(f.store.thumbnail(&video, 512, &cancel).unwrap().1); }
        println!("photo cold 12={cold:?}; photo cached 120={warm:?}; video cold 1={video_cold:?}; video cached 30={:?}", started.elapsed());
        assert_eq!(usage(&f.store.photo, f.store.limit).files, 12);
        assert_eq!(usage(&f.store.video, f.store.limit).files, 1);
    }
    /// Explorer icon view, Ctrl+wheel from 32 to 256 pixels over large photos: how many thumbnails
    /// each width scheme makes, how long it takes, and what it leaves in the cache. Keep the writes
    /// under 500: every 500th write starts a prune of the configured (real) cache.
    #[test]
    #[ignore = "benchmark; run alone with --ignored --nocapture"]
    fn icon_zoom_thumbnail_widths_benchmark() {
        const SIZES: [u32; 12] = [32, 40, 48, 56, 64, 72, 80, 96, 128, 160, 192, 256];
        let schemes: [(&str, fn(u32) -> u32); 2] = [
            ("per size (2.0.12)", |size| (size * 2).clamp(64, 512)),
            ("buckets 128/256/512", |size| [128, 256, 512].into_iter().find(|&w| w >= size * 2).unwrap_or(512)),
        ];
        for (name, width) in schemes {
            let f = Fixture::new();
            let photos: Vec<_> = (0..8).map(|n| {
                let path = f.root.join(format!("photo-{n}.jpg"));
                image::RgbImage::from_fn(4000, 3000, |x, y| image::Rgb([(x ^ y) as u8, (x / 16) as u8, (y / 12 + n) as u8])).save(&path).unwrap();
                path
            }).collect();
            let cancel = AtomicBool::new(false);
            let (mut made, mut widths) = (0, std::collections::BTreeSet::new());
            let started = Instant::now();
            for size in SIZES {
                widths.insert(width(size));
                for path in &photos { if !f.store.thumbnail(path, width(size), &cancel).unwrap().1 { made += 1; } }
            }
            let elapsed = started.elapsed();
            let cache = usage(&f.store.photo, u64::MAX);
            println!("{name:22} widths={widths:?} made={made} time={elapsed:?} cache files={} bytes={}", cache.files, cache.bytes);
        }
    }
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
            let root = std::env::temp_dir().join(format!(
                "tiles-media-cache-test-{}-{stamp}",
                std::process::id()
            ));
            std::fs::create_dir_all(&root).unwrap();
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
            image::RgbImage::from_pixel(1024, 512, image::Rgb([30, 90, 120]))
                .save(&path)
                .unwrap();
            path
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            // Only this test's unique directory, never the user's shared cache.
            let base = std::fs::canonicalize(std::env::temp_dir()).unwrap();
            if let Ok(root) = std::fs::canonicalize(&self.root) {
                if root.parent() == Some(base.as_path())
                    && root
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("tiles-media-cache-test-")
                {
                    let _ = std::fs::remove_dir_all(root);
                }
            }
        }
    }
    #[cfg(windows)]
    #[test]
    fn file_identity_reuses_thumbnails_after_rename_and_move_but_not_replacement() {
        let f = Fixture::new(); let path = f.photo("original.png"); let cancel = AtomicBool::new(false);
        assert!(super::super::file_identity(&path).is_some());
        let key = f.store.cached(&path, 512, false).unwrap();
        let (bytes, _) = f.store.thumbnail(&path, 512, &cancel).unwrap();
        let folder = f.root.join("moved"); std::fs::create_dir(&folder).unwrap();
        let moved = folder.join("renamed.png"); std::fs::rename(&path, &moved).unwrap();
        assert_eq!(key, f.store.cached(&moved, 512, false).unwrap());
        let (reused, hit) = f.store.thumbnail(&moved, 512, &cancel).unwrap(); assert!(hit); assert_eq!(reused, bytes);
        f.photo("original.png"); assert_ne!(key, f.store.cached(&path, 512, false).unwrap());
    }
    #[test]
    fn legacy_path_cache_is_adopted_without_regenerating_the_thumbnail() {
        let f = Fixture::new(); let path = f.photo("photo.png"); let meta = std::fs::metadata(&path).unwrap();
        let legacy = f.store.photo.join(super::super::legacy_thumb_cache_key(&path.to_string_lossy(), &meta, 512));
        let bytes = generate_thumbnail(&path.to_string_lossy(), 512).unwrap(); std::fs::write(&legacy, &bytes).unwrap();
        let (reused, hit) = f.store.thumbnail(&path, 512, &AtomicBool::new(false)).unwrap();
        assert!(hit); assert_eq!(reused, bytes); assert!(f.store.cached(&path, 512, false).unwrap().is_file());
    }
    #[test]
    fn cached_photo_seeds_smaller_views_and_invalidates_changed_sources() {
        let f = Fixture::new();
        let path = f.photo("photo.png");
        let cancel = AtomicBool::new(false);
        let original = std::fs::read(&path).unwrap();
        let (first, hit) = f.store.thumbnail(&path, 512, &cancel).unwrap();
        assert!(!hit);
        assert_eq!(image::load_from_memory(&first).unwrap().width(), 512);
        let (small, hit) = f.store.thumbnail(&path, 128, &cancel).unwrap();
        assert!(!hit);
        assert_eq!(image::load_from_memory(&small).unwrap().width(), 128);
        assert!(f.store.thumbnail(&path, 128, &cancel).unwrap().1);
        assert_eq!(std::fs::read(&path).unwrap(), original);
        let key = f.store.cached(&path, 512, false).unwrap();
        image::RgbImage::new(40, 80).save(&path).unwrap();
        assert_ne!(key, f.store.cached(&path, 512, false).unwrap());
        assert!(!f.store.thumbnail(&path, 512, &cancel).unwrap().1);
    }
    #[test]
    fn cancelled_individual_requests_do_not_create_cache_files() {
        let f = Fixture::new();
        let path = f.photo("photo.png");
        assert!(f
            .store
            .thumbnail(&path, 512, &AtomicBool::new(true))
            .unwrap_err()
            .contains("취소"));
        assert_eq!(usage(&f.store.photo, f.store.limit).files, 0);
        assert!(path.is_file());
    }
    /// The shell tests that call `shell::thumbnail` directly take this: in the app every call is behind the
    /// decoder lock, so a few tests asking at once could hit the limit on handlers left behind and fail.
    static DIRECT_SHELL: Mutex<()> = Mutex::new(());
    fn direct_shell() -> std::sync::MutexGuard<'static, ()> {
        DIRECT_SHELL.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// H.264 320x180, 3 s: the only video in the repository, which holds no other binary video.
    fn video_fixture() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../app/tests/fixtures/mixed-video.mp4")
    }
    /// Left half red, right half blue, top rows brighter: a flipped or channel-swapped picture shows.
    fn asymmetric_png(path: &Path) {
        image::RgbImage::from_fn(200, 100, |x, y| {
            let shade = if y < 50 { 255 } else { 120 };
            if x < 100 { image::Rgb([shade, 0, 0]) } else { image::Rgb([0, 0, shade]) }
        })
        .save(path)
        .unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn shell_thumbnail_keeps_colours_orientation_and_aspect_for_any_spelling_of_the_path() {
        let _serial = direct_shell();
        let f = Fixture::new();
        let folder = f.root.join("한글 & 폴더");
        std::fs::create_dir_all(&folder).unwrap();
        let png = folder.join("비대칭 사진.png");
        asymmetric_png(&png);
        let canonical = std::fs::canonicalize(&png).unwrap();
        assert!(canonical.to_string_lossy().starts_with(r"\\?\"), "canonicalize gives the extended form");
        let slashed = PathBuf::from(png.to_string_lossy().replace('\\', "/"));
        for path in [&png, &canonical, &slashed] {
            let jpeg = shell::thumbnail(path, 128, &AtomicBool::new(false)).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            assert!(jpeg.starts_with(&[0xff, 0xd8]));
            let picture = image::load_from_memory(&jpeg).unwrap().to_rgb8();
            assert!(picture.width() <= 128 && picture.height() <= 128, "{:?}", picture.dimensions());
            assert!((picture.width() as f32 / picture.height() as f32 - 2.0).abs() < 0.1, "{:?}", picture.dimensions());
            let at = |fx: f32, fy: f32| picture.get_pixel((picture.width() as f32 * fx) as u32, (picture.height() as f32 * fy) as u32).0;
            let (top_left, top_right, bottom_left) = (at(0.1, 0.1), at(0.9, 0.1), at(0.1, 0.9));
            assert!(top_left[0] > 200 && top_left[1] < 60 && top_left[2] < 60, "red top left: {top_left:?}");
            assert!(top_right[2] > 200 && top_right[0] < 60 && top_right[1] < 60, "blue top right: {top_right:?}");
            assert!((90..160).contains(&bottom_left[0]) && bottom_left[2] < 60, "darker red bottom left: {bottom_left:?}");
        }
    }
    #[cfg(windows)]
    #[test]
    fn shell_thumbnail_of_a_real_video_is_a_jpeg_of_the_frame_in_its_aspect() {
        let _serial = direct_shell();
        let f = Fixture::new();
        let video = f.root.join("영상 & 클립.mp4");
        std::fs::copy(video_fixture(), &video).unwrap();
        let jpeg = shell::thumbnail(&video, WIDTH, &AtomicBool::new(false)).expect("Windows makes a thumbnail of H.264");
        let picture = image::load_from_memory(&jpeg).unwrap();
        assert!(picture.width() <= WIDTH && picture.height() <= WIDTH);
        assert!((picture.width() as f32 / picture.height() as f32 - 16.0 / 9.0).abs() < 0.1, "{}x{}", picture.width(), picture.height());
    }
    #[cfg(windows)]
    #[test]
    fn files_windows_cannot_thumbnail_fail_instead_of_caching_a_file_type_icon() {
        let _serial = direct_shell();
        let f = Fixture::new();
        let cancel = AtomicBool::new(false);
        let unknown = f.root.join("data.tilesnothumb");
        std::fs::write(&unknown, b"not a picture").unwrap();
        assert!(shell::thumbnail(&unknown, 128, &cancel).is_err(), "no handler: the shell must not answer with an icon");
        // A video that is not one, and a photo type that does not decode, go through the whole cache path.
        let broken_video = f.root.join("broken.mp4");
        std::fs::write(&broken_video, b"this is not an MP4 file at all").unwrap();
        let broken_photo = f.root.join("broken.heic");
        std::fs::write(&broken_photo, b"this is not a HEIC file at all").unwrap();
        assert!(f.store.thumbnail(&broken_video, 512, &cancel).is_err());
        assert!(f.store.thumbnail(&broken_photo, 512, &cancel).is_err());
        assert!(shell::thumbnail(&f.root.join("missing.mp4"), 128, &cancel).is_err());
        assert_eq!(usage(&f.store.video, f.store.limit).files, 0);
        assert_eq!(usage(&f.store.photo, f.store.limit).files, 0);
        assert_eq!(std::fs::read(&broken_video).unwrap(), b"this is not an MP4 file at all");
    }
    #[cfg(windows)]
    #[test]
    fn shell_thumbnail_requests_cancelled_beforehand_make_nothing() {
        let f = Fixture::new();
        let png = f.photo("photo.png");
        let video = f.root.join("clip.mp4");
        std::fs::copy(video_fixture(), &video).unwrap();
        assert!(f.store.shell_thumbnail(&png, 128, &AtomicBool::new(true)).unwrap_err().contains("취소"));
        assert!(f.store.thumbnail(&video, 512, &AtomicBool::new(true)).unwrap_err().contains("취소"));
        assert_eq!(usage(&f.store.video, f.store.limit).files, 0);
    }
    #[cfg(windows)]
    #[test]
    fn photo_fallback_to_the_shell_respects_the_requested_width_and_the_cache_budget() {
        let _serial = direct_shell();
        let mut f = Fixture::new();
        let png = f.root.join("asym.png");
        asymmetric_png(&png);
        let jpeg = f.store.shell_thumbnail(&png, 64, &AtomicBool::new(false)).unwrap();
        assert!(image::load_from_memory(&jpeg).unwrap().width() <= 64);
        // The video budget of a reviewed batch also covers shell thumbnails.
        let video = f.root.join("clip.mp4");
        std::fs::copy(video_fixture(), &video).unwrap();
        f.store.video_limit = 1;
        let budget = Mutex::new([0, 0]);
        let error = f.store.thumbnail_with_budget(&video, WIDTH, &AtomicBool::new(false), Some(&budget)).unwrap_err();
        assert!(error.contains("용량"), "{error}");
        assert_eq!(usage(&f.store.video, u64::MAX).files, 0);
    }
    #[test]
    fn individual_images_and_short_video_are_cached_and_reused_without_touching_originals() {
        let f = Fixture::new();
        let first = f.photo("photo.png");
        let second = f.photo("nested/photo.jpg");
        let video = f.root.join("한글 & 폴더/짧은 영상.mp4");
        std::fs::create_dir_all(video.parent().unwrap()).unwrap();
        std::fs::copy(video_fixture(), &video).unwrap();
        let original = std::fs::read(&video).unwrap();
        for round in 0..2 {
            for path in [&first, &second, &video] {
                let (bytes, reused) = f
                    .store
                    .thumbnail(path, 512, &AtomicBool::new(false))
                    .unwrap();
                assert_eq!(reused, round == 1);
                assert!(image::load_from_memory(&bytes).is_ok());
            }
        }
        assert_eq!(usage(&f.store.photo, f.store.limit).files, 2);
        assert_eq!(usage(&f.store.video, f.store.limit).files, 1);
        assert_eq!(std::fs::read(&video).unwrap(), original);
        #[cfg(windows)] {
            let moved = f.root.join("renamed-video.mp4");
            std::fs::rename(&video, &moved).unwrap();
            let (_, reused) = f.store.thumbnail(&moved, 512, &AtomicBool::new(false)).unwrap();
            assert!(reused, "video cache survives a folder move and rename");
            assert_eq!(usage(&f.store.video, f.store.limit).files, 1);
        }
    }
    #[test]
    fn extended_windows_paths_share_the_same_cache_key_and_unknown_files_are_not_cache_entries() {
        let f = Fixture::new();
        let path = f.photo("photo.png");
        let meta = std::fs::metadata(&path).unwrap();
        let plain = path.to_string_lossy();
        let canonical = std::fs::canonicalize(&path).unwrap();
        assert_eq!(
            thumb_cache_key(&plain, &meta, 512),
            thumb_cache_key(&canonical.to_string_lossy(), &meta, 512)
        );
        assert_eq!(
            thumb_cache_key("\\\\server\\share\\a.jpg", &meta, 512),
            thumb_cache_key("\\\\?\\UNC\\server\\share\\a.jpg", &meta, 512)
        );
        assert!(!cache_file(Path::new("notes.jpg")));
        assert!(!cache_file(Path::new("frame-123.part.jpg")));
        assert!(!cache_file(Path::new("0123456789abcdef.mp4")));
        assert!(cache_file(Path::new("0123456789abcdef.jpg")));
    }
}
