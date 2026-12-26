const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const src = file => path.resolve(__dirname, '../../library/file-explorer-lib/src/components', file);

/** Load Dialog.tsx with a minimal hooks runtime: effects run immediately (and can be torn down). */
function loadDialog(doc) {
  const effects = [], cleanups = [];
  const react = {
    useEffect: fn => effects.push(fn),
    useLayoutEffect: fn => effects.push(fn),
    useState: initial => [initial, () => {}],
    useRef: initial => ({ current: initial }),
  };
  const jsx = (type, props) => ({ type, props });
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(src('Dialog.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    exports, document: doc, Node: { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 },
    // The focus-origin helper as after a key: the browser decides (focus-origin.test.cjs covers the mouse case).
    require: name => name === 'react' ? react : name === '../lib/focusOrigin' ? { lastInputOrigin: () => 'keyboard', focusVisibility: () => ({}) } : { jsx, jsxs: jsx },
  });
  return {
    exports,
    mount() { while (effects.length) { const c = effects.shift()(); if (c) cleanups.push(c); } },
    unmount() { while (cleanups.length) cleanups.pop()(); },
  };
}

function fakeDocument(activeElement) {
  const listeners = [];
  return {
    activeElement,
    addEventListener: (type, fn) => listeners.push({ type, fn }),
    removeEventListener: (type, fn) => { const i = listeners.findIndex(l => l.fn === fn); if (i >= 0) listeners.splice(i, 1); },
    press(key) {
      const event = {
        key, stopped: false, prevented: false,
        stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; },
        preventDefault() { this.prevented = true; },
      };
      for (const l of [...listeners]) { if (l.type === 'keydown' && !event.stopped) l.fn(event); }
      return event;
    },
    count: () => listeners.length,
  };
}

function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const hit = find(child, predicate);
    if (hit) return hit;
  }
  return null;
}

test('only the topmost popup receives Escape, and the event does not leak', () => {
  const doc = fakeDocument(null);
  const lower = [], upper = [];
  const a = loadDialog(doc);
  // Both popups share one module instance in the app; emulate with one loaded module.
  a.exports.useEscape(() => lower.push('lower'));
  a.mount();
  a.exports.useEscape(() => upper.push('upper'));
  a.mount();
  const event = doc.press('Escape');
  assert.deepEqual(upper, ['upper']);
  assert.deepEqual(lower, []);
  assert.equal(event.stopped, true);
  assert.equal(event.prevented, true);
  doc.press('a');
  assert.deepEqual(upper, ['upper']);
  a.unmount();
  assert.equal(doc.count(), 0);
});

test('properties dialog: dialog semantics, Escape/OK close, keys stay inside, focus moves in and returns', () => {
  const calls = [];
  const list = { focus() { calls.push('list'); } };
  const origin = { isConnected: true, focus() { calls.push('origin'); }, closest: () => ({ querySelector: () => list }) };
  const doc = fakeDocument(origin);
  const d = loadDialog(doc);
  let closed = 0;
  const tree = d.exports.PropertiesDialog({ icon: null, title: 'a.txt', children: null, onCancel: () => closed++ });
  // react runtime stub keeps ref objects per call; wire the panel ref to a fake element.
  const panel = find(tree, n => n.props?.role === 'dialog');
  assert.equal(panel.props['aria-modal'], 'true');
  assert.match(panel.props['aria-label'], /a\.txt/);
  const ok = find(tree, n => n.type === 'button' && n.props.children === '확인');
  assert.equal(ok.props['data-autofocus'], true);
  panel.props.ref.current = { querySelector: selector => selector === '[data-autofocus]' ? { focus() { calls.push('ok'); } } : null, focus() {} };
  d.mount();
  assert.equal(calls[0], 'ok');

  // Escape closes it (and nothing else sees it).
  const esc = doc.press('Escape');
  assert.equal(closed, 1);
  assert.equal(esc.stopped, true);

  // Enter on the OK button must not reach the file list's handler under the overlay.
  let stopped = 0;
  tree.props.onKeyDown({ key: 'Enter', stopPropagation: () => stopped++ });
  assert.equal(stopped, 1);
  ok.props.onClick();
  assert.equal(closed, 2);

  // Closing hands focus back to the origin, or the list when the origin vanished.
  d.unmount();
  assert.equal(calls.at(-1), 'origin');
});

test('modal Tab key cycles inside the dialog', () => {
  const doc = fakeDocument(null);
  const d = loadDialog(doc);
  const tree = d.exports.PropertiesDialog({ icon: null, title: 't', children: null, onCancel() {} });
  const focused = [];
  const first = { focus: () => focused.push('first') }, last = { focus: () => focused.push('last') };
  const root = { querySelectorAll: () => [first, last], contains: () => true };
  const press = (active, shiftKey) => {
    doc.activeElement = active;
    let prevented = false;
    tree.props.onKeyDown({ key: 'Tab', shiftKey, currentTarget: root, stopPropagation() {}, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  assert.equal(press(last, false), true);
  assert.equal(press(first, true), true);
  assert.deepEqual(focused, ['first', 'last']);
  // Between its own controls the browser moves the focus.
  const middle = { focus() {} };
  root.querySelectorAll = () => [first, middle, last];
  assert.equal(press(middle, false), false);
  assert.equal(press(middle, true), false);
  // The window itself (a click on its text) is not one of its controls: Tab takes the first control after
  // it, and Shift+Tab, with none before it, the last — the browser would have left the window.
  const panel = { compareDocumentPosition: () => 4 | 16 }; // each control follows it, inside it
  focused.length = 0;
  assert.equal(press(panel, false), true);
  assert.equal(press(panel, true), true);
  assert.deepEqual(focused, ['first', 'last']);
});

/** A dialog's action row of fake buttons: `closest` walks button → row → dialog, focus is recorded. */
function actionRow(names, disabled = []) {
  const focused = [];
  const dialog = { getAttribute: name => name === 'role' ? 'dialog' : null, closest: () => null, querySelector: sel => sel === '.fe-modal-actions' ? row : null };
  const row = { selectors: [], querySelectorAll(sel) { this.selectors.push(sel); return buttons.filter(b => !disabled.includes(b.name)); } };
  const buttons = names.map(name => {
    const button = { name, focus: () => focused.push(name) };
    button.closest = sel => sel === 'button' ? button : sel === '.fe-modal-actions' ? row : sel === '[role="dialog"]' ? dialog : null;
    return button;
  });
  return { focused, dialog, row, buttons, button: name => buttons.find(b => b.name === name) };
}

/** Press a key on `target` through the dialog's backdrop handler; reports what it did. */
function pressOn(tree, key, target, mods = {}) {
  const event = { key, target, ...mods, stopped: false, prevented: false,
    stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
  tree.props.onKeyDown(event);
  return event;
}

test('delete confirmation: ←/→ move between 취소 and 영구 삭제, wrapping; Enter is left to the chosen button', () => {
  const d = loadDialog(fakeDocument(null));
  const tree = d.exports.ConfirmDialog({ title: '영구 삭제', body: 'a.txt', confirmLabel: '영구 삭제', danger: true, onConfirm() {}, onCancel() {} });
  const ui = actionRow(['취소', '영구 삭제']);
  const right = pressOn(tree, 'ArrowRight', ui.button('취소'));
  assert.equal(right.prevented, true);
  assert.equal(right.stopped, true);
  assert.deepEqual(ui.focused, ['영구 삭제']);
  pressOn(tree, 'ArrowRight', ui.button('영구 삭제'));
  pressOn(tree, 'ArrowLeft', ui.button('취소'));
  pressOn(tree, 'ArrowUp', ui.button('영구 삭제'));
  pressOn(tree, 'ArrowDown', ui.button('취소'));
  assert.deepEqual(ui.focused, ['영구 삭제', '취소', '영구 삭제', '취소', '영구 삭제']);
  // Disabled buttons are skipped, not landed on.
  assert.ok(ui.row.selectors.every(sel => /:disabled/.test(sel)));
  // Enter is not an arrow: the browser presses whichever button now has the focus.
  const enter = pressOn(tree, 'Enter', ui.button('영구 삭제'));
  assert.equal(enter.prevented, false);
  assert.equal(enter.stopped, true);
  assert.equal(ui.focused.length, 5);
});

test('arrow keys leave chords, text fields, lone buttons and buttons outside the row alone', () => {
  const d = loadDialog(fakeDocument(null));
  const tree = d.exports.ConfirmDialog({ title: '휴지통으로 이동', body: 'a.txt', onConfirm() {}, onCancel() {} });
  const ui = actionRow(['취소', '휴지통으로 이동']);
  for (const mods of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
    assert.equal(pressOn(tree, 'ArrowRight', ui.button('취소'), mods).prevented, false);
  }
  // A text field (the credential dialog's user name) keeps its caret movement.
  const input = { closest: () => null, getAttribute: () => null };
  assert.equal(pressOn(tree, 'ArrowLeft', input).prevented, false);
  // A button that is not in the action row (the properties window's ✕).
  const close = { closest: sel => sel === 'button' ? close : null, focus() { ui.focused.push('✕'); } };
  assert.equal(pressOn(tree, 'ArrowRight', close).prevented, false);
  // One enabled button (취소 while connecting is disabled, or the copy window): nowhere to go.
  const lone = actionRow(['취소', '연결'], ['연결']);
  assert.equal(pressOn(tree, 'ArrowRight', lone.button('취소')).prevented, false);
  assert.deepEqual([...ui.focused, ...lone.focused], []);
});

test('from the window itself, → and ↓ take the first button and ← and ↑ the last; the conflict list moves too', () => {
  const d = loadDialog(fakeDocument(null));
  const tree = d.exports.ConflictDialog({ count: 2, sampleName: 'a.txt', onChoose() {}, onCancel() {} });
  const ui = actionRow(['둘 다 유지', '교체', '건너뛰기', '취소']);
  pressOn(tree, 'ArrowDown', ui.dialog);
  pressOn(tree, 'ArrowUp', ui.dialog);
  pressOn(tree, 'ArrowDown', ui.button('둘 다 유지'));
  pressOn(tree, 'ArrowUp', ui.button('둘 다 유지'));
  pressOn(tree, 'ArrowDown', ui.button('취소'));
  assert.deepEqual(ui.focused, ['둘 다 유지', '취소', '교체', '취소', '둘 다 유지']);
  // The conflict choices are a vertical stack in the same action row the arrows read.
  const actions = find(tree, n => typeof n.props?.className === 'string' && n.props.className.includes('fe-modal-actions'));
  assert.match(actions.props.className, /fe-modal-actions-stack/);
});

test('the keyboard choice shows on filled buttons: an outside ring that beats the host button rule', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/explorer.css'), 'utf8');
  const rule = css.match(/\.fe-modal-actions \.fe-modal-btn:focus-visible \{([^}]*)\}/);
  assert.ok(rule, 'focus ring rule for dialog buttons');
  assert.match(rule[1], /outline:\s*2px solid var\(--w-accent\)/);
  assert.match(rule[1], /outline-offset:\s*2px/);
});

test('Alt+Enter opens properties without touching selection; closing never clears it', () => {
  const source = fs.readFileSync(src('FileList.tsx'), 'utf8');
  const altEnter = source.match(/if \(e\.altKey && e\.key === 'Enter'\) \{[\s\S]*?\n    \}/)[0];
  assert.match(altEnter, /setPropertiesEntry\(selArr\[0\]\)/);
  assert.doesNotMatch(altEnter, /setSelected|setLastSelected|setSelCursor/);
  const close = source.match(/const closeProperties = useCallback\([^;]*;/)[0];
  assert.match(close, /setPropertiesEntry\(null\)/);
  assert.doesNotMatch(close, /setSelected/);
  assert.match(source, /<PropertiesDialog[\s\S]*?onCancel=\{closeProperties\}/);
  assert.doesNotMatch(source, /className="fe-props-overlay"/);
});

