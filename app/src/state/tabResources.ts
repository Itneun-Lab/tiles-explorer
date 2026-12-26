import type { Tab } from "./app";

/** Terminal lifetimes are independent from the bounded viewer cache. */
export function tabResources(previousVisits: string[], tabs: Tab[], activeId: string, capacity = 12) {
  const existing = new Set(tabs.map(tab => tab.id));
  const visits = [...new Set([activeId, ...previousVisits])].filter(id => existing.has(id));
  const retainedViewers = new Set(visits.slice(0, Math.max(1, capacity)));
  const mounted = new Set(retainedViewers);
  for (const tab of tabs) {
    if (visits.includes(tab.id) && tab.layout.panes.some(pane => pane.type === "cmd")) mounted.add(tab.id);
  }
  return { visits, retainedViewers, mounted };
}
