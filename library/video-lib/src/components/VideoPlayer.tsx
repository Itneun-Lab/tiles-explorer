import { useEffect, useRef, useState, useCallback } from "react";
import { openViewerPopover } from "../../../document-view/popover";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { VideoEntry } from "../types";
import { SeekController } from "../lib/seekController";
import { SEEK_STEPS, getSeekStep, setSeekStep, subscribeSeekStep } from "../lib/seekPreferences";

interface Props {
  videos: VideoEntry[];
  index: number;
  onIndexChange: (i: number) => void;
  onBack: () => void;
  /** Start muted so Chromium/WebView2 autoplay policy allows immediate
   *  playback (audio autoplay requires a fresh user gesture, which is
   *  unreliable after a drag-drop chain of state updates). */
  startMuted?: boolean;
  active?: boolean;
  autoFocus?: boolean;
  autoPlay?: boolean;
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4];

/** 음량·음소거·자막 표시는 세션 동안 기억한다. 호스트(ViewPane)가 파일마다
 *  key={path} 로 플레이어를 통째로 리마운트하기 때문에, 컴포넌트 state 로만
 *  두면 **영상을 바꿀 때마다 매번 음소거로 시작**하고 CC 도 다시 켜졌다. */
const playbackPrefs = { volume: 1, muted: null as boolean | null, subtitleOn: true };

function fmt(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${sec.toString().padStart(2, "0")}`;
  return `${m}:${sec.toString().padStart(2, "0")}`;
}

/** SRT → WebVTT: 헤더 추가 + 타임스탬프 콤마(,)를 점(.)으로 변환. SRT 큐 번호 줄은
 *  WebVTT 가 큐 식별자로 허용하므로 그대로 둬도 무방. (`<i>`/`<b>` 등 인라인 태그도 호환) */
function srtToVtt(srt: string): string {
  const body = srt
    .replace(/^﻿/, "")
    .replace(/\r+/g, "")
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  return `WEBVTT\n\n${body}`;
}

export default function VideoPlayer({ videos, index, onIndexChange, onBack, startMuted = false, active = true, autoFocus = true, autoPlay = true }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => { if (!active) videoRef.current?.pause(); }, [active]);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [seekStep, updateSeekStep] = useState(getSeekStep);
  useEffect(() => subscribeSeekStep(updateSeekStep), []);
  const seekRef = useRef<SeekController | null>(null);
  if (!seekRef.current) seekRef.current = new SeekController(() => videoRef.current, {
    now: () => typeof performance !== 'undefined' ? performance.now() : Date.now(),
    schedule: (callback, delay) => window.setTimeout(callback, delay),
    cancel: timer => window.clearTimeout(timer),
  }, setCurrentTime);
  const seeker = seekRef.current;
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(playbackPrefs.volume);
  // 첫 재생만 startMuted(자동재생 정책 회피). 이후에는 사용자의 마지막 선택.
  const [muted, setMuted] = useState(playbackPrefs.muted ?? startMuted);
  const [speed, setSpeed] = useState(1);
  const [showSpeed, setShowSpeed] = useState(false);
  const speedMenuRef = useRef<HTMLDivElement>(null);
  const speedButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!showSpeed) return;
    const menu = speedMenuRef.current;
    const button = speedButtonRef.current;
    if (!menu || !button) return;
    openViewerPopover(menu, button, true);
    menu.querySelector<HTMLButtonElement>('.vl-active')?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopImmediatePropagation();
      setShowSpeed(false); button.focus();
    };
    document.addEventListener("keydown", close, true);
    return () => { document.removeEventListener("keydown", close, true); };
  }, [showSpeed]);
  useEffect(() => { if (!active) setShowSpeed(false); }, [active]);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [showCenterPlay, setShowCenterPlay] = useState(false);
  const [centerAnim, setCenterAnim] = useState(false);
  /** Captures media errors so we can surface them (decoding and network failures);
   *  the video element otherwise fails silently. */
  const [mediaError, setMediaError] = useState<string | null>(null);
  /** WebView2 cannot play this file: no decoder for its format (AVI, MKV, WMV, FLV, HEVC without the
   *  codec, ...). The player says so and offers the Windows default app instead of converting the video. */
  const [unplayable, setUnplayable] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  // 자막(WebVTT) Blob URL + 표시 토글. subtitleUrlRef 로 이전 URL revoke 관리.
  const [subtitleUrl, setSubtitleUrl] = useState<string | null>(null);
  const [subtitleOn, setSubtitleOn] = useState(playbackPrefs.subtitleOn);
  const subtitleUrlRef = useRef<string | null>(null);

  const video = videos[index];
  useEffect(() => () => seeker.cancel(), [seeker, video?.path, active]);
  /** Set at once (the state below lags a render) so the autoplay never starts a video that cannot be shown:
   *  WebView2 plays only the sound of a file whose picture it cannot decode. */
  const unplayableRef = useRef(false);
  useEffect(() => () => { unplayableRef.current = false; }, [video?.path]);
  const currentPathRef = useRef<string | undefined>(undefined);
  currentPathRef.current = video?.path;

  const markUnplayable = () => {
    unplayableRef.current = true;
    setMediaError(null);
    setOpenError(null);
    setUnplayable(true);
  };

  /** Hands the file to the program Windows has chosen for its type. An answer that arrives after the player
   *  moved on to another video is dropped. */
  const openWithDefaultApp = () => {
    if (!video) return;
    const path = video.path;
    setOpenError(null);
    invoke("open_with_default_app", { path }).catch((reason) => {
      if (currentPathRef.current === path) setOpenError(String(reason));
    });
  };

  // 사이드카 자막(영상과 같은 이름의 .vtt/.srt)을 자동 감지해 WebVTT Blob URL 로
  // <track> 에 공급. asset 프로토콜로 직접 fetch(스코프 ** 허용), SRT 는 VTT 로 변환.
  useEffect(() => {
    if (!video) return;
    let cancelled = false;
    // 전환 즉시 이전 자막을 내린다 — 새 영상의 자막 fetch 가 끝날 때까지 이전
    // 트랙이 남아 잠깐 엉뚱한 자막이 표시되는 것 방지.
    if (subtitleUrlRef.current) {
      URL.revokeObjectURL(subtitleUrlRef.current);
      subtitleUrlRef.current = null;
    }
    setSubtitleUrl(null);
    const dot = video.path.lastIndexOf(".");
    const base = dot > 0 ? video.path.slice(0, dot) : video.path;
    const candidates = [
      { path: `${base}.vtt`, srt: false },
      { path: `${base}.srt`, srt: true },
    ];
    (async () => {
      for (const c of candidates) {
        try {
          const res = await fetch(convertFileSrc(c.path));
          if (!res.ok) continue;
          const buf = await res.arrayBuffer();
          if (cancelled) return;
          let text = new TextDecoder("utf-8").decode(buf);
          // UTF-8 로 깨지면(대체문자 U+FFFD) — 한국어 자막에 흔한 CP949(EUC-KR)로 재디코드.
          if (text.includes("�")) {
            try { text = new TextDecoder("euc-kr").decode(buf); } catch { /* 미지원 시 utf-8 유지 */ }
          }
          if (!text.trim()) continue;
          const vtt = c.srt
            ? srtToVtt(text)
            : (text.trimStart().startsWith("WEBVTT") ? text : `WEBVTT\n\n${text}`);
          const url = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
          if (cancelled) { URL.revokeObjectURL(url); return; }
          if (subtitleUrlRef.current) URL.revokeObjectURL(subtitleUrlRef.current);
          subtitleUrlRef.current = url;
          setSubtitleUrl(url);
          // 표시 여부는 사용자의 마지막 선택을 따른다 — 예전에는 자막을 찾을
          // 때마다 무조건 켜서, CC 를 끄고 다음 영상으로 넘기면 다시 켜졌다.
          return; // 첫 매치 우선(.vtt → .srt)
        } catch { /* 없거나 fetch 실패 → 다음 후보 */ }
      }
      // 매치 없음 — 자막은 effect 시작에서 이미 내려간 상태라 할 일 없음.
    })();
    return () => { cancelled = true; };
  }, [video?.path]);

  // 사용자의 선택을 세션에 기억(리마운트 후에도 유지).
  useEffect(() => { playbackPrefs.volume = volume; }, [volume]);
  useEffect(() => { playbackPrefs.muted = muted; }, [muted]);
  useEffect(() => { playbackPrefs.subtitleOn = subtitleOn; }, [subtitleOn]);

  // 자막 표시/숨김을 textTrack.mode 에 반영(트랙은 subtitleUrl 마다 remount).
  useEffect(() => {
    const v = videoRef.current;
    if (!v || v.textTracks.length === 0) return;
    v.textTracks[0].mode = subtitleOn && subtitleUrl ? "showing" : "hidden";
  }, [subtitleOn, subtitleUrl]);

  // 언마운트 시 자막 Blob URL 정리.
  useEffect(() => () => {
    if (subtitleUrlRef.current) URL.revokeObjectURL(subtitleUrlRef.current);
  }, []);

  // 플레이어 진입 시 루트에 포커스 — 키보드 단축키가 바로 먹도록(단축키는 이
  // 플레이어에 포커스가 있을 때만 동작한다).
  useEffect(() => {
    if (activeRef.current && autoFocus) wrapRef.current?.focus({ preventScroll: true });
  }, []);

  // Reset state on video change
  useEffect(() => {
    setCurrentTime(0);
    setDuration(0);
    setBuffered(0);
    setPlaying(false);
    setShowSpeed(false);
    setMediaError(null);
    setUnplayable(false);
    setOpenError(null);
  }, [video?.path]);

  // Reliable autoplay across WebView2's gesture policy: attempt a normal
  // play() first; if blocked (e.g. when the video is mounted programmatically
  // via drag-drop and the browser thinks the gesture has expired), retry
  // muted. The user can unmute from the controls afterwards.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const tryPlay = () => {
      if (!activeRef.current || !autoPlay || unplayableRef.current) return;
      v.play().catch(() => {
        if (!activeRef.current) return;
        v.muted = true;
        setMuted(true);
        v.play().catch(() => {});
      });
    };
    if (v.readyState >= 2) tryPlay();
    else {
      const onCanPlay = () => { tryPlay(); v.removeEventListener("canplay", onCanPlay); };
      v.addEventListener("canplay", onCanPlay);
      return () => v.removeEventListener("canplay", onCanPlay);
    }
  }, [index, video?.path]);

  // Auto-hide controls
  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (playing) setControlsVisible(false);
    }, 2500);
  }, [playing]);

  useEffect(() => {
    if (!playing) {
      setControlsVisible(true);
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    } else {
      showControls();
    }
  }, [playing, showControls]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    // The notice covers a video that cannot be shown; playing it would only start its sound behind the notice.
    if (!v || unplayableRef.current) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
    setShowCenterPlay(true);
    setCenterAnim(true);
    setTimeout(() => { setShowCenterPlay(false); setCenterAnim(false); }, 400);
  }, []);

  const seekBy = (delta: number, key?: string, repeat = false) => seeker.by(delta, key, repeat);

  useEffect(() => () => {
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    // 언마운트 시 재생 정지 — 패널을 닫거나 파일을 바꿔도 소리/영상이 계속되는 것 방지.
    videoRef.current?.pause();
  }, []);

  const setVol = (v: number) => {
    const el = videoRef.current;
    if (!el) return;
    const next = Math.max(0, Math.min(1, v));
    el.volume = next;
    el.muted = next === 0 ? true : false;
    setVolume(next);
    setMuted(next === 0);
  };

  const toggleMute = () => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = !el.muted;
    setMuted(el.muted);
  };

  const changeSpeed = (s: number) => {
    const el = videoRef.current;
    if (!el) return;
    el.playbackRate = s;
    setSpeed(s);
    setShowSpeed(false);
    speedButtonRef.current?.focus();
  };

  const toggleFullscreen = async () => {
    const el = wrapRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      try { await el.requestFullscreen(); } catch {}
    } else {
      try { await document.exitFullscreen(); } catch {}
    }
  };

  const togglePiP = async () => {
    const el = videoRef.current;
    if (!el) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await el.requestPictureInPicture();
      }
    } catch {}
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (!activeRef.current) return;
      if (target.closest?.(".vl-speed-menu")) return;
      if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
      const pageNavigation = e.key === "PageUp" || e.key === "PageDown";
      if (target.tagName === "INPUT" && !(pageNavigation && (target as HTMLInputElement).type === "range")) return;
      if (target.tagName === "TEXTAREA" || target.tagName === "SELECT") return;
      if (target.isContentEditable) return;
      // 이 플레이어에 포커스가 있을 때만 처리한다 — 호스트 앱(tiles-explorer)은
      // 여러 패널을 동시에 띄우므로, 폴더 목록에서 Space/←/→ 를 누를 때
      // preventDefault 와 함께 재생/탐색이 튀던 문제를 막는다. 루트는 아래에서
      // tabIndex 로 포커스 가능하게 만들고 마운트 시 포커스를 준다(PhotoDisplay
      // 와 동일한 방식).
      const root = wrapRef.current;
      if (!root) return;
      if (!root.contains(target) && !root.contains(document.activeElement)) return;
      switch (e.key) {
        case "PageUp":
        case "PageDown": {
          e.preventDefault();
          const next = index + (e.key === "PageDown" ? 1 : -1);
          if (next >= 0 && next < videos.length) onIndexChange(next);
          break;
        }
        case " ":
        case "k":
          e.preventDefault();
          togglePlay();
          showControls();
          break;
        case "ArrowLeft":
          e.preventDefault();
          seekBy(-seekStep, e.key, e.repeat);
          showControls();
          break;
        case "ArrowRight":
          e.preventDefault();
          seekBy(seekStep, e.key, e.repeat);
          showControls();
          break;
        case "j":
          e.preventDefault();
          seekBy(-10, e.key, e.repeat);
          showControls();
          break;
        case "l":
          e.preventDefault();
          seekBy(10, e.key, e.repeat);
          showControls();
          break;
        case "ArrowUp":
          e.preventDefault();
          setVol(volume + 0.1);
          showControls();
          break;
        case "ArrowDown":
          e.preventDefault();
          setVol(volume - 0.1);
          showControls();
          break;
        case "m":
          toggleMute();
          showControls();
          break;
        case "f":
          toggleFullscreen();
          break;
        case "p":
          togglePiP();
          break;
        case "n":
          if (index < videos.length - 1) onIndexChange(index + 1);
          break;
        case "Escape":
          if (!document.fullscreenElement) onBack();
          break;
      }
    };
    document.addEventListener("keydown", handler);
    const release = (event: KeyboardEvent) => seeker.release(event.key);
    const finish = () => seeker.finish();
    document.addEventListener("keyup", release);
    window.addEventListener?.("blur", finish);
    return () => {
      document.removeEventListener("keydown", handler);
      document.removeEventListener("keyup", release);
      window.removeEventListener?.("blur", finish);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [togglePlay, showControls, volume, index, videos.length, seekStep, onIndexChange, onBack, seeker]);

  // Progress click
  /** 진행바: 클릭뿐 아니라 **드래그 스크럽**도 지원한다. 예전에는 onClick 만
   *  있어서 썸을 잡고 끌어도 아무 일이 없었고, 바 밖에서 손을 떼면 그마저도
   *  무시됐다. pointer capture 로 바 밖으로 나가도 계속 따라오게 한다. */
  const progressRef = useRef<HTMLDivElement>(null);
  const seekToClientX = useCallback((clientX: number, repeat = false) => {
    const el = progressRef.current;
    if (!el || duration <= 0) return;
    const rect = el.getBoundingClientRect();
    const pct = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    seeker.to(pct * duration, 'pointer', repeat);
  }, [duration, seeker]);

  const onProgressPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekToClientX(e.clientX);
  };
  const onProgressPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!(e.buttons & 1) || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    seekToClientX(e.clientX, true);
  };

  const playedPct = duration > 0 ? (currentTime / duration) * 100 : 0;
  const bufferedPct = duration > 0 ? (buffered / duration) * 100 : 0;

  if (!video) return null;

  return (
    <div
      ref={wrapRef}
      className="vl-player-wrap"
      // 키보드 단축키(Space/←/→ 등)를 이 플레이어에 포커스가 있을 때만 받도록
      // 포커스 가능하게 만든다 — 위 keydown 핸들러 주석 참고.
      tabIndex={0}
      style={{ outline: "none" }}
      onMouseMove={showControls}
      onMouseLeave={() => playing && setControlsVisible(false)}
      onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) seeker.finish(); }}
    >
      <button className="vl-back-btn" onClick={onBack}>← 목록</button>

      <div className="vl-player-canvas">
        <video
          ref={videoRef}
          // media:// — Range 를 지원하는 비동기 프로토콜. 기본 asset:// 은 Range
          // 요청마다 UI 스레드에서 동기 파일 I/O 를 해서(tauri protocol/asset.rs)
          // 방향키로 탐색할 때마다 창이 멈췄다.
          src={convertFileSrc(video.path, "media")}
          muted={muted}
          playsInline
          preload="auto"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => setCurrentTime(seeker.target ?? e.currentTarget.currentTime)}
          onSeeked={() => seeker.settled()}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            setDuration(v.duration);
            // 영상 코덱을 못 읽어도 소리 트랙을 읽을 수 있으면 WebView2는 오류 4 없이
            // 소리만 재생한다(소리 있는 HEVC가 검은 화면). 그림 크기가 0이면 멈추고
            // "재생할 수 없는 형식" 안내로 넘긴다.
            if (v.videoWidth === 0) {
              v.pause();
              markUnplayable();
            }
          }}
          onError={(e) => {
            seeker.cancel();
            const err = e.currentTarget.error;
            // Code 4 (SRC_NOT_SUPPORTED): WebView2 has no decoder for the format.
            if (err && err.code === 4) {
              markUnplayable();
              return;
            }
            if (!err) { setMediaError("재생 실패"); return; }
            const msg =
              err.code === 3 ? "디코딩 오류 — 파일이 손상되었거나 지원되지 않는 형식이에요."
              : err.code === 2 ? "네트워크 오류"
              : "재생을 중단했어요";
            setMediaError(msg);
          }}
          onProgress={(e) => {
            const v = e.currentTarget;
            if (v.buffered.length > 0) setBuffered(v.buffered.end(v.buffered.length - 1));
          }}
          onEnded={() => {
            seeker.cancel();
            if (index < videos.length - 1) onIndexChange(index + 1);
          }}
          onClick={togglePlay}
          onDoubleClick={toggleFullscreen}
        >
          {subtitleUrl && (
            <track
              kind="subtitles"
              src={subtitleUrl}
              srcLang="ko"
              label="자막"
              default
            />
          )}
        </video>

        {/* Center play overlay (animation feedback) */}
        <div className={`vl-center-play${showCenterPlay ? " vl-show" : ""}${centerAnim ? " vl-hidden-anim" : ""}`}>
          <div className="vl-center-play-btn">{playing ? "▶" : "⏸"}</div>
        </div>

        {unplayable && (
          <div className="vl-media-error" role="alert">
            <div className="vl-media-error-icon">⚠</div>
            <div className="vl-media-error-msg">재생할 수 없는 형식입니다.</div>
            <div className="vl-media-error-detail">이 앱에서는 재생할 수 없는 영상입니다. Windows 기본 앱으로 열 수 있습니다.</div>
            <button className="vl-open-btn vl-media-error-action" onClick={openWithDefaultApp}>기본 앱으로 열기</button>
            {openError && <div className="vl-media-error-detail">{openError}</div>}
            <div className="vl-media-error-path">{video.path}</div>
          </div>
        )}
        {mediaError && (
          <div className="vl-media-error">
            <div className="vl-media-error-icon">⚠</div>
            <div className="vl-media-error-msg">{mediaError}</div>
            <div className="vl-media-error-path">{video.path}</div>
          </div>
        )}
      </div>

      {/* Controls */}
      <div className={`vl-controls${controlsVisible ? "" : " vl-hidden"}`}>
        {/* Progress bar */}
        <div
          className="vl-progress"
          ref={progressRef}
          onPointerDown={onProgressPointerDown}
          onPointerMove={onProgressPointerMove}
          onPointerUp={(event) => {
            if (event.button !== 0 || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            seekToClientX(event.clientX, true); seeker.release('pointer');
          }}
          onPointerCancel={() => seeker.release('pointer')}
          onLostPointerCapture={() => seeker.release('pointer')}
        >
          <div className="vl-progress-buffered" style={{ width: `${bufferedPct}%` }} />
          <div className="vl-progress-played" style={{ width: `${playedPct}%` }} />
          <div className="vl-progress-thumb" style={{ left: `${playedPct}%` }} />
        </div>

        <div className="vl-controls-row">
          <button className="vl-ctrl-btn" onClick={togglePlay} title="재생/일시정지 (Space)">
            <PlayerIcon name={playing ? "pause" : "play"} />
          </button>
          <button className="vl-ctrl-btn" onClick={() => seekBy(-seekStep)} title={`${seekStep}초 뒤로 (←)`}><PlayerIcon name="back" /></button>
          <button className="vl-ctrl-btn" onClick={() => seekBy(seekStep)} title={`${seekStep}초 앞으로 (→)`}><PlayerIcon name="forward" /></button>
          <select className="vl-seek-step" aria-label="영상 이동 간격" title="좌우 방향키·이동 버튼 간격 (J/L: 10초)" value={seekStep}
            onChange={(event) => setSeekStep(Number(event.target.value))}>
            {SEEK_STEPS.map(step => <option key={step} value={step}>{step}초 이동</option>)}
          </select>
          <button
            className="vl-ctrl-btn"
            onClick={() => onIndexChange(Math.min(videos.length - 1, index + 1))}
            disabled={index >= videos.length - 1}
            title="다음 파일 (N / Page Down)"
          ><PlayerIcon name="next" /></button>

          {/* Volume */}
          <div className="vl-vol-wrap">
            <button className="vl-ctrl-btn" onClick={toggleMute} title="음소거 (M)">
              <PlayerIcon name={muted || volume === 0 ? "mute" : "volume"} />
            </button>
            <div
              className="vl-vol-slider"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setVol((e.clientX - rect.left) / rect.width);
              }}
            >
              <div className="vl-vol-fill" style={{ width: `${(muted ? 0 : volume) * 100}%` }} />
            </div>
          </div>

          <span className="vl-ctrl-time">{fmt(currentTime)} / {fmt(duration)}</span>

          <div className="vl-ctrl-spacer" />

          {/* Speed */}
          <div style={{ position: "relative" }}>
            <button className="vl-ctrl-btn" ref={speedButtonRef} aria-haspopup="menu" aria-expanded={showSpeed} onClick={() => setShowSpeed((v) => !v)} title="배속">
              {speed}x
            </button>
            {showSpeed && (
              <div
                className="vl-speed-menu viewer-popover" popover="auto" role="menu" aria-label="재생 배속"
                ref={speedMenuRef}
                onToggle={(event) => { if ((event.nativeEvent as ToggleEvent).newState === "closed") setShowSpeed(false); }}
                onKeyDown={(event) => {
                  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
                  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  const next = event.key === "ArrowDown" ? (current + 1) % buttons.length : event.key === "ArrowUp" ? (current - 1 + buttons.length) % buttons.length : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : -1;
                  if (next >= 0) { event.preventDefault(); event.stopPropagation(); buttons[next]?.focus(); }
                }}
              >
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    role="menuitemradio" aria-checked={speed === s}
                    className={`vl-speed-item${speed === s ? " vl-active" : ""}`}
                    onClick={() => changeSpeed(s)}
                  >
                    {s}x
                  </button>
                ))}
              </div>
            )}
          </div>

          {subtitleUrl && (
            <button
              className={`vl-ctrl-btn${subtitleOn ? " vl-active" : ""}`}
              onClick={() => setSubtitleOn((v) => !v)}
              title="자막 켜기/끄기"
            >CC</button>
          )}
          <button className="vl-ctrl-btn" onClick={togglePiP} title="작은 창으로 보기 (P)"><PlayerIcon name="pip" /></button>
          <button className="vl-ctrl-btn" onClick={toggleFullscreen} title="전체 화면 (F)"><PlayerIcon name="fullscreen" /></button>
        </div>
      </div>
    </div>
  );
}

function PlayerIcon({ name }: { name: "pause" | "play" | "back" | "forward" | "next" | "mute" | "volume" | "pip" | "fullscreen" }) {
  const paths = {
    pause: "M8 5v14M16 5v14",
    play: "m7 4 13 8-13 8Z",
    back: "m12 5-9 7 9 7Zm9 0-9 7 9 7Z",
    forward: "m3 5 9 7-9 7Zm9 0 9 7-9 7Z",
    next: "m4 5 12 7-12 7Zm15 0v14",
    mute: "M4 9h4l5-4v14l-5-4H4Zm13 0 5 6m0-6-5 6",
    volume: "M4 9h4l5-4v14l-5-4H4Zm13-1q4 4 0 8m3-11q6 7 0 14",
    pip: "M3 4h18v16H3Zm10 9h6v5h-6Z",
    fullscreen: "M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6",
  };
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
