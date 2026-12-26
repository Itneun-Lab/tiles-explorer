import type { LayoutState, PaneState } from '../types';

/** Nothing is lost by opening something else here: an empty cell, or a viewer with no file in it. */
export function paneIsBlank(pane: Pick<PaneState, 'type' | 'path'>): boolean {
  return pane.type === 'empty' || (pane.type === 'view' && !pane.path);
}
export function openLinkedPane(state: LayoutState, targetId: string, sourceId: string, kind: 'preview' | 'folder', path: string): LayoutState {
  if (targetId === sourceId || !state.panes.some(p => p.id === sourceId && p.type === 'folder') || !state.panes.some(p => p.id === targetId)) return state;
  const id = `p${state.nextPaneId}`;
  return { ...state, nextPaneId:state.nextPaneId + 1, panes:state.panes.map(p => p.id !== targetId ? p : {
    id, type:kind === 'preview' ? 'view' : 'folder', path, rowStart:p.rowStart, colStart:p.colStart, rowSpan:p.rowSpan, colSpan:p.colSpan,
    ...(kind === 'preview' ? {previewSourceId:sourceId, previewLocked:false} : {}),
  }) };
}
export function previewSelection(state: LayoutState, sourceId: string, path: string | null): LayoutState {
  if (!state.panes.some(p => p.id === sourceId && p.type === 'folder')) return state;
  const selectedPath = path ?? '';
  let changed = false;
  const panes = state.panes.map(p => {
    if (p.type !== 'view' || p.previewSourceId !== sourceId || p.previewLocked || p.path === selectedPath) return p;
    changed = true; return { ...p, path: selectedPath };
  });
  return changed ? {...state,panes} : state;
}
export function previewLock(state: LayoutState, paneId: string, locked: boolean | null, latest?: string | null): LayoutState {
  return {...state, panes:state.panes.map(p => p.id !== paneId || p.type !== 'view' ? p : {
    ...p, previewSourceId:locked === null ? undefined : p.previewSourceId, previewLocked:locked ?? undefined,
    path:locked === false && latest !== undefined ? latest ?? '' : p.path,
  })};
}
export function cleanPanelLinks(panes: PaneState[]): PaneState[] {
  return panes.map(p => p.previewSourceId && (p.type !== 'view' || !panes.some(source => source.id === p.previewSourceId && source.type === 'folder'))
    ? {...p, previewSourceId:undefined, previewLocked:undefined} : p);
}
