const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Execute the production operation handler with native IPC/UI boundaries stubbed.
// Extract via the parser so changes to the real catch/finally flow are exercised.
const filename = path.resolve(__dirname, '../../library/file-explorer-lib/src/components/FileExplorer.tsx');
const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
// handlePaste picks its clipboard with the real rule from pasteSource.ts.
const pasteSource = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/pasteSource.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports: pasteSource });
const { choosePasteSource } = pasteSource;
let handler;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'runPasteOp') handler = node.getText(source);
  ts.forEachChild(node, visit);
}
visit(source);
assert.ok(handler, 'production paste handler must exist');
const compiled = ts.transpileModule(handler + '\nexports.runPasteOp = runPasteOp;', {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;

for (const error of ['Cancelled', 'Transfer error: Cancelled; 복구 실패; 백업: C:\\dest\\.tiles-transfer-1\\backup', 'disk full']) {
  test(`paste error preserves recovery visibility and refreshes completed items: ${error}`, async () => {
    const store = {};
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/fileOperations.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, {exports:store});
    const alerts = [];
    let refreshes = 0, unlistens = 0;
    const exports = {};
    vm.runInNewContext(compiled, {
      exports, alert: message => alerts.push(message),
      beginFileOperation:store.beginFileOperation, updateFileOperation:store.updateFileOperation, finishFileOperation:store.finishFileOperation,
      queueFileOperation:store.queueFileOperation,transferScopeRef:{current:'test'},mountedRef:{current:true},externalOperationUI:true,
      findPasteConflicts: async () => [],
      progressShownAtRef: { current: 0 }, progressUnlistenRef: { current: null },
      MIN_PROGRESS_MS: 0, setProgress() {}, refreshKeyRef: { current: 0 },
      setRefreshKey: update => { refreshes = update(refreshes); },
      listen: async () => () => { unlistens++; },
      copyItems: async () => { throw error; },
      moveItems: async () => { throw error; },
    });
    const result = await exports.runPasteOp(['C:\\source'], 'move', 'C:\\dest');
    assert.equal(result, false);
    assert.equal(refreshes, 1);
    assert.equal(unlistens, 1);
    assert.equal(alerts.length, error === 'Cancelled' ? 0 : 1);
    if (alerts.length) assert.ok(alerts[0].includes(error));
    assert.equal(store.getFileOperations()[0].status, error === 'Cancelled' ? 'cancelled' : 'failed');
    if (error !== 'Cancelled') assert.equal(store.getFileOperations()[0].error, error);
  });
}

test('closing a source pane during conflict lookup prevents a new operation or orphaned prompt', async () => {
  const exports = {}, mountedRef = {current:true};let resolveConflicts;
  const conflicts = new Promise(resolve=>{resolveConflicts=resolve;});
  const store = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/fileOperations.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, {exports:store});
  vm.runInNewContext(compiled, {
    exports,mountedRef,transferScopeRef:{current:'closed-pane'},queueFileOperation:store.queueFileOperation,
    findPasteConflicts:()=>conflicts,
    askConflict:()=>{throw Error('Prompt opened after unmount');},
    beginFileOperation:()=>{throw Error('Operation started after unmount');},
  });
  const result=exports.runPasteOp(['C:\\source'],'copy','C:\\dest');
  await Promise.resolve();mountedRef.current=false;resolveConflicts(['C:\\dest\\source']);
  assert.equal(await result,false);
});

test('a successful paste into the folder the pane shows asks to select the pasted items by their final names', async () => {
  const pathModule = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../../library/file-domain/path.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, {exports:pathModule});
  const run = async (shownFolder, op) => {
    const store = {}, exports = {}, selects = [], events = [];
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/fileOperations.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, {exports:store});
    let refreshes = 4;
    vm.runInNewContext(compiled, {
      exports, alert() {}, sameWindowsPath: pathModule.sameWindowsPath,
      beginFileOperation:store.beginFileOperation, updateFileOperation:store.updateFileOperation, finishFileOperation:store.finishFileOperation,
      queueFileOperation:store.queueFileOperation, transferScopeRef:{current:'paste-select'}, mountedRef:{current:true}, externalOperationUI:true,
      findPasteConflicts: async () => [], progressShownAtRef:{current:0}, MIN_PROGRESS_MS:0,
      setProgress: value => { if (value === null) events.push('progress closed'); },
      setRefreshKey: update => { refreshes = update(refreshes); }, refreshKeyRef:{get current() { return 4; }},
      currentPathRef:{current:shownFolder}, setPasteSelect: value => { events.push('select'); selects.push(value); },
      listen: async () => () => {},
      // Rust returns final destination paths, including the auto-renamed duplicate.
      copyItems: async () => [String.raw`C:\dest\a (2).txt`, String.raw`C:\dest\b.txt`],
      moveItems: async () => [String.raw`C:\dest\a.txt`],
    });
    assert.equal(await exports.runPasteOp([String.raw`C:\src\a.txt`, String.raw`C:\src\b.txt`], op, String.raw`C:\dest`), true);
    assert.equal(refreshes, 5);
    // Selecting focuses the list, so it waits until the progress window has closed: until then the
    // window keeps the keyboard (Esc cancels, other keys don't reach the list behind it).
    if (selects.length) assert.deepEqual(events, ['progress closed', 'select']);
    return JSON.parse(JSON.stringify(selects));
  };
  assert.deepEqual(await run(String.raw`c:\DEST\ `.trim(), 'copy'), [{folder:String.raw`C:\dest`, paths:[String.raw`C:\dest\a (2).txt`, String.raw`C:\dest\b.txt`], afterRefresh:5}]);
  assert.deepEqual(await run(String.raw`C:\dest`, 'move'), [{folder:String.raw`C:\dest`, paths:[String.raw`C:\dest\a.txt`], afterRefresh:5}]);
  // The pane went elsewhere while the transfer ran (or it was a drop into a subfolder): select nothing.
  assert.deepEqual(await run(String.raw`C:\other`, 'copy'), []);
});

test('a second Ctrl+V while the same cut is still being pasted does nothing; copies and a failed cut can be pasted again', async () => {
  let paste;
  (function find(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'handlePaste') paste = node.getText(source);
    ts.forEachChild(node, find);
  })(source);
  assert.ok(paste, 'production paste command must exist');
  const code = ts.transpileModule(paste + '\nexports.handlePaste = handlePaste;', {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  // Both panes share the in-flight list, as the module-level set in the explorer does.
  const inFlight = new Set();
  let shared = null, os = { paths: [], cut: false };
  const runs = [], finishes = [];
  const pane = folder => {
    const exports = {};
    vm.runInNewContext(code, {
      exports, choosePasteSource, cutPastesInFlight: inFlight, currentPath: folder,
      getClipboard: () => shared, setSharedClipboard: value => { shared = value; },
      getClipboardFiles: async () => os, setClipboardFiles: async (paths, cut) => { os = { paths, cut }; }, setOsClipHasFiles() {},
      runPasteOp: (sources, op, destination) => { runs.push([op, destination]); return new Promise(resolve => finishes.push(resolve)); },
      shellPasteTo: async () => { runs.push(['shell']); }, setRefreshKey() {},
    });
    return exports.handlePaste;
  };
  const dest = pane('C:\dest'), other = pane('C:\other');
  const settle = () => new Promise(resolve => setImmediate(resolve));
  shared = { paths: ['C:\src\a.txt'], mode: 'cut' }; os = { paths: ['C:\src\a.txt'], cut: true };
  const first = dest();
  await settle();
  dest(); other(); await settle(); await settle();
  assert.deepEqual(runs, [['move', 'C:\dest']], 'the same cut, pressed again in this pane or another one');
  finishes[0](true); await first;
  assert.equal(shared, null); assert.equal(JSON.stringify(os), JSON.stringify({ paths: [], cut: false }));
  // A cut that failed keeps the clipboard and can be pasted again.
  shared = { paths: ['C:\src\b.txt'], mode: 'cut' }; os = { paths: ['C:\src\b.txt'], cut: true };
  const failed = dest(); await settle(); finishes[1](false); await failed;
  const retry = dest(); await settle();
  assert.deepEqual(runs.slice(1), [['move', 'C:\dest'], ['move', 'C:\dest']]);
  finishes[2](true); await retry;
  // A copy pasted twice in a row runs twice, like Windows Explorer.
  shared = { paths: ['C:\src\c.txt'], mode: 'copy' }; os = { paths: ['C:\src\c.txt'], cut: false };
  const copies = [dest(), dest()]; await settle(); await settle();
  assert.deepEqual(runs.slice(3), [['copy', 'C:\dest'], ['copy', 'C:\dest']]);
  finishes[3](true); finishes[4](true); await Promise.all(copies);
  // A cut made in Windows Explorer (the app's own clipboard is empty) is guarded the same way.
  shared = null; os = { paths: ['C:\src\d.txt'], cut: true, replaced: true };
  const outside = dest(); await settle(); other(); await settle(); await settle();
  assert.deepEqual(runs.slice(5), [['move', 'C:\dest']]);
  finishes[5](true); await outside;
  assert.equal(JSON.stringify(os), JSON.stringify({ paths: [], cut: false }));
});

test('a Ctrl+V pressed during a cut paste stays ignored when that paste ends while its clipboard is still being read; a newer cut survives the older paste', async () => {
  let paste;
  (function find(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'handlePaste') paste = node.getText(source);
    ts.forEachChild(node, find);
  })(source);
  const code = ts.transpileModule(paste + '\nexports.handlePaste = handlePaste;', {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const inFlight = new Set();
  let shared = null, os = { paths: [], cut: false }, readOs = async () => os;
  const runs = [], finishes = [];
  const exports = {};
  vm.runInNewContext(code, {
    exports, choosePasteSource, cutPastesInFlight: inFlight, currentPath: 'C:\dest',
    getClipboard: () => shared, setSharedClipboard: value => { shared = value; },
    getClipboardFiles: () => readOs(), setClipboardFiles: async (paths, cut) => { os = { paths, cut }; }, setOsClipHasFiles() {},
    runPasteOp: (sources, op) => { runs.push([op, ...sources]); return new Promise(resolve => finishes.push(resolve)); },
    shellPasteTo: async () => { runs.push(['shell']); }, setRefreshKey() {},
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  shared = { paths: ['C:\src\a.txt'], mode: 'cut' }; os = { paths: ['C:\src\a.txt'], cut: true };
  const first = exports.handlePaste();
  await settle();
  // The second press reads the Windows clipboard slowly; the first paste ends meanwhile.
  let answer;
  readOs = () => new Promise(resolve => { answer = resolve; });
  const second = exports.handlePaste();
  await settle();
  readOs = async () => os;
  finishes[0](true); await first;
  answer({ paths: ['C:\src\a.txt'], cut: true }); await settle(); await settle();
  // Not awaited: a second move would wait for its own finish, so a regression fails here instead of hanging.
  assert.deepEqual(runs, [['move', 'C:\src\a.txt']], 'the files already moved are not moved again');
  await second;
  // Another cut made while a paste runs is the user's next paste: the finished one must not clear it.
  shared = { paths: ['C:\src\b.txt'], mode: 'cut' }; os = { paths: ['C:\src\b.txt'], cut: true };
  const older = exports.handlePaste();
  await settle();
  const newer = { paths: ['C:\src\c.txt'], mode: 'cut' };
  shared = newer; os = { paths: ['C:\src\c.txt'], cut: true };
  finishes[1](true); await older;
  assert.equal(shared, newer);
  assert.equal(JSON.stringify(os), JSON.stringify({ paths: ['C:\src\c.txt'], cut: true }));
});

test('a Remote Desktop file copy made after a Tiles copy is pasted by the shell, not the old Tiles copy', async () => {
  let paste;
  (function find(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'handlePaste') paste = node.getText(source);
    ts.forEachChild(node, find);
  })(source);
  const code = ts.transpileModule(paste + '\nexports.handlePaste = handlePaste;', {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  let shared = { paths: ['C:\\src\\old.txt'], mode: 'copy' };
  // The remote copy carries virtual files only (no CF_HDROP), and the clipboard changed after Tiles wrote it.
  let os = { paths: [], cut: false, replaced: true };
  const runs = [];
  const exports = {};
  vm.runInNewContext(code, {
    exports, choosePasteSource, cutPastesInFlight: new Set(), currentPath: 'C:\\dest',
    getClipboard: () => shared, setSharedClipboard: value => { shared = value; },
    getClipboardFiles: async () => os, setClipboardFiles: async (paths, cut) => { os = { paths, cut, replaced: false }; }, setOsClipHasFiles() {},
    runPasteOp: async (sources, op) => { runs.push([op, ...sources]); return true; },
    shellPasteTo: async destination => { runs.push(['shell', destination]); }, setRefreshKey() {},
  });
  await exports.handlePaste();
  assert.deepEqual(runs, [['shell', 'C:\\dest']]);
  assert.equal(shared, null, 'the stale in-app copy is dropped');
  // While the Tiles copy is still what the clipboard holds, it is used.
  shared = { paths: ['C:\\src\\new.txt'], mode: 'copy' }; os = { paths: ['C:\\src\\new.txt'], cut: false, replaced: false };
  await exports.handlePaste();
  assert.deepEqual(runs.slice(1), [['copy', 'C:\\src\\new.txt']]);
});
