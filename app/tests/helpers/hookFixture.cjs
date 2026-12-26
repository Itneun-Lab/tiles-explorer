const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

exports.fixture = function fixture(file, imports = {}, globals = {}) {
  const slots = [], pending = [];
  let cursor = 0, dirty = false;
  const hooks = {
    lazy: load => ({ load }),
    // No real reconciler here, so memo can't do a props comparison — just
    // unwrap to the plain component function so it stays directly callable.
    memo: Component => Component,
    Suspense: 'suspense',
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], next => {
        const value = typeof next === 'function' ? next(slots[i]) : next;
        if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true; }
      }];
    },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useId() { const i = cursor++; return slots[i] ??= `:id${i}:`; },
    useEffect(fn, deps = []) {
      const i = cursor++, old = slots[i];
      if (!old || deps.some((value, index) => !Object.is(value, old.deps[index]))) {
        pending.push(() => { old?.cleanup?.(); slots[i] = { deps, fn, cleanup: fn() }; });
      }
    },
    useMemo(fn, deps) {
      const i = cursor++, old = slots[i];
      if (!old || deps.some((value, index) => !Object.is(value, old.deps[index]))) slots[i] = { deps, value: fn() };
      return slots[i].value;
    },
    useCallback(fn, deps) { return hooks.useMemo(() => fn, deps); },
  };
  hooks.useSyncExternalStore = (subscribe, getSnapshot) => {
    const [, refresh] = hooks.useState(0);
    hooks.useEffect(() => subscribe(() => refresh(value => value + 1)), [subscribe, getSnapshot]);
    return getSnapshot();
  };
  // This harness has no browser paint phase; layout effects use the same queue.
  hooks.useLayoutEffect = hooks.useEffect;
  hooks.Fragment = 'fragment';
  hooks.default = hooks;
  const jsx = (type, props, key) => ({ type, props, key });
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, {
    exports, setTimeout, clearTimeout, console, ...globals,
    require(name) {
      if (name === 'react') return hooks;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: hooks.Fragment };
      if (name in imports) return imports[name];
      throw Error(`Unexpected import: ${name}`);
    },
  });
  let props, tree;
  let component = exports.default;
  function render(next = props, beforeEffects) {
    props = next; cursor = 0; dirty = false;
    tree = component(props);
    beforeEffects?.(tree);
    pending.splice(0).forEach(fn => fn());
    return tree;
  }
  return {
    defaultComponent: exports.default,
    exports,
    render,
    useComponent(fn) { component = fn; slots.length = 0; cursor = 0; },
    replay() { slots.filter(slot => slot?.fn).forEach(slot => { slot.cleanup?.(); slot.cleanup = slot.fn(); }); },
    unmount() { slots.filter(slot => slot?.fn).forEach(slot => slot.cleanup?.()); },
    async settle() {
      for (let i = 0; i < 12; i++) { await new Promise(resolve => setImmediate(resolve)); if (dirty) render(); }
      return tree;
    },
  };
};
exports.find = function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) { const match = exports.find(child, predicate); if (match) return match; }
    return null;
  }
  if (predicate(node)) return node;
  for (const child of [].concat(node.props?.children ?? [])) {
    const match = exports.find(child, predicate); if (match) return match;
  }
  return null;
};
/** Like loadPure, for a module that uses globals such as fetch (given here, e.g. a test's stub). */
exports.loadWith = function loadWith(file, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, AbortController, ...globals });
  return exports;
};
exports.loadPure = function loadPure(file) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports });
  return exports;
};
