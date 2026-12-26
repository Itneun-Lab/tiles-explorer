import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useVirtualizer, observeElementRect } from "@tanstack/react-virtual";
import initSqlJs from "sql.js";
import type { Database, QueryExecResult, SqlJsStatic } from "sql.js";
import { fetchFileBytes } from "../../../file-domain/fileBytes";

// A hidden tab (display:none) reports a 0x0 scroll element. Ignoring that keeps the
// rendered rows, so showing the tab again doesn't paint an empty list for a frame.
const observeShownRect: typeof observeElementRect = (instance, cb) =>
  observeElementRect(instance, rect => { if (rect.width > 0 || rect.height > 0) cb(rect); });

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface SqliteViewerProps {
  /** Absolute Windows path to a .db / .sqlite / .sqlite3 file. */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  viewerMode?: boolean;
  /** Explicit opt-in for arbitrary SQL against the disposable in-memory copy. */
  allowQuery?: boolean;
}

// ---------------------------------------------------------------------------
// sql.js wasm initialization — module-level singleton promise so re-mounts
// never re-fetch the wasm binary.
// ---------------------------------------------------------------------------

// The tiles-explorer app hosts sql-wasm.wasm at /sqlite/sql-wasm.wasm via its
// Vite config. We point locateFile there so sql.js finds the binary.
let sqlReadyPromise: Promise<SqlJsStatic> | null = null;

function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlReadyPromise) {
    sqlReadyPromise = initSqlJs({
      locateFile: (file: string) => `/sqlite/${file}`,
    });
  }
  return sqlReadyPromise;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface TableMeta {
  name: string;
  type: "table" | "view";
  rowCount: number;
}

interface ColumnInfo {
  name: string;
  type: string;
}

// A row is an array of sql.js values — null or primitive.
type SqlValue = string | number | Uint8Array | null;
type RowData = SqlValue[];

const ROW_HEIGHT = 24;
const HEADER_HEIGHT = 38; // taller to show name + type
const ROW_HEADER_WIDTH = 48;
const MIN_COL_WIDTH = 60;
const MAX_COL_WIDTH = 360;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Render a sql.js cell value to display string. Returns null if value is SQL NULL. */
function formatSqlValue(v: SqlValue): string | null {
  if (v === null) return null;
  if (v instanceof Uint8Array) return `<BLOB ${v.length}B>`;
  if (typeof v === "number") {
    if (Number.isInteger(v)) return String(v);
    return v.toString();
  }
  return String(v);
}

/** Quote an identifier with double quotes, escaping embedded double quotes. */
function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function SqliteViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
  allowQuery = false,
}: SqliteViewerProps) {
  const theme: Theme = themeProp ?? "dark";

  // sql.js DB instance — cleaned up on file change / unmount
  const dbRef = useRef<Database | null>(null);

  // UI state
  const [tables, setTables] = useState<TableMeta[]>([]);
  const [activeTable, setActiveTable] = useState<string>("");
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [rows, setRows] = useState<RowData[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // SQL query bar
  const [queryText, setQueryText] = useState("");
  const [queryError, setQueryError] = useState<string | null>(null);

  // virtualizer scroll container
  const scrollRef = useRef<HTMLDivElement>(null);

  // Track whether current file load is still current (cancel stale async ops)
  const loadIdRef = useRef(0);

  // ---- Close existing DB ----
  const closeDb = useCallback(() => {
    if (dbRef.current) {
      try { dbRef.current.close(); } catch { /* ignore */ }
      dbRef.current = null;
    }
  }, []);

  // ---- Load DB file ----
  useEffect(() => {
    if (!initialFile) return;

    const myId = ++loadIdRef.current;

    closeDb();
    setLoading(true);
    setError(null);
    setTables([]);
    setActiveTable("");
    setColumns([]);
    setRows([]);
    setQueryText("");
    setQueryError(null);

    let cancelled = false;

    (async () => {
      let sqlJs: SqlJsStatic;
      try {
        sqlJs = await getSqlJs();
      } catch (e) {
        if (!cancelled && myId === loadIdRef.current) {
          setError(`sql.js 초기화 실패: ${e instanceof Error ? e.message : String(e)}`);
          setLoading(false);
        }
        return;
      }

      if (cancelled || myId !== loadIdRef.current) return;

      let buf: ArrayBuffer;
      try {
        const url = convertFileSrc(initialFile);
        buf = await fetchFileBytes(url);
      } catch (e) {
        if (!cancelled && myId === loadIdRef.current) {
          setError(`파일 읽기 실패: ${e instanceof Error ? e.message : String(e)}`);
          setLoading(false);
        }
        return;
      }

      if (cancelled || myId !== loadIdRef.current) return;

      let db: Database;
      try {
        db = new sqlJs.Database(new Uint8Array(buf));
      } catch (e) {
        if (!cancelled && myId === loadIdRef.current) {
          setError(`데이터베이스 열기 실패: ${e instanceof Error ? e.message : String(e)}`);
          setLoading(false);
        }
        return;
      }

      if (cancelled || myId !== loadIdRef.current) {
        db.close();
        return;
      }

      dbRef.current = db;

      // List tables + views
      let tableMetas: TableMeta[] = [];
      try {
        const result = db.exec(
          "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') ORDER BY name"
        );
        if (result.length > 0 && result[0]) {
          const rows = result[0].values;
          tableMetas = rows.map((r) => {
            const name = String(r[0] ?? "");
            const type = r[1] === "view" ? "view" : "table";
            let rowCount = 0;
            try {
              const countResult = db.exec(
                `SELECT COUNT(*) FROM ${quoteIdent(name)}`
              );
              if (countResult.length > 0 && countResult[0]) {
                const val = countResult[0].values[0]?.[0];
                rowCount = typeof val === "number" ? val : 0;
              }
            } catch { /* view or special table may fail */ }
            return { name, type, rowCount } satisfies TableMeta;
          });
        }
      } catch (e) {
        if (!cancelled && myId === loadIdRef.current) {
          setError(`테이블 목록 조회 실패: ${e instanceof Error ? e.message : String(e)}`);
          setLoading(false);
        }
        return;
      }

      if (cancelled || myId !== loadIdRef.current) return;

      setTables(tableMetas);
      setLoading(false);

      // Auto-select first table
      const first = tableMetas[0];
      if (first) {
        loadTable(db, first.name);
      }
    })();

    return () => {
      cancelled = true;
      ++loadIdRef.current;
    };
  }, [initialFile]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Cleanup on unmount ----
  useEffect(() => {
    return () => {
      closeDb();
    };
  }, [closeDb]);

  // ---- Load table rows + columns ----
  const loadTable = useCallback((db: Database, tableName: string) => {
    setActiveTable(tableName);
    setColumns([]);
    setRows([]);
    setQueryError(null);

    // Get column info via PRAGMA
    let cols: ColumnInfo[] = [];
    try {
      const pragmaResult = db.exec(`PRAGMA table_info(${quoteIdent(tableName)})`);
      if (pragmaResult.length > 0 && pragmaResult[0]) {
        // PRAGMA table_info columns: cid, name, type, notnull, dflt_value, pk
        cols = pragmaResult[0].values.map((r) => ({
          name: String(r[1] ?? ""),
          type: String(r[2] ?? ""),
        }));
      }
    } catch { /* ignore pragma errors */ }

    // Fetch all rows (in-memory — sql.js holds the full db anyway)
    let result: QueryExecResult[] = [];
    try {
      result = db.exec(`SELECT * FROM ${quoteIdent(tableName)}`);
    } catch (e) {
      setQueryError(`조회 실패: ${e instanceof Error ? e.message : String(e)}`);
      setColumns(cols);
      return;
    }

    let fetchedRows: RowData[] = [];
    let fetchedCols = cols;

    if (result.length > 0 && result[0]) {
      const res = result[0];
      fetchedRows = res.values as RowData[];
      // If PRAGMA returned no columns (e.g. views), derive from query result
      if (fetchedCols.length === 0) {
        fetchedCols = res.columns.map((name) => ({ name, type: "" }));
      }
    }

    setColumns(fetchedCols);
    setRows(fetchedRows);
  }, []);

  const handleTableClick = useCallback(
    (name: string) => {
      if (!dbRef.current) return;
      setQueryText("");
      loadTable(dbRef.current, name);
    },
    [loadTable]
  );

  // ---- Run custom SQL query ----
  const handleRunQuery = useCallback(() => {
    if (!allowQuery) return;
    if (!dbRef.current || !queryText.trim()) return;
    setQueryError(null);
    let result: QueryExecResult[];
    try {
      result = dbRef.current.exec(queryText);
    } catch (e) {
      setQueryError(e instanceof Error ? e.message : String(e));
      return;
    }
    if (result.length > 0 && result[0]) {
      const res = result[0];
      const queryCols: ColumnInfo[] = res.columns.map((name) => ({ name, type: "" }));
      setColumns(queryCols);
      setRows(res.values as RowData[]);
      setActiveTable("");
    } else {
      // DDL / no rows
      setColumns([]);
      setRows([]);
    }
  }, [queryText, allowQuery]);

  const handleQueryKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        handleRunQuery();
      }
    },
    [handleRunQuery]
  );

  // ---- Refresh ----
  const handleRefresh = useCallback(() => {
    if (!dbRef.current || !activeTable) return;
    loadTable(dbRef.current, activeTable);
  }, [activeTable, loadTable]);

  // ---- Precompute formatted cells ----
  const formattedRows = useMemo<(string | null)[][]>(() => {
    return rows.map((row) =>
      row.map((v) => formatSqlValue(v))
    );
  }, [rows]);

  // ---- Column widths (auto-fit, same algorithm as xlsx-lib) ----
  const colWidths = useMemo<number[]>(() => {
    const sampleLen = Math.min(formattedRows.length, 400);
    return columns.map((col, c) => {
      let maxLen = Math.max(col.name.length, col.type.length);
      for (let r = 0; r < sampleLen; r++) {
        const cell = formattedRows[r]?.[c];
        const len = cell === null ? 4 : (cell.length); // "NULL" is 4 chars
        if (len > maxLen) maxLen = len;
      }
      return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(maxLen * 7.2 + 18)));
    });
  }, [columns, formattedRows]);

  // ---- Cumulative column offsets ----
  const colOffsets = useMemo<number[]>(() => {
    let acc = 0;
    return colWidths.map((w) => {
      const offset = acc;
      acc += w;
      return offset;
    });
  }, [colWidths]);

  const colCount = columns.length;
  const totalColsWidth =
    colCount > 0
      ? (colOffsets[colCount - 1] ?? 0) + (colWidths[colCount - 1] ?? 0)
      : 0;
  const gridWidth = ROW_HEADER_WIDTH + totalColsWidth;

  // ---- Virtualizers ----
  const rowVirtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  const colVirtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    horizontal: true,
    count: colCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => colWidths[i] ?? MIN_COL_WIDTH,
    overscan: 3,
  });

  // Reset scroll on table change
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [activeTable]);

  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualCols = colVirtualizer.getVirtualItems();

  const filename = initialFile?.split(/[\\/]/).pop();

  const activeTableMeta = tables.find((t) => t.name === activeTable);

  // ---- Render ----
  return (
    <div
      className={`sq-root${viewerMode ? " sq-viewer-mode" : ""}`}
      data-theme={theme}
    >
      {showTitleBar && (
        <div className="sq-titlebar">
          <span>SQLite</span>
          {filename && (
            <>
              <span className="sq-titlebar-sep">·</span>
              <span className="sq-titlebar-name">{filename}</span>
            </>
          )}
        </div>
      )}

      {/* Toolbar */}
      {tables.length > 0 && (
        <div className="sq-toolbar">
          <span className="sq-toolbar-label">테이블</span>
          <select
            className="sq-table-select"
            value={activeTable}
            onChange={(e) => handleTableClick(e.target.value)}
          >
            {tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name} ({t.rowCount.toLocaleString()})
              </option>
            ))}
          </select>
          {activeTableMeta !== undefined && (
            <span className="sq-rowcount">
              {activeTableMeta.rowCount.toLocaleString()} 행
            </span>
          )}
          <div className="sq-spacer" />
          <button className="sq-refresh-btn" onClick={handleRefresh} title="새로고침">
            새로고침
          </button>
        </div>
      )}

      <div className="sq-body">
        {/* Left sidebar: table list */}
        {tables.length > 0 && (
          <div className="sq-sidebar">
            <div className="sq-sidebar-head">테이블 / 뷰</div>
            <div className="sq-table-list">
              {tables.map((t) => (
                <div
                  key={t.name}
                  className={`sq-table-item${t.name === activeTable ? " sq-active" : ""}`}
                  onClick={() => handleTableClick(t.name)}
                  title={t.name}
                >
                  <span className="sq-table-item-name">{t.name}</span>
                  <span className="sq-table-item-type">{t.type === "view" ? "뷰" : ""}</span>
                  <span className="sq-table-item-count">{t.rowCount.toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Right: grid area */}
        <div className="sq-grid-area">
          {/* Status messages */}
          {loading && <div className="sq-loading">읽는 중…</div>}
          {error && <div className="sq-error">{error}</div>}
          {!loading && !error && !initialFile && (
            <div className="sq-empty">파일을 선택하세요</div>
          )}

          {/* SQL query bar */}
          {allowQuery && !loading && !error && tables.length > 0 && (
            <div className="sq-query-bar">
              <input
                className="sq-query-input"
                type="text"
                placeholder="SELECT … (Ctrl+Enter 실행)"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                onKeyDown={handleQueryKeyDown}
              />
              <button className="sq-query-run-btn" onClick={handleRunQuery}>
                실행
              </button>
            </div>
          )}
          {queryError && <div className="sq-query-error">{queryError}</div>}

          {/* Grid */}
          {!loading && !error && columns.length > 0 && (
            <div ref={scrollRef} className="sq-grid-scroll">
              {/* Sticky header row */}
              <div
                className="sq-header-row"
                style={{ width: gridWidth, position: "relative", height: HEADER_HEIGHT }}
              >
                <div className="sq-corner" style={{ width: ROW_HEADER_WIDTH, height: HEADER_HEIGHT }} />
                {virtualCols.map((vcol) => {
                  const col = columns[vcol.index];
                  return (
                    <div
                      key={vcol.key}
                      className="sq-col-head"
                      style={{
                        position: "absolute",
                        left: ROW_HEADER_WIDTH + vcol.start,
                        width: vcol.size,
                        height: HEADER_HEIGHT,
                        top: 0,
                      }}
                    >
                      <span className="sq-col-head-name" title={col?.name ?? ""}>
                        {col?.name ?? ""}
                      </span>
                      {col?.type && (
                        <span className="sq-col-head-type" title={col.type}>
                          {col.type}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Rows */}
              <div
                className="sq-rows"
                style={{
                  height: rowVirtualizer.getTotalSize(),
                  width: gridWidth,
                  position: "relative",
                }}
              >
                {virtualRows.map((item) => {
                  const fmtRow = formattedRows[item.index] ?? [];
                  return (
                    <div
                      key={item.key}
                      className="sq-row"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        height: ROW_HEIGHT,
                        width: gridWidth,
                        transform: `translateY(${item.start}px)`,
                      }}
                    >
                      <div
                        className="sq-row-head"
                        style={{ width: ROW_HEADER_WIDTH, height: ROW_HEIGHT }}
                      >
                        {item.index + 1}
                      </div>
                      {virtualCols.map((vcol) => {
                        const text = fmtRow[vcol.index];
                        const isNull = text === null;
                        return (
                          <div
                            key={vcol.key}
                            className={`sq-cell${isNull ? " sq-cell-null" : ""}`}
                            style={{
                              position: "absolute",
                              left: ROW_HEADER_WIDTH + vcol.start,
                              width: vcol.size,
                              height: ROW_HEIGHT,
                              top: 0,
                            }}
                            title={isNull ? "NULL" : (text ?? "")}
                          >
                            {isNull ? "NULL" : text}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {!loading && !error && tables.length > 0 && columns.length === 0 && !queryError && (
            <div className="sq-empty">테이블을 선택하세요</div>
          )}
        </div>
      </div>
    </div>
  );
}
