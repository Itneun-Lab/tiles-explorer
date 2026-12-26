import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "react";
import { useVirtualizer, observeElementRect, measureElement } from "@tanstack/react-virtual";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { fetchFileBytes } from "../../../file-domain/fileBytes";
import { formatFromExtension, parseData, type DataFormat } from "../parsers";

/** Above this many characters the viewer opens with only the top level expanded. A 36 MB file
 *  fully expanded is 2.5 million rows; listing them froze the page for about a second. */
export const LARGE_DOCUMENT_CHARS = 1024 * 1024;

/**
 * The file's text. Read through the asset URL in 1000 KiB ranges (fileBytes.ts): one large IPC
 * reply was copied on the app's window thread (0.3-0.4 s for 45 MB, the whole app waited) and
 * decoded from JSON once more on the page. `read_file` stays the fallback - for hosts without the
 * asset protocol, and so missing files and non-UTF-8 text report the same errors as before.
 */
async function readTextFile(path: string, signal: AbortSignal): Promise<string> {
  let bytes: ArrayBuffer | null = null;
  try {
    bytes = await fetchFileBytes(convertFileSrc(path), { signal });
  } catch (err) {
    if (signal.aborted) throw err;
  }
  if (bytes) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      // Not UTF-8: let read_file give its usual error.
    }
  }
  return invoke<string>("read_file", { path });
}

// A hidden tab (display:none) reports a 0x0 scroll element. Ignoring that keeps the
// rendered rows, so showing the tab again doesn't paint an empty list for a frame.
const observeShownRect: typeof observeElementRect = (instance, cb) =>
  observeElementRect(instance, rect => { if (rect.width > 0 || rect.height > 0) cb(rect); });
// The rows of a hidden tab measure 0 high as well. Taking that as their size made every row fit the
// kept viewport, so the whole document was rendered and measured again in a loop until React gave up
// ("Maximum update depth exceeded") and the window went blank. A row that measures 0 keeps its size.
const measureShownRow: typeof measureElement = (element, entry, instance) => {
  const size = measureElement(element, entry, instance);
  if (size > 0) return size;
  const index = instance.indexFromElement(element);
  return instance.measurementsCache[index]?.size ?? instance.options.estimateSize(index);
};

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface JsonViewerProps {
  /** Absolute path to a structured-data file. Format is auto-detected from
   *  the file extension (`.json`, `.jsonc`, `.jsonl`, `.json5`, `.yaml`,
   *  `.yml`, `.toml`, `.ini`, `.cfg`, `.conf`). Read via markdown-lib's
   *  `read_file` command which the host app already registers. */
  initialFile?: string;
  /** Raw text — bypasses file read. Pair with `format` when the format
   *  can't be inferred (defaults to JSON). */
  initialContent?: string;
  /** Format override. When `initialFile` is set this defaults to the
   *  extension; otherwise it defaults to JSON. */
  format?: DataFormat;
  theme?: Theme;
  showTitleBar?: boolean;
  /** Embedded mode — hides the toolbar (search lives in keyboard shortcut
   *  Ctrl+F instead). Host fully owns chrome. */
  viewerMode?: boolean;
}

/** One parsed value with its path. Made only for the rows being listed: building a node (and a
 *  path string) for every value of a large file up front took longer than parsing it. Containers
 *  keep the parsed object and list their children when opened. */
type Node =
  | { kind: "object"; value: Record<string, unknown>; path: string }
  | { kind: "array"; value: unknown[]; path: string }
  | { kind: "string"; value: string; path: string }
  | { kind: "number"; value: number; path: string }
  | { kind: "boolean"; value: boolean; path: string }
  | { kind: "null"; path: string };

function toNode(value: unknown, path: string): Node {
  if (value === null) return { kind: "null", path };
  if (typeof value === "string") return { kind: "string", value, path };
  if (typeof value === "number") return { kind: "number", value, path };
  if (typeof value === "boolean") return { kind: "boolean", value, path };
  if (Array.isArray(value)) return { kind: "array", value, path };
  if (typeof value === "object") return { kind: "object", value: value as Record<string, unknown>, path };
  // Fallback for undefined / function etc. — encode as a string for display
  return { kind: "string", value: String(value), path };
}

function childPath(parent: string, key: string | number): string {
  return typeof key === "number" ? `${parent}[${key}]` : parent ? `${parent}.${key}` : key;
}

/** Quick test: does this value (or any descendant) match the search term?
 *  Used to decide whether collapsed branches should auto-expand to reveal
 *  a hit. Case-insensitive substring against key OR string value. */
function valueMatches(value: unknown, needle: string): boolean {
  if (value === null) return "null".includes(needle);
  if (Array.isArray(value)) return value.some((v) => valueMatches(v, needle));
  switch (typeof value) {
    case "object":
      return Object.entries(value as Record<string, unknown>).some(
        ([k, v]) => k.toLowerCase().includes(needle) || valueMatches(v, needle),
      );
    case "string":
      return value.toLowerCase().includes(needle);
    case "number":
    case "boolean":
      return String(value).includes(needle);
    default:
      return String(value).toLowerCase().includes(needle);
  }
}

function nodeMatches(node: Extract<Node, { kind: "object" | "array" }>, q: string): boolean {
  return !!q && valueMatches(node.value, q.toLowerCase());
}

/** Which containers are folded. `autoDepth`: containers at this depth or deeper start folded
 *  (null: none). `collapsed` / `expanded` record what the user folded or opened by hand. */
interface FoldState {
  autoDepth: number | null;
  collapsed: Set<string>;
  expanded: Set<string>;
}

function isFolded(fold: FoldState, path: string, depth: number): boolean {
  if (fold.collapsed.has(path)) return true;
  return fold.autoDepth !== null && depth >= fold.autoDepth && !fold.expanded.has(path);
}

// ---------------------------------------------------------------------------
// Flat list model
// ---------------------------------------------------------------------------

/** A single rendered row in the virtualised list. */
type FlatRow =
  | {
      kind: "object-open" | "array-open";
      node: Extract<Node, { kind: "object" | "array" }>;
      label: string;
      depth: number;
      isCollapsed: boolean;
      childCount: number;
    }
  | {
      kind: "object-close" | "array-close";
      path: string;
      depth: number;
    }
  | {
      kind: "leaf";
      node: Extract<Node, { kind: "string" | "number" | "boolean" | "null" }>;
      label: string;
      depth: number;
    };

/** Build the flat, visible list of rows by walking the AST.
 *  Collapsed nodes produce a single "open" row (summary inline); their
 *  children and the matching "close" row are skipped entirely. */
function buildFlatList(
  node: Node,
  label: string,
  depth: number,
  fold: FoldState,
  query: string,
  rows: FlatRow[],
): void {
  if (node.kind === "object") {
    // A node is collapsed only if it is folded AND the subtree
    // contains no search hit (search hits force auto-expand).
    const keys = Object.keys(node.value);
    const isCollapsed =
      isFolded(fold, node.path, depth) && !nodeMatches(node, query);
    rows.push({
      kind: "object-open",
      node,
      label,
      depth,
      isCollapsed,
      childCount: keys.length,
    });
    if (!isCollapsed) {
      for (const k of keys) {
        buildFlatList(toNode(node.value[k], childPath(node.path, k)), k, depth + 1, fold, query, rows);
      }
      rows.push({ kind: "object-close", path: node.path, depth });
    }
    return;
  }

  if (node.kind === "array") {
    const isCollapsed =
      isFolded(fold, node.path, depth) && !nodeMatches(node, query);
    rows.push({
      kind: "array-open",
      node,
      label,
      depth,
      isCollapsed,
      childCount: node.value.length,
    });
    if (!isCollapsed) {
      node.value.forEach((v, i) => {
        buildFlatList(toNode(v, childPath(node.path, i)), String(i), depth + 1, fold, query, rows);
      });
      rows.push({ kind: "array-close", path: node.path, depth });
    }
    return;
  }

  // Primitive leaf
  rows.push({ kind: "leaf", node, label, depth });
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

const INDENT_PX = 18;
/** Estimated row height in px — used by the virtualizer for initial sizing. */
const ROW_HEIGHT = 22;

export default function JsonViewer({
  initialFile,
  initialContent,
  format,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
}: JsonViewerProps) {
  const theme: Theme = themeProp ?? "dark";
  const [raw, setRaw] = useState<string | null>(initialContent ?? null);
  const [fileError, setFileError] = useState<string | null>(null);
  // undefined autoDepth: follow the document size (see LARGE_DOCUMENT_CHARS) until the user
  // expands or collapses everything.
  const [foldChoice, setFoldChoice] = useState<{ autoDepth?: number | null; collapsed: Set<string>; expanded: Set<string> }>(
    () => ({ collapsed: new Set(), expanded: new Set() }),
  );
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Load file when initialFile changes. Reuses markdown-lib's `read_file`
  // command (already registered by the host).
  useEffect(() => {
    if (!initialFile) return;
    let cancelled = false;
    const abort = new AbortController();
    readTextFile(initialFile, abort.signal)
      .then((text) => {
        if (!cancelled) {
          setRaw(text);
          setFileError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setFileError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
      abort.abort();
    };
  }, [initialFile]);

  // Resolve format: explicit prop wins; otherwise infer from extension; default JSON.
  const ext = useMemo(() => {
    if (!initialFile) return undefined;
    return initialFile.toLowerCase().split(/[\\/]/).pop()?.split(".").pop();
  }, [initialFile]);
  const resolvedFormat: DataFormat =
    format ?? (ext ? (formatFromExtension(ext) ?? "json") : "json");

  // Parse + build AST once per content / format change.
  // Returns { ast, parseError } — NO state setter called inside useMemo.
  const { ast, parseError } = useMemo<{
    ast: Node | null;
    parseError: string | null;
  }>(() => {
    if (raw === null) return { ast: null, parseError: null };
    try {
      const parsed = parseData(resolvedFormat, raw, ext);
      return { ast: toNode(parsed, ""), parseError: null };
    } catch (err) {
      const label = resolvedFormat.toUpperCase();
      return {
        ast: null,
        parseError: `${label} 파싱 오류: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }, [raw, resolvedFormat, ext]);

  // Combine file-load error and parse error into a single display error.
  const error = fileError ?? parseError;

  // Build the flat list of visible rows whenever AST, collapsed state, or
  // query changes. This is O(visible nodes) — collapsed subtrees are skipped.
  const large = raw !== null && raw.length > LARGE_DOCUMENT_CHARS;
  const fold = useMemo<FoldState>(
    () => ({
      autoDepth: foldChoice.autoDepth !== undefined ? foldChoice.autoDepth : large ? 1 : null,
      collapsed: foldChoice.collapsed,
      expanded: foldChoice.expanded,
    }),
    [foldChoice, large],
  );
  const flatRows = useMemo<FlatRow[]>(() => {
    if (!ast) return [];
    const rows: FlatRow[] = [];
    buildFlatList(ast, "root", 0, fold, query, rows);
    return rows;
  }, [ast, fold, query]);

  // Toggle a single node's collapse state by path; the row says how it is shown now.
  const toggle = useCallback((path: string, isCollapsed: boolean) => {
    setFoldChoice((prev) => {
      const collapsed = new Set(prev.collapsed);
      const expanded = new Set(prev.expanded);
      if (isCollapsed) {
        collapsed.delete(path);
        expanded.add(path);
      } else {
        collapsed.add(path);
        expanded.delete(path);
      }
      return { ...prev, collapsed, expanded };
    });
  }, []);

  const expandAll = useCallback(
    () => setFoldChoice({ autoDepth: null, collapsed: new Set(), expanded: new Set() }),
    [],
  );
  const collapseAll = useCallback(
    () => setFoldChoice({ autoDepth: 0, collapsed: new Set(), expanded: new Set() }),
    [],
  );

  // Ctrl+F opens search (Esc closes). Listener is bound to the viewer's
  // own root so pressing Ctrl+F outside this pane never reaches us.
  const handleRootKey = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.ctrlKey && !e.shiftKey && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen(true);
        queueMicrotask(() => {
          const input =
            rootRef.current?.querySelector<HTMLInputElement>(".jv-search-input");
          input?.focus();
        });
      } else if (e.key === "Escape" && searchOpen) {
        // 검색창만 닫고 Esc 는 호스트로 새지 않게 한다. 포커스는 뷰어 루트로 복귀.
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen(false);
        setQuery("");
        rootRef.current?.focus({ preventScroll: true });
      }
    },
    [searchOpen],
  );

  const copyValue = useCallback(async (value: unknown) => {
    try {
      const text =
        typeof value === "string" ? value : JSON.stringify(value);
      await navigator.clipboard.writeText(text);
    } catch (err) {
      console.warn("copy value:", err);
    }
  }, []);

  const copyPath = useCallback(async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
    } catch (err) {
      console.warn("copy path:", err);
    }
  }, []);

  // Virtualizer
  const virtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    measureElement: measureShownRow,
    count: flatRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      onKeyDown={handleRootKey}
      className={`jv-root${viewerMode ? " jv-viewer-mode" : ""}`}
      data-theme={theme}
    >
      {showTitleBar && (
        <div className="jv-titlebar">
          {resolvedFormat.toUpperCase()}{" "}
          {initialFile && `· ${initialFile.split(/[\\/]/).pop()}`}
        </div>
      )}
      {!viewerMode && (
        <div className="jv-toolbar">
          <button className="jv-tb-btn" onClick={expandAll}>
            모두 펼치기
          </button>
          <button className="jv-tb-btn" onClick={collapseAll}>
            모두 접기
          </button>
          <button
            className={`jv-tb-btn${searchOpen ? " jv-active" : ""}`}
            onClick={() => setSearchOpen((v) => !v)}
            title="검색 (Ctrl+F)"
          >
            🔍 검색
          </button>
          <div className="jv-tb-spacer" />
          {large && foldChoice.autoDepth === undefined && !error && (
            <span className="jv-note">큰 파일이라 첫 단계만 펼쳐서 열었어요</span>
          )}
          {error && <span className="jv-error-banner">{error}</span>}
        </div>
      )}
      {searchOpen && (
        <div className="jv-search-bar">
          <input
            autoFocus
            className="jv-search-input"
            placeholder="key 또는 값으로 검색…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            className="jv-tb-btn"
            onClick={() => {
              setSearchOpen(false);
              setQuery("");
            }}
          >
            ✕
          </button>
        </div>
      )}
      <div ref={scrollRef} className="jv-body">
        {error && !ast && <div className="jv-error">{error}</div>}
        {ast && (
          <div
            style={{
              height: virtualizer.getTotalSize(),
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((vItem) => {
              const row = flatRows[vItem.index];
              if (!row) return null;
              return (
                <div
                  key={vItem.key}
                  data-index={vItem.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vItem.start}px)`,
                  }}
                >
                  <FlatRowView
                    row={row}
                    query={query}
                    onToggle={toggle}
                    onCopyValue={copyValue}
                    onCopyPath={copyPath}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Row renderer
// ---------------------------------------------------------------------------

interface FlatRowViewProps {
  row: FlatRow;
  query: string;
  onToggle: (path: string, isCollapsed: boolean) => void;
  onCopyValue: (v: unknown) => void;
  onCopyPath: (path: string) => void;
}

function FlatRowView({
  row,
  query,
  onToggle,
  onCopyValue,
  onCopyPath,
}: FlatRowViewProps) {
  const indent = row.depth * INDENT_PX;

  if (row.kind === "object-open" || row.kind === "array-open") {
    const isObject = row.kind === "object-open";
    const openBracket = isObject ? "{" : "[";
    const closeBracket = isObject ? "}" : "]";
    const summaryText = isObject
      ? `${row.childCount}개 항목`
      : `${row.childCount}개`;

    const labelHit =
      query && row.label && row.label.toLowerCase().includes(query.toLowerCase());

    return (
      <div
        className={`jv-line${labelHit ? " jv-hit" : ""}`}
        style={{ paddingLeft: indent }}
      >
        <span
          className="jv-twist"
          onClick={() => onToggle(row.node.path, row.isCollapsed)}
        >
          {row.isCollapsed ? "▶" : "▼"}
        </span>
        {row.label && <span className="jv-key">{row.label}</span>}
        <span className="jv-punct">
          {row.label ? `: ${openBracket}` : openBracket}
        </span>
        {row.isCollapsed && (
          <span className="jv-summary"> {summaryText} </span>
        )}
        {row.isCollapsed && (
          <span className="jv-punct">{closeBracket}</span>
        )}
        <CopyChips path={row.node.path} onCopyPath={onCopyPath} />
      </div>
    );
  }

  if (row.kind === "object-close" || row.kind === "array-close") {
    const bracket = row.kind === "object-close" ? "}" : "]";
    return (
      <div className="jv-line" style={{ paddingLeft: indent }}>
        <span className="jv-twist-spacer" />
        <span className="jv-punct">{bracket}</span>
      </div>
    );
  }

  // leaf — at this point row.kind === "leaf" is the only remaining variant
  if (row.kind !== "leaf") return null;
  const { node, label, depth: _depth } = row;
  const labelQ = query ? query.toLowerCase() : "";
  const labelHit = labelQ && label && label.toLowerCase().includes(labelQ);
  const valueHit =
    labelQ &&
    ((node.kind === "string" &&
      node.value.toLowerCase().includes(labelQ)) ||
      (node.kind === "number" && String(node.value).includes(labelQ)) ||
      (node.kind === "boolean" &&
        String(node.value).includes(labelQ)));
  const hit = labelHit || valueHit;

  const primitiveValue: unknown =
    node.kind === "string"
      ? node.value
      : node.kind === "number"
        ? node.value
        : node.kind === "boolean"
          ? node.value
          : null;

  return (
    <div
      className={`jv-line${hit ? " jv-hit" : ""}`}
      style={{ paddingLeft: indent }}
    >
      <span className="jv-twist-spacer" />
      {label && <span className="jv-key">{label}</span>}
      <span className="jv-punct">{label ? ": " : ""}</span>
      {node.kind === "string" && (
        <span className="jv-string">"{node.value}"</span>
      )}
      {node.kind === "number" && (
        <span className="jv-number">{node.value}</span>
      )}
      {node.kind === "boolean" && (
        <span className="jv-boolean">{String(node.value)}</span>
      )}
      {node.kind === "null" && <span className="jv-null">null</span>}
      <CopyChips
        path={node.path}
        value={primitiveValue}
        onCopyPath={onCopyPath}
        onCopyValue={onCopyValue}
      />
    </div>
  );
}

function CopyChips({
  path,
  value,
  onCopyPath,
  onCopyValue,
}: {
  path: string;
  value?: unknown;
  onCopyPath: (path: string) => void;
  onCopyValue?: (v: unknown) => void;
}) {
  return (
    <span className="jv-chips">
      <button
        className="jv-chip"
        title={`경로 복사: ${path || "(root)"}`}
        onClick={() => onCopyPath(path)}
      >
        ¶
      </button>
      {onCopyValue !== undefined && (
        <button
          className="jv-chip"
          title="값 복사"
          onClick={() => onCopyValue(value)}
        >
          ⎘
        </button>
      )}
    </span>
  );
}
