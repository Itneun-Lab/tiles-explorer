import { sameWindowsPath as samePath } from "../../../file-domain/path";
import { IMAGE_EXTENSIONS } from "../../../file-domain/formats";
import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as dialogOpen } from "@tauri-apps/plugin-dialog";
import TitleBar from "./TitleBar";
import PhotoGrid from "./PhotoGrid";
import PhotoDisplay from "./PhotoDisplay";
import type { ImageEntry, ViewMode, SortBy, Theme } from "../types";
import { acquireHeicCache, releaseHeicCache } from "../lib/decodeHeic";

/** 화면 표시용 정렬 — `sorted` 메모와 초기 파일 인덱스 계산이 반드시 이 같은
 *  함수를 써야 한다. Rust(list_images)의 단순 소문자 사전순과 이 collator
 *  (numeric) 순서는 숫자 파일명("2.jpg" vs "10.jpg")에서 서로 달라, Rust 순서
 *  배열로 findIndex 한 인덱스를 collator 순서 배열에 적용하면 드롭한 것과
 *  엉뚱한 사진이 열린다. Collator 는 정렬 1회당 한 번만 생성해 재사용(페어별
 *  localeCompare 는 수천 장 폴더에서 UI 프리즈 — file-explorer-lib 과 동일 패턴). */
function sortImages(images: ImageEntry[], sortBy: SortBy, sortAsc: boolean): ImageEntry[] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "accent" });
  return [...images].sort((a, b) => {
    let diff = 0;
    if (sortBy === "name") diff = collator.compare(a.name, b.name);
    else if (sortBy === "size") diff = a.size - b.size;
    else if (sortBy === "modified") diff = a.modifiedMs - b.modifiedMs;
    return sortAsc ? diff : -diff;
  });
}

export interface PhotoViewerProps {
  /** Initial directory to list. */
  initialPath?: string;
  /** Initial file to open in single-image mode. Sibling images in the same
   *  directory are loaded so navigation still works. */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  /** When true, hides the slideshow + theme buttons and forces the displayed
   *  image to fit the available area. Used when embedding inside another
   *  app (e.g. tiles-explorer) where those concerns belong to the host. */
  viewerMode?: boolean;
  /** 표시 중인 파일이 바뀔 때(방향키·필름스트립 등) 호출 — 호스트가 패널 제목과
   *  저장된 경로를 따라가게 한다. 없으면 패널은 처음 연 파일에 머문다. */
  onCurrentFileChange?: (path: string) => void;
}

export default function PhotoViewer({
  initialPath,
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
  onCurrentFileChange,
}: PhotoViewerProps) {
  // Host owns the theme — no localStorage persistence, no in-lib picker.
  const theme: Theme = themeProp ?? "dark";
  const [images, setImages] = useState<ImageEntry[]>([]);
  const [currentDir, setCurrentDir] = useState<string>("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [sortBy, setSortBy] = useState<SortBy>("name");
  const [sortAsc, setSortAsc] = useState(true);
  const [thumbSize, setThumbSize] = useState(140);
  const [slideshow, setSlideshow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sortRef = useRef({by:sortBy,asc:sortAsc});
  sortRef.current = {by:sortBy,asc:sortAsc};
  const requestRef = useRef(0);
  useEffect(() => () => { ++requestRef.current; }, []);

  // HEIC 디코드 캐시는 모듈 전역이라 참조 카운트로 관리한다 — 예전처럼 뷰어
  // 하나가 언마운트될 때 전부 revoke 하면, 같은 앱의 다른 패널이 보고 있던
  // HEIC 이미지까지 영구적으로 깨졌다(decodeHeic.ts 주석 참고).
  useEffect(() => {
    acquireHeicCache();
    return () => { releaseHeicCache(); };
  }, []);

  const loadDirectory = useCallback(async (dir: string) => {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await invoke<ImageEntry[]>("list_images", { dir });
      if (request !== requestRef.current) return;
      setCurrentDir(dir);
      setImages(result);
      setSelectedIndex(0);
    } catch (e) {
      if (request !== requestRef.current) return;
      console.error(e);
      setError(`사진 폴더를 열지 못했습니다: ${String(e)}`);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  // Load initial path
  useEffect(() => {
    if (initialPath) loadDirectory(initialPath);
  }, [initialPath, loadDirectory]);

  // Open initial file in single-image mode. Mirrors the openFile flow above.
  useEffect(() => {
    if (!initialFile) return;
    let cancelled = false;
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    invoke<ImageEntry[]>("list_images_from_file", { filePath: initialFile })
      .then((imgs) => {
        if (cancelled || request !== requestRef.current) return;
        // 인덱스는 화면이 쓰는 정렬(sorted)과 같은 순서에서 계산 — Rust 원본
        // 순서로 findIndex 하면 숫자 파일명에서 어긋나 엉뚱한 사진이 열린다.
        const idx = sortImages(imgs, sortRef.current.by, sortRef.current.asc)
          .findIndex((i) => samePath(i.path, initialFile));
        if (idx < 0) { setError("요청한 사진을 찾지 못했습니다."); return; }
        setImages(imgs);
        setSelectedIndex(idx);
        setCurrentDir(initialFile.replace(/[/\\][^/\\]+$/, ""));
        setViewMode("single");
      })
      .catch((e) => { if (!cancelled && request === requestRef.current) setError(`사진을 열지 못했습니다: ${String(e)}`); })
      .finally(() => { if (!cancelled && request === requestRef.current) setLoading(false); });
    return () => { cancelled = true; if (request === requestRef.current) setLoading(false); };
    // sortBy/sortAsc 는 파일이 열리는 시점의 값이면 충분 — deps 에 넣으면 정렬을
    // 바꿀 때마다 뷰가 초기 파일로 리셋된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  const openFolder = useCallback(async () => {
    const beforeDialog = requestRef.current;
    const selected = await dialogOpen({ directory: true, multiple: false });
    if (beforeDialog !== requestRef.current) return;
    if (selected && typeof selected === "string") loadDirectory(selected);
  }, [loadDirectory]);

  const openFile = useCallback(async () => {
    const beforeDialog = requestRef.current;
    const selected = await dialogOpen({
      multiple: false,
      filters: [{ name: "이미지", extensions: [...IMAGE_EXTENSIONS] }],
    });
    if (beforeDialog !== requestRef.current) return;
    if (selected && typeof selected === "string") {
      const request = ++requestRef.current;
      setLoading(true);
      setError(null);
      await invoke<ImageEntry[]>("list_images_from_file", { filePath: selected }).then((imgs) => {
        if (request !== requestRef.current) return;
        // initialFile 처리와 동일 — 화면 정렬과 같은 순서에서 인덱스 계산.
        const idx = sortImages(imgs, sortRef.current.by, sortRef.current.asc)
          .findIndex((i) => samePath(i.path, selected));
        if (idx < 0) { setError("선택한 사진을 찾지 못했습니다."); return; }
        setImages(imgs);
        setSelectedIndex(idx);
        setCurrentDir(selected.replace(/[/\\][^/\\]+$/, ""));
        setViewMode("single");
      }).catch((e) => { if (request === requestRef.current) setError(`사진을 열지 못했습니다: ${String(e)}`); })
        .finally(() => { if (request === requestRef.current) setLoading(false); });
    }
  }, [sortBy, sortAsc]);

  // Slideshow
  useEffect(() => {
    if (!slideshow || viewMode !== "single") return;
    const id = setInterval(() => {
      setSelectedIndex((i) => {
        if (i >= images.length - 1) { setSlideshow(false); return i; }
        return i + 1;
      });
    }, 3000);
    return () => clearInterval(id);
  }, [slideshow, viewMode, images.length]);

  // Sort images — 정렬 로직 본체는 sortImages(모듈 함수)로 추출: 초기 파일
  // 인덱스 계산과 반드시 같은 순서를 쓰기 위함(함수 doc 참고).
  const sorted = useMemo(() => sortImages(images, sortBy, sortAsc), [images, sortBy, sortAsc]);

  // 현재 표시 중인 파일을 호스트에 알린다(단일 보기에서만 — 그리드는 '선택'일 뿐).
  const current = viewMode === "single" ? sorted[selectedIndex]?.path : undefined;
  useEffect(() => {
    if (current) onCurrentFileChange?.(current);
  }, [current, onCurrentFileChange]);

  const handleSort = (by: SortBy) => {
    const nextAsc = sortBy === by ? !sortAsc : true;
    const selectedPath = sorted[selectedIndex]?.path;
    const nextIndex = sortImages(images, by, nextAsc)
      .findIndex((image) => selectedPath && samePath(image.path, selectedPath));
    setSortBy(by);
    setSortAsc(nextAsc);
    if (nextIndex >= 0) setSelectedIndex(nextIndex);
  };

  const zoomIn = () => setThumbSize((s) => Math.min(240, s + 20));
  const zoomOut = () => setThumbSize((s) => Math.max(80, s - 20));

  return (
    <div className={`app-container pv-root${viewerMode ? " pv-viewer-mode" : ""}`} data-theme={theme}>
      {showTitleBar && (
        <TitleBar title={currentDir ? `${currentDir.split(/[/\\]/).pop()} — 사진 뷰어` : "사진 뷰어"} />
      )}

      {/* Toolbar */}
      <div className="pv-toolbar">
        <button className="pv-toolbar-btn" title="폴더 열기" onClick={openFolder}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M1 3.5A1.5 1.5 0 0 1 2.5 2h2.764c.958 0 1.76.56 2.236 1H13.5A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5v-8z" fill="var(--pv-accent)" opacity="0.8"/>
          </svg>
        </button>
        <button className="pv-toolbar-btn" title="파일 열기" onClick={openFile}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="2" y="1" width="9" height="14" rx="1.5" fill="currentColor" opacity="0.7"/>
            <path d="M11 1l3 3v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1h6z" fill="none" stroke="currentColor" strokeWidth="1.2"/>
            <path d="M11 1v3h3" fill="none" stroke="currentColor" strokeWidth="1.2"/>
          </svg>
        </button>

        <div className="pv-toolbar-sep" />

        <button
          className={`pv-toolbar-btn${viewMode === "grid" ? " pv-active" : ""}`}
          title="그리드 보기"
          onClick={() => setViewMode("grid")}
        >
          <svg width="15" height="15" viewBox="0 0 15 15" fill="currentColor">
            <rect x="0" y="0" width="6" height="6" rx="1"/><rect x="9" y="0" width="6" height="6" rx="1"/>
            <rect x="0" y="9" width="6" height="6" rx="1"/><rect x="9" y="9" width="6" height="6" rx="1"/>
          </svg>
        </button>
        <button
          className={`pv-toolbar-btn${viewMode === "single" ? " pv-active" : ""}`}
          title="단일 보기"
          onClick={() => { setViewMode("single"); }}
          disabled={images.length === 0}
        >
          <svg width="15" height="15" viewBox="0 0 15 15" fill="none">
            <rect x="1" y="1" width="13" height="13" rx="1.5" stroke="currentColor" strokeWidth="1.5"/>
            <rect x="3" y="3" width="9" height="9" rx="0.5" fill="currentColor" opacity="0.5"/>
          </svg>
        </button>

        <div className="pv-toolbar-sep" />

        {viewMode === "grid" && (
          <>
            <button className="pv-toolbar-btn" title="썸네일 크게" onClick={zoomIn} disabled={thumbSize >= 240}>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <circle cx="6" cy="6" r="5" stroke="currentColor" strokeWidth="1.5"/>
                <line x1="4" y1="6" x2="8" y2="6" stroke="currentColor" strokeWidth="1.5"/>
                <line x1="6" y1="4" x2="6" y2="8" stroke="currentColor" strokeWidth="1.5"/>
                <line x1="10" y1="10" x2="13" y2="13" stroke="currentColor" strokeWidth="1.5"/>
              </svg>
            </button>
            <button className="pv-toolbar-btn" title="썸네일 작게" onClick={zoomOut} disabled={thumbSize <= 80}>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <circle cx="6" cy="6" r="5" stroke="currentColor" strokeWidth="1.5"/>
                <line x1="4" y1="6" x2="8" y2="6" stroke="currentColor" strokeWidth="1.5"/>
                <line x1="10" y1="10" x2="13" y2="13" stroke="currentColor" strokeWidth="1.5"/>
              </svg>
            </button>
            <div className="pv-toolbar-sep" />
            <button className="pv-toolbar-btn pv-toolbar-btn-text" title={`이름 정렬${sortBy === "name" ? (sortAsc ? " ↑" : " ↓") : ""}`} onClick={() => handleSort("name")}>
              <span style={{ fontSize: 11, fontWeight: sortBy === "name" ? 700 : 400 }}>이름{sortBy === "name" ? (sortAsc ? "↑" : "↓") : ""}</span>
            </button>
            <button className="pv-toolbar-btn pv-toolbar-btn-text" title={`수정일 정렬`} onClick={() => handleSort("modified")}>
              <span style={{ fontSize: 11, fontWeight: sortBy === "modified" ? 700 : 400 }}>날짜{sortBy === "modified" ? (sortAsc ? "↑" : "↓") : ""}</span>
            </button>
          </>
        )}

        {viewMode === "single" && !viewerMode && (
          <button
            className={`pv-toolbar-btn${slideshow ? " pv-active" : ""}`}
            title={slideshow ? "슬라이드쇼 중지" : "슬라이드쇼 시작"}
            onClick={() => setSlideshow((v) => !v)}
          >
            {slideshow ? "⏹" : "▶"}
          </button>
        )}

        <div className="pv-toolbar-spacer" />

        {images.length > 0 && (
          <span className="pv-toolbar-info">
            {viewMode === "single"
              ? `${selectedIndex + 1} / ${sorted.length}`
              : `${sorted.length}개`}
          </span>
        )}

      </div>

      {error && <div role="alert" style={{ padding: "6px 12px", color: "var(--w-danger, #dc2626)", borderBottom: "1px solid var(--pv-border)" }}>{error}</div>}

      {/* Main content */}
      {images.length === 0 && !loading ? (
        <div className="pv-empty">
          <div className="pv-empty-icon">🖼</div>
          <div className="pv-empty-text">폴더나 이미지를 열어주세요</div>
          <button className="pv-open-btn" onClick={openFolder}>폴더 열기</button>
          <button className="pv-open-btn" style={{ background: "var(--pv-surface-hover)", color: "var(--pv-text)" }} onClick={openFile}>파일 열기</button>
        </div>
      ) : viewMode === "grid" ? (
        <PhotoGrid
          images={sorted}
          selectedIndex={selectedIndex}
          thumbSize={thumbSize}
          onSelect={setSelectedIndex}
          onOpen={(i) => { setSelectedIndex(i); setViewMode("single"); }}
        />
      ) : (
        <PhotoDisplay
          images={sorted}
          index={selectedIndex}
          onIndexChange={setSelectedIndex}
        />
      )}

      {/* Status bar */}
      {currentDir && (
        <div className="pv-statusbar">
          <span>{currentDir}</span>
          {viewMode === "single" && sorted[selectedIndex] && (
            <>
              <span>·</span>
              <span>{sorted[selectedIndex].name}</span>
              {sorted[selectedIndex].width && (
                <>
                  <span>·</span>
                  <span>{sorted[selectedIndex].width} × {sorted[selectedIndex].height}</span>
                </>
              )}
              <span>·</span>
              <span>{(sorted[selectedIndex].size / 1024).toFixed(1)} KB</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
