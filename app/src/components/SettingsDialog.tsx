import MediaCachePanel from "./MediaCachePanel";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Theme, THEME_CHOICES } from "../state/theme";
import {
  type TabOrientation,
  UI_SCALES,
  UI_SCALE_MIN,
  UI_SCALE_MAX,
  loadFolderTreeCollapsed,
  saveFolderTreeCollapsed,
  loadTrayOnClose,
  saveTrayOnClose,
} from "../state/uiprefs";
import { loadYolo, saveYolo } from "../state/cliprefs";
import { useExplorerPreferences, updateExplorerPreferences, restoreDefaultFavorites, type TreeSection } from 'file-explorer-lib';
import { searchSettings } from '../state/settingsCatalog';
import { checkForUpdate, lastCheckText, setUpdateAutoCheck, updateStatusLine, useUpdate, type UpdateView } from '../state/update';
import { usePopup } from "./usePopup";

interface Props {
  tabOrientation: TabOrientation;
  onTabOrientationChange: (orientation: TabOrientation) => void;
  confirmedScale: number;
  onConfirmScale: () => void;
  onRevertScale: () => void;
  open: boolean;
  onClose: () => void;
  theme: Theme;
  onThemeChange: (t: Theme) => void;
  /** Current preview scale; confirm or reset it in the modal footer. */
  uiScale: number;
  /** 배율 미리보기 — 저장하지 않고 즉시 화면에만 반영(App 이 pending 처리). */
  onPreviewScale: (scale: number) => void;
  /** Close settings and open the setup wizard with the current values. */
  onOpenSetupWizard: () => void;
}

/** 설정 › 일반 › 업데이트. Installing is offered by the notice under the title bar, not here. */
export function UpdateSettings({ view }: { view: UpdateView }) {
  const [error, setError] = useState<string | null>(null);
  const busy = view.phase === 'checking' || view.phase === 'downloading';
  const run = (action: () => Promise<unknown>) => { setError(null); action().catch(reason => setError(String(reason))); };
  return (
    <>
      <div id="setting-update" tabIndex={-1} className="settings-section-label settings-section-gap">업데이트</div>
      <p className="settings-hint">현재 버전 v{view.currentVersion}</p>
      <div className="settings-checks update-auto-check">
        <label><input type="checkbox" checked={view.autoCheck} disabled={!view.checks}
          onChange={event => { const enabled = event.target.checked; run(() => setUpdateAutoCheck(enabled)); }} />새 버전 자동 확인</label>
      </div>
      {!view.checks && <p className="settings-hint">개발 빌드에서는 새 버전을 확인하지 않습니다.</p>}
      <div className="update-check-row">
        {/* aria-disabled while busy: a disabled button would drop a keyboard user's focus mid-check. */}
        <button type="button" className="scale-btn update-check" disabled={!view.checks} aria-disabled={busy || !view.checks}
          onClick={() => { if (!busy) run(checkForUpdate); }}>지금 확인</button>
        <span className="settings-hint">마지막 확인: {lastCheckText(view.lastCheckAt)}</span>
      </div>
      <p className="settings-hint update-status" role="status">{error ?? updateStatusLine(view)}</p>
    </>
  );
}

export default function SettingsDialog({ confirmedScale, onConfirmScale, onRevertScale, open, onClose, theme, onThemeChange, uiScale, onPreviewScale, tabOrientation, onTabOrientationChange, onOpenSetupWizard }: Props) {
  const explorerPreferences = useExplorerPreferences();
  // Read here, not in the section: the body remounts on a tab change and a search jump needs the section at once.
  const update = useUpdate();
  const [search, setSearch] = useState('');
  const [jump, setJump] = useState<string | null>(null);
  const results = searchSettings(search);
  const panelRef = useRef<HTMLDialogElement>(null);
  const popup = usePopup({ open, onClose, ref: panelRef });

  const [section, setSection] = useState("general");
  useEffect(() => {
    if (!jump || !open) return;
    const target = panelRef.current?.querySelector<HTMLElement>(`#setting-${jump}`);
    target?.scrollIntoView({block:'nearest'}); target?.focus({preventScroll:true}); setJump(null);
  }, [jump, section, open]);
  const tabs = [{id:"general",label:"일반"},{id:"appearance",label:"화면"},{id:"terminal",label:"터미널"},{id:"cache",label:"캐시"}];

  // 폴더 트리 기본 펼침/접힘.
  const [treeCollapsed, setTreeCollapsed] = useState<boolean>(() => loadFolderTreeCollapsed());

  // 닫기(✕)를 누르면 트레이로 보내기.
  const [trayOnClose, setTrayOnClose] = useState<boolean>(() => loadTrayOnClose());
  const toggleTrayOnClose = () => setTrayOnClose(prev => { saveTrayOnClose(!prev); return !prev; });

  // AI CLI yolo(위험 권한 자동승인) 전역 토글.
  const [yolo, setYolo] = useState<boolean>(() => loadYolo());

  const SCALE_MIN_PCT = Math.round(UI_SCALE_MIN * 100); // 50
  const SCALE_MAX_PCT = Math.round(UI_SCALE_MAX * 100); // 200
  // 입력 필드 로컬 문자열 — 현재 배율과 동기화, Enter/blur 시 미리보기 반영.
  const [scaleText, setScaleText] = useState(() => String(Math.round(uiScale * 100)));
  useEffect(() => { setScaleText(String(Math.round(uiScale * 100))); }, [uiScale]);

  useEffect(() => {
    if (!open) return;
    const dialog = panelRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
    }
    return () => {
      dialog?.close();
    };
  }, [open]);

  const clampPct = (pct: number) =>
    Math.min(SCALE_MAX_PCT, Math.max(SCALE_MIN_PCT, pct));
  // 입력 % 커밋 → 미리보기 반영(저장은 화면 플로팅 바의 '적용'에서).
  const commitScaleText = () => {
    const pct = Math.round(parseFloat(scaleText));
    if (!Number.isFinite(pct)) {
      setScaleText(String(Math.round(uiScale * 100)));
      return;
    }
    onPreviewScale(clampPct(pct) / 100);
  };

  const toggleTreeDefault = () => {
    setTreeCollapsed((prev) => {
      const next = !prev;
      saveFolderTreeCollapsed(next);
      return next;
    });
  };

  const toggleYolo = () => {
    setYolo((prev) => {
      const next = !prev;
      saveYolo(next);
      return next;
    });
  };



  const scaleLabel = (s: number) =>
    s === 1 ? "기본" : `${Math.round(s * 100)}%`;

  if (!open) return null;
  return createPortal(
    <dialog className="settings-dialog" ref={panelRef} data-theme={theme} aria-labelledby="settings-title" aria-modal="true" onKeyDown={popup.onKeyDown}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) {
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      } }}>

      <div className="settings-header">
        <span id="settings-title">설정</span>
        <button className="settings-close" onClick={onClose} title="닫기">✕</button>
      </div>
      <div className="settings-tabs" role="tablist" aria-label="설정 분류" onKeyDown={(event) => {
        if (!(event.target as HTMLElement).matches('[role="tab"]')) return;
        const index = tabs.findIndex(tab => tab.id === section);
        const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
        if (next < 0) return;
        event.preventDefault(); setSearch(''); setSection(tabs[next].id);
        panelRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
      }}>
        {tabs.map(tab => <button key={tab.id} id={`settings-tab-${tab.id}`} role="tab" aria-selected={section === tab.id} aria-controls={`settings-panel-${tab.id}`} tabIndex={section === tab.id ? 0 : -1} onClick={(event) => { event.currentTarget.focus(); setSearch(''); setSection(tab.id); }}>{tab.label}</button>)}
      </div>
      <div className="settings-search"><input aria-label="설정 검색" placeholder="설정 검색…" value={search} onChange={event => setSearch(event.target.value)} />{search && <button aria-label="설정 검색 지우기" onClick={() => setSearch('')}>×</button>}</div>
      <div className="settings-body" key={section}>
        {search.trim() && <div className="settings-search-results" role="region" aria-label="설정 검색 결과">
          {results.length === 0 ? <p>일치하는 설정이 없습니다.</p> : results.map(item => <button key={item.id} onClick={() => { setSearch(''); setSection(item.section); setJump(item.id); }}>{item.title}<small>{tabs.find(tab => tab.id === item.section)?.label}</small></button>)}
        </div>}
        <section role="tabpanel" id="settings-panel-general" aria-labelledby="settings-tab-general" hidden={section !== "general" || Boolean(search.trim())} tabIndex={0}>

        <div id="setting-setup-wizard" tabIndex={-1} className="settings-section-label">설정 마법사</div>
        <button className="scale-btn setup-wizard-launch" onClick={onOpenSetupWizard}>설정 마법사 다시 하기</button>
        <p className="settings-hint">테마·배치·화면 크기·파일 표시를 화면을 보며 차례로 고릅니다. 건너뛰면 지금 값으로 돌아옵니다.</p>
        <div id="setting-tab-placement" tabIndex={-1} className="settings-section-label settings-section-gap">탭 배치</div>
        <div className="tab-orientation-options" role="group" aria-label="탭 배치">
          {([['horizontal', '가로 탭'], ['vertical', '세로 탭']] as const).map(([value, label]) => (
            <button key={value} className={`scale-btn ${tabOrientation === value ? 'active' : ''}`}
              aria-pressed={tabOrientation === value} onClick={() => onTabOrientationChange(value)}>{label}</button>
          ))}
        </div>
        <p className="settings-hint">세로 탭은 왼쪽에 표시됩니다. 선택한 배치는 계속 유지됩니다.</p>
        <div id="setting-tray" tabIndex={-1} className="settings-section-label settings-section-gap">창 닫기</div>
        <button className={`pref-toggle ${trayOnClose ? "on" : ""}`} aria-pressed={trayOnClose} onClick={toggleTrayOnClose}>
          <span className={`pref-switch ${trayOnClose ? "on" : ""}`} />
          <span>닫기(✕)를 누르면 트레이로 보내기</span>
        </button>
        <p className="settings-hint">창만 숨기고 터미널과 AI CLI는 계속 실행합니다. 트레이 아이콘을 누르거나 앱을 다시 실행하면 창이 돌아옵니다. 앱을 끝내려면 트레이 아이콘의 메뉴에서 ‘종료’를 고릅니다. 숨길 때 재생 중인 영상은 멈춥니다.</p>
        <div id="setting-explorer-navigation" tabIndex={-1} className="settings-section-label settings-section-gap">폴더 탐색기 배치</div>
        <div className="scale-row">
          {([['tree', '트리'], ['compact', '컴팩트']] as const).map(([value, label]) => (
            <button key={value} className={`scale-btn ${explorerPreferences.navigation === value ? 'active' : ''}`}
              aria-pressed={explorerPreferences.navigation === value} onClick={() => updateExplorerPreferences({navigation: value})}>{label}</button>
          ))}
        </div>
        <p className="settings-hint">컴팩트는 왼쪽 트리 없이 도구 줄에 내 PC와 즐겨찾기 버튼을 최대 4개 표시합니다(나머지는 » 메뉴, 드라이브는 내 PC에서). 버튼으로 이동한 뒤 목록에서 하위 폴더로 들어갑니다.</p>
        <div id="setting-file-display" tabIndex={-1} className="settings-section-label settings-section-gap">파일 표시</div>
        <button className={`pref-toggle ${explorerPreferences.showHidden ? 'on' : ''}`} aria-pressed={explorerPreferences.showHidden}
          onClick={() => updateExplorerPreferences({showHidden: !explorerPreferences.showHidden})}><span className={`pref-switch ${explorerPreferences.showHidden ? 'on' : ''}`} />숨김 파일 표시</button>
        <button className={`pref-toggle ${explorerPreferences.showExtensions ? 'on' : ''}`} aria-pressed={explorerPreferences.showExtensions}
          onClick={() => updateExplorerPreferences({showExtensions: !explorerPreferences.showExtensions})}><span className={`pref-switch ${explorerPreferences.showExtensions ? 'on' : ''}`} />파일 확장자 표시</button>
        <p className="settings-hint">모든 폴더 탐색기에 함께 적용됩니다. 숨김 파일은 탐색기에서 Ctrl+H로도 바꿀 수 있습니다.</p>
        <div id="setting-tree-default" tabIndex={-1} className="settings-section-label settings-section-gap">폴더 트리</div>
          <button
            className={`pref-toggle ${treeCollapsed ? "on" : ""}`}
            aria-pressed={treeCollapsed}
          onClick={toggleTreeDefault}
        >
          <span className={`pref-switch ${treeCollapsed ? "on" : ""}`} />
          <span>폴더 탐색기를 열 때 트리를 접은 상태로 시작</span>
        </button>
        <p className="settings-hint">새 폴더 패널의 기본값입니다. 트리 배치에서만 적용됩니다.</p>
        <div id="setting-path-hover" tabIndex={-1} className="settings-section-label settings-section-gap">경로 hover 미리보기</div>
        <button className={`pref-toggle ${explorerPreferences.breadcrumbHover ? 'on' : ''}`} aria-pressed={explorerPreferences.breadcrumbHover}
          onClick={() => updateExplorerPreferences({breadcrumbHover:!explorerPreferences.breadcrumbHover})}><span className={`pref-switch ${explorerPreferences.breadcrumbHover ? 'on' : ''}`} />마우스 오버 1초 후 하위 목록 표시</button>
        <p className="settings-hint">꺼도 경로 옆 화살표로 목록을 열 수 있습니다.</p>
        <div id="setting-tree-sections" tabIndex={-1} className="settings-section-label settings-section-gap">탐색 섹션 표시</div>
        <div className="settings-checks">{([['favorites','즐겨찾기'],['drives','내 PC'],['cloud','클라우드'],['network','네트워크']] as [TreeSection,string][]).map(([id,label]) => <label key={id}><input type="checkbox" checked={!explorerPreferences.hiddenSections.includes(id)} onChange={() => updateExplorerPreferences({hiddenSections:explorerPreferences.hiddenSections.includes(id) ? explorerPreferences.hiddenSections.filter(value => value !== id) : [...explorerPreferences.hiddenSections,id]})}/>{label}</label>)}</div>
        <p className="settings-hint">숨긴 섹션은 여기 또는 트리의 ‘탐색 항목 관리’에서 다시 표시할 수 있습니다.</p>
        <button className="scale-btn" onClick={restoreDefaultFavorites}>기본 즐겨찾기 복원</button>
        {update && <UpdateSettings view={update} />}

        </section>
        <section role="tabpanel" id="settings-panel-appearance" aria-labelledby="settings-tab-appearance" hidden={section !== "appearance" || Boolean(search.trim())} tabIndex={0}>
        <div id="setting-theme" tabIndex={-1} className="settings-section-label">테마</div>
        <div className="theme-cards">
          {THEME_CHOICES.map(([id, label]) => (
            <button
              key={id}
              className={`theme-card ${theme === id ? "active" : ""}`}
              aria-pressed={theme === id}
              onClick={() => onThemeChange(id)}
            >
              <span className={`theme-swatch theme-swatch-${id}`} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <p className="settings-hint">모든 탭의 패널에 함께 적용됩니다.</p>
        <div id="setting-density" tabIndex={-1} className="settings-section-label settings-section-gap">화면 밀도</div>
        <div className="scale-row">{([['normal','보통'],['compact','간결']] as const).map(([value,label]) => <button key={value} className={`scale-btn ${explorerPreferences.density === value ? 'active' : ''}`} aria-pressed={explorerPreferences.density === value} onClick={() => updateExplorerPreferences({density:value})}>{label}</button>)}</div>
        <p className="settings-hint">탐색기 행과 버튼 간격을 조절합니다. 배율과 아이콘 크기는 유지됩니다.</p>

        <div id="setting-scale" tabIndex={-1} className="settings-section-label settings-section-gap">UI 크기</div>
        <div className="scale-row">
          {UI_SCALES.map((s) => (
            <button
              key={s}
              className={`scale-btn ${uiScale === s ? "active" : ""}`}
              onClick={() => onPreviewScale(s)}
              title={`${Math.round(s * 100)}%`}
            >
              {scaleLabel(s)}
            </button>
          ))}
        </div>
        <div className="scale-custom">
          <span className="scale-custom-label">직접 입력</span>
          <input
            className="scale-custom-input"
            type="text"
            inputMode="numeric"
            value={scaleText}
            onChange={(e) => {
              const raw = e.target.value.replace(/[^0-9]/g, "");
              setScaleText(raw);
              // 입력 즉시 미리보기(범위 안의 값일 때) — "변경되자마자" 확인 바가 뜬다.
              const pct = parseInt(raw, 10);
              if (Number.isFinite(pct) && pct >= SCALE_MIN_PCT && pct <= SCALE_MAX_PCT) {
                onPreviewScale(pct / 100);
              }
            }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitScaleText(); (e.target as HTMLInputElement).blur(); } }}
            onBlur={commitScaleText}
            aria-label="UI 배율(퍼센트)"
          />
          <span className="scale-custom-unit">%</span>
        </div>
        <p className="settings-hint">
          {SCALE_MIN_PCT}~{SCALE_MAX_PCT}% · 변경 후 아래 [적용]으로 확정합니다.
        </p>

        </section>
        <section role="tabpanel" id="settings-panel-terminal" aria-labelledby="settings-tab-terminal" hidden={section !== "terminal" || Boolean(search.trim())} tabIndex={0}>
        <div id="setting-cli" tabIndex={-1} className="settings-section-label">AI CLI</div>
          <button
            className={`pref-toggle ${yolo ? "on" : ""}`}
            aria-pressed={yolo}
          onClick={toggleYolo}
        >
          <span className={`pref-switch ${yolo ? "on" : ""}`} />
          <span>yolo — 권한 확인 없이 자동 승인</span>
        </button>
        <p className="settings-hint">
          현재 앱 창에서 새로 여는 터미널에만 적용됩니다. 앱을 종료했다가 다시 열면 해제되며(트레이로 보냈다가 다시 열면 유지), 실행 중에는 자동 승인 표시가 나타납니다.
        </p>


        </section>
        <section role="tabpanel" id="settings-panel-cache" aria-labelledby="settings-tab-cache" hidden={section !== "cache" || Boolean(search.trim())} tabIndex={0}>
        <MediaCachePanel active={open && section === "cache"} />
        </section>
      </div>
      <div className="settings-footer">
        {uiScale !== confirmedScale ? <><span>배율 {Math.round(uiScale * 100)}% 미리보기</span><button onClick={() => { panelRef.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus(); onRevertScale(); }}>100%로 되돌리기</button><button onClick={() => { panelRef.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus(); onConfirmScale(); }}>적용</button></> : <span>설정은 변경 즉시 저장됩니다.</span>}
        <button onClick={onClose}>닫기</button>
      </div>
    </dialog>, document.body,
  );
}
