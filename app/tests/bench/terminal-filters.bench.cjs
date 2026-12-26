// Output filter cost (not part of npm test): Csi3JStripper + CursorGuard over 4 KB chunks, plus
// adversarial tails. Run: node app/tests/bench/terminal-filters.bench.cjs <repository root>
const fs = require('fs'), path = require('path'), vm = require('vm');
const ts = require(path.resolve(process.argv[2], 'app/node_modules/typescript'));
const lib = path.resolve(process.argv[2], 'library/cmd-lib/src/lib');
function load(file) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(lib, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { exports, setTimeout, clearTimeout });
  return exports;
}
const { CursorGuard } = load('cursorGuard.ts');
const { Csi3JStripper } = load('scrollbackGuard.ts');
const ESC = '\x1b';
const text = Array.from({ length: 52 }, (_, i) => `${String(i).padStart(4, '0')} ${'lorem ipsum dolor sit amet '.repeat(2)}\r\n`).join('');
const tui = Array.from({ length: 24 }, (_, i) => `${ESC}[?25l${ESC}[${i + 1};1H${ESC}[2K${ESC}[38;5;${i}m● working ${i}${ESC}[0m${ESC}[30;3H${ESC}[?25h`).join('');
function run(name, chunk, megabytes) {
  const guard = new CursorGuard({ blinkAllowed: () => false, emit() {}, schedule: () => 0, cancel() {} });
  const strip = new Csi3JStripper();
  const count = Math.ceil(megabytes * 1e6 / chunk.length);
  let out = 0, worst = 0;
  const started = process.hrtime.bigint();
  for (let i = 0; i < count; i++) {
    const t = process.hrtime.bigint();
    out += guard.push(strip.push(chunk)).length;
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    if (ms > worst) worst = ms;
  }
  const total = Number(process.hrtime.bigint() - started) / 1e6;
  console.log(`${name.padEnd(34)} ${megabytes} MB, ${count} chunks: ${total.toFixed(0)} ms (${(megabytes * 1000 / total).toFixed(0)} MB/s), worst chunk ${worst.toFixed(2)} ms`);
}
run('plain text', text, 20);
run('TUI frames', tui, 20);
// Adversarial: a show-cursor followed by title sequences ended with ST (ESC \), then text.
for (const k of [10, 16, 20, 22, 24]) {
  const chunk = `${ESC}[?25h` + `${ESC}]0;title${ESC}\\`.repeat(k) + 'x';
  const guard = new CursorGuard({ blinkAllowed: () => false, emit() {}, schedule: () => 0, cancel() {} });
  const t = process.hrtime.bigint();
  guard.push(chunk);
  console.log(`show + ${String(k).padStart(2)} OSC(ST) + text: ${(Number(process.hrtime.bigint() - t) / 1e6).toFixed(1)} ms`);
}
for (const k of [16, 20, 22, 24]) {
  const chunk = `${ESC}[?25h` + `${ESC}(B${ESC}[m`.repeat(k) + 'x';
  const guard = new CursorGuard({ blinkAllowed: () => false, emit() {}, schedule: () => 0, cancel() {} });
  const t = process.hrtime.bigint();
  guard.push(chunk);
  console.log(`show + ${String(k).padStart(2)} ESC(B ESC[m + text: ${(Number(process.hrtime.bigint() - t) / 1e6).toFixed(1)} ms`);
}
