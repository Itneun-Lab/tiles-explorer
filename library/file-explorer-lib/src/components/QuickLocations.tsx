import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { sameWindowsPath } from '../../../file-domain/path';
import { useExplorerPreferences } from '../lib/explorerPreferences';
import { favoriteFolderList } from '../lib/favoriteFolders';
import { dragSourcePaths, isFileDrag, isInternalDrag, planDrop, resolveDropPaths } from '../lib/fileDrop';
import { getSpecialFolders, getQuickAccessFolders, QUICK_ACCESS_CHANGED, showShellContextMenu } from '../hooks/useFileSystem';
import { SpecialFolderIcon } from '../icons';
import type { SpecialFolder } from '../types';

interface Props {
  currentPath: string;
  onNavigate: (path: string) => void;
  /** Files dropped on a location button are copied/moved there, as on a tree node. */
  onDropPaste?: (sources: string[], op: 'copy' | 'move', destination: string) => void;
}

/** Room kept at the right edge for the "more" button when some locations don't fit. */
const MORE_SPACE = 30;
/** The row shows the main locations only; the rest of the favorites are in the "more" menu. */
const MAX_IN_ROW = 4;
const isDriveRoot = (path: string) => /^[a-z]:[\\/]?$/i.test(path);

function ComputerIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="3" width="12" height="8" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6 13.5h4M8 11v2.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Compact navigation: the folder tree is replaced by a few location buttons (내 PC and the first
 * favorites) at the start of the toolbar row. A button jumps to its location; from there the user drills
 * down in the file list. Favorites beyond the row, or that don't fit a narrow pane, are in a "more" menu.
 * Drives pinned as favorites (e.g. a cloud drive) are left out: 내 PC is the way to every drive.
 */
export default function QuickLocations({ currentPath, onNavigate, onDropPaste }: Props) {
  const preferences = useExplorerPreferences();
  const [specialFolders, setSpecialFolders] = useState<SpecialFolder[]>([]);
  const [quickAccess, setQuickAccess] = useState<SpecialFolder[] | null>(null);
  const [fitCount, setFitCount] = useState(Number.MAX_SAFE_INTEGER);
  /** The "more" button sits right after the last button that fits, not at the far end of the row. */
  const [moreLeft, setMoreLeft] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let disposed = false;
    // Same source as the tree's favorites: Windows Quick Access, re-read when pins may have changed.
    const readQuickAccess = () => getQuickAccessFolders().then(folders => {
      if (!disposed) setQuickAccess(prev => folders && prev && folders.length === prev.length
        && folders.every((folder, index) => folder.path === prev[index].path && folder.name === prev[index].name) ? prev : folders);
    });
    getSpecialFolders().then(folders => { if (!disposed) setSpecialFolders(folders); })
      .catch(error => console.warn('QuickLocations: favorites unavailable', error));
    void readQuickAccess();
    window.addEventListener('focus', readQuickAccess);
    window.addEventListener(QUICK_ACCESS_CHANGED, readQuickAccess);
    return () => {
      disposed = true;
      window.removeEventListener('focus', readQuickAccess);
      window.removeEventListener(QUICK_ACCESS_CHANGED, readQuickAccess);
    };
  }, []);

  const favoritesHidden = preferences.hiddenSections.includes('favorites');
  const locations = useMemo<SpecialFolder[]>(() => [
    { name: '내 PC', path: '', kind: 'computer' },
    ...(favoritesHidden ? [] : favoriteFolderList(quickAccess, specialFolders, preferences.pinned, preferences.hiddenFavorites)
      .filter(folder => !isDriveRoot(folder.path))),
  ], [favoritesHidden, quickAccess, specialFolders, preferences.pinned, preferences.hiddenFavorites]);
  const layoutKey = locations.map(location => `${location.path}\n${location.name}`).join('\n\n');
  const row = locations.slice(0, MAX_IN_ROW);
  const fits = Math.min(fitCount, row.length);
  const overflow = locations.slice(fits);

  // Every row button stays in place (hidden ones keep their width), so positions don't depend on what is hidden.
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const measure = () => {
      const chips = [...bar.querySelectorAll<HTMLElement>('.fe-quick-chip')];
      const width = bar.clientWidth;
      // A background tab is display:none and measures 0 wide. Acting on that hid every button, and the
      // tab came back with an empty row for a frame. Keep what was measured while it was visible.
      if (width === 0) return;
      const last = chips[chips.length - 1];
      // With favorites beyond the row the "more" button is always there and always needs its room.
      const allInRow = Number(bar.dataset.quickTotal) === chips.length;
      // The row shares the toolbar line: it may shrink to make room, but never grows past its own buttons.
      if (last) bar.style.maxWidth = `${last.offsetLeft + last.offsetWidth + (allInRow ? 0 : MORE_SPACE)}px`;
      if (allInRow && (!last || last.offsetLeft + last.offsetWidth <= width)) { setFitCount(Number.MAX_SAFE_INTEGER); return; }
      let count = 0;
      for (const chip of chips) {
        if (chip.offsetLeft + chip.offsetWidth > width - MORE_SPACE) break;
        count++;
      }
      setFitCount(count);
      setMoreLeft(count ? chips[count - 1].offsetLeft + chips[count - 1].offsetWidth + 2 : 0);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [layoutKey, preferences.density]);

  useEffect(() => { if (overflow.length === 0) setMenuOpen(false); }, [overflow.length]);

  useLayoutEffect(() => {
    const menu = menuRef.current, button = moreRef.current;
    if (!menuOpen || !menu || !button) return;
    // Keep the inherited theme/zoom, but escape the pane's overflow clip (same approach as the toolbar panel).
    menu.showPopover();
    const anchor = button.getBoundingClientRect();
    const zoom = anchor.width / button.offsetWidth || 1;
    menu.style.maxHeight = `${Math.max(80, window.innerHeight - 16) / zoom}px`;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(anchor.right - bounds.width, window.innerWidth - bounds.width - 8)) / zoom}px`;
    menu.style.top = `${Math.max(8, Math.min(anchor.bottom + 4, window.innerHeight - bounds.height - 8)) / zoom}px`;
    menu.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !moreRef.current?.contains(target)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Capture phase: Escape closes only this menu, not whatever sits below it.
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
      setMenuOpen(false); moreRef.current?.focus();
    };
    const close = () => setMenuOpen(false);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menuOpen]);

  // A cancelled drag ends on the source only — clear the highlight on any drag completion.
  useEffect(() => {
    const reset = () => setDropTarget(null);
    window.addEventListener('dragend', reset, true);
    window.addEventListener('drop', reset, true);
    return () => { window.removeEventListener('dragend', reset, true); window.removeEventListener('drop', reset, true); };
  }, []);

  const dragOver = useCallback((event: React.DragEvent, path: string) => {
    if (!path || !isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    const op = planDrop(dragSourcePaths(event.dataTransfer), path, isInternalDrag(event.dataTransfer), event);
    event.dataTransfer.dropEffect = op;
    setDropTarget(current => op === 'none' ? (current === path ? null : current) : path);
  }, []);
  const dragLeave = useCallback((event: React.DragEvent, path: string) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setDropTarget(current => current === path ? null : current);
  }, []);
  const drop = useCallback(async (event: React.DragEvent, path: string) => {
    setDropTarget(null);
    if (!path || !isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const internal = isInternalDrag(event.dataTransfer);
    let sources: string[];
    try { sources = await resolveDropPaths(event.dataTransfer); }
    catch (error) { console.warn('QuickLocations: drop failed', error); return; }
    if (!Array.isArray(sources) || sources.length === 0) return;
    const op = planDrop(sources, path, internal, event);
    if (op !== 'none') onDropPaste?.(sources, op, path);
  }, [onDropPaste]);

  const isCurrent = (path: string) => path ? sameWindowsPath(path, currentPath) : !currentPath;
  const icon = (location: SpecialFolder) => location.path ? <SpecialFolderIcon kind={location.kind} size={15} /> : <ComputerIcon />;
  const contextMenu = (event: React.MouseEvent, path: string) => {
    event.preventDefault();
    if (path) showShellContextMenu([path]).catch(() => { /* the native menu is optional */ });
  };

  function handleBarKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('.fe-quick-chip:not([data-overflow]), .fe-quick-more')];
    const index = buttons.indexOf(event.target as HTMLElement);
    if (index < 0) return;
    buttons[index + (event.key === 'ArrowRight' ? 1 : -1)]?.focus({ preventScroll: true });
    event.preventDefault(); event.stopPropagation();
  }
  function handleMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button')];
    const index = items.indexOf(event.target as HTMLElement);
    items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus({ preventScroll: true });
    event.preventDefault(); event.stopPropagation();
  }

  return (
    <div ref={barRef} className="fe-quickbar" role="toolbar" aria-label="주요 위치" data-quick-total={locations.length} onKeyDown={handleBarKeyDown}>
      {row.map((location, index) => {
        const hidden = index >= fits;
        return (
          <button
            key={location.path || 'computer'}
            type="button"
            className={`fe-quick-chip${isCurrent(location.path) ? ' fe-selected' : ''}${dropTarget === location.path && location.path ? ' fe-quick-drop-over' : ''}`}
            data-quick-path={location.path}
            data-overflow={hidden ? 'true' : undefined}
            aria-hidden={hidden || undefined}
            aria-current={isCurrent(location.path) ? 'location' : undefined}
            title={location.path || '내 PC'}
            onClick={() => onNavigate(location.path)}
            onContextMenu={event => contextMenu(event, location.path)}
            onDragEnter={event => dragOver(event, location.path)}
            onDragOver={event => dragOver(event, location.path)}
            onDragLeave={event => dragLeave(event, location.path)}
            onDrop={event => { void drop(event, location.path); }}
          >
            {icon(location)}
            <span className="fe-quick-label">{location.name}</span>
          </button>
        );
      })}
      {overflow.length > 0 && (
        <button ref={moreRef} type="button" className={`fe-quick-more${overflow.some(location => isCurrent(location.path)) ? ' fe-selected' : ''}`}
          aria-label="위치 더 보기" aria-haspopup="menu" aria-expanded={menuOpen} style={{ left: moreLeft }}
          // A tooltip would sit on top of the menu it just opened.
          title={menuOpen ? undefined : `위치 더 보기 (${overflow.length})`}
          onClick={() => setMenuOpen(open => !open)}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m2.5 3 3 3-3 3m4-6 3 3-3 3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      )}
      {menuOpen && overflow.length > 0 && (
        <div ref={menuRef} popover="manual" className="fe-quick-menu" role="menu" aria-label="위치 더 보기" onKeyDown={handleMenuKeyDown}>
          {overflow.map(location => (
            <button key={location.path || 'computer'} type="button" role="menuitem"
              className={`fe-quick-menu-item${isCurrent(location.path) ? ' fe-selected' : ''}`}
              data-quick-path={location.path} title={location.path || '내 PC'}
              onClick={() => { setMenuOpen(false); onNavigate(location.path); }}
              onContextMenu={event => contextMenu(event, location.path)}>
              {icon(location)}
              <span className="fe-quick-label">{location.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
