import { useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { renderMarkdownHtml, type TocItem } from "./markdownRender";

export type { TocItem } from "./markdownRender";

/** Up to this many characters convert on the page right away (a few tens of ms at most, and no
 *  empty frame). Anything larger converts in a worker so the window keeps responding. */
export const SYNC_RENDER_LIMIT = 64 * 1024;

const EMPTY_TOC: TocItem[] = [];

function sanitize(result: { html: string; toc: TocItem[] }) {
  return {
    html: DOMPurify.sanitize(result.html, { ADD_ATTR: ["id"], ADD_TAGS: ["iframe"] }),
    toc: result.toc,
  };
}

function startWorker(): Worker | null {
  try {
    return new Worker(new URL("./markdown.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null; // no workers here (tests, very old hosts): convert on the page instead
  }
}

interface Rendered { content: string; html: string; toc: TocItem[] }

/**
 * Sanitized HTML and heading list for `content`. `pending` is true while a large document is
 * still converting in the worker; the previous result stays on screen meanwhile.
 */
export function useMarkdown(content: string): { html: string; toc: TocItem[]; pending: boolean } {
  const small = content.length <= SYNC_RENDER_LIMIT;
  const syncResult = useMemo(() => (small ? sanitize(renderMarkdownHtml(content)) : null), [content, small]);
  const [rendered, setRendered] = useState<Rendered | null>(null);
  // One worker per preview, made on first need. A newer document while it is still busy replaces
  // it (terminate) so an obsolete multi-second conversion never delays the current one.
  const worker = useRef<{ worker: Worker; busy: boolean } | null>(null);
  useEffect(() => () => { worker.current?.worker.terminate(); worker.current = null; }, []);

  useEffect(() => {
    if (small) return;
    let cancelled = false;
    const finish = (result: { html: string; toc: TocItem[] }) => {
      if (!cancelled) setRendered({ content, ...sanitize(result) });
    };
    let slot = worker.current;
    if (slot?.busy) { slot.worker.terminate(); slot = null; worker.current = null; }
    if (!slot) {
      const made = startWorker();
      if (!made) { finish(renderMarkdownHtml(content)); return () => { cancelled = true; }; }
      slot = { worker: made, busy: false };
      worker.current = slot;
    }
    const current = slot;
    current.busy = true;
    const onMessage = (event: MessageEvent<{ html: string; toc: TocItem[] }>) => {
      current.busy = false;
      finish(event.data);
    };
    const onError = () => {
      // The worker could not load or crashed: drop it and convert here, as before.
      current.busy = false;
      current.worker.terminate();
      if (worker.current === current) worker.current = null;
      finish(renderMarkdownHtml(content));
    };
    current.worker.addEventListener("message", onMessage);
    current.worker.addEventListener("error", onError);
    current.worker.postMessage(content);
    return () => {
      cancelled = true;
      current.worker.removeEventListener("message", onMessage);
      current.worker.removeEventListener("error", onError);
    };
  }, [content, small]);

  if (syncResult) return { ...syncResult, pending: false };
  if (rendered?.content === content) return { html: rendered.html, toc: rendered.toc, pending: false };
  return { html: rendered?.html ?? "", toc: rendered?.toc ?? EMPTY_TOC, pending: true };
}
