import { committedPage } from "../../../document-view/pageField";
import { focusDocumentViewer, navigateDocumentKey } from "../../../document-view/keyboard";
import { PageWheel, consumeDocumentZoom } from "../../../document-view/wheel";
import { DocumentNavigation, type PageRequest } from "../../../document-view/controller";
import { largePptx, type LargeDocument } from "../../../document-view/largeDocument";
import { scrollPageIntoView, visiblePageIndex } from "../../../document-view/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  PptxViewer as Renderer,
  type ZipParseLimits,
} from "@aiden0z/pptx-renderer";
import { fetchFileBytes } from "../../../file-domain/fileBytes";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

const MIB = 1024 * 1024;

/** Zip limits for a deck opened from the user's own disk. Nothing else guards a .pptx (the app's
 *  DocumentGate covers spreadsheets and databases only), so a deck with a large picture or video has to
 *  pass while a zip bomb must not. Media is stored almost uncompressed and a real deck unpacks to little
 *  more than its file size: small files get the renderer's own totals for untrusted input, and the
 *  allowance then grows with the file. */
export function pptxZipLimits(fileBytes: number): ZipParseLimits {
  const size = Number.isFinite(fileBytes) && fileBytes > 0 ? fileBytes : 0;
  const total = Math.min(2048 * MIB, Math.max(256 * MIB, size * 4));
  return {
    maxEntries: 50000,
    maxEntryUncompressedBytes: Math.min(1024 * MIB, Math.max(64 * MIB, size * 2)),
    maxTotalUncompressedBytes: total,
    maxMediaBytes: total,
    maxConcurrency: 8,
  };
}

/** The whole file is read into one buffer inside the app's own window, so there is a ceiling. */
export const PPTX_MAX_FILE_BYTES = 1024 * MIB;

/** Message for a file above the ceiling, null for a file that may be read. */
export function pptxTooLarge(fileBytes: number): string | null {
  if (!(fileBytes > PPTX_MAX_FILE_BYTES)) return null;
  return `파일이 너무 커서(${(fileBytes / 1024 / MIB).toFixed(1)} GB) 미리보기를 열지 않았어요. PowerPoint에서 열어 주세요.`;
}

export type PptxContainer = "empty" | "pptx" | "zip" | "encrypted" | "legacy" | "ole" | "other";

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const NAME_WINDOW = MIB;

/** Is a part name present near either end of the file? Zip entry names are plain bytes (local headers
 *  at the start, the directory at the end); the stream names of an OLE file are UTF-16. */
function hasName(bytes: Uint8Array, name: string, wide: boolean): boolean {
  const pattern: number[] = [];
  for (let i = 0; i < name.length; i++) { pattern.push(name.charCodeAt(i)); if (wide) pattern.push(0); }
  const within = (start: number, end: number) => {
    for (let i = Math.max(0, start); i + pattern.length <= end; i++) {
      let j = 0;
      while (j < pattern.length && bytes[i + j] === pattern[j]) j++;
      if (j === pattern.length) return true;
    }
    return false;
  };
  return within(0, Math.min(bytes.length, NAME_WINDOW))
    || (bytes.length > NAME_WINDOW && within(bytes.length - NAME_WINDOW, bytes.length));
}

/** What the file really is, whatever its extension says. A password-protected deck and a legacy .ppt
 *  are both OLE compound files, not zip archives. */
export function pptxContainer(bytes: Uint8Array): PptxContainer {
  if (bytes.length === 0) return "empty";
  if (OLE_SIGNATURE.every((value, index) => bytes[index] === value)) {
    if (hasName(bytes, "EncryptedPackage", true)) return "encrypted";
    if (hasName(bytes, "PowerPoint Document", true)) return "legacy";
    return "ole";
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return hasName(bytes, "ppt/presentation.xml", false) ? "pptx" : "zip";
  return "other";
}

export const PPTX_NO_SLIDES = "슬라이드가 없는 프레젠테이션이에요.";

/** Message for a file that cannot be shown. The file's signature decides first: the renderer reports an
 *  encrypted or legacy file as a broken zip (with jszip's English text), and opens some other files as a
 *  deck with no slides and no error at all. */
export function pptxFailure(bytes: Uint8Array, error?: unknown): string {
  switch (pptxContainer(bytes)) {
    case "empty": return "빈 파일이에요(0바이트).";
    case "encrypted": return "암호로 보호된 프레젠테이션이라 미리 볼 수 없어요. PowerPoint에서 암호를 입력해 열어 주세요.";
    case "legacy": return "구형 PowerPoint 형식(.ppt)이라 미리 볼 수 없어요. PowerPoint에서 열어 주세요.";
    case "ole":
    case "other": return "PowerPoint 프레젠테이션(PPTX) 파일이 아니에요.";
    case "zip": return "PowerPoint 프레젠테이션(PPTX)이 아니거나 손상된 파일이에요.";
    default: break;
  }
  if (error === undefined) return PPTX_NO_SLIDES;
  const message = (error as { message?: unknown } | null)?.message;
  const detail = typeof message === "string" ? message : String(error);
  if (/zip limit exceeded/i.test(detail)) return "압축을 풀면 지나치게 커지는 파일이라 열지 않았어요. PowerPoint에서 열어 주세요.";
  if (/corrupted zip|central directory|end of data|is this a zip file/i.test(detail)) return "손상되었거나 끝까지 저장되지 않은 PPTX 파일이에요.";
  return `PPTX 읽기 실패: ${detail}`;
}

export interface PptxViewerProps {
  /** Absolute path to a `.pptx` file. */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  viewerMode?: boolean;
  /** Opens the file in the system's default app; offered next to 열기 on a very large document. */
  onOpenExternal?: (path: string) => Promise<unknown>;
}

const ZOOM_MIN = 25;
const ZOOM_MAX = 300;

export default function PptxViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
  onOpenExternal,
}: PptxViewerProps) {
  const theme: Theme = themeProp ?? "dark";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [empty, setEmpty] = useState(false);
  // A document over the limit (document-view/largeDocument.ts) waits for 열기 before it is drawn.
  const [gate, setGate] = useState<{ path: string; info: LargeDocument } | null>(null);
  const [confirmedPath, setConfirmedPath] = useState<string | null>(null);
  const [systemError, setSystemError] = useState<{ path: string; message: string } | null>(null);
  const confirmed = confirmedPath === initialFile;
  const openExternal = () => {
    if (!initialFile || !onOpenExternal) return;
    const path = initialFile;
    setSystemError(null);
    onOpenExternal(path).catch(err => setSystemError({ path, message: `시스템 앱으로 열지 못했습니다: ${err instanceof Error ? err.message : String(err)}` }));
  };
  const [slideCount, setSlideCount] = useState(0);
  const [currentSlide, setCurrentSlide] = useState(0);
  const [zoomPct, setZoomPct] = useState(100);
  const bodyRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Renderer | null>(null);
  const desiredZoomRef = useRef(100);
  const appliedZoomRef = useRef(100);
  const abortRef = useRef<AbortController | null>(null);
  /** 자동 맞춤 — "width"=슬라이드 너비 맞춤(렌더러 fitMode:contain 의 기본
   *  동작), "page"=슬라이드 전체(가로+세로)가 화면에 가득. 렌더러는 폭 맞춤
   *  스케일(fitScale)에 zoomPercent/100 을 곱하는 구조라, 페이지 모드는
   *  "높이맞춤비율 ÷ 폭맞춤비율" 을 zoomPercent 로 넘겨 계산한다. */
  const [fitMode, setFitMode] = useState<"width" | "page" | null>("width");
  const fitModeRef = useRef<"width" | "page" | null>("width");
  fitModeRef.current = fitMode;
  const [navigation] = useState(() => new DocumentNavigation(setCurrentSlide));
  /** `arrived` is the slide just navigated to: it stays the current one while it is shown in full, so
   *  the last slides can be reached with the page buttons though they cannot scroll to the top. */
  const syncVisibleSlide = useCallback((arrived?: unknown) => {
    const body = bodyRef.current;
    if (!body || navigation.pending) return;
    const pages = Array.from(hostRef.current?.querySelectorAll<HTMLElement>("[data-slide-index]") ?? []);
    const preferred = typeof arrived === "number" ? pages.findIndex(page => Number(page.dataset.slideIndex) === arrived) : -1;
    const index = visiblePageIndex(body, pages, preferred);
    if (index < 0) return;
    const slide = Number(pages[index].dataset.slideIndex);
    navigation.observe(slide);
  }, []);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    body.addEventListener("scroll", syncVisibleSlide, { passive: true });
    return () => body.removeEventListener("scroll", syncVisibleSlide);
  }, [syncVisibleSlide]);

  useEffect(() => {
    if (!initialFile || !hostRef.current) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setEmpty(false);
    setSlideCount(0);
    setGate(null);
    navigation.reset();
    desiredZoomRef.current = appliedZoomRef.current = 100;
    setZoomPct(100);
    fitModeRef.current = "width";
    setFitMode("width"); // 새 파일은 항상 너비 맞춤으로 시작(다른 뷰어들과 동일)

    // Tear down a previous viewer instance (re-open on path change).
    if (viewerRef.current) {
      viewerRef.current.destroy();
      viewerRef.current = null;
    }
    const renderHost = document.createElement("div");
    renderHost.className = "px-host";
    renderHost.style.width = "100%";
    hostRef.current.replaceChildren(renderHost);

    // StrictMode(dev) 가 이 effect 를 2회 연속 실행할 수 있다 — 렌더러의
    // 네이티브 취소 수단(signal)을 연결해, 뒤에 시작된 실행이 있으면 앞선
    // 실행의 open() 이 중간에 스스로 멈추게 한다(수동 세대 토큰 불필요).
    const abort = new AbortController();
    abortRef.current?.abort();
    abortRef.current = abort;

    (async () => {
      // The file's own bytes, kept to explain a failure (see pptxFailure).
      let bytes: Uint8Array | null = null;
      try {
        const url = convertFileSrc(initialFile);
        // Refuse a huge file before reading it when its size is announced, otherwise right after.
        let announced = null as string | null; // set inside onLength; `as` keeps TS from narrowing it to null
        const buf = await fetchFileBytes(url, {
          signal: abort.signal,
          onLength: total => { announced = pptxTooLarge(total ?? NaN); if (announced) throw new Error(announced); },
        }).catch(error => { if (announced) return null; throw error; });
        if (announced || !buf) { abort.abort(); if (!cancelled && announced) setError(announced); return; }
        if (cancelled || abort.signal.aborted || !hostRef.current) return;
        const tooLarge = pptxTooLarge(buf.byteLength);
        if (tooLarge) { setError(tooLarge); return; }
        bytes = new Uint8Array(buf);
        const large = confirmed ? null : largePptx(bytes);
        if (large) { setGate({ path: initialFile, info: large }); return; }
        // List mode with windowed rendering — keeps big decks snappy.
        const viewer = await Renderer.open(buf, renderHost, {
          zipLimits: pptxZipLimits(buf.byteLength),
          // Pictures and videos are unpacked when a slide needs them, not all at once: a deck with
          // 300 MB of media took 340 MB instead of 630 MB.
          lazyMedia: true,
          scrollContainer: bodyRef.current ?? undefined,
          fitMode: "contain",
          zoomPercent: 100,
          listOptions: { windowed: true, batchSize: 8, initialSlides: 4 },
          // The renderer emits its requested index before scrolling and again
          // during layout. The indicator must describe actual visible geometry.
          onSlideChange: () => { if (!cancelled) syncVisibleSlide(); },
          signal: abort.signal,
        });
        if (cancelled || abort.signal.aborted) {
          viewer.destroy();
          return;
        }
        viewerRef.current = viewer;
        navigation.setCount(viewer.slideCount);
        setSlideCount(viewer.slideCount);
        // Nothing to draw and no error from the renderer: a real deck without slides, or not a deck.
        if (viewer.slideCount === 0) {
          if (pptxContainer(bytes) === "pptx") setEmpty(true);
          else setError(pptxFailure(bytes));
        }
      } catch (err) {
        if (!cancelled) {
          setError(bytes ? pptxFailure(bytes, err) : `PPTX 읽기 실패: ${err instanceof Error ? err.message : String(err)}`);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      navigation.invalidate();
      abort.abort();
    };
  }, [initialFile, syncVisibleSlide, confirmed]);

  // Dispose on unmount.
  useEffect(() => {
    return () => {
      viewerRef.current?.destroy();
      viewerRef.current = null;
    };
  }, []);

  const navigate = useCallback(async (v: Renderer, request: PageRequest) => {
    const zoom = desiredZoomRef.current;
    if (appliedZoomRef.current !== zoom) {
      await v.setZoom(zoom);
      if (viewerRef.current !== v || !navigation.isSession(request.session)) return;
      appliedZoomRef.current = zoom;
      if (!navigation.isCurrent(request)) return;
    }
    await v.goToSlide(request.page, { behavior: "instant", block: "start" });
    if (viewerRef.current !== v || !navigation.isCurrent(request)) return;
    const page = hostRef.current?.querySelector<HTMLElement>(`[data-slide-index="${request.page}"]`);
    if (page && bodyRef.current) scrollPageIntoView(bodyRef.current, page);
    navigation.complete(request, -1);
    syncVisibleSlide(request.page);
  }, [navigation, syncVisibleSlide]);

  const jumpTo = useCallback((idx: number) => {
    const v = viewerRef.current;
    if (!v) return;
    const request = navigation.begin(idx);
    if (!request) return;
    void navigation.run(request, () => navigate(v, request)).catch(err => {
      if (navigation.fail(request)) setError(String(err));
    });
  }, [navigation, navigate]);

  const applyZoom = useCallback((next: number, clearFit = true) => {
    const v = viewerRef.current;
    if (!v) return;
    const request = navigation.begin();
    if (!request) return;
    const clamped = Math.max(clearFit ? ZOOM_MIN : 10, Math.min(ZOOM_MAX, Math.floor(next)));
    desiredZoomRef.current = clamped;
    if (clearFit) { fitModeRef.current = null; setFitMode(null); }
    setZoomPct(clamped);
    void navigation.run(request, () => navigate(v, request)).catch(err => {
      if (navigation.fail(request)) setError(String(err));
    });
  }, [navigation, navigate]);

  /** 렌더러의 fitMode 는 항상 'contain'(너비 맞춤)을 기준 스케일로 쓰므로,
   *  "페이지" 모드는 그 위에 얹는 zoomPercent 를 (세로맞춤비율 ÷ 너비맞춤비율)
   *  로 계산해 슬라이드 전체가 들어오게 한다. */
  const applyFit = useCallback((mode: "width" | "page") => {
    const v = viewerRef.current;
    const body = bodyRef.current;
    if (!v || !body || body.clientWidth === 0) return;
    fitModeRef.current = mode;
    setFitMode(mode);
    if (mode === "width") { applyZoom(100, false); return; }
    const sw = v.slideWidth;
    const sh = v.slideHeight;
    if (!sw || !sh) return;
    const cs = getComputedStyle(body);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const widthFitScale = Math.max(1, hostRef.current?.clientWidth ?? body.clientWidth - padX) / sw;
    const heightFitScale = Math.max(1, body.clientHeight - padY - 2) / sh;
    const pct = Math.min(100, (heightFitScale / widthFitScale) * 100);
    applyZoom(pct, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyZoom]);

  useEffect(() => {
    if (!fitMode || slideCount === 0) return;
    const body = bodyRef.current;
    if (!body) return;
    const mode = fitMode;
    if (fitModeRef.current !== mode) return;
    applyFit(mode);
    // A tab coming back from display:none reports the size it already had. Fitting again would change
    // nothing except the scroll position, which jumped to the top of the current page.
    let fitted = `${body.clientWidth}x${body.clientHeight}`;
    const ro = new ResizeObserver(() => {
      const size = `${body.clientWidth}x${body.clientHeight}`;
      if (!body.clientWidth || size === fitted) return;
      fitted = size;
      if (fitModeRef.current === mode) applyFit(mode);
    });
    ro.observe(body);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitMode, slideCount, applyFit]);

  // The renderer empties the slides of a hidden tab (display:none: its IntersectionObserver sees nothing
  // in view) and draws them again only a frame after the tab is back, so blank pages showed for a moment.
  // Draw the slides around the viewport before that first frame. `ensureListSlideMountedFn` is the
  // renderer's own (private) mount function; without it nothing happens here and the renderer catches up
  // by itself as before.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || slideCount === 0) return;
    let hidden = body.clientWidth === 0;
    const ro = new ResizeObserver(() => {
      const wasHidden = hidden;
      hidden = body.clientWidth === 0;
      if (!wasHidden || hidden) return;
      const mount = (viewerRef.current as unknown as { ensureListSlideMountedFn?: (index: number) => void } | null)?.ensureListSlideMountedFn;
      if (!mount) return;
      const view = body.getBoundingClientRect();
      for (const slide of hostRef.current?.querySelectorAll<HTMLElement>("[data-slide-index]") ?? []) {
        const rect = slide.getBoundingClientRect();
        if (rect.bottom > view.top - view.height && rect.top < view.bottom + view.height) mount(Number(slide.dataset.slideIndex));
      }
    });
    ro.observe(body);
    return () => ro.disconnect();
  }, [slideCount]);

  // 페이지 모드: 휠 = 한 장씩 슬라이드 넘기기(자유 스크롤 대신). 틱 누적
  // 공통 휠 정규화와 70ms 간격으로 한 번에 한 장씩 이동.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || slideCount === 0) return;
    const wheel = new PageWheel();
    const zoomWheel = new PageWheel();
    const onWheel = (e: WheelEvent) => {
      const direction = consumeDocumentZoom(e, zoomWheel, performance.now());
      if (direction !== null) {
        wheel.reset();
        if (direction) { applyZoom(desiredZoomRef.current + direction * 10); }
        return;
      }
      if (fitModeRef.current !== "page") { wheel.reset(); return; }
      e.preventDefault();
      const dir = wheel.consume(e.deltaY, e.deltaMode, performance.now());
      if (!dir) return;
      const target = navigation.current + dir;
      if (target < 0 || target >= slideCount) return;
      jumpTo(target);
    };
    body.addEventListener("wheel", onWheel, { passive: false });
    return () => body.removeEventListener("wheel", onWheel);
  }, [slideCount, jumpTo, applyZoom]);

  const [pageText, setPageText] = useState("1");
  const pageEditingRef = useRef(false);
  useEffect(() => { pageEditingRef.current = false; setPageText("1"); }, [initialFile]);
  useEffect(() => { if (!pageEditingRef.current) setPageText(String((currentSlide) + 1)); }, [currentSlide]);

  const filename = initialFile?.split(/[\\/]/).pop();

  return (
    <div className={`px-root${viewerMode ? " px-viewer-mode" : ""}`} data-theme={theme}
      tabIndex={0}
      onPointerDownCapture={focusDocumentViewer}
      onKeyDown={(event) => navigateDocumentKey(event, navigation.current, slideCount, jumpTo)}
      aria-label="문서 뷰어"
      aria-keyshortcuts="PageUp PageDown"
    >
      {showTitleBar && (
        <div className="px-titlebar">PPTX {filename && `· ${filename}`}</div>
      )}
      {slideCount > 0 && (
        <div className="px-toolbar dv-toolbar">
        <div className="dv-group" role="group" aria-label="페이지 이동">
          <button className="dv-button dv-icon" title="이전 페이지 (Page Up)" disabled={slideCount <= 0 || (currentSlide) <= 0} onClick={() => jumpTo(navigation.current - 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg></button>
          <input className="dv-page-input" aria-label="페이지 번호" inputMode="numeric" value={pageText} disabled={slideCount <= 0}
            onFocus={() => { pageEditingRef.current = true; }}
            onChange={(e) => setPageText(e.target.value.replace(/[^0-9]/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.currentTarget.value = String((currentSlide) + 1); setPageText(e.currentTarget.value); pageEditingRef.current = false; e.currentTarget.blur(); }
            }}
            onBlur={(e) => {
              pageEditingRef.current = false;
              const next = committedPage(e.currentTarget.value, slideCount, currentSlide);
              if (next !== (currentSlide)) jumpTo(next);
              setPageText(String(next + 1));
            }} />
          <span className="dv-page-total">/ {slideCount}</span>
          <button className="dv-button dv-icon" title="다음 페이지 (Page Down)" disabled={slideCount <= 0 || (currentSlide) >= slideCount - 1} onClick={() => jumpTo(navigation.current + 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m10 6 6 6-6 6" /></svg></button>
        </div>
        <div className="dv-group dv-fit-wide" role="group" aria-label="문서 맞춤">
          <button className="dv-button" title="화면 너비에 맞춤" aria-pressed={fitMode === "width"} disabled={slideCount <= 0} onClick={() => { applyFit("width"); }}>너비 맞춤</button>
          <button className="dv-button" title="한 페이지 전체가 화면에 가득 차게" aria-pressed={fitMode === "page"} disabled={slideCount <= 0} onClick={() => { applyFit("page"); }}>페이지 맞춤</button>
        </div>
        <select className="dv-fit-select" aria-label="문서 맞춤" value={fitMode ?? "manual"} disabled={slideCount <= 0} onChange={(e) => { const mode = e.target.value; if (mode === "width" || mode === "page") {  applyFit(mode); } }}>
          <option value="manual" disabled>사용자 배율</option><option value="width">너비 맞춤</option><option value="page">페이지 맞춤</option>
        </select>
        <div className="dv-group" role="group" aria-label="문서 배율">
          <button className="dv-button dv-icon" title="축소" disabled={slideCount <= 0 || zoomPct <= 25} onClick={() => { applyZoom(Math.max(25, +(zoomPct - 10).toFixed(2))); }}>−</button>
          <span className="dv-zoom-value">{zoomPct}%</span>
          <button className="dv-button dv-icon" title="확대" disabled={slideCount <= 0 || zoomPct >= 300} onClick={() => { applyZoom(Math.min(300, +(zoomPct + 10).toFixed(2))); }}>+</button>
          <button className="dv-button" title="원본 배율" disabled={slideCount <= 0} onClick={() => { applyZoom(100); }}>100%</button>
        </div>
        </div>
      )}
      <div className="px-body" ref={bodyRef}>
        {loading && <div className="px-loading">PPTX 파싱 중…</div>}
        {error && <div className="px-error">{error}</div>}
        {gate && gate.path === initialFile && !confirmed && (
          <div className="dv-gate" role="group" aria-label="큰 프레젠테이션">
            <p className="dv-gate-title">큰 프레젠테이션 · {gate.info.title}</p>
            <p>{gate.info.detail}</p>
            <div className="dv-gate-actions">
              <button type="button" onClick={() => setConfirmedPath(initialFile)}>열기</button>
              {onOpenExternal && <button type="button" onClick={openExternal}>시스템 앱으로 열기</button>}
            </div>
            {systemError?.path === initialFile && <p className="dv-gate-error" role="alert">{systemError.message}</p>}
          </div>
        )}
        {empty && !error && <div className="px-empty">{PPTX_NO_SLIDES}</div>}
        <div className="px-host" ref={hostRef} />
      </div>
    </div>
  );
}
