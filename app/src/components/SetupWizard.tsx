import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useExplorerPreferences, updateExplorerPreferences } from "file-explorer-lib";
import { THEME_CHOICES, type Theme } from "../state/theme";
import { UI_SCALES, type TabOrientation } from "../state/uiprefs";
import { SETUP_STEPS } from "../state/setupWizard";
import { usePopup } from "./usePopup";

interface Props {
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  tabOrientation: TabOrientation;
  onTabOrientationChange: (orientation: TabOrientation) => void;
  uiScale: number;
  /** Applied and saved at once: the wizard offers only 85–125%, so no confirm bar. */
  onScaleChange: (scale: number) => void;
  /** The shown tab has a folder explorer, where tree/compact and density can be seen. */
  hasExplorer: boolean;
  /** 완료: keep the choices. */
  onFinish: () => void;
  /** 건너뛰기, Esc, ✕: put back the values from when the wizard opened. */
  onSkip: () => void;
}

/** First-run setup: a small modal in the bottom-right corner over the real app, so each choice is
 *  seen right away behind it (docs/superpowers/specs/2026-12-07-setup-wizard-design.md). */
export default function SetupWizard({ theme, onThemeChange, tabOrientation, onTabOrientationChange, uiScale, onScaleChange, hasExplorer, onFinish, onSkip }: Props) {
  const preferences = useExplorerPreferences();
  const [step, setStep] = useState(0);
  const ref = useRef<HTMLDialogElement>(null);
  const popup = usePopup({ onClose: onSkip, ref, modal: true });
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    }
    return () => { dialog?.close(); };
  }, []);
  const last = SETUP_STEPS.length - 1;
  const current = SETUP_STEPS[step];
  const choice = (active: boolean, label: string, hint: string, onClick: () => void): ReactNode => (
    <button key={label} className={`setup-wizard-choice ${active ? "active" : ""}`} aria-pressed={active} onClick={onClick}>
      <span>{label}</span>{hint && <small>{hint}</small>}
    </button>
  );
  const toggle = (active: boolean, label: string, hint: string, onClick: () => void): ReactNode => (
    <button className={`pref-toggle ${active ? "on" : ""}`} aria-pressed={active} onClick={onClick}>
      <span className={`pref-switch ${active ? "on" : ""}`} />
      <span className="setup-wizard-toggle-text">{label}<small>{hint}</small></span>
    </button>
  );
  const back = () => {
    setStep(step - 1);
    // 이전 turns off on the first step; keep the keyboard on the dialog.
    if (step === 1) ref.current?.querySelector<HTMLElement>(".setup-wizard-primary")?.focus();
  };
  return createPortal(
    <dialog className="setup-wizard" ref={ref} data-theme={theme} aria-labelledby="setup-wizard-title" aria-modal="true"
      onKeyDown={popup.onKeyDown} onCancel={(event) => { event.preventDefault(); onSkip(); }}>
      <div className="setup-wizard-header">
        <span id="setup-wizard-title">{current.title}</span>
        <span className="setup-wizard-progress" aria-label={`${SETUP_STEPS.length}단계 중 ${step + 1}단계`}>
          {SETUP_STEPS.map((item, index) => <span key={item.id} className={`setup-wizard-dot ${index <= step ? "on" : ""}`} />)}
          <span>{step + 1}/{SETUP_STEPS.length}</span>
        </span>
        <button className="settings-close" onClick={onSkip} title="닫기 (설정을 원래대로)" aria-label="닫기">✕</button>
      </div>
      <div className="setup-wizard-body">
        {current.id === "theme" && <>
          <p className="setup-wizard-lead">고르는 즉시 뒤의 화면에 적용됩니다.</p>
          <div className="theme-cards">
            {THEME_CHOICES.map(([id, label]) => (
              <button key={id} className={`theme-card ${theme === id ? "active" : ""}`} aria-pressed={theme === id} onClick={() => onThemeChange(id)}>
                <span className={`theme-swatch theme-swatch-${id}`} /><span>{label}</span>
              </button>
            ))}
          </div>
        </>}
        {current.id === "layout" && <>
          <div className="settings-section-label">폴더 탐색기</div>
          <div className="setup-wizard-choices">
            {choice(preferences.navigation === "tree", "트리", "폴더 구조를 한눈에", () => updateExplorerPreferences({ navigation: "tree" }))}
            {choice(preferences.navigation === "compact", "컴팩트", "위치 버튼 한 줄, 파일 목록을 넓게", () => updateExplorerPreferences({ navigation: "compact" }))}
          </div>
          {!hasExplorer && <p className="settings-hint">폴더 탐색기 칸에서 차이가 보여요.</p>}
          <div className="settings-section-label settings-section-gap">탭</div>
          <div className="setup-wizard-choices">
            {choice(tabOrientation === "vertical", "세로", "탭이 많을 때 이름이 잘 보임", () => onTabOrientationChange("vertical"))}
            {choice(tabOrientation === "horizontal", "가로", "화면을 위아래로 넓게", () => onTabOrientationChange("horizontal"))}
          </div>
        </>}
        {current.id === "display" && <>
          <div className="settings-section-label">화면 밀도</div>
          <div className="setup-wizard-choices">
            {choice(preferences.density === "normal", "보통", "", () => updateExplorerPreferences({ density: "normal" }))}
            {choice(preferences.density === "compact", "간결", "한 화면에 더 많은 줄", () => updateExplorerPreferences({ density: "compact" }))}
          </div>
          <div className="settings-section-label settings-section-gap">UI 크기</div>
          <div className="scale-row">
            {UI_SCALES.map((scale) => (
              <button key={scale} data-scale={scale} className={`scale-btn ${uiScale === scale ? "active" : ""}`} aria-pressed={uiScale === scale} onClick={() => onScaleChange(scale)}>
                {Math.round(scale * 100)}%
              </button>
            ))}
          </div>
          <p className="settings-hint">100%가 기본입니다. 고르면 바로 바뀝니다.</p>
        </>}
        {current.id === "files" && <>
          {toggle(preferences.showHidden, "숨김 파일 표시", "숨김 속성이 있는 파일과 폴더도 목록에 보입니다.", () => updateExplorerPreferences({ showHidden: !preferences.showHidden }))}
          {toggle(preferences.showExtensions, "파일 확장자 표시", "이름 뒤에 .txt, .pdf 같은 확장자를 붙여 보여 줍니다.", () => updateExplorerPreferences({ showExtensions: !preferences.showExtensions }))}
          <p className="settings-hint">설정 창(톱니)에서 언제든 바꿀 수 있어요.</p>
        </>}
      </div>
      <div className="setup-wizard-footer">
        <button className="setup-wizard-skip" onClick={onSkip}>건너뛰기</button>
        <button disabled={step === 0} onClick={back}>이전</button>
        <button className="setup-wizard-primary" onClick={step < last ? () => setStep(step + 1) : onFinish}>{step < last ? "다음" : "완료"}</button>
      </div>
    </dialog>,
    document.body,
  );
}
