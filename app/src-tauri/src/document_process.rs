use serde::Serialize;
use std::path::Path;
use std::process::Command;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewerLaunch {
    path: String,
    theme: String,
    kind: String,
}

fn kind(path: &Path) -> Result<&'static str, String> {
    match path.extension().and_then(|ext| ext.to_str()).unwrap_or("").to_lowercase().as_str() {
        "xlsx" | "xls" | "xlsm" | "xlsb" | "ods" | "csv" | "tsv" => Ok("xlsx"),
        "db" | "sqlite" | "sqlite3" | "db3" => Ok("sqlite"),
        _ => Err("별도 뷰어는 Excel/CSV/SQLite 파일만 지원합니다.".into()),
    }
}

pub fn parse_launch(args: &[String]) -> Result<Option<ViewerLaunch>, String> {
    if args.get(1).map(String::as_str) != Some("--document-viewer") { return Ok(None); }
    let path = args.get(2).ok_or("뷰어 파일 경로가 없습니다.")?;
    let kind = kind(Path::new(path))?.to_owned();
    let theme = match args.get(3).map(String::as_str) {
        Some("porcelain") => "githublight",
        Some("aurora") => "ink",
        Some(theme) if ["ink", "sumuk", "light", "githublight", "classic-light", "classic-dark", "vscode-light", "vscode-dark"].contains(&theme) => theme,
        _ => "ink",
    }.to_owned();
    Ok(Some(ViewerLaunch { path: path.clone(), theme, kind }))
}

#[tauri::command]
pub fn viewer_launch_context(state: tauri::State<'_, Option<ViewerLaunch>>) -> Option<ViewerLaunch> {
    state.inner().clone()
}

#[tauri::command]
pub async fn document_file_size(path: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        kind(Path::new(&path))?;
        let info = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        if !info.is_file() { return Err("파일을 선택하세요.".into()); }
        Ok(info.len())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_document_process(path: String, theme: String) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
        kind(&canonical)?;
        if !canonical.is_file() { return Err("파일을 선택하세요.".into()); }
        let executable = std::env::current_exe().map_err(|e| e.to_string())?;
        // The same installed executable starts a separate OS process. No shell interpolation.
        let mut child = Command::new(executable)
            .arg("--document-viewer").arg(canonical).arg(theme)
            .spawn().map_err(|e| format!("별도 뷰어 실행 실패: {e}"))?;
        let id = child.id();
        // Independent window owns its lifetime; closing the parent must not discard its work.
        std::thread::spawn(move || { let _ = child.wait(); });
        Ok(id)
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launch_preserves_unicode_spaces_and_validates_kind_and_theme() {
        let args = vec!["app.exe", "--document-viewer", "D:\\한글 폴더\\a & b.xlsx", "light"].into_iter().map(String::from).collect::<Vec<_>>();
        let launch = parse_launch(&args).unwrap().unwrap();
        assert_eq!(launch.path, args[2]);
        assert_eq!(launch.theme, "light");
        assert_eq!(launch.kind, "xlsx");
        for (theme, expected) in [("porcelain", "githublight"), ("aurora", "ink")] {
            let mut themed = args.clone(); themed[3] = theme.into();
            assert_eq!(parse_launch(&themed).unwrap().unwrap().theme, expected);
        }
        for theme in ["classic-light", "classic-dark", "vscode-light", "vscode-dark"] {
            let mut themed = args.clone(); themed[3] = theme.into();
            assert_eq!(parse_launch(&themed).unwrap().unwrap().theme, theme);
        }
        let mut invalid = args.clone(); invalid[2] = "file.exe".into();
        assert!(parse_launch(&invalid).is_err());
        let mut invalid_theme = args.clone(); invalid_theme[3] = "unknown".into();
        assert_eq!(parse_launch(&invalid_theme).unwrap().unwrap().theme, "ink");
        assert!(parse_launch(&["app.exe".into()]).unwrap().is_none());
        assert!(parse_launch(&["app.exe".into(), "--document-viewer".into()]).is_err());
    }
}
