mod asset_protocol;
mod diag_log;
mod document_process;
mod html_server;
mod metafile;
mod tray;
mod update;

/// Viewer drop check: a dropped folder has no viewer, so the pane reports it instead
/// of opening the hex dump. Off the UI thread — metadata on NAS/cloud paths can block.
#[tauri::command]
async fn path_is_dir(path: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || std::path::Path::new(&path).is_dir())
        .await
        .unwrap_or(false)
}

/// Test harnesses start the app with a fresh WebView2 profile every run; with
/// `TILES_EXPLORER_NO_SETUP_WIZARD=1` the first-run setup wizard does not open by itself
/// (settings can still open it).
#[tauri::command]
fn setup_wizard_auto_open_allowed() -> bool {
    setup_wizard_allowed(std::env::var("TILES_EXPLORER_NO_SETUP_WIZARD").ok().as_deref())
}

fn setup_wizard_allowed(value: Option<&str>) -> bool {
    value != Some("1")
}

/// One main window per profile: launching the app again brings back the one already running (it may be
/// hidden in the tray) instead of a second copy writing the same saved tabs. A window with its own WebView2
/// profile (the test harnesses) has its own state, and a debug build would hand over to the installed app.
fn single_instance(main_role: bool, own_profile: bool, debug: bool) -> bool {
    main_role && !own_profile && !debug
}

/// WebView2's browser shortcuts (Ctrl+P / Ctrl+Shift+P print, Ctrl+F find, F5 / Ctrl+R reload,
/// Ctrl+S save page, Alt+←/→ history, F3, F7 caret browsing, F12 …) act on the web page, not on
/// the app. With them off the keys still reach JavaScript, so the app's own shortcuts keep
/// working. Debug builds keep them for DevTools/reload.
#[cfg(windows)]
fn disable_browser_shortcuts(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|platform| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
        use windows_core::Interface;
        let apply = || -> windows_core::Result<()> {
            let settings = platform.controller().CoreWebView2()?.Settings()?;
            settings.cast::<ICoreWebView2Settings3>()?.SetAreBrowserAcceleratorKeysEnabled(cfg!(debug_assertions))?;
            Ok(())
        };
        if let Err(error) = apply() { eprintln!("브라우저 단축키 비활성화 실패: {error}"); }
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args = std::env::args().collect::<Vec<_>>();
    let launch = match document_process::parse_launch(&args) {
        Ok(launch) => launch,
        Err(error) => { eprintln!("{error}"); return; }
    };
    let mut context = tauri::generate_context!();
    // Give each document process its own WebView2 environment as well as OS process.
    let viewer_profile = if launch.is_some() {
        let root = std::env::temp_dir().join("tiles-explorer-document-viewers");
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
        let profile = root.join(format!("viewer-{}-{stamp}", std::process::id()));
        if let Err(error) = std::fs::create_dir_all(&profile) { eprintln!("뷰어 임시 폴더 생성 실패: {error}"); return; }
        context.config_mut().app.windows[0].data_directory = Some(profile.clone());
        Some((root, profile))
    } else { None };

    let main_role = launch.is_none();
    let role = if main_role { "main" } else { "document-viewer" };
    let own_profile = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_some();
    let version = context.package_info().version.to_string();
    // None: an update is being installed; files are being replaced under this process.
    let Some(updates) = update::Service::startup(&context.config().identifier, &version, main_role, own_profile) else { return };
    if updates.installs_at_start() {
        // This start hands over to the install script and ends: no window, and no WebView2 started for it.
        // update::on_setup makes the window when it does not install after all.
        if let Some(window) = context.config_mut().app.windows.get_mut(0) { window.create = false; }
    }
    let mut builder = tauri::Builder::default();
    // The single-instance plugin has to be the first one registered.
    if single_instance(main_role, own_profile, cfg!(debug_assertions)) {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)));
    }
    builder
        .manage(launch)
        .manage(updates)
        .manage(tray::QuitRequest::default())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) { media_core::thumbnail_cache::shutdown(); }
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // asset:// (convertFileSrc) — Tauri 기본 처리기 대신 같은 응답을 백그라운드 스레드에서 만든다.
        // 기본 처리기는 창 스레드에서 파일 전체를 읽어 큰 문서를 열면 앱 전체가 멈췄다.
        .register_asynchronous_uri_scheme_protocol("asset", asset_protocol::handle)
        // thumb:// — 이미지 미리보기 전용 비동기 프로토콜. asset 프로토콜은 UI
        // 스레드에서 동기로 파일을 읽어 클라우드 드라이브(G:\ 등) 콜드 파일
        // hydration 동안 앱 전체가 멈춘다(media_core::handle_thumb_request 참고).
        .register_asynchronous_uri_scheme_protocol("thumb", |_ctx, request, responder| {
            media_core::handle_thumb_request(request, responder)
        })
        // media:// — 동영상용 Range 지원 비동기 프로토콜. asset:// 은 Range 요청마다
        // UI 스레드에서 동기 파일 I/O 를 해서, 방향키 탐색 때마다 창이 멈췄다.
        .register_asynchronous_uri_scheme_protocol("media", |_ctx, request, responder| {
            media_core::handle_media_request(request, responder)
        })
        .manage(cm::new_pty_state())
        .invoke_handler(tauri::generate_handler![
            setup_wizard_auto_open_allowed,
            tray::hide_to_tray,
            document_process::viewer_launch_context,
            html_server::html_resource_base,
            html_server::html_file_size,
            html_server::html_blocked_files,
            diag_log::diag_log,
            document_process::document_file_size,
            document_process::open_document_process,
            metafile::metafile_to_png,
            // file-explorer-lib commands
            fe::commands::get_drives,
            fe::commands::get_drive_capacity,
            fe::commands::get_special_folders,
            fe::commands::get_quick_access_folders,
            fe::commands::get_portable_devices,
            fe::commands::open_portable_device,
            fe::commands::device_signature,
            fe::commands::list_directory,
            fe::commands::list_subdirectories,
            fe::commands::prewarm_network_path,
            fe::commands::get_parent_path,
            fe::commands::dir_signature,
            fe::commands::copy_items,
            fe::commands::move_items,
            fe::commands::find_paste_conflicts,
            fe::commands::cancel_paste,
            fe::commands::measure_folder,
            fe::commands::cancel_folder_size,
            fe::commands::delete_items,
            fe::commands::recycle_items,
            fe::commands::rename_item,
            fe::commands::create_folder,
            fe::commands::open_item,
            fe::commands::create_file,
            fe::commands::open_terminal,
            fe::commands::compress_to_zip,
            fe::commands::extract_zip,
            fe::commands::show_shell_context_menu,
            fe::commands::show_shell_background_menu,
            fe::commands::shell_paste_to,
            fe::commands::shell_right_drop,
            fe::commands::prewarm_shell,
            fe::commands::run_shell,
            fe::commands::connect_network_share,
            fe::commands::set_clipboard_files,
            fe::commands::get_clipboard_files,
            media_core::cache_commands::thumb_cache_stats,
            media_core::cache_commands::clear_thumb_cache,
            media_core::thumbnail_cache::media_cache_stats,
            media_core::thumbnail_cache::settings::set_media_cache_settings,
            media_core::thumbnail_cache::clear_media_thumbnail_cache,
            media_core::thumbnail_cache::batch::check_thumbnail_batch,
            media_core::thumbnail_cache::batch::generate_thumbnail_batch,
            media_core::thumbnail_cache::batch::thumbnail_batch_status,
            media_core::thumbnail_cache::batch::cancel_thumbnail_batch,
            // cmd-lib commands
            cm::commands::pty_create,
            cm::commands::pty_write,
            cm::commands::pty_resize,
            cm::commands::pty_kill,
            cm::commands::check_elevation,
            cm::commands::open_admin_terminal,
            cm::commands::check_cli_installed,
            // photo-lib commands
            ph::commands::list_images,
            ph::commands::list_images_from_file,
            ph::commands::list_images_recursive,
            // video-lib commands
            vd::commands::list_videos,
            vd::commands::probe_ogg_video,
            vd::commands::open_with_default_app,
            // markdown-lib commands
            ar::commands::list_archive,
            md::commands::read_file,
            md::commands::write_file,
            md::commands::read_text_file,
            // tiles-explorer commands
            path_is_dir,
            update::update_status,
            update::update_check,
            update::update_install_now,
            update::update_set_auto_check,
            update::update_dismiss,
            update::update_open_page,
        ])
        .setup(move |app| {
            use tauri::Manager;
            match app.path().app_local_data_dir() {
                Ok(dir) => diag_log::init(&dir.join("logs"), role, &app.package_info().version.to_string()),
                Err(error) => eprintln!("진단 로그 위치를 알 수 없음: {error}"),
            }
            // A start that installs an update ends here, before the tray icon and the rest appear.
            if update::on_setup(app.handle()) { return Ok(()); }
            let policy = app.path().app_config_dir().map_err(|e| e.to_string())
                .and_then(|path| media_core::thumbnail_cache::settings::initialize(&path));
            match policy {
                Ok(()) => media_core::prune_thumb_cache(90),
                Err(error) => eprintln!("캐시 설정 불러오기 실패; 기동 시 자동 정리 생략: {error}"),
            }
            html_server::init(app.handle().clone());
            // Older versions re-encoded unplayable videos into %TEMP%\tiles-explorer-transcode; nothing uses it now.
            if main_role { std::thread::spawn(vd::commands::remove_legacy_transcode_cache); }
            // Document viewer windows close normally; only the main window can go to the tray.
            if main_role {
                if let Err(error) = tray::install(app.handle()) { eprintln!("트레이 아이콘 만들기 실패 — 닫기는 그대로 종료합니다: {error}"); }
            }
            if let Some(window) = app.get_webview_window("main") {
                fe::external_drop::install(&window)?;
                #[cfg(windows)]
                html_server::confine_preview_frames(&window)?;
                #[cfg(windows)]
                disable_browser_shortcuts(&window)?;
                #[cfg(windows)]
                diag_log::watch_webview(&window)?;
            }
            Ok(())
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            // Whatever the app ends by (window close, the tray's 종료, an installer's quit), the tabs'
            // shells and the console programs they started end with it instead of staying behind.
            if matches!(event, tauri::RunEvent::Exit) { cm::shutdown_terminals(app); }
            if matches!(event, tauri::RunEvent::Ready) { update::exit_if_installing(app); }
        });
    if let Some((root, profile)) = viewer_profile {
        // Only remove the generated directory after resolving its location inside our temp root.
        if let (Ok(root), Ok(profile)) = (root.canonicalize(), profile.canonicalize()) {
            if profile.parent() == Some(root.as_path()) {
                let _ = std::fs::remove_dir_all(profile); // WebView2 may still hold cache files.
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn setup_wizard_env_turns_off_only_with_1() {
        assert!(super::setup_wizard_allowed(None));
        assert!(!super::setup_wizard_allowed(Some("1")));
        assert!(super::setup_wizard_allowed(Some("0")));
    }

    #[test]
    fn only_the_installed_main_window_is_single_instance() {
        assert!(super::single_instance(true, false, false));
        assert!(!super::single_instance(false, false, false), "document viewers run beside the main window");
        assert!(!super::single_instance(true, true, false), "a test profile has its own saved state");
        assert!(!super::single_instance(true, false, true), "a dev build must not hand over to the installed app");
    }
}
