// Paragraph numbering ("1.", "4.1", "5.60.4", "가.") worked out the way Word does it.
//
// docx-preview draws numbers with CSS counters. That fails in three ways on real documents:
//   - a CSS counter restarted by a heading is only visible to that heading's following siblings, so
//     the sub-headings on the next page count from zero ("0.0.1");
//   - when several lists share one definition (Word's way of continuing or restarting a list), only
//     the last of them gets any rules, and the others show no number at all;
//   - a style that takes its list from the style it is based on (heading 2 based on heading 1) gets
//     the wrong level.
// Here the number text of every paragraph is computed from numbering.xml and styles.xml and handed to
// the page as an attribute; docx.css shows it in place of the library's counter.

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

export interface LevelDefinition { start: number; format: string; text: string; suffix: string; style: string; legal: boolean }
export interface NumberingDefinitions {
  /** Levels of each list definition (abstractNum), by level index. */
  definitions: Map<string, LevelDefinition[]>;
  /** List (num) → its definition, and the levels it restarts or replaces. */
  lists: Map<string, { definition: string; starts: Map<number, number>; levels: Map<number, LevelDefinition> }>;
}
export interface StyleNumbering { list?: string; level?: number }

function attribute(element: Element | undefined, name: string): string | null {
  return element ? element.getAttributeNS(WORD_NS, name) ?? element.getAttribute(`w:${name}`) : null;
}

function child(element: Element, name: string): Element | undefined {
  return Array.from(element.children).find(item => item.localName === name);
}

function children(element: Element, name: string): Element[] {
  return Array.from(element.children).filter(item => item.localName === name);
}

function parseLevel(level: Element): LevelDefinition {
  const start = parseInt(attribute(child(level, "start"), "val") ?? "1", 10);
  return {
    start: Number.isFinite(start) ? start : 1,
    format: attribute(child(level, "numFmt"), "val") ?? "decimal",
    text: attribute(child(level, "lvlText"), "val") ?? "",
    suffix: attribute(child(level, "suff"), "val") ?? "tab",
    style: attribute(child(level, "pStyle"), "val") ?? "",
    legal: child(level, "isLgl") !== undefined,
  };
}

export function parseNumberingXml(xml: string, parser: { parseFromString(text: string, type: string): { documentElement: Element } } = new DOMParser() as never): NumberingDefinitions {
  const result: NumberingDefinitions = { definitions: new Map(), lists: new Map() };
  if (!xml) return result;
  const root = parser.parseFromString(xml, "application/xml").documentElement;
  for (const definition of children(root, "abstractNum")) {
    const levels: LevelDefinition[] = [];
    for (const level of children(definition, "lvl")) levels[parseInt(attribute(level, "ilvl") ?? "0", 10)] = parseLevel(level);
    result.definitions.set(attribute(definition, "abstractNumId") ?? "", levels);
  }
  for (const list of children(root, "num")) {
    const starts = new Map<number, number>();
    const levels = new Map<number, LevelDefinition>();
    for (const override of children(list, "lvlOverride")) {
      const index = parseInt(attribute(override, "ilvl") ?? "0", 10);
      const replacement = child(override, "lvl");
      if (replacement) levels.set(index, parseLevel(replacement));
      const start = attribute(child(override, "startOverride"), "val");
      if (start !== null) starts.set(index, parseInt(start, 10));
      else if (replacement) starts.set(index, parseLevel(replacement).start);
    }
    result.lists.set(attribute(list, "numId") ?? "", { definition: attribute(child(list, "abstractNumId"), "val") ?? "", starts, levels });
  }
  return result;
}

/** The list and level each paragraph style gives its paragraphs. A style without one of the two takes
 *  it from the style it is based on (a sub-heading keeps the heading's list and only changes the level). */
export function parseStyleNumbering(xml: string, parser: { parseFromString(text: string, type: string): { documentElement: Element } } = new DOMParser() as never): Map<string, StyleNumbering> {
  const result = new Map<string, StyleNumbering>();
  if (!xml) return result;
  const root = parser.parseFromString(xml, "application/xml").documentElement;
  const own = new Map<string, StyleNumbering>();
  const parent = new Map<string, string>();
  for (const style of children(root, "style")) {
    if (attribute(style, "type") !== "paragraph") continue;
    const id = attribute(style, "styleId") ?? "";
    const based = attribute(child(style, "basedOn"), "val");
    if (based) parent.set(id, based);
    const properties = child(style, "pPr");
    const numbering = properties && child(properties, "numPr");
    const list = numbering ? attribute(child(numbering, "numId"), "val") : null;
    const level = numbering ? attribute(child(numbering, "ilvl"), "val") : null;
    own.set(id, { ...(list !== null ? { list } : {}), ...(level !== null ? { level: parseInt(level, 10) } : {}) });
  }
  for (const id of own.keys()) {
    const resolved: StyleNumbering = {};
    for (let current: string | undefined = id, depth = 0; current && depth < 20; current = parent.get(current), depth++) {
      const style = own.get(current);
      if (resolved.list === undefined && style?.list !== undefined) resolved.list = style.list;
      if (resolved.level === undefined && style?.level !== undefined) resolved.level = style.level;
    }
    if (resolved.list !== undefined) result.set(id, resolved);
  }
  return result;
}

const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
const GANADA = "가나다라마바사아자차카타파하";
const CHOSUNG = "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ";

/** A counter value written in one of Word's number formats. Unknown formats are written as digits. */
export function formatNumber(value: number, format: string): string {
  if (!(value > 0)) return String(value);
  switch (format) {
    case "lowerRoman":
    case "upperRoman": {
      let rest = value, text = "";
      for (const [amount, letters] of ROMAN) while (rest >= amount) { text += letters; rest -= amount; }
      return format === "upperRoman" ? text.toUpperCase() : text;
    }
    case "lowerLetter":
    case "upperLetter": {
      // a..z, then aa..zz: the letter repeated.
      const text = String.fromCharCode(97 + ((value - 1) % 26)).repeat(Math.floor((value - 1) / 26) + 1);
      return format === "upperLetter" ? text.toUpperCase() : text;
    }
    case "decimalZero": return value < 10 ? `0${value}` : String(value);
    case "ganada": return GANADA[(value - 1) % GANADA.length];
    case "chosung": return CHOSUNG[(value - 1) % CHOSUNG.length];
    case "decimalEnclosedCircle": return value <= 20 ? String.fromCharCode(0x2460 + value - 1) : String(value);
    case "none": return "";
    default: return String(value);
  }
}

/** Counts the numbered paragraphs of one document in reading order. */
export class NumberingState {
  private readonly counters = new Map<string, (number | undefined)[]>();
  private readonly started = new Set<string>();

  constructor(private readonly numbering: NumberingDefinitions, private readonly styles: Map<string, StyleNumbering>) {}

  private level(list: string, index: number): LevelDefinition | undefined {
    const entry = this.numbering.lists.get(list);
    return entry ? entry.levels.get(index) ?? this.numbering.definitions.get(entry.definition)?.[index] : undefined;
  }

  /** The list and level a paragraph is numbered in, from its own setting or else its style's. */
  resolve(own: { id?: string | number; level?: number } | undefined, style: string): { list: string; level: number } | null {
    const fromStyle = this.styles.get(style);
    const list = own?.id !== undefined && own.id !== null ? String(own.id) : fromStyle?.list;
    if (list === undefined || list === "0" || !this.numbering.lists.has(list)) return null;
    let level = own?.level ?? fromStyle?.level;
    if (level === undefined || !Number.isFinite(level)) {
      // A style named by one level of the list belongs to that level.
      const levels = this.numbering.definitions.get(this.numbering.lists.get(list)!.definition) ?? [];
      const linked = levels.findIndex(item => item && item.style === style && style !== "");
      level = linked >= 0 ? linked : 0;
    }
    return { list, level };
  }

  /** Count one paragraph and return its number text ("5.60.4 "), or null for bullets and unknown lists. */
  next(list: string, level: number): string | null {
    const entry = this.numbering.lists.get(list);
    const definition = this.level(list, level);
    if (!entry || !definition) return null;
    // Lists made from the same definition continue one another.
    let counters = this.counters.get(entry.definition);
    if (!counters) this.counters.set(entry.definition, counters = []);
    // A list's "start at" for a level takes effect at its first paragraph of that level, not before:
    // a list that restarts every level still shows the chapter and section numbers counted so far.
    const first = `${list}:${level}`;
    if (!this.started.has(first)) {
      this.started.add(first);
      const start = entry.starts.get(level);
      if (start !== undefined) counters[level] = start - 1;
    }
    counters[level] = (counters[level] ?? definition.start - 1) + 1;
    for (let deeper = level + 1; deeper < counters.length; deeper++) counters[deeper] = undefined;
    if (definition.format === "bullet") return null;
    const text = definition.text.replace(/%(\d)/g, (_, digit: string) => {
      const index = Number(digit) - 1;
      const part = this.level(list, index);
      const value = counters![index] ?? part?.start ?? 1;
      return formatNumber(value, definition.legal && index < level ? "decimal" : part?.format ?? "decimal");
    });
    return text + (definition.suffix === "nothing" ? "" : " ");
  }
}
