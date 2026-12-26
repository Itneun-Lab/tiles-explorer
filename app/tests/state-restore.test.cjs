const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function modules(storage = new Map(), globals = {}) {
  const cache = new Map();
  function load(file) {
    file = path.resolve(__dirname, file);
    if (cache.has(file)) return cache.get(file);
    const exports = {};
    cache.set(file, exports);
    const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    vm.runInNewContext(source, {
      exports, setTimeout, clearTimeout,
      localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
      ...globals,
      require: name => load(name === 'cmd-lib/cli'
        ? '../../library/cmd-lib/src/lib/resolveShell.ts'
        : path.resolve(path.dirname(file), `${name}.ts`)),
    });
    return exports;
  }
  return load;
}
const load = modules();
const { restoreLayout, restoreAppState } = load('../src/state/restore.ts');
const { defaultLayout, unmergePane } = load('../src/state/layout.ts');
const { openCmdInPane } = load('../src/state/layout.ts');
const { addTab, restoreRecent, renameTab, rebaseAppPaths } = load('../src/state/app.ts');
const { tabResources } = load('../src/state/tabResources.ts');
const grouping = load('../src/state/tabGrouping.ts');
const plain = value => JSON.parse(JSON.stringify(value));

test('unchanged paths and obsolete pane reports preserve layout identity',()=>{
 const {updatePanePath}=load('../src/state/layout.ts');
 const state=defaultLayout();
 assert.equal(updatePanePath(state,state.panes[0].id,state.panes[0].path),state);
 assert.equal(updatePanePath(state,'removed-pane','D:\\ignored'),state);
});

test('a real path change replaces only its own immutable pane',()=>{
 const {updatePanePath}=load('../src/state/layout.ts');
 const state=defaultLayout();state.panes.forEach(Object.freeze);Object.freeze(state.panes);Object.freeze(state);
 const next=updatePanePath(state,state.panes[0].id,'D:\\changed');
 assert.notEqual(next,state);assert.notEqual(next.panes[0],state.panes[0]);assert.equal(next.panes[1],state.panes[1]);
 assert.equal(next.panes[0].path,'D:\\changed');assert.equal(state.panes[0].path,'');
});

test('creating a group keeps the selected tab in place and root drops do not inherit an adjacent group',()=>{
 const app=load('../src/state/app.ts');let state=app.addTab(app.addTab(app.defaultAppState()));
 state=grouping.createTabGroup(state,'t0','First');
 assert.deepEqual(Array.from(state.tabs,tab=>tab.id),['t0','t1','t2']);
 state=grouping.assignTabGroup(state,'t1','g1');
 state=grouping.moveTabToRoot(state,'t1','t0',true);
 assert.deepEqual(Array.from(state.tabs,tab=>tab.id),['t0','t1','t2']);
 assert.equal(state.tabs[1].groupId,undefined);
 assert.equal(state.tabs[0].groupId,'g1');
});

test('group drops move the complete ordered block without nesting or changing any live layouts',()=>{
 const app=load('../src/state/app.ts');let state=app.addTab(app.addTab(app.addTab(app.defaultAppState())));
 state=grouping.createTabGroup(state,'t0','First');state=grouping.assignTabGroup(state,'t1','g1');
 state=grouping.createTabGroup(state,'t2','Second');state=grouping.assignTabGroup(state,'t3','g2');
 const originals=new Map(state.tabs.map(tab=>[tab.id,tab]));
 state=grouping.moveTabGroup(state,'g2','t0',false);
 assert.deepEqual(Array.from(state.tabs,tab=>tab.id),['t2','t3','t0','t1']);
 assert.equal(state.activeTabId,'t3');for(const tab of state.tabs)assert.equal(tab,originals.get(tab.id));
 assert.equal(grouping.moveTabGroup(state,'g2','t3',true),state);
 state=grouping.moveTabGroup(state,'g2',undefined,true);
 assert.deepEqual(Array.from(state.tabs,tab=>tab.id),['t0','t1','t2','t3']);
 assert.deepEqual(plain(restoreAppState(plain(state))),plain(state));
});

test('tab reordering and grouping preserve active tab, IDs and exact layout objects',()=>{
  const app=load('../src/state/app.ts');let state=app.defaultAppState();state=app.addTab(state);state=app.addTab(state);
  const original=state.tabs.map(tab=>tab.layout),active=state.activeTabId;
  state=grouping.moveTab(state,'t2','t0');assert.deepEqual(Array.from(state.tabs,tab=>tab.id),['t2','t0','t1']);
  state=grouping.createTabGroup(state,'t0','작업');const id=state.groups[0].id;
  state=grouping.assignTabGroup(state,'t1',id);assert.deepEqual(Array.from(state.tabs,tab=>tab.id),['t2','t0','t1']);
  state=grouping.moveTab(state,'t2','t1',true);assert.equal(state.tabs[2].groupId,id);
  assert.equal(state.activeTabId,active);for(const tab of state.tabs)assert.equal(tab.layout,original[Number(tab.id.slice(1))]);
  assert.equal(grouping.moveTab(state,'missing','t0'),state);
  assert.equal(grouping.assignTabGroup(state,'t0','missing'),state);
});
test('collapsed tab groups survive a fresh restore and selection reveals a hidden tab',()=>{
  const app=load('../src/state/app.ts');let state=app.addTab(app.defaultAppState());
  state.tabs[1].layout=defaultLayout();
  state=grouping.createTabGroup(state,'t0','작업');state=grouping.assignTabGroup(state,'t1',state.groups[0].id);
  state=grouping.toggleTabGroup(state,state.groups[0].id);
  const restored=restoreAppState(plain(state));assert.deepEqual(plain(restored),plain(state));
  assert.equal(app.setActiveTab(restored,'t1').groups[0].collapsed,false);
  const closed=app.closeTab(state,'t1');const reopened=app.restoreRecent(closed,closed.recent[0]?.closedAt);
  assert.equal(reopened.tabs.find(tab=>tab.id==='t2').groupId,state.groups[0].id);
  assert.equal(reopened.groups[0].collapsed,false);
});
test('dissolving a group retains live and recent content without reattaching it to a reused group ID',()=>{
 const app=load('../src/state/app.ts');let state=app.addTab(app.defaultAppState());
 state=grouping.createTabGroup(state,'t0','첫 그룹');state=grouping.assignTabGroup(state,'t1','g1');
 state=app.closeTab(state,'t0');assert.equal(state.recent[0].groupId,'g1');
 state=grouping.dissolveTabGroup(state,'g1');assert.equal(state.recent[0].groupId,undefined);
 state=grouping.createTabGroup(state,'t1','새 그룹');state=app.restoreRecent(state,state.recent[0].closedAt);
 assert.equal(state.tabs.find(tab=>tab.id==='t2').groupId,undefined);
 assert.equal(state.tabs.find(tab=>tab.id==='t2').layout.panes[0].type,'folder');
});
test('invalid groups and orphan memberships restore safely and group names are unique',()=>{
 const app=load('../src/state/app.ts');let state=app.addTab(app.defaultAppState());
 state=grouping.createTabGroup(state,'t0','Work');assert.equal(grouping.createTabGroup(state,'t1',' work '),state);
 state=grouping.createTabGroup(state,'t1','Other');assert.equal(grouping.renameTabGroup(state,'g2','WORK'),state);
 const raw=plain(state);raw.groups.push(null,{id:'g1',name:'Duplicate'},{id:'g3',name:'work'});raw.tabs[1].groupId='missing';
 // g2 lost its only member to the orphan repair, so it is pruned as well.
 const restored=restoreAppState(raw);assert.deepEqual(plain(restored.groups.map(group=>group.id)),['g1']);assert.equal(restored.tabs[1].groupId,undefined);
 const dissolved=grouping.dissolveTabGroup(state,'g1');assert.equal(dissolved.tabs.length,2);assert.equal(dissolved.tabs[0].groupId,undefined);
});

test('new groups get the least-used palette color automatically',()=>{
 const app=load('../src/state/app.ts');let state=app.addTab(app.addTab(app.defaultAppState()));
 state=grouping.createTabGroup(state,'t0','A');state=grouping.createTabGroup(state,'t1','B');
 assert.deepEqual(Array.from(state.groups,group=>group.color),['green','blue']);
 state=grouping.setTabGroupColor(state,'g1','blue');
 state=grouping.createTabGroup(state,'t2','C');
 assert.equal(state.groups[2].color,'green');
});

test('group color changes persist through restore and ignore unknown values',()=>{
 const app=load('../src/state/app.ts');let state=app.addTab(app.defaultAppState());
 state=grouping.createTabGroup(state,'t0','A');
 const recolored=grouping.setTabGroupColor(state,'g1','purple');
 assert.equal(recolored.groups[0].color,'purple');assert.equal(recolored.tabs,state.tabs);
 assert.equal(grouping.setTabGroupColor(recolored,'g1','purple'),recolored);
 assert.equal(grouping.setTabGroupColor(recolored,'g1','#ff00ff'),recolored);
 assert.equal(grouping.setTabGroupColor(recolored,'missing','red'),recolored);
 assert.equal(restoreAppState(plain(recolored)).groups[0].color,'purple');
 const raw=plain(recolored);raw.groups[0].color='url(javascript:1)';
 assert.equal('color' in restoreAppState(raw).groups[0],false);
});

test('groups saved before colors existed still restore and render neutrally',()=>{
 const app=load('../src/state/app.ts');let state=app.addTab(app.defaultAppState());
 state=grouping.createTabGroup(state,'t0','Legacy');
 const raw=plain(state);delete raw.groups[0].color;
 const restored=restoreAppState(raw);
 assert.deepEqual(plain(restored.groups),[{id:'g1',name:'Legacy',collapsed:false}]);
 assert.equal(restored.tabs[0].groupId,'g1');
 assert.equal(grouping.createTabGroup(restored,'t1','Next').groups[1].color,'green');
});

test('AI terminals opened from an explorer retain the source folder as their working directory',()=>{
  for(const cli of ['claude','codex','antigravity']){
    const layout=defaultLayout();layout.panes[0].path='D:\\Project\\한글';
    const result=openCmdInPane(layout,'p1',layout.panes[0].path,cli);
    assert.equal(result.panes[1].type,'cmd');assert.equal(result.panes[1].cli,cli);
    assert.equal(result.panes[1].path,layout.panes[0].path);assert.equal(result.panes[0],layout.panes[0]);
  }
});

test('closing during the save debounce flushes the latest tabs and split configuration for a fresh session',()=>{
  const storage=new Map();let timer;
  const app=modules(storage,{setTimeout:fn=>{timer=fn;return 1;},clearTimeout:()=>{timer=null;}})('../src/state/app.ts');
  let state=app.defaultAppState();app.saveAppState(state);
  state=app.addTab(state);state=app.confirmTabSplit(state,state.activeTabId,'2x2');
  state=app.renameTab(state,state.activeTabId,'프로젝트');app.saveAppState(state);
  assert.equal(storage.has('tiles-explorer:app:v1'),false);
  app.flushAppState();assert.equal(timer,null);
  assert.deepEqual(plain(modules(storage)('../src/state/app.ts').loadAppState()),plain(state));
  app.flushAppState();assert.equal(timer,null);
});

test('rename rebases viewer paths across inactive tabs and closed tabs without changing terminal sessions', () => {
  const layout = defaultLayout();
  layout.panes[0] = {...layout.panes[0],type:'view',path:'D:\\Old\\photo.jpg'};
  layout.panes[1] = {...layout.panes[1],type:'cmd',path:'D:\\Old'};
  const state={version:1,tabs:[{id:'t0',name:'Pictures',layout}],activeTabId:'t0',recent:[{name:'Closed',layout,closedAt:1}],nextTabId:1};
  const next=rebaseAppPaths(state,{oldPath:'D:\\Old',newPath:'D:\\New'});
  assert.equal(next.tabs[0].layout.panes[0].path,'D:\\New\\photo.jpg');
  assert.equal(next.recent[0].layout.panes[0].path,'D:\\New\\photo.jpg');
  assert.equal(next.tabs[0].layout.panes[1],layout.panes[1]);
  assert.equal(next.tabs[0].name,'Pictures');
  assert.equal(rebaseAppPaths(next,{oldPath:'D:\\Unrelated',newPath:'D:\\Elsewhere'}),next);
});

test('new tabs skip occupied names and duplicate renames preserve the existing state', () => {
  const layout = defaultLayout();
  const state = {version:1,tabs:[{id:'t0',name:'탭 2',renamed:true,layout}],activeTabId:'t0',recent:[],nextTabId:1};
  const added = addTab(state);
  assert.equal(added.tabs[1].name,'탭 3');
  assert.equal(renameTab(added,'t1','  탭 2  '),added);
  const renamed = renameTab(added,'t1','Work');
  assert.equal(renameTab(renamed,'t0','work'),renamed);
  assert.equal(renameTab(renamed,'t1','  Work  ').tabs[1].name,'Work');
  assert.equal(renameTab(renamed,'t1','다른 작업').tabs[1].name,'다른 작업');
});

test('restoring a closed tab avoids existing display names without dropping its contents', () => {
  const layout = defaultLayout();layout.panes[0].type='folder';layout.panes[0].path='D:\\Work';
  const state = {version:1,tabs:[{id:'t0',name:'탭 1',renamed:false,layout},{id:'t1',name:'Work (2)',renamed:true,layout}],activeTabId:'t0',recent:[{name:'Work',layout,closedAt:1}],nextTabId:2};
  assert.equal(renameTab(state,'t1',' work '),state);
  const restored=restoreRecent(state,1);
  assert.equal(restored.tabs[2].name,'Work (3)');
  assert.equal(restored.tabs[2].layout,layout);
  assert.equal(restored.recent.length,0);
});

test('restoring tab names keeps automatic placeholders automatic and explicit names fixed', () => {
  const restore = (name, renamed) => restoreAppState({ version: 1, tabs: [{id:'t0',name,renamed,layout:defaultLayout()}], activeTabId:'t0',recent:[],nextTabId:1 }).tabs[0];
  assert.equal(restore('탭 1', undefined).renamed, false);
  assert.equal(restore('내 작업', undefined).renamed, true);
  assert.equal(restore('탭 1', true).renamed, true);
  assert.equal(restore('탭 1', false).renamed, false);
});

test('retired tool panels become empty cells while saved documents and layouts survive', () => {
  const layout = defaultLayout();
  layout.panes[0].type = 'calendar'; layout.panes[1].type = 'note';
  layout.panes[1].path = 'retired tool path';
  const raw = { version: 1, activeTabId: 't0', nextTabId: 1,
    recent: [{ name: 'old tools', closedAt: 1, layout }],
    tabs: [{ id: 't0', name: 'tools', layout }] };
  const snapshots = new Map([
    ['tiles-explorer:app:v1', JSON.stringify(raw)],
    ['cl-events', '[{"title":"saved event"}]'],
    ['nt-notes-v1', '[{"title":"saved note"}]'],
    ['nt-master-v1', '{"key":"preserve"}'],
  ]);
  const stored = new Map(snapshots);
  const state = modules(stored)('../src/state/app.ts').loadAppState();
  assert.deepEqual(plain(state.tabs[0].layout.panes.map(p => p.type)), ['empty', 'empty']);
  assert.deepEqual(plain(state.tabs[0].layout.panes.map(p => p.path)), ['', '']);
  assert.deepEqual(plain(state.tabs[0].layout.panes.map(p => [p.id, p.rowStart, p.colStart, p.rowSpan, p.colSpan])),
    plain(layout.panes.map(p => [p.id, p.rowStart, p.colStart, p.rowSpan, p.colSpan])));
  const reopened = restoreRecent(state, 1);
  assert.deepEqual(plain(reopened.tabs.at(-1).layout.panes.map(p => p.type)), ['empty', 'empty']);
  for (const key of ['cl-events', 'nt-notes-v1', 'nt-master-v1']) assert.equal(stored.get(key), snapshots.get(key));
  assert.equal(stored.get('tiles-explorer:app:v1:recovery'), snapshots.get('tiles-explorer:app:v1'));
});

test('retired help panes restore as empty cells in active and recently closed tabs', () => {
  const layout = defaultLayout();
  layout.panes[0].type = 'help'; layout.panes[0].path = 'old-help';
  layout.panes[1].type = 'view'; layout.panes[1].path = 'D:\\문서\\keep.pdf';
  const state = restoreAppState({version:1,activeTabId:'t0',nextTabId:1,
    tabs:[{id:'t0',name:'work',layout}],recent:[{name:'old help',closedAt:1,layout}]});
  for (const restored of [state.tabs[0].layout, state.recent[0].layout]) {
    assert.equal(restored.panes[0].type, 'empty');
    assert.equal(restored.panes[0].path, '');
    assert.equal(restored.panes[0].id, layout.panes[0].id);
    assert.equal(restored.panes[1].type, 'view');
    assert.equal(restored.panes[1].path, 'D:\\문서\\keep.pdf');
    assert.deepEqual(plain(restored.panes.map(p=>[p.rowStart,p.colStart,p.rowSpan,p.colSpan])),
      plain(layout.panes.map(p=>[p.rowStart,p.colStart,p.rowSpan,p.colSpan])));
  }
});

function assertGrid(layout) {
  const dimensions = { '1x2': [1, 2], '2x2': [2, 2], '2x4': [2, 4], '3x3': [3, 3] }[layout.split];
  const cells = new Set(), ids = new Set();
  for (const p of layout.panes) {
    assert.ok(!ids.has(p.id)); ids.add(p.id);
    for (let r = p.rowStart; r < p.rowStart + p.rowSpan; r++) for (let c = p.colStart; c < p.colStart + p.colSpan; c++) {
      assert.ok(r >= 0 && r < dimensions[0] && c >= 0 && c < dimensions[1]);
      const cell = `${r}:${c}`;
      assert.ok(!cells.has(cell)); cells.add(cell);
    }
  }
  assert.equal(cells.size, dimensions[0] * dimensions[1]);
}

test('valid merged layout survives restoration and allocates safe new pane IDs', () => {
  const layout = { version: 3, split: '2x2', nextPaneId: 0, panes: [
    { id: 'p90', type: 'view', path: 'C:\\report.pdf', rowStart: 0, colStart: 0, rowSpan: 2, colSpan: 2 },
  ] };
  const restored = restoreLayout(layout);
  assert.equal(restored.panes[0].path, layout.panes[0].path);
  assert.equal(restored.nextPaneId, 91);
  assertGrid(restored);
  assertGrid(unmergePane(restored, 'p90'));
});

test('corrupt geometry, overlaps, null panes and duplicate IDs cannot break the grid', () => {
  const p = { id: 'p0', type: 'folder', path: 'C:\\keep', rowStart: 0, colStart: 0, rowSpan: 1, colSpan: 1 };
  const restored = restoreLayout({ version: 3, split: '2x2', nextPaneId: Infinity, panes: [
    p, null, { ...p, path: 'overlap' }, { ...p, colStart: 1, type: 'cmd', cli: 'invalid' },
    { ...p, rowStart: -1 }, { ...p, rowSpan: 999 }, { ...p, rowStart: 1, type: 'unexpected' },
  ] });
  assertGrid(restored);
  assert.equal(restored.panes[0].path, 'C:\\keep');
  assert.equal(restored.panes[1].type, 'cmd');
  assert.equal(restored.panes[1].cli, undefined);
  assert.equal(restored.panes[2].type, 'empty');
});

test('legacy layouts migrate and unknown versions or prototype split names are rejected', () => {
  for (const version of [1, 2]) {
    const restored = restoreLayout({ version, split: '1x2', panes: [{ id: 'p42', path: 'C:\\old' }, null] });
    assertGrid(restored);
    assert.equal(restored.panes[0].type, 'folder');
    assert.equal(restored.panes[0].path, 'C:\\old');
    assert.ok(restored.nextPaneId > 42);
  }
  for (const split of ['__proto__', 'constructor', 'bad']) assert.equal(restoreLayout({ version: 3, split, panes: [] }), null);
  assert.equal(restoreLayout({ version: 99, split: '1x2', panes: [] }), null);
});

test('valid tabs survive invalid siblings; counters, active tab and recent history are repaired', () => {
  const layout = defaultLayout();
  const restored = restoreAppState({ version: 1, nextTabId: -1, activeTabId: 'missing', tabs: [
    null, { id: 't9', name: 'keep', layout }, { id: 't9', name: 'duplicate', layout }, { id: 't2', layout: null },
  ], recent: [null, { name: 'bad', layout, closedAt: 'yesterday' }, { name: 'keep', layout, closedAt: 100 }, { name: 'duplicate', layout, closedAt: 100 }] });
  assert.equal(restored.tabs.length, 2);
  assert.equal(restored.activeTabId, 't9');
  assert.notEqual(restored.tabs[0].id, restored.tabs[1].id);
  assert.equal(restored.recent.length, 1);
  const added = addTab(restored);
  assert.equal(new Set(added.tabs.map(t => t.id)).size, 3);
  assert.deepEqual(plain(restoreAppState(restored)), plain(restored));
});

test('load functions preserve corrupt originals and fall back through legacy storage', () => {
  const storage = new Map([
    ['tiles-explorer:app:v1', '{broken'],
    ['tiles-explorer:layout:v1', JSON.stringify({ version: 1, split: '1x2', panes: [{ id: 'p0', path: 'C:\\legacy' }, { id: 'p1' }] })],
  ]);
  const loaded = modules(storage)('../src/state/app.ts').loadAppState();
  assert.equal(loaded.tabs[0].layout.panes[0].path, 'C:\\legacy');
  assert.equal(storage.get('tiles-explorer:app:v1:recovery'), '{broken');
  assert.ok(storage.has('tiles-explorer:layout:v1:recovery'));
});

test('theme migration rejects inherited object properties', () => {
  const storage = new Map();
  const { loadTheme } = modules(storage)('../src/state/theme.ts');
  for (const raw of ['__proto__', 'constructor', 'toString', 'unknown']) {
    storage.set('tiles-explorer:theme', raw);
    assert.equal(loadTheme(), 'ink');
  }
  storage.set('tiles-explorer:theme', 'snow');
  assert.equal(loadTheme(), 'githublight');
});

test('UI scale restoration rejects malformed numbers and out-of-range values', () => {
  const storage = new Map();
  const { loadUiScale } = modules(storage)('../src/state/uiprefs.ts');
  for (const raw of ['1.25garbage', 'Infinity', 'NaN', '0', '5', '']) {
    storage.set('tiles-explorer:uiScale', raw);
    assert.equal(loadUiScale(), 1);
  }
  storage.set('tiles-explorer:uiScale', '0.85');
  assert.equal(loadUiScale(), 0.85);
});

test('viewer retention stays bounded when every visited tab contains a terminal', () => {
  const tabs = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: '', layout: {
    ...defaultLayout(), panes: defaultLayout().panes.map((p, j) => ({ ...p, type: j ? 'view' : 'cmd' })),
  } }));
  let visits = [], policy;
  for (const tab of tabs) { policy = tabResources(visits, tabs, tab.id); visits = policy.visits; }
  assert.equal(policy.mounted.size, 20);
  assert.equal(policy.retainedViewers.size, 12);
  assert.ok(policy.mounted.has('t0'));
  assert.ok(!policy.retainedViewers.has('t0'));
  policy = tabResources(visits, tabs, 't0');
  assert.ok(policy.retainedViewers.has('t0'));
  assert.ok(!policy.retainedViewers.has('t8'));
});

test('unvisited terminals never start and closed or reconfigured terminal tabs can be evicted', () => {
  const tabs = Array.from({ length: 4 }, (_, i) => ({ id: `t${i}`, layout: { ...defaultLayout(), panes: [{ type: 'cmd' }] } }));
  let policy = tabResources([], tabs, 't0', 1);
  assert.deepEqual([...policy.mounted], ['t0']);
  policy = tabResources(policy.visits, tabs, 't1', 1);
  assert.equal(policy.mounted.size, 2);
  tabs[0].layout.panes = [{ type: 'view' }];
  policy = tabResources(policy.visits, tabs, 't1', 1);
  assert.deepEqual([...policy.mounted], ['t1']);
  policy = tabResources(policy.visits, tabs.slice(2), 't2', 1);
  assert.deepEqual([...policy.mounted], ['t2']);
});

test('groups left without members are pruned everywhere instead of lingering invisibly',()=>{
 const app=load('../src/state/app.ts');
 const three=()=>app.addTab(app.addTab(app.defaultAppState()));
 // closeTab: the group's last tab closes; the name is free again and recent forgets the id.
 let state=grouping.createTabGroup(three(),'t0','작업');
 state=app.closeTab(state,'t0');
 assert.deepEqual(plain(state.groups),[]);assert.equal(state.recent[0].groupId,undefined);
 assert.notEqual(grouping.createTabGroup(state,'t1','작업'),state);
 // moveTabToRoot / moveTab / assignTabGroup / createTabGroup move the last member out.
 state=grouping.createTabGroup(three(),'t0','A');
 assert.deepEqual(plain(grouping.moveTabToRoot(state,'t0','t2',true).groups),[]);
 assert.deepEqual(plain(grouping.moveTab(state,'t0','t2',true).groups),[]);
 state=grouping.createTabGroup(state,'t1','B');
 assert.deepEqual(plain(grouping.assignTabGroup(state,'t0','g2').groups.map(group=>group.name)),['B']);
 assert.deepEqual(plain(grouping.createTabGroup(state,'t0','C').groups.map(group=>group.name)),['B','C']);
 // Unchanged state keeps its identity (TabBar memo relies on it).
 assert.equal(grouping.pruneEmptyGroups(state),state);
 // Persisted state with an empty group restores without it.
 const raw=plain(state);raw.groups.push({id:'g9',name:'빈 그룹',collapsed:false});
 assert.deepEqual(plain(restoreAppState(raw).groups.map(group=>group.id)),['g1','g2']);
});

test('closing a tab never leaves the new active tab hidden inside a collapsed group',()=>{
 const app=load('../src/state/app.ts');
 let state=app.addTab(app.addTab(app.defaultAppState()));
 state=grouping.createTabGroup(state,'t1','접힌 그룹');state=grouping.assignTabGroup(state,'t2','g1');
 state=app.setActiveTab(state,'t0');state=grouping.toggleTabGroup(state,'g1');
 assert.equal(state.groups[0].collapsed,true);
 const closed=app.closeTab(state,'t0');
 assert.equal(closed.activeTabId,'t1');assert.equal(closed.groups[0].collapsed,false);
 // Closing an inactive tab leaves a collapsed group alone.
 state=app.addTab(state);state=app.setActiveTab(state,'t0');
 const other=app.closeTab(state,'t3');assert.equal(other.groups[0].collapsed,true);
});

test('choosing the current split again is a no-op that keeps every pane',()=>{
 const {switchSplit}=load('../src/state/layout.ts');
 const layout=openCmdInPane(defaultLayout(),defaultLayout().panes[1].id,'C:\\work','claude');
 assert.equal(switchSplit(layout,layout.split),layout);
 assert.notEqual(switchSplit(layout,'2x2'),layout);
});

test('startup does not overwrite the recovery snapshot when only key order differs',()=>{
 const app=load('../src/state/app.ts');let state=grouping.createTabGroup(app.addTab(app.defaultAppState()),'t0','작업');
 const reorder=value=>Array.isArray(value)?value.map(reorder):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).reverse().map(([k,v])=>[k,reorder(v)])):value;
 const storage=new Map([['tiles-explorer:app:v1',JSON.stringify(reorder(plain(state)))],['tiles-explorer:app:v1:recovery','earlier real repair']]);
 const loaded=modules(storage)('../src/state/app.ts').loadAppState();
 assert.deepEqual(plain(loaded.tabs.map(tab=>tab.id)),['t0','t1']);
 assert.equal(storage.get('tiles-explorer:app:v1:recovery'),'earlier real repair');
 // A real repair still preserves the original.
 const broken=plain(state);broken.tabs[1].groupId='missing';const raw=JSON.stringify(broken);
 const repaired=new Map([['tiles-explorer:app:v1',raw]]);modules(repaired)('../src/state/app.ts').loadAppState();
 assert.equal(repaired.get('tiles-explorer:app:v1:recovery'),raw);
 const {stableStringify}=load('../src/state/restore.ts');
 assert.equal(stableStringify({b:1,a:{d:[{y:1,x:2}],c:2}}),stableStringify({a:{c:2,d:[{x:2,y:1}]},b:1}));
 assert.notEqual(stableStringify([1,2]),stableStringify([2,1]));
});

test('menu/keyboard tab moves step within a group or over a whole root item',()=>{
 const app=load('../src/state/app.ts');
 let state=app.addTab(app.addTab(app.addTab(app.defaultAppState())));
 state=grouping.createTabGroup(state,'t1','G');state=grouping.assignTabGroup(state,'t2','g1');
 const order=state=>state.tabs.map(tab=>tab.id+(tab.groupId?'@'+tab.groupId:'')).join(',');
 assert.equal(order(state),'t0,t1@g1,t2@g1,t3');
 assert.equal(order(grouping.shiftTab(state,'t1',1)),'t0,t2@g1,t1@g1,t3');
 assert.equal(grouping.shiftTab(state,'t2',1),state,'grouped tabs stay inside their group');
 assert.equal(order(grouping.shiftTab(state,'t0',1)),'t1@g1,t2@g1,t0,t3','a root tab steps over the whole group');
 assert.equal(order(grouping.shiftTab(state,'t3',-1)),'t0,t3,t1@g1,t2@g1');
 assert.equal(grouping.shiftTab(state,'t0',-1),state);assert.equal(grouping.shiftTab(state,'t3',1),state);
 // Ungrouping from the menu keeps the tab right after its former group.
 assert.equal(order(grouping.moveTabToRoot(state,'t1','t1',true)),'t0,t2@g1,t1,t3');
});

test('Korean particles follow the final consonant, including Latin labels and parentheticals',()=>{
 const {withParticle}=load('../src/state/koreanParticle.ts');
 assert.equal(withParticle('PowerShell','을/를'),'PowerShell을');
 assert.equal(withParticle('Claude','을/를'),'Claude를');
 assert.equal(withParticle('폴더','을/를'),'폴더를');
 assert.equal(withParticle('Cmd 터미널','을/를'),'Cmd 터미널을');
 assert.equal(withParticle('폴더 패널(C:\\작업)','이/가'),'폴더 패널(C:\\작업)이');
 assert.equal(withParticle('뷰어(빈 경로)','이/가'),'뷰어(빈 경로)가');
 assert.equal(withParticle('선택 파일 미리보기','을/를'),'선택 파일 미리보기를');
 assert.equal(withParticle('★','을/를'),'★을(를)');
});

test('window close asks only when mounted tabs have running terminals',()=>{
 const {windowCloseMessage,runningTerminalCount}=load('../src/state/closeGuard.ts');
 const tab=(id,...types)=>({id,layout:{panes:types.map(type=>({type}))}});
 const tabs=[tab('t0','cmd','folder'),tab('t1','cmd','cmd'),tab('t2','view')];
 assert.equal(runningTerminalCount(tabs,new Set(['t0','t1','t2'])),3);
 assert.equal(windowCloseMessage(tabs,new Set(['t2'])),null);
 assert.match(windowCloseMessage(tabs,new Set(['t0'])),/터미널 1개/);
});

test('window close: hidden into the tray when the tray says so, else the terminal confirmation, failures close',async()=>{
 const errors=[];
 const {decideWindowClose,pauseVideos}=modules(new Map(),{console:{error:(...args)=>errors.push(args[0])}})('../src/state/closeGuard.ts');
 const run=async(over={})=>{
  const calls=[];
  const outcome=await decideWindowClose({
   hideToTray:async()=>{calls.push('hide');return false;},afterHide:()=>calls.push('afterHide'),
   message:()=>{calls.push('message');return '실행 중인 터미널 1개';},ask:async()=>{calls.push('ask');return true;},...over(calls)});
  return {outcome,calls};
 };
 const as=over=>calls=>Object.fromEntries(Object.entries(over).map(([key,fn])=>[key,(...args)=>{calls.push(key);return fn(...args);}]));
 // Hidden: no confirmation (the terminals keep running), the state is saved and videos stop.
 let r=await run(as({hideToTray:async()=>true}));
 assert.equal(r.outcome,'hidden');assert.deepEqual(r.calls,['hideToTray','afterHide']);
 // Not hidden (setting off, the tray's 종료, no tray icon): the confirmation decides.
 r=await run(as({}));assert.equal(r.outcome,'closing');assert.deepEqual(r.calls,['hide','message','ask']);
 r=await run(as({ask:async()=>false}));assert.equal(r.outcome,'kept');
 r=await run(as({message:()=>null}));assert.equal(r.outcome,'closing');assert.ok(!r.calls.includes('ask'),'nothing to lose: no question');
 // A failing step never traps the window.
 r=await run(as({hideToTray:async()=>{throw Error('no command');}}));assert.equal(r.outcome,'closing');assert.ok(r.calls.includes('ask'));
 r=await run(as({hideToTray:async()=>true,afterHide:()=>{throw Error('storage full');}}));assert.equal(r.outcome,'hidden');
 r=await run(as({ask:async()=>{throw Error('dialog gone');}}));assert.equal(r.outcome,'closing');
 assert.equal(errors.length,3);
 // Only playing videos are paused; audio players are not touched.
 const video=(paused)=>({paused,pause(){this.paused=true;this.pausedNow=true;}});
 const playing=video(false),stopped=video(true);
 pauseVideos({querySelectorAll:selector=>{assert.equal(selector,'video');return [playing,stopped];}});
 assert.ok(playing.pausedNow&&!stopped.pausedNow);
});

test('tray on close is on by default and remembered; the settings search finds it',()=>{
 const storage=new Map();
 const prefs=modules(storage)('../src/state/uiprefs.ts');
 assert.equal(prefs.loadTrayOnClose(),true);
 prefs.saveTrayOnClose(false);assert.equal(prefs.loadTrayOnClose(),false);
 prefs.saveTrayOnClose(true);assert.equal(prefs.loadTrayOnClose(),true);
 const {searchSettings}=load('../src/state/settingsCatalog.ts');
 for(const query of ['트레이','닫기','tray'])assert.ok(searchSettings(query).some(item=>item.id==='tray'),query);
 const dialog=fs.readFileSync(path.resolve(__dirname,'../src/components/SettingsDialog.tsx'),'utf8');
 assert.match(dialog,/id="setting-tray"/);
});

test('새 그룹 adds a fresh tab inside a new uniquely named group and activates it', () => {
  let state = { version: 1, tabs: [{ id: 't0', name: '탭 1', renamed: false, splitChosen: false, layout: { version: 3, split: '1x2', panes: [], nextPaneId: 0 } }], activeTabId: 't0', recent: [], nextTabId: 1 };
  state = grouping.addTabGroup(state);
  assert.equal(state.tabs.length, 2); assert.equal(state.groups.length, 1); assert.equal(state.groups[0].name, '새 그룹');
  assert.equal(state.tabs.find(tab => tab.id === state.activeTabId).groupId, state.groups[0].id);
  state = grouping.addTabGroup(state);
  assert.deepEqual(plain(state.groups.map(group => group.name)), ['새 그룹', '새 그룹 2']);
  assert.equal(state.tabs.find(tab => tab.id === state.activeTabId).groupId, state.groups[1].id);
});

test('새 탭 on a group adds the tab at the end of that group, activates it and opens a collapsed group', () => {
  const layout = { version: 3, split: '1x2', panes: [], nextPaneId: 0 };
  const tab = (id, groupId) => ({ id, name: id, renamed: true, splitChosen: false, layout, ...(groupId ? { groupId } : {}) });
  const state = { version: 1, tabs: [tab('t0', 'g1'), tab('t1', 'g1'), tab('t2'), tab('t3', 'g2')], activeTabId: 't2', recent: [], nextTabId: 4,
    groups: [{ id: 'g1', name: '작업', collapsed: true }, { id: 'g2', name: '기타', collapsed: true }] };
  const next = grouping.addTabToGroup(state, 'g1');
  assert.deepEqual(plain(next.tabs.map(item => [item.id, item.groupId ?? null])), [['t0', 'g1'], ['t1', 'g1'], ['t4', 'g1'], ['t2', null], ['t3', 'g2']]);
  assert.equal(next.activeTabId, 't4');
  assert.deepEqual(plain(next.groups.map(group => group.collapsed)), [false, true]);
  assert.equal(grouping.addTabToGroup(state, 'missing'), state);
});
