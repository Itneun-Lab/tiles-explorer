import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface AudioViewerProps {
  /** Absolute path to an audio file (`.mp3`, `.wav`, `.flac`, `.ogg`,
   *  `.m4a`, `.aac`, `.opus`, `.weba`). */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  viewerMode?: boolean;
  active?: boolean;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtSeconds(s: number): string {
  if (!Number.isFinite(s) || s < 0) return "—";
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${r.toString().padStart(2, "0")}`;
}

export default function AudioViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
  active = true,
}: AudioViewerProps) {
  const theme: Theme = themeProp ?? "dark";
  const audioRef = useRef<HTMLAudioElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [duration, setDuration] = useState<number>(NaN);
  const [size, setSize] = useState<number | null>(null);
  const [mime, setMime] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => { if (!active) audioRef.current?.pause(); }, [active]);

  // 언마운트 시 재생 정지 — 패널을 닫거나 다른 파일로 전환해도 소리가 계속 나는 것 방지.
  useEffect(() => () => { audioRef.current?.pause(); }, []);

  // Probe file size + mime via HEAD on the asset URL — cheap and avoids
  // pulling the whole file just to show metadata.
  useEffect(() => {
    if (!initialFile) return;
    let cancelled = false;
    setError(null);
    setDuration(NaN);
    setSize(null);
    setMime(null);
    (async () => {
      try {
        const url = convertFileSrc(initialFile);
        const res = await fetch(url, { method: "HEAD" });
        if (cancelled) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const len = res.headers.get("content-length");
        if (len) setSize(parseInt(len, 10));
        setMime(res.headers.get("content-type"));
      } catch (err) {
        if (!cancelled) {
          // HEAD failing isn't fatal — the audio element can still try to
          // play the file. We just lose the metadata sidebar.
          console.warn("audio HEAD probe failed:", err);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [initialFile]);

  const filename = initialFile?.split(/[\\/]/).pop();
  const ext = filename?.toLowerCase().split(".").pop() ?? "";
  const url = initialFile ? convertFileSrc(initialFile) : undefined;

  return (
    <div className={`au-root${viewerMode ? " au-viewer-mode" : ""}`} data-theme={theme}>
      {showTitleBar && (
        <div className="au-titlebar">AUDIO {filename && `· ${filename}`}</div>
      )}
      <div className="au-body">
        <div className={`au-disc${playing ? " au-spinning" : ""}`}>♪</div>
        {filename && <div className="au-filename">{filename}</div>}
        {url && (
          <div className="au-controls">
            <audio
              ref={audioRef}
              src={url}
              controls
              preload="metadata"
              onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onError={() => setError("재생할 수 없는 형식이거나 파일이 손상되었습니다.")}
            />
          </div>
        )}
        <dl className="au-meta">
          <dt>형식</dt>
          <dd>{ext.toUpperCase() || "—"}{mime && ` · ${mime}`}</dd>
          <dt>크기</dt>
          <dd>{size !== null ? fmtBytes(size) : "—"}</dd>
          <dt>길이</dt>
          <dd>{fmtSeconds(duration)}</dd>
        </dl>
        {error && <div className="au-error">{error}</div>}
      </div>
    </div>
  );
}
