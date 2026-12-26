// Workbook bytes -> what the grid draws. No React or DOM here, so it can be unit-tested
// (app/tests/xlsx-display.test.cjs).
//
// The viewer shows what Excel shows on a Korean Windows PC, so each cell is turned into its
// displayed text: SheetJS formats the value with the cell's number format, and the places where its
// US-English tables differ from Korean Excel are corrected here.
import * as XLSX from "xlsx";

/** Per-cell alignment codes kept in `SheetModel.aligns` (Excel's defaults by value type). */
export const ALIGN_LEFT = "0";
export const ALIGN_RIGHT = "1";
export const ALIGN_CENTER = "2";

/** Merged area, 0-based and inclusive; (r, c) is the cell that holds the text. */
export interface MergeArea { r: number; c: number; r2: number; c2: number }

export interface SheetModel {
  name: string;
  /** "chart" sheets hold a drawing instead of cells; nothing is drawn for them. */
  kind: "grid" | "chart";
  /** Size of the area that actually holds something (not the file's declared dimension). */
  rowCount: number;
  colCount: number;
  /** rows[r][c] is the displayed text at its real position; empty rows and cells are holes. */
  rows: (string[] | undefined)[];
  /** aligns[r][c] is an ALIGN_* character; a missing row or character means left. */
  aligns: (string | undefined)[];
  merges: MergeArea[];
}

export interface WorkbookModel {
  sheets: SheetModel[];
  /** False for delimited text, which has no sheet name worth showing. */
  named: boolean;
}

/** A-Z, AA-AZ, ... given a 0-based column index. Excel-style label. */
export function colLabel(idx: number): string {
  let s = "";
  let n = idx + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// ───────────────────────── delimited text (CSV / TSV) ─────────────────────────

/** Bytes of a text file -> string: BOM first, then strict UTF-8, then the Korean legacy code page. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Not UTF-8: Excel on Korean Windows saves "CSV" as CP949, which the "euc-kr" decoder covers.
    return new TextDecoder("euc-kr").decode(bytes);
  }
}

/** The separator that splits the first lines into the most fields (comma on a tie, as Excel assumes). */
export function guessDelimiter(text: string): string {
  const counts: Record<string, number> = { ",": 0, "\t": 0, ";": 0, "|": 0 };
  let quoted = false;
  const end = Math.min(text.length, 4096);
  for (let i = 0; i < end; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch]++;
  }
  let best = ",";
  for (const ch of ["\t", ";", "|"]) if (counts[ch] > counts[best]) best = ch;
  return best;
}

/** Split delimited text into fields, kept exactly as written (quotes removed, nothing converted). */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  const n = text.length;
  if (n === 0) return rows;
  const d = delimiter.charCodeAt(0);
  // End of an unquoted run: the next separator or line break.
  const runEnd = (from: number) => {
    let i = from;
    for (; i < n; i++) {
      const ch = text.charCodeAt(i);
      if (ch === d || ch === 10 || ch === 13) break;
    }
    return i;
  };
  let row: string[] = [];
  let i = 0;
  for (;;) {
    let field: string;
    if (text.charCodeAt(i) === 34) {
      let start = ++i;
      field = "";
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) { field += text.slice(start); i = n; break; }
        if (text.charCodeAt(q + 1) === 34) { field += text.slice(start, q + 1); i = start = q + 2; continue; }
        field += text.slice(start, q);
        i = q + 1;
        break;
      }
      // Anything between the closing quote and the separator is kept rather than dropped.
      const end = runEnd(i);
      field += text.slice(i, end);
      i = end;
    } else {
      const end = runEnd(i);
      field = text.slice(i, end);
      i = end;
    }
    row.push(field);
    if (i >= n) { rows.push(row); break; }
    const ch = text.charCodeAt(i);
    if (ch === d) {
      if (++i >= n) { row.push(""); rows.push(row); break; }
      continue;
    }
    rows.push(row);
    row = [];
    i += ch === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1;
    if (i >= n) break; // a final line break does not start another row
  }
  return rows;
}

/** One sheet from already-split text fields. */
export function textSheetModel(fields: string[][]): SheetModel {
  const rows: (string[] | undefined)[] = [];
  let rowCount = 0;
  let colCount = 0;
  for (let r = 0; r < fields.length; r++) {
    const row = fields[r];
    let last = row.length - 1;
    while (last >= 0 && row[last] === "") last--;
    if (last < 0) continue;
    rows[r] = row;
    rowCount = r + 1;
    if (last + 1 > colCount) colCount = last + 1;
  }
  return { name: "", kind: "grid", rowCount, colCount, rows, aligns: [], merges: [] };
}

function delimitedModel(bytes: Uint8Array, ext: string): WorkbookModel {
  let text = decodeText(bytes);
  let delimiter = ext === "tsv" ? "\t" : "";
  // Excel's own hint line: "sep=;" names the separator and is not data.
  const hint = /^sep=(.)\r?\n/.exec(text);
  if (hint) { delimiter = hint[1]; text = text.slice(hint[0].length); }
  return { named: false, sheets: [textSheetModel(parseDelimited(text, delimiter || guessDelimiter(text)))] };
}

// ───────────────────────── number formats ─────────────────────────

/** What SheetJS exposes of a cell (`cellNF: true`, `cellDates: false`). */
export interface CellLike {
  t: string;
  v?: unknown;
  /** Text SheetJS formatted with its own (US English) tables. */
  w?: string;
  /** Number format; missing when the file uses a built-in id SheetJS has no entry for. */
  z?: string | number;
}

const ERROR_TEXT: Record<number, string> = {
  0x00: "#NULL!", 0x07: "#DIV/0!", 0x0f: "#VALUE!", 0x17: "#REF!", 0x1d: "#NAME?", 0x24: "#NUM!", 0x2a: "#N/A", 0x2b: "#GETTING_DATA",
};

// Built-in formats whose meaning depends on the Windows region. SheetJS carries the US spelling;
// these are what the same ids mean in Korean Excel.
const KOREAN_BUILTIN: Record<string, string> = {
  "m/d/yy": "yyyy-mm-dd",
  "m/d/yy h:mm": "yyyy-mm-dd h:mm",
  "#,##0 ;(#,##0)": "#,##0;-#,##0",
  "#,##0 ;[Red](#,##0)": "#,##0;[Red]-#,##0",
  "#,##0.00;(#,##0.00)": "#,##0.00;-#,##0.00",
  "#,##0.00;[Red](#,##0.00)": "#,##0.00;[Red]-#,##0.00",
};

const WEEKDAYS = "일월화수목금토";
// Stand-ins for the weekday (private-use characters) placed inside a quoted literal; they are
// replaced after SheetJS has formatted the rest.
const WEEKDAY_SHORT = String.fromCharCode(0xe000);
const WEEKDAY_LONG = String.fromCharCode(0xe001);
/** How SheetJS prints a US short date; used to recognise built-in date ids it gave no format for. */
const US_SHORT_DATE = /^\d{1,2}\/\d{1,2}\/\d{2}$/;

/** Rewrite a format piece by piece: `raw` gets the format codes, `bracket` gets each `[...]` section;
 *  quoted text, escaped characters and the character after `_` or `*` are passed through. */
function mapFormat(fmt: string, raw: (codes: string) => string, bracket: (section: string) => string): string {
  let out = "";
  let run = "";
  const flush = () => { if (run) { out += raw(run); run = ""; } };
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (ch === '"') {
      const end = fmt.indexOf('"', i + 1);
      const stop = end < 0 ? fmt.length - 1 : end;
      flush(); out += fmt.slice(i, stop + 1); i = stop;
    } else if (ch === "\\" || ch === "_" || ch === "*") {
      flush(); out += fmt.slice(i, i + 2); i++;
    } else if (ch === "[") {
      const end = fmt.indexOf("]", i + 1);
      const stop = end < 0 ? fmt.length - 1 : end;
      flush(); out += bracket(fmt.slice(i, stop + 1)); i = stop;
    } else run += ch;
  }
  flush();
  return out;
}

interface FormatPlan {
  /** Format to hand to SheetJS, or null when the text it already produced is right. */
  fmt: string | null;
  general: boolean;
  /** A date or time format (its value is not a rounded amount). */
  date: boolean;
  /** The plan stands for the built-in short date, which SheetJS may already have written as yyyy-mm-dd. */
  shortDate: boolean;
  weekday: boolean;
  koreanAmPm: boolean;
  /** value -> text, because the same dates and amounts repeat down a column. */
  cache: Map<number, string>;
}

const plans = new Map<string, FormatPlan>();

function planFor(z: string): FormatPlan {
  let plan = plans.get(z);
  if (plan) return plan;
  let korean = false;
  let systemDate = false;
  let systemTime = false;
  let fmt = mapFormat(z, codes => codes, section => {
    const inner = section.slice(1, -1);
    // [DBNum1..4] spell numbers out in Hangul/Hanja; SheetJS cannot, so the digits are shown instead.
    if (/^DBNum\d+$/i.test(inner)) return "";
    if (inner[0] !== "$") return section;
    const dash = inner.indexOf("-");
    const locale = dash < 0 ? "" : inner.slice(dash + 1);
    if (/^(F800|x-sysdate)$/i.test(locale)) systemDate = true;
    else if (/^(F400|x-systime)$/i.test(locale)) systemTime = true;
    else if (/^([0-9A-F]*0)?412$/i.test(locale) || /^ko\b/i.test(locale)) korean = true;
    // A locale without a currency symbol ("[$-412]"): SheetJS would print "$" for it.
    return dash === 1 ? "" : section;
  });
  let weekday = false;
  let koreanAmPm = false;
  let date = systemDate || systemTime;
  if (systemDate) {
    // "Long date" of the Windows region.
    fmt = `yyyy"년" m"월" d"일" "${WEEKDAY_LONG}"`;
    weekday = true;
  } else if (systemTime) {
    fmt = "AM/PM h:mm:ss";
    koreanAmPm = true;
  } else {
    fmt = KOREAN_BUILTIN[fmt] ?? fmt;
    let codes = "";
    mapFormat(fmt, run => (codes += run, run), section => section);
    const hasKoreanWeekday = /aaa/i.test(codes);
    if (hasKoreanWeekday || XLSX.SSF.is_date(fmt)) {
      date = true;
      koreanAmPm = korean && /AM\/PM/i.test(codes);
      weekday = hasKoreanWeekday || (korean && /ddd/i.test(codes));
      fmt = mapFormat(fmt, run => {
        // "/" is the region's date separator, which is "-" in Korea.
        let s = run.replace(/AM\/PM|A\/P|\//gi, m => (m.length > 1 ? m : "-"));
        // aaa / aaaa: weekday in Korean (금 / 금요일). SheetJS prints the letters as they are.
        s = s.replace(/a{3,}/gi, m => `"${m.length > 3 ? WEEKDAY_LONG : WEEKDAY_SHORT}"`);
        if (korean) {
          s = s.replace(/d{3,}/gi, m => `"${m.length > 3 ? WEEKDAY_LONG : WEEKDAY_SHORT}"`);
          s = s.replace(/m{3,}/gi, m => (m.length === 3 ? "m" : m.length === 4 ? 'm"월"' : m));
        }
        return s;
      }, section => section);
    }
  }
  const general = /^general$/i.test(fmt.trim());
  const changed = fmt !== z || weekday || koreanAmPm;
  plan = { fmt: changed && !general ? fmt : null, general, date, shortDate: z === "m/d/yy", weekday, koreanAmPm, cache: new Map() };
  plans.set(z, plan);
  return plan;
}

function generalText(v: number): string {
  return XLSX.SSF.format("General", v);
}

/** SheetJS throws on the few format codes it does not implement; show the plain number then. */
function formatOrGeneral(fmt: string, v: number, date1904: boolean): string {
  try {
    return XLSX.SSF.format(fmt, v, { date1904 });
  } catch {
    return generalText(v);
  }
}

function formatWithPlan(plan: FormatPlan, fmt: string, v: number, date1904: boolean): string {
  let text: string = XLSX.SSF.format(fmt, v, { date1904 });
  if (plan.weekday || plan.koreanAmPm) {
    const date = XLSX.SSF.parse_date_code(v, { date1904 });
    if (date) {
      const day = WEEKDAYS[date.q] ?? "";
      if (plan.weekday) text = text.split(WEEKDAY_SHORT).join(day).split(WEEKDAY_LONG).join(day + "요일");
      if (plan.koreanAmPm) text = text.replace(/AM|PM/, m => (m === "AM" ? "오전" : "오후"));
    }
  }
  return text;
}

/** True when some decimal place of the value ends in exactly 5 (30866.175, 1.005, 0.125). */
function onRoundingHalf(v: number): boolean {
  if (Number.isInteger(v)) return false;
  let t = Math.abs(v);
  for (let d = 0; d < 9 && t < 1e14; d++, t *= 10) {
    const frac = t - Math.floor(t);
    if (Math.abs(frac - 0.5) <= t * 2e-15 + 1e-12) return true;
  }
  return false;
}

function numberText(cell: CellLike, date1904: boolean): string {
  let v = cell.v as number;
  let z = cell.z;
  if (z === "General") return cell.w ?? generalText(v);
  if (typeof z !== "string") {
    // A built-in id outside SheetJS's table (27-36, 50-58 are region-specific dates): it fell back
    // to the US short date, so treat it as the short date. Anything else keeps SheetJS's text.
    if (cell.w !== undefined && US_SHORT_DATE.test(cell.w)) z = "m/d/yy";
    else return cell.w ?? generalText(v);
  }
  const plan = planFor(z);
  if (plan.general) return generalText(v);
  // Excel rounds the decimal value it holds to 15 digits (30866.175 shows as 30,866.18); SheetJS
  // rounds the binary value, which lies a hair below (30866.17499... gives 30,866.17). A value on
  // such a half is stepped two units in the last place away from zero before it is formatted.
  if (!plan.date && onRoundingHalf(v)) v *= 1 + 2 * Number.EPSILON;
  // Excel keeps 15 significant digits; a longer integer shows zeros after them.
  else if ((v >= 1e15 || v <= -1e15) && Number.isFinite(v)) v = Number(v.toPrecision(15));
  const fmt = plan.fmt;
  if (fmt === null) return v === cell.v && cell.w !== undefined ? cell.w : formatOrGeneral(z, v, date1904);
  if (plan.shortDate) {
    // The workbook is read with dateNF "yyyy-mm-dd", so id 14 usually arrives already corrected.
    const w = cell.w;
    if (w !== undefined && w.length === 10 && w.charCodeAt(4) === 45 && w.charCodeAt(7) === 45) return w;
  }
  const cache = date1904 ? null : plan.cache;
  let text = cache?.get(v);
  if (text === undefined) {
    try {
      text = formatWithPlan(plan, fmt, v, date1904);
    } catch {
      // A format SheetJS cannot evaluate: its own attempt, or the plain number.
      text = cell.w ?? generalText(v);
    }
    if (cache && cache.size < 20000) cache.set(v, text);
  }
  return text;
}

/** Text Excel displays for a cell. `verbatim` keeps SheetJS's text for numbers (see OpenDocument). */
export function cellText(cell: CellLike, date1904 = false, verbatim = false): string {
  switch (cell.t) {
    case "n":
      if (typeof cell.v !== "number") return cell.w ?? "";
      return verbatim ? cell.w ?? generalText(cell.v) : numberText(cell, date1904);
    case "s":
      return cell.w ?? (cell.v == null ? "" : String(cell.v));
    case "b":
      return cell.v ? "TRUE" : "FALSE";
    case "e":
      return cell.w ?? ERROR_TEXT[cell.v as number] ?? "#ERROR!";
    case "d":
      return cell.w ?? String(cell.v ?? "");
    default:
      return "";
  }
}

function cellAlign(t: string): string {
  return t === "n" || t === "d" ? ALIGN_RIGHT : t === "b" || t === "e" ? ALIGN_CENTER : ALIGN_LEFT;
}

// ───────────────────────── worksheet -> grid ─────────────────────────

interface RangeLike { s: { r: number; c: number }; e: { r: number; c: number } }
/** The parts of a SheetJS worksheet that are read here (dense `!data`, or A1 keys). */
export type WorksheetLike = { [key: string]: unknown };

/** Grid model of one worksheet. The size comes from the cells that hold text, never from `!ref`:
 *  a stray formatted cell at XFD1048576 must not turn into sixteen billion empty cells. */
export function buildSheetModel(ws: WorksheetLike, name: string, date1904 = false, verbatim = false): SheetModel {
  const rows: (string[] | undefined)[] = [];
  const aligns: (string | undefined)[] = [];
  if (ws["!type"] === "chart") return { name, kind: "chart", rowCount: 0, colCount: 0, rows, aligns, merges: [] };
  let rowCount = 0;
  let colCount = 0;
  // Rows of one table repeat the same alignment pattern; share one string between them.
  const patterns = new Map<string, string>();
  const dense = ws["!data"] as (CellLike | undefined)[][] | undefined;
  if (Array.isArray(dense)) {
    // forEach skips the holes of a sparse sheet instead of walking them.
    dense.forEach((cells, r) => {
      if (!cells) return;
      let texts: string[] | undefined;
      let pattern = "";
      const take = (cell: CellLike | undefined, c: number) => {
        if (!cell) return;
        const text = cellText(cell, date1904, verbatim);
        if (text === "") return;
        (texts ??= [])[c] = text;
        const align = cellAlign(cell.t);
        if (align !== ALIGN_LEFT) pattern = pattern.padEnd(c, ALIGN_LEFT) + align;
      };
      // A plain loop is quicker for an ordinary row; a row reaching far right is mostly holes.
      if (cells.length <= 1024) for (let c = 0; c < cells.length; c++) take(cells[c], c);
      else cells.forEach(take);
      if (!texts) return;
      rows[r] = texts;
      if (pattern) {
        const shared = patterns.get(pattern);
        if (shared === undefined) patterns.set(pattern, pattern);
        aligns[r] = shared ?? pattern;
      }
      if (r + 1 > rowCount) rowCount = r + 1;
      if (texts.length > colCount) colCount = texts.length;
    });
  } else {
    const codes: (string[] | undefined)[] = [];
    for (const key in ws) {
      if (key.charCodeAt(0) === 33) continue; // "!ref" and friends
      const cell = ws[key] as CellLike;
      const text = cellText(cell, date1904, verbatim);
      if (text === "") continue;
      const { r, c } = XLSX.utils.decode_cell(key);
      (rows[r] ??= [])[c] = text;
      const align = cellAlign(cell.t);
      if (align !== ALIGN_LEFT) (codes[r] ??= [])[c] = align;
      if (r + 1 > rowCount) rowCount = r + 1;
      if (c + 1 > colCount) colCount = c + 1;
    }
    codes.forEach((row, r) => {
      let pattern = "";
      row?.forEach((align, c) => { pattern = pattern.padEnd(c, ALIGN_LEFT) + align; });
      if (pattern) aligns[r] = pattern;
    });
  }
  const merges: MergeArea[] = [];
  const declared = ws["!merges"] as RangeLike[] | undefined;
  if (Array.isArray(declared)) {
    for (const m of declared) {
      if (!m || (m.s.r === m.e.r && m.s.c === m.e.c)) continue;
      // A merged cell with text reaches as far as it was merged, even past the last value.
      if (rows[m.s.r]?.[m.s.c] !== undefined) {
        if (m.e.r + 1 > rowCount) rowCount = m.e.r + 1;
        if (m.e.c + 1 > colCount) colCount = m.e.c + 1;
      }
      merges.push({ r: m.s.r, c: m.s.c, r2: m.e.r, c2: m.e.c });
    }
  }
  const shown = merges
    .filter(m => m.r < rowCount && m.c < colCount)
    .map(m => ({ r: m.r, c: m.c, r2: Math.min(m.r2, rowCount - 1), c2: Math.min(m.c2, colCount - 1) }));
  return { name, kind: "grid", rowCount, colCount, rows, aligns, merges: shown };
}

/** Alignment of a cell: ALIGN_LEFT, ALIGN_RIGHT or ALIGN_CENTER. */
export function alignAt(sheet: SheetModel, r: number, c: number): string {
  return sheet.aligns[r]?.[c] ?? ALIGN_LEFT;
}

function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase();
}

/** File bytes -> sheets to show. Hidden and very-hidden sheets are left out, as in Excel. */
export function readWorkbookModel(bytes: Uint8Array, fileName: string): WorkbookModel {
  // The per-format text caches serve one workbook; kept across files they only grow (up to 20,000
  // strings for every number format ever seen).
  plans.clear();
  const ext = fileExtension(fileName);
  if (ext === "csv" || ext === "tsv") return delimitedModel(bytes, ext);
  const wb = XLSX.read(bytes, {
    type: "array",
    dense: true,
    cellNF: true,
    cellDates: false,
    cellFormula: false,
    cellHTML: false,
    // Built-in id 14 is the region's short date.
    dateNF: "yyyy-mm-dd",
  });
  const date1904 = !!wb.Workbook?.WBProps?.date1904;
  // OpenDocument stores the text each cell displayed, and SheetJS returns exactly that.
  const verbatim = ext === "ods" || ext === "fods" || wb.bookType === "ods" || wb.bookType === "fods";
  const meta = wb.Workbook?.Sheets;
  let names = wb.SheetNames.filter((_, i) => !meta?.[i]?.Hidden);
  if (!names.length) names = wb.SheetNames.slice(0, 1);
  const sheets: SheetModel[] = [];
  for (const name of names) {
    const ws = wb.Sheets[name];
    sheets.push(ws ? buildSheetModel(ws as WorksheetLike, name, date1904, verbatim) : { name, kind: "grid", rowCount: 0, colCount: 0, rows: [], aligns: [], merges: [] });
  }
  return { sheets, named: true };
}

// ───────────────────────── column widths ─────────────────────────

/** Width of a text in half-width character cells (Hangul, Hanja and kana take two). */
function textUnits(text: string, limit: number): number {
  let units = 0;
  for (let i = 0; i < text.length && units < limit; i++) {
    const code = text.charCodeAt(i);
    units += code >= 0x1100 && (code <= 0x11ff || code >= 0x2e80) ? 2 : 1;
  }
  return units;
}

/** Fit each column to the widest text among the first `sample` rows that hold something. */
export function columnWidths(sheet: SheetModel, min: number, max: number, sample = 400): number[] {
  const limit = Math.ceil((max - 18) / 7.2);
  const units: number[] = new Array(sheet.colCount);
  for (let c = 0; c < sheet.colCount; c++) units[c] = colLabel(c).length;
  // A title merged across columns must not widen its first column.
  const wide = new Set<number>();
  for (const m of sheet.merges) if (m.c2 > m.c) wide.add(m.r * sheet.colCount + m.c);
  let seen = 0;
  sheet.rows.some((row, r) => {
    row?.forEach((text, c) => {
      if (units[c] >= limit || (wide.size && wide.has(r * sheet.colCount + c))) return;
      const u = textUnits(text, limit);
      if (u > units[c]) units[c] = u;
    });
    return ++seen >= sample;
  });
  return units.map(u => Math.max(min, Math.min(max, Math.round(u * 7.2 + 18))));
}
