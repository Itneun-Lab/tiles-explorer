const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const ts = require('typescript');

// Exercise the actual player and deferred native replies without launching WebView2.
function fixture() {
  const slots = [], effects = [], queued = [], calls = [], replies = [];
  let cursor = 0, writes = 0, keyHandler, lastTree;
  const navigation = [];
  const hooks = {
    ...React,
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => { writes++; slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useCallback(fn) { cursor++; return fn; },
    useEffect(fn, deps) {
      const i = cursor++, previous = effects[i];
      if (!previous || !deps || deps.some((value, index) => !Object.is(value, previous.deps[index]))) {
        queued.push(() => {
          previous?.cleanup?.();
          effects[i] = { deps, cleanup: fn() };
        });
      }
    },
  };
  const source = fs.readFileSync(path.join(__dirname, '../../library/video-lib/src/components/VideoPlayer.tsx'), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(output, {
    exports, setTimeout, clearTimeout, URL, Blob, TextDecoder,
    fetch: async () => ({ ok: false }),
    document: { addEventListener(type, handler) { if (type === 'keydown') keyHandler = handler; }, removeEventListener(type) { if (type === 'keydown') keyHandler = undefined; } },
    window: { setTimeout, clearTimeout },
    cancelAnimationFrame() {},
    require(name) {
      if (name === 'react') return hooks;
      if (name === '../lib/seekController' || name === '../lib/seekPreferences') return require('./helpers/hookFixture.cjs').loadPure('../../../library/video-lib/src/lib/' + name.split('/').pop() + '.ts');
      if (name === '../../../document-view/popover') return { openViewerPopover() {} };
      if (name === '@tauri-apps/api/core') return {
        convertFileSrc: file => file,
        // Every command is recorded; open_with_default_app answers when the test says so.
        invoke: (command, args) => {
          calls.push({ command, args });
          return command === 'open_with_default_app'
            ? new Promise((resolve, reject) => replies.push({ args, resolve, reject }))
            : Promise.resolve();
        },
      };
      return require(name);
    },
  });
  const videos = ['A.mkv', 'B.mkv'].map(name => ({ path: `D:\\videos\\${name}`, name }));
  const walk = (node, visit) => {
    if (!node || typeof node !== 'object') return;
    visit(node);
    for (const child of React.Children.toArray(node.props?.children)) walk(child, visit);
  };
  return {
    calls,
    replies,
    navigation,
    key(key, target = { tagName: 'DIV' }, extras = {}) {
      let prevented = false;
      keyHandler({ key, target, preventDefault() { prevented = true; }, ...extras });
      return prevented;
    },
    render(index) {
      cursor = 0;
      const tree = exports.default({ videos, index, onIndexChange(next) { navigation.push(next); }, onBack() {} });
      lastTree = tree;
      tree.props.ref.current = { contains: () => true, focus() {} };
      queued.splice(0).forEach(fn => fn());
      let video;
      walk(tree, node => { if (!video && node.type === 'video') video = node; });
      return video;
    },
    /** The notice drawn over the player after the last render. */
    notice(className = 'vl-media-error') {
      let found;
      walk(lastTree, node => { if (!found && node.props?.className === className) found = node; });
      if (!found) return null;
      const text = [], buttons = [];
      walk(found, node => {
        if (node.type === 'button') buttons.push(node);
        for (const child of [].concat(node.props?.children ?? [])) if (typeof child === 'string') text.push(child);
      });
      return { text: text.join(' | '), buttons };
    },
    unmount() { effects.forEach(effect => effect?.cleanup?.()); },
    writes: () => writes,
  };
}
const unsupported = { currentTarget: { error: { code: 4 } } };
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
const converting = calls => calls.filter(call => /transcode/i.test(call.command));

test('video PageUp/PageDown navigate once, respect boundaries and protect text editing', () => {
  const f = fixture();
  f.render(0);
  assert.equal(f.key('PageUp'), true);
  assert.deepEqual(f.navigation, []);
  assert.equal(f.key('PageDown'), true);
  assert.deepEqual(f.navigation, [1]);
  f.render(1);
  f.key('PageDown');
  f.key('PageUp', { tagName: 'INPUT', type: 'range' });
  assert.deepEqual(f.navigation, [1, 0]);
  for (const target of [{tagName:'INPUT',type:'text'}, {tagName:'TEXTAREA'}, {tagName:'SELECT'}, {tagName:'DIV',isContentEditable:true}]) {
    assert.equal(f.key('PageUp', target), false);
  }
  assert.equal(f.key('PageUp', undefined, {ctrlKey:true}), false);
  assert.equal(f.key('PageUp', undefined, {defaultPrevented:true}), false);
  assert.deepEqual(f.navigation, [1, 0]);
  f.unmount();
});

test('a format WebView2 cannot play shows the notice and the default-app button, and converts nothing', () => {
  const f = fixture();
  assert.equal(f.render(0).props.src, 'D:\\videos\\A.mkv');
  assert.equal(f.notice(), null);
  f.render(0).props.onError(unsupported);
  const video = f.render(0);
  assert.equal(video.props.src, 'D:\\videos\\A.mkv', 'the original stays; no converted copy replaces it');
  const notice = f.notice();
  assert.match(notice.text, /재생할 수 없는 형식/);
  assert.equal(notice.buttons.length, 1);
  assert.equal(notice.buttons[0].props.children, '기본 앱으로 열기');
  assert.deepEqual(converting(f.calls), []);
  assert.deepEqual(f.calls, []);
  f.unmount();
});

test('the button hands the current file to the Windows default app', async () => {
  const f = fixture();
  f.render(0).props.onError(unsupported);
  f.render(0);
  f.notice().buttons[0].props.onClick();
  // The arguments come from the player's own realm: compare their content, not their prototypes.
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls)), [{ command: 'open_with_default_app', args: { path: 'D:\\videos\\A.mkv' } }]);
  f.replies[0].resolve();
  await flush();
  f.render(0);
  assert.doesNotMatch(f.notice().text, /열지 못했습니다/);
  f.unmount();
});

test('a refused open is reported in the notice, but not after the player moved to another video', async () => {
  const f = fixture();
  f.render(0).props.onError(unsupported);
  f.render(0);
  f.notice().buttons[0].props.onClick();
  f.replies[0].reject('기본 앱으로 열지 못했습니다: 연결된 프로그램이 없습니다');
  await flush();
  f.render(0);
  assert.match(f.notice().text, /연결된 프로그램이 없습니다/);

  f.notice().buttons[0].props.onClick();
  f.render(1);
  f.render(1);
  const before = f.writes();
  f.replies[1].reject('late failure of A');
  await flush();
  assert.equal(f.writes(), before, 'the late answer for A does not touch B');
  assert.equal(f.notice(), null, 'B is a different video: no notice');
  assert.equal(f.render(1).props.src, 'D:\\videos\\B.mkv');
  f.unmount();
});

test('the notice belongs to one video: the next one starts clean and a decoding error is not "unplayable"', () => {
  const f = fixture();
  f.render(0).props.onError(unsupported);
  f.render(0);
  assert.ok(f.notice());
  f.render(1);
  f.render(1);
  assert.equal(f.notice(), null);
  f.render(1).props.onError({ currentTarget: { error: { code: 3 } } });
  f.render(1);
  assert.match(f.notice().text, /디코딩 오류/);
  assert.doesNotMatch(f.notice().text, /재생할 수 없는 형식/);
  assert.equal(f.notice().buttons.length, 0);
  f.unmount();
});

// WebView2 plays only the audio of a file whose video codec it cannot decode
// (HEVC with AAC): no error 4, just a zero-size picture after loadedmetadata.
function metadata(videoWidth) {
  const target = { duration: 5, videoWidth, paused: false, pause() { this.paused = true; } };
  return { currentTarget: target };
}

test('a video with sound but no decodable picture is paused and gets the same notice', () => {
  const f = fixture();
  const event = metadata(0);
  f.render(0).props.onLoadedMetadata(event);
  assert.equal(event.currentTarget.paused, true);
  f.render(0);
  assert.match(f.notice().text, /재생할 수 없는 형식/);
  assert.deepEqual(f.calls, [], 'nothing is converted or requested');
  assert.equal(f.render(0).props.src, 'D:\\videos\\A.mkv');
  f.unmount();
});

test('a video with a decodable picture shows no notice', () => {
  const f = fixture();
  const event = metadata(1920);
  f.render(0).props.onLoadedMetadata(event);
  assert.equal(event.currentTarget.paused, false);
  f.render(0);
  assert.equal(f.notice(), null);
  assert.deepEqual(f.calls, []);
  f.unmount();
});

test('the player no longer asks the native side to convert, clean up or probe encoders', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../library/video-lib/src/components/VideoPlayer.tsx'), 'utf8');
  assert.doesNotMatch(source, /transcode|ffmpeg/i);
});
