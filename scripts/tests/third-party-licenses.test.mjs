import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repositoryRoot } from '../local-packages.mjs';
import { chooseLicenseFiles, packageDirectory, render } from '../third-party-licenses.mjs';

const read = path => readFileSync(join(repositoryRoot, path), 'utf8').replace(/\r\n/g, '\n');

test('a bundled module is traced to its own package, not to the one that depends on it', () => {
  assert.equal(packageDirectory('D:\\r\\library\\a\\node_modules\\@x\\y\\dist\\i.js?url'), 'D:/r/library/a/node_modules/@x/y');
  assert.equal(packageDirectory('\0/r/node_modules/a/node_modules/b/i.js?commonjs-module'), '/r/node_modules/a/node_modules/b');
  assert.equal(packageDirectory('/r/app/src/main.tsx'), undefined);
});

test('only a free choice that includes MIT drops the other texts', () => {
  const files = ['Cargo.toml', 'LICENSE-APACHE', 'LICENSE-MIT', 'NOTICE'];
  assert.deepEqual(chooseLicenseFiles(files, 'MIT OR Apache-2.0'), ['LICENSE-MIT', 'NOTICE']);
  assert.deepEqual(chooseLicenseFiles(files, '(Apache-2.0 OR MIT) AND BSD-3-Clause'), ['LICENSE-APACHE', 'LICENSE-MIT', 'NOTICE']);
  assert.deepEqual(chooseLicenseFiles(files, 'CC0-1.0 OR MIT-0'), ['LICENSE-APACHE', 'LICENSE-MIT', 'NOTICE']);
  assert.deepEqual(chooseLicenseFiles(['LICENSE'], 'MIT OR Apache-2.0'), ['LICENSE']);
});

test('the same text is printed once for every component that uses it', () => {
  const component = { kind: 'npm', version: '1.0.0', license: 'MIT', url: 'u' };
  const text = render([{ ...component, name: 'b', texts: ['Same\r\ntext '] }, { ...component, name: 'a', texts: ['Same\ntext'] }]);
  assert.equal(text.split('Same\ntext').length, 2);
  assert.match(text, /=\na 1\.0\.0\nb 1\.0\.0\n=/);
});

test('the installer shows and ships the licence files of the repository', () => {
  assert.ok(read('app/src-tauri/windows/license.txt').endsWith(read('LICENSE')), 'the licence page must contain LICENSE unchanged');
  const { bundle } = JSON.parse(read('app/src-tauri/tauri.conf.json'));
  assert.deepEqual(Object.values(bundle.resources), ['LICENSE.txt', 'NOTICE.txt', 'THIRD-PARTY-LICENSES.txt']);
  for (const source of Object.keys(bundle.resources)) assert.ok(read(join('app/src-tauri', source)).length > 0);
});
