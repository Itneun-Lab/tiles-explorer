//! Archive listing for the viewer.
//!
//! The ZIP family (zip, jar, …) is listed from the archive's central directory:
//! only the index at the end of the file is read, so an 800 MB archive lists as
//! fast as a small one and nothing of its contents crosses into the web view.
//! Other formats are reported with their size; the viewer decides whether it may
//! load them whole (libarchive.js needs the entire file in memory).

use serde::Serialize;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;
use zip::ZipArchive;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ListedEntry {
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
    pub encrypted: bool,
    /// Local time as stored in the archive: [year, month, day, hour, minute, second].
    pub modified: Option<[u16; 6]>,
}

#[derive(Serialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ArchiveListing {
    #[serde(rename_all = "camelCase")]
    Listed { format: &'static str, entries: Vec<ListedEntry> },
    /// Not a format listed here.
    #[serde(rename_all = "camelCase")]
    Unlisted { size: u64 },
}

/// Entry names without the UTF-8 flag are in the system code page of whoever
/// made the archive; on Korean Windows that is CP949, not the CP437 of the spec.
fn decode_name(raw: &[u8]) -> String {
    match std::str::from_utf8(raw) {
        Ok(name) => name.to_owned(),
        Err(_) => encoding_rs::EUC_KR.decode_without_bom_handling(raw).0.into_owned(),
    }
}

fn is_zip(file: &mut File) -> std::io::Result<bool> {
    let mut magic = [0u8; 4];
    let mut read = 0;
    while read < magic.len() {
        let n = file.read(&mut magic[read..])?;
        if n == 0 { break; }
        read += n;
    }
    // Local file header, empty archive, spanned archive marker.
    Ok(read == 4 && magic[..2] == *b"PK" && matches!((magic[2], magic[3]), (3, 4) | (5, 6) | (7, 8)))
}

pub fn list(path: &Path) -> Result<ArchiveListing, String> {
    let mut file = File::open(path).map_err(|e| format!("압축 파일을 열 수 없습니다: {e}"))?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if !is_zip(&mut file).map_err(|e| e.to_string())? {
        return Ok(ArchiveListing::Unlisted { size });
    }
    let mut zip = ZipArchive::new(BufReader::new(file)).map_err(|e| format!("ZIP 목록을 읽을 수 없습니다: {e}"))?;
    let mut entries = Vec::with_capacity(zip.len());
    for index in 0..zip.len() {
        // Raw access reads the entry's header only: no decompression, so any
        // compression method and encrypted entries list alike.
        let entry = zip.by_index_raw(index).map_err(|e| format!("ZIP 목록을 읽을 수 없습니다: {e}"))?;
        let name = decode_name(entry.name_raw());
        let modified = entry.last_modified().map(|t| [t.year(), t.month() as u16, t.day() as u16, t.hour() as u16, t.minute() as u16, t.second() as u16]);
        entries.push(ListedEntry {
            is_dir: name.ends_with('/') || name.ends_with('\\'),
            name,
            size: entry.size(),
            encrypted: entry.encrypted(),
            modified,
        });
    }
    Ok(ArchiveListing::Listed { format: "zip", entries })
}

/// Runs off the main thread: a slow disk or a huge directory never stalls the window.
#[tauri::command]
pub async fn list_archive(path: String) -> Result<ArchiveListing, String> {
    tauri::async_runtime::spawn_blocking(move || list(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// A ZIP written byte by byte, so names, flags and methods can be ones the
    /// writer would never produce (CP949 names, Deflate64, encryption).
    fn raw_zip(entries: &[(&[u8], u16, u16, &[u8])]) -> Vec<u8> {
        let (time, date) = ((13u16 << 11) | (45 << 5) | (30 / 2), ((2024u16 - 1980) << 9) | (3 << 5) | 15);
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, flags, method, data) in entries {
            let offset = out.len() as u32;
            let header = |sig: u32, central: bool| {
                let mut h = Vec::new();
                h.extend(sig.to_le_bytes());
                if central { h.extend(20u16.to_le_bytes()); }
                h.extend(20u16.to_le_bytes());
                h.extend(flags.to_le_bytes());
                h.extend(method.to_le_bytes());
                h.extend(time.to_le_bytes());
                h.extend(date.to_le_bytes());
                h.extend(0u32.to_le_bytes()); // crc (not checked when listing)
                h.extend((data.len() as u32).to_le_bytes());
                h.extend((data.len() as u32 * 3).to_le_bytes()); // uncompressed size
                h.extend((name.len() as u16).to_le_bytes());
                h.extend(0u16.to_le_bytes());
                if central {
                    h.extend(0u16.to_le_bytes()); // comment
                    h.extend(0u16.to_le_bytes()); // disk
                    h.extend(0u16.to_le_bytes()); // internal attributes
                    h.extend(0u32.to_le_bytes()); // external attributes
                    h.extend(offset.to_le_bytes());
                }
                h.extend(*name);
                h
            };
            out.extend(header(0x04034b50, false));
            out.extend(*data);
            central.extend(header(0x02014b50, true));
        }
        let cd_offset = out.len() as u32;
        out.extend(&central);
        out.extend(0x06054b50u32.to_le_bytes());
        out.extend([0u8; 4]);
        out.extend((entries.len() as u16).to_le_bytes());
        out.extend((entries.len() as u16).to_le_bytes());
        out.extend((central.len() as u32).to_le_bytes());
        out.extend(cd_offset.to_le_bytes());
        out.extend(0u16.to_le_bytes());
        out
    }

    fn temp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("archive-list-{}-{name}", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn lists_names_sizes_dates_and_flags_without_decompressing() {
        let (cp949, _, _) = encoding_rs::EUC_KR.encode("보고서/최종.txt");
        let bytes = raw_zip(&[
            (b"docs/", 0, 0, b""),
            (&cp949, 0, 8, b"abc"),                        // Korean Windows name, no UTF-8 flag
            ("사진/여름.jpg".as_bytes(), 0x800, 0, b"jpg"), // UTF-8 flag
            (b"big.bin", 0, 9, b"d64"),                    // Deflate64: not built in, still listed
            (b"secret.txt", 1, 8, b"enc"),                 // encrypted
        ]);
        let path = temp("flags.zip", &bytes);
        let listing = list(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        let ArchiveListing::Listed { format, entries } = listing else { panic!("not listed") };
        assert_eq!(format, "zip");
        let names: Vec<_> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["docs/", "보고서/최종.txt", "사진/여름.jpg", "big.bin", "secret.txt"]);
        assert!(entries[0].is_dir && !entries[1].is_dir);
        assert_eq!(entries[1].size, 9);
        assert_eq!(entries[1].modified, Some([2024, 3, 15, 13, 45, 30]));
        assert_eq!(entries.iter().map(|e| e.encrypted).collect::<Vec<_>>(), [false, false, false, false, true]);
    }

    #[test]
    fn other_formats_report_their_size_only() {
        let path = temp("other.7z", b"7z\xBC\xAF\x27\x1C rest of a 7z file");
        let listing = list(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert!(matches!(listing, ArchiveListing::Unlisted { size: 24 }), "{listing:?}");
        let json = serde_json::to_value(&listing).unwrap();
        assert_eq!(json, serde_json::json!({"kind": "unlisted", "size": 24}));
        assert!(list(Path::new("Z:\\no\\such\\archive.zip")).is_err());
    }

    #[test]
    fn written_zip_serializes_for_the_viewer() {
        let path = std::env::temp_dir().join(format!("archive-list-{}-written.zip", std::process::id()));
        let mut writer = zip::ZipWriter::new(File::create(&path).unwrap());
        writer.add_directory("폴더/", zip::write::SimpleFileOptions::default()).unwrap();
        writer.start_file("폴더/한글 이름.txt", zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(b"hello").unwrap();
        writer.finish().unwrap();
        let json = serde_json::to_value(list(&path).unwrap()).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(json["kind"], "listed");
        assert_eq!(json["entries"][1]["name"], "폴더/한글 이름.txt");
        assert_eq!(json["entries"][1]["size"], 5);
        assert_eq!(json["entries"][0]["isDir"], true);
        assert!(json["entries"][1]["modified"].is_array());
    }

    /// The case from the field: a large archive lists in about the time of a small one.
    /// Writes a 1 GiB stored ZIP to the temp folder, so it is opt-in:
    /// `cargo test -p archive-lib --lib large_zip -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn large_zip_lists_from_the_index() {
        let path = std::env::temp_dir().join(format!("archive-list-{}-large.zip", std::process::id()));
        {
            let mut writer = zip::ZipWriter::new(std::io::BufWriter::new(File::create(&path).unwrap()));
            let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored).large_file(true);
            let chunk = vec![7u8; 8 << 20];
            for part in 0..4 {
                writer.start_file(format!("part-{part}.bin"), stored).unwrap();
                for _ in 0..32 { writer.write_all(&chunk).unwrap(); }
            }
            writer.finish().unwrap();
        }
        let bytes = std::fs::metadata(&path).unwrap().len();
        let started = std::time::Instant::now();
        let listing = list(&path).unwrap();
        let elapsed = started.elapsed();
        std::fs::remove_file(&path).unwrap();
        let ArchiveListing::Listed { entries, .. } = listing else { panic!("not listed") };
        println!("{} MiB, {} entries listed in {elapsed:?}", bytes >> 20, entries.len());
        assert_eq!(entries.len(), 4);
        assert!(bytes > 1 << 30);
        assert!(elapsed < std::time::Duration::from_millis(200), "{elapsed:?}");
    }
}
