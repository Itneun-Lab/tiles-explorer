import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useMarkdown, type TocItem } from "../hooks/useMarkdown";
import "highlight.js/styles/github-dark.css";

interface Props {
  content: string;
  onTocChange: (toc: TocItem[]) => void;
  viewerControls?: boolean;
}

const DEBOUNCE_MS = 120;
/** Reading view wraps long lines by default (code/text files otherwise need horizontal scrolling);
 *  turning it off is remembered for files opened afterwards. */
const WRAP_KEY = "mk.readingWrap";
function loadWrap(): boolean {
  try { return localStorage.getItem(WRAP_KEY) !== "0"; } catch { return true; }
}

export default function Preview({ content, onTocChange, viewerControls = false }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [wrap, setWrap] = useState(loadWrap);
  const toggleWrap = () => {
    const next = !wrap;
    setWrap(next);
    try { localStorage.setItem(WRAP_KEY, next ? "1" : "0"); } catch {}
  };
  const scaleRef = useRef(1);
  const changeScale = useCallback((next: number) => {
    const value = Math.max(.5, Math.min(3, Math.round(next * 10) / 10));
    scaleRef.current = value; setScale(value);
  }, []);
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!viewerControls || !scroll) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey || !Number.isFinite(event.deltaY) || event.deltaY === 0) return;
      event.preventDefault(); event.stopPropagation();
      changeScale(scaleRef.current + (event.deltaY < 0 ? .1 : -.1));
    };
    scroll.addEventListener('wheel', wheel, {passive:false});
    return () => scroll.removeEventListener('wheel', wheel);
  }, [viewerControls, changeScale]);
  // Debounce content so typing doesn't trigger marked.parse on every keystroke
  const [debounced, setDebounced] = useState(content);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(content), DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [content]);

  const { html, toc, pending } = useMarkdown(debounced);
  const prevTocRef = useRef<TocItem[]>([]);

  useEffect(() => {
    const prev = prevTocRef.current;
    const changed =
      prev.length !== toc.length ||
      toc.some((t, i) => t.id !== prev[i]?.id || t.text !== prev[i]?.text);
    if (changed) {
      prevTocRef.current = toc;
      onTocChange(toc);
    }
  }, [toc, onTocChange]);

  return (
    <div className={`mk-preview${viewerControls ? ' mk-reading-view' : ''}${wrap ? ' mk-reading-wrap' : ''}`}>
      {viewerControls && <div className="mk-reading-controls" role="group" aria-label="텍스트 보기">
        <button aria-label="자동 줄바꿈" aria-pressed={wrap} title="자동 줄바꿈" onClick={toggleWrap}>자동 줄바꿈</button>
        <span className="mk-reading-spacer" />
        <button aria-label="텍스트 축소" title="텍스트 축소 (Ctrl+휠 아래)" disabled={scale <= .5} onClick={() => changeScale(scaleRef.current - .1)}>−</button>
        <button className="mk-reading-reset" aria-label="텍스트 배율 초기화" title="100%로 초기화" onClick={() => changeScale(1)}>{Math.round(scale * 100)}%</button>
        <button aria-label="텍스트 확대" title="텍스트 확대 (Ctrl+휠 위)" disabled={scale >= 3} onClick={() => changeScale(scaleRef.current + .1)}>+</button>
      </div>}
    <div className="mk-preview-scroll" ref={scrollRef} tabIndex={viewerControls ? 0 : undefined} style={{'--mk-reading-scale': scale} as CSSProperties}>
      {pending && !html && <div className="mk-preview-pending" role="status">문서를 변환하는 중…</div>}
      <div
        className="mk-preview-body"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
    </div>
  );
}
