// Startup and freeze measurements for the real app (release exe), without touching the user's
// input, clipboard or running app: each run gets its own WebView2 profile and debug port, the
// window stays hidden, and only processes started here are stopped.
//
//   node scripts/perf-native.mjs startup [--runs 5] [--seed <layout.json>] [--fresh]
//   node scripts/perf-native.mjs freeze  [--scenario asset|commands|pty|all] [--mb 400]
//   common: --exe <path> (default app/src-tauri/target/release/tiles-explorer.exe), --out <file.json>
//
// The window (UI) thread is measured from outside with app/tests/helpers/uiThreadProbe.ps1
// (WM_NULL reply time). An IPC ping (`path_is_dir`) through the page is the second signal.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, closeSync, ftruncateSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const mode = args.shift();
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const flag = name => args.includes(name);
const exe = resolve(opt('--exe', join(root, 'app/src-tauri/target/release/tiles-explorer.exe')));
const cache = join(root, '.cache', 'perf'); mkdirSync(cache, { recursive: true });
const delay = ms => new Promise(r => setTimeout(r, ms));
const median = list => { const s = list.filter(v => typeof v === 'number').sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
if (!existsSync(exe)) throw Error(`No app executable: ${exe}`);

async function freePort() {
  const server = createServer();
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const { port } = server.address(); await new Promise(ok => server.close(ok)); return port;
}

function kill(child) {
  if (!child?.pid || child.exitCode !== null) return;
  spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
}

/** Starts the UI-thread probe for `pid`; resolves `ready` once the window was found. */
function uiProbe(pid, durationMs) {
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    join(root, 'app/tests/helpers/uiThreadProbe.ps1'), '-AppPid', String(pid), '-DurationMs', String(durationMs)],
  { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  let readyResolve; const ready = new Promise(r => { readyResolve = r; });
  child.stdout.on('data', d => { out += d; if (out.includes('READY')) readyResolve(); });
  child.stderr.on('data', d => { err += d; });
  const done = new Promise(r => child.on('exit', () => {
    readyResolve();
    const line = out.split(/\r?\n/).find(l => l.startsWith('{'));
    r(line ? JSON.parse(line) : { error: err.trim() || 'no probe result' });
  }));
  return { ready, done };
}

async function launch(profile) {
  const port = await freePort();
  const env = { ...process.env, NATIVE_QA_ISOLATED: '1', WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, WEBVIEW2_USER_DATA_FOLDER: profile, TILES_EXPLORER_NO_SETUP_WIZARD: '1' };
  const spawnedAt = Date.now();
  const child = spawn(exe, [], { cwd: root, env, windowsHide: true, stdio: 'ignore' });
  child.on('error', () => {});
  let target;
  for (let i = 0; i < 3000 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); } catch {}
    if (!target) await delay(10);
  }
  if (!target) { kill(child); throw Error('No WebView target'); }
  const targetAt = Date.now();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { socket.addEventListener('open', ok, { once: true }); socket.addEventListener('error', fail, { once: true }); });
  let id = 0; const pending = new Map();
  socket.addEventListener('message', ({ data }) => { const m = JSON.parse(data); const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.fail(Error(m.error.message)) : p.ok(m.result); });
  const command = (method, params = {}) => new Promise((ok, fail) => { const n = ++id; pending.set(n, { ok, fail }); socket.send(JSON.stringify({ id: n, method, params })); });
  const evaluate = async expression => {
    const r = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.result?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (expression, timeoutMs = 20000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) { if (await evaluate(`Boolean(${expression})`).catch(() => false)) return true; await delay(10); }
    return false;
  };
  return { child, spawnedAt, targetAt, command, evaluate, until, close: () => { try { socket.close(); } catch {} kill(child); } };
}

const TIMELINE = `(() => {
  const nav = performance.getEntriesByType('navigation')[0] || {};
  const mark = name => { const e = performance.getEntriesByName(name)[0]; return e ? Math.round(e.startTime) : null; };
  return { timeOrigin: performance.timeOrigin, responseEnd: Math.round(nav.responseEnd || 0) || null,
    domContentLoaded: Math.round(nav.domContentLoadedEventEnd || 0) || null, load: Math.round(nav.loadEventEnd || 0) || null,
    script: mark('app:script'), firstFrame: mark('app:first-frame'), firstRows: mark('explorer:first-rows'),
    resources: performance.getEntriesByType('resource').length };
})()`;

async function startup() {
  const runs = Number(opt('--runs', 5));
  const fresh = flag('--fresh');
  const seedFile = opt('--seed');
  const name = seedFile ? 'seeded' : 'default';
  const persistent = join(cache, `profile-${name}`);
  if (!fresh) {
    rmSync(persistent, { recursive: true, force: true });
    // Warm-up run: creates the profile (and writes the seeded layout) so measured runs start warm.
    const app = await launch(persistent);
    try {
      await app.until(`performance.getEntriesByName('app:first-frame').length`, 30000);
      if (seedFile) {
        // Written before the app's own scripts run: on a plain reload the page saves its current state first.
        const seed = readFileSync(resolve(seedFile), 'utf8');
        await app.command('Page.enable');
        await app.command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('perf-seeded')){sessionStorage.setItem('perf-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
        await app.command('Page.reload');
        await delay(500);
        await app.until(`performance.getEntriesByName('app:first-frame').length`, 30000);
        const panes = await app.evaluate(`document.querySelectorAll('[data-pane-id]').length`);
        if (panes < 4) throw Error(`Seeded layout did not load (${panes} panes)`);
        await delay(9000); // Chromium commits localStorage to disk after a delay (about 5 s)
      } else await delay(1500);
    } finally { app.close(); }
    await delay(1500);
  }
  const results = [];
  for (let i = 0; i < runs; i++) {
    const profile = fresh ? mkdtempSync(join(cache, 'fresh-')) : persistent;
    const app = await launch(profile);
    const probe = uiProbe(app.child.pid, 6000);
    try {
      const done = await app.until(`performance.getEntriesByName('explorer:first-rows').length || (performance.getEntriesByName('app:first-frame').length && performance.now() > 4000)`, 30000);
      const t = await app.evaluate(TIMELINE);
      t.panes = await app.evaluate(`({ panes: document.querySelectorAll('[data-pane-id]').length, tabs: document.querySelectorAll('.tab-item').length, rows: document.querySelectorAll('.fe-root [data-index],.fe-root [data-idx]').length })`);
      const run = { run: i + 1, completed: done, nativeToNavigationMs: Math.round(t.timeOrigin - app.spawnedAt), cdpTargetMs: app.targetAt - app.spawnedAt, ...t };
      delete run.timeOrigin;
      run.firstRowsFromSpawnMs = t.firstRows == null ? null : run.nativeToNavigationMs + t.firstRows;
      run.firstFrameFromSpawnMs = t.firstFrame == null ? null : run.nativeToNavigationMs + t.firstFrame;
      run.ui = await probe.done;
      results.push(run);
      console.log(JSON.stringify({ run: run.run, layout: run.panes, nav: run.nativeToNavigationMs, dcl: run.domContentLoaded, frame: run.firstFrameFromSpawnMs, rows: run.firstRowsFromSpawnMs, uiWorst: run.ui.worstMs, uiBlocked: run.ui.blockedMs }));
    } finally {
      app.close();
      await delay(1200);
      if (fresh) rmSync(profile, { recursive: true, force: true });
    }
  }
  const keys = ['nativeToNavigationMs', 'cdpTargetMs', 'responseEnd', 'domContentLoaded', 'script', 'firstFrame', 'firstRows', 'firstFrameFromSpawnMs', 'firstRowsFromSpawnMs'];
  const summary = Object.fromEntries(keys.map(k => [k, median(results.map(r => r[k]))]));
  summary.uiWorstMs = median(results.map(r => r.ui.worstMs));
  summary.uiBlockedMs = median(results.map(r => r.ui.blockedMs));
  return { mode: 'startup', layout: name, fresh, runs, summary, results };
}

async function ping(app, ms) {
  // IPC round trips through the host while something else runs (the IPC handler is on the UI thread).
  return app.evaluate(`(async () => { const end = performance.now() + ${ms}; const times = [];
    while (performance.now() < end) { const s = performance.now(); await window.__TAURI_INTERNALS__.invoke('path_is_dir', { path: 'C:\\\\' }); times.push(performance.now() - s); await new Promise(r => setTimeout(r, 20)); }
    times.sort((a, b) => a - b); return { count: times.length, worstMs: Math.round(times.at(-1) || 0), p50Ms: Math.round(times[Math.floor(times.length / 2)] || 0) }; })()`);
}

async function scenarioAsset(app) {
  const mb = Number(opt('--mb', 400));
  // --chunk <KB>: read the file as sequential Range requests of that size instead of one fetch.
  const chunkKb = Number(opt('--chunk', 0));
  // Real bytes (not a sparse file of zeros), so reading the file costs what it costs.
  const file = join(cache, `asset-${mb}mb-real.bin`);
  if (!existsSync(file)) {
    const block = Buffer.alloc(1024 * 1024); for (let i = 0; i < block.length; i++) block[i] = (i * 2654435761) >>> 24;
    const fd = openSync(file, 'w'); for (let i = 0; i < mb; i++) { block[0] = i & 255; writeFileSync(fd, block); } closeSync(fd);
  }
  await app.evaluate(`window.__assetLongTasks = []; new PerformanceObserver(l => { for (const e of l.getEntries()) window.__assetLongTasks.push(Math.round(e.duration)); }).observe({ type: 'longtask' }); true`);
  const probe = uiProbe(app.child.pid, 15000); await probe.ready;
  const url = `window.__TAURI_INTERNALS__.convertFileSrc(${JSON.stringify(file)}, 'asset')`;
  const fetched = app.evaluate(chunkKb > 0
    ? `(async () => { const s = performance.now(); const url = ${url}; const step = ${chunkKb * 1024}; const parts = []; let at = 0, total = null, statuses = new Set(), requests = 0;
        while (total === null || at < total) {
          const r = await fetch(url, { headers: { Range: 'bytes=' + at + '-' + (at + step - 1) } }); requests++; statuses.add(r.status);
          const range = r.headers.get('content-range'); if (total === null) total = range ? Number(range.split('/')[1]) : 0;
          const b = new Uint8Array(await r.arrayBuffer()); if (!b.length) break; parts.push(b); at += b.length; }
        const out = new Uint8Array(at); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
        return { mode: 'range', requests, statuses: [...statuses], bytes: out.byteLength, ms: Math.round(performance.now() - s) }; })()`
    : `(async () => { const s = performance.now(); const r = await fetch(${url}); const b = await r.arrayBuffer(); return { mode: 'whole', status: r.status, bytes: b.byteLength, ms: Math.round(performance.now() - s) }; })()`);
  await delay(100);
  const ipc = await ping(app, 4000);
  const result = { scenario: 'asset', mb, fetch: await fetched, ipcDuring: ipc, ui: await probe.done };
  result.page = await app.evaluate(`({ longTasks: window.__assetLongTasks.length, worstLongTaskMs: Math.max(0, ...window.__assetLongTasks) })`);
  return result;
}

async function scenarioCommands(app) {
  const probe = uiProbe(app.child.pid, 8000); await probe.ready;
  const timed = await app.evaluate(`(async () => {
    const run = async (cmd, payload, n) => { const t = []; for (let i = 0; i < n; i++) { const s = performance.now(); try { await window.__TAURI_INTERNALS__.invoke(cmd, payload); } catch {} t.push(performance.now() - s); } t.sort((a, b) => a - b); return { worstMs: +t.at(-1).toFixed(1), p50Ms: +t[Math.floor(n / 2)].toFixed(1) }; };
    return { device_signature: await run('device_signature', {}, 30), get_clipboard_files: await run('get_clipboard_files', {}, 30),
      get_special_folders: await run('get_special_folders', {}, 30), get_parent_path: await run('get_parent_path', { path: 'C:\\\\Windows' }, 30),
      check_elevation: await run('check_elevation', {}, 30), path_is_dir: await run('path_is_dir', { path: 'C:\\\\' }, 30) }; })()`);
  return { scenario: 'commands', invoke: timed, ui: await probe.done };
}

async function scenarioPty(app) {
  // A program that never reads its input; a large paste fills the pipe and the write blocks.
  await app.evaluate(`window.__TAURI_INTERNALS__.invoke('pty_create', { id: 'perf-stuck', initialPath: null, cols: 80, rows: 24, shell: 'powershell.exe', args: ['-NoProfile', '-Command', 'Start-Sleep 30'] })`);
  await app.evaluate(`window.__TAURI_INTERNALS__.invoke('pty_create', { id: 'perf-other', initialPath: null, cols: 80, rows: 24, shell: null, args: null })`);
  await delay(1500);
  const probe = uiProbe(app.child.pid, 8000); await probe.ready;
  const stuck = app.evaluate(`(async () => { const s = performance.now(); try { await window.__TAURI_INTERNALS__.invoke('pty_write', { id: 'perf-stuck', data: 'x'.repeat(4 * 1024 * 1024) }); return { ms: Math.round(performance.now() - s) }; } catch (e) { return { error: String(e) }; } })()`);
  await delay(300);
  const other = await app.evaluate(`(async () => { const s = performance.now(); const r = await Promise.race([window.__TAURI_INTERNALS__.invoke('pty_write', { id: 'perf-other', data: 'echo hi\\r' }).then(() => 'ok'), new Promise(r => setTimeout(() => r('timeout'), 5000))]); return { result: r, ms: Math.round(performance.now() - s) }; })()`);
  const ipc = await ping(app, 2000);
  const result = { scenario: 'pty', otherTerminalWrite: other, ipcDuring: ipc, ui: await probe.done };
  await app.evaluate(`Promise.all(['perf-stuck', 'perf-other'].map(id => window.__TAURI_INTERNALS__.invoke('pty_kill', { id }).catch(() => {}))).then(() => true)`).catch(() => {});
  result.stuckWrite = await Promise.race([stuck, delay(3000).then(() => ({ pending: true }))]);
  return result;
}

/** Opens each --files path in a viewer pane (reload with a seeded layout) and records page long
 *  tasks (the page's own main thread) plus the window thread, for --seconds after the reload. */
async function scenarioViewer(app) {
  const files = (opt('--files', '') || '').split(',').filter(Boolean).map(f => resolve(f));
  if (!files.length) throw Error('--files <a,b,...> required for the viewer scenario');
  const seconds = Number(opt('--seconds', 10));
  await app.command('Page.enable');
  const out = [];
  let previous;
  for (const file of files) {
    const pane = (id, type, path, col) => ({ id, type, path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1 });
    const seed = JSON.stringify({ version: 1, activeTabId: 't0', recent: [], nextTabId: 1, tabs: [{ id: 't0', name: 'V', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [pane('p0', 'view', file, 0), pane('p1', 'empty', '', 1)], nextPaneId: 2 } }] });
    if (previous) await app.command('Page.removeScriptToEvaluateOnNewDocument', { identifier: previous });
    ({ identifier: previous } = await app.command('Page.addScriptToEvaluateOnNewDocument', { source: `window.__longTasks=[];try{new PerformanceObserver(l=>{for(const e of l.getEntries())window.__longTasks.push({at:Math.round(e.startTime),ms:Math.round(e.duration)});}).observe({type:'longtask'});}catch{}
      if(sessionStorage.getItem('perf-seed')!==${JSON.stringify(file)}){sessionStorage.setItem('perf-seed',${JSON.stringify(file)});localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` }));
    const probe = uiProbe(app.child.pid, seconds * 1000); await probe.ready;
    await app.command('Page.reload');
    await delay(seconds * 1000);
    const page = await app.evaluate(`(() => { const t = window.__longTasks || []; const pane = document.querySelector('[data-pane-id="p0"]');
      return { longTaskCount: t.length, longTaskMs: t.reduce((s, e) => s + e.ms, 0), worstLongTaskMs: t.reduce((m, e) => Math.max(m, e.ms), 0),
        paneText: (pane?.innerText || '').replace(/\\s+/g, ' ').slice(0, 120) }; })()`).catch(error => ({ error: String(error) }));
    const r = { file: file.split(/[\\/]/).pop(), page, ui: await probe.done };
    out.push(r); console.log(JSON.stringify(r));
  }
  return { scenario: 'viewer', files: out, ui: { worstMs: Math.max(...out.map(r => r.ui.worstMs ?? 0)), blockedMs: out.reduce((s, r) => s + (r.ui.blockedMs ?? 0), 0) } };
}

async function freeze() {
  const which = opt('--scenario', 'all');
  const scenarios = { asset: scenarioAsset, commands: scenarioCommands, pty: scenarioPty, viewer: scenarioViewer };
  const list = which === 'all' ? Object.keys(scenarios) : which.split(',');
  const out = [];
  for (const key of list) {
    const profile = mkdtempSync(join(cache, 'freeze-'));
    const app = await launch(profile);
    try {
      await app.until(`performance.getEntriesByName('app:first-frame').length`, 30000);
      await delay(2000); // let startup work settle
      const r = await scenarios[key](app);
      out.push(r); console.log(JSON.stringify(r));
    } finally { app.close(); await delay(1200); rmSync(profile, { recursive: true, force: true }); }
  }
  return { mode: 'freeze', results: out };
}

/** Page-side startup detail: reloads the (seeded) page with a long-task observer installed first. */
async function pageTrace() {
  const profile = join(cache, `profile-${opt('--seed') ? 'seeded' : 'default'}`);
  if (!existsSync(profile)) throw Error('Run the startup mode first (it creates the profile)');
  const app = await launch(profile);
  try {
    await app.until(`performance.getEntriesByName('app:first-frame').length`, 30000);
    await delay(1500);
    await app.command('Page.enable');
    await app.command('Page.addScriptToEvaluateOnNewDocument', { source: `window.__longTasks=[];try{new PerformanceObserver(l=>{for(const e of l.getEntries())window.__longTasks.push({at:Math.round(e.startTime),ms:Math.round(e.duration)});}).observe({type:'longtask'});}catch{}` });
    const traces = [];
    for (let i = 0; i < Number(opt('--runs', 3)); i++) {
      await app.command('Page.reload');
      await delay(300);
      await app.until(`performance.getEntriesByName('explorer:first-rows').length || performance.now() > 5000`, 30000);
      await delay(1500);
      traces.push(await app.evaluate(`({ marks: performance.getEntriesByType('mark').map(m => [m.name, Math.round(m.startTime)]),
        longTasks: window.__longTasks, slowResources: performance.getEntriesByType('resource').filter(r => r.duration > 15).map(r => [r.name.split('/').pop().slice(0, 50), Math.round(r.startTime), Math.round(r.duration)]) })`));
      console.log(JSON.stringify(traces.at(-1)));
    }
    return { mode: 'page-trace', traces };
  } finally { app.close(); }
}

/** Evaluates --expr (awaited, JSON result) in a freshly started app: a quick probe of app behaviour. */
async function evalMode() {
  const profile = mkdtempSync(join(cache, 'eval-'));
  const app = await launch(profile);
  try {
    await app.until(`performance.getEntriesByName('app:first-frame').length`, 30000);
    const value = await app.evaluate(opt('--expr-file') ? readFileSync(resolve(opt('--expr-file')), 'utf8') : opt('--expr'));
    console.log(JSON.stringify(value));
    return { mode: 'eval', value };
  } finally { app.close(); await delay(800); rmSync(profile, { recursive: true, force: true }); }
}

const result = mode === 'eval' ? await evalMode() : mode === 'startup' ? await startup() : mode === 'freeze' ? await freeze() : mode === 'page-trace' ? await pageTrace() : (() => { throw Error('mode: startup | freeze | page-trace'); })();
result.exe = exe;
const outFile = opt('--out');
if (outFile) writeFileSync(resolve(outFile), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result.summary ?? (result.results ?? []).map(r => ({ scenario: r.scenario, ui: { worstMs: r.ui.worstMs, blockedMs: r.ui.blockedMs } }))));
process.exit(0);
