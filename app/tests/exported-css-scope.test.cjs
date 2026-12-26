const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// A library's exported `styles.css` is loaded into the composed app (often lazily, the first time its
// viewer opens). A page-level selector there restyles the WHOLE app from that moment on: markdown-lib's
// `* { margin: 0; padding: 0 }` used to zero every margin once a text file had been opened, which sent the
// settings <dialog> (centered by `margin: auto`) to the top-left corner.
const libraries = path.resolve(__dirname, '../../library');
const exported = fs.readdirSync(libraries).flatMap(name => {
  const manifest = path.join(libraries, name, 'package.json');
  if (!fs.existsSync(manifest)) return [];
  const target = JSON.parse(fs.readFileSync(manifest, 'utf8')).exports?.['./styles.css'];
  return target ? [{ name, file: path.join(libraries, name, target) }] : [];
});

/** Selectors of top-level rules (comments, strings and nested blocks removed; at-rules are entered). */
function topLevelSelectors(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  let depth = 0, start = 0, groupDepths = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') {
      const head = text.slice(start, i).trim();
      const grouping = /^@(media|supports|layer|container)\b/.test(head);
      if (grouping) groupDepths.push(depth);
      else if (depth === groupDepths.length && !head.startsWith('@')) selectors.push(...head.split(',').map(part => part.trim()).filter(Boolean));
      depth++; start = i + 1;
    } else if (ch === '}') {
      depth--; start = i + 1;
      if (groupDepths.length && groupDepths[groupDepths.length - 1] === depth) groupDepths.pop();
    } else if (ch === ';' && depth === groupDepths.length) start = i + 1;
  }
  return selectors;
}
const pageLevel = selector => /^(\*|html|body|#root|:root)(?![\w-])/.test(selector) && !/^:root\b/.test(selector)
  || /^(\*|html|body|#root)$/.test(selector);

test('the selector scan sees page-level rules, including inside @media', () => {
  const found = topLevelSelectors('/* x */ .a * { b: c } * { margin: 0 } @media (x) { html, .ok { a: b } } :where(.r) * { a: b }').filter(pageLevel);
  assert.deepEqual(found, ['*', 'html']);
});

test('exported library styles do not restyle the page (no bare *, html, body or #root rules)', () => {
  assert.ok(exported.length >= 10, 'expected the exported styles.css files to be found');
  const offenders = exported.flatMap(({ name, file }) => topLevelSelectors(fs.readFileSync(file, 'utf8')).filter(pageLevel).map(selector => `${name}: ${selector}`));
  assert.deepEqual(offenders, []);
});
