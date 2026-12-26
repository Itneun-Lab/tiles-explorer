// Layout corrections applied to what docx-preview rendered. The library draws a Word document as HTML
// but leaves three things to the browser that Word decides itself:
//   1. Line height. Word's "single" line is the font's own line height, times 1.3 for East Asian fonts
//      (맑은 고딕 → 1.725 em). The library writes Word's multiple straight into CSS `line-height`, which
//      multiplies the font size instead, so Korean documents came out about a quarter denser than in Word.
//   2. Pages. The library only starts a page at an explicit break (or at the position Word last saved);
//      everything else stays on one endlessly tall "page".
//   3. When tab stops are measured (see captureTabStops).
// It also teaches the library's parser what it skips (see patchParser): which font Word uses for which
// script, and character width scaling.
// All measuring here assumes an unzoomed, visible document: call through withNeutralZoom.

import { NumberingState, parseNumberingXml, parseStyleNumbering } from "./numbering";

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

// ---------------------------------------------------------------- fonts

interface FontInfo { exists: boolean; cjk: boolean; ratio: number }

const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji|fangsong)$/i;
/** Japanese/Chinese fonts carry no Hangul, so the Hangul probe cannot see that they are East Asian. */
const CJK_NAME = /gothic|mincho|meiryo|^yu |yugothic|simsun|simhei|yahei|mingliu|dengxian|fangsong|kaiti|jhenghei|[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3]/i;
const CJK_TEXT = /[\u1100-\u11ff\u2e80-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uffef]/;
const OTHER_TEXT = /[^\s\u1100-\u11ff\u2e80-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uffef]/;
/** Word's single line for an East Asian font is its ascent + descent (no line gap) plus 30%; for other
 *  fonts it is the font's own line height. Measured in Word for 36 fonts: 맑은 고딕 1.725, 바탕 1.3,
 *  HY신명조 1.3 (the engine's "normal" for it is 1.15, with a line gap Word leaves out), Arial 1.15. */
const EAST_ASIAN_LINE_FACTOR = 1.3;

const fontCache = new Map<string, FontInfo>();
let measureContext: CanvasRenderingContext2D | null | undefined;

function textWidth(font: string, text: string): number {
  if (measureContext === undefined) measureContext = document.createElement("canvas").getContext("2d");
  if (!measureContext) return 0;
  measureContext.font = `64px ${font}`;
  return measureContext.measureText(text).width;
}

function cssFamily(family: string): string {
  return GENERIC.test(family) ? family : `"${family.replace(/["\\]/g, "")}"`;
}

/** The browser's own line height for a font (`line-height: normal`), in em. */
function normalLineHeight(font: string, text: string): number {
  const probe = document.createElement("span");
  probe.textContent = text;
  probe.style.cssText = `position:absolute;left:-9999px;top:0;visibility:hidden;white-space:nowrap;display:inline-block;font:100px ${font};line-height:normal;`;
  document.body.appendChild(probe);
  const height = probe.offsetHeight / 100;
  probe.remove();
  return height > 0.5 && height < 4 ? height : 1.2;
}

/** Ascent + descent of a font in em, without its line gap. */
function fontBoxHeight(font: string): number {
  if (measureContext === undefined) measureContext = document.createElement("canvas").getContext("2d");
  if (!measureContext) return normalLineHeight(font, "Ag");
  measureContext.font = `100px ${font}`;
  const metrics = measureContext.measureText("Ag");
  const height = (metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) / 100;
  return height > 0.5 && height < 3 ? height : normalLineHeight(font, "Ag");
}

function fontInfo(family: string): FontInfo {
  const key = family.toLowerCase();
  const cached = fontCache.get(key);
  if (cached) return cached;
  const font = cssFamily(family);
  // An installed font gives the same width whatever the fallback is; a missing one shows the fallback.
  const same = (text: string, a: string, b: string) => textWidth(`${font}, ${a}`, text) === textWidth(`${font}, ${b}`, text);
  const exists = GENERIC.test(family) || (same("mmwwiiAQ@gy07", "monospace", "serif") && same("mmwwiiAQ@gy07", "monospace", "sans-serif"));
  // Hangul falls back to a proportional gothic for sans-serif and to a full-width batang for serif.
  const cjk = exists && (same("가나다라마바사아자차", "sans-serif", "serif") || CJK_NAME.test(family));
  const info = { exists, cjk, ratio: !exists ? 0 : cjk ? fontBoxHeight(font) * EAST_ASIAN_LINE_FACTOR : normalLineHeight(font, "Ag") };
  fontCache.set(key, info);
  return info;
}

/** Line height of Hangul that no listed font can draw: the browser's Korean fallback font. */
function fallbackCjkRatio(): number {
  const key = "\u0000cjk-fallback";
  let info = fontCache.get(key);
  if (!info) {
    const system = fontInfo("Malgun Gothic");
    info = { exists: true, cjk: true, ratio: system.exists ? system.ratio : normalLineHeight("sans-serif", "가") * EAST_ASIAN_LINE_FACTOR };
    fontCache.set(key, info);
  }
  return info.ratio;
}

function familyList(fontFamily: string): string[] {
  return fontFamily.split(",").map(name => name.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}

/** Prefix of the faces that draw only East Asian characters, in the font named after it (registerFonts). */
const EA_FACE = "dxea-";

const ratioCache = new Map<string, number>();
/** Word's single line height (em) for text set in `fontFamily`: the tallest of the fonts actually used. */
export function wordLineRatio(fontFamily: string, text: string): number {
  const cjkText = CJK_TEXT.test(text);
  const otherText = OTHER_TEXT.test(text) || !cjkText;
  const key = `${fontFamily}|${cjkText}|${otherText}`;
  const cached = ratioCache.get(key);
  if (cached) return cached;
  const names = familyList(fontFamily);
  const latin = names.filter(name => !name.startsWith(EA_FACE)).map(fontInfo).find(info => info.exists);
  const eastAsian = names.map(name => (name.startsWith(EA_FACE) ? name.slice(EA_FACE.length) : name)).map(fontInfo).find(info => info.exists && info.cjk);
  let ratio = 0;
  if (otherText) ratio = latin?.ratio ?? fontInfo("sans-serif").ratio;
  if (cjkText) ratio = Math.max(ratio, eastAsian?.ratio ?? fallbackCjkRatio());
  ratioCache.set(key, ratio);
  return ratio;
}

/** Word's line-spacing multiple of an element, or null when the spacing is a fixed length ("exactly"). */
function lineMultiple(element: Element): number | null {
  const value = element.computedStyleMap?.().get("line-height");
  if (!value) return null;
  if (value instanceof CSSKeywordValue) return value.value === "normal" ? 1 : null;
  if (value instanceof CSSUnitValue && value.unit === "number") return value.value;
  return null;
}

const CJK_CHARS = new RegExp(CJK_TEXT.source, "g");

interface RunStyle { family: string; size: number; scale: number; letter: number }

function runStyle(element: Element): RunStyle {
  const style = getComputedStyle(element);
  return {
    family: style.fontFamily,
    size: parseFloat(style.fontSize) || 0,
    scale: parseFloat(style.getPropertyValue("--dx-w")) || 1,
    letter: parseFloat(style.letterSpacing) || 0,
  };
}

/** Give every line Word's height: the spacing multiple × the single line height of the fonts on it.
 *  docx-preview puts fonts on the runs (spans) and leaves the paragraph element with the app's font, so
 *  the paragraph is given its first run's font and every run its own line height.
 *  The same pass narrows runs with a character scale ("장평", `w:w`): CSS cannot squeeze glyphs inside
 *  flowing text, so the characters are moved closer by the width they would lose. The glyphs keep their
 *  shape, but lines break where Word breaks them, which is what keeps tables and pages the same size. */
export function fixLineHeights(root: HTMLElement, sections: SectionInfo[] = []): void {
  const heights: [HTMLElement, number][] = [];
  const fonts: [HTMLElement, RunStyle][] = [];
  const spacings: [HTMLElement, number][] = [];
  const pitches = new Map<HTMLElement, number>();
  for (const page of root.querySelectorAll<HTMLElement>("section.docx")) pitches.set(page, sections[Number(page.dataset.dxSection ?? -1)]?.linePitch ?? 0);
  for (const paragraph of root.querySelectorAll<HTMLElement>("p")) {
    const multiple = lineMultiple(paragraph);
    // A section with a line grid ("lines per page") gives every line a whole number of grid lines,
    // unless the paragraph opts out. `ratio` is the line height in em at the run's font size.
    const pitch = pitches.size ? pitches.get(paragraph.closest<HTMLElement>("section.docx")!) ?? 0 : 0;
    const grid = pitch > 0 && getComputedStyle(paragraph).getPropertyValue("--dx-grid").trim() !== "0" ? pitch : 0;
    const lineHeight = (ratio: number, size: number) => (grid && size > 0 ? Math.ceil((ratio * size) / grid - 0.02) * grid / size : ratio);
    const runs = Array.from(paragraph.querySelectorAll<HTMLElement>("span"));
    const styled = (run: HTMLElement) => run.className !== "" || run.hasAttribute("style");
    // What a run without formatting of its own looks like here; an empty paragraph is as tall as that.
    let plain: RunStyle | null = null;
    const plainStyle = () => {
      if (plain) return plain;
      const sample = runs.find(run => !styled(run));
      if (sample) return (plain = runStyle(sample));
      const probe = paragraph.appendChild(document.createElement("span"));
      plain = runStyle(probe);
      probe.remove();
      return plain;
    };
    let first: RunStyle | null = null;
    let firstText = "";
    for (const run of runs) {
      const text = run.textContent ?? "";
      const style = styled(run) ? runStyle(run) : plainStyle();
      if (!first && text && run.firstChild?.nodeType === Node.TEXT_NODE) { first = style; firstText = text; }
      if (multiple !== null) heights.push([run, multiple * lineHeight(wordLineRatio(style.family, text), style.size)]);
      if (style.scale !== 1 && style.scale > 0 && text && run.firstChild?.nodeType === Node.TEXT_NODE) {
        const eastAsian = text.match(CJK_CHARS)?.length ?? 0;
        // An East Asian character is one em wide, the others about half of that.
        const average = (eastAsian + 0.55 * (text.length - eastAsian)) / text.length;
        spacings.push([run, style.letter + (style.scale - 1) * style.size * average]);
      }
    }
    first ??= plainStyle();
    if (first.size > 0) fonts.push([paragraph, first]);
    if (multiple !== null) heights.push([paragraph, multiple * lineHeight(wordLineRatio(first.family, firstText), first.size)]);
  }
  // The paragraph element takes its first run's font, so list numbers and empty lines use the
  // document's font and size instead of the app's.
  for (const [paragraph, style] of fonts) {
    paragraph.style.fontFamily = style.family;
    paragraph.style.fontSize = `${style.size}px`;
    paragraph.style.setProperty("--dx-p-font", style.family);
  }
  for (const [element, value] of heights) if (value > 0) element.style.lineHeight = String(+value.toFixed(4));
  for (const [element, value] of spacings) element.style.letterSpacing = `${+value.toFixed(3)}px`;
}

// ---------------------------------------------------------------- pages

/** A page may run this much over before it is split: a couple of lines are better than a page of two lines. */
const OVERFLOW_TOLERANCE = 0.05;
const MEDIA = "img,svg,canvas,object,video,table";
const KEEP_NEXT = "dx-keep-next";
const BREAK_BEFORE = "dx-break-before";

interface Unit { element: HTMLElement; top: number; bottom: number }
interface Cut { range: Range; paragraph?: HTMLElement; table?: HTMLTableElement; moved?: HTMLElement; inner: boolean; revisit: boolean }

function isEmptyParagraph(element: HTMLElement): boolean {
  return element.tagName === "P" && !element.textContent?.trim() && !element.querySelector(MEDIA);
}

function collectUnits(parent: HTMLElement, units: Unit[]): void {
  for (const child of Array.from(parent.children) as HTMLElement[]) {
    const container = child.tagName !== "P" && child.tagName !== "TABLE"
      && child.querySelector(":scope > p, :scope > table, :scope > div") !== null
      && !(parseInt(getComputedStyle(child).columnCount) > 1);
    if (container) { collectUnits(child, units); continue; }
    const rect = child.getBoundingClientRect();
    if (rect.height === 0 && child.offsetParent === null) continue; // hidden (display: none)
    if (rect.height > 0 || child.tagName === "P") units.push({ element: child, top: rect.top, bottom: rect.bottom });
  }
}

/** Line boxes of a paragraph as [top, bottom] of its text, top to bottom. */
function textLines(paragraph: HTMLElement): { top: number; bottom: number }[] {
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0).sort((a, b) => a.top - b.top);
  const lines: { top: number; bottom: number }[] = [];
  for (const rect of rects) {
    const line = lines[lines.length - 1];
    // Same line when the boxes overlap by more than half of the smaller one.
    if (line && Math.min(line.bottom, rect.bottom) - rect.top > Math.min(line.bottom - line.top, rect.height) / 2) {
      line.bottom = Math.max(line.bottom, rect.bottom);
    } else lines.push({ top: rect.top, bottom: rect.bottom });
  }
  return lines;
}

/** First text position whose line starts at or below `y`. */
function textPositionAt(paragraph: HTMLElement, y: number): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  const starts: number[] = [];
  let total = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!node.length) continue;
    nodes.push(node); starts.push(total); total += node.length;
  }
  if (!total) return null;
  const range = document.createRange();
  const locate = (index: number) => {
    let n = nodes.length - 1;
    while (n > 0 && starts[n] > index) n--;
    return { node: nodes[n], offset: index - starts[n] };
  };
  /** Top of the character at `index`; characters without a box (collapsed spaces) take the next one's. */
  const topAt = (index: number): number => {
    for (let i = index; i < total; i++) {
      const { node, offset } = locate(i);
      range.setStart(node, offset); range.setEnd(node, offset + 1);
      const rect = range.getClientRects()[0];
      if (rect && rect.height > 0) return rect.top;
    }
    return Infinity;
  };
  let low = 0, high = total;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (topAt(middle) >= y - 1) high = middle; else low = middle + 1;
  }
  return low > 0 && low < total ? locate(low) : null;
}

/** Where a paragraph crossing `limit` can be divided: a line boundary, keeping two lines on each side. */
function paragraphCut(paragraph: HTMLElement, limit: number): { y: number; range: Range } | null {
  if (paragraph.querySelector(MEDIA) || paragraph.querySelector(".docx-tab-stop")) return null;
  const lines = textLines(paragraph);
  if (lines.length < 4) return null;
  const bottom = paragraph.getBoundingClientRect().bottom;
  // The lower edge of a line box lies halfway to the next line's text.
  const edge = (index: number) => index + 1 < lines.length ? (lines[index].bottom + lines[index + 1].top) / 2 : bottom;
  let keep = 0;
  while (keep < lines.length && edge(keep) <= limit + 0.5) keep++;
  keep = Math.min(keep, lines.length - 2);
  if (keep < 2) return null;
  const position = textPositionAt(paragraph, lines[keep].top);
  if (!position) return null;
  const range = document.createRange();
  range.setStart(position.node, position.offset);
  return { y: edge(keep - 1), range };
}

/** Attribute of table rows that repeat at the top of each page (`w:tblHeader`, set by patchParser). */
const HEADER_ROW = "data-dx-header";

/** Leading rows marked "repeat as header row at the top of each page". */
function headerRows(table: HTMLTableElement): HTMLTableRowElement[] {
  const rows = Array.from(table.rows).filter(row => row.closest("table") === table);
  const count = rows.findIndex(row => !row.hasAttribute(HEADER_ROW));
  return count > 0 ? rows.slice(0, count) : [];
}

/** The last row boundary above `limit` that no vertically merged cell crosses. `y` is where the next
 *  page's content starts, moved up by the height of the header rows repeated there. */
function tableCut(table: HTMLTableElement, limit: number): { y: number; range: Range } | null {
  const rows = Array.from(table.rows).filter(row => row.closest("table") === table);
  const heads = headerRows(table);
  let spanned = 0; // rows up to this index are still covered by a merged cell
  let best = -1;
  for (let r = 0; r < rows.length - 1; r++) {
    for (const cell of Array.from(rows[r].cells)) spanned = Math.max(spanned, r + cell.rowSpan - 1);
    if (rows[r].getBoundingClientRect().bottom > limit + 0.5) break;
    if (spanned <= r) best = r + 1;
  }
  if (best < 1 || best <= heads.length) return null;
  const range = document.createRange();
  range.setStartBefore(rows[best]);
  const repeated = heads.length ? heads[heads.length - 1].getBoundingClientRect().bottom - heads[0].getBoundingClientRect().top : 0;
  return { y: rows[best].getBoundingClientRect().top - repeated, range };
}

function outerExtra(element: HTMLElement | null): number {
  if (!element) return 0;
  const style = getComputedStyle(element);
  return Math.max(0, element.offsetHeight + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0));
}

/** Split one rendered page where its content passes the page height. Returns pages that need another look. */
function splitPage(page: HTMLElement): HTMLElement[] {
  const style = getComputedStyle(page);
  const pageHeight = parseFloat(style.minHeight);
  if (!(pageHeight > 0)) return [];
  const header = page.querySelector<HTMLElement>(":scope > header");
  const footer = page.querySelector<HTMLElement>(":scope > footer");
  const available = pageHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0) - outerExtra(header) - outerExtra(footer);
  if (available < 120) return [];
  const flow = (Array.from(page.children) as HTMLElement[]).filter(child => child !== header && child !== footer);
  if (!flow.length) return [];
  const units: Unit[] = [];
  for (const child of flow) {
    if (child.tagName === "ARTICLE" && !(parseInt(getComputedStyle(child).columnCount) > 1)) collectUnits(child, units);
    else { const rect = child.getBoundingClientRect(); if (rect.height > 0) units.push({ element: child, top: rect.top, bottom: rect.bottom }); }
  }
  while (units.length && isEmptyParagraph(units[units.length - 1].element)) units.pop();
  if (units.length < 1) return [];
  const start = flow[0].getBoundingClientRect().top;
  // A paragraph set to start a page does so even when the page before it has room left.
  const forced = (index: number) => index > 0 && units[index].element.classList.contains(BREAK_BEFORE) && !units[index].element.classList.contains("dx-continued");
  if (units[units.length - 1].bottom - start <= available * (1 + OVERFLOW_TOLERANCE) && !units.some((_, index) => forced(index))) return [];

  const cuts: Cut[] = [];
  let pageStart = start;
  let firstIndex = 0; // the block that opens the page being filled
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    const limit = pageStart + available;
    if (i > firstIndex && forced(i)) {
      const range = document.createRange();
      range.setStartBefore(unit.element);
      cuts.push({ range, inner: false, revisit: unit.bottom - unit.top > available * (1 + OVERFLOW_TOLERANCE), moved: unit.element });
      pageStart = unit.top;
      firstIndex = i;
      if (cuts[cuts.length - 1].revisit) break;
      continue;
    }
    if (unit.bottom <= limit + 0.5) continue;
    const inner = unit.element.tagName === "P" ? paragraphCut(unit.element, limit)
      : unit.element.tagName === "TABLE" ? tableCut(unit.element as HTMLTableElement, limit) : null;
    let cut: Cut;
    if (inner && inner.y > pageStart + 1) {
      // The rest of this block opens the next page.
      cut = { range: inner.range, inner: true, revisit: false, ...(unit.element.tagName === "P" ? { paragraph: unit.element } : { table: unit.element as HTMLTableElement }) };
      pageStart = inner.y;
      firstIndex = i;
    } else if (i > firstIndex) {
      // A heading goes to the next page together with the block it introduces ("keep with next").
      let from = i;
      for (;;) {
        let previous = from - 1;
        while (previous > firstIndex && isEmptyParagraph(units[previous].element)) previous--;
        if (previous > firstIndex && units[previous].element.classList.contains(KEEP_NEXT)) from = previous; else break;
      }
      const range = document.createRange();
      range.setStartBefore(units[from].element);
      cut = { range, inner: false, revisit: false, moved: units[from].element };
      pageStart = units[from].top;
      firstIndex = from;
      i = from; // the blocks moved with it are measured against the new page
    } else continue; // alone on its page and indivisible: let the page grow
    cuts.push(cut);
    // What opens the next page is itself longer than a page: stop here and divide that page next, so
    // the blocks after it follow on directly instead of starting a page of their own.
    if (units[firstIndex].bottom - pageStart > available * (1 + OVERFLOW_TOLERANCE)) { cut.revisit = true; break; }
  }
  if (!cuts.length) return [];

  // A section's first page may carry its own header and footer ("different first page"): the pages
  // cut off it take the ordinary ones, found on the next page of the same section.
  let frameHeader = header, frameFooter = footer;
  const following = page.nextElementSibling as HTMLElement | null;
  if (page.dataset.dxTitle && following?.matches("section.docx") && following.dataset.dxSection === page.dataset.dxSection) {
    frameHeader = following.querySelector<HTMLElement>(":scope > header");
    frameFooter = following.querySelector<HTMLElement>(":scope > footer");
  }
  const revisit: HTMLElement[] = [];
  for (const cut of cuts.reverse()) {
    const end = footer ? footer.previousElementSibling : page.lastElementChild;
    if (!end || end === header) continue;
    cut.range.setEndAfter(end);
    const rest = cut.range.extractContents();
    if (!rest.firstElementChild) continue;
    // Elements cut in two were cloned for the second half: drop duplicate ids, mark the continuation.
    for (let node = rest.firstElementChild as HTMLElement | null; node && node !== cut.moved; node = node.firstElementChild as HTMLElement | null) {
      node.removeAttribute("id");
      if (node.tagName === "P") {
        node.classList.add("dx-continued");
        if (cut.paragraph) {
          cut.paragraph.classList.add("dx-continues");
          // The line before the page break is a full line of a justified paragraph, not its last one.
          if (getComputedStyle(cut.paragraph).textAlign === "justify") cut.paragraph.style.textAlignLast = "justify";
        }
        break;
      }
      if (node.tagName === "TABLE") {
        const columns = cut.table?.querySelector(":scope > colgroup");
        if (columns && !node.querySelector(":scope > colgroup")) node.prepend(columns.cloneNode(true));
        // Header rows are shown again above the rows that moved to the next page.
        const firstRow = (node as HTMLTableElement).rows[0];
        if (cut.table && firstRow) for (const head of headerRows(cut.table)) {
          const copy = head.cloneNode(true) as HTMLElement;
          copy.classList.add("dx-repeated");
          for (const marked of copy.querySelectorAll("[id]")) marked.removeAttribute("id");
          firstRow.before(copy);
        }
        break;
      }
    }
    const next = page.cloneNode(false) as HTMLElement;
    next.removeAttribute("id");
    next.dataset.dxSplit = "1";
    delete next.dataset.dxTitle;
    if (frameHeader) next.append(frameHeader.cloneNode(true));
    next.append(rest);
    if (frameFooter) next.append(frameFooter.cloneNode(true));
    page.after(next);
    if (cut.revisit) revisit.push(next);
  }
  return revisit;
}

/** Divide rendered pages that are taller than their paper into pages of that paper's height. */
export function paginate(root: HTMLElement): void {
  const queue = Array.from(root.querySelectorAll<HTMLElement>("section.docx"));
  // A block longer than a page is cut once per pass; its remainder is looked at again.
  for (let guard = 0; queue.length && guard < 5000; guard++) queue.push(...splitPage(queue.shift()!));
}

// ---------------------------------------------------------------- page numbers, odd/even footers

const PAGE_FIELD = "dx-field-page";
const PAGES_FIELD = "dx-field-pages";
const FIELD_REST = "dx-field-rest";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Runs of a parsed paragraph in reading order, through hyperlinks and other wrappers. */
function modelRuns(element: any, runs: any[] = []): any[] {
  for (const child of element?.children ?? []) {
    if (child?.type === "run") runs.push(child);
    else if (child?.type !== "paragraph" && child?.type !== "table") modelRuns(child, runs);
  }
  return runs;
}

/** Mark the stored result of PAGE / NUMPAGES fields so the page number can be filled in per page. */
function markPageFields(element: any): void {
  for (const child of element?.children ?? []) {
    if (child?.type !== "paragraph") { markPageFields(child); continue; }
    let instruction = "";
    let state: "none" | "instruction" | "result" = "none";
    let kind = "";
    for (const run of modelRuns(child)) {
      for (const part of run.children ?? []) {
        if (part?.type === "complexField") {
          if (part.charType === "begin") { state = "instruction"; instruction = ""; kind = ""; }
          else if (part.charType === "separate") {
            const name = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)\b/i.exec(instruction)?.[1].toUpperCase();
            kind = name === "PAGE" ? PAGE_FIELD : name ? PAGES_FIELD : "";
            state = "result";
          } else state = "none";
        } else if (part?.type === "instruction" && state === "instruction") instruction += part.text ?? "";
      }
      if (state === "result" && kind && !run.fieldRun && (run.children ?? []).some((part: any) => part?.type === "text")) {
        run.className = [run.className, kind].filter(Boolean).join(" ");
        kind = FIELD_REST; // a result split over several runs is written into the first one
      }
    }
    markPageFields(child); // text boxes inside the paragraph
  }
}

interface StyleFlags { tight: Set<string>; keepNext: Set<string>; pageBreakBefore: Set<string>; contents: Set<string>; fallback: string }

/** Paragraph styles that set "no space between paragraphs of the same style" (lists, titles) or
 *  "keep with next" (headings), following the styles they are based on; and the default style. */
function paragraphStyleFlags(stylesXml: string): StyleFlags {
  const result: StyleFlags = { tight: new Set(), keepNext: new Set(), pageBreakBefore: new Set(), contents: new Set(), fallback: "" };
  if (!stylesXml) return result;
  const xml = new DOMParser().parseFromString(stylesXml, "application/xml");
  const own = new Map<string, Record<string, boolean | undefined>>();
  const parent = new Map<string, string>();
  for (const style of Array.from(xml.getElementsByTagNameNS(WORD_NS, "style"))) {
    if (style.getAttributeNS(WORD_NS, "type") !== "paragraph") continue;
    const id = style.getAttributeNS(WORD_NS, "styleId") ?? "";
    if (style.getAttributeNS(WORD_NS, "default") === "1") result.fallback = id;
    if (/^(toc \d|table of figures)/i.test(style.getElementsByTagNameNS(WORD_NS, "name")[0]?.getAttributeNS(WORD_NS, "val") ?? "")) result.contents.add(id);
    const based = style.getElementsByTagNameNS(WORD_NS, "basedOn")[0]?.getAttributeNS(WORD_NS, "val");
    if (based) parent.set(id, based);
    const flag = (name: string) => {
      const element = style.getElementsByTagNameNS(WORD_NS, name)[0];
      return element ? !/^(0|false|off)$/.test(element.getAttributeNS(WORD_NS, "val") ?? "") : undefined;
    };
    own.set(id, { tight: flag("contextualSpacing"), keepNext: flag("keepNext"), pageBreakBefore: flag("pageBreakBefore") });
  }
  for (const id of own.keys()) for (const key of ["tight", "keepNext", "pageBreakBefore"] as const) {
    let value: boolean | undefined;
    for (let current: string | undefined = id, depth = 0; current && value === undefined && depth < 20; current = parent.get(current), depth++) value = own.get(current)?.[key];
    if (value) result[key].add(id);
  }
  return result;
}

/** Carry two paragraph settings the library drops into the drawn document as classes: no space between
 *  neighbours of the same style, and "keep with next" (used when pages are divided). */
function markParagraphFlags(element: any, flags: StyleFlags): void {
  const children: any[] = element?.children ?? [];
  const styleOf = (child: any) => child?.type === "paragraph" ? (child.styleName ?? flags.fallback) : null;
  const add = (child: any, name: string) => { child.className = [child.className, name].filter(Boolean).join(" "); };
  children.forEach((child, index) => {
    const style = styleOf(child);
    if (style !== null) {
      if (flags.tight.has(style) && styleOf(children[index + 1]) === style) { add(child, "dx-tight-below"); add(children[index + 1], "dx-tight-above"); }
      if (child.keepNext ?? flags.keepNext.has(style)) add(child, KEEP_NEXT);
      if (flags.contents.has(style)) add(child, "dx-toc");
    }
    if (child?.type !== "run") markParagraphFlags(child, flags);
  });
}

const FRAME_ATTRIBUTES = ["x", "y", "xAlign", "yAlign", "hAnchor", "vAnchor", "w"];

/** Frame settings (`w:framePr`) each paragraph style gives, with those of the styles it is based on. */
function styleFrames(stylesXml: string): Map<string, Record<string, string>> {
  const result = new Map<string, Record<string, string>>();
  if (!stylesXml.includes("framePr")) return result;
  const xml = new DOMParser().parseFromString(stylesXml, "application/xml");
  const own = new Map<string, Record<string, string>>();
  const parent = new Map<string, string>();
  for (const style of Array.from(xml.getElementsByTagNameNS(WORD_NS, "style"))) {
    const id = style.getAttributeNS(WORD_NS, "styleId") ?? "";
    const based = style.getElementsByTagNameNS(WORD_NS, "basedOn")[0]?.getAttributeNS(WORD_NS, "val");
    if (based) parent.set(id, based);
    const frame = style.getElementsByTagNameNS(WORD_NS, "framePr")[0];
    if (frame) own.set(id, Object.fromEntries(FRAME_ATTRIBUTES.map(name => [name, frame.getAttributeNS(WORD_NS, name) ?? ""]).filter(([, value]) => value)));
  }
  for (const id of new Set([...own.keys(), ...parent.keys()])) {
    const chain: string[] = [];
    for (let current: string | undefined = id, depth = 0; current && depth < 20; current = parent.get(current), depth++) chain.unshift(current);
    const merged = Object.assign({}, ...chain.map(item => own.get(item) ?? {}));
    if (Object.keys(merged).length) result.set(id, merged);
  }
  return result;
}

/** Paragraphs placed by a frame (`w:framePr`) in a header or footer. Word's "insert page number" and
 *  many templates put the page number in a frame at a fixed place on the page: centred, or at an x/y
 *  offset below the footer's rule. The library ignores frames, so the number sat at the left margin in
 *  the text flow (above the rule instead of below it). Handled here:
 *  - a frame aligned to the centre or right: the paragraph is aligned that way;
 *  - a frame at an x position measured from the page edge: the paragraph is taken out of the flow and
 *    put at that x, shifted down by its y from where the text continues.
 *  Frames that stay in line (`yAlign="inline"`) and frames measured from the text are left in the flow.
 *  Paragraphs are matched to the XML by position; a part where the two differ is left alone. */
async function placeFramedParagraphs(document: any, part: any, frames: Map<string, Record<string, string>>): Promise<void> {
  const text: string = (await document._package?.load?.(part.path, "string")) ?? "";
  if (!text.includes("framePr") && !frames.size) return;
  const blocks = Array.from(new DOMParser().parseFromString(text, "application/xml").documentElement.children);
  const model: any[] = part.rootElement?.children ?? [];
  if (blocks.length !== model.length) return;
  blocks.forEach((block, index) => {
    if (block.localName !== "p" || model[index]?.type !== "paragraph") return;
    const properties = Array.from(block.children).find(item => item.localName === "pPr");
    const own = properties && Array.from(properties.children).find(item => item.localName === "framePr");
    const style = properties && Array.from(properties.children).find(item => item.localName === "pStyle")?.getAttributeNS(WORD_NS, "val");
    const inherited = style ? frames.get(style) : undefined;
    if (!own && !inherited) return;
    const frame: Record<string, string> = { ...(inherited ?? {}) };
    if (own) for (const name of FRAME_ATTRIBUTES) { const value = own.getAttributeNS(WORD_NS, name); if (value) frame[name] = value; }
    if (frame.yAlign === "inline") return;
    const css = (model[index].cssStyle ??= {});
    if (frame.xAlign === "center" || frame.xAlign === "right") { css["text-align"] = frame.xAlign; return; }
    const x = Number(frame.x), y = Number(frame.y);
    if (frame.hAnchor === "page" && Number.isFinite(x) && x > 0) {
      css.position = "absolute";
      css.left = `${(x / 20).toFixed(2)}pt`;
      css["white-space"] = "nowrap";
      if (Number.isFinite(y) && y > 0) css["margin-top"] = `${(y / 20).toFixed(2)}pt`;
    }
  });
}

const SECTION_END = "dx-sec-end";

/** Make page starts unambiguous before the library divides the document into pages.
 *  - A section that starts on a new page gets a real page break (the library only breaks between
 *    sections when the paper size changes).
 *  - A paragraph that starts a page by its style or its own setting ("page break before") is marked for
 *    paginate(), which then does not depend on how the library resolves the style.
 *  - Word also notes where each page began when it last saved (`lastRenderedPageBreak`), in the first
 *    run of that page. Where the page has just been started by one of the above or by an explicit page
 *    break, following that note too would start a second page and leave a blank one in between. */
function normalizePageStarts(body: any, flags: StyleFlags, sections: any[]): void {
  const children: any[] = body?.children ?? [];
  let section = 0;
  let fresh = true; // a page has just begun and nothing is on it yet
  for (const child of children) {
    if (child?.type !== "paragraph") { fresh = false; continue; }
    const runs: any[] = (child.children ?? []).filter((item: any) => item?.type === "run");
    const startsPage = child.pageBreakBefore ?? flags.pageBreakBefore.has(child.styleName ?? flags.fallback);
    if (startsPage) child.className = [child.className, BREAK_BEFORE].filter(Boolean).join(" ");
    let content = false; // something visible has been placed in this paragraph
    let endsWithBreak = false;
    for (const run of runs) {
      const parts: any[] = run.children ?? [];
      for (let index = 0; index < parts.length; index++) {
        const part = parts[index];
        if (part?.type === "break" && part.break === "lastRenderedPageBreak") {
          if (!content && (fresh || startsPage)) { parts.splice(index--, 1); continue; }
          if (!content) fresh = true;
        } else if (part?.type === "break" && part.break === "page") {
          endsWithBreak = true; content = false; fresh = true;
          continue;
        } else if (part?.type === "text" ? Boolean(part.text) : part?.type !== "break" && part?.type !== "complexField" && part?.type !== "instruction") {
          content = true; endsWithBreak = false; fresh = false;
        }
      }
    }
    if ((child.children ?? []).some((item: any) => item?.type !== "run" && item?.type !== "bookmarkStart" && item?.type !== "bookmarkEnd")) { content = true; fresh = false; endsWithBreak = false; }
    if (child.sectionProps) {
      const next = sections[++section];
      if (next && next.type !== "continuous" && !endsWithBreak) {
        (child.children ??= []).push({ type: "run", parent: child, cssStyle: {}, children: [{ type: "break", break: "page" }] });
        endsWithBreak = true;
      }
    }
    fresh = endsWithBreak || (fresh && !content);
  }
}

export interface SectionInfo { format: string; start: number | null; titlePage: boolean; /** Line grid pitch in px, 0 without a line grid. */ linePitch: number }
export interface PreparedDocument { hyphenate: boolean; sections: SectionInfo[]; themeFonts: Record<string, string> }

/** Hidden text (`w:vanish`): a paragraph whose mark and all of whose text are hidden takes no room in
 *  Word. Such paragraphs still count in numbered lists, which is how documents skip numbers. */
function hideVanishedParagraphs(element: any): void {
  for (const child of element?.children ?? []) {
    if (child?.type === "paragraph" && child.cssStyle?.["$data-dx-hidden"]) {
      const visible = modelRuns(child).some(run => run.cssStyle?.display !== "none" && (run.children ?? []).some((part: any) => part?.type !== "break" && (part?.type !== "text" || part.text)));
      if (!visible) child.cssStyle.display = "none";
    }
    if (child?.type !== "run") hideVanishedParagraphs(child);
  }
}

/** East Asian fonts of the theme. The library only reads the Latin ones, so text set in "the theme's
 *  East Asian font" had no font of its own. */
async function themeEastAsianFonts(document: any): Promise<Record<string, string>> {
  const fonts: Record<string, string> = {};
  const path: string | undefined = document.themePart?.path;
  const text: string = path ? ((await document._package?.load?.(path, "string")) ?? "") : "";
  if (!text) return fonts;
  const xml = new DOMParser().parseFromString(text, "application/xml");
  for (const kind of ["minor", "major"]) {
    const scheme = Array.from(xml.getElementsByTagName("*")).find(element => element.localName === `${kind}Font`);
    if (!scheme) continue;
    const typeface = (name: string, script?: string) => Array.from(scheme.children)
      .find(element => element.localName === name && (!script || element.getAttribute("script") === script))?.getAttribute("typeface") ?? "";
    const latin = typeface("latin");
    const eastAsian = typeface("ea") || typeface("font", "Hang") || latin;
    if (eastAsian) fonts[`${kind}EastAsia`] = eastAsian;
    if (latin) fonts[`${kind}HAnsi`] = latin;
  }
  return fonts;
}

/** Give every numbered paragraph its number as Word counts it (see numbering.ts). The paragraph keeps a
 *  list class the library has rules for, so indents and the number's font still come from the list. */
function numberParagraphs(element: any, state: NumberingState, ruled: Map<string, string>, fallback: string): void {
  for (const child of element?.children ?? []) {
    if (child?.type === "paragraph") {
      const target = state.resolve(child.numbering, child.styleName ?? fallback);
      if (!target) { if (!child.numbering) child.numbering = { id: "0", level: 0 }; continue; }
      const text = state.next(target.list, target.level);
      child.numbering = { id: ruled.get(target.list) ?? target.list, level: target.level };
      if (text !== null) (child.cssStyle ??= {})["$data-dx-num"] = text;
    } else if (child?.type !== "run") numberParagraphs(child, state, ruled, fallback);
  }
}

/** Changes to the parsed document before docx-preview draws it. Reads the library's own model, so any
 *  surprise in its shape leaves the document as the library would have drawn it. */
export async function prepareModel(document: any): Promise<PreparedDocument> {
  // Word hyphenates only when the document turns it on; the library always lets the browser do it.
  const result: PreparedDocument = { hyphenate: document?.settingsPart?.settings?.autoHyphenation === true, sections: [], themeFonts: {} };
  try {
    const body = document?.documentPart?.body;
    if (!body) return result;
    // Word only uses "even page" headers and footers when the document asks for them; the library
    // takes them whenever they exist, which blanks the footer of every second page.
    const settings: string = (await document._package?.load?.("word/settings.xml", "string")) ?? "";
    const evenAndOdd = /<w:evenAndOddHeaders(?![^>]*w:val="(?:0|false|off)")[^>]*\/?>/.test(settings);
    // Sections in document order: each ends at the paragraph carrying its properties, the last at the body's.
    const enders = (body.children ?? []).filter((child: any) => child?.sectionProps);
    const sections = [...enders.map((child: any) => child.sectionProps), body.props].filter(Boolean);
    let previous: any = null;
    for (const section of sections) {
      for (const key of ["headerRefs", "footerRefs"]) {
        // A section without a header or footer of its own continues the previous section's ("link to
        // previous"), each kind (ordinary, first page, even page) separately. The library drops them.
        const own: any[] = Array.isArray(section[key]) ? section[key] : [];
        const inherited: any[] = (previous?.[key] ?? []).filter((ref: any) => !own.some(mine => mine?.type === ref?.type));
        section[key] = [...own, ...inherited];
      }
      previous = section;
    }
    if (!evenAndOdd) for (const section of sections) {
      for (const key of ["headerRefs", "footerRefs"]) section[key] = section[key].filter((ref: any) => ref?.type !== "even");
    }
    // An empty run at the start of the section's last paragraph: unlike a class on the paragraph it is not
    // repeated when the paragraph is cut in two at a page break.
    for (const paragraph of enders) (paragraph.children ??= []).unshift({ type: "run", parent: paragraph, cssStyle: {}, className: SECTION_END, children: [] });
    result.sections = sections.map((section: any) => ({
      format: section.pageNumber?.format ?? "decimal",
      start: Number.isFinite(section.pageNumber?.start) ? section.pageNumber.start : null,
      titlePage: section.titlePage === true,
      linePitch: 0,
    }));
    // The line grid of each section (`w:docGrid`), which the library does not read.
    const main: string = (await document._package?.load?.(document.documentPart?.path ?? "word/document.xml", "string")) ?? "";
    const grids = Array.from(main.matchAll(/<w:sectPr[ >][\s\S]*?<\/w:sectPr>/g), match => {
      const grid = /<w:docGrid\b[^>]*>/.exec(match[0])?.[0] ?? "";
      const pitch = Number(/w:linePitch="(\d+)"/.exec(grid)?.[1] ?? 0);
      return /w:type="(lines|linesAndChars)"/.test(grid) && pitch > 0 ? pitch / 20 * 96 / 72 : 0;
    });
    if (grids.length === result.sections.length) result.sections.forEach((section, index) => { section.linePitch = grids[index]; });
    result.themeFonts = await themeEastAsianFonts(document);
    hideVanishedParagraphs(body);
    // A paragraph style and its "linked" character style are two styles: the character one applies only
    // to text it is put on. The library adds its font and size to every paragraph of the style, which
    // gave whole tables the wrong font and size when the pair had drifted apart.
    for (const style of document.stylesPart?.styles ?? []) {
      if (style?.linked) style.linked = null;
      // "Page break before" is applied by paginate() from the styles as Word resolves them (a style
      // based on a chapter heading can switch it off; the library carries the heading's setting over).
      if (style?.paragraphProps?.pageBreakBefore) style.paragraphProps.pageBreakBefore = false;
    }
    const stylesXml: string = (await document._package?.load?.(document.stylesPart?.path ?? "word/styles.xml", "string")) ?? "";
    const flags = paragraphStyleFlags(stylesXml);
    markParagraphFlags(body, flags);
    normalizePageStarts(body, flags, sections);
    const load = async (path: string | undefined, fallback: string): Promise<string> => (await document._package?.load?.(path ?? fallback, "string")) ?? "";
    const numbering = parseNumberingXml(await load(document.numberingPart?.path, "word/numbering.xml"));
    if (numbering.lists.size) {
      // The library writes rules for one list per definition (the last): use that list's class.
      const lastOfDefinition = new Map<string, string>();
      for (const [list, entry] of numbering.lists) lastOfDefinition.set(entry.definition, list);
      const ruled = new Map<string, string>();
      for (const [list, entry] of numbering.lists) ruled.set(list, lastOfDefinition.get(entry.definition) ?? list);
      const styles = parseStyleNumbering(await load(document.stylesPart?.path, "word/styles.xml"));
      numberParagraphs(body, new NumberingState(numbering, styles), ruled, flags.fallback);
    }
    markPageFields(body);
    const frames = styleFrames(stylesXml);
    for (const part of document.parts ?? []) {
      if (part === document.documentPart || !part?.rootElement || !/header|footer/i.test(part.path ?? "")) continue;
      markPageFields(part.rootElement);
      await placeFramedParagraphs(document, part, frames);
    }
  } catch (error) {
    console.warn("docx: model preparation skipped", error);
  }
  return result;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Note on every drawn page which section it starts in, and which pages are a section's "different
 *  first page". Called before pages are divided (the header and footer of the pages cut off a first
 *  page depend on it) and again afterwards, when every page is final. */
export function tagSections(root: HTMLElement, sections: SectionInfo[]): void {
  let section = 0;
  let previous = -1;
  for (const page of root.querySelectorAll<HTMLElement>("section.docx")) {
    const index = Math.min(section, Math.max(0, sections.length - 1));
    page.dataset.dxSection = String(index);
    delete page.dataset.dxTitle;
    if (index !== previous && sections[index]?.titlePage) page.dataset.dxTitle = "1";
    previous = index;
    section += page.querySelectorAll(`.${SECTION_END}`).length;
  }
}

const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];

/** A page number in the section's number format (Word's `pgNumType w:fmt`). */
export function formatPageNumber(value: number, format: string): string {
  if (!(value > 0)) return String(value);
  if (/roman/i.test(format)) {
    let rest = value, text = "";
    for (const [amount, letters] of ROMAN) while (rest >= amount) { text += letters; rest -= amount; }
    return format.startsWith("upper") ? text.toUpperCase() : text;
  }
  if (/letter/i.test(format)) {
    // a..z, aa..zz, aaa..: the letter repeated.
    const letter = String.fromCharCode(97 + ((value - 1) % 26)).repeat(Math.floor((value - 1) / 26) + 1);
    return format.startsWith("upper") ? letter.toUpperCase() : letter;
  }
  return String(value);
}

/** Write each page's number into the PAGE fields on it, and the page count into NUMPAGES fields.
 *  Numbers restart where a section says so and take that section's format (i, ii, iii ... then 7, 8). */
export function fillPageNumbers(root: HTMLElement, sections: SectionInfo[] = []): void {
  const pages = Array.from(root.querySelectorAll<HTMLElement>("section.docx"));
  let number = 0;
  let previous = -1;
  for (const page of pages) {
    const index = Number(page.dataset.dxSection ?? 0);
    const section = sections[index];
    number = index !== previous && section?.start != null ? section.start : number + 1;
    previous = index;
    const text = formatPageNumber(number, section?.format ?? "decimal");
    for (const field of page.querySelectorAll<HTMLElement>(`.${PAGE_FIELD}`)) field.textContent = text;
    for (const field of page.querySelectorAll<HTMLElement>(`.${PAGES_FIELD}`)) field.textContent = String(pages.length);
    for (const field of page.querySelectorAll<HTMLElement>(`.${FIELD_REST}`)) field.textContent = "";
  }
}

// ---------------------------------------------------------------- what the library's parser skips

/** Font names the document being parsed mentions, and those it names as East Asian font. Renders are
 *  queued (captureTabStops), so one document is collected at a time. */
const usedFonts = new Set<string>();
const eastAsianFonts = new Set<string>();

function wordAttribute(node: Element, name: string): string | null {
  return node.getAttributeNS(WORD_NS, name) || node.getAttribute(`w:${name}`) || null;
}

function quoted(name: string): string {
  return `"${name.replace(/["\\]/g, "")}"`;
}

/** `w:rFonts`. Word picks the font by script: `ascii` for Latin letters and digits, `eastAsia` for
 *  Hangul and Han. The library joins them into one CSS list with the Latin font first, so wherever that
 *  font also has Hangul glyphs (맑은 고딕, HY신명조) Korean text came out in the wrong font; and since
 *  CSS `font-family` is one property, a style that only names the Latin font wiped out the East Asian
 *  font it should have inherited. Here each kind is its own inherited custom property ("slot") and
 *  docx.css builds the list from the slots. Values go out twice: `--dx-*` reaches style rules,
 *  `$data-dx-*` becomes an attribute on directly formatted runs (inline custom properties are not
 *  written by the library), which registerFonts turns into inline properties. */
function fontSlots(node: Element, style: Record<string, string>): void {
  const set = (slot: string, value: string) => { style[`--dx-${slot}`] = value; style[`$data-dx-${slot}`] = value; };
  const ascii = wordAttribute(node, "ascii") ?? wordAttribute(node, "hAnsi");
  const asciiTheme = wordAttribute(node, "asciiTheme") ?? wordAttribute(node, "hAnsiTheme");
  const eastAsia = wordAttribute(node, "eastAsia");
  const eastAsiaTheme = wordAttribute(node, "eastAsiaTheme");
  if (asciiTheme) set("ascii", `var(--docx-${asciiTheme}-font, "dx-none")`);
  else if (ascii) { usedFonts.add(ascii); set("ascii", quoted(ascii)); }
  if (eastAsiaTheme) {
    set("ea", `var(--dx-ea-${eastAsiaTheme}, "dx-none")`);
    set("eaplain", `var(--dx-eaplain-${eastAsiaTheme}, "dx-none")`);
  } else if (eastAsia) {
    usedFonts.add(eastAsia); eastAsianFonts.add(eastAsia);
    set("ea", quoted(EA_FACE + eastAsia));
    set("eaplain", quoted(eastAsia));
  }
}

const PATCHED = Symbol.for("tiles.docx.parserPatched");

/** Teach the library's parser the run properties it ignores: fonts per script (fontSlots) and character
 *  width scaling (`w:w`, kept as `--dx-w` for fixLineHeights). The parser class is not exported, so it is
 *  reached through a parsed document; returns true when it was patched just now, in which case that
 *  document has to be parsed again. */
/* eslint-disable @typescript-eslint/no-explicit-any */
export function patchParser(document: any): boolean {
  const parser = document?.documentPart?._documentParser;
  const prototype = parser && Object.getPrototypeOf(parser);
  if (!prototype || typeof prototype.parseDefaultProperties !== "function" || prototype[PATCHED]) return false;
  const original = prototype.parseDefaultProperties;
  prototype.parseDefaultProperties = function (this: unknown, element: Element, style: Record<string, string> | null, childStyle: unknown, handler: ((child: Element) => boolean) | null) {
    const target = style || {};
    return original.call(this, element, target, childStyle, (child: Element) => {
      if (child.localName === "rFonts") { fontSlots(child, target); return true; }
      // The paragraph mark's own formatting (`w:pPr/w:rPr`): a hidden mark makes a paragraph whose text is
      // hidden too disappear altogether. The library parses the mark's properties but not this one.
      // "Repeat as header row": the library reads the flag as off when it has no value, which is how
      // Word writes it.
      if (child.localName === "tblHeader" && !/^(0|false|off)$/.test(wordAttribute(child, "val") ?? "")) target[`$${HEADER_ROW}`] = "1";
      // Character spacing (`w:spacing w:val` in run properties, twentieths of a point): not read by the library.
      if (child.localName === "spacing" && element.localName === "rPr") {
        const twips = parseFloat(wordAttribute(child, "val") ?? "");
        if (Number.isFinite(twips) && twips !== 0) target["letter-spacing"] = `${(twips / 20).toFixed(2)}pt`;
        return true;
      }
      if (child.localName === "snapToGrid" && element.localName === "pPr") {
        const value = /^(0|false|off)$/.test(wordAttribute(child, "val") ?? "") ? "0" : "1";
        target["--dx-grid"] = value; target["$data-dx-grid"] = value;
        return true;
      }
      if (child.localName === "rPr" && element.localName === "pPr") {
        const hidden = Array.from(child.children).find(item => item.localName === "vanish");
        if (hidden && !/^(0|false|off)$/.test(wordAttribute(hidden, "val") ?? "")) target["$data-dx-hidden"] = "1";
        return handler ? handler(child) : false;
      }
      if (child.localName === "w") {
        const percent = parseFloat(wordAttribute(child, "val") ?? "");
        if (percent > 0 && percent !== 100) { target["--dx-w"] = String(percent / 100); target["$data-dx-w"] = String(percent / 100); }
        return true;
      }
      return handler ? handler(child) : false;
    });
  };
  prototype[PATCHED] = true;
  return true;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Forget the fonts of the previous document. Call before parsing. */
export function beginFontCollection(): void {
  usedFonts.clear();
  eastAsianFonts.clear();
}

const EAST_ASIAN_RANGE = "U+1100-11FF, U+2E80-303F, U+3040-30FF, U+3130-318F, U+3200-33FF, U+3400-9FFF, U+A960-A97F, U+AC00-D7FF, U+F900-FAFF, U+FE30-FE4F, U+FF00-FFEF";
const declaredFaces = new Set<string>();

/** What to draw a missing Korean font with: Word substitutes a font of the same kind, the browser
 *  would fall back to the system gothic for everything. */
function substitutes(name: string): string[] {
  if (/명조|신명|바탕|궁서|myeongjo|myungjo|mincho|batang|gungs|song|ming/i.test(name)) return ["Batang"];
  if (/고딕|돋움|굴림|gothic|dotum|gulim|hei/i.test(name)) return ["Malgun Gothic"];
  return [];
}

/** Make the fonts the document names usable, then wait for them: line heights and pages are measured
 *  with them.
 *  - The engine finds fonts by family name and misses fonts that Windows files under another family
 *    (HY신명조 is the "Medium" face of HYSinMyeongJo); `local()` finds them by their full name.
 *  - An East Asian font gets a second face limited to East Asian characters ("dxea-…"), which the
 *    font list puts first: Hangul in that font, Latin text falls through to the Latin font. */
export async function registerFonts(host: HTMLElement, styles: HTMLElement, themeFonts: Record<string, string>): Promise<void> {
  // The library writes the run formatting of the default paragraph style as ".docx p, p.docx_a span":
  // the first half formats the paragraph element, so runs of paragraphs without a style of their own
  // took the document defaults instead (Times New Roman for 바탕). Aim both halves at the runs.
  // In Word an indent set by a paragraph style overrides the indent of its list level. The library
  // writes the list rules after the style rules, with the same weight, so the list won: a heading whose
  // style says "no indent" was pushed across the page by its list level. Put the list rules first.
  const sheets = Array.from(styles.querySelectorAll("style"));
  const first = sheets.find(sheet => /p\.docx_|\.docx span/.test(sheet.textContent ?? ""));
  if (first) for (const sheet of sheets) {
    if (sheet !== first && /p\.docx-num-\d/.test(sheet.textContent ?? "") && first.compareDocumentPosition(sheet) & Node.DOCUMENT_POSITION_FOLLOWING) first.before(sheet);
  }
  for (const sheet of styles.querySelectorAll("style")) {
    const text = sheet.textContent ?? "";
    const fixed = text.replace(/(^|\})(\s*\.docx p), (p\.[^\s,{]+ span\s*\{)/g, "$1$2 span, $3");
    if (fixed !== text) sheet.textContent = fixed;
  }
  for (const element of host.querySelectorAll<HTMLElement>("[data-dx-ascii],[data-dx-ea],[data-dx-eaplain],[data-dx-w],[data-dx-grid]")) {
    for (const slot of ["ascii", "ea", "eaplain", "w", "grid"]) {
      const value = element.getAttribute(`data-dx-${slot}`);
      if (value !== null) element.style.setProperty(`--dx-${slot}`, value);
    }
  }
  for (const [key, name] of Object.entries(themeFonts)) {
    usedFonts.add(name); eastAsianFonts.add(name);
    host.style.setProperty(`--dx-ea-${key}`, quoted(EA_FACE + name));
    host.style.setProperty(`--dx-eaplain-${key}`, quoted(name));
  }
  const rules: string[] = [];
  const added: string[] = [];
  const sources = (name: string) => [name, ...substitutes(name)].map(source => `local(${quoted(source)})`).join(", ");
  for (const name of usedFonts) {
    if (declaredFaces.has(name) || GENERIC.test(name) || fontInfo(name).exists) continue;
    rules.push(`@font-face { font-family: ${quoted(name)}; src: ${sources(name)}; }`);
    declaredFaces.add(name); added.push(name);
    fontCache.delete(name.toLowerCase());
  }
  for (const name of eastAsianFonts) {
    const face = EA_FACE + name;
    if (declaredFaces.has(face)) continue;
    rules.push(`@font-face { font-family: ${quoted(face)}; src: ${sources(name)}; unicode-range: ${EAST_ASIAN_RANGE}; }`);
    declaredFaces.add(face); added.push(face);
  }
  if (!rules.length) return;
  let sheet = document.getElementById("dx-font-faces");
  if (!sheet) { sheet = document.createElement("style"); sheet.id = "dx-font-faces"; document.head.appendChild(sheet); }
  sheet.append(rules.join("\n") + "\n");
  ratioCache.clear();
  await Promise.all(added.map(name => document.fonts.load(`16px ${quoted(name)}`, "가A1").catch(() => undefined)));
}

// ---------------------------------------------------------------- measuring conditions

/** Run `work` with the document laid out at 100% whatever zoom the viewer or the app applies. */
export function withNeutralZoom<T>(host: HTMLElement, work: () => T): T {
  const previous = host.style.getPropertyValue("zoom");
  host.style.setProperty("zoom", "1");
  const outer = host.offsetWidth > 0 ? host.getBoundingClientRect().width / host.offsetWidth : 1;
  if (Number.isFinite(outer) && outer > 0 && Math.abs(outer - 1) > 0.001) host.style.setProperty("zoom", String(1 / outer));
  try { return work(); }
  finally { if (previous) host.style.setProperty("zoom", previous); else host.style.removeProperty("zoom"); }
}

let renderQueue: Promise<unknown> = Promise.resolve();
/** docx-preview positions tab stops from a timer 500 ms after it finishes, using whatever zoom and
 *  visibility the document has at that moment. Take that timer instead, so the viewer can run it when
 *  the document is visible and unzoomed. Renders are queued because the timer is caught globally. */
export function captureTabStops(render: () => Promise<unknown>): Promise<(() => void) | null> {
  const run = async () => {
    const original = window.setTimeout;
    let task: (() => void) | null = null;
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...rest: unknown[]) => {
      if (!task && timeout === 500 && typeof handler === "function" && /refreshTabStops/.test(new Error().stack ?? "")) {
        task = handler as () => void;
        return 0;
      }
      return original(handler, timeout, ...rest);
    }) as typeof window.setTimeout;
    try { await render(); } finally { window.setTimeout = original; }
    return task;
  };
  const result = renderQueue.then(run, run);
  // The queue only orders renders. It must not keep the result: the timer taken from the library
  // holds the tab elements, and through them the whole drawn document, after its viewer is closed.
  renderQueue = result.then(() => undefined, () => undefined);
  return result;
}
