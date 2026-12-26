import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { measureFolder, cancelFolderSize, type FolderSize } from '../hooks/useFileSystem';

export type FolderSizeState =
  | { status: 'running'; size: FolderSize | null }
  | { status: 'done'; size: FolderSize }
  | { status: 'failed' };

let lastRequest = 0;

/** Tauri's unlisten is async; a failure to unregister must not surface as an unhandled rejection. */
function stopListening(unlisten: (() => unknown) | undefined) {
  try { void Promise.resolve(unlisten?.()).catch(() => {}); } catch { /* already gone */ }
}

/** Measures `path` while the caller is mounted: the totals so far while it runs, then the result.
 *  Unmounting, or a new path, cancels a measurement that has not finished. */
export function useFolderSize(path: string): FolderSizeState {
  const [state, setState] = useState<FolderSizeState>({ status: 'running', size: null });
  useEffect(() => {
    // A new id for every run: StrictMode runs this twice, and each run cancels only its own request.
    const requestId = `folder-size-${Date.now()}-${++lastRequest}`;
    let disposed = false, measuring = false;
    let unlisten: (() => void) | undefined;
    setState({ status: 'running', size: null });
    void (async () => {
      try {
        // Progress is a bonus: without it the result still comes.
        const stop = await listen<FolderSize>(`folder-size:progress:${requestId}`, (event) => {
          if (!disposed) setState((current) => current.status === 'running' ? { status: 'running', size: event.payload } : current);
        }).catch(() => undefined);
        if (disposed) { stopListening(stop); return; }
        unlisten = stop;
        measuring = true;
        const size = await measureFolder(path, requestId);
        measuring = false;
        if (!disposed) setState({ status: 'done', size });
      } catch {
        measuring = false;
        if (!disposed) setState({ status: 'failed' });
      } finally {
        stopListening(unlisten);
        unlisten = undefined;
      }
    })();
    return () => {
      disposed = true;
      // Only a measurement that was asked for and has not answered yet is still running.
      if (measuring) void cancelFolderSize(requestId).catch(() => {});
      stopListening(unlisten);
      unlisten = undefined;
    };
  }, [path]);
  return state;
}

/** "1.23 GB (1,321,123,456 바이트)", like the size of a file in the same dialog; small sizes in bytes
 *  only. Without `exact`, just "1.23 GB": while it counts the exact number changes too fast to read,
 *  and the short form keeps "계산 중…" on the same line. */
export function formatFolderBytes(bytes: number, exact = true): string {
  const inBytes = `${bytes.toLocaleString()} 바이트`;
  if (bytes < 1024) return inBytes;
  const short = bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB`
    : bytes < 1073741824 ? `${(bytes / 1048576).toFixed(1)} MB`
    : bytes < 1099511627776 ? `${(bytes / 1073741824).toFixed(2)} GB`
    : `${(bytes / 1099511627776).toFixed(2)} TB`;
  return exact ? `${short} (${inBytes})` : short;
}

/** 크기 and 내용 of a folder in the Properties dialog. It is mounted only while the dialog shows the
 *  folder, so closing the dialog (확인, ✕, Esc, a click outside) cancels the measurement. The
 *  progress updates re-render these rows only, not the file list. */
export default function FolderSizeRows({ path }: { path: string }) {
  const state = useFolderSize(path);
  const size = state.status === 'failed' ? null : state.size;
  const running = state.status === 'running';
  const failed = state.status === 'failed';
  return (
    <>
      <tr>
        <td>크기</td>
        <td className="fe-props-size" aria-busy={running}>
          {failed ? '확인할 수 없음' : size ? <span>{formatFolderBytes(size.bytes, !running)}</span> : null}
          {running && <span className="fe-props-measuring">계산 중…</span>}
        </td>
      </tr>
      <tr>
        <td>내용</td>
        <td className="fe-props-contents">
          {failed ? '확인할 수 없음' : size ? `파일 ${size.files.toLocaleString()}개, 폴더 ${size.folders.toLocaleString()}개` : null}
        </td>
      </tr>
      {size && size.unreadable > 0 && (
        <tr>
          <td />
          <td className="fe-props-note">읽지 못한 항목 {size.unreadable.toLocaleString()}개는 빼고 셌습니다.</td>
        </tr>
      )}
    </>
  );
}
