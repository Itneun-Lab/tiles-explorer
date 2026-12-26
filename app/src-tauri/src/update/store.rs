//! The updates folder, `%LOCALAPPDATA%\com.hcyoun.tiles-explorer\updates`: what was found and downloaded,
//! what was tried, and the result the install script leaves. Never inside the install folder — the script
//! copies that folder over with robocopy /MIR when it puts the previous version back.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub version: String,
    pub sha256: String,
    pub page_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    /// 설정 › 새 버전 자동 확인.
    pub auto_check: bool,
    /// Seconds since 1970 of the last check that got an answer.
    pub last_check_at: u64,
    /// A newer version, downloaded and its hash checked.
    pub pending: Option<Pending>,
    /// The version an install was started for. A start never tries the same one by itself again; the user
    /// can still ask for it (지금 업데이트 / 다시 시도).
    pub attempted: Option<String>,
    /// Why a copy an administrator's copy handed the install to did not install. The administrator's copy it
    /// opened again takes it as its last error, shown in the status line of 설정 › 일반 › 업데이트 (like other
    /// errors of a start, not in the notice under the title bar).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hand_off_error: Option<String>,
}

impl Default for State {
    fn default() -> Self {
        Self { auto_check: true, last_check_at: 0, pending: None, attempted: None, hand_off_error: None }
    }
}

/// What resources\update\install-update.ps1 writes when it is done (or before it runs Setup).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub version: String,
    pub ok: bool,
    pub stage: String,
    #[serde(default)]
    pub exit_code: Option<i64>,
    /// False when the previous version could not be put back completely: its backup is then kept.
    #[serde(default = "yes")]
    pub restored: bool,
}

fn yes() -> bool { true }

#[derive(Debug, Clone)]
pub struct Store {
    pub dir: PathBuf,
}

impl Store {
    /// `local_data` is Tauri's app_local_data_dir (`%LOCALAPPDATA%\<identifier>`).
    pub fn new(local_data: &Path) -> Self {
        Self { dir: local_data.join("updates") }
    }

    /// Before the Tauri app exists: the same folder Tauri's app_local_data_dir gives.
    pub fn from_env(identifier: &str) -> Option<Self> {
        let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
        if !base.is_absolute() { return None; }
        Some(Self::new(&base.join(identifier)))
    }

    pub fn read(&self) -> State {
        std::fs::read_to_string(self.dir.join("state.json")).ok()
            .and_then(|text| serde_json::from_str(text.trim_start_matches('\u{feff}')).ok())
            .unwrap_or_default()
    }

    pub fn write(&self, state: &State) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let text = serde_json::to_string_pretty(state).map_err(std::io::Error::other)?;
        let tmp = self.dir.join("state.json.tmp");
        std::fs::write(&tmp, text)?;
        std::fs::rename(&tmp, self.dir.join("state.json"))
    }

    pub fn update(&self, change: impl FnOnce(&mut State)) -> std::io::Result<State> {
        let mut state = self.read();
        change(&mut state);
        self.write(&state)?;
        Ok(state)
    }

    pub fn read_result(&self) -> Option<InstallResult> {
        let text = std::fs::read_to_string(self.dir.join("result.json")).ok()?;
        serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
    }

    pub fn clear_result(&self) {
        let _ = std::fs::remove_file(self.dir.join("result.json"));
    }

    pub fn installer_path(&self, version: &str) -> PathBuf {
        self.dir.join(super::release::update_asset_name(version))
    }

    pub fn lock_path(&self) -> PathBuf { self.dir.join("installing.lock") }

    /// The copy of the previous version the install script makes. Its `keep` file names the version an install
    /// that was cut short or could not be undone was putting in; until that version or a later one runs, the
    /// install folder may be half-changed and the backup is its last whole copy (the script reuses it then
    /// instead of copying a broken folder). Without `keep` the installer never ran and the copy is not needed.
    pub fn tidy_backup(&self, running: &str) {
        let backup = self.dir.join("backup");
        if !backup.exists() { return; }
        let whole = match std::fs::read_to_string(backup.join("keep")) {
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
            Ok(text) => matches!(
                (super::release::parse_version(text.trim()), super::release::parse_version(running)),
                (Some(target), Some(now)) if now >= target
            ),
        };
        if whole { let _ = std::fs::remove_dir_all(backup); }
    }

    /// Installers of other versions and unfinished downloads. `keep`: the one still wanted.
    pub fn remove_old_installers(&self, keep: Option<&str>) {
        let keep = keep.map(super::release::update_asset_name);
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let lower = name.to_ascii_lowercase();
            let ours = lower.starts_with("tiles-explorer_") && (lower.ends_with("_x64-update.exe") || lower.ends_with("_x64-update.exe.part"));
            if ours && keep.as_deref() != Some(name.as_str()) && entry.path().is_file() {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(tag: &str) -> Store {
        let dir = std::env::temp_dir().join(format!("tiles-update-store-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Store::new(&dir)
    }

    #[test]
    fn a_missing_or_broken_state_reads_as_the_defaults() {
        let store = temp_store("defaults");
        assert_eq!(store.read(), State::default());
        assert!(store.read().auto_check, "checking is on unless turned off");
        std::fs::create_dir_all(&store.dir).unwrap();
        std::fs::write(store.dir.join("state.json"), "{not json").unwrap();
        assert_eq!(store.read(), State::default());
        let _ = std::fs::remove_dir_all(store.dir.parent().unwrap());
    }

    #[test]
    fn state_round_trips_and_keeps_unknown_fields_out() {
        let store = temp_store("roundtrip");
        let saved = store.update(|s| {
            s.auto_check = false;
            s.pending = Some(Pending { version: "2.1.1".into(), sha256: "a".repeat(64), page_url: "https://x".into() });
            s.attempted = Some("2.1.1".into());
        }).unwrap();
        assert_eq!(store.read(), saved);
        let text = std::fs::read_to_string(store.dir.join("state.json")).unwrap();
        assert!(text.contains("\"autoCheck\": false"), "{text}");
        let _ = std::fs::remove_dir_all(store.dir.parent().unwrap());
    }

    #[test]
    fn the_script_result_reads_with_a_bom_and_nulls() {
        let store = temp_store("result");
        std::fs::create_dir_all(&store.dir).unwrap();
        std::fs::write(store.dir.join("result.json"), "\u{feff}{\"version\":\"2.1.1\",\"ok\":false,\"stage\":\"setup\",\"exitCode\":null,\"restored\":true}").unwrap();
        let r = store.read_result().unwrap();
        assert_eq!((r.version.as_str(), r.ok, r.stage.as_str(), r.exit_code, r.restored), ("2.1.1", false, "setup", None, true));
        store.clear_result();
        assert!(store.read_result().is_none());
        let _ = std::fs::remove_dir_all(store.dir.parent().unwrap());
    }

    #[test]
    fn only_other_versions_of_our_installer_are_removed() {
        let store = temp_store("prune");
        std::fs::create_dir_all(&store.dir).unwrap();
        for name in ["tiles-explorer_2.1.0_x64-update.exe", "tiles-explorer_2.1.1_x64-update.exe", "tiles-explorer_2.1.2_x64-update.exe.part", "state.json", "notes.exe"] {
            std::fs::write(store.dir.join(name), "x").unwrap();
        }
        store.remove_old_installers(Some("2.1.1"));
        let mut left: Vec<_> = std::fs::read_dir(&store.dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["notes.exe", "state.json", "tiles-explorer_2.1.1_x64-update.exe"]);
        let _ = std::fs::remove_dir_all(store.dir.parent().unwrap());
    }
}
