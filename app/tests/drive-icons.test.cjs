const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function load(file, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  new Function('exports', 'require', code)(exports, name => imports[name] ?? require(name));
  return exports;
}
const kinds = load('../../library/file-explorer-lib/src/lib/driveKind.ts');
const fileKinds = load('../../library/file-explorer-lib/src/lib/fileKinds.ts');
const { DriveIcon } = load('../../library/file-explorer-lib/src/icons.tsx', { './lib/driveKind': kinds, './lib/fileKinds': fileKinds });

test('drive icons distinguish Windows drive types', () => {
  for (const [driveType, kind] of Object.entries({ fixed: 'local', network: 'network', removable: 'removable', cdrom: 'optical', ramdisk: 'ramdisk', unknown: 'unknown' })) {
    assert.equal(kinds.driveIconKind({ label: 'Data (D:)', driveType }), kind);
    const svg = renderToStaticMarkup(React.createElement(DriveIcon, { driveType, label: 'Data (D:)' }));
    assert.ok(svg.includes(`data-drive-kind="${kind}"`));
    assert.ok(svg.includes('aria-label='));
  }
});

test('Google Drive identification follows the volume name, not the drive letter or fixed/network type', () => {
  for (const label of ['Google Drive (G:)', 'Google Drive (Z:)', '구글 드라이브 (D:)', 'google drive']) {
    for (const driveType of ['fixed', 'network']) assert.equal(kinds.driveIconKind({ label, driveType }), 'google-drive');
  }
  assert.equal(kinds.driveIconKind({ label: 'Backup (G:)', driveType: 'fixed' }), 'local');
  assert.equal(kinds.driveIconKind({ label: 'Google Drive Backup (G:)', driveType: 'fixed' }), 'local');
});
