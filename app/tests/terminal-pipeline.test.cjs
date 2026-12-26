const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { fixture, find } = require('./helpers/hookFixture.cjs');

// 2026-12-22 terminal ports from ai-explorer-web (see each lib file's header for the commit): codex paste
// encoding, cursor guard tail keeping, 64 KB write queue, resize debounce, OSC 52, WebGL pool, Ctrl letter,
// and the Esc-release focus return. The pure logic is loaded straight from the sources; the component
// wiring is checked against the source text, and the menu focus rules through the hook fixture.
const lib = '../../library/cmd-lib/src/lib/';
const components = path.resolve(__dirname, '../../library/cmd-lib/src/components/');
const read = file => fs.readFileSync(path.resolve(__dirname, file), 'utf8');
function load(file, modules = {}, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(read(lib + file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, require: name => modules[name], setTimeout, clearTimeout, ...globals });
  return exports;
}
const win32 = load('win32Input.ts');
const { keyAction, ctrlLetter } = load('keyInput.ts', { './win32Input': win32 });
const { CursorGuard, droppedTailRemainder } = load('cursorGuard.ts');
const { createInputModality } = load('inputModality.ts');
const { WriteQueue, safeChunkLength, MAX_WRITE_CHARS, STALL_MS } = load('WriteQueue.ts');
const { PtyResizer, usableDims, initialPtySize, RESIZE_DEBOUNCE_MS, RESIZE_VERIFY_MS } = load('ptyResizer.ts');
const { parseOsc52CopyPayload } = load('osc52.ts', {}, { atob, TextDecoder, Uint8Array });
const { onEscRelease } = load('escRelease.ts');
const ESC = String.fromCharCode(27);
const plain = value => JSON.parse(JSON.stringify(value));

// --- 2. codex paste ---------------------------------------------------------------------------------------

test('ai-explorer: a codex paste never sends CR (a CR is Enter and submits mid-paste); CRLF is one newline', () => {
  for (const nl of ['\r\n', '\n', '\r']) {
    const out = win32.encodePasteForCodex(`첫 줄${nl}둘째 줄${nl}셋째`);
    assert.ok(!out.includes('\r'));
    assert.equal(out, `첫 줄${win32.WIN32_CTRL_J}둘째 줄${win32.WIN32_CTRL_J}셋째`);
  }
  assert.equal(win32.encodePasteForCodex('a\r\n\r\nb'), `a${win32.WIN32_CTRL_J}${win32.WIN32_CTRL_J}b`);
});

test('ai-explorer: a codex paste keeps what ConPTY delivers intact as plain text and sends vanishing symbols as key events', () => {
  const text = 'abc 123 ~!@# 한글 ㅋㅋ 漢字 かな 「」 （） 😀';
  assert.equal(win32.encodePasteForCodex(text), text);
  assert.equal(win32.encodePasteForCodex('│a●'), `${win32.win32Char(0x2502)}a${win32.win32Char(0x25cf)}`);
  for (const c of '─┌┐└┘├┤┬┴┼★※→…·—°±ñé') assert.equal(win32.encodePasteForCodex(c), win32.win32Char(c.charCodeAt(0)));
  assert.equal(win32.win32Char(0x2502), `${ESC}[0;0;9474;1;0;1_${ESC}[0;0;9474;0;0;1_`);
});

test('ai-explorer: a codex paste turns tabs into spaces and drops other control characters', () => {
  assert.equal(win32.encodePasteForCodex('a\tb'), 'a    b');
  assert.equal(win32.encodePasteForCodex(`a${ESC}b\x03c\x7fd`), 'abcd');
  assert.equal(win32.encodePasteForCodex(''), '');
});

// --- 3. cursor guard --------------------------------------------------------------------------------------

const SHOW = `${ESC}[?25h`, HIDE = `${ESC}[?25l`, SYNC_END = `${ESC}[?2026l`;
function harness(options = {}) {
  const timers = [], emitted = [];
  let next = 1;
  const g = new CursorGuard({
    blinkAllowed: () => false, emit: t => emitted.push(t), holdMs: 40, ...options,
    schedule: (fn, ms) => { const id = next++; timers.push({ id, fn, ms }); return id; },
    cancel: h => { const i = timers.findIndex(t => t.id === h); if (i >= 0) timers.splice(i, 1); },
  });
  return { g, emitted, timers, fire: () => timers.shift()?.fn() };
}

test('ai-explorer f22233b: dropping a withheld show keeps the mode switches that rode along in its tail', () => {
  const h = harness();
  assert.equal(h.g.push(`x${SHOW}${ESC}[?1049l${ESC}[?2004h${ESC}[?1000h${SYNC_END}`), 'x');
  assert.equal(h.timers.length, 1);
  // The next frame hides the cursor again: the show goes, the alternate-screen exit, paste and mouse modes stay.
  assert.equal(h.g.push(`${HIDE}${ESC}[26;3H${SHOW}`), `${ESC}[?1049l${ESC}[?2004h${ESC}[?1000h${HIDE}${ESC}[26;3H`);
  // A tail that is not dropped is still emitted whole.
  h.fire();
  assert.deepEqual(h.emitted, [SHOW]);
  const k = harness();
  k.g.push(`y${SHOW}${ESC}[?1049l`);
  k.fire();
  assert.deepEqual(k.emitted, [`${SHOW}${ESC}[?1049l`]);
});

test('dropping a withheld show drops only the show (and the sync end): save/restore, charset, SGR reset and cursor style stay', () => {
  assert.equal(droppedTailRemainder(`${SHOW}${ESC}[?1049l${ESC}[?2004h${ESC}[?1000;1006h${SYNC_END}${ESC}[2 q`), `${ESC}[?1049l${ESC}[?2004h${ESC}[?1000;1006h${ESC}[2 q`);
  for (const kept of [`${ESC}7`, `${ESC}8`, `${ESC}(B`, `${ESC}(0`, `${ESC}[0m`, `${ESC}[m`, `${ESC}[38;5;12m`, `${ESC}[4 q`, `${ESC}]0;title\x07`, `${ESC}[3;4H`, `${ESC}[?1049l`]) {
    assert.equal(droppedTailRemainder(`${SHOW}${kept}`), kept, JSON.stringify(kept));
    // Through the guard: the next frame hides the cursor, so the show is dropped and the rest goes out ahead of it.
    const h = harness();
    assert.equal(h.g.push(`x${SHOW}${kept}`), 'x', JSON.stringify(kept));
    assert.equal(h.g.push(`${HIDE}${ESC}[26;3H${SHOW}`), `${kept}${HIDE}${ESC}[26;3H`, JSON.stringify(kept));
  }
  assert.equal(droppedTailRemainder(SHOW), '');
  assert.equal(droppedTailRemainder(`${SHOW}${SYNC_END}`), '');
});

test('ai-explorer 5cd801d: holdShow:false never withholds a show but still keeps the cursor steady', () => {
  const h = harness({ holdShow: false });
  assert.equal(h.g.push(`${HIDE}${ESC}[26;2Hx${SHOW}${ESC}[0 q${SYNC_END}`), `${HIDE}${ESC}[26;2Hx${SHOW}${ESC}[2 q${SYNC_END}`);
  assert.equal(h.timers.length, 0);
  assert.equal(harness().g.push(`x${SHOW}`), 'x', 'held by default');
});

// --- 5. write queue ---------------------------------------------------------------------------------------

function queue(hidden = false) {
  const writes = [], scheduled = [], timers = [];
  const state = { hidden };
  const q = new WriteQueue({
    write: (data, done) => writes.push({ data, done }),
    isHidden: () => state.hidden,
    schedule: fn => { const handle = { fn }; scheduled.push(handle); return handle; },
    cancel: handle => { const i = scheduled.indexOf(handle); if (i >= 0) scheduled.splice(i, 1); },
    setTimer: (fn, ms) => { const handle = { fn, ms }; timers.push(handle); return handle; },
    clearTimer: handle => { const i = timers.indexOf(handle); if (i >= 0) timers.splice(i, 1); },
  });
  const frame = () => scheduled.shift()?.fn();
  return { q, writes, scheduled, timers, state, frame };
}

test('ai-explorer WriteQueue: a small output is written at once, as it came', () => {
  const t = queue();
  t.q.enqueue('hello');
  assert.deepEqual(t.writes.map(w => w.data), ['hello']);
  assert.equal(t.timers.length, 1, 'a watchdog waits for the completion callback');
  assert.equal(t.timers[0].ms, STALL_MS);
  t.writes[0].done();
  assert.equal(t.timers.length, 0);
  assert.equal(t.scheduled.length, 0, 'nothing left to schedule');
});

test('ai-explorer WriteQueue: a big output goes out in 64 KB pieces, each one only after xterm took the one before', () => {
  assert.equal(MAX_WRITE_CHARS, 64000);
  const t = queue();
  const text = 'x'.repeat(150_000);
  t.q.enqueue(text);
  assert.deepEqual(t.writes.map(w => w.data.length), [64000], 'the first piece goes at once');
  t.q.enqueue('');                       // nothing
  assert.equal(t.writes.length, 1, 'no second piece before the callback');
  t.frame();
  assert.equal(t.writes.length, 1, 'no frame is waiting yet');
  t.writes[0].done();
  assert.equal(t.scheduled.length, 1, 'the next piece waits for a frame, not for a loop');
  assert.equal(t.writes.length, 1);
  t.frame();
  assert.deepEqual(t.writes.map(w => w.data.length), [64000, 64000]);
  t.writes[1].done(); t.frame();
  assert.deepEqual(t.writes.map(w => w.data.length), [64000, 64000, 22000]);
  t.writes[2].done();
  assert.equal(t.writes.map(w => w.data).join(''), text);
  assert.equal(t.scheduled.length, 0);
});

test('ai-explorer WriteQueue: output that arrives while a write is in flight waits its turn, in order', () => {
  const t = queue();
  t.q.enqueue('one');
  t.q.enqueue('two'); t.q.enqueue('three');
  assert.deepEqual(t.writes.map(w => w.data), ['one']);
  t.writes[0].done();
  t.frame();
  assert.deepEqual(t.writes.map(w => w.data), ['one', 'twothree']);
});

test('ai-explorer safeChunkLength: never splits a surrogate pair', () => {
  assert.equal(safeChunkLength('abc', 10), 3);
  assert.equal(safeChunkLength('abcdef', 4), 4);
  assert.equal(safeChunkLength('abc😀d', 4), 3, 'the pair starts at index 3 and ends at 4');
  const t = queue();
  t.q.enqueue('a'.repeat(63_999) + '😀' + 'b');
  assert.equal(t.writes[0].data.length, 63_999);
  t.writes[0].done(); t.frame();
  assert.equal(t.writes[1].data, '😀b');
});

test('WriteQueue: a hidden document gets everything in one write, with no pieces and no waiting', () => {
  const t = queue(true);
  t.q.enqueue('y'.repeat(200_000));
  assert.deepEqual(t.writes.map(w => w.data.length), [200_000]);
  t.q.enqueue('more');
  assert.deepEqual(t.writes.map(w => w.data.length), [200_000, 4], 'not gated on the first write');
  assert.equal(t.scheduled.length, 0);
  // Hidden while a piece is in flight: what is waiting goes out as soon as the window hides.
  const u = queue();
  u.q.enqueue('a'.repeat(100_000));
  assert.equal(u.writes.length, 1);
  u.state.hidden = true;
  u.q.drainHidden();
  assert.deepEqual(u.writes.map(w => w.data.length), [64000, 36000]);
  u.state.hidden = false;
  u.q.drainHidden();
  assert.equal(u.writes.length, 2, 'drainHidden does nothing for a visible document');
});

test('WriteQueue: a completion callback that never comes does not freeze the output for good; a late one is ignored', () => {
  const t = queue();
  t.q.enqueue('a'.repeat(70_000));
  assert.equal(t.writes.length, 1);
  t.timers[0].fn();                       // the watchdog gives up on write 1
  assert.equal(t.scheduled.length, 1);
  t.frame();
  assert.deepEqual(t.writes.map(w => w.data.length), [64000, 6000]);
  t.q.enqueue('c');
  t.writes[0].done();                     // write 1 answers after all: it must not open the gate for write 2
  t.frame();
  assert.equal(t.writes.length, 2, 'write 2 is still in flight');
  t.writes[1].done(); t.frame();
  assert.equal(t.writes[2].data, 'c');
});

test('WriteQueue: dispose drops what is waiting and ignores later output', () => {
  const t = queue();
  t.q.enqueue('a'.repeat(100_000));
  t.q.dispose();
  assert.equal(t.timers.length, 0);
  t.writes[0].done();
  t.frame();
  t.q.enqueue('late');
  assert.equal(t.writes.length, 1);
  assert.equal(t.q.pendingLength, 0);
});

// --- 6. resize --------------------------------------------------------------------------------------------

function resizer({ measured = { cols: 100, rows: 30 }, ready = true } = {}) {
  const timers = [], sent = [], applied = [];
  const state = { measured, ready, failSend: false };
  const r = new PtyResizer({
    measure: () => state.measured,
    apply: d => applied.push({ ...d }),
    isReady: () => state.ready,
    send: d => { sent.push({ ...d }); return state.failSend ? Promise.reject(new Error('x')) : undefined; },
    setTimer: (fn, ms) => { const handle = { fn, ms }; timers.push(handle); return handle; },
    clearTimer: handle => { const i = timers.indexOf(handle); if (i >= 0) timers.splice(i, 1); },
  });
  const fire = () => timers.shift()?.fn();
  return { r, timers, sent, applied, state, fire };
}

test('ai-explorer slotResizer: a burst of size changes is one measurement after 150 ms, then one check after 600 ms', () => {
  const t = resizer();
  t.r.schedule(); t.r.schedule(); t.r.schedule();
  assert.equal(t.timers.length, 1, 'each change restarts the same timer');
  assert.equal(t.timers[0].ms, RESIZE_DEBOUNCE_MS);
  assert.equal(RESIZE_DEBOUNCE_MS, 150);
  t.fire();
  assert.deepEqual(t.applied, [{ cols: 100, rows: 30 }]);
  assert.deepEqual(t.sent, [{ cols: 100, rows: 30 }]);
  assert.equal(t.timers.length, 1);
  assert.equal(t.timers[0].ms, RESIZE_VERIFY_MS);
  assert.equal(RESIZE_VERIFY_MS, 600);
  t.fire();                               // the check re-measures after the layout settled
  t.fire();
  assert.equal(t.sent.length, 1, 'same size: nothing more is sent');
  assert.equal(t.timers.length, 0, 'and no further check');
  t.state.measured = { cols: 90, rows: 30 };
  t.r.schedule(); t.fire();
  assert.deepEqual(t.sent.at(-1), { cols: 90, rows: 30 });
});

test('ai-explorer slotResizer: slivers and unmeasurable cells are ignored — xterm is not shrunk to them either', () => {
  for (const measured of [{ cols: 9, rows: 24 }, { cols: 80, rows: 2 }, { cols: 2, rows: 1 }, { cols: NaN, rows: 24 }, null, undefined]) {
    const t = resizer();
    t.state.measured = measured;         // set after creation: an undefined option would take the default
    t.r.schedule(); t.fire();
    assert.equal(t.applied.length + t.sent.length + t.timers.length, 0, JSON.stringify(measured));
  }
  assert.deepEqual(plain(usableDims({ cols: 10, rows: 3 })), { cols: 10, rows: 3 });
  assert.equal(usableDims({ cols: 10, rows: 2 }), null);
  assert.equal(usableDims({ cols: 9, rows: 3 }), null);
});

test('resize: before the PTY exists xterm is fitted locally only; the size pty_create got is not sent again', () => {
  const t = resizer({ ready: false });
  t.r.flushNow();
  assert.deepEqual(t.applied, [{ cols: 100, rows: 30 }]);
  assert.equal(t.sent.length, 0);
  t.r.markSent({ cols: 100, rows: 30 });
  t.state.ready = true;
  t.r.flushNow();
  assert.equal(t.sent.length, 0, 'the PTY was created at this size');
  t.state.measured = { cols: 120, rows: 30 };
  t.r.flushNow();
  assert.deepEqual(t.sent, [{ cols: 120, rows: 30 }], 'a size that changed during pty_create goes out right away');
});

test('resize: a failed pty_resize is sent again next time, and dispose stops everything', async () => {
  const t = resizer();
  t.state.failSend = true;
  t.r.flushNow();
  await new Promise(resolve => setImmediate(resolve));
  t.state.failSend = false;
  t.r.flushNow();
  assert.equal(t.sent.length, 2);
  t.r.dispose();
  t.r.schedule(); t.r.flushNow();
  assert.equal(t.timers.length, 0);
  assert.equal(t.sent.length, 2);
});

test('the PTY is created at a usable measured size, else the xterm size, else 80x24', () => {
  assert.deepEqual(plain(initialPtySize({ cols: 132, rows: 40 }, { cols: 80, rows: 24 })), { cols: 132, rows: 40 });
  assert.deepEqual(plain(initialPtySize(undefined, { cols: 100, rows: 30 })), { cols: 100, rows: 30 });
  assert.deepEqual(plain(initialPtySize({ cols: 2, rows: 1 }, { cols: 100, rows: 30 })), { cols: 100, rows: 30 });
  assert.deepEqual(plain(initialPtySize({ cols: NaN, rows: NaN }, { cols: 5, rows: 1 })), { cols: 80, rows: 24 });
});

// --- 7. OSC 52 --------------------------------------------------------------------------------------------

test('ai-explorer osc52: copies are decoded (Korean too), reads and malformed payloads are refused', () => {
  const b64 = s => Buffer.from(s, 'utf8').toString('base64');
  assert.equal(parseOsc52CopyPayload(`c;${b64('hello')}`), 'hello');
  assert.equal(parseOsc52CopyPayload(`c;${b64('정렬 기능 테스트')}`), '정렬 기능 테스트');
  assert.equal(parseOsc52CopyPayload(`p;${b64('primary')}`), 'primary', 'any selection target');
  assert.equal(parseOsc52CopyPayload('c;?'), null, 'a read request is refused');
  assert.equal(parseOsc52CopyPayload('c;'), null);
  assert.equal(parseOsc52CopyPayload('nosemicolon'), null);
  assert.equal(parseOsc52CopyPayload('c;not-valid-base64!!!'), null);
  assert.equal(parseOsc52CopyPayload('c;/w=='), null, 'invalid UTF-8 is not pasted in as garbage');
});

// --- 9. Ctrl letter ---------------------------------------------------------------------------------------

const key = (k, mods = {}) => ({ key: k, code: mods.code ?? (k.length === 1 ? 'Key' + k.toUpperCase() : k), ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, ...mods });
const ctx = { aiCli: false, hasSelection: false };

test('ai-explorer d1c03a7: the Ctrl letter is the typed Latin letter; the physical key only decides when the key is not Latin', () => {
  assert.equal(ctrlLetter(key('c')), 'c');
  assert.equal(ctrlLetter(key('ㅊ', { code: 'KeyC' })), 'c', 'Korean IME');
  assert.equal(ctrlLetter(key('С', { code: 'KeyC' })), 'c', 'Cyrillic');
  // Dvorak: the physical C key types J, the physical J key types C.
  assert.equal(ctrlLetter(key('j', { code: 'KeyC' })), 'j');
  assert.equal(ctrlLetter(key('c', { code: 'KeyJ' })), 'c');
  assert.equal(ctrlLetter(key('1', { code: 'Digit1' })), '');
  assert.deepEqual(plain(keyAction(key('j', { code: 'KeyC' }), ctx)), { send: win32.WIN32_CTRL_J }, 'Ctrl+J, not a copy or interrupt');
  assert.deepEqual(plain(keyAction(key('c', { code: 'KeyJ' }), ctx)), { send: '\x03' });
  assert.deepEqual(plain(keyAction(key('c', { code: 'KeyJ' }), { aiCli: true, hasSelection: true })), { copy: true });
  assert.deepEqual(plain(keyAction(key('w', { code: 'Comma' }), ctx)), { send: '\x17' }, 'Ctrl+W goes to the program');
  assert.deepEqual(plain(keyAction(key('ㅍ', { code: 'KeyV' }), ctx)), { paste: true });
});

// --- 8. WebGL pool ----------------------------------------------------------------------------------------

test('ai-explorer gpuPool: the most recently shown terminals keep WebGL, a shown one is never taken from', () => {
  const { MAX_GPU, takeGpu, leaveGpu } = load('gpuPool.ts');
  assert.equal(MAX_GPU, 8);
  const dropped = [];
  const shown = new Set([0]);
  const users = Array.from({ length: MAX_GPU + 3 }, (_, i) => ({ isShown: () => shown.has(i), dropGpu: () => dropped.push(i) }));
  for (let i = 0; i < MAX_GPU; i++) takeGpu(users[i]);
  assert.deepEqual(dropped, []);
  takeGpu(users[1]);                      // shown again: now the most recent
  takeGpu(users[MAX_GPU]);
  assert.deepEqual(dropped, [2]);         // user 0 is on screen, so the oldest hidden one gives up its context
  leaveGpu(users[3]);                     // closed
  takeGpu(users[MAX_GPU + 1]);
  assert.deepEqual(dropped, [2]);
  takeGpu(users[MAX_GPU + 2]);
  assert.deepEqual(dropped, [2, 4]);
  users.forEach(leaveGpu);
});

// --- 4. Esc release ---------------------------------------------------------------------------------------

function fakeWindow() {
  const listeners = new Map();
  return {
    addEventListener: (type, fn) => { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
    removeEventListener: (type, fn) => { listeners.set(type, (listeners.get(type) ?? []).filter(f => f !== fn)); },
    fire: (type, ev = {}) => [...(listeners.get(type) ?? [])].forEach(fn => fn(ev)),
    count: () => [...listeners.values()].reduce((n, list) => n + list.length, 0),
  };
}

test('ai-explorer escRelease: the keyboard goes back when Esc is released, not while it repeats', () => {
  const w = fakeWindow(), back = [];
  onEscRelease(() => back.push(1), w);
  w.fire('keydown', { key: 'Escape' }); w.fire('keydown', { key: 'Escape' });
  w.fire('keyup', { key: 'a' });
  assert.equal(back.length, 0);
  w.fire('keyup', { key: 'Escape' }); w.fire('keyup', { key: 'Escape' });
  assert.equal(back.length, 1);
  assert.equal(w.count(), 0, 'every listener is removed');
});

test('ai-explorer escRelease: a click or leaving the window before the release cancels it; typing does not', () => {
  let w = fakeWindow(), back = [];
  onEscRelease(() => back.push(1), w);
  w.fire('pointerdown');
  w.fire('keyup', { key: 'Escape' });
  assert.equal(back.length, 0);
  assert.equal(w.count(), 0);
  w = fakeWindow();
  onEscRelease(() => back.push(2), w);
  w.fire('keydown', { key: 'x' });
  w.fire('keyup', { key: 'Escape' });
  assert.deepEqual(back, [2]);
  w = fakeWindow();
  onEscRelease(() => back.push(3), w);
  w.fire('blur');
  w.fire('keyup', { key: 'Escape' });
  assert.deepEqual(back, [2]);
});

// The "+" menu: Esc closes it and the keyboard returns to the active terminal; a mouse-opened menu focuses
// its item without the keyboard outline (script focus after a click looks like keyboard focus to Chromium
// until some mouse focus has happened — commit 662471f).
function tabMenu() {
  const listeners = {}, releases = [], calls = [], escClosed = [];
  const cli = require('./helpers/hookFixture.cjs').loadPure('../../../library/cmd-lib/src/lib/resolveShell.ts');
  const document = {
    body: {}, activeElement: {}, addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: type => { delete listeners[type]; },
  };
  const f = fixture('../../../library/cmd-lib/src/components/TerminalTabs.tsx', {
    './Terminal': { default: 'terminal' }, '../lib/resolveShell': cli, '../lib/escRelease': { onEscRelease: fn => releases.push(fn) },
  }, { document });
  const host = f.render({ theme: 'dark', initialCli: 'cmd', resolveCli: () => ({}) });
  f.useComponent(find(host, n => typeof n.type === 'function' && n.type.name === 'AddTabMenu').type);
  let tree = f.render({ onPick() {}, onEscClosed: () => escClosed.push(1) });
  const items = () => Array.from(find(tree, n => n.props?.role === 'menu').props.children);
  // Hands the items a fake element each (the fixture renders no DOM), recording how they are focused.
  const elements = [];
  const attach = () => items().forEach((item, i) => {
    elements[i] = { focus: options => calls.push({ i, options }), blur: () => calls.push({ i, blur: true }) };
    item.props.ref(elements[i]);
  });
  return { f, document, listeners, releases, calls, escClosed, attach, items, elements, get tree() { return tree; }, set tree(v) { tree = v; } };
}

test('the "+" menu focuses its item without the keyboard outline when it was opened with the mouse, and normally otherwise', async () => {
  for (const [detail, expectVisible] of [[1, false], [0, true]]) {
    const m = tabMenu();
    const trigger = m.tree.props.children[0];
    assert.equal(trigger.props['aria-haspopup'], 'menu');
    trigger.props.onClick({ detail });
    m.tree = await m.f.settle();
    m.attach();
    m.items()[1].props.onFocus();         // moves the active item, which focuses it from script
    m.tree = await m.f.settle();
    assert.equal(m.calls.length, 1);
    if (expectVisible) assert.equal(m.calls[0].options, undefined, 'keyboard: the usual focus');
    else assert.equal(m.calls[0].options.focusVisible, false, 'mouse: no keyboard outline');
    // Any key in the menu makes the next focus a keyboard one.
    m.attach();
    m.items()[1].props.onKeyDown?.({});
    find(m.tree, n => n.props?.role === 'menu').props.onKeyDown({ key: 'ArrowUp', nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation() {} });
    m.tree = await m.f.settle();
    assert.equal(m.calls.at(-1).options, undefined, 'after an arrow key the focus is a keyboard focus');
    m.f.unmount();
  }
});

test('a key pressed in a mouse-opened "+" menu shows the focus outline even when the active item does not change (Home on the first item, a letter)', async () => {
  for (const key of ['Home', 'a']) {
    const m = tabMenu();
    m.tree.props.children[0].props.onClick({ detail: 1 });        // mouse: the first item is active
    m.tree = await m.f.settle();
    m.attach();
    m.items()[1].props.onFocus();                                    // re-run the focus effect on item 0 while the mouse flag is set
    m.tree = await m.f.settle();
    m.items()[0].props.onFocus();
    m.tree = await m.f.settle();
    assert.equal(m.calls.at(-1).options.focusVisible, false);
    m.calls.length = 0;
    m.document.activeElement = m.elements[0];                        // item 0 holds focus (without the outline)
    const event = { key, nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation() {} };
    find(m.tree, n => n.props?.role === 'menu').props.onKeyDown(event);
    m.tree = await m.f.settle();
    assert.deepEqual(m.calls.map(c => c.blur ? 'blur' : c.options === undefined ? 'focus' : 'hidden-focus'), ['blur', 'focus'], key);
    // Focus somewhere else (nothing to reveal): no needless blur.
    m.calls.length = 0;
    m.document.activeElement = {};
    find(m.tree, n => n.props?.role === 'menu').props.onKeyDown(event);
    assert.equal(m.calls.filter(c => c.blur).length, 0);
    m.f.unmount();
  }
});

test('Esc closes the "+" menu with the button focused, and gives the keyboard to the terminal when Esc is released', async () => {
  const m = tabMenu();
  const trigger = m.tree.props.children[0];
  trigger.props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} });
  m.tree = await m.f.settle();
  const focused = [];
  find(m.tree, n => n.props?.role === 'menu').props.ref.current = { contains: () => true };
  m.tree.props.children[0].props.ref.current = { focus: () => focused.push('trigger') };
  const esc = { key: 'Escape', prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} };
  m.listeners.keydown(esc);
  assert.ok(esc.prevented);
  assert.deepEqual(focused, ['trigger'], 'the button holds focus while Esc repeats');
  assert.equal(m.releases.length, 1);
  assert.equal(m.escClosed.length, 0, 'not on keydown');
  m.releases[0]();
  assert.equal(m.escClosed.length, 1, 'on release');
  m.tree = await m.f.settle();
  assert.equal(find(m.tree, n => n.props?.role === 'menu'), null);
  m.f.unmount();
});

// --- input modality (pointer vs keyboard focus) -----------------------------------------------------------

test('script focus is a pointer focus only after a pointer press; any key press takes it back (Tab users keep their outline)', () => {
  const w = fakeWindow();
  const m = createInputModality(w);
  assert.equal(m.isPointer(), false, 'before any mouse focus Chromium too treats script focus as keyboard focus');
  w.fire('pointerdown');
  assert.equal(m.isPointer(), true);
  w.fire('keydown', { key: 'Tab' });
  assert.equal(m.isPointer(), false);
  w.fire('pointerdown'); w.fire('pointerdown');
  assert.equal(m.isPointer(), true);
  m.dispose();
  assert.equal(w.count(), 0);
});

// --- wiring in the components -----------------------------------------------------------------------------

test('Terminal.tsx wires the ported pieces', () => {
  const terminal = fs.readFileSync(path.join(components, 'Terminal.tsx'), 'utf8');
  // 1. the PTY is created at a size measured synchronously just before, not at whatever the rAF fit left
  const create = terminal.indexOf('await invoke("pty_create"');
  assert.ok(create > 0);
  assert.ok(terminal.indexOf('initialPtySize(') > 0 && terminal.indexOf('initialPtySize(') < create);
  assert.ok(terminal.indexOf('fitAddon.proposeDimensions()') < create);
  assert.match(terminal, /cols: size\.cols,\s+rows: size\.rows,/);
  assert.doesNotMatch(terminal, /term\.cols \|\| 80/);
  // 2. codex pastes are encoded and sent as input; everything else is a bracketed paste. term.paste appears once.
  assert.match(terminal, /if \(cli !== "codex"\) \{ term\.paste\(text\); return; \}/);
  assert.match(terminal, /const data = encodePasteForCodex\(text\);[\s\S]{0,120}writeToPty\(data\);/);
  assert.equal((terminal.match(/term\.paste\(text\)/g) ?? []).length, 1);
  assert.equal((terminal.match(/pasteText\(/g) ?? []).length, 2, 'the file-path paste and the text paste');
  // 3. claude tabs do not hold the cursor show
  assert.match(terminal, /holdShow: cli !== "claude"/);
  // 5. output reaches xterm through the write queue with the completion callback
  assert.match(terminal, /new DataBuffer\(\(chunk\) => \{\s+if \(disposed\) return;\s+writeQueue\.enqueue\(chunk\);/);
  assert.match(terminal, /term\.write\(chunk, done\)/);
  assert.match(terminal, /writeQueue\.dispose\(\);/);
  // 6. the observer debounces; no per-frame pty_resize; the only pty_resize is the resizer's send
  assert.match(terminal, /new ResizeObserver\(\(\) => resizer\.schedule\(\)\)/);
  assert.doesNotMatch(terminal, /requestAnimationFrame\(\(\) => fit\(\)\)/);
  assert.equal((terminal.match(/"pty_resize"/g) ?? []).length, 1);
  assert.match(terminal, /resizer\.dispose\(\);/);
  // 7. OSC 52 copies only (a read request parses to null and is refused)
  assert.match(terminal, /registerOscHandler\(52, \(data\) => \{\s+const text = parseOsc52CopyPayload\(data\);\s+if \(text === null\) return false;\s+return navigator\.clipboard\.writeText\(text\)/);
  // 8. WebGL: pool, DOM fallback on context loss or no WebGL2, release on close
  assert.match(terminal, /import \{ WebglAddon \} from "@xterm\/addon-webgl";/);
  assert.match(terminal, /addon\.onContextLoss\(\(\) => \{[\s\S]{0,200}dropWebgl\(\);/);
  assert.match(terminal, /takeGpu\(gpuUser\)/);
  assert.match(terminal, /gpuLosses >= GPU_MAX_LOSSES \|\| Date\.now\(\) < gpuRetryAt/);
  assert.match(terminal, /leaveGpu\(gpuUser\);\s+dropWebgl\(\);/);
  assert.match(terminal, /measure: \(\) => \{ ensureGpu\(\); return fitAddon\.proposeDimensions\(\); \}/);
  // 9. the clipboard shortcuts use the Ctrl letter, not the physical key
  assert.match(terminal, /const letter = ctrlLetter\(ev\);/);
  assert.doesNotMatch(terminal, /ev\.code === "Key[CV]"/);
  // 10. mouse-driven script focus carries focusVisible:false (through ProxyInput's pointer option)
  assert.match(terminal, /proxyInputRef\.current\?\.focus\(\{ pointer: true \}\)/);
  assert.doesNotMatch(terminal, /proxy\.focus\(\{ pointer: true \}\)/, 'the redirect asks whether the last input was a pointer');
  assert.match(terminal, /const pointer = lastInputWasPointer\(\);\s+requestAnimationFrame\(\(\) => proxy\.focus\(\{ pointer \}\)\);/);
  assert.match(terminal, /trackInputModality\(\);/);
  // a codex paste that the backend refuses (queue full) is reported through the same notice as any refused write
  assert.match(terminal, /const writeToPty = \(data: string\) => \{\s+if \(!ptyReadyRef\.current\) \{ pendingInput\.push\(data\); return; \}\s+invoke\("pty_write", \{ id, data \}\)\.catch\(reportWriteError\);/);
  assert.match(terminal, /if \(!String\(err\)\.startsWith\("input-backlog"\)\) return;/);
  assert.match(fs.readFileSync(path.resolve(__dirname, lib + 'ProxyInput.ts'), 'utf8'), /\{ preventScroll: true, focusVisible: false \} as FocusOptions/);
  // the exit notice goes through the same pipe so it cannot overtake queued output
  assert.match(terminal, /dataBuffer\.push\(cursorGuard\.flush\(\) \+ "\\r\\n\\x1b\[90m\[프로세스가 종료되었습니다\]/);
});

test('the terminal packages are declared where the app resolves them (cmd-lib), with xterm 5.5 compatible versions', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../library/cmd-lib/package.json'), 'utf8'));
  assert.equal(pkg.dependencies['@xterm/xterm'], '^5.5.0');
  assert.equal(pkg.dependencies['@xterm/addon-webgl'], '^0.18.0', '0.18 pairs with xterm 5.5 (0.19 needs xterm 6)');
  const lock = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../library/cmd-lib/package-lock.json'), 'utf8'));
  assert.equal(lock.packages['node_modules/@xterm/addon-webgl'].version, '0.18.0');
  const appLock = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package-lock.json'), 'utf8'));
  assert.equal(appLock.packages['../library/cmd-lib'].dependencies['@xterm/addon-webgl'], '^0.18.0');
});
