import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundleConfig, bundleInstallers, libraryDistDirs, parseOptions, selectInstaller } from '../release.mjs';
test('release uses one mode and reject invalid arguments', () => {
 assert.deepEqual(parseOptions([]), { open: true, version: undefined });
 assert.deepEqual(parseOptions(['--fast','--no-open','--version','1.0.8']), { open: false, version: '1.0.8' });
 assert.throws(() => parseOptions(['--version']));
 assert.throws(() => parseOptions(['--version','1.0.8 & echo bad']));
 assert.throws(() => parseOptions(['--unknown']));
});
test('installer selection never falls back to a stale or different-version binary', () => {
 const file = { name: 'tiles-explorer_1.0.8_x64-setup.exe', mtimeMs: 10000 };
 assert.equal(selectInstaller([file], '1.0.8', 10000), file.name);
 assert.throws(() => selectInstaller([file], '1.0.9', 10000));
 assert.throws(() => selectInstaller([file], '1.0.8', 20000));
 assert.throws(() => selectInstaller([file, {...file,name:'tiles-explorer_1.0.8_arm64-setup.exe'}], '1.0.8',10000));
});

const setup = 'tiles-explorer_1.0.8_x64-setup.exe';
const update = 'tiles-explorer_1.0.8_x64-update.exe';

test('only the update installer changes how WebView2 is delivered', () => {
 const full = bundleConfig(), small = bundleConfig({ update: true });
 assert.deepEqual(full, { build: { beforeBuildCommand: '' }, bundle: { windows: { nsis: { compression: 'zlib' } } } });
 assert.deepEqual(small.bundle.windows.webviewInstallMode, { type: 'downloadBootstrapper' });
 delete small.bundle.windows.webviewInstallMode;
 assert.deepEqual(small, full);
});

async function withDirectories(run) {
 const root = mkdtempSync(join(tmpdir(), 'tiles-bundle-'));
 const nsisDir = join(root, 'nsis'), stagingDir = join(root, 'staging');
 mkdirSync(nsisDir); mkdirSync(stagingDir);
 try { await run({ nsisDir, stagingDir, version: '1.0.8' }); }
 finally { rmSync(root, { recursive: true, force: true }); }
}

test('bundling twice keeps the full installer and names the second one -update', () => withDirectories(async dirs => {
 const calls = [];
 const result = await bundleInstallers({ ...dirs, bundle: (config, isUpdate) => {
  calls.push(isUpdate);
  writeFileSync(join(dirs.nsisDir, setup), isUpdate ? 'small' : 'full with WebView2');
 } });
 assert.deepEqual(result, { setup, update });
 assert.deepEqual(calls, [false, true]);
 assert.equal(readFileSync(join(dirs.nsisDir, setup), 'utf8'), 'full with WebView2');
 assert.equal(readFileSync(join(dirs.nsisDir, update), 'utf8'), 'small');
 assert.deepEqual(readdirSync(dirs.nsisDir).sort(), [setup, update]);
}));

test('a failed or missing second bundle never passes the first result off as the update', () => withDirectories(async dirs => {
 const full = isUpdate => { if (!isUpdate) writeFileSync(join(dirs.nsisDir, setup), 'full with WebView2'); };
 await assert.rejects(bundleInstallers({ ...dirs, bundle: (_, isUpdate) => full(isUpdate) }), /식별/);
 await assert.rejects(bundleInstallers({ ...dirs, bundle: (_, isUpdate) => {
  if (isUpdate) { writeFileSync(join(dirs.nsisDir, setup), 'half'); throw Error('makensis failed'); }
  full(isUpdate);
 } }), /makensis failed/);
 assert.equal(readFileSync(join(dirs.nsisDir, setup), 'utf8'), 'full with WebView2');
 assert.deepEqual(readdirSync(dirs.nsisDir), [setup]);
}));

test('an update installer that is not smaller is refused', () => withDirectories(async dirs => {
 await assert.rejects(bundleInstallers({ ...dirs, bundle: () => writeFileSync(join(dirs.nsisDir, setup), 'same size') }), /작지 않습니다/);
}));
test('library crates with a Tauri config get their frontend folder listed; plain crates and URLs do not', () => {
 const root = mkdtempSync(join(tmpdir(), 'release-libdist-'));
 try {
  const lib = (name, conf) => { const dir = join(root, 'library', name, 'src-tauri'); mkdirSync(dir, { recursive: true }); if (conf) writeFileSync(join(dir, 'tauri.conf.json'), JSON.stringify(conf)); };
  lib('archive-lib', { build: { frontendDist: '../dist' } });
  lib('web-lib', { build: { frontendDist: 'http://localhost:5000' } });
  mkdirSync(join(root, 'library', 'media-core'), { recursive: true });
  const appTauri = join(root, 'app', 'src-tauri'); mkdirSync(appTauri, { recursive: true });
  const cargo = ['[dependencies]', 'tauri = { version = "2" }',
   'ar = { package = "archive-lib", path = "../../library/archive-lib/src-tauri" }',
   'web = { package = "web-lib", path = "../../library/web-lib/src-tauri" }',
   'media-core = { path = "../../library/media-core" }'].join('\n');
  assert.deepEqual(libraryDistDirs(cargo, appTauri), [join(root, 'library', 'archive-lib', 'dist')]);
 } finally { rmSync(root, { recursive: true, force: true }); }
});
