import { memo, useState, useRef, useCallback, useEffect, useMemo } from 'react';
import FileTree from './FileTree';
import QuickLocations from './QuickLocations';
import { renamedPath, subscribeRenames } from '../lib/directoryChanges';
import { sameWindowsPath } from '../../../file-domain/path';
import FileList from './FileList';
import type { FileListRef } from './FileList';
import AddressBar from './AddressBar';
import TitleBar from './TitleBar';
import Toolbar from './Toolbar';
import type { Theme, ViewMode } from './Toolbar';
import {
  getDrives, getParentPath, copyItems, moveItems, dirSignature, openItem,
  findPasteConflicts, cancelPaste, setClipboardFiles, getClipboardFiles, shellPasteTo, type PasteMode, type ClipboardFiles,
} from '../hooks/useFileSystem';
import { choosePasteSource } from '../lib/pasteSource';
import { expandEnvVars, isNavigablePath, isUncServerRoot, knownEnvVars } from '../lib/pathInput';
import { isNotFoundError } from '../lib/fileName';
import { josa } from '../lib/korean';
import { ConflictDialog, PasteProgressDialog, type ConflictChoice } from './Dialog';
import { listen } from '@tauri-apps/api/event';
import { getRecentPaths, addRecentPath } from '../lib/recentPaths';
import { getClipboard, setClipboard as setSharedClipboard, subscribeClipboard } from '../lib/clipboardStore';
import type { FileEntry } from '../types';
import '../explorer.css';
import { useExplorerPreferences, getExplorerPreferences, updateExplorerPreferences } from '../lib/explorerPreferences';
import { beginFileOperation, updateFileOperation, finishFileOperation, queueFileOperation } from '../lib/fileOperations';
import { EXPLORER_COMMAND_EVENT, type ExplorerCommandId } from '../lib/explorerCommands';

const MemoFileTree = memo(FileTree);
const MemoQuickLocations = memo(QuickLocations);

/** Cut items being pasted right now, in any explorer. The clipboard is emptied only when the move
 *  is over (after the progress dialog's minimum time), so a second Ctrl+V before that would move the
 *  same, already moved items again and ask about a name conflict with themselves. */
const cutPastesInFlight = new Set<string>();

// ---- F4: View preference persistence ----
interface ViewPrefs {
  viewMode: ViewMode;
  treeWidth: number;
  treeCollapsed: boolean;
}
const VIEW_PREFS_KEY = 'fe.viewPrefs';

function loadViewPrefs(fallback: ViewPrefs): ViewPrefs {
  try {
    const raw = localStorage.getItem(VIEW_PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ViewPrefs>;
    return {
      viewMode: (['details', 'list', 'icons', 'tiles'] as ViewMode[]).includes(parsed.viewMode as ViewMode)
        ? (parsed.viewMode as ViewMode)
        : fallback.viewMode,
      treeWidth: typeof parsed.treeWidth === 'number' && parsed.treeWidth >= 160 && parsed.treeWidth <= 500
        ? parsed.treeWidth
        : fallback.treeWidth,
      treeCollapsed: typeof parsed.treeCollapsed === 'boolean'
        ? parsed.treeCollapsed
        : fallback.treeCollapsed,
    };
  } catch {
    return fallback;
  }
}

function saveViewPrefs(prefs: ViewPrefs): void {
  try { localStorage.setItem(VIEW_PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

interface Props {
  initialPath?: string;
  onFileOpen?: (path: string) => void;
  onSelectionChange?: (entries: FileEntry[]) => void;
  /** The host lists file operations itself (progress, cancel, failures). The progress dialog then
   *  covers only this explorer, so other panes of the host stay usable during a long copy. */
  externalOperationUI?: boolean;
  onOpenLinkedRequest?: (kind:'preview'|'folder') => void;
  showTitleBar?: boolean;
  onThemeChange?: (t: Theme) => void;
  onPathChange?: (path: string) => void;
  theme?: Theme;
  addressBarActions?: React.ReactNode;
  toolbarActions?: React.ReactNode;
  initialTreeCollapsed?: boolean;
  /** The toolbar's "표시" panel (hidden files, extensions, navigation). Off when the host has its own settings for them. */
  showDisplaySettings?: boolean;
}

export default function FileExplorer({
  initialPath,
  onFileOpen,
  showTitleBar = false,
  onThemeChange: _onThemeChangeProp,
  onPathChange,
  theme: themeProp,
  addressBarActions,
  toolbarActions,
  initialTreeCollapsed,
  showDisplaySettings = true,
  onSelectionChange,
  externalOperationUI = false,
  onOpenLinkedRequest,
}: Props) {
  const preferences = useExplorerPreferences();
  const compactNavigation = preferences.navigation === 'compact';
  const [currentPath, setCurrentPath] = useState(initialPath ?? '');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  // F4: Lazy-init treeWidth/viewMode/treeCollapsed from localStorage.
  const _defaultPrefs: ViewPrefs = { viewMode: 'details', treeWidth: 240, treeCollapsed: false };
  const [treeWidth, setTreeWidth] = useState<number>(() => loadViewPrefs(_defaultPrefs).treeWidth);
  // Hidden files are one shared preference: every explorer shows or hides them together.
  const showHiddenFiles = preferences.showHidden;
  const toggleHiddenFiles = useCallback(() => updateExplorerPreferences({ showHidden: !getExplorerPreferences().showHidden }), []);
  const [viewMode, setViewMode] = useState<ViewMode>(() => loadViewPrefs(_defaultPrefs).viewMode);
  const [treeCollapsed, setTreeCollapsed] = useState<boolean>(() =>
    initialTreeCollapsed !== undefined
      ? initialTreeCollapsed
      : loadViewPrefs(_defaultPrefs).treeCollapsed
  );

  const [, forceUpdate] = useState(0);
  useEffect(() => subscribeClipboard(() => forceUpdate(n => n + 1)), []);
  const clipboard = getClipboard();

  // OS-clipboard state: true when Explorer (or any CF_HDROP source) has files
  // on the clipboard so the Paste button/menu enable even when the in-app
  // clipboard is empty (e.g. the user copied in Explorer then switched here).
  // Refreshed on mount and on every window focus event — one IPC per focus.
  const [osClipHasFiles, setOsClipHasFiles] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      getClipboardFiles().then(({ paths }) => {
        if (!cancelled) setOsClipHasFiles(paths.length > 0);
      }).catch(() => {});
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refresh);
    };
  }, []);

  const [selection, setSelection] = useState<FileEntry[]>([]);
  const selectionChanged = useCallback((entries: FileEntry[]) => { setSelection(entries); onSelectionChange?.(entries); }, [onSelectionChange]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [recentTick, setRecentTick] = useState(0);
  const [pendingSelectPath, setPendingSelectPath] = useState<string | null>(null);
  /** Pasted items to select once a listing loaded *after* the paste (`refreshKey` ≥ `afterRefresh`) shows them. */
  const [pasteSelect, setPasteSelect] = useState<{ folder: string; paths: string[]; afterRefresh: number } | null>(null);
  const refreshKeyRef = useRef(refreshKey);
  refreshKeyRef.current = refreshKey;
  /** Alt+D / Ctrl+L 로 주소창 편집 모드에 진입시키는 신호(증가할 때마다 진입). */
  const [addressEditSignal, setAddressEditSignal] = useState(0);
  const [totalEntries, setTotalEntries] = useState(0);

  // F1: Filter text — lifted to FileExplorer so Toolbar renders the input box.
  const [filterText, setFilterText] = useState('');
  const filterInputRef = useRef<HTMLInputElement>(null);
  const [filteredCount, setFilteredCount] = useState(0);

  const theme: Theme = themeProp ?? 'dark';

  const isDragging = useRef(false);
  const dragStartX = useRef(0);
  const dragStartWidth = useRef(0);
  const fileListRef = useRef<FileListRef>(null);
  const focusListOnNavigation = useRef(true);
  // Ref passed to FileList's container so we can refocus it after filter clear.
  const fileListBodyRef = useRef<HTMLDivElement>(null);

  const historyIdxRef = useRef(historyIdx);
  historyIdxRef.current = historyIdx;
  const historyRef = useRef(history);
  historyRef.current = history;
  const currentPathRef = useRef(currentPath);
  currentPathRef.current = currentPath;
  const onPathChangeRef = useRef(onPathChange);
  onPathChangeRef.current = onPathChange;

  const updatePath = useCallback((next: string) => {
    setCurrentPath(next);
    try { onPathChangeRef.current?.(next); } catch (e) { console.error('onPathChange threw:', e); }
  }, []);

  const initOnce = useRef(false);
  useEffect(() => {
    if (initOnce.current) return;
    initOnce.current = true;
    if (!initialPath) {
      getDrives().then(drives => {
        if (drives.length > 0) {
          const first = drives[0].path;
          updatePath(first);
          setHistory([first]);
          setHistoryIdx(0);
        }
      });
    } else {
      setHistory([initialPath]);
      setHistoryIdx(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const navigate = useCallback((path: string, focusList = true) => {
    focusListOnNavigation.current = focusList;
    updatePath(path);
    setHistory(prev => {
      const trimmed = prev.slice(0, historyIdxRef.current + 1);
      return [...trimmed, path];
    });
    setHistoryIdx(prev => prev + 1);
    addRecentPath(path);
    setRecentTick(t => t + 1);
  }, [updatePath]);
  const navigateFromTree = useCallback((path: string) => {
    setPendingSelectPath(null);
    navigate(path, false);
  }, [navigate]);
  // Compact navigation: a location button is only the starting point — the user goes on in the list,
  // so the list takes the keyboard focus (the tree keeps it, for arrow-key browsing).
  const navigateFromQuickLocation = useCallback((path: string) => {
    setPendingSelectPath(null);
    navigate(path, true);
  }, [navigate]);

  useEffect(() => subscribeRenames(change => {
    setHistory(previous => {
      const next = previous.map(path => renamedPath(path, change));
      return next.every((path, index) => path === previous[index]) ? previous : next;
    });
    const current = currentPathRef.current;
    const next = renamedPath(current, change);
    if (next !== current) {
      focusListOnNavigation.current = false;
      setPendingSelectPath(null);
      updatePath(next);
      addRecentPath(next);
      setRecentTick(tick => tick + 1);
    } else if ([change.oldPath, change.newPath].some(path => sameWindowsPath(current, path.replace(/[/\\][^/\\]+$/, '')))) {
      setRefreshKey(key => key + 1);
    }
  }), [updatePath]);

  const goBack = useCallback(() => {
    const idx = historyIdxRef.current;
    const hist = historyRef.current;
    if (idx > 0) {
      const newIdx = idx - 1;
      // 떠나는 경로를 선택 대상으로 — 목적지(이전 폴더)의 하위였다면(흔한 경우:
      // 하위로 들어갔다가 뒤로가기) 그 폴더가 목록에서 선택·포커스된다(탐색기처럼).
      // 목적지에 없으면 무시되고, 어느 쪽이든 목록에 키보드 포커스가 간다.
      setPendingSelectPath(currentPathRef.current);
      focusListOnNavigation.current = true;
      setHistoryIdx(newIdx);
      updatePath(hist[newIdx]);
    }
  }, [updatePath]);

  const goForward = useCallback(() => {
    const idx = historyIdxRef.current;
    const hist = historyRef.current;
    if (idx < hist.length - 1) {
      const newIdx = idx + 1;
      setPendingSelectPath(currentPathRef.current);
      focusListOnNavigation.current = true;
      setHistoryIdx(newIdx);
      updatePath(hist[newIdx]);
    }
  }, [updatePath]);

  const addressSubmitRef = useRef(0);
  /** 주소창에 직접 입력한 경로: 환경 변수를 펼치고, 실제로 열리는 폴더일 때만
   *  이동(히스토리·최근 위치에 기록)한다. 파일이면 연다. 실패 사유는 한국어로. */
  const submitAddress = useCallback(async (raw: string): Promise<string | null> => {
    // Only the latest path typed may open: a slow drive answering after the user went on to another
    // path must not take the pane back (its answer is dropped as if it had opened).
    const submit = ++addressSubmitRef.current;
    const stale = () => submit !== addressSubmitRef.current;
    let input = raw.trim();
    if (input.includes('%')) {
      const vars = await knownEnvVars();
      if (stale()) return null;
      const { path, unknown } = expandEnvVars(input, vars);
      if (unknown) return `알 수 없는 환경 변수입니다: %${unknown}%`;
      input = path;
    }
    if (/^(?:내 PC|내PC|this pc)$/i.test(input)) { navigate(''); return null; }
    input = input.replace(/\//g, '\\');
    if (/^[a-z]:$/i.test(input)) input += '\\';
    if (!isNavigablePath(input)) return `${josa(`'${raw.trim()}'`, '은/는')} 올바른 경로가 아닙니다. C:\\폴더 또는 \\\\서버\\공유 형식으로 입력해 주세요.`;
    // 네트워크 경로는 자격 증명 대화상자 등 목록 쪽 처리가 필요해 그대로 연다.
    if (input.startsWith('\\\\')) { navigate(input); return null; }
    let failure = '';
    const signature = await dirSignature(input).catch(error => { failure = String(error); return null; });
    if (stale()) return null;
    if (signature) { navigate(input); return null; }
    if (signature === null && !isNotFoundError(failure)) return `폴더를 열 수 없습니다: ${input} (${failure})`;
    // 폴더가 아니면(파일이거나 없음) 파일로 열어 본다 — 탐색기 주소창과 같다.
    try { await openItem(input); return null; }
    catch { return `${josa(`'${input}'`, '을/를')} 찾을 수 없습니다. 경로를 확인해 주세요.`; }
  }, [navigate]);

  /** 외부에서 지워졌거나 이름이 바뀐 현재 폴더 → 남아 있는 가장 가까운 상위
   *  폴더로 옮긴다. 사라진 폴더는 히스토리의 현재 칸을 대체해 뒤로 가기로 다시
   *  돌아오지 않는다. */
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const handleDirectoryMissing = useCallback(async (missing: string) => {
    if (!sameWindowsPath(currentPathRef.current, missing)) return;
    let target = '';
    let candidate = missing;
    for (let depth = 0; depth < 64; depth++) {
      const parent = await getParentPath(candidate).catch(() => null);
      if (!parent) break;
      candidate = parent;
      if (isUncServerRoot(candidate)) { target = candidate; break; }
      const signature = await dirSignature(candidate).catch(() => null);
      // null = 읽기 오류(권한 등)지만 존재는 하므로 거기서 멈춘다.
      if (signature !== '') { target = candidate; break; }
    }
    if (!sameWindowsPath(currentPathRef.current, missing)) return;
    focusListOnNavigation.current = false;
    setPendingSelectPath(null);
    setHistory(previous => previous.map((entry, index) => index === historyIdxRef.current ? target : entry));
    updatePath(target);
    const name = missing.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || missing;
    setNotice(`${josa(`'${name}'`, '이/가')} 삭제되었거나 이름이 바뀌어 상위 폴더로 이동했습니다.`);
  }, [updatePath]);

  const goUp = useCallback(() => {
    const fromPath = currentPathRef.current;
    // 내 PC is the top: every address starts there. It used to go on to the desktop folder, and from
    // there back up through the drive to 내 PC, so going up never ended.
    if (!fromPath) return;
    getParentPath(fromPath).then(parent => {
      if (parent) {
        setPendingSelectPath(fromPath);
        navigate(parent);
      } else {
        setPendingSelectPath(fromPath);
        navigate('');
      }
    });
  }, [navigate]);

  // F4: Write-through persistence.
  useEffect(() => {
    saveViewPrefs({ viewMode, treeWidth, treeCollapsed });
  }, [viewMode, treeWidth, treeCollapsed]);

  // F1: Reset filter on path change.
  useEffect(() => {
    setFilterText('');
  }, [currentPath]);

  function handlePanelKeyDown(e: React.KeyboardEvent) {
    // F1: Ctrl+F — focus filter input (before the generic INPUT guard).
    if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'f' || e.key === 'F')) {
      const target = e.target as HTMLElement;
      if (target === filterInputRef.current) return;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;
      e.preventDefault();
      filterInputRef.current?.focus();
      filterInputRef.current?.select();
      return;
    }

    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); executeCommand('back'); }
    else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); executeCommand('forward'); }
    else if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); executeCommand('up'); }
    else if (e.key === 'F5') { e.preventDefault(); executeCommand('refresh'); }
    else if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'h' || e.key === 'H')) {
      e.preventDefault();
      executeCommand('hidden');
    }
    // 주소창 진입 — 탐색기와 동일(Alt+D / Ctrl+L), 브라우저의 F6 도 같은 동작. 이게 없어
    // 키보드만으로는 경로를 입력할 방법이 아예 없었다.
    else if ((e.altKey && (e.key === 'd' || e.key === 'D')) ||
             (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'l' || e.key === 'L')) ||
             (e.key === 'F6' && !e.ctrlKey && !e.shiftKey && !e.altKey)) {
      e.preventDefault();
      executeCommand('path');
    }
  }

  const panelRef = useRef<HTMLDivElement>(null);
  // A right-button drop runs in the Windows Shell, which does not report when it is done: rightDrag.ts
  // asks the panes involved to list their folder again.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const refresh = () => setRefreshKey(k => k + 1);
    panel.addEventListener('fe-refresh', refresh);
    return () => panel.removeEventListener('fe-refresh', refresh);
  }, []);
  function executeCommand(id: ExplorerCommandId) {
    switch (id) {
      case 'back': goBack(); break;
      case 'forward': goForward(); break;
      case 'up': goUp(); break;
      case 'refresh': handleRefresh(); break;
      case 'path': setAddressEditSignal(n => n + 1); break;
      case 'filter': filterInputRef.current?.focus(); filterInputRef.current?.select(); break;
      case 'hidden': toggleHiddenFiles(); break;
      case 'tree': if (!compactNavigation) setTreeCollapsed(value => !value); break;
      case 'copy': handleCopy(); break;
      case 'cut': handleCut(); break;
      case 'paste': void handlePaste(); break;
      case 'rename': fileListRef.current?.renameSelected(); break;
      case 'delete': fileListRef.current?.deleteSelected(); break;
      case 'new-folder': fileListRef.current?.newFolder(); break;
      case 'details': case 'list': case 'tiles': case 'icons': setViewMode(id); break;
      case 'preview': onOpenLinkedRequest?.('preview'); break;
      case 'open-folder': onOpenLinkedRequest?.('folder'); break;
    }
  }
  useEffect(() => {
    const root = panelRef.current;
    const handler = (event: Event) => executeCommand((event as CustomEvent<ExplorerCommandId>).detail);
    root?.addEventListener(EXPLORER_COMMAND_EVENT, handler);
    return () => root?.removeEventListener(EXPLORER_COMMAND_EVENT, handler);
  });

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      const root = panelRef.current;
      if (!root || !root.contains(e.target as Node)) return;
      e.preventDefault();
      if (e.button === 3) goBack();
      else goForward();
    };
    window.addEventListener('mousedown', onMouseDown, true);
    return () => window.removeEventListener('mousedown', onMouseDown, true);
  }, [goBack, goForward]);

  function handlePanelMouseDown(e: React.MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, button, select, [contenteditable]')) return;
    if ((target).closest('.fe-file-list, .fe-tree-panel, .fe-tree-node')) return;
    // A dialog shown inside the explorer (copy progress, confirmations, properties) keeps the keyboard:
    // focusing the panel would send Esc and the list's shortcuts past it.
    if (target.closest('.fe-modal-backdrop, .fe-props-overlay')) return;
    // A press is a mouse focus; without focusVisible:false Chromium can draw it as keyboard focus right
    // after startup (see the list's onMouseDown). `focusVisible` is not in TypeScript's DOM types yet.
    if (panelRef.current && document.activeElement !== panelRef.current) {
      panelRef.current.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    }
  }

  function onSplitterMouseDown(e: React.MouseEvent) {
    e.preventDefault();
    const panel = panelRef.current;
    const tree = panel?.querySelector<HTMLElement>('.fe-tree-panel');
    // A narrow cell reserves space for the list; don't overwrite its saved width.
    if (tree && tree.offsetWidth < 160) return;
    // offsetWidth is whole pixels; round so a fractional pane width doesn't skew the scale.
    const scale = panel?.offsetWidth ? Math.round(panel.getBoundingClientRect().width / panel.offsetWidth * 100) / 100 || 1 : 1;
    isDragging.current = true;
    dragStartX.current = e.clientX;
    dragStartWidth.current = tree?.offsetWidth ?? treeWidth;

    const onMouseMove = (ev: MouseEvent) => {
      if (!isDragging.current) return;
      const delta = (ev.clientX - dragStartX.current) / scale;
      setTreeWidth(Math.max(160, Math.min(500, dragStartWidth.current + delta)));
    };
    const onMouseUp = () => {
      isDragging.current = false;
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  const [pendingConflict, setPendingConflict] = useState<{
    count: number;
    sampleName?: string;
    resolve: (choice: ConflictChoice | null) => void;
  } | null>(null);
  const pendingConflictRef = useRef(pendingConflict);
  pendingConflictRef.current = pendingConflict;
  const transferScopeRef = useRef(`explorer-${Date.now()}-${Math.random()}`);
  const mountedRef = useRef(false);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; pendingConflictRef.current?.resolve(null); }; }, []);
  const [progress, setProgress] = useState<{
    id: string;
    verb: string;
    filesDone: number;
    filesTotal: number;
    currentFile: string;
  } | null>(null);
  const [progressVisible, setProgressVisible] = useState(false);
  const progressShownAtRef = useRef(0);
  const MIN_PROGRESS_MS = 500;

  useEffect(() => {
    setProgressVisible(progress !== null);
  }, [progress?.id]);

  function askConflict(count: number, sampleName?: string): Promise<ConflictChoice | null> {
    return new Promise(resolve => {
      setPendingConflict({ count, sampleName, resolve });
    });
  }

  async function runPasteOp(
    sources: string[],
    op: 'copy' | 'move',
    destination: string,
  ): Promise<boolean> {
    return queueFileOperation(transferScopeRef.current, async () => {
    if (!mountedRef.current) return false;
    if (sources.length === 0) return false;
    if (!destination) {
      alert('"내 PC" 뷰에는 붙여넣을 수 없어요. 드라이브나 폴더로 이동한 뒤 시도해 주세요.');
      return false;
    }
    let mode: PasteMode = 'rename';
    try {
      const conflicts = await findPasteConflicts(sources, destination);
      if (!mountedRef.current) return false;
      if (conflicts.length > 0) {
        const sample = conflicts[0].split(/[\\/]/).pop();
        const choice = await askConflict(conflicts.length, sample);
        if (choice === null) return false;
        mode = choice;
      }
    } catch (err) {
      alert(`충돌 검사 오류: ${err}`);
      return false;
    }

    const id = `paste-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (!mountedRef.current) return false;
    const verb = op === 'copy' ? '복사' : '이동';
    progressShownAtRef.current = Date.now();
    setProgress({ id, verb, filesDone: 0, filesTotal: sources.length, currentFile: '' });
    beginFileOperation({id, verb, destination, filesTotal:sources.length}, () => cancelPaste(id));
    let unlistenOperation: (() => void) | undefined;
    let success = false;
    let pasted: string[] = [];
    try {
      const unlisten = await listen<{
        filesDone: number;
        filesTotal: number;
        current: string;
        cancelled: boolean;
      }>(`paste:progress:${id}`, (event) => {
        setProgress((cur) => cur ? {
          ...cur,
          filesDone: event.payload.filesDone,
          filesTotal: event.payload.filesTotal,
          currentFile: event.payload.current,
        } : cur);
        updateFileOperation(id, {filesDone:event.payload.filesDone, filesTotal:event.payload.filesTotal, currentFile:event.payload.current});
      });
      unlistenOperation = unlisten;

      pasted = (op === 'copy'
        ? await copyItems(sources, destination, mode, id)
        : await moveItems(sources, destination, mode, id)) ?? [];
      setProgress((cur) => cur ? { ...cur, filesDone: cur.filesTotal, currentFile: '' } : cur);
      success = true;
      finishFileOperation(id, 'completed');
    } catch (err) {
      const msg = String(err);
      finishFileOperation(id, msg === 'Cancelled' ? 'cancelled' : 'failed', msg === 'Cancelled' ? undefined : msg);
      // Only the exact successful-cancellation sentinel is silent. A rollback
      // error can contain "Cancelled" plus the recovery path and must be shown.
      if (msg !== 'Cancelled') {
        alert(`${verb} 오류: ${err}`);
      }
    } finally {
      // Earlier items may have completed even when a later item fails/cancels.
      setRefreshKey(k => k + 1);
      // The refresh asked for just now (the ref still holds the key before it).
      const afterRefresh = refreshKeyRef.current + 1;
      unlistenOperation?.();
      const elapsed = Date.now() - progressShownAtRef.current;
      if (elapsed < MIN_PROGRESS_MS) {
        await new Promise((r) => setTimeout(r, MIN_PROGRESS_MS - elapsed));
      }
      setProgress(null);
      // Like Explorer: select what was pasted when it landed in the folder this pane shows. The
      // previous selection (e.g. the folder we came back from) must not keep the focus. Only now that
      // the progress window is gone: selecting focuses the list, which would take the keyboard from it.
      if (success && pasted.length > 0 && mountedRef.current && sameWindowsPath(currentPathRef.current, destination)) {
        setPasteSelect({ folder: destination, paths: pasted, afterRefresh });
      }
    }
    return success;
    });
  }

  const handleDropPaste = useCallback(async (sources: string[], op: 'copy' | 'move', destination: string) => {
    await runPasteOp(sources, op, destination);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handlePaste() {
    const cb = getClipboard();
    // Cuts being pasted at the moment of this press. The Windows clipboard is read below; if one of
    // them ends during that wait, it leaves the in-flight set, but this press still came too early.
    const cutsBusyAtPress = new Set(cutPastesInFlight);
    // 인앱 복사/잘라내기는 OS 클립보드에도 쓰고, 그때의 클립보드 일련번호를 Rust 가 기억한다.
    // 그 뒤 다른 프로그램이 클립보드를 바꿨으면(`replaced`) OS 쪽이 최신이다 — 탐색기에서
    // 같은 파일을 복사로 바꾼 경우도, 원격 데스크톱에서 파일을 복사해 CF_HDROP 없이 가상
    // 파일만 올라온 경우도 마찬가지. 예전엔 OS 쪽 CF_HDROP 경로만 비교해서, 원격 복사 뒤에도
    // 앱 안에 남은 옛 복사를 붙여넣었다.
    let os: ClipboardFiles | null = null;
    try { os = await getClipboardFiles(); } catch { /* 읽기 실패 — 인앱을 쓴다 */ }
    const source = choosePasteSource(cb, os);
    // 바뀐 클립보드를 따를 때는 인앱 클립보드를 비운다(탐색기처럼 잘라내기 흐림 표시도 풀린다).
    if (source !== 'app' && cb && getClipboard() === cb) setSharedClipboard(null);
    const norm = (ps: string[]) => ps.map(p => p.replace(/\\+$/, '').toLowerCase()).sort();
    const sameSet = (a: string[], b: string[]) => {
      if (a.length !== b.length) return false;
      const na = norm(a), nb = norm(b);
      return na.every((v, i) => v === nb[i]);
    };
    // 잘라내기 붙여넣기가 끝나면 원본은 이미 옮겨졌다. 탐색기처럼 클립보드를
    // 비우지 않으면 두 번째 Ctrl+V 가 OS 클립보드의 옛 경로로 충돌 확인 →
    // "원본 없음" 오류까지 갔다. 그 사이 다른 앱이 클립보드를 바꿨으면 건드리지 않는다.
    const clearMovedFromOsClipboard = async (moved: string[]) => {
      try {
        const now = await getClipboardFiles();
        if (now.cut && sameSet(now.paths, moved)) {
          await setClipboardFiles([], false);
          setOsClipHasFiles(false);
        }
      } catch { /* best effort */ }
    };
    // 같은 잘라내기를 이미 붙여넣는 중이면(어느 탐색기 칸이든) 아무것도 하지 않는다. 실패하면
    // 클립보드가 남아 다시 붙여넣을 수 있다. 복사는 여러 번 붙여넣는 게 정상이라 막지 않는다.
    const pasteCut = async (paths: string[], afterMove: () => Promise<void>) => {
      const key = norm(paths).join('\n');
      if (cutsBusyAtPress.has(key) || cutPastesInFlight.has(key)) return;
      cutPastesInFlight.add(key);
      try {
        if (await runPasteOp(paths, 'move', currentPath)) await afterMove();
      } finally {
        cutPastesInFlight.delete(key);
      }
    };
    if (source === 'app' && cb) {
      // 인앱 클립보드 사용 — 잘라내기/이동 의미 보존.
      if (cb.mode === 'copy') await runPasteOp(cb.paths, 'copy', currentPath);
      // Emptied (or replaced) while the Windows clipboard was read: this cut was already pasted.
      else if (getClipboard() === cb) await pasteCut(cb.paths, async () => {
        // Something cut in the meantime is the user's next paste; leave it.
        if (getClipboard() === cb) setSharedClipboard(null);
        await clearMovedFromOsClipboard(cb.paths);
      });
    } else if (source === 'files' && os) {
      // 인앱이 비었거나 OS 쪽이 더 최신 → OS 의 실제 잘라내기/복사 의도를 따른다.
      const osPaths = os.paths;
      if (os.cut) await pasteCut(osPaths, () => clearMovedFromOsClipboard(osPaths));
      else await runPasteOp(osPaths, 'copy', currentPath);
    } else {
      // 쓸 CF_HDROP 도 인앱 클립보드도 없음 → 원격(RDP)/가상 파일일 수 있어 셸 "붙여넣기"에
      // 위임한다(Explorer 가 FileDescriptor/FileContents 스트림을 처리). 성공 시 새로고침.
      try {
        await shellPasteTo(currentPath);
        setRefreshKey(k => k + 1);
      } catch { /* 붙여넣을 게 없거나 실패 — 무시 */ }
    }
  }

  async function handleProgressCancel() {
    if (progress) {
      try { await cancelPaste(progress.id); } catch { /* best effort */ }
    }
  }

  function handleCut() {
    if (selection.length > 0) {
      const paths = selection.map(e => e.path);
      setSharedClipboard({ paths, mode: 'cut' });
      // Also push to OS clipboard so Explorer/remote sessions can paste.
      setClipboardFiles(paths, true).catch(() => {});
    }
  }

  function handleCopy() {
    if (selection.length > 0) {
      const paths = selection.map(e => e.path);
      setSharedClipboard({ paths, mode: 'copy' });
      // Also push to OS clipboard so Explorer/remote sessions can paste.
      setClipboardFiles(paths, false).catch(() => {});
    }
  }

  function handleRefresh() {
    setRefreshKey(k => k + 1);
  }

  // 목록의 Ctrl+C/Ctrl+X·우클릭 복사/잘라내기는 인앱 클립보드만 갱신했는데, 이를
  // OS 클립보드(CF_HDROP)에도 반영한다 → 외부 Windows 탐색기 폴더에 붙여넣기 가능.
  // (잘라내기는 move 플래그 포함. 비우기(null)는 OS 클립보드를 건드리지 않는다.)
  const handleClipboardChange = useCallback((cb: { paths: string[]; mode: 'copy' | 'cut' } | null) => {
    setSharedClipboard(cb);
    if (cb && cb.paths.length > 0) {
      setClipboardFiles(cb.paths, cb.mode === 'cut').catch(() => {});
    }
  }, []);

  const hasSelection = selection.length > 0;
  const hasClipboard = (clipboard !== null && clipboard.paths.length > 0) || osClipHasFiles;
  const canBack = historyIdx > 0;
  const canForward = historyIdx < history.length - 1;
  const canUp = currentPath !== '';
  const recentPaths = useMemo(() => {
    const cur = currentPath.toLowerCase();
    return getRecentPaths().filter((p) => p.toLowerCase() !== cur);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recentTick, currentPath]);

  // F1: Status bar text — shows filtered count when filter is active.
  const statusText = useMemo(() => {
    if (selection.length > 0) return `${selection.length}개 항목 선택됨`;
    if (filterText) return `${filteredCount}개 항목 (${totalEntries}개 중)`;
    return `${totalEntries}개 항목`;
  }, [selection.length, filterText, filteredCount, totalEntries]);

  return (
    <div
      ref={panelRef}
      className="fe-root"
      data-density={preferences.density}
      data-navigation={preferences.navigation}
      data-current-path={currentPath}
      data-can-back={canBack}
      data-can-forward={canForward}
      data-can-up={canUp}
      data-has-selection={hasSelection}
      data-has-clipboard={hasClipboard}
      data-theme={theme}
      tabIndex={-1}
      onKeyDown={handlePanelKeyDown}
      onMouseDown={handlePanelMouseDown}
      style={{ outline: 'none' }}
    >
      {showTitleBar && <TitleBar />}
      <AddressBar
        path={currentPath}
        onNavigate={navigate}
        onSubmitPath={submitAddress}
        canBack={canBack}
        canForward={canForward}
        canUp={canUp}
        onBack={goBack}
        onForward={goForward}
        onUp={goUp}
        onRefresh={handleRefresh}
        treeCollapsed={treeCollapsed}
        onToggleTree={compactNavigation ? undefined : () => setTreeCollapsed(v => !v)}
        recentPaths={recentPaths}
        showHidden={showHiddenFiles}
        onExitEdit={() => fileListBodyRef.current?.focus()}
        focusEditSignal={addressEditSignal}
        rightActions={addressBarActions}
      />
      <Toolbar
        showHidden={showHiddenFiles}
        viewMode={viewMode}
        onNewFolder={() => fileListRef.current?.newFolder()}
        onToggleHidden={toggleHiddenFiles}
        leading={compactNavigation ? <MemoQuickLocations currentPath={currentPath} onNavigate={navigateFromQuickLocation} onDropPaste={handleDropPaste} /> : undefined}
        showDisplaySettings={showDisplaySettings}
        onViewModeChange={setViewMode}
        hostActions={toolbarActions}
        filterText={filterText}
        filterInputRef={filterInputRef}
        onFilterTextChange={setFilterText}
        onFilterClear={() => {
          setFilterText('');
          fileListBodyRef.current?.focus();
        }}
      />
      <div className="fe-body">
        {!compactNavigation && !treeCollapsed && (
          <>
            <div className="fe-tree-panel" style={{ width: treeWidth }}>
              <MemoFileTree currentPath={currentPath} refreshKey={refreshKey} showHidden={showHiddenFiles} onNavigate={navigateFromTree} onDropPaste={handleDropPaste} />
            </div>
            <div
              className="fe-splitter"
              onMouseDown={onSplitterMouseDown}
            />
          </>
        )}
        <div className="fe-list-panel">
          <FileList
            ref={fileListRef}
            listBodyRef={fileListBodyRef}
            path={currentPath}
            showHidden={showHiddenFiles}
            onNavigate={navigate}
            onGoUp={goUp}
            onGoBack={goBack}
            onDirectoryMissing={handleDirectoryMissing}
            onFileOpen={onFileOpen}
            clipboard={clipboard}
            onClipboardChange={handleClipboardChange}
            onSelectionChange={selectionChanged}
            onEntriesChange={setTotalEntries}
            onFilteredCountChange={setFilteredCount}
            onPasteRequest={handlePaste}
            onDropPaste={handleDropPaste}
            refreshKey={refreshKey}
            selectPath={pendingSelectPath}
            onSelectApplied={() => setPendingSelectPath(null)}
            selectAfterPaste={pasteSelect}
            onSelectAfterPasteApplied={() => setPasteSelect(null)}
            viewMode={viewMode}
            focusOnPathChange={focusListOnNavigation.current}
            onViewModeChange={setViewMode}
            filterText={filterText}
          />
          <div className="fe-statusbar">
            {notice ? <span role="status">{notice}</span> : statusText}
          </div>
        </div>
      </div>

      {pendingConflict && (
        <ConflictDialog
          count={pendingConflict.count}
          sampleName={pendingConflict.sampleName}
          onChoose={(choice) => {
            const { resolve } = pendingConflict;
            setPendingConflict(null);
            resolve(choice);
          }}
          onCancel={() => {
            const { resolve } = pendingConflict;
            setPendingConflict(null);
            resolve(null);
          }}
        />
      )}
      {progress && progressVisible && (
        <PasteProgressDialog
          contained={externalOperationUI}
          filesDone={progress.filesDone}
          filesTotal={progress.filesTotal}
          currentFile={progress.currentFile.split(/[\\/]/).pop() || progress.currentFile}
          verb={progress.verb}
          onCancel={handleProgressCancel}
        />
      )}
    </div>
  );
}
