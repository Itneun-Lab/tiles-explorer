import type { Tab } from "./app";

/** Terminals that are actually running: cmd panes in mounted tabs. Unvisited tabs never
 *  started their shells (see tabResources), so closing the window doesn't end them. */
export function runningTerminalCount(tabs: readonly Tab[], mounted: ReadonlySet<string>): number {
  let count = 0;
  for (const tab of tabs) {
    if (!mounted.has(tab.id)) continue;
    for (const pane of tab.layout.panes) if (pane.type === "cmd") ++count;
  }
  return count;
}

/** Confirmation text for closing the window, or null when nothing would be lost. */
export function windowCloseMessage(tabs: readonly Tab[], mounted: ReadonlySet<string>): string | null {
  const count = runningTerminalCount(tabs, mounted);
  return count > 0 ? `실행 중인 터미널 ${count}개가 있습니다. 창을 닫으면 모두 종료됩니다. 닫을까요?` : null;
}

export type CloseOutcome = "hidden" | "kept" | "closing";

/** What a close request on the main window (✕, Alt+F4, the taskbar, the tray's 종료) does:
 *  - "hidden": the window went to the tray (`hideToTray` decides: the setting is on, the tray's 종료 did not
 *    start this close, and a tray icon exists); `afterHide` then saves the state and pauses videos.
 *  - "kept": the user cancelled the running-terminal confirmation.
 *  - "closing": close as before.
 *  Any failure falls through to the next step and finally to closing: a broken handler must never trap the window. */
export async function decideWindowClose(steps: {
  hideToTray: () => Promise<boolean>;
  afterHide: () => void;
  message: () => string | null;
  ask: (message: string) => Promise<boolean>;
}): Promise<CloseOutcome> {
  let hidden = false;
  try { hidden = await steps.hideToTray(); } catch (error) { console.error("트레이로 숨기기 실패 — 닫기로 진행합니다", error); }
  if (hidden) {
    try { steps.afterHide(); } catch (error) { console.error("숨긴 뒤 정리 실패", error); }
    return "hidden";
  }
  try {
    const message = steps.message();
    if (message && !(await steps.ask(message))) return "kept";
  } catch (error) {
    console.error("창 닫기 확인 실패 — 그대로 닫습니다", error);
  }
  return "closing";
}

/** Nobody watches a video in a hidden window: stop it (audio players keep playing). */
export function pauseVideos(root: ParentNode = document): void {
  root.querySelectorAll("video").forEach(video => { if (!video.paused) video.pause(); });
}
