// Dependency-free tab ordering helpers shared by the reducer and TabBar.
interface OrderedTab { id: string; groupId?: string }

/** First tab id of each root-level item (a lone tab or a whole group), in order. */
export function rootItemKeys(tabs: readonly OrderedTab[]): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const tab of tabs) {
    if (!tab.groupId) keys.push(tab.id);
    else if (!seen.has(tab.groupId)) { seen.add(tab.groupId); keys.push(tab.id); }
  }
  return keys;
}

export interface ShiftTarget { targetId: string; after: boolean; root: boolean }

/** Where a one-step keyboard/menu move of `tabId` lands. Grouped tabs move within
 *  their group; root tabs step over the neighbouring root item (a whole group counts
 *  as one item). Null when the tab is already at that edge. */
export function shiftTarget(tabs: readonly OrderedTab[], tabId: string, delta: -1 | 1): ShiftTarget | null {
  const tab = tabs.find(candidate => candidate.id === tabId);
  if (!tab) return null;
  if (tab.groupId) {
    const members = tabs.filter(candidate => candidate.groupId === tab.groupId);
    const neighbor = members[members.indexOf(tab) + delta];
    return neighbor ? { targetId: neighbor.id, after: delta > 0, root: false } : null;
  }
  const keys = rootItemKeys(tabs);
  const neighbor = keys[keys.indexOf(tabId) + delta];
  return neighbor ? { targetId: neighbor, after: delta > 0, root: true } : null;
}
