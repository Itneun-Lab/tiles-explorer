//! Serves an HTML page's own files (CSS, JS, pictures, video next to it) to the HTML viewer from a
//! loopback HTTP server, instead of asset://, and keeps the preview inside that page's folder.
//!
//! The viewer shows the page in a sandboxed iframe (origin `null`). asset:// reaches every file of
//! the PC, and a WebView2 virtual host let the page read back what it loaded (canvas pixels, CSS
//! rules; measured on 157). Plain HTTP keeps the web's own rules: the page may show these files but
//! not read them, because this server sends no CORS headers. nosniff keeps it from running any
//! other file as a script to learn whether it exists.
//!
//! Each opened page gets a random 128-bit token for the life of the process, and a URL is
//! `/<token>/<folders from the drive root>/<file>`. Only the page's own folder and the folders below
//! it are served: a reference that leaves it (`../style.css`, a link that points elsewhere) gets the
//! same 404 as a missing file, and one that names a file which exists is recorded so the viewer can
//! say what it blocked. Keeping the whole path in the URL is what lets the server see such a
//! reference at all; the browser resolves `../` before asking.
//!
//! Every answer carries the preview's content policy (PAGE_POLICY, the same one the viewer puts in
//! the page), because a document the frame moves to has no other. `confine_preview_frames` keeps
//! the frame from moving anywhere but here: measured in the VM on 2026-12-07, a page that moved
//! itself to an asset:// or remote address carried no policy at all and read files of any folder.
//! Only 127.0.0.1 is bound, the Host header must name it (DNS rebinding), and `..`, device names
//! and other odd segments are refused.

use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// The base URL for the HTML file at `path`: its folder under the page's token. Each call starts a
/// new list of blocked requests for the page (the viewer asks once per load).
#[tauri::command]
pub async fn html_resource_base(path: String) -> Result<String, String> {
    let (root, parts) = split_root(&path).ok_or_else(|| "HTML 파일의 위치를 알 수 없습니다".to_string())?;
    if !std::path::Path::new(&root).is_dir() {
        return Err("HTML 파일의 드라이브를 찾을 수 없습니다".into());
    }
    let port = server_port()?;
    let token = open_scope(&path, root, parts.clone());
    Ok(base_url(port, &token, &parts))
}

/// What the server and the frame guard refused for the page with `token` since its last load.
#[derive(serde::Serialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Blocked {
    /// Files outside the page's folder, relative to it (`../css/site.css`).
    pub files: Vec<String>,
    /// Addresses the frame tried to move to.
    pub pages: Vec<String>,
    /// More were refused than are listed.
    pub more: bool,
}

#[tauri::command]
pub fn html_blocked_files(token: String) -> Blocked {
    scopes().iter().find(|scope| scope.token == token).map(|scope| scope.blocked.clone()).unwrap_or_default()
}

/// Size in bytes of the HTML file at `path`, so the viewer can ask before reading a large one.
#[tauri::command]
pub async fn html_file_size(path: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ext = std::path::Path::new(&path).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if ext != "html" && ext != "htm" { return Err("HTML 파일이 아닙니다".into()); }
        let info = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        if !info.is_file() { return Err("파일을 선택하세요.".into()); }
        Ok(info.len())
    }).await.map_err(|e| e.to_string())?
}

static PORT: OnceLock<Result<u16, String>> = OnceLock::new();
static SCOPES: Mutex<Vec<Scope>> = Mutex::new(Vec::new());
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
/// Entries kept per kind: a page can ask for the same missing file in a loop.
const BLOCKED_LIMIT: usize = 20;
/// Name prefix of the viewer's preview frame (`tiles-html-preview:<token>`, HtmlViewer.tsx).
pub const PREVIEW_FRAME: &str = "tiles-html-preview";

/// One opened page: where its folder is and what was refused for it.
struct Scope {
    token: String,
    /// The page's path, lower case (Windows paths ignore case).
    page: String,
    root: String,
    parts: Vec<String>,
    blocked: Blocked,
}

/// Lets the server tell the viewer when it refused something (`html-preview-blocked`, the token).
pub fn init(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

fn scopes() -> std::sync::MutexGuard<'static, Vec<Scope>> {
    SCOPES.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The page's token (the same one for the life of the process), with an empty blocked list.
fn open_scope(page: &str, root: String, parts: Vec<String>) -> String {
    let key = page.to_lowercase();
    let mut scopes = scopes();
    if let Some(scope) = scopes.iter_mut().find(|scope| scope.page == key) {
        scope.root = root;
        scope.parts = parts;
        scope.blocked = Blocked::default();
        return scope.token.clone();
    }
    let token = random_token();
    scopes.push(Scope { token: token.clone(), page: key, root, parts, blocked: Blocked::default() });
    token
}

fn scope_of(token: &str) -> Option<(String, Vec<String>)> {
    scopes().iter().find(|scope| scope.token == token).map(|scope| (scope.root.clone(), scope.parts.clone()))
}

/// Adds `entry` to the page's list of refused files (or pages) once, and tells the viewer.
fn record(token: &str, entry: String, page: bool) {
    let added = {
        let mut scopes = scopes();
        let Some(scope) = scopes.iter_mut().find(|scope| scope.token == token) else { return };
        let blocked = &mut scope.blocked;
        let list = if page { &mut blocked.pages } else { &mut blocked.files };
        if list.contains(&entry) {
            false
        } else if list.len() >= BLOCKED_LIMIT {
            !std::mem::replace(&mut blocked.more, true)
        } else {
            list.push(entry);
            true
        }
    };
    if added {
        if let Some(app) = APP.get() {
            use tauri::Emitter;
            let _ = app.emit("html-preview-blocked", token);
        }
    }
}

fn server_port() -> Result<u16, String> {
    PORT.get_or_init(|| {
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| format!("HTML 파일 서버를 시작하지 못했습니다: {error}"))?;
        let port = listener.local_addr().map_err(|error| error.to_string())?.port();
        std::thread::Builder::new()
            .name("html-server".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    let _ = std::thread::Builder::new().name("html-server-conn".into()).spawn(move || serve(stream, port));
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(port)
    })
    .clone()
}

/// 128 bits from two SipHash keys the standard library draws from the OS random source.
fn random_token() -> String {
    use std::hash::{BuildHasher, Hasher};
    let half = || {
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        hasher.finish()
    };
    format!("{:016x}{:016x}", half(), half())
}

/// `C:\a\b\page.html` -> (`C:\`, [`a`, `b`]); `\\server\share\a\page.html` -> (`\\server\share\`, [`a`]).
fn split_root(path: &str) -> Option<(String, Vec<String>)> {
    use std::path::{Component, Path};
    let folder = Path::new(path).parent()?;
    let mut root = String::new();
    let mut parts = Vec::new();
    for component in folder.components() {
        match component {
            Component::Prefix(prefix) => root.push_str(&prefix.as_os_str().to_string_lossy()),
            Component::RootDir => root.push('\\'),
            Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop();
            }
        }
    }
    (root.len() >= 3 && root.ends_with('\\')).then_some((root, parts))
}

/// Characters a folder name cannot keep in a URL path segment (non-ASCII is always encoded).
const SEGMENT: &percent_encoding::AsciiSet = &percent_encoding::CONTROLS
    .add(b' ').add(b'"').add(b'#').add(b'%').add(b'<').add(b'>').add(b'?').add(b'\\').add(b'^').add(b'`').add(b'{').add(b'|').add(b'}').add(b'/').add(b'[').add(b']').add(b';');

fn base_url(port: u16, token: &str, parts: &[String]) -> String {
    let mut url = format!("http://127.0.0.1:{port}/{token}/");
    for part in parts {
        url.push_str(&percent_encoding::utf8_percent_encode(part, SEGMENT).to_string());
        url.push('/');
    }
    url
}

/// The decoded names of a request path, or None for anything that is not a plain name.
fn names(rest: &str) -> Option<Vec<String>> {
    const DEVICES: [&str; 22] = ["con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9"];
    let mut names = Vec::new();
    for raw in rest.split('/') {
        let name = percent_encoding::percent_decode_str(raw).decode_utf8().ok()?;
        let stem = name.split('.').next().unwrap_or("").trim_end().to_lowercase();
        if name.is_empty() || name == "." || name == ".." || name.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c)) || DEVICES.contains(&stem.as_str()) {
            return None;
        }
        names.push(name.into_owned());
    }
    (!names.is_empty()).then_some(names)
}

fn same_name(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// Whether `names` (from the drive root) lies in the folder `parts` or below it, by name.
fn inside(parts: &[String], names: &[String]) -> bool {
    names.len() > parts.len() && parts.iter().zip(names).all(|(a, b)| same_name(a, b))
}

/// `names` as the page would write it from its folder `parts`: `../css/site.css`.
fn relative(parts: &[String], names: &[String]) -> String {
    let common = parts.iter().zip(names).take_while(|(a, b)| same_name(a, b)).count();
    "../".repeat(parts.len() - common) + &names[common..].join("/")
}

fn join(root: &str, names: &[String]) -> PathBuf {
    let mut path = PathBuf::from(root);
    path.extend(names);
    path
}

/// The file `names` points to when it is in the page's folder, by name and on disk: a link or
/// junction inside the folder must not lead out of it. Shares that cannot report a final path are
/// held to the names alone. Err(true) when it is outside but exists, so the viewer can say so.
fn file_in_scope(root: &str, parts: &[String], names: &[String]) -> Result<PathBuf, bool> {
    let path = join(root, names);
    let is_file = |path: &PathBuf| std::fs::metadata(path).map(|m| m.is_file()).unwrap_or(false);
    if !inside(parts, names) {
        return Err(is_file(&path));
    }
    if let (Ok(folder), Ok(file)) = (std::fs::canonicalize(join(root, parts)), std::fs::canonicalize(&path)) {
        if !file.starts_with(&folder) {
            return Err(is_file(&path));
        }
    }
    if is_file(&path) { Ok(path) } else { Err(false) }
}

/// The preview's content policy with `{local}` for this server's origin. HtmlViewer puts the same
/// policy in the page (`htmlPolicy` in htmlDocument.ts; html-viewer.test.cjs keeps the two equal).
const PAGE_POLICY: &str = "default-src 'none'; script-src 'unsafe-inline' {local}; style-src 'unsafe-inline' https: {local}; img-src data: blob: https: {local}; font-src data: https: {local}; media-src data: blob: https: {local}; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri {local}";

fn page_policy(port: u16) -> String {
    PAGE_POLICY.replace("{local}", &format!("http://127.0.0.1:{port}"))
}

/// Where the preview frame of the page with `token` may go: the page itself (srcdoc) and the
/// files of its folder on this server. Anything else would load without the preview's policy.
pub fn preview_may_open(token: &str, uri: &str) -> bool {
    if uri.starts_with("about:") {
        return true;
    }
    match PORT.get() {
        Some(Ok(port)) => !token.is_empty() && uri.starts_with(&format!("http://127.0.0.1:{port}/{token}/")),
        _ => false,
    }
}

/// Keeps every preview frame (named `tiles-html-preview…`) on the pages `preview_may_open` allows,
/// and lists what it refused with the page's blocked files.
#[cfg(windows)]
pub fn confine_preview_frames(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|platform| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Frame2, ICoreWebView2_4};
        use webview2_com::{take_pwstr, FrameCreatedEventHandler, FrameNavigationStartingEventHandler};
        use windows_core::{Interface, PWSTR};
        let register = || -> windows_core::Result<()> {
            let core = platform.controller().CoreWebView2()?.cast::<ICoreWebView2_4>()?;
            let created = FrameCreatedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let frame = args.Frame()?;
                let mut name = PWSTR::null();
                frame.Name(&mut name)?;
                let name = take_pwstr(name);
                let Some(rest) = name.strip_prefix(PREVIEW_FRAME) else { return Ok(()) };
                let token = rest.strip_prefix(':').unwrap_or("").to_string();
                let starting = FrameNavigationStartingEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    let uri = take_pwstr(uri);
                    if !preview_may_open(&token, &uri) {
                        args.SetCancel(true)?;
                        record(&token, uri.chars().take(300).collect(), true);
                    }
                    Ok(())
                }));
                let mut registration = 0i64;
                frame.cast::<ICoreWebView2Frame2>()?.add_NavigationStarting(&starting, &mut registration)
            }));
            let mut registration = 0i64;
            core.add_FrameCreated(&created, &mut registration)
        };
        if let Err(error) = register() {
            crate::diag_log::write("error", "html-preview", &format!("미리보기 틀의 이동 제한을 걸지 못함: {error}"));
        }
    })
}

struct Head {
    status: u16,
    headers: Vec<(&'static str, String)>,
}

fn write_head(mut stream: &TcpStream, head: &Head, length: u64) -> std::io::Result<()> {
    let reason = match head.status {
        200 => "OK",
        206 => "Partial Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        _ => "Error",
    };
    let mut text = format!("HTTP/1.1 {} {reason}\r\nContent-Length: {length}\r\nCache-Control: no-cache\r\nConnection: close\r\n", head.status);
    for (name, value) in &head.headers {
        text.push_str(&format!("{name}: {value}\r\n"));
    }
    text.push_str("\r\n");
    stream.write_all(text.as_bytes())
}

fn fail(stream: &TcpStream, status: u16) {
    let _ = write_head(stream, &Head { status, headers: Vec::new() }, 0);
}

fn serve(stream: TcpStream, port: u16) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    // Read through a borrow, not `try_clone`: on Windows the cloned socket handle is inheritable
    // (measured with rustc 1.94), so any program started while a request is served holds the
    // connection open until it exits, and its exit resets it (os error 10054 in the tests, whenever
    // the `mklink /J` one ran alongside).
    let stream = &stream;
    let mut reader = BufReader::new(stream.take(64 * 1024));
    let mut line = String::new();
    if reader.read_line(&mut line).is_err() {
        return;
    }
    let mut words = line.split_whitespace();
    let (Some(method), Some(target)) = (words.next(), words.next()) else { return fail(stream, 400) };
    let (mut host, mut range) = (None, None);
    loop {
        let mut header = String::new();
        match reader.read_line(&mut header) {
            Ok(0) | Err(_) => return,
            Ok(_) if header.trim().is_empty() => break,
            Ok(_) => {
                if let Some((name, value)) = header.split_once(':') {
                    match name.trim().to_ascii_lowercase().as_str() {
                        "host" => host = Some(value.trim().to_string()),
                        "range" => range = Some(value.trim().to_string()),
                        _ => {}
                    }
                }
            }
        }
    }
    if method != "GET" && method != "HEAD" {
        return fail(stream, 405);
    }
    if host.as_deref() != Some(&format!("127.0.0.1:{port}")) {
        return fail(stream, 403);
    }
    let target = target.split(['?', '#']).next().unwrap_or("");
    let Some((token, rest)) = target.strip_prefix('/').and_then(|t| t.split_once('/')) else { return fail(stream, 404) };
    let Some((root, parts)) = scope_of(token) else { return fail(stream, 404) };
    let Some(names) = names(rest) else { return fail(stream, 404) };
    // Outside the folder looks the same to the page as missing; only the viewer hears about it.
    let path = match file_in_scope(&root, &parts, &names) {
        Ok(path) => path,
        Err(exists) => {
            if exists {
                record(token, relative(&parts, &names), false);
            }
            return fail(stream, 404);
        }
    };
    let Ok(mut file) = std::fs::File::open(&path) else { return fail(stream, 403) };
    let _ = send_file(stream, &mut file, &path, range.as_deref(), method == "HEAD", port);
}

/// The type a page's file is sent as. Scripts, stylesheets and the like go by their extension in any
/// case (Tauri's table knows only lower case, and reads a script starting with `<!--` as HTML); other
/// files by their first bytes, then the extension.
fn content_type(path: &std::path::Path, magic: &[u8]) -> String {
    let extension = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    match extension.as_str() {
        "js" | "mjs" | "cjs" => "text/javascript".into(),
        "css" => "text/css".into(),
        "svg" => "image/svg+xml".into(),
        "htm" | "html" => "text/html".into(),
        "json" => "application/json".into(),
        _ => tauri::utils::mime_type::MimeType::parse(magic, &path.to_string_lossy().to_lowercase()),
    }
}

fn send_file(mut stream: &TcpStream, file: &mut std::fs::File, path: &std::path::Path, range: Option<&str>, head_only: bool, port: u16) -> std::io::Result<()> {
    let len = file.metadata()?.len();
    let mut magic = Vec::with_capacity(len.min(8192) as usize);
    (&mut *file).take(8192).read_to_end(&mut magic)?;
    // nosniff: a file that is not sent as a script or stylesheet is not run or applied as one, so a
    // page cannot use <script src> on any file of the drive to learn whether it exists.
    // The policy goes with every file: an .svg or .html the frame moves to is a document of its own.
    let mut headers = vec![
        ("Content-Type", content_type(path, &magic)),
        ("X-Content-Type-Options", "nosniff".to_string()),
        ("Content-Security-Policy", page_policy(port)),
        ("Accept-Ranges", "bytes".to_string()),
    ];
    let (status, start, count) = match range {
        None => (200, 0, len),
        Some(value) => match http_range::HttpRange::parse(value, len).ok().and_then(|ranges| ranges.first().map(|r| (r.start, r.length))) {
            Some((start, length)) if length > 0 && start < len => {
                headers.push(("Content-Range", format!("bytes {start}-{}/{len}", start + length - 1)));
                (206, start, length)
            }
            _ => {
                return write_head(stream, &Head { status: 416, headers: vec![("Content-Range", format!("bytes */{len}"))] }, 0);
            }
        },
    };
    write_head(stream, &Head { status, headers }, count)?;
    if head_only {
        return Ok(());
    }
    file.seek(SeekFrom::Start(start))?;
    std::io::copy(&mut (&mut *file).take(count), &mut stream)?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_root_and_the_folder_below_it_come_from_the_page_path() {
        assert_eq!(split_root(r"C:\Docs\한글 #폴더\page.html"), Some((r"C:\".to_string(), vec!["Docs".to_string(), "한글 #폴더".to_string()])));
        assert_eq!(split_root(r"D:\page.html"), Some((r"D:\".to_string(), vec![])));
        assert_eq!(split_root(r"\\server\share\site\index.htm"), Some((r"\\server\share\".to_string(), vec!["site".to_string()])));
        assert_eq!(split_root("page.html"), None, "a relative path has no root to serve");
    }

    #[test]
    fn the_base_url_encodes_each_folder_name() {
        let parts = vec!["Docs".to_string(), "한글 #폴더".to_string()];
        assert_eq!(base_url(8080, "t", &parts), "http://127.0.0.1:8080/t/Docs/%ED%95%9C%EA%B8%80%20%23%ED%8F%B4%EB%8D%94/");
        assert_eq!(base_url(8080, "t", &[]), "http://127.0.0.1:8080/t/");
    }

    #[test]
    fn a_page_keeps_its_token_and_other_pages_get_another() {
        let page = open_scope(r"C:\Docs\page.html", r"C:\".into(), vec!["Docs".into()]);
        assert_eq!(page, open_scope(r"c:\docs\PAGE.html", r"c:\".into(), vec!["docs".into()]), "Windows paths ignore case");
        assert_ne!(page, open_scope(r"C:\Docs\other.html", r"C:\".into(), vec!["Docs".into()]), "each page has its own list");
        assert!(page.len() == 32 && page.chars().all(|ch| ch.is_ascii_hexdigit()));
        assert_eq!(scope_of(&page), Some((r"c:\".to_string(), vec!["docs".to_string()])));
    }

    #[test]
    fn only_plain_names_are_accepted() {
        assert_eq!(names("Docs/%ED%95%9C%EA%B8%80%20%23/a.css"), Some(vec!["Docs".to_string(), "한글 #".to_string(), "a.css".to_string()]));
        for bad in ["", "a//b", "../Windows/win.ini", "a/%2e%2e/b", "a%5Cb", "a%2Fb", "C%3A/x", "CON", "nul.txt", "a/LPT1.log", "a%00b", "%FF"] {
            assert_eq!(names(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_page_folder_and_below_are_inside_and_the_rest_is_named_from_it() {
        let parts = vec!["a".to_string(), "b".to_string()];
        let path = |text: &str| text.split('/').map(str::to_string).collect::<Vec<_>>();
        assert!(inside(&parts, &path("a/b/x.css")));
        assert!(inside(&parts, &path("A/B/sub/x.css")), "Windows names ignore case");
        assert!(!inside(&parts, &path("a/b")), "the folder itself is no file of it");
        assert!(!inside(&parts, &path("a/b2/x.css")), "a sibling that starts with the same letters");
        assert!(!inside(&parts, &path("a/x.css")));
        assert!(inside(&[], &path("x.css")), "a page at the drive root has the whole drive");
        assert_eq!(relative(&parts, &path("a/css/x.css")), "../css/x.css");
        assert_eq!(relative(&parts, &path("x.css")), "../../x.css");
        assert_eq!(relative(&parts, &path("A/B/link/x.css")), "link/x.css");
    }

    #[test]
    fn refused_entries_are_listed_once_and_capped() {
        let token = open_scope(r"C:\cap\page.html", r"C:\".into(), vec!["cap".into()]);
        record(&token, "../a.css".into(), false);
        record(&token, "../a.css".into(), false);
        record(&token, "https://example.com/".into(), true);
        assert_eq!(html_blocked_files(token.clone()), Blocked { files: vec!["../a.css".into()], pages: vec!["https://example.com/".into()], more: false });
        for n in 0..30 {
            record(&token, format!("../{n}.png"), false);
        }
        let blocked = html_blocked_files(token.clone());
        assert_eq!((blocked.files.len(), blocked.more), (BLOCKED_LIMIT, true));
        open_scope(r"C:\cap\page.html", r"C:\".into(), vec!["cap".into()]);
        assert_eq!(html_blocked_files(token), Blocked::default(), "a new load starts a new list");
        assert_eq!(html_blocked_files(random_token()), Blocked::default());
    }

    #[test]
    fn the_preview_frame_may_open_only_its_page_and_its_folder_on_this_server() {
        let port = server_port().unwrap();
        let token = random_token();
        let own = format!("http://127.0.0.1:{port}/{token}/");
        for uri in ["about:srcdoc".to_string(), "about:blank".to_string(), format!("{own}docs/next.html"), format!("{own}a.svg")] {
            assert!(preview_may_open(&token, &uri), "{uri}");
        }
        for uri in [
            format!("http://127.0.0.1:{port}/{}/docs/next.html", random_token()),
            format!("http://127.0.0.1:{port}/{token}"),
            format!("http://127.0.0.1:{port}0/{token}/x.html"),
            "http://asset.localhost/C%3A%5Cpage%5Cnav.html".into(),
            "http://thumb.localhost/C%3A%5Ca.png".into(),
            "https://example.com/".into(),
            "http://192.168.0.1/".into(),
            "data:text/html,<p>x</p>".into(),
            "blob:null/0b3f".into(),
            "javascript:alert(1)".into(),
            "file:///C:/page.html".into(),
        ] {
            assert!(!preview_may_open(&token, &uri), "{uri}");
        }
        assert!(!preview_may_open("", &format!("http://127.0.0.1:{port}//x.html")), "a frame without a token gets no server page");
    }

    #[test]
    fn the_policy_names_only_this_server_and_no_plain_http_pictures() {
        let policy = page_policy(8080);
        assert!(!policy.contains("asset"), "{policy}");
        assert!(policy.split("; ").any(|directive| directive == "img-src data: blob: https: http://127.0.0.1:8080"), "{policy}");
        assert!(policy.split("; ").any(|directive| directive == "connect-src 'none'"), "{policy}");
    }

    fn get(port: u16, path: &str, extra: &str) -> (String, Vec<u8>) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(stream, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}\r\n").unwrap();
        let mut all = Vec::new();
        stream.read_to_end(&mut all).unwrap();
        let split = all.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        (String::from_utf8_lossy(&all[..split]).into_owned(), all[split + 4..].to_vec())
    }

    #[test]
    fn the_server_gives_whole_files_and_ranges_without_cors_headers() {
        let dir = std::env::temp_dir().join(format!("html-server-test-{}", random_token()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub").join("a b.css"), "h1{color:red}").unwrap();
        let page = dir.join("sub").join("page.html");
        let base = tauri::async_runtime::block_on(html_resource_base(page.to_string_lossy().into_owned())).unwrap();
        let port = server_port().unwrap();
        let url = base.strip_prefix(&format!("http://127.0.0.1:{port}")).unwrap().to_string();

        let (head, body) = get(port, &format!("{url}a%20b.css?v=2"), "");
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        assert!(head.contains("Content-Type: text/css"), "{head}");
        assert!(head.contains(&format!("Content-Security-Policy: {}\r\n", page_policy(port))), "every file carries the preview policy: {head}");
        assert!(!head.to_ascii_lowercase().contains("access-control"), "no CORS: the page may show it but not read it");
        assert_eq!(body, b"h1{color:red}");

        let (head, body) = get(port, &format!("{url}a%20b.css"), "Range: bytes=3-7\r\n");
        assert!(head.starts_with("HTTP/1.1 206") && head.contains("Content-Range: bytes 3-7/13"), "{head}");
        assert_eq!(body, b"color");

        assert!(head.contains("X-Content-Type-Options: nosniff"), "{head}");
        assert!(get(port, &format!("{url}../sub/a%20b.css"), "").0.starts_with("HTTP/1.1 404"), "a raw .. segment is refused");
        assert!(get(port, &format!("/{}/x", random_token()), "").0.starts_with("HTTP/1.1 404"), "an unknown token serves nothing");
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(stream, "GET {url}a%20b.css HTTP/1.1\r\nHost: attacker.example:{port}\r\n\r\n").unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        assert!(answer.starts_with("HTTP/1.1 403"), "another Host (DNS rebinding) is refused: {answer}");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The browser resolves `../` before it asks, so a reference out of the page's folder arrives as
    /// a plain path under the token: it must get the answer of a missing file, and the viewer a note.
    #[test]
    fn only_the_page_folder_and_below_are_served_and_what_exists_outside_is_listed() {
        let dir = std::env::temp_dir().join(format!("html-server-scope-{}", random_token()));
        for folder in ["sub/deeper", "sub2", "outside"] {
            std::fs::create_dir_all(dir.join(folder)).unwrap();
        }
        for file in ["sub/in.css", "sub/deeper/low.css", "up.css", "sub2/x.css", "outside/secret.js"] {
            std::fs::write(dir.join(file), "x").unwrap();
        }
        let page = dir.join("sub").join("page.html").to_string_lossy().into_owned();
        let base = tauri::async_runtime::block_on(html_resource_base(page.clone())).unwrap();
        let port = server_port().unwrap();
        let url = base.strip_prefix(&format!("http://127.0.0.1:{port}")).unwrap().to_string();
        let token = url.split('/').nth(1).unwrap().to_string();
        let parent = url.strip_suffix("sub/").unwrap().to_string();
        let status = |path: String| get(port, &path, "").0.lines().next().unwrap_or("").to_string();

        assert!(status(format!("{url}in.css")).starts_with("HTTP/1.1 200"));
        assert!(status(format!("{url}deeper/low.css")).starts_with("HTTP/1.1 200"), "folders below the page are its own");
        assert!(status(format!("{parent}SUB/in.css")).starts_with("HTTP/1.1 200"), "the folder named in other case is the same folder");
        for outside in ["up.css", "sub2/x.css", "missing.css", "sub2/missing.css"] {
            assert!(status(format!("{parent}{outside}")).starts_with("HTTP/1.1 404"), "{outside}");
        }
        assert!(status(format!("{url}nothing.css")).starts_with("HTTP/1.1 404"));
        // A junction inside the folder that leads out of it (mklink /J needs no admin rights).
        let link = dir.join("sub").join("out");
        let junction = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(dir.join("outside")).output().map(|o| o.status.success()).unwrap_or(false);
        if junction {
            assert!(status(format!("{url}out/secret.js")).starts_with("HTTP/1.1 404"), "a junction does not lead out of the folder");
        } else {
            eprintln!("mklink /J failed here; the junction case was not checked");
        }
        let mut expected = vec!["../up.css".to_string(), "../sub2/x.css".to_string()];
        if junction {
            expected.push("out/secret.js".into());
        }
        assert_eq!(html_blocked_files(token.clone()).files, expected, "only files that exist outside are listed, not dead links");

        tauri::async_runtime::block_on(html_resource_base(page)).unwrap();
        assert_eq!(html_blocked_files(token), Blocked::default(), "reloading the page starts a new list");
        if junction {
            let _ = std::fs::remove_dir(&link);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A program started while a request is served must not get the connection. It used to inherit the
    /// server's cloned socket, so the answer did not end until that program exited, and then ended in a
    /// reset (os error 10054).
    #[test]
    fn a_program_started_during_a_request_does_not_hold_the_connection() {
        let dir = std::env::temp_dir().join(format!("html-server-inherit-{}", random_token()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.css"), "h1{}").unwrap();
        let base = tauri::async_runtime::block_on(html_resource_base(dir.join("page.html").to_string_lossy().into_owned())).unwrap();
        let port = server_port().unwrap();
        let url = base.strip_prefix(&format!("http://127.0.0.1:{port}")).unwrap().to_string();
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(stream, "GET {url}a.css HTTP/1.1\r\n").unwrap();
        std::thread::sleep(Duration::from_millis(300)); // the server now waits for the headers
        let mut program = std::process::Command::new("cmd").args(["/C", "ping -n 6 127.0.0.1 >nul"]).spawn().unwrap();
        let started = std::time::Instant::now();
        write!(stream, "Host: 127.0.0.1:{port}\r\n\r\n").unwrap();
        let mut all = Vec::new();
        let read = stream.read_to_end(&mut all);
        let waited = started.elapsed();
        let _ = program.kill();
        let _ = program.wait();
        let _ = std::fs::remove_dir_all(dir);
        read.unwrap();
        assert!(all.ends_with(b"h1{}"), "{}", String::from_utf8_lossy(&all));
        assert!(waited < Duration::from_secs(2), "the answer ended only when the program did: {waited:?}");
    }

    /// With nosniff the browser runs a script only when it is sent as JavaScript and applies a stylesheet
    /// only when it is sent as CSS, so the types a page's own files get must stay right, also for
    /// upper-case names and files whose first bytes look like something else.
    #[test]
    fn page_files_get_their_web_types_and_no_sniffing() {
        let dir = std::env::temp_dir().join(format!("html-server-types-{}", random_token()));
        std::fs::create_dir_all(&dir).unwrap();
        let files: [(&str, &[u8], &str); 13] = [
            ("app.js", b"window.a = 1;", "text/javascript"),
            ("module.mjs", b"export const a = 1;", "text/javascript"),
            ("OLD.JS", b"var a = 1;", "text/javascript"),
            ("legacy.js", b"<!-- old browsers\nvar a = 1;", "text/javascript"),
            ("bom.css", b"\xEF\xBB\xBFh1{color:red}", "text/css"),
            ("charset.css", b"@charset \"utf-8\"; h1{color:red}", "text/css"),
            ("OLD.CSS", b"h1{color:red}", "text/css"),
            ("prolog.svg", b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>", "image/svg+xml"),
            ("LOGO.SVG", b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>", "image/svg+xml"),
            // Fonts and pictures are not checked against their type; these keep what the bytes say.
            ("font.woff2", b"wOF2\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00", "application/font-woff"),
            ("photo.webp", b"RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00", "image/webp"),
            ("data.json", b"{\"a\":1}", "application/json"),
            ("page.html", b"<!doctype html><p>x</p>", "text/html"),
        ];
        for (name, bytes, _) in &files {
            std::fs::write(dir.join(name), bytes).unwrap();
        }
        let base = tauri::async_runtime::block_on(html_resource_base(dir.join("index.html").to_string_lossy().into_owned())).unwrap();
        let port = server_port().unwrap();
        let url = base.strip_prefix(&format!("http://127.0.0.1:{port}")).unwrap().to_string();
        let wrong: Vec<String> = files
            .iter()
            .filter_map(|(name, _, mime)| {
                let (head, _) = get(port, &format!("{url}{name}"), "");
                let ok = head.starts_with("HTTP/1.1 200") && head.contains(&format!("Content-Type: {mime}\r\n")) && head.contains("X-Content-Type-Options: nosniff\r\n");
                (!ok).then(|| format!("{name} (want {mime}): {}", head.lines().filter(|line| line.contains("Type")).collect::<Vec<_>>().join(" | ")))
            })
            .collect();
        let _ = std::fs::remove_dir_all(dir);
        assert!(wrong.is_empty(), "{wrong:#?}");
    }
}
