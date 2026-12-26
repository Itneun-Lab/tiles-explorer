//! What a GitHub release says: its version, the update installer and its `.sha256`. Pure parsing, no I/O.

use serde::Deserialize;

/// The release repository. Only its `releases/latest` is read, without signing in.
pub const LATEST_URL: &str = "https://api.github.com/repos/Itneun-Lab/tiles-explorer/releases/latest";
pub const RELEASES_PAGE: &str = "https://github.com/Itneun-Lab/tiles-explorer/releases";
/// Test servers only: a `releases/latest` stand-in on this PC (`http://127.0.0.1:…`).
pub const URL_OVERRIDE_ENV: &str = "TILES_EXPLORER_UPDATE_URL";

/// The small installer the app downloads: the full one without WebView2 (an installed copy already has it).
pub fn update_asset_name(version: &str) -> String {
    format!("tiles-explorer_{version}_x64-update.exe")
}

/// `X.Y.Z` with nothing after it. A tag with a suffix (`2.2.0-rc.1`) is a pre-release and never an update.
pub fn parse_version(text: &str) -> Option<[u32; 3]> {
    let text = text.trim();
    let text = text.strip_prefix('v').unwrap_or(text);
    let mut parts = text.split('.');
    let mut out = [0u32; 3];
    for slot in &mut out {
        let part = parts.next()?;
        if part.is_empty() || part.len() > 5 || !part.bytes().all(|b| b.is_ascii_digit()) { return None; }
        *slot = part.parse().ok()?;
    }
    if parts.next().is_some() { return None; }
    Some(out)
}

pub fn is_newer(candidate: &str, current: &str) -> bool {
    match (parse_version(candidate), parse_version(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

/// Where a download may come from: https anywhere, plain http only on this PC and only while testing with
/// [`URL_OVERRIDE_ENV`].
pub fn url_allowed(url: &str, testing: bool) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    if lower.starts_with("https://") { return lower.len() > "https://".len(); }
    let Some(rest) = lower.strip_prefix("http://") else { return false };
    if !testing { return false; }
    let host_port = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = if let Some(v6) = host_port.strip_prefix('[') {
        v6.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

/// [`URL_OVERRIDE_ENV`] may only point at this PC.
pub fn override_allowed(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let secure = lower.starts_with("https://");
    url_allowed(&lower, true) && (!secure || url_allowed(&lower.replacen("https://", "http://", 1), true))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub version: String,
    pub page_url: String,
    pub installer_url: String,
    pub installer_size: u64,
    pub checksum_url: String,
}

#[derive(Deserialize)]
struct ApiRelease {
    tag_name: String,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<ApiAsset>,
}

#[derive(Deserialize)]
struct ApiAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
}

/// The release, when it is a stable version with both the update installer and its `.sha256` attached.
/// `Ok(None)`: a release without them (or a pre-release) — nothing to update to. `Err`: not a release at all.
pub fn parse_release(json: &str, testing: bool) -> Result<Option<Release>, String> {
    let api: ApiRelease = serde_json::from_str(json).map_err(|e| format!("릴리스 정보를 읽지 못했습니다: {e}"))?;
    if api.draft || api.prerelease { return Ok(None); }
    let Some(v) = parse_version(&api.tag_name) else { return Ok(None) };
    let version = format!("{}.{}.{}", v[0], v[1], v[2]);
    let name = update_asset_name(&version);
    let find = |wanted: &str| api.assets.iter().find(|a| a.name.eq_ignore_ascii_case(wanted));
    let (Some(installer), Some(checksum)) = (find(&name), find(&format!("{name}.sha256"))) else { return Ok(None) };
    if !url_allowed(&installer.browser_download_url, testing) || !url_allowed(&checksum.browser_download_url, testing) {
        return Ok(None);
    }
    let page_url = if url_allowed(&api.html_url, testing) { api.html_url } else { RELEASES_PAGE.to_owned() };
    Ok(Some(Release {
        version,
        page_url,
        installer_url: installer.browser_download_url.clone(),
        installer_size: installer.size,
        checksum_url: checksum.browser_download_url.clone(),
    }))
}

/// The hash in a `.sha256` file (`<hex>  <name>`, as `sha256sum` and scripts/release-artifacts.mjs write it),
/// lower case. Line endings and a byte-order mark don't matter; a file naming another installer is refused.
pub fn parse_sha256(text: &str, file_name: &str) -> Option<String> {
    let text = text.trim_start_matches('\u{feff}');
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    let mut parts = line.split_whitespace();
    let hash = parts.next()?;
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) { return None; }
    if let Some(name) = parts.next() {
        let name = name.trim_start_matches('*');
        if !name.eq_ignore_ascii_case(file_name) { return None; }
    }
    Some(hash.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_by_number() {
        assert!(is_newer("2.1.1", "2.1.0"));
        assert!(is_newer("v2.10.0", "2.9.9"));
        assert!(is_newer("3.0.0", "2.99.99"));
        assert!(!is_newer("2.1.0", "2.1.0"));
        assert!(!is_newer("2.0.9", "2.1.0"));
    }

    #[test]
    fn pre_releases_and_odd_tags_are_never_newer() {
        assert!(!is_newer("2.2.0-rc.1", "2.1.0"));
        assert!(!is_newer("2.2", "2.1.0"));
        assert!(!is_newer("2.2.0.1", "2.1.0"));
        assert!(!is_newer("latest", "2.1.0"));
        assert!(!is_newer("2.2.+0", "2.1.0"));
        assert_eq!(parse_version("v2.1.0"), Some([2, 1, 0]));
        assert_eq!(parse_version(" 2.1.0 "), Some([2, 1, 0]));
    }

    #[test]
    fn plain_http_only_on_this_pc_while_testing() {
        assert!(url_allowed("https://github.com/x", false));
        assert!(!url_allowed("http://github.com/x", false));
        assert!(!url_allowed("http://127.0.0.1:8080/x", false));
        assert!(url_allowed("http://127.0.0.1:8080/x", true));
        assert!(url_allowed("http://localhost/x", true));
        assert!(url_allowed("http://[::1]:9/x", true));
        assert!(!url_allowed("http://127.0.0.1.evil.example/x", true));
        assert!(!url_allowed("http://evil.example/127.0.0.1", true));
        assert!(!url_allowed("file:///C:/x.exe", true));
        assert!(!url_allowed("https://", false));
    }

    #[test]
    fn the_test_override_points_only_at_this_pc() {
        assert!(override_allowed("http://127.0.0.1:8765/releases/latest"));
        assert!(override_allowed("https://localhost:8443/latest"));
        assert!(!override_allowed("https://api.github.com/repos/x/y/releases/latest"));
        assert!(!override_allowed("http://example.com/latest"));
        assert!(!override_allowed("file:///C:/latest.json"));
    }

    fn release_json(tag: &str, names: &[&str]) -> String {
        let assets = names.iter().map(|n| format!(
            r#"{{"name":"{n}","browser_download_url":"https://github.com/Itneun-Lab/tiles-explorer/releases/download/{tag}/{n}","size":1234}}"#
        )).collect::<Vec<_>>().join(",");
        format!(r#"{{"tag_name":"{tag}","html_url":"https://github.com/Itneun-Lab/tiles-explorer/releases/tag/{tag}","draft":false,"prerelease":false,"assets":[{assets}]}}"#)
    }

    #[test]
    fn a_release_needs_the_update_installer_and_its_checksum() {
        let both = release_json("v2.1.1", &["tiles-explorer_2.1.1_x64-setup.exe", "tiles-explorer_2.1.1_x64-update.exe", "tiles-explorer_2.1.1_x64-update.exe.sha256"]);
        let r = parse_release(&both, false).unwrap().unwrap();
        assert_eq!(r.version, "2.1.1");
        assert!(r.installer_url.ends_with("/tiles-explorer_2.1.1_x64-update.exe"));
        assert!(r.checksum_url.ends_with(".sha256"));
        assert_eq!(r.installer_size, 1234);
        assert!(r.page_url.ends_with("/tag/v2.1.1"));

        let no_hash = release_json("v2.1.1", &["tiles-explorer_2.1.1_x64-update.exe"]);
        assert_eq!(parse_release(&no_hash, false).unwrap(), None);
        let only_full = release_json("v2.1.1", &["tiles-explorer_2.1.1_x64-setup.exe", "tiles-explorer_2.1.1_x64-setup.exe.sha256"]);
        assert_eq!(parse_release(&only_full, false).unwrap(), None);
        let other_version = release_json("v2.1.1", &["tiles-explorer_2.1.0_x64-update.exe", "tiles-explorer_2.1.0_x64-update.exe.sha256"]);
        assert_eq!(parse_release(&other_version, false).unwrap(), None);
        let rc = release_json("v2.2.0-rc.1", &["tiles-explorer_2.2.0-rc.1_x64-update.exe", "tiles-explorer_2.2.0-rc.1_x64-update.exe.sha256"]);
        assert_eq!(parse_release(&rc, false).unwrap(), None);
        let pre = both.replace(r#""prerelease":false"#, r#""prerelease":true"#);
        assert_eq!(parse_release(&pre, false).unwrap(), None);
        assert!(parse_release("<html>rate limited</html>", false).is_err());
    }

    #[test]
    fn test_server_links_count_only_while_testing() {
        let json = release_json("v2.1.1", &["tiles-explorer_2.1.1_x64-update.exe", "tiles-explorer_2.1.1_x64-update.exe.sha256"])
            .replace("https://github.com", "http://127.0.0.1:8765");
        assert_eq!(parse_release(&json, false).unwrap(), None);
        let r = parse_release(&json, true).unwrap().unwrap();
        assert!(r.installer_url.starts_with("http://127.0.0.1:8765/"));
    }

    #[test]
    fn checksum_files_in_any_line_ending() {
        let hash = "A".repeat(64);
        let name = "tiles-explorer_2.1.1_x64-update.exe";
        assert_eq!(parse_sha256(&format!("{hash}  {name}\n"), name), Some("a".repeat(64)));
        assert_eq!(parse_sha256(&format!("{hash}  {name}\r\n"), name), Some("a".repeat(64)));
        assert_eq!(parse_sha256(&format!("\u{feff}{hash} *{name}\r\n"), name), Some("a".repeat(64)));
        assert_eq!(parse_sha256(&format!("{hash}\r\n"), name), Some("a".repeat(64)));
        assert_eq!(parse_sha256(&format!("{hash}  other.exe\n"), name), None);
        assert_eq!(parse_sha256("abc  x\n", name), None);
        assert_eq!(parse_sha256("", name), None);
    }
}
