// Pure string helpers (no imports): the regression suite loads this file directly.

/** One tag from "<" to its closing ">", stepping over quoted attribute values (they may hold ">"). */
const TAG = /<[A-Za-z](?:[^>"']|"[^"]*"|'[^']*')*>/g;
const ATTRIBUTE = /(\s)([^\s=<>"'/]+)(\s*=\s*)("[^"]*"|'[^']*')/g;
const URL_REFERENCE = /url\(\s*(['"]?)#/g;
/** Cheap test for the few tags that carry an id or a reference (most are plain text runs). */
const REWRITABLE = /\sid\s*=|url\(|href\s*=/;

/**
 * Give every id of one rendered page its own namespace.
 *
 * The renderer numbers ids per page ("cell-clip-10" exists on every page with a table). Pages that
 * share a document resolve `url(#id)` to the first element with that id, so a later page was clipped
 * with an earlier page's rectangles and lost table cells. Rewritten here: `id`, `url(#…)` in any
 * attribute, and `href` / `xlink:href` fragments. Text content and `data:` values are left alone.
 */
export function scopeSvgIds(svg: string, prefix: string): string {
  return svg.replace(TAG, (tag) => {
    if (!REWRITABLE.test(tag)) return tag;
    return tag.replace(ATTRIBUTE, (whole, space: string, name: string, equals: string, quoted: string) => {
      const quote = quoted[0];
      const value = quoted.slice(1, -1);
      let next = value;
      if (name === "id") next = prefix + value;
      else if (name === "href" || name === "xlink:href") {
        if (value.startsWith("#")) next = "#" + prefix + value.slice(1);
      } else if (value.includes("#") && !value.startsWith("data:")) {
        next = value.replace(URL_REFERENCE, (_match, inner: string) => `url(${inner}#${prefix}`);
      }
      return next === value ? whole : space + name + equals + quote + next + quote;
    });
  });
}
