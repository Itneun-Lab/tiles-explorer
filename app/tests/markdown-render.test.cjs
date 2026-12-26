const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const ts = require('typescript');

// markdown-lib's real markdownRender.ts with its own marked and highlight.js.
const lib = path.resolve(__dirname, '../../library/markdown-lib');
const libRequire = createRequire(path.join(lib, 'package.json'));
function loadRender() {
  const source = fs.readFileSync(path.join(lib, 'src/hooks/markdownRender.ts'), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  new Function('exports', 'require', 'module', js)(module.exports, libRequire, module);
  return module.exports.renderMarkdownHtml;
}

test('code blocks are coloured with the HTML marked-highlight used to make', () => {
  const render = loadRender();
  assert.equal(render('```ts\nconst a = 1 < 2;\n```\n').html,
    '<pre><code class="hljs language-ts"><span class="hljs-keyword">const</span> a = <span class="hljs-number">1</span> &lt; <span class="hljs-number">2</span>;\n</code></pre>');
  assert.equal(render('```\n<b>&</b>\n```\n').html, '<pre><code>&lt;b&gt;&amp;&lt;/b&gt;\n</code></pre>', 'no language: escaped text, no class');
  assert.equal(render('```nolang extra words\nx\n```\n').html, '<pre><code class="hljs language-nolang">x\n</code></pre>', 'an unknown language is plain text with its class');
  assert.equal(render('```"a<b\nx\n```\n').html, '<pre><code class="hljs language-&quot;a&lt;b">x\n</code></pre>', 'the language name is escaped in the class');
  assert.equal(render('    indented\n').html, '<pre><code>indented\n</code></pre>');
});

test('conversion does not walk the tokens: marked 15 copied its list per token there, so time grew with the square of the size', () => {
  const { Marked } = libRequire('marked');
  const walk = Marked.prototype.walkTokens;
  let walks = 0;
  Marked.prototype.walkTokens = function (...args) { walks++; return walk.apply(this, args); };
  try {
    const render = loadRender();
    const unit = i => `## 절 ${i}\n\n문단 **굵게** \`code ${i}\` [링크](https://example.com/${i}).\n\n| 열 | 값 |\n|---|---|\n| a${i} | ${i} |\n\n\`\`\`ts\nconst y${i} = ${i};\n\`\`\`\n\n`;
    let md = '';
    for (let i = 0; i < 4000; i++) md += unit(i);
    const started = performance.now();
    const { html, toc } = render(md);
    const elapsed = performance.now() - started;
    assert.equal(walks, 0, 'no walkTokens hook is registered');
    assert.equal(toc.length, 4000);
    assert.ok(html.includes('<pre><code class="hljs language-ts">'));
    // 575 K characters took 7.3 s with the walkTokens hook and about 0.15 s without it.
    assert.ok(elapsed < 3000, `converting 575 K characters took ${Math.round(elapsed)} ms`);
  } finally {
    Marked.prototype.walkTokens = walk;
  }
});
