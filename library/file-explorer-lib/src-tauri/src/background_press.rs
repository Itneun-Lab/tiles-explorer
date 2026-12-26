//! Explorer-like stacking for a press in a background window.
//!
//! Windows raises a window as soon as a mouse button goes down in it, so dragging a file out of a
//! partly covered Tiles window used to hide the window the user meant to drop on. Explorer instead
//! raises its window on button-up, and not at all when the press turns into a drag. This module
//! mirrors that: a click activation from inside the web view keeps the window's place in the
//! z-order (`SWP_NOZORDER`), the window is raised when the buttons are released or a move/size loop
//! starts, and a file drag that started from such a press leaves the window where it was and gives
//! activation back to the window that was active before, unless the drop landed on Tiles itself.
//! Everything runs on the window's UI thread (subclass procedure, timer, `drag_files`).

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU8, Ordering};
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON};
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetCursorPos, GetForegroundWindow, GetWindow, GetWindowLongPtrW, GetWindowRect, IsIconic, IsWindow,
        IsWindowVisible, KillTimer, SetForegroundWindow, SetTimer, SetWindowPos, WindowFromPoint, GA_ROOT, GWL_EXSTYLE,
        GW_HWNDPREV, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WINDOWPOS, WM_ENTERSIZEMOVE,
        WM_NCDESTROY, WM_TIMER, WM_WINDOWPOSCHANGING, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    };

    const SUBCLASS_ID: usize = 0x7469_6c65; // "tile"
    const TIMER_ID: usize = 0x7469_6c66;
    const IDLE: u8 = 0;
    /// A background press kept the window in place; raise it when the buttons are released.
    const PENDING: u8 = 1;
    /// That press became a file drag; leave the stacking alone until the drag ends.
    const DRAGGING: u8 = 2;

    static STATE: AtomicU8 = AtomicU8::new(IDLE);
    static WINDOW: AtomicIsize = AtomicIsize::new(0);
    /// The window that was active (or on top of Tiles) when the press happened.
    static PREVIOUS: AtomicIsize = AtomicIsize::new(0);
    /// Our own raise must not be taken for another click activation while the button is still down.
    static RAISING: AtomicBool = AtomicBool::new(false);

    fn hwnd(raw: isize) -> HWND { HWND(raw as *mut _) }

    pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
        let raw = window.hwnd()?.0 as isize;
        window.run_on_main_thread(move || unsafe {
            if SetWindowSubclass(hwnd(raw), Some(subclass), SUBCLASS_ID, 0).as_bool() {
                WINDOW.store(raw, Ordering::Release);
            } else {
                eprintln!("배경 창 누르기 처리를 걸지 못했습니다.");
            }
        })
    }

    fn buttons_down() -> bool {
        unsafe { [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON].iter().any(|key| GetAsyncKeyState(key.0 as i32) < 0) }
    }

    /// A button is down over the web view (a child window), not over the frame or another window.
    unsafe fn pressing_inside(window: HWND) -> bool {
        if !buttons_down() || IsIconic(window).as_bool() { return false; }
        let mut point = POINT::default();
        if GetCursorPos(&mut point).is_err() { return false; }
        let under = WindowFromPoint(point);
        !under.0.is_null() && under != window && GetAncestor(under, GA_ROOT) == window
    }

    /// An ordinary top-level window of another app that could take activation back.
    unsafe fn usable(window: HWND, own: HWND) -> bool {
        if window.0.is_null() || window == own || !IsWindow(window).as_bool() || !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() { return false; }
        if GetAncestor(window, GA_ROOT) == own { return false; }
        if GetWindowLongPtrW(window, GWL_EXSTYLE) as u32 & (WS_EX_TOPMOST.0 | WS_EX_TOOLWINDOW.0) != 0 { return false; }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(window, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut _, 4);
        cloaked == 0
    }

    /// The window the user was working in: when the press arrives the system has already made Tiles
    /// the foreground window, so take the highest ordinary window above Tiles that overlaps it.
    unsafe fn window_in_front(own: HWND) -> isize {
        let foreground = GetForegroundWindow();
        if usable(foreground, own) { return foreground.0 as isize; }
        let mut mine = RECT::default();
        if GetWindowRect(own, &mut mine).is_err() { return 0; }
        let mut found = 0;
        let mut above = GetWindow(own, GW_HWNDPREV).unwrap_or_default();
        while !above.0.is_null() {
            let mut rect = RECT::default();
            if usable(above, own) && GetWindowRect(above, &mut rect).is_ok()
                && rect.left < mine.right && mine.left < rect.right && rect.top < mine.bottom && mine.top < rect.bottom {
                found = above.0 as isize;
            }
            above = GetWindow(above, GW_HWNDPREV).unwrap_or_default();
        }
        found
    }

    unsafe fn raise(window: HWND) {
        RAISING.store(true, Ordering::Release);
        let _ = SetWindowPos(window, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        RAISING.store(false, Ordering::Release);
    }

    unsafe fn finish_pending(window: HWND) {
        if STATE.compare_exchange(PENDING, IDLE, Ordering::AcqRel, Ordering::Acquire).is_ok() {
            let _ = KillTimer(window, TIMER_ID);
            if GetForegroundWindow() == window { raise(window); }
        }
    }

    unsafe extern "system" fn subclass(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
        match message {
            WM_WINDOWPOSCHANGING if lparam.0 != 0 && !RAISING.load(Ordering::Acquire) => {
                let pos = &mut *(lparam.0 as *mut WINDOWPOS);
                // The activation reorders relative to a window handle, not HWND_TOP; any reorder counts.
                if pos.flags.0 & SWP_NOZORDER.0 == 0 {
                    let state = STATE.load(Ordering::Acquire);
                    if state == IDLE && pressing_inside(window) {
                        PREVIOUS.store(window_in_front(window), Ordering::Release);
                        STATE.store(PENDING, Ordering::Release);
                        SetTimer(window, TIMER_ID, 15, None);
                        pos.flags |= SWP_NOZORDER;
                    } else if state != IDLE && buttons_down() {
                        pos.flags |= SWP_NOZORDER;
                    }
                }
            }
            WM_TIMER if wparam.0 == TIMER_ID => {
                if !buttons_down() { finish_pending(window); }
                return LRESULT(0);
            }
            WM_ENTERSIZEMOVE => finish_pending(window),
            WM_NCDESTROY => {
                let _ = KillTimer(window, TIMER_ID);
                let _ = RemoveWindowSubclass(window, Some(subclass), SUBCLASS_ID);
                WINDOW.store(0, Ordering::Release);
                STATE.store(IDLE, Ordering::Release);
            }
            _ => {}
        }
        DefSubclassProc(window, message, wparam, lparam)
    }

    /// Called on the UI thread right before a Shell drag. Returns whether the drag started from a
    /// background press, which `end_drag` needs.
    pub(crate) fn begin_drag() -> bool {
        let window = hwnd(WINDOW.load(Ordering::Acquire));
        if window.0.is_null() { return false; }
        let started = STATE.compare_exchange(PENDING, DRAGGING, Ordering::AcqRel, Ordering::Acquire).is_ok();
        if started { unsafe { let _ = KillTimer(window, TIMER_ID); } }
        started
    }

    pub(crate) fn end_drag(started: bool) {
        if !started { return; }
        STATE.store(IDLE, Ordering::Release);
        let window = hwnd(WINDOW.load(Ordering::Acquire));
        if window.0.is_null() { return; }
        unsafe {
            // Like Explorer: the window the files were dropped on (or the one in front before the
            // press, after Esc) ends up active; a drop on Tiles itself raises Tiles.
            let mut point = POINT::default();
            let under = if GetCursorPos(&mut point).is_ok() { GetAncestor(WindowFromPoint(point), GA_ROOT) } else { HWND::default() };
            let previous = hwnd(PREVIOUS.swap(0, Ordering::AcqRel));
            let back = if usable(under, window) { under } else { previous };
            if under == window || !usable(back, window) {
                raise(window);
            } else if GetForegroundWindow() == window {
                let _: BOOL = SetForegroundWindow(back);
            }
        }
    }
}

#[cfg(windows)]
pub use imp::install;
#[cfg(windows)]
pub(crate) use imp::{begin_drag, end_drag};

#[cfg(not(windows))]
pub fn install(_window: &tauri::WebviewWindow) -> tauri::Result<()> { Ok(()) }
