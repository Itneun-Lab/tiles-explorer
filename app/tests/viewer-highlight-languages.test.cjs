const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The app maps file extensions to highlight.js language names (ViewPane.tsx); markdown-lib registers the
// languages (markdownRender.ts). A name with no registration silently renders as plain text, so .ps1, .yaml,
// .ini, .bat, .cs … opened without any colours although the mapping listed them.
const read = file => fs.readFileSync(path.resolve(__dirname, file), 'utf8');

test('every language the text viewer asks for is registered with the highlighter', () => {
  const viewPane = read('../src/panes/ViewPane.tsx');
  const map = viewPane.match(/const TEXT_EXT_TO_LANG[^=]*=\s*\{([\s\S]*?)\n\};/);
  assert.ok(map, 'TEXT_EXT_TO_LANG must exist');
  const wanted = [...new Set([...map[1].matchAll(/:\s*"([^"]*)"/g)].map(match => match[1]).filter(Boolean))];
  assert.ok(wanted.includes('powershell') && wanted.includes('json'), 'the mapping was read');
  const registered = new Set([...read('../../library/markdown-lib/src/hooks/markdownRender.ts').matchAll(/registerLanguage\("([^"]+)"/g)].map(match => match[1]));
  assert.deepEqual(wanted.filter(language => !registered.has(language)), []);
});
