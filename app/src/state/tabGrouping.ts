import { addTab, type AppPersist, type Tab } from './app';
import { normalizedTabName } from './tabLabel';
import { isTabGroupColor, nextTabGroupColor, type TabGroupColor } from './tabGroupColors';
import { shiftTarget } from './tabOrder';

/** Drop groups that no longer have members. An empty group renders nothing yet still
 *  reserves its name; recently closed tabs forget it so a
 *  later group reusing the same id can't adopt them. Unchanged state keeps identity. */
export function pruneEmptyGroups(state: AppPersist): AppPersist {
  if (!state.groups?.length) return state;
  const used = new Set(state.tabs.flatMap(tab => tab.groupId ? [tab.groupId] : []));
  if (state.groups.every(group => used.has(group.id))) return state;
  const removed = new Set(state.groups.filter(group => !used.has(group.id)).map(group => group.id));
  return {...state,groups:state.groups.filter(group => used.has(group.id)),recent:state.recent.map(tab => {
    if (!tab.groupId || !removed.has(tab.groupId)) return tab;
    const {groupId: _, ...rest} = tab; return rest;
  })};
}
/** Expand the collapsed group (if any) that hides the active tab. */
export function revealActiveTab(state: AppPersist): AppPersist {
  const groupId = state.tabs.find(tab => tab.id === state.activeTabId)?.groupId;
  if (!groupId || !state.groups?.some(group => group.id === groupId && group.collapsed)) return state;
  return {...state,groups:state.groups.map(group => group.id === groupId ? {...group,collapsed:false} : group)};
}

/** Keep group members contiguous so displayed order and keyboard order agree. */
export function packTabGroups(tabs: Tab[]): Tab[] {
  const seen = new Set<string>();
  const result: Tab[] = [];
  for (const tab of tabs) {
    if (!tab.groupId) result.push(tab);
    else if (!seen.has(tab.groupId)) {
      seen.add(tab.groupId);
      result.push(...tabs.filter(candidate => candidate.groupId === tab.groupId));
    }
  }
  return result;
}
export function assignTabGroup(state: AppPersist, tabId: string, groupId?: string): AppPersist {
  const tab = state.tabs.find(tab => tab.id === tabId);
  if (!tab || groupId && !state.groups?.some(group => group.id === groupId)) return state;
  const {groupId: _, ...rest} = tab;
  const moved: Tab = groupId ? {...rest,groupId} : rest;
  const tabs = state.tabs.filter(tab => tab.id !== tabId);
  const last = groupId ? tabs.map(tab => tab.groupId).lastIndexOf(groupId) : -1;
  tabs.splice(last < 0 ? tabs.length : last + 1, 0, moved);
  return pruneEmptyGroups(revealActiveTab({...state,tabs:packTabGroups(tabs)}));
}
export function moveTab(state: AppPersist, tabId: string, targetId: string, after = false): AppPersist {
  const tab = state.tabs.find(tab => tab.id === tabId), target = state.tabs.find(tab => tab.id === targetId);
  if (!tab || !target || tab === target) return state;
  const {groupId: _, ...rest} = tab;
  const moved = target.groupId ? {...rest,groupId:target.groupId} : rest;
  const tabs = state.tabs.filter(tab => tab.id !== tabId);
  tabs.splice(tabs.findIndex(tab => tab.id === targetId) + Number(after),0,moved);
  return pruneEmptyGroups(revealActiveTab({...state,tabs:packTabGroups(tabs)}));
}
/** Root-level placement uses the entire target group as one boundary. */
function rootIndex(tabs: Tab[], target: Tab | undefined, after: boolean, fallback: number): number {
  if (!target) return tabs.length;
  if (target.groupId) {
    const indices=tabs.flatMap((tab,index)=>tab.groupId === target.groupId ? [index] : []);
    if(indices.length) return after ? indices[indices.length-1]+1 : indices[0];
  } else {
    const index=tabs.findIndex(tab=>tab.id===target.id);
    if(index>=0)return index+Number(after);
  }
  return Math.min(fallback,tabs.length);
}
export function moveTabToRoot(state: AppPersist, id: string, targetId?: string, after=false): AppPersist {
  const tab=state.tabs.find(tab=>tab.id===id),target=state.tabs.find(tab=>tab.id===targetId);
  if(!tab || targetId && !target || target === tab && !tab.groupId)return state;
  const {groupId: _, ...moved}=tab;
  const tabs=state.tabs.filter(tab=>tab.id!==id);
  tabs.splice(rootIndex(tabs,target,after,state.tabs.indexOf(tab)),0,moved);
  return pruneEmptyGroups({...state,tabs});
}
/** One-step move for Ctrl+Shift+PageUp/PageDown. */
export function shiftTab(state: AppPersist, tabId: string, delta: -1 | 1): AppPersist {
  const target = shiftTarget(state.tabs, tabId, delta);
  if (!target) return state;
  return target.root ? moveTabToRoot(state, tabId, target.targetId, target.after) : moveTab(state, tabId, target.targetId, target.after);
}
export function moveTabGroup(state: AppPersist, id: string, targetId?: string, after=false): AppPersist {
  const members=state.tabs.filter(tab=>tab.groupId===id),target=state.tabs.find(tab=>tab.id===targetId);
  if(!members.length || targetId && !target || target?.groupId===id)return state;
  const tabs=state.tabs.filter(tab=>tab.groupId!==id);
  tabs.splice(rootIndex(tabs,target,after,0),0,...members);
  return {...state,tabs};
}
export function createTabGroup(state: AppPersist, tabId: string, name: string): AppPersist {
  const trimmed = name.trim();
  if (!trimmed || !state.tabs.some(tab => tab.id === tabId) || state.groups?.some(group => normalizedTabName(group.name) === normalizedTabName(trimmed))) return state;
  let index = 1; while (state.groups?.some(group => group.id === `g${index}`)) ++index;
  const id = `g${index}`;
  return pruneEmptyGroups({...state,groups:[...(state.groups ?? []),{id,name:trimmed,collapsed:false,color:nextTabGroupColor(state.groups)}],
    tabs:packTabGroups(state.tabs.map(tab=>tab.id===tabId ? {...tab,groupId:id} : tab))});
}
/** "새 그룹": a group needs at least one tab, so add a fresh tab and put it in a new group
 *  named "새 그룹" (or "새 그룹 2", …). The caller then opens the group name for editing. */
export function addTabGroup(state: AppPersist): AppPersist {
  const withTab = addTab(state);
  let name = '새 그룹';
  for (let n = 2; withTab.groups?.some(group => normalizedTabName(group.name) === normalizedTabName(name)); ++n) name = `새 그룹 ${n}`;
  return createTabGroup(withTab, withTab.activeTabId, name);
}
/** "새 탭" on a group's menu: a fresh tab at the end of that group (a collapsed group opens to show it). */
export function addTabToGroup(state: AppPersist, groupId: string): AppPersist {
  if (!state.groups?.some(group => group.id === groupId)) return state;
  const withTab = addTab(state);
  return assignTabGroup(withTab, withTab.activeTabId, groupId);
}
export function setTabGroupColor(state: AppPersist, id: string, color: TabGroupColor): AppPersist {
  const group = state.groups?.find(group => group.id === id);
  if (!group || !isTabGroupColor(color) || group.color === color) return state;
  return {...state,groups:state.groups!.map(group => group.id === id ? {...group,color} : group)};
}
export function renameTabGroup(state: AppPersist, id: string, name: string): AppPersist {
  const trimmed = name.trim();
  if (!trimmed || !state.groups?.some(group => group.id === id) || state.groups.some(group => group.id !== id && normalizedTabName(group.name) === normalizedTabName(trimmed))) return state;
  return {...state,groups:state.groups.map(group => group.id === id ? {...group,name:trimmed} : group)};
}
export function toggleTabGroup(state: AppPersist, id: string): AppPersist {
  if (!state.groups?.some(group => group.id === id)) return state;
  return {...state,groups:state.groups.map(group => group.id === id ? {...group,collapsed:!group.collapsed} : group)};
}
export function dissolveTabGroup(state: AppPersist, id: string): AppPersist {
  if (!state.groups?.some(group => group.id === id)) return state;
  return {...state,groups:state.groups.filter(group => group.id !== id),recent:state.recent.map(tab=>{
    if(tab.groupId !== id)return tab;
    const {groupId: _, ...rest}=tab;return rest;
  }),tabs:state.tabs.map(tab => {
    if (tab.groupId !== id) return tab;
    const {groupId: _, ...rest} = tab; return rest;
  })};
}
