const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { fixture, find } = require('./helpers/hookFixture.cjs');

// AI CLI install guide: when a CLI is installed with npm and npm is missing, Node.js comes first as
// step 1 (ai-explorer abb9c10). The commands and addresses match ai-explorer-web's catalogue.
const cli = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../../library/cmd-lib/src/lib/resolveShell.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, { exports: cli });

function guide(kind, { npm = [false], installed = [false] } = {}) {
  const events = [], npmAnswers = [...npm], installAnswers = [...installed];
  const h = fixture('../../src/components/CliInstallModal.tsx', {
    'cmd-lib/cli': cli,
    '../state/cliAvail': {
      isNpmInstalled: async () => { events.push('npm?'); return npmAnswers.length > 1 ? npmAnswers.shift() : npmAnswers[0]; },
      getCliAvailability: async refresh => { events.push('cli?' + refresh); const ok = installAnswers.length > 1 ? installAnswers.shift() : installAnswers[0]; return { [kind]: ok }; },
    },
    './usePopup': { usePopup: () => ({ onKeyDown() {} }) },
  }, { navigator: { clipboard: { writeText: async () => {} } } });
  h.render({ cli: kind, onClose: () => events.push('close'), onInstalled: () => events.push('installed') });
  return { h, events };
}
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : '';
const rows = tree => { const out = []; (function walk(n) { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(walk); if (String(n.props?.className ?? '').startsWith('cli-install-cmd')) out.push({ line: text(find(n, x => x.type === 'code')), blocked: n.props.className.includes('cli-install-blocked') }); [].concat(n.props?.children ?? []).forEach(walk); })(tree); return out; };
const steps = tree => { const out = []; (function walk(n) { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(walk); if (n.props?.className === 'cli-install-step') out.push(text(n)); [].concat(n.props?.children ?? []).forEach(walk); })(tree); return out; };
const recheck = tree => find(tree, n => n.props?.className === 'cli-install-primary').props.onClick();

test('the install commands and addresses are the ones ai-explorer-web uses', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(cli.CLI_INSTALL)), {
    claude: { label: 'Claude Code', commands: [{ kind: 'npm', line: 'npm install -g @anthropic-ai/claude-code' }, { kind: 'powershell', line: 'irm https://claude.ai/install.ps1 | iex' }], url: 'https://docs.claude.com/en/docs/claude-code/setup' },
    codex: { label: 'OpenAI Codex', commands: [{ kind: 'npm', line: 'npm install -g @openai/codex' }], url: 'https://github.com/openai/codex' },
    antigravity: { label: 'Google Antigravity', commands: [{ kind: 'powershell', line: 'irm https://antigravity.google/cli/install.ps1 | iex' }], url: 'https://antigravity.google/docs/getting-started?tab=cli' },
  });
  assert.deepEqual({ ...cli.NODE_INSTALL }, { winget: 'winget install -e --id OpenJS.NodeJS.LTS', url: 'https://nodejs.org/ko/download' });
});

test('without npm, Node.js is step 1 and the npm commands wait for it', async () => {
  const { h } = guide('codex', { npm: [false] });
  const tree = await h.settle();
  assert.deepEqual(steps(tree).map(s => s.replace(/\s+/g, ' ')), ['1 Node.js 설치', '2 OpenAI Codex 설치']);
  assert.deepEqual(rows(tree), [
    { line: 'winget install -e --id OpenJS.NodeJS.LTS', blocked: false },
    { line: 'https://nodejs.org/ko/download', blocked: false },
    { line: 'npm install -g @openai/codex', blocked: true },
    { line: 'https://github.com/openai/codex', blocked: false },
  ]);
});

test('with npm, or for a CLI that does not use npm, there is no Node.js step', async () => {
  let { h } = guide('codex', { npm: [true] });
  assert.deepEqual(steps(await h.settle()), []);
  const claude = guide('claude', { npm: [true] });
  assert.deepEqual(rows(await claude.h.settle()).map(r => r.blocked), [false, false, false]);
  const agy = guide('antigravity');
  assert.deepEqual(steps(await agy.h.settle()), []);
  assert.deepEqual(agy.events, [], 'antigravity installs without npm, so npm is not looked up');
  // Unknown (the check failed): shown as before, without step 1.
  ({ h } = guide('codex', { npm: [null] }));
  assert.deepEqual(steps(await h.settle()), []);
});

test('installing Node.js keeps the guide open on step 2; the CLI found closes it', async () => {
  const { h, events } = guide('codex', { npm: [false, true], installed: [false, true] });
  let tree = await h.settle();
  await recheck(tree);
  tree = await h.settle();
  assert.equal(events.includes('installed'), false);
  assert.deepEqual(steps(tree), [], 'npm found: the Node.js step goes away');
  assert.match(text(find(tree, n => n.props?.className === 'cli-install-ok')), /Node\.js\(npm\) 설치가 확인됐습니다/);
  assert.equal(rows(tree).find(r => r.line.startsWith('npm')).blocked, false);
  await recheck(tree);
  await h.settle();
  assert.equal(events.at(-1), 'installed');
});

test('still nothing: npm missing says so, otherwise the CLI is not found yet', async () => {
  let { h } = guide('codex', { npm: [false] });
  let tree = await h.settle();
  await recheck(tree);
  tree = await h.settle();
  assert.match(text(find(tree, n => n.props?.className === 'cli-install-warn')), /아직 npm을 찾을 수 없습니다/);
  ({ h } = guide('antigravity'));
  tree = await h.settle();
  await recheck(tree);
  tree = await h.settle();
  assert.match(text(find(tree, n => n.props?.className === 'cli-install-warn')), /아직 찾을 수 없습니다/);
  assert.doesNotMatch(text(tree), /재시작/, 'no restart is needed any more');
});
