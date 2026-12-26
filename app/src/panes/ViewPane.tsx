import { IMAGE_EXTS, VIDEO_EXTS, AUDIO_EXTS } from "../../../library/file-domain/formats";
import DocumentGate from "../components/DocumentGate";
import { ViewerSession } from "./viewerSession";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import PaneMenu from "../components/PaneMenu";
import { invoke } from "@tauri-apps/api/core";
import { convertFileSrc } from "@tauri-apps/api/core";
import { isFileDrag, resolveDropPaths } from "file-explorer-lib";

// 이 4개 뷰어는 자체 lib CSS 를 함께 끌어오는 래퍼 모듈을 통해 lazy 로드한다.
// 래퍼가 CSS 를 사이드이펙트로 import 하므로 CSS 가 해당 뷰어 청크에 묶이고,
// 뷰어를 처음 열 때만 로드된다(초기 렌더-블로킹 CSS 제거). 공유 테마 토큰은
// file-explorer-lib CSS(eager)가 제공한다.
const MediaViewer = lazy(() => import("./viewers/MediaViewer"));
const PdfViewer = lazy(() => import("./viewers/PdfViewer"));
const MarkdownEditor = lazy(() => import("./viewers/MarkdownEditor"));
const JsonViewer = lazy(() => import("json-lib").then((m) => ({ default: m.JsonViewer })));
const XlsxViewer = lazy(() => import("xlsx-lib").then((m) => ({ default: m.XlsxViewer })));
const HwpViewer = lazy(() => import("hwp-lib").then((m) => ({ default: m.HwpViewer })));
const DocxViewer = lazy(() => import("docx-lib").then((m) => ({ default: m.DocxViewer })));
const PptxViewer = lazy(() => import("pptx-lib").then((m) => ({ default: m.PptxViewer })));
const AudioViewer = lazy(() => import("audio-lib").then((m) => ({ default: m.AudioViewer })));
const FontFileViewer = lazy(() => import("font-lib").then((m) => ({ default: m.FontFileViewer })));
const ArchiveFileViewer = lazy(() => import("archive-lib").then((m) => ({ default: m.ArchiveFileViewer })));
const ModelViewer = lazy(() => import("model-lib").then((m) => ({ default: m.ModelViewer })));
const SqliteViewer = lazy(() => import("sqlite-lib").then((m) => ({ default: m.SqliteViewer })));
const HexViewer = lazy(() => import("../components/HexViewer"));
const HtmlViewer = lazy(() => import("./viewers/HtmlViewer"));
import { PaneState } from "../types";
import { Theme } from "../state/theme";

interface Props {
  active?: boolean;
  pane: PaneState;
  theme: Theme;
  onSetPath: (paneId: string, path: string) => void;
  onReconfigure: (paneId: string) => void;
  onPreviewLock?: (paneId:string, locked:boolean|null) => void;
  previewSourceLabel?: string;
}

type ViewerKind = "image" | "video" | "audio" | "pdf" | "html" | "markdown" | "json" | "xlsx" | "hwp" | "docx" | "pptx" | "font" | "archive" | "model" | "sqlite" | "legacy-office" | "text" | "unknown";

// Structured-data formats — all routed through json-lib's tree viewer
// (extension drives parser selection inside the lib).
const JSON_EXTS = new Set([
  "json", "jsonc", "jsonl", "json5",
  "yaml", "yml",
  "toml",
  "ini", "cfg", "conf",
]);
// csv routed to xlsx (grid) by default — SheetJS parses delimited text
// directly. Users who want the raw line-by-line view can fall back via the
// pane menu (future toggle, not yet wired).
const XLSX_EXTS = new Set(["xlsx", "xls", "xlsm", "xlsb", "ods", "csv", "tsv"]);
const HWP_EXTS = new Set(["hwp", "hwpx"]);
// .doc (legacy binary) intentionally excluded — docx-preview only handles
// the OOXML `.docx` format. .doc could be wired later via mammoth or
// LibreOffice sidecar; not in scope for this step.
// Macro-enabled documents and templates are the same OOXML package under another extension.
const DOCX_EXTS = new Set(["docx", "docm", "dotx", "dotm"]);
// .ppt (legacy binary) intentionally excluded — pptx-renderer is OOXML-only.
// Macro-enabled decks, slide shows and templates are the same OOXML package (all open identically).
const PPTX_EXTS = new Set(["pptx", "pptm", "ppsx", "ppsm", "potx", "potm"]);
// 구형 OLE 바이너리 오피스 — OOXML 전용 렌더러로 못 읽는다(.ppt/.doc 계열).
// Hex 대신 "미리보기 미지원 + 시스템 앱으로 열기" 안내 카드를 보여 준다.
// (.xls 는 SheetJS 가 읽으므로 여기 없음.)
// RTF and OpenDocument text/slides have no renderer here either: the same card, not a hex dump.
const LEGACY_OFFICE_EXTS = new Set(["ppt", "pps", "pot", "doc", "dot", "rtf", "odt", "odp"]);
const FONT_EXTS = new Set(["ttf", "otf", "woff", "woff2"]);
// Archive viewer uses libarchive.js (WASM) for the full format family.
// Compound extensions like `.tar.gz` are caught by checking the last token
// then the next-to-last — see detectKind.
const ARCHIVE_EXTS = new Set([
  "zip", "jar", "7z", "rar",
  "tar", "tgz", "tbz", "tbz2", "txz",
  "gz", "bz2", "xz", "lzma",
]);
// 3D 모델 — model-lib(three.js). DRACO/KTX2 압축 glTF·FBX 는 미지원(v1).
const MODEL_EXTS = new Set(["glb", "gltf", "stl", "obj", "ply"]);
// SQLite DB — sqlite-lib(sql.js, 읽기 전용 테이블 브라우저).
const SQLITE_EXTS = new Set(["db", "sqlite", "sqlite3", "db3"]);

/** Map text-ish file extensions to a highlight.js language token. Empty
 *  string means "render as plain code block" (monospace, no highlighting). */
const TEXT_EXT_TO_LANG: Record<string, string> = {
  txt: "", log: "", csv: "", tsv: "",
  json: "json", yaml: "yaml", yml: "yaml", toml: "toml", xml: "xml",
  html: "xml", htm: "xml", css: "css",
  ini: "ini", cfg: "ini", conf: "ini", env: "ini", editorconfig: "ini",
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript",
  mjs: "javascript", cjs: "javascript",
  rs: "rust", go: "go", py: "python", rb: "ruby", java: "java",
  c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp",
  kt: "kotlin", swift: "swift",
  sh: "bash", bat: "dos", ps1: "powershell",
  sql: "sql", gradle: "groovy", lock: "",
  gitignore: "", dockerfile: "dockerfile",
};
const TEXT_MAX_BYTES = 5 * 1024 * 1024;
/** Colouring is skipped above this many characters: highlight.js made 25 MB of markup from a 5 MB
 *  file (2.3 s to colour, 4 s of frozen window in all). Plain text of the same size shows at once. */
const TEXT_HIGHLIGHT_MAX_CHARS = 512 * 1024;

/** Lightweight heuristic: does this text look like Markdown? Scored by the
 *  presence of common syntax (headings, lists, links, code fences, tables,
 *  bold/inline-code). Threshold tuned to avoid false positives on plain
 *  prose with the occasional `*` or `-`. Only ever consulted for extensions
 *  where it's *plausible* the file is markdown — currently .txt and .log
 *  (which can carry README-style notes). Structured formats (.json, .ts,
 *  etc.) still always render as code blocks. */
function looksLikeMarkdown(text: string): boolean {
  // First 64 KB is enough — Markdown signals are usually near the top, and
  // scanning the whole 5 MB cap would be wasteful for the common case.
  const sample = text.length > 65536 ? text.slice(0, 65536) : text;
  let score = 0;
  if (/^#{1,6} \S/m.test(sample)) score += 3;          // # heading
  if (/^```/m.test(sample)) score += 3;                // fenced code block
  if (/\[[^\]\n]+\]\([^)\n]+\)/.test(sample)) score += 2;  // [text](url)
  if (/!\[[^\]\n]*\]\([^)\n]+\)/.test(sample)) score += 2; // ![alt](src)
  if (/^[ \t]*[-*+] \S/m.test(sample)) score += 2;     // - / * / + list
  if (/^[ \t]*\d+\. \S/m.test(sample)) score += 2;     // 1. list
  if (/^\s*\|.+\|\s*$/m.test(sample) && /^\s*\|?\s*-+/m.test(sample)) score += 3; // table
  if (/^> /m.test(sample)) score += 1;                 // > blockquote
  if (/\*\*[^*\n]+\*\*/.test(sample)) score += 1;      // **bold**
  if (/(^|[^`])`[^`\n]+`(?!`)/.test(sample)) score += 1; // `inline code`
  return score >= 3;
}

/** Which raw-text extensions should consult `looksLikeMarkdown`. Other text
 *  formats have unambiguous code-block intent (TS / JSON / etc.). */
const MAYBE_MARKDOWN_EXTS = new Set(["txt", "log"]);

function shouldRenderAsMarkdown(ext: string, content: string): boolean {
  return MAYBE_MARKDOWN_EXTS.has(ext) && looksLikeMarkdown(content);
}

function fileExt(path: string): string {
  const lower = path.toLowerCase();
  const last = (lower.split(/[\\/]/).pop() ?? "");
  // Treat extension-less but well-known filenames as their conventional types.
  if (last === "dockerfile") return "dockerfile";
  return last.split(".").pop() ?? "";
}

function detectKind(path: string): ViewerKind {
  if (!path) return "unknown";
  const ext = fileExt(path);
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (ext === "pdf") return "pdf";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (JSON_EXTS.has(ext)) return "json";
  if (XLSX_EXTS.has(ext)) return "xlsx";
  if (HWP_EXTS.has(ext)) return "hwp";
  if (DOCX_EXTS.has(ext)) return "docx";
  if (PPTX_EXTS.has(ext)) return "pptx";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (FONT_EXTS.has(ext)) return "font";
  if (ARCHIVE_EXTS.has(ext)) return "archive";
  if (MODEL_EXTS.has(ext)) return "model";
  if (SQLITE_EXTS.has(ext)) return "sqlite";
  if (LEGACY_OFFICE_EXTS.has(ext)) return "legacy-office";
  if (ext in TEXT_EXT_TO_LANG) return "text";
  return "unknown";
}

function basename(p: string): string {
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;
}

export default function ViewPane({ pane, theme, onSetPath, onReconfigure, onPreviewLock, previewSourceLabel, active = true }: Props) {
  const linkBar = pane.previewSourceId && <div className="preview-linkbar">
    <span title={previewSourceLabel}>{pane.previewLocked ? '미리보기 잠금' : `${previewSourceLabel?.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || '선택 파일'} 연결`}</span>
    <button aria-pressed={pane.previewLocked === true} onClick={() => onPreviewLock?.(pane.id, !pane.previewLocked)}>{pane.previewLocked ? '잠금 해제' : '잠금'}</button>
    <button onClick={() => onPreviewLock?.(pane.id, null)}>연결 해제</button>
  </div>;
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [isOverDrop, setIsOverDrop] = useState(false);
  /** Visible reason a drop didn't open anything (auto-hides). */
  const [dropError, setDropError] = useState<string | null>(null);
  useEffect(() => {
    if (!dropError) return;
    const timer = setTimeout(() => setDropError(null), 4500);
    return () => clearTimeout(timer);
  }, [dropError]);
  /** Anchor for the ⋮ menu. `null` = closed. Coordinates are viewport-fixed,
   *  matching FolderPane's pattern so chrome strip overlays don't reposition. */
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const dropRequestRef = useRef(0);
  const dropContextRef = useRef({ id: pane.id, path: pane.path, active });
  dropContextRef.current = { id: pane.id, path: pane.path, active };
  // Native path lookup may outlive a file change, hidden tab, or removed pane.
  useEffect(() => () => { ++dropRequestRef.current; }, [pane.id, pane.path, active]);
  const sessionRef = useRef<ViewerSession | null>(null);
  if (!sessionRef.current) sessionRef.current = new ViewerSession(pane.id, pane.path);
  const session = sessionRef.current;
  session.reconcile(pane.id, pane.path);
  const seedPath = session.seed;
  const generation = session.generation;
  const reportCurrentFile = (path: string) => {
    if (session.report(generation, path)) onSetPath(pane.id, path);
  };

  const rawKind = detectKind(seedPath);
  const [oggProbe, setOggProbe] = useState<{ path: string; video: boolean } | null>(null);
  const [mediaChoice, setMediaChoice] = useState<{ path: string; kind: "audio" | "video" } | null>(null);
  useEffect(() => {
    if (fileExt(seedPath) !== "ogg") return;
    let cancelled = false;
    invoke<boolean>("probe_ogg_video", { path: seedPath }).then(video => {
      if (!cancelled) setOggProbe({ path: seedPath, video });
    }).catch(() => { if (!cancelled) setOggProbe({ path: seedPath, video: false }); });
    return () => { cancelled = true; };
  }, [seedPath]);

  // .ts 확장자는 MPEG Transport Stream(동영상 컨테이너)과 TypeScript 소스가
  // 겹친다 — 확장자만으론 구분 불가하고 VIDEO_EXTS 검사가 먼저라 .ts 파일이
  // 전부 동영상 뷰어로 갔다. 진짜 MPEG-TS 는 188바이트마다 sync 바이트
  // (0x47)가 반복되는 고정 포맷이라 내용을 조금만 봐도 구분된다. 판정 전엔
  // 이 앱에서 훨씬 흔한 경우(TypeScript 소스)로 optimistic 하게 보여준다.
  const [tsProbe, setTsProbe] = useState<{ path: string; isVideo: boolean } | null>(null);
  useEffect(() => {
    if (fileExt(seedPath) !== "ts") { setTsProbe(null); return; }
    let cancelled = false;
    setTsProbe(null);
    (async () => {
      try {
        const res = await fetch(convertFileSrc(seedPath, "media"), {
          headers: { Range: "bytes=0-563" },
        });
        const buf = new Uint8Array(await res.arrayBuffer());
        const syncAt = (o: number) => buf.length > o && buf[o] === 0x47;
        const isMpegTs = syncAt(0) && syncAt(188) && syncAt(376);
        if (!cancelled) setTsProbe({ path: seedPath, isVideo: isMpegTs });
      } catch {
        if (!cancelled) setTsProbe({ path: seedPath, isVideo: false }); // 못 읽으면 더 흔한 텍스트로 폴백
      }
    })();
    return () => { cancelled = true; };
  }, [seedPath]);

  const kind =
    fileExt(seedPath) === "ogg"
      ? (mediaChoice?.path === seedPath ? mediaChoice.kind : oggProbe?.path === seedPath && oggProbe.video ? "video" : "audio")
      : rawKind === "video" && fileExt(seedPath) === "ts"
      ? (tsProbe?.path === seedPath && tsProbe.isVideo ? "video" : "text")
      : rawKind;

  function openMenu(e: React.MouseEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    setMenuAnchor({ x: r.right, y: r.bottom + 4 });
  }

  // 텍스트 파일 읽기 — markdown-lib 의 read_text_file(읽기 전용 전용 명령).
  // 상한을 Rust 의 읽기 단계에서 적용하고(예전엔 전체를 읽어 IPC 로 넘긴 뒤
  // JS 에서 잘라, 큰 로그는 메모리가 튀고 클라우드 파일은 전부 내려받았다),
  // 비-UTF-8 은 CP949 로 폴백한다(레거시 한글 텍스트가 아예 안 열리던 문제).
  useEffect(() => {
    if (kind !== "text") {
      setTextContent(null);
      setTextError(null);
      return;
    }
    let cancelled = false;
    setTextContent(null);
    setTextError(null);
    invoke<{ content: string; truncated: boolean; encoding: string }>("read_text_file", {
      path: pane.path,
      maxBytes: TEXT_MAX_BYTES,
    })
      .then((res) => {
        if (cancelled) return;
        setTextContent(res.content);
        if (res.truncated) {
          setTextError(`파일이 너무 큼 — 처음 ${TEXT_MAX_BYTES / 1024 / 1024} MB만 표시`);
        } else if (res.encoding !== "utf-8") {
          setTextError(`${res.encoding} 로 해석했습니다`);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setTextError(String(e));
      });
    return () => { cancelled = true; };
  }, [kind, pane.path]);

  // Single HTML5 drag-drop path for BOTH intra-window drags (FileList rows
  // dragged from a folder pane) AND OS file drops from Windows Explorer.
  // Works because tauri.conf.json sets `dragDropEnabled: false` on this
  // window, so Tauri does NOT intercept OS drops — they reach WebView2 as
  // standard HTML5 drag events with `dataTransfer.files` populated.
  //
  // We ALWAYS preventDefault on dragenter + dragover so the browser doesn't
  // paint the "no drop" (X) cursor. Validation happens at drop time — if the
  // payload isn't something we can handle, drop is a no-op.
  //
  // Only file drags are accepted: a tab being reordered (or any other payload)
  // must not light up the pane or show a "+" it can't honour — let it bubble to
  // the shell, which shows "none" for tab drags.
  function onHtml5DragEnter(e: React.DragEvent) {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setIsOverDrop(true);
  }
  function onHtml5DragOver(e: React.DragEvent) {
    if (!isFileDrag(e.dataTransfer)) { if (isOverDrop) setIsOverDrop(false); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!isOverDrop) setIsOverDrop(true);
  }
  function onHtml5DragLeave(e: React.DragEvent) {
    const rt = e.relatedTarget as Node | null;
    if (rt && rootRef.current?.contains(rt)) return;
    setIsOverDrop(false);
  }
  async function onHtml5Drop(e: React.DragEvent) {
    setIsOverDrop(false);
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    if (!active) return;
    const request = ++dropRequestRef.current;
    const expectedGeneration = session.generation;
    const stale = () => {
      const current = dropContextRef.current;
      return request !== dropRequestRef.current || expectedGeneration !== session.generation ||
        !current.active || current.id !== pane.id || current.path !== pane.path;
    };
    setDropError(null);
    try {
      const paths = await resolveDropPaths(e.dataTransfer);
      if (stale()) return;
      const path = paths[0];
      if (!path) { setDropError("놓은 항목에서 파일 경로를 찾지 못했습니다."); return; }
      // A folder has no viewer (it used to fall through to the hex dump). Folder panes
      // are where folders open; say so instead of showing a meaningless viewer.
      const folder = await invoke<boolean>("path_is_dir", { path }).then(value => value === true, () => false);
      if (stale()) return;
      if (folder) { setDropError(`폴더는 뷰어에서 열 수 없습니다: ${basename(path)} — 폴더 패널에서 여세요.`); return; }
      onSetPath(pane.id, path);
    } catch (error) {
      console.error("파일 드롭을 처리하지 못했습니다", error);
      if (!stale()) setDropError(`파일을 열지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const dropErrorBanner = dropError && <div className="view-drop-error" role="alert">{dropError}</div>;

  // Empty state: drop hint.
  if (!pane.path) {
    return (
      <div
        ref={rootRef}
        className={`view-pane ${isOverDrop ? "drop-target" : ""}`}
        onDragEnter={onHtml5DragEnter}
        onDragOver={onHtml5DragOver}
        onDragLeave={onHtml5DragLeave}
        onDrop={onHtml5Drop}
      >
        {dropErrorBanner}
        <div className="view-actions">
          <button
            className="fe-tb-btn pane-action-btn"
            title="패널 메뉴" aria-label="패널 메뉴" aria-haspopup="menu" aria-expanded={menuAnchor !== null}
            onClick={openMenu}
          >
            <span style={{ fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace', fontSize: 13, lineHeight: 1 }}>⋮</span>
          </button>
        </div>
        {linkBar}
        <div className="view-empty">
          <div className="view-empty-title">파일 미리보기</div>
          <div className="view-empty-hint">
            파일을 드래그해서 놓으세요
          </div>
          <div className="view-empty-sub">
            이미지 · 동영상 · PDF · 마크다운 · 텍스트
          </div>
        </div>
        {menuAnchor && (
          <PaneMenu x={menuAnchor.x} y={menuAnchor.y} align="right" label="패널 메뉴" ignore=".pane-action-btn" onClose={() => setMenuAnchor(null)}>
            <button
              className="pane-menu-item"
              role="menuitem"
              onClick={() => { setMenuAnchor(null); onReconfigure(pane.id); }}
            >
              ✕ 닫기
            </button>
          </PaneMenu>
        )}
      </div>
    );
  }

  // Loaded: route to appropriate viewer.
  return (
    <div
      ref={rootRef}
      className={`view-pane ${isOverDrop ? "drop-target" : ""}`}
      onDragOver={onHtml5DragOver}
      onDragLeave={onHtml5DragLeave}
      onDrop={onHtml5Drop}
    >
      {linkBar}
      {dropErrorBanner}
      <div className="view-titlebar">
        <span className="view-filename" title={pane.path}>{basename(pane.path)}</span>
        <span className="view-kind">{kind === "image" || kind === "video" ? "미디어" : kind === "text" ? "텍스트" : kind === "audio" ? "오디오" : kind}</span>
        {fileExt(seedPath) === "ogg" && (
          <button className="fe-tb-btn" title="OGG 오디오/영상 전환" onClick={() =>
            setMediaChoice({ path: seedPath, kind: kind === "audio" ? "video" : "audio" })}>
            {kind === "audio" ? "영상으로 보기" : "오디오로 보기"}
          </button>
        )}
        {/* Not a refresh: it empties the viewer back to the drop hint so another file
            can be dropped. Viewers here are read-only, so nothing unsaved is lost. */}
        <button
          className="fe-tb-btn pane-action-btn"
          title="뷰어 비우기 — 다른 파일을 놓을 수 있게 지금 파일을 닫습니다"
          aria-label="뷰어 비우기"
          onClick={() => onSetPath(pane.id, "")}
        >
          ⊘
        </button>
        <button
          className="fe-tb-btn pane-action-btn"
          title="패널 메뉴" aria-label="패널 메뉴" aria-haspopup="menu" aria-expanded={menuAnchor !== null}
          onClick={openMenu}
        >
          <span style={{ fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace', fontSize: 13, lineHeight: 1 }}>⋮</span>
        </button>
      </div>
      {/* 뷰어 본문을 포커스 가능하게 — 마크다운/텍스트/JSON/Hex 뷰어에는
          tabIndex 가 없어 PageDown·방향키 스크롤이 아예 불가능했다(휠만 동작).
          내부 뷰어가 자체 포커스를 갖는 경우(사진/영상)에는 그쪽이 우선한다. */}
      <div className="view-body" tabIndex={0} style={{ outline: "none" }}>
        <Suspense fallback={<div className="view-text-loading">로딩 중…</div>}>
        {kind === "html" && <HtmlViewer key={seedPath} path={seedPath} />}
        {(kind === "image" || kind === "video") && (
          <MediaViewer
            key={`${generation}:${seedPath}`}
            initialFile={seedPath}
            theme={theme}
            active={active}
            linkedPreview={Boolean(pane.previewSourceId)}
            // 뷰어에서 사진을 넘기면 패널 제목·저장 경로가 따라간다(리마운트 없이).
            onCurrentFileChange={reportCurrentFile}
          />
        )}
        {kind === "pdf" && (
          <PdfViewer key={pane.path} initialFile={pane.path} theme={theme} showTitleBar={false} viewerMode />
        )}
        {kind === "markdown" && (
          <MarkdownEditor
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
          />
        )}
        {kind === "json" && (
          <JsonViewer
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
          />
        )}
        {kind === "xlsx" && (
          <DocumentGate key={pane.path} path={pane.path} kind="xlsx" theme={theme}>
          <XlsxViewer
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
          />
          </DocumentGate>
        )}
        {kind === "hwp" && (
          <HwpViewer
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
          />
        )}
        {kind === "docx" && (
          <DocxViewer
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
            onOpenExternal={(path) => invoke("open_item", { path })}
          />
        )}
        {kind === "pptx" && (
          <PptxViewer
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
            onOpenExternal={(path) => invoke("open_item", { path })}
          />
        )}
        {kind === "audio" && (
          <AudioViewer
            active={active}
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
          />
        )}
        {kind === "font" && (
          <FontFileViewer
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
          />
        )}
        {kind === "archive" && (
          <ArchiveFileViewer
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
            onOpenExternal={(path) => invoke("open_item", { path })}
          />
        )}
        {kind === "model" && (
          <ModelViewer
            active={active}
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
          />
        )}
        {kind === "sqlite" && (
          <DocumentGate key={pane.path} path={pane.path} kind="sqlite" theme={theme}>
          <SqliteViewer
            key={pane.path}
            initialFile={pane.path}
            theme={theme}
            showTitleBar={false}
            viewerMode
          />
          </DocumentGate>
        )}
        {kind === "text" && (
          <div className="view-text-wrap">
            {textError && <div className="view-text-error">{textError}</div>}
            {textContent === null && !textError && <div className="view-text-loading">로딩 중…</div>}
            {textContent !== null && (() => {
              const ext = fileExt(pane.path);
              // ".txt" / ".log" files that *look like* Markdown are rendered
              // as Markdown directly — README-style notes saved with a .txt
              // extension show up formatted instead of as a code wall.
              if (shouldRenderAsMarkdown(ext, textContent)) {
                return (
                  <MarkdownEditor
                    key={pane.path}
                    initialContent={textContent}
                    theme={theme}
                    showTitleBar={false}
                    viewerMode
                  />
                );
              }
              // Otherwise wrap in a fenced code block with a language hint —
              // markdown-lib's highlight.js picks it up for ini/json/ts/etc.
              const lang = TEXT_EXT_TO_LANG[ext] ?? "";
              const plain = lang !== "" && textContent.length > TEXT_HIGHLIGHT_MAX_CHARS;
              const wrapped = `\`\`\`${plain ? "" : lang}\n${textContent}\n\`\`\``;
              return (<>
                {plain && <div className="view-text-error">큰 파일이라 색 입히기를 생략했어요</div>}
                <MarkdownEditor
                  key={pane.path}
                  initialContent={wrapped}
                  theme={theme}
                  showTitleBar={false}
                  viewerMode
                />
              </>);
            })()}
          </div>
        )}
        {kind === "legacy-office" && (
          <div className="view-unknown">
            <div>이 문서 형식(.doc/.ppt/.rtf/.odt 등)은 미리보기를 지원하지 않아요.</div>
            <div className="view-unknown-meta" title={pane.path}>{basename(pane.path)}</div>
            <button
              className="view-unknown-btn"
              onClick={() => invoke("open_item", { path: pane.path }).catch(console.error)}
            >
              PowerPoint·Word 등 시스템 앱으로 열기
            </button>
          </div>
        )}
        {kind === "unknown" && (
          <HexViewer key={pane.path} filePath={pane.path} theme={theme} />
        )}
        </Suspense>
      </div>
      {menuAnchor && (
        <PaneMenu x={menuAnchor.x} y={menuAnchor.y} align="right" label="패널 메뉴" ignore=".pane-action-btn" onClose={() => setMenuAnchor(null)}>
          <button
            className="pane-menu-item"
            role="menuitem"
            onClick={() => { setMenuAnchor(null); onReconfigure(pane.id); }}
          >
            ✕ 닫기
          </button>
        </PaneMenu>
      )}
    </div>
  );
}

// Suppress unused import warning — convertFileSrc may be needed when we
// drop the lib wrappers and render <img>/<video> directly. Kept for parity.
void convertFileSrc;
