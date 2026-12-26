//! HTTPS GET through WinHTTP: the system's proxy settings (including PAC) and TLS, no extra crates.
//! Redirects are followed (release downloads go from github.com to its file host), never https → http.

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use windows::core::PCWSTR;
    use windows::Win32::Networking::WinHttp::*;

    fn wide(text: &str) -> Vec<u16> { text.encode_utf16().chain(std::iter::once(0)).collect() }

    struct Handle(*mut c_void);
    impl Drop for Handle {
        fn drop(&mut self) { if !self.0.is_null() { unsafe { let _ = WinHttpCloseHandle(self.0); } } }
    }
    fn handle(raw: *mut c_void, what: &str) -> Result<Handle, String> {
        if raw.is_null() { Err(format!("{what}: {}", std::io::Error::last_os_error())) } else { Ok(Handle(raw)) }
    }

    struct Url { secure: bool, host: String, port: u16, path: String }

    fn crack(url: &str) -> Result<Url, String> {
        let w: Vec<u16> = url.encode_utf16().collect();
        let mut parts = URL_COMPONENTS {
            dwStructSize: std::mem::size_of::<URL_COMPONENTS>() as u32,
            dwSchemeLength: u32::MAX,
            dwHostNameLength: u32::MAX,
            dwUrlPathLength: u32::MAX,
            dwExtraInfoLength: u32::MAX,
            ..Default::default()
        };
        unsafe { WinHttpCrackUrl(&w, 0, &mut parts) }.map_err(|e| format!("주소를 읽지 못했습니다: {e}"))?;
        let slice = |p: windows::core::PWSTR, len: u32| -> String {
            if p.is_null() || len == 0 { String::new() } else { String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p.0, len as usize) }) }
        };
        let path = slice(parts.lpszUrlPath, parts.dwUrlPathLength) + &slice(parts.lpszExtraInfo, parts.dwExtraInfoLength);
        Ok(Url {
            secure: parts.nScheme == WINHTTP_INTERNET_SCHEME_HTTPS,
            host: slice(parts.lpszHostName, parts.dwHostNameLength),
            port: parts.nPort,
            path: if path.is_empty() { "/".into() } else { path },
        })
    }

    pub fn get(url: &str, user_agent: &str, accept: &str, limit: u64, sink: &mut dyn FnMut(&[u8], Option<u64>) -> Result<(), String>) -> Result<u32, String> {
        let u = crack(url)?;
        unsafe {
            let agent = wide(user_agent);
            let session = handle(WinHttpOpen(PCWSTR(agent.as_ptr()), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, PCWSTR::null(), PCWSTR::null(), 0), "연결 준비 실패")?;
            // Name lookup, connect, send: 30 s each. Receive: 60 s without a byte ends the download.
            let _ = WinHttpSetTimeouts(session.0, 30_000, 30_000, 30_000, 60_000);
            let host = wide(&u.host);
            let connect = handle(WinHttpConnect(session.0, PCWSTR(host.as_ptr()), u.port, 0), "서버에 연결하지 못했습니다")?;
            let verb = wide("GET");
            let path = wide(&u.path);
            let flags = if u.secure { WINHTTP_FLAG_SECURE } else { WINHTTP_OPEN_REQUEST_FLAGS(0) };
            let request = handle(WinHttpOpenRequest(connect.0, PCWSTR(verb.as_ptr()), PCWSTR(path.as_ptr()), PCWSTR::null(), PCWSTR::null(), std::ptr::null(), flags), "요청을 만들지 못했습니다")?;
            let headers: Vec<u16> = format!("Accept: {accept}\r\n").encode_utf16().collect();
            WinHttpSendRequest(request.0, Some(&headers), None, 0, 0, 0).map_err(|e| format!("요청을 보내지 못했습니다: {e}"))?;
            WinHttpReceiveResponse(request.0, std::ptr::null_mut()).map_err(|e| format!("응답이 없습니다: {e}"))?;

            let mut status = 0u32;
            let mut size = std::mem::size_of::<u32>() as u32;
            WinHttpQueryHeaders(request.0, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, PCWSTR::null(), Some(&mut status as *mut u32 as *mut c_void), &mut size, std::ptr::null_mut())
                .map_err(|e| format!("응답 상태를 읽지 못했습니다: {e}"))?;
            if !(200..300).contains(&status) { return Ok(status); }

            let mut length = 0u64;
            let mut text = [0u16; 32];
            let mut size = std::mem::size_of_val(&text) as u32;
            let total = if WinHttpQueryHeaders(request.0, WINHTTP_QUERY_CONTENT_LENGTH, PCWSTR::null(), Some(text.as_mut_ptr() as *mut c_void), &mut size, std::ptr::null_mut()).is_ok() {
                length = String::from_utf16_lossy(&text[..(size as usize / 2)]).trim().parse().unwrap_or(0);
                (length > 0).then_some(length)
            } else { None };
            if length > limit { return Err(format!("파일이 너무 큽니다({length} 바이트).")); }

            let mut buffer = vec![0u8; 64 * 1024];
            let mut received = 0u64;
            loop {
                let mut read = 0u32;
                WinHttpReadData(request.0, buffer.as_mut_ptr() as *mut c_void, buffer.len() as u32, &mut read)
                    .map_err(|e| format!("받는 중에 끊겼습니다: {e}"))?;
                if read == 0 { break; }
                received += read as u64;
                if received > limit { return Err("파일이 너무 큽니다.".into()); }
                sink(&buffer[..read as usize], total)?;
            }
            if let Some(total) = total { if received != total { return Err(format!("받은 크기가 다릅니다({received}/{total}).")); } }
            Ok(status)
        }
    }
}

#[cfg(windows)]
pub use imp::get;

#[cfg(not(windows))]
pub fn get(_url: &str, _user_agent: &str, _accept: &str, _limit: u64, _sink: &mut dyn FnMut(&[u8], Option<u64>) -> Result<(), String>) -> Result<u32, String> {
    Err("Windows에서만 지원합니다.".into())
}

/// A small text answer (release JSON, `.sha256`). `Ok(Err(status))`: the server answered with a non-2xx status.
pub fn get_text(url: &str, user_agent: &str, accept: &str) -> Result<Result<String, u32>, String> {
    let mut body = Vec::new();
    let status = get(url, user_agent, accept, 4 * 1024 * 1024, &mut |chunk, _| { body.extend_from_slice(chunk); Ok(()) })?;
    if !(200..300).contains(&status) { return Ok(Err(status)); }
    String::from_utf8(body).map(Ok).map_err(|_| "응답이 UTF-8이 아닙니다.".into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// Answers each connection with the next canned response, then stops.
    fn serve(responses: Vec<Vec<u8>>) -> u16 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for response in responses {
                let Ok((mut stream, _)) = listener.accept() else { return };
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(&response);
            }
        });
        port
    }

    fn response(status: &str, headers: &str, body: &[u8]) -> Vec<u8> {
        let mut out = format!("HTTP/1.1 {status}\r\n{headers}Connection: close\r\n\r\n").into_bytes();
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn text_status_and_redirects() {
        let port = serve(vec![
            response("302 Found", "Location: /file\r\nContent-Length: 0\r\n", b""),
            response("200 OK", "Content-Length: 5\r\n", b"hello"),
            response("404 Not Found", "Content-Length: 0\r\n", b""),
        ]);
        let url = format!("http://127.0.0.1:{port}/start");
        assert_eq!(get_text(&url, "tiles-explorer/test", "*/*").unwrap(), Ok("hello".into()));
        assert_eq!(get_text(&url, "tiles-explorer/test", "*/*").unwrap(), Err(404));
    }

    #[test]
    fn a_short_or_oversized_body_is_an_error() {
        let port = serve(vec![
            response("200 OK", "Content-Length: 10\r\n", b"short"),
            response("200 OK", "Content-Length: 100\r\n", &[b'x'; 100]),
        ]);
        let url = format!("http://127.0.0.1:{port}/f");
        let mut sink = |_: &[u8], _: Option<u64>| Ok(());
        assert!(get(&url, "t", "*/*", 1024, &mut sink).is_err(), "connection closed before Content-Length");
        assert!(get(&url, "t", "*/*", 50, &mut sink).is_err(), "over the limit");
    }

    #[test]
    fn chunks_arrive_with_the_total() {
        let body = vec![7u8; 200_000];
        let port = serve(vec![response("200 OK", &format!("Content-Length: {}\r\n", body.len()), &body)]);
        let mut got = Vec::new();
        let mut totals = Vec::new();
        let status = get(&format!("http://127.0.0.1:{port}/big"), "t", "*/*", 1 << 20, &mut |chunk, total| {
            got.extend_from_slice(chunk);
            totals.push(total);
            Ok(())
        }).unwrap();
        assert_eq!(status, 200);
        assert_eq!(got, body);
        assert!(totals.iter().all(|t| *t == Some(200_000)));
    }
}
