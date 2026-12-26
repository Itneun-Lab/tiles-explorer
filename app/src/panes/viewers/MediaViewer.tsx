import { thumbnailRevision, subscribeThumbnails } from '../../../../library/file-domain/thumbnailRefresh';
import { openViewerPopover } from "../../../../library/document-view/popover";
import { focusDocumentViewer } from "../../../../library/document-view/keyboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open as dialogOpen } from "@tauri-apps/plugin-dialog";
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from "../../../../library/file-domain/formats";
import { useVirtualizer, observeElementRect } from "@tanstack/react-virtual";
import PhotoGrid from "../../../../library/photo-lib/src/components/PhotoGrid";
import CachedThumbnail from "../../../../library/photo-lib/src/components/CachedThumbnail";
import PhotoDisplay, { type PhotoControls, type PhotoViewState } from "../../../../library/photo-lib/src/components/PhotoDisplay";
import VideoPlayer from "../../../../library/video-lib/src/components/VideoPlayer";
import { acquireHeicCache, releaseHeicCache } from "../../../../library/photo-lib/src/lib/decodeHeic";
import { normalizeWindowsPath, sameWindowsPath } from "../../../../library/file-domain/path";
import type { ImageEntry } from "../../../../library/photo-lib/src/types";
import type { VideoEntry } from "../../../../library/video-lib/src/types";
import type { Theme } from "../../state/theme";
import "photo-lib/styles.css";
import "video-lib/styles.css";
import "./mediaViewer.css";

type MediaEntry = ImageEntry & { kind: "image" | "video"; ext?: string };
interface Props {
  initialFile: string;
  theme: Theme;
  active: boolean;
  linkedPreview?: boolean;
  onCurrentFileChange: (path: string) => void;
}

/** Keeps one folder session when moving between photos and videos. */
export default function MediaViewer({ initialFile, theme, active, linkedPreview = false, onCurrentFileChange }: Props) {
  const [entries, setEntries] = useState<MediaEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState(initialFile);
  const [grid, setGrid] = useState(false);
  const [ascending, setAscending] = useState(true);
  const [sortBy, setSortBy] = useState<"name" | "modified">("name");
  const [thumbSize, setThumbSize] = useState(140);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const mediaRootRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const photoControls = useRef<PhotoControls>(null);
  const [photoView, setPhotoView] = useState<PhotoViewState & { path: string } | null>(null);
  useEffect(() => { if (!active) optionsRef.current?.hidePopover(); }, [active]);
  const [folderSeed, setFolderSeed] = useState(initialFile);
  const dir = folderSeed.replace(/[/\\][^/\\]+$/, "");
  useEffect(() => {
    acquireHeicCache();
    return releaseHeicCache;
  }, []);
  useEffect(() => {
    let cancelled = false;
    setError("");
    setLoading(true);
    Promise.all([
      invoke<ImageEntry[]>("list_images", { dir }),
      invoke<VideoEntry[]>("list_videos", { dir, includeFile: folderSeed }),
    ]).then(([images, videos]) => {
      if (cancelled) return;
      const imagePaths = new Set(images.map((image) => normalizeWindowsPath(image.path)));
      const combined: MediaEntry[] = [
        ...images.map((entry) => ({ ...entry, kind: "image" as const })),
        ...videos.filter((entry) => !imagePaths.has(normalizeWindowsPath(entry.path)))
          .map((entry) => ({ ...entry, kind: "video" as const, width: null, height: null, isGif: false })),
      ];
      if (!combined.some((entry) => sameWindowsPath(entry.path, folderSeed))) {
        setError("요청한 파일을 찾지 못했습니다.");
        return;
      }
      setEntries(combined);
      setSelectedPath(folderSeed);
      setGrid(false);
    }).catch((reason) => { if (!cancelled) setError(`미디어 폴더를 열지 못했습니다: ${String(reason)}`); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [dir, folderSeed, reload]);
  const sorted = useMemo(() => {
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "accent" });
    return [...entries].sort((a, b) => (ascending ? 1 : -1) * (
      sortBy === "name" ? collator.compare(a.name, b.name) : a.modifiedMs - b.modifiedMs || collator.compare(a.name, b.name)
    ));
  }, [entries, ascending, sortBy]);
  const index = sorted.findIndex((entry) => sameWindowsPath(entry.path, selectedPath));
  const current = sorted[index];
  const onPhotoViewChange = useCallback((state: PhotoViewState) => {
    setPhotoView({ ...state, path: current?.path ?? "" });
  }, [current?.path]);
  const photoReady = !grid && current?.kind === "image" && photoView?.path === current.path && photoView.ready;
  const currentPhoto = useMemo(() => current?.kind === "image" ? [current] : [], [current]);
  const playerEntries = useMemo(() => sorted.map((entry) => ({ ...entry, ext: entry.ext ?? "" })), [sorted]);
  const select = (next: number, open = false) => {
    if (!sorted[next]) return;
    setSelectedPath(sorted[next].path);
    if (open) setGrid(false);
  };
  useEffect(() => { if (current && !grid) onCurrentFileChange(current.path); }, [current?.path, grid]);
  const sort = (field: typeof sortBy) => {
    if (sortBy === field) setAscending((value) => !value);
    else { setSortBy(field); setAscending(true); }
  };
  const openFile = async () => {
    try {
      const path = await dialogOpen({ multiple: false, filters: [{ name: "사진 및 영상", extensions: [...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS] }] });
      if (typeof path === "string") setFolderSeed(path);
    } catch (reason) { setError(`파일을 열지 못했습니다: ${String(reason)}`); }
  };
  const openFolder = async () => {
    try {
      const path = await dialogOpen({ directory: true, multiple: false });
      if (typeof path !== "string") return;
      const [images, videos] = await Promise.all([invoke<ImageEntry[]>("list_images", { dir: path }), invoke<VideoEntry[]>("list_videos", { dir: path })]);
      const candidates = [...images, ...videos].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      if (candidates[0]) setFolderSeed(candidates[0].path);
      else setError("이 폴더에는 사진이나 영상이 없습니다.");
    } catch (reason) { setError(`폴더를 열지 못했습니다: ${String(reason)}`); }
  };
  const focused = document.activeElement;
  // A lazy viewer must not take focus back from another pane or persistent
  // toolbar/filmstrip controls while its directory listing is finishing.
  const viewerAutoFocus = active && !linkedPreview && !!mediaRootRef.current?.getClientRects().length &&
    (focused === document.body || !!focused && mediaRootRef.current.contains(focused) &&
      !focused.closest('.dv-toolbar, .mixed-media-strip'));
  return (
    <div ref={mediaRootRef} className="app-container pv-root pv-viewer-mode mixed-media" data-theme={theme} tabIndex={0} aria-label="사진 및 영상 뷰어" aria-keyshortcuts="PageUp PageDown" onPointerDownCapture={focusDocumentViewer}
      onKeyDownCapture={(event) => {
        const target = event.target as HTMLElement;
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.shiftKey || target.closest("[popover]") || !active || loading || error || grid || event.ctrlKey || event.altKey || event.metaKey || target.isContentEditable) return;
        if (target.matches("select, textarea, input:not([type=range])")) return;
        const previous = event.key === "PageUp" || (current?.kind === "image" && ["ArrowLeft", "ArrowUp"].includes(event.key));
        const next = event.key === "PageDown" || (current?.kind === "image" && ["ArrowRight", "ArrowDown"].includes(event.key));
        if (!previous && !next) return;
        event.preventDefault(); event.stopPropagation();
        select(index + (next ? 1 : -1));
      }}>
      <div className="pv-toolbar dv-toolbar">
        <div className="dv-group" role="group" aria-label="파일 이동">
          <button className="dv-button dv-icon" title="이전 파일 (Page Up)" disabled={loading || index <= 0} onClick={() => select(index - 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg></button>
          <span className="dv-page-total" aria-live="polite">{loading ? "로딩 중" : `${Math.max(0, index + 1)} / ${sorted.length}`}</span>
          <button className="dv-button dv-icon" title="다음 파일 (Page Down)" disabled={loading || index < 0 || index >= sorted.length - 1} onClick={() => select(index + 1)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m10 6 6 6-6 6" /></svg></button>
        </div>
        <div className="dv-group" role="group" aria-label="미디어 보기">
          <button className="dv-button" aria-pressed={grid} title="그리드 보기" onClick={() => setGrid(true)}>목록</button>
          <button className="dv-button" aria-pressed={!grid} title="단일 보기" disabled={!current || loading} onClick={() => setGrid(false)}>보기</button>
        </div>
        {!grid && current?.kind === "image" && <>
          <div className="dv-group dv-fit-wide" role="group" aria-label="사진 맞춤">
            <button className="dv-button" title="사진 전체 맞춤" aria-pressed={photoReady && photoView?.mode === "fit"} disabled={!photoReady} onClick={() => photoControls.current?.fit()}>전체 맞춤</button>
            <button className="dv-button" title="사진 원본 배율" aria-pressed={photoReady && photoView?.mode === "actual"} disabled={!photoReady} onClick={() => photoControls.current?.actual()}>100%</button>
          </div>
          <select className="dv-fit-select" aria-label="사진 맞춤" disabled={!photoReady} value={photoView?.mode ?? "manual"}
            onChange={(event) => { if (event.target.value === "fit") photoControls.current?.fit(); else if (event.target.value === "actual") photoControls.current?.actual(); }}>
            <option value="manual" disabled>사용자 배율</option><option value="fit">전체 맞춤</option><option value="actual">100%</option>
          </select>
          <div className="dv-group" role="group" aria-label="사진 배율">
            <button className="dv-button dv-icon" title="축소" disabled={!photoReady} onClick={() => photoControls.current?.zoomOut()}>−</button>
            <span className="dv-zoom-value">{photoReady ? `${photoView?.percent}%` : "—"}</span>
            <button className="dv-button dv-icon" title="확대" disabled={!photoReady} onClick={() => photoControls.current?.zoomIn()}>+</button>
          </div>
        </>}
        <button className="dv-button dv-icon media-options-trigger" ref={optionsButton} title="열기 및 보기 설정" aria-label="열기 및 보기 설정" aria-haspopup="dialog"
          onClick={() => { const menu = optionsRef.current; const button = optionsButton.current; if (!menu || !button) return; if (menu.matches(":popover-open")) menu.hidePopover(); else { openViewerPopover(menu, button); menu.querySelector("button")?.focus(); } }}>⋯</button>
        <div popover="auto" role="dialog" aria-label="열기 및 보기 설정" ref={optionsRef} className="viewer-popover media-options-content"
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); optionsRef.current?.hidePopover(); optionsButton.current?.focus(); } }}>
            <button className="pv-toolbar-btn pv-toolbar-btn-text" title="폴더 열기" onClick={openFolder}>폴더 열기</button>
            <button className="pv-toolbar-btn pv-toolbar-btn-text" title="파일 열기" onClick={openFile}>파일 열기</button>
        {grid && <>
          <button className="pv-toolbar-btn" title="썸네일 작게" disabled={thumbSize <= 80} onClick={() => setThumbSize((size) => Math.max(80, size - 20))}>−</button>
          <button className="pv-toolbar-btn" title="썸네일 크게" disabled={thumbSize >= 240} onClick={() => setThumbSize((size) => Math.min(240, size + 20))}>+</button>
          <button className="pv-toolbar-btn pv-toolbar-btn-text" onClick={() => sort("name")}>이름 {sortBy === "name" ? ascending ? "↑" : "↓" : ""}</button>
          <button className="pv-toolbar-btn pv-toolbar-btn-text" onClick={() => sort("modified")}>수정일 {sortBy === "modified" ? ascending ? "↑" : "↓" : ""}</button>
        </>}
            <span className="media-shortcuts">이전 / 다음: Page Up / Down</span>
        </div>
      </div>
      {loading ? <div className="pv-empty" role="status">사진과 영상을 불러오는 중…</div> : error ? <div className="mixed-media-error" role="alert"><p>{error}</p><button onClick={() => setReload(value => value + 1)}>다시 시도</button><button onClick={openFolder}>다른 폴더 열기</button></div> : !current ? <div className="pv-empty"><p>표시할 사진이나 영상이 없습니다.</p><button onClick={openFolder}>폴더 열기</button></div> : grid ? (
        <PhotoGrid images={sorted} selectedIndex={index} thumbSize={thumbSize} onSelect={select} onOpen={(next) => select(next, true)}
          renderThumbnail={(entry) => (entry as MediaEntry).kind === "video" ? <VideoThumbnail entry={entry} /> : undefined} />
      ) : <>
        {current.kind === "image" ? <PhotoDisplay key={current.path} images={currentPhoto} index={0} onIndexChange={() => {}} hideFilmstrip autoFocus={viewerAutoFocus} controlRef={photoControls} onViewChange={onPhotoViewChange} />
          : <div className="mixed-media-video vl-root" data-theme={theme}><VideoPlayer key={current.path} videos={playerEntries} index={index} onIndexChange={select} onBack={() => setGrid(true)} startMuted active={active} autoFocus={viewerAutoFocus} autoPlay={!linkedPreview} /></div>}
        <MediaStrip entries={sorted} index={index} onSelect={select} />
      </>}
      <div className="pv-statusbar"><span title={dir}>{dir}</span>{current && <><span>·</span><span>{current.name}</span><span>· {current.kind === "video" ? "영상" : "사진"}</span></>}</div>
    </div>
  );
}

function VideoThumbnail({ entry }: { entry: ImageEntry }) {
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(thumbnailRevision);
  useEffect(() => subscribeThumbnails(setRevision), []);
  useEffect(() => setFailed(false), [entry.path, entry.modifiedMs, entry.size, revision]);
  return <>{failed ? <span title="미리보기 생성 실패">▶</span> : <img className="pv-thumb-img" src={`${convertFileSrc(entry.path, "thumb")}?w=512&v=${entry.modifiedMs}-${entry.size}&r=${revision}`} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />}
    <span className="pv-gif-badge">영상</span></>;
}

function MediaStrip({ entries, index, onSelect }: { entries: MediaEntry[]; index: number; onSelect: (index: number) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  // A hidden tab reports a 0x0 strip; ignoring that keeps the thumbnails instead of an empty strip for a frame on return.
  const virtualizer = useVirtualizer({ count: entries.length, horizontal: true, getScrollElement: () => scroll.current, estimateSize: () => 76, overscan: 3,
    observeElementRect: (instance, callback) => observeElementRect(instance, rect => { if (rect.width > 0 || rect.height > 0) callback(rect); }) });
  useEffect(() => { virtualizer.scrollToIndex(index, { align: "auto" }); }, [index, virtualizer]);
  return <div className="mixed-media-strip" ref={scroll} aria-label="사진 및 영상 목록">
    <div style={{ width: virtualizer.getTotalSize(), height: 64, position: "relative" }}>
      {virtualizer.getVirtualItems().map((item) => { const entry = entries[item.index]; return <button key={entry.path} title={entry.name}
        aria-label={entry.name} aria-pressed={item.index === index} className={`mixed-media-strip-item${item.index === index ? " selected" : ""}`}
        style={{ left: item.start }} onClick={() => onSelect(item.index)}>
        {entry.kind === "video" ? <VideoThumbnail entry={entry} /> : <CachedThumbnail image={entry} />}
        <small>{entry.name}</small>
      </button>; })}
    </div>
  </div>;
}
