import { thumbnailRevision, subscribeThumbnails } from '../../../file-domain/thumbnailRefresh';
import { fileDisplayName } from '../lib/displayName';
import { EXPLORER_THUMBNAIL_EXTS as IMAGE_EXTS, VIDEO_EXTS } from "../../../file-domain/formats";
import { sameWindowsPath } from "../../../file-domain/path";
import { useExplorerPreferences } from '../lib/explorerPreferences';
import { GRID_PAD, ICON_GAP, fittingIconSize, iconCellWidth, stepIconZoom, thumbnailWidth } from '../lib/iconZoom';
import { fitColumn, resizeColumn, rowWidth, type ColWidths, type ColumnKey } from '../lib/columnResize';
import { trackRightDrag } from '../lib/rightDrag';
import {
  useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback,
  forwardRef, useImperativeHandle, memo,
} from 'react';
import { useVirtualizer, observeElementRect, measureElement } from '@tanstack/react-virtual';
import { convertFileSrc } from '@tauri-apps/api/core';
import { dragSourcePaths, isFileDrag, isInternalDrag, planDrop, resolveDropPaths, setHtmlDragSources, supportsNativeFileDrag, startNativeFileDrag } from '../lib/fileDrop';
import type { FileEntry, SortField, SortDir } from '../types';
import { isAlreadyExistsError, isNotFoundError, renameErrorMessage, validateFileName } from '../lib/fileName';
import { josa } from '../lib/korean';
import { showMessage } from '../lib/messageBox';
import useSortPrefs from '../lib/sortStore';
import {
  listDirectory, deleteItems, recycleItems, renameItem, createFolder, openItem,
  showShellContextMenu, showShellBackgroundMenu,
  getDrives, thisPcEntries, dirSignature, getDriveCapacity, connectNetworkShare,
  shellRightDrop, type DriveCapacity,
} from '../hooks/useFileSystem';
import { ConfirmDialog, CredentialDialog, PropertiesDialog } from './Dialog';
import { focusVisibility, lastInputOrigin, type InputOrigin } from '../lib/focusOrigin';
import FolderSizeRows from './FolderSizeRows';
import { FolderIcon, FileIcon, DriveIcon } from '../icons';

// A hidden tab (display:none) reports a 0x0 scroll element. Ignoring that keeps the
// rendered rows, so showing the tab again doesn't paint an empty list for a frame.
// Has a key or pointer been pressed in this window yet? Until then a script's focus is drawn by Chromium as
// keyboard focus, so the list showed its focus outline right after startup, and only then. (WebView2 reports
// navigator.userActivation as already active at launch, so it cannot tell.)
let inputSeen = false;
if (typeof window !== 'undefined') {
  const seen = () => { inputSeen = true; };
  window.addEventListener('keydown', seen, { capture: true, once: true });
  window.addEventListener('pointerdown', seen, { capture: true, once: true });
}

const observeShownRect: typeof observeElementRect = (instance, cb) =>
  observeElementRect(instance, rect => { if (rect.width > 0 || rect.height > 0) cb(rect); });
// The same goes for the rows: hidden, each one measures 0 high. Taking that as its size put every row at
// the top (and rendered the whole folder, since nothing took up space), so the tab came back with all
// names drawn over the first row for a frame. A row that measures 0 keeps the size it had.
const measureShownRow: typeof measureElement = (element, entry, instance) => {
  const size = measureElement(element, entry, instance);
  if (size > 0) return size;
  const index = instance.indexFromElement(element);
  return instance.measurementsCache[index]?.size ?? instance.options.estimateSize(index);
};


// 빈 영역(아이템이 없는 '텍스트 없는 부분') 클릭 판정 — Windows 탐색기처럼 파일
// 영역의 빈 곳을 클릭하면 선택 해제 / 배경 메뉴로 동작시키기 위함. 클릭 대상이
// 어느 뷰의 아이템 루트(행·타일·아이콘 셀)에도 속하지 않으면 빈 곳으로 본다 —
// `e.target === scrollRef` 정확 일치보다 견고(가상 스페이서 div, 그리드 행 여백,
// 마지막 줄 우측 빈칸, 하단 패딩까지 모두 빈 영역으로 인식).
const ITEM_ROOT_SELECTOR =
  '.fe-list-row, .fe-list-virtual-row, .fe-tile-card, .fe-icon-cell';
function isEmptyAreaClick(e: React.MouseEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !t || !t.closest(ITEM_ROOT_SELECTOR);
}



export type ViewMode = 'details' | 'list' | 'icons' | 'tiles';

interface Props {
  path: string;
  showHidden?: boolean;
  onNavigate: (path: string) => void;
  onGoUp?: () => void;
  /** Backspace — Windows 탐색기처럼 히스토리 뒤로. 없으면 onGoUp 으로 대체. */
  onGoBack?: () => void;
  /** 보고 있던 폴더가 외부에서 삭제·이름 변경되어 사라졌을 때. 호스트가 가장
   *  가까운 상위 폴더로 옮긴다. 없으면 목록에 오류 상태를 보여 준다. */
  onDirectoryMissing?: (path: string) => void;
  onFileOpen?: (path: string) => void;
  clipboard: { paths: string[]; mode: 'copy' | 'cut' } | null;
  onClipboardChange: (cb: { paths: string[]; mode: 'copy' | 'cut' } | null) => void;
  onSelectionChange: (entries: FileEntry[]) => void;
  onPasteRequest: () => void;
  /** Receive an intra-app drop (rows dragged from another folder pane). */
  onDropPaste?: (sources: string[], op: 'copy' | 'move', destination: string) => void;
  onEntriesChange?: (count: number) => void;
  /** Reports the count of entries visible after the filter is applied. */
  onFilteredCountChange?: (count: number) => void;
  refreshKey?: number;
  selectPath?: string | null;
  onSelectApplied?: () => void;
  /** Select (and focus the first of) these pasted items in `folder` once a listing loaded for a
   *  `refreshKey` ≥ `afterRefresh` is shown, so the stale pre-paste listing can't decide "not found". */
  selectAfterPaste?: { folder: string; paths: string[]; afterRefresh: number } | null;
  onSelectAfterPasteApplied?: () => void;
  /** Controlled view-mode. Defaults to 'details' if omitted (back-compat). */
  viewMode?: ViewMode;
  focusOnPathChange?: boolean;
  onViewModeChange?: (mode: ViewMode) => void;
  /** F1: Case-insensitive substring filter applied to entry names. */
  filterText?: string;
  /** Ref to the .fe-file-list container div — passed from FileExplorer so
   *  the Toolbar filter-clear button can return focus to the list. */
  listBodyRef?: React.RefObject<HTMLDivElement | null>;
}

export interface FileListRef {
  refresh: () => void;
  newFolder: () => void;
  deleteSelected: () => void;
  renameSelected: () => void;
}

function formatSize(bytes: number): string {
  if (bytes === 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

function formatDate(ts: number | null | undefined): string {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  // Fixed-width zero-padded format so every row's date occupies the same
  // width and aligns cleanly (YYYY-MM-DD HH:MM, 24h).
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function SortIcon({ field, currentField, dir }: { field: SortField; currentField: SortField; dir: SortDir }) {
  // Match Windows Explorer: filled triangles for active column, neutral
  // double-chevron for inactive (very dim by default; CSS brightens it on
  // header hover so users still see the sort affordance).
  if (field !== currentField) {
    return <span className="fe-sort-icon fe-sort-none" aria-hidden="true">⇅</span>;
  }
  return (
    <span className="fe-sort-icon fe-sort-active" aria-label={dir === 'asc' ? '오름차순' : '내림차순'}>
      {dir === 'asc' ? '▲' : '▼'}
    </span>
  );
}

/** Startup timeline: the first folder listing shown in this page (read by scripts/perf-native.mjs). */
let firstRowsMarked = false;

const FileList = forwardRef<FileListRef, Props>(function FileList(
  {
    path, showHidden = false, onNavigate, onGoUp, onGoBack, onDirectoryMissing, onFileOpen,
    clipboard, onClipboardChange, onSelectionChange, onEntriesChange,
    onFilteredCountChange, onPasteRequest,
    onDropPaste, refreshKey, selectPath, onSelectApplied, selectAfterPaste, onSelectAfterPasteApplied, viewMode = 'details', onViewModeChange,
    filterText = '', listBodyRef, focusOnPathChange = true,
  },
  ref
) {
  const {density, showExtensions} = useExplorerPreferences();
  const densityRef = useRef(density);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  // `entries` may still belong to the previous directory for one render after
  // `path` changes. A pending parent-selection must wait for this path's load.
  const [loadedPath, setLoadedPath] = useState<string | null>(null);
  useEffect(() => {
    if (firstRowsMarked || loadedPath === null || entries.length === 0) return;
    firstRowsMarked = true;
    performance.mark('explorer:first-rows');
  }, [loadedPath, entries]);
  const loadRequestRef = useRef(0);
  // Per-pane, bounded snapshots bridge history navigation until fresh IO finishes.
  const directorySnapshotsRef = useRef(new Map<string, FileEntry[]>());
  const directoryScrollRef = useRef(new Map<string, number>());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sortPrefs, setSortPrefs] = useSortPrefs();
  const sortField = sortPrefs.field;
  const sortDir = sortPrefs.dir;
  // F5: UNC credential dialog state.
  const [credentialServer, setCredentialServer] = useState<string | null>(null);
  // Tracks the path at the time the credential dialog was opened. If the path
  // changes before the dialog is dismissed (e.g. user navigates away), we
  // don't re-prompt.
  const credentialPathRef = useRef<string | null>(null);
  // F3: Per-drive capacity cache for the "내 PC" view.
  const [driveCapacities, setDriveCapacities] = useState<Map<string, DriveCapacity>>(new Map());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lastSelected, setLastSelected] = useState<string | null>(null);
  /** The "moving end" of an active Shift+Arrow range. Distinct from the fixed
   *  anchor (`lastSelected`). On a plain click/arrow both are set together;
   *  on Shift+Arrow only the cursor moves while the anchor stays fixed — this
   *  gives Windows Explorer's correct extend/shrink range behaviour. */
  const [selCursor, setSelCursor] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [rowHeight, setRowHeight] = useState(density === 'compact' ? 24 : 28);
  useEffect(() => {
    if (densityRef.current === density) return;
    densityRef.current = density;
    setRowHeight(value => Math.max(20, Math.min(128, value + (density === 'compact' ? -4 : 4))));
  }, [density]);
  const [iconZoomSize, setIconZoomSize] = useState(32);
  const iconZoomRef = useRef(iconZoomSize);
  iconZoomRef.current = iconZoomSize;
  const wheelDeltaRef = useRef(0);
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const [colWidths, setColWidths] = useState<ColWidths>({ name: null, size: 90, type: 80, date: 172 });
  /** Details header: its cells follow the list's sideways scroll (`--fe-scroll-x`). */
  const headerRef = useRef<HTMLDivElement>(null);
  const [propertiesEntry, setPropertiesEntry] = useState<FileEntry | null>(null);
  const closeProperties = useCallback(() => setPropertiesEntry(null), []);
  /** Drive capacity snapshot, populated asynchronously when `propertiesEntry`
   *  is a drive path. Null while loading or for non-drive entries. */
  const [driveCapacity, setDriveCapacity] = useState<DriveCapacity | null>(null);
  /** Marquee (rubber-band) selection rectangle, in scroll-CONTENT coords
   *  (i.e. relative to the scrollable wrapper, including scrollTop). `null`
   *  when no drag is in progress. List mode only — icon mode is unaffected. */
  const [marquee, setMarquee] = useState<
    { x1: number; y1: number; x2: number; y2: number } | null
  >(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  /** Scroll containers for the grid (tiles / icons) virtualizers. */
  const tilesScrollRef = useRef<HTMLDivElement>(null);
  const iconsScrollRef = useRef<HTMLDivElement>(null);
  /** Measured inner width of the active grid scroll container — drives
   *  columnsPerRow. Updated by a ResizeObserver; starts at 800 so the
   *  initial render never produces 0 columns. */
  const [tilesContainerWidth, setTilesContainerWidth] = useState(800);
  const [iconsContainerWidth, setIconsContainerWidth] = useState(800);
  const selectedRef = useRef<Set<string>>(selected);
  selectedRef.current = selected;
  const lastSelectedRef = useRef<string | null>(lastSelected);
  lastSelectedRef.current = lastSelected;
  const sortedRef = useRef<typeof sorted>([] as typeof sorted);
  /** Ref-mirror of `renamingPath` so the polling tick (a closure that
   *  captures stale state) can short-circuit `setEntries` while a row is
   *  being renamed. Otherwise an entries swap could yank the rename input
   *  out mid-typing. */
  const renamingPathRef = useRef<string | null>(null);
  renamingPathRef.current = renamingPath;
  // renameValue/entries 의 ref 미러 — commitRename 을 안정적(useCallback) 식별자로
  // 만들기 위해 상태를 deps 가 아니라 ref 로 읽는다(행 memo 보존용).
  const renameValueRef = useRef(renameValue);
  renameValueRef.current = renameValue;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  // 타입-어헤드(Windows식): 목록 포커스 상태에서 글자를 치면 그 접두사로 시작하는
  // 파일로 점프. buf 는 연속 입력을 누적하고 마지막 입력 ~700ms 후 리셋된다.
  const typeAheadRef = useRef<{ buf: string; timer: ReturnType<typeof setTimeout> | null }>({ buf: '', timer: null });
  const colWidthsRef = useRef<ColWidths>(colWidths);
  colWidthsRef.current = colWidths;
  const pathRef = useRef(path);
  pathRef.current = path;
  const directoryMissingRef = useRef(onDirectoryMissing);
  directoryMissingRef.current = onDirectoryMissing;
  const appliedSelectRef = useRef<string | null>(null);
  /** True once a marquee drag has moved past the start point — used to
   *  suppress the parent's click-to-clear handler that would otherwise
   *  reset the just-built selection on mouseup. */
  const marqueeDraggedRef = useRef(false);
  /** Pending delete confirmation. `null` = no dialog open. `permanent` toggles
   *  the destination: Recycle Bin vs `delete_items` (unrecoverable). */
  const [deleteRequest, setDeleteRequest] = useState<{
    paths: string[];
    permanent: boolean;
  } | null>(null);
  /** Path to focus right after a delete completes. Computed pre-delete from
   *  the still-loaded `sorted` array, then consumed by an effect that fires
   *  once the post-delete `load()` settles. Mirrors Windows Explorer: the
   *  next item below the highest deleted row becomes the new selection;
   *  failing that, the item above the lowest deleted row. */
  const postDeleteFocusRef = useRef<string | null>(null);
  /** What started the action postDeleteFocusRef finishes (delete, rename, new folder): a mouse-started one gives
   *  the list focus without the keyboard outline even if it ended with Enter (see lib/focusOrigin). */
  const postFocusOriginRef = useRef<InputOrigin>('keyboard');
  /** What started the open inline rename (F2 or a toolbar button / shell menu). */
  const renameOriginRef = useRef<InputOrigin>('keyboard');
  /** Drag-drop receive state — toggled when a row drag with our custom mime
   *  enters/leaves this pane. We track a depth counter because `dragenter`
   *  fires every time the cursor crosses into a child element (rows,
   *  virtualizer wrapper, etc.); a naive bool would flicker. */
  const [isDropOver, setIsDropOver] = useState(false);
  const nativeCandidateRef = useRef<{ entry: FileEntry; x: number; y: number } | null>(null);
  const nativeDraggingRef = useRef(false);
  const dropFolderRef = useRef<HTMLElement | null>(null);
  const dropDepthRef = useRef(0);

  // Icons mode has its own size; zooming it must not enlarge details rows.
  // Details mode: classic column listing with virtualizer.
  // List mode: multi-column compact (small icon + name only) — packs the
  // most entries per pixel, ideal for narrow tile panes.
  // Tiles mode: card layout, icon-left + name + size/type on two lines.
  const isIconMode = viewMode === 'icons';
  const isListMode = viewMode === 'list';
  const isTilesMode = viewMode === 'tiles';
  // The chosen zoom is kept; what is drawn is the largest size up to it that fits in the pane.
  const iconSize = isIconMode
    ? (onViewModeChange ? fittingIconSize(iconZoomSize, iconsContainerWidth) : Math.min(Math.max(rowHeight - 28, 32), 80))
    : 16;

  // Restore a visited directory before paint; never show the previous path's rows.
  useLayoutEffect(() => {
    const snapshot = directorySnapshotsRef.current.get(path);
    setEntries(snapshot ?? []);
    setLoadedPath(snapshot ? path : null);
    setSelected(new Set());
    setLastSelected(null);
    setSelCursor(null);
    setRenamingPath(null);
    appliedSelectRef.current = null; // Reset so next selectPath will be applied
    rangeBaseRef.current = null;
    // F5: Reset credential gate on navigation so a new path can re-prompt.
    credentialPathRef.current = null;
    setCredentialServer(null);
  }, [path]);

  /** Resolves once this request's listing (or error) has been applied, so
   *  callers such as new-folder can act on the refreshed entries. */
  const load = useCallback((): Promise<void> => {
    const requestId = ++loadRequestRef.current;
    setLoading(true);
    setError(null);
    if (!path) {
      // Synthetic "내 PC" view — the drives only, as "장치 및 드라이브" in Windows This PC.
      setDriveCapacities(new Map()); // reset stale caps on refresh
      return getDrives()
        .then(drives => {
          if (requestId !== loadRequestRef.current) return;
          setEntries(thisPcEntries(drives));
          setLoadedPath(path);
          // F3: Fetch capacity for each drive in parallel after listing.
          drives.forEach(d => {
            getDriveCapacity(d.path)
              .then(cap => setDriveCapacities(prev => new Map(prev).set(d.path, cap)))
              .catch(() => { /* drive not ready — skip */ });
          });
        })
        .catch((e) => { if (requestId === loadRequestRef.current) setError(String(e)); })
        .finally(() => { if (requestId === loadRequestRef.current) setLoading(false); });
    }
    return listDirectory(path)
      .then(next => {
        if (requestId !== loadRequestRef.current) return;
        const snapshots = directorySnapshotsRef.current;
        snapshots.delete(path);
        snapshots.set(path, next);
        if (snapshots.size > 8) snapshots.delete(snapshots.keys().next().value!);
        setEntries(next);
        setLoadedPath(path);
      })
      .catch(err => {
        if (requestId !== loadRequestRef.current) return;
        const msg = String(err);
        // F5: Detect UNC auth failures and prompt for credentials.
        if (
          path.startsWith('\\\\') &&
          /(os error (5|1326|86)|access|denied|로그온|암호|거부)/i.test(msg) &&
          credentialPathRef.current !== path
        ) {
          // Extract \\server from the UNC path.
          const serverMatch = path.match(/^(\\\\[^\\]+)/);
          const server = serverMatch ? serverMatch[1] : path;
          credentialPathRef.current = path;
          setCredentialServer(server);
          // Don't setError yet — let the dialog handle it.
          setLoading(false);
          return;
        }
        setError(isNotFoundError(msg) ? `폴더를 찾을 수 없습니다: ${path}` : msg);
      })
      .finally(() => { if (requestId === loadRequestRef.current) setLoading(false); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  // Delay the "로딩 중..." text by 150ms — fast directory changes (most of
  // them) finish before the timeout fires, so the user never sees the flicker.
  // Slow loads still show the indicator after the delay.
  const [showLoading, setShowLoading] = useState(false);
  useEffect(() => {
    if (!loading) {
      setShowLoading(false);
      return;
    }
    const handle = setTimeout(() => setShowLoading(true), 150);
    return () => clearTimeout(handle);
  }, [loading]);

  // Highest refreshKey whose listing has been applied (a paste waits for one started after it finished).
  const [listedRefreshKey, setListedRefreshKey] = useState(-1);
  useEffect(() => {
    const key = refreshKey ?? 0;
    void load().then(() => setListedRefreshKey(current => Math.max(current, key)));
  }, [load, refreshKey]);
  const dragRefreshRef = useRef<(() => void) | null>(null);
  useEffect(() => { dragRefreshRef.current = load; return () => { dragRefreshRef.current = null; }; }, [load]);
  // A cancelled drag (Esc, drop outside any target) only fires `dragend` on the
  // source, never `dragleave` here — so the ring/folder highlight and the depth
  // counter would linger. Reset on any drag completion anywhere in the window.
  useEffect(() => {
    const reset = () => {
      dropDepthRef.current = 0;
      setIsDropOver(false);
      dropFolderRef.current?.classList.remove('fe-folder-drop-target');
      dropFolderRef.current = null;
    };
    window.addEventListener('dragend', reset, true);
    window.addEventListener('drop', reset, true);
    return () => {
      window.removeEventListener('dragend', reset, true);
      window.removeEventListener('drop', reset, true);
    };
  }, []);

  /** Detects a drive-root path like `C:\` or `D:`. Used to switch the
   *  Properties dialog between file-style and drive-style rendering. */
  const isDrivePath = (p: string) => /^[A-Za-z]:[\\/]?$/.test(p);

  // Fetch drive capacity when the user opens properties on a drive entry.
  // Falls back to a null result if the drive isn't ready (returned values
  // are zero) — the dialog renders "확인되지 않음" in that case.
  useEffect(() => {
    if (!propertiesEntry || !isDrivePath(propertiesEntry.path)) {
      setDriveCapacity(null);
      return;
    }
    let cancelled = false;
    getDriveCapacity(propertiesEntry.path)
      .then((cap) => { if (!cancelled) setDriveCapacity(cap); })
      .catch(() => { if (!cancelled) setDriveCapacity(null); });
    return () => { cancelled = true; };
  }, [propertiesEntry]);

  // Prune stale selection after `entries` swaps in. F5 / dir_signature
  // polling / refreshKey all replace `entries` while keeping the `selected`
  // Set intact — paths that survived the refresh stay selected (good), but
  // paths that vanished (another app moved/deleted them) would otherwise
  // linger as ghost entries forever. This effect drops the ghosts so
  // `selection.length` reported to the host reflects reality. NOTE: this
  // does NOT clear selection on F5/polling for surviving entries — that's
  // the explicit invariant the auto-refresh design was built around.
  useEffect(() => {
    if (loadedPath !== path) return;
    const visible = new Set(entries.map((e) => e.path));
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const p of prev) {
        if (visible.has(p)) next.add(p);
        else changed = true;
      }
      return changed ? next : prev;
    });
    setLastSelected((prev) => (prev && !visible.has(prev) ? null : prev));
    setSelCursor((prev) => (prev && !visible.has(prev) ? null : prev));
  }, [entries, loadedPath, path]);

  // Auto-focus when path changes
  useEffect(() => {
    if (!focusOnPathChange || !containerRef.current?.getBoundingClientRect().width) return;
    // Tree navigation owns keyboard focus. Its click already focuses the
    // node; loading a new directory must not redirect subsequent arrows.
    const active = document.activeElement;
    if (active && active !== document.body) {
      const owner = containerRef.current?.closest('.fe-root');
      // New tabs must not steal focus from workspace tabs, viewers or dialogs.
      if (!owner?.contains(active) || active.closest('.fe-tree, input, textarea, [contenteditable="true"]')) return;
    }
    // No outline before the first key or click (see inputSeen); after that the browser decides, so entering a
    // folder with the keyboard still shows it. `focusVisible` is not in TypeScript's DOM types yet.
    containerRef.current?.focus({ preventScroll: true, ...(inputSeen ? {} : { focusVisible: false }) } as FocusOptions);
  }, [path, focusOnPathChange]);

  // Auto-refresh on external changes — polls a cheap `dir_signature` (mtime
  // + entry count) every 2 s and re-issues `load()` when the signature
  // changes. Catches files created/deleted by other apps without the user
  // having to hit F5. Disabled for the synthetic "내 PC" view (`!path`)
  // since drives don't have a directory mtime in the usual sense.
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    let lastSig = '';
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    // 폴링 주기는 실제 응답 속도에 맞춰 자동 조절한다. 로컬 디스크는 signature
    // 조회가 수 ms 라 2초를 유지하지만, NAS/SMB 는 수백 ms~수 초가 걸려 고정
    // 2초로 돌리면 최초 로딩·썸네일 요청과 대역을 다투며 탐색기보다 훨씬 느리게
    // 느껴진다. 걸린 시간의 10배(2~30초)로 물러나 부하를 자동으로 낮춘다.
    const BASE_MS = 2000;
    const MAX_MS = 30000;
    let nextDelay = BASE_MS;
    const schedule = () => {
      if (cancelled || !running || timer !== null) return;
      timer = setTimeout(() => { timer = null; void tick(); }, nextDelay);
    };
    const tick = async () => {
      if (cancelled) return;
      // 비활성 탭(display:none) 패널은 폴링하지 않는다 — offsetParent 가 null.
      // 여러 탭이 마운트된 채 각자 2초마다 IPC/재렌더하던 백그라운드 부하 제거.
      if (containerRef.current && containerRef.current.offsetParent === null) { schedule(); return; }
      // 직전 폴링이 아직 진행 중이면(느린/끊긴 네트워크 공유에서 dirSignature 가
      // 2초보다 오래 걸리는 경우) 이번 주기는 건너뛴다. 가드가 없으면 매 2초마다
      // 새 블로킹 호출이 쌓여 백엔드 스레드풀을 잠식한다.
      if (inFlight) { schedule(); return; }
      inFlight = true;
      const startedAt = Date.now();
      try {
        const sig = await dirSignature(path);
        if (cancelled) return;
        // dir_signature 는 폴더가 없으면 빈 문자열을 준다. 있던 폴더가 사라졌다면
        // (외부에서 삭제·이름 변경) 예전 목록을 조용히 계속 보여 주지 말고, 실제로
        // 없음(os error 2/3)이 확인될 때만 호스트에 알린다 — 잠깐 끊긴 네트워크
        // 공유는 그 밖의 오류라 그대로 기다린다.
        if (!sig && lastSig) {
          try { await listDirectory(path); }
          catch (error) {
            if (cancelled || !isNotFoundError(String(error))) return;
            lastSig = '';
            if (directoryMissingRef.current) directoryMissingRef.current(path);
            else { setEntries([]); setError(`폴더를 찾을 수 없습니다: ${path}`); }
            return;
          }
        }
        if (lastSig && sig !== lastSig) {
          // Race guard: don't replace `entries` while the user is in the
          // middle of a rename. Swapping entries would unmount the rename
          // input mid-typing if the renamed row's path changed shape, and
          // even when paths match, an entries swap forces React to re-key
          // and lose input focus. The next tick (after rename commits or
          // cancels) will see the diff and reload.
          if (renamingPathRef.current) return;
          const next = await listDirectory(path);
          if (cancelled || renamingPathRef.current) return;
          setEntries(next);
        }
        lastSig = sig;
      } catch { /* ignore — likely a transient access error */ }
      finally {
        inFlight = false;
        // 느린 공유일수록 더 뜸하게(응답 시간의 10배, 2~30초).
        nextDelay = Math.min(MAX_MS, Math.max(BASE_MS, (Date.now() - startedAt) * 10));
        schedule();
      }
    };
    // Start/stop helpers — interval is only alive while the page is visible.
    // Saves battery + avoids waking the disk on a hidden Tauri window. On
    // visibility regain we run an immediate tick so the user doesn't see
    // stale entries during the gap.
    const start = () => {
      if (running) return;
      running = true;
      void tick(); // tick 의 finally 가 다음 주기를 예약한다
    };
    const stop = () => {
      running = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };

    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    // window blur/focus are imperfect on Tauri (they fire for inner-window
    // splits too), but visibilitychange alone covers the OS-level hide
    // case which is the one that actually burns battery.
    return () => {
      cancelled = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [path]);

  // Notify parent of visible entry count (after hidden filter)
  const visibleCount = useMemo(
    () => entries.filter(e => showHidden || !e.isHidden).length,
    [entries, showHidden]
  );
  useEffect(() => {
    onEntriesChange?.(visibleCount);
  }, [visibleCount, onEntriesChange]);

  function handleSort(field: SortField) {
    if (sortField === field) setSortPrefs({ field, dir: sortDir === 'asc' ? 'desc' : 'asc' });
    else setSortPrefs({ field, dir: 'asc' });
  }

  const visible = useMemo(() => {
    return entries.filter(e => showHidden || !e.isHidden);
  }, [entries, showHidden]);

  const sortedAll = useMemo(() => {
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'accent' });
    const items = [...visible];
    items.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      if (a.drive && b.drive) {
        // 내 PC: drive-letter order (C, D, G) as in Windows — the names ("Google Drive (G:)", "로컬 디스크 (C:)")
        // would mix the letters up. Only a descending name sort turns it round.
        const byLetter = collator.compare(a.path, b.path);
        return sortField === 'name' && sortDir === 'desc' ? -byLetter : byLetter;
      }
      let cmp = 0;
      if (sortField === 'name') cmp = collator.compare(a.name, b.name);
      else if (sortField === 'size') cmp = a.size - b.size;
      else if (sortField === 'modified') cmp = (a.modified ?? 0) - (b.modified ?? 0);
      else if (sortField === 'type') cmp = collator.compare(a.extension ?? '', b.extension ?? '');
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return items;
  }, [visible, sortField, sortDir]);

  // F1: Apply client-side filter AFTER sort, BEFORE virtualization.
  const sorted = useMemo(() => {
    if (!filterText) return sortedAll;
    const lower = filterText.toLowerCase();
    return sortedAll.filter(e => e.name.toLowerCase().includes(lower));
  }, [sortedAll, filterText]);

  sortedRef.current = sorted;

  // Notify parent of selection changes. Only what is on screen counts: an item hidden by the quick filter
  // keeps its mark in `selected` (it is selected again when the filter is cleared), but while the user
  // cannot see it, it must not be copied, cut, or counted in the status bar ("1개 항목 선택됨" with no
  // selected row in sight). Delete already worked from the visible list only.
  useEffect(() => {
    onSelectionChange(sorted.filter(e => selected.has(e.path)));
  }, [selected, sorted, onSelectionChange]);

  // 잘라내기(cut) 경로 집합 — 행 렌더 루프의 O(n) `Array.includes` 를 O(1) 조회로
  // 대체. 큰 폴더에서 Ctrl+A→Ctrl+X 후 스크롤 시 프레임마다 행마다 선형탐색하던
  // 비용 제거.
  const cutSet = useMemo(
    () => new Set(clipboard?.mode === 'cut' ? clipboard.paths : []),
    [clipboard],
  );

  // Visual focus cursor: the moving end of a Shift+range or Ctrl+Arrow ghost.
  // Used to pass isCursor={boolean} to each row so memo only re-renders the
  // two affected rows when the cursor moves (string prop would re-render all).
  const cursorPath = selCursor ?? lastSelected;

  // F1: Notify parent of filtered count whenever sorted (filtered list) changes.
  // Must be after `sorted` declaration to avoid temporal dead zone error.
  useEffect(() => {
    if (filterText) {
      onFilteredCountChange?.(sorted.length);
    }
  }, [sorted.length, filterText, onFilteredCountChange]);

  const virtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    measureElement: measureShownRow,
    count: isIconMode ? 0 : (isListMode ? 0 : sorted.length),
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowHeight,
    // 10 covers the typical 700px-tall pane (~25 rows at 28px) with enough
    // pre-rendered margin that fast scrolls don't reveal blank gaps. 15 was
    // a touch over-eager; trimming reduces re-render work on each scroll
    // event without any visible regression in scroll smoothness.
    overscan: 10,
  });

  /** Scroll container for the virtualized list mode. Separate from parentRef
   *  (details) so the two virtualizers don't interfere. */
  const listVirtualScrollRef = useRef<HTMLDivElement>(null);
  const listVirtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    count: isListMode ? sorted.length : 0,
    getScrollElement: () => listVirtualScrollRef.current,
    estimateSize: () => 22,
    overscan: 12,
  });

  // ---- Grid geometry (tiles / icons) ----
  // Tiles: minmax(200px, 1fr) with 4px gap, 8px padding each side.
  // Effective column basis = 200 + 4 = 204px.
  const TILES_CARD_BASIS = 204; // card min-width + gap
  const TILES_CARD_H = 52;     // .fe-tile-card height
  const TILES_GAP = 4;

  const tilesColumns = useMemo(
    () => Math.max(1, Math.floor((tilesContainerWidth - GRID_PAD * 2) / TILES_CARD_BASIS)),
    [tilesContainerWidth]
  );
  const tilesRowH = TILES_CARD_H + TILES_GAP; // 56px

  const iconCellW = iconCellWidth(iconSize);
  // Icon cell total height: padding-top 6 + icon + gap 4 + ~2 lines name (28px) + padding-bottom 4
  const iconCellH = Math.max(80, iconSize + 48);
  const iconsColumns = useMemo(
    () => Math.max(1, Math.floor((iconsContainerWidth - GRID_PAD * 2) / (iconCellW + ICON_GAP))),
    [iconsContainerWidth, iconCellW]
  );
  const iconsRowH = iconCellH + ICON_GAP;

  // Row-chunked arrays for the grid virtualizers
  const tilesRows = useMemo(() => {
    const rows: FileEntry[][] = [];
    for (let i = 0; i < sorted.length; i += tilesColumns) {
      rows.push(sorted.slice(i, i + tilesColumns));
    }
    return rows;
  }, [sorted, tilesColumns]);

  const iconsRows = useMemo(() => {
    const rows: FileEntry[][] = [];
    for (let i = 0; i < sorted.length; i += iconsColumns) {
      rows.push(sorted.slice(i, i + iconsColumns));
    }
    return rows;
  }, [sorted, iconsColumns]);

  const tilesVirtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    count: isTilesMode ? tilesRows.length : 0,
    getScrollElement: () => tilesScrollRef.current,
    estimateSize: () => tilesRowH,
    overscan: 4,
  });

  const iconsVirtualizer = useVirtualizer({
    observeElementRect: observeShownRect,
    count: isIconMode ? iconsRows.length : 0,
    getScrollElement: () => iconsScrollRef.current,
    estimateSize: () => iconsRowH,
    overscan: 4,
  });
  // The virtualizer keeps the row heights it has until the row count changes. A zoom step that keeps
  // the same number of columns left the old height, and the larger icons overlapped the next row.
  useLayoutEffect(() => { iconsVirtualizer.measure(); }, [iconsRowH]); // eslint-disable-line react-hooks/exhaustive-deps

  // ResizeObserver to track the grid scroll-container widths.
  useEffect(() => {
    const tilesEl = tilesScrollRef.current;
    const iconsEl = iconsScrollRef.current;
    if (!tilesEl && !iconsEl) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width;
        // Hidden (a background tab): keep the columns, or the tab returns as a single column for a frame.
        if (w <= 0) continue;
        if (entry.target === tilesEl) setTilesContainerWidth(w);
        if (entry.target === iconsEl) setIconsContainerWidth(w);
      }
    });
    if (tilesEl) ro.observe(tilesEl);
    if (iconsEl) ro.observe(iconsEl);
    return () => ro.disconnect();
  }, [isTilesMode, isIconMode]);

  /** Convert a flat sorted[] index to the row index used by tiles/icons
   *  virtualizer, then call scrollToIndex. */
  const scrollTilesIndexIntoView = useCallback((flatIdx: number) => {
    const rowIdx = Math.floor(flatIdx / tilesColumns);
    tilesVirtualizer.scrollToIndex(rowIdx, { align: 'auto' });
  }, [tilesColumns, tilesVirtualizer]);

  const scrollIconsIndexIntoView = useCallback((flatIdx: number) => {
    const rowIdx = Math.floor(flatIdx / iconsColumns);
    iconsVirtualizer.scrollToIndex(rowIdx, { align: 'auto' });
  }, [iconsColumns, iconsVirtualizer]);

  /** 현재 보기 모드에 맞는 가상화기로 sorted[] 인덱스를 화면 안으로.
   *  F2(이름변경)·selectPath 적용 등 여러 경로가 같은 분기를 쓰므로 한 곳에 둔다. */
  const scrollIndexIntoView = useCallback((idx: number, align: 'auto' | 'center' = 'auto') => {
    if (idx < 0) return;
    if (isTilesMode) scrollTilesIndexIntoView(idx);
    else if (isIconMode) scrollIconsIndexIntoView(idx);
    else if (isListMode) listVirtualizer.scrollToIndex(idx, { align });
    else virtualizer.scrollToIndex(idx, { align });
  }, [isTilesMode, isIconMode, isListMode, scrollTilesIndexIntoView, scrollIconsIndexIntoView,
      listVirtualizer, virtualizer]);

  // After a delete settles, focus the pre-computed neighbor row (Windows
  // Explorer-style "fill from below"). Runs once per delete via the ref —
  // does not interfere with the `selectPath`-driven effect below.
  useEffect(() => {
    const target = postDeleteFocusRef.current;
    if (!target || loading) return;
    const found = sorted.find((e) => e.path === target);
    postDeleteFocusRef.current = null;
    if (!found) return;
    setSelected(new Set([found.path]));
    setLastSelected(found.path);
    setSelCursor(found.path);
    const idx = sorted.indexOf(found);
    if (idx >= 0) {
      if (isListMode) {
        setTimeout(() => listVirtualizer.scrollToIndex(idx, { align: 'auto' }), 50);
      } else if (isTilesMode) {
        setTimeout(() => scrollTilesIndexIntoView(idx), 50);
      } else if (isIconMode) {
        setTimeout(() => scrollIconsIndexIntoView(idx), 50);
      } else {
        setTimeout(() => virtualizer.scrollToIndex(idx, { align: 'auto' }), 50);
      }
    }
    const active = document.activeElement;
    if (containerRef.current?.getBoundingClientRect().width && (active === document.body || containerRef.current.contains(active))) containerRef.current.focus(focusVisibility(postFocusOriginRef.current));
  }, [sorted, loading, isIconMode, isListMode, isTilesMode, virtualizer, listVirtualizer,
      scrollTilesIndexIntoView, scrollIconsIndexIntoView]);

  const restoreHistoryPosition = useCallback((idx: number) => {
    const scroller = isTilesMode ? tilesScrollRef.current : isIconMode ? iconsScrollRef.current
      : isListMode ? listVirtualScrollRef.current : parentRef.current;
    const saved = directoryScrollRef.current.get(`${path}\0${viewMode}`);
    if (saved !== undefined && scroller) {
      scroller.scrollTop = saved;
      // Update the virtualizer synchronously before paint, including long lists
      // whose restored viewport lies outside the initial overscan window.
      scroller.dispatchEvent(new Event('scroll'));
      if (idx < 0) return;
      const top = isTilesMode ? Math.floor(idx / tilesColumns) * tilesRowH + GRID_PAD
        : isIconMode ? Math.floor(idx / iconsColumns) * iconsRowH + GRID_PAD
        : idx * (isListMode ? 22 : rowHeight);
      const height = isTilesMode ? tilesRowH : isIconMode ? iconsRowH : isListMode ? 22 : rowHeight;
      if (top >= scroller.scrollTop && top + height <= scroller.scrollTop + scroller.clientHeight) return;
    }
    scrollIndexIntoView(idx, 'auto');
  }, [path, viewMode, isTilesMode, isIconMode, isListMode, tilesColumns, tilesRowH,
      iconsColumns, iconsRowH, rowHeight, scrollIndexIntoView]);

  // Selection and viewport must settle in the same paint as the restored rows.
  useLayoutEffect(() => {
    if (!selectPath || loadedPath !== path) return;
    if (appliedSelectRef.current === selectPath) return;

    const found = sorted.find(e => sameWindowsPath(e.path, selectPath));
    if (found) {
      appliedSelectRef.current = selectPath;
      setSelected(new Set([found.path]));
      setLastSelected(found.path);
      setSelCursor(found.path);
      // 목록에 키보드 포커스도 준다 — 뒤로/위로 온 직후 방향키·Enter 가 바로
      // 먹어야 한다(키보드 위주 사용). 선택만 하고 포커스를 안 주면 한 번
      // 클릭해야 움직여서 "포커싱이 안 된다"고 느껴진다. 삭제·생성 후 포커스
      // 복원 경로(postDeleteFocusRef)와 같은 방식. 아래에서 명시적으로
      // scrollToIndex 하므로 브라우저 자동 스크롤은 막는다.
      containerRef.current?.focus({ preventScroll: true });
      const idx = sorted.indexOf(found);
      restoreHistoryPosition(idx);
      onSelectApplied?.();
    } else {
      // 경로를 못 찾으면(필터로 가려짐 등) pending 을 비워 좀비/뒤늦은 선택 방지.
      appliedSelectRef.current = selectPath;
      restoreHistoryPosition(-1);
      onSelectApplied?.();
    }
  }, [sorted, selectPath, loadedPath, path, restoreHistoryPosition, onSelectApplied]);

  // After a paste into this folder: select the pasted items (final names, e.g. "a (2).txt") and put
  // the keyboard cursor on the first one in display order, like Explorer. Without this the selection
  // stayed wherever it was, e.g. on the folder restored after going back up.
  useEffect(() => {
    const request = selectAfterPaste;
    if (!request) return;
    if (!sameWindowsPath(request.folder, path)) { onSelectAfterPasteApplied?.(); return; }
    if (loadedPath !== path || loading || listedRefreshKey < request.afterRefresh) return;
    onSelectAfterPasteApplied?.();
    const found = sorted.filter(entry => request.paths.some(pasted => sameWindowsPath(entry.path, pasted)));
    if (found.length === 0) return;   // hidden by the filter / hidden-files setting
    setSelected(new Set(found.map(entry => entry.path)));
    setLastSelected(found[0].path);
    setSelCursor(found[0].path);
    scrollIndexIntoView(sorted.indexOf(found[0]));
    // Focus the list unless the user has meanwhile moved into a text field or another pane.
    const active = document.activeElement as HTMLElement | null;
    const ownRoot = containerRef.current?.closest('.fe-root');
    const editing = !!active && (active.matches('input, textarea, select') || active.isContentEditable);
    if (containerRef.current?.getBoundingClientRect().width && !editing
      && (!active || active === document.body || (ownRoot && ownRoot.contains(active)))) {
      containerRef.current.focus({ preventScroll: true });
    }
  }, [selectAfterPaste, path, loadedPath, loading, listedRefreshKey, sorted, scrollIndexIntoView, onSelectAfterPasteApplied]);

  // ---- Column resize ----
  // Like Windows Explorer: the divider on the right edge of a column changes that column only, the
  // columns to its right move with it, and the list scrolls sideways when the row outgrows the pane.
  // A double-click on the divider fits the column to its widest cell, rows that are not drawn included.
  const uiZoom = () => parseFloat(document.documentElement.style.getPropertyValue('--ui-zoom')) || 1;
  /** Width 이름 is shown at, in the app's zoomed pixels: the start of a drag or fit freezes it. */
  const shownNameWidth = () => (headerRef.current?.querySelector('.fe-col-name')?.getBoundingClientRect().width ?? 0) / uiZoom();

  /** Width `column` needs for its widest cell and its header, padding included (CSS width units). */
  function measureColumn(column: ColumnKey): number {
    const header = headerRef.current;
    const list = containerRef.current;
    if (!header || !list) return 0;
    const zoom = uiZoom();
    const probeStyle = 'position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;width:max-content;min-width:0;max-width:none;flex:none;transform:none;';
    // As wide as its content; `box-sizing` decides whether the padding is part of the CSS width.
    const widthOf = (el: HTMLElement) => {
      const style = getComputedStyle(el);
      const padding = style.boxSizing === 'border-box' ? 0 : parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      return el.getBoundingClientRect().width / zoom - padding;
    };
    // The header label with its sort arrow.
    const headerCell = header.querySelector<HTMLElement>(`.fe-col-${column}`);
    let needed = 0;
    if (headerCell) {
      const clone = headerCell.cloneNode(true) as HTMLElement;
      clone.style.cssText = probeStyle;
      header.appendChild(clone);
      needed = widthOf(clone);
      clone.remove();
    }
    // Every row, in one hidden cell: one line per distinct text, the widest line sets the width.
    const row = document.createElement('div');
    row.className = 'fe-list-row';
    row.style.cssText = probeStyle + 'height:auto;';
    const cell = document.createElement('div');
    cell.className = `fe-col-${column}`;
    cell.style.cssText = 'width:max-content;min-width:0;max-width:none;flex:none;white-space:pre;';
    const lines = new Set<string>();
    for (const entry of sorted) {
      if (column === 'name') lines.add(fileDisplayName(entry, showExtensions));
      else if (column === 'size') { if (!entry.isDir) lines.add(formatSize(entry.size)); }
      else if (column === 'type') lines.add(entry.isDir ? '폴더' : (entry.extension?.toUpperCase() ?? ''));
      else lines.add(formatDate(entry.modified));
    }
    const text = [...lines].join('\n');
    if (column === 'name') {
      const icon = document.createElement('span');
      icon.className = 'fe-file-icon';
      const iconSz = rowHeight <= 28 ? 16 : Math.min(rowHeight - 8, 32);
      icon.innerHTML = `<span style="display:block;width:${iconSz}px;height:1px"></span>`;
      const name = document.createElement('span');
      name.className = 'fe-file-name';
      name.style.cssText = 'white-space:pre;overflow:visible;flex:none;';
      name.textContent = text;
      cell.append(icon, name);
    } else {
      cell.textContent = text;
      // 내 PC draws a usage bar in 크기 (at most 200 pixels wide, explorer.css .fe-drive-usage).
      if (column === 'size' && !path && sorted.length > 0) {
        const bar = document.createElement('div');
        bar.style.cssText = 'width:200px;height:1px';
        cell.append(bar);
      }
    }
    row.append(cell);
    list.appendChild(row);
    if (lines.size > 0 || cell.childElementCount > 0) needed = Math.max(needed, widthOf(cell));
    row.remove();
    return needed;
  }

  function handleColFit(e: React.MouseEvent, column: ColumnKey) {
    e.preventDefault();
    e.stopPropagation();
    setColWidths(fitColumn(colWidthsRef.current, column, measureColumn(column), shownNameWidth()));
  }

  function handleColResizeStart(e: React.MouseEvent, column: ColumnKey) {
    e.preventDefault();
    e.stopPropagation();
    // Pointer positions are in window pixels, column widths in the app's zoomed pixels.
    const zoom = uiZoom();
    const startX = e.clientX;
    const start = { ...colWidthsRef.current };
    const nameWidth = shownNameWidth();
    // 마퀴 드래그와 같은 이유로 RAF 배칭 — mousemove 는 프레임당 여러 번 온다.
    let rafId = 0;
    let lastX = startX;
    const apply = () => {
      rafId = 0;
      setColWidths(resizeColumn(start, column, (lastX - startX) / zoom, nameWidth));
    };
    const onMove = (ev: MouseEvent) => {
      lastX = ev.clientX;
      if (!rafId) rafId = requestAnimationFrame(apply);
    };
    const cursor = document.body.style.cursor;
    document.body.style.cursor = 'col-resize';
    const onUp = (ev: MouseEvent) => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = cursor;
      // The last position counts even when its frame has not run yet.
      if (rafId) cancelAnimationFrame(rafId);
      lastX = ev.clientX;
      if (lastX !== startX) apply();
      // The button comes up on the divider or on the header cell beside it: that click must not sort.
      const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
      document.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => document.removeEventListener('click', swallow, true), 0);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  // ---- Marquee (rubber-band) selection ----
  // Mousedown on empty space inside the scroll container starts a marquee.
  // Rows have their own onClick/onDragStart so we bail when the target lands
  // on a row (data-index attribute). Coords are tracked in CONTENT space
  // (clientY - container.top + container.scrollTop) so the rect stays
  // anchored as the user auto-scrolls past viewport edges.
  function handleMarqueeMouseDown(e: React.MouseEvent) {
    if (e.button !== 0) return;
    if (viewMode !== 'details' && viewMode !== 'tiles' && viewMode !== 'icons') return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-index]')) return;

    // Pick the right scroller and geometry parameters.
    let scroller: HTMLDivElement | null = null;
    let getHitIndices: (x1: number, y1: number, x2: number, y2: number) => number[];
    if (viewMode === 'details') {
      scroller = parentRef.current;
      getHitIndices = (_x1, yLo, _x2, yHi) => {
        const first = Math.max(0, Math.floor(yLo / rowHeight));
        const last = Math.min(sorted.length - 1, Math.floor(yHi / rowHeight));
        const out: number[] = [];
        for (let i = first; i <= last; i++) out.push(i);
        return out;
      };
    } else if (viewMode === 'tiles') {
      scroller = tilesScrollRef.current;
      getHitIndices = (xLo, yLo, xHi, yHi) => {
        const cols = tilesColumns;
        const out: number[] = [];
        for (let i = 0; i < sorted.length; i++) {
          const row = Math.floor(i / cols);
          const col = i % cols;
          const cellX = GRID_PAD + col * TILES_CARD_BASIS;
          const cellY = GRID_PAD + row * tilesRowH;
          const cellX2 = cellX + TILES_CARD_BASIS - TILES_GAP;
          const cellY2 = cellY + TILES_CARD_H;
          if (cellX2 > xLo && cellX < xHi && cellY2 > yLo && cellY < yHi) {
            out.push(i);
          }
        }
        return out;
      };
    } else {
      // icons
      scroller = iconsScrollRef.current;
      getHitIndices = (xLo, yLo, xHi, yHi) => {
        const cols = iconsColumns;
        const out: number[] = [];
        for (let i = 0; i < sorted.length; i++) {
          const row = Math.floor(i / cols);
          const col = i % cols;
          const cellX = GRID_PAD + col * (iconCellW + ICON_GAP);
          const cellY = GRID_PAD + row * iconsRowH;
          const cellX2 = cellX + iconCellW;
          const cellY2 = cellY + iconCellH;
          if (cellX2 > xLo && cellX < xHi && cellY2 > yLo && cellY < yHi) {
            out.push(i);
          }
        }
        return out;
      };
    }
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    const startX = e.clientX - rect.left + scroller.scrollLeft;
    const startY = e.clientY - rect.top + scroller.scrollTop;
    const additive = e.ctrlKey || e.metaKey;
    const baseSelection = additive ? new Set(selectedRef.current) : new Set<string>();
    marqueeDraggedRef.current = false;
    setMarquee({ x1: startX, y1: startY, x2: startX, y2: startY });

    // 마퀴 드래그: mousemove 는 프레임당 여러 번 올 수 있어, 마지막 이벤트만
    // requestAnimationFrame 으로 프레임당 1회 처리한다(setMarquee+setSelected 폭주를
    // 막아 큰 폴더에서 드래그 선택 버벅임 제거).
    let rafId = 0;
    let lastEv: MouseEvent | null = null;
    let marqueeFocusPath: string | null = null;
    const applyMove = () => {
      rafId = 0;
      const ev = lastEv;
      if (!ev) return;
      const r = scroller!.getBoundingClientRect();
      const cx = ev.clientX - r.left + scroller!.scrollLeft;
      const cy = ev.clientY - r.top + scroller!.scrollTop;
      if (!marqueeDraggedRef.current) {
        const dx = Math.abs(cx - startX);
        const dy = Math.abs(cy - startY);
        if (dx + dy > 3) marqueeDraggedRef.current = true;
      }
      setMarquee({ x1: startX, y1: startY, x2: cx, y2: cy });
      const xLo = Math.min(startX, cx);
      const xHi = Math.max(startX, cx);
      const yLo = Math.min(startY, cy);
      const yHi = Math.max(startY, cy);
      const hitIndices = getHitIndices(xLo, yLo, xHi, yHi);
      const next = new Set(baseSelection);
      for (const i of hitIndices) {
        const p = sorted[i]?.path;
        if (p) next.add(p);
      }
      // The item nearest the moving corner becomes the keyboard cursor/anchor,
      // like a click on it — arrows and Shift+arrows continue from there.
      const edge = hitIndices.length ? hitIndices[cy >= startY ? hitIndices.length - 1 : 0] : -1;
      marqueeFocusPath = edge >= 0 ? sorted[edge]?.path ?? null : null;
      setSelected(next);
    };
    const onMove = (ev: MouseEvent) => {
      lastEv = ev;
      if (!rafId) rafId = requestAnimationFrame(applyMove);
    };
    const onUp = () => {
      if (rafId) { cancelAnimationFrame(rafId); applyMove(); }
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (marqueeDraggedRef.current) {
        rangeBaseRef.current = null;
        if (marqueeFocusPath || !additive) {
          setLastSelected(marqueeFocusPath);
          setSelCursor(marqueeFocusPath);
        }
      }
      setMarquee(null);
      setTimeout(() => { marqueeDraggedRef.current = false; }, 0);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    e.preventDefault();
  }

  // ---- Selection helpers ----
  // Shift-click range — works across the virtualizer because both endpoints
  // are PATH-keyed and `sorted` is the full unwindowed array. The anchor
  // (`lastSelected`) stays a real path even when its row scrolls off-screen
  // (virtualizer only hides DOM nodes, never the underlying model). If
  // either endpoint vanishes (file deleted between selections), we bail
  // gracefully — the `entries`-watcher effect above prunes a stale anchor
  // to null on the next refresh.
  function selectRange(fromPath: string, toPath: string) {
    setSelected(buildRangeSelection(sortedRef.current, fromPath, toPath));
  }


  // Internal rows and disk-backed external File drops share the paste workflow.
  const hasTilesMime = isFileDrag;

  function updateDropFolder(target: EventTarget | null) {
    const folder = target instanceof Element
      ? target.closest<HTMLElement>('[data-drop-directory]') : null;
    if (dropFolderRef.current !== folder) {
      dropFolderRef.current?.classList.remove('fe-folder-drop-target');
      folder?.classList.add('fe-folder-drop-target');
      dropFolderRef.current = folder;
    }
  }

  function handleRootDragEnter(e: React.DragEvent) {
    if (!path) return;                       // "내 PC" view — can't paste here
    if (!hasTilesMime(e.dataTransfer)) return;
    e.preventDefault();
    dropDepthRef.current++;
    if (dropDepthRef.current === 1) setIsDropOver(true);
  }
  function handleRootDragOver(e: React.DragEvent) {
    if (!path || !hasTilesMime(e.dataTransfer)) return;
    e.preventDefault();
    // DataTransfer contents are unreadable during dragover, but an in-app drag's
    // sources are known, so the cursor follows the same rule as the drop
    // (same folder → none unless Ctrl duplicates, same drive → move, otherwise copy).
    const folder = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-drop-directory]') : null;
    const destination = folder?.dataset.dropDirectory ?? path;
    const op = planDrop(dragSourcePaths(e.dataTransfer), destination, isInternalDrag(e.dataTransfer), e);
    updateDropFolder(op === 'none' ? null : e.target);
    // No ring when nothing would happen (same folder without Ctrl / into itself).
    setIsDropOver(op !== 'none');
    e.dataTransfer.dropEffect = op;
  }
  function resetDropState() {
    dropDepthRef.current = 0;
    setIsDropOver(false);
    updateDropFolder(null);
  }
  function handleRootDragLeave() {
    if (dropDepthRef.current > 0) dropDepthRef.current--;
    if (dropDepthRef.current === 0) {
      setIsDropOver(false);
      updateDropFolder(null);
    }
  }
  async function handleRootDrop(e: React.DragEvent) {
    if (!path) return;
    if (!hasTilesMime(e.dataTransfer)) return;
    e.preventDefault();
    const destination = (e.target as Element).closest<HTMLElement>('[data-drop-directory]')?.dataset.dropDirectory ?? path;
    updateDropFolder(null);
    // Always clear visual state, even if we bail out below.
    dropDepthRef.current = 0;
    setIsDropOver(false);

    const internal = isInternalDrag(e.dataTransfer);
    let sources: string[];
    try { sources = await resolveDropPaths(e.dataTransfer); }
    catch (error) { setError(String(error)); return; }
    if (!Array.isArray(sources) || sources.length === 0) return;

    // Into itself, or the same folder without Ctrl = no-op; otherwise Windows Explorer's convention
    // (Ctrl copy, Shift move, in-app same drive move, else copy). Case-insensitive.
    const op = planDrop(sources, destination, internal, e);
    if (op === 'none') return;
    onDropPaste?.(sources, op, destination);
  }


  // ---- Rename ----
  /** Multi-select rename — Windows F2 with multiple items selected prompts
   *  once for a base name then applies `name`, `name (1)`, `name (2)` …
   *  to the selection in sort order. We use `window.prompt` for the input
   *  (lightweight, works in WebView2). Per-item rename failures are
   *  collected and shown in one summary alert. Reuses each item's original
   *  extension so files with mixed types still rename sensibly. */
  async function multiRename(items: FileEntry[]) {
    if (items.length < 2) return;
    const first = items[0];
    const firstDot = first.name.lastIndexOf('.');
    const firstStem = first.isDir || firstDot <= 0
      ? first.name
      : first.name.substring(0, firstDot);
    const raw = window.prompt(`${items.length}개 항목 일괄 이름 변경 — 새 기본 이름:`, firstStem);
    if (raw === null) return;
    const base = raw.trim();
    // Same Windows name rules as single rename (characters, trailing dot, CON…).
    const invalid = validateFileName(base);
    if (invalid) {
      alert(invalid);
      return;
    }
    // 새 이름이 서로 독립적이라 병렬 실행 — 순차 await 는 선택 수만큼 IPC
    // 지연이 쌓인다(수백 개 선택 시 체감). 실패만 모아 요약 알림.
    const errors: string[] = [];
    await Promise.all(items.map(async (item, i) => {
      const dot = item.name.lastIndexOf('.');
      const ext = item.isDir || dot <= 0 ? '' : item.name.substring(dot);
      const newName = i === 0 ? `${base}${ext}` : `${base} (${i})${ext}`;
      if (newName === item.name) return; // no-op
      try {
        await renameItem(item.path, newName);
      } catch (err) {
        errors.push(`${item.name} → ${newName}: ${err}`);
      }
    }));
    if (errors.length > 0) {
      alert(`일부 항목 변경 실패 (${errors.length}/${items.length})\n\n` + errors.slice(0, 8).join('\n'));
    }
    load();
  }

  function startRename(entry: FileEntry, origin: InputOrigin = lastInputOrigin()) {
    renameOriginRef.current = origin;
    setSelected(new Set([entry.path]));
    setRenamingPath(entry.path);
    // 대상 행을 먼저 화면 안으로 — 가상 목록이라 스크롤 밖 행은 DOM 에 없고,
    // 그러면 아래 renameInputRef 가 끝까지 null 이라 입력창이 뜨지도 포커스를
    // 받지도 않는다. 그런데 renamingPath 는 이미 세팅돼 handleKeyDown 이
    // Escape 를 포함한 모든 키를 막아 목록이 통째로 먹통이 됐다.
    const idx = sortedRef.current.findIndex(e => e.path === entry.path);
    if (idx >= 0) scrollIndexIntoView(idx);
    // Mirror Windows Explorer's F2 selection rule:
    //   - Folders: whole name selected (extension concept doesn't apply).
    //   - Files with extension: select only the basename so the ext stays
    //     out of typing range (avoids accidental association changes).
    //   - Files with NO extension OR leading-dot files like `.gitignore`:
    //     select the whole name. `.gitignore` would otherwise hit the buggy
    //     branch where `lastIndexOf('.') === 0` → zero-length selection.
    const dotIdx = entry.name.lastIndexOf('.');
    const selectLen = entry.isDir || dotIdx <= 0 ? entry.name.length : dotIdx;
    setRenameValue(entry.name);
    // The virtualized row may mount a few frames later (after scrolling), so
    // retry briefly instead of trusting a single fixed delay.
    let attempts = 0;
    const focusInput = () => {
      if (renamingPathRef.current !== entry.path) return;
      const input = renameInputRef.current;
      if (input) {
        input.focus();
        input.setSelectionRange(0, selectLen);
      } else if (++attempts < 30) {
        setTimeout(focusInput, 16);
      }
    };
    setTimeout(focusInput, 30);
  }

  /** Inline rename of a just-created item once a refreshed listing contains it. */
  const pendingRenameRef = useRef<string | null>(null);
  const pendingRenameOriginRef = useRef<InputOrigin>('keyboard');
  useEffect(() => {
    const target = pendingRenameRef.current;
    if (!target || loadedPath !== path) return;
    const found = sorted.find(e => sameWindowsPath(e.path, target));
    if (!found) return;
    pendingRenameRef.current = null;
    startRename(found, pendingRenameOriginRef.current);
  // startRename is a plain function recreated each render; sorted drives this.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sorted, loadedPath, path]);

  // ref 기반으로 안정적 식별자를 유지한다 → 행에 prop 으로 넘어가는 콜백 참조가
  // 매 렌더마다 바뀌지 않아 모든 행의 memo 가 보존된다. (기존엔 plain function 이라
  // 스크롤/선택 변경마다 참조가 새로 생겨 가시 행 ~45개가 전부 재렌더 → 스크롤
  // 버벅임의 핵심 원인이었다.)
  // 커밋 재진입 가드 — commitRename 은 async 라 renameItem IPC 가 끝나기 전에
  // Enter 연타나 blur 가 또 들어오면 같은 rename 이 두 번 나가고, 두 번째가
  // "원본 없음"으로 실패해 성공했는데도 오류 알림이 떴다(느린 NAS 에서 특히).
  const renameCommittingRef = useRef(false);
  const commitRename = useCallback(async () => {
    if (renameCommittingRef.current) return;
    const rp = renamingPathRef.current;
    if (!rp) return;
    renameCommittingRef.current = true;
    const trimmed = renameValueRef.current.trim();
    const entry = entriesRef.current.find(e => e.path === rp);
    // Keep the rename box open with the typed text so the user can fix it
    // without pressing F2 again and retyping. The guard stays up until the message
    // box is closed: the box takes the window's focus, and the field's blur would
    // commit the same name again and show a second box.
    const keepEditing = async (message: string) => {
      await showMessage(message).catch(() => {});
      renameInputRef.current?.focus();
      renameCommittingRef.current = false;
    };
    if (trimmed && entry && trimmed !== entry.name) {
      const invalid = validateFileName(trimmed);
      if (invalid) { await keepEditing(invalid); return; }
      try {
        const newPath = await renameItem(rp, trimmed);
        // 이름변경된 항목이 (정렬상 위치가 바뀌어도) 선택·스크롤되도록 포커스 타겟 지정.
        postDeleteFocusRef.current = newPath;
        postFocusOriginRef.current = renameOriginRef.current;
        load();
      } catch (err) {
        const msg = String(err);
        // The OS code at the end of the Rust io::Error ("(os error 183)"); a bare
        // substring test misfired on any path containing "183"/"145".
        if (isAlreadyExistsError(msg)) { await keepEditing(`${josa(`'${trimmed}'`, '이/가')} 이미 있습니다. 다른 이름을 입력해 주세요.`); return; }
        if (isNotFoundError(msg)) { alert(`${josa(`'${entry.name}'`, '을/를')} 찾을 수 없습니다. 이미 옮겨졌거나 삭제되었을 수 있습니다.`); load(); }
        else alert(renameErrorMessage(entry.name, msg));
      }
    }
    setRenamingPath(null);
    // 이름이 실제로 바뀐 경우는 postDeleteFocusRef 경로가 선택·포커스를 잡지만,
    // 변경 없이 Enter 로 빠져나온 경우엔 아무도 포커스를 되돌리지 않아 목록이
    // 키 입력을 못 받았다(cancelRename 과 같은 이유).
    setTimeout(() => {
      if (!postDeleteFocusRef.current) containerRef.current?.focus({ preventScroll: true, ...focusVisibility(renameOriginRef.current) });
    }, 0);
    renameCommittingRef.current = false;
  }, [load]);

  const cancelRename = useCallback(() => {
    renameCommittingRef.current = false;
    setRenamingPath(null);
    // 입력창이 언마운트되면 포커스가 <body> 로 떨어져 방향키·Delete·F2 가 전부
    // 죽는다. 목록으로 되돌려 준다(이름이 실제로 바뀐 경우는 postDeleteFocusRef
    // 경로가 처리하므로 여기서는 취소·무변경 종료만 담당).
    setTimeout(() => containerRef.current?.focus({ preventScroll: true, ...focusVisibility(renameOriginRef.current) }), 0);
  }, []);

  // ---- Stable ref-based callbacks for memoized row components ----
  // These read from refs so their identity is stable across renders, which
  // prevents memoized row components from re-rendering on every selection
  // change or marquee mousemove.

  /** Shift 범위를 만들 때 "범위 시작 전에 이미 선택돼 있던 항목"(앵커 제외).
   *  Ctrl 로 골라둔 것들을 Shift 확장이 통째로 날리지 않도록 보존한다. 범위
   *  시퀀스가 아닌 선택(일반/Ctrl 클릭, 전체 선택 등)에서는 null 로 되돌린다. */
  const rangeBaseRef = useRef<Set<string> | null>(null);

  /** 앵커→타깃 범위 + 범위 시작 전 선택(base)의 합집합.
   *  탐색기 동작: Ctrl 로 A, B 를 고른 뒤 Shift+클릭 C → {A} ∪ (B..C).
   *  이어서 범위를 좁히면 base 는 남고 범위만 줄어든다. 예전에는 범위만
   *  남기고 새로 만들어서 Ctrl 로 고른 항목이 전부 사라졌다. */
  const buildRangeSelection = useCallback(
    (list: FileEntry[], fromPath: string, toPath: string): Set<string> => {
      const fromIdx = list.findIndex(e => e.path === fromPath);
      const toIdx = list.findIndex(e => e.path === toPath);
      if (fromIdx === -1 || toIdx === -1) return new Set(selectedRef.current);
      if (rangeBaseRef.current === null) {
        // 범위 시퀀스 시작 — 현재 선택에서 앵커만 뺀 것이 base.
        const base = new Set(selectedRef.current);
        base.delete(fromPath);
        rangeBaseRef.current = base;
      }
      const next = new Set(rangeBaseRef.current);
      const lo = Math.min(fromIdx, toIdx);
      const hi = Math.max(fromIdx, toIdx);
      for (let i = lo; i <= hi; i++) next.add(list[i]!.path);
      return next;
    },
    [],
  );

  const stableSelectRange = useCallback((fromPath: string, toPath: string) => {
    setSelected(buildRangeSelection(sortedRef.current, fromPath, toPath));
  }, [buildRangeSelection]);

  const stableHandleRowClick = useCallback((e: React.MouseEvent, entry: FileEntry) => {
    if (renamingPathRef.current === entry.path) return;
    // A row click is a mouse focus (see onMouseDown below).
    containerRef.current?.focus({ focusVisible: false } as FocusOptions);
    const anchor = lastSelectedRef.current;
    if (e.ctrlKey || e.metaKey) {
      setSelected(prev => {
        const next = new Set(prev);
        if (next.has(entry.path)) next.delete(entry.path);
        else next.add(entry.path);
        return next;
      });
      setLastSelected(entry.path);
      setSelCursor(entry.path);
      rangeBaseRef.current = null; // Ctrl 클릭 → 다음 Shift 범위는 여기서 새로 시작
    } else if (e.shiftKey && anchor) {
      // Shift+click: extend range from anchor to clicked row.
      // Only move the cursor; keep the anchor (lastSelected) fixed.
      stableSelectRange(anchor, entry.path);
      setSelCursor(entry.path);
    } else {
      setSelected(new Set([entry.path]));
      setLastSelected(entry.path);
      setSelCursor(entry.path);
      rangeBaseRef.current = null;
    }
  }, [stableSelectRange]);

  const stableHandleRowDblClick = useCallback((entry: FileEntry) => {
    if (renamingPathRef.current === entry.path) return;
    if (entry.isDir) {
      onNavigate(entry.path);
    } else {
      openItem(entry.path).catch(() => onFileOpen?.(entry.path));
    }
  }, [onNavigate, onFileOpen]);

  const startRowNativeDrag = useCallback((entry: FileEntry, source: HTMLElement) => {
    const selected = selectedRef.current;
    const paths = selected.has(entry.path)
      ? sortedRef.current.filter(item => selected.has(item.path)).map(item => item.path) : [entry.path];
    nativeDraggingRef.current = true;
    void startNativeFileDrag(paths).then(() => dragRefreshRef.current?.())
      .catch(error => { if (dragRefreshRef.current) setError(String(error)); })
      .finally(() => {
        nativeDraggingRef.current = false;
        source.dispatchEvent(new Event('dragend', { bubbles: true }));
      });
  }, []);

  const stableHandleRowDragStart = useCallback((e: React.DragEvent, entry: FileEntry) => {
    if (renamingPathRef.current === entry.path) return;
    const sel = selectedRef.current;
    const isInSelection = sel.has(entry.path);
    const paths = isInSelection
      ? sortedRef.current.filter(en => sel.has(en.path)).map(en => en.path)
      : [entry.path];
    if (supportsNativeFileDrag()) {
      // Cancel Chromium's text-only drag before starting the Shell file drag.
      e.preventDefault();
      startRowNativeDrag(entry, e.currentTarget as HTMLElement);
      return;
    }
    if (!e.dataTransfer) return;
    e.dataTransfer.effectAllowed = "copyMove";
    setHtmlDragSources(paths);
    e.dataTransfer.setData("application/x-tiles-paths", JSON.stringify(paths));
    e.dataTransfer.setData("text/plain", paths.join("\n"));
    e.dataTransfer.setData(
      "text/uri-list",
      paths
        .map(p => "file:///" + p.replace(/\\/g, "/").replace(/^\/+/, ""))
        .join("\r\n"),
    );
  }, [startRowNativeDrag]);

  /** Ref holding the latest handleContextMenu so memoized rows call the
   *  always-current version without needing it in their props. */
  const handleContextMenuRef = useRef<(e: React.MouseEvent, entry?: FileEntry) => void>(
    () => {}
  );

  // ---- Delete ----
  // `doDelete` doesn't perform the deletion directly — it opens the confirm
  // dialog. The dialog's onConfirm calls `performDelete`. This keeps the
  // confirm-then-act flow predictable across keyboard shortcuts, context
  // menus, and toolbar buttons.
  function doDelete(paths: string[], permanent = false) {
    if (paths.length === 0 || deletingRef.current) return;
    if (!path || paths.some(target => /^(?:[a-z]:[\\/]?|[\\/]{2}[^\\/]+[\\/]+[^\\/]+[\\/]?)$/i.test(target))) {
      alert('드라이브 또는 공유 루트는 삭제할 수 없습니다.'); return;
    }
    postFocusOriginRef.current = lastInputOrigin();
    setDeleteRequest({ paths: [...paths], permanent });
  }

  const deletingRef = useRef(false);
  async function performDelete(paths: string[], permanent: boolean) {
    if (deletingRef.current) return;
    deletingRef.current = true;
    try {
    // Capture the "where to focus after this completes" path before the list
    // mutates. Walks the current sorted array, finds the first surviving
    // neighbor below the deleted block (preferred), then above.
    const doomed = new Set(paths);
    let minIdx = sorted.length;
    let maxIdx = -1;
    for (let i = 0; i < sorted.length; i++) {
      if (doomed.has(sorted[i].path)) {
        if (i < minIdx) minIdx = i;
        if (i > maxIdx) maxIdx = i;
      }
    }
    let nextFocus: string | null = null;
    for (let i = maxIdx + 1; i < sorted.length; i++) {
      if (!doomed.has(sorted[i].path)) { nextFocus = sorted[i].path; break; }
    }
    if (!nextFocus) {
      for (let i = minIdx - 1; i >= 0; i--) {
        if (!doomed.has(sorted[i].path)) { nextFocus = sorted[i].path; break; }
      }
    }
    postDeleteFocusRef.current = nextFocus;

    try {
      if (permanent) {
        await deleteItems(paths);
        setSelected(new Set());
        load();
        return;
      }
      // recycleItems uses SHFileOperationW with FOF_ALLOWUNDO — moves items to
      // the Recycle Bin (recoverable). Returns a structured outcome.
      const outcome = await recycleItems(paths);
      if (outcome.status === 'ok') {
        setSelected(new Set());
        load();
      } else if (outcome.status === 'partial') {
        // 일부만 이동됨 — 새로고침으로 실제 상태 반영 + 알림(전부 삭제로 오인 방지).
        setSelected(new Set());
        load();
        alert(outcome.message ?? '일부 항목만 휴지통으로 옮겼어요.');
      } else if (outcome.status === 'cancelled') {
        // 사용자가 취소 — 아무것도 삭제 안 됨.
        postDeleteFocusRef.current = null;
      } else if (outcome.status === 'refused') {
        // 시작 전에 거절 — 아무것도 옮기지 않았으니 선택과 목록을 그대로 둔다.
        postDeleteFocusRef.current = null;
        alert(outcome.message ?? '휴지통으로 보낼 수 없어 아무것도 옮기지 않았습니다.');
      } else {
        // failed — 영구 삭제 폴백은 안전한 경우(canPermanent)에만 제안한다. 잠긴/접근
        // 불가 같은 일시적 실패는 영구 삭제로 escalate 하지 않고 재시도를 권한다.
        postDeleteFocusRef.current = null;
        setSelected(new Set()); load();
        alert(`휴지통 이동 중 오류: ${outcome.message ?? ''}\n일부 항목은 처리되었을 수 있어 목록을 갱신했습니다. 영구 삭제는 별도 명령으로만 가능합니다.`);
      }
    } catch (err) {
      // A batch can fail after earlier items have completed; reflect actual state.
      postDeleteFocusRef.current = null;
      setSelected(new Set()); load();
      alert(`삭제 오류: ${err}\n일부 항목은 이미 처리되었을 수 있어 목록을 갱신했습니다.`);
    }
    } finally { deletingRef.current = false; }
  }

  // ---- New folder ----
  async function doNewFolder() {
    // Captured now: the inline rename starts only after the reload.
    const origin = lastInputOrigin();
    const baseName = '새 폴더';
    const existingNames = new Set(entries.map(e => e.name));
    let name = baseName;
    let n = 2;
    while (existingNames.has(name)) {
      name = `${baseName} (${n++})`;
    }
    try {
      const newPath = await createFolder(path, name);
      // 생성된 폴더가 (정렬상 위치가 바뀌어도) 선택·스크롤되도록 포커스 타겟 지정.
      postDeleteFocusRef.current = newPath;
      postFocusOriginRef.current = origin;
      pendingRenameOriginRef.current = origin;
      // Start the inline rename only once the refreshed listing (with the new
      // row) has rendered — a fixed timer raced slow reloads and skipped it.
      pendingRenameRef.current = newPath;
      await load();
    } catch (err) {
      alert(`폴더 만들기 오류: ${err}`);
    }
  }

  // ---- Copy path ----
  async function copyPathToClipboard(paths: string[]) {
    try {
      // Match Windows Explorer's "Copy as path" (Shift+우클릭): wrap each path
      // in double quotes and join with CRLF. Quote-wrapping keeps spaces /
      // special chars usable when the path gets pasted into a cmd / shell.
      // Embedded `"` chars are rare in file paths; Explorer just leaves them
      // as-is and we follow suit (escaping would diverge from native UX).
      const formatted = paths.map((p) => `"${p}"`).join('\r\n');
      await navigator.clipboard.writeText(formatted);
    } catch (err) {
      // Clipboard API can fail when the webview lost focus to a system
      // dialog mid-action. Log so devtools shows what happened — the user
      // can retry with the menu item or shortcut.
      console.warn('copyPathToClipboard:', err);
    }
  }

  // ---- Keyboard shortcuts ----
  function handleKeyDown(e: React.KeyboardEvent) {
    if (renamingPath) {
      // 이름변경 중에는 입력창이 키를 가져가지만, 어떤 이유로든 입력창이
      // 마운트되지 않았을 때(가상 목록에서 대상 행이 화면 밖인 경우 등)
      // Escape 만은 여기서 받아 빠져나올 수 있게 한다 — 예전에는 모든 키를
      // 막아 마우스 클릭 외엔 복구할 방법이 없었다.
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelRename();
      }
      return;
    }

    const selArr = sorted.filter(en => selected.has(en.path));
    // Cursor: the moving end of a Shift+range (advances on each Shift+Arrow).
    // Falls back to the anchor (lastSelected) when no Shift+Arrow has been
    // pressed yet. This is the index used for all navigation calculations.
    const cursorPath = selCursor ?? lastSelected;
    const navIdx = cursorPath ? sorted.findIndex(en => en.path === cursorPath) : -1;

    // List mode (CSS columns, column-major fill) gets Left/Right column-jump
    // semantics. We compute rows-per-column at key-press time from the live
    // container width — robust against pane resize since CSS column count
    // is purely width-driven.
    // listRowsPerCol was used for CSS-column list mode Left/Right navigation;
    // list mode is now a single-column virtualizer, so this is unused but kept
    // to avoid changing the key handler structure below.
    const listRowsPerCol = (): number => 1;

    /** Per-mode "bring this flat index into view". */
    const scrollIndexIntoView = (idx: number) => {
      if (viewMode === 'details') {
        virtualizer.scrollToIndex(idx, { align: 'auto' });
      } else if (viewMode === 'list') {
        listVirtualizer.scrollToIndex(idx, { align: 'auto' });
      } else if (viewMode === 'tiles') {
        scrollTilesIndexIntoView(idx);
      } else if (viewMode === 'icons') {
        scrollIconsIndexIntoView(idx);
      }
    };

    // Grid modes get 2-D arrow navigation; linear modes just move ±1.
    const gridCols = isTilesMode ? tilesColumns : isIconMode ? iconsColumns : 1;
    const isGridMode = isTilesMode || isIconMode;

    // Alt+arrows belong to the panel (back / forward / up) — handling them here
    // too moved the selection as a side effect. Alt+Enter = properties, checked
    // before plain Enter (which used to win and open the file instead).
    if (e.altKey && e.key.startsWith('Arrow')) return;
    if (e.altKey && e.key === 'Enter') {
      e.preventDefault();
      if (selArr.length === 1) setPropertiesEntry(selArr[0]);
      return;
    }

    // Ctrl+Arrow (no Shift): move focus cursor ONLY — do not touch selected or
    // lastSelected. This lets the user roam through the list while keeping the
    // current multi-selection intact, matching Windows Explorer behaviour.
    if (e.ctrlKey && !e.shiftKey && (
      e.key === 'ArrowDown' || e.key === 'ArrowUp' ||
      e.key === 'ArrowLeft' || e.key === 'ArrowRight'
    )) {
      e.preventDefault();
      if (sorted.length === 0) return;
      const fromIdx = navIdx < 0 ? -1 : navIdx;
      let delta = 0;
      if (e.key === 'ArrowDown') {
        delta = isGridMode ? gridCols : 1;
      } else if (e.key === 'ArrowUp') {
        delta = isGridMode ? -gridCols : -1;
      } else if (e.key === 'ArrowRight') {
        // Right only moves in grid modes and list mode; no-op in details mode.
        if (isGridMode || isListMode) delta = 1;
      } else if (e.key === 'ArrowLeft') {
        // Left only moves in grid modes and list mode; no-op in details mode.
        if (isGridMode || isListMode) delta = -1;
      }
      if (delta === 0) return;
      const nextIdx = Math.max(0, Math.min(sorted.length - 1, fromIdx + delta));
      setSelCursor(sorted[nextIdx]?.path ?? null);
      scrollIndexIntoView(nextIdx);
      return;
    }

    if (isListMode && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      if (sorted.length === 0 || navIdx < 0) return;
      const step = listRowsPerCol();
      const delta = e.key === 'ArrowRight' ? step : -step;
      const nextIdx = Math.max(0, Math.min(sorted.length - 1, navIdx + delta));
      const next = sorted[nextIdx];
      if (!next) return;
      if (e.shiftKey && lastSelected) {
        selectRange(lastSelected, next.path);
        setSelCursor(next.path);
      } else {
        setSelected(new Set([next.path]));
        rangeBaseRef.current = null; // 범위가 아닌 선택 → 다음 Shift 범위는 새로 시작
        setLastSelected(next.path);
        setSelCursor(next.path);
      }
      // Bring the row into view — use the listVirtualizer for accurate scroll.
      listVirtualizer.scrollToIndex(nextIdx, { align: 'auto' });
      return;
    }

    if (isGridMode && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      if (sorted.length === 0 || navIdx < 0) return;
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const nextIdx = Math.max(0, Math.min(sorted.length - 1, navIdx + delta));
      const next = sorted[nextIdx];
      if (!next) return;
      if (e.shiftKey && lastSelected) {
        selectRange(lastSelected, next.path);
        setSelCursor(next.path);
      } else {
        setSelected(new Set([next.path]));
        rangeBaseRef.current = null; // 범위가 아닌 선택 → 다음 Shift 범위는 새로 시작
        setLastSelected(next.path);
        setSelCursor(next.path);
      }
      scrollIndexIntoView(nextIdx);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const step = isGridMode ? gridCols : 1;
      const fromIdx = navIdx < 0 ? -1 : navIdx;
      const nextIdx = Math.min(sorted.length - 1, fromIdx < 0 ? 0 : fromIdx + step);
      if (nextIdx >= 0 && sorted[nextIdx]) {
        const next = sorted[nextIdx];
        if (e.shiftKey && lastSelected) {
          selectRange(lastSelected, next.path);
          setSelCursor(next.path);
        } else {
          setSelected(new Set([next.path]));
          rangeBaseRef.current = null; // 범위가 아닌 선택 → 다음 Shift 범위는 새로 시작
          setLastSelected(next.path);
          setSelCursor(next.path);
        }
        scrollIndexIntoView(nextIdx);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const step = isGridMode ? gridCols : 1;
      const fromIdx = navIdx < 0 ? 0 : navIdx;
      const prevIdx = Math.max(0, fromIdx < 0 ? 0 : fromIdx - step);
      if (prevIdx >= 0 && sorted[prevIdx]) {
        const prev = sorted[prevIdx];
        if (e.shiftKey && lastSelected) {
          selectRange(lastSelected, prev.path);
          setSelCursor(prev.path);
        } else {
          setSelected(new Set([prev.path]));
          rangeBaseRef.current = null; // 범위가 아닌 선택 → 다음 Shift 범위는 새로 시작
          setLastSelected(prev.path);
          setSelCursor(prev.path);
        }
        scrollIndexIntoView(prevIdx);
      }
    } else if (e.key === 'Enter' && !e.altKey) {
      // 다중 선택도 연다 — 컨텍스트 메뉴의 "N개 항목 열기"와 같은 동작. 예전에는
      // 정확히 1개일 때만 동작해, 여러 개 골라 Enter 를 누르면 아무 일도 없었다.
      if (selArr.length === 1) stableHandleRowDblClick(selArr[0]);
      else if (selArr.length > 1) {
        for (const en of selArr) {
          if (en.isDir) continue; // 폴더 여러 개를 한 패널에서 동시에 열 수는 없다
          openItem(en.path).catch((err) => console.warn(`openItem failed for ${en.path}:`, err));
        }
      }
    } else if (e.key === 'Backspace') {
      // Windows Explorer: Backspace = Back (history); Alt+Up stays "up".
      e.preventDefault();
      (onGoBack ?? onGoUp)?.();
    } else if (e.key === 'F2') {
      if (selArr.length === 1) startRename(selArr[0]);
      else if (selArr.length > 1) multiRename(selArr);
    } else if (e.key === 'F5') {
      load();
    } else if (e.key === 'Delete') {
      e.preventDefault();
      // Shift+Delete = permanent (Windows convention); plain Delete = Recycle Bin.
      doDelete(selArr.map(en => en.path), e.shiftKey);
    } else if (e.ctrlKey && e.shiftKey && (e.key === 'N' || e.key === 'n')) {
      // Ctrl+Shift+N — new folder (Windows Explorer shortcut). Only meaningful
      // inside a real directory; the synthetic "내 PC" view doesn't have
      // writeable filesystem under it.
      if (path) {
        e.preventDefault();
        doNewFolder();
      }
    } else if (e.key === 'Escape') {
      setSelected(new Set());
      setLastSelected(null);
      setSelCursor(null);
    } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelected(new Set(sorted.map(en => en.path)));
      // 커서/앵커도 첫 항목으로 맞춘다 — 안 맞추면 이어지는 방향키가 예전 커서
      // 위치로 튀면서 방금 만든 전체 선택을 통째로 버린다.
      const first = sorted[0]?.path ?? null;
      setLastSelected(first);
      setSelCursor(first);
      rangeBaseRef.current = null;
    } else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') {
      // Ctrl+Shift+C = copy as path; must precede plain Ctrl+C.
      e.preventDefault();
      if (selArr.length > 0) copyPathToClipboard(selArr.map(en => en.path));
    } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      if (selArr.length > 0) onClipboardChange({ paths: selArr.map(en => en.path), mode: 'copy' });
    } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'x') {
      e.preventDefault();
      if (selArr.length > 0) onClipboardChange({ paths: selArr.map(en => en.path), mode: 'cut' });
    } else if (e.ctrlKey && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      onPasteRequest();
    } else if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      if (sorted.length === 0) return;
      const dir = e.key === 'PageDown' ? 1 : -1;
      let pageItems: number;
      if (isListMode) {
        const scrollEl = listVirtualScrollRef.current;
        pageItems = scrollEl ? Math.max(1, Math.floor(scrollEl.clientHeight / 22) - 1) : 10;
      } else if (isTilesMode) {
        const scrollEl = tilesScrollRef.current;
        const visRows = scrollEl ? Math.max(1, Math.floor(scrollEl.clientHeight / tilesRowH) - 1) : 4;
        pageItems = visRows * tilesColumns;
      } else if (isIconMode) {
        const scrollEl = iconsScrollRef.current;
        const visRows = scrollEl ? Math.max(1, Math.floor(scrollEl.clientHeight / iconsRowH) - 1) : 4;
        pageItems = visRows * iconsColumns;
      } else {
        const scrollEl = parentRef.current;
        pageItems = scrollEl ? Math.max(1, Math.floor(scrollEl.clientHeight / rowHeight) - 1) : 10;
      }
      const fromIdx = navIdx >= 0 ? navIdx : (dir > 0 ? -1 : sorted.length);
      const nextIdx = Math.min(sorted.length - 1, Math.max(0, fromIdx + dir * pageItems));
      const next = sorted[nextIdx];
      if (!next) return;
      if (e.shiftKey && lastSelected) {
        selectRange(lastSelected, next.path);
        setSelCursor(next.path);
      } else {
        setSelected(new Set([next.path]));
        rangeBaseRef.current = null; // 범위가 아닌 선택 → 다음 Shift 범위는 새로 시작
        setLastSelected(next.path);
        setSelCursor(next.path);
      }
      scrollIndexIntoView(nextIdx);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      if (sorted.length === 0) return;
      const nextIdx = e.key === 'Home' ? 0 : sorted.length - 1;
      const next = sorted[nextIdx];
      if (!next) return;
      if (e.shiftKey && lastSelected) {
        selectRange(lastSelected, next.path);
        setSelCursor(next.path);
      } else {
        setSelected(new Set([next.path]));
        rangeBaseRef.current = null; // 범위가 아닌 선택 → 다음 Shift 범위는 새로 시작
        setLastSelected(next.path);
        setSelCursor(next.path);
      }
      scrollIndexIntoView(nextIdx);
    } else if (e.key === ' ') {
      // Ctrl+Space: 커서 항목의 선택 여부만 토글(다중 선택에 마우스 없이 항목을
      //   더하거나 뺀다).
      // 그냥 Space: 커서 항목만 남기고 선택을 좁힌다 — Windows 탐색기 동작.
      //   예전에는 둘 다 토글이라, 한 개만 선택된 상태에서 Space 를 누르면
      //   **선택이 사라져** 이어지는 Enter/Delete/Ctrl+C 가 전부 무동작이 됐다.
      const targetPath = cursorPath;
      if (!targetPath) return;
      e.preventDefault();
      if (e.ctrlKey) {
        const next = new Set(selected);
        if (next.has(targetPath)) next.delete(targetPath);
        else next.add(targetPath);
        setSelected(next);
      } else {
        setSelected(new Set([targetPath]));
        rangeBaseRef.current = null; // 범위가 아닌 선택 → 다음 Shift 범위는 새로 시작
      }
      setLastSelected(targetPath);
      setSelCursor(targetPath);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== ' ') {
      // 타입-어헤드: 입력한 글자로 시작하는 파일명으로 포커스를 점프(Windows 탐색기
      // 방식). 연속 입력은 접두사로 누적되고, 같은 한 글자를 반복하면 그 글자로 시작
      // 하는 항목들을 순환한다. 버퍼는 마지막 입력 ~700ms 후 리셋. (수식키 없는 단일
      // 출력 문자만, Space 제외 — Space 는 선택 토글이라.)
      e.preventDefault();
      if (sorted.length === 0) return;
      const ta = typeAheadRef.current;
      if (ta.timer) clearTimeout(ta.timer);
      const sameChar = ta.buf.length === 1 && ta.buf.toLowerCase() === e.key.toLowerCase();
      ta.buf = sameChar ? ta.buf : ta.buf + e.key;
      ta.timer = setTimeout(() => { typeAheadRef.current.buf = ''; typeAheadRef.current.timer = null; }, 700);
      const prefix = ta.buf.toLowerCase();
      const n = sorted.length;
      const start = sameChar ? (navIdx < 0 ? 0 : navIdx + 1) : 0;
      let foundIdx = -1;
      for (let k = 0; k < n; k++) {
        const idx = (start + k) % n;
        if (sorted[idx]?.name.toLowerCase().startsWith(prefix)) { foundIdx = idx; break; }
      }
      if (foundIdx >= 0) {
        const next = sorted[foundIdx];
        setSelected(new Set([next.path]));
        rangeBaseRef.current = null; // 범위가 아닌 선택 → 다음 Shift 범위는 새로 시작
        setLastSelected(next.path);
        setSelCursor(next.path);
        scrollIndexIntoView(foundIdx);
      }
    }
  }

  // ---- Ctrl+Scroll view modes (details → list → tiles → icons) ----
  function handleWheel(e: React.WheelEvent) {
    if (!e.ctrlKey) { wheelDeltaRef.current = 0; return; }
    e.preventDefault();
    e.stopPropagation();
    if (!onViewModeChange) {
      setRowHeight(prev => Math.max(20, Math.min(128, prev + (e.deltaY < 0 ? 4 : -4))));
      return;
    }
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
    if (wheelDeltaRef.current && Math.sign(wheelDeltaRef.current) !== Math.sign(delta)) wheelDeltaRef.current = 0;
    wheelDeltaRef.current += delta;
    if (Math.abs(wheelDeltaRef.current) < 80) return;
    wheelDeltaRef.current = 0;
    if (viewModeRef.current === 'icons') {
      // Step from the size on screen, so a zoom the pane is too narrow for leaves no dead notches.
      const shown = fittingIconSize(iconZoomRef.current, iconsContainerWidth);
      const next = stepIconZoom(shown, delta < 0 ? 1 : -1, iconsContainerWidth);
      if (next !== shown) {
        iconZoomRef.current = next;
        setIconZoomSize(next);
        return;
      }
    }
    const modes: ViewMode[] = ['details', 'list', 'tiles', 'icons'];
    const index = modes.indexOf(viewModeRef.current);
    const next = modes[Math.max(0, Math.min(modes.length - 1, index + (delta < 0 ? 1 : -1)))];
    if (next !== viewModeRef.current) {
      viewModeRef.current = next;
      onViewModeChange(next);
    }
  }

  // Guard against re-entering the Windows Shell context menu while a previous
  // one is still up. Without this, two rapid right-clicks invoke the Tauri
  // command twice; the second call's WndProc subclassing nests inside the
  // first's modal message loop and overwrites the shared SHELL_OLD_PROC
  // thread-local. Once that escapes, the subclass leaks and the menu pops up
  // at unrelated clicks afterward.
  const shellMenuInFlightRef = useRef(false);

  // ---- Context menu ----
  function handleContextMenu(e: React.MouseEvent, entry?: FileEntry) {
    e.preventDefault();
    // An item's right-click bubbles on to the list's own handler, which has no entry.
    // The item already opened its menu; treating the bubble as an empty-area click
    // cleared the selection, so the item menu looked like the folder menu.
    if (!entry && !isEmptyAreaClick(e)) return;

    // Determine selection after this click
    let selSet = selected;
    if (entry && !selected.has(entry.path)) {
      selSet = new Set([entry.path]);
      setSelected(selSet);
      setLastSelected(entry.path);
      rangeBaseRef.current = null;
    }
    // The right-clicked item becomes the keyboard cursor (as with a click), so
    // arrows continue from it; an existing multi-selection keeps its anchor.
    if (entry) setSelCursor(entry.path);

    // Windows 탐색기 패리티: 빈 영역 우클릭은 현재 선택을 먼저 해제한다
    // (선택 강조가 남으면 폴더 배경 메뉴와 시각적으로 어긋난다).
    if (!entry) {
      setSelected(new Set());
      setLastSelected(null);
      setSelCursor(null);
    }
    // 우클릭 메뉴는 Windows 셸 메뉴뿐이다. 앱 자체 대체 메뉴는 셸 메뉴를 열 수 없을 때
    // (없는 폴더, 내 PC 빈 곳, 사라진 항목 등)에만 떴고, 그 자리에서는 항목 대부분이
    // 동작하지 않아 없앴다. 열지 못하면 아무것도 띄우지 않는다. 내 PC 는 실제 폴더가
    // 아니어서 배경 메뉴를 부르지 않는다.
    if (!entry && !path) return;

    if (shellMenuInFlightRef.current) return;
    shellMenuInFlightRef.current = true;
    const release = () => { shellMenuInFlightRef.current = false; };

    if (entry) {
      // Item right-click → native Windows Shell context menu (Open With,
      // properties, "Add to Archive", etc. — third-party extensions live here)
      const selArr = sorted.filter(en => selSet.has(en.path));
      showShellContextMenu(selArr.map(en => en.path))
        .then(acted => { if (acted) setTimeout(() => load(), 400); })
        .catch(err => {
          // Usually the item is gone (moved or deleted elsewhere): re-list so it disappears.
          console.warn('shell context menu:', err);
          void load();
        })
        .finally(release);
    } else {
      // Empty-area right-click → native shell background menu. The Rust side
      // intercepts the Explorer-host-dependent "Folder" verb (New > Folder)
      // and signals back with 'new-folder'; we route that to our own
      // doNewFolder so the inline rename UI works. Other verbs (third-party
      // extensions, paste, "Git Bash here", etc.) run normally and we
      // refresh the listing afterwards.
      showShellBackgroundMenu(path)
        .then((result) => {
          if (result === 'new-folder') {
            doNewFolder();
          } else if (result === 'acted') {
            setTimeout(() => load(), 400);
          }
        })
        .catch(err => console.warn('shell background menu:', err))
        .finally(release);
    }
  }
  // Keep the ref in sync so stable callbacks can call the latest version.
  handleContextMenuRef.current = handleContextMenu;

  /** Stable wrapper — rows pass this as onContextMenu. */
  const stableHandleContextMenu = useCallback((e: React.MouseEvent, entry?: FileEntry) => {
    handleContextMenuRef.current(e, entry);
  }, []);

  // ---- Expose via ref ----
  useImperativeHandle(ref, () => ({
    refresh: () => load(),
    newFolder: () => doNewFolder(),
    deleteSelected: () => {
      const selArr = sorted.filter(en => selectedRef.current.has(en.path));
      doDelete(selArr.map(en => en.path));
    },
    renameSelected: () => {
      const selArr = sorted.filter(en => selectedRef.current.has(en.path));
      if (selArr.length === 1) startRename(selArr[0]);
      else if (selArr.length > 1) multiRename(selArr);
    },
  }));

  // ---- Render helpers ----
  const containerStyle = {
    '--col-size-w': `${colWidths.size}px`,
    '--col-type-w': `${colWidths.type}px`,
    '--col-date-w': `${colWidths.date}px`,
    ...(colWidths.name !== null ? { '--col-name-w': `${colWidths.name}px` } : {}),
  } as React.CSSProperties;

  return (
    <div
      ref={el => {
        (containerRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
        if (listBodyRef) (listBodyRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
      }}
      className={`fe-file-list${isDropOver ? ' fe-drop-over' : ''}${colWidths.name !== null ? ' fe-cols-sized' : ''}`}
      style={containerStyle}
      tabIndex={0}
      onScrollCapture={event => {
        const scroller = event.target as HTMLElement;
        if (loadedPath !== path || !scroller.classList.contains('fe-list-scroll')) return;
        const positions = directoryScrollRef.current;
        const key = `${path}\0${viewMode}`;
        positions.delete(key);
        positions.set(key, scroller.scrollTop);
        if (positions.size > 32) positions.delete(positions.keys().next().value!);
      }}
      onKeyDown={handleKeyDown}
      onWheel={handleWheel}
      onMouseDown={event => {
        // Focus the list container on any mousedown so keyboard shortcuts
        // (Del, F2, arrows, Ctrl+C/X/V) reliably reach handleKeyDown after
        // a row click. Only focus if not already within us — avoids
        // interfering with inner focusable elements (rename input, etc.).
        // A press is a mouse focus: without focusVisible:false Chromium drew this script focus as keyboard
        // focus until some mouse focus had happened, so clicking another pane's list after startup showed
        // the outline. `focusVisible` is not in TypeScript's DOM types yet.
        if (!containerRef.current?.contains(document.activeElement)) {
          containerRef.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
        }
        nativeCandidateRef.current = null;
        if (event.button === 2 && !renamingPathRef.current) {
          // Right-button drag (Windows Explorer's drop menu): the selection when the row is part of it,
          // otherwise that row. A press released without moving still opens the context menu.
          const row = (event.target as Element).closest<HTMLElement>(ITEM_ROOT_SELECTOR);
          const entry = sortedRef.current[Number(row?.dataset.index ?? row?.dataset.idx)];
          if (row && entry) {
            const selected = selectedRef.current;
            const sources = selected.has(entry.path)
              ? sortedRef.current.filter(item => selected.has(item.path)).map(item => item.path) : [entry.path];
            trackRightDrag({
              sources, startX: event.clientX, startY: event.clientY,
              sourceRoot: event.currentTarget.closest<HTMLElement>('.fe-root'),
              drop: shellRightDrop,
            });
          }
          return;
        }
        if (event.button !== 0 || !supportsNativeFileDrag() || renamingPathRef.current) return;
        const target = event.target as Element;
        if (target.closest('input, textarea, button')) return;
        const row = target.closest<HTMLElement>(ITEM_ROOT_SELECTOR);
        const index = Number(row?.dataset.index ?? row?.dataset.idx);
        const entry = sortedRef.current[index];
        if (row && entry) {
          // Chromium can turn Shift+HTML-drag into text selection. Start the
          // native gesture from mouse movement instead, for every modifier.
          event.preventDefault();
          nativeCandidateRef.current = { entry, x: event.clientX, y: event.clientY };
        }
      }}
      onMouseMove={event => {
        const candidate = nativeCandidateRef.current;
        if (!candidate || nativeDraggingRef.current || !(event.buttons & 1)) return;
        if ((event.clientX - candidate.x) ** 2 + (event.clientY - candidate.y) ** 2 < 25) return;
        nativeCandidateRef.current = null;
        event.preventDefault();
        startRowNativeDrag(candidate.entry, event.currentTarget);
      }}
      onMouseUp={() => { nativeCandidateRef.current = null; }}
      onMouseLeave={() => { nativeCandidateRef.current = null; }}
      onClickCapture={event => { if (nativeDraggingRef.current) { event.preventDefault(); event.stopPropagation(); } }}
      onContextMenu={e => handleContextMenu(e)}
      onDragEnter={handleRootDragEnter}
      onDragOver={handleRootDragOver}
      onDragLeave={handleRootDragLeave}
      onDrop={handleRootDrop}
      onDragEnd={resetDropState}
    >
      {viewMode === 'details' && (
        <div className="fe-list-header" ref={headerRef}>
          <div className="fe-col-name" style={{ position: 'relative' }} onClick={() => handleSort('name')}>
            이름 <SortIcon field="name" currentField={sortField} dir={sortDir} />
            <ColumnDivider column="name" onResizeStart={handleColResizeStart} onFit={handleColFit} />
          </div>
          <div className="fe-col-size" style={{ position: 'relative' }} onClick={() => handleSort('size')}>
            크기 <SortIcon field="size" currentField={sortField} dir={sortDir} />
            <ColumnDivider column="size" onResizeStart={handleColResizeStart} onFit={handleColFit} />
          </div>
          <div className="fe-col-type" style={{ position: 'relative' }} onClick={() => handleSort('type')}>
            유형 <SortIcon field="type" currentField={sortField} dir={sortDir} />
            <ColumnDivider column="type" onResizeStart={handleColResizeStart} onFit={handleColFit} />
          </div>
          <div className="fe-col-date" style={{ position: 'relative' }} onClick={() => handleSort('modified')}>
            수정 날짜 <SortIcon field="modified" currentField={sortField} dir={sortDir} />
            <ColumnDivider column="date" onResizeStart={handleColResizeStart} onFit={handleColFit} />
          </div>
        </div>
      )}

      {showLoading && entries.length === 0 && <div className="fe-status">로딩 중...</div>}
      {error && <div className="fe-status fe-error">{error}</div>}
      {!loading && !error && sorted.length === 0 && (
        // 폴더가 실제로 빈 것과, 필터가 아무것도 못 맞춘 것을 구분한다 —
        // 예전에는 파일이 가득한 폴더에서도 필터가 0건이면 "비어 있습니다"라고
        // 해서 폴더가 잘못된 줄 알게 됐다.
        <div className="fe-status">
          {filterText
            ? `${josa(`'${filterText}'`, '과/와')} 일치하는 항목이 없습니다`
            : '폴더가 비어 있습니다'}
        </div>
      )}

      {isTilesMode ? (
        <div
          ref={tilesScrollRef}
          className="fe-list-scroll fe-tiles-virtual-scroll"
          onMouseDown={handleMarqueeMouseDown}
          onClick={e => {
            if (marqueeDraggedRef.current) return;
            if (isEmptyAreaClick(e)) setSelected(new Set());
          }}
        >
          <div style={{ height: `${tilesVirtualizer.getTotalSize() + GRID_PAD}px`, position: 'relative' }}>
            {marquee && (
              <div
                className="fe-marquee"
                style={{
                  position: 'absolute',
                  left: Math.min(marquee.x1, marquee.x2),
                  top: Math.min(marquee.y1, marquee.y2),
                  width: Math.abs(marquee.x2 - marquee.x1),
                  height: Math.abs(marquee.y2 - marquee.y1),
                  pointerEvents: 'none',
                }}
              />
            )}
            {tilesVirtualizer.getVirtualItems().map(vRow => {
              const rowEntries = tilesRows[vRow.index];
              if (!rowEntries) return null;
              return (
                <div
                  key={vRow.key}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: GRID_PAD,
                    right: GRID_PAD,
                    height: `${tilesRowH}px`,
                    transform: `translateY(${vRow.start + GRID_PAD}px)`,
                    display: 'flex',
                    gap: `${TILES_GAP}px`,
                  }}
                >
                  {rowEntries.map((entry, colIdx) => {
                    const flatIdx = vRow.index * tilesColumns + colIdx;
                    const isSel = selected.has(entry.path);
                    const isCut = cutSet.has(entry.path);
                    const isRenaming = renamingPath === entry.path;
                    return (
                      <TileCard
                        showExtensions={showExtensions}
                        key={entry.path}
                        entry={entry}
                        flatIndex={flatIdx}
                        isSelected={isSel}
                        isCursor={cursorPath === entry.path}
                        isCut={isCut}
                        isRenaming={isRenaming}
                        driveCapacity={!path ? driveCapacities.get(entry.path) : undefined}
                        renameValue={isRenaming ? renameValue : ''}
                        renameInputRef={renameInputRef}
                        onRenameChange={setRenameValue}
                        onRenameCommit={commitRename}
                        onRenameCancel={cancelRename}
                        onClick={stableHandleRowClick}
                        onDoubleClick={stableHandleRowDblClick}
                        onContextMenu={stableHandleContextMenu}
                        onDragStart={stableHandleRowDragStart}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      ) : isListMode ? (
        <div
          ref={listVirtualScrollRef}
          className="fe-list-scroll fe-list-virtual"
          onClick={e => { if (isEmptyAreaClick(e)) setSelected(new Set()); }}
        >
          <div style={{ height: `${listVirtualizer.getTotalSize()}px`, position: 'relative' }}>
            {listVirtualizer.getVirtualItems().map(item => {
              const entry = sorted[item.index];
              if (!entry) return null;
              const isSel = selected.has(entry.path);
              const isCut = cutSet.has(entry.path);
              const isRenaming = renamingPath === entry.path;
              return (
                <ListRow
                  showExtensions={showExtensions}
                  key={item.key}
                  entry={entry}
                  virtualIndex={item.index}
                  virtualStart={item.start}
                  isSelected={isSel}
                  isCursor={cursorPath === entry.path}
                  isCut={isCut}
                  isRenaming={isRenaming}
                  renameValue={isRenaming ? renameValue : ''}
                  renameInputRef={renameInputRef}
                  onRenameChange={setRenameValue}
                  onRenameCommit={commitRename}
                  onRenameCancel={cancelRename}
                  onClick={stableHandleRowClick}
                  onDoubleClick={stableHandleRowDblClick}
                  onContextMenu={stableHandleContextMenu}
                  onDragStart={stableHandleRowDragStart}
                />
              );
            })}
          </div>
        </div>
      ) : isIconMode ? (
        <div
          ref={iconsScrollRef}
          className="fe-list-scroll fe-icons-virtual-scroll"
          onMouseDown={handleMarqueeMouseDown}
          onClick={e => {
            if (marqueeDraggedRef.current) return;
            if (isEmptyAreaClick(e)) setSelected(new Set());
          }}
        >
          <div style={{ height: `${iconsVirtualizer.getTotalSize() + GRID_PAD}px`, position: 'relative' }}>
            {marquee && (
              <div
                className="fe-marquee"
                style={{
                  position: 'absolute',
                  left: Math.min(marquee.x1, marquee.x2),
                  top: Math.min(marquee.y1, marquee.y2),
                  width: Math.abs(marquee.x2 - marquee.x1),
                  height: Math.abs(marquee.y2 - marquee.y1),
                  pointerEvents: 'none',
                }}
              />
            )}
            {iconsVirtualizer.getVirtualItems().map(vRow => {
              const rowEntries = iconsRows[vRow.index];
              if (!rowEntries) return null;
              return (
                <div
                  key={vRow.key}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: GRID_PAD,
                    right: GRID_PAD,
                    height: `${iconsRowH}px`,
                    transform: `translateY(${vRow.start + GRID_PAD}px)`,
                    display: 'flex',
                    gap: `${ICON_GAP}px`,
                    alignItems: 'flex-start',
                  }}
                >
                  {rowEntries.map((entry, colIdx) => {
                    const flatIdx = vRow.index * iconsColumns + colIdx;
                    const isSel = selected.has(entry.path);
                    const isCut = cutSet.has(entry.path);
                    const isRenaming = renamingPath === entry.path;
                    return (
                      <IconCell
                        showExtensions={showExtensions}
                        key={entry.path}
                        entry={entry}
                        flatIndex={flatIdx}
                        isSelected={isSel}
                        isCursor={cursorPath === entry.path}
                        isCut={isCut}
                        isRenaming={isRenaming}
                        anyRenaming={!!renamingPath}
                        iconSize={iconSize}
                        cellWidth={iconCellW}
                        renameValue={isRenaming ? renameValue : ''}
                        renameInputRef={renameInputRef}
                        onRenameChange={setRenameValue}
                        onRenameCommit={commitRename}
                        onRenameCancel={cancelRename}
                        onClick={stableHandleRowClick}
                        onDoubleClick={stableHandleRowDblClick}
                        onContextMenu={stableHandleContextMenu}
                        onDragStart={stableHandleRowDragStart}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div
          ref={parentRef}
          className="fe-list-scroll fe-details-scroll"
          onScroll={e => headerRef.current?.style.setProperty('--fe-scroll-x', `${-e.currentTarget.scrollLeft}px`)}
          onMouseDown={handleMarqueeMouseDown}
          onClick={e => {
            if (marqueeDraggedRef.current) return;
            if (isEmptyAreaClick(e)) setSelected(new Set());
          }}
        >
          <div style={{ height: `${virtualizer.getTotalSize()}px`, minWidth: `${rowWidth(colWidths)}px`, position: 'relative' }}>
            {marquee && (
              <div
                className="fe-marquee"
                style={{
                  position: 'absolute',
                  left: Math.min(marquee.x1, marquee.x2),
                  top: Math.min(marquee.y1, marquee.y2),
                  width: Math.abs(marquee.x2 - marquee.x1),
                  height: Math.abs(marquee.y2 - marquee.y1),
                  pointerEvents: 'none',
                }}
              />
            )}
            {virtualizer.getVirtualItems().map(item => {
              const entry = sorted[item.index];
              if (!entry) return null;
              const isSel = selected.has(entry.path);
              const isCut = cutSet.has(entry.path);
              const isRenaming = renamingPath === entry.path;
              return (
                <DetailsRow
                  showExtensions={showExtensions}
                  key={item.key}
                  entry={entry}
                  virtualIndex={item.index}
                  virtualStart={item.start}
                  measureElement={virtualizer.measureElement}
                  isSelected={isSel}
                  isCursor={cursorPath === entry.path}
                  isCut={isCut}
                  isRenaming={isRenaming}
                  rowHeight={rowHeight}
                  driveCapacity={!path ? driveCapacities.get(entry.path) : undefined}
                  renameValue={isRenaming ? renameValue : ''}
                  renameInputRef={renameInputRef}
                  onRenameChange={setRenameValue}
                  onRenameCommit={commitRename}
                  onRenameCancel={cancelRename}
                  onClick={stableHandleRowClick}
                  onDoubleClick={stableHandleRowDblClick}
                  onContextMenu={stableHandleContextMenu}
                  onDragStart={stableHandleRowDragStart}
                />
              );
            })}
          </div>
        </div>
      )}

      {propertiesEntry && (
        <PropertiesDialog
          title={propertiesEntry.name}
          icon={propertiesEntry.isDir
            ? <DirectoryIcon entry={propertiesEntry} size={32} />
            : <FileIcon size={32} extension={propertiesEntry.extension} name={propertiesEntry.name} />}
          onCancel={closeProperties}
        >
          {isDrivePath(propertiesEntry.path) ? (
            <DrivePropertiesBody capacity={driveCapacity} />
          ) : (
            <table className="fe-props-table">
              <tbody>
                <tr><td>유형</td><td>{propertiesEntry.isDir ? '파일 폴더' : `${propertiesEntry.extension?.toUpperCase() ?? ''} 파일`}</td></tr>
                <tr><td>위치</td><td className="fe-props-path">{propertiesEntry.path.split('\\').slice(0, -1).join('\\')}</td></tr>
                {propertiesEntry.isDir
                  ? <FolderSizeRows path={propertiesEntry.path} />
                  : <tr><td>크기</td><td>{formatSize(propertiesEntry.size)} ({propertiesEntry.size.toLocaleString()} 바이트)</td></tr>}
                <tr><td>수정한 날짜</td><td>{formatDate(propertiesEntry.modified)}</td></tr>
                <tr><td>특성</td><td>{propertiesEntry.isHidden ? '숨김' : '일반'}</td></tr>
              </tbody>
            </table>
          )}
        </PropertiesDialog>
      )}

      {deleteRequest && (
        <ConfirmDialog
          title={deleteRequest.permanent ? '항목을 영구 삭제할까요?' : '항목을 휴지통으로 옮길까요?'}
          danger={deleteRequest.permanent}
          confirmLabel={deleteRequest.permanent ? '영구 삭제' : '휴지통으로 이동'}
          body={
            <DeleteSummary
              paths={deleteRequest.paths}
              permanent={deleteRequest.permanent}
            />
          }
          onConfirm={() => {
            const req = deleteRequest;
            setDeleteRequest(null);
            performDelete(req.paths, req.permanent);
          }}
          onCancel={() => setDeleteRequest(null)}
        />
      )}

      {/* F5: UNC Credential Dialog */}
      {credentialServer && (
        <CredentialDialog
          server={credentialServer}
          onConnect={async (username, password) => {
            await connectNetworkShare(credentialServer, username || null, password || null);
            setCredentialServer(null);
            credentialPathRef.current = null;
            // Retry the directory load after successful auth.
            load();
          }}
          onCancel={() => {
            setCredentialServer(null);
            // Show a plain error so the user sees why listing failed.
            setError('연결이 취소되었습니다. 자격 증명이 필요한 서버입니다.');
          }}
        />
      )}
    </div>
  );
});

// Pretty per-file summary inside the delete confirm dialog. Pulled out so it
// can render up to 6 sample names and fall back to "+N more" for big batches.
/** Drive-specific Properties body — capacity bar + filesystem details.
 *  Shown when the user opens 속성 on a `C:\` / `D:\` entry from the
 *  synthetic "내 PC" view. Renders a placeholder while loading and
 *  "확인되지 않음" when the OS reports a 0-byte total (drive not ready). */
function DrivePropertiesBody({ capacity }: { capacity: DriveCapacity | null }) {
  if (!capacity) {
    return <div className="fe-props-loading">읽는 중…</div>;
  }
  const known = capacity.totalBytes > 0;
  const usedPct = known
    ? Math.round((capacity.usedBytes / capacity.totalBytes) * 1000) / 10
    : 0;
  const fmt = (n: number) => {
    // ~Explorer-style: GB with 1 decimal, plus byte count in parens.
    const gb = n / (1024 * 1024 * 1024);
    return `${gb.toFixed(1)} GB (${n.toLocaleString()} 바이트)`;
  };
  return (
    <>
      <table className="fe-props-table">
        <tbody>
          <tr><td>유형</td><td>로컬 디스크</td></tr>
          <tr><td>파일 시스템</td><td>{capacity.fileSystem || '알 수 없음'}</td></tr>
          <tr><td>레이블</td><td>{capacity.label || '(없음)'}</td></tr>
          <tr><td>사용한 공간</td><td>{known ? fmt(capacity.usedBytes) : '확인되지 않음'}</td></tr>
          <tr><td>사용 가능한 공간</td><td>{known ? fmt(capacity.freeBytes) : '확인되지 않음'}</td></tr>
          <tr><td>용량</td><td>{known ? fmt(capacity.totalBytes) : '확인되지 않음'}</td></tr>
        </tbody>
      </table>
      {known && (
        <div className="fe-drive-bar-wrap">
          <div className="fe-drive-bar">
            <div className="fe-drive-bar-fill" style={{ width: `${usedPct}%` }} />
          </div>
          <div className="fe-drive-bar-label">{usedPct}% 사용</div>
        </div>
      )}
    </>
  );
}

// ---- F2: Image thumbnail component ----
// Renders an <img> using Tauri's asset protocol URL. Falls back to a
// FileIcon on error (covers web-only dev, unreadable files, non-image types).
interface ThumbnailImgProps {
  entry: FileEntry;
  size: number;
}
function ThumbnailImg({ entry, size }: ThumbnailImgProps) {
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(thumbnailRevision);
  useEffect(() => subscribeThumbnails(setRevision), []);
  useEffect(() => setFailed(false), [entry.path, entry.modified, entry.size, revision]);
  if (failed || !(IMAGE_EXTS.has(entry.extension?.toLowerCase() ?? '') || VIDEO_EXTS.has(entry.extension?.toLowerCase() ?? ''))) {
    return <FileIcon size={size} extension={entry.extension} name={entry.name} />;
  }
  return (
    <img
      // thumb://…?w= — Rust 가 축소된 JPEG 를 만들어 디스크에 캐시해 돌려준다.
      // 원본을 그대로 받으면 140px 칸 하나를 그리려고 수천만 화소를 디코드하게
      // 돼(브라우저가 전체 해상도로 디코드 후 CSS 축소) 이미지가 많은 폴더에서
      // 메모리·CPU 가 선형으로 폭증했다. 요청 폭은 표시 크기의 2배 이상인 128/256/512 중 하나(thumbnailWidth).
      src={convertFileSrc(entry.path, 'thumb') + `?w=${thumbnailWidth(size)}&v=${entry.modified}-${entry.size}&r=${revision}`}
      loading="lazy"
      decoding="async"
      className="fe-thumb-img"
      style={{ width: size, height: size }}
      onError={() => setFailed(true)}
      alt=""
    />
  );
}

function DirectoryIcon({ entry, size }: ThumbnailImgProps) {
  return entry.drive
    ? <DriveIcon size={size} driveType={entry.drive.driveType} label={entry.drive.label} />
    : <FolderIcon size={size} />;
}

// ---- F3: Inline drive usage bar for the "내 PC" view ----
/** Divider on the right edge of a details header cell: drag to size the column, double-click to fit. */
function ColumnDivider({ column, onResizeStart, onFit }: {
  column: ColumnKey;
  onResizeStart: (e: React.MouseEvent, column: ColumnKey) => void;
  onFit: (e: React.MouseEvent, column: ColumnKey) => void;
}) {
  return (
    <span
      className="fe-col-resize-handle"
      title="열 너비 조절 (두 번 누르면 내용에 맞춤)"
      onMouseDown={e => onResizeStart(e, column)}
      onDoubleClick={e => onFit(e, column)}
      onClick={e => e.stopPropagation()}
    />
  );
}

function DriveUsageBar({ capacity }: { capacity: DriveCapacity | undefined }) {
  if (!capacity || capacity.totalBytes === 0) return null;
  const usedPct = Math.min(100, (capacity.usedBytes / capacity.totalBytes) * 100);
  const freeGb = (capacity.freeBytes / (1024 * 1024 * 1024)).toFixed(1);
  const totalGb = (capacity.totalBytes / (1024 * 1024 * 1024)).toFixed(1);
  const critical = usedPct >= 90;
  return (
    <div className="fe-drive-usage">
      <div className="fe-drive-usage-bar">
        <div
          className={`fe-drive-usage-fill${critical ? ' fe-drive-usage-critical' : ''}`}
          style={{ width: `${usedPct.toFixed(1)}%` }}
        />
      </div>
      <span className="fe-drive-usage-text">{freeGb} GB 사용 가능 / 총 {totalGb} GB</span>
    </div>
  );
}

function DeleteSummary({ paths, permanent }: { paths: string[]; permanent: boolean }) {
  const max = 6;
  const sample = paths.slice(0, max);
  const extra = paths.length - sample.length;
  return (
    <>
      <div>
        {paths.length === 1
          ? <>1개 항목</>
          : <><strong>{paths.length}</strong>개 항목</>}
        {permanent ? '을 영구적으로 삭제합니다.' : '을 휴지통으로 이동합니다.'}
      </div>
      {sample.length > 0 && (
        <ul className="fe-delete-list">
          {sample.map((name, i) => <li key={i}>{name}</li>)}
          {extra > 0 && <li className="fe-delete-more">+ {extra}개 더</li>}
        </ul>
      )}
      {permanent && (
        <div className="fe-modal-hint">
          이 작업은 되돌릴 수 없어요.
        </div>
      )}
    </>
  );
}

// ---- Shared row-callback prop types ----
interface RowCallbackProps {
  showExtensions: boolean;
  onClick: (e: React.MouseEvent, entry: FileEntry) => void;
  onDoubleClick: (entry: FileEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  onDragStart: (e: React.DragEvent, entry: FileEntry) => void;
}

interface RenameProps {
  isRenaming: boolean;
  renameValue: string;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  onRenameChange: (v: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
}

// ---- DetailsRow — memoized virtualizer row for Details mode ----
interface DetailsRowProps extends RowCallbackProps, RenameProps {
  entry: FileEntry;
  virtualIndex: number;
  virtualStart: number;
  measureElement: (el: Element | null) => void;
  isSelected: boolean;
  isCursor: boolean;
  isCut: boolean;
  rowHeight: number;
  /** F3: Drive capacity for "내 PC" drive rows (undefined for normal entries). */
  driveCapacity?: DriveCapacity;
}

const DetailsRow = memo(function DetailsRow({
  entry, virtualIndex, virtualStart, measureElement,
  isSelected, isCursor, isCut, rowHeight, driveCapacity,
  isRenaming, renameValue, renameInputRef,
  onRenameChange, onRenameCommit, onRenameCancel,
  onClick, onDoubleClick, onContextMenu, onDragStart, showExtensions,
}: DetailsRowProps) {
  const iconSz = rowHeight <= 28 ? 16 : Math.min(rowHeight - 8, 32);
  let cls = 'fe-list-row';
  if (isSelected) cls += ' fe-selected';
  if (isCursor) cls += ' fe-cursor';
  if (isCut) cls += ' fe-cut';
  if (entry.isHidden) cls += ' fe-hidden-item';

  return (
    <div
      data-index={virtualIndex}
      data-drop-directory={entry.isDir ? entry.path : undefined}
      ref={measureElement}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        // The row's 2px side margins (explorer.css) stay inside the list: no sideways scroll at rest.
        width: 'calc(100% - 4px)',
        height: `${rowHeight}px`,
        transform: `translateY(${virtualStart}px)`,
      }}
      className={cls}
      draggable={!isRenaming && !supportsNativeFileDrag()}
      onDragStart={e => onDragStart(e, entry)}
      onClick={e => onClick(e, entry)}
      onDoubleClick={() => onDoubleClick(entry)}
      onContextMenu={e => onContextMenu(e, entry)}
    >
      <div className="fe-col-name">
        <span className="fe-file-icon">
          {entry.isDir
            ? <DirectoryIcon entry={entry} size={iconSz} />
            : <FileIcon size={iconSz} extension={entry.extension} name={entry.name} />
          }
        </span>
        {isRenaming ? (
          <input
            ref={renameInputRef}
            className="fe-rename-input"
            value={renameValue}
            onChange={e => onRenameChange(e.currentTarget.value)}
            onCompositionEnd={e => onRenameChange(e.currentTarget.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !(e.nativeEvent as { isComposing?: boolean }).isComposing) { e.stopPropagation(); onRenameCommit(); }
              else if (e.key === 'Escape') { e.stopPropagation(); onRenameCancel(); }
            }}
            onBlur={onRenameCommit}
            onClick={e => e.stopPropagation()}
          />
        ) : (
          <span className="fe-file-name" title={entry.name}>{fileDisplayName(entry, showExtensions)}</span>
        )}
      </div>
      <div className="fe-col-size">
        {driveCapacity
          ? <DriveUsageBar capacity={driveCapacity} />
          : (entry.isDir ? '' : formatSize(entry.size))
        }
      </div>
      <div className="fe-col-type">{entry.isDir ? '폴더' : (entry.extension?.toUpperCase() ?? '')}</div>
      <div className="fe-col-date">{formatDate(entry.modified)}</div>
    </div>
  );
});

// ---- ListRow — memoized virtualizer row for List mode ----
interface ListRowProps extends RowCallbackProps, RenameProps {
  entry: FileEntry;
  virtualIndex: number;
  virtualStart: number;
  isSelected: boolean;
  isCursor: boolean;
  isCut: boolean;
}

const ListRow = memo(function ListRow({
  entry, virtualIndex, virtualStart,
  isSelected, isCursor, isCut,
  isRenaming, renameValue, renameInputRef,
  onRenameChange, onRenameCommit, onRenameCancel,
  onClick, onDoubleClick, onContextMenu, onDragStart, showExtensions,
}: ListRowProps) {
  let cls = 'fe-list-virtual-row';
  if (isSelected) cls += ' fe-row-sel';
  if (isCursor) cls += ' fe-cursor';
  if (isCut) cls += ' fe-row-cut';

  return (
    <div
      data-idx={virtualIndex}
      data-drop-directory={entry.isDir ? entry.path : undefined}
      style={{ transform: `translateY(${virtualStart}px)` }}
      className={cls}
      draggable={!isRenaming && !supportsNativeFileDrag()}
      onDragStart={e => onDragStart(e, entry)}
      onClick={e => onClick(e, entry)}
      onDoubleClick={() => onDoubleClick(entry)}
      onContextMenu={e => onContextMenu(e, entry)}
      title={entry.name}
    >
      <span className="fe-list-multi-icon">
        {entry.isDir
          ? <DirectoryIcon entry={entry} size={16} />
          : <FileIcon size={16} extension={entry.extension} name={entry.name} />
        }
      </span>
      {isRenaming ? (
        <input
          ref={renameInputRef}
          className="fe-rename-input"
          value={renameValue}
          onChange={e => onRenameChange(e.currentTarget.value)}
          onCompositionEnd={e => onRenameChange(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !(e.nativeEvent as { isComposing?: boolean }).isComposing) { e.stopPropagation(); onRenameCommit(); }
            else if (e.key === 'Escape') { e.stopPropagation(); onRenameCancel(); }
          }}
          onBlur={onRenameCommit}
          onClick={e => e.stopPropagation()}
        />
      ) : (
        <span className="fe-list-multi-name" title={entry.name}>{fileDisplayName(entry, showExtensions)}</span>
      )}
    </div>
  );
});

// ---- TileCard — memoized card for Tiles mode ----
interface TileCardProps extends RowCallbackProps, RenameProps {
  entry: FileEntry;
  flatIndex: number;
  isSelected: boolean;
  isCursor: boolean;
  isCut: boolean;
  /** F3: Drive capacity for "내 PC" drive rows (undefined for normal entries). */
  driveCapacity?: DriveCapacity;
}

const TileCard = memo(function TileCard({
  entry, flatIndex, isSelected, isCursor, isCut, driveCapacity,
  isRenaming, renameValue, renameInputRef,
  onRenameChange, onRenameCommit, onRenameCancel,
  onClick, onDoubleClick, onContextMenu, onDragStart, showExtensions,
}: TileCardProps) {
  const typeLabel = entry.isDir
    ? '폴더'
    : (entry.extension ? entry.extension.toUpperCase() : '파일');
  const sizeLabel = entry.isDir ? '' : formatSize(entry.size);
  // F2: Use thumbnail for image files.
  const isImage = !entry.isDir && (IMAGE_EXTS.has(entry.extension?.toLowerCase() ?? '') || VIDEO_EXTS.has(entry.extension?.toLowerCase() ?? ''));

  return (
    <div
      className={`fe-tile-card${isSelected ? ' fe-row-sel' : ''}${isCursor ? ' fe-cursor' : ''}${isCut ? ' fe-row-cut' : ''}`}
      data-index={flatIndex}
      data-drop-directory={entry.isDir ? entry.path : undefined}
      draggable={!isRenaming && !supportsNativeFileDrag()}
      onDragStart={e => onDragStart(e, entry)}
      onClick={e => onClick(e, entry)}
      onDoubleClick={() => onDoubleClick(entry)}
      onContextMenu={e => onContextMenu(e, entry)}
      title={entry.name}
    >
      <span className="fe-tile-icon">
        {entry.isDir
          ? <DirectoryIcon entry={entry} size={36} />
          : isImage
            ? <ThumbnailImg entry={entry} size={36} />
            : <FileIcon size={36} extension={entry.extension} name={entry.name} />
        }
      </span>
      <div className="fe-tile-meta">
        {isRenaming ? (
          <input
            ref={renameInputRef}
            className="fe-rename-input"
            value={renameValue}
            onChange={e => onRenameChange(e.currentTarget.value)}
            onCompositionEnd={e => onRenameChange(e.currentTarget.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !(e.nativeEvent as { isComposing?: boolean }).isComposing) { e.stopPropagation(); onRenameCommit(); }
              else if (e.key === 'Escape') { e.stopPropagation(); onRenameCancel(); }
            }}
            onBlur={onRenameCommit}
            onClick={e => e.stopPropagation()}
          />
        ) : (
          <span className="fe-tile-name" title={entry.name}>{fileDisplayName(entry, showExtensions)}</span>
        )}
        <span className="fe-tile-sub">
          {sizeLabel ? `${typeLabel} · ${sizeLabel}` : typeLabel}
        </span>
        {driveCapacity && <DriveUsageBar capacity={driveCapacity} />}
      </div>
    </div>
  );
});

// ---- IconCell — memoized cell for Icons mode ----
interface IconCellProps extends RowCallbackProps, RenameProps {
  entry: FileEntry;
  flatIndex: number;
  isSelected: boolean;
  isCursor: boolean;
  isCut: boolean;
  /** Whether ANY row is being renamed (used for draggable attr). */
  anyRenaming: boolean;
  iconSize: number;
  /** Explicit pixel width for the cell (drives flex-shrink:0 sizing). */
  cellWidth: number;
}

const IconCell = memo(function IconCell({
  entry, flatIndex, isSelected, isCursor, isCut, anyRenaming, iconSize, cellWidth,
  isRenaming, renameValue, renameInputRef,
  onRenameChange, onRenameCommit, onRenameCancel,
  onClick, onDoubleClick, onContextMenu, onDragStart, showExtensions,
}: IconCellProps) {
  let cls = 'fe-icon-cell';
  if (isSelected) cls += ' fe-selected';
  if (isCursor) cls += ' fe-cursor';
  if (isCut) cls += ' fe-cut';
  if (entry.isHidden) cls += ' fe-hidden-item';
  // F2: Use thumbnail for image files.
  const isImage = !entry.isDir && (IMAGE_EXTS.has(entry.extension?.toLowerCase() ?? '') || VIDEO_EXTS.has(entry.extension?.toLowerCase() ?? ''));

  return (
    <div
      className={cls}
      data-index={flatIndex}
      data-drop-directory={entry.isDir ? entry.path : undefined}
      style={{ width: `${cellWidth}px`, flexShrink: 0 }}
      draggable={!anyRenaming && !supportsNativeFileDrag()}
      onDragStart={e => onDragStart(e, entry)}
      onClick={e => onClick(e, entry)}
      onDoubleClick={() => onDoubleClick(entry)}
      onContextMenu={e => onContextMenu(e, entry)}
    >
      <span className="fe-icon-cell-icon">
        {entry.isDir
          ? <DirectoryIcon entry={entry} size={iconSize} />
          : isImage
            ? <ThumbnailImg entry={entry} size={iconSize} />
            : <FileIcon size={iconSize} extension={entry.extension} name={entry.name} />
        }
      </span>
      {isRenaming ? (
        <input
          ref={renameInputRef}
          className="fe-rename-input fe-icon-rename"
          value={renameValue}
          onChange={e => onRenameChange(e.currentTarget.value)}
          onCompositionEnd={e => onRenameChange(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !(e.nativeEvent as { isComposing?: boolean }).isComposing) { e.stopPropagation(); onRenameCommit(); }
            else if (e.key === 'Escape') { e.stopPropagation(); onRenameCancel(); }
          }}
          onBlur={onRenameCommit}
          onClick={e => e.stopPropagation()}
        />
      ) : (
        <span className="fe-icon-name" title={entry.name}>{fileDisplayName(entry, showExtensions)}</span>
      )}
    </div>
  );
});

export default FileList;
