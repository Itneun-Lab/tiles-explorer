import { invoke } from "@tauri-apps/api/core";

/** Sends the page's own errors, warnings and freezes to the diagnostic log (diag_log.rs).
 *  Only short message strings go out — objects are named by type, never serialized, because they
 *  can hold file contents or terminal text. Repeats of one message are counted, not resent. */

const MAX_REPORTS = 200;
const MAX_MESSAGE = 1000;
/** A frame this long is a freeze the user notices. */
export const FREEZE_MS = 1000;

type Level = "error" | "warn" | "info";
type Send = (level: Level, source: string, message: string) => Promise<unknown>;

export function describe(value: unknown): string {
  if (value instanceof Error) {
    const frames = (value.stack ?? "").split("\n").slice(1, 4).map(line => line.trim()).join(" | ");
    return `${value.name}: ${value.message}${frames ? ` | ${frames}` : ""}`;
  }
  if (typeof value === "string") return value;
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return Object.prototype.toString.call(value);
}

/** What Tauri logs for every string message on the WebView2 channel that is not one of its commands.
 *  The file drag bridge sends such strings on purpose (fileDrop.ts), one per drag or drop, so this
 *  line says nothing went wrong. Tauri's own requests always carry `cmd`. */
const BRIDGE_NOISE = /^JSON error: missing field `cmd` at line 1 column \d+$/;

export function createReporter(send: Send) {
  const seen = new Map<string, number>();
  let reports = 0;
  let sending = false;
  return function report(level: Level, source: string, message: string) {
    // A console.error raised while sending (or by the send failing) must not report itself.
    if (sending) return;
    if (source === "console" && BRIDGE_NOISE.test(message)) return;
    // Past the cap nothing is sent, and nothing is kept either (a page can log a new text every frame).
    if (reports >= MAX_REPORTS) return;
    const text = message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message;
    const key = `${level}|${source}|${text}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count > 1 && count !== 10 && count !== 100 && count !== 1000) return;
    reports++;
    sending = true;
    try {
      send(level, source, count > 1 ? `${text} (${count}번째)` : text).catch(() => {});
    } catch { /* no log, no harm */ } finally {
      sending = false;
    }
  };
}

interface FreezeEntry { duration: number; scripts?: { invoker?: string; sourceFunctionName?: string; duration?: number }[] }

export function freezeMessage(entry: FreezeEntry): string {
  const scripts = (entry.scripts ?? []).slice().sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0)).slice(0, 2)
    .map(script => `${script.invoker ?? "?"}${script.sourceFunctionName ? ` ${script.sourceFunctionName}` : ""} ${Math.round(script.duration ?? 0)}ms`);
  return `화면 멈춤 ${Math.round(entry.duration)}ms${scripts.length ? ` (${scripts.join(", ")})` : ""}`;
}

/** Hooks the reporter into the page. Only in the app: the browser test hosts have no log. */
export function installDiagnostics(target: Window = window) {
  if (!("__TAURI_INTERNALS__" in target)) return;
  const report = createReporter((level, source, message) => invoke("diag_log", { level, source, message }));
  target.addEventListener("error", event => {
    const where = event.filename ? ` (${event.filename.split("/").pop()}:${event.lineno}:${event.colno})` : "";
    report("error", "window", `${event.error ? describe(event.error) : event.message}${where}`);
  });
  target.addEventListener("unhandledrejection", event => report("error", "promise", describe(event.reason)));
  const out = (target as unknown as { console: Console }).console;
  for (const level of ["error", "warn"] as const) {
    const original = out[level].bind(out);
    out[level] = (...args: unknown[]) => {
      original(...args);
      report(level, "console", args.map(describe).join(" "));
    };
  }
  // A long frame is the app not answering. Measured as the browser saw it, so a hidden window's
  // slowed timers are not counted.
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as unknown as FreezeEntry[]) {
        if (entry.duration >= FREEZE_MS && target.document.visibilityState === "visible") report("warn", "freeze", freezeMessage(entry));
      }
    }).observe({ type: "long-animation-frame", buffered: true });
  } catch { /* not supported by this WebView2 */ }
}
