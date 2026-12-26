/** App updates: the Rust side (src-tauri/src/update) checks, downloads and installs; this is what the UI reads
 *  from it and how it decides what to show. */
import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { withParticle } from "./koreanParticle";

export type UpdatePhase = "idle" | "checking" | "downloading" | "ready" | "available";

export interface UpdateFailure {
  version: string;
  stage: string;
  restored: boolean;
  exitCode: number | null;
}

/** Mirrors `UpdateView` in src-tauri/src/update/mod.rs. */
export interface UpdateView {
  phase: UpdatePhase;
  currentVersion: string;
  version: string | null;
  pageUrl: string;
  canInstall: boolean;
  elevated: boolean;
  onNextStart: boolean;
  /** 0..1 while downloading. */
  progress: number | null;
  lastError: string | null;
  failure: UpdateFailure | null;
  updatedTo: string | null;
  checks: boolean;
  autoCheck: boolean;
  /** Unix seconds, 0 before the first check. */
  lastCheckAt: number;
}

const CHANGED = "update-changed";

/** null until the status arrives, and for good where there is no app backend (web-only dev, browser test hosts). */
export function useUpdate(): UpdateView | null {
  const [view, setView] = useState<UpdateView | null>(null);
  useEffect(() => {
    // Browser QA hosts mock IPC without the isTauri flag and reject unknown commands.
    if (!isTauri()) return;
    let disposed = false;
    let announced = false;
    let unlisten: (() => void) | undefined;
    const start = async () => {
      const stop = await listen<UpdateView>(CHANGED, event => {
        announced = true;
        if (!disposed) setView(event.payload);
      });
      if (disposed) { stop(); return; }
      unlisten = stop;
      const status = await invoke<UpdateView>("update_status");
      // An event that arrived meanwhile is at least as new as this answer.
      if (!disposed && !announced) setView(status);
    };
    void start().catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, []);
  return view;
}

// Changes come back through `update-changed`, so callers only need to know whether a command failed.
export const checkForUpdate = () => invoke<UpdateView>("update_check");
/** The app ends when this succeeds, possibly before it answers. */
export const installUpdate = () => invoke<void>("update_install_now");
export const setUpdateAutoCheck = (enabled: boolean) => invoke<UpdateView>("update_set_auto_check", { enabled });
export const dismissUpdate = () => invoke<UpdateView>("update_dismiss");
export const openReleasePage = () => invoke<void>("update_open_page");

export type UpdateNotice = (
  | { kind: "updated"; version: string }
  /** `retry`: the downloaded version 다시 시도 installs, when there is one. */
  | { kind: "failure"; version: string; restored: boolean; retry: string | null }
  | { kind: "ready"; version: string; onNextStart: boolean; elevated: boolean }
  | { kind: "available"; version: string }
  /** Only the failed action is left to tell. */
  | { kind: "error" }
) & { error: string | null };

/** The one notice under the title bar, or null. `hiddenVersion` is the version whose 새 버전 notice was closed in
 *  this run; `actionError` is why the user's last 지금 업데이트 (or 릴리스 페이지) failed. A failed background check
 *  (`lastError`) is not shown here. */
export function updateNotice(view: UpdateView, hiddenVersion: string | null, actionError: string | null): UpdateNotice | null {
  const error = actionError;
  const { phase, version, updatedTo, failure } = view;
  if (updatedTo !== null) return { kind: "updated", version: updatedTo, error };
  if (failure) {
    return { kind: "failure", version: failure.version, restored: failure.restored, retry: phase === "ready" ? version : null, error };
  }
  if (version !== null && version !== hiddenVersion) {
    if (phase === "ready") return { kind: "ready", version, onNextStart: view.onNextStart, elevated: view.elevated, error };
    if (phase === "available") return { kind: "available", version, error };
  }
  // The failure may have removed what was offered (a changed installer is deleted): still say why.
  return error === null ? null : { kind: "error", error };
}

export function downloadPercent(progress: number | null): number {
  return Math.round(Math.min(1, Math.max(0, progress ?? 0)) * 100);
}

/** The status line in 설정 › 업데이트; null when nothing can honestly be said (never checked, or doesn't check). */
export function updateStatusLine(view: UpdateView): string | null {
  if (view.phase === "checking") return "확인하는 중입니다…";
  if (view.phase === "downloading") return `새 버전을 내려받는 중입니다(${downloadPercent(view.progress)}%)`;
  if (view.lastError !== null) return view.lastError;
  if (view.phase === "ready" && view.version !== null) return `${withParticle(`v${view.version}`, "을/를")} 받아 두었습니다`;
  if (view.phase === "available" && view.version !== null) return `${withParticle(`v${view.version}`, "이/가")} 있습니다(릴리스 페이지)`;
  return view.checks && view.lastCheckAt > 0 ? "최신 버전입니다" : null;
}

export function lastCheckText(seconds: number): string {
  return seconds > 0 ? new Date(seconds * 1000).toLocaleString("ko-KR") : "아직 확인하지 않음";
}
