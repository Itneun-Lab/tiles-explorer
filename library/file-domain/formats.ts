/** Viewer admission lists. Native probing still disambiguates OGG and TS. */
export const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "tiff", "tif", "ico", "avif", "svg", "heic", "heif"] as const;
export const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "m4v", "ogg", "ogv", "avi", "mkv", "flv", "wmv", "3gp", "ts"] as const;
export const AUDIO_EXTENSIONS = ["mp3", "wav", "flac", "ogg", "oga", "m4a", "aac", "opus", "weba", "wma"] as const;

export const IMAGE_EXTS: ReadonlySet<string> = new Set(IMAGE_EXTENSIONS);
export const VIDEO_EXTS: ReadonlySet<string> = new Set(VIDEO_EXTENSIONS);
export const AUDIO_EXTS: ReadonlySet<string> = new Set(AUDIO_EXTENSIONS);

// Native thumbnail generation returns JPEG, including TIFF/HEIC when the
// installed decoder supports them. Failures keep the explorer file icon.
export const EXPLORER_THUMBNAIL_EXTS: ReadonlySet<string> = new Set(IMAGE_EXTENSIONS);
