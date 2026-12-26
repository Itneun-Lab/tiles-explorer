//! Thumbnails from the Windows shell: the same picture Explorer shows for a file.
//!
//! Videos, and photos the `image` crate cannot decode (HEIC, AVIF, ...), get their thumbnail from
//! `IShellItemImageFactory::GetImage`. It works when Windows has a thumbnail handler for the type (the codec
//! packs of the Microsoft Store add handlers). Without one it fails, and the caller shows the file icon.
//!
//! `GetImage` cannot be cancelled and some handlers are slow or never return, so every call runs on its own
//! thread. The caller polls for cancellation, shutdown and the time limit; a thread that overruns is left
//! behind and counted, and new requests are refused while too many are left behind.
use super::STOPPING;
use image::{DynamicImage, RgbImage};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    time::{Duration, Instant},
};
use windows::{
    core::{Interface, PCWSTR},
    Win32::{
        Foundation::SIZE,
        Graphics::Gdi::{
            DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO,
            BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
        },
        System::Com::{CoInitializeEx, CoUninitialize, IBindCtx, COINIT_APARTMENTTHREADED},
        UI::Shell::{
            IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_THUMBNAILONLY,
        },
    },
};

/// How long one thumbnail may take, the same limit the old FFmpeg call had.
const TIMEOUT: Duration = Duration::from_secs(15);
/// Threads inside `GetImage`: the one being waited for plus the handlers that overran earlier.
const MAX_WORKERS: usize = 4;
/// A thumbnail bitmap larger than this is not trusted (the shell returns what was asked for).
const MAX_SIDE: i32 = 4096;
static WORKERS: AtomicUsize = AtomicUsize::new(0);

struct Worker(&'static AtomicUsize);
impl Drop for Worker {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// A 32-bit top-down BGRA picture copied out of the shell's bitmap.
#[cfg_attr(test, derive(Debug))]
struct Bgra {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

/// JPEG of the shell thumbnail of `path`, at most `size` pixels on each side.
/// `Err` when Windows has no thumbnail for the file, the handler timed out, or the work was cancelled.
pub(super) fn thumbnail(path: &Path, size: u32, cancel: &AtomicBool) -> Result<Vec<u8>, String> {
    let size = size.clamp(16, 2048);
    let name: Vec<u16> = parsing_name(&path.to_string_lossy())
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let bitmap = supervise(move || capture(&name, size), cancel, TIMEOUT, &WORKERS)?;
    encode(bitmap, size)
}

/// Runs `work` on its own thread and waits for it, polling for cancellation, shutdown and `timeout`.
/// A thread that overruns is left running (a COM call cannot be stopped) and stays counted in `workers`
/// until it returns; while `MAX_WORKERS` are counted no new work is started.
fn supervise<F>(work: F, cancel: &AtomicBool, timeout: Duration, workers: &'static AtomicUsize) -> Result<Bgra, String>
where
    F: FnOnce() -> Result<Bgra, String> + Send + 'static,
{
    if workers.fetch_add(1, Ordering::SeqCst) >= MAX_WORKERS {
        workers.fetch_sub(1, Ordering::SeqCst);
        return Err("Windows 미리보기 처리기가 응답하지 않아 잠시 건너뜁니다.".into());
    }
    let (sender, receiver) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("shell-thumbnail".into())
        .spawn(move || {
            let _worker = Worker(workers);
            let _ = sender.send(work());
        });
    if spawned.is_err() {
        workers.fetch_sub(1, Ordering::SeqCst);
        return Err("Windows 미리보기 작업을 시작하지 못했습니다.".into());
    }
    let started = Instant::now();
    loop {
        if STOPPING.load(Ordering::SeqCst) || cancel.load(Ordering::Relaxed) {
            return Err("취소됨".into());
        }
        if started.elapsed() > timeout {
            return Err("썸네일 생성 시간 초과".into());
        }
        match receiver.recv_timeout(Duration::from_millis(30)) {
            Ok(result) => return result,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                return Err("Windows 미리보기 처리기가 비정상 종료했습니다.".into())
            }
        }
    }
}

/// The shell parses ordinary paths. `canonicalize` and the batch scan hand over `\\?\C:\...` and `\\?\UNC\...`,
/// and the thumb:// URL may carry `/`; both are written the way Explorer would write them.
fn parsing_name(path: &str) -> String {
    let path = path.replace('/', "\\");
    let plain = if let Some(unc) = path.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{unc}")
    } else if let Some(rest) = path
        .strip_prefix("\\\\?\\")
        .filter(|rest| rest.as_bytes().get(1) == Some(&b':'))
    {
        rest.to_string()
    } else {
        return path;
    };
    // A path of 260 characters or more only works in the prefixed form.
    if plain.encode_utf16().count() >= 260 {
        path
    } else {
        plain
    }
}

/// Owns the shell's bitmap until it has been copied.
struct OwnedBitmap(HBITMAP);
impl Drop for OwnedBitmap {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteObject(HGDIOBJ(self.0 .0));
        }
    }
}
/// Pairs `CoInitializeEx` with `CoUninitialize` once every COM object of the thread is gone.
struct Com;
impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

/// Runs on the worker thread: its own single-threaded COM apartment, the call, the copy of the pixels.
fn capture(name: &[u16], size: u32) -> Result<Bgra, String> {
    let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    if init.is_err() {
        return Err(format!("COM을 시작하지 못했습니다: {init:?}"));
    }
    // Declared first, so it is dropped last: after every interface and bitmap below.
    let _com = Com;
    unsafe { copy_pixels(name, size) }
}

unsafe fn copy_pixels(name: &[u16], size: u32) -> Result<Bgra, String> {
    let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(name.as_ptr()), None::<&IBindCtx>)
        .map_err(|e| format!("Windows가 파일을 찾지 못했습니다: {e}"))?;
    let factory: IShellItemImageFactory = item
        .cast()
        .map_err(|e| format!("Windows 미리보기를 지원하지 않는 항목입니다: {e}"))?;
    // THUMBNAILONLY: without a thumbnail handler the shell would answer with the file-type icon.
    let bitmap = factory
        .GetImage(
            SIZE {
                cx: size as i32,
                cy: size as i32,
            },
            SIIGBF_THUMBNAILONLY,
        )
        .map_err(|e| format!("Windows가 이 형식의 미리보기를 만들지 못했습니다: {e}"))?;
    let bitmap = OwnedBitmap(bitmap);

    let mut info = BITMAP::default();
    if GetObjectW(
        HGDIOBJ(bitmap.0 .0),
        std::mem::size_of::<BITMAP>() as i32,
        Some(&mut info as *mut BITMAP as *mut _),
    ) == 0
    {
        return Err("미리보기 그림의 크기를 읽지 못했습니다.".into());
    }
    let (width, height) = (info.bmWidth, info.bmHeight.abs());
    if !(1..=MAX_SIDE).contains(&width) || !(1..=MAX_SIDE).contains(&height) {
        return Err("미리보기 그림 크기가 올바르지 않습니다.".into());
    }
    let mut header = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            // Negative: rows from the top down.
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    let screen = GetDC(None);
    if screen.is_invalid() {
        return Err("화면 장치를 열지 못했습니다.".into());
    }
    let rows = GetDIBits(
        screen,
        bitmap.0,
        0,
        height as u32,
        Some(pixels.as_mut_ptr().cast()),
        &mut header,
        DIB_RGB_COLORS,
    );
    ReleaseDC(None, screen);
    if rows != height {
        return Err("미리보기 그림을 읽지 못했습니다.".into());
    }
    Ok(Bgra {
        width: width as u32,
        height: height as u32,
        pixels,
    })
}

/// BGRA to RGB. The shell's bitmaps carry premultiplied alpha; a JPEG has none, so transparent areas become
/// white. A bitmap whose alpha bytes are all zero is a 24-bit picture stored in 32 bits: it is opaque.
fn to_rgb(bitmap: &Bgra) -> RgbImage {
    let has_alpha = bitmap.pixels.chunks_exact(4).any(|pixel| pixel[3] != 0);
    let mut rgb = Vec::with_capacity(bitmap.pixels.len() / 4 * 3);
    for pixel in bitmap.pixels.chunks_exact(4) {
        let (blue, green, red) = (pixel[0], pixel[1], pixel[2]);
        let behind = if has_alpha { 255 - pixel[3] } else { 0 };
        rgb.extend([
            red.saturating_add(behind),
            green.saturating_add(behind),
            blue.saturating_add(behind),
        ]);
    }
    RgbImage::from_raw(bitmap.width, bitmap.height, rgb).expect("three bytes per pixel")
}

/// The cache stores JPEGs no wider than `size`. The shell fits its picture into the square it was asked for,
/// but handlers differ, so a larger one is reduced the way the `image` path reduces photos.
fn encode(bitmap: Bgra, size: u32) -> Result<Vec<u8>, String> {
    let image = DynamicImage::ImageRgb8(to_rgb(&bitmap));
    let image = if image.width() > size || image.height() > size {
        image.thumbnail(size, size)
    } else {
        image
    };
    let mut out = std::io::Cursor::new(Vec::new());
    image
        .to_rgb8()
        .write_to(&mut out, image::ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bgra(width: u32, height: u32, pixels: &[[u8; 4]]) -> Bgra {
        Bgra {
            width,
            height,
            pixels: pixels.iter().flatten().copied().collect(),
        }
    }

    fn picture() -> Bgra {
        bgra(1, 1, &[[1, 2, 3, 255]])
    }

    #[test]
    fn a_handler_that_never_returns_times_out_and_stays_counted_until_it_does() {
        static WORKERS: AtomicUsize = AtomicUsize::new(0);
        let (release, wait) = mpsc::channel::<()>();
        let started = Instant::now();
        let error = supervise(
            move || {
                let _ = wait.recv();
                Ok(picture())
            },
            &AtomicBool::new(false),
            Duration::from_millis(150),
            &WORKERS,
        )
        .unwrap_err();
        assert!(error.contains("시간 초과"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(3), "the caller is not held by the handler");
        assert_eq!(WORKERS.load(Ordering::SeqCst), 1, "the abandoned thread is still counted");
        release.send(()).unwrap();
        for _ in 0..100 {
            if WORKERS.load(Ordering::SeqCst) == 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(WORKERS.load(Ordering::SeqCst), 0, "counted out once the handler returned");
    }

    #[test]
    fn no_new_work_starts_while_too_many_handlers_are_stuck() {
        static WORKERS: AtomicUsize = AtomicUsize::new(MAX_WORKERS);
        let error = supervise(|| Ok(picture()), &AtomicBool::new(false), TIMEOUT, &WORKERS).unwrap_err();
        assert!(error.contains("응답하지 않아"), "{error}");
        assert_eq!(WORKERS.load(Ordering::SeqCst), MAX_WORKERS, "a refused request leaves the count alone");
        WORKERS.store(MAX_WORKERS - 1, Ordering::SeqCst);
        assert!(supervise(|| Ok(picture()), &AtomicBool::new(false), TIMEOUT, &WORKERS).is_ok());
    }

    #[test]
    fn cancellation_ends_the_wait_and_a_panicking_handler_is_an_error() {
        static WORKERS: AtomicUsize = AtomicUsize::new(0);
        let (release, wait) = mpsc::channel::<()>();
        let cancel = AtomicBool::new(true);
        let error = supervise(
            move || {
                let _ = wait.recv();
                Ok(picture())
            },
            &cancel,
            TIMEOUT,
            &WORKERS,
        )
        .unwrap_err();
        assert!(error.contains("취소"), "{error}");
        release.send(()).unwrap();
        let error = supervise(|| -> Result<Bgra, String> { panic!("handler crashed") }, &AtomicBool::new(false), TIMEOUT, &WORKERS).unwrap_err();
        assert!(error.contains("비정상"), "{error}");
        for _ in 0..100 {
            if WORKERS.load(Ordering::SeqCst) == 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(WORKERS.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn pixels_keep_their_colour_order_and_position() {
        // Memory order is blue, green, red, alpha; the corners all differ.
        let picture = bgra(
            2,
            2,
            &[
                [0, 0, 255, 255],   // top left: red
                [0, 255, 0, 255],   // top right: green
                [255, 0, 0, 255],   // bottom left: blue
                [0, 255, 255, 255], // bottom right: yellow
            ],
        );
        let rgb = to_rgb(&picture);
        assert_eq!(rgb.get_pixel(0, 0).0, [255, 0, 0]);
        assert_eq!(rgb.get_pixel(1, 0).0, [0, 255, 0]);
        assert_eq!(rgb.get_pixel(0, 1).0, [0, 0, 255]);
        assert_eq!(rgb.get_pixel(1, 1).0, [255, 255, 0]);
    }

    #[test]
    fn a_bitmap_without_alpha_values_is_opaque_not_invisible() {
        let picture = bgra(2, 1, &[[10, 20, 30, 0], [40, 50, 60, 0]]);
        let rgb = to_rgb(&picture);
        assert_eq!(rgb.get_pixel(0, 0).0, [30, 20, 10]);
        assert_eq!(rgb.get_pixel(1, 0).0, [60, 50, 40]);
    }

    #[test]
    fn premultiplied_transparency_is_flattened_onto_white() {
        let picture = bgra(
            3,
            1,
            &[
                [0, 0, 0, 0],         // fully transparent
                [0, 0, 128, 128],     // half-covering red (premultiplied)
                [10, 20, 30, 255],    // opaque
            ],
        );
        let rgb = to_rgb(&picture);
        assert_eq!(rgb.get_pixel(0, 0).0, [255, 255, 255]);
        assert_eq!(rgb.get_pixel(1, 0).0, [255, 127, 127]);
        assert_eq!(rgb.get_pixel(2, 0).0, [30, 20, 10]);
    }

    #[test]
    fn oversized_shell_pictures_are_reduced_and_small_ones_are_not_enlarged() {
        let big = Bgra {
            width: 800,
            height: 400,
            pixels: [20, 40, 60, 255].repeat(800 * 400),
        };
        let decoded = image::load_from_memory(&encode(big, 512).unwrap()).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (512, 256));
        let small = Bgra {
            width: 64,
            height: 48,
            pixels: [20, 40, 60, 255].repeat(64 * 48),
        };
        let decoded = image::load_from_memory(&encode(small, 512).unwrap()).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (64, 48));
    }

    #[test]
    fn extended_and_slashed_paths_are_written_the_way_explorer_writes_them() {
        assert_eq!(parsing_name(r"\\?\C:\한글 & 폴더\a.mp4"), r"C:\한글 & 폴더\a.mp4");
        assert_eq!(parsing_name(r"\\?\UNC\server\share\a.mp4"), r"\\server\share\a.mp4");
        assert_eq!(parsing_name("C:/media/a.mp4"), r"C:\media\a.mp4");
        assert_eq!(parsing_name(r"D:\plain\a.mp4"), r"D:\plain\a.mp4");
        // Not a drive path: left as it is.
        assert_eq!(parsing_name(r"\\?\Volume{1234}\a.mp4"), r"\\?\Volume{1234}\a.mp4");
        // Too long for the plain form.
        let long = format!(r"\\?\C:\{}\a.mp4", "x".repeat(300));
        assert_eq!(parsing_name(&long), long);
    }
}
