/** Largest HTML file the viewer reads (measured up to 50MB in the VM, 2026-12-04). */
export const HTML_MAX_BYTES = 50 * 1024 * 1024;
/** Above this the viewer asks first: element-heavy pages this size take seconds and gigabytes. */
export const HTML_CONFIRM_BYTES = 5 * 1024 * 1024;
/** The source view shows at most this many characters (about 5MB of mostly-ASCII HTML). */
export const HTML_SOURCE_MAX_CHARS = 5 * 1024 * 1024;
/** Source text is laid out in blocks of about this many characters, each skipped while off-screen. */
export const HTML_SOURCE_CHUNK = 64 * 1024;
export const HTML_DROP_SIGNAL = 'tiles-html-viewer:file-drop';
/** A plain-http picture the policy refused, reported from inside the preview (see HTML_DRAG_BRIDGE). */
export const HTML_BLOCKED_SIGNAL = 'tiles-html-viewer:blocked-picture';

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** End of a piece of `text` that starts at `start` and holds at most `size` characters: just after its
 *  last line break when it has one, and never between the two halves of a surrogate pair. */
function pieceEnd(text: string, start: number, size: number, minimum = start): number {
  const end = Math.min(text.length, start + size);
  if (end === text.length) return end;
  const lineBreak = text.lastIndexOf('\n', end - 1);
  if (lineBreak >= minimum) return lineBreak + 1;
  return isHighSurrogate(text.charCodeAt(end - 1)) && end - 1 > start ? end - 1 : end;
}

/** The part of a page's source the source view shows: all of it, or its first lines up to the limit. */
export function sourcePreview(text: string, limit = HTML_SOURCE_MAX_CHARS): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return { text: text.slice(0, pieceEnd(text, 0, limit, Math.max(0, limit - HTML_SOURCE_CHUNK))), truncated: true };
}

export interface SourceChunk { start: number; text: string; lines: number }

/** Splits source text into blocks for the source view, with each block's offset in the text and a
 *  rough count of the lines it wraps to at `columns` characters per line (for its size estimate). */
export function sourceChunks(text: string, size = HTML_SOURCE_CHUNK, columns = 100): SourceChunk[] {
  const chunks: SourceChunk[] = [];
  for (let start = 0; start < text.length;) {
    const end = pieceEnd(text, start, size);
    let lines = 0;
    for (let from = start; from < end;) {
      const lineBreak = text.indexOf('\n', from);
      const stop = lineBreak === -1 || lineBreak >= end ? end : lineBreak;
      lines += Math.max(1, Math.ceil((stop - from) / columns));
      from = stop + 1;
    }
    chunks.push({ start, text: text.slice(start, end), lines });
    start = end;
  }
  return chunks;
}

/** Offset in the shown text of a selection boundary inside the source view `root`, whose children are
 *  the chunk blocks (data-start) and each hold one text node. */
function sourceOffset(root: HTMLElement, node: Node, offset: number, length: number): number {
  if (node === root) return offset >= root.children.length ? length : Number((root.children[offset] as HTMLElement).dataset.start);
  const text = node.nodeType === 3;
  const chunk = (text ? node.parentElement : node) as HTMLElement | null;
  const start = Number(chunk?.dataset.start);
  if (!Number.isFinite(start)) return 0;
  if (text) return start + offset;
  return offset === 0 ? start : start + (chunk?.textContent?.length ?? 0);
}

/** The source text a selection covers, taken from the text itself: the browser's own copy adds a line
 *  break wherever a block ends in the middle of a line. Parts of the selection outside the view are
 *  left out; null when it does not reach the view at all. */
export function selectedSource(root: HTMLElement, range: Pick<Range, 'startContainer' | 'startOffset' | 'endContainer' | 'endOffset' | 'intersectsNode'>, text: string): string | null {
  if (!range.intersectsNode(root)) return null;
  const start = root.contains(range.startContainer) ? sourceOffset(root, range.startContainer, range.startOffset, text.length) : 0;
  const end = root.contains(range.endContainer) ? sourceOffset(root, range.endContainer, range.endOffset, text.length) : text.length;
  return text.slice(start, Math.max(start, end));
}

// A sandboxed frame swallows drag events, and Chromium keeps a drag that entered
// the frame routed to it until the drop. The frame therefore accepts file drags
// and forwards the dropped File objects to the viewer. Only Files are forwarded:
// their real paths are resolved natively, so page scripts cannot make the pane
// open an arbitrary path. It also reports plain-http pictures the policy refused,
// so the viewer can say why they are missing; a page can only add text to that
// note. Registered first, in capture phase.
export const HTML_DRAG_BRIDGE = `(function(){function file(e){var t=e.dataTransfer&&e.dataTransfer.types;if(!t)return false;for(var i=0;i<t.length;i++){if(t[i]==='Files'||t[i]==='application/x-tiles-paths'||t[i]==='text/uri-list')return true;}return false;}function over(e){if(!file(e))return;e.preventDefault();try{e.dataTransfer.dropEffect='copy';}catch(_){}}function drop(e){if(!file(e))return;e.preventDefault();e.stopPropagation();var f=e.dataTransfer.files;parent.postMessage({type:${JSON.stringify(HTML_DROP_SIGNAL)},files:f&&f.length?Array.prototype.slice.call(f):[]},'*');}function refused(e){var u=String(e.blockedURI||'');if(e.effectiveDirective==='img-src'&&/^http:/i.test(u))parent.postMessage({type:${JSON.stringify(HTML_BLOCKED_SIGNAL)},url:u.slice(0,300)},'*');}addEventListener('dragenter',over,true);addEventListener('dragover',over,true);addEventListener('drop',drop,true);addEventListener('securitypolicyviolation',refused,true);})();`;

/** The preview's content policy. `local` is the origin of the app's loopback file server, the only
 *  place the page's own files come from ('' when it could not answer). Pictures, styles, fonts and
 *  media may also come from the web over https; plain http is refused, because the app's own
 *  protocols (asset://, thumb://) are plain-http hosts that reach every file of the PC.
 *  html_server.rs sends the same policy (PAGE_POLICY) with every file, for documents the frame
 *  moves to; html-viewer.test.cjs keeps the two equal. */
export function htmlPolicy(local: string): string {
  const own = local ? ` ${local}` : '';
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${own}`,
    `style-src 'unsafe-inline' https:${own}`,
    `img-src data: blob: https:${own}`,
    `font-src data: https:${own}`,
    `media-src data: blob: https:${own}`,
    "connect-src 'none'", "frame-src 'none'", "object-src 'none'", "form-action 'none'",
    `base-uri ${local || "'none'"}`,
  ].join('; ');
}

/** The page ready for the preview frame: its own base and refresh removed, the policy, the base of
 *  its folder on the loopback file server (none: relative files stay unloaded) and the bridge. */
export function createHtmlDocument(content: string, baseUrl: string | null): string {
  const doc = new DOMParser().parseFromString(content, 'text/html');
  // A local document must not replace the resource base or redirect on load.
  doc.querySelectorAll('base, meta[http-equiv]').forEach(element => {
    if (element.tagName === 'BASE' || element.getAttribute('http-equiv')?.toLowerCase() === 'refresh') element.remove();
  });
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = htmlPolicy(baseUrl ? new URL(baseUrl).origin : '');
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  const bridge = doc.createElement('script');
  bridge.textContent = HTML_DRAG_BRIDGE;
  const head: Element[] = [charset, policy];
  if (baseUrl) {
    const base = doc.createElement('base');
    base.href = baseUrl;
    head.push(base);
  }
  doc.head.prepend(...head, bridge);
  return '<!doctype html>\n' + doc.documentElement.outerHTML;
}
