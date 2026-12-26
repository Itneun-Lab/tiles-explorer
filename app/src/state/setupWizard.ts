import type { Theme } from './theme';
import type { TabOrientation } from './uiprefs';

// First-run setup wizard (docs/superpowers/specs/2026-12-07-setup-wizard-design.md).
// No runtime imports: the tests load this file on its own.
export const SETUP_WIZARD_KEY = 'tiles-explorer:setupWizard';
/** The saved workspace (state/app.ts). Present means the app has run before. */
const APP_STATE_KEY = 'tiles-explorer:app:v1';

type FlagStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Decided once at start-up, before the workspace is first saved. A first run writes `pending`,
 *  so closing the app mid-wizard shows it again; users of earlier versions never see it. */
export function shouldAutoOpen(storage: FlagStorage): boolean {
  try {
    const flag = storage.getItem(SETUP_WIZARD_KEY);
    if (flag === 'done') return false;
    if (flag === 'pending') return true;
    if (storage.getItem(APP_STATE_KEY) !== null) return false;
    storage.setItem(SETUP_WIZARD_KEY, 'pending');
    return true;
  } catch {
    return false;
  }
}

export function markSetupDone(storage: FlagStorage): void {
  try { storage.setItem(SETUP_WIZARD_KEY, 'done'); } catch { /* shown again next start; harmless */ }
}

/** Everything the wizard can change, as it was when the wizard opened. */
export interface SetupValues {
  theme: Theme;
  tabOrientation: TabOrientation;
  uiScale: number;
  navigation: 'tree' | 'compact';
  density: 'normal' | 'compact';
  showHidden: boolean;
  showExtensions: boolean;
}

export interface SetupTargets {
  setTheme: (theme: Theme) => void;
  setTabOrientation: (orientation: TabOrientation) => void;
  /** Applies and saves (no confirm bar). */
  setUiScale: (scale: number) => void;
  updateExplorer: (update: Pick<SetupValues, 'navigation' | 'density' | 'showHidden' | 'showExtensions'>) => void;
}

/** Skip (button, Esc, ✕) puts back every value from the snapshot. */
export function restoreSetup(values: SetupValues, targets: SetupTargets): void {
  targets.setTheme(values.theme);
  targets.setTabOrientation(values.tabOrientation);
  targets.setUiScale(values.uiScale);
  targets.updateExplorer({ navigation: values.navigation, density: values.density, showHidden: values.showHidden, showExtensions: values.showExtensions });
}

export const SETUP_STEPS = [
  { id: 'theme', title: '화면 테마' },
  { id: 'layout', title: '배치' },
  { id: 'display', title: '화면 밀도·UI 크기' },
  { id: 'files', title: '파일 표시' },
] as const;
