const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const filename = path.resolve(__dirname, '../../library/file-explorer-lib/src/components/FileList.tsx');
const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const effects = [];
function visit(node) {
  if (ts.isCallExpression(node) && ['useEffect', 'useLayoutEffect'].includes(node.expression.getText(source))) {
    effects.push({ hook: node.expression.getText(source), body: node.arguments[0].getText(source) });
  }
  ts.forEachChild(node, visit);
}
visit(source);
const restore = effects.find(effect => effect.body.includes('directorySnapshotsRef.current.get(path)'));
const select = effects.find(effect => effect.body.includes('appliedSelectRef.current === selectPath'));
function run(effect, globals) {
  assert.equal(effect.hook, 'useLayoutEffect', 'history restoration must run before paint');
  const code = ts.transpileModule(`(${effect.body})();`, {compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(code, globals);
}
const entries = Array.from({length:30}, (_, index) => ({path:`D:\\parent\\folder${index + 1}`, name:`folder${index + 1}`}));

test('returning to a visited directory restores its rows before paint rather than clearing them', () => {
  let actualEntries, actualPath;
  const refs = () => ({current:'old'});
  run(restore, {
    path:'D:\\parent', directorySnapshotsRef:{current:new Map([['D:\\parent', entries]])},
    setEntries:value => {actualEntries = value;}, setLoadedPath:value => {actualPath = value;},
    setSelected(){}, setLastSelected(){}, setSelCursor(){}, setRenamingPath(){},
    appliedSelectRef:refs(), rangeBaseRef:refs(), credentialPathRef:refs(), setCredentialServer(){},
  });
  assert.equal(actualEntries, entries);
  assert.equal(actualPath, 'D:\\parent');
});

test('an unvisited path never renders cached rows from a different directory', () => {
  let rows, loaded;
  run(restore, {
    path:'D:\\new', directorySnapshotsRef:{current:new Map([['D:\\parent', entries]])},
    setEntries:value => {rows=value;}, setLoadedPath:value => {loaded=value;},
    setSelected(){}, setLastSelected(){}, setSelCursor(){}, setRenamingPath(){},
    appliedSelectRef:{}, rangeBaseRef:{}, credentialPathRef:{}, setCredentialServer(){},
  });
  assert.equal(rows.length, 0);
  assert.equal(loaded, null);
});

function selection(overrides = {}) {
  const events = [];
  const globals = {
    path:'D:\\parent', loadedPath:'D:\\parent', loading:true,
    selectPath:entries[14].path, sorted:entries, appliedSelectRef:{current:null},
    sameWindowsPath:(a,b)=>a.toLowerCase()===b.toLowerCase(),
    setSelected:value=>events.push(['selected', [...value]]),
    setLastSelected:value=>events.push(['anchor',value]), setSelCursor:value=>events.push(['cursor',value]),
    containerRef:{current:{focus:options=>events.push(['focus',options.preventScroll])}},
    restoreHistoryPosition:index=>events.push(['scroll',index,'auto']),
    onSelectApplied:()=>events.push(['applied']),
    setTimeout:()=>{throw Error('Delayed restoration produces a visible intermediate frame');},
    ...overrides,
  };
  run(select, globals);
  return {events, globals};
}

test('folder 15 is selected and revealed synchronously while cached rows refresh', () => {
  const {events,globals} = selection();
  assert.deepEqual(events.map(event=>event[0]), ['selected','anchor','cursor','focus','scroll','applied']);
  assert.deepEqual(events[0], ['selected',[entries[14].path]]);
  assert.deepEqual(events[3], ['focus',true]);
  assert.deepEqual(events[4], ['scroll',14,'auto']);
  assert.equal(globals.appliedSelectRef.current, entries[14].path);
});

test('late results for another path and already consumed selections do not move the viewport', () => {
  assert.equal(selection({loadedPath:'D:\\other'}).events.length,0);
  assert.equal(selection({appliedSelectRef:{current:entries[14].path}}).events.length,0);
});

test('empty or filtered listings consume an absent selection without a delayed jump', () => {
  assert.deepEqual(selection({sorted:[]}).events,[['scroll',-1,'auto'],['applied']]);
});
