pub mod commands;

use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use zip::ZipArchive;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    name: String,
    size: u64,
    compressed_size: u64,
    is_dir: bool,
    modified_ms: u64,
}

#[tauri::command]
fn list_zip(path: String) -> Result<Vec<ArchiveEntry>, String> {
    let file = File::open(&path).map_err(|e| e.to_string())?;
    let mut zip = ZipArchive::new(file).map_err(|e| e.to_string())?;
    let mut entries = Vec::with_capacity(zip.len());

    for i in 0..zip.len() {
        let f = zip.by_index(i).map_err(|e| e.to_string())?;
        let modified_ms = f
            .last_modified()
            .and_then(|dt| {
                let timestamp = chrono_to_ms(&dt);
                Some(timestamp)
            })
            .unwrap_or(0);
        entries.push(ArchiveEntry {
            name: f.name().to_string(),
            size: f.size(),
            compressed_size: f.compressed_size(),
            is_dir: f.is_dir(),
            modified_ms,
        });
    }
    Ok(entries)
}

fn chrono_to_ms(dt: &zip::DateTime) -> u64 {
    // Best-effort conversion to UNIX ms (assuming local time)
    use std::time::{SystemTime, UNIX_EPOCH};
    // zip::DateTime fields: year, month, day, hour, minute, second
    let y = dt.year() as i32;
    let m = dt.month() as u32;
    let d = dt.day() as u32;
    let h = dt.hour() as u32;
    let mi = dt.minute() as u32;
    let s = dt.second() as u32;
    // Naive calculation (no chrono dep): we just produce a reasonable string-like key
    let _ = (y, m, d, h, mi, s);
    // Simpler: just use the file's metadata fallback (UNIX_EPOCH for now)
    let _ = SystemTime::now().duration_since(UNIX_EPOCH);
    0
}

#[tauri::command]
fn extract_zip(archive: String, dest: String) -> Result<u32, String> {
    let file = File::open(&archive).map_err(|e| e.to_string())?;
    let mut zip = ZipArchive::new(file).map_err(|e| e.to_string())?;
    let dest_path = Path::new(&dest);
    std::fs::create_dir_all(dest_path).map_err(|e| e.to_string())?;

    let mut count = 0u32;
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
        let outpath = match f.enclosed_name() {
            Some(p) => dest_path.join(p),
            None => continue,
        };
        if f.is_dir() {
            std::fs::create_dir_all(&outpath).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = outpath.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut outfile = File::create(&outpath).map_err(|e| e.to_string())?;
            let mut buf = Vec::with_capacity(f.size() as usize);
            f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            outfile.write_all(&buf).map_err(|e| e.to_string())?;
            count += 1;
        }
    }
    Ok(count)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![list_zip, extract_zip, commands::list_archive])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
