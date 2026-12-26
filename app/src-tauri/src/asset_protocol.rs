//! `asset://` (what `convertFileSrc` returns) served off the window thread.
//!
//! Tauri's built-in handler is synchronous: WebView2 calls it on the window (UI) thread and it
//! reads the whole file there before answering, so opening a large PDF, Office document, model
//! or archive froze the entire app (measured: 400 MB -> window thread stalled 1.6 s, IPC 3.7 s).
//! Tauri registers its own handler only when the app has not registered `asset`, so this one
//! replaces it. The response logic below is Tauri 2.11.2's `protocol/asset.rs` (MIT/Apache-2.0)
//! unchanged — same scope check, `..` rejection, MIME sniffing, Range/206 handling and CORS
//! origin — only the file work runs on a blocking worker thread. wry still copies the finished
//! body into a memory stream on the window thread; that copy is much cheaper than the read.

use std::borrow::Cow;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};

use http_range::HttpRange;
use tauri::http::{header::*, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime, UriSchemeContext, UriSchemeResponder};

pub fn handle<R: Runtime>(ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = ctx.app_handle().clone();
    let origin = window_origin(&app, ctx.webview_label());
    tauri::async_runtime::spawn_blocking(move || {
        let scope = app.asset_protocol_scope();
        let response = get_response(request, &scope, &origin).unwrap_or_else(|error| {
            Response::builder()
                .status(StatusCode::INTERNAL_SERVER_ERROR)
                .header(CONTENT_TYPE, "text/plain")
                .header("Access-Control-Allow-Origin", &origin)
                .body(error.to_string().into_bytes().into())
                .unwrap()
        });
        responder.respond(response);
    });
}

/// The page origin Tauri would use for this webview (`manager/webview.rs`): on Windows a custom
/// scheme is served as `http://<scheme>.localhost`; a data URL has the opaque origin `null`.
fn window_origin<R: Runtime>(app: &AppHandle<R>, label: &str) -> String {
    let Some(url) = app.get_webview_window(label).and_then(|webview| webview.url().ok()) else { return "null".into() };
    match url.scheme() {
        "data" => "null".into(),
        "http" | "https" => url.origin().ascii_serialization(),
        scheme => format!("http://{scheme}.localhost"),
    }
}

type Body = Cow<'static, [u8]>;

fn get_response(
    request: Request<Vec<u8>>,
    scope: &tauri::scope::fs::Scope,
    window_origin: &str,
) -> Result<Response<Body>, Box<dyn std::error::Error>> {
    // skip leading `/`
    let path = percent_encoding::percent_decode(&request.uri().path().as_bytes()[1..])
        .decode_utf8_lossy()
        .to_string();

    let mut resp = Response::builder().header("Access-Control-Allow-Origin", window_origin);

    if tauri::path::SafePathBuf::new(path.clone().into()).is_err() {
        return resp.status(403).body(Vec::new().into()).map_err(Into::into);
    }
    if !scope.is_allowed(&path) {
        return resp.status(403).body(Vec::new().into()).map_err(Into::into);
    }

    let mut file = match File::open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return resp.status(404).body(Vec::new().into()).map_err(Into::into);
        }
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            return resp.status(403).body(Vec::new().into()).map_err(Into::into);
        }
        Err(e) => return Err(e.into()),
    };

    let len = file.metadata()?.len();
    let (mime_type, read_bytes) = {
        let nbytes = len.min(8192);
        let mut magic_buf = Vec::with_capacity(nbytes as usize);
        (&mut file).take(nbytes).read_to_end(&mut magic_buf)?;
        file.rewind()?;
        (
            tauri::utils::mime_type::MimeType::parse(&magic_buf, &path),
            // the whole file was read already when it is this small
            if len < 8192 { Some(magic_buf) } else { None },
        )
    };

    resp = resp.header(CONTENT_TYPE, &mime_type);

    let response = if let Some(range_header) = request.headers().get("range").and_then(|r| r.to_str().map(|r| r.to_string()).ok()) {
        resp = resp.header(ACCEPT_RANGES, "bytes");
        resp = resp.header(ACCESS_CONTROL_EXPOSE_HEADERS, "content-range");

        let not_satisfiable = || {
            Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(CONTENT_RANGE, format!("bytes */{len}"))
                .body(Vec::new().into())
                .map_err(Into::into)
        };

        let ranges = if let Ok(ranges) = HttpRange::parse(&range_header, len) {
            ranges.iter().map(|r| (r.start, r.start + r.length - 1)).collect::<Vec<_>>()
        } else {
            return not_satisfiable();
        };

        /// The maximum bytes sent for one range.
        const MAX_LEN: u64 = 1000 * 1024;

        if ranges.len() == 1 {
            let &(start, mut end) = ranges.first().unwrap();
            if start >= len || end >= len || end < start {
                return not_satisfiable();
            }
            end = start + (end - start).min(len - start).min(MAX_LEN - 1);
            let nbytes = end + 1 - start;
            let buf = {
                let mut buf = Vec::with_capacity(nbytes as usize);
                file.seek(SeekFrom::Start(start))?;
                file.take(nbytes).read_to_end(&mut buf)?;
                buf
            };
            resp = resp.header(CONTENT_RANGE, format!("bytes {start}-{end}/{len}"));
            resp = resp.header(CONTENT_LENGTH, end + 1 - start);
            resp = resp.status(StatusCode::PARTIAL_CONTENT);
            resp.body(buf.into())
        } else {
            let ranges = ranges
                .iter()
                .filter_map(|&(start, mut end)| {
                    if start >= len || end >= len || end < start {
                        None
                    } else {
                        end = start + (end - start).min(len - start).min(MAX_LEN - 1);
                        Some((start, end))
                    }
                })
                .collect::<Vec<_>>();

            let boundary = random_boundary();
            let boundary_sep = format!("\r\n--{boundary}\r\n");
            let boundary_closer = format!("\r\n--{boundary}\r\n");

            resp = resp.header(CONTENT_TYPE, format!("multipart/byteranges; boundary={boundary}"));

            let buf = {
                let mut buf = Vec::new();
                for (start, end) in ranges {
                    buf.write_all(boundary_sep.as_bytes())?;
                    buf.write_all(format!("{CONTENT_TYPE}: {mime_type}\r\n").as_bytes())?;
                    buf.write_all(format!("{CONTENT_RANGE}: bytes {start}-{end}/{len}\r\n").as_bytes())?;
                    buf.write_all("\r\n".as_bytes())?;
                    let nbytes = end + 1 - start;
                    let mut local_buf = Vec::with_capacity(nbytes as usize);
                    file.seek(SeekFrom::Start(start))?;
                    (&mut file).take(nbytes).read_to_end(&mut local_buf)?;
                    buf.extend_from_slice(&local_buf);
                }
                buf.write_all(boundary_closer.as_bytes())?;
                buf
            };
            resp.body(buf.into())
        }
    } else if request.method() == tauri::http::Method::HEAD {
        resp = resp.header(CONTENT_LENGTH, len);
        resp.body(Vec::new().into())
    } else {
        let buf = if let Some(b) = read_bytes {
            b
        } else {
            let mut local_buf = Vec::with_capacity(len as usize);
            file.read_to_end(&mut local_buf)?;
            local_buf
        };
        resp = resp.header(CONTENT_LENGTH, len);
        resp.body(buf.into())
    };

    response.map_err(Into::into)
}

/// Multipart boundary; only has to be unlikely to occur inside the file bytes.
fn random_boundary() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{:x}{:x}{:x}", nanos, std::process::id(), COUNTER.fetch_add(1, Ordering::Relaxed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boundary_changes_between_calls() {
        assert_ne!(random_boundary(), random_boundary());
    }
}
