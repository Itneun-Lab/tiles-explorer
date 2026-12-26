import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as dialogOpen } from "@tauri-apps/plugin-dialog";
import TitleBar from "./TitleBar";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

interface ArchiveEntry {
  name: string;
  size: number;
  compressedSize: number;
  isDir: boolean;
  modifiedMs: number;
}

export interface ArchiveViewerProps {
  initialFile?: string;
  theme?: Theme;
  onThemeChange?: (t: Theme) => void;
  showTitleBar?: boolean;
}

const THEME_KEY = "ar-theme";

function readTheme(): Theme {
  try { return (localStorage.getItem(THEME_KEY) as Theme) ?? "dark"; } catch { return "dark"; }
}

function fmtSize(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`;
  return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtDate(ms: number): string {
  if (ms === 0) return "—";
  return new Date(ms).toLocaleString("ko-KR");
}

type SortField = "name" | "size" | "compressedSize" | "modifiedMs";

export default function ArchiveViewer({
  initialFile,
  theme: themeProp,
  onThemeChange,
  showTitleBar = true,
}: ArchiveViewerProps) {
  const [theme, setTheme] = useState<Theme>(themeProp ?? readTheme);
  const [filePath, setFilePath] = useState<string>(initialFile ?? "");
  const [entries, setEntries] = useState<ArchiveEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SortField>("name");
  const [sortAsc, setSortAsc] = useState(true);
  // 수동 윈도잉 — 큰 아카이브에서 정렬 클릭마다 전체 테이블을 다시 그리지
  // 않도록 보이는 행 + 위/아래 스페이서만 렌더. 행높이는 첫 행에서 실측.
  const wrapRef = useRef<HTMLDivElement>(null);
  const [rowH, setRowH] = useState(31);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(600);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    // Hidden (a background tab) measures 0: keep the rows, or the tab returns with an empty list for a frame.
    const ro = new ResizeObserver(() => { if (el.clientHeight) setViewportH(el.clientHeight); });
    ro.observe(el);
    setViewportH(el.clientHeight);
    return () => ro.disconnect();
    // wrap 은 entries 가 생겨야 마운트되므로 entries 변경 시 재관찰.
  }, [entries]);

  const handleThemeChange = useCallback((t: Theme) => {
    setTheme(t);
    try { localStorage.setItem(THEME_KEY, t); } catch {}
    onThemeChange?.(t);
  }, [onThemeChange]);

  const openArchive = async () => {
    const selected = await dialogOpen({
      multiple: false,
      filters: [{ name: "압축 파일", extensions: ["zip", "jar"] }],
    });
    if (!selected || typeof selected !== "string") return;
    setLoading(true);
    setError(null);
    try {
      const result = await invoke<ArchiveEntry[]>("list_zip", { path: selected });
      setFilePath(selected);
      setEntries(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const extractAll = async () => {
    if (!filePath) return;
    const selected = await dialogOpen({ directory: true, multiple: false });
    if (!selected || typeof selected !== "string") return;
    setLoading(true);
    try {
      const count = await invoke<number>("extract_zip", { archive: filePath, dest: selected });
      alert(`${count}개 항목을 추출했습니다.`);
    } catch (e) {
      alert(`추출 실패: ${e}`);
    } finally {
      setLoading(false);
    }
  };

  const sorted = useMemo(() => {
    const arr = [...entries];
    arr.sort((a, b) => {
      let diff = 0;
      if (sortBy === "name") diff = a.name.localeCompare(b.name);
      else if (sortBy === "size") diff = a.size - b.size;
      else if (sortBy === "compressedSize") diff = a.compressedSize - b.compressedSize;
      else if (sortBy === "modifiedMs") diff = a.modifiedMs - b.modifiedMs;
      return sortAsc ? diff : -diff;
    });
    return arr;
  }, [entries, sortBy, sortAsc]);

  const handleSort = (f: SortField) => {
    if (sortBy === f) setSortAsc((v) => !v);
    else { setSortBy(f); setSortAsc(true); }
  };

  const totalSize = entries.reduce((s, e) => s + e.size, 0);
  const totalCompressed = entries.reduce((s, e) => s + e.compressedSize, 0);
  const ratio = totalSize > 0 ? (totalCompressed / totalSize) * 100 : 0;

  return (
    <div className="app-container" data-theme={theme}>
      {showTitleBar && <TitleBar />}

      <div className="ar-toolbar">
        <button className="ar-tb-btn ar-primary" onClick={openArchive}>📦 열기</button>
        <button className="ar-tb-btn" disabled={!filePath} onClick={extractAll}>📁 전체 추출…</button>

        <div className="ar-tb-spacer" />

        {entries.length > 0 && (
          <span className="ar-tb-info">{entries.length}개 항목</span>
        )}

        <button
          className="ar-tb-btn"
          onClick={() => handleThemeChange(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? "☀" : "🌙"}
        </button>
      </div>

      {loading && <div className="ar-progress" style={{ width: "100%" }} />}

      {!filePath ? (
        <div className="ar-empty">
          <div className="ar-empty-icon">📦</div>
          <div>{error || "ZIP 파일을 열어주세요"}</div>
          <button className="ar-tb-btn ar-primary" onClick={openArchive}>파일 열기</button>
        </div>
      ) : entries.length === 0 && !loading ? (
        <div className="ar-empty">
          <div className="ar-empty-icon">📭</div>
          <div>비어있거나 읽을 수 없는 압축 파일</div>
        </div>
      ) : (
        <div
          className="ar-table-wrap"
          ref={wrapRef}
          onScroll={(e) => setScrollTop((e.target as HTMLElement).scrollTop)}
        >
          <table className="ar-table">
            <thead>
              <tr>
                <th onClick={() => handleSort("name")}>
                  이름 {sortBy === "name" ? (sortAsc ? "↑" : "↓") : ""}
                </th>
                <th onClick={() => handleSort("size")}>
                  원본 크기 {sortBy === "size" ? (sortAsc ? "↑" : "↓") : ""}
                </th>
                <th onClick={() => handleSort("compressedSize")}>
                  압축 크기 {sortBy === "compressedSize" ? (sortAsc ? "↑" : "↓") : ""}
                </th>
                <th>비율</th>
                <th onClick={() => handleSort("modifiedMs")}>
                  수정일 {sortBy === "modifiedMs" ? (sortAsc ? "↑" : "↓") : ""}
                </th>
              </tr>
            </thead>
            <tbody>
              {(() => {
                const start = Math.max(0, Math.floor(scrollTop / rowH) - 10);
                const end = Math.min(sorted.length, Math.ceil((scrollTop + viewportH) / rowH) + 10);
                return (
                  <>
                    {start > 0 && <tr aria-hidden="true" style={{ height: start * rowH }} />}
                    {sorted.slice(start, end).map((e, i) => (
                      <tr
                        key={start + i}
                        ref={i === 0 ? (el) => {
                          // 행높이 실측 — 스페이서가 실제와 어긋나면 스크롤이 밀린다.
                          if (el && el.offsetHeight > 0 && el.offsetHeight !== rowH) setRowH(el.offsetHeight);
                        } : undefined}
                      >
                        <td>
                          <span className="ar-icon">{e.isDir ? "📁" : "📄"}</span> {e.name}
                        </td>
                        <td>{e.isDir ? "—" : fmtSize(e.size)}</td>
                        <td>{e.isDir ? "—" : fmtSize(e.compressedSize)}</td>
                        <td>
                          {e.isDir || e.size === 0
                            ? "—"
                            : `${((e.compressedSize / e.size) * 100).toFixed(1)}%`}
                        </td>
                        <td>{fmtDate(e.modifiedMs)}</td>
                      </tr>
                    ))}
                    {end < sorted.length && (
                      <tr aria-hidden="true" style={{ height: (sorted.length - end) * rowH }} />
                    )}
                  </>
                );
              })()}
            </tbody>
          </table>
        </div>
      )}

      {filePath && (
        <div className="ar-status">
          <span>{filePath}</span>
          {entries.length > 0 && (
            <>
              <span>·</span>
              <span>원본 {fmtSize(totalSize)}</span>
              <span>·</span>
              <span>압축 {fmtSize(totalCompressed)}</span>
              <span>·</span>
              <span>{ratio.toFixed(1)}%</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
