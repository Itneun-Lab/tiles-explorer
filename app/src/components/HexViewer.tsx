import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "@tauri-apps/api/core";
import type { Theme } from "../state/theme";

interface Props {
  filePath: string;
  theme: Theme;
}

/** Cap at 2 MB. */
const MAX_BYTES = 2 * 1024 * 1024;
/** 16 bytes per row — canonical hex dump width. */
const BYTES_PER_ROW = 16;
/** Fixed row height in px — must match the CSS line height. */
const ROW_HEIGHT = 20;

/** Format a byte count as a human-readable string (B / KB / MB). */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Convert a byte value to a printable ASCII character, or `·` for control /
 *  non-ASCII bytes. */
function toPrintable(byte: number): string {
  return byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : "·";
}

/** Build the text for a single row of the hex dump.
 *  Returns `{ offset, hex, ascii }` as separate strings so each can be styled
 *  independently with CSS without splitting strings in the render loop. */
function buildRow(
  data: Uint8Array,
  rowIndex: number,
): { offset: string; hex: string; ascii: string } {
  const start = rowIndex * BYTES_PER_ROW;
  const end = Math.min(start + BYTES_PER_ROW, data.length);

  const offset = start.toString(16).padStart(8, "0");

  const hexParts: string[] = [];
  for (let i = start; i < start + BYTES_PER_ROW; i++) {
    if (i < end) {
      hexParts.push(data[i].toString(16).padStart(2, "0"));
    } else {
      hexParts.push("  ");
    }
    // Extra space after byte 8 (visual mid-group separator, classic hex dump).
    if (i - start === 7) hexParts.push(" ");
  }
  const hex = hexParts.join(" ");

  let ascii = "";
  for (let i = start; i < end; i++) {
    ascii += toPrintable(data[i]);
  }

  return { offset, hex, ascii };
}

type LoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: Uint8Array; totalSize: number; truncated: boolean };

export default function HexViewer({ filePath, theme: _theme }: Props) {
  const [loadState, setLoadState] = useState<LoadState>({ status: "idle" });
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!filePath) return;

    const controller = new AbortController();
    setLoadState({ status: "loading" });

    (async () => {
      try {
        const url = convertFileSrc(filePath);

        // Request the first MAX_BYTES via Range header. Some servers (Tauri's
        // asset protocol) respond with 206 Partial Content; others may respond
        // with 200 and a full body — handle both.
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Range: `bytes=0-${MAX_BYTES - 1}` },
        });

        if (!response.ok && response.status !== 206) {
          throw new Error(`HTTP ${response.status} ${response.statusText}`);
        }

        const buffer = await response.arrayBuffer();
        const raw = new Uint8Array(buffer);

        // Derive total file size.
        let totalSize: number;
        const contentRange = response.headers.get("Content-Range");
        if (contentRange) {
          // Content-Range: bytes 0-2097151/7654321
          const m = contentRange.match(/\/(\d+)$/);
          totalSize = m ? parseInt(m[1], 10) : raw.length;
        } else {
          // Full 200 response — Content-Length may be present.
          const cl = response.headers.get("Content-Length");
          totalSize = cl ? parseInt(cl, 10) : raw.length;
        }

        // Slice to cap in case the server ignored the Range header and sent
        // the full file (> 2 MB).
        const data = raw.length > MAX_BYTES ? raw.slice(0, MAX_BYTES) : raw;
        const truncated = totalSize > MAX_BYTES;

        if (!controller.signal.aborted) {
          setLoadState({ status: "ready", data, totalSize, truncated });
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        setLoadState({ status: "error", message: msg });
      }
    })();

    return () => {
      controller.abort();
    };
  }, [filePath]);

  // Total number of rows for the virtualizer — computed from loaded data.
  const rowCount =
    loadState.status === "ready"
      ? Math.ceil(loadState.data.length / BYTES_PER_ROW)
      : 0;

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  // ---- Render states ----

  if (loadState.status === "loading" || loadState.status === "idle") {
    return (
      <div className="hex-viewer">
        <div className="hex-status-strip" />
        <div className="hex-loading">로딩 중…</div>
      </div>
    );
  }

  if (loadState.status === "error") {
    return (
      <div className="hex-viewer">
        <div className="hex-status-strip" />
        <div className="hex-error">{loadState.message}</div>
      </div>
    );
  }

  const { data, totalSize, truncated } = loadState;

  return (
    <div className="hex-viewer">
      {/* ---- Header / status strip ---- */}
      <div className="hex-status-strip">
        <span className="hex-size">{formatSize(totalSize)}</span>
        {truncated && (
          <span className="hex-truncated-notice">
            처음 2 MB만 표시
          </span>
        )}
        <div className="hex-strip-spacer" />
        <button
          className="view-unknown-btn hex-open-btn"
          onClick={() =>
            invoke("open_item", { path: filePath }).catch(console.error)
          }
        >
          시스템 기본 앱으로 열기
        </button>
      </div>

      {/* ---- Column header ---- */}
      <div className="hex-col-header" aria-hidden>
        <span className="hex-col-offset">Offset</span>
        <span className="hex-col-hex">
          {"00 01 02 03 04 05 06 07  08 09 0A 0B 0C 0D 0E 0F"}
        </span>
        <span className="hex-col-ascii">{"0123456789ABCDEF"}</span>
      </div>

      {/* ---- Virtualised rows ---- */}
      <div
        ref={scrollRef}
        className="hex-scroll"
      >
        <div
          style={{
            height: virtualizer.getTotalSize(),
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((vrow) => {
            const { offset, hex, ascii } = buildRow(data, vrow.index);
            const isAlt = vrow.index % 2 === 1;
            return (
              <div
                key={vrow.key}
                className={`hex-row${isAlt ? " hex-row-alt" : ""}`}
                style={{
                  position: "absolute",
                  top: vrow.start,
                  height: ROW_HEIGHT,
                  width: "100%",
                }}
              >
                <span className="hex-offset">{offset}</span>
                <span className="hex-sep">{"  "}</span>
                <span className="hex-hex">{hex}</span>
                <span className="hex-sep">{"  |"}</span>
                <span className="hex-ascii">{ascii}</span>
                <span className="hex-sep">{"|"}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
