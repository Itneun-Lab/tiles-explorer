import {createRoot} from 'react-dom/client';
import Terminal from '../../library/cmd-lib/src/components/Terminal';
import '../../library/cmd-lib/src/terminal.css';
import '../../library/_inkgreen/inkgreen-theme.css';

// Real cmd-lib Terminal components (xterm, ProxyInput, output filters) for a claude, a cmd and a codex
// tab. Only the native side is replaced: pty_create/pty_write are recorded, and `ptyOutput(id, text)`
// delivers PTY output through the same Tauri event path the Rust reader uses.
const qa = window as any;
const callbacks = new Map<number, (event: unknown) => void>();
const listeners = new Map<string, number>();
let nextCallback = 1;
qa.ptyWrites = [] as {id: string; data: string}[];
qa.ptyCreated = [] as string[];
qa.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
qa.__TAURI_INTERNALS__ = {
  transformCallback(callback: (event: unknown) => void) { const id = nextCallback++; callbacks.set(id, callback); return id; },
  unregisterCallback(id: number) { callbacks.delete(id); },
  convertFileSrc: (path: string) => path,
  async invoke(command: string, args: any = {}) {
    if (command === 'plugin:event|listen') { listeners.set(args.event, args.handler); return args.handler; }
    if (command === 'plugin:event|unlisten') return;
    if (command === 'pty_create') { qa.ptyCreated.push(args.id); return; }
    if (command === 'pty_write') { qa.ptyWrites.push({id: args.id, data: args.data}); return; }
    if (command === 'pty_resize' || command === 'pty_kill') return;
    throw Error('Native action not available in the terminal QA host: ' + command);
  },
};
qa.ptyOutput = (id: string, payload: string) => {
  const handler = listeners.get(`pty-data-${id}`);
  if (handler === undefined) throw Error('No output listener for ' + id);
  callbacks.get(handler)!({event: `pty-data-${id}`, id: handler, payload});
};

// Benchmark (TERMINAL_QA_BENCH=1): `megabytes` of output in 4 KB events, each its own task like the
// Tauri events, while frames are timed. Resolves when the marker after the last chunk is on screen.
qa.ptyBench = (id: string, megabytes: number, kind: 'text' | 'tui') => new Promise(resolve => {
  const ESC = '\x1b';
  const text = Array.from({length: 52}, (_, i) => `${String(i).padStart(4, '0')} ${'lorem ipsum dolor sit amet '.repeat(2)}\r\n`).join('');
  const tui = Array.from({length: 24}, (_, i) => `${ESC}[?25l${ESC}[${i + 1};1H${ESC}[2K${ESC}[38;5;${i}m● working ${i} ${'·'.repeat(i % 20)}${ESC}[0m${ESC}[30;3H${ESC}[?25h`).join('');
  const chunk = kind === 'text' ? text : tui;
  const count = Math.ceil(megabytes * 1e6 / chunk.length);
  const channel = new MessageChannel();
  let sent = 0, last = performance.now(), maxGap = 0, frames = 0, done = false;
  const started = performance.now();
  const frame = (now: number) => {
    frames++; maxGap = Math.max(maxGap, now - last); last = now;
    if (document.querySelector(`[data-tab=${id}] .xterm-rows`)?.textContent?.includes('END-MARKER')) {
      done = true;
      // Garbled output check (ai-explorer saw stray escape codes and mosaic glyphs from multi-MB
      // writes): every visible row may hold only what the chunks print.
      const allowed = kind === 'text' ? /^[0-9a-zA-Z  -]*$/ : /^[0-9a-zA-Z  ●·-]*$/;
      const rows = [...document.querySelectorAll(`[data-tab=${id}] .xterm-rows > div`)].map(row => row.textContent ?? '');
      const bad = rows.filter(row => !allowed.test(row));
      resolve({kind, megabytes, events: count, ms: Math.round(performance.now() - started), frames, maxFrameGapMs: Math.round(maxGap),
        rows: rows.length, garbledRows: bad.length, sample: bad.slice(0, 2)});
      return;
    }
    if (!done) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  channel.port1.onmessage = () => {
    qa.ptyOutput(id, sent < count ? chunk : `\r\nEND-MARKER\r\n`);
    if (sent++ < count) channel.port2.postMessage(0);
  };
  channel.port2.postMessage(0);
});

const tabs = [['t-claude', 'claude'], ['t-cmd', 'cmd'], ['t-codex', 'codex']] as const;
document.body.style.cssText = 'margin:0;background:#111';
createRoot(document.getElementById('root')!).render(
  <div style={{display: 'flex', gap: 8, padding: 8}}>
    {tabs.map(([id, cli]) => (
      <div key={id} data-tab={id} style={{display: 'flex', flexDirection: 'column', width: 520, height: 300}}>
        <Terminal id={id} cli={cli} theme="ink" />
      </div>
    ))}
  </div>,
);
