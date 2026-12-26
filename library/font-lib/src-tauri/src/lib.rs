use std::collections::BTreeSet;

#[cfg(windows)]
fn enumerate_fonts() -> Vec<String> {
    use std::sync::Mutex;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::Graphics::Gdi::{
        EnumFontFamiliesExW, GetDC, ReleaseDC, DEFAULT_CHARSET, LOGFONTW,
        DEVICE_FONTTYPE, RASTER_FONTTYPE, TRUETYPE_FONTTYPE,
        ENUMLOGFONTEXW, TEXTMETRICW,
    };

    static FONTS: Mutex<Option<BTreeSet<String>>> = Mutex::new(None);

    {
        let mut g = FONTS.lock().unwrap();
        *g = Some(BTreeSet::new());
    }

    unsafe extern "system" fn cb(
        lf: *const LOGFONTW,
        _tm: *const TEXTMETRICW,
        _ftype: u32,
        _lparam: LPARAM,
    ) -> i32 {
        unsafe {
            let lf_ref = &*lf;
            // Extract face name (null-terminated wide string)
            let mut len = 0usize;
            while len < lf_ref.lfFaceName.len() && lf_ref.lfFaceName[len] != 0 {
                len += 1;
            }
            if len == 0 { return 1; }
            let name = String::from_utf16_lossy(&lf_ref.lfFaceName[..len]);
            // Skip vertical fonts (start with '@')
            if name.starts_with('@') { return 1; }
            let mut g = FONTS.lock().unwrap();
            if let Some(set) = g.as_mut() {
                set.insert(name);
            }
        }
        1
    }

    unsafe {
        let hdc = GetDC(None);
        let mut lf = LOGFONTW::default();
        lf.lfCharSet = DEFAULT_CHARSET;
        EnumFontFamiliesExW(hdc, &lf, Some(cb), LPARAM(0), 0);
        ReleaseDC(None, hdc);
    }

    let _ = (DEVICE_FONTTYPE, RASTER_FONTTYPE, TRUETYPE_FONTTYPE, ENUMLOGFONTEXW::default());

    let g = FONTS.lock().unwrap();
    g.as_ref().map(|s| s.iter().cloned().collect()).unwrap_or_default()
}

#[cfg(not(windows))]
fn enumerate_fonts() -> Vec<String> {
    vec!["Arial".into(), "Times New Roman".into(), "Courier New".into()]
}

/// Wraps the synchronous GDI font enumeration in `spawn_blocking` so the
/// Tauri async worker thread is not stalled while Windows walks every
/// installed font family.  All GDI handles (HDC, the EnumFontFamiliesExW
/// callback) are created and released entirely inside `enumerate_fonts`,
/// which runs on the blocking thread pool.  Only the owned `Vec<String>`
/// crosses the await boundary — no non-`Send` GDI state escapes the
/// closure.
#[tauri::command]
async fn list_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(enumerate_fonts)
        .await
        .unwrap_or_default()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![list_fonts])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
