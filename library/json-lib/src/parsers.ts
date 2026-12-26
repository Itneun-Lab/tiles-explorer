import yaml from "js-yaml";
import * as toml from "smol-toml";

export type DataFormat = "json" | "yaml" | "toml" | "ini";

/** Map a file extension to the parser format we'll use. Returns null when
 *  the extension is unknown — the caller should fall back to plain text. */
export function formatFromExtension(ext: string): DataFormat | null {
  const e = ext.toLowerCase();
  if (e === "json" || e === "jsonc" || e === "jsonl" || e === "json5") return "json";
  if (e === "yaml" || e === "yml") return "yaml";
  if (e === "toml") return "toml";
  if (e === "ini" || e === "cfg" || e === "conf") return "ini";
  return null;
}

/** Strip // line comments and /* block comments * / from JSONC / JSON5 input.
 *  Naïve but handles the 99% case (doesn't track strings perfectly — JSONC
 *  comments inside string literals are rare in real configs). */
function stripJsoncComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'\\])\/\/.*$/gm, "$1");
}

/** Parse `.jsonl` — each non-empty line is its own JSON value. Returns an
 *  array of those values. */
function parseJsonl(src: string): unknown[] {
  const out: unknown[] = [];
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch (err) {
      throw new Error(`line ${i + 1}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return out;
}

/** Parse text into a JS value according to `format`. Throws on malformed
 *  input — the caller catches and surfaces the error message. */
export function parseData(format: DataFormat, raw: string, ext?: string): unknown {
  switch (format) {
    case "json": {
      // .jsonc / .json5 are JSON-with-comments — we strip and re-parse as JSON.
      // .jsonl is line-delimited JSON.
      if (ext === "jsonl") return parseJsonl(raw);
      if (ext === "jsonc" || ext === "json5") return JSON.parse(stripJsoncComments(raw));
      return JSON.parse(raw);
    }
    case "yaml":
      // js-yaml returns the first document; multi-document yaml is rendered as
      // an array via loadAll. Detection: explicit `---` separators with non-
      // trivial content on both sides.
      if (/\n---\s*\n/.test(raw)) {
        const docs: unknown[] = [];
        yaml.loadAll(raw, (d) => docs.push(d));
        return docs;
      }
      return yaml.load(raw);
    case "toml":
      return toml.parse(raw);
    case "ini":
      return parseIni(raw);
  }
}

/** Tiny INI parser. Sections become objects, repeated keys become arrays,
 *  values are coerced to number/boolean/null when they unambiguously match.
 *  Quoted values stay strings verbatim. Both `;` and `#` start comments. */
export function parseIni(src: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let current: Record<string, unknown> = root;
  const lines = src.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    // Strip inline comments — only when the `;`/`#` isn't inside quotes.
    const commentIdx = findCommentStart(line);
    if (commentIdx !== -1) line = line.slice(0, commentIdx);
    line = line.trim();
    if (!line) continue;

    // Section header
    const sec = line.match(/^\[([^\]]+)\]$/);
    if (sec) {
      const name = sec[1].trim();
      // Dotted section names ("[server.http]") become nested objects.
      const parts = name.split(".");
      let cursor = root;
      for (const part of parts) {
        const existing = cursor[part];
        if (existing && typeof existing === "object" && !Array.isArray(existing)) {
          cursor = existing as Record<string, unknown>;
        } else {
          const next: Record<string, unknown> = {};
          cursor[part] = next;
          cursor = next;
        }
      }
      current = cursor;
      continue;
    }

    // Key=value
    const eq = line.indexOf("=");
    if (eq === -1) {
      // Bare token — treat as a boolean flag key (set to true).
      current[line] = true;
      continue;
    }
    const key = line.slice(0, eq).trim();
    const rawValue = line.slice(eq + 1).trim();
    const value = coerceIniValue(rawValue);

    if (key in current) {
      // Repeated key — promote to array.
      const prev = current[key];
      if (Array.isArray(prev)) prev.push(value);
      else current[key] = [prev, value];
    } else {
      current[key] = value;
    }
  }

  return root;
}

function findCommentStart(line: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'" && !inDouble) inSingle = !inSingle;
    else if (c === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble && (c === ";" || c === "#")) return i;
  }
  return -1;
}

function coerceIniValue(v: string): unknown {
  // Quoted — strip quotes and keep as string verbatim.
  if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
      (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
    return v.slice(1, -1);
  }
  const lower = v.toLowerCase();
  if (lower === "true" || lower === "yes" || lower === "on") return true;
  if (lower === "false" || lower === "no" || lower === "off") return false;
  if (lower === "null" || lower === "" || lower === "none") return v === "" ? "" : null;
  // Numeric: integer or float (no NaN/Infinity coercion — those stay strings).
  if (/^-?\d+$/.test(v)) {
    const n = parseInt(v, 10);
    if (Number.isFinite(n)) return n;
  } else if (/^-?\d*\.\d+([eE][+-]?\d+)?$/.test(v) || /^-?\d+[eE][+-]?\d+$/.test(v)) {
    const n = parseFloat(v);
    if (Number.isFinite(n)) return n;
  }
  return v;
}
