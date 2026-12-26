const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const lib = file => path.resolve(__dirname, '../../library/file-explorer-lib/src', file);
function load(file, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(lib(file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(code, { exports, require: name => { if (name in imports) return imports[name]; throw Error(`Unexpected import: ${name}`); } });
  return exports;
}
const korean = load('lib/korean.ts');
const fileName = load('lib/fileName.ts', { './korean': korean });

test('Korean particles follow the final sound of Hangul, digits and English names', () => {
  const { josa } = korean;
  assert.equal(josa('폴더', '을/를'), '폴더를');
  assert.equal(josa('파일', '을/를'), '파일을');
  assert.equal(josa('PowerShell', '을/를'), 'PowerShell을');
  assert.equal(josa('Chrome', '을/를'), 'Chrome를');
  assert.equal(josa('사진', '이/가'), '사진이');
  assert.equal(josa('문서', '이/가'), '문서가');
  assert.equal(josa('목록', '은/는'), '목록은');
  assert.equal(josa("'보고서'", '과/와'), "'보고서'와");
  assert.equal(josa("'test'", '과/와'), "'test'과");
  // 으로/로: ㄹ 받침과 받침 없음은 "로".
  assert.equal(josa('서울', '으로/로'), '서울로');
  assert.equal(josa('폴더', '으로/로'), '폴더로');
  assert.equal(josa('집', '으로/로'), '집으로');
  assert.equal(josa('파일 3', '을/를'), '파일 3을');
  assert.equal(josa('파일 2', '을/를'), '파일 2를');
  assert.equal(josa('Windows (C:)', '이/가'), 'Windows (C:)가');
  assert.equal(josa('', '을/를'), '를');
});

test('file names are validated with the Windows rules before rename', () => {
  const { validateFileName } = fileName;
  for (const valid of ['report.txt', '새 폴더', '.gitignore', 'CONFIG', 'a..b', 'COM10']) {
    assert.equal(validateFileName(valid), null, valid);
  }
  for (const invalid of ['a:b', 'a/b', 'a\\b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b',
    'name.', 'name ', 'CON', 'con.txt', 'Aux', 'nul.tar.gz', 'COM1', 'lpt9.log', '.', '..', '', '   ', 'tab\there']) {
    const message = validateFileName(invalid);
    assert.equal(typeof message, 'string', invalid);
    assert.match(message, /[가-힣]/, `Korean message for ${JSON.stringify(invalid)}`);
  }
  assert.match(validateFileName('CON'), /"CON"은 Windows 예약 이름/);
});

test('OS error codes are read from the error suffix, not from digits inside paths', () => {
  const { isAlreadyExistsError, isNotFoundError, osErrorCode } = fileName;
  const pathWithDigits = "Rename error 'D:\\183\\145\\a.txt' -> 'b.txt': 액세스가 거부되었습니다. (os error 5)";
  assert.equal(osErrorCode(pathWithDigits), 5);
  assert.equal(isAlreadyExistsError(pathWithDigits), false);
  assert.equal(isAlreadyExistsError("Rename error 'D:\\a' -> 'b': 파일이 이미 있으므로 만들 수 없습니다. (os error 183)"), true);
  assert.equal(isAlreadyExistsError('Rename error: (os error 80)'), true);
  assert.equal(isAlreadyExistsError('Rename error: (os error 145)'), true);
  assert.equal(isAlreadyExistsError('이미 있는 경로 183 already exists'), false);
  assert.equal(isNotFoundError("Cannot read 'D:\\gone': 지정된 경로를 찾을 수 없습니다. (os error 3)"), true);
  assert.equal(isNotFoundError("Cannot read 'D:\\2\\3': 네트워크 이름을 찾을 수 없습니다. (os error 67)"), false);
});

test('rename failures are explained in Korean: file in use, access denied, other OS errors', () => {
  const { renameErrorMessage, isInUseError } = fileName;
  const inUse = "Rename error 'D:\\photos\\IMG_1450.jpg' -> 'b.jpg': 다른 프로세스가 파일을 사용 중이기 때문에 프로세스가 액세스 할 수 없습니다. (os error 32)";
  assert.equal(isInUseError(inUse), true);
  assert.match(renameErrorMessage('IMG_1450.jpg', inUse), /다른 프로그램에서 사용 중/);
  assert.doesNotMatch(renameErrorMessage('IMG_1450.jpg', inUse), /이미/);
  assert.match(renameErrorMessage('a.txt', "Rename error 'D:\\a.txt' -> 'b': 액세스가 거부되었습니다. (os error 5)"), /권한이 없습니다/);
  assert.equal(renameErrorMessage('a.txt', "Rename error 'D:\\a.txt' -> 'b': 디스크가 꽉 찼습니다. (os error 112)"), '이름을 바꾸지 못했습니다: 디스크가 꽉 찼습니다. (os error 112)');
});

test('address bar expands known environment variables and reports unknown ones', () => {
  const { expandEnvVars, isNavigablePath, isUncServerRoot } = load('lib/pathInput.ts');
  const vars = { USERPROFILE: 'C:\\Users\\me\\', TEMP: 'C:\\Users\\me\\AppData\\Local\\Temp' };
  assert.deepEqual({ ...expandEnvVars('%USERPROFILE%\\Desktop', vars) }, { path: 'C:\\Users\\me\\Desktop', unknown: null });
  assert.deepEqual({ ...expandEnvVars('%userprofile%', vars) }, { path: 'C:\\Users\\me', unknown: null });
  assert.equal(expandEnvVars('%TEMP%\\x', vars).path, 'C:\\Users\\me\\AppData\\Local\\Temp\\x');
  assert.equal(expandEnvVars('%NOPE%\\x', vars).unknown, 'NOPE');
  assert.equal(expandEnvVars('C:\\100%\\file', vars).unknown, null);
  for (const ok of ['C:\\', 'c:', 'D:\\work', 'C:/x', '\\\\nas\\share', '\\\\nas']) assert.equal(isNavigablePath(ok), true, ok);
  for (const bad of ['work', 'C:work', '\\single', '', 'http://x']) assert.equal(isNavigablePath(bad), false, bad);
  assert.equal(isUncServerRoot('\\\\nas'), true);
  assert.equal(isUncServerRoot('\\\\nas\\'), true);
  assert.equal(isUncServerRoot('\\\\nas\\share'), false);
});

test('내 PC lists the drives only, in drive-letter order whatever their names are', async () => {
  const calls = [];
  const drives = [
    { path: 'G:\\', label: 'Google Drive (G:)', driveType: 'fixed' },
    { path: 'D:\\', label: 'D:', driveType: 'fixed' },
    { path: 'c:\\', label: 'Windows (C:)', driveType: 'fixed' },
    { path: 'E:\\', label: 'Archive (E:)', driveType: 'removable' },
  ];
  const fileSystem = load('hooks/useFileSystem.ts', {
    '@tauri-apps/api/core': { invoke: async command => { calls.push(command); if (command === 'get_drives') return drives; throw Error(`Unexpected command: ${command}`); } },
    '../lib/directoryChanges': {}, '../lib/explorerPreferences': {}, '../lib/driveKind': load('lib/driveKind.ts'),
  });
  const names = entries => Array.from(entries, entry => entry.name);
  const expected = ['Windows (C:)', '로컬 디스크 (D:)', 'Archive (E:)', 'Google Drive (G:)'];
  assert.deepEqual(names(fileSystem.thisPcEntries(drives)), expected);
  assert.equal(drives[0].path, 'G:\\', 'the given list is left as it was');
  const root = await fileSystem.listSegmentEntries('');
  assert.deepEqual(names(root), expected);
  assert.ok(root.every(entry => entry.isDir && entry.drive), 'every row is a drive');
  // Desktop, Documents, ... are favorites, not rows of this view: they are not even asked for.
  assert.deepEqual(calls, ['get_drives']);
});

test('drive names show the letter once and unnamed drives get a type name', () => {
  const { driveDisplayName } = load('lib/driveKind.ts');
  assert.equal(driveDisplayName({ path: 'C:\\', label: 'Windows (C:)', driveType: 'fixed' }), 'Windows (C:)');
  assert.equal(driveDisplayName({ path: 'C:\\', label: 'C:', driveType: 'fixed' }), '로컬 디스크 (C:)');
  assert.equal(driveDisplayName({ path: 'E:\\', label: 'E:', driveType: 'removable' }), '이동식 디스크 (E:)');
  assert.equal(driveDisplayName({ path: 'Z:\\', label: '', driveType: 'network' }), '네트워크 드라이브 (Z:)');
  assert.equal(driveDisplayName({ path: 'D:\\', label: 'Data', driveType: 'fixed' }), 'Data (D:)');
});

// ---- FileList keyboard handler: modifier combinations must not be shadowed ----
const listFile = lib('components/FileList.tsx');
const listSource = ts.createSourceFile(listFile, fs.readFileSync(listFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let keyHandler;
(function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'handleKeyDown') keyHandler = node.getText(listSource);
  ts.forEachChild(node, visit);
})(listSource);
assert.ok(keyHandler, 'FileList handleKeyDown must exist');
const keyCode = ts.transpileModule(keyHandler + '\nexports.keyDown = handleKeyDown;', {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function keyHost() {
  const calls = [];
  const file = { path: 'D:\\work\\a.txt', name: 'a.txt', isDir: false };
  const record = name => (...args) => calls.push([name, ...args]);
  const exports = {};
  vm.runInNewContext(keyCode, {
    exports, setTimeout, clearTimeout, console,
    renamingPath: null, cancelRename: record('cancelRename'),
    sorted: [file, { path: 'D:\\work\\b.txt', name: 'b.txt', isDir: false }],
    selected: new Set([file.path]), selCursor: null, lastSelected: file.path,
    viewMode: 'details', isTilesMode: false, isIconMode: false, isListMode: false, tilesColumns: 1, iconsColumns: 1,
    virtualizer: { scrollToIndex() {} }, listVirtualizer: { scrollToIndex() {} },
    scrollTilesIndexIntoView() {}, scrollIconsIndexIntoView() {},
    setSelCursor: record('setSelCursor'), setSelected: record('setSelected'), setLastSelected: record('setLastSelected'),
    selectRange: record('selectRange'), rangeBaseRef: { current: null }, typeAheadRef: { current: { buf: '', timer: null } },
    stableHandleRowDblClick: record('open'), openItem: async () => {},
    onGoBack: record('back'), onGoUp: record('up'), startRename: record('rename'), multiRename: record('multiRename'),
    load: record('load'), doDelete: record('delete'), path: 'D:\\work', doNewFolder: record('newFolder'),
    onClipboardChange: record('clipboard'), onPasteRequest: record('paste'),
    setPropertiesEntry: record('properties'), copyPathToClipboard: record('copyPath'),
    parentRef: { current: null }, listVirtualScrollRef: { current: null }, tilesScrollRef: { current: null }, iconsScrollRef: { current: null },
    rowHeight: 28, tilesRowH: 56, iconsRowH: 80,
  });
  const press = (key, mods = {}) => {
    let prevented = false;
    calls.length = 0;
    exports.keyDown({ key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods, preventDefault() { prevented = true; } });
    return { calls: calls.map(call => call[0]), prevented };
  };
  return { press };
}

test('Alt+Enter opens properties instead of the file; plain Enter still opens', () => {
  const { press } = keyHost();
  assert.deepEqual(press('Enter', { altKey: true }).calls, ['properties']);
  assert.deepEqual(press('Enter').calls, ['open']);
});

test('Ctrl+Shift+C copies the path; Ctrl+C copies the files', () => {
  const { press } = keyHost();
  assert.deepEqual(press('C', { ctrlKey: true, shiftKey: true }).calls, ['copyPath']);
  assert.deepEqual(press('c', { ctrlKey: true }).calls, ['clipboard']);
  assert.deepEqual(press('x', { ctrlKey: true }).calls, ['clipboard']);
  assert.deepEqual(press('N', { ctrlKey: true, shiftKey: true }).calls, ['newFolder']);
});

test('Backspace goes back in history and Alt+arrows are left to the panel', () => {
  const { press } = keyHost();
  assert.deepEqual(press('Backspace').calls, ['back']);
  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
    const result = press(key, { altKey: true });
    assert.deepEqual(result.calls, [], key);
    assert.equal(result.prevented, false, `${key} must reach the panel's back/forward/up handler`);
  }
  assert.ok(press('ArrowDown').calls.includes('setSelected'));
});
