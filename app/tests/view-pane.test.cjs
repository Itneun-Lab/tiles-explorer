// Dependency-free hook harness: exercises ViewPane's path/effect transitions.
// Lazy viewers and IPC are boundaries; the production component is transpiled unchanged.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

test('internal TS video navigation preserves the viewer; external text is reclassified', async () => {
  const slots = [];
  let cursor = 0, pending = [], dirty = false, lazyId = 0;
  const requests = [];
  const react = {
    lazy: () => ({ lazyId: lazyId++ }),
    Suspense: 'suspense',
    useRef(value) {
      const i = cursor++;
      return slots[i] ??= { current: value };
    },
    useState(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], next => {
        next = typeof next === 'function' ? next(slots[i]) : next;
        if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true; }
      }];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const old = slots[i];
      if (!old || deps.some((v, j) => !Object.is(v, old.deps[j]))) {
        pending.push(() => {
          old?.cleanup?.();
          slots[i] = { deps, cleanup: fn() };
        });
      }
    },
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const output = ts.transpileModule(fs.readFileSync(
    path.join(__dirname, '../src/panes/ViewPane.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(output, {
    exports,
    require(name) {
      if (name === 'react') return react;
      if (name === 'file-explorer-lib') return { resolveDropPaths: async () => [], isFileDrag: () => true };
      if (name === '../components/DocumentGate') return { default: 'document-gate' };
      if (name === '../../../library/file-domain/formats') {
        const formatExports = {};
        vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../../library/file-domain/formats.ts'), 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.CommonJS },
        }).outputText, { exports: formatExports });
        return formatExports;
      }
      if (name === './viewerSession') {
        const sessionExports = {};
        vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/panes/viewerSession.ts'), 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.CommonJS },
        }).outputText, { exports: sessionExports });
        return sessionExports;
      }
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === '../state/uiprefs') return { fixedCoord: x => x };
      if (name === '../components/PaneMenu') return { default: 'menu' };
      if (name === '@tauri-apps/api/core') return {
        convertFileSrc: p => p,
        invoke: async () => ({ content: 'const x = 1;', encoding: 'utf-8', truncated: false }),
      };
      throw new Error(`Unexpected import: ${name}`);
    },
    fetch: async p => {
      requests.push(p);
      const bytes = new Uint8Array(564);
      if (!p.endsWith('source.ts')) bytes[0] = bytes[188] = bytes[376] = 0x47;
      return { arrayBuffer: async () => bytes.buffer };
    },
    Uint8Array,
  });
  let pane = { id: 'view', path: 'C:\\clips\\first.ts' };
  let tree;
  const findVideo = node => {
    if (!node || typeof node !== 'object') return null;
    if (node.type?.lazyId === 0) return node;
    const children = node.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) {
      const result = findVideo(child);
      if (result) return result;
    }
    return null;
  };
  const render = () => {
    cursor = 0; pending = []; dirty = false;
    tree = exports.default({ pane, theme: 'light', onReconfigure() {},
      onSetPath: (_, p) => { pane = { ...pane, path: p }; },
    });
    pending.forEach(fn => fn());
  };
  const settle = async () => {
    for (let i = 0; i < 8; i++) {
      if (dirty) render();
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  render(); await settle();
  const first = findVideo(tree);
  assert.ok(first);
  first.props.onCurrentFileChange('C:\\clips\\second.ts');
  render();
  assert.ok(findVideo(tree), 'video must stay mounted during navigation');
  await settle();
  assert.equal(findVideo(tree).key, first.key);
  assert.equal(findVideo(tree).props.initialFile, first.props.initialFile);
  assert.equal(requests.length, 1, 'internal navigation must not restart classification');
  findVideo(tree).props.onCurrentFileChange('C:\\clips\\photo.png');
  render(); await settle();
  assert.equal(findVideo(tree).key, first.key, 'moving from video to photo preserves the mixed-media session');
  assert.equal(findVideo(tree).props.initialFile, first.props.initialFile);
  pane = { ...pane, path: 'C:\\clips\\source.ts' };
  render(); await settle();
  assert.equal(findVideo(tree), null);
  assert.equal(requests.length, 2, 'external replacement must classify the new file');
  first.props.onCurrentFileChange('C:\\clips\\late.ts');
  assert.equal(pane.path, 'C:\\clips\\source.ts', 'old viewer callbacks must not overwrite the external selection');
});
