/**
 * HeicImage
 *
 * Drop-in replacement for <img> when the source is a HEIC/HEIF file.
 * Decodes the file to a JPEG object URL via `decodeHeicUrl` (heic2any / WASM),
 * shows a spinner while decoding, an error indicator on failure, and renders a
 * normal <img> on success.
 *
 * The object URL is NOT revoked on unmount — it is cached globally so that
 * scrolling back to the same image is instant.  Call
 * `revokeAllHeicObjectUrls()` when the whole viewer unmounts.
 */

import { useState, useEffect } from "react";
import { decodeHeicUrl } from "../lib/decodeHeic";

interface HeicImageProps {
  /** The `convertFileSrc(...)` URL for the HEIC file. */
  srcUrl: string;
  alt: string;
  className?: string;
  style?: React.CSSProperties;
  draggable?: boolean;
  /** Forwarded ref for the underlying <img> element. */
  imgRef?: React.RefObject<HTMLImageElement | null>;
  /** Called after the image element loads (natural size available). */
  onLoad?: React.ReactEventHandler<HTMLImageElement>;
}

type DecodeState =
  | { status: "pending" }
  | { status: "ok"; objectUrl: string }
  | { status: "error"; message: string };

export default function HeicImage({
  srcUrl,
  alt,
  className,
  style,
  draggable,
  imgRef,
  onLoad,
}: HeicImageProps) {
  const [state, setState] = useState<DecodeState>({ status: "pending" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "pending" });

    decodeHeicUrl(srcUrl)
      .then((objectUrl) => {
        if (!cancelled) setState({ status: "ok", objectUrl });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const message =
            err instanceof Error ? err.message : String(err);
          setState({ status: "error", message });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [srcUrl]);

  if (state.status === "pending") {
    return (
      <div className="pv-heic-placeholder pv-heic-loading" aria-label="HEIC 디코딩 중…">
        <span className="pv-heic-spinner" />
        <span className="pv-heic-label">HEIC</span>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="pv-heic-placeholder pv-heic-error" title={state.message} aria-label="HEIC 디코딩 실패">
        <span className="pv-heic-label">HEIC ✕</span>
      </div>
    );
  }

  return (
    <img
      ref={imgRef}
      className={className}
      src={state.objectUrl}
      alt={alt}
      draggable={draggable}
      style={style}
      onLoad={onLoad}
    />
  );
}
