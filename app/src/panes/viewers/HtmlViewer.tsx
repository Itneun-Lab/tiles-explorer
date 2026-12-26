import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  createHtmlDocument, selectedSource, sourceChunks, sourcePreview,
  HTML_BLOCKED_SIGNAL, HTML_CONFIRM_BYTES, HTML_DROP_SIGNAL, HTML_MAX_BYTES,
} from './htmlDocument';
import './htmlViewer.css';

/** Where the page's relative files come from: its folder on the app's loopback file server
 *  (html_server.rs), which serves that folder and the ones below it and nothing else. There is no
 *  asset:// fallback: asset:// reaches every file of the PC (measured in the VM on 2026-12-07), so
 *  without the server the page shows without its files and says why. */
async function htmlBase(path: string): Promise<{ base: string | null; error?: string }> {
  try {
    const base = await invoke<unknown>('html_resource_base', { path });
    if (typeof base === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}\/[0-9a-f]{32}\//.test(base)) return { base };
    return { base: null, error: '파일 서버의 답이 올바르지 않습니다' };
  } catch (error) {
    return { base: null, error: String(error) };
  }
}

/** Name of the preview frame; html_server.rs keeps a frame so named on its page and its folder. */
const previewFrameName = (token: string) => token ? `tiles-html-preview:${token}` : 'tiles-html-preview';

interface Blocked { files: string[]; pages: string[]; more: boolean }
const NOTHING_BLOCKED: Blocked = { files: [], pages: [], more: false };
const PICTURE_LIMIT = 20;

/** What was kept out of the preview of one load (`load`): files outside the page's folder and
 *  addresses the frame tried to move to (the app tells, by token), and plain-http pictures the
 *  page's policy refused (the frame reports them). */
function useBlocked(token: string, frame: React.RefObject<HTMLIFrameElement | null>, load: string) {
  const [state, setState] = useState<{ load: string; server: Blocked; pictures: string[] }>({ load, server: NOTHING_BLOCKED, pictures: [] });
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    if (!token) { refresh.current = () => {}; return; }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const read = () => {
      invoke<Blocked>('html_blocked_files', { token }).then(server => {
        if (disposed || !server || !Array.isArray(server.files) || !Array.isArray(server.pages)) return;
        setState(old => ({ load, server, pictures: old.load === load ? old.pictures : [] }));
      }).catch(() => { /* the note stays as it was */ });
    };
    refresh.current = read;
    // The frame's load reads it again: refusals before the listener was ready are not missed.
    void listen<string>('html-preview-blocked', event => { if (event.payload === token) read(); })
      .then(stop => { if (disposed) stop(); else unlisten = stop; })
      .catch(() => { /* read on load only */ });
    read();
    return () => { disposed = true; unlisten?.(); refresh.current = () => {}; };
  }, [token, load]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!event.source || event.source !== frame.current?.contentWindow || event.data?.type !== HTML_BLOCKED_SIGNAL) return;
      const url = typeof event.data.url === 'string' ? event.data.url.slice(0, 300) : '';
      if (!url) return;
      setState(old => {
        const current = old.load === load ? old : { load, server: NOTHING_BLOCKED, pictures: [] };
        if (current.pictures.includes(url) || current.pictures.length >= PICTURE_LIMIT) return current;
        return { ...current, pictures: [...current.pictures, url] };
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frame, load]);
  const current = state.load === load ? state : { server: NOTHING_BLOCKED, pictures: [] };
  return { ...current.server, pictures: current.pictures, reread: () => refresh.current() };
}

/** First few entries of a list, and how many more there are. */
function listed(items: string[], more = false): string {
  const shown = items.slice(0, 3).join(', ');
  const rest = items.length - 3;
  return rest > 0 ? `${shown} 외 ${rest}${more ? '개 넘게' : '개'}` : more ? `${shown} 외 더 있음` : shown;
}

interface DocumentState {
  path: string; size?: number; content?: string; document?: string; error?: string; encoding?: string;
  /** The page's token on the loopback file server; '' when the server could not answer. */
  token?: string;
  /** Why the page's own files could not be offered. */
  baseError?: string;
  /** Over HTML_CONFIRM_BYTES and not opened yet. */
  confirm?: boolean;
  /** Over HTML_MAX_BYTES: only the system app shows it. */
  tooLarge?: boolean;
}

const isFileDrag = (event: DragEvent) =>
  [...(event.dataTransfer?.types ?? [])].some(type => type === 'Files' || type === 'application/x-tiles-paths' || type === 'text/uri-list');

/** A file drag that reaches this window first makes the frame ignore the pointer,
 *  so the drop lands on the surrounding pane. A drag that entered the frame first
 *  stays routed to it; its dropped Files are forwarded and replayed as a drop on
 *  `root`, so the pane's normal drop handling runs either way. */
function useFileDragPassThrough(frame: React.RefObject<HTMLIFrameElement | null>, root: React.RefObject<HTMLDivElement | null>) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const start = () => setDragging(true);
    const stop = () => setDragging(false);
    const onEnter = (event: DragEvent) => { if (isFileDrag(event)) start(); };
    const onLeave = (event: DragEvent) => {
      // Leaving the window (not just entering a child) has no related target and an outside point.
      if (!event.relatedTarget && (event.clientX <= 0 || event.clientY <= 0 || event.clientX >= window.innerWidth || event.clientY >= window.innerHeight)) stop();
    };
    const onMessage = (event: MessageEvent) => {
      if (!event.source || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type !== HTML_DROP_SIGNAL) return;
      stop();
      const files: unknown[] = Array.isArray(event.data.files) ? event.data.files : [];
      if (!files.length || !files.every(file => file instanceof File) || !root.current) return;
      const data = new DataTransfer();
      for (const file of files as File[]) data.items.add(file);
      root.current.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    };
    window.addEventListener('dragenter', onEnter, true);
    window.addEventListener('dragleave', onLeave, true);
    window.addEventListener('drop', stop, true);
    window.addEventListener('dragend', stop, true);
    // No mouse events fire during a drag; any movement means it ended unseen.
    window.addEventListener('mousemove', stop, true);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('dragenter', onEnter, true);
      window.removeEventListener('dragleave', onLeave, true);
      window.removeEventListener('drop', stop, true);
      window.removeEventListener('dragend', stop, true);
      window.removeEventListener('mousemove', stop, true);
      window.removeEventListener('message', onMessage);
    };
  }, [frame, root]);
  return dragging;
}

const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
const TOO_LARGE = `HTML 파일이 ${HTML_MAX_BYTES / 1024 / 1024}MB를 넘어 미리 볼 수 없습니다. 시스템 앱에서 열어 주세요.`;
/** One source line at the view's 13px/1.6 font, for the size of a block not laid out yet. */
const SOURCE_LINE_PX = 13 * 1.6;

function buildSource(content: string) {
  const preview = sourcePreview(content);
  return { ...preview, chunks: sourceChunks(preview.text) };
}

export default function HtmlViewer({ path }: { path: string }) {
  const [mode, setMode] = useState<'preview' | 'source'>('preview');
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<DocumentState>({ path });
  // A large file opens only after the user agreed, for this path; refresh and the source view keep it.
  const [confirmedPath, setConfirmedPath] = useState<string | null>(null);
  const [systemError, setSystemError] = useState<{ path: string; message: string } | null>(null);
  // The source the user selected whole with Ctrl+A; a new source (refresh, mode switch) starts unselected.
  const [selectedAll, setSelectedAll] = useState<object | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const dragging = useFileDragPassThrough(frameRef, rootRef);
  const confirmed = confirmedPath === path;
  useEffect(() => {
    let cancelled = false;
    setState({ path });
    (async () => {
      let size: number | undefined;
      try {
        const value = await invoke<unknown>('html_file_size', { path });
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) size = value;
      } catch { /* decided from what is read below */ }
      if (cancelled) return;
      if (size !== undefined && size > HTML_MAX_BYTES) { setState({ path, size, tooLarge: true }); return; }
      if (size !== undefined && size > HTML_CONFIRM_BYTES && !confirmed) { setState({ path, size, confirm: true }); return; }
      const result = await invoke<{ content: string; truncated: boolean; encoding: string }>('read_text_file', {
        path, maxBytes: HTML_MAX_BYTES,
      });
      if (cancelled) return;
      // The file can grow between the size check and the read; the size checked is out of date then.
      if (result.truncated) { setState({ path, tooLarge: true }); return; }
      // Without a size the text decides; it never has more characters than the file has bytes.
      const known = size ?? result.content.length;
      if (size === undefined && known > HTML_CONFIRM_BYTES && !confirmed) { setState({ path, size: known, confirm: true }); return; }
      const { base, error } = await htmlBase(path);
      if (cancelled) return;
      const document = createHtmlDocument(result.content, base);
      const token = base?.match(/\/([0-9a-f]{32})\//)?.[1] ?? '';
      setState({ path, size: known, content: result.content, document, encoding: result.encoding, token, baseError: error });
    })().catch(error => {
      if (!cancelled) setState({ path, error: String(error) });
    });
    return () => { cancelled = true; };
  }, [path, revision, confirmed]);
  const current: DocumentState = state.path === path ? state : { path };
  const blocked = useBlocked(current.token ?? '', frameRef, `${path}:${revision}`);
  const source = useMemo(() => mode === 'source' && current.content !== undefined ? buildSource(current.content) : null,
    [mode, current.content]);
  const retry = () => setRevision(value => value + 1);
  const openInSystem = () => {
    setSystemError(null);
    invoke('open_item', { path }).catch(error => setSystemError({ path, message: String(error) }));
  };
  const systemMessage = systemError?.path === path && <p className="html-viewer-error-text" role="alert">{systemError.message}</p>;
  const allSelected = source !== null && selectedAll === source;
  const copySource = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if (!source) return;
    if (allSelected) {
      event.clipboardData.setData('text/plain', source.text);
      event.preventDefault();
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const text = selectedSource(event.currentTarget, selection.getRangeAt(0), source.text);
    if (text === null) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  };
  // Select-all inside the source marks the whole source itself, not the app. A browser selection over
  // every block would make all of them "relevant" to content-visibility: laying out 5MB at once froze
  // the app for 1.3-2.8s in the VM. Copy then writes the source text directly.
  const sourceKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!source || event.altKey) return;
    const key = event.key.toLowerCase(), command = event.ctrlKey || event.metaKey;
    if (command && !event.shiftKey && key === 'a') {
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      setSelectedAll(source);
    } else if (allSelected && command && !event.shiftKey && (key === 'c' || key === 'insert')) {
      event.preventDefault();
      navigator.clipboard.writeText(source.text).catch(() => {});
    }
  };
  // A left press in the text starts a normal selection; the scrollbar and other buttons keep the mark.
  const sourceMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!allSelected || event.button !== 0) return;
    const view = event.currentTarget;
    if (event.target === view) {
      // The app zooms its UI: the pointer and the box are on screen, clientWidth/Height are not.
      const box = view.getBoundingClientRect();
      const scaleX = view.offsetWidth ? box.width / view.offsetWidth : 1, scaleY = view.offsetHeight ? box.height / view.offsetHeight : 1;
      const x = (event.clientX - box.left) / scaleX - view.clientLeft, y = (event.clientY - box.top) / scaleY - view.clientTop;
      if (x >= view.clientWidth || y >= view.clientHeight) return;
    }
    setSelectedAll(null);
  };
  // Leaving for another part of the app drops it; switching to another window keeps it, like a selection.
  const sourceBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    if (allSelected && event.currentTarget.ownerDocument.hasFocus()) setSelectedAll(null);
  };
  let body: React.ReactNode;
  if (current.tooLarge) {
    body = <div className="html-viewer-error" role="alert">
      <p>{TOO_LARGE}{current.size !== undefined && ` (${megabytes(current.size)}MB)`}</p>
      <div className="html-viewer-actions"><button onClick={openInSystem}>시스템 앱으로 열기</button><button onClick={retry}>다시 시도</button></div>
      {systemMessage}
    </div>;
  } else if (current.error) {
    body = <div className="html-viewer-error" role="alert">
      <p>{current.error}</p><button onClick={retry}>다시 시도</button>
    </div>;
  } else if (current.confirm) {
    body = <div className="html-viewer-gate" role="group" aria-label="큰 HTML 파일">
      <p className="html-viewer-gate-title">큰 HTML 파일 · {megabytes(current.size ?? 0)}MB</p>
      <p>요소가 많은 문서(큰 표 등)는 여는 데 시간이 걸리고 메모리를 많이 쓸 수 있어요.</p>
      <div className="html-viewer-actions"><button onClick={() => setConfirmedPath(path)}>열기</button><button onClick={openInSystem}>시스템 앱으로 열기</button></div>
      {systemMessage}
    </div>;
  } else if (current.document === undefined) {
    body = <div className="html-viewer-loading" role="status">HTML을 읽는 중…</div>;
  } else if (mode === 'source' && source) {
    const total = current.size ?? current.content?.length ?? 0;
    const shown = current.content ? total * source.text.length / current.content.length : 0;
    body = <>
      {source.truncated && <p className="html-viewer-notice" role="note">
        소스가 길어 앞부분(약 {megabytes(shown)}MB)만 보여 줍니다. 전체 {megabytes(total)}MB는 시스템 앱에서 보세요.
      </p>}
      {/* Blocks off-screen are skipped by layout (content-visibility), so a long source opens without a stall. */}
      <div className="html-viewer-source" tabIndex={0} aria-label="HTML 소스" data-all-selected={allSelected || undefined}
        onCopy={copySource} onKeyDown={sourceKeyDown} onMouseDown={sourceMouseDown} onBlur={sourceBlur}>
        {source.chunks.map(chunk => <div key={chunk.start} data-start={chunk.start}
          style={{ containIntrinsicSize: `auto ${Math.ceil(chunk.lines * SOURCE_LINE_PX)}px` }}>{chunk.text}</div>)}
      </div>
    </>;
  } else {
    const notes: { key: string; text: string; all: string[] }[] = [];
    if (current.baseError) notes.push({ key: 'base', text: `페이지 옆 파일(그림·스타일·스크립트)을 불러올 수 없어 본문만 보여 줍니다: ${current.baseError}`, all: [] });
    const filesMore = blocked.more && blocked.files.length >= PICTURE_LIMIT, pagesMore = blocked.more && blocked.pages.length >= PICTURE_LIMIT;
    if (blocked.files.length) notes.push({ key: 'files', all: blocked.files,
      text: `HTML 파일이 있는 폴더 밖의 파일이라 막았습니다: ${listed(blocked.files, filesMore)}. 미리보기는 그 폴더와 하위 폴더의 파일만 엽니다.` });
    if (blocked.pages.length) notes.push({ key: 'pages', all: blocked.pages, text: `미리보기 밖으로 이동하려는 것을 막았습니다: ${listed(blocked.pages, pagesMore)}` });
    if (blocked.pictures.length) notes.push({ key: 'pictures', all: blocked.pictures,
      text: `암호화되지 않은 주소(http)의 그림이라 막았습니다: ${listed(blocked.pictures, blocked.pictures.length >= PICTURE_LIMIT)}` });
    body = <>
      {notes.map(note => <p key={note.key} className="html-viewer-notice" role="status" data-blocked={note.key}
        title={note.all.length > 3 ? note.all.join('\n') : undefined}>{note.text}</p>)}
      <iframe ref={frameRef} key={`${path}:${revision}`} title="HTML 미리보기" sandbox="allow-scripts" name={previewFrameName(current.token ?? '')}
        style={dragging ? { pointerEvents: 'none' } : undefined} data-drag-pass-through={dragging || undefined}
        referrerPolicy="no-referrer" srcDoc={current.document} className="html-viewer-frame" onLoad={blocked.reread} />
    </>;
  }
  return <div className="html-viewer" ref={rootRef}>
    <div className="html-viewer-toolbar" role="group" aria-label="HTML 보기">
      <button aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>미리보기</button>
      <button aria-pressed={mode === 'source'} onClick={() => setMode('source')}>소스</button>
      <button onClick={retry}>새로고침</button>
      {current.encoding && current.encoding !== 'utf-8' && <span>{current.encoding}</span>}
    </div>
    {body}
  </div>;
}
