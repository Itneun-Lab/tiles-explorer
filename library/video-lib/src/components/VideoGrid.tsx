import { thumbnailRevision, subscribeThumbnails } from '../../../file-domain/thumbnailRefresh';
import { useRef, useState, useEffect, useMemo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { VideoEntry } from "../types";

interface Props {
  videos: VideoEntry[];
  selectedIndex: number;
  onSelect: (i: number) => void;
  onOpen: (i: number) => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const CARD_MIN_WIDTH = 220;
const CARD_GAP = 12;
const CARD_HEIGHT = 200;

export default function VideoGrid({ videos, selectedIndex, onSelect, onOpen }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(4);

  useEffect(() => {
    const compute = () => {
      const w = scrollRef.current?.clientWidth ?? window.innerWidth;
      const cols = Math.max(1, Math.floor((w - 24) / (CARD_MIN_WIDTH + CARD_GAP)));
      setColumns(cols);
    };
    compute();
    const ro = new ResizeObserver(compute);
    if (scrollRef.current) ro.observe(scrollRef.current);
    return () => ro.disconnect();
  }, []);

  const rows = useMemo(() => {
    const out: VideoEntry[][] = [];
    for (let i = 0; i < videos.length; i += columns) {
      out.push(videos.slice(i, i + columns));
    }
    return out;
  }, [videos, columns]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CARD_HEIGHT + CARD_GAP,
    overscan: 2,
  });

  if (videos.length === 0) {
    return (
      <div className="vl-empty">
        <div className="vl-empty-icon">🎬</div>
        <div className="vl-empty-text">이 폴더에 영상이 없습니다</div>
      </div>
    );
  }

  return (
    <div ref={scrollRef} className="vl-grid-wrap">
      <div style={{ height: rowVirtualizer.getTotalSize(), position: "relative" }}>
        {rowVirtualizer.getVirtualItems().map((vRow) => {
          const row = rows[vRow.index];
          const rowStart = vRow.index * columns;
          return (
            <div
              key={vRow.key}
              style={{
                position: "absolute",
                top: vRow.start,
                left: 0,
                right: 0,
                display: "grid",
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                gap: CARD_GAP,
                padding: "0 4px",
              }}
            >
              {row.map((v, colIdx) => (
                <VideoCard
                  key={v.path}
                  video={v}
                  selected={rowStart + colIdx === selectedIndex}
                  onSelect={() => onSelect(rowStart + colIdx)}
                  onOpen={() => onOpen(rowStart + colIdx)}
                />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function VideoCard({
  video,
  selected,
  onSelect,
  onOpen,
}: {
  video: VideoEntry;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(thumbnailRevision);
  useEffect(() => subscribeThumbnails(setRevision), []);
  useEffect(() => setFailed(false), [video.path, video.modifiedMs, video.size, revision]);

  useEffect(() => {
    if (!cardRef.current) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
            io.disconnect();
            return;
          }
        }
      },
      { rootMargin: "200px" }
    );
    io.observe(cardRef.current);
    return () => io.disconnect();
  }, []);

  return (
    <div
      ref={cardRef}
      className={`vl-card${selected ? " vl-selected" : ""}`}
      onClick={onSelect}
      onDoubleClick={onOpen}
    >
      <div className="vl-card-thumb">
        {visible && !failed ? (
          <img src={`${convertFileSrc(video.path, "thumb")}?w=512&v=${video.modifiedMs}-${video.size}&r=${revision}`}
            alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
        ) : (
          <span className="vl-card-thumb-placeholder">🎬</span>
        )}
        <span className="vl-card-ext">{video.ext}</span>
        <div className="vl-card-play">▶</div>
      </div>
      <div className="vl-card-meta">
        <span className="vl-card-name" title={video.name}>{video.name}</span>
        <span className="vl-card-info">{formatSize(video.size)}</span>
      </div>
    </div>
  );
}
