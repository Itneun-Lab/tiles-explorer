// App updates: which notice shows, the status hook, the notice under the title bar and 설정 › 업데이트.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture, find, loadPure } = require('./helpers/hookFixture.cjs');
const { popupStub } = require('./helpers/popupStub.cjs');

const particle = loadPure('../../src/state/koreanParticle.ts');
const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
const plain = value => value === undefined ? value : JSON.parse(JSON.stringify(value));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const text = node => {
  if (node == null || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  return text(node.props?.children);
};
const all = (node, predicate, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach(child => all(child, predicate, out)); return out; }
  if (predicate(node)) out.push(node);
  [].concat(node.props?.children ?? []).forEach(child => all(child, predicate, out));
  return out;
};
const buttons = tree => all(tree, node => node.type === 'button');
const button = (tree, label) => buttons(tree).find(node => text(node) === label);
const byClass = (tree, name) => find(tree, node => node.props?.className?.split(' ').includes(name));

const view = (over = {}) => ({
  phase: 'idle', currentVersion: '2.1.0', version: null, pageUrl: 'https://example.invalid', canInstall: true, elevated: false,
  onNextStart: false, progress: null, lastError: null, failure: null, updatedTo: null, checks: true, autoCheck: true, lastCheckAt: 0, ...over,
});
const ready = (over = {}) => view({ phase: 'ready', version: '2.1.1', onNextStart: true, lastCheckAt: 1, ...over });
const failure = (over = {}) => ({ version: '2.1.1', stage: 'setup', restored: true, exitCode: 1, ...over });

/** src/state/update.ts with a stand-in backend. */
function backend({ tauri = true, status = async () => view(), listen } = {}) {
  const log = { calls: [], handler: null, unlistened: 0 };
  const f = fixture('../../src/state/update.ts', {
    './koreanParticle': particle,
    '@tauri-apps/api/core': {
      isTauri: () => tauri,
      invoke: (command, args) => { log.calls.push(args ? [command, plain(args)] : [command]); return command === 'update_status' ? status() : Promise.resolve(view()); },
    },
    '@tauri-apps/api/event': {
      listen: listen ?? (async (name, handler) => { log.calls.push(['listen', name]); log.handler = handler; return () => { log.unlistened++; }; }),
    },
  });
  return { f, log, api: f.exports };
}
const { api } = backend();

test('no notice while idle, checking or downloading; a failed background check alone says nothing', () => {
  for (const state of [view(), view({ phase: 'checking' }), view({ phase: 'downloading', progress: .5 }),
    view({ phase: 'checking', version: '2.1.1' }), view({ phase: 'downloading', version: '2.1.1', progress: .2 }),
    view({ lastError: '연결 실패' })]) {
    assert.equal(api.updateNotice(state, null, null), null, state.phase);
  }
  assert.equal(api.updateNotice(ready({ lastError: '연결 실패' }), null, null).error, null);
});

test('ready and available show until closed for that version; a newer version shows again', () => {
  assert.deepEqual(plain(api.updateNotice(ready(), null, null)), { kind: 'ready', version: '2.1.1', onNextStart: true, elevated: false, error: null });
  const available = view({ phase: 'available', version: '2.1.1', canInstall: false });
  assert.deepEqual(plain(api.updateNotice(available, null, null)), { kind: 'available', version: '2.1.1', error: null });
  assert.equal(api.updateNotice(ready(), '2.1.1', null), null);
  assert.equal(api.updateNotice(available, '2.1.1', null), null);
  assert.equal(api.updateNotice(ready({ version: '2.1.2' }), '2.1.1', null).version, '2.1.2');
});

test('updated beats failure beats ready; 다시 시도 only while a download is ready', () => {
  const both = ready({ updatedTo: '2.1.0', failure: failure() });
  assert.equal(api.updateNotice(both, null, null).kind, 'updated');
  const failed = api.updateNotice(ready({ failure: failure() }), null, null);
  assert.equal(failed.kind, 'failure');
  assert.equal(failed.retry, '2.1.1');
  // The retry installs what is downloaded now, which may be newer than what failed.
  assert.equal(api.updateNotice(ready({ version: '2.1.2', failure: failure() }), null, null).retry, '2.1.2');
  for (const phase of ['idle', 'checking', 'downloading', 'available']) {
    const notice = api.updateNotice(view({ phase, version: '2.1.1', failure: failure({ restored: false }) }), null, null);
    assert.equal(notice.kind, 'failure', phase);
    assert.equal(notice.retry, null, phase);
    assert.equal(notice.restored, false);
  }
  // Closing the 새 버전 notice does not hide a failure about the same version.
  assert.equal(api.updateNotice(ready({ failure: failure() }), '2.1.1', null).kind, 'failure');
});

test('why 지금 업데이트 failed stays on the notice, and is shown alone when nothing else is left', () => {
  assert.equal(api.updateNotice(ready(), null, '실행 실패').error, '실행 실패');
  // A changed installer is deleted by the app, so the phase falls back to idle.
  assert.deepEqual(plain(api.updateNotice(view(), null, '받아 둔 설치 파일이 바뀌었습니다.')), { kind: 'error', error: '받아 둔 설치 파일이 바뀌었습니다.' });
  assert.equal(api.updateNotice(ready(), '2.1.1', '실행 실패').kind, 'error');
});

test('the status line never claims the latest version without a successful check', () => {
  assert.equal(api.updateStatusLine(view()), null, 'never checked');
  assert.equal(api.updateStatusLine(view({ checks: false, lastCheckAt: 5 })), null, 'this build does not check');
  assert.equal(api.updateStatusLine(view({ lastCheckAt: 5 })), '최신 버전입니다');
  assert.equal(api.updateStatusLine(view({ lastCheckAt: 5, lastError: '릴리스 정보를 받지 못했습니다.' })), '릴리스 정보를 받지 못했습니다.');
  assert.equal(api.updateStatusLine(ready()), 'v2.1.1을 받아 두었습니다');
  assert.equal(api.updateStatusLine(view({ phase: 'available', version: '2.1.4' })), 'v2.1.4가 있습니다(릴리스 페이지)');
  assert.equal(api.updateStatusLine(view({ phase: 'checking' })), '확인하는 중입니다…');
  assert.equal(api.updateStatusLine(view({ phase: 'downloading', progress: .426 })), '새 버전을 내려받는 중입니다(43%)');
  assert.equal(api.downloadPercent(null), 0);
  assert.equal(api.downloadPercent(1.5), 100);
  assert.equal(api.lastCheckText(0), '아직 확인하지 않음');
  assert.equal(api.lastCheckText(1_700_000_000), new Date(1_700_000_000_000).toLocaleString('ko-KR'));
});

test('the hook reads the status, follows update-changed and stops listening', async () => {
  const { f, log } = backend({ status: async () => view({ lastCheckAt: 3 }) });
  f.useComponent(() => f.exports.useUpdate());
  assert.equal(f.render({}), null);
  assert.equal((await f.settle()).lastCheckAt, 3);
  assert.deepEqual(log.calls, [['listen', 'update-changed'], ['update_status']], 'subscribes before asking');
  log.handler({ payload: ready() });
  assert.equal(f.render().phase, 'ready');
  f.unmount();
  assert.equal(log.unlistened, 1);
});

test('an event that arrives before the status answer is not overwritten by it', async () => {
  const answer = deferred();
  const { f, log } = backend({ status: () => answer.promise });
  f.useComponent(() => f.exports.useUpdate());
  f.render({});
  await f.settle();
  log.handler({ payload: ready() });
  answer.resolve(view());
  await f.settle();
  assert.equal(f.render().phase, 'ready');
  f.unmount();
});

test('the hook stays null without a backend and never leaves a listener behind', async () => {
  for (const options of [{ tauri: false }, { status: () => Promise.reject('unknown command') }, { listen: () => Promise.reject(Error('no IPC')) }]) {
    const { f, log } = backend(options);
    f.useComponent(() => f.exports.useUpdate());
    f.render({});
    assert.equal(await f.settle(), null);
    if (options.tauri === false) assert.deepEqual(log.calls, [], 'browser test hosts see no commands');
    f.unmount();
  }
  const late = backend();
  late.f.useComponent(() => late.f.exports.useUpdate());
  late.f.render({});
  late.f.unmount();
  await late.f.settle();
  assert.equal(late.log.unlistened, 1);
  assert.ok(!late.log.calls.some(([command]) => command === 'update_status'));
});

test('the actions use the commands and view fields the Rust side defines', async () => {
  const { log, api: commands } = backend();
  await commands.checkForUpdate();
  await commands.installUpdate();
  await commands.setUpdateAutoCheck(false);
  await commands.dismissUpdate();
  await commands.openReleasePage();
  assert.deepEqual(log.calls, [['update_check'], ['update_install_now'], ['update_set_auto_check', { enabled: false }], ['update_dismiss'], ['update_open_page']]);
  const registered = read('src-tauri/src/lib.rs');
  for (const name of ['status', 'check', 'install_now', 'set_auto_check', 'dismiss', 'open_page']) assert.match(registered, new RegExp(`update::update_${name},`));
  const rust = read('src-tauri/src/update/mod.rs');
  const fields = name => [...rust.match(new RegExp(`pub struct ${name} \\{([\\s\\S]*?)\\n\\}`))[1].matchAll(/pub (\w+):/g)]
    .map(match => match[1].replace(/_(\w)/g, (_, letter) => letter.toUpperCase())).sort();
  assert.deepEqual(fields('UpdateView'), Object.keys(view()).sort());
  assert.deepEqual(fields('FailureView'), Object.keys(failure()).sort());
});

/** UpdateBanner with a view the test sets and a recorded backend. */
function banner(initial, { terminals = 0, install = () => Promise.resolve(), open = () => Promise.resolve() } = {}) {
  const state = { view: initial, calls: [], popups: [] };
  const record = name => (...args) => { state.calls.push(name); return name === 'install' ? install(...args) : name === 'open' ? open() : Promise.resolve(); };
  const f = fixture('../../src/components/UpdateBanner.tsx', {
    'react-dom': { createPortal: node => node },
    '../state/app': { flushAppState: () => state.calls.push('flush') },
    '../state/koreanParticle': particle,
    '../state/update': { updateNotice: api.updateNotice, useUpdate: () => state.view, installUpdate: record('install'), dismissUpdate: record('dismiss'), openReleasePage: record('open') },
    './popupCore': { arrowStep: () => 0, arrowTarget: () => null, focusOptions: () => ({}), focusables: () => [], restoreFocusToActivePane: () => state.calls.push('restore') },
    './usePopup': popupStub(state.popups),
  }, { document: { body: {} } });
  const props = { theme: 'ink', runningTerminals: terminals };
  return { f, state, render: () => f.render(props) };
}
const message = tree => text(find(tree, node => node.props?.role === 'status'));
const labels = tree => buttons(tree).map(text);
const dialogElement = tree => find(tree, node => typeof node.type === 'function' && node.type.name === 'InstallDialog');
/** Renders the confirmation the banner asked for. A second banner supplies the component with its own hooks. */
function openDialog(element) {
  const host = banner(ready());
  button(host.render(), '지금 업데이트').props.onClick();
  const type = dialogElement(host.render()).type;
  host.f.useComponent(type);
  return { host, render: props => host.f.render(props), tree: host.f.render(element.props) };
}

test('the notice says what the state is and offers only what applies', () => {
  const cases = [
    [ready(), '새 버전 v2.1.1을 받아 두었습니다. 다음에 앱을 시작할 때 설치합니다.', ['지금 업데이트', '닫기']],
    [ready({ elevated: true }), '새 버전 v2.1.1을 받아 두었습니다. 다음에 앱을 시작할 때 설치합니다. 설치는 일반 권한으로 하고, 끝나면 관리자 권한으로 다시 엽니다(사용자 계정 컨트롤 확인).', ['지금 업데이트', '닫기']],
    [ready({ onNextStart: false, elevated: true }), '새 버전 v2.1.1을 받아 두었습니다. 설치는 일반 권한으로 하고, 끝나면 관리자 권한으로 다시 엽니다(사용자 계정 컨트롤 확인).', ['지금 업데이트', '닫기']],
    [ready({ onNextStart: false }), '새 버전 v2.1.1을 받아 두었습니다.', ['지금 업데이트', '닫기']],
    [view({ phase: 'available', version: '2.1.2' }), '새 버전 v2.1.2가 있습니다.', ['릴리스 페이지', '닫기']],
    [view({ updatedTo: '2.1.1' }), 'v2.1.1로 업데이트했습니다.', ['닫기']],
    [view({ updatedTo: '2.1.0' }), 'v2.1.0으로 업데이트했습니다.', ['닫기']],
    [ready({ failure: failure() }), 'v2.1.1 업데이트를 설치하지 못했습니다. 이전 버전으로 되돌렸습니다.', ['다시 시도', '닫기']],
    [view({ failure: failure({ restored: false }) }), 'v2.1.1 업데이트를 설치하지 못했습니다. 이전 버전을 완전히 되돌리지 못했습니다. 백업은 업데이트 폴더에 남아 있습니다.', ['닫기']],
  ];
  for (const [state, expected, actions] of cases) {
    const tree = banner(state).render();
    assert.equal(message(tree), expected);
    assert.deepEqual(labels(tree), actions, expected);
    assert.equal(byClass(tree, 'update-banner').props['aria-label'], '업데이트 알림');
    assert.equal(dialogElement(tree), null, 'nothing is asked or installed by itself');
  }
  for (const state of [null, view(), view({ phase: 'downloading', progress: .1 })]) {
    const tree = banner(state).render();
    assert.equal(byClass(tree, 'update-banner'), null);
  }
});

test('닫기 hides 새 버전 for this run only in the UI, and dismisses 완료·실패 in the app', async () => {
  const hidden = banner(ready());
  button(hidden.render(), '닫기').props.onClick();
  assert.equal(byClass(hidden.render(), 'update-banner'), null);
  assert.deepEqual(hidden.state.calls, ['restore']);
  hidden.state.view = ready({ version: '2.1.2' });
  assert.match(message(hidden.render()), /v2\.1\.2/);

  for (const state of [view({ updatedTo: '2.1.1' }), ready({ failure: failure() })]) {
    const shown = banner(state);
    button(shown.render(), '닫기').props.onClick();
    await shown.f.settle();
    assert.deepEqual(shown.state.calls, ['dismiss', 'restore']);
  }
});

test('the window buttons of the notice do not take the focus on a mouse press', () => {
  const tree = banner(ready()).render();
  let prevented = false;
  byClass(tree, 'update-banner-actions').props.onMouseDown({ preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
});

test('지금 업데이트 and 다시 시도 ask first, naming the version and the terminals', () => {
  for (const [state, label] of [[ready(), '지금 업데이트'], [ready({ failure: failure() }), '다시 시도']]) {
    const host = banner(state, { terminals: 2 });
    button(host.render(), label).props.onClick();
    const element = dialogElement(host.render());
    assert.equal(element.props.version, '2.1.1', label);
    assert.deepEqual(host.state.calls, [], 'asking installs nothing');
    const dialog = openDialog(element);
    assert.equal(text(find(dialog.tree, node => node.type === 'p')),
      'Tiles Explorer를 닫고 v2.1.1을 설치한 뒤 다시 엽니다. 열린 터미널 탭의 셸과 그 안에서 실행 중인 프로그램, 문서 창도 함께 닫힙니다.\n실행 중인 터미널: 2개');
    assert.deepEqual(labels(dialog.tree), ['업데이트', '취소']);
    assert.equal(element.props.elevated, false, label);
    element.props.onCancel();
    assert.equal(dialogElement(host.render()), null);
    assert.deepEqual(host.state.calls, []);
  }
  const host = banner(ready());
  button(host.render(), '지금 업데이트').props.onClick();
  const dialog = openDialog(dialogElement(host.render()));
  assert.doesNotMatch(text(find(dialog.tree, node => node.type === 'p')), /실행 중인 터미널/);
  // An administrator's app hands the install to a normal-rights copy, which cannot close its document windows.
  const admin = banner(ready({ elevated: true }));
  button(admin.render(), '지금 업데이트').props.onClick();
  const adminElement = dialogElement(admin.render());
  assert.equal(adminElement.props.elevated, true);
  assert.equal(text(find(openDialog(adminElement).tree, node => node.type === 'p')),
    'Tiles Explorer를 닫고 v2.1.1을 일반 권한으로 설치한 뒤 관리자 권한으로 다시 엽니다(사용자 계정 컨트롤 확인). 열린 터미널 탭의 셸과 그 안에서 실행 중인 프로그램도 함께 닫힙니다. 문서 창이 열려 있으면 먼저 닫아 주세요.');
});

test('while installing the dialog cannot be pressed again or cancelled', () => {
  const calls = [];
  const element = { props: { version: '2.1.1', terminals: 0, theme: 'ink', installing: true, onAccept: () => calls.push('accept'), onCancel: () => calls.push('cancel') } };
  const dialog = openDialog(element);
  assert.ok(buttons(dialog.tree).every(node => node.props.disabled));
  dialog.host.state.popups.at(-1).onClose();
  let prevented = false;
  find(dialog.tree, node => node.type === 'dialog').props.onCancel({ preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
  assert.deepEqual(calls, []);
});

test('업데이트 saves the workspace first and keeps the buttons off; a failure is told on the notice', async () => {
  const answer = deferred();
  const host = banner(ready(), { install: () => answer.promise });
  button(host.render(), '지금 업데이트').props.onClick();
  dialogElement(host.render()).props.onAccept();
  assert.deepEqual(host.state.calls, ['flush', 'install']);
  assert.equal(dialogElement(host.render()).props.installing, true);
  answer.reject('설치 스크립트를 시작하지 못했습니다.');
  const tree = await host.f.settle();
  assert.equal(dialogElement(tree), null);
  assert.equal(text(find(tree, node => node.props?.role === 'alert')), '설치 스크립트를 시작하지 못했습니다.');
  assert.ok(button(tree, '지금 업데이트'), 'can be tried again');
  // The app dropped the download meanwhile: the reason is still there, and can be closed.
  host.state.view = view();
  const alone = host.render();
  assert.equal(text(find(alone, node => node.props?.role === 'alert')), '설치 스크립트를 시작하지 못했습니다.');
  assert.deepEqual(labels(alone), ['닫기']);
  button(alone, '닫기').props.onClick();
  assert.equal(byClass(host.render(), 'update-banner'), null);
});

test('릴리스 페이지 opens the page and installs nothing; a refusal is shown', async () => {
  const host = banner(view({ phase: 'available', version: '2.1.1' }), { open: () => Promise.reject('열 수 없는 주소입니다.') });
  button(host.render(), '릴리스 페이지').props.onClick();
  const tree = await host.f.settle();
  assert.deepEqual(host.state.calls, ['open']);
  assert.equal(text(find(tree, node => node.props?.role === 'alert')), '열 수 없는 주소입니다.');
});

/** SettingsDialog.tsx with everything but the update state stubbed out. */
function settings({ update = null, check = () => Promise.resolve(), auto = () => Promise.resolve() } = {}) {
  const calls = [];
  const f = fixture('../../src/components/SettingsDialog.tsx', {
    './MediaCachePanel': { default: 'media-cache' },
    'react-dom': { createPortal: node => node },
    '../state/theme': { THEME_CHOICES: [] },
    '../state/uiprefs': { UI_SCALES: [1], UI_SCALE_MIN: .5, UI_SCALE_MAX: 2, loadFolderTreeCollapsed: () => false, loadTrayOnClose: () => true },
    '../state/cliprefs': { loadYolo: () => false },
    'file-explorer-lib': { useExplorerPreferences: () => ({ hiddenSections: [] }) },
    '../state/settingsCatalog': loadPure('../../src/state/settingsCatalog.ts'),
    './usePopup': popupStub(),
    '../state/update': {
      useUpdate: () => update, lastCheckText: api.lastCheckText, updateStatusLine: api.updateStatusLine,
      checkForUpdate: () => { calls.push(['check']); return check(); },
      setUpdateAutoCheck: enabled => { calls.push(['auto', enabled]); return auto(); },
    },
  }, { document: { body: {} } });
  return { f, calls };
}
function section(state, options) {
  const s = settings(options);
  s.f.useComponent(s.f.exports.UpdateSettings);
  const tree = s.f.render({ view: state });
  return { ...s, tree };
}
const checkbox = tree => find(tree, node => node.props?.type === 'checkbox');
const statusLine = tree => text(find(tree, node => node.props?.role === 'status'));

test('설정 › 업데이트 shows the version, the last check and the status, and runs the actions', () => {
  const s = section(view({ lastCheckAt: 1_700_000_000 }));
  assert.ok(text(s.tree).includes('현재 버전 v2.1.0'));
  assert.ok(text(s.tree).includes(`마지막 확인: ${api.lastCheckText(1_700_000_000)}`));
  assert.equal(statusLine(s.tree), '최신 버전입니다');
  assert.equal(checkbox(s.tree).props.checked, true);
  assert.equal(checkbox(s.tree).props.disabled, false);
  checkbox(s.tree).props.onChange({ target: { checked: false } });
  button(s.tree, '지금 확인').props.onClick();
  assert.deepEqual(s.calls, [['auto', false], ['check']]);
  assert.ok(text(section(view()).tree).includes('마지막 확인: 아직 확인하지 않음'));
});

test('지금 확인 is off while checking or downloading, with the progress shown', () => {
  for (const [state, line] of [[view({ phase: 'checking' }), '확인하는 중입니다…'], [view({ phase: 'downloading', progress: .5 }), '새 버전을 내려받는 중입니다(50%)']]) {
    const s = section(state);
    assert.equal(button(s.tree, '지금 확인').props['aria-disabled'], true);
    button(s.tree, '지금 확인').props.onClick();
    assert.deepEqual(s.calls, []);
    assert.equal(statusLine(s.tree), line);
  }
});

test('a build that does not check says so and disables the controls', () => {
  const s = section(view({ checks: false }));
  assert.ok(text(s.tree).includes('개발 빌드에서는 새 버전을 확인하지 않습니다.'));
  assert.equal(checkbox(s.tree).props.disabled, true);
  assert.equal(button(s.tree, '지금 확인').props.disabled, true);
});

test('a setting the app could not save is reported', async () => {
  const s = section(view(), { auto: () => Promise.reject('설정을 저장하지 못했습니다.') });
  checkbox(s.tree).props.onChange({ target: { checked: false } });
  assert.equal(statusLine(await s.f.settle()), '설정을 저장하지 못했습니다.');
});

test('the dialog has the section only with an update state, and the settings search finds it', () => {
  const props = { open: true, uiScale: 1, confirmedScale: 1, theme: 'ink', tabOrientation: 'vertical' };
  const has = update => { const s = settings({ update }); return Boolean(find(s.f.render(props), node => node.type === s.f.exports.UpdateSettings)); };
  assert.equal(has(view()), true);
  assert.equal(has(null), false);
  const { searchSettings } = loadPure('../../src/state/settingsCatalog.ts');
  for (const query of ['업데이트', '새 버전', 'update']) assert.ok(searchSettings(query).some(item => item.id === 'update' && item.section === 'general'), query);
  assert.match(read('src/components/SettingsDialog.tsx'), /id="setting-update" tabIndex=\{-1\}/);
});

test('the app mounts the notice right under the title bar with the running terminal count', () => {
  assert.match(read('src/App.tsx'), /<TitleBar [^\n]*\/>\r?\n\s*<UpdateBanner theme=\{theme\} runningTerminals=\{runningTerminalCount\(appState\.tabs, resources\.mounted\)\} \/>/);
});
