import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { useExplorerPreferences, updateExplorerPreferences, restoreDefaultFavorites, type TreeSection } from '../lib/explorerPreferences';

export type Theme = 'dark' | 'light' | 'ink' | 'sumuk' | 'githublight' | 'classic-light' | 'classic-dark' | 'vscode-light' | 'vscode-dark';
export type ViewMode = 'details' | 'list' | 'icons' | 'tiles';

interface Props {
  showHidden: boolean;
  theme?: Theme;
  viewMode: ViewMode;
  onNewFolder: () => void;
  onToggleHidden: () => void;
  /** Rendered first in the row — the compact location buttons live here instead of on a row of their own. */
  leading?: React.ReactNode;
  /** The "표시" panel. A host with its own settings screen for these shared preferences turns it off. */
  showDisplaySettings?: boolean;
  onViewModeChange: (m: ViewMode) => void;
  onThemeChange?: (t: Theme) => void;
  hostActions?: React.ReactNode;
  // F1: Filter box
  filterText: string;
  filterInputRef: React.RefObject<HTMLInputElement | null>;
  onFilterTextChange: (text: string) => void;
  onFilterClear: () => void;

}

interface TbBtnProps {
  title: string;
  disabled?: boolean;
  active?: boolean;
  expanded?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  label?: string;
}

function TbBtn({ title, disabled, active, expanded, onClick, children, label }: TbBtnProps) {
  return (
    <button
      className={`fe-tb-btn${active ? ' fe-tb-active' : ''}${label ? ' fe-tb-text' : ''}`}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={expanded === undefined ? active : undefined}
      aria-expanded={expanded}
    >
      {children}
      {label && <span className="fe-tb-label">{label}</span>}
    </button>
  );
}

export default function Toolbar({
  showHidden,
  viewMode,
  onNewFolder,
  onToggleHidden,
  leading,
  showDisplaySettings = true,
  onViewModeChange,
  hostActions,
  filterText,
  filterInputRef,
  onFilterTextChange,
  onFilterClear,
}: Props) {
  const preferences = useExplorerPreferences();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);
  const settingsPanelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = settingsPanelRef.current;
    const button = settingsRef.current?.querySelector('button');
    if (!settingsOpen || !panel || !button) return;
    // Keep the inherited theme/zoom, but escape each split pane's overflow clip.
    panel.showPopover();
    const anchor = button.getBoundingClientRect();
    const zoom = anchor.width / button.offsetWidth || 1;
    panel.style.maxHeight = `${Math.max(80, window.innerHeight - 16) / zoom}px`;
    const bounds = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(anchor.right - bounds.width, window.innerWidth - bounds.width - 8)) / zoom}px`;
    panel.style.top = `${Math.max(8, Math.min(anchor.bottom + 4, window.innerHeight - bounds.height - 8)) / zoom}px`;
    // 열면 패널 안(첫 스위치)으로 포커스를 옮겨 키보드로 바로 조작/Esc 가능하게 한다.
    panel.querySelector<HTMLElement>('input, button, [role="switch"]')?.focus({ preventScroll: true });
  }, [settingsOpen]);

  useEffect(() => {
    if (!settingsOpen) return;
    function onMouseDown(e: MouseEvent) {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        // 캡처 단계에서 가로채 아래 핸들러(목록 선택 해제 등)로 새지 않게 한다.
        e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
        setSettingsOpen(false); settingsRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
      }
    }
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    const close = () => setSettingsOpen(false);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => { document.removeEventListener('mousedown', onMouseDown); document.removeEventListener('keydown', onKeyDown, true); window.removeEventListener('resize', close); window.removeEventListener('blur', close); };
  }, [settingsOpen]);

  return (
    <div className="fe-toolbar" role="group" aria-label="파일 작업 및 보기">
      {leading}
      <div className="fe-tb-group fe-tb-primary" role="group" aria-label="폴더 작업">
      <TbBtn title="새 폴더" label="새 폴더" onClick={onNewFolder}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2 5V3.5a1 1 0 0 1 1-1h3l1.5 2H13a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          <path d="M8 7v4M6 9h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </TbBtn>

      </div>
      <div className="fe-view-switch fe-view-expanded" role="group" aria-label="보기 방식">
      <TbBtn
        title="자세히 보기"
        active={viewMode === 'details'}
        onClick={() => onViewModeChange('details')}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
          <line x1="2" y1="3" x2="12" y2="3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="2" y1="7" x2="12" y2="7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="2" y1="11" x2="12" y2="11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      </TbBtn>
      <TbBtn
        title="목록 보기"
        active={viewMode === 'list'}
        onClick={() => onViewModeChange('list')}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
          <line x1="2" y1="3" x2="6" y2="3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="2" y1="7" x2="6" y2="7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="2" y1="11" x2="6" y2="11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="8" y1="3" x2="12" y2="3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="8" y1="7" x2="12" y2="7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="8" y1="11" x2="12" y2="11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      </TbBtn>
      <TbBtn
        title="타일 보기"
        active={viewMode === 'tiles'}
        onClick={() => onViewModeChange('tiles')}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
          <rect x="2" y="3" width="3.5" height="3.5" fill="currentColor" rx="0.5" />
          <line x1="7" y1="4" x2="12" y2="4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="7" y1="6" x2="11" y2="6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <rect x="2" y="8.5" width="3.5" height="3.5" fill="currentColor" rx="0.5" />
          <line x1="7" y1="9.5" x2="12" y2="9.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="7" y1="11.5" x2="11" y2="11.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      </TbBtn>
      <TbBtn
        title="아이콘 보기"
        active={viewMode === 'icons'}
        onClick={() => onViewModeChange('icons')}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
          <rect x="2" y="2" width="4" height="4" rx="0.5" fill="currentColor" />
          <rect x="8" y="2" width="4" height="4" rx="0.5" fill="currentColor" />
          <rect x="2" y="8" width="4" height="4" rx="0.5" fill="currentColor" />
          <rect x="8" y="8" width="4" height="4" rx="0.5" fill="currentColor" />
        </svg>
      </TbBtn>

      </div>
      <select className="fe-view-compact" aria-label="보기 방식 변경" value={viewMode}
        onChange={event => onViewModeChange(event.target.value as ViewMode)}>
        <option value="details">자세히</option><option value="list">목록</option>
        <option value="tiles">타일</option><option value="icons">아이콘</option>
      </select>
      {/* F1: Filter input box */}
      <div className="fe-filter-wrap">
        <input
          ref={filterInputRef}
          className="fe-filter-input"
          type="text"
          placeholder="현재 폴더 필터"
          aria-label="현재 폴더 필터"
          value={filterText}
          onChange={e => onFilterTextChange(e.target.value)}
          onKeyDown={e => {
            e.stopPropagation(); // don't let Escape/arrows reach FileList
            if (e.key === 'Escape' && !(e.nativeEvent as { isComposing?: boolean }).isComposing) {
              onFilterClear();
            }
          }}
          title="폴더 내 빠른 필터 (Ctrl+F)"
        />
        {filterText && (
          <button
            className="fe-filter-clear"
            onClick={onFilterClear}
            title="필터 지우기"
            tabIndex={-1}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m3 3 6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          </button>
        )}
      </div>

      <div className="fe-tb-spacer" />

      {hostActions && (
        <div className="fe-tb-host-actions">
          {hostActions}
        </div>
      )}

      {showDisplaySettings && <div ref={settingsRef} style={{ position: 'relative' }}>
        <TbBtn title="탐색기 표시 설정" label="표시" active={settingsOpen} expanded={settingsOpen} onClick={() => setSettingsOpen(v => !v)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M2 5h12M2 11h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <circle cx="6" cy="5" r="2" fill="var(--fe-header-bg)" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="10" cy="11" r="2" fill="var(--fe-header-bg)" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </TbBtn>

        {settingsOpen && (
          <div ref={settingsPanelRef} popover="manual" className="fe-settings-panel" role="group" aria-label="탐색기 설정">
            <div className="fe-settings-row">
              <span className="fe-settings-label">숨김 파일 표시</span>
              <button
                className={`fe-toggle${showHidden ? ' fe-toggle-on' : ''}`}
                role="switch" aria-label="숨김 파일 표시" aria-checked={showHidden}
                onClick={onToggleHidden}
              />
            </div>
            <div className="fe-settings-row">
              <span className="fe-settings-label">파일 확장자 표시</span>
              <button className={`fe-toggle${preferences.showExtensions ? ' fe-toggle-on' : ''}`}
                role="switch" aria-label="파일 확장자 표시" aria-checked={preferences.showExtensions}
                onClick={() => updateExplorerPreferences({showExtensions: !preferences.showExtensions})} />
            </div>
            <div className="fe-settings-row">
              <span className="fe-settings-label">컴팩트 배치 (트리 대신 위치 버튼)</span>
              <button className={`fe-toggle${preferences.navigation === 'compact' ? ' fe-toggle-on' : ''}`}
                role="switch" aria-label="컴팩트 배치" aria-checked={preferences.navigation === 'compact'}
                onClick={() => updateExplorerPreferences({navigation: preferences.navigation === 'compact' ? 'tree' : 'compact'})} />
            </div>
            <div className="fe-settings-sep" />
            <div className="fe-settings-section">탐색 항목 관리</div>
            <div className="fe-navigation-settings">
              {([['favorites','즐겨찾기'],['drives','내 PC'],['cloud','클라우드'],['network','네트워크']] as [TreeSection,string][]).map(([id,label]) =>
                <label key={id}><input type="checkbox" checked={!preferences.hiddenSections.includes(id)} onChange={() => updateExplorerPreferences({hiddenSections:preferences.hiddenSections.includes(id) ? preferences.hiddenSections.filter(value => value !== id) : [...preferences.hiddenSections,id]})} />{label}</label>)}
              <button onClick={() => updateExplorerPreferences({hiddenSections:[]})}>모든 섹션 표시</button>
              <button onClick={restoreDefaultFavorites}>기본 즐겨찾기 복원</button>
              <span className="fe-tree-manage-hint">클라우드·네트워크는 연결된 드라이브가 있을 때 표시됩니다.</span>
            </div>
          </div>
        )}
      </div>}
    </div>
  );
}
