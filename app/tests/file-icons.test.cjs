const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

// Explorer file icons: which icon a name gets (lib/fileKinds.ts) and how it is drawn (icons.tsx).
function load(file, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  new Function('exports', 'require', code)(exports, name => imports[name] ?? require(name));
  return exports;
}
const kinds = load('../../library/file-explorer-lib/src/lib/fileKinds.ts');
const { FileIcon } = load('../../library/file-explorer-lib/src/icons.tsx', {
  './lib/driveKind': load('../../library/file-explorer-lib/src/lib/driveKind.ts'), './lib/fileKinds': kinds,
});
const kindOf = (name, ext = kinds.extensionOf(name)) => kinds.fileKind(name, ext)?.kind ?? 'document';
const drawn = (name, ext = kinds.extensionOf(name)) => /data-file-kind="([a-z]+)"/.exec(renderToStaticMarkup(React.createElement(FileIcon, { name, extension: ext })))[1];

test('a Visual Studio folder shows the solution, project and source file as three shapes', () => {
  assert.deepEqual(['App.sln', 'App.csproj', 'Program.cs'].map(n => drawn(n)), ['solution', 'project', 'badge']);
  assert.deepEqual(['App.slnx', 'Lib.vcxproj', 'Lib.vbproj', 'Lib.fsproj', 'Web.esproj'].map(n => drawn(n)), ['solution', 'project', 'project', 'project', 'project']);
  // The project badge carries the language of its source files.
  assert.equal(kinds.fileKind('App.csproj').bg, kinds.fileKind('Program.cs').bg);
  assert.equal(kinds.fileKind('App.csproj').label, 'C#');
  assert.equal(kinds.fileKind('Lib.vcxproj').label, 'C++');
  // The rest of a Visual Studio folder.
  for (const [name, kind] of [['Directory.Build.props', 'badge'], ['App.config', 'config'], ['web.config', 'config'], ['Resources.resx', 'badge'],
    ['MainWindow.xaml', 'badge'], ['App.pdb', 'badge'], ['App.dll', 'syslib'], ['App.lib', 'syslib'], ['App.nupkg', 'package'], ['App.vcxproj.filters', 'badge'],
    ['App.csproj.user', 'config'], ['appsettings.Development.json', 'config']]) {
    assert.equal(kindOf(name), kind, name);
  }
});

test('names come first, then compound endings, then the start of the name, then the extension', () => {
  // Files without an extension, or with a misleading one.
  for (const [name, kind] of [['Dockerfile', 'container'], ['Dockerfile.dev', 'container'], ['docker-compose.yml', 'container'], ['.gitignore', 'git'],
    ['.gitattributes', 'git'], ['.editorconfig', 'config'], ['Makefile', 'badge'], ['package-lock.json', 'lock'], ['Cargo.lock', 'lock'], ['yarn.lock', 'lock']]) {
    assert.equal(kindOf(name), kind, name);
  }
  assert.equal(kinds.fileKind('package.json').label, 'NPM', 'the exact name beats .json');
  assert.equal(kinds.fileKind('data.json').label, '{ }');
  assert.equal(kinds.fileKind('index.d.ts').label, 'DTS', 'the compound ending beats .ts');
  assert.equal(kinds.fileKind('index.ts').label, 'TS');
  assert.equal(kinds.fileKind('README.md').label, 'i', 'the start of the name beats .md');
  assert.equal(kinds.fileKind('LICENSE').label, 'LIC');
  assert.equal(kinds.fileKind('.env.local').label, 'ENV');
  assert.equal(kinds.fileKind('tsconfig.app.json').label, 'TSC');
  assert.equal(kinds.fileKind('a.tar.gz').kind, 'archive');
  // Case does not matter.
  assert.equal(kindOf('APP.SLN'), 'solution');
  assert.equal(kindOf('DOCKERFILE'), 'container');
  // Without a name (older callers) the extension still decides.
  assert.equal(kinds.fileKind(null, 'sln').kind, 'solution');
  assert.equal(kinds.fileKind(undefined, 'PDF').label, 'PDF');
  // The extension the file list reports: none for a leading-dot name.
  assert.equal(kinds.extensionOf('.gitignore'), null);
  assert.equal(kinds.extensionOf('Dockerfile'), null);
  assert.equal(kinds.extensionOf('a.d.ts'), 'ts');
  assert.equal(kinds.extensionOf('x.vcxproj.filters'), 'filters');
  assert.equal(kinds.extensionOf('trailing.'), null);
  // Unknown types keep the plain document icon; "constructor" and friends are not types.
  assert.equal(drawn('notes.qqq'), 'document');
  assert.equal(kinds.fileKind('x.constructor'), null);
  assert.equal(kinds.fileKind('x.hasownproperty'), null);
});

test('an extension with more than one meaning shows the extension, not a guessed kind', () => {
  for (const [name, label] of [['main.obj', 'OBJ'], ['server.key', 'KEY'], ['id_rsa.pub', 'PUB'], ['driver.cat', 'CAT'], ['sdcard.img', 'IMG']]) {
    const spec = kinds.fileKind(name);
    assert.equal(spec.kind, 'badge', name);
    assert.equal(spec.label, label, name);
    assert.equal(drawn(name), 'badge', name);
  }
  // Unambiguous neighbours keep their pictures and kinds.
  assert.equal(kinds.fileKind('model.stl').label, '3D');
  assert.equal(kindOf('site.pem'), 'cert');
  assert.equal(kindOf('win.iso'), 'disk');
});

test('common Windows and Korean types are no longer plain documents', () => {
  for (const name of ['보고서.hwp', '보고서.hwpx', 'movie.smi', 'movie.srt', 'photo.heic', 'raw.cr2', 'song.opus', 'win.iso', 'disk.vhdx', 'tweak.reg',
    'cert.pfx', 'id_rsa.pub', 'site.pem', 'app.apk', 'lib.jar', 'pkg.whl', 'old.bak', 'fix.patch', 'notes.ipynb', 'query.sql', 'mod.psm1', 'style.less', 'App.vue']) {
    assert.notEqual(kindOf(name), 'document', name);
  }
});

const TABLES = kinds.FILE_KIND_TABLES;
const allSpecs = () => [...Object.entries(TABLES.extensions), ...Object.entries(TABLES.names), ...TABLES.endings, ...TABLES.starts.map(([re, spec]) => [String(re), spec])];
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('every badge label is at most three characters and readable on its colour', () => {
  const weak = [];
  for (const [key, spec] of allSpecs()) {
    if (spec.kind !== 'badge' && spec.kind !== 'project') continue;
    assert.ok([...spec.label].length <= 3, `${key}: "${spec.label}" is longer than three characters`);
    const ratio = contrast(spec.bg, spec.color ?? '#ffffff');
    if (ratio < 3) weak.push(`${key} ${spec.bg}/${spec.color ?? '#ffffff'} ${ratio.toFixed(2)}`);
  }
  assert.deepEqual(weak, [], 'label/background contrast below 3:1');
});

test('every kind is drawn with its own data-file-kind, and colours are valid', () => {
  const seen = new Set();
  for (const [key, spec] of allSpecs()) {
    for (const colour of [spec.bg, spec.color].filter(Boolean)) assert.match(colour, /^#[0-9a-f]{6}$/i, key);
    seen.add(spec.kind);
  }
  // One sample file per table entry: every mapping is drawn as its own kind.
  const samples = [
    ...Object.entries(TABLES.extensions).map(([ext, spec]) => [`file.${ext.replace(/_/g, '-')}`, spec]),
    ...Object.entries(TABLES.names), ...TABLES.endings.map(([ending, spec]) => [`x${ending}`, spec]),
  ];
  for (const [name, spec] of samples) assert.equal(drawn(name), spec.kind, name);
  for (const kind of seen) assert.ok(samples.some(([, spec]) => spec.kind === kind), kind);
  assert.deepEqual([...seen].sort(), ['archive', 'audio', 'badge', 'cert', 'config', 'container', 'disk', 'exe', 'git', 'image', 'lock', 'package', 'project', 'solution', 'syslib', 'video']);
});
