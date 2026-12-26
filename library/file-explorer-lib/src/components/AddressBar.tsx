import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import type { FileEntry } from '../types';
import { listSegmentEntries, openItem } from '../hooks/useFileSystem';
import { FolderIcon, FileIcon } from '../icons';
import { useExplorerPreferences } from '../lib/explorerPreferences';
import { leadingToHide, naturalWidth } from '../lib/breadcrumbFit';

/** Width of the "…" button that holds folded leading segments (matches .fe-breadcrumb-more). */
const MORE_WIDTH = 20;

interface Props {
  path: string;
  onNavigate: (path: string) => void;
  canBack: boolean;
  canForward: boolean;
  canUp: boolean;
  onBack: () => void;
  onForward: () => void;
  onUp: () => void;
  onRefresh?: () => void;
  treeCollapsed?: boolean;
  onToggleTree?: () => void;
  /** Recently-visited paths (latest first, deduplicated). Shown in the
   *  edit-mode chevron dropdown so the user can quickly hop back to a
   *  place they were earlier. Empty list hides the chevron. */
  recentPaths?: string[];
  /** Filters hidden entries out of the segment-hover preview dropdown.
   *  Matches the main file list's "숨김 파일 표시" toggle. */
  showHidden?: boolean;
  /** 편집을 끝내고 목록으로 돌아갈 때 호출 — Escape, 그리고 Enter·최근 경로로 이동에
   *  성공했을 때. 호스트가 파일 목록으로 포커스를 되돌린다(안 그러면 입력칸이 사라지며
   *  포커스가 <body> 로 떨어져 키보드가 죽는다). */
  onExitEdit?: () => void;
  /** 이 값이 증가하면 편집 모드로 진입한다 — 호스트의 Alt+D / Ctrl+L 단축키용
   *  (키보드만으로 경로를 입력할 방법이 없었다). */
  focusEditSignal?: number;
  rightActions?: React.ReactNode;
  /** 직접 입력한 경로를 확인한 뒤 이동한다. 실패하면 한국어 사유를 돌려주고, 주소창은
   *  입력한 글자를 유지한 채 편집 모드에 남는다. 없으면 onNavigate 로 바로 이동. */
  onSubmitPath?: (path: string) => Promise<string | null>;
}

interface Segment {
  label: string;
  path: string;
}

function getSegments(path: string): Segment[] {
  // Empty path = synthetic "내 PC" view (Windows This PC equivalent). Show a
  // single non-clickable-feeling crumb so the breadcrumb area isn't blank.
  if (!path) return [{ label: '내 PC', path: '' }];
  const normalized = path.replace(/\//g, '\\').replace(/\\+$/, '');
  const segments: Segment[] = [{ label: '내 PC', path: '' }];

  // UNC: `\\server\share\sub` — the first crumb must keep the leading `\\`
  // (a bare `server` is not navigable), then share/sub follow.
  if (normalized.startsWith('\\\\')) {
    const parts = normalized.slice(2).split('\\').filter(Boolean);
    if (parts.length > 0) {
      const server = '\\\\' + parts[0];
      segments.push({ label: server, path: server });
      for (let i = 1; i < parts.length; i++) {
        segments.push({ label: parts[i], path: server + '\\' + parts.slice(1, i + 1).join('\\') });
      }
    }
    return segments;
  }

  const parts = normalized.split('\\').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const segPath = i === 0 ? parts[0] + '\\' : parts.slice(0, i + 1).join('\\');
    segments.push({ label: parts[i], path: segPath });
  }
  return segments;
}

const SEG_OPEN_DELAY = 1000;
const SEG_CLOSE_DELAY = 150;

const CopyIcon = () => (
  <svg width="12" height="12" viewBox="0 0 14 14" fill="none">
    <path d="M5.5 8.5l3-3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    <path d="M8 5.5l1.5-1.5a2.12 2.12 0 0 1 3 3L11 8.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    <path d="M6 8.5l-1.5 1.5a2.12 2.12 0 0 1-3-3L3 5.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

/** Windows Explorer "Copy as path" 관례 — 따옴표로 감싼다(공백/특수문자 대비). */
function copyPath(path: string) {
  navigator.clipboard.writeText(`"${path}"`).catch((err) => console.warn('copyPath:', err));
}

function sortSegmentEntries(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  });
}

/** 세그먼트 hover 시 그 폴더의 내용(하위 폴더+파일)을 보여주는 미리보기
 *  드롭다운. 폴더 클릭=이동, 파일 클릭=열기, 각 행의 복사 아이콘=경로 복사.
 *  중첩 flyout·키보드 탐색은 범위 밖(마우스 위주 빠른 미리보기 용도). */
function SegmentPreview({
  segPath,
  showHidden,
  onNavigate,
  onClose,
  autoFocus,
}: {
  segPath: string;
  showHidden: boolean;
  onNavigate: (path: string) => void;
  onClose: () => void;
  autoFocus: boolean;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ loading: boolean; error: string | null; entries: FileEntry[] }>(
    { loading: true, error: null, entries: [] },
  );

  useEffect(() => {
    let cancelled = false;
    setState({ loading: true, error: null, entries: [] });
    listSegmentEntries(segPath)
      .then((entries) => { if (!cancelled) setState({ loading: false, error: null, entries }); })
      .catch((err) => { if (!cancelled) setState({ loading: false, error: String(err), entries: [] }); });
    return () => { cancelled = true; };
  }, [segPath]);

  const visible = useMemo(() => {
    const filtered = showHidden ? state.entries : state.entries.filter((e) => !e.isHidden);
    return sortSegmentEntries(filtered);
  }, [state.entries, showHidden]);
  useEffect(() => {
    if (autoFocus && !state.loading) menuRef.current?.querySelector<HTMLButtonElement>('.fe-seg-preview-item')?.focus();
  }, [autoFocus, state.loading]);

  return (
    <div className="fe-seg-preview" role="menu" ref={menuRef} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.fe-seg-preview-item')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : event.key === 'ArrowUp' ? (index - 1 + buttons.length) % buttons.length : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
      if (next >= 0 && buttons[next]) { event.preventDefault(); buttons[next].focus(); }
    }}>
      {state.loading && <div className="fe-seg-preview-status">불러오는 중…</div>}
      {state.error && <div className="fe-seg-preview-status fe-seg-preview-error">접근할 수 없습니다</div>}
      {!state.loading && !state.error && visible.length === 0 && (
        <div className="fe-seg-preview-status">비어 있음</div>
      )}
      {!state.loading && !state.error && visible.map((entry) => (
        <div key={entry.path} className="fe-seg-preview-row">
          <button
            type="button"
            role="menuitem"
            className="fe-seg-preview-item"
            title={entry.path}
            onClick={() => {
              onClose();
              if (entry.isDir) onNavigate(entry.path);
              else openItem(entry.path).catch((err) => console.warn(`openItem failed for ${entry.path}:`, err));
            }}
          >
            <span className="fe-seg-preview-icon">
              {entry.isDir ? <FolderIcon size={14} /> : <FileIcon size={14} extension={entry.extension} name={entry.name} />}
            </span>
            <span className="fe-seg-preview-name">{entry.name}</span>
          </button>
          <button
            type="button"
            className="fe-seg-preview-copy"
            title="경로 복사"
            onClick={(e) => { e.stopPropagation(); copyPath(entry.path); onClose(); }}
          >
            <CopyIcon />
          </button>
        </div>
      ))}
    </div>
  );
}

export default function AddressBar({
  path, onNavigate, canBack, canForward, canUp, onBack, onForward, onUp, onRefresh, treeCollapsed, onToggleTree, recentPaths, showHidden = false, onExitEdit, focusEditSignal, rightActions, onSubmitPath,
}: Props) {
  const preferences = useExplorerPreferences();
  const breadcrumbRef = useRef<HTMLDivElement>(null);
  const [explicitPreview, setExplicitPreview] = useState(false);
  const [previewPosition, setPreviewPosition] = useState<React.CSSProperties>({});
  const [editMode, setEditMode] = useState(false);
  const [editValue, setEditValue] = useState('');
  /** 입력한 경로로 이동하지 못한 이유(한국어). 입력을 고치면 사라진다. */
  const [editError, setEditError] = useState<string | null>(null);
  /** Counts edit sessions: a path check that answers after its session ended (Escape, then a new
   *  edit) must not touch the new one. `submittingRef` holds the session whose check is running. */
  const editSessionRef = useRef(0);
  const submittingRef = useRef<number | null>(null);
  /** Recent-paths dropdown open state in edit mode. Auto-opens on entering
   *  edit mode (Explorer-like) and closes on outside click / Escape / pick. */
  const [recentOpen, setRecentOpen] = useState(false);
  /** Keyboard-highlighted item in the dropdown (-1 = none, typed text wins). */
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const editWrapRef = useRef<HTMLDivElement>(null);
  const segments = getSegments(path);
  // A path wider than the bar folds its leading segments into a "…" button (as Windows Explorer does), so a
  // name is never cut mid-word at the left edge. Widths are measured with every segment shown, once per path.
  const [folded, setFolded] = useState({ path: '', count: 0 });
  const hiddenCount = folded.path === path ? folded.count : 0;
  const widthsRef = useRef<{ path: string; widths: number[] }>({ path: '', widths: [] });
  const [moreOpen, setMoreOpen] = useState(false);
  useLayoutEffect(() => {
    const root = breadcrumbRef.current;
    if (editMode || !root) return;
    const fit = () => {
      if (!root.clientWidth) return; // a hidden tab: measure once it is shown
      if (widthsRef.current.path !== path) widthsRef.current = { path, widths: [] };
      const widths = widthsRef.current.widths;
      const shown = [...root.querySelectorAll<HTMLElement>('.fe-breadcrumb-seg')];
      shown.forEach((segment, i) => { if (segment.getClientRects().length) widths[i] = naturalWidth(segment); });
      const all = widths.slice(0, shown.length);
      // A folded segment never measured for this path: show them all once and measure again.
      const count = all.length < shown.length || all.some(width => !width) ? 0 : (() => {
        const style = getComputedStyle(root);
        return leadingToHide(all, root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), MORE_WIDTH);
      })();
      setFolded(prev => (prev.path === path && prev.count === count ? prev : { path, count }));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(root);
    return () => observer.disconnect();
  }, [path, editMode, hiddenCount]);
  useEffect(() => {
    const root = breadcrumbRef.current;
    if (editMode || !root) return;
    const revealCurrentPath = () => { root.scrollLeft = root.scrollWidth; };
    revealCurrentPath();
    const observer = new ResizeObserver(revealCurrentPath);
    observer.observe(root);
    return () => observer.disconnect();
  }, [path, editMode]);

  // 세그먼트 hover 미리보기 드롭다운 — 어느 세그먼트(index)가 열려 있는지.
  const [openSegIdx, setOpenSegIdx] = useState<number | null>(null);
  const segOpenTimerRef = useRef<number | null>(null);
  const segCloseTimerRef = useRef<number | null>(null);
  const clearSegTimers = useCallback(() => {
    if (segOpenTimerRef.current !== null) { window.clearTimeout(segOpenTimerRef.current); segOpenTimerRef.current = null; }
    if (segCloseTimerRef.current !== null) { window.clearTimeout(segCloseTimerRef.current); segCloseTimerRef.current = null; }
  }, []);
  useEffect(() => clearSegTimers, [clearSegTimers]);
  // 편집 모드로 들어가면(브레드크럼 자체가 언마운트) 열린 미리보기도 정리.
  useEffect(() => { if (editMode) { clearSegTimers(); setOpenSegIdx(null); } }, [editMode, clearSegTimers]);

  const handleSegEnter = useCallback((idx: number) => {
    if (!preferences.breadcrumbHover || explicitPreview) return;
    clearSegTimers();
    if (openSegIdx === idx) return;
    segOpenTimerRef.current = window.setTimeout(() => {
      segOpenTimerRef.current = null;
      setOpenSegIdx(idx);
      const anchor = breadcrumbRef.current?.querySelectorAll<HTMLElement>('.fe-breadcrumb-seg')[idx];
      if (anchor) positionPreview(anchor);
    }, SEG_OPEN_DELAY);
  }, [clearSegTimers, openSegIdx, preferences.breadcrumbHover, explicitPreview]);

  const handleSegLeave = useCallback(() => {
    if (explicitPreview) return;
    if (segOpenTimerRef.current !== null) { window.clearTimeout(segOpenTimerRef.current); segOpenTimerRef.current = null; }
    segCloseTimerRef.current = window.setTimeout(() => {
      segCloseTimerRef.current = null;
      setOpenSegIdx(null);
    }, SEG_CLOSE_DELAY);
  }, [explicitPreview]);

  const closeSegPreview = useCallback(() => {
    clearSegTimers();
    setOpenSegIdx(null);
    setExplicitPreview(false);
  }, [clearSegTimers]);
  function positionPreview(anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    const scale = parseFloat(document.documentElement.style.getPropertyValue('--ui-zoom')) || 1;
    const width = Math.min(320 * scale, window.innerWidth - 16);
    setPreviewPosition({position:'fixed', left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) / scale,
      top: rect.bottom / scale, width: width / scale, maxHeight: Math.max(40, window.innerHeight - rect.bottom - 12) / scale});
  }

  // Navigation must not leave a preview scheduled for the previous path.
  useEffect(() => { closeSegPreview(); setMoreOpen(false); }, [path, closeSegPreview]);
  useEffect(() => { if (hiddenCount === 0) setMoreOpen(false); }, [hiddenCount]);
  useEffect(() => {
    if (!moreOpen) return;
    breadcrumbRef.current?.querySelector<HTMLButtonElement>('.fe-breadcrumb-more-wrap .fe-seg-preview-item')?.focus();
    const close = () => setMoreOpen(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      breadcrumbRef.current?.querySelector<HTMLButtonElement>('.fe-breadcrumb-more')?.focus();
      close();
    } };
    const outside = (e: PointerEvent) => { if (!breadcrumbRef.current?.contains(e.target as Node)) close(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', outside);
    window.addEventListener('blur', close);
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', outside); window.removeEventListener('blur', close); };
  }, [moreOpen]);

  useEffect(() => {
    if (openSegIdx === null) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      breadcrumbRef.current?.querySelectorAll<HTMLButtonElement>('.fe-breadcrumb-toggle')[openSegIdx]?.focus();
      closeSegPreview();
    } };
    const outside = (e: PointerEvent) => { if (!breadcrumbRef.current?.contains(e.target as Node)) closeSegPreview(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', outside);
    window.addEventListener('blur', closeSegPreview);
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', outside); window.removeEventListener('blur', closeSegPreview); };
  }, [openSegIdx, closeSegPreview]);

  // 입력값으로 최근 위치를 필터(부분 일치, 대소문자 무시). 빈 입력이면 전부.
  const list = recentPaths ?? [];
  const filtered = useMemo(() => {
    const q = editValue.trim().toLowerCase();
    const base = q ? list.filter((p) => p.toLowerCase().includes(q)) : list;
    return base.slice(0, 12);
  }, [editValue, list]);

  function enterEditMode() {
    editSessionRef.current++;
    setEditValue(path);
    setEditError(null);
    setHighlightIdx(-1);
    setEditMode(true);
    // 최근 위치가 있으면 곧바로 드롭다운을 펼친다(탐색기처럼).
    if ((recentPaths?.length ?? 0) > 0) setRecentOpen(true);
  }

  // 호스트의 Alt+D / Ctrl+L 신호로 편집 모드 진입(키보드만으로 경로 입력).
  const editSignalRef = useRef(focusEditSignal);
  useEffect(() => {
    if (focusEditSignal === undefined) return;
    if (editSignalRef.current === focusEditSignal) return;
    editSignalRef.current = focusEditSignal;
    enterEditMode();
    // enterEditMode 는 매 렌더 새로 만들어지는 일반 함수라 deps 에 넣지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusEditSignal]);

  useEffect(() => {
    if (editMode && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
    if (!editMode) setRecentOpen(false);
  }, [editMode]);

  // Outside-click / Esc dismissal for the recent-paths dropdown. Anchored on
  // editWrapRef so picking an item (which lives INSIDE the wrap) doesn't
  // self-close before the click handler fires.
  useEffect(() => {
    if (!recentOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && editWrapRef.current?.contains(t)) return;
      // 랩 바깥 클릭 = 드롭다운만이 아니라 편집 자체를 취소한다. 예전엔
      // 드롭다운만 닫아서, blur 가 recentOpen 조건에 막히면 반쯤 친 경로가
      // 입력칸에 매달린 채 남았다(이후 Enter 한 번에 오타 경로로 이동).
      setRecentOpen(false);
      setEditMode(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRecentOpen(false);
    };
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [recentOpen]);

  /** 입력 경로 정규화 — 이 앱의 "경로 복사"가 따옴표로 감싸 주므로(FileList 의
   *  copyPathToClipboard) 복사한 값을 그대로 붙여넣어도 이동되게 한다. */
  function normalizeInputPath(raw: string): string {
    let v = raw.trim();
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).trim();
    return v;
  }

  /** 이동에 성공해 편집을 끝낸다. 아직 주소창에서 입력 중이면 키보드를 파일 목록으로
   *  넘긴다(탐색기처럼 바로 방향키로 고를 수 있게). 확인을 기다리는 동안 다른 곳을
   *  눌렀으면 그곳을 그대로 둔다. */
  function finishEdit() {
    // The field, or a recent path reached from it with Tab.
    const active = inputRef.current?.ownerDocument.activeElement ?? null;
    const typing = active !== null && (active === inputRef.current || editWrapRef.current?.contains(active) === true);
    setEditError(null);
    setEditMode(false);
    if (typing) onExitEdit?.();
  }

  /** 입력 경로로 이동. 호스트가 확인(onSubmitPath)을 제공하면 실제로 열 수 있을
   *  때만 편집을 끝내고, 아니면 오류를 보여 주며 입력을 그대로 둔다. */
  async function submitPath(target: string) {
    if (!onSubmitPath) {
      onNavigate(target);
      finishEdit();
      return;
    }
    const session = editSessionRef.current;
    if (submittingRef.current === session) return;
    submittingRef.current = session;
    try {
      const failure = await onSubmitPath(target);
      if (session !== editSessionRef.current) return;
      if (failure) {
        setEditError(failure);
        setRecentOpen(false);
        inputRef.current?.focus();
      } else finishEdit();
    } catch (error) {
      if (session === editSessionRef.current) setEditError(String(error));
    } finally {
      if (submittingRef.current === session) submittingRef.current = null;
    }
  }

  function commitEdit() {
    const trimmed = normalizeInputPath(editValue);
    // Nothing typed: leave editing like Escape, keyboard back to the list.
    if (!trimmed) { finishEdit(); return; }
    void submitPath(trimmed);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length === 0) return;
      setRecentOpen(true);
      setHighlightIdx((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length === 0) return;
      setHighlightIdx((i) => Math.max(i - 1, -1)); // -1 = 입력값으로 복귀
    } else if (e.key === 'Enter' && !(e.nativeEvent as { isComposing?: boolean }).isComposing) {
      // 드롭다운에서 항목을 골라뒀으면 그것으로, 아니면 입력한 경로로 이동.
      // (한글 IME 조합 확정 Enter 는 무시 — 미완성 경로로 이동하지 않도록.)
      if (recentOpen && highlightIdx >= 0 && filtered[highlightIdx]) {
        pickRecent(filtered[highlightIdx]);
      } else {
        commitEdit();
      }
    } else if (e.key === 'Escape') {
      // 드롭다운이 열려 있으면 먼저 닫고, 닫혀 있으면 편집 종료.
      if (recentOpen) setRecentOpen(false);
      else { setEditMode(false); onExitEdit?.(); }
    }
  }

  function pickRecent(p: string) {
    setRecentOpen(false);
    setHighlightIdx(-1);
    setEditValue(p);
    void submitPath(p);
  }

  return (
    <div className="fe-address-bar">
      {onToggleTree && <button className="fe-nav-btn" title="폴더 트리 접기/펼치기" aria-label="폴더 트리 표시" aria-pressed={!treeCollapsed} onClick={onToggleTree}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2" stroke="currentColor" strokeWidth="1.4"/><path d="M6 2v12m3-8h3m-3 4h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>
      </button>}
      <button className="fe-nav-btn" onClick={onBack} disabled={!canBack} title="뒤로">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M8 2L4 6l4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button className="fe-nav-btn" onClick={onForward} disabled={!canForward} title="앞으로">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M4 2l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button className="fe-nav-btn" onClick={onUp} disabled={!canUp} title="상위 폴더">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M2 8l4-4 4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {onRefresh && <button className="fe-nav-btn" onClick={onRefresh} title="새로 고침 (F5)" aria-label="새로 고침">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13 7a5 5 0 1 0-.6 4M13 3v4H9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>}

      {editMode ? (
        <div ref={editWrapRef} className="fe-address-input-wrap">
          <input
            ref={inputRef}
            className="fe-address-input"
            value={editValue}
            onChange={e => {
              setEditValue(e.target.value);
              setEditError(null);
              setHighlightIdx(-1);
              if ((recentPaths?.length ?? 0) > 0) setRecentOpen(true);
            }}
            onKeyDown={handleKeyDown}
            // 포커스를 잃으면 **이동하지 않고 편집만 취소**한다(탐색기 동작) —
            // 이동은 Enter 로만. 예전 조건(!recentOpen)은 함정이었다: 최근
            // 경로가 있으면 타이핑마다 드롭다운이 열려 recentOpen 이 늘 true →
            // blur 가 아무것도 안 해 반쯤 친 경로("\\" 등)가 편집칸에 매달렸다.
            // 드롭다운 항목/셰브런 클릭은 mousedown preventDefault 로 포커스를
            // 유지해 blur 자체가 안 나고, 혹시 랩 내부로 포커스가 옮겨가는
            // 경우만 relatedTarget 으로 걸러낸다.
            onBlur={(e) => {
              const rt = e.relatedTarget as Node | null;
              if (rt && editWrapRef.current?.contains(rt)) return;
              setEditMode(false);
            }}
            spellCheck={false}
            aria-invalid={editError ? true : undefined}
            title={editError ?? undefined}
          />
          {editError && <div className="fe-address-error" role="alert">{editError}</div>}
          {recentPaths && recentPaths.length > 0 && (
            <button
              type="button"
              className="fe-address-chevron"
              title="최근 경로"
              onMouseDown={e => e.preventDefault()}  // keep input focus
              onClick={() => setRecentOpen(v => !v)}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          {recentOpen && filtered.length > 0 && (
            <div className="fe-address-recent">
              {filtered.map((p, i) => (
                <button
                  key={p}
                  type="button"
                  className={`fe-address-recent-item${i === highlightIdx ? ' fe-recent-active' : ''}`}
                  onMouseDown={e => e.preventDefault()}
                  onMouseEnter={() => setHighlightIdx(i)}
                  onClick={() => pickRecent(p)}
                  title={p}
                >
                  {p}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="fe-address-display">
        <div className="fe-breadcrumb" ref={breadcrumbRef} onClick={enterEditMode}>
          {hiddenCount > 0 && (
            <div className="fe-breadcrumb-more-wrap">
              <button type="button" className="fe-breadcrumb-more" aria-haspopup="menu" aria-expanded={moreOpen}
                title={`앞 경로: ${segments.slice(0, hiddenCount).map(seg => seg.label).join(' › ')}`}
                onClick={event => { event.stopPropagation(); closeSegPreview();
                  if (moreOpen) setMoreOpen(false); else { positionPreview(event.currentTarget); setMoreOpen(true); }
                }}>…</button>
              {moreOpen && (
                <div className="fe-seg-popup" style={previewPosition} onClick={e => e.stopPropagation()}>
                  <div className="fe-seg-preview" role="menu"
                    onKeyDown={event => {
                      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.fe-seg-preview-item')];
                      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                      const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : event.key === 'ArrowUp' ? (index - 1 + buttons.length) % buttons.length : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
                      if (next >= 0 && buttons[next]) { event.preventDefault(); buttons[next].focus(); }
                    }}>
                    {segments.slice(0, hiddenCount).map(seg => (
                      <div key={seg.path} className="fe-seg-preview-row">
                        <button type="button" role="menuitem" className="fe-seg-preview-item" title={seg.path || seg.label}
                          onClick={() => { setMoreOpen(false); onNavigate(seg.path); }}>
                          <span className="fe-seg-preview-icon"><FolderIcon size={14} /></span>
                          <span className="fe-seg-preview-name">{seg.label}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          {segments.map((seg, i) => (
            <React.Fragment key={seg.path}>
              <div
                hidden={i < hiddenCount}
                className={`fe-breadcrumb-seg${i === segments.length - 1 ? ' fe-breadcrumb-current' : ''}`}
                onMouseEnter={() => handleSegEnter(i)}
                onMouseLeave={handleSegLeave}
              >
                <button
                  className="fe-breadcrumb-btn"
                  title={i === segments.length - 1 ? seg.label : undefined}
                  onClick={e => { e.stopPropagation(); closeSegPreview(); onNavigate(seg.path); }}
                >
                  {seg.label}
                </button>
                <button className="fe-breadcrumb-toggle" title={`${seg.label}의 하위 목록`} aria-haspopup="menu" aria-expanded={openSegIdx === i}
                  onClick={event => { event.stopPropagation(); clearSegTimers();
                    if (openSegIdx === i) closeSegPreview();
                    else { positionPreview(event.currentTarget); setExplicitPreview(true); setOpenSegIdx(i); }
                  }}>
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="m6 4 4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {openSegIdx === i && (
                  <div className="fe-seg-popup" style={previewPosition} onClick={e => e.stopPropagation()}>
                    <SegmentPreview
                      segPath={seg.path}
                      showHidden={showHidden}
                      onNavigate={onNavigate}
                      onClose={closeSegPreview}
                      autoFocus={explicitPreview}
                    />
                  </div>
                )}
              </div>
            </React.Fragment>
          ))}
        </div>
        <button type="button" className="fe-address-edit-space" aria-label="경로 편집" title="경로 편집 (F6)" onClick={enterEditMode} />
        </div>
      )}

      {rightActions && (
        <div className="fe-address-actions">
          {rightActions}
        </div>
      )}
    </div>
  );
}
