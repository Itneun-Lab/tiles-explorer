import type { LibCredit } from "../components/InfoDialog";

/** Main components shown in the title-bar Info dialog. Add a row when a viewer or feature pulls in a new
 *  one, and run `npm run licenses`: the complete list with licence texts is THIRD-PARTY-LICENSES.txt. */
export const CREDITS: LibCredit[] = [
  // ---- Frontend (npm) ----
  { name: "@aiden0z/pptx-renderer", kind: "npm", purpose: "PPTX → HTML/SVG 렌더 (pptx-lib)", license: "Apache-2.0", url: "https://github.com/aiden0z/pptx-renderer" },
  { name: "@codemirror/*, @lezer/*", kind: "npm", purpose: "마크다운·텍스트 편집기", license: "MIT", url: "https://codemirror.net/" },
  { name: "@rhwp/core", kind: "wasm", purpose: "HWP/HWPX 파서 + 렌더러 (hwp-lib)", license: "MIT", url: "https://github.com/edwardkim/rhwp" },
  { name: "@tanstack/react-virtual", kind: "npm", purpose: "FileList 가상화", license: "MIT", url: "https://github.com/TanStack/virtual" },
  { name: "@tauri-apps/api", kind: "npm", purpose: "Tauri 2 프론트엔드 브릿지", license: "MIT/Apache-2.0", url: "https://github.com/tauri-apps/tauri" },
  { name: "docx-preview", kind: "npm", purpose: "DOCX → HTML 렌더 (docx-lib)", license: "Apache-2.0", url: "https://github.com/VolodymyrBaydalka/docxjs" },
  { name: "dompurify", kind: "npm", purpose: "마크다운 HTML 정화", license: "Apache-2.0/MPL-2.0", url: "https://github.com/cure53/DOMPurify" },
  { name: "echarts", kind: "npm", purpose: "PPTX 차트 렌더링 (pptx-renderer 내부 의존)", license: "Apache-2.0", url: "https://github.com/apache/echarts" },
  { name: "heic2any", kind: "npm", purpose: "HEIC 사진 열기 (photo-lib)", license: "MIT", url: "https://github.com/alexcorvi/heic2any" },
  { name: "libheif, libde265", kind: "wasm", purpose: "HEIC 디코딩 (heic2any 내부)", license: "LGPL-3.0", url: "https://github.com/strukturag/libheif" },
  { name: "jszip", kind: "npm", purpose: "DOCX(zip) 내부 압축 해제 (docx-preview 의존)", license: "MIT", url: "https://github.com/Stuk/jszip" },
  { name: "libarchive.js", kind: "wasm", purpose: "ZIP/7z/RAR/TAR 등 다포맷 압축 파싱 (archive-lib)", license: "MIT", url: "https://github.com/nika-begiashvili/libarchivejs" },
  { name: "js-yaml", kind: "npm", purpose: "YAML 파싱 (json-lib 트리 뷰어)", license: "MIT", url: "https://github.com/nodeca/js-yaml" },
  { name: "smol-toml", kind: "npm", purpose: "TOML 파싱 (json-lib 트리 뷰어)", license: "BSD-3-Clause", url: "https://github.com/squirrelchat/smol-toml" },
  { name: "@xterm/xterm", kind: "npm", purpose: "cmd 패널 터미널", license: "MIT", url: "https://github.com/xtermjs/xterm.js" },
  { name: "@xterm/addon-fit", kind: "npm", purpose: "터미널 자동 리사이즈", license: "MIT", url: "https://github.com/xtermjs/xterm.js" },
  { name: "@xterm/addon-webgl", kind: "npm", purpose: "터미널 WebGL 렌더링", license: "MIT", url: "https://github.com/xtermjs/xterm.js" },
  { name: "highlight.js", kind: "npm", purpose: "코드 블록 신택스 하이라이팅", license: "BSD-3-Clause", url: "https://github.com/highlightjs/highlight.js" },
  { name: "marked", kind: "npm", purpose: "마크다운 파서/렌더러", license: "MIT", url: "https://github.com/markedjs/marked" },
  { name: "pdfjs-dist", kind: "npm", purpose: "PDF 뷰어 렌더링", license: "Apache-2.0", url: "https://github.com/mozilla/pdf.js" },
  { name: "react", kind: "npm", purpose: "UI 프레임워크", license: "MIT", url: "https://github.com/facebook/react" },
  { name: "SheetJS (xlsx)", kind: "npm", purpose: "XLSX/XLS/ODS 파싱 (xlsx-lib)", license: "Apache-2.0", url: "https://sheetjs.com/" },
  { name: "sql.js (SQLite)", kind: "wasm", purpose: "SQLite 파일 보기 (sqlite-lib)", license: "MIT", url: "https://github.com/sql-js/sql.js" },
  { name: "three", kind: "npm", purpose: "3D 모델 보기 (model-lib)", license: "MIT", url: "https://github.com/mrdoob/three.js" },
  { name: "vite", kind: "npm", purpose: "프론트엔드 번들러", license: "MIT", url: "https://github.com/vitejs/vite" },

  // ---- Backend (Rust crates) ----
  { name: "image", kind: "rust", purpose: "이미지 디코딩 (photo-lib)", license: "MIT/Apache-2.0", url: "https://github.com/image-rs/image" },
  { name: "portable-pty", kind: "rust", purpose: "Windows ConPTY 브릿지 (cmd-lib)", license: "MIT", url: "https://github.com/wez/wezterm/tree/main/pty" },
  { name: "regex", kind: "rust", purpose: "패턴 매칭", license: "MIT/Apache-2.0", url: "https://github.com/rust-lang/regex" },
  { name: "serde", kind: "rust", purpose: "Tauri 명령 직렬화", license: "MIT/Apache-2.0", url: "https://github.com/serde-rs/serde" },
  { name: "tauri", kind: "rust", purpose: "데스크탑 셸 + IPC", license: "MIT/Apache-2.0", url: "https://github.com/tauri-apps/tauri" },
  { name: "tauri-plugin-dialog", kind: "rust", purpose: "파일 선택 다이얼로그", license: "MIT/Apache-2.0", url: "https://github.com/tauri-apps/plugins-workspace" },
  { name: "tauri-plugin-opener", kind: "rust", purpose: "외부 앱 열기 (open_item)", license: "MIT/Apache-2.0", url: "https://github.com/tauri-apps/plugins-workspace" },
  { name: "windows", kind: "rust", purpose: "Win32 API (shell context menu, ConPTY, 셸 썸네일, GetDiskFreeSpace…)", license: "MIT/Apache-2.0", url: "https://github.com/microsoft/windows-rs" },
  { name: "zip", kind: "rust", purpose: "압축/해제 (file-explorer-lib)", license: "MIT", url: "https://github.com/zip-rs/zip2" },
];

// JSON tree viewer (json-lib) is self-implemented, no external deps.
