// Reading a local file's bytes through its convertFileSrc() URL without freezing the app.
// Shared by the viewer libraries (imported relatively, like ../document-view).
//
// Why ranges: WebView2 receives a custom-protocol (asset://) response through the app's window
// thread. One large response - a whole 400 MB file - kept that thread busy for 2-4 s and every
// other command waited 5-7 s (measured in a VM). The same bytes as 1000 KiB Range requests kept
// the window thread under 0.1 s, in about the same total time.

/** Bytes per request. Tauri's asset handler answers at most 1000 KiB per range anyway. */
export const FILE_RANGE_BYTES = 1000 * 1024;

/** Requests in flight at once; keeps the transfer about as fast as one large response. */
const PARALLEL_RANGES = 4;

export interface FetchFileBytesOptions {
  signal?: AbortSignal;
  /** Called once the total size is known (null when the server did not say). Throwing here
   *  stops the read and rejects with that error, e.g. to refuse a file that is too large. */
  onLength?: (total: number | null) => void;
}

/** The total size from a 206 response's `Content-Range: bytes a-b/total`, or null. */
export function rangeTotal(response: Response): number | null {
  const total = Number(response.headers.get("content-range")?.split("/")[1]);
  return Number.isFinite(total) && total >= 0 ? total : null;
}

/** Bytes [begin, end) of `url`; rejects unless the server answered that exact range. */
export async function readFileRange(url: string, begin: number, end: number, signal?: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(url, { signal, headers: { Range: `bytes=${begin}-${end - 1}` } });
  if (response.status !== 206) throw new Error(`파일 일부를 읽지 못했습니다 (HTTP ${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== end - begin) throw new Error(`파일 일부를 읽지 못했습니다 (${bytes.length}/${end - begin} 바이트)`);
  return bytes;
}

/**
 * The whole file behind a convertFileSrc() URL, read as Range requests of FILE_RANGE_BYTES.
 * A server that ignores Range (answers 200) gets read in one response, as before.
 */
export async function fetchFileBytes(url: string, options: FetchFileBytesOptions = {}): Promise<ArrayBuffer> {
  const { signal, onLength } = options;
  const first = await fetch(url, { signal, headers: { Range: `bytes=0-${FILE_RANGE_BYTES - 1}` } });
  if (first.status !== 206) {
    if (!first.ok) throw new Error(`파일을 읽지 못했습니다 (HTTP ${first.status})`);
    const announced = first.headers?.get("content-length");
    onLength?.(announced != null && Number.isFinite(Number(announced)) ? Number(announced) : null);
    return first.arrayBuffer();
  }
  const total = rangeTotal(first);
  onLength?.(total);
  const head = await first.arrayBuffer();
  if (total === null || total <= head.byteLength) return head;

  const out = new Uint8Array(total);
  out.set(new Uint8Array(head), 0);
  // One failure (or the caller's abort) stops the other requests too.
  const stop = new AbortController();
  const onAbort = () => stop.abort(signal?.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  let next = head.byteLength;
  const reader = async () => {
    while (next < total) {
      const begin = next;
      const end = Math.min(total, begin + FILE_RANGE_BYTES);
      next = end;
      out.set(await readFileRange(url, begin, end, stop.signal), begin);
    }
  };
  try {
    await Promise.all(Array.from({ length: PARALLEL_RANGES }, () => reader().catch(error => { stop.abort(error); throw error; })));
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  return out.buffer;
}
