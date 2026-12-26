import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useVirtualizer, observeElementRect } from "@tanstack/react-virtual";
import {
  ALIGN_CENTER,
  ALIGN_RIGHT,
  colLabel,
  columnWidths,
  readWorkbookModel,
  type MergeArea,
  type WorkbookModel,
} from "../lib/sheetModel";
import { fetchFileBytes } from "../../../file-domain/fileBytes";

// A hidden tab (display:none) reports a 0x0 scroll element. Ignoring that keeps the
// rendered rows, so showing the tab again doesn't paint an empty list for a frame.
const observeShownRect: typeof observeElementRect = (instance, cb) =>
  observeElementRect(instance, rect => { if (rect.width > 0 || rect.height > 0) cb(rect); });

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface XlsxViewerProps {
  /** Absolute path to a .xlsx / .xls / .xlsm / .xlsb / .ods / .csv / .tsv file. */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  viewerMode?: boolean;
}

const ROW_HEIGHT = 24;
const MIN_COL_WIDTH = 56;
const MAX_COL_WIDTH = 360;
const ROW_HEADER_WIDTH = 48;
const NO_MERGES: MergeArea[] = [];

/** A cell is one line high: line breaks inside a value are shown as spaces (the tooltip keeps them). */
function oneLine(text: string): string {
  return text.indexOf("\n") < 0 ? text : text.replace(/\r?\n/g, " ");
}

function alignClass(code: string | undefined): string {
  return code === ALIGN_RIGHT ? " xl-right" : code === ALIGN_CENTER ? " xl-center" : "";
}

export default function XlsxViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
}: XlsxViewerProps) {
  const theme: Theme = themeProp ?? "dark";
  const [parsed, setParsed] = useState<WorkbookModel | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Load file via Tauri's asset protocol (same trick pdf-lib uses) and parse on the main thread —
  // a Web Worker was tried but module workers importing SheetJS failed to load in the
  // Tauri/WebView2 + Vite worker context ("Worker 오류: undefined"). Parsing here blocks briefly
  // for large files (loading state covers it) but is reliable.
  useEffect(() => {
    if (!initialFile) return;

    setLoading(true);
    setError(null);
    setParsed(null);
    setActiveIndex(0);

    let cancelled = false;

    (async () => {
      try {
        const buf = await fetchFileBytes(convertFileSrc(initialFile));
        if (cancelled) return;
        // Yield once so the loading state paints before the (synchronous) parse.
        await new Promise((r) => setTimeout(r, 0));
        if (cancelled) return;
        const wb = readWorkbookModel(new Uint8Array(buf), initialFile);
        if (cancelled) return;
        setParsed(wb);
        setLoading(false);
      } catch (err) {
        if (!cancelled) {
          setError(`스프레드시트 읽기 실패: ${err instanceof Error ? err.message : String(err)}`);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initialFile]);

  const sheet = parsed?.sheets[activeIndex] ?? null;
  const rowCount = sheet?.rowCount ?? 0;
  const colCount = sheet?.colCount ?? 0;
  const merges = sheet?.merges ?? NO_MERGES;

  // Auto-fit each column to its widest sampled content, clamped to [MIN,MAX].
  const colWidths = useMemo<number[]>(
    () => (sheet ? columnWidths(sheet, MIN_COL_WIDTH, MAX_COL_WIDTH) : []),
    [sheet],
  );

  // Cumulative column offsets for absolute positioning in the column virtualizer.
  // Indexed 0..colCount-1; entry c = sum of widths[0..c-1].
  const colOffsets = useMemo<number[]>(() => {
    const offsets: number[] = new Array(colCount);
    let acc = 0;
    for (let c = 0; c < colCount; c++) {
      offsets[c] = acc;
      acc += colWidths[c] ?? MIN_COL_WIDTH;
    }
    return offsets;
  }, [colWidths, colCount]);

  const totalColsWidth = colCount > 0 ? colOffsets[colCount - 1] + colWidths[colCount - 1] : 0;
  const gridWidth = ROW_HEADER_WIDTH + totalColsWidth;

  // Row virtualizer — keeps even 100k-row sheets snappy.
  const rowVirtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  // Column virtualizer — virtualize the horizontal axis so wide sheets
  // (hundreds of columns) only render the visible columns per row.
  // Uses variable sizes from colWidths and the same scrollRef.
  const colVirtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    horizontal: true,
    count: colCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => colWidths[i] ?? MIN_COL_WIDTH,
    overscan: 3,
  });

  // The virtualizer keeps the sizes it was first given: without this, a sheet with the same
  // number of columns as the previous one is drawn with the previous sheet's widths.
  useLayoutEffect(() => {
    colVirtualizer.measure();
  }, [colWidths]);

  // Reset scroll to top-left when the active sheet changes — otherwise a
  // retained scroll offset lands on a blank/wrong region of the new sheet,
  // making it look like the switch didn't apply.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [activeIndex]);

  const filename = initialFile?.split(/[\\/]/).pop();

  const virtualCols = colVirtualizer.getVirtualItems();
  const virtualRows = rowVirtualizer.getVirtualItems();
  const firstRow = virtualRows.length ? virtualRows[0].index : 0;
  const lastRow = virtualRows.length ? virtualRows[virtualRows.length - 1].index : -1;
  const firstCol = virtualCols.length ? virtualCols[0].index : 0;
  const lastCol = virtualCols.length ? virtualCols[virtualCols.length - 1].index : -1;

  // Merged areas that reach into the rendered window. They are drawn once, in a layer under the
  // rows, and the cells they cover are left out of the rows — so a merge stays whole even when
  // the row holding its text has been scrolled out and unmounted.
  const shownMerges = useMemo(
    () => merges.filter(m => m.r <= lastRow && m.r2 >= firstRow && m.c <= lastCol && m.c2 >= firstCol),
    [merges, firstRow, lastRow, firstCol, lastCol],
  );
  const covered = useMemo(() => {
    if (!shownMerges.length) return null;
    const keys = new Set<number>();
    for (const m of shownMerges) {
      for (let r = Math.max(m.r, firstRow); r <= Math.min(m.r2, lastRow); r++) {
        for (let c = Math.max(m.c, firstCol); c <= Math.min(m.c2, lastCol); c++) keys.add(r * colCount + c);
      }
    }
    return keys;
  }, [shownMerges, firstRow, lastRow, firstCol, lastCol, colCount]);

  return (
    <div className={`xl-root${viewerMode ? " xl-viewer-mode" : ""}`} data-theme={theme}>
      {showTitleBar && (
        <div className="xl-titlebar">XLSX {filename && `· ${filename}`}</div>
      )}
      <div className="xl-body">
        {error && <div className="xl-error">{error}</div>}
        {!parsed && !error && (loading || initialFile) && <div className="xl-loading">읽는 중…</div>}
        {parsed && sheet && (
          <>
            <div ref={scrollRef} className="xl-grid-scroll">
              {rowCount === 0 && (
                <div className="xl-empty">
                  {sheet.kind === "chart" ? "차트 시트는 미리보기에서 표시하지 않습니다." : "빈 시트입니다."}
                </div>
              )}
              {/* Sticky header row — column letters A, B, C, … — only
                  renders the horizontally visible columns. */}
              {rowCount > 0 && (
                <div
                  className="xl-header-row"
                  style={{ width: gridWidth, position: "relative", height: 22 }}
                >
                  <div className="xl-corner" style={{ width: ROW_HEADER_WIDTH }} />
                  {virtualCols.map((vcol) => (
                    <div
                      key={vcol.key}
                      className="xl-col-head"
                      style={{
                        position: "absolute",
                        left: ROW_HEADER_WIDTH + vcol.start,
                        width: vcol.size,
                        height: 22,
                        top: 0,
                      }}
                    >
                      {colLabel(vcol.index)}
                    </div>
                  ))}
                </div>
              )}
              {rowCount > 0 && (
                <div
                  className="xl-rows"
                  style={{ height: rowVirtualizer.getTotalSize(), width: gridWidth, position: "relative" }}
                >
                  {shownMerges.map((m) => {
                    const text = sheet.rows[m.r]?.[m.c] ?? "";
                    return (
                      <div
                        key={`${m.r}:${m.c}`}
                        className={`xl-cell xl-merged${alignClass(sheet.aligns[m.r]?.[m.c])}`}
                        style={{
                          left: ROW_HEADER_WIDTH + colOffsets[m.c],
                          top: m.r * ROW_HEIGHT,
                          width: colOffsets[m.c2] + colWidths[m.c2] - colOffsets[m.c],
                          height: (m.r2 - m.r + 1) * ROW_HEIGHT,
                        }}
                        title={text || undefined}
                      >
                        <span>{oneLine(text)}</span>
                      </div>
                    );
                  })}
                  {virtualRows.map((item) => {
                    const texts = sheet.rows[item.index];
                    const pattern = sheet.aligns[item.index];
                    const rowKey = item.index * colCount;
                    return (
                      <div
                        key={item.key}
                        className="xl-row"
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          height: ROW_HEIGHT,
                          width: gridWidth,
                          transform: `translateY(${item.start}px)`,
                        }}
                      >
                        <div className="xl-row-head" style={{ width: ROW_HEADER_WIDTH }}>{item.index + 1}</div>
                        {virtualCols.map((vcol) => {
                          if (covered !== null && covered.has(rowKey + vcol.index)) return null;
                          const text = texts?.[vcol.index] ?? "";
                          return (
                            <div
                              key={vcol.key}
                              className={`xl-cell${alignClass(pattern?.[vcol.index])}`}
                              style={{ left: ROW_HEADER_WIDTH + vcol.start, width: vcol.size }}
                              title={text || undefined}
                            >
                              {oneLine(text)}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            {parsed.named && (
              <div className="xl-tabs">
                {parsed.sheets.map((s, index) => (
                  <button
                    key={index}
                    className={`xl-tab${index === activeIndex ? " xl-active" : ""}`}
                    onClick={() => setActiveIndex(index)}
                    title={s.name}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
