import { committedPage } from "../../../document-view/pageField";
import { focusDocumentViewer, navigateDocumentKey } from "../../../document-view/keyboard";
import { PageWheel, consumeDocumentZoom } from "../../../document-view/wheel";
import { DocumentNavigation } from "../../../document-view/controller";
import { scrollPageIntoView, visiblePageIndex } from "../../../document-view/navigation";
import { useState, useEffect, useRef, useCallback } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open as dialogOpen } from "@tauri-apps/plugin-dialog";
import * as pdfjsLib from "pdfjs-dist";
// @ts-expect-error — Vite-only `?url` import suffix has no upstream type def
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import TitleBar from "./TitleBar";
import { canvasPixels, devicePixelsPerCssPixel } from "../canvasSize";
import { describePdfError, type PdfLoadError } from "../loadErrors";
import { BundledCMapReaderFactory, BundledStandardFontDataFactory } from "../pdfResources";
import { FILE_RANGE_BYTES, readFileRange, rangeTotal } from "../../../file-domain/fileBytes";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * getDocument() source for a PDF behind a convertFileSrc() URL. Given `url`, pdf.js fetched the
 * file as one response, which WebView2 delivers through the app's window thread: a large PDF froze
 * the whole app while it arrived. Here pdf.js gets the first FILE_RANGE_BYTES and asks for the rest
 * through a range transport, in pieces aligned to its chunk size (it rejects unaligned offsets).
 */
async function pdfSource(url: string) {
  const first = await fetch(url, { headers: { Range: `bytes=0-${FILE_RANGE_BYTES - 1}` } });
  if (first.status !== 206) {
    if (!first.ok) throw new Error(`HTTP ${first.status}`);
    return { data: new Uint8Array(await first.arrayBuffer()) };
  }
  const total = rangeTotal(first);
  const head = new Uint8Array(await first.arrayBuffer());
  if (total === null || total <= head.length) return { data: head };
  const stop = new AbortController();
  const transport = new pdfjsLib.PDFDataRangeTransport(total, head);
  const read = async (begin: number, end: number) => {
    try { return await readFileRange(url, begin, end, stop.signal); }
    catch (error) { if (stop.signal.aborted) throw error; return readFileRange(url, begin, end, stop.signal); } // one retry
  };
  transport.requestDataRange = (begin: number, end: number) => {
    void (async () => {
      for (let at = begin; at < end; at += FILE_RANGE_BYTES) {
        const piece = await read(at, Math.min(end, at + FILE_RANGE_BYTES));
        transport.onDataRange(at, piece);
      }
    })().catch(() => { /* closed meanwhile (aborted), or the file became unreadable */ });
  };
  const abort = transport.abort.bind(transport);
  transport.abort = () => { stop.abort(); abort(); };
  return { range: transport, rangeChunkSize: FILE_RANGE_BYTES, length: total };
}

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface PdfViewerProps {
  initialFile?: string;
  /** Host-controlled theme. The lib no longer maintains its own theme picker
   *  or persistence — `data-theme` is driven entirely by this prop. */
  theme?: Theme;
  /** Retained for source-compat with older consumers; never called from
   *  inside the lib now (theme UI was removed). */
  onThemeChange?: (t: Theme) => void;
  showTitleBar?: boolean;
  /** Hide chrome (theme button — already removed; here for future trim) and
   *  auto-fit page width to the container on load + on resize. */
  viewerMode?: boolean;
}

// Per-page render state tracked outside React state to avoid triggering
// renders on every canvas interaction.
interface PageSlot {
  /** The placeholder <div> element. */
  el: HTMLDivElement;
  /** Canvas currently displayed for this page (null = not yet rendered). */
  canvas: HTMLCanvasElement | null;
  /** In-flight pdf.js RenderTask — cancelled on eviction / scale change. */
  task: pdfjsLib.RenderTask | null;
  /** Scale at which the canvas was last rendered. */
  renderedAtScale: number;
  /** Device pixels per CSS pixel the bitmap was made for (display scaling x app zoom). */
  renderedAtRatio: number;
  /** Near the viewport: set when the page enters the render zone, cleared when it leaves the retain zone. */
  wanted: boolean;
  /** scale=1 기준 페이지 크기 — 로드 시 1회 캐시. 배율 변경/맞춤 계산이
   *  이 값만 곱해 동기로 끝나 getPage 왕복이 필요 없다. */
  naturalWidth: number;
  naturalHeight: number;
}

/** Zone around the pane in which pages are drawn before they are seen (one pane height each way),
 *  and the wider zone outside which a drawn page gives its bitmap back. Only the vertical distance
 *  counts: a page scrolled out sideways stays as it is. */
const RENDER_MARGIN = "100% 100000px";
const RETAIN_MARGIN = "400% 100000px";

/** Zoomed size of a page box. Narrower than the pane it is centred in it; wider, it starts at the
 *  left so all of it can be scrolled to (centring every page in the widest one pushed page 1 aside). */
function sizeSlot(slot: PageSlot, scale: number) {
  const width = slot.naturalWidth * scale;
  slot.el.style.width = `${width}px`;
  slot.el.style.height = `${slot.naturalHeight * scale}px`;
  slot.el.style.marginLeft = `max(0px, calc((100% - ${width}px) / 2))`;
}

/** Give a page's bitmap back (a canvas keeps width x height x 4 bytes for as long as it exists). */
function releaseCanvas(slot: PageSlot) {
  slot.task?.cancel();
  slot.task = null;
  if (slot.canvas) {
    slot.canvas.width = 0;
    slot.canvas.height = 0;
    slot.canvas.remove();
    slot.canvas = null;
  }
  slot.renderedAtScale = 0;
  slot.renderedAtRatio = 0;
}

export default function PdfViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
}: PdfViewerProps) {
  const theme: Theme = themeProp ?? "dark";
  const [filePath, setFilePath] = useState<string>(initialFile ?? "");
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  // 페이지 입력칸 — 스크롤이 갱신하는 pageNum 과 분리된 로컬 버퍼. 예전엔
  // value={pageNum} 에 키 입력마다 goToPage 라서, 칸을 비우면 1페이지로
  // 점프하고 smooth 스크롤 중 onScroll 이 pageNum 을 덮어써 타이핑 중 값이
  // 바뀌었다. 이동은 Enter/blur 로만 커밋한다.
  const [pageText, setPageText] = useState("1");
  const pageEditingRef = useRef(false);
  const [scale, setScale] = useState(1.2);
  /** 자동 맞춤 모드 — "width"=너비 맞춤(기본), "page"=한 페이지 전체가
   *  화면에 가득 차게, null=수동 배율(줌 조작 시 해제). */
  const [fitMode, setFitModeState] = useState<"width" | "page" | null>("width");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<PdfLoadError | null>(null);

  const viewerRef = useRef<HTMLDivElement>(null);
  const pagesContainerRef = useRef<HTMLDivElement>(null);

  // Stable refs so callbacks always see the latest values without re-subscribing.
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const scaleRef = useRef(scale);
  const slotsRef = useRef<PageSlot[]>([]);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const retainObserverRef = useRef<IntersectionObserver | null>(null);
  /** Invisible strut as wide as the widest page: the horizontal scroll range, right margin included. */
  const extentRef = useRef<HTMLDivElement | null>(null);
  const buildGenRef = useRef(0);
  /** Device pixels per CSS pixel around the viewer; the last known value while it is hidden. */
  const pixelRatioRef = useRef(1);
  const measurePixelRatio = useCallback(() => {
    const v = viewerRef.current;
    if (v && v.offsetWidth > 0) {
      const zoom = (v as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom;
      const next = devicePixelsPerCssPixel(window.devicePixelRatio, v.getBoundingClientRect().width, v.offsetWidth, zoom);
      if (next) pixelRatioRef.current = next;
    }
    return pixelRatioRef.current;
  }, []);

  // Keep refs in sync with state.

  useEffect(() => { scaleRef.current = scale; }, [scale]);
  const [navigation] = useState(() => new DocumentNavigation(index => setPageNum(index + 1)));
  const applyManualZoom = useCallback((next: number) => {
    const value = Math.max(0.25, Math.min(4, +next.toFixed(2)));
    setFitMode(null);
    if (value === scaleRef.current || !navigation.begin()) return;
    // Reserve the current page before geometry changes, including rapid input.
    scaleRef.current = value;
    setScale(value);
  }, [navigation]);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const fitModeRef = useRef<"width" | "page" | null>("width");
  fitModeRef.current = fitMode;
  const setFitMode = (mode: "width" | "page" | null) => {
    fitModeRef.current = mode;
    setFitModeState(mode);
  };

  useEffect(() => { if (!pageEditingRef.current) setPageText(String(pageNum)); }, [pageNum]);

  // ─── Render a single page into its slot canvas ───────────────────────────

  const renderPage = useCallback(async (pageIndex: number) => {
    const doc = pdfDocRef.current;
    const slot = slotsRef.current[pageIndex];
    if (!doc || !slot) return;

    const currentScale = scaleRef.current;
    const ratio = measurePixelRatio();

    // Cancel any in-flight task for this slot.
    if (slot.task) {
      slot.task.cancel();
      slot.task = null;
    }

    // If there's an existing canvas already rendered at this scale for this display, skip.
    if (slot.canvas && slot.renderedAtScale === currentScale && slot.renderedAtRatio === ratio) return;

    let page: pdfjsLib.PDFPageProxy | null = null;
    try {
      page = await doc.getPage(pageIndex + 1); // pdf.js pages are 1-based
      if (pdfDocRef.current !== doc || slotsRef.current[pageIndex] !== slot || scaleRef.current !== currentScale) return;
      // Scrolled far away while the page was being fetched: nothing to draw, nothing to keep.
      if (!slot.wanted) return;
      const viewport = page.getViewport({ scale: currentScale });
      // The bitmap is sized in device pixels: CSS pixels alone look soft on a scaled display or
      // under the app's UI zoom. Very large pages are capped and stretched instead.
      const pixels = canvasPixels(viewport.width, viewport.height, ratio);

      // Reuse or create the canvas element.
      let canvas = slot.canvas;
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.className = "pd-page-canvas";
        canvas.dataset.pageNum = String(pageIndex + 1);
        slot.el.innerHTML = "";
        slot.el.appendChild(canvas);
        slot.canvas = canvas;
      }

      // Resize canvas to new dimensions (also clears it). CSS 크기도 함께
      // 고정한다 — 배율 변경 시 이 CSS 크기를 스트레치해 즉시 프리뷰를 만들
      // 수 있도록 기준을 명시해 두는 것.
      canvas.width = pixels.width;
      canvas.height = pixels.height;
      canvas.style.width = `${pixels.cssWidth}px`;
      canvas.style.height = `${pixels.cssHeight}px`;

      // Update the placeholder to the page's real size (it was a guess if the size could not be read).
      slot.naturalWidth = viewport.width / currentScale;
      slot.naturalHeight = viewport.height / currentScale;
      sizeSlot(slot, currentScale);

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const transform = pixels.ratio === 1 ? undefined : [pixels.ratio, 0, 0, pixels.ratio, 0, 0];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const task = page.render({ canvasContext: ctx, viewport, canvas, transform } as any);
      slot.task = task;
      await task.promise;

      // Only mark success if this task wasn't superseded.
      if (slot.task === task) {
        slot.renderedAtScale = currentScale;
        slot.renderedAtRatio = ratio;
        slot.task = null;
      }
    } catch (e: unknown) {
      // RenderingCancelledException is expected — don't log it as an error.
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes("cancelled") && !msg.includes("Cancelled")) {
        console.error(`Page ${pageIndex + 1} render failed:`, e);
      }
    } finally {
      page?.cleanup();
    }
  }, [measurePixelRatio]);

  /** Apply a scale to every page box and to the horizontal scroll range. */
  const sizeSlots = useCallback((nextScale: number) => {
    let widest = 0;
    for (const slot of slotsRef.current) {
      sizeSlot(slot, nextScale);
      widest = Math.max(widest, slot.naturalWidth);
    }
    const v = viewerRef.current;
    const margin = v ? parseFloat(getComputedStyle(v).paddingRight) || 0 : 0;
    if (extentRef.current) extentRef.current.style.width = `${widest * nextScale + margin}px`;
  }, []);

  /** Ask the render observer again about every page (it only reports changes on its own). */
  const refreshVisible = useCallback(() => {
    const observer = observerRef.current;
    if (!observer) return;
    for (const slot of slotsRef.current) {
      observer.unobserve(slot.el);
      observer.observe(slot.el);
    }
  }, []);

  // ─── Page navigation ──────────────────────────────────────────────────────
  // (buildSlots/[scale] 이펙트보다 앞에 둔다 — 둘 다 재정렬에 이 함수를 쓴다.)

  /** Scroll a page to the top of the pane at the current scale (fit and zoom changes end here). */
  const alignToPage = useCallback((n: number) => {
    const v = viewerRef.current;
    if (!v) return;
    const request = navigation.begin(n - 1);
    if (!request) return;
    requestAnimationFrame(() => {
      if (!navigation.isCurrent(request)) return;
      const slot = slotsRef.current[request.page];
      if (!slot) return;
      scrollPageIntoView(v, slot.el);
      // Every page is in view at the left end; one scrolled out sideways (next to a wider page) is brought back.
      const box = v.getBoundingClientRect(), rect = slot.el.getBoundingClientRect();
      if (rect.right <= box.left + 1 || rect.left >= box.right - 1) v.scrollLeft = 0;
      // The page just gone to wins while it is shown in full (the last pages cannot reach the top).
      navigation.complete(request, visiblePageIndex(v, slotsRef.current.map(s => s.el), request.page));
    });
  }, []);

  /** Navigation by the reader (buttons, keys, wheel, page field). Page fit shows the page being read
   *  in full: a page of another size gets its own scale first, and the [scale] effect then aligns it. */
  const goToPage = useCallback((n: number) => {
    const v = viewerRef.current;
    const slots = slotsRef.current;
    const target = slots[Math.max(0, Math.min(slots.length - 1, n - 1))];
    if (fitModeRef.current === "page" && v && target && v.clientWidth > 0) {
      const cs = getComputedStyle(v);
      const roomX = Math.max(64, v.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
      const roomY = Math.max(64, v.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
      const next = Math.min(roomX / target.naturalWidth, roomY / target.naturalHeight);
      if (Number.isFinite(next) && next > 0.05 && next < 10 && Math.abs(next - scaleRef.current) >= 0.00001) {
        if (navigation.begin(n - 1)) setScale(next);
        return;
      }
    }
    alignToPage(n);
  }, [alignToPage]);

  // ─── Cancel + clear all in-flight renders ────────────────────────────────

  const cancelAllTasks = useCallback(() => {
    for (const slot of slotsRef.current) {
      if (slot.task) {
        slot.task.cancel();
        slot.task = null;
      }
    }
  }, []);

  // ─── Build placeholder elements for all pages ────────────────────────────
  // Called once per document load. Heights are estimated from page 1's
  // aspect ratio initially; each slot updates to its true size when rendered.

  const buildSlots = useCallback(async (doc: pdfjsLib.PDFDocumentProxy) => {
    const container = pagesContainerRef.current;
    if (!container) return;

    // React StrictMode(dev) 는 이 effect 를 연달아 2번 실행한다. 가드 없이는
    // 두 실행이 서로 모른 채 같은 container 에 placeholder 를 겹쳐 append 해
    // 페이지 수가 2배 가까이로 불어났다(예: 6페이지 문서에 11개 DOM 노출) —
    // 그 상태에서 offsetTop 기반 페이지 이동/인디케이터가 실제 화면과 완전히
    // 어긋나 "페이지 이동이 전혀 안 된다"로 보였다. 세대 토큰으로, 뒤이어
    // 시작된 실행이 있으면 매 await 뒤 즉시 중단한다.
    const myGen = ++buildGenRef.current;

    // Disconnect old observers and cancel old tasks.
    if (observerRef.current) {
      observerRef.current.disconnect();
      observerRef.current = null;
    }
    retainObserverRef.current?.disconnect();
    retainObserverRef.current = null;
    cancelAllTasks();
    slotsRef.current.forEach(releaseCanvas);
    slotsRef.current = [];
    container.innerHTML = "";
    const extent = document.createElement("div");
    extent.className = "pd-extent";
    container.appendChild(extent);
    extentRef.current = extent;

    // Create one placeholder div per page. We compute each page's viewport
    // dimensions up-front so placeholders have correct heights for the
    // scrollbar — without this, the scroll extent would be wrong until pages
    // render.
    const slots: PageSlot[] = [];
    for (let i = 0; i < doc.numPages; i++) {
      if (buildGenRef.current !== myGen) return; // superseded — 중단

      const placeholder = document.createElement("div");
      placeholder.className = "pd-page-placeholder";
      placeholder.dataset.pageIndex = String(i);

      // Fetch page once to cache its natural (scale=1) dimensions.
      // placeholder 크기는 루프 도중 scale 이 바뀌어도(자동 맞춤 등) 어긋나지
      // 않도록 항상 최신 scaleRef 로 계산한다.
      let nw = 612, nh = 792; // US Letter 폴백 — 렌더 시 실측으로 교정됨
      try {
        const page = await doc.getPage(i + 1);
        if (buildGenRef.current !== myGen) { page.cleanup(); return; }
        const natural = page.getViewport({ scale: 1 });
        nw = natural.width;
        nh = natural.height;
        page.cleanup();
      } catch { /* 폴백 크기 사용 */ }
      if (buildGenRef.current !== myGen) return; // await 이후 재확인

      const slot: PageSlot = {
        el: placeholder,
        canvas: null,
        task: null,
        renderedAtScale: 0,
        renderedAtRatio: 0,
        wanted: false,
        naturalWidth: nw,
        naturalHeight: nh,
      };
      sizeSlot(slot, scaleRef.current);
      container.appendChild(placeholder);
      slots.push(slot);
    }
    if (buildGenRef.current !== myGen) return;
    slotsRef.current = slots;
    // The fit scale usually arrives while the loop above is still running: boxes made before it
    // kept the default scale, and nothing resized them until they were drawn.
    sizeSlots(scaleRef.current);
    if (navigation.pending) alignToPage(navigation.pending.page + 1);

    const pageIndexOf = (entry: IntersectionObserverEntry) =>
      parseInt((entry.target as HTMLElement).dataset.pageIndex ?? "-1", 10);

    // Pages are drawn when they come within one pane height of the viewport, so normal scrolling
    // and page-by-page reading find them ready.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const slot = slotsRef.current[pageIndexOf(entry)];
          if (!slot || !entry.isIntersecting) continue;
          slot.wanted = true;
          // Fire-and-forget; renderPage handles its own cancellation.
          void renderPage(pageIndexOf(entry));
        }
      },
      { root: viewerRef.current, rootMargin: RENDER_MARGIN, threshold: 0 }
    );
    // A drawn page keeps its bitmap while it stays within a few pane heights (scrolling back is
    // instant) and gives it back beyond that: a long document used to keep every page it had shown.
    const retain = new IntersectionObserver(
      (entries) => {
        const root = viewerRef.current;
        // A hidden tab reports every page as outside; its pages must survive until it is shown again.
        if (!root || root.clientWidth === 0 || root.clientHeight === 0) return;
        for (const entry of entries) {
          if (entry.isIntersecting || !entry.rootBounds || entry.rootBounds.height === 0) continue;
          const slot = slotsRef.current[pageIndexOf(entry)];
          if (!slot) continue;
          slot.wanted = false;
          releaseCanvas(slot);
        }
      },
      { root: viewerRef.current, rootMargin: RETAIN_MARGIN, threshold: 0 }
    );

    for (const slot of slots) { observer.observe(slot.el); retain.observe(slot.el); }
    observerRef.current = observer;
    retainObserverRef.current = retain;
  }, [cancelAllTasks, renderPage, sizeSlots]);

  // ─── Load PDF ─────────────────────────────────────────────────────────────

  const loadPdf = useCallback(async (path: string) => {
    pageEditingRef.current = false;
    setPageText("1");
    const session = navigation.reset();
    buildGenRef.current++;
    observerRef.current?.disconnect();
    retainObserverRef.current?.disconnect();
    cancelAllTasks();
    slotsRef.current.forEach(releaseCanvas);
    slotsRef.current = [];
    extentRef.current = null;
    pagesContainerRef.current?.replaceChildren();
    void loadingTaskRef.current?.destroy().catch(() => {});
    loadingTaskRef.current = null;
    const previous = pdfDocRef.current;
    pdfDocRef.current = null;
    void previous?.destroy().catch(() => {});
    setPdfDoc(null);
    setPageCount(0);
    setLoading(true);
    setError(null);
    try {
      // CMaps and the two standard fonts without a system match come from files bundled with the app.
      const source = await pdfSource(convertFileSrc(path));
      if (!navigation.isSession(session)) { (source as { range?: pdfjsLib.PDFDataRangeTransport }).range?.abort(); return; }
      const loadingTask = pdfjsLib.getDocument({
        ...source,
        CMapReaderFactory: BundledCMapReaderFactory,
        StandardFontDataFactory: BundledStandardFontDataFactory,
      });
      loadingTaskRef.current = loadingTask;
      const doc = await loadingTask.promise;
      if (!navigation.isSession(session)) { await doc.destroy(); return; }
      loadingTaskRef.current = null;
      pdfDocRef.current = doc;
      navigation.setCount(doc.numPages);
      setPdfDoc(doc);
      setPageCount(doc.numPages);
      setFilePath(path);
    } catch (e) {
      if (navigation.isSession(session)) setError(describePdfError(e));
    } finally {
      if (navigation.isSession(session)) setLoading(false);
    }
  }, [navigation, cancelAllTasks]);

  useEffect(() => { if (initialFile) void loadPdf(initialFile); }, [initialFile, loadPdf]);
  // Re-enable auto-fit whenever a new file is loaded.
  useEffect(() => { setFitMode("width"); }, [filePath]);

  // ─── Build slots when a new document loads ────────────────────────────────

  useEffect(() => {
    if (!pdfDoc) return;
    void buildSlots(pdfDoc);
  }, [pdfDoc, buildSlots]);

  // ─── Scale change: re-measure placeholders + re-render visible pages ─────

  // 정식 재렌더 디바운스 — 연속 줌(ctrl+휠)마다 재렌더하지 않고 잦아든 뒤 1회.
  const rerenderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const slots = slotsRef.current;
    if (!pdfDocRef.current || slots.length === 0) return;

    // Cancel all in-flight renders immediately — 이전 배율의 결과는 버린다.
    cancelAllTasks();

    // 캐시된 natural 크기로 동기 재측정. 기존 캔버스는 비트맵을 건드리지 않고
    // CSS 크기만 늘려 즉시(흐릿한) 프리뷰를 보여준다 — 비트맵 리사이즈는
    // 픽셀을 지워 화면이 사라지므로 금물. getPage 왕복 0회라 페이지 수와
    // 무관하게 프레임 안에 끝난다.
    sizeSlots(scale);
    for (const slot of slots) {
      slot.renderedAtScale = 0; // force re-render when observed
      if (slot.canvas) {
        slot.canvas.style.width = `${slot.naturalWidth * scale}px`;
        slot.canvas.style.height = `${slot.naturalHeight * scale}px`;
      }
    }

    // applyFit 이 예약해 둔 재정렬 — 위 루프로 slot 크기가 이미 새 배율
    // 반영됐으니(동기 스타일 대입 직후 offsetTop 을 읽으면 브라우저가 강제로
    // 리플로우한다) 지금 스크롤해도 정확한 위치로 간다. 사용자 조작이 아닌
    // 보정이므로 애니메이션 없이 즉시.
    if (navigation.pending) alignToPage(navigation.pending.page + 1);

    // 줌이 잦아든 뒤 한 번만 정식 재렌더. observer 재등록으로 현재 보이는
    // 페이지의 intersection 콜백을 다시 발화시킨다(등록 셋이 바뀌지 않으면
    // 콜백이 다시 오지 않으므로).
    if (rerenderTimerRef.current) clearTimeout(rerenderTimerRef.current);
    rerenderTimerRef.current = setTimeout(() => {
      rerenderTimerRef.current = null;
      refreshVisible();
    }, 180);
  }, [scale, cancelAllTasks, alignToPage, sizeSlots, refreshVisible]);

  // ─── Display scaling / app zoom change: redraw the visible pages at the new pixel density ───

  useEffect(() => {
    const v = viewerRef.current;
    if (!v || !pdfDoc) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = () => {
      const before = pixelRatioRef.current;
      if (measurePixelRatio() === before) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; refreshVisible(); }, 180);
    };
    // The app's UI zoom resizes the pane. Display scaling changes without any resize (the window is
    // moved to another display, or the setting is changed): a resolution query is the one signal,
    // and it has to be made again for each new value.
    const observer = new ResizeObserver(check);
    observer.observe(v);
    let resolution: MediaQueryList | null = null;
    const onResolution = () => { watchResolution(); check(); };
    const watchResolution = () => {
      resolution?.removeEventListener("change", onResolution);
      resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution.addEventListener("change", onResolution);
    };
    watchResolution();
    return () => {
      observer.disconnect();
      resolution?.removeEventListener("change", onResolution);
      if (timer) clearTimeout(timer);
    };
  }, [pdfDoc, measurePixelRatio, refreshVisible]);

  // ─── Auto-fit: compute scale to match container width ────────────────────

  const applyFit = useCallback(async (mode: "width" | "page") => {
    if (fitModeRef.current !== mode) return;
    const container = viewerRef.current;
    const doc = pdfDocRef.current;
    if (!container || !doc) return;
    // 숨겨진 패널(탭 전환 등)은 폭이 0 — 여기서 맞추면 10% 축소로 굳는다.
    // ResizeObserver 가 다시 보일 때 재시도한다.
    if (container.clientWidth === 0) return;
    const request = navigation.begin();
    if (!request) return;
    // 실제 컨테이너 패딩을 빼야 맞춤 후 스크롤바가 생기지 않는다.
    const cs = getComputedStyle(container);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    // Pages may differ in size: fit the one being read (page 1 while the page boxes are still being made).
    const current = slotsRef.current[request.page] ?? slotsRef.current[0];
    let nw = current?.naturalWidth;
    let nh = current?.naturalHeight;
    if (!nw || !nh) {
      try {
        const page = await doc.getPage(1);
        const v = page.getViewport({ scale: 1 });
        nw = v.width;
        nh = v.height;
        page.cleanup();
      } catch { navigation.fail(request); return; /* 문서 파기 직후 등 */ }
    }
    if (fitModeRef.current !== mode || pdfDocRef.current !== doc) { navigation.fail(request); return; }
    const targetW = Math.max(64, container.clientWidth - padX);
    let next = targetW / nw;
    if (mode === "page") {
      // 페이지 맞춤 — 한 페이지 전체가 화면에 들어오도록 세로도 함께 제한.
      const targetH = Math.max(64, container.clientHeight - padY);
      next = Math.min(next, targetH / nh);
    }
    if (Number.isFinite(next) && next > 0.05 && next < 10) {
      // 배율이 바뀌면 같은 scrollTop(px) 이 가리키는 내용이 달라진다 — 전에
      // 너비맞춤으로 두 페이지 경계쯤에 스크롤해 둔 채 "페이지" 를 누르면,
      // 배율만 바뀌고 스크롤은 그대로라 어느 쪽도 아닌 어중간한 위치가
      // 보였다. 현재 페이지 기준으로 다시 정렬되도록 예약해 둔다([scale]
      // 이펙트가 이 배율의 레이아웃이 실제로 반영된 뒤 소비).
      if (!navigation.isCurrent(request)) return;
      if (Math.abs(next - scaleRef.current) < 0.00001) {
        alignToPage(request.page + 1);
      } else setScale(next);
    } else navigation.fail(request);
  }, [alignToPage]);

  useEffect(() => {
    if (!pdfDoc || !fitMode) return;
    const container = viewerRef.current;
    if (!container) return;
    const mode = fitMode;
    void applyFit(mode);
    // A tab coming back from display:none reports the size it already had. Fitting again would change
    // nothing except the scroll position, which jumped to the top of the current page.
    let fitted = `${container.clientWidth}x${container.clientHeight}`;
    // A fit can bring a scrollbar in or take one out, which changes the pane by the bar's thickness;
    // fitting again undoes it, and with pages of different sizes the two sizes alternated for ever.
    // Coming straight back to the size before last is that case: the fit made for the smaller pane
    // stays (it shows the page whole with no scrollbar).
    let previous = "", fittedAt = 0;
    const observer = new ResizeObserver(() => {
      const width = container.clientWidth, height = container.clientHeight, size = `${width}x${height}`;
      if (!width || size === fitted) return;
      const [lastWidth, lastHeight] = fitted.split("x").map(Number);
      const now = performance.now();
      const bounced = size === previous && now - fittedAt < 1000 && Math.abs(width - lastWidth) <= 24 && Math.abs(height - lastHeight) <= 24;
      previous = fitted;
      fitted = size;
      if (bounced && (width > lastWidth || height > lastHeight)) return;
      fittedAt = now;
      void applyFit(mode);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [pdfDoc, fitMode, applyFit]);

  // ─── Ctrl+wheel zoom ──────────────────────────────────────────────────────

  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    // 페이지 모드 휠 넘김 — 틱 누적/쿨다운으로 휠 한 번(터치패드 관성 포함)에
    // 정확히 한 장만 넘어가게 한다.
    const wheel = new PageWheel();
    const zoomWheel = new PageWheel();
    const onWheel = (e: WheelEvent) => {
      const direction = consumeDocumentZoom(e, zoomWheel, performance.now());
      if (direction !== null) {
        wheel.reset();
        if (direction) { applyManualZoom(scaleRef.current + direction * 0.1); }
        return;
      }
      // 페이지 모드: 한 페이지가 화면에 통째로 들어와 있으므로 자유 스크롤
      // 대신 휠 = 한 장씩 넘기기.
      if (fitModeRef.current !== "page") { wheel.reset(); return; }
      e.preventDefault();
      const dir = wheel.consume(e.deltaY, e.deltaMode, performance.now());
      if (!dir) return;
      const total = pdfDocRef.current?.numPages ?? 1;
      const target = navigation.current + 1 + dir;
      if (target >= 1 && target <= total) goToPage(target);
    };
    v.addEventListener("wheel", onWheel, { passive: false });
    return () => v.removeEventListener("wheel", onWheel);
  }, [pdfDoc, goToPage, applyManualZoom]);

  // ─── Space+drag panning ("hand tool") ────────────────────────────────────

  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    let spaceArmed = false;
    let panning = false;
    let startX = 0, startY = 0, startLeft = 0, startTop = 0;

    const setArmed = (on: boolean) => {
      if (spaceArmed === on) return;
      spaceArmed = on;
      v.classList.toggle("pd-pan-armed", on);
      if (!on) {
        panning = false;
        v.classList.remove("pd-panning");
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        setArmed(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space" || e.key === " ") setArmed(false);
    };

    const onDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      if (!spaceArmed) return;
      const t = e.target as HTMLElement;
      if (t.closest("button, input, a")) return;
      panning = true;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = v.scrollLeft;
      startTop = v.scrollTop;
      v.classList.add("pd-panning");
      e.preventDefault();
    };
    const onMove = (e: MouseEvent) => {
      if (!panning) return;
      v.scrollLeft = startLeft - (e.clientX - startX);
      v.scrollTop = startTop - (e.clientY - startY);
    };
    const onUp = () => {
      if (!panning) return;
      panning = false;
      v.classList.remove("pd-panning");
    };
    const onBlur = () => setArmed(false);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    v.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      v.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [pdfDoc]);

  // ─── Scroll → update current page indicator ──────────────────────────────

  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    const onScroll = () => {
      if (navigation.pending) return;
      const index = visiblePageIndex(v, slotsRef.current.map(slot => slot.el));
      navigation.observe(index);
    };
    v.addEventListener("scroll", onScroll, { passive: true });
    return () => v.removeEventListener("scroll", onScroll);
  }, [pdfDoc]);

  // ─── Cleanup on unmount ───────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      if (rerenderTimerRef.current) clearTimeout(rerenderTimerRef.current);
      if (observerRef.current) observerRef.current.disconnect();
      retainObserverRef.current?.disconnect();
      cancelAllTasks();
      slotsRef.current.forEach(releaseCanvas);
      // pdf.js PDFDocumentProxy 는 WASM 힙 + 워커 작업 풀을 잡고 있어 언마운트 시
      // 반드시 destroy 해야 누수가 없다(파일 전환 시엔 loadPdf 가 이미 destroy 함).
      navigation.invalidate();
      buildGenRef.current++;
      void loadingTaskRef.current?.destroy().catch(() => {});
      loadingTaskRef.current = null;
      void pdfDocRef.current?.destroy().catch(() => {});
    };
  }, [cancelAllTasks]);

  const openFile = async () => {
    const selected = await dialogOpen({
      multiple: false,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (selected && typeof selected === "string") loadPdf(selected);
  };

  return (
    // pd-root: 루트 플렉스 골격은 반드시 pd.css(styles.css 로 export되는 파일)에
    // 있어야 한다. 예전엔 .app-container 스타일이 데모 전용 App.css 에만 있어서,
    // 호스트(타일 앱)에선 우연히 markdown.css 의 동명 규칙이 로드된 경우에만
    // 레이아웃이 성립했고, 아니면 루트가 block 이 되어 .pd-viewer 의 flex:1 이
    // 무시됨 → 뷰어가 콘텐츠 높이로 부풀어 스크롤(휠·페이지 이동)이 죽었다.
    <div className="app-container pd-root" data-theme={theme}
      tabIndex={0}
      onPointerDownCapture={focusDocumentViewer}
      onKeyDown={(event) => navigateDocumentKey(event, navigation.current, pageCount, (page) => goToPage(page + 1))}
      aria-label="문서 뷰어"
      aria-keyshortcuts="PageUp PageDown"
    >
      {showTitleBar && <TitleBar />}

      <div className="pd-toolbar dv-toolbar">
        {!viewerMode && <button className="dv-button" onClick={openFile}>열기</button>}
        <div className="dv-group" role="group" aria-label="페이지 이동">
          <button className="dv-button dv-icon" title="이전 페이지 (Page Up)" disabled={pageCount <= 0 || (pageNum - 1) <= 0} onClick={() => goToPage((navigation.current - 1) + 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg></button>
          <input className="dv-page-input" aria-label="페이지 번호" inputMode="numeric" value={pageText} disabled={pageCount <= 0}
            onFocus={() => { pageEditingRef.current = true; }}
            onChange={(e) => setPageText(e.target.value.replace(/[^0-9]/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.currentTarget.value = String((pageNum - 1) + 1); setPageText(e.currentTarget.value); pageEditingRef.current = false; e.currentTarget.blur(); }
            }}
            onBlur={(e) => {
              pageEditingRef.current = false;
              const next = committedPage(e.currentTarget.value, pageCount, pageNum - 1);
              if (next !== (pageNum - 1)) goToPage((next) + 1);
              setPageText(String(next + 1));
            }} />
          <span className="dv-page-total">/ {pageCount}</span>
          <button className="dv-button dv-icon" title="다음 페이지 (Page Down)" disabled={pageCount <= 0 || (pageNum - 1) >= pageCount - 1} onClick={() => goToPage((navigation.current + 1) + 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m10 6 6 6-6 6" /></svg></button>
        </div>
        <div className="dv-group dv-fit-wide" role="group" aria-label="문서 맞춤">
          <button className="dv-button" title="화면 너비에 맞춤" aria-pressed={fitMode === "width"} disabled={pageCount <= 0} onClick={() => { setFitMode("width"); void applyFit("width"); }}>너비 맞춤</button>
          <button className="dv-button" title="한 페이지 전체가 화면에 가득 차게" aria-pressed={fitMode === "page"} disabled={pageCount <= 0} onClick={() => { setFitMode("page"); void applyFit("page"); }}>페이지 맞춤</button>
        </div>
        <select className="dv-fit-select" aria-label="문서 맞춤" value={fitMode ?? "manual"} disabled={pageCount <= 0} onChange={(e) => { const mode = e.target.value; if (mode === "width" || mode === "page") { setFitMode(mode);  void applyFit(mode); } }}>
          <option value="manual" disabled>사용자 배율</option><option value="width">너비 맞춤</option><option value="page">페이지 맞춤</option>
        </select>
        <div className="dv-group" role="group" aria-label="문서 배율">
          <button className="dv-button dv-icon" title="축소" disabled={pageCount <= 0 || scale <= 0.25} onClick={() => { applyManualZoom(scaleRef.current - 0.1); }}>−</button>
          <span className="dv-zoom-value">{Math.round(scale * 100)}%</span>
          <button className="dv-button dv-icon" title="확대" disabled={pageCount <= 0 || scale >= 4} onClick={() => { applyManualZoom(scaleRef.current + 0.1); }}>+</button>
          <button className="dv-button" title="원본 배율" disabled={pageCount <= 0} onClick={() => { applyManualZoom(1); }}>100%</button>
        </div>
      </div>

      {!pdfDoc && !loading ? (
        <div className="pd-empty">
          <div className="pd-empty-icon">📕</div>
          <div className="pd-empty-message" title={error?.detail}>{error ? error.message : "PDF 파일을 열어주세요"}</div>
          {error?.detail && <div className="pd-empty-detail">{error.detail}</div>}
          <button className="pd-open-btn" onClick={openFile}>파일 열기</button>
        </div>
      ) : (
        <div ref={viewerRef} className="pd-viewer">
          {loading && (
            <div style={{ color: "var(--pd-text-dim)", padding: 40, textAlign: "center" }}>
              불러오는 중…
            </div>
          )}
          <div ref={pagesContainerRef} className="pd-pages" />
        </div>
      )}

      {filePath && (
        <div className="pd-status">
          <span>{filePath}</span>
          {pdfDoc && (
            <>
              <span>·</span>
              <span>{pageCount}쪽</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
