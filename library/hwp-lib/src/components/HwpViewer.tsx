import { committedPage } from "../../../document-view/pageField";
import { focusDocumentViewer, navigateDocumentKey } from "../../../document-view/keyboard";
import { PageWheel, consumeDocumentZoom } from "../../../document-view/wheel";
import { DocumentNavigation, type PageRequest } from "../../../document-view/controller";
import { visiblePageIndex } from "../../../document-view/navigation";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import init, { HwpDocument } from "@rhwp/core";
// Vite resolves the .wasm asset URL at build time so the file gets copied
// into the dev/prod bundle without us touching public/. Type declaration
// lives in `vite-env.d.ts` (this lib's own + each host app's).
import wasmUrl from "@rhwp/core/rhwp_bg.wasm?url";
import { useVirtualizer } from "@tanstack/react-virtual";
import { scopeSvgIds } from "../svgIds";
import { PAGE_GAP, fitZoom, pageOffset, pageTops, resolvePageSizes, slotHeight, widestPage, type PageSize } from "../pageLayout";
import { describeHwpError, type HwpLoadError } from "../errors";
import { fetchFileBytes } from "../../../file-domain/fileBytes";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface HwpViewerProps {
  /** Absolute path to a .hwp / .hwpx file. */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  viewerMode?: boolean;
}

/** measureTextWidth callback rhwp needs to lay out text — Canvas-based.
 *  Registered once at module load (BEFORE init), per @rhwp/core README. */
let measureCtx: CanvasRenderingContext2D | null = null;
let lastFont = "";
type MeasureGlobal = typeof globalThis & {
  measureTextWidth?: (font: string, text: string) => number;
};
const g = globalThis as MeasureGlobal;
if (!g.measureTextWidth) {
  g.measureTextWidth = (font: string, text: string): number => {
    if (!measureCtx) {
      const c = document.createElement("canvas");
      measureCtx = c.getContext("2d");
    }
    if (!measureCtx) return text.length * 8;
    if (font !== lastFont) {
      measureCtx.font = font;
      lastFont = font;
    }
    return measureCtx.measureText(text).width;
  };
}

/** Single shared WASM init promise — survives component remounts. */
let wasmReady: Promise<void> | null = null;
function ensureWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = init({ module_or_path: wasmUrl }).then(() => undefined);
  }
  return wasmReady;
}

/** Extract intrinsic width/height from an SVG string's root element. */
function parseSvgDimensions(svg: string): { width: number; height: number } | null {
  const wMatch = /\bwidth="([^"]+)"/.exec(svg);
  const hMatch = /\bheight="([^"]+)"/.exec(svg);
  if (!wMatch || !hMatch) return null;
  const width = parseFloat(wMatch[1]);
  const height = parseFloat(hMatch[1]);
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return { width, height };
  }
  return null;
}

/** Check whether the SVG's root <svg> element already has a viewBox attribute.
 *  Only inspects the first 512 chars (the opening tag) for performance. */
function svgHasViewBox(svg: string): boolean {
  const head = svg.length > 512 ? svg.slice(0, 512) : svg;
  return /\bviewBox=/.test(head);
}

/**
 * Normalise an SVG so it scales proportionally when we set width/height:100%.
 *
 * Strategy:
 * - If the SVG already has a viewBox → just replace the root width/height with
 *   "100%" so the browser uses the viewBox for aspect-ratio.
 * - If there is NO viewBox → synthesise one from the intrinsic dimensions
 *   before replacing width/height with "100%". This ensures the content is
 *   not clipped when the box is scaled.
 *
 * The replacement targets only the root <svg …> tag (first occurrence).
 */
function normaliseSvgForZoom(svg: string, dims: { width: number; height: number }): string {
  const hasViewBox = svgHasViewBox(svg);

  // Replace the opening <svg …> tag only (stop at the first ">").
  return svg.replace(/(<svg\b[^>]*>)/, (match) => {
    let tag = match;

    if (!hasViewBox) {
      // Inject viewBox before the closing ">" of the opening tag.
      tag = tag.replace(/>$/, ` viewBox="0 0 ${dims.width} ${dims.height}">`);
    }

    // Override fixed width/height to make the SVG fluid.
    tag = tag.replace(/\bwidth="[^"]*"/, 'width="100%"');
    tag = tag.replace(/\bheight="[^"]*"/, 'height="100%"');

    return tag;
  });
}

/** Size the renderer reports for one page, or null when it cannot say. */
function reportedPageSize(doc: HwpDocument, index: number): PageSize | null {
  try {
    const info = JSON.parse(doc.getPageInfo(index)) as { width?: number; height?: number };
    if (typeof info.width === "number" && typeof info.height === "number" && info.width > 0 && info.height > 0) {
      return { width: info.width, height: info.height };
    }
  } catch { /* fall back to the first page's size */ }
  return null;
}

const DEFAULT_PAGE: PageSize = { width: 595, height: 842 };
/** Viewers share one DOM (panes, hidden tabs): each one gets its own id namespace. */
let viewerSequence = 0;

/**
 * One rendered page. React assigns `innerHTML` again whenever the `dangerouslySetInnerHTML` object
 * is a new one, even when the markup is the same string. The viewer renders on every scroll event,
 * so every mounted page (hundreds of kB of SVG each) was parsed and laid out again each time:
 * most of the time spent scrolling. Memoized, a page is parsed once, and a text selection survives.
 * The box takes its size from the page element, so zooming does not touch the markup either.
 */
const PageSvg = memo(function PageSvg({ svg }: { svg: string }) {
  const html = useMemo(() => ({ __html: svg }), [svg]);
  return <div className="hwp-page-svg-wrap" dangerouslySetInnerHTML={html} />;
});

export default function HwpViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
}: HwpViewerProps) {
  const theme: Theme = themeProp ?? "dark";

  /** Total number of pages (known after parse). */
  const [pageCount, setPageCount] = useState<number>(0);
  /** Size of every page at zoom 1 (sections may mix paper sizes and orientations). */
  const [pageSizes, setPageSizes] = useState<PageSize[]>([]);
  const sizesRef = useRef<PageSize[]>([]);
  sizesRef.current = pageSizes;
  /** Sum of the page heights before each page (zoom 1): the one source of every page offset. */
  const topsRef = useRef<number[]>([0]);
  const [idPrefix] = useState(() => `hwp${++viewerSequence}-`);

  const [error, setError] = useState<HwpLoadError | null>(null);
  const [loading, setLoading] = useState(false);
  const [zoom, setZoom] = useState<number>(1.0);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const [currentPage, setCurrentPage] = useState<number>(0);
  /** 자동 맞춤 모드 — "width"=너비 맞춤, "page"=한 페이지 전체가 화면에
   *  가득(휠 = 한 장 넘김), null=수동 배율. pdf-lib 와 동일한 UX. */
  const [fitMode, setFitModeState] = useState<"width" | "page" | null>(null);
  const fitModeRef = useRef<"width" | "page" | null>(null);
  fitModeRef.current = fitMode;
  /** A freshly opened document may be fitted to the pane once; any zoom or fit choice cancels that. */
  const autoFitRef = useRef(false);
  const setFitMode = (mode: "width" | "page" | null) => {
    autoFitRef.current = false;
    fitModeRef.current = mode;
    setFitModeState(mode);
  };
  const [navigation] = useState(() => new DocumentNavigation(setCurrentPage));
  const applyManualZoom = useCallback((next: number) => {
    const value = Math.max(0.25, Math.min(3, +next.toFixed(2)));
    setFitMode(null);
    if (value === zoomRef.current || !navigation.begin()) return;
    // Reserve the current page before geometry changes, including rapid input.
    zoomRef.current = value;
    setZoom(value);
  }, [navigation]);

  const bodyRef = useRef<HTMLDivElement>(null);

  /** Live HwpDocument held between renders — freed on new file load or unmount. */
  const docRef = useRef<HwpDocument | null>(null);
  /** SVG string cache: index → normalised svg string. */
  const svgCache = useRef<Map<number, string>>(new Map());

  /** Make a rendered page fill its box at any zoom and keep its ids apart from the other pages'. */
  const prepareSvg = useCallback((raw: string, idx: number): string => {
    const size = sizesRef.current[idx] ?? sizesRef.current[0] ?? DEFAULT_PAGE;
    return scopeSvgIds(normaliseSvgForZoom(raw, size), `${idPrefix}p${idx}-`);
  }, [idPrefix]);

  /** Stable callback: render page SVG on demand, caching the result. */
  const getSvg = useCallback((idx: number): string => {
    const cached = svgCache.current.get(idx);
    if (cached !== undefined) return cached;
    const doc = docRef.current;
    if (!doc) return "";
    const prepared = prepareSvg(doc.renderPageSvg(idx), idx);
    svgCache.current.set(idx, prepared);
    return prepared;
  }, [prepareSvg]);

  useEffect(() => {
    if (!initialFile) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPageCount(0);
    navigation.reset();
    const abort = new AbortController();
    svgCache.current.clear();

    // Free any previously held document.
    if (docRef.current) {
      docRef.current.free();
      docRef.current = null;
    }

    (async () => {
      try {
        await ensureWasm();
        const url = convertFileSrc(initialFile);
        const buf = await fetchFileBytes(url, { signal: abort.signal });
        if (cancelled) return;

        const doc = new HwpDocument(new Uint8Array(buf));
        docRef.current = doc;
        const total = doc.pageCount();

        // Render page 0 eagerly: its SVG carries the exact page size. The other pages report theirs.
        if (total > 0) {
          const firstSvgRaw = doc.renderPageSvg(0);
          const first = parseSvgDimensions(firstSvgRaw) ?? reportedPageSize(doc, 0) ?? DEFAULT_PAGE;
          const sizes = resolvePageSizes(Array.from({ length: total }, (_, index) => reportedPageSize(doc, index)), first);
          sizesRef.current = sizes;
          topsRef.current = pageTops(sizes);
          setPageSizes(sizes);
          svgCache.current.set(0, prepareSvg(firstSvgRaw, 0));
        }

        if (!cancelled) {
          autoFitRef.current = true;
          navigation.setCount(total);
          setPageCount(total);
        }
      } catch (err) {
        if (!cancelled) {
          if (docRef.current) {
            docRef.current.free();
            docRef.current = null;
          }
          setError(describeHwpError(err instanceof Error ? err.message : String(err)));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      abort.abort();
      navigation.invalidate();
    };
  }, [initialFile]);

  // Free document on unmount.
  useEffect(() => {
    return () => {
      if (docRef.current) {
        docRef.current.free();
        docRef.current = null;
      }
    };
  }, []);

  // ---------------------------------------------------------------------------
  // Virtualizer — scroll-position based; works under CSS zoom + nested overflow.
  // ---------------------------------------------------------------------------
  const virtualizer = useVirtualizer({
    count: pageCount,
    getScrollElement: () => bodyRef.current,
    // Each slot = that page's scaled height + the gap, so virtual offsets track
    // the actual rendered geometry (pageOffset() is the same sum).
    estimateSize: (index) => slotHeight(pageSizes[index] ?? pageSizes[0] ?? DEFAULT_PAGE, zoom),
    overscan: 2,
    observeElementRect: (instance, callback) => {
      const el = instance.scrollElement;
      if (!el) return;
      // A hidden tab (display:none) reads 0x0; keep the last pages instead of an empty frame on return.
      const update = () => { if (el.clientWidth || el.clientHeight) callback({ width: el.clientWidth, height: el.clientHeight }); };
      update();
      const observer = new ResizeObserver(update);
      observer.observe(el);
      return () => observer.disconnect();
    },
  });
  const virtualItems = virtualizer.getVirtualItems();
  const firstMounted = virtualItems[0]?.index;
  const lastMounted = virtualItems[virtualItems.length - 1]?.index;

  const alignFrameRef = useRef<number | null>(null);
  const scheduleAlignment = useCallback((request: PageRequest) => {
    if (alignFrameRef.current != null) cancelAnimationFrame(alignFrameRef.current);
    alignFrameRef.current = requestAnimationFrame(() => {
      if (!navigation.isCurrent(request)) return;
      const el = bodyRef.current;
      if (!el) return;
      // Wait for the new spacer, then for pages mounted at the new offset.
      el.scrollTo({ top: pageOffset(topsRef.current, request.page, zoomRef.current), behavior: "instant" });
      alignFrameRef.current = requestAnimationFrame(() => {
        if (!navigation.isCurrent(request)) return;
        const pages = Array.from(el.querySelectorAll<HTMLElement>(".hwp-page"));
        // The page just gone to wins while it is shown in full (the last pages cannot reach the top).
        const index = visiblePageIndex(el, pages, pages.findIndex((page) => Number(page.dataset.pageIdx) === request.page));
        navigation.complete(request, index >= 0 ? Number(pages[index].dataset.pageIdx) : -1);
        alignFrameRef.current = null;
      });
    });
  }, [navigation]);

  useLayoutEffect(() => {
    virtualizer.measure();
    if (navigation.pending) scheduleAlignment(navigation.pending);
  }, [zoom, pageSizes, virtualizer, navigation, scheduleAlignment]);

  useEffect(() => () => {
    if (alignFrameRef.current != null) cancelAnimationFrame(alignFrameRef.current);
  }, []);

  // ---------------------------------------------------------------------------
  // Current-page tracker — derived from scroll position, not IntersectionObserver.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || pageCount === 0) return;

    function onScroll() {
      if (!el) return;
      if (navigation.pending) return;
      const pages = Array.from(el.querySelectorAll<HTMLElement>(".hwp-page"));
      const index = visiblePageIndex(el, pages);
      if (index < 0) return;
      const page = Number(pages[index].dataset.pageIdx);
      navigation.observe(page);
    }

    el.addEventListener("scroll", onScroll, { passive: true });
    // A scrollbar jump may mount a completely different set of pages after
    // the scroll event. Reconcile again once those DOM nodes exist.
    onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, [pageCount, virtualizer, firstMounted, lastMounted, zoom]);

  // 페이지 모드: 휠 = 한 장씩 넘기기(자유 스크롤 대신). 틱 누적/쿨다운으로
  // 휠 한 번(터치패드 관성 포함)에 정확히 한 장만.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || pageCount === 0) return;
    const wheel = new PageWheel();
    const zoomWheel = new PageWheel();
    const onWheel = (e: WheelEvent) => {
      const direction = consumeDocumentZoom(e, zoomWheel, performance.now());
      if (direction !== null) {
        wheel.reset();
        if (direction) { applyManualZoom(zoomRef.current + direction * 0.1); }
        return;
      }
      if (fitModeRef.current !== "page") { wheel.reset(); return; }
      e.preventDefault();
      const dir = wheel.consume(e.deltaY, e.deltaMode, performance.now());
      if (!dir) return;
      const target = navigation.current + dir;
      if (target < 0 || target >= pageCount) return;
      jumpTo(target);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [pageCount, virtualizer, applyManualZoom]);

  // ── 자동 맞춤 — 현재 페이지의 natural 크기와 컨테이너 크기로 zoom 계산 ──
  /** Zoom at which one page fits the pane (0 while the pane is hidden or the page is unknown). */
  const fitFor = useCallback((pageIndex: number, mode: "width" | "page") => {
    const el = bodyRef.current;
    if (!el || el.clientWidth === 0) return 0; // 숨겨진 패널은 RO 가 재시도
    const cs = getComputedStyle(el);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const page = sizesRef.current[pageIndex] ?? sizesRef.current[0];
    if (!page) return 0;
    return fitZoom(page, { width: el.clientWidth - padX, height: el.clientHeight - padY }, mode);
  }, []);

  const applyFit = useCallback((mode: "width" | "page") => {
    if (fitModeRef.current !== mode) return;
    // Pages may differ in size: fit the one being read.
    const next = fitFor(navigation.current, mode);
    if (next > 0) {
      const request = navigation.begin();
      if (!request) return;
      if (next === zoomRef.current) scheduleAlignment(request);
      else setZoom(next);
    }
  }, []);

  useEffect(() => {
    if (!fitMode || pageCount === 0) return;
    const el = bodyRef.current;
    if (!el) return;
    const mode = fitMode;
    applyFit(mode);
    // A tab coming back from display:none reports the size it already had. Fitting again would change
    // nothing except the scroll position, which jumped to the top of the current page.
    let fitted = `${el.clientWidth}x${el.clientHeight}`;
    // A fit can bring a scrollbar in or take one out, which changes the pane by the bar's thickness;
    // fitting again undoes it, and with pages of different sizes the two sizes alternated for ever.
    // Coming straight back to the size before last is that case: the fit made for the smaller pane
    // stays (it shows the page whole with no scrollbar).
    let previous = "", fittedAt = 0;
    const ro = new ResizeObserver(() => {
      const width = el.clientWidth, height = el.clientHeight, size = `${width}x${height}`;
      if (!width || size === fitted) return;
      const [lastWidth, lastHeight] = fitted.split("x").map(Number);
      const now = performance.now();
      const bounced = size === previous && now - fittedAt < 1000 && Math.abs(width - lastWidth) <= 24 && Math.abs(height - lastHeight) <= 24;
      previous = fitted;
      fitted = size;
      if (bounced && (width > lastWidth || height > lastHeight)) return;
      fittedAt = now;
      applyFit(mode);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitMode, pageCount, applyFit]);

  // A page wider than the pane opens fitted to its width instead of cut off at both sides. Once per
  // document, and only while the reader has not chosen a zoom; a hidden tab waits until it has a size.
  useEffect(() => {
    if (pageCount === 0) return;
    const el = bodyRef.current;
    if (!el) return;
    const fitOnce = () => {
      if (!autoFitRef.current || el.clientWidth === 0) return;
      autoFitRef.current = false;
      const first = sizesRef.current[0];
      if (first && fitModeRef.current === null && first.width * zoomRef.current + PAGE_GAP > el.clientWidth) setFitMode("width");
    };
    fitOnce();
    if (!autoFitRef.current) return;
    const ro = new ResizeObserver(fitOnce);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pageCount]);

  const [pageText, setPageText] = useState("1");
  const pageEditingRef = useRef(false);
  useEffect(() => { pageEditingRef.current = false; setPageText("1"); }, [initialFile]);
  useEffect(() => { if (!pageEditingRef.current) setPageText(String((currentPage) + 1)); }, [currentPage]);

  const filename = initialFile?.split(/[\\/]/).pop();

  function jumpTo(idx: number) {
    const request = navigation.begin(idx);
    if (!request) return;
    // Page fit shows the page being read in full: going to a page of another size gives it its own
    // zoom first; the zoom's layout effect then aligns the pending page.
    if (fitModeRef.current === "page") {
      const next = fitFor(request.page, "page");
      if (next > 0 && next !== zoomRef.current) { setZoom(next); return; }
    }
    scheduleAlignment(request);
  }

  // Horizontal scroll extent: the widest page plus the margin a fitted page has on each side.
  const extentWidth = widestPage(pageSizes) * zoom + PAGE_GAP;

  return (
    <div className={`hwp-root${viewerMode ? " hwp-viewer-mode" : ""}`} data-theme={theme}
      tabIndex={0}
      onPointerDownCapture={focusDocumentViewer}
      onKeyDown={(event) => navigateDocumentKey(event, navigation.current, pageCount, jumpTo)}
      aria-label="문서 뷰어"
      aria-keyshortcuts="PageUp PageDown"
    >
      {showTitleBar && (
        <div className="hwp-titlebar">HWP {filename && `· ${filename}`}</div>
      )}
      {pageCount > 0 && (
        <div className="hwp-toolbar dv-toolbar">
        <div className="dv-group" role="group" aria-label="페이지 이동">
          <button className="dv-button dv-icon" title="이전 페이지 (Page Up)" disabled={pageCount <= 0 || (currentPage) <= 0} onClick={() => jumpTo(navigation.current - 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg></button>
          <input className="dv-page-input" aria-label="페이지 번호" inputMode="numeric" value={pageText} disabled={pageCount <= 0}
            onFocus={() => { pageEditingRef.current = true; }}
            onChange={(e) => setPageText(e.target.value.replace(/[^0-9]/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.currentTarget.value = String((currentPage) + 1); setPageText(e.currentTarget.value); pageEditingRef.current = false; e.currentTarget.blur(); }
            }}
            onBlur={(e) => {
              pageEditingRef.current = false;
              const next = committedPage(e.currentTarget.value, pageCount, currentPage);
              if (next !== (currentPage)) jumpTo(next);
              setPageText(String(next + 1));
            }} />
          <span className="dv-page-total">/ {pageCount}</span>
          <button className="dv-button dv-icon" title="다음 페이지 (Page Down)" disabled={pageCount <= 0 || (currentPage) >= pageCount - 1} onClick={() => jumpTo(navigation.current + 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m10 6 6 6-6 6" /></svg></button>
        </div>
        <div className="dv-group dv-fit-wide" role="group" aria-label="문서 맞춤">
          <button className="dv-button" title="화면 너비에 맞춤" aria-pressed={fitMode === "width"} disabled={pageCount <= 0} onClick={() => { setFitMode("width"); applyFit("width"); }}>너비 맞춤</button>
          <button className="dv-button" title="한 페이지 전체가 화면에 가득 차게" aria-pressed={fitMode === "page"} disabled={pageCount <= 0} onClick={() => { setFitMode("page"); applyFit("page"); }}>페이지 맞춤</button>
        </div>
        <select className="dv-fit-select" aria-label="문서 맞춤" value={fitMode ?? "manual"} disabled={pageCount <= 0} onChange={(e) => { const mode = e.target.value; if (mode === "width" || mode === "page") { setFitMode(mode);  applyFit(mode); } }}>
          <option value="manual" disabled>사용자 배율</option><option value="width">너비 맞춤</option><option value="page">페이지 맞춤</option>
        </select>
        <div className="dv-group" role="group" aria-label="문서 배율">
          <button className="dv-button dv-icon" title="축소" disabled={pageCount <= 0 || zoom <= 0.25} onClick={() => { applyManualZoom(zoomRef.current - 0.1); }}>−</button>
          <span className="dv-zoom-value">{Math.round(zoom * 100)}%</span>
          <button className="dv-button dv-icon" title="확대" disabled={pageCount <= 0 || zoom >= 3} onClick={() => { applyManualZoom(zoomRef.current + 0.1); }}>+</button>
          <button className="dv-button" title="원본 배율" disabled={pageCount <= 0} onClick={() => { applyManualZoom(1); }}>100%</button>
        </div>
        </div>
      )}

      {/*
        .hwp-body is the scroll container bodyRef points to.
        We give it `position: relative` so the inner absolute-positioned
        spacer and pages are correctly offset.
      */}
      <div className="hwp-body" ref={bodyRef}>
        {loading && <div className="hwp-loading">HWP 파싱 중…</div>}
        {error && (
          <div className="hwp-error" title={error.detail}>
            {error.message}
            {error.detail && <div className="hwp-error-detail">{error.detail}</div>}
          </div>
        )}
        {!loading && !error && pageCount === 0 && initialFile && (
          <div className="hwp-loading">표시할 페이지가 없습니다.</div>
        )}

        {pageCount > 0 && (
          /*
           * Outer spacer: height = virtualizer.getTotalSize() tells the scroll
           * container the full virtual scroll height so the scrollbar is correct.
           * position: relative so children can be absolutely placed inside it.
           */
          <div
            style={{
              height: virtualizer.getTotalSize(),
              width: "100%",
              position: "relative",
            }}
          >
            {/* Lets a page wider than the pane be scrolled to its right edge, margin included. */}
            <div className="hwp-extent" style={{ width: extentWidth }} />
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const idx = virtualItem.index;
              const svg = getSvg(idx);
              const size = pageSizes[idx] ?? pageSizes[0] ?? DEFAULT_PAGE;
              const pageW = size.width * zoom;
              const pageH = size.height * zoom;
              return (
                <div
                  key={virtualItem.key}
                  data-page-idx={idx}
                  className="hwp-page"
                  style={{
                    position: "absolute",
                    top: 0,
                    // Centred in the pane; a wider page starts at the left margin so all of it can be
                    // scrolled to (a centring transform pushed its left part to negative x).
                    left: `max(${PAGE_GAP / 2}px, calc((100% - ${pageW}px) / 2))`,
                    transform: `translateY(${virtualItem.start}px)`,
                    width: pageW,
                    height: pageH,
                  }}
                >
                  {svg ? (
                    <PageSvg svg={svg} />
                  ) : (
                    <div
                      className="hwp-page-placeholder"
                      style={{ width: pageW, height: pageH }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
