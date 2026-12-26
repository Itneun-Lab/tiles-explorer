// 앱 단위 UI 환경설정 — UI 배율(compact)과 폴더 트리 기본 펼침/접힘.
// 둘 다 localStorage 영속. 배율은 documentElement 의 zoom 으로 전체 UI를
// 균일 축소/확대(px 고정 레이아웃이라 root font-size 로는 안 됨; WebView2 는
// Chromium 이라 zoom 지원).

const SCALE_KEY = "tiles-explorer:uiScale";
const TREE_KEY = "tiles-explorer:folderTreeCollapsed";

export const UI_SCALES = [0.85, 0.9, 1, 1.1, 1.25] as const;
export type UiScale = (typeof UI_SCALES)[number];

/** 직접 입력 허용 범위(50~200%). */
export const UI_SCALE_MIN = 0.5;
export const UI_SCALE_MAX = 2;

export function loadUiScale(): number {
  try {
    const n = Number(localStorage.getItem(SCALE_KEY) ?? "");
    if (Number.isFinite(n) && n >= UI_SCALE_MIN && n <= UI_SCALE_MAX) return n;
  } catch {}
  return 1;
}

export function saveUiScale(scale: number): void {
  try { localStorage.setItem(SCALE_KEY, String(scale)); } catch {}
}

/** UI 배율 적용 — documentElement 에 --ui-zoom 커스텀 프로퍼티만 설정한다.
 *  실제 zoom 은 CSS 에서 .app-shell 에 걸고, 크기를 `100v* / --ui-zoom` 으로
 *  보정해 배율이 100% 가 아니어도 정확히 뷰포트를 채운다(여백/잘림 방지).
 *  documentElement 에 직접 zoom 을 걸면 100vh/100vw 가 zoom 과 어긋난다. */
export function applyUiScale(scale: number): void {
  document.documentElement.style.setProperty("--ui-zoom", String(scale));
}

/** position:fixed 좌표 보정 — .app-shell 의 zoom 은 fixed 자손에도 곱해진다.
 *  clientX/getBoundingClientRect 는 이미 배율이 반영된 실좌표라 그대로
 *  left/top 에 넣으면 배율≠100% 에서 이중 배율로 어긋난다(같은 이유로
 *  .scale-revert-bar 는 body 로 portal 돼 있다). 실좌표를 배율로 나눠 상쇄. */
export function fixedCoord(px: number): number {
  const z = parseFloat(document.documentElement.style.getPropertyValue("--ui-zoom"));
  return Number.isFinite(z) && z > 0 ? px / z : px;
}

export function loadFolderTreeCollapsed(): boolean {
  try { return localStorage.getItem(TREE_KEY) === "1"; } catch { return false; }
}

export function saveFolderTreeCollapsed(collapsed: boolean): void {
  try { localStorage.setItem(TREE_KEY, collapsed ? "1" : "0"); } catch {}
}

const TRAY_KEY = "tiles-explorer:trayOnClose";
/** 닫기(✕·Alt+F4)를 누르면 창을 트레이로 숨긴다(터미널은 계속 실행). 기본은 켜짐. */
export function loadTrayOnClose(): boolean {
  try { return localStorage.getItem(TRAY_KEY) !== "0"; } catch { return true; }
}
export function saveTrayOnClose(on: boolean): void {
  try { localStorage.setItem(TRAY_KEY, on ? "1" : "0"); } catch {}
}

export type TabOrientation = "horizontal" | "vertical";
const TAB_ORIENTATION_KEY = "tiles-explorer:tabOrientation";
export function loadTabOrientation(): TabOrientation {
  try { return localStorage.getItem(TAB_ORIENTATION_KEY) === "horizontal" ? "horizontal" : "vertical"; } catch { return "vertical"; }
}
export function saveTabOrientation(orientation: TabOrientation): void {
  try { localStorage.setItem(TAB_ORIENTATION_KEY, orientation); } catch {}
}

const RAIL_COLLAPSED_KEY = "tiles-explorer:workspaceRailCollapsed";
export function loadWorkspaceRailCollapsed(): boolean {
  try { return localStorage.getItem(RAIL_COLLAPSED_KEY) === "1"; } catch { return false; }
}
export function saveWorkspaceRailCollapsed(collapsed: boolean): void {
  try { localStorage.setItem(RAIL_COLLAPSED_KEY, collapsed ? "1" : "0"); } catch {}
}
