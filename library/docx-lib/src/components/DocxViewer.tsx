import { committedPage } from "../../../document-view/pageField";
import { focusDocumentViewer, navigateDocumentKey } from "../../../document-view/keyboard";
import { PageWheel, consumeDocumentZoom } from "../../../document-view/wheel";
import { DocumentNavigation } from "../../../document-view/controller";
import { scrollPageIntoView, visiblePageIndex } from "../../../document-view/navigation";
import { largeDocx, type LargeDocument } from "../../../document-view/largeDocument";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { parseAsync, renderDocument } from "docx-preview";
import { convertMetafiles, releaseObjectUrls } from "../metafile";
import { beginFontCollection, captureTabStops, fillPageNumbers, fixLineHeights, paginate, patchParser, prepareModel, registerFonts, tagSections, withNeutralZoom, type SectionInfo } from "../layout";
import { fetchFileBytes } from "../../../file-domain/fileBytes";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface DocxViewerProps {
  /** Absolute path to a `.docx` file. */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  viewerMode?: boolean;
  /** Opens the file in the system's default app; offered next to 열기 on a very large document. */
  onOpenExternal?: (path: string) => Promise<unknown>;
}

export default function DocxViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
  onOpenExternal,
}: DocxViewerProps) {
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
  const hostRef = useRef<HTMLDivElement>(null);
  const styleRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  /** 자동 맞춤 — "width"=너비 맞춤, "page"=한 페이지 전체가 화면에 가득
   *  (휠 = 한 장 넘김), null=원본 배율. 렌더된 section.docx 를 페이지로 본다.
   *  배율은 .dx-host 에 CSS zoom 으로 적용(자식 offsetWidth 는 zoom 과 무관한
   *  자기 좌표계라 natural 크기 측정이 그대로 유효). */
  const [fitMode, setFitModeState] = useState<"width" | "page" | null>(null);
  const fitModeRef = useRef<"width" | "page" | null>(null);
  fitModeRef.current = fitMode;
  const setFitMode = (mode: "width" | "page" | null) => {
    fitModeRef.current = mode;
    setFitModeState(mode);
  };
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const [pageIdx, setPageIdx] = useState(0);
  const [navigation] = useState(() => new DocumentNavigation(setPageIdx));
  const applyManualZoom = useCallback((next: number) => {
    const value = Math.max(0.25, Math.min(3, +next.toFixed(2)));
    setFitMode(null);
    if (value === zoomRef.current || !navigation.begin()) return;
    // Reserve the current page before geometry changes, including rapid input.
    zoomRef.current = value;
    setZoom(value);
  }, [navigation]);
  const [pageTotal, setPageTotal] = useState(0);

  const sections = () =>
    Array.from(hostRef.current?.querySelectorAll<HTMLElement>("section.docx") ?? []);

  const applyFit = useCallback((mode: "width" | "page") => {
    if (fitModeRef.current !== mode) return;
    const body = bodyRef.current;
    // Page fit follows the page being shown (a landscape page among portrait ones gets its own scale);
    // width fit keeps the first page's width so the scale does not change while reading.
    const pages = sections();
    const sec = mode === "page" ? pages[navigation.current] ?? pages[0] : pages[0];
    if (!body || !sec || body.clientWidth === 0) return;
    const cs = getComputedStyle(body);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const nw = sec.offsetWidth;
    const nh = sec.offsetHeight;
    if (!nw || !nh) return;
    let z = Math.max(64, body.clientWidth - padX - 4) / nw;
    if (mode === "page") z = Math.min(z, Math.max(64, body.clientHeight - padY - 4) / nh);
    if (Number.isFinite(z) && z > 0) {
      const request = navigation.begin();
      if (!request) return;
      const next = Math.max(0.01, Math.min(3, Math.floor(z * 1000) / 1000));
      if (next === zoomRef.current) {
        const page = sections()[request.page];
        if (page) scrollPageIntoView(body, page);
        navigation.complete(request, visiblePageIndex(body, sections(), request.page));
      } else setZoom(next);
    }
  }, []);

  // 배율(zoom)이 바뀌면 같은 scrollTop 이 가리키는 내용이 달라진다 — 너비
  // 맞춤 상태로 페이지 경계쯤에 스크롤해 둔 채 "페이지" 를 누르면 배율만
  // 바뀌고 스크롤은 그대로라 어중간한 위치가 보였다. zoom 커밋(=section 이
  // 새 배율로 리플로우) 직후 현재 페이지 기준으로 즉시(비-애니메이션) 재정렬.
  useEffect(() => {
    const request = navigation.pending;
    if (!request) return;
    const target = request.page;
    const body = bodyRef.current;
    const secs = sections();
    if (!body || !secs[target]) return;
    scrollPageIntoView(body, secs[target]);
    navigation.complete(request, visiblePageIndex(body, secs, request.page));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);

  useEffect(() => {
    if (!fitMode || pageTotal === 0) return;
    const body = bodyRef.current;
    if (!body) return;
    const mode = fitMode;
    applyFit(mode);
    // A tab coming back from display:none reports the size it already had. Fitting again changed
    // nothing but the scroll position, which jumped to the top of the current page (the pptx and
    // hwp viewers skip that case the same way).
    let fitted = `${body.clientWidth}x${body.clientHeight}`;
    const ro = new ResizeObserver(() => {
      const size = `${body.clientWidth}x${body.clientHeight}`;
      if (!body.clientWidth || size === fitted) return;
      fitted = size;
      applyFit(mode);
    });
    ro.observe(body);
    return () => ro.disconnect();
  }, [fitMode, pageTotal, applyFit]);

  /** Rendered document waiting for its layout pass (line heights, pages). The pass measures the page,
   *  so it waits until the viewer is visible: a document restored in a background tab has no size. */
  const layoutRef = useRef<{ session: number; tabStops: (() => void) | null; sections: SectionInfo[]; done: boolean } | null>(null);
  const runLayout = useCallback(() => {
    const pending = layoutRef.current;
    const host = hostRef.current;
    const body = bodyRef.current;
    if (!pending || pending.done || !host || !body || !navigation.isSession(pending.session)) return;
    if (body.clientWidth === 0 || !host.querySelector("section.docx")) return;
    pending.done = true;
    const layout = (tabStops: (() => void) | null) => withNeutralZoom(host, () => { tabStops?.(); tagSections(host, pending.sections); fixLineHeights(host, pending.sections); paginate(host); tagSections(host, pending.sections); fillPageNumbers(host, pending.sections); });
    const count = () => {
      const total = host.querySelectorAll("section.docx").length;
      navigation.setCount(total);
      setPageTotal(total);
    };
    const layoutStarted = performance.now();
    layout(pending.tabStops);
    performance.measure("docx:layout", { start: layoutStarted, end: performance.now() });
    count();
    // The library's own tab-stop timer could not be taken over: divide pages again once it has run.
    if (!pending.tabStops && host.querySelector(".docx-tab-stop")) {
      setTimeout(() => { if (layoutRef.current === pending && navigation.isSession(pending.session) && body.clientWidth > 0) { layout(null); count(); } }, 650);
    }
    const mode = fitModeRef.current;
    if (mode) requestAnimationFrame(() => { if (navigation.isSession(pending.session)) applyFit(mode); });
    else {
      // A page wider than the pane opens fitted to its width instead of cut off at the right.
      const page = host.querySelector<HTMLElement>("section.docx");
      const style = getComputedStyle(body);
      const room = body.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      if (page && page.offsetWidth > room) setFitMode("width");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyFit]);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const observer = new ResizeObserver(() => runLayout());
    observer.observe(body);
    return () => observer.disconnect();
  }, [runLayout]);

  /** 실제 뷰포트에서 가장 많이 보이는 페이지를 추적한다(CSS zoom 포함). */
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || pageTotal === 0) return;
    const onScroll = () => {
      if (navigation.pending) return;
      const index = visiblePageIndex(body, sections());
      navigation.observe(index);
    };
    body.addEventListener("scroll", onScroll, { passive: true });
    return () => body.removeEventListener("scroll", onScroll);
  }, [pageTotal]);

  const jumpTo = useCallback((idx: number) => {
    const body = bodyRef.current;
    const secs = sections();
    if (!body || secs.length === 0) return;
    const request = navigation.begin(idx);
    if (!request) return;
    requestAnimationFrame(() => {
      if (!navigation.isCurrent(request)) return;
      const pages = sections();
      if (!pages[request.page]) return;
      scrollPageIntoView(body, pages[request.page]);
      navigation.complete(request, visiblePageIndex(body, pages, request.page));
      // The page arrived at may have another size than the one the scale was fitted to.
      if (fitModeRef.current === "page") applyFit("page");
    });
  }, [applyFit]);

  // 페이지 모드: 휠 = 한 장씩 넘기기(자유 스크롤 대신).
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || pageTotal === 0) return;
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
      if (target >= 0 && target < pageTotal) jumpTo(target);
    };
    body.addEventListener("wheel", onWheel, { passive: false });
    return () => body.removeEventListener("wheel", onWheel);
  }, [pageTotal, jumpTo, applyManualZoom]);

  useEffect(() => {
    if (!initialFile || !hostRef.current || !styleRef.current) return;
    let cancelled = false;
    const pictureUrls: string[] = [];
    const session = navigation.reset();
    const abort = new AbortController();
    setPageTotal(0);
    setLoading(true);
    setError(null);
    setEmpty(false);
    setGate(null);
    layoutRef.current = null;
    // Clear any prior render — docx-preview appends, so re-runs would stack.
    const renderHost = document.createElement("div");
    const renderStyles = document.createElement("div");
    hostRef.current.replaceChildren(renderHost);
    styleRef.current.replaceChildren(renderStyles);

    (async () => {
      try {
        const url = convertFileSrc(initialFile);
        const buf = await fetchFileBytes(url, { signal: abort.signal });
        if (cancelled || !navigation.isSession(session) || !hostRef.current || !styleRef.current) return;
        const large = confirmed ? null : largeDocx(new Uint8Array(buf));
        if (large) { setGate({ path: initialFile, info: large }); return; }
        const options = {
          className: "docx",
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          // Word saves where its pages last ended: use that, so a document keeps Word's page numbers.
          // (With `true` the library also starts a new page at every section break, continuous or not.)
          ignoreLastRenderedPageBreak: false,
          // Tab stops (right-aligned amounts, dotted leaders in a table of contents).
          experimental: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
        };
        let sections: SectionInfo[] = [];
        const tabStops = await captureTabStops(async () => {
          beginFontCollection();
          const started = performance.now();
          let model = await parseAsync(new Uint8Array(buf), options);
          // The first document of the session is parsed again once the parser knows fonts by script.
          if (patchParser(model)) { beginFontCollection(); model = await parseAsync(new Uint8Array(buf), options); }
          const prepared = await prepareModel(model);
          sections = prepared.sections;
          renderHost.classList.toggle("dx-hyphenate", prepared.hyphenate);
          const parsed = performance.now();
          await renderDocument(model, renderHost, renderStyles, options);
          const rendered = performance.now();
          await registerFonts(renderHost, renderStyles, prepared.themeFonts);
          // Where the time of opening a document goes (read with performance.getEntriesByName).
          // Only the last document's figures are kept.
          for (const name of ["docx:parse", "docx:render", "docx:fonts", "docx:layout"]) performance.clearMeasures(name);
          performance.measure("docx:parse", { start: started, end: parsed });
          performance.measure("docx:render", { start: parsed, end: rendered });
          performance.measure("docx:fonts", { start: rendered, end: performance.now() });
        });
        if (cancelled) return;
        if (!hostRef.current.firstChild) setEmpty(true);
        layoutRef.current = { session, tabStops, sections, done: false };
        runLayout();
        // EMF/WMF pictures are drawn by the app (Windows) and swapped in when ready; their frames
        // already have the right size, so the layout does not wait for them.
        void convertMetafiles(
          renderHost,
          (bytes, width) => invoke<ArrayBuffer>("metafile_to_png", bytes, { headers: { "x-width": String(width) } }),
          () => !cancelled,
        ).then(urls => { if (cancelled) urls.forEach(url => URL.revokeObjectURL(url)); else pictureUrls.push(...urls); });
      } catch (err) {
        if (!cancelled) {
          setError(`DOCX 읽기 실패: ${err instanceof Error ? err.message : String(err)}`);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      abort.abort();
      navigation.invalidate();
      pictureUrls.forEach(url => URL.revokeObjectURL(url));
      // docx-preview makes an object URL for every picture and embedded font and never releases one:
      // each document opened kept its pictures in memory until the window closed.
      releaseObjectUrls(renderHost, renderStyles);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile, confirmed]);

  const [pageText, setPageText] = useState("1");
  const pageEditingRef = useRef(false);
  useEffect(() => { pageEditingRef.current = false; setPageText("1"); }, [initialFile]);
  useEffect(() => { if (!pageEditingRef.current) setPageText(String((pageIdx) + 1)); }, [pageIdx]);

  const filename = initialFile?.split(/[\\/]/).pop();

  return (
    <div className={`dx-root${viewerMode ? " dx-viewer-mode" : ""}`} data-theme={theme}
      tabIndex={0}
      onPointerDownCapture={focusDocumentViewer}
      onKeyDown={(event) => navigateDocumentKey(event, navigation.current, pageTotal, jumpTo)}
      aria-label="문서 뷰어"
      aria-keyshortcuts="PageUp PageDown"
    >
      {showTitleBar && (
        <div className="dx-titlebar">DOCX {filename && `· ${filename}`}</div>
      )}
      {pageTotal > 0 && (
        <div className="dx-toolbar dv-toolbar">
        <div className="dv-group" role="group" aria-label="페이지 이동">
          <button className="dv-button dv-icon" title="이전 페이지 (Page Up)" disabled={pageTotal <= 0 || (pageIdx) <= 0} onClick={() => jumpTo(navigation.current - 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg></button>
          <input className="dv-page-input" aria-label="페이지 번호" inputMode="numeric" value={pageText} disabled={pageTotal <= 0}
            onFocus={() => { pageEditingRef.current = true; }}
            onChange={(e) => setPageText(e.target.value.replace(/[^0-9]/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.currentTarget.value = String((pageIdx) + 1); setPageText(e.currentTarget.value); pageEditingRef.current = false; e.currentTarget.blur(); }
            }}
            onBlur={(e) => {
              pageEditingRef.current = false;
              const next = committedPage(e.currentTarget.value, pageTotal, pageIdx);
              if (next !== (pageIdx)) jumpTo(next);
              setPageText(String(next + 1));
            }} />
          <span className="dv-page-total">/ {pageTotal}</span>
          <button className="dv-button dv-icon" title="다음 페이지 (Page Down)" disabled={pageTotal <= 0 || (pageIdx) >= pageTotal - 1} onClick={() => jumpTo(navigation.current + 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m10 6 6 6-6 6" /></svg></button>
        </div>
        <div className="dv-group dv-fit-wide" role="group" aria-label="문서 맞춤">
          <button className="dv-button" title="화면 너비에 맞춤" aria-pressed={fitMode === "width"} disabled={pageTotal <= 0} onClick={() => { setFitMode("width"); applyFit("width"); }}>너비 맞춤</button>
          <button className="dv-button" title="한 페이지 전체가 화면에 가득 차게" aria-pressed={fitMode === "page"} disabled={pageTotal <= 0} onClick={() => { setFitMode("page"); applyFit("page"); }}>페이지 맞춤</button>
        </div>
        <select className="dv-fit-select" aria-label="문서 맞춤" value={fitMode ?? "manual"} disabled={pageTotal <= 0} onChange={(e) => { const mode = e.target.value; if (mode === "width" || mode === "page") { setFitMode(mode);  applyFit(mode); } }}>
          <option value="manual" disabled>사용자 배율</option><option value="width">너비 맞춤</option><option value="page">페이지 맞춤</option>
        </select>
        <div className="dv-group" role="group" aria-label="문서 배율">
          <button className="dv-button dv-icon" title="축소" disabled={pageTotal <= 0 || zoom <= 0.25} onClick={() => { applyManualZoom(zoomRef.current - 0.1); }}>−</button>
          <span className="dv-zoom-value">{Math.round(zoom * 100)}%</span>
          <button className="dv-button dv-icon" title="확대" disabled={pageTotal <= 0 || zoom >= 3} onClick={() => { applyManualZoom(zoomRef.current + 0.1); }}>+</button>
          <button className="dv-button" title="원본 배율" disabled={pageTotal <= 0} onClick={() => { applyManualZoom(1); }}>100%</button>
        </div>
        </div>
      )}
      <div className="dx-body" ref={bodyRef}>
        {loading && <div className="dx-loading">DOCX 파싱 중…</div>}
        {error && <div className="dx-error">{error}</div>}
        {gate && gate.path === initialFile && !confirmed && (
          <div className="dv-gate" role="group" aria-label="큰 문서">
            <p className="dv-gate-title">큰 문서 · {gate.info.title}</p>
            <p>{gate.info.detail}</p>
            <div className="dv-gate-actions">
              <button type="button" onClick={() => setConfirmedPath(initialFile)}>열기</button>
              {onOpenExternal && <button type="button" onClick={openExternal}>시스템 앱으로 열기</button>}
            </div>
            {systemError?.path === initialFile && <p className="dv-gate-error" role="alert">{systemError.message}</p>}
          </div>
        )}
        {!loading && !error && empty && <div className="dx-loading">표시할 내용이 없습니다.</div>}
        {/* Style container — kept hidden but in the DOM so docx-preview can
            attach its <style> blocks (numbering / fonts / theme). */}
        <div ref={styleRef} style={{ display: "none" }} />
        <div ref={hostRef} className="dx-host" style={{ zoom } as CSSProperties} />
      </div>
    </div>
  );
}
