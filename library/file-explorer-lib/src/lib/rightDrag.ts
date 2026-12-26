// Right-button drag, like Windows Explorer: drag items with the right mouse button, release them over a
// folder (a folder row, a tree folder or another pane) and Windows shows its drop menu there —
// 여기에 복사, 여기로 이동, 바로 가기 만들기 and the items of drag-and-drop handlers such as archivers.
// The gesture is tracked here, inside the app; `shell_right_drop` hands the drop to the folder's Shell
// drop target, which shows the menu and runs what the user picks.

/** Same path for Windows: case, slash direction and trailing separators do not matter. */
function key(path: string): string {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

/** Whether `destination` can receive `sources`: not one of them, and not inside a dragged folder. */
export function rightDropAllowed(sources: string[], destination: string): boolean {
  if (!destination || !/^([a-z]:|\\\\)/i.test(destination)) return false;
  const target = key(destination);
  return sources.every(source => {
    const item = key(source);
    return target !== item && !target.startsWith(item + '\\');
  });
}

export interface RightDropTarget {
  destination: string;
  /** Element that shows the drop highlight. */
  highlight: HTMLElement;
  highlightClass: string;
  /** Explorer pane that shows the destination (refreshed after the drop). */
  root: HTMLElement | null;
}

/** The folder under the pointer: a folder row, a tree folder, or the folder a pane's list shows. */
export function rightDropTargetAt(element: Element | null, sources: string[]): RightDropTarget | null {
  if (!element) return null;
  const root = element.closest<HTMLElement>('.fe-root');
  const row = element.closest<HTMLElement>('[data-drop-directory]');
  const tree = element.closest<HTMLElement>('[data-tree-path]');
  const list = element.closest<HTMLElement>('.fe-file-list');
  let target: RightDropTarget | null = null;
  if (row?.dataset.dropDirectory) target = { destination: row.dataset.dropDirectory, highlight: row, highlightClass: 'fe-folder-drop-target', root };
  else if (tree?.dataset.treePath) target = { destination: tree.dataset.treePath, highlight: tree, highlightClass: 'fe-tree-drop-over', root };
  else if (list && root?.dataset.currentPath) target = { destination: root.dataset.currentPath, highlight: list, highlightClass: 'fe-right-drop-over', root };
  return target && rightDropAllowed(sources, target.destination) ? target : null;
}

/** Asks an explorer pane to list its folder again (FileExplorer listens). */
export function requestPaneRefresh(root: HTMLElement | null): void {
  root?.dispatchEvent(new CustomEvent('fe-refresh'));
}

interface RightDragOptions {
  sources: string[];
  startX: number;
  startY: number;
  /** The pane the drag started in (refreshed after a move). */
  sourceRoot: HTMLElement | null;
  drop: (sources: string[], destination: string) => Promise<unknown>;
}

/** Follows a right-button press that may become a drag. A press released without moving is left
 *  alone, so the ordinary context menu still opens. */
export function trackRightDrag({ sources, startX, startY, sourceRoot, drop }: RightDragOptions): void {
  let dragging = false;
  let current: RightDropTarget | null = null;
  const body = document.body;
  const setTarget = (next: RightDropTarget | null) => {
    body.classList.toggle('fe-right-drag-none', dragging && !next);
    if (current?.highlight === next?.highlight) return;
    current?.highlight.classList.remove(current.highlightClass);
    current = next;
    current?.highlight.classList.add(current.highlightClass);
  };
  const end = () => {
    document.removeEventListener('mousemove', move, true);
    document.removeEventListener('mouseup', up, true);
    document.removeEventListener('keydown', keydown, true);
    window.removeEventListener('blur', cancel);
    setTarget(null);
    body.classList.remove('fe-right-dragging', 'fe-right-drag-none');
  };
  // The context menu that follows the release belongs to the drag, not to a right-click.
  const swallowContextMenu = () => {
    const swallow = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
    window.addEventListener('contextmenu', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('contextmenu', swallow, true), 400);
  };
  const move = (event: MouseEvent) => {
    if (!(event.buttons & 2)) { end(); return; }
    if (!dragging) {
      if ((event.clientX - startX) ** 2 + (event.clientY - startY) ** 2 < 25) return;
      dragging = true;
      body.classList.add('fe-right-dragging');
    }
    event.preventDefault();
    setTarget(rightDropTargetAt(document.elementFromPoint(event.clientX, event.clientY), sources));
  };
  const up = (event: MouseEvent) => {
    if (event.button !== 2) return;
    const target = dragging ? rightDropTargetAt(document.elementFromPoint(event.clientX, event.clientY), sources) : null;
    const dragged = dragging;
    end();
    if (!dragged) return;
    event.preventDefault();
    event.stopPropagation();
    swallowContextMenu();
    if (!target) return;
    const refresh = () => { requestPaneRefresh(target.root); if (sourceRoot !== target.root) requestPaneRefresh(sourceRoot); };
    void drop(sources, target.destination)
      .catch(error => console.warn('right drop:', error))
      .finally(() => {
        // The Shell may still be copying, or an archiver's dialog may still be open: list again now,
        // a moment later, and when the window gets the focus back.
        refresh();
        setTimeout(refresh, 1500);
        window.addEventListener('focus', refresh, { once: true });
        setTimeout(() => window.removeEventListener('focus', refresh), 10 * 60_000);
      });
  };
  // Cancelled while the button is still down: its release must not open the context menu either.
  const cancel = () => {
    const dragged = dragging;
    end();
    if (dragged) document.addEventListener('mouseup', release => { if (release.button === 2) swallowContextMenu(); }, { capture: true, once: true });
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !dragging) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };
  document.addEventListener('mousemove', move, true);
  document.addEventListener('mouseup', up, true);
  document.addEventListener('keydown', keydown, true);
  window.addEventListener('blur', cancel);
}
