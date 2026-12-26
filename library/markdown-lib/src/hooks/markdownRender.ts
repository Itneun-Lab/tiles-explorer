// Markdown -> HTML (marked + highlight.js), with no DOM use, so it also runs inside the
// markdown worker (markdown.worker.ts). The result is not sanitized yet: useMarkdown does that
// on the page (DOMPurify needs a document).
import { Marked, type MarkedExtension, type Tokens } from "marked";
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import json from "highlight.js/lib/languages/json";
import bash from "highlight.js/lib/languages/bash";
import shell from "highlight.js/lib/languages/shell";
import python from "highlight.js/lib/languages/python";
import css from "highlight.js/lib/languages/css";
import xml from "highlight.js/lib/languages/xml";
import markdown from "highlight.js/lib/languages/markdown";
import sql from "highlight.js/lib/languages/sql";
import rust from "highlight.js/lib/languages/rust";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import cpp from "highlight.js/lib/languages/cpp";
import c from "highlight.js/lib/languages/c";
import plaintext from "highlight.js/lib/languages/plaintext";
import powershell from "highlight.js/lib/languages/powershell";
import yaml from "highlight.js/lib/languages/yaml";
import ini from "highlight.js/lib/languages/ini";
import dos from "highlight.js/lib/languages/dos";
import csharp from "highlight.js/lib/languages/csharp";
import kotlin from "highlight.js/lib/languages/kotlin";
import swift from "highlight.js/lib/languages/swift";
import ruby from "highlight.js/lib/languages/ruby";
import groovy from "highlight.js/lib/languages/groovy";
import dockerfile from "highlight.js/lib/languages/dockerfile";

// Register only the languages actually used in this app.
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("js", javascript);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("ts", typescript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sh", bash);
hljs.registerLanguage("shell", shell);
hljs.registerLanguage("python", python);
hljs.registerLanguage("py", python);
hljs.registerLanguage("css", css);
// xml covers html / svg
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("md", markdown);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("go", go);
hljs.registerLanguage("java", java);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("c", c);
hljs.registerLanguage("plaintext", plaintext);
// Languages the composed app maps file extensions to (app/src/panes/ViewPane.tsx). A name that is not
// registered here silently falls back to plaintext, which is why .ps1/.yaml/.ini/.bat files had no colours.
hljs.registerLanguage("powershell", powershell);
hljs.registerLanguage("ps1", powershell);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("yml", yaml);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("toml", ini);
hljs.registerLanguage("dos", dos);
hljs.registerLanguage("bat", dos);
hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("cs", csharp);
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("swift", swift);
hljs.registerLanguage("ruby", ruby);
hljs.registerLanguage("groovy", groovy);
hljs.registerLanguage("dockerfile", dockerfile);

// ---------------------------------------------------------------------------
// Single module-level Marked instance — created once, reused for every parse.
// The heading renderer closes over per-call state (toc / slugCount) which is
// injected via the `buildMarked` factory below.
// ---------------------------------------------------------------------------

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeAttr = (text: string) => text.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

// Code blocks coloured while rendering, with the same HTML marked-highlight made. That extension
// coloured them from a walkTokens hook, and marked 15's walkTokens copies its whole result list
// for every token (`values = values.concat(...)`): conversion time grew with the square of the
// document's size (575 K characters took 8.7 s, a 4 MB document minutes). Without a walkTokens
// hook marked never walks the tokens.
const highlight: MarkedExtension = {
  renderer: {
    code({ text, lang }: Tokens.Code) {
      const name = (lang || "").match(/\S*/)?.[0] ?? "";
      const language = hljs.getLanguage(name) ? name : "plaintext";
      const html = hljs.highlight(text, { language }).value.replace(/\n$/, "");
      const classAttr = name ? ` class="hljs language-${escapeAttr(name)}"` : "";
      return `<pre><code${classAttr}>${html}\n</code></pre>`;
    },
  },
};

export interface TocItem {
  level: number;
  text: string;
  id: string;
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s\-가-힣]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .trim();
}

/**
 * Build a Marked instance whose heading renderer writes into the caller-owned
 * `toc` and `slugCount` arrays. This factory is cheap (no I/O, no regex
 * compilation) and called once per `useMemo` invocation (i.e. per unique
 * content string after the debounce). The highlight extension object itself
 * is allocated once at module level.
 */
function buildMarked(toc: TocItem[], slugCount: Record<string, number>): Marked {
  const m = new Marked();
  m.use(highlight, { gfm: true, breaks: false });
  // Cast through unknown because marked's strict Renderer.this signature
  // (private _Renderer) isn't assignable from our minimal shape, but the
  // runtime API only needs parser.parseInline.
  m.use({
    renderer: {
      heading: function (this: unknown, token: unknown) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const self = this as any;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const tk = token as any;
        const inlineHtml = self.parser.parseInline(tk.tokens) as string;
        const rawText = String(tk.text);
        const base = slugify(rawText) || `heading-${toc.length + 1}`;
        const count = slugCount[base] ?? 0;
        slugCount[base] = count + 1;
        const id = count === 0 ? base : `${base}-${count}`;
        toc.push({ level: tk.depth, text: rawText, id });
        return `<h${tk.depth} id="${id}">${inlineHtml}</h${tk.depth}>\n`;
      },
    },
  });
  return m;
}

/** Unsanitized HTML and the heading list for `content`. Pure: safe in a worker. */
export function renderMarkdownHtml(content: string): { html: string; toc: TocItem[] } {
  const toc: TocItem[] = [];
  const slugCount: Record<string, number> = {};
  const html = buildMarked(toc, slugCount).parse(content) as string;
  return { html, toc };
}
