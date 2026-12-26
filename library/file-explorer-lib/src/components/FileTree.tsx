import { sameWindowsPath, normalizeWindowsPath } from "../../../file-domain/path";
import { isFavoriteTreePath } from '../lib/treeReveal';
import { favoriteFolderList } from '../lib/favoriteFolders';
import { observeDirectoryRead, renamedPath, rebaseDirectoryCache, subscribeDirectoryListings, subscribeRenames } from '../lib/directoryChanges';
import { dragSourcePaths, isFileDrag, isInternalDrag, planDrop, resolveDropPaths } from '../lib/fileDrop';
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import { useExplorerPreferences, getExplorerPreferences, updateExplorerPreferences, removeFavoriteFolder, type TreeSection } from '../lib/explorerPreferences';
import { driveDisplayName, driveIconKind } from '../lib/driveKind';
import { renameErrorMessage, validateFileName } from '../lib/fileName';
import type { DriveInfo, FileEntry, PortableDevice, SpecialFolder } from '../types';
import { getDrives, getParentPath, listSubdirectories, getSpecialFolders, getQuickAccessFolders, QUICK_ACCESS_CHANGED, showShellContextMenu, renameItem, getPortableDevices, openPortableDevice, deviceSignature } from '../hooks/useFileSystem';
import { FolderIcon, DriveIcon, SpecialFolderIcon, PhoneIcon } from '../icons';

interface Props {
  refreshKey?: number;
  currentPath: string;
  onNavigate: (path: string) => void;
  /** Drop-receive callback: dispatched when a file-row drag (carrying our
   *  `application/x-tiles-paths` mime) is released on a tree node. Lets the
   *  user drop into a sibling/ancestor folder without first navigating
   *  there. */
  onDropPaste?: (sources: string[], op: 'copy' | 'move', destination: string) => void;
  /** 숨김 폴더도 보여 줄지 — 목록의 "숨김 파일 표시" 설정과 같은 값. */
  showHidden?: boolean;
}

function getAncestorPaths(path: string): string[] {
  const normalized = path.replace(/\//g, '\\').replace(/\\+$/, '');
  const parts = normalized.split('\\').filter(Boolean);
  const result: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    result.push(i === 0 ? parts[0] + '\\' : parts.slice(0, i + 1).join('\\'));
  }
  return result;
}

function isSelected(nodePath: string, currentPath: string): boolean {
  return sameWindowsPath(nodePath, currentPath);
}

interface NodeProps {
  renamePath: string | null;
  onRenameCommit: (path: string, name: string) => void;
  onRenameCancel: () => void;
  path: string;
  name: string;
  depth: number;
  icon?: React.ReactNode;
  currentPath: string;
  expanded: Set<string>;
  loading: Set<string>;
  dirCache: Map<string, FileEntry[]>;
  showHidden: boolean;
  /** Path that's currently being dragged over (any single node). Single
   *  source of truth lives in FileTree to avoid each node maintaining its
   *  own state — only one node can be the drop target at a time. */
  dropTargetPath: string | null;
  onToggle: (path: string) => void;
  onNavigate: (path: string) => void;
  onContextMenu: (e: React.MouseEvent, path: string) => void;
  onNodeDragOver: (e: React.DragEvent, path: string) => void;
  onNodeDragLeave: (e: React.DragEvent, path: string) => void;
  onNodeDrop: (e: React.DragEvent, path: string) => void;
}

function TreeRenameInput({ path, name, onCommit, onCancel }: { path: string; name: string; onCommit: (path: string, name: string) => void; onCancel: () => void }) {
  const cancelled = useRef(false);
  return <input className="fe-tree-rename-input" defaultValue={name} autoFocus
    onFocus={e => e.currentTarget.select()}
    onClick={e => e.stopPropagation()}
    onBlur={e => { if (!cancelled.current) onCommit(path, e.currentTarget.value); }}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); onCommit(path, e.currentTarget.value); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelled.current = true; onCancel(); }
    }} />;
}

/** Cached children are kept unfiltered so toggling "show hidden" needs no reload. */
function visibleChildren(entries: FileEntry[] | undefined, showHidden: boolean): FileEntry[] | undefined {
  return entries && !showHidden ? entries.filter(entry => !entry.isHidden) : entries;
}

function TreeNode({ renamePath, onRenameCommit, onRenameCancel, path, name, depth, icon, currentPath, expanded, loading, dirCache, showHidden, dropTargetPath, onToggle, onNavigate, onContextMenu, onNodeDragOver, onNodeDragLeave, onNodeDrop }: NodeProps) {
  const children = visibleChildren(dirCache.get(path), showHidden);
  const isExp = expanded.has(path);
  const isLoad = loading.has(path);
  const hasChildren = !children || children.length > 0;
  const isDropOver = dropTargetPath === path;

  return (
    <div className="fe-tree-node-wrap">
      <div
        className={`fe-tree-node${isSelected(path, currentPath) ? ' fe-selected' : ''}${isDropOver ? ' fe-tree-drop-over' : ''}`}
        data-tree-path={path}
        tabIndex={0}
        style={{ paddingLeft: `${depth * 16 + 4}px` }}
        onClick={e => { if (renamePath === path) return; e.currentTarget.focus({ preventScroll: true }); onNavigate(path); }}
        onContextMenu={e => { e.preventDefault(); onContextMenu(e, path); }}
        onDragEnter={e => onNodeDragOver(e, path)}
        onDragOver={e => onNodeDragOver(e, path)}
        onDragLeave={e => onNodeDragLeave(e, path)}
        onDrop={e => onNodeDrop(e, path)}
      >
        <span
          className="fe-tree-toggle"
          onClick={e => { e.stopPropagation(); e.currentTarget.parentElement?.focus({ preventScroll: true }); onToggle(path); }}
        >
          {isLoad ? (
            <svg width="10" height="10" viewBox="0 0 10 10" style={{ animation: 'spin 1s linear infinite' }}>
              <circle cx="5" cy="5" r="4" stroke="currentColor" strokeWidth="1.5" strokeDasharray="18" strokeDashoffset="6" fill="none" />
            </svg>
          ) : isExp ? (
            <svg width="10" height="10" viewBox="0 0 10 10">
              <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
            </svg>
          ) : hasChildren ? (
            <svg width="10" height="10" viewBox="0 0 10 10">
              <path d="M3.5 2l3 3-3 3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
            </svg>
          ) : null}
        </span>
        <span className="fe-tree-icon">
          {icon ?? <FolderIcon size={15} />}
        </span>
        {renamePath === path
          ? <TreeRenameInput path={path} name={name} onCommit={onRenameCommit} onCancel={onRenameCancel} />
          : <span className="fe-tree-label">{name}</span>}
      </div>
      {isExp && children && children.map(child => (
        <TreeNode
          key={child.path}
          renamePath={renamePath}
          onRenameCommit={onRenameCommit}
          onRenameCancel={onRenameCancel}
          path={child.path}
          name={child.name}
          depth={depth + 1}
          currentPath={currentPath}
          expanded={expanded}
          loading={loading}
          dirCache={dirCache}
          showHidden={showHidden}
          dropTargetPath={dropTargetPath}
          onToggle={onToggle}
          onNavigate={onNavigate}
          onContextMenu={onContextMenu}
          onNodeDragOver={onNodeDragOver}
          onNodeDragLeave={onNodeDragLeave}
          onNodeDrop={onNodeDrop}
        />
      ))}
    </div>
  );
}

export default function FileTree({ currentPath, onNavigate, onDropPaste, refreshKey, showHidden = false }: Props) {
  const preferences = useExplorerPreferences();
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  /** Phones/cameras over MTP: listed under 내 PC, opened in Windows Explorer. */
  const [devices, setDevices] = useState<PortableDevice[]>([]);
  const [deviceNotice, setDeviceNotice] = useState<string | null>(null);
  const [specialFolders, setSpecialFolders] = useState<SpecialFolder[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [collapsedSections, setCollapsedSections] = useState<TreeSection[]>(() => [...preferences.collapsedSections]);
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [dirCache, setDirCache] = useState<Map<string, FileEntry[]>>(new Map());
  /** Path of the tree node the user is currently hovering with a row-drag.
   *  Single global state — only one node can be the drop target at a time. */
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const loadedRef = useRef<Set<string>>(new Set());
  const expandedRef = useRef<Set<string>>(new Set());
  const [specialFoldersReady, setSpecialFoldersReady] = useState(false);
  /** Windows Quick Access pins (null until read, or when unreadable → built-in folders). */
  const [quickAccess, setQuickAccess] = useState<SpecialFolder[] | null>(null);
  const favoriteFolders = useMemo(() => favoriteFolderList(quickAccess, specialFolders, preferences.pinned, preferences.hiddenFavorites),
    [quickAccess, specialFolders, preferences.pinned, preferences.hiddenFavorites]);
  const treeRef = useRef<HTMLDivElement>(null);
  const currentPathRef = useRef(currentPath);
  currentPathRef.current = currentPath;
  const pendingReads = useRef(new Set<{ path: string }>());
  const [renamePath, setRenamePath] = useState<string | null>(null);
  const renamePathRef = useRef<string | null>(null);
  const renameCommitting = useRef(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const pendingTreeFocus = useRef<{path:string;previous:string} | null>(null);
  function restoreTreeFocus() {
    const request = pendingTreeFocus.current;
    if (!request) return;
    const {path,previous} = request;
    if (!treeRef.current?.getBoundingClientRect().width) { pendingTreeFocus.current = null; return; }
    const active = document.activeElement;
    if (active && active !== document.body) {
      const node = active.closest<HTMLElement>('.fe-tree-node');
      if (!node || !treeRef.current.contains(node) || ![path, previous].some(candidate => sameWindowsPath(candidate, node.dataset.treePath ?? ''))) { pendingTreeFocus.current = null; return; }
    }
    const node = [...treeRef.current.querySelectorAll<HTMLElement>('.fe-tree-node')]
      .find(node => sameWindowsPath(node.dataset.treePath ?? '', path));
    if (node) { pendingTreeFocus.current = null; node.focus({preventScroll:true}); }
  }
  // A rename can publish before React commits the new node. Keep the request
  // until that commit instead of losing it in a single animation frame.
  useLayoutEffect(restoreTreeFocus);
  const focusPath = (path: string, previous = path) => {
    pendingTreeFocus.current = {path,previous};
    requestAnimationFrame(restoreTreeFocus);
  };

  const cancelRename = () => {
    const path = renamePathRef.current;
    renamePathRef.current = null;
    setRenamePath(null);
    setRenameError(null);
    if (path) focusPath(path);
  };

  const commitRename = async (path: string, name: string) => {
    if (renameCommitting.current || renamePathRef.current !== path) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === path.replace(/[/\\]+$/, '').split(/[/\\]/).pop()) { cancelRename(); return; }
    const invalid = validateFileName(trimmed);
    if (invalid) {
      // Keep the input (and the typed text) so the name can be corrected.
      setRenameError(invalid);
      requestAnimationFrame(() => treeRef.current?.querySelector<HTMLInputElement>('.fe-tree-rename-input')?.focus());
      return;
    }
    renameCommitting.current = true;
    try {
      const next = await renameItem(path, trimmed);
      renamePathRef.current = null;
      setRenamePath(null);
      setRenameError(null);
      focusPath(next, path);
    } catch (error) {
      setRenameError(renameErrorMessage(path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || path, String(error)));
      requestAnimationFrame(() => {
        const input = treeRef.current?.querySelector<HTMLInputElement>('.fe-tree-rename-input');
        if (input && (document.activeElement === document.body || document.activeElement === input)) input.focus();
      });
    } finally { renameCommitting.current = false; }
  };

  useEffect(() => subscribeRenames(change => {
    const {pinned, hiddenFavorites} = getExplorerPreferences();
    const rebased = pinned.map(item => {
      const path = renamedPath(item.path, change);
      return path === item.path ? item : {...item,path,name:sameWindowsPath(item.path,change.oldPath) ? path.split(/[/\\]/).pop()! : item.name};
    });
    const hidden = hiddenFavorites.map(path => normalizeWindowsPath(renamedPath(path, change)));
    if (rebased.some((item,index) => item !== pinned[index]) || hidden.some((path,index) => path !== hiddenFavorites[index])) {
      updateExplorerPreferences({pinned:rebased, hiddenFavorites:hidden});
    }
    for (const read of pendingReads.current) read.path = renamedPath(read.path, change);
    const focus = document.activeElement?.closest<HTMLElement>('.fe-tree-node');
    const oldFocus = focus && treeRef.current?.contains(focus) ? focus.dataset.treePath : undefined;
    loadedRef.current = new Set([...loadedRef.current].map(path => renamedPath(path, change)));
    expandedRef.current = new Set([...expandedRef.current].map(path => renamedPath(path, change)));
    setExpanded(new Set(expandedRef.current));
    setDirCache(previous => rebaseDirectoryCache(previous, change));
    if (oldFocus) focusPath(renamedPath(oldFocus, change), oldFocus);
  }), []);

  useEffect(() => subscribeDirectoryListings(({ path, entries }) => {
    const requested = [...pendingReads.current].some(read => sameWindowsPath(read.path, path));
    const current = currentPathRef.current;
    setDirCache(previous => {
      const cached = [...previous.keys()].find(candidate => sameWindowsPath(candidate, path));
      const interested = cached || sameWindowsPath(current, path)
        || getAncestorPaths(current).some(candidate => sameWindowsPath(candidate, path)) || requested;
      if (!interested) return previous;
      const key = cached ?? path.replace(/\//g, '\\');
      loadedRef.current.add(key);
      const dirs = entries.filter(entry => entry.isDir);
      const old = previous.get(key);
      if (old?.length === dirs.length && old.every((entry, index) => entry.name === dirs[index].name && sameWindowsPath(entry.path, dirs[index].path))) return previous;
      return new Map(previous).set(key, dirs);
    });
  }), []);

  // The highlight follows the same rule as the drop (planDrop): no ring on the
  // folder the items already live in, or on a dragged folder / its children.
  const handleNodeDragOver = useCallback((e: React.DragEvent, path: string) => {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    const op = planDrop(dragSourcePaths(e.dataTransfer), path, isInternalDrag(e.dataTransfer), e);
    e.dataTransfer.dropEffect = op;
    setDropTargetPath(cur => op === 'none' ? (cur === path ? null : cur) : path);
  }, []);
  const handleNodeDragLeave = useCallback((e: React.DragEvent, path: string) => {
    // Moving onto the node's own label/icon fires dragleave on the node; only a
    // real exit clears it (no flicker while crossing child elements).
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    setDropTargetPath((cur) => (cur === path ? null : cur));
  }, []);
  // A cancelled drag ends with `dragend` on the source only — never a
  // dragleave here — so clear the highlight on any drag completion.
  useEffect(() => {
    const reset = () => setDropTargetPath(null);
    window.addEventListener('dragend', reset, true);
    window.addEventListener('drop', reset, true);
    return () => {
      window.removeEventListener('dragend', reset, true);
      window.removeEventListener('drop', reset, true);
    };
  }, []);
  const handleNodeDrop = useCallback(async (e: React.DragEvent, destPath: string) => {
    setDropTargetPath(null);
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    const internal = isInternalDrag(e.dataTransfer);
    let sources: string[];
    try { sources = await resolveDropPaths(e.dataTransfer); }
    catch (error) { setRenameError(String(error)); return; }
    if (!Array.isArray(sources) || sources.length === 0) return;
    // Same folder / into itself = no-op; same rules as FileList and the dragover cursor.
    const op = planDrop(sources, destPath, internal, e);
    if (op === 'none') return;
    onDropPaste?.(sources, op, destPath);
  }, [onDropPaste]);

  useEffect(() => {
    getDrives().then(setDrives);
    let disposed = false;
    // Favorites mirror Windows Quick Access; re-read when the window regains focus (pins may
    // have changed in Explorer) and after an in-app shell pin/unpin.
    const readQuickAccess = () => getQuickAccessFolders().then(folders => {
      if (!disposed) setQuickAccess(prev => folders && prev && folders.length === prev.length
        && folders.every((folder, index) => folder.path === prev[index].path && folder.name === prev[index].name) ? prev : folders);
    });
    Promise.allSettled([
      getSpecialFolders().then(setSpecialFolders).catch(err => console.warn('FileTree: favorites unavailable', err)),
      readQuickAccess(),
    ]).then(() => { if (!disposed) setSpecialFoldersReady(true); });
    window.addEventListener('focus', readQuickAccess);
    window.addEventListener(QUICK_ACCESS_CHANGED, readQuickAccess);
    return () => {
      disposed = true;
      window.removeEventListener('focus', readQuickAccess);
      window.removeEventListener(QUICK_ACCESS_CHANGED, readQuickAccess);
    };
  }, []);

  // Drives and phones come and go (USB). A cheap signature is polled; the lists are
  // re-read only when it changes.
  useEffect(() => {
    let disposed = false;
    let last: string | null = null;
    const sameDevices = (a: PortableDevice[], b: PortableDevice[]) => a.length === b.length && a.every((d, i) => d.id === b[i].id && d.name === b[i].name);
    const readDevices = () => getPortableDevices().then(next => { if (!disposed) setDevices(prev => sameDevices(prev, next) ? prev : next); });
    const check = async () => {
      const signature = await deviceSignature();
      if (disposed || signature === last) return;
      const first = last === null;
      last = signature;
      if (!first) getDrives().then(next => { if (!disposed) setDrives(next); }).catch(() => {});
      void readDevices();
    };
    void check();
    const timer = window.setInterval(check, 3000);
    // MTP names can appear a moment after the device interface; re-read on focus as well.
    const onFocus = () => { void readDevices(); };
    window.addEventListener('focus', onFocus);
    return () => { disposed = true; window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, []);

  useEffect(() => {
    if (!deviceNotice) return;
    const timer = window.setTimeout(() => setDeviceNotice(null), 8000);
    return () => window.clearTimeout(timer);
  }, [deviceNotice]);

  const openDevice = useCallback((device: PortableDevice) => {
    openPortableDevice(device.id)
      .then(() => setDeviceNotice(`'${device.name}'을(를) Windows 탐색기에서 열었습니다. 휴대폰 파일은 앱에서 바로 열 수 없으니 탐색기에서 PC로 복사해 사용하세요.`))
      .catch(error => setDeviceNotice(String(error)));
  }, []);

  const loadPath = useCallback(async (path: string, force = false) => {
    if (!force && loadedRef.current.has(path)) return path;
    const read = { path };
    pendingReads.current.add(read);
    setLoading(prev => new Set(prev).add(path));
    try {
      // 하위 폴더만 요청 — 트리는 디렉터리만 쓰는데 전체 목록을 받아 거르면
      // 파일이 수천 개인 폴더(특히 NAS)에서 IPC 페이로드가 그만큼 커진다.
      return (await observeDirectoryRead(path, listSubdirectories)).path;
    } catch (err) {
      // Permission denied / drive removed / network share down — log so
      // we can see WHY a tree node refuses to expand. Cache an empty list
      // either way so the toggle doesn't keep spinning.
      console.warn(`FileTree: failed to list "${path}":`, err);
      return path;
    } finally {
      pendingReads.current.delete(read);
      setLoading(prev => { const s = new Set(prev); s.delete(path); return s; });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!specialFoldersReady || isFavoriteTreePath(currentPath, favoriteFolders)) return;
    async function expand() {
      const ancestors = getAncestorPaths(currentPath);
      // 조상 폴더를 직렬(await 루프)이 아니라 병렬로 로드한다. 깊은 경로의 첫
      // 진입에서 N번의 listDirectory IPC 왕복이 순차로 쌓여 첫 로딩이 느려지던
      // 문제를 제거한다. loadPath 는 loadedRef 캐시 가드가 있어 병렬 호출이
      // 안전하고 멱등하다. 로드 후 한 번에 펼친다(setExpanded 도 1회로 감소).
      const loaded = await Promise.all(ancestors.map((p, index) => loadPath(p, index === ancestors.length - 1)));
      if (cancelled) return;
      for (const p of loaded) expandedRef.current.add(p);
      setExpanded(new Set(expandedRef.current));
    }
    expand();
    return () => { cancelled = true; };
  }, [currentPath, loadPath, favoriteFolders, specialFoldersReady]);

  useEffect(() => {
    if (!refreshKey) return;
    for (const path of expandedRef.current) void loadPath(path, true);
  }, [refreshKey, loadPath]);

  // Shell verbs (delete, rename, new folder…) change the tree; reload the
  // node and its parent once the action has had a moment to complete.
  const handleContextMenu = useCallback((_e: React.MouseEvent, path: string) => {
    showShellContextMenu([path])
      .then(async acted => {
        if (!acted) return;
        await new Promise(resolve => setTimeout(resolve, 400));
        const parent = await getParentPath(path).catch(() => null);
        for (const target of [parent, path]) {
          const cached = target ? [...loadedRef.current].find(candidate => sameWindowsPath(candidate, target)) : undefined;
          if (cached) void loadPath(cached, true);
        }
        if (!parent) getDrives().then(setDrives).catch(() => {});
      })
      .catch(() => {/* ignore if native fails */});
  }, [loadPath]);

  const toggle = useCallback(async (path: string) => {
    const isCurrentlyExpanded = expandedRef.current.has(path);
    if (isCurrentlyExpanded) {
      expandedRef.current.delete(path);
      setExpanded(new Set(expandedRef.current));
      return;
    }
    const loaded = await loadPath(path);
    expandedRef.current.add(loaded);
    setExpanded(new Set(expandedRef.current));
  }, [loadPath]);

  function handleTreeKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const node = (e.target as HTMLElement).closest<HTMLElement>('.fe-tree-node');
    if (!node || !e.currentTarget.contains(node)) return;
    const nodes = [...e.currentTarget.querySelectorAll<HTMLElement>('.fe-tree-node')];
    const index = nodes.indexOf(node);
    const focus = (target?: HTMLElement | null) => {
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    };
    const path = node.dataset.treePath;
    if (!path) {
      // Portable devices have no path; they still take part in up/down movement.
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      focus(nodes[index + (e.key === 'ArrowDown' ? 1 : -1)]);
      e.preventDefault(); e.stopPropagation();
      return;
    }
    if (e.key === 'F2' && !node.dataset.treeFavorite && !/^[a-z]:[/\\]?$/i.test(path)) {
      renamePathRef.current = path;
      setRenamePath(path);
      setRenameError(null);
    }
    else if (e.key === 'ArrowDown') focus(nodes[index + 1]);
    else if (e.key === 'ArrowUp') focus(nodes[index - 1]);
    else if (e.key === 'ArrowRight' && !node.dataset.treeFavorite) {
      if (!expandedRef.current.has(path) && visibleChildren(dirCache.get(path), showHidden)?.length !== 0) void toggle(path);
      else focus(node.parentElement?.querySelector<HTMLElement>(':scope > .fe-tree-node-wrap > .fe-tree-node'));
    } else if (e.key === 'ArrowLeft' && !node.dataset.treeFavorite) {
      if (expandedRef.current.has(path)) void toggle(path);
      else focus(node.parentElement?.parentElement?.querySelector<HTMLElement>(':scope > .fe-tree-node'));
    } else if (e.key === 'Enter') {
      onNavigate(path);
    }
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const sectionHeader = (id: TreeSection, label: string) => {
    const expanded = !collapsedSections.includes(id);
    const setExpanded = (show: boolean) => setCollapsedSections(previous => show
      ? previous.filter(value => value !== id)
      : [...new Set([...previous, id])]);
    return <div className="fe-tree-section-header"><button className="fe-tree-section-toggle" data-section={id}
      aria-label={`${label} ${expanded ? '접기' : '펼치기'}`} aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)} onKeyDown={event => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault(); event.stopPropagation(); setExpanded(event.key === 'ArrowRight');
        }
      }}>
      <svg className="fe-tree-section-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m4 2 4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      <span>{label}</span>
    </button></div>;
  };
  return (
    <div ref={treeRef} className="fe-tree" onKeyDown={handleTreeKeyDown}>
      {renameError && <div role="alert" style={{ padding: '4px 8px', color: 'var(--w-danger, #dc2626)' }}>{renameError}</div>}
      {deviceNotice && <div role="status" className="fe-tree-notice" onClick={() => setDeviceNotice(null)}>{deviceNotice}</div>}
      {!preferences.hiddenSections.includes('favorites') && (
        <>
          {sectionHeader('favorites', '즐겨찾기')}
          {!collapsedSections.includes('favorites') && favoriteFolders.map(sf => (
            <div
              key={sf.path}
              className={`fe-tree-node${isSelected(sf.path, currentPath) ? ' fe-selected' : ''}${dropTargetPath === sf.path ? ' fe-tree-drop-over' : ''}`}
              data-tree-path={sf.path}
              data-tree-favorite="true"
              tabIndex={0}
              style={{ paddingLeft: '4px' }}
              onClick={e => {
                e.currentTarget.focus({ preventScroll: true });
                onNavigate(sf.path);
              }}
              onContextMenu={e => { e.preventDefault(); handleContextMenu(e, sf.path); }}
              onDragEnter={e => handleNodeDragOver(e, sf.path)}
              onDragOver={e => handleNodeDragOver(e, sf.path)}
              onDragLeave={e => handleNodeDragLeave(e, sf.path)}
              onDrop={e => handleNodeDrop(e, sf.path)}
            >
              <span className="fe-tree-toggle" />
              <span className="fe-tree-icon">
                <SpecialFolderIcon kind={sf.kind} size={15} />
              </span>
              <span className="fe-tree-label">{sf.name}</span>
              <button className="fe-unpin" title="즐겨찾기에서 제거" aria-label={`${sf.name} 즐겨찾기에서 제거`}
                onKeyDown={event => event.stopPropagation()} onClick={event => {
                  event.stopPropagation();
                  treeRef.current?.querySelector<HTMLElement>('[data-section="favorites"]')?.focus({preventScroll:true});
                  removeFavoriteFolder(sf.path);
                }}><svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m3 3 6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg></button>
            </div>
          ))}
          {!collapsedSections.includes('favorites') && favoriteFolders.length === 0 && <div className="fe-favorites-actions">즐겨찾기가 없습니다.</div>}
        </>
      )}
      {(['drives', 'cloud', 'network'] as const).map(section => {
        const grouped = drives.filter(drive => {
          const kind = driveIconKind(drive);
          return section === 'cloud' ? kind === 'google-drive' : section === 'network' ? kind === 'network' : kind !== 'google-drive' && kind !== 'network';
        });
        const sectionDevices = section === 'drives' ? devices : [];
        if (preferences.hiddenSections.includes(section) || grouped.length + sectionDevices.length === 0) return null;
        return (
        <div key={section} className="fe-tree-section">
          {sectionHeader(section, section === 'cloud' ? '클라우드' : section === 'network' ? '네트워크' : '내 PC')}
          {!collapsedSections.includes(section) && grouped.map(drive => (
            <TreeNode
              key={drive.path}
              renamePath={renamePath}
              onRenameCommit={commitRename}
              onRenameCancel={cancelRename}
              path={drive.path}
              name={driveDisplayName(drive)}
              depth={0}
              icon={<DriveIcon size={15} driveType={drive.driveType} label={drive.label} />}
              currentPath={currentPath}
              expanded={expanded}
              loading={loading}
              dirCache={dirCache}
              showHidden={showHidden}
              dropTargetPath={dropTargetPath}
              onToggle={toggle}
              onNavigate={onNavigate}
              onContextMenu={handleContextMenu}
              onNodeDragOver={handleNodeDragOver}
              onNodeDragLeave={handleNodeDragLeave}
              onNodeDrop={handleNodeDrop}
            />
          ))}
          {!collapsedSections.includes(section) && sectionDevices.map(device => (
            <div key={device.id} className="fe-tree-node" data-tree-device={device.name} tabIndex={0}
              style={{ paddingLeft: '4px' }} title="Windows 탐색기에서 열기"
              onClick={e => { e.currentTarget.focus({ preventScroll: true }); openDevice(device); }}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openDevice(device); } }}
              onContextMenu={e => e.preventDefault()}>
              <span className="fe-tree-toggle" />
              <span className="fe-tree-icon"><PhoneIcon size={15} /></span>
              <span className="fe-tree-label">{device.name}</span>
            </div>
          ))}
        </div>
      ); })}
    </div>
  );
}
