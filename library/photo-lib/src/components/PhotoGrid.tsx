import { useRef, useCallback, useEffect, useMemo, useState } from "react";
import { useVirtualizer, observeElementRect } from "@tanstack/react-virtual";

import type { ImageEntry } from "../types";
import CachedThumbnail from "./CachedThumbnail";

// A hidden tab (display:none) reports a 0x0 scroll element. Ignoring that keeps the
// rendered rows, so showing the tab again doesn't paint an empty list for a frame.
const observeShownRect: typeof observeElementRect = (instance, cb) =>
  observeElementRect(instance, rect => { if (rect.width > 0 || rect.height > 0) cb(rect); });


interface Props {
  images: ImageEntry[];
  selectedIndex: number;
  thumbSize: number;
  onSelect: (index: number) => void;
  onOpen: (index: number) => void;
  /** Host may render non-image media cards without duplicating grid navigation. */
  renderThumbnail?: (entry: ImageEntry) => React.ReactNode | undefined;
}

export default function PhotoGrid({
  images,
  selectedIndex,
  thumbSize,
  onSelect,
  onOpen,
  renderThumbnail,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<number | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const update = () => setContainerWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [images.length]);

  const colCount = useMemo(() => {
    return Math.max(1, Math.floor((containerWidth - 12) / (thumbSize + 8)));
  }, [containerWidth, thumbSize]);

  const rows = useMemo(() => {
    const result: ImageEntry[][] = [];
    for (let i = 0; i < images.length; i += colCount) {
      result.push(images.slice(i, i + colCount));
    }
    return result;
  }, [images, colCount]);

  const rowVirtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => thumbSize + 8 + 24,
    overscan: 3,
  });

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (target === null || target !== selectedIndex) return;
    rowVirtualizer.scrollToIndex(Math.floor(target / colCount), { align: "auto" });
    let frame = 0;
    let attempts = 0;
    const focus = () => {
      const cell = [...(scrollRef.current?.querySelectorAll<HTMLElement>(".pv-thumb-cell") ?? [])]
        .find((item) => item.dataset.index === String(target));
      if (cell) {
        cell.focus({ preventScroll: true });
        pendingFocusRef.current = null;
      } else if (++attempts < 8) {
        frame = requestAnimationFrame(focus);
      }
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [selectedIndex, colCount, rowVirtualizer]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent, index: number) => {
      if (e.key === "Enter") { e.preventDefault(); onOpen(index); return; }
      const next = e.key === "ArrowRight" ? Math.min(images.length - 1, index + 1)
        : e.key === "ArrowLeft" ? Math.max(0, index - 1)
        : e.key === "ArrowDown" ? Math.min(images.length - 1, index + colCount)
        : e.key === "ArrowUp" ? Math.max(0, index - colCount)
        : null;
      if (next === null) return;
      e.preventDefault();
      pendingFocusRef.current = next;
      onSelect(next);
    },
    [images.length, colCount, onSelect, onOpen]
  );

  if (images.length === 0) {
    return (
      <div className="pv-empty">
        <div className="pv-empty-icon">🖼</div>
        <div className="pv-empty-text">이미지가 없습니다</div>
      </div>
    );
  }

  return (
    <div ref={scrollRef} className="pv-grid-wrap">
      <div style={{ height: rowVirtualizer.getTotalSize(), position: "relative" }}>
        {rowVirtualizer.getVirtualItems().map((vRow) => {
          const row = rows[vRow.index];
          const rowStart = vRow.index * colCount;
          return (
            <div
              key={vRow.key}
              className="pv-grid-row"
              style={{
                position: "absolute",
                top: vRow.start,
                left: 0,
                width: "100%",
              }}
            >
              {row.map((img, colIdx) => {
                const index = rowStart + colIdx;
                const isSelected = index === selectedIndex;

                return (
                  <div
                    key={img.path}
                    className={`pv-thumb-cell${isSelected ? " pv-selected" : ""}`}
                    data-index={index}
                    style={{ width: thumbSize }}
                    tabIndex={0}
                    onClick={() => onSelect(index)}
                    onDoubleClick={() => onOpen(index)}
                    onKeyDown={(e) => handleKeyDown(e, index)}
                  >
                    <div
                      className="pv-thumb-img-wrap"
                      style={{ width: thumbSize - 16, height: thumbSize - 16 }}
                    >
                      {renderThumbnail?.(img) ?? <CachedThumbnail image={img} />}
                      {img.isGif && <span className="pv-gif-badge">GIF</span>}
                    </div>
                    <div className="pv-thumb-name" style={{ width: thumbSize - 16 }}>
                      {img.name}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
