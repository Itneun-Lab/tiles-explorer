//! Windows metafile pictures (EMF, WMF) as PNG.
//!
//! Word and PowerPoint keep pasted objects, Visio drawings and many charts as metafiles. The web view
//! cannot draw them, so the document viewers showed an empty frame. GDI can: the picture is played
//! into a bitmap at the size the viewer asks for and handed back as PNG.

use tauri::ipc::{InvokeBody, Request, Response};

/// Largest side and area of the bitmap, whatever the viewer asks for.
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 24_000_000;

/// The picture's bytes come as the raw request body; `x-width` / `x-height` give the bitmap size in
/// pixels (0 or missing: the picture's own size at 96 dpi).
#[tauri::command(async)]
pub fn metafile_to_png(request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("그림 데이터가 없습니다.".into());
    };
    let header = |name: &str| request.headers().get(name).and_then(|value| value.to_str().ok()).and_then(|text| text.parse::<u32>().ok()).unwrap_or(0);
    render(bytes, header("x-width"), header("x-height")).map(Response::new)
}

#[derive(Debug, PartialEq, Eq)]
pub enum Kind {
    Emf,
    /// WMF with the 22-byte "placeable" header that carries its size.
    PlaceableWmf,
    Wmf,
}

/// Which metafile format the bytes are, by their signature.
pub fn kind(bytes: &[u8]) -> Option<Kind> {
    if bytes.len() >= 44 && bytes[..4] == [1, 0, 0, 0] && &bytes[40..44] == b" EMF" {
        return Some(Kind::Emf);
    }
    if bytes.len() >= 22 && bytes[..4] == [0xD7, 0xCD, 0xC6, 0x9A] {
        return Some(Kind::PlaceableWmf);
    }
    // Plain WMF: type 1 or 2, header size 9 words, version 0x0100 or 0x0300.
    if bytes.len() >= 18 && (bytes[0] == 1 || bytes[0] == 2) && bytes[1] == 0 && bytes[2] == 9 && bytes[3] == 0 && bytes[4] == 0 && (bytes[5] == 1 || bytes[5] == 3) {
        return Some(Kind::Wmf);
    }
    None
}

/// Bitmap size for a picture `natural` pixels large when the viewer asked for `wanted` (0 = no wish):
/// the wish if there is one, kept in proportion when only one side is given, within the limits.
pub fn target_size(natural: (u32, u32), wanted: (u32, u32)) -> (u32, u32) {
    let (nw, nh) = (natural.0.max(1) as f64, natural.1.max(1) as f64);
    let (mut w, mut h) = match wanted {
        (0, 0) => (nw, nh),
        (w, 0) => (w as f64, w as f64 * nh / nw),
        (0, h) => (h as f64 * nw / nh, h as f64),
        (w, h) => (w as f64, h as f64),
    };
    let shrink = (MAX_SIDE as f64 / w).min(MAX_SIDE as f64 / h).min((MAX_PIXELS as f64 / (w * h)).sqrt()).min(1.0);
    w *= shrink;
    h *= shrink;
    ((w.round() as u32).max(1), (h.round() as u32).max(1))
}

fn encode_png(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|error| error.to_string())?;
        writer.write_image_data(rgba).map_err(|error| error.to_string())?;
    }
    Ok(out)
}

#[cfg(windows)]
pub fn render(bytes: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    use std::ffi::c_void;
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::System::DataExchange::{SetWinMetaFileBits, METAFILEPICT};

    let kind = kind(bytes).ok_or("EMF/WMF 그림이 아닙니다.")?;
    unsafe {
        let metafile = match kind {
            Kind::Emf => SetEnhMetaFileBits(bytes),
            Kind::PlaceableWmf => {
                // Bounding box in units of 1/inch (bytes 6..14 and 14..16): tell GDI the picture's size.
                let word = |at: usize| i16::from_le_bytes([bytes[at], bytes[at + 1]]) as i32;
                let inch = (u16::from_le_bytes([bytes[14], bytes[15]]) as i32).max(1);
                let picture = METAFILEPICT {
                    mm: 8, // MM_ANISOTROPIC
                    xExt: (word(10) - word(6)).abs() * 2540 / inch,
                    yExt: (word(12) - word(8)).abs() * 2540 / inch,
                    hMF: HMETAFILE::default(),
                };
                SetWinMetaFileBits(&bytes[22..], HDC::default(), Some(&picture))
            }
            Kind::Wmf => SetWinMetaFileBits(bytes, HDC::default(), None),
        };
        if metafile.is_invalid() {
            return Err("그림을 읽지 못했습니다.".into());
        }
        let mut header = ENHMETAHEADER::default();
        GetEnhMetaFileHeader(metafile, std::mem::size_of::<ENHMETAHEADER>() as u32, Some(&mut header));
        // rclFrame is in 0.01 mm.
        let pixels = |hundredths: i32| ((hundredths.abs() as f64) / 2540.0 * 96.0).round().max(1.0) as u32;
        let natural = (pixels(header.rclFrame.right - header.rclFrame.left), pixels(header.rclFrame.bottom - header.rclFrame.top));
        let (w, h) = target_size(natural, (width, height));

        let dc = CreateCompatibleDC(None);
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: -(h as i32), // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, None, 0);
        let result = match bitmap {
            Ok(bitmap) if !bits.is_null() => {
                let previous = SelectObject(dc, bitmap);
                let area = RECT { left: 0, top: 0, right: w as i32, bottom: h as i32 };
                FillRect(dc, &area, HBRUSH(GetStockObject(WHITE_BRUSH).0));
                SetStretchBltMode(dc, HALFTONE);
                let played = PlayEnhMetaFile(dc, metafile, &area).as_bool();
                let _ = GdiFlush();
                let data = std::slice::from_raw_parts(bits as *const u8, (w as usize) * (h as usize) * 4);
                // BGRX -> RGBA, opaque: GDI leaves the fourth byte undefined.
                let mut rgba = Vec::with_capacity(data.len());
                for pixel in data.chunks_exact(4) {
                    rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
                }
                SelectObject(dc, previous);
                let _ = DeleteObject(bitmap);
                if !played {
                    Err("그림을 그리지 못했습니다.".to_string())
                } else if rgba.chunks_exact(4).all(|pixel| pixel[0] == 255 && pixel[1] == 255 && pixel[2] == 255) {
                    // Nothing GDI could draw (a picture made only of GDI+ records): keep the viewer's frame.
                    Err("그릴 수 있는 내용이 없는 그림입니다.".to_string())
                } else {
                    encode_png(&rgba, w, h)
                }
            }
            _ => Err("그림을 그릴 메모리를 마련하지 못했습니다.".to_string()),
        };
        let _ = DeleteDC(dc);
        let _ = DeleteEnhMetaFile(metafile);
        result
    }
}

#[cfg(not(windows))]
pub fn render(_bytes: &[u8], _width: u32, _height: u32) -> Result<Vec<u8>, String> {
    Err("Windows에서만 지원합니다.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signatures_tell_the_formats_apart() {
        let mut emf = vec![0u8; 88];
        emf[0] = 1;
        emf[40..44].copy_from_slice(b" EMF");
        assert_eq!(kind(&emf), Some(Kind::Emf));
        let mut placeable = vec![0u8; 40];
        placeable[..4].copy_from_slice(&[0xD7, 0xCD, 0xC6, 0x9A]);
        assert_eq!(kind(&placeable), Some(Kind::PlaceableWmf));
        let mut wmf = vec![0u8; 18];
        wmf[..6].copy_from_slice(&[1, 0, 9, 0, 0, 3]);
        assert_eq!(kind(&wmf), Some(Kind::Wmf));
        assert_eq!(kind(b"\x89PNG\r\n\x1a\n0000000000000000000000000000000000000000"), None);
        assert_eq!(kind(&[]), None);
    }

    #[test]
    fn bitmap_size_follows_the_request_within_limits() {
        assert_eq!(target_size((400, 200), (0, 0)), (400, 200));
        assert_eq!(target_size((400, 200), (800, 0)), (800, 400));
        assert_eq!(target_size((400, 200), (0, 100)), (200, 100));
        assert_eq!(target_size((400, 200), (300, 300)), (300, 300));
        // A wall-sized request is scaled down in proportion.
        let (w, h) = target_size((400, 200), (40000, 20000));
        assert!(w <= MAX_SIDE && (w as u64) * (h as u64) <= MAX_PIXELS && (w as f64 / h as f64 - 2.0).abs() < 0.01);
        assert_eq!(target_size((0, 0), (0, 0)), (1, 1));
    }

    /// Record a small picture with GDI itself, then play it back: the lines must be there.
    #[cfg(windows)]
    #[test]
    fn an_emf_drawn_with_gdi_comes_back_as_a_png_with_its_drawing() {
        use windows::Win32::Foundation::RECT;
        use windows::Win32::Graphics::Gdi::*;
        let bytes = unsafe {
            // 40 x 20 mm frame, in 0.01 mm.
            let frame = RECT { left: 0, top: 0, right: 4000, bottom: 2000 };
            let dc = CreateEnhMetaFileW(None, windows::core::PCWSTR::null(), Some(&frame), windows::core::PCWSTR::null());
            let _ = Rectangle(dc.clone(), 5, 5, 120, 60);
            let _ = Ellipse(dc.clone(), 20, 10, 100, 50);
            let metafile = CloseEnhMetaFile(dc);
            let size = GetEnhMetaFileBits(metafile, None);
            let mut bytes = vec![0u8; size as usize];
            GetEnhMetaFileBits(metafile, Some(&mut bytes));
            let _ = DeleteEnhMetaFile(metafile);
            bytes
        };
        assert_eq!(kind(&bytes), Some(Kind::Emf));
        let png = render(&bytes, 0, 0).expect("the picture is drawn");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        let decoder = png::Decoder::new(std::io::Cursor::new(&png));
        let mut reader = decoder.read_info().unwrap();
        let mut pixels = vec![0u8; reader.output_buffer_size()];
        let info = reader.next_frame(&mut pixels).unwrap();
        // 40 x 20 mm at 96 dpi.
        assert_eq!((info.width, info.height), (151, 76));
        let dark = pixels.chunks_exact(4).filter(|pixel| pixel[0] < 128).count();
        assert!(dark > 100, "outline pixels: {dark}");
        // Asked for twice the size, the bitmap is twice the size.
        let large = render(&bytes, 302, 0).unwrap();
        let reader = png::Decoder::new(std::io::Cursor::new(&large)).read_info().unwrap();
        assert_eq!((reader.info().width, reader.info().height), (302, 152));
        assert!(render(b"not a metafile at all, just some text that is long enough", 0, 0).is_err());
    }

    /// `METAFILE_IN=<emf or wmf> METAFILE_OUT=<png> cargo test convert_a_file -- --ignored`
    #[test]
    #[ignore]
    fn convert_a_file() {
        let input = std::env::var("METAFILE_IN").expect("METAFILE_IN");
        let output = std::env::var("METAFILE_OUT").expect("METAFILE_OUT");
        let width = std::env::var("METAFILE_WIDTH").ok().and_then(|text| text.parse().ok()).unwrap_or(0);
        let png = render(&std::fs::read(input).unwrap(), width, 0).unwrap();
        std::fs::write(output, png).unwrap();
    }
}
