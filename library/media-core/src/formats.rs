use std::path::Path;

pub const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "bmp", "tiff", "tif", "ico", "avif", "svg", "heic", "heif",
];
pub const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "webm", "mov", "m4v", "ogg", "ogv", "avi", "mkv", "flv", "wmv", "3gp", "ts",
];

pub fn is_image(path: &Path) -> bool {
    let ext = extension(path);
    IMAGE_EXTENSIONS.contains(&ext.as_str())
}

pub fn is_video(path: &Path) -> bool {
    let ext = extension(path);
    match ext.as_str() {
        "ts" => is_transport_stream(&read_media_header(path)),
        "ogg" => is_ogg_video(&read_media_header(path)),
        _ => VIDEO_EXTENSIONS.contains(&ext.as_str()),
    }
}

fn extension(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase()
}

pub fn read_media_header(path: &Path) -> Vec<u8> {
    use std::io::Read;
    let mut bytes = Vec::new();
    if let Ok(file) = std::fs::File::open(path) {
        let _ = file.take(65536).read_to_end(&mut bytes);
    }
    bytes
}

pub fn is_transport_stream(bytes: &[u8]) -> bool {
    [0, 188, 376].iter().all(|&offset| bytes.get(offset) == Some(&0x47))
}

pub fn is_ogg_video(bytes: &[u8]) -> bool {
    bytes.starts_with(b"OggS") && bytes.windows(7).any(|w| w == b"\x80theora")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_stream_excludes_typescript() {
        assert!(!is_transport_stream(b"export const value = 1;"));
        let mut bytes = vec![0; 564];
        for offset in [0, 188, 376] { bytes[offset] = 0x47; }
        assert!(is_transport_stream(&bytes));
        bytes[188] = 0;
        assert!(!is_transport_stream(&bytes));
    }

    #[test]
    fn ogg_video_excludes_audio_streams() {
        assert!(is_ogg_video(b"OggS\0\0\x80theora"));
        assert!(!is_ogg_video(b"OggS\0\0OpusHead"));
        assert!(!is_ogg_video(b"OggS\0\0\x01vorbis"));
        assert!(!is_ogg_video(b"not ogg \x80theora"));
    }
}
