const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Terminal input and output filters ported from ai-explorer-web (2026-11-25): the IME echo filter,
// Windows console key events, the codex scrollback filter and the cursor guard. The cases marked
// "ai-explorer" are its vitest cases rewritten for node:test.
const lib = '../../library/cmd-lib/src/lib/';
function load(file, modules = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, lib + file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, require: name => modules[name], setTimeout, clearTimeout });
  return exports;
}
const win32 = load('win32Input.ts');
const { keyAction, SPECIAL_KEYS } = load('keyInput.ts', { './win32Input': win32 });
const { CommitDeduper } = load('commitDeduper.ts');
const { Csi3JStripper } = load('scrollbackGuard.ts');
const { CursorGuard, steadyStyle } = load('cursorGuard.ts');
const ESC = String.fromCharCode(27);

test('ai-explorer: CommitDeduper drops one IME echo right after a commit, and nothing typed for real', () => {
  const d = new CommitDeduper(100);
  d.committed('능', 1000);
  assert.equal(d.isEcho('능', 1004), true);
  assert.equal(d.isEcho('능', 1008), false, 'only one echo per commit');
  d.committed('하', 1000);
  d.keydown();
  assert.equal(d.isEcho('하', 1050), false, '"하하" typed for real');
  d.committed('하', 2000);
  assert.equal(d.isEcho('다', 2005), false, 'other text');
  d.committed('하', 3000);
  assert.equal(d.isEcho('하', 3200), false, 'outside the window');
});

test('ai-explorer: win32 key sequences are keydown+keyup pairs in ConPTY win32-input-mode', () => {
  assert.equal(win32.win32KeySequence({ vk: 74, scanCode: 36, ch: 10, modifiers: win32.CTRL_PRESSED }), `${ESC}[74;36;10;1;8;1_${ESC}[74;36;10;0;8;1_`);
  assert.equal(win32.WIN32_CTRL_J, `${ESC}[74;36;10;1;8;1_${ESC}[74;36;10;0;8;1_`);
  assert.equal(win32.WIN32_SHIFT_ENTER, `${ESC}[13;28;13;1;16;1_${ESC}[13;28;13;0;16;1_`);
  assert.equal(win32.WIN32_ESCAPE, `${ESC}[27;1;27;1;0;1_${ESC}[27;1;27;0;0;1_`);
  assert.equal(win32.CTRL_PRESSED, 0x0008);
  assert.equal(win32.SHIFT_PRESSED, 0x0010);
});

const key = (k, mods = {}) => ({ key: k, code: mods.code ?? (k.length === 1 ? 'Key' + k.toUpperCase() : k), ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods });
const shell = { aiCli: false, hasSelection: false }, ai = { aiCli: true, hasSelection: false };
// Values made in the test context have another Object prototype; compare their content.
const plain = value => JSON.parse(JSON.stringify(value));
const sent = action => (action && 'send' in action ? action.send : action);

test('Esc and Ctrl+J go as console key events; Shift+Enter is a newline in AI tabs only', () => {
  assert.equal(sent(keyAction(key('Escape'), shell)), win32.WIN32_ESCAPE);
  assert.equal(sent(keyAction(key('Escape', { shiftKey: true }), ai)), win32.WIN32_ESCAPE);
  assert.equal(sent(keyAction(key('j', { ctrlKey: true }), shell)), win32.WIN32_CTRL_J);
  // IME on: the key is a jamo, the physical key still says J.
  assert.equal(sent(keyAction(key('ㅓ', { ctrlKey: true, code: 'KeyJ' }), ai)), win32.WIN32_CTRL_J);
  assert.equal(sent(keyAction(key('Enter', { shiftKey: true }), ai)), win32.WIN32_CTRL_J);
  assert.equal(sent(keyAction(key('Enter', { shiftKey: true }), shell)), '\r');
  assert.equal(sent(keyAction(key('Enter'), ai)), '\r');
});

test('the earlier key rules stay as they were', () => {
  // Host shortcuts with Ctrl/Alt/Meta never leak a special key into the terminal.
  assert.equal(keyAction(key('Tab', { ctrlKey: true }), shell), null);
  assert.equal(keyAction(key('F1', { altKey: true }), ai), null);
  assert.equal(keyAction(key('ArrowLeft', { altKey: true, shiftKey: true }), ai), null);
  assert.equal(keyAction(key('Enter', { altKey: true }), ai), null);
  assert.equal(keyAction(key('Enter', { ctrlKey: true }), ai), null);
  assert.equal(keyAction(key('1', { ctrlKey: true, code: 'Digit1' }), ai), null);
  // Ctrl+C copies a selection (always with Shift), otherwise interrupts.
  assert.deepEqual(plain(keyAction(key('c', { ctrlKey: true }), shell)), { send: '\x03' });
  assert.deepEqual(plain(keyAction(key('c', { ctrlKey: true }), { aiCli: true, hasSelection: true })), { copy: true });
  assert.deepEqual(plain(keyAction(key('C', { ctrlKey: true, shiftKey: true }), ai)), { copy: true });
  assert.deepEqual(plain(keyAction(key('ㅊ', { ctrlKey: true, code: 'KeyC' }), shell)), { send: '\x03' });
  // Paste: Ctrl+V, Ctrl+Shift+V, Shift+Insert. Insert alone is a key.
  assert.deepEqual(plain(keyAction(key('v', { ctrlKey: true }), ai)), { paste: true });
  assert.deepEqual(plain(keyAction(key('V', { ctrlKey: true, shiftKey: true }), ai)), { paste: true });
  assert.deepEqual(plain(keyAction(key('Insert', { shiftKey: true }), ai)), { paste: true });
  assert.equal(sent(keyAction(key('Insert'), ai)), '\x1b[2~');
  // Other control letters, reverse tab, plain special keys and function keys.
  assert.equal(sent(keyAction(key('a', { ctrlKey: true }), shell)), '\x01');
  assert.equal(sent(keyAction(key('z', { ctrlKey: true }), shell)), '\x1a');
  assert.equal(sent(keyAction(key('Tab', { shiftKey: true }), ai)), '\x1b[Z');
  for (const [name, bytes] of Object.entries({ Enter: '\r', Backspace: '\x7f', Tab: '\t', ArrowUp: '\x1b[A', Home: '\x1b[1~', Delete: '\x1b[3~', PageDown: '\x1b[6~', F1: '\x1bOP', F5: '\x1b[15~', F12: '\x1b[24~' })) {
    assert.equal(sent(keyAction(key(name), shell)), bytes, name);
    assert.equal(SPECIAL_KEYS[name], bytes);
  }
  // Shift with a special key (other than Tab/Enter) sends the key.
  assert.equal(sent(keyAction(key('ArrowUp', { shiftKey: true }), shell)), '\x1b[A');
  // Characters are left to the input event.
  assert.equal(keyAction(key('a'), shell), null);
  assert.equal(keyAction(key('A', { shiftKey: true }), shell), null);
  assert.equal(keyAction(key('Process', { code: 'KeyA' }), ai), null);
});

test('ai-explorer: Csi3JStripper removes only ESC[3J, also when it is split across chunks', () => {
  const SEQ = `${ESC}[3J`;
  assert.equal(new Csi3JStripper().push(`${ESC}[2J${SEQ}hello`), `${ESC}[2Jhello`);
  assert.equal(new Csi3JStripper().push(`a${SEQ}b${SEQ}c`), 'abc');
  for (let cut = 1; cut < SEQ.length; cut++) {
    const f = new Csi3JStripper();
    assert.equal(f.push(`x${SEQ.slice(0, cut)}`) + f.push(`${SEQ.slice(cut)}y`), 'xy', `cut at ${cut}`);
  }
  const f = new Csi3JStripper();
  assert.equal(f.push(`a${ESC}[3`) + f.push('mb'), `a${ESC}[3mb`, 'a held prefix of another sequence comes back intact');
  const other = `${ESC}[H${ESC}[2J${ESC}[K${ESC}[38;2;1;2;3mtext`;
  assert.equal(new Csi3JStripper().push(other), other);
  const g = new Csi3JStripper();
  assert.equal(g.push(`ab${ESC}`), 'ab');
  assert.equal(g.push('[K'), `${ESC}[K`);
});

const SHOW = `${ESC}[?25h`, HIDE = `${ESC}[?25l`, SYNC_END = `${ESC}[?2026l`;
function harness(blink = false) {
  const timers = [], emitted = [];
  let next = 1;
  const g = new CursorGuard({
    blinkAllowed: () => blink, emit: t => emitted.push(t), holdMs: 40,
    schedule: (fn, ms) => { const id = next++; timers.push({ id, fn, ms }); return id; },
    cancel: h => { const i = timers.findIndex(t => t.id === h); if (i >= 0) timers.splice(i, 1); },
  });
  return { g, emitted, timers, fire: () => timers.shift()?.fn() };
}

test('ai-explorer: CursorGuard holds a trailing show-cursor and drops it when the next frame hides the cursor', () => {
  let h = harness();
  assert.equal(h.g.push(`${HIDE}${ESC}[26;2Hx${SHOW}${ESC}[0 q${SYNC_END}`), `${HIDE}${ESC}[26;2Hx`);
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 40);
  h.fire();
  assert.deepEqual(h.emitted, [`${SHOW}${ESC}[2 q${SYNC_END}`]);
  h = harness();
  h.g.push(`A${SHOW}${ESC}[0 q`);
  // The cursor style that rode along in frame A's tail (steady block, from `ESC[0 q`) is state and still goes out, ahead of the hide.
  assert.equal(h.g.push(`${HIDE}${ESC}[26;3H${SHOW}`), `${ESC}[2 q${HIDE}${ESC}[26;3H`, 'frame A show never reaches xterm');
  assert.equal(h.timers.length, 1);
  h.fire();
  assert.deepEqual(h.emitted, [SHOW]);
  h = harness();
  h.g.push(`prompt> ${SHOW}`);
  assert.equal(h.g.push('typed'), `${SHOW}typed`, 'a continuation that never hides keeps the show');
  h.fire();
  assert.deepEqual(h.emitted, []);
  h = harness();
  assert.equal(h.g.push(`${SHOW}hello`), `${SHOW}hello`, 'a show followed by text is not held');
  assert.equal(h.timers.length, 0);
});

test('ai-explorer: CursorGuard reassembles split sequences, flushes, disposes', () => {
  let h = harness();
  assert.equal(h.g.push(`body${ESC}[?25`), 'body');
  assert.equal(h.g.push('h'), '');
  h.fire();
  assert.deepEqual(h.emitted, [SHOW]);
  h = harness();
  h.g.push(`x${SHOW}`);
  assert.equal(h.g.flush(), SHOW);
  assert.equal(h.timers.length, 0);
  h = harness();
  h.g.push(`x${SHOW}`);
  h.g.dispose();
  assert.equal(h.timers.length, 0);
  h.fire();
  assert.deepEqual(h.emitted, []);
});

test('ai-explorer: CursorGuard keeps the cursor steady (blink off) and passes a show back at the settled cell', () => {
  assert.equal(harness(false).g.push(`${ESC}[0 q${ESC}[1 q${ESC}[2 q${ESC}[3 q${ESC}[4 q${ESC}[5 q${ESC}[6 q${ESC}[ qtext`),
    `${ESC}[2 q${ESC}[2 q${ESC}[2 q${ESC}[4 q${ESC}[4 q${ESC}[6 q${ESC}[6 q${ESC}[2 qtext`);
  assert.equal(harness(true).g.push(`${ESC}[0 q${ESC}[5 qtext`), `${ESC}[0 q${ESC}[5 qtext`);
  assert.deepEqual(['', '0', '1', '2', '3', '5', '6'].map(steadyStyle), [2, 2, 2, 2, 4, 6, 6]);
  const frame = glyph => `${HIDE}${ESC}[22;1H${glyph}${ESC}[25;3H${SHOW}`;
  let h = harness();
  assert.equal(h.g.push(frame('·')), `${HIDE}${ESC}[22;1H·${ESC}[25;3H`);
  h.fire();
  assert.equal(h.g.push(frame('✢')), frame('✢'), 'claude spinner: the composer cursor does not blank');
  assert.equal(h.timers.length, 0);
  h = harness();
  h.g.push(`${HIDE}${ESC}[25;3H${SHOW}`);
  h.fire();
  h.g.push(`${HIDE}${ESC}[27;1H${SHOW}`);
  h.g.push(`${HIDE}${ESC}[25;3H${SHOW}`);
  assert.equal(h.g.push(`${HIDE}${ESC}[27;1H${SHOW}`), `${HIDE}${ESC}[27;1H`, 'a dropped show is not the settled cell');
});

test('the terminal wires the filters in order and only codex drops ESC[3J', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../library/cmd-lib/src/components/Terminal.tsx'), 'utf8');
  assert.match(source, /cli === "codex" \? new Csi3JStripper\(\) : null/);
  assert.match(source, /cursorGuard\.push\(scrollbackGuard \? scrollbackGuard\.push\(data\) : data\)/);
  assert.match(source, /emit: \(tail\) => \{ if \(!disposed\) dataBuffer\.push\(tail\); \}/);
  assert.match(source, /pushOutput\(ev\.payload\)/);
  assert.match(source, /cursorGuard\.dispose\(\);/);
  assert.match(source, /aiCli: cli \? CLI_META\[cli\]\.ai : false/);
  assert.match(fs.readFileSync(path.resolve(__dirname, '../../library/cmd-lib/src/components/TerminalTabs.tsx'), 'utf8'), /cli=\{tab\.cli\}/);
});

// DataBuffer with a fake clock: animation frames and timers fire only when the test says so.
function dataBuffer(visibility = 'visible') {
  const frames = new Map(), timers = new Map(), listeners = {};
  let next = 1;
  const document = { visibilityState: visibility, addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: type => { delete listeners[type]; } };
  const globals = {
    document,
    requestAnimationFrame: fn => { const id = next++; frames.set(id, fn); return id; }, cancelAnimationFrame: id => frames.delete(id),
    setTimeout: (fn, ms) => { const id = next++; timers.set(id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id),
  };
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, lib + 'DataBuffer.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, ...globals });
  const written = [];
  const buffer = new exports.DataBuffer(chunk => written.push(chunk));
  const run = map => { const [[id, entry]] = map; map.delete(id); (entry.fn ?? entry)(); };
  return { buffer, written, frames, timers, document, listeners, frame: () => run(frames), timer: () => run(timers) };
}

test('terminal output is written once per animation frame, joined', () => {
  const t = dataBuffer();
  t.buffer.push('a'); t.buffer.push('b'); t.buffer.push('c');
  assert.equal(t.frames.size, 1);
  assert.equal(t.timers.size, 1);
  assert.equal(t.timers.values().next().value.ms, 250);
  t.frame();
  assert.deepEqual(t.written, ['abc']);
  assert.equal(t.timers.size, 0, 'the frame cancels the fallback timer');
});

test('when animation frames stop (a window wrongly taken as covered), output still arrives within 250 ms', () => {
  const t = dataBuffer();
  t.buffer.push('stalled');
  t.timer();
  assert.deepEqual(t.written, ['stalled']);
  assert.equal(t.frames.size, 0, 'the timer cancels the frame');
  t.buffer.push('next');
  assert.equal(t.frames.size, 1);
  assert.equal(t.timers.size, 1);
});

test('while the page is hidden, output is written as it comes instead of piling up', () => {
  const t = dataBuffer('visible');
  t.buffer.push('before');
  t.document.visibilityState = 'hidden';
  t.listeners.visibilitychange();
  assert.deepEqual(t.written, ['before'], 'hiding writes what was waiting');
  for (let i = 0; i < 5; i++) t.buffer.push(String(i));
  assert.deepEqual(t.written, ['before', '0', '1', '2', '3', '4']);
  assert.equal(t.frames.size + t.timers.size, 0, 'nothing waits for a frame that will not come');
});

test('dispose drops what is waiting and stops both schedules', () => {
  const t = dataBuffer();
  t.buffer.push('late');
  t.buffer.dispose();
  assert.equal(t.frames.size + t.timers.size, 0);
  assert.equal(t.listeners.visibilitychange, undefined);
  assert.deepEqual(t.written, []);
});

test('the cursor guard check stays fast on runs of title, link and colour-reset sequences', () => {
  // ai-explorer's pattern backtracked exponentially here. 25 repeats are sized so that pattern takes
  // about a second (title 0.77 s, colour reset 1.3 s, measured 2026-11-25) and the test fails rather
  // than hangs; a few more and it would run for minutes. Fixed: well under 1 ms.
  const ST = ESC + '\\';
  const runs = [`${ESC}]0;title${ST}`, `${ESC}(B${ESC}[m`, `${ESC}]8;;file:///C:/a.txt${ST}a.txt${ESC}]8;;${ST} `, `${ESC}]0;t\x07`];
  for (const run of runs) {
    const h = harness();
    const started = process.hrtime.bigint();
    assert.equal(h.g.push(`${SHOW}${run.repeat(25)}x`), `${SHOW}${run.repeat(25)}x`, 'followed by text: not held');
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 50, `${JSON.stringify(run)} x25 took ${ms.toFixed(1)} ms`);
  }
  // The same sequences with nothing printable after them are still recognised and held.
  for (const tail of [`${ESC}]0;title${ST}`, `${ESC}]0;title\x07`, `${ESC}(B${ESC}[m`, `${ESC}(0`, `${ESC})A`, `${ESC}7${ESC}[?2026l\r`]) {
    const h = harness();
    assert.equal(h.g.push(`x${SHOW}${tail}`), 'x', JSON.stringify(tail));
    assert.equal(h.timers.length, 1);
  }
  // An OSC whose body holds a bare ESC is not taken as control-only (the show goes out at once).
  const h = harness();
  assert.equal(h.g.push(`x${SHOW}${ESC}]0;a${ESC}b\x07`), `x${SHOW}${ESC}]0;a${ESC}b\x07`);
});
