import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useImperativeHandle,
  type Ref,
  type KeyboardEvent,
} from "react";
import { useVirtualizer, observeElementRect } from "@tanstack/react-virtual";
// 이미지 로드는 전부 thumb:// 프로토콜 — asset 프로토콜은 UI 스레드에서 동기로
// 파일을 읽어, 클라우드 드라이브(구글 드라이브 등) 콜드 파일은 hydration 동안
// 앱 전체가 멈춘다(src-tauri 의 handle_thumb_request 참고).
import { convertFileSrc } from "@tauri-apps/api/core";
import type { ImageEntry } from "../types";
import HeicImage from "./HeicImage";
import { isHeicPath } from "../lib/decodeHeic";

// A hidden tab (display:none) reports a 0x0 scroll element. Ignoring that keeps the
// rendered rows, so showing the tab again doesn't paint an empty list for a frame.
const observeShownRect: typeof observeElementRect = (instance, cb) =>
  observeElementRect(instance, rect => { if (rect.width > 0 || rect.height > 0) cb(rect); });

export interface PhotoControls { zoomIn(): void; zoomOut(): void; fit(): void; actual(): void; }
export interface PhotoViewState { ready: boolean; percent: number; mode: "fit" | "actual" | null; }

interface Props {
  controlRef?: Ref<PhotoControls>;
  onViewChange?: (state: PhotoViewState) => void;
  images: ImageEntry[];
  index: number;
  onIndexChange: (i: number) => void;
  hideFilmstrip?: boolean;
  autoFocus?: boolean;
}

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 20;
const ZOOM_STEP = 0.15;

export default function PhotoDisplay({ images, index, onIndexChange, hideFilmstrip = false, autoFocus = true, controlRef, onViewChange }: Props) {
  const [baseRatio, setBaseRatio] = useState(0);
  const [viewMode, setViewMode] = useState<"fit" | "actual" | null>("fit");
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [gifPaused, setGifPaused] = useState(false);
  /** GIF 를 멈춘 순간의 프레임을 캔버스로 떠 둔 data URL. */
  const [gifFrozenUrl, setGifFrozenUrl] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef({ mx: 0, my: 0, ox: 0, oy: 0 });
  const imgRef = useRef<HTMLImageElement>(null);
  // 단일 보기 진입(드롭/열기) 시 컨테이너에 즉시 포커스 → 방향키로 바로 이동 가능.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (autoFocus) rootRef.current?.focus({ preventScroll: true });
  }, []);

  const img = images[index];

  // Reset zoom/pan when image changes
  useEffect(() => {
    setViewMode("fit");
    setBaseRatio(0);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setGifPaused(false);
    setGifFrozenUrl(null);
  }, [index]);

  // 앞뒤 이미지를 미리 받아둔다 — 방향키로 넘길 때 그때부터 원본을 읽으면
  // 큰 사진(특히 클라우드 드라이브)에서 빈 화면이 한참 보인다. webview 캐시에
  // 올려두면 실제 전환은 즉시 이뤄진다. HEIC 는 별도 디코드 경로라 제외.
  useEffect(() => {
    const targets = [images[index + 1], images[index - 1]].filter(
      (e): e is ImageEntry => !!e && !isHeicPath(e.path)
    );
    const preloaded = targets.map((e) => {
      const el = new Image();
      el.decoding = "async";
      el.src = convertFileSrc(e.path, "thumb");
      return el;
    });
    return () => {
      // 넘기던 중 취소 — 진행 중인 요청을 놓아준다.
      for (const el of preloaded) el.src = "";
    };
  }, [images, index]);

  // Even a very large source must be reachable at its true 100% size.
  const clampZoom = (z: number) => Math.min(Math.max(MAX_ZOOM, baseRatio > 0 ? 1 / baseRatio : MAX_ZOOM), Math.max(MIN_ZOOM, z));

  const zoomCentered = useCallback((delta: number) => {
    setViewMode(null);
    const previous = zoomRef.current;
    const next = clampZoom(previous * (1 + delta));
    zoomRef.current = next;
    setZoom(next);
    setOffset((o) => ({ x: o.x * next / previous, y: o.y * next / previous }));
  }, [baseRatio]);

  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      e.preventDefault();
      if (!e.deltaY) return;
      const delta = e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
      zoomCentered(delta);
    },
    [zoomCentered]
  );

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    setDragging(true);
    dragStart.current = { mx: e.clientX, my: e.clientY, ox: 0, oy: 0 };
    setOffset((o) => {
      dragStart.current.ox = o.x;
      dragStart.current.oy = o.y;
      return o;
    });
  }, []);

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!dragging) return;
      const root = rootRef.current;
      // offsetWidth is rounded to whole pixels, so a fractional pane width skews the ratio
      // (1.0008 instead of 1); UI scales are whole percents, so round to 0.01.
      const uiScale = root?.offsetWidth ? Math.round(root.getBoundingClientRect().width / root.offsetWidth * 100) / 100 || 1 : 1;
      const dx = (e.clientX - dragStart.current.mx) / uiScale;
      const dy = (e.clientY - dragStart.current.my) / uiScale;
      setOffset({ x: dragStart.current.ox + dx, y: dragStart.current.oy + dy });
    },
    [dragging]
  );

  const handleMouseUp = useCallback(() => setDragging(false), []);

  /** GIF 정지/재생 토글. 정지할 때 현재 프레임을 캔버스로 떠서 그 스틸을 보여
   *  준다(빈 src 는 프레임 고정이 아니라 이미지 삭제라 화면이 비어 버렸다).
   *  캔버스가 실패하면(교차 출처 오염 등) 그냥 계속 재생 — 화면이 사라지는
   *  것보다는 낫다. */
  const toggleGifPause = useCallback(() => {
    setGifPaused((prev) => {
      if (prev) {
        setGifFrozenUrl(null);
        return false;
      }
      const el = imgRef.current;
      if (!el || !el.naturalWidth) return false;
      try {
        const c = document.createElement("canvas");
        c.width = el.naturalWidth;
        c.height = el.naturalHeight;
        const ctx = c.getContext("2d");
        if (!ctx) return false;
        ctx.drawImage(el, 0, 0);
        setGifFrozenUrl(c.toDataURL("image/png"));
        return true;
      } catch {
        return false;
      }
    });
  }, []);

  /** 처음부터 — src 를 잠깐 비웠다 되돌려 GIF 를 다시 로드시킨다. */
  const restartGif = useCallback(() => {
    setGifPaused(false);
    setGifFrozenUrl(null);
    const el = imgRef.current;
    if (!el) return;
    const src = el.src;
    el.src = "";
    // 다음 프레임에 되돌려야 브라우저가 새로 디코드한다.
    requestAnimationFrame(() => { el.src = src; });
  }, []);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || (e.target as HTMLElement).closest("input,textarea,select,button,[contenteditable=true]")) return;
      switch (e.key) {
        case "ArrowLeft":
        case "ArrowUp":
          onIndexChange(Math.max(0, index - 1));
          break;
        case "ArrowRight":
        case "ArrowDown":
          onIndexChange(Math.min(images.length - 1, index + 1));
          break;
        case "+":
        case "=":
          zoomCentered(ZOOM_STEP);
          break;
        case "-":
          zoomCentered(-ZOOM_STEP);
          break;
        case "0":
          setViewMode("fit");
          setZoom(1);
          setOffset({ x: 0, y: 0 });
          break;
        case " ":
          if (img?.isGif) {
            e.preventDefault();
            toggleGifPause();
          }
          break;
      }
    },
    [index, images.length, img, onIndexChange, toggleGifPause, zoomCentered]
  );

  const resetView = () => {
    setViewMode("fit");
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  };


  const measureImage = useCallback(() => {
    const el = imgRef.current;
    if (el?.naturalWidth && el.offsetWidth) setBaseRatio(el.offsetWidth / el.naturalWidth);
  }, []);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(measureImage);
    observer.observe(root);
    return () => observer.disconnect();
  }, [measureImage]);
  useEffect(() => {
    if (viewMode === "actual" && baseRatio > 0) setZoom(clampZoom(1 / baseRatio));
  }, [baseRatio, viewMode]);
  useImperativeHandle(controlRef, () => ({
    zoomIn: () => zoomCentered(ZOOM_STEP), zoomOut: () => zoomCentered(-ZOOM_STEP),
    fit: resetView,
    actual: () => { if (baseRatio > 0) { setViewMode("actual"); setZoom(clampZoom(1 / baseRatio)); setOffset({ x: 0, y: 0 }); } },
  }));
  useEffect(() => {
    onViewChange?.({ ready: baseRatio > 0, percent: Math.round(zoom * baseRatio * 100), mode: viewMode });
  }, [zoom, baseRatio, viewMode, onViewChange]);

  // GIF 일시정지: 예전에는 src 를 ""로 비웠는데, 빈 src 는 "현재 프레임 고정"이
  // 아니라 이미지를 아예 지운다(깨진 이미지). 실제로 멈추려면 현재 프레임을
  // 캔버스로 떠서 그 정지 이미지를 대신 보여줘야 한다 — 아래 gifFrozenUrl.
  const gifSrc = img ? convertFileSrc(img.path, "thumb") : "";

  const imgTransformStyle: React.CSSProperties = {
    transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
  };

  return (
    <div
      ref={rootRef}
      className={`pv-single-wrap`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      style={{ outline: "none" }}
    >
      <div
        className={`pv-single-canvas${dragging ? " pv-dragging" : ""}`}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onDoubleClick={resetView}
      >
        {img && (
          isHeicPath(img.path) ? (
            <HeicImage
              srcUrl={convertFileSrc(img.path, "thumb")}
              alt={img.name}
              className="pv-single-img"
              style={imgTransformStyle}
              draggable={false}
              imgRef={imgRef}
              onLoad={measureImage}
            />
          ) : (
            <img
              ref={imgRef}
              onLoad={measureImage}
              className="pv-single-img"
              src={img.isGif ? (gifPaused && gifFrozenUrl ? gifFrozenUrl : gifSrc) : convertFileSrc(img.path, "thumb")}
              alt={img.name}
              draggable={false}
              style={imgTransformStyle}
            />
          )
        )}
      </div>

      {/* Prev / Next nav */}
      {index > 0 && (
        <button
          className="pv-single-nav pv-prev"
          onClick={() => onIndexChange(index - 1)}
          title="이전 (←)"
        >
          ‹
        </button>
      )}
      {index < images.length - 1 && (
        <button
          className="pv-single-nav pv-next"
          onClick={() => onIndexChange(index + 1)}
          title="다음 (→)"
        >
          ›
        </button>
      )}

      {/* GIF controls */}
      {img?.isGif && (
        <div className="pv-gif-controls">
          <span className="pv-gif-label">GIF</span>
          <button
            onClick={toggleGifPause}
            title={gifPaused ? "재생 (Space)" : "일시정지 (Space)"}
          >
            {gifPaused ? "▶" : "⏸"}
          </button>
          <button onClick={restartGif} title="처음부터">
            ↺
          </button>
        </div>
      )}

      {/* Filmstrip */}
      {!hideFilmstrip && <Filmstrip images={images} activeIndex={index} onSelect={onIndexChange} />}
    </div>
  );
}

// Each filmstrip item: 60px wide + 4px gap. The virtualizer treats gap as part
// of item size — use 64px (60 + 4) so items are spaced correctly, then offset
// the last item's extra 4px with negative margin on the track.
const FILM_ITEM_SIZE = 64; // 60px thumb + 4px gap

function Filmstrip({
  images,
  activeIndex,
  onSelect,
}: {
  images: ImageEntry[];
  activeIndex: number;
  onSelect: (i: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  const virtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    horizontal: true,
    count: images.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => FILM_ITEM_SIZE,
    overscan: 5,
  });

  // Keep the active thumbnail in view. Use INSTANT scroll (no "smooth") —
  // smooth animations queue/cancel and can't keep up with fast arrow-key
  // navigation, so the filmstrip lagged behind. `align: "auto"` only scrolls
  // when the active thumb is off-screen, so continuous arrowing scrolls in
  // batches (when it reaches the edge) instead of jittering every step.
  useEffect(() => {
    if (images.length === 0) return;
    virtualizer.scrollToIndex(activeIndex, { align: "auto" });
  // virtualizer reference is stable — only re-run when activeIndex/images.length changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, images.length]);

  return (
    <div ref={scrollRef} className="pv-filmstrip pv-filmstrip-virtual">
      <div
        style={{
          width: virtualizer.getTotalSize(),
          position: "relative",
          height: "100%",
        }}
      >
        {virtualizer.getVirtualItems().map((vItem) => {
          const img = images[vItem.index];
          if (!img) return null;
          const isActive = vItem.index === activeIndex;
          const isHeic = isHeicPath(img.path);
          return (
            <div
              key={img.path}
              data-index={vItem.index}
              className={`pv-film-thumb${isActive ? " pv-film-active" : ""}`}
              style={{
                position: "absolute",
                left: vItem.start,
                top: "50%",
                transform: "translateY(-50%)",
                width: 60,
                height: 60,
              }}
              onClick={() => onSelect(vItem.index)}
              title={img.name}
            >
              {isHeic ? (
                <HeicImage
                  srcUrl={convertFileSrc(img.path, "thumb")}
                  alt={img.name}
                />
              ) : (
                <img
                  // 필름스트립 칸은 60px — 축소본을 받는다(원본 전체 디코드 금지).
                  src={`${convertFileSrc(img.path, "thumb")}?w=128`}
                  alt={img.name}
                  loading="lazy"
                  decoding="async"
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
