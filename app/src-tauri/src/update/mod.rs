//! Updates from GitHub Releases, without signing keys or an updater plugin (docs/tool-intake.md 5절):
//! read `releases/latest`, download the small update installer and check it against its `.sha256`, then
//! install only when the user presses 지금 업데이트 or at the next start — never while the app is in use.
//! Installs always run with the user's normal rights: an app running as administrator hands them to a copy
//! started through Explorer, and that copy opens the app as administrator again when it is done (UAC). With
//! UAC off there are no normal rights to hand over to, and the copy installs as administrator.
//!
//! Network: one `releases/latest` request a day (설정 › 새 버전 자동 확인), and the installer download when
//! there is a newer version. Nothing about the user or the PC is sent beyond what any HTTPS request carries.

mod hash;
mod install;
mod net;
mod release;
mod store;

use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use store::{InstallResult, Pending, State, Store};
use tauri::{AppHandle, Emitter, Manager};

const EVENT: &str = "update-changed";
const MAX_DOWNLOAD: u64 = 512 * 1024 * 1024;
const FIRST_CHECK: Duration = Duration::from_secs(60);
const WAKE_EVERY: Duration = Duration::from_secs(10 * 60);
const CHECK_EVERY_SECS: u64 = 24 * 60 * 60;
const RETRY_AFTER: Duration = Duration::from_secs(60 * 60);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailureView {
    pub version: String,
    pub stage: String,
    /// The previous version was put back completely (false: its backup is kept in the updates folder).
    pub restored: bool,
    pub exit_code: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateView {
    /// idle | checking | downloading | ready (downloaded, can install) | available (newer, this copy can't install)
    pub phase: &'static str,
    pub current_version: String,
    pub version: Option<String>,
    pub page_url: String,
    pub can_install: bool,
    pub elevated: bool,
    /// `ready` installs by itself at the next start (not already tried).
    pub on_next_start: bool,
    pub progress: Option<f64>,
    pub last_error: Option<String>,
    pub failure: Option<FailureView>,
    /// Shown once after an update installed.
    pub updated_to: Option<String>,
    /// This copy checks at all (dev builds and test profiles don't).
    pub checks: bool,
    pub auto_check: bool,
    pub last_check_at: u64,
}

#[derive(Default)]
struct Inner {
    checking: bool,
    progress: Option<f64>,
    /// A newer release this copy can't install itself: (version, page).
    available: Option<(String, String)>,
    last_error: Option<String>,
    failure: Option<FailureView>,
    updated_to: Option<String>,
    retry_at: Option<Instant>,
}

pub struct Service {
    store: Option<Store>,
    copy: install::Copy,
    exe: Option<PathBuf>,
    current: String,
    elevated: bool,
    launch: Launch,
    testing_url: Option<String>,
    checks: bool,
    install_at_start: Option<Pending>,
    exit_on_ready: AtomicBool,
    busy: AtomicBool,
    inner: Mutex<Inner>,
}

/// How this start came about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Launch {
    /// By the user or Windows.
    Plain,
    /// By the update itself: the install script once it is done, or a copy that was handed an install and
    /// did not install. Never installs or hands over again.
    Relaunched,
    /// A copy with normal rights an administrator's copy started to install the downloaded update.
    FromAdmin,
}

/// The start's arguments: how it came about, and the copy that started it, to wait for.
fn launch_from(args: &[String], relaunch_env: bool) -> (Launch, Option<u32>) {
    let args = args.get(1..).unwrap_or_default();
    let wait_for = args.iter().find_map(|a| a.strip_prefix(install::WAIT_ARG)?.parse::<u32>().ok());
    let launch = if args.iter().any(|a| a == install::FROM_ADMIN_ARG) {
        Launch::FromAdmin
    } else if relaunch_env || args.iter().any(|a| a == install::RELAUNCH_ARG) {
        Launch::Relaunched
    } else {
        Launch::Plain
    };
    (launch, wait_for)
}

/// What a start does about a downloaded update.
#[derive(Debug, PartialEq, Eq)]
enum StartPlan {
    /// Nothing; the app runs.
    Run,
    /// Install it now: no window is made, and the app ends once the install script holds its lock.
    Install(Pending),
    /// As administrator: start a copy with normal rights to install it, and end.
    HandOff(Pending),
    /// A copy handed an install with nothing to install: open the administrator's app again, and end.
    Reopen,
}

/// A downloaded newer version installs at a start once by itself; a copy an administrator's copy started
/// for it installs it even when it was tried before (지금 업데이트 / 다시 시도 as administrator). Such a
/// copy that is itself administrator (UAC off) installs instead of handing over again.
fn start_plan(state: &State, current: &str, elevated: bool, launch: Launch, downloaded: impl Fn(&str) -> bool) -> StartPlan {
    let ready = state.pending.as_ref().filter(|p| release::is_newer(&p.version, current) && downloaded(&p.version));
    match launch {
        Launch::Relaunched => StartPlan::Run,
        Launch::FromAdmin => match ready {
            Some(p) => StartPlan::Install(p.clone()),
            None if elevated => StartPlan::Run,
            None => StartPlan::Reopen,
        },
        Launch::Plain => match ready.filter(|p| state.attempted.as_deref() != Some(p.version.as_str())) {
            None => StartPlan::Run,
            Some(p) if elevated => StartPlan::HandOff(p.clone()),
            Some(p) => StartPlan::Install(p.clone()),
        },
    }
}

/// The downloaded installer still has the hash it was checked against; when not, it is dropped.
fn verify_download(store: &Store, pending: &Pending) -> Result<(), String> {
    let installer = store.installer_path(&pending.version);
    let actual = hash::file_sha256(&installer)?;
    if actual != pending.sha256 {
        let _ = std::fs::remove_file(&installer);
        let _ = store.update(|s| { s.pending = None; s.last_check_at = 0; });
        return Err("받아 둔 설치 파일이 바뀌었습니다. 다음 확인 때 다시 받습니다.".into());
    }
    Ok(())
}

/// An administrator's copy gives the install to a copy with normal rights, which waits for this one to end.
/// Ok: that copy is starting, and this one ends now.
fn hand_off(store: &Store, exe: &std::path::Path, pending: &Pending) -> Result<(), String> {
    verify_download(store, pending)?;
    install::start_app(exe, &install::handed_args(install::FROM_ADMIN_ARG), install::Rights::Normal)
        .map_err(|e| format!("일반 권한으로 설치를 시작하지 못했습니다: {e}"))
}

const COPIES_OPEN: &str = "다른 Tiles Explorer 창(문서 창)이 열려 있어 이번 시작에서는 설치하지 않았습니다.";

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Nothing,
    Updated(String),
    Failed(InstallResult),
}

/// What the install script's result means for the version now running. A result whose version is the one
/// running is a success even when the script didn't get to say so.
fn outcome(result: Option<InstallResult>, current: &str) -> Outcome {
    let Some(result) = result else { return Outcome::Nothing };
    let (Some(target), Some(running)) = (release::parse_version(&result.version), release::parse_version(current)) else { return Outcome::Nothing };
    if running == target { return Outcome::Updated(result.version); }
    if running > target || result.ok { return Outcome::Nothing; }
    Outcome::Failed(result)
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

impl Service {
    /// Before Tauri starts. `None`: the app ends right away — an update is being installed and its files are
    /// being replaced, or this start handed the install to another copy.
    pub fn startup(identifier: &str, current: &str, main_role: bool, own_profile: bool) -> Option<Self> {
        let relaunch_env = std::env::var_os(install::RELAUNCH_ENV).is_some_and(|v| v == "1");
        // Not passed on to terminals and programs started from the app.
        std::env::remove_var(install::RELAUNCH_ENV);
        let (launch, wait_for) = if main_role {
            launch_from(&std::env::args().collect::<Vec<_>>(), relaunch_env)
        } else {
            (Launch::Plain, None)
        };
        let exe = std::env::current_exe().ok();
        if let Some(pid) = wait_for {
            // The copy that started this one ends right after. Until it has, it holds the single-instance lock;
            // and an administrator's copy still running could not be ended by the installer, with normal rights.
            let ended = exe.as_deref().is_some_and(|exe| install::wait_for_exit(exe, pid, Duration::from_secs(30)));
            if !ended && launch == Launch::FromAdmin {
                eprintln!("업데이트를 넘겨준 관리자 권한 앱이 끝나지 않아 설치하지 않습니다.");
                return None;
            }
        }
        let store = Store::from_env(identifier);
        if main_role && store.as_ref().is_some_and(install::install_running) { return None; }
        let testing_url = std::env::var(release::URL_OVERRIDE_ENV).ok().filter(|u| release::override_allowed(u));
        let release_build = !cfg!(debug_assertions);
        let installed_here = main_role && release_build && exe.as_deref().is_some_and(install::installed_here);
        let copy = install::Copy { main_role, release_build, own_profile, installed_here };
        let elevated = main_role && install::is_elevated();
        let checks = main_role && !own_profile && store.is_some() && (release_build || testing_url.is_some());
        let state = store.as_ref().filter(|_| copy.can_install()).map(Store::read).unwrap_or_default();
        let plan = start_plan(&state, current, elevated, launch, |v| store.as_ref().is_some_and(|s| s.installer_path(v).is_file()));
        let mut note = None;
        let install_at_start = match (plan, &store, exe.as_deref()) {
            (StartPlan::Install(pending), _, _) => Some(pending),
            (StartPlan::HandOff(pending), Some(store), Some(exe)) => {
                let handed = if install::other_copies_running(exe) { Err(COPIES_OPEN.to_owned()) } else { hand_off(store, exe, &pending) };
                match handed {
                    Ok(()) => return None,
                    Err(error) => {
                        eprintln!("시작 때 업데이트 설치 안 함: {error}");
                        note = Some(error);
                        None
                    }
                }
            }
            (StartPlan::Reopen, _, Some(exe)) => {
                let reason = "관리자 권한 앱이 넘겨준 업데이트를 찾지 못했습니다.";
                if let Some(store) = &store { let _ = store.update(|s| s.hand_off_error = Some(reason.to_owned())); }
                match install::start_app(exe, &install::handed_args(install::RELAUNCH_ARG), install::Rights::Administrator) {
                    Ok(()) => return None,
                    Err(error) => {
                        if let Some(store) = &store { let _ = store.update(|s| s.hand_off_error = None); }
                        note = Some(format!("{reason} 관리자 권한으로 다시 열지 못했습니다: {error}"));
                        None
                    }
                }
            }
            _ => None,
        };
        let inner = Inner { last_error: note, ..Inner::default() };
        Some(Self {
            store, copy, exe, current: current.to_owned(), elevated, launch, testing_url, checks, install_at_start,
            exit_on_ready: AtomicBool::new(false), busy: AtomicBool::new(false), inner: Mutex::new(inner),
        })
    }

    /// An administrator's copy whose installs go to a copy with normal rights.
    fn hands_off(&self) -> bool { self.elevated && self.launch != Launch::FromAdmin }

    /// A copy handed an install, with normal rights: the app opens as administrator again afterwards.
    fn reopens_as_admin(&self) -> bool { self.launch == Launch::FromAdmin && !self.elevated }

    /// The main window is not made at all: this start installs an update and ends (see [`on_setup`]).
    pub fn installs_at_start(&self) -> bool { self.install_at_start.is_some() }

    fn user_agent(&self) -> String { format!("tiles-explorer/{}", self.current) }

    fn shared(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn view(&self) -> UpdateView {
        let state = self.store.as_ref().map(Store::read).unwrap_or_default();
        let inner = self.shared();
        let ready = state.pending.as_ref().filter(|p| self.copy.can_install() && release::is_newer(&p.version, &self.current));
        let (phase, version, page_url) = if inner.checking {
            let phase = if inner.progress.is_some() { "downloading" } else { "checking" };
            (phase, ready.map(|p| p.version.clone()), ready.map(|p| p.page_url.clone()))
        } else if let Some(p) = ready {
            ("ready", Some(p.version.clone()), Some(p.page_url.clone()))
        } else if let Some((v, page)) = &inner.available {
            ("available", Some(v.clone()), Some(page.clone()))
        } else {
            ("idle", None, None)
        };
        let on_next_start = phase == "ready" && state.attempted != version;
        UpdateView {
            phase,
            current_version: self.current.clone(),
            version,
            page_url: page_url.unwrap_or_else(|| release::RELEASES_PAGE.to_owned()),
            can_install: self.copy.can_install(),
            elevated: self.elevated,
            on_next_start,
            progress: inner.progress,
            last_error: inner.last_error.clone(),
            failure: inner.failure.clone(),
            updated_to: inner.updated_to.clone(),
            checks: self.checks,
            auto_check: state.auto_check,
            last_check_at: state.last_check_at,
        }
    }

    fn emit(&self, app: &AppHandle) {
        let _ = app.emit(EVENT, self.view());
    }

    /// Asks `releases/latest`; downloads a newer update installer when this copy can install it.
    fn check(&self, app: &AppHandle) {
        if self.busy.swap(true, Ordering::SeqCst) { return; }
        {
            let mut inner = self.shared();
            inner.checking = true;
            inner.progress = None;
            inner.last_error = None;
        }
        self.emit(app);
        let result = self.check_now(app);
        {
            let mut inner = self.shared();
            inner.checking = false;
            inner.progress = None;
            match &result {
                Ok(()) => inner.retry_at = None,
                Err(error) => {
                    inner.last_error = Some(error.clone());
                    inner.retry_at = Some(Instant::now() + RETRY_AFTER);
                }
            }
        }
        if let Err(error) = &result { eprintln!("업데이트 확인 실패: {error}"); }
        self.busy.store(false, Ordering::SeqCst);
        self.emit(app);
    }

    fn check_now(&self, app: &AppHandle) -> Result<(), String> {
        let store = self.store.as_ref().ok_or("업데이트 폴더를 알 수 없습니다.")?;
        self.fetch_latest(app, store)?;
        // Recorded only when the whole check worked: a failed download is tried again after
        // RETRY_AFTER like a failed request, not a day later (or never, across restarts).
        store.update(|s| s.last_check_at = now_secs()).map(|_| ()).map_err(|e| format!("업데이트 상태를 저장하지 못했습니다: {e}"))
    }

    fn fetch_latest(&self, app: &AppHandle, store: &Store) -> Result<(), String> {
        let testing = self.testing_url.is_some();
        let url = self.testing_url.as_deref().unwrap_or(release::LATEST_URL);
        let found = match net::get_text(url, &self.user_agent(), "application/vnd.github+json")? {
            // No release yet.
            Err(404) => None,
            Err(status) => return Err(format!("릴리스 정보를 받지 못했습니다(HTTP {status}).")),
            Ok(json) => release::parse_release(&json, testing)?,
        };
        let Some(found) = found.filter(|r| release::is_newer(&r.version, &self.current)) else {
            self.shared().available = None;
            return Ok(());
        };
        if !self.copy.can_install() {
            self.shared().available = Some((found.version, found.page_url));
            return Ok(());
        }
        let state = store.read();
        let installer = store.installer_path(&found.version);
        let have = state.pending.as_ref().filter(|p| p.version == found.version && installer.is_file())
            .is_some_and(|p| hash::file_sha256(&installer).is_ok_and(|actual| actual == p.sha256));
        if !have {
            let sha256 = self.download(app, store, &found)?;
            store.update(|s| s.pending = Some(Pending { version: found.version.clone(), sha256, page_url: found.page_url.clone() }))
                .map_err(|e| format!("업데이트 상태를 저장하지 못했습니다: {e}"))?;
        }
        store.remove_old_installers(Some(&found.version));
        Ok(())
    }

    fn download(&self, app: &AppHandle, store: &Store, found: &release::Release) -> Result<String, String> {
        use std::io::Write;
        let name = release::update_asset_name(&found.version);
        let expected = match net::get_text(&found.checksum_url, &self.user_agent(), "application/octet-stream")? {
            Ok(text) => release::parse_sha256(&text, &name).ok_or("체크섬 파일의 형식이 맞지 않습니다.")?,
            Err(status) => return Err(format!("체크섬 파일을 받지 못했습니다(HTTP {status}).")),
        };
        std::fs::create_dir_all(&store.dir).map_err(|e| format!("업데이트 폴더를 만들지 못했습니다: {e}"))?;
        let target = store.installer_path(&found.version);
        let part = store.dir.join(format!("{name}.part"));
        let mut file = std::fs::File::create(&part).map_err(|e| format!("받을 파일을 만들지 못했습니다: {e}"))?;
        let mut sha = hash::Sha256::new()?;
        let limit = if found.installer_size > 0 { found.installer_size.min(MAX_DOWNLOAD) } else { MAX_DOWNLOAD };
        let mut received = 0u64;
        let mut shown = Instant::now();
        self.shared().progress = Some(0.0);
        self.emit(app);
        let status = net::get(&found.installer_url, &self.user_agent(), "application/octet-stream", limit, &mut |chunk, total| {
            file.write_all(chunk).map_err(|e| format!("받은 파일을 쓰지 못했습니다: {e}"))?;
            sha.update(chunk)?;
            received += chunk.len() as u64;
            if shown.elapsed() >= Duration::from_millis(300) {
                shown = Instant::now();
                let total = total.unwrap_or(found.installer_size).max(1);
                self.shared().progress = Some((received as f64 / total as f64).min(1.0));
                self.emit(app);
            }
            Ok(())
        });
        let finished = file.flush().and_then(|_| file.sync_all()).map_err(|e| format!("받은 파일을 쓰지 못했습니다: {e}"));
        drop(file);
        let result = (|| {
            let status = status?;
            finished?;
            if !(200..300).contains(&status) { return Err(format!("설치 파일을 받지 못했습니다(HTTP {status}).")); }
            let actual = sha.finish()?;
            if actual != expected { return Err("받은 설치 파일의 해시가 체크섬과 맞지 않습니다. 설치하지 않습니다.".into()); }
            let _ = std::fs::remove_file(&target);
            std::fs::rename(&part, &target).map_err(|e| format!("받은 파일을 옮기지 못했습니다: {e}"))?;
            Ok(actual)
        })();
        if result.is_err() { let _ = std::fs::remove_file(&part); }
        result
    }

    /// Checks the downloaded installer again, records the attempt, and starts the install script. The caller
    /// ends the app right after; the script waits for that.
    fn begin_install(&self, pending: &Pending) -> Result<(), String> {
        let store = self.store.as_ref().ok_or("업데이트 폴더를 알 수 없습니다.")?;
        let exe = self.exe.as_deref().ok_or("실행 파일 위치를 알 수 없습니다.")?;
        verify_download(store, pending)?;
        // Before anything can fail half-way: a start never retries this version by itself.
        store.update(|s| s.attempted = Some(pending.version.clone())).map_err(|e| format!("업데이트 상태를 저장하지 못했습니다: {e}"))?;
        store.clear_result();
        let elevate_after = self.reopens_as_admin();
        install::start_script(&install::Job { store, exe, version: &pending.version, sha256: &pending.sha256, elevate_after })
    }

    /// What the last install left, and leftovers of versions no longer wanted.
    fn settle(&self) {
        let Some(store) = &self.store else { return };
        match outcome(store.read_result(), &self.current) {
            Outcome::Nothing => {}
            Outcome::Updated(version) => {
                let _ = store.update(|s| { s.pending = None; s.attempted = None; });
                self.shared().updated_to = Some(version);
            }
            Outcome::Failed(result) => {
                if result.stage == "verify" {
                    let _ = std::fs::remove_file(store.installer_path(&result.version));
                    let _ = store.update(|s| { s.pending = None; s.last_check_at = 0; });
                }
                self.shared().failure = Some(FailureView { version: result.version, stage: result.stage, restored: result.restored, exit_code: result.exit_code });
            }
        }
        store.clear_result();
        let mut state = store.read();
        if let Some(error) = state.hand_off_error.take() {
            self.shared().last_error = Some(error);
            let _ = store.update(|s| s.hand_off_error = None);
        }
        let keep = state.pending.as_ref()
            .filter(|p| release::is_newer(&p.version, &self.current) && store.installer_path(&p.version).is_file())
            .map(|p| p.version.clone());
        if keep.is_none() && state.pending.is_some() { let _ = store.update(|s| s.pending = None); }
        store.remove_old_installers(keep.as_deref());
        store.tidy_backup(&self.current);
    }
}

/// The main window of a start that was to install and did not: it was not made, so that a start that ends
/// never starts WebView2 (an administrator's app that just ended may still have its WebView2 running on the
/// same profile, which a copy with other rights can't share).
fn open_main(app: &AppHandle) -> bool {
    let Some(config) = app.config().app.windows.first().cloned() else { return false };
    match tauri::WebviewWindowBuilder::from_config(app, &config).and_then(|builder| builder.build()) {
        Ok(window) => {
            let _ = window.set_focus();
            true
        }
        Err(error) => {
            eprintln!("메인 창을 만들지 못했습니다: {error}");
            false
        }
    }
}

/// In the app's setup, after the single-instance check (this is the only main window). True: this start
/// installs an update (or opened the administrator's app again) and the app ends as soon as its event loop
/// runs.
pub fn on_setup(app: &AppHandle) -> bool {
    let service = app.state::<Service>();
    if !service.copy.main_role { return false; }
    service.settle();
    if let Some(pending) = service.install_at_start.clone() {
        let blocked = service.exe.as_deref().is_some_and(install::other_copies_running);
        let started = if blocked { Err(COPIES_OPEN.to_owned()) } else { service.begin_install(&pending) };
        let mut error = match started {
            Ok(()) => {
                service.exit_on_ready.store(true, Ordering::SeqCst);
                return true;
            }
            Err(error) => error,
        };
        eprintln!("시작 때 업데이트 설치 안 함: {error}");
        // Handed an install by the administrator's app: open that again, and say there why nothing changed.
        if let (true, Some(store), Some(exe)) = (service.reopens_as_admin(), &service.store, service.exe.as_deref()) {
            let _ = store.update(|s| s.hand_off_error = Some(error.clone()));
            match install::start_app(exe, &install::handed_args(install::RELAUNCH_ARG), install::Rights::Administrator) {
                Ok(()) => {
                    service.exit_on_ready.store(true, Ordering::SeqCst);
                    return true;
                }
                Err(reopen) => {
                    let _ = store.update(|s| s.hand_off_error = None);
                    error = format!("{error} 관리자 권한으로 다시 열지 못했습니다: {reopen}");
                }
            }
        }
        service.shared().last_error = Some(error);
        if !open_main(app) {
            service.exit_on_ready.store(true, Ordering::SeqCst);
            return true;
        }
    }
    if service.launch == Launch::Relaunched { bring_to_front(app.clone()); }
    if service.checks { start_checking(app.clone()); }
    false
}

/// The app started again by the install script: a window opened from a background process stays behind the
/// others unless it is raised once.
fn bring_to_front(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_always_on_top(true);
                let _ = window.set_focus();
                let _ = window.set_always_on_top(false);
            }
        });
    });
}

/// Whether the background loop asks now. `retry_passed`: a failed check's wait (`retry_at`) is over,
/// which also covers a failed manual check made soon after a successful one.
fn check_due(now: u64, last_check_at: u64, first: bool, can_install: bool, retry_passed: bool) -> bool {
    retry_passed
        // A check recorded in the future (the clock was set back) would otherwise stop checking until then.
        || now < last_check_at || now - last_check_at >= CHECK_EVERY_SECS
        // A copy that only links to the release page keeps what it found in memory: ask again each start.
        || (first && !can_install)
}

fn start_checking(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK);
        let mut first = true;
        loop {
            let service = app.state::<Service>();
            let state = service.store.as_ref().map(Store::read).unwrap_or_default();
            let retry_at = service.shared().retry_at;
            let waiting = retry_at.is_some_and(|at| Instant::now() < at);
            if state.auto_check && !waiting
                && check_due(now_secs(), state.last_check_at, first, service.copy.can_install(), retry_at.is_some()) {
                service.check(&app);
            }
            first = false;
            std::thread::sleep(WAKE_EVERY);
        }
    });
}

/// RunEvent::Ready: end a start that handed over to the install script.
pub fn exit_if_installing(app: &AppHandle) {
    if app.state::<Service>().exit_on_ready.load(Ordering::SeqCst) { app.exit(0); }
}

#[tauri::command]
pub fn update_status(service: tauri::State<'_, Service>) -> UpdateView {
    service.view()
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> UpdateView {
    let handle = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let service = handle.state::<Service>();
        if service.checks { service.check(&handle); }
    }).await;
    app.state::<Service>().view()
}

/// 지금 업데이트 / 다시 시도. The UI has already asked about open terminals; the app ends when this succeeds.
#[tauri::command]
pub async fn update_install_now(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let service = handle.state::<Service>();
        if !service.copy.can_install() { return Err("이 복사본은 앱 안에서 업데이트할 수 없습니다. 릴리스 페이지에서 받아 주세요.".to_owned()); }
        if service.busy.load(Ordering::SeqCst) { return Err("업데이트를 확인하는 중입니다. 잠시 뒤 다시 눌러 주세요.".to_owned()); }
        let store = service.store.as_ref().ok_or("업데이트 폴더를 알 수 없습니다.")?;
        let pending = store.read().pending.filter(|p| release::is_newer(&p.version, &service.current))
            .ok_or("설치할 업데이트가 없습니다.")?;
        let result = if service.hands_off() {
            let exe = service.exe.as_deref().ok_or("실행 파일 위치를 알 수 없습니다.")?;
            if install::other_copies_running(exe) {
                Err("다른 Tiles Explorer 창(문서 창)이 열려 있습니다. 설치는 일반 권한으로 하므로 관리자 권한으로 열린 창을 닫을 수 없습니다. 문서 창을 닫고 다시 눌러 주세요.".to_owned())
            } else {
                hand_off(store, exe, &pending)
            }
        } else {
            service.begin_install(&pending)
        };
        if let Err(error) = &result {
            service.shared().last_error = Some(error.clone());
            service.emit(&handle);
        }
        result
    }).await.map_err(|e| e.to_string())??;
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn update_set_auto_check(app: AppHandle, enabled: bool) -> Result<UpdateView, String> {
    let service = app.state::<Service>();
    let store = service.store.as_ref().ok_or("업데이트 폴더를 알 수 없습니다.")?;
    store.update(|s| s.auto_check = enabled).map_err(|e| format!("설정을 저장하지 못했습니다: {e}"))?;
    service.emit(&app);
    Ok(service.view())
}

/// Closes the one-time notices (업데이트 완료, 설치 실패, 확인 실패).
#[tauri::command]
pub fn update_dismiss(app: AppHandle) -> UpdateView {
    let service = app.state::<Service>();
    {
        let mut inner = service.shared();
        inner.updated_to = None;
        inner.failure = None;
        inner.last_error = None;
    }
    service.emit(&app);
    service.view()
}

/// The release page of the version found (or the releases list), in the default browser.
#[tauri::command]
pub fn update_open_page(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = app.state::<Service>().view().page_url;
    if !release::url_allowed(&url, false) { return Err("열 수 없는 주소입니다.".into()); }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending(version: &str) -> Pending {
        Pending { version: version.into(), sha256: "a".repeat(64), page_url: "https://x".into() }
    }

    #[test]
    fn checks_once_a_day_and_again_when_the_clock_went_back() {
        let day = CHECK_EVERY_SECS;
        let now = 10 * day;
        assert!(check_due(now, 0, false, true, false), "never checked");
        assert!(!check_due(now, now - 60, false, true, false), "checked a minute ago");
        assert!(check_due(now, now - day, false, true, false), "a day ago");
        assert!(check_due(now, now + day, false, true, false), "recorded in the future");
        assert!(check_due(now, now - 60, true, false, false), "link-only copy asks at each start");
        assert!(!check_due(now, now - 60, false, false, false), "but not again in the same run");
        assert!(check_due(now, now - 60, false, true, true), "a failed check soon after a good one is retried");
    }

    #[test]
    fn a_start_installs_a_downloaded_newer_version_once() {
        use StartPlan::*;
        let plan = |state: &State, current: &str, downloaded: bool| start_plan(state, current, false, Launch::Plain, |_| downloaded);
        let state = State { pending: Some(pending("2.1.1")), ..State::default() };
        assert_eq!(plan(&state, "2.1.0", true), Install(pending("2.1.1")));
        assert_eq!(plan(&state, "2.1.0", false), Run, "the installer is gone");
        assert_eq!(plan(&state, "2.1.1", true), Run, "already this version");
        let tried = State { attempted: Some("2.1.1".into()), ..state.clone() };
        assert_eq!(plan(&tried, "2.1.0", true), Run, "never the same install twice by itself");
        let older_try = State { attempted: Some("2.1.0".into()), ..state.clone() };
        assert_eq!(plan(&older_try, "2.1.0", true), Install(pending("2.1.1")));
        assert_eq!(plan(&State::default(), "2.1.0", true), Run);
        assert_eq!(start_plan(&state, "2.1.0", false, Launch::Relaunched, |_| true), Run, "the start after an install never installs");
    }

    #[test]
    fn an_administrator_hands_installs_to_normal_rights_and_never_loops() {
        use StartPlan::*;
        let state = State { pending: Some(pending("2.1.1")), ..State::default() };
        let tried = State { attempted: Some("2.1.1".into()), ..state.clone() };
        let plan = |state: &State, elevated: bool, launch: Launch| start_plan(state, "2.1.0", elevated, launch, |_| true);
        assert_eq!(plan(&state, true, Launch::Plain), HandOff(pending("2.1.1")));
        assert_eq!(plan(&tried, true, Launch::Plain), Run, "tried before: only when asked");
        assert_eq!(plan(&state, true, Launch::Relaunched), Run, "opened again as administrator: never hands over again");
        // The copy handed the install: installs what was asked even when tried before (다시 시도).
        assert_eq!(plan(&tried, false, Launch::FromAdmin), Install(pending("2.1.1")));
        // UAC off: that copy is administrator too, and installs instead of handing over again.
        assert_eq!(plan(&tried, true, Launch::FromAdmin), Install(pending("2.1.1")));
        // Nothing to install: open the administrator's app again (or, being it, just run).
        assert_eq!(plan(&State::default(), false, Launch::FromAdmin), Reopen);
        assert_eq!(plan(&State::default(), true, Launch::FromAdmin), Run);
        assert_eq!(start_plan(&state, "2.1.0", false, Launch::FromAdmin, |_| false), Reopen, "the installer is gone");
    }

    #[test]
    fn the_arguments_say_how_a_start_came_about() {
        let args = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        assert_eq!(launch_from(&args(&["app.exe"]), false), (Launch::Plain, None));
        assert_eq!(launch_from(&args(&["app.exe"]), true), (Launch::Relaunched, None));
        assert_eq!(launch_from(&args(&["app.exe", "--update-relaunched"]), false), (Launch::Relaunched, None));
        assert_eq!(launch_from(&args(&["app.exe", "--update-relaunched", "--update-wait=42"]), false), (Launch::Relaunched, Some(42)));
        assert_eq!(launch_from(&args(&["app.exe", "--update-from-admin", "--update-wait=7"]), true), (Launch::FromAdmin, Some(7)));
        assert_eq!(launch_from(&args(&["app.exe", "--update-wait=x"]), false), (Launch::Plain, None));
        // The program's own path is never read as an argument.
        assert_eq!(launch_from(&args(&["--update-from-admin"]), false), (Launch::Plain, None));
        assert_eq!(launch_from(&[], false), (Launch::Plain, None));
        let handed = install::handed_args(install::FROM_ADMIN_ARG);
        let parsed = launch_from(&std::iter::once("app.exe".to_owned()).chain(handed.split(' ').map(str::to_owned)).collect::<Vec<_>>(), false);
        assert_eq!(parsed, (Launch::FromAdmin, Some(std::process::id())));
    }

    #[test]
    fn a_hand_off_error_is_shown_once_by_the_next_start() {
        let dir = std::env::temp_dir().join(format!("tiles-update-handoff-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let service = service(&dir, "2.1.0");
        let store = service.store.clone().unwrap();
        store.update(|s| s.hand_off_error = Some("why".into())).unwrap();
        service.settle();
        assert_eq!(service.shared().last_error.as_deref(), Some("why"));
        assert_eq!(store.read().hand_off_error, None);
        service.shared().last_error = None;
        service.settle();
        assert_eq!(service.shared().last_error, None, "shown once");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn result(version: &str, ok: bool, stage: &str) -> InstallResult {
        InstallResult { version: version.into(), ok, stage: stage.into(), exit_code: None, restored: true }
    }

    #[test]
    fn the_running_version_decides_what_an_install_did() {
        assert_eq!(outcome(None, "2.1.0"), Outcome::Nothing);
        assert_eq!(outcome(Some(result("2.1.1", true, "done")), "2.1.1"), Outcome::Updated("2.1.1".into()));
        assert_eq!(outcome(Some(result("2.1.1", false, "setup")), "2.1.1"), Outcome::Updated("2.1.1".into()), "the script was stopped after Setup finished");
        assert_eq!(outcome(Some(result("2.1.1", false, "setup")), "2.1.0"), Outcome::Failed(result("2.1.1", false, "setup")));
        assert_eq!(outcome(Some(result("2.1.1", true, "done")), "2.1.0"), Outcome::Nothing);
        assert_eq!(outcome(Some(result("2.1.1", false, "setup")), "2.2.0"), Outcome::Nothing, "a later version was installed since");
        assert_eq!(outcome(Some(result("junk", false, "setup")), "2.1.0"), Outcome::Nothing);
    }

    fn service(dir: &std::path::Path, current: &str) -> Service {
        Service {
            store: Some(Store { dir: dir.to_path_buf() }),
            copy: install::Copy { main_role: true, release_build: true, own_profile: false, installed_here: true },
            exe: None, current: current.into(), elevated: false, launch: Launch::Plain, testing_url: None, checks: false,
            install_at_start: None, exit_on_ready: AtomicBool::new(false), busy: AtomicBool::new(false), inner: Mutex::new(Inner::default()),
        }
    }

    fn write_result(dir: &std::path::Path, version: &str, ok: bool, restored: bool) {
        let text = format!(r#"{{"version":"{version}","ok":{ok},"stage":"setup","exitCode":null,"restored":{restored}}}"#);
        std::fs::write(dir.join("result.json"), text).unwrap();
    }

    #[test]
    fn the_backup_stays_while_a_cut_short_install_may_still_need_it() {
        let dir = std::env::temp_dir().join(format!("tiles-update-settle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("backup").join("app")).unwrap();
        std::fs::write(dir.join("backup").join("keep"), "2.1.1\r\n").unwrap();
        let store = Store { dir: dir.clone() };
        store.write(&State { pending: Some(pending("2.1.1")), attempted: Some("2.1.1".into()), ..State::default() }).unwrap();
        std::fs::write(store.installer_path("2.1.1"), b"x").unwrap();

        // The script was stopped during Setup and the old version still runs.
        write_result(&dir, "2.1.1", false, false);
        let old = service(&dir, "2.1.0");
        old.settle();
        assert_eq!(old.shared().failure.as_ref().map(|f| f.restored), Some(false));
        assert!(dir.join("backup").exists(), "kept for the next try");
        assert!(store.read_result().is_none(), "told once");
        service(&dir, "2.1.0").settle();
        assert!(dir.join("backup").exists(), "still kept while 2.1.1 waits");
        // The downloaded installer is gone: nothing waits, but the folder may still be half-changed.
        std::fs::remove_file(store.installer_path("2.1.1")).unwrap();
        service(&dir, "2.1.0").settle();
        assert!(store.read().pending.is_none());
        assert!(dir.join("backup").exists(), "kept until 2.1.1 or later runs");
        std::fs::write(store.installer_path("2.1.1"), b"x").unwrap();
        store.update(|s| s.pending = Some(pending("2.1.1"))).unwrap();

        // Setup had finished before the script was stopped: the new version runs.
        write_result(&dir, "2.1.1", false, false);
        let new = service(&dir, "2.1.1");
        new.settle();
        assert_eq!(new.shared().updated_to.as_deref(), Some("2.1.1"));
        assert!(!dir.join("backup").exists());
        assert!(store.read().pending.is_none());
        assert!(!store.installer_path("2.1.1").exists());

        // A backup without `keep`: the installer never ran, the folder is untouched.
        std::fs::create_dir_all(dir.join("backup").join("app")).unwrap();
        service(&dir, "2.1.1").settle();
        assert!(!dir.join("backup").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
