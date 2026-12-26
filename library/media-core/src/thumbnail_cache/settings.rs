//! Persisted thumbnail policy; never stores source media or playback conversions.
use super::*;
use serde::Deserialize;
use std::sync::OnceLock;

const GIB: u64 = 1024 * 1024 * 1024;
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheSettings {
    pub photo_gb: u64,
    pub video_gb: u64,
    pub keep_days: u64,
}
impl Default for CacheSettings {
    fn default() -> Self { Self { photo_gb: 8, video_gb: 8, keep_days: 90 } }
}
impl CacheSettings {
    pub fn limit(self, video: bool) -> u64 { if video { self.video_gb * GIB } else { self.photo_gb * GIB } }
    fn validate(self) -> Result<Self, String> {
        if ![2, 4, 8, 16, 32].contains(&self.photo_gb) || ![2, 4, 8, 16, 32].contains(&self.video_gb)
            || ![0, 14, 30, 90, 180].contains(&self.keep_days) {
            return Err("지원하지 않는 캐시 용량 또는 보관 기간입니다.".into());
        }
        Ok(self)
    }
    fn encode(self) -> String { format!("v1\n{}\n{}\n{}\n", self.photo_gb, self.video_gb, self.keep_days) }
    fn decode(text: &str) -> Result<Self, String> {
        let fields: Vec<_> = text.lines().collect();
        if fields.len() != 4 || fields[0] != "v1" { return Err("캐시 설정 형식 오류".into()); }
        let parse = |s: &str| s.parse::<u64>().map_err(|_| "캐시 설정 값 오류".to_string());
        Self { photo_gb: parse(fields[1])?, video_gb: parse(fields[2])?, keep_days: parse(fields[3])? }.validate()
    }
}
struct State { value: CacheSettings, path: Option<PathBuf>, cleanup_enabled: bool }
impl Default for State {
    fn default() -> Self { Self { value: CacheSettings::default(), path: None, cleanup_enabled: true } }
}
fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(State::default()))
}
pub fn current() -> CacheSettings { state().lock().unwrap_or_else(|e| e.into_inner()).value }
pub(crate) fn cleanup_enabled() -> bool { state().lock().unwrap_or_else(|e| e.into_inner()).cleanup_enabled }
/// Called before startup pruning. An unreadable policy must not silently trigger deletion.
pub fn initialize(directory: &Path) -> Result<(), String> {
    let path = directory.join("thumbnail-policy-v1.conf");
    *state().lock().unwrap_or_else(|e| e.into_inner()) = State { path: Some(path.clone()), cleanup_enabled: false, ..State::default() };
    let value = match std::fs::read_to_string(&path) {
        Ok(text) => CacheSettings::decode(&text)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => CacheSettings::default(),
        Err(error) => return Err(error.to_string()),
    };
    *state().lock().unwrap_or_else(|e| e.into_inner()) = State { value, path: Some(path), cleanup_enabled: true };
    Ok(())
}
fn persist(path: &Path, value: CacheSettings) -> Result<(), String> {
    std::fs::create_dir_all(path.parent().ok_or("캐시 설정 경로 오류")?).map_err(|e| e.to_string())?;
    let part = path.with_extension(format!("{}-{}.part", std::process::id(), SEQUENCE.fetch_add(1, Ordering::Relaxed)));
    let result = (|| {
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&part)?;
        file.write_all(value.encode().as_bytes())?;
        file.sync_all()?;
        drop(file);
        #[cfg(windows)] {
            use std::os::windows::ffi::OsStrExt;
            #[link(name = "kernel32")]
            extern "system" { fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32; }
            let from: Vec<u16> = part.as_os_str().encode_wide().chain(Some(0)).collect();
            let to: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 1 | 8) } == 0 { return Err(std::io::Error::last_os_error()); }
        }
        #[cfg(not(windows))] std::fs::rename(&part, path)?;
        Ok::<_, std::io::Error>(())
    })();
    if result.is_err() { let _ = std::fs::remove_file(&part); }
    result.map_err(|e| format!("캐시 설정 저장 실패: {e}"))
}
#[tauri::command]
pub async fn set_media_cache_settings(settings: CacheSettings) -> Result<CacheSettings, String> {
    let value = settings.validate()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _idle = batch::idle_for_clear()?;
        let _write = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut state = state().lock().unwrap_or_else(|e| e.into_inner());
        let path = state.path.as_ref().ok_or("캐시 설정을 초기화하지 못했습니다. 앱을 다시 시작하세요.")?;
        persist(path, value)?;
        state.value = value;
        state.cleanup_enabled = true;
        // Do not delete anything on Save. The regular background cleanup uses this policy.
        Ok(value)
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy_round_trip_rejects_corruption_and_overflow() {
        let value = CacheSettings { photo_gb: 32, video_gb: 4, keep_days: 0 };
        assert_eq!(CacheSettings::decode(&value.encode()).unwrap(), value);
        assert_eq!(value.limit(false), 32 * GIB);
        assert_eq!(value.limit(true), 4 * GIB);
        for text in ["v1\n2\n2\n-1", "v1\n18446744073709551615\n2\n90", "v2\n8\n8\n90", "v1\n8\n8\n90\nextra"] {
            assert!(CacheSettings::decode(text).is_err());
        }
    }
    #[test]
    fn policy_can_replace_existing_file_without_touching_cache_or_media() {
        let root = std::env::temp_dir().join(format!("tiles-cache-policy-test-{}-{}", std::process::id(), SEQUENCE.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("policy.conf");
        let media = root.join("original.png");
        std::fs::write(&media, b"untouched source fixture").unwrap();
        let original = std::fs::read(&media).unwrap();
        persist(&path, CacheSettings::default()).unwrap();
        let next = CacheSettings { photo_gb: 16, video_gb: 32, keep_days: 180 };
        persist(&path, next).unwrap();
        assert_eq!(CacheSettings::decode(&std::fs::read_to_string(&path).unwrap()).unwrap(), next);
        assert_eq!(std::fs::read(&media).unwrap(), original);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_file(media).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn unlimited_retention_keeps_old_thumbnails_but_still_enforces_capacity() {
        let root = std::env::temp_dir().join(format!("tiles-cache-retention-test-{}-{}", std::process::id(), SEQUENCE.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir(&root).unwrap();
        let old = root.join("0000000000000001.jpg");
        let recent = root.join("0000000000000002.jpg");
        let other = root.join("original.jpg");
        for path in [&old, &recent, &other] { std::fs::write(path, b"fixture!").unwrap(); }
        let ancient = std::time::SystemTime::now() - Duration::from_secs(200 * 86400);
        std::fs::File::options().write(true).open(&old).unwrap().set_times(std::fs::FileTimes::new().set_modified(ancient)).unwrap();
        assert_eq!(crate::prune_thumb_cache_at(&root, 0, 100), 16);
        assert!(old.is_file());
        assert_eq!(crate::prune_thumb_cache_at(&root, 0, 8), 8);
        assert!(!old.exists()); assert!(recent.is_file()); assert!(other.is_file());
        std::fs::remove_file(recent).unwrap(); std::fs::remove_file(other).unwrap(); std::fs::remove_dir(root).unwrap();
    }
}
