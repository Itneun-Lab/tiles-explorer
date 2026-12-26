import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { localPackages, localAliases } from '../local-packages.mjs';

function fixture(t) {
  const root = mkdtempSync(resolve(tmpdir(), 'tiles-package-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function pkg(name, manifest, files = {}) {
    const dir = resolve(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, 'package.json'), JSON.stringify({ name, ...manifest }));
    for (const [file, contents] of Object.entries(files)) writeFileSync(resolve(dir, file), contents);
    return dir;
  }
  return { root, pkg };
}

test('local exports resolve without node_modules and subpaths precede package roots', t => {
  const { pkg } = fixture(t);
  const leaf = pkg('leaf', { exports: { '.': './index.ts', './styles.css': './theme.css' } }, { 'index.ts': '', 'theme.css': '' });
  pkg('viewer', { dependencies: { leaf: 'file:../leaf' }, main: './index.ts' }, { 'index.ts': '' });
  const app = pkg('app', { dependencies: { viewer: 'file:../viewer', react: '^19' } });
  const packages = localPackages(app);
  assert.deepEqual(packages.map(p => p.name), ['leaf', 'viewer']);
  const aliases = localAliases(packages);
  assert.ok(aliases.findIndex(a => a.find === 'leaf/styles.css') < aliases.findIndex(a => a.find === 'leaf'));
  assert.equal(aliases.find(a => a.find === 'leaf/styles.css').replacement, resolve(leaf, 'theme.css'));
});

test('missing exports fail immediately instead of silently producing a partial build', t => {
  const { pkg } = fixture(t);
  pkg('viewer', { exports: { '.': './missing.ts' } });
  const app = pkg('app', { dependencies: { viewer: 'file:../viewer' } });
  assert.throws(() => localAliases(localPackages(app)), /Missing or invalid local export/);
});

test('dependency cycles and incorrect package identities have actionable errors', t => {
  const { pkg } = fixture(t);
  const app = pkg('app', { dependencies: { viewer: 'file:../viewer' } });
  pkg('viewer', { dependencies: { app: 'file:../app' } });
  assert.throws(() => localPackages(app), /Circular file dependency/);
  pkg('viewer', { name: 'wrong' });
  assert.throws(() => localPackages(app), /Package name mismatch/);
});

test('conditional exports require explicit support rather than guessing the runtime target', t => {
  const { pkg } = fixture(t);
  pkg('viewer', { exports: { '.': { import: './index.ts' } } }, { 'index.ts': '' });
  const app = pkg('app', { dependencies: { viewer: 'file:../viewer' } });
  assert.throws(() => localAliases(localPackages(app)), /Unsupported local export/);
});
