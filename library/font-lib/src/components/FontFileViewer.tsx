import { useEffect, useMemo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { fetchFileBytes } from "../../../file-domain/fileBytes";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface FontFileViewerProps {
  /** Absolute path to a font file (`.ttf`, `.otf`, `.woff`, `.woff2`). */
  initialFile?: string;
  theme?: Theme;
  showTitleBar?: boolean;
  viewerMode?: boolean;
}

const PRESETS = [
  "다람쥐 헌 쳇바퀴에 타고파 동방의 빛이 빛난다",
  "The quick brown fox jumps over the lazy dog",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n0123456789",
  "한글 漢字 English 0123456789 !@#$%^&*()",
];

const SIZE_STEPS = [12, 16, 20, 24, 32, 48, 64, 96];

/** Generate a stable in-document font-family name from a file path so
 *  multiple FontFileViewer instances don't clash. */
function familyFromPath(path: string): string {
  let h = 5381;
  for (let i = 0; i < path.length; i++) h = ((h << 5) + h) ^ path.charCodeAt(i);
  return `tx-font-${Math.abs(h).toString(36)}`;
}

export default function FontFileViewer({
  initialFile,
  theme: themeProp,
  showTitleBar = true,
  viewerMode = false,
}: FontFileViewerProps) {
  const theme: Theme = themeProp ?? "dark";
  const [text, setText] = useState(PRESETS[0]);
  const [size, setSize] = useState(48);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fontFamily = useMemo(() => initialFile ? familyFromPath(initialFile) : null, [initialFile]);

  // Load the font file via FontFace API. Cleanly removes the registration
  // on unmount or file change so duplicate registrations don't accumulate.
  useEffect(() => {
    if (!initialFile || !fontFamily) return;
    let cancelled = false;
    let face: FontFace | null = null;
    setLoaded(false);
    setError(null);
    (async () => {
      try {
        // The bytes, read in ranges: a font URL is fetched as one response, which a large CJK font
        // made the window wait for.
        const bytes = await fetchFileBytes(convertFileSrc(initialFile));
        if (cancelled) return;
        face = new FontFace(fontFamily, bytes);
        await face.load();
        if (cancelled) return;
        (document.fonts as FontFaceSet).add(face);
        setLoaded(true);
      } catch (err) {
        if (!cancelled) {
          setError(`폰트 로드 실패: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    })();
    return () => {
      cancelled = true;
      if (face) {
        try { (document.fonts as FontFaceSet).delete(face); } catch { /* ignore */ }
      }
    };
  }, [initialFile, fontFamily]);

  const filename = initialFile?.split(/[\\/]/).pop();

  return (
    <div className={`ff-root${viewerMode ? " ff-viewer-mode" : ""}`} data-theme={theme}>
      {showTitleBar && (
        <div className="ff-titlebar">FONT {filename && `· ${filename}`}</div>
      )}
      <div className="ff-toolbar">
        <label className="ff-tb-label">샘플 문구</label>
        <select value={PRESETS.indexOf(text) >= 0 ? String(PRESETS.indexOf(text)) : ""}
          onChange={(e) => {
            const idx = parseInt(e.target.value, 10);
            if (Number.isFinite(idx) && PRESETS[idx]) setText(PRESETS[idx]);
          }}>
          {PRESETS.map((p, i) => (
            <option key={i} value={i}>{p.slice(0, 28)}{p.length > 28 ? "…" : ""}</option>
          ))}
        </select>
        <div className="ff-sep" />
        <label className="ff-tb-label">크기</label>
        {SIZE_STEPS.map((s) => (
          <button
            key={s}
            className={`ff-size-btn${s === size ? " ff-active" : ""}`}
            onClick={() => setSize(s)}
          >{s}</button>
        ))}
      </div>
      <div className="ff-body">
        {error && <div className="ff-error">{error}</div>}
        {!loaded && !error && <div className="ff-loading">폰트 로드 중…</div>}
        <textarea
          className="ff-sample"
          value={text}
          onChange={(e) => setText(e.target.value)}
          style={{
            fontFamily: loaded && fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif",
            fontSize: `${size}px`,
            lineHeight: 1.4,
          }}
          spellCheck={false}
        />
      </div>
    </div>
  );
}
