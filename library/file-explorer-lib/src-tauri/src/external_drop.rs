#[cfg(windows)]
pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    #[cfg(debug_assertions)]
    use tauri::Manager;
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2};
    use windows_core_061::{Interface, PCWSTR, PWSTR};
    let hwnd = window.hwnd()?.0 as isize;
    crate::background_press::install(window)?;
    let drag_window = window.clone();
    // setup can run before the initial navigation leaves about:blank.
    let mut origins = vec!["http://tauri.localhost".to_string(), "https://tauri.localhost".to_string()];
    let current = window.url()?.origin().ascii_serialization();
    if current != "null" { origins.push(current); }
    #[cfg(debug_assertions)]
    if let Some(dev) = &window.app_handle().config().build.dev_url { origins.push(dev.origin().ascii_serialization()); }
    window.with_webview(move |platform| unsafe {
        let register = || -> windows_core_061::Result<()> {
            let core = platform.controller().CoreWebView2()?;
            let script: Vec<u16> = "window.__tilesNativeFileDrag = true;".encode_utf16().chain(Some(0)).collect();
            core.AddScriptToExecuteOnDocumentCreated(PCWSTR(script.as_ptr()), None::<&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2AddScriptToExecuteOnDocumentCreatedCompletedHandler>)?;
            core.ExecuteScript(PCWSTR(script.as_ptr()), None::<&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2ExecuteScriptCompletedHandler>)?;
            let dragging = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let handler = WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
                let (Some(sender), Some(args)) = (sender, args) else { return Ok(()); };
                let mut raw = PWSTR::null();
                args.Source(&mut raw)?;
                let source = take_pwstr(raw);
                if !tauri::Url::parse(&source).map(|url| origins.contains(&url.origin().ascii_serialization())).unwrap_or(false) { return Ok(()); }
                args.TryGetWebMessageAsString(&mut raw)?;
                let message = take_pwstr(raw);
                let Ok(request) = serde_json::from_str::<serde_json::Value>(&message) else { return Ok(()); };
                let Some(id) = request.get("id").and_then(|v| v.as_str()) else { return Ok(()); };
                if request.get("type").and_then(|v| v.as_str()) == Some("tiles-file-drag") {
                    let paths = serde_json::from_value::<Vec<String>>(request.get("paths").cloned().unwrap_or_default());
                    if paths.is_err() || dragging.swap(true, std::sync::atomic::Ordering::AcqRel) {
                        let response = serde_json::json!({"type":"tiles-file-drag", "id":id, "error":"파일 드래그 요청이 잘못되었거나 다른 드래그가 진행 중입니다."});
                        let response: Vec<u16> = response.to_string().encode_utf16().chain(Some(0)).collect();
                        sender.PostWebMessageAsJson(PCWSTR(response.as_ptr()))?;
                        return Ok(());
                    }
                    let paths = paths.unwrap();
                    let id = id.to_owned();
                    let owner = drag_window.clone();
                    let target = owner.clone();
                    let active = dragging.clone();
                    // WebView2 event handlers cannot run nested modal loops.
                    // Queue from a worker: run_on_main_thread executes inline
                    // when called directly on the UI thread.
                    std::thread::spawn(move || {
                        let reset = active.clone();
                        if let Err(error) = owner.run_on_main_thread(move || {
                            let result = drag_files(hwnd, &paths);
                            active.store(false, std::sync::atomic::Ordering::Release);
                            let response = match result {
                                Ok(effect) => serde_json::json!({"type":"tiles-file-drag", "id":id, "effect":effect}),
                                Err(error) => serde_json::json!({"type":"tiles-file-drag", "id":id, "error":error}),
                            };
                            let response: Vec<u16> = response.to_string().encode_utf16().chain(Some(0)).collect();
                            let _ = target.with_webview(move |platform| {
                                if let Ok(core) = platform.controller().CoreWebView2() {
                                    let _ = core.PostWebMessageAsJson(PCWSTR(response.as_ptr()));
                                }
                            });
                        }) {
                            reset.store(false, std::sync::atomic::Ordering::Release);
                            eprintln!("Native file drag scheduling: {error}");
                        }
                    });
                    return Ok(());
                }
                if request.get("type").and_then(|v| v.as_str()) != Some("tiles-external-files") { return Ok(()); }
                let paths = (|| -> windows_core_061::Result<Vec<String>> {
                    let extra = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?.AdditionalObjects()?;
                    let mut count = 0;
                    extra.Count(&mut count)?;
                    let mut paths = Vec::new();
                    for index in 0..count {
                        let file = extra.GetValueAtIndex(index)?.cast::<ICoreWebView2File>()?;
                        let mut path = PWSTR::null();
                        file.Path(&mut path)?;
                        let path = take_pwstr(path);
                        if !path.is_empty() { paths.push(path); }
                    }
                    Ok(paths)
                })();
                let response = match paths {
                    Ok(paths) => serde_json::json!({ "type": "tiles-external-files", "id": id, "paths": paths }),
                    Err(error) => serde_json::json!({ "type": "tiles-external-files", "id": id, "error": format!("외부 파일 경로를 읽지 못했습니다: {error}") }),
                };
                let response: Vec<u16> = response.to_string().encode_utf16().chain(Some(0)).collect();
                sender.PostWebMessageAsJson(PCWSTR(response.as_ptr()))?;
                Ok(())
            }));
            let mut token = 0;
            core.add_WebMessageReceived(&handler, &mut token)?;
            Ok(())
        };
        if let Err(error) = register() { eprintln!("External file-drop bridge: {error}"); }
    })
}

/// The Shell data object supplies real file formats (including CF_HDROP).
/// Shell targets perform their own moves; never delete sources based on the
/// returned effect, which can also describe an optimized Shell move.
#[cfg(windows)]
unsafe fn drag_files(hwnd: isize, paths: &[String]) -> Result<u32, String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Ole::{OleInitialize, OleUninitialize, DROPEFFECT_COPY, DROPEFFECT_MOVE, IDropSource};
    use windows::Win32::UI::Shell::SHDoDragDrop;
    OleInitialize(None).map_err(|error| error.to_string())?;
    struct Ole;
    impl Drop for Ole { fn drop(&mut self) { unsafe { OleUninitialize(); } } }
    let _ole = Ole;
    let data = create_drag_data(paths)?;
    let background = crate::background_press::begin_drag();
    let result = SHDoDragDrop(HWND(hwnd as *mut _), &data, None::<&IDropSource>, DROPEFFECT_COPY | DROPEFFECT_MOVE)
        .map(|effect| effect.0).map_err(|error| error.to_string());
    crate::background_press::end_drag(background);
    result
}

/// Drop `sources` on the folder `destination` as if they had been dragged there with the right mouse
/// button. The folder's Shell drop target then shows Windows Explorer's own drop menu (여기에 복사,
/// 여기로 이동, 바로 가기 만들기, plus drag-and-drop handlers such as archivers) at the pointer and
/// runs the chosen item. Returns the drop effect; the Shell may still be working when it returns.
/// Runs on the UI thread: the menu is modal and owned by `hwnd`.
#[cfg(windows)]
pub(crate) unsafe fn right_drop_on_folder(hwnd: isize, sources: &[String], destination: &str) -> Result<u32, String> {
    use windows::Win32::Foundation::{HWND, POINT, POINTL};
    use windows::Win32::System::Ole::{OleInitialize, OleUninitialize, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE};
    use windows::Win32::System::SystemServices::MK_RBUTTON;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    OleInitialize(None).map_err(|error| error.to_string())?;
    struct Ole;
    impl Drop for Ole { fn drop(&mut self) { unsafe { OleUninitialize(); } } }
    let _ole = Ole;
    let data = create_drag_data(sources)?;
    let target = folder_drop_target(HWND(hwnd as *mut _), destination)?;
    // Where the button came up, in screen pixels: the menu opens there.
    let mut cursor = POINT::default();
    let _ = GetCursorPos(&mut cursor);
    let point = POINTL { x: cursor.x, y: cursor.y };
    let allowed = DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK;
    let mut effect: DROPEFFECT = allowed;
    target.DragEnter(&data, MK_RBUTTON, point, &mut effect).map_err(|error| format!("놓을 수 없는 폴더입니다: {error}"))?;
    if effect == DROPEFFECT(0) {
        let _ = target.DragLeave();
        return Err("이 폴더에는 놓을 수 없습니다.".into());
    }
    // The Shell decides on a menu from the key state of the last DragOver.
    effect = allowed;
    target.DragOver(MK_RBUTTON, point, &mut effect).map_err(|error| error.to_string())?;
    effect = allowed;
    target.Drop(&data, MK_RBUTTON, point, &mut effect).map_err(|error| error.to_string())?;
    Ok(effect.0)
}

/// The drop target of a folder's contents (what Explorer uses for its background), with `hwnd` as the
/// owner of any menu or dialog it shows.
#[cfg(windows)]
unsafe fn folder_drop_target(hwnd: windows::Win32::Foundation::HWND, folder: &str) -> Result<windows::Win32::System::Ole::IDropTarget, String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoTaskMemFree, IBindCtx};
    use windows::Win32::System::Ole::IDropTarget;
    use windows::Win32::UI::Shell::{IShellFolder, SHGetDesktopFolder};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    if folder.contains('\0') || !std::path::Path::new(folder).is_absolute() {
        return Err("대상 폴더의 절대 경로가 필요합니다.".into());
    }
    let desktop = SHGetDesktopFolder().map_err(|error| error.to_string())?;
    let wide: Vec<u16> = folder.replace('/', "\\").encode_utf16().chain(Some(0)).collect();
    let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
    desktop.ParseDisplayName(hwnd, None, PCWSTR(wide.as_ptr()), None, &mut pidl, std::ptr::null_mut())
        .map_err(|error| format!("대상 폴더를 찾을 수 없습니다: {folder}: {error}"))?;
    let bound: windows::core::Result<IShellFolder> = desktop.BindToObject(pidl, None::<&IBindCtx>);
    CoTaskMemFree(Some(pidl as *const _));
    let shell_folder = bound.map_err(|error| format!("대상 폴더를 열 수 없습니다: {folder}: {error}"))?;
    shell_folder.CreateViewObject::<_, IDropTarget>(hwnd).map_err(|error| format!("대상 폴더에 놓을 수 없습니다: {error}"))
}

#[cfg(windows)]
unsafe fn create_drag_data(paths: &[String]) -> Result<windows::Win32::System::Com::IDataObject, String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoTaskMemFree, IDataObject, FORMATETC, DVASPECT_CONTENT, TYMED_HGLOBAL};
    use windows::Win32::System::Ole::CF_HDROP;
    use windows::Win32::UI::Shell::{SHCreateShellItemArrayFromIDLists, SHParseDisplayName, BHID_DataObject};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    if paths.is_empty() { return Err("드래그할 파일이 없습니다.".into()); }
    // The shell parses `report.` as `report`: the drop would copy or move the sibling.
    crate::file_safety::refuse_trailing_dot_or_space(paths.iter().map(String::as_str))?;
    struct Items(Vec<*const ITEMIDLIST>);
    impl Drop for Items {
        fn drop(&mut self) { for item in &self.0 { unsafe { CoTaskMemFree(Some(*item as *const _)); } } }
    }
    let mut items = Items(Vec::new());
    for path in paths {
        if path.contains('\0') || !std::path::Path::new(path).is_absolute() {
            return Err("파일의 절대 경로가 필요합니다.".into());
        }
        // Rust filesystem APIs accept '/', but SHParseDisplayName rejects it
        // with E_INVALIDARG. Normalize only at the Windows Shell boundary;
        // keep the original paths for selection matching and error reporting.
        let shell_path = path.replace('/', "\\");
        let wide: Vec<u16> = shell_path.encode_utf16().chain(Some(0)).collect();
        let mut item = std::ptr::null_mut();
        SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut item, 0, None).map_err(|error| format!("파일을 드래그할 수 없습니다: {path}: {error}"))?;
        items.0.push(item);
    }
    // The array factory takes absolute PIDLs. SHCreateDataObject instead
    // expects single child IDs relative to a parent and must not receive them.
    let array = SHCreateShellItemArrayFromIDLists(&items.0).map_err(|error| error.to_string())?;
    let data: IDataObject = array.BindToHandler(None, &BHID_DataObject).map_err(|error| error.to_string())?;
    let format = FORMATETC { cfFormat: CF_HDROP.0, ptd: std::ptr::null_mut(), dwAspect: DVASPECT_CONTENT.0,
        lindex: -1, tymed: TYMED_HGLOBAL.0 as u32 };
    data.QueryGetData(&format).ok().map_err(|error| format!("Windows 파일 형식을 만들 수 없습니다: {error}"))?;
    Ok(data)
}

#[cfg(all(test, windows))]
mod tests {
    /// The folder drop target used for a right-button drop accepts files; DragLeave keeps the menu away.
    #[test]
    fn folder_drop_target_accepts_files_with_the_right_button() {
        use windows::Win32::Foundation::{HWND, POINTL};
        use windows::Win32::System::Ole::{OleInitialize, OleUninitialize, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE};
        use windows::Win32::System::SystemServices::MK_RBUTTON;
        let root = std::env::temp_dir().join(format!("tiles-right-drop-{}", std::process::id()));
        let source = root.join("한글 원본.txt");
        let destination = root.join("대상 폴더");
        std::fs::create_dir_all(&destination).unwrap();
        std::fs::write(&source, b"fixture").unwrap();
        unsafe {
            OleInitialize(None).unwrap();
            let data = super::create_drag_data(&[source.to_string_lossy().into_owned()]).unwrap();
            let target = super::folder_drop_target(HWND(std::ptr::null_mut()), &destination.to_string_lossy()).unwrap();
            let mut effect: DROPEFFECT = DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK;
            target.DragEnter(&data, MK_RBUTTON, POINTL::default(), &mut effect).unwrap();
            assert_ne!(effect, DROPEFFECT(0), "the folder must accept the file");
            target.DragLeave().unwrap();
            drop(target);
            drop(data);
            assert!(super::folder_drop_target(HWND(std::ptr::null_mut()), "relative").is_err());
            OleUninitialize();
        }
        // Nothing was dropped.
        assert!(source.exists());
        assert_eq!(std::fs::read_dir(&destination).unwrap().count(), 0);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn shell_drag_contains_unicode_file_paths_and_multiple_items() {
        use windows::Win32::System::Com::{FORMATETC, DVASPECT_CONTENT, TYMED_HGLOBAL};
        use windows::Win32::System::Ole::{OleInitialize, OleUninitialize, ReleaseStgMedium, CF_HDROP};
        use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
        let root = std::env::temp_dir().join(format!("tiles-drag-data-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let paths = [root.join("one.txt"), root.join("한글 #파일.txt"), root.join("theme-proposals.png")];
        for path in &paths { std::fs::write(path, b"fixture").unwrap(); }
        let strings: Vec<String> = paths.iter().map(|path| path.to_string_lossy().into_owned()).collect();
        unsafe {
            OleInitialize(None).unwrap();
            let data = super::create_drag_data(&strings).unwrap();
            let format = FORMATETC { cfFormat: CF_HDROP.0, ptd: std::ptr::null_mut(), dwAspect: DVASPECT_CONTENT.0,
                lindex: -1, tymed: TYMED_HGLOBAL.0 as u32 };
            let mut medium = data.GetData(&format).unwrap();
            let hdrop = HDROP(medium.u.hGlobal.0);
            assert_eq!(DragQueryFileW(hdrop, u32::MAX, None), strings.len() as u32);
            for (index, expected) in strings.iter().enumerate() {
                let length = DragQueryFileW(hdrop, index as u32, None);
                let mut value = vec![0u16; length as usize + 1];
                DragQueryFileW(hdrop, index as u32, Some(&mut value));
                assert_eq!(String::from_utf16_lossy(&value[..length as usize]), *expected);
            }
            ReleaseStgMedium(&mut medium);
            drop(data);
            // Explorer listings can originate from an address entered with '/'.
            let slash_paths: Vec<String> = strings.iter().map(|path| path.replace('\\', "/")).collect();
            let slash_data = super::create_drag_data(&slash_paths).expect("forward-slash absolute paths must support native drag");
            let mut medium = slash_data.GetData(&format).unwrap();
            let hdrop = HDROP(medium.u.hGlobal.0);
            assert_eq!(DragQueryFileW(hdrop, u32::MAX, None), strings.len() as u32);
            for (index, expected) in strings.iter().enumerate() {
                let length = DragQueryFileW(hdrop, index as u32, None);
                let mut value = vec![0u16; length as usize + 1];
                DragQueryFileW(hdrop, index as u32, Some(&mut value));
                assert_eq!(String::from_utf16_lossy(&value[..length as usize]), *expected);
            }
            ReleaseStgMedium(&mut medium);
            drop(slash_data);
            assert!(super::create_drag_data(&["relative.txt".into()]).is_err());
            OleUninitialize();
        }
        for path in &paths { std::fs::remove_file(path).unwrap(); }
        std::fs::remove_dir(root).unwrap();
    }
}

#[cfg(not(windows))]
pub fn install(_window: &tauri::WebviewWindow) -> tauri::Result<()> { Ok(()) }
