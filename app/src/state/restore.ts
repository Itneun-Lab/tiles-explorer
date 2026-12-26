import { SPLIT_GRID, type LayoutState, type PaneState, type PaneType, type SplitKind, type CliKind } from "../types";
import type { AppPersist, Tab, RecentTab, TabGroup } from "./app";
import { packTabGroups, pruneEmptyGroups } from './tabGrouping';
import { isTabGroupColor } from './tabGroupColors';
import { normalizedTabName } from './tabLabel';
import { CLI_KINDS } from "cmd-lib/cli";
import { cleanPanelLinks } from './panelLinks';

/** Keep one original snapshot before startup autosave replaces repaired data. */
export function preserveRecovery(key: string, raw: string): void {
  try { localStorage.setItem(`${key}:recovery`, raw); } catch { /* Storage may be unavailable/full. */ }
}

/** JSON text with object keys sorted, so equal data compares equal regardless of
 *  property insertion order (restore builds objects in its own key order). */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (!inner || typeof inner !== "object" || Array.isArray(inner)) return inner;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(inner).sort()) sorted[key] = (inner as Record<string, unknown>)[key];
    return sorted;
  }) ?? "undefined";
}
/** True when restore changed the data itself, not just its key order. */
export function restoreChanged(restored: unknown, parsed: unknown): boolean {
  return stableStringify(restored) !== stableStringify(parsed);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function counter(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < 1_000_000_000 ? value : 0;
}
function ids(prefix: string, values: unknown[], saved: unknown) {
  const reserved = new Set(values.filter((v): v is string => typeof v === "string" && v.length > 0));
  let next = counter(saved);
  for (const id of reserved) {
    const match = new RegExp(`^${prefix}(\\d+)$`).exec(id);
    if (match) next = Math.max(next, counter(Number(match[1])) + 1);
  }
  const seen = new Set<string>();
  return {
    take(value?: unknown): string {
      if (typeof value === "string" && value && !seen.has(value)) { seen.add(value); return value; }
      while (reserved.has(`${prefix}${next}`) || seen.has(`${prefix}${next}`)) next++;
      const id = `${prefix}${next++}`;
      seen.add(id);
      return id;
    },
    get next() { return next; },
  };
}

/** Migrate known versions, retain valid cells, and fill invalid/missing cells. */
export function restoreLayout(value: unknown): LayoutState | null {
  if (!record(value) || ![1, 2, 3].includes(value.version as number) ||
      typeof value.split !== "string" || !Object.prototype.hasOwnProperty.call(SPLIT_GRID, value.split) ||
      !Array.isArray(value.panes)) return null;
  const split = value.split as SplitKind;
  const { rows, cols } = SPLIT_GRID[split];
  const occupied = new Set<number>();
  const allocator = ids("p", value.panes.map(p => record(p) ? p.id : undefined), value.nextPaneId);
  const panes: PaneState[] = [];
  for (const [index, raw] of value.panes.entries()) {
    if (!record(raw)) continue;
    const legacy = value.version !== 3;
    const rowStart = legacy ? Math.floor(index / cols) : raw.rowStart;
    const colStart = legacy ? index % cols : raw.colStart;
    const rowSpan = legacy ? 1 : raw.rowSpan;
    const colSpan = legacy ? 1 : raw.colSpan;
    if (typeof rowStart !== "number" || typeof colStart !== "number" || typeof rowSpan !== "number" || typeof colSpan !== "number" ||
        ![rowStart, colStart, rowSpan, colSpan].every(Number.isSafeInteger) ||
        rowStart < 0 || colStart < 0 || rowSpan < 1 || colSpan < 1 || rowStart + rowSpan > rows || colStart + colSpan > cols) continue;
    const cells: number[] = [];
    for (let r = rowStart; r < rowStart + rowSpan; r++) for (let c = colStart; c < colStart + colSpan; c++) cells.push(r * cols + c);
    if (cells.some(cell => occupied.has(cell))) continue;
    cells.forEach(cell => occupied.add(cell));
    const type: PaneType = ["empty", "folder", "cmd", "view"].includes(raw.type as string)
      ? raw.type as PaneType : legacy && raw.type === undefined ? "folder" : "empty";
    const cli = type === "cmd" && CLI_KINDS.includes(raw.cli as CliKind) ? raw.cli as CliKind : undefined;
    panes.push({ id: allocator.take(raw.id), type, path: typeof raw.path === "string" && type !== "empty" ? raw.path : "",
      ...(cli ? { cli } : {}),
      ...(type === 'view' && typeof raw.previewSourceId === 'string' ? {previewSourceId:raw.previewSourceId, previewLocked:raw.previewLocked === true} : {}),
      rowStart, colStart, rowSpan, colSpan });
  }
  for (let cell = 0; cell < rows * cols; cell++) {
    if (!occupied.has(cell)) panes.push({ id: allocator.take(), type: "empty", path: "",
      rowStart: Math.floor(cell / cols), colStart: cell % cols, rowSpan: 1, colSpan: 1 });
  }
  return { version: 3, split, panes:cleanPanelLinks(panes), nextPaneId: allocator.next };
}

export function restoreAppState(value: unknown): AppPersist | null {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.tabs)) return null;
  const allocator = ids("t", value.tabs.map(t => record(t) ? t.id : undefined), value.nextTabId);
  const tabs: Tab[] = [];
  const groups: TabGroup[] = [];
  for (const raw of Array.isArray(value.groups) ? value.groups : []) {
    if (!record(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string' || !raw.name.trim()) continue;
    if (groups.some(group => group.id === raw.id || normalizedTabName(group.name) === normalizedTabName(raw.name as string))) continue;
    groups.push({id:raw.id,name:raw.name.trim(),collapsed:raw.collapsed === true,...(isTabGroupColor(raw.color) ? {color:raw.color} : {})});
  }
  for (const raw of value.tabs) {
    if (!record(raw)) continue;
    const layout = restoreLayout(raw.layout);
    if (!layout) continue;
    tabs.push({ id: allocator.take(raw.id), name: typeof raw.name === "string" && raw.name.trim() ? raw.name : "탭",
      ...(groups.some(group => group.id === raw.groupId) ? {groupId:raw.groupId as string} : {}),
      layout, splitChosen: typeof raw.splitChosen === "boolean" ? raw.splitChosen : true,
        renamed: typeof raw.renamed === "boolean" ? raw.renamed : !(typeof raw.name === "string" && /^탭\s*\d+$/.test(raw.name)) });
  }
  if (!tabs.length) return null;
  const recent: RecentTab[] = [];
  const timestamps = new Set<number>();
  for (const raw of Array.isArray(value.recent) ? value.recent : []) {
    if (!record(raw) || typeof raw.name !== "string" || typeof raw.closedAt !== "number" ||
        !Number.isSafeInteger(raw.closedAt) || raw.closedAt < 0 || timestamps.has(raw.closedAt)) continue;
    const layout = restoreLayout(raw.layout);
    if (!layout) continue;
    recent.push({ name: raw.name, closedAt: raw.closedAt, layout, ...(groups.some(group => group.id === raw.groupId) ? {groupId:raw.groupId as string} : {}) });
    timestamps.add(raw.closedAt);
    if (recent.length === 10) break;
  }
  // Groups without members are invisible yet still reserve their name; drop them.
  return pruneEmptyGroups({ version: 1, tabs:packTabGroups(tabs), recent, nextTabId: allocator.next, ...(Array.isArray(value.groups) ? {groups} : {}),
    activeTabId: tabs.some(t => t.id === value.activeTabId) ? value.activeTabId as string : tabs[0].id });
}
