//! The main window's tray icon. With "닫기를 누르면 트레이로 보내기" on, ✕ / Alt+F4 hide the window here
//! instead of closing it, so running terminals and AI CLIs keep going. A click on the icon (or 열기, or
//! launching the app again) brings the window back; 종료 closes it for real through the window's own
//! close path, so the running-terminal confirmation and the state save still happen.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

const TRAY_ID: &str = "main";
const MAIN: &str = "main";

/// Set by the tray's 종료 until the close it starts reads it.
#[derive(Default)]
pub struct QuitRequest(AtomicBool);

impl QuitRequest {
    fn request(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    /// Read and clear: a quit cancelled in the terminal confirmation does not make the next ✕ quit too.
    fn take(&self) -> bool {
        self.0.swap(false, Ordering::SeqCst)
    }
}

/// Whether this close hides the window: only when the user wants it, the tray's 종료 did not start it,
/// and there is a tray icon to come back from (without one a hidden window could never be reached).
fn hides(enabled: bool, quitting: bool, has_tray: bool) -> bool {
    enabled && !quitting && has_tray
}

pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "열기", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &separator, &quit])?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Tiles Explorer")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "quit" => quit_main(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Bring the main window back from the tray (or the taskbar) and give it the keyboard.
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn quit_main<R: Runtime>(app: &AppHandle<R>) {
    app.state::<QuitRequest>().request();
    // Shown first: the running-terminal confirmation must be visible, and cancelling it leaves the window open.
    show_main(app);
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.close();
    }
}

/// Called by the main window's close handler first. True when the window was hidden into the tray (the
/// caller then keeps it); false means close as before. Always clears a pending tray 종료.
#[tauri::command]
pub fn hide_to_tray(app: AppHandle, window: WebviewWindow, enabled: bool, quit: tauri::State<'_, QuitRequest>) -> bool {
    let quitting = quit.take();
    if window.label() != MAIN || !hides(enabled, quitting, app.tray_by_id(TRAY_ID).is_some()) {
        return false;
    }
    window.hide().is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tray_quit_is_read_once() {
        let quit = QuitRequest::default();
        assert!(!quit.take());
        quit.request();
        assert!(quit.take());
        assert!(!quit.take(), "a cancelled quit must not make the next close quit too");
    }

    #[test]
    fn the_window_hides_only_when_wanted_not_quitting_and_reachable() {
        assert!(hides(true, false, true));
        assert!(!hides(false, false, true), "setting off: ✕ closes as before");
        assert!(!hides(true, true, true), "the tray's 종료 closes for real");
        assert!(!hides(true, false, false), "no tray icon: a hidden window could never come back");
    }
}
