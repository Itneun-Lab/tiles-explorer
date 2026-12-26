const {noteStoreFixture} = require('./helpers/noteStoreFixture.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, find, loadPure, loadWith } = require('./helpers/hookFixture.cjs');
const { withoutLib } = require('./helpers/standaloneLib.cjs');
// Viewers read files through library/file-domain/fileBytes.ts; tests give it their fetch stub.
const fileBytes = fetch => loadWith('../../../library/file-domain/fileBytes.ts', { fetch });
const policy = loadPure('../../src/state/documentPolicy.ts');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('large document routing waits for metadata and launches once during StrictMode replay', async () => {
  const sizes = [], launches = [];
  const f = fixture('../../src/components/DocumentGate.tsx', {
    '../state/documentPolicy': policy,
    '@tauri-apps/api/core': { invoke(command, args) {
      if (command === 'document_file_size') { const reply = deferred(); sizes.push(reply); return reply.promise; }
      launches.push(args); return Promise.resolve(123);
    } },
  });
  const inline = { type: 'inline-parser' };
  const initial = f.render({ path: 'D:\\한글 & 폴더\\large.xlsx', kind: 'xlsx', theme: 'light', children: inline });
  assert.equal(find(initial, n => n === inline), null);
  f.replay();
  sizes[0].resolve(policy.DOCUMENT_LIMITS.xlsx);
  sizes[1].resolve(policy.DOCUMENT_LIMITS.xlsx);
  const tree = await f.settle();
  assert.equal(find(tree, n => n === inline), null, 'large file must not mount the parent parser');
  assert.equal(launches.length, 1);
  assert.equal(launches[0].path, 'D:\\한글 & 폴더\\large.xlsx');
  f.unmount();
});

test('small files mount inline only after the size check; obsolete checks never launch', async () => {
  const requests = []; let launches = 0;
  const imports = {
    '../state/documentPolicy': policy,
    '@tauri-apps/api/core': { invoke(command) {
      if (command === 'document_file_size') { const d = deferred(); requests.push(d); return d.promise; }
      launches++; return Promise.resolve();
    } },
  };
  const f = fixture('../../src/components/DocumentGate.tsx', imports);
  const inline = { type: 'inline-parser' };
  f.render({ path: 'small.db', kind: 'sqlite', theme: 'ink', children: inline });
  requests[0].resolve(1024);
  assert.ok(find(await f.settle(), n => n === inline));
  assert.equal(launches, 0);
  f.unmount();
  const old = fixture('../../src/components/DocumentGate.tsx', imports);
  old.render({ path: 'old.db', kind: 'sqlite', theme: 'ink', children: inline }); old.unmount();
  requests[1].resolve(policy.DOCUMENT_LIMITS.sqlite);
  await old.settle();
  assert.equal(launches, 0);
});

test('hidden audio pauses and returning does not resume playback', () => {
  const f = fixture('../../../library/audio-lib/src/components/AudioViewer.tsx', {
    '@tauri-apps/api/core': { convertFileSrc: p => p },
  }, { fetch: async () => ({ ok: false }) });
  let pauses = 0;
  const props = { initialFile: 'clip.mp3', active: true };
  const tree = f.render(props);
  find(tree, n => n.type === 'audio').props.ref.current = { pause: () => pauses++ };
  f.render({ ...props, active: false }); assert.equal(pauses, 1);
  f.render(props); assert.equal(pauses, 1);
  f.unmount(); assert.equal(pauses, 2);
});

test('database preview exposes tables while arbitrary SQL stays opt-in', async () => {
  const queries = [];
  class Database {
    close() {}
    exec(sql) {
      queries.push(sql);
      if (sql.startsWith('SELECT name')) return [{ columns: ['name', 'type'], values: [['items', 'table']] }];
      if (sql.startsWith('SELECT COUNT')) return [{ columns: ['count'], values: [[1]] }];
      if (sql.startsWith('PRAGMA')) return [{ columns: [], values: [[0, 'name', 'TEXT']] }];
      return [{ columns: ['name'], values: [['hello']] }];
    }
  }
  const f = fixture('../../../library/sqlite-lib/src/components/SqliteViewer.tsx', {
    'sql.js': { default: async () => ({ Database }) },
    '@tauri-apps/api/core': { convertFileSrc: p => p },
    '@tanstack/react-virtual': { useVirtualizer: () => ({ getTotalSize: () => 0, getVirtualItems: () => [] }) },
    '../../../file-domain/fileBytes': fileBytes(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) })),
  }, { fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }) });
  f.render({ initialFile: 'small.db', viewerMode: true });
  const tree = await f.settle();
  assert.ok(queries.some(q => q.startsWith('SELECT *')));
  assert.equal(find(tree, n => n.props?.className === 'sq-query-input'), null);
  f.render({ initialFile: 'small.db', allowQuery: true });
  assert.ok(find(await f.settle(), n => n.props?.className === 'sq-query-input'));
  f.unmount();
});

test('a video WebView2 cannot show is never auto-played, also once it can start and when its pane returns', async () => {
  let plays = 0, pauses = 0; const listeners = {};
  const fakeVideo = {
    readyState: 0, paused: true, play() { plays++; return Promise.resolve(); }, pause() { pauses++; }, textTracks: [],
    addEventListener(name, fn) { listeners[name] = fn; }, removeEventListener(name) { delete listeners[name]; },
  };
  const f = fixture('../../../library/video-lib/src/components/VideoPlayer.tsx', {
    '../lib/seekController': loadPure('../../../library/video-lib/src/lib/seekController.ts'),
    '../lib/seekPreferences': loadPure('../../../library/video-lib/src/lib/seekPreferences.ts'),
    '../../../document-view/popover': { openViewerPopover() {} },
    '@tauri-apps/api/core': { convertFileSrc: p => p, invoke: () => Promise.resolve() },
  }, { fetch: async () => ({ ok: false }), URL, Blob, TextDecoder,
    window: { setTimeout, clearTimeout }, document: { addEventListener() {}, removeEventListener() {} }, cancelAnimationFrame() {} });
  const props = { videos: [{ path: 'A.mkv', name: 'A' }], index: 0, active: true };
  let tree = f.render(props, tree => { find(tree, n => n.type === 'video').props.ref.current = fakeVideo; });
  assert.equal(plays, 0, 'metadata is not there yet: playback waits for canplay');
  // Sound-only HEVC: the picture is zero-sized, yet WebView2 would play the sound once it can start.
  find(tree, n => n.type === 'video').props.onLoadedMetadata({ currentTarget: { duration: 5, videoWidth: 0, pause: () => fakeVideo.pause() } });
  assert.equal(pauses, 1);
  listeners.canplay?.();
  assert.equal(plays, 0, 'the sound of an unplayable video must not start');
  // A click on the picture, the play button and Space all go through togglePlay.
  find(tree, n => n.type === 'video').props.onClick();
  find(tree, n => n.type === 'button' && n.props.title === '재생/일시정지 (Space)').props.onClick();
  assert.equal(plays, 0, 'neither a click nor the play button starts the sound behind the notice');
  f.render({ ...props, active: false }); assert.equal(pauses, 2);
  f.render(props); assert.equal(plays, 0);
  f.unmount();
});

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(name, fn) { const list = listeners.get(name) ?? new Set(); list.add(fn); listeners.set(name, list); },
    removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
    emit(name, event) { [...(listeners.get(name) ?? [])].forEach(fn => fn(event)); },
  };
}

test('calendar follows the host theme and shortcuts affect only its active pane', { skip: withoutLib('calendar-lib') }, async () => {
  const events = eventTarget(), storage = new Map();
  const f = fixture('../../../library/calendar-lib/src/components/CalendarApp.tsx', {
    './TitleBar': { default: 'title' }, './MonthView': { default: 'month' }, './WeekView': { default: 'week' },
    './DayView': { default: 'day' }, './EventDialog': { default: 'event-dialog' },
    '../lib/date': loadPure('../../../library/calendar-lib/src/lib/date.ts'),
    '../lib/validation': loadPure('../../../library/calendar-lib/src/lib/validation.ts'),
  }, { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }, window: events });
  let tree = f.render({ theme: 'ink', active: true });
  const owned = { tagName: 'DIV' };
  tree.props.ref.current = { contains: target => target === owned };
  events.emit('keydown', { key: 'n', target: { tagName: 'DIV' }, preventDefault() { throw Error('outside pane was intercepted'); } });
  assert.equal(find(await f.settle(), n => n.type === 'event-dialog'), null);
  events.emit('keydown', { key: 'n', target: owned, preventDefault() {} });
  assert.ok(find(await f.settle(), n => n.type === 'event-dialog'));
  tree = f.render({ theme: 'light', active: false });
  assert.equal(tree.props['data-theme'], 'light');
  find(tree, n => n.type === 'event-dialog').props.onCancel(); await f.settle();
  events.emit('keydown', { key: 'n', target: owned, preventDefault() { throw Error('hidden pane was intercepted'); } });
  assert.equal(find(await f.settle(), n => n.type === 'event-dialog'), null);
  f.unmount();
});

test('note content flushes the latest edit on close and follows the host theme', { skip: withoutLib('note-lib') }, async () => {
  const events = eventTarget(), storage = new Map();
  const f = fixture('../../../library/note-lib/src/components/NoteApp.tsx', {
    '../state/noteStore': noteStoreFixture(storage),
    './TitleBar': { default: 'title' }, './MasterPasswordDialog': { default: 'password-dialog' }, '../crypto/crypto': {},
  }, { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }, window: events, document: events });
  const root = f.render({ theme: 'ink' }); f.unmount();
  f.useComponent(root.type);
  let tree = f.render({ theme: 'ink', active: true });
  find(tree, n => n.props?.className === 'nt-new-btn').props.onClick();
  tree = await f.settle();
  find(tree, n => n.props?.className === 'nt-title-input').props.onChange({ target: { value: 'latest title' } });
  // Close before an effect or the debounce timer has a chance to persist the edit.
  f.unmount();
  assert.equal(JSON.parse(storage.get('nt-store-v2')).notes[0].title, 'latest title');
  f.useComponent(root.type);
  tree = f.render({ theme: 'light', active: true });
  assert.equal(tree.props['data-theme'], 'light');
  tree = f.render({ theme: 'githublight', active: true });
  assert.equal(tree.props['data-theme'], 'githublight');
  f.unmount();
});

test('reopening a note waits for its outstanding encryption and loads the final ciphertext', { skip: withoutLib('note-lib') }, async () => {
  const encrypted = deferred(), events = eventTarget();
  const storage = new Map([
    ['nt-master-v1', '{}'],
    ['nt-notes-v1', JSON.stringify([{ id: 'n1', title: '', content: '', color: 'yellow', locked: true, enc: { data: 'old' }, createdMs: 1, modifiedMs: 1 }])],
  ]);
  const f = fixture('../../../library/note-lib/src/components/NoteApp.tsx', {
    '../state/noteStore': noteStoreFixture(storage),
    './TitleBar': { default: 'title' }, './MasterPasswordDialog': { default: 'password-dialog' },
    '../crypto/crypto': {
      unlockMaster: async () => ({}), decryptNote: async () => ({ title: 'old', content: 'old content' }),
      encryptNote: () => encrypted.promise,
    },
  }, { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }, window: events, document: events });
  const root = f.render({ theme: 'ink' }); f.unmount(); f.useComponent(root.type);
  let tree = f.render({ theme: 'ink', active: true }); tree = await f.settle();
  find(tree, n => n.props?.className === 'nt-lock-btn').props.onClick(); tree = await f.settle();
  await find(tree, n => n.type === 'password-dialog').props.onSubmit('password'); tree = await f.settle();
  const pending = find(tree, n => n.props?.className === 'nt-title-input').props.onChange({ target: { value: 'new encrypted title' } });
  f.unmount(); f.useComponent(f.defaultComponent);
  const waiting = f.render({ theme: 'ink' });
  assert.equal(waiting.props.children, '메모 저장 중…');
  encrypted.resolve({ data: 'new ciphertext' }); await pending;
  tree = await f.settle();
  assert.equal(typeof tree.type, 'function', 'new content mounts only after persistence finishes');
  const stored = JSON.parse(storage.get('nt-store-v2')).notes[0];
  assert.equal(stored.enc.data, 'new ciphertext'); assert.equal(stored.title, '');
  f.unmount();
});

test('3D rendering stops while hidden and restarts once with the new pane size', () => {
  let renders = 0, nextFrame = 0;
  const frames = new Map(), sizes = [];
  class Vector3 { set() {} }
  class Scene { constructor() { this.children = []; } add(obj) { this.children.push(obj); } traverse(fn) { this.children.forEach(fn); } }
  class Camera { constructor() { this.position = new Vector3(); } updateProjectionMatrix() {} }
  class Light { constructor() { this.position = new Vector3(); this.shadow = { mapSize: { set() {} } }; } }
  class Grid { constructor() { this.position = {}; } }
  class Renderer {
    constructor() { this.domElement = {}; this.shadowMap = {}; }
    setPixelRatio() {} setSize(w, h) { sizes.push([w, h]); } render() { renders++; } dispose() {}
  }
  class Controls { update() {} dispose() {} }
  const imports = {
    '@tauri-apps/api/core': {},
    'three': { Vector3, Scene, PerspectiveCamera: Camera, WebGLRenderer: Renderer, AmbientLight: Light, DirectionalLight: Light, GridHelper: Grid, Mesh: class {} },
    'three/examples/jsm/controls/OrbitControls.js': { OrbitControls: Controls },
    '../../../file-domain/fileBytes': fileBytes(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) })),
  };
  for (const name of ['GLTF', 'STL', 'OBJ', 'PLY']) imports[`three/examples/jsm/loaders/${name}Loader.js`] = { [`${name}Loader`]: class {} };
  const f = fixture('../../../library/model-lib/src/components/ModelViewer.tsx', imports, {
    window: { devicePixelRatio: 1 }, ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(fn) { const id = ++nextFrame; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const container = { clientWidth: 400, clientHeight: 300, appendChild(el) { el.parentNode = this; }, removeChild(el) { el.parentNode = null; } };
  const attach = tree => { find(tree, n => n.props?.className === 'mv-canvas-wrap').props.ref.current = container; };
  f.render({ active: true }, attach); assert.equal(renders, 1); assert.equal(frames.size, 1);
  f.render({ active: false }, attach); assert.equal(frames.size, 0); assert.equal(renders, 1);
  container.clientWidth = 800; container.clientHeight = 500;
  f.render({ active: true }, attach); assert.equal(renders, 2); assert.equal(frames.size, 1);
  assert.deepEqual(sizes.at(-1), [800, 500]);
  f.unmount(); assert.equal(frames.size, 0);
});
