pub mod formats;
pub mod thumbnail_cache;

#[cfg(test)]
mod thumbnail_tests {
    use super::*;

    #[test]
    fn thumbnails_are_scaled_cached_and_invalidated_when_source_changes() {
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let source = std::env::temp_dir().join(format!("media-core-{}-{}.png", std::process::id(), stamp));
        image::RgbImage::from_pixel(1024, 512, image::Rgb([40, 80, 120])).save(&source).unwrap();
        let path = source.to_str().unwrap();
        let first_key = thumb_cache_key(path, &std::fs::metadata(&source).unwrap(), 128);
        let first = thumbnail_bytes(path, 128).unwrap();
        let decoded = image::load_from_memory(&first).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (128, 64));
        assert!(thumb_cache_dir().join(&first_key).is_file());
        assert_eq!(thumbnail_bytes(path, 128).unwrap(), first);

        image::RgbImage::from_pixel(64, 128, image::Rgb([120, 80, 40])).save(&source).unwrap();
        let meta = std::fs::metadata(&source).unwrap();
        let second_key = thumb_cache_key(path, &meta, 128);
        assert_ne!(first_key, second_key);
        assert_ne!(second_key, thumb_cache_key(path, &meta, 256));
        let second = thumbnail_bytes(path, 128).unwrap();
        let decoded = image::load_from_memory(&second).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (64, 128));
        assert_ne!(first, second);
        // Delete only files this test created; no shared cache reset.
        let _ = std::fs::remove_file(source);
        let _ = std::fs::remove_file(thumb_cache_dir().join(first_key));
        let _ = std::fs::remove_file(thumb_cache_dir().join(second_key));
    }
}

// ─── thumb:// 비동기 이미지 프로토콜 ────────────────────────────────────────
//
// Tauri 기본 asset 프로토콜은 요청 콜백(WebView2 WebResourceRequested — UI
// 스레드에서 발생) 안에서 File::open+read 를 동기로 수행한다. 로컬 파일은
// 순간이지만, 클라우드 가상 드라이브(구글 드라이브 G:\ 등)의 콜드 파일은
// 읽기가 hydration(네트워크 다운로드)으로 수 초씩 블로킹돼 **썸네일 하나
// 로드될 때마다 앱 전체가 멈춘다**. 이 프로토콜은 요청을 즉시 반납하고
// 블로킹 스레드풀에서 읽어 나중에 응답한다(register_asynchronous_uri_scheme_
// protocol 전용). 범위(Range) 요청은 미지원 — 이미지 전체 읽기 용도이며,
// 스트리밍이 필요한 동영상은 계속 asset 프로토콜을 쓴다.

fn thumb_mime(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().map(|e| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("avif") => "image/avif",
        Some("tif") | Some("tiff") => "image/tiff",
        Some("heic") => "image/heic",
        Some("heif") => "image/heif",
        _ => "application/octet-stream",
    }
}

// ─── 썸네일 생성 + 디스크 캐시 ──────────────────────────────────────────────
//
// `thumb://<path>?w=256` 은 원본 대신 **축소된 JPEG** 를 돌려준다. 예전에는
// 원본 파일을 통째로 넘겨서, 140px 썸네일 하나를 그리려고 수천만 화소를
// 디코드했다(브라우저가 전체 해상도로 디코드한 뒤 CSS 로 줄임) — 이미지가 많은
// 폴더에서 메모리·CPU 가 선형으로 폭증하던 원인. 생성 결과는 디스크에 캐시하므로
// 두 번째부터는 수십 KB 읽기로 끝난다.
//
// `?w=` 가 없으면 원본 전체를 그대로 돌려준다(단일 보기 원본 표시용).

/// 동시 디코드 수 제한. 없으면 500장짜리 폴더가 500개의 전체 해상도 디코드를
/// 동시에 띄워 메모리를 순식간에 소진한다(24MP × 4바이트 × N).
struct DecodeLimiter {
    lock: std::sync::Mutex<usize>,
    cv: std::sync::Condvar,
    max: usize,
}

impl DecodeLimiter {
    fn acquire(&self) -> DecodePermit<'_> {
        let mut n = self.lock.lock().unwrap();
        while *n >= self.max {
            n = self.cv.wait(n).unwrap();
        }
        *n += 1;
        DecodePermit { owner: self }
    }
}

struct DecodePermit<'a> {
    owner: &'a DecodeLimiter,
}

impl Drop for DecodePermit<'_> {
    fn drop(&mut self) {
        let mut n = self.owner.lock.lock().unwrap();
        *n = n.saturating_sub(1);
        self.owner.cv.notify_one();
    }
}

fn decode_limiter() -> &'static DecodeLimiter {
    static LIMITER: std::sync::OnceLock<DecodeLimiter> = std::sync::OnceLock::new();
    LIMITER.get_or_init(|| {
        let max = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(2, 8);
        DecodeLimiter {
            lock: std::sync::Mutex::new(0),
            cv: std::sync::Condvar::new(),
            max,
        }
    })
}

fn thumb_cache_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("tiles-explorer-thumbs")
}

/// Stable file identity survives renames and moves within a volume.
fn thumb_cache_key(path: &str, meta: &std::fs::Metadata, width: u32) -> String {
    use std::hash::{Hash, Hasher};
    if let Some(identity) = file_identity(std::path::Path::new(path)) {
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        "file-id-v1".hash(&mut hash); identity.hash(&mut hash);
        meta.len().hash(&mut hash);
        meta.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map(|time| time.as_nanos()).hash(&mut hash);
        width.hash(&mut hash);
        return format!("{:016x}.jpg", hash.finish());
    }
    legacy_thumb_cache_key(path, meta, width)
}
#[cfg(windows)]
fn file_identity(path: &std::path::Path) -> Option<(u64, [u8; 16])> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    #[repr(C)] struct FileIdInfo { volume: u64, id: [u8; 16] }
    #[link(name = "kernel32")]
    extern "system" { fn GetFileInformationByHandleEx(handle: *mut std::ffi::c_void, class: i32, information: *mut std::ffi::c_void, size: u32) -> i32; }
    // Query metadata without requesting file contents; allow concurrent moves.
    let file = std::fs::OpenOptions::new().read(true).access_mode(0).share_mode(7).open(path).ok()?;
    let mut info = FileIdInfo { volume: 0, id: [0; 16] };
    let ok = unsafe { GetFileInformationByHandleEx(file.as_raw_handle(), 18, &mut info as *mut _ as *mut _, std::mem::size_of::<FileIdInfo>() as u32) };
    (ok != 0).then_some((info.volume, info.id))
}
#[cfg(not(windows))]
fn file_identity(_path: &std::path::Path) -> Option<(u64, [u8; 16])> { None }

fn legacy_thumb_cache_key(path: &str, meta: &std::fs::Metadata, width: u32) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    // canonicalize() uses extended Windows prefixes; UI paths usually don't.
    // Both must address the same pre-generated thumbnail.
    let path = path.replace('/', "\\");
    let normalized = if let Some(unc) = path.strip_prefix("\\\\?\\UNC\\") { format!("\\\\{unc}") }
        else { path.strip_prefix("\\\\?\\").unwrap_or(&path).to_string() };
    normalized.to_lowercase().hash(&mut h);
    meta.len().hash(&mut h);
    if let Ok(m) = meta.modified() {
        if let Ok(d) = m.duration_since(std::time::UNIX_EPOCH) {
            d.as_millis().hash(&mut h);
        }
    }
    width.hash(&mut h);
    format!("{:016x}.jpg", h.finish())
}

/// 원본을 목표 폭으로 축소해 JPEG 바이트로. 실패하면 호출자가 원본으로 폴백한다.
fn generate_thumbnail(path: &str, width: u32) -> Result<Vec<u8>, String> {
    let _permit = decode_limiter().acquire();
    let img = image::ImageReader::open(path)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?
        .decode()
        .map_err(|e| e.to_string())?;
    // 목표 폭보다 작으면 확대하지 않는다(원본 그대로 인코딩).
    let thumb = if img.width() > width || img.height() > width {
        img.thumbnail(width, width)
    } else {
        img
    };
    let mut out = std::io::Cursor::new(Vec::new());
    thumb
        .to_rgb8()
        .write_to(&mut out, image::ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

/// 캐시 히트면 읽어서, 아니면 생성 후 저장하고 반환.
fn thumbnail_bytes(path: &str, width: u32) -> Result<Vec<u8>, String> {
    thumbnail_cache::thumbnail(path, width)
}

/// Legacy export: default per-kind capacity. Runtime limits come from cache settings.
pub const THUMB_CACHE_MAX_BYTES: u64 = 8 * 1024 * 1024 * 1024;

/// 캐시 정리 본체(동기). 1) 오래된 항목 제거 → 2) 그래도 상한을 넘으면 오래된
/// 것부터 추가 제거. 정리 후 총 사용 바이트를 돌려준다.
///
/// 축출 기준은 mtime(= 생성 시각. 캐시 키에 원본 mtime 이 들어가 같은 항목을
/// 덮어쓰는 일이 없다). Windows 는 마지막 접근 시각 갱신이 꺼져 있는 경우가
/// 많아 atime 기반 LRU 는 신뢰할 수 없다 — 생성 순 FIFO 로 간다. 썸네일은
/// 재생성이 가능하므로 잘못 축출돼도 손실이 아니라 한 번의 재생성 비용이다.
fn prune_thumb_cache_sync(keep_days: u64, max_bytes: u64) -> u64 {
    let dir = thumb_cache_dir();
    prune_thumb_cache_at(&dir, keep_days, max_bytes)
}
fn prune_thumb_cache_at(dir: &std::path::Path, keep_days: u64, max_bytes: u64) -> u64 {
    if std::fs::symlink_metadata(&dir).ok().is_some_and(|meta| thumbnail_cache::linked(&meta)) { return 0; }
    let rd = match std::fs::read_dir(&dir) {
        Ok(rd) => rd,
        Err(_) => return 0,
    };
    let age_cutoff = if keep_days == 0 { None } else { std::time::SystemTime::now()
        .checked_sub(std::time::Duration::from_secs(keep_days.saturating_mul(86_400))) };

    // (mtime, size, path) 수집 — 오래된 항목은 이 단계에서 바로 제거.
    let mut items: Vec<(std::time::SystemTime, u64, std::path::PathBuf)> = Vec::new();
    let mut total: u64 = 0;
    for entry in rd.flatten() {
        if !thumbnail_cache::cache_file(&entry.path()) { continue; }
        let meta = match std::fs::symlink_metadata(entry.path()) {
            Ok(m) if m.is_file() && !thumbnail_cache::linked(&m) => m,
            _ => continue,
        };
        let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        if let Some(cutoff) = age_cutoff {
            if modified < cutoff {
                let _ = std::fs::remove_file(entry.path());
                continue;
            }
        }
        total += meta.len();
        items.push((modified, meta.len(), entry.path()));
    }

    if total <= max_bytes {
        return total;
    }
    // 오래된 것부터 상한 아래로 내려갈 때까지 제거.
    items.sort_by_key(|(m, _, _)| *m);
    for (_, size, path) in items {
        if total <= max_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
    total
}

/// 썸네일 캐시 정리(기동 시 1회 + 누적 생성량이 많아질 때 백그라운드로).
pub fn prune_thumb_cache(_legacy_keep_days: u64) {
    std::thread::spawn(move || {
        prune_configured_cache();
    });
}

fn prune_configured_cache() {
    // Never prune a reviewed/generated batch or race a settings save/cache write.
    let Ok(_idle) = thumbnail_cache::batch::idle_for_clear() else { return; };
    let _write = thumbnail_cache::WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if !thumbnail_cache::settings::cleanup_enabled() { return; }
    let policy = thumbnail_cache::settings::current();
    prune_thumb_cache_sync(policy.keep_days, policy.limit(false));
    thumbnail_cache::prune_video(policy.keep_days);
}

/// 세션 중에도 상한을 지키기 위한 트리거 — 캐시 쓰기 N 회마다 백그라운드 정리.
/// (한 세션에서 대용량 폴더를 여러 개 훑으면 기동 시 정리만으로는 부족하다.)
fn maybe_prune_after_write() {
    use std::sync::atomic::{AtomicU32, Ordering};
    static WRITES: AtomicU32 = AtomicU32::new(0);
    static RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    const EVERY: u32 = 500;

    if WRITES.fetch_add(1, Ordering::Relaxed) % EVERY != EVERY - 1 {
        return;
    }
    // 정리 스레드가 이미 돌고 있으면 건너뛴다.
    if RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    std::thread::spawn(|| {
        prune_configured_cache();
        RUNNING.store(false, Ordering::Release);
    });
}

/// 설정 화면용 캐시 현황.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbCacheStats {
    pub bytes: u64,
    pub files: u64,
    pub max_bytes: u64,
}

pub mod cache_commands {
    use super::*;

    #[tauri::command]
    pub async fn thumb_cache_stats() -> Result<ThumbCacheStats, String> {
        tauri::async_runtime::spawn_blocking(|| {
            let mut bytes = 0u64;
            let mut files = 0u64;
            if let Ok(rd) = std::fs::read_dir(thumb_cache_dir()) {
                for entry in rd.flatten() {
                    if let Ok(m) = entry.metadata() {
                        if m.is_file() {
                            bytes += m.len();
                            files += 1;
                        }
                    }
                }
            }
            Ok(ThumbCacheStats { bytes, files, max_bytes: thumbnail_cache::settings::current().limit(false) })
        })
        .await
        .map_err(|e| format!("작업 스레드 오류: {}", e))?
    }

    /// 캐시 전부 삭제. 썸네일은 필요할 때 다시 생성되므로 손실이 아니다.
    #[tauri::command]
    pub async fn clear_thumb_cache() -> Result<u64, String> {
        thumbnail_cache::clear_media_thumbnail_cache("photo".into()).await
    }
}

/// `?w=<숫자>` 파싱. 없거나 이상하면 None(원본 전체 전송).
fn parse_width(query: Option<&str>) -> Option<u32> {
    let q = query?;
    for pair in q.split('&') {
        if let Some(v) = pair.strip_prefix("w=") {
            if let Ok(n) = v.parse::<u32>() {
                if (16..=2048).contains(&n) {
                    return Some(n);
                }
            }
        }
    }
    None
}

pub fn handle_thumb_request(
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    tauri::async_runtime::spawn_blocking(move || {
        // asset 프로토콜과 동일한 경로 규약: 선두 '/' 를 떼고 percent-decode.
        let path = percent_encoding::percent_decode(&request.uri().path().as_bytes()[1..])
            .decode_utf8_lossy()
            .to_string();
        let width = parse_width(request.uri().query());
        let respond = |status: u16, mime: &str, body: Vec<u8>| {
            let resp = tauri::http::Response::builder()
                .status(status)
                .header("Content-Type", mime)
                // HeicImage 등이 fetch() 로도 읽으므로(교차 출처) CORS 허용.
                .header("Access-Control-Allow-Origin", "*")
                // 같은 파일을 다시 요청할 때 webview 캐시를 쓰게 한다(키에 mtime 이
                // 들어가므로 파일이 바뀌면 URL 도 바뀌는 구조는 아니지만, 스크롤
                // 왕복 중 재요청을 줄이는 효과가 크다).
                .header("Cache-Control", "private, max-age=300")
                .body(body)
                .unwrap();
            responder.respond(resp);
        };

        if let Some(w) = width {
            match thumbnail_bytes(&path, w) {
                Ok(bytes) => return respond(200, "image/jpeg", bytes),
                // 생성 실패(지원 안 하는 포맷·손상 파일 등) → 원본으로 폴백.
                Err(error) => {
                    // Never return a multi-GB video body as an image fallback.
                    if !formats::is_image(std::path::Path::new(&path)) { return respond(422, "text/plain", error.into_bytes()); }
                }
            }
        }
        match std::fs::read(&path) {
            Ok(bytes) => respond(200, thumb_mime(&path), bytes),
            Err(e) => respond(404, "text/plain", e.to_string().into_bytes()),
        }
    });
}

// ─── media:// — Range 지원 비동기 미디어 프로토콜 ───────────────────────────
//
// 동영상용. 기본 `asset://` 은 Range 요청마다 UI 스레드에서 File::open+seek+read
// 를 동기로 수행해(tauri protocol/asset.rs), 방향키로 탐색할 때마다 창이 멈췄다.
// 여기서는 블로킹 스레드풀에서 필요한 구간만 읽어 206 으로 응답한다.

/// Maximum allocation for any media response, including explicit and suffix ranges.
const MAX_MEDIA_CHUNK: u64 = 8 * 1024 * 1024;

/// `bytes=start-end` 한 구간만 해석(멀티 레인지는 브라우저 재생에서 쓰지 않음).
fn parse_range(header: &str, len: u64) -> Option<(u64, u64)> {
    let spec = header.strip_prefix("bytes=")?.trim();
    if spec.contains(',') {
        return None;
    }
    let (s, e) = spec.split_once('-')?;
    let (start, end) = match (s.trim(), e.trim()) {
        // bytes=-N → 마지막 N 바이트
        ("", last) => {
            let n: u64 = last.parse().ok()?;
            if n == 0 || n > len { (0, len.saturating_sub(1)) } else { (len - n, len - 1) }
        }
        (first, "") => {
            let start: u64 = first.parse().ok()?;
            let end = start
                .saturating_add(MAX_MEDIA_CHUNK - 1)
                .min(len.saturating_sub(1));
            (start, end)
        }
        (first, last) => (first.parse().ok()?, last.parse::<u64>().ok()?.min(len.saturating_sub(1))),
    };
    if start > end || start >= len {
        return None;
    }
    Some((start, end.min(start.saturating_add(MAX_MEDIA_CHUNK - 1))))
}

// A full 200 response cannot be truncated. Large media requires a Range.
// Invalid ranges must never fall back to reading the entire file.
fn media_range(header: Option<&str>, len: u64) -> Result<Option<(u64, u64)>, u16> {
    match header {
        Some(header) => parse_range(header, len).map(Some).ok_or(416),
        None if len > MAX_MEDIA_CHUNK => Err(413),
        None => Ok(None),
    }
}

#[cfg(test)]
mod media_tests {
    use super::*;

    #[test]
    fn large_ranges_have_bounded_allocations() {
        let len = 5 * 1024 * 1024 * 1024;
        for header in ["bytes=0-", "bytes=0-5368709119", "bytes=-5368709120"] {
            let (start, end) = media_range(Some(header), len).unwrap().unwrap();
            assert!(end - start + 1 <= MAX_MEDIA_CHUNK, "{header}");
        }
        assert_eq!(media_range(Some("bytes=100-199"), len), Ok(Some((100, 199))));
        assert_eq!(media_range(Some("bytes=-10"), len), Ok(Some((len - 10, len - 1))));
    }

    #[test]
    fn missing_or_invalid_ranges_cannot_allocate_large_files() {
        assert_eq!(media_range(None, MAX_MEDIA_CHUNK + 1), Err(413));
        assert_eq!(media_range(None, 1024), Ok(None));
        assert_eq!(media_range(None, 0), Ok(None));
        for header in ["bytes=9999-", "bytes=100-20", "garbage", "bytes=0-1,4-5"] {
            assert_eq!(media_range(Some(header), 1024), Err(416));
        }
        assert_eq!(media_range(Some("bytes=0-"), 0), Err(416));
    }
}

pub fn handle_media_request(
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::{Read, Seek, SeekFrom};
        let path = percent_encoding::percent_decode(&request.uri().path().as_bytes()[1..])
            .decode_utf8_lossy()
            .to_string();
        let mime = thumb_mime(&path);
        let range_header = request
            .headers()
            .get("range")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());

        let mut file = match std::fs::File::open(&path) {
            Ok(f) => f,
            Err(e) => {
                let resp = tauri::http::Response::builder()
                    .status(404)
                    .header("Access-Control-Allow-Origin", "*")
                    .body(e.to_string().into_bytes())
                    .unwrap();
                return responder.respond(resp);
            }
        };
        let len = file.metadata().map(|m| m.len()).unwrap_or(0);

        let build = |status: u16, body: Vec<u8>, content_range: Option<String>| {
            let mut b = tauri::http::Response::builder()
                .status(status)
                .header("Content-Type", mime)
                .header("Access-Control-Allow-Origin", "*")
                // Range 를 지원한다고 알려야 브라우저가 탐색(seek)을 시도한다.
                .header("Accept-Ranges", "bytes");
            if let Some(cr) = content_range {
                b = b.header("Content-Range", cr);
            }
            b.body(body).unwrap()
        };

        let range = match media_range(range_header.as_deref(), len) {
            Ok(range) => range,
            Err(status) => {
                let content_range = (status == 416).then(|| format!("bytes */{}", len));
                responder.respond(build(status, Vec::new(), content_range));
                return;
            }
        };
        match range {
            Some((start, end)) => {
                let n = (end - start + 1) as usize;
                let mut buf = vec![0u8; n];
                let ok = file.seek(SeekFrom::Start(start)).is_ok()
                    && file.read_exact(&mut buf).is_ok();
                if ok {
                    responder.respond(build(
                        206,
                        buf,
                        Some(format!("bytes {}-{}/{}", start, end, len)),
                    ));
                } else {
                    responder.respond(build(500, Vec::new(), None));
                }
            }
            None => {
                let mut buf = Vec::with_capacity(len as usize);
                match file.read_to_end(&mut buf) {
                    Ok(_) => responder.respond(build(200, buf, None)),
                    Err(e) => responder.respond(build(500, e.to_string().into_bytes(), None)),
                }
            }
        }
    });
}
