import { sameWindowsPath } from "../../../file-domain/path";
import { VIDEO_EXTENSIONS } from "../../../file-domain/formats";
import { useState, useEffect, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as dialogOpen } from "@tauri-apps/plugin-dialog";
import TitleBar from "./TitleBar";
import VideoGrid from "./VideoGrid";
import VideoPlayer from "./VideoPlayer";
import type { VideoEntry, ViewMode, Theme } from "../types";

export interface VideoViewerProps {
  /** Initial directory to list. */
  initialPath?: string;
  /** Initial video file to open directly in player mode. */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  /** When true, hides the theme button (host controls theme). */
  viewerMode?: boolean;
  active?: boolean;
  /** 재생 중인 파일이 바뀔 때(다음/이전·자동 이어재생) 호출 — 호스트가 패널
   *  제목과 저장된 경로를 따라가게 한다. */
  onCurrentFileChange?: (path: string) => void;
}

export default function VideoViewer({
  initialPath,
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
  active = true,
  onCurrentFileChange,
}: VideoViewerProps) {
  // Host owns the theme — no localStorage persistence, no in-lib picker.
  const theme: Theme = themeProp ?? "dark";
  const [videos, setVideos] = useState<VideoEntry[]>([]);
  const [currentDir, setCurrentDir] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  useEffect(() => () => { ++requestRef.current; }, []);

  const loadDirectory = useCallback(async (dir: string) => {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await invoke<VideoEntry[]>("list_videos", { dir });
      if (request !== requestRef.current) return;
      setCurrentDir(dir);
      setVideos(result);
      setSelectedIndex(0);
    } catch (e) {
      if (request !== requestRef.current) return;
      console.error(e);
      setError(`영상 폴더를 열지 못했습니다: ${String(e)}`);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialPath) loadDirectory(initialPath);
  }, [initialPath, loadDirectory]);

  // Open initial file directly in player mode. Mirrors the openFile handler.
  useEffect(() => {
    if (!initialFile) return;
    let cancelled = false;
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    const dir = initialFile.replace(/[/\\][^/\\]+$/, "");
    invoke<VideoEntry[]>("list_videos", { dir, includeFile: initialFile })
      .then((result) => {
        if (cancelled || request !== requestRef.current) return;
        // 경로 표기 차이(`/`↔`\`, 드라이브 문자 대소문자)로 -1 이 나면 폴더의
        // 첫 영상이 재생되던 문제 — photo-lib 이 samePath 로 이미 해결한 것과 동일.
        const idx = result.findIndex((v) => sameWindowsPath(v.path, initialFile));
        if (idx < 0) { setError("요청한 영상을 찾지 못했습니다."); return; }
        setCurrentDir(dir);
        setVideos(result);
        setSelectedIndex(idx);
        setViewMode("player");
      })
      .catch((e) => { if (!cancelled && request === requestRef.current) setError(`영상을 열지 못했습니다: ${String(e)}`); })
      .finally(() => { if (!cancelled && request === requestRef.current) setLoading(false); });
    return () => { cancelled = true; if (request === requestRef.current) setLoading(false); };
  }, [initialFile]);

  // 재생 중인 파일을 호스트에 알린다(목록 보기에서는 '선택'일 뿐이라 제외).
  const current = viewMode === "player" ? videos[selectedIndex]?.path : undefined;
  useEffect(() => {
    if (current) onCurrentFileChange?.(current);
  }, [current, onCurrentFileChange]);

  const openFolder = async () => {
    const beforeDialog = requestRef.current;
    const selected = await dialogOpen({ directory: true, multiple: false });
    if (beforeDialog !== requestRef.current) return;
    if (selected && typeof selected === "string") loadDirectory(selected);
  };

  const openFile = async () => {
    const beforeDialog = requestRef.current;
    const selected = await dialogOpen({
      multiple: false,
      filters: [{ name: "비디오", extensions: [...VIDEO_EXTENSIONS] }],
    });
    if (beforeDialog !== requestRef.current) return;
    if (selected && typeof selected === "string") {
      const request = ++requestRef.current;
      setLoading(true);
      const dir = selected.replace(/[/\\][^/\\]+$/, "");
      setError(null);
      try {
        const result = await invoke<VideoEntry[]>("list_videos", { dir, includeFile: selected });
        if (request !== requestRef.current) return;
        const idx = result.findIndex((v) => sameWindowsPath(v.path, selected));
        if (idx < 0) { setError("선택한 영상을 찾지 못했습니다."); return; }
        setCurrentDir(dir);
        setVideos(result);
        setSelectedIndex(idx);
        setViewMode("player");
      } catch (e) {
        if (request === requestRef.current) setError(`영상을 열지 못했습니다: ${String(e)}`);
      } finally { if (request === requestRef.current) setLoading(false); }
    }
  };

  return (
    <div className="app-container vl-root" data-theme={theme}>
      {showTitleBar && (
        <TitleBar title={currentDir ? `${currentDir.split(/[/\\]/).pop()} — 비디오 플레이어` : "비디오 플레이어"} />
      )}

      <div className="vl-toolbar">
        <button className="vl-tb-btn" onClick={openFolder} title="폴더 열기">
          <span style={{ fontSize: 13 }}>📁</span>
        </button>
        <button className="vl-tb-btn" onClick={openFile} title="파일 열기">
          <span style={{ fontSize: 13 }}>📄</span>
        </button>

        <div className="vl-tb-sep" />

        <button
          className={`vl-tb-btn${viewMode === "grid" ? " vl-active" : ""}`}
          onClick={() => setViewMode("grid")}
          title="목록 보기"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
            <rect x="0" y="0" width="6" height="6" rx="1"/>
            <rect x="8" y="0" width="6" height="6" rx="1"/>
            <rect x="0" y="8" width="6" height="6" rx="1"/>
            <rect x="8" y="8" width="6" height="6" rx="1"/>
          </svg>
        </button>
        <button
          className={`vl-tb-btn${viewMode === "player" ? " vl-active" : ""}`}
          onClick={() => setViewMode("player")}
          disabled={videos.length === 0}
          title="플레이어"
        >▶</button>

        <div className="vl-tb-spacer" />

        {videos.length > 0 && (
          <span className="vl-tb-info">
            {viewMode === "player"
              ? `${selectedIndex + 1} / ${videos.length}`
              : `${videos.length}개 영상`}
          </span>
        )}

      </div>

      {error && <div role="alert" style={{ padding: "6px 12px", color: "var(--w-danger, #dc2626)", borderBottom: "1px solid var(--vl-border)" }}>{error}</div>}

      {videos.length === 0 && !loading ? (
        <div className="vl-empty">
          <div className="vl-empty-icon">🎬</div>
          <div className="vl-empty-text">폴더나 영상 파일을 열어주세요</div>
          <button className="vl-open-btn" onClick={openFolder}>폴더 열기</button>
          <button className="vl-open-btn vl-secondary" onClick={openFile}>파일 열기</button>
        </div>
      ) : viewMode === "grid" ? (
        <VideoGrid
          videos={videos}
          selectedIndex={selectedIndex}
          onSelect={setSelectedIndex}
          onOpen={(i) => { setSelectedIndex(i); setViewMode("player"); }}
        />
      ) : (
        <VideoPlayer
          active={active}
          videos={videos}
          index={selectedIndex}
          onIndexChange={setSelectedIndex}
          onBack={() => setViewMode("grid")}
          startMuted={viewerMode}
        />
      )}

      {currentDir && (
        <div className="vl-statusbar">
          <span>{currentDir}</span>
          {viewMode === "player" && videos[selectedIndex] && (
            <>
              <span>·</span>
              <span>{videos[selectedIndex].name}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
