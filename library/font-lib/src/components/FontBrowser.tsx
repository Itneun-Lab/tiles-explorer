import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { invoke } from "@tauri-apps/api/core";
import TitleBar from "./TitleBar";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface FontBrowserProps {
  theme?: Theme;
  onThemeChange?: (t: Theme) => void;
  showTitleBar?: boolean;
}

const PRESETS = [
  "The quick brown fox jumps over the lazy dog",
  "다람쥐 헌 쳇바퀴에 타고파 동방의 빛이 빛난다 0123456789",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n0123456789",
  "한글 漢字 English 0123456789 !@#$%^&*()",
];

const THEME_KEY = "ft-theme";

function readTheme(): Theme {
  try { return (localStorage.getItem(THEME_KEY) as Theme) ?? "dark"; } catch { return "dark"; }
}

export default function FontBrowser({
  theme: themeProp,
  onThemeChange,
  showTitleBar = true,
}: FontBrowserProps) {
  const [theme, setTheme] = useState<Theme>(themeProp ?? readTheme);
  const [fonts, setFonts] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [sampleText, setSampleText] = useState(PRESETS[1]);
  const [fontSize, setFontSize] = useState(24);
  const [loading, setLoading] = useState(true);

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    invoke<string[]>("list_fonts")
      .then((fs) => { setFonts(fs); setLoading(false); })
      .catch((e) => { console.error(e); setLoading(false); });
  }, []);

  const handleThemeChange = useCallback((t: Theme) => {
    setTheme(t);
    try { localStorage.setItem(THEME_KEY, t); } catch {}
    onThemeChange?.(t);
  }, [onThemeChange]);

  const filtered = useMemo(() => {
    if (!search.trim()) return fonts;
    const q = search.toLowerCase();
    return fonts.filter((f) => f.toLowerCase().includes(q));
  }, [fonts, search]);

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => Math.max(120, fontSize * 2 + 60),
    overscan: 5,
  });

  return (
    <div className="app-container" data-theme={theme}>
      {showTitleBar && <TitleBar />}

      <div className="ft-toolbar">
        <input
          className="ft-input ft-search"
          placeholder="🔍 폰트 검색…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <span className="ft-label">크기</span>
        <input
          className="ft-input ft-size-input"
          type="number"
          value={fontSize}
          min={8}
          max={120}
          onChange={(e) => setFontSize(Math.max(8, Math.min(120, Number(e.target.value) || 24)))}
        />

        <span className="ft-label">샘플</span>
        <select
          className="ft-input"
          value={sampleText}
          onChange={(e) => setSampleText(e.target.value)}
        >
          {PRESETS.map((p, i) => (
            <option key={i} value={p}>
              {p.slice(0, 30)}{p.length > 30 ? "…" : ""}
            </option>
          ))}
          <option value="">(직접 입력)</option>
        </select>

        {sampleText === "" || !PRESETS.includes(sampleText) ? (
          <input
            className="ft-input"
            style={{ flex: 1, minWidth: 200 }}
            placeholder="직접 텍스트 입력"
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
          />
        ) : null}

        <button
          className="ft-tb-btn"
          onClick={() => handleThemeChange(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? "☀ Light" : "🌙 Dark"}
        </button>
      </div>

      {loading ? (
        <div className="ft-loading">폰트 목록 불러오는 중…</div>
      ) : (
        <div ref={scrollRef} className="ft-list">
          <div style={{ height: rowVirtualizer.getTotalSize(), position: "relative" }}>
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const fontName = filtered[vRow.index];
              return (
                <div
                  key={fontName}
                  style={{
                    position: "absolute",
                    top: vRow.start,
                    left: 0,
                    right: 0,
                    padding: "0 4px",
                  }}
                >
                  <div className="ft-card">
                    <div className="ft-card-header">
                      <span className="ft-card-name">{fontName}</span>
                    </div>
                    <div
                      className="ft-card-preview"
                      style={{
                        fontFamily: `"${fontName}", sans-serif`,
                        fontSize: `${fontSize}px`,
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      {sampleText || "샘플 텍스트를 입력하세요"}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="ft-status">
        <span>{filtered.length}개 / 전체 {fonts.length}개</span>
        <span>·</span>
        <span>{fontSize}px</span>
      </div>
    </div>
  );
}
