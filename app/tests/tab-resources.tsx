import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Grid from '../src/components/Grid';
import { tabResources } from '../src/state/tabResources';
import type { Tab } from '../src/state/app';

const fixture = window as typeof window & {
  resourceEvents: string[];
  activateTab: (id: string) => void;
  closeFixtureTab: (id: string) => void;
  resourceRegression: Promise<unknown>;
};
fixture.resourceEvents = [];
const initialTabs: Tab[] = Array.from({ length: 20 }, (_, i) => ({
  id: `t${i}`, name: `Tab ${i}`, layout: { version: 3, split: '1x2', nextPaneId: 2, panes: [
    { id: 'p0', type: 'cmd', path: `t${i}`, rowStart: 0, colStart: 0, rowSpan: 1, colSpan: 1 },
    { id: 'p1', type: 'view', path: `t${i}`, rowStart: 0, colStart: 1, rowSpan: 1, colSpan: 1 },
  ] },
}));
const noop = () => {};
function Host() {
  const [tabs, setTabs] = useState(initialTabs);
  const [active, setActive] = useState('t0');
  const visits = useRef<string[]>([]);
  const resources = tabResources(visits.current, tabs, active, 3);
  useEffect(() => { visits.current = resources.visits; });
  fixture.activateTab = setActive;
  fixture.closeFixtureTab = id => setTabs(current => current.filter(t => t.id !== id));
  return tabs.filter(t => resources.mounted.has(t.id)).map(tab => (
    <div key={tab.id} style={{ display: tab.id === active ? 'block' : 'none' }}>
      <Grid layout={tab.layout} retainViewers={resources.retainedViewers.has(tab.id)} theme="light"
        onPathChange={noop} onPickType={noop} onReconfigure={noop} onOpenCmd={noop} onMerge={noop}
        onUnmerge={noop} onThemeChange={noop} onSetPath={noop} />
    </div>
  ));
}
createRoot(document.getElementById('root')!).render(<Host />);
fixture.resourceRegression = (async () => {
  const wait = () => new Promise(resolve => setTimeout(resolve, 30));
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 100; i++) { if (condition()) return; await wait(); }
    throw Error('Timed out waiting for resource lifecycle');
  };
  const count = (kind: string) => document.querySelectorAll(`[data-resource-kind="${kind}"]`).length;
  await until(() => count('terminal') === 1);
  for (let i = 1; i < 20; i++) {
    fixture.activateTab(`t${i}`);
    await until(() => count('terminal') === i + 1 && count('viewer') === Math.min(3, i + 1));
  }
  if (fixture.resourceEvents.some(e => e.startsWith('unmount:terminal:'))) throw Error('Background terminal was disposed');
  if (document.querySelector('[data-resource-kind="viewer"][data-resource-id="t0"]')) throw Error('Old viewer survived eviction');
  fixture.activateTab('t0');
  await until(() => !!document.querySelector('[data-resource-kind="viewer"][data-resource-id="t0"]'));
  if (count('viewer') !== 3) throw Error('Viewer limit exceeded on reactivation');
  if (fixture.resourceEvents.filter(e => e === 'mount:terminal:t0').length !== 1) throw Error('Terminal restarted on reactivation');
  fixture.closeFixtureTab('t1');
  await until(() => count('terminal') === 19);
  if (!fixture.resourceEvents.includes('unmount:terminal:t1')) throw Error('Closed terminal was not disposed');
  return { passed: true, terminalMounts: 20, retainedViewers: count('viewer'), closedTerminals: 1 };
})();
