const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const lib = path.resolve(__dirname, '../../library/file-explorer-lib/src');
const compile = code => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;

function loadMessageBox(window, invoke) {
  const exports = {};
  vm.runInNewContext(compile(fs.readFileSync(path.join(lib, 'lib/messageBox.ts'), 'utf8')), {
    exports, window, require: name => { if (name === '@tauri-apps/api/core') return { invoke }; throw Error(name); },
  });
  return exports;
}
// The same shape as tauri-plugin-dialog's init script: it starts the box and drops the promise.
const pluginAlert = calls => vm.runInNewContext('(function(i){n("plugin:dialog|message",{message:i.toString()})})', { n: (command, args) => { calls.push(args.message); } });

test('a message waits for the app message box to close; the browser alert and test spies are used as they are', async () => {
  const invoked = [];
  let close;
  const window = { alert: pluginAlert([]) };
  const { showMessage } = loadMessageBox(window, (command, args) => { invoked.push([command, args.message]); return new Promise(resolve => { close = resolve; }); });
  let done = false;
  const shown = showMessage('이름에 쓸 수 없는 문자').then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(invoked)), [['plugin:dialog|message', '이름에 쓸 수 없는 문자']]);
  assert.equal(done, false, 'still open');
  close('Ok'); await shown;
  assert.equal(done, true);
  // A spy (native QA) or the browser's own blocking alert.
  const spied = [];
  const spy = loadMessageBox({ alert: message => spied.push(message) }, () => { throw Error('no IPC for a spy'); });
  await spy.showMessage('spy');
  assert.deepEqual(spied, ['spy']);
  // The command failed (no dialog permission): the plugin's alert is still tried, and nothing throws.
  const fallback = [];
  const failing = loadMessageBox({ alert: pluginAlert(fallback) }, async () => { throw Error('not allowed'); });
  await failing.showMessage('fallback');
  assert.deepEqual(fallback, ['fallback']);
});

// Extracts the rename commit from the list, with its IPC and UI edges stubbed.
function loadCommitRename(env) {
  const file = path.join(lib, 'components/FileList.tsx');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  (function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'commitRename' && node.initializer && ts.isCallExpression(node.initializer)) callback = node.initializer.arguments[0].getText(source);
    ts.forEachChild(node, visit);
  })(source);
  assert.ok(callback, 'production rename commit must exist');
  const exports = {};
  vm.runInNewContext(compile(`exports.commitRename = ${callback};`), { exports, setTimeout, ...env });
  return exports.commitRename;
}

test('an invalid or taken name shows one message: the focus change it causes does not commit the rename again', async () => {
  const shown = [], boxes = [];
  let focused = 0, renames = 0;
  const env = {
    renameCommittingRef: { current: false }, renamingPathRef: { current: 'C:\\f\\note.txt' }, renameValueRef: { current: 'a:b' },
    entriesRef: { current: [{ path: 'C:\\f\\note.txt', name: 'note.txt' }] }, renameInputRef: { current: { focus() { focused++; } } },
    validateFileName: name => name.includes(':') ? '파일 이름에 다음 문자를 쓸 수 없습니다: :' : null,
    renameItem: async () => { renames++; throw Error('Access is denied. (os error 183)'); },
    isAlreadyExistsError: message => message.includes('(os error 183)'), isNotFoundError: () => false,
    josa: word => word, renameErrorMessage: () => 'rename failed', postDeleteFocusRef: { current: null }, load() {},
    setRenamingPath() { throw Error('the rename box must stay open'); }, containerRef: { current: { focus() {} } },
    // The app's window.alert returns at once while the box is still up.
    alert: message => { shown.push(message); },
    showMessage: message => { shown.push(message); return new Promise(resolve => boxes.push(resolve)); },
  };
  const commit = loadCommitRename(env);
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  // Enter shows the box; the box takes the window's focus, and the field's blur commits again.
  const enter = commit();
  await settle();
  const blur = commit();
  await settle();
  assert.equal(shown.length, 1, 'one message for one Enter');
  boxes[0](); await enter; await blur; await settle();
  assert.equal(focused >= 1, true, 'the field gets the keyboard back with the typed name');
  // Closed: the next attempt is checked and reported again. Now a name that already exists.
  env.renameValueRef.current = 'taken.txt';
  const again = commit();
  await settle();
  commit(); await settle();
  assert.deepEqual([shown.length, renames], [2, 1], 'one rename request and one message while its box is up');
  boxes[1](); await again;
  // A box that could not be shown still releases the field.
  env.showMessage = message => { shown.push(message); return Promise.reject(Error('no dialog')); };
  const broken = loadCommitRename(env);
  await broken(); await settle();
  await broken(); await settle();
  assert.equal(shown.length, 4);
});
