import { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { Archive } from "libarchive.js";
import { loadListing, sortEntries, type Entry, type Listing, type NativeListing } from "../lib/archiveListing";
import { fetchFileBytes } from "../../../file-domain/fileBytes";

/** Worker bundle path. The host app is responsible for placing
 *  `worker-bundle.js` + `libarchive.wasm` (siblings) under this URL — a
 *  Vite plugin copies them from `libarchive.js/dist/` into `public/` so
 *  they ship together. The `?url` import trick can't be used because the
 *  worker fetches the WASM via a runtime-relative path that Vite would
 *  hash apart from the worker. Hosts can override via `setWorkerUrl()`. */
let workerUrl = "/libarchive/worker-bundle.js";

export function setWorkerUrl(url: string): void {
  workerUrl = url;
}

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface ArchiveFileViewerProps {
  /** Absolute path to an archive. Supported by libarchive.js: zip, jar,
   *  7z, rar (v4 + v5), tar, tar.gz, tar.bz2, gz, bz2, lzma. */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  viewerMode?: boolean;
  /** Opens the file in the system's default app. When given, an archive too
   *  large for the viewer offers it as a button. */
  onOpenExternal?: (path: string) => Promise<unknown>;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtDate(ms: number): string {
  if (!ms) return "—";
  try { return new Date(ms).toLocaleString("ko-KR"); } catch { return "—"; }
}

/** Map a file extension to an emoji icon. Emoji-based icons keep us free of
 *  any icon-font dependency while still giving each file type a quick
 *  visual cue. Folder gets its own override in the row rendering. */
const ICON_BY_EXT: Record<string, string> = {
  // images
  jpg: "🖼️", jpeg: "🖼️", png: "🖼️", gif: "🖼️", webp: "🖼️", bmp: "🖼️",
  tiff: "🖼️", tif: "🖼️", ico: "🖼️", svg: "🎨", heic: "🖼️", heif: "🖼️",
  avif: "🖼️", psd: "🎨", ai: "🎨", xcf: "🎨", sketch: "🎨", fig: "🎨",
  // video (`.ts` intentionally omitted — far more often TypeScript than MPEG-TS)
  mp4: "🎬", webm: "🎬", mov: "🎬", m4v: "🎬", avi: "🎬", mkv: "🎬",
  flv: "🎬", wmv: "🎬", "3gp": "🎬",
  // audio
  mp3: "🎵", wav: "🎵", flac: "🎵", ogg: "🎵", oga: "🎵", m4a: "🎵",
  aac: "🎵", opus: "🎵", weba: "🎵", wma: "🎵", mid: "🎵", midi: "🎵",
  // documents
  pdf: "📕", doc: "📘", docx: "📘", odt: "📘", rtf: "📘",
  xls: "📗", xlsx: "📗", xlsm: "📗", xlsb: "📗", ods: "📗", csv: "📗", tsv: "📗",
  ppt: "📙", pptx: "📙", odp: "📙",
  hwp: "📒", hwpx: "📒",
  md: "📝", markdown: "📝", txt: "📝", log: "📝", rst: "📝", adoc: "📝",
  epub: "📚", mobi: "📚", azw3: "📚",
  // data / config
  json: "🗂️", jsonc: "🗂️", jsonl: "🗂️", json5: "🗂️",
  yaml: "🗂️", yml: "🗂️", toml: "🗂️", xml: "🗂️", ini: "🗂️", cfg: "🗂️", conf: "🗂️",
  plist: "🗂️", properties: "🗂️",
  env: "🔐", pem: "🔐", key: "🔐", crt: "🔐", cer: "🔐", p12: "🔐", pfx: "🔐",
  // code — generic
  ts: "📄", tsx: "📄", js: "📄", jsx: "📄", mjs: "📄", cjs: "📄",
  rs: "🦀", go: "🐹", py: "🐍", rb: "💎", java: "☕",
  c: "📄", h: "📄", cpp: "📄", hpp: "📄", cc: "📄", cs: "📄", fs: "📄", vb: "📄",
  kt: "📄", swift: "📄", php: "📄", sh: "📄", bash: "📄", zsh: "📄",
  bat: "📄", cmd: "📄", ps1: "📄", psm1: "📄",
  sql: "📄", dart: "📄", lua: "📄", r: "📄", pl: "📄", perl: "📄",
  scala: "📄", clj: "📄", cljs: "📄", elm: "📄", ex: "📄", exs: "📄",
  hs: "📄", erl: "📄", ml: "📄", nim: "📄", zig: "📄", v: "📄",
  vue: "📄", svelte: "📄", astro: "📄",
  ipynb: "📓",
  proto: "📄", graphql: "📄", gql: "📄",
  tf: "📄", tfvars: "📄",
  // web
  html: "🌐", htm: "🌐", xhtml: "🌐",
  css: "🎨", scss: "🎨", sass: "🎨", less: "🎨", stylus: "🎨",
  // .NET / VS solution & project files
  sln: "🟣", csproj: "🟣", vbproj: "🟣", fsproj: "🟣", vcxproj: "🟣",
  vcproj: "🟣", proj: "🟣", props: "🟣", targets: "🟣",
  suo: "🟣", user: "🟣",
  nuspec: "📦", nupkg: "📦",
  // build / package
  gradle: "🐘", pom: "🐘",
  lock: "🔒",
  // fonts
  ttf: "🔤", otf: "🔤", woff: "🔤", woff2: "🔤", eot: "🔤",
  // archives
  zip: "🗜️", jar: "🗜️", "7z": "🗜️", rar: "🗜️", tar: "🗜️",
  tgz: "🗜️", tbz: "🗜️", tbz2: "🗜️", txz: "🗜️",
  gz: "🗜️", bz2: "🗜️", xz: "🗜️", lzma: "🗜️",
  // executables / packages
  exe: "⚙️", dll: "⚙️", so: "⚙️", dylib: "⚙️", app: "⚙️", appx: "⚙️",
  msi: "📦", deb: "📦", rpm: "📦", apk: "📦", ipa: "📦", dmg: "📦", iso: "📦",
  // 3D / CAD
  obj: "🧊", fbx: "🧊", gltf: "🧊", glb: "🧊", stl: "🧊", "3ds": "🧊",
  blend: "🧊", dwg: "🧊", dxf: "🧊",
};

/** Some files identify by exact filename (no extension or special name). */
const ICON_BY_FILENAME: Record<string, string> = {
  dockerfile: "🐳",
  "docker-compose.yml": "🐳",
  "docker-compose.yaml": "🐳",
  ".dockerignore": "🐳",
  makefile: "🔨",
  "cmakelists.txt": "🔨",
  rakefile: "🔨",
  "package.json": "📦",
  "package-lock.json": "🔒",
  "yarn.lock": "🔒",
  "pnpm-lock.yaml": "🔒",
  "bun.lockb": "🔒",
  "cargo.toml": "🦀",
  "cargo.lock": "🦀",
  "pyproject.toml": "🐍",
  "requirements.txt": "🐍",
  "pipfile": "🐍",
  "pipfile.lock": "🐍",
  "gemfile": "💎",
  "gemfile.lock": "💎",
  "build.gradle": "🐘",
  "build.gradle.kts": "🐘",
  "pom.xml": "🐘",
  "go.mod": "🐹",
  "go.sum": "🐹",
  ".gitignore": "🌿",
  ".gitattributes": "🌿",
  ".gitmodules": "🌿",
  ".editorconfig": "⚙️",
  ".prettierrc": "🎨",
  ".eslintrc": "✅",
  ".eslintrc.json": "✅",
  ".eslintrc.js": "✅",
  ".npmrc": "📦",
  ".nvmrc": "📦",
  "license": "📜",
  "license.md": "📜",
  "license.txt": "📜",
  "readme": "📖",
  "readme.md": "📖",
  "readme.txt": "📖",
  "changelog.md": "📋",
  "tsconfig.json": "📄",
};

function iconFor(name: string, isDir: boolean): string {
  if (isDir) return "📁";
  // Extract just the basename for filename-match (path strips for nested entries).
  const base = name.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() ?? "";
  const byName = ICON_BY_FILENAME[base];
  if (byName) return byName;
  // tsconfig.something.json variant → still TypeScript config
  if (base.startsWith("tsconfig.") && base.endsWith(".json")) return "📄";
  const m = base.match(/\.([^./\\]+)$/);
  const ext = m?.[1] ?? "";
  return ICON_BY_EXT[ext] ?? "📄";
}

// Initialize the WASM worker exactly once per page lifetime.
let archiveInited = false;
function ensureArchive(): void {
  if (archiveInited) return;
  Archive.init({ workerUrl });
  archiveInited = true;
}

/** libarchive.js path (7z, RAR, TAR…): the whole file goes into memory, so
 *  loadListing only calls this for a file of known size within the limit. */
async function readWhole(initialFile: string, log: (stage: string) => void, cancelled: () => boolean): Promise<Listing> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  // Surface hangs that go past 30s — without this the spinner spins forever.
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error("30초 내에 응답이 없습니다. worker-bundle.js, libarchive.wasm 로드 상태를 확인해 주세요.")), 30000);
  });
  const work = (async (): Promise<Listing> => {
    log("WASM 초기화");
    ensureArchive();
    log("파일 읽기");
    const buf = await fetchFileBytes(convertFileSrc(initialFile));
    if (cancelled()) return { entries: [], encrypted: false };
    log(`아카이브 파싱 (${(buf.byteLength / 1024 / 1024).toFixed(1)} MB)`);
    const filename = initialFile.split(/[\\/]/).pop() ?? "archive";
    // libarchive.js wants a File-like (Blob with name + lastModified).
    const file = new File([buf], filename, { lastModified: Date.now() });
    const reader = await Archive.open(file);
    try {
      log("암호화 검사");
      // Even encrypted archives list metadata; only extraction needs the password.
      const encrypted = (await reader.hasEncryptedData()) === true;
      log("파일 목록 추출");
      const arr = await reader.getFilesArray();
      // `arr` shape: [{file: CompressedFile, path: string}].
      const list: Entry[] = arr.map((e) => {
        const f = (e as { file: { name: string; size: number; lastModified?: number } }).file;
        const path = (e as { path: string }).path ?? "";
        const fullName = path ? `${path}${f.name}` : f.name;
        const isDir = fullName.endsWith("/") || f.size === 0 && f.name.endsWith("/");
        return { name: fullName, size: f.size, isDir, lastModified: f.lastModified ?? 0 };
      });
      return { entries: sortEntries(list), encrypted };
    } finally {
      // Always terminate the worker — keeps memory bounded when the user
      // hops between archive files.
      try { await reader.close(); } catch { /* worker already gone */ }
    }
  })();
  try { return await Promise.race([work, timeout]); }
  finally { clearTimeout(timeoutId); }
}

export default function ArchiveFileViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
  onOpenExternal,
}: ArchiveFileViewerProps) {
  const theme: Theme = themeProp ?? "dark";
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [encrypted, setEncrypted] = useState<boolean>(false);

  const [stage, setStage] = useState<string>("");
  const stageRef = useRef<string>("");
  // 수동 윈도잉 — 수만 항목 아카이브에서 필터 타이핑마다 전체 목록 DOM 을
  // 다시 그리지 않도록, 고정 행높이 기준으로 보이는 범위만 렌더한다.
  const AF_ROW_H = 26;
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(600);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    // Hidden (a background tab) measures 0: keep the rows, or the tab returns with an empty list for a frame.
    const ro = new ResizeObserver(() => { if (el.clientHeight) setViewportH(el.clientHeight); });
    ro.observe(el);
    setViewportH(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  // 필터가 바뀌면 목록이 줄어 scrollTop 이 범위를 벗어날 수 있다 — 맨 위로.
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
    setScrollTop(0);
  }, [filter]);

  useEffect(() => {
    if (!initialFile) return;
    let cancelled = false;
    setEntries(null);
    setError(null);
    setTooLarge(false);
    setOpenError(null);
    setEncrypted(false);
    setStage("초기화 중…");
    stageRef.current = "초기화 중…";
    (async () => {
      const log = (msg: string) => {
        if (cancelled) return;
        stageRef.current = msg;
        setStage(msg);
        // eslint-disable-next-line no-console
        console.log("[archive]", msg);
      };
      try {
        const listing = await loadListing(initialFile, {
          invoke: (command, args) => invoke<NativeListing>(command, args),
          readWhole: path => readWhole(path, log, () => cancelled),
          log,
        });
        if (!cancelled) {
          setEncrypted(listing.encrypted);
          setEntries(listing.entries);
          setStage("");
        }
      } catch (err) {
        if (!cancelled) {
          // eslint-disable-next-line no-console
          console.error("[archive] failure:", err);
          const message = err instanceof Error ? err.message : String(err);
          const large = err instanceof Error && err.name === "ArchiveTooLargeError";
          setTooLarge(large);
          setError(large ? message : `압축 파일 읽기 실패: ${message}`);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [initialFile]);

  const filtered = useMemo(() => {
    if (!entries) return null;
    if (!filter.trim()) return entries;
    const q = filter.toLowerCase();
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, filter]);

  const summary = useMemo(() => {
    if (!entries) return "";
    const files = entries.filter((e) => !e.isDir);
    const total = files.reduce((s, e) => s + e.size, 0);
    return `${files.length}개 파일 · ${fmtBytes(total)}${encrypted ? " · 🔒 암호화됨" : ""}`;
  }, [entries, encrypted]);

  const filename = initialFile?.split(/[\\/]/).pop();
  const openExternal = () => {
    if (!initialFile || !onOpenExternal) return;
    setOpenError(null);
    onOpenExternal(initialFile).catch(err => setOpenError(`시스템 앱으로 열지 못했습니다: ${err instanceof Error ? err.message : String(err)}`));
  };

  return (
    <div className={`af-root${viewerMode ? " af-viewer-mode" : ""}`} data-theme={theme}>
      {showTitleBar && (
        <div className="af-titlebar">ARCHIVE {filename && `· ${filename}`}</div>
      )}
      {entries && <div className="af-summary">{summary}</div>}
      {entries && (
        <div className="af-search">
          <input
            placeholder="파일명 필터…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      )}
      <div
        className="af-list"
        ref={listRef}
        onScroll={(e) => setScrollTop((e.target as HTMLElement).scrollTop)}
      >
        {!entries && !error && <div className="af-loading">읽는 중… {stage && `(${stage})`}</div>}
        {error && <div className="af-error">{error}</div>}
        {tooLarge && onOpenExternal && (
          <div className="af-error-actions">
            <button type="button" onClick={openExternal}>시스템 앱으로 열기</button>
            {openError && <div className="af-error" role="alert">{openError}</div>}
          </div>
        )}
        {entries && filtered && (
          <>
            <div className="af-row af-head">
              <div className="af-name">이름</div>
              <div className="af-size">크기</div>
              <div className="af-date">수정 시각</div>
            </div>
            {filtered.length === 0 && <div className="af-empty">일치하는 항목이 없습니다.</div>}
            {(() => {
              const start = Math.max(0, Math.floor(scrollTop / AF_ROW_H) - 10);
              const end = Math.min(filtered.length, Math.ceil((scrollTop + viewportH) / AF_ROW_H) + 10);
              return (
                <div style={{ height: filtered.length * AF_ROW_H, position: "relative" }}>
                  <div style={{ position: "absolute", top: start * AF_ROW_H, left: 0, right: 0 }}>
                    {filtered.slice(start, end).map((e, i) => (
                      <div key={start + i} className="af-row">
                        <div className={`af-name${e.isDir ? " af-dir" : ""}`} title={e.name}>
                          <span className="af-icon">{iconFor(e.name, e.isDir)}</span>
                          <span>{e.name}</span>
                        </div>
                        <div className="af-size">{e.isDir ? "" : fmtBytes(e.size)}</div>
                        <div className="af-date">{fmtDate(e.lastModified)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}
          </>
        )}
      </div>
    </div>
  );
}
