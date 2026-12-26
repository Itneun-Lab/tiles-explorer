// Highlighted code in the markdown / text viewer must be readable in every theme: each token colour is
// compared with the background it is drawn on (WCAG contrast ratio).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
if (process.env.NATIVE_QA_ISOLATED !== '1') throw Error('Use a disposable WebView2 profile for this functional test');
const port = Number(process.env.NATIVE_CDP_PORT ?? 9258);
let target;
for (let i = 0; i < 100 && !target; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page' && x.title === 'tiles-explorer'); } catch {}
  if (!target) await new Promise(resolve => setTimeout(resolve, 100));
}
if (!target) throw Error('No isolated native WebView target');
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
let id = 0; const pending = new Map();
socket.addEventListener('message', ({ data }) => { const message = JSON.parse(data), request = pending.get(message.id); if (!request) return; pending.delete(message.id); message.error ? request.reject(Error(message.error.message)) : request.resolve(message.result); });
const command = (method, params = {}) => new Promise((resolve, reject) => { const next = ++id; pending.set(next, { resolve, reject }); socket.send(JSON.stringify({ id: next, method, params })); });
const evaluate = async expression => { const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.result?.description ?? result.exceptionDetails.text); return result.result.value; };
const wait = async expression => { for (let i = 0; i < 100; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error(`Timeout: ${expression}`); };

const work = mkdtempSync(join(tmpdir(), 'tiles-code-contrast-'));
const fence = '```';
const markdown = join(work, 'guide.md');
writeFileSync(markdown, [
  '# 코드 예시', '', '문장 안의 `inline code` 와 일반 글.', '',
  `${fence}ts`, '// comment line', 'export async function load(path: string): Promise<number> {', '  const value = await read(`${path}/data.json`);',
  '  if (value === null || value.length > 10) return 0x1f;', '  return new Map<string, number>([["a", 1]]).size;', '}', 'class Box<T> extends Base implements Shape { static readonly kind = "box"; }', fence, '',
  `${fence}python`, '# comment', '@decorator', 'def total(items: list[int]) -> int:', '    """docstring"""', '    return sum(x * 2 for x in items if x is not None) + len("text")', fence, '',
  `${fence}json`, '{ "name": "tiles", "count": 3, "ok": true, "none": null }', fence, '',
  `${fence}bash`, '#!/bin/bash', 'for f in *.txt; do echo "$f" | grep -c "x" >> out.log; done', 'export PATH=$HOME/bin:$PATH', fence, '',
  `${fence}html`, '<!-- note --><div class="box" id="main"><a href="#top">link</a></div>', fence, '',
  `${fence}css`, '.box > a:hover { color: #ff0000; margin: 0 4px !important; }', '@media (min-width: 600px) { #main { display: none; } }', fence, '',
  `${fence}diff`, '- removed line', '+ added line', fence, '',
  `${fence}`, 'plain block without a language', fence, '',
].join('\n'));
const code = join(work, 'sample.rs');
writeFileSync(code, ['// comment', 'use std::collections::HashMap;', '#[derive(Debug)]', 'pub struct Item<\'a> { name: &\'a str, count: u32 }',
  'fn main() { let mut map: HashMap<String, i32> = HashMap::new(); map.insert("a".to_string(), 1); println!("{:?}", map); }'].join('\n'));
const cell = (id, path, colStart) => ({ id, type: 'view', path, rowStart: 0, colStart, rowSpan: 1, colSpan: 1 });
const seed = JSON.stringify({ version: 1, activeTabId: 't0', recent: [], nextTabId: 1, tabs: [
  { id: 't0', name: '문서', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [cell('p0', markdown, 0), cell('p1', code, 1)], nextPaneId: 2 } }] });

// Lowest contrast among the pieces of code text, each against the first opaque background behind it.
const measure = `(() => {
  const parse = value => { const m = value.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
  const luminance = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const background = el => { const layers = []; for (let node = el; node; node = node.parentElement) { const c = parse(getComputedStyle(node).backgroundColor); if (c.a > 0) { layers.push(c); if (c.a >= 1) break; } }
    let base = { r: 255, g: 255, b: 255 }; for (const c of layers.reverse()) base = { r: c.r * c.a + base.r * (1 - c.a), g: c.g * c.a + base.g * (1 - c.a), b: c.b * c.a + base.b * (1 - c.a) }; return base; };
  const results = [];
  for (const block of document.querySelectorAll('.mk-preview-body pre code, .mk-preview-body :not(pre) > code')) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const el = node.parentElement, fg = parse(getComputedStyle(el).color), bg = background(el);
      const a = luminance(fg), b = luminance(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      results.push({ ratio: Math.round(ratio * 100) / 100, cls: el.className || el.tagName.toLowerCase(), text: node.textContent.trim().slice(0, 24), color: getComputedStyle(el).color });
    }
  }
  results.sort((x, y) => x.ratio - y.ratio);
  return { pieces: results.length, blocks: document.querySelectorAll('.mk-preview-body pre code').length, tokens: document.querySelectorAll('.mk-preview-body pre code [class^="hljs-"]').length, lowest: results.slice(0, 4) };
})()`;

await command('Page.enable');
// 4.5 is the WCAG AA threshold for normal text.
const MINIMUM = 4.5;
const failures = [];
for (const theme of ['githublight', 'light', 'classic-light', 'vscode-light', 'ink', 'sumuk', 'classic-dark', 'vscode-dark']) {
  const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
  const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});localStorage.setItem('tiles-explorer:theme',${JSON.stringify(theme)});` });
  await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  await wait(`document.querySelectorAll('.mk-preview-body pre code').length >= 9 && document.querySelectorAll('.mk-preview-body pre code [class^="hljs-"]').length > 40`);
  await new Promise(resolve => setTimeout(resolve, 400));
  const applied = await evaluate(`document.documentElement.dataset.theme ?? document.querySelector('[data-theme]')?.dataset.theme`);
  const result = await evaluate(measure);
  const worst = result.lowest[0];
  const ok = applied === theme && worst.ratio >= MINIMUM;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${theme}: lowest contrast ${worst.ratio} (${result.pieces} pieces, ${result.tokens} tokens)${ok ? '' : ' — ' + result.lowest.map(item => `${item.ratio} ${item.cls} "${item.text}" ${item.color}`).join('; ')}${applied === theme ? '' : ` [theme applied: ${applied}]`}`);
  if (!ok) failures.push(theme);
}
rmSync(work, { recursive: true, force: true });
socket.close();
if (failures.length) throw Error(`code is hard to read in: ${failures.join(', ')}`);
