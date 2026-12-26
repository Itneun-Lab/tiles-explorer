/** WebView2's page-to-native channel (external_drop.rs). Requests must be JSON strings: in the real app
 *  an object got no answer from the app's handler and dragging stopped working (VM, 2026-12-07) — likely
 *  because Tauri's handler, registered first (wry 0.55), fails on a non-string message. Tauri also reads
 *  each string as one of its own commands and logs "missing field `cmd`" for ours; the diagnostic log
 *  leaves that line out (diagnostics.ts). */
interface WebViewBridge {
  postMessage?: (message: unknown) => void;
  postMessageWithAdditionalObjects?: (message: unknown, files: File[]) => void;
  addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
  removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
}

let nativePaths: string[] | null = null;

export function supportsNativeFileDrag(): boolean {
  return (window as unknown as { __tilesNativeFileDrag?: boolean }).__tilesNativeFileDrag === true;
}

/** A single OS drag owns its source snapshot until the Shell loop completes. */
export function startNativeFileDrag(paths: string[]): Promise<number> {
  if (nativePaths) return Promise.reject(new Error('다른 파일 드래그가 진행 중입니다.'));
  const bridge = (window as unknown as { chrome?: { webview?: WebViewBridge } }).chrome?.webview;
  if (!supportsNativeFileDrag() || !bridge?.postMessage) return Promise.reject(new Error('Windows 파일 드래그를 사용할 수 없습니다.'));
  const snapshot = absolutePaths(paths);
  if (!snapshot.length || snapshot.length !== paths.length) return Promise.reject(new Error('파일의 절대 경로가 필요합니다.'));
  nativePaths = snapshot;
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      nativePaths = null;
      bridge.removeEventListener('message', receive);
      window.removeEventListener('pagehide', pagehide);
    };
    const pagehide = () => { cleanup(); reject(new Error('파일 드래그가 취소되었습니다.')); };
    const receive = (event: MessageEvent) => {
      if (event.data?.type !== 'tiles-file-drag' || event.data.id !== id) return;
      cleanup();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.effect ?? 0);
    };
    bridge.addEventListener('message', receive);
    window.addEventListener('pagehide', pagehide);
    try { bridge.postMessage!(JSON.stringify({ type: 'tiles-file-drag', id, paths: snapshot })); }
    catch (error) { cleanup(); reject(error); }
  });
}

// Paths of an in-app HTML drag (the non-native fallback). dragover cannot read
// DataTransfer contents, so the source keeps them until the drag ends.
let htmlDragPaths: string[] | null = null;

export function setHtmlDragSources(paths: string[]): void {
  htmlDragPaths = absolutePaths(paths);
  const clear = () => { htmlDragPaths = null; };
  window.addEventListener('dragend', clear, { once: true, capture: true });
}

/** Source paths of an in-app drag, readable during dragover; null for external drags. */
export function dragSourcePaths(data: DataTransfer): string[] | null {
  const types = Array.from(data.types);
  if (nativePaths && types.includes('Files')) return nativePaths;
  if (htmlDragPaths && types.includes('application/x-tiles-paths')) return htmlDragPaths;
  return null;
}

export type DropOperation = 'copy' | 'move' | 'none';

/** Case-insensitive form without trailing separators, so a drive root `C:\`
 *  and the parent of `C:\a.txt` both compare as `c:`. */
function comparablePath(path: string): string {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

/** Windows Explorer rules, shared by the dragover cursor and the drop itself:
 *  into itself → nothing; same folder → nothing, or with Ctrl a duplicate
 *  (the copy gets a " - 복사본" name); Ctrl → copy; Shift → move;
 *  otherwise in-app same drive → move, anything else → copy.
 *  `sources` is null when unknown (external drag during dragover). */
export function planDrop(sources: string[] | null, destination: string, internal: boolean,
  keys: { ctrlKey: boolean; shiftKey: boolean }): DropOperation {
  const dst = comparablePath(destination);
  if (sources && sources.length) {
    if (sources.some(source => {
      const normalized = comparablePath(source);
      return dst === normalized || dst.startsWith(normalized + '\\');
    })) return 'none';
    if (sources.every(source => comparablePath(source).replace(/\\[^\\]+$/, '') === dst)) return keys.ctrlKey ? 'copy' : 'none';
  }
  if (keys.ctrlKey) return 'copy';
  if (keys.shiftKey) return 'move';
  if (!internal || !sources?.length) return 'copy';
  const drive = (p: string) => (p.match(/^([a-zA-Z]):/) || [])[1]?.toUpperCase() ?? '';
  const srcDrive = drive(sources[0]), dstDrive = drive(destination);
  return srcDrive && dstDrive && srcDrive === dstDrive ? 'move' : 'copy';
}

export function isInternalDrag(data: DataTransfer): boolean {
  const types = Array.from(data.types);
  return types.includes('application/x-tiles-paths') || (nativePaths !== null && types.includes('Files'));
}

export function isFileDrag(data: DataTransfer): boolean {
  return isInternalDrag(data) || Array.from(data.types).some(type => type === 'Files' || type === 'text/uri-list');
}

function absolutePaths(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string' && /^(?:[a-z]:[/\\]|\\\\[^\\]+\\)/i.test(path)) : [];
}

/** WebView2 File objects have no Electron File.path; native AdditionalObjects
 * resolves disk-backed Files while retaining HTML5 intra-app dragging. */
export async function resolveDropPaths(data: DataTransfer): Promise<string[]> {
  if (nativePaths && Array.from(data.types).includes('Files')) return [...nativePaths];
  const internal = data.getData('application/x-tiles-paths');
  if (internal) {
    try { return absolutePaths(JSON.parse(internal)); } catch { return []; }
  }
  const files = Array.from(data.files ?? []);
  if (files.length) {
    const legacy = absolutePaths(files.map(file => (file as File & { path?: string }).path));
    if (legacy.length === files.length) return legacy;
    const bridge = (window as unknown as { chrome?: { webview?: WebViewBridge } }).chrome?.webview;
    if (!bridge?.postMessageWithAdditionalObjects) throw new Error('외부 파일 경로를 읽을 수 없습니다. 앱을 다시 실행해 주세요.');
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); bridge.removeEventListener('message', receive); };
      const receive = (event: MessageEvent) => {
        if (event.data?.type !== 'tiles-external-files' || event.data.id !== id) return;
        cleanup();
        if (event.data.error) reject(new Error(event.data.error));
        else {
          const paths = absolutePaths(event.data.paths);
          if (paths.length !== files.length) reject(new Error('실제 파일 경로가 없는 항목은 복사할 수 없습니다. 파일을 저장한 뒤 끌어와 주세요.'));
          else resolve(paths);
        }
      };
      const timer = setTimeout(() => { cleanup(); reject(new Error('외부 파일 경로를 읽지 못했습니다. 앱을 다시 실행해 주세요.')); }, 5000);
      bridge.addEventListener('message', receive);
      try { bridge.postMessageWithAdditionalObjects!(JSON.stringify({ type: 'tiles-external-files', id }), files); }
      catch (error) { cleanup(); reject(error); }
    });
  }
  return data.getData('text/uri-list').split(/\r?\n/).filter(line => line && !line.startsWith('#')).flatMap(line => {
    try {
      const url = new URL(line);
      if (url.protocol !== 'file:') return [];
      const local = decodeURIComponent(url.pathname).replace(/\//g, '\\');
      return absolutePaths([url.hostname ? '\\\\' + url.hostname + local : local.replace(/^\\(?=[a-z]:)/i, '')]);
    } catch { return []; }
  });
}
