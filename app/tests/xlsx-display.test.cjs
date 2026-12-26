const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/hookFixture.cjs');
const XLSX = require('../../library/xlsx-lib/node_modules/xlsx');

// The spreadsheet viewer shows what Excel shows on a Korean PC. Everything that decides the
// displayed text and where it sits lives in sheetModel.ts; the expected texts below were read
// from Excel itself (Range.Text) for the same values and formats.
const model = fixture('../../../library/xlsx-lib/src/lib/sheetModel.ts', { xlsx: XLSX }, { TextDecoder }).exports;
// The module runs in its own realm: compare plain copies (holes become null).
const plain = value => JSON.parse(JSON.stringify(value));

const DAY = 46346;               // 2026-11-20, a Friday
const MOMENT = 46346.6046875;    // 2026-11-20 14:30:45
/** A numeric cell as SheetJS hands it over: value, format, and its own (US English) text. */
const cell = (v, z) => ({ t: 'n', v, z, w: (() => { try { return XLSX.SSF.format(z, v); } catch { return undefined; } })() });
const shown = (v, z, date1904 = false) => model.cellText(cell(v, z), date1904);

test('numbers follow their format instead of showing the stored value', () => {
  for (const [v, z, text] of [
    [1234567, '#,##0', '1,234,567'], [1234567.891, '#,##0.00', '1,234,567.89'], [2.5, '0', '3'],
    [1234567, '"₩"#,##0', '₩1,234,567'], [1234567, '[$₩-412]#,##0', '₩1,234,567'], [1234.5, '[$$-409]#,##0.00', '$1,234.50'],
    [0.1234, '0%', '12%'], [0.1234, '0.00%', '12.34%'], [-1234, '#,##0_);\\(#,##0\\)', '(1,234)'], [-1234, '#,##0;"△"#,##0', '△1,234'],
    [123456789, '0.00E+00', '1.23E+08'], [2.5, '# ?/?', '2 1/2'], [6236, '00000', '06236'],
    [1012345678, '0##\\-####\\-####', '010-1234-5678'], [9001011234567, '000000\\-0000000', '900101-1234567'],
    [1234567890, '#,##0.0,,"백만"', '1,234.6백만'], [15000, '#,##0"원"', '15,000원'], [0, '#,##0;\\-#,##0;"-"', '-'],
    [150, '[>=100]"큼";[<100]"작음"', '큼'],
  ]) assert.equal(shown(v, z), text, z);
});

test('a value that ends in 5 rounds away from zero, as Excel rounds the decimal it shows', () => {
  // 30866.175 is stored as 30866.17499...; rounding the stored binary value gives 30,866.17.
  for (const [v, z, text] of [
    [30866.175, '#,##0.00', '30,866.18'], [24685169.165, '#,##0.00', '24,685,169.17'], [1.005, '0.00', '1.01'], [-1.005, '0.00', '-1.01'],
    [0.125, '0.00', '0.13'], [2.5, '0', '3'], [0.0125, '0.0%', '1.3%'], [1234.5, '#,##0', '1,235'], [-1234.5, '#,##0 ;[Red](#,##0)', '-1,235'],
    // Not on a half: nothing changes.
    [2.4999999, '0', '2'], [30866.1749, '#,##0.00', '30,866.17'], [1.0049, '0.00', '1.00'], [1.2345, '0.00', '1.23'],
  ]) assert.equal(shown(v, z), text, `${v} as ${z}`);
  // A time is not an amount: 23:59:59 stays 23:59:59.
  assert.equal(shown(DAY + 0.999988425925926, 'h:mm:ss'), '23:59:59');
});

test('General numbers have no floating point noise and switch to exponents like Excel', () => {
  for (const [v, text] of [[0.1 + 0.2, '0.3'], [10 / 3, '3.333333333'], [1234567890123, '1.23457E+12'], [0.000000123, '0.000000123'], [1234567, '1234567']]) {
    assert.equal(model.cellText({ t: 'n', v, z: 'General', w: XLSX.SSF.format('General', v) }), text);
    assert.equal(model.cellText({ t: 'n', v, z: 'General' }), text, 'also without text from the parser');
  }
});

test('region-dependent built-in formats mean what they mean in Korean Excel', () => {
  // id 14 / 22: the short date is yyyy-mm-dd, not the US m/d/yy that SheetJS carries.
  assert.equal(shown(DAY, 'm/d/yy'), '2026-11-20');
  assert.equal(model.cellText({ t: 'n', v: DAY, z: 'm/d/yy', w: '2026-11-20' }), '2026-11-20', 'already corrected by dateNF');
  assert.equal(shown(MOMENT, 'm/d/yy h:mm'), '2026-11-20 14:30');
  // Built-in date ids SheetJS has no entry for arrive without a format on their first cell and
  // with the fallback format on the next ones: both must read the same.
  assert.equal(model.cellText({ t: 'n', v: DAY, w: '11/20/26' }), '2026-11-20');
  assert.equal(model.cellText({ t: 'n', v: DAY, z: 'm/d/yy', w: '11/20/26' }), '2026-11-20');
  // ids 37-40: a minus sign, not parentheses.
  assert.equal(shown(-1234, '#,##0 ;(#,##0)'), '-1,234');
  assert.equal(shown(-1234, '#,##0 ;[Red](#,##0)'), '-1,234');
  assert.equal(shown(-1234.5, '#,##0.00;[Red](#,##0.00)'), '-1,234.50');
  assert.equal(shown(1234, '#,##0 ;[Red](#,##0)'), '1,234');
});

test('dates use the Korean date separator, weekday names and 오전/오후', () => {
  for (const [v, z, text] of [
    [DAY, 'yyyy/mm/dd', '2026-11-20'], [MOMENT, 'yyyy/mm/dd\\ hh:mm', '2026-11-20 14:30'], [MOMENT, 'yyyy/mm/dd\\ hh:mm:ss', '2026-11-20 14:30:45'],
    [DAY, 'd/mmm/yy', '20-Nov-26'], [DAY, 'm\\/d\\/yyyy', '11/20/2026'], [DAY, 'yyyy\\.mm\\.dd', '2026.11.20'],
    [DAY, 'yyyy"년"\\ m"월"\\ d"일"', '2026년 11월 20일'], [DAY, 'm"월"\\ d"일"', '11월 20일'],
    [DAY, 'aaa', '금'], [DAY, 'aaaa', '금요일'], [DAY, 'yyyy/mm/dd\\(aaa\\)', '2026-11-20(금)'],
    [DAY, 'dddd', 'Friday'], [DAY, 'mmm-yy', 'Nov-26'],
    [DAY, '[$-412]yyyy"년"\\ m"월"\\ d"일"\\ dddd', '2026년 11월 20일 금요일'],
    [DAY, '[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy', '2026년 11월 20일 금요일'],
    [MOMENT, '[$-412]AM/PM\\ h:mm:ss', '오후 2:30:45'], [0.25, '[$-412]AM/PM\\ h:mm', '오전 6:00'], [MOMENT, '[$-F400]h:mm:ss\\ AM/PM', '오후 2:30:45'],
    [MOMENT, 'h:mm AM/PM', '2:30 PM'], [MOMENT, 'h"시"\\ mm"분"\\ ss"초"', '14시 30분 45초'],
    [DAY + 0.999988425925926, 'yyyy/mm/dd\\ hh:mm:ss', '2026-11-20 23:59:59'],
    [1, 'yyyy/mm/dd', '1900-01-01'], [60, 'yyyy/mm/dd', '1900-02-29'], [61, 'yyyy/mm/dd', '1900-03-01'],
  ]) assert.equal(shown(v, z), text, z);
});

test('a time has no date in front of it and a duration counts past 24 hours', () => {
  assert.equal(shown(0.5, 'h:mm'), '12:00');
  assert.equal(shown(0.604166666666667, 'h:mm:ss'), '14:30:00');
  assert.equal(shown(1.5, '[h]:mm:ss'), '36:00:00');
  assert.equal(shown(0.05, '[mm]:ss'), '72:00');
});

test('the 1904 date system is honoured', () => {
  assert.equal(model.cellText({ t: 'n', v: DAY - 1462, z: 'yyyy/mm/dd', w: '2022/11/19' }, true), '2026-11-20');
  assert.equal(model.cellText({ t: 'n', v: DAY - 1462, z: 'aaaa' }, true), '금요일');
  assert.equal(shown(DAY, 'yyyy/mm/dd'), '2026-11-20', 'and does not leak into the next workbook');
});

test('what SheetJS cannot format falls back to something readable (known limits)', () => {
  // A locale tag without a currency symbol: SheetJS would print "$1,234".
  assert.equal(shown(1234, '[$-412]#,##0'), '1,234');
  // [DBNum] spells the number in Hangul/Hanja in Excel; the digits are shown here.
  assert.equal(shown(1234, '[DBNum4][$-412]General'), '1234');
  assert.equal(shown(1234, '[DBNum1][$-412]General'), '1234');
  // A format code SheetJS rejects.
  assert.equal(model.cellText({ t: 'n', v: 12.5, z: '#,##0.###' }), '12.5');
  // 15 significant digits, as Excel keeps.
  assert.equal(shown(1234567890123456, '0'), '1234567890123460');
});

test('errors, booleans and text', () => {
  assert.equal(model.cellText({ t: 'e', v: 7, w: '#DIV/0!' }), '#DIV/0!');
  for (const [code, text] of [[0, '#NULL!'], [7, '#DIV/0!'], [15, '#VALUE!'], [23, '#REF!'], [29, '#NAME?'], [36, '#NUM!'], [42, '#N/A']]) assert.equal(model.cellText({ t: 'e', v: code }), text);
  assert.equal(model.cellText({ t: 'b', v: true }), 'TRUE');
  assert.equal(model.cellText({ t: 'b', v: false }), 'FALSE');
  assert.equal(model.cellText({ t: 's', v: '0012', z: '@', w: '0012' }), '0012');
  assert.equal(model.cellText({ t: 's', v: '=1+1' }), '=1+1');
  assert.equal(model.cellText({ t: 'z' }), '');
  // OpenDocument: the file stores the text each cell displayed; it is kept as it is.
  assert.equal(model.cellText({ t: 'n', v: DAY, z: 'm"/"dd"/"yyyy', w: '11/20/2026' }, false, true), '11/20/2026');
});

// ───────── whole files: a minimal .xlsx written here, part by part ─────────
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const text = (ref, value) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
const number = (ref, value, style = 0) => `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
function xlsx({ sheets, formats = [], custom = [], date1904 = false }) {
  const zip = XLSX.CFB.utils.cfb_new();
  const add = (name, xml) => XLSX.CFB.utils.cfb_add(zip, name, Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + xml, 'utf8'));
  add('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
  add('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  add('xl/workbook.xml', `<workbook xmlns="${NS}" xmlns:r="${REL}"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ''} r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  add('xl/_rels/workbook.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId99" Type="${REL}/styles" Target="styles.xml"/></Relationships>`);
  // Cell style n uses number format id formats[n-1]; style 0 is General.
  add('xl/styles.xml', `<styleSheet xmlns="${NS}">${custom.length ? `<numFmts count="${custom.length}">${custom.map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${code}"/>`).join('')}</numFmts>` : ''}<fonts count="1"><font><sz val="11"/><name val="맑은 고딕"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${formats.length + 1}">${[0, ...formats].map(id => `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('')}</cellXfs></styleSheet>`);
  sheets.forEach((s, i) => add(`xl/worksheets/sheet${i + 1}.xml`, `<worksheet xmlns="${NS}">${s.dimension ? `<dimension ref="${s.dimension}"/>` : ''}<sheetData>${s.rows.map(([r, cells]) => `<row r="${r}">${cells}</row>`).join('')}</sheetData>${s.merges ? `<mergeCells count="${s.merges.length}">${s.merges.map(ref => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : ''}</worksheet>`));
  return new Uint8Array(XLSX.CFB.write(zip, { fileType: 'zip', type: 'buffer' }));
}
const at = (sheet, ref) => { const { r, c } = XLSX.utils.decode_cell(ref); return [sheet.rows[r]?.[c] ?? '', model.alignAt(sheet, r, c)]; };
const L = model.ALIGN_LEFT, R = model.ALIGN_RIGHT, C = model.ALIGN_CENTER;

test('a workbook is read into displayed text with Excel\'s default alignment', () => {
  // formats: 1 = #,##0  2 = short date (14)  3 = date-time (22)  4 = built-in 31  5 = built-in 38  6 = custom
  const file = xlsx({
    formats: [3, 14, 22, 31, 38, 164], custom: [[164, '[$-412]AM/PM\\ h:mm']],
    sheets: [{ name: '서식', rows: [
      [1, text('A1', '이름') + text('B1', '값')],
      [2, text('A2', '금액') + number('B2', 1234567, 1)],
      [3, text('A3', '날짜') + number('B3', DAY, 2) + number('C3', DAY + 1, 2)],
      [4, text('A4', '일시') + number('B4', MOMENT, 3)],
      [5, text('A5', '한글 날짜') + number('B5', DAY, 4) + number('C5', DAY + 1, 4)],
      [6, text('A6', '음수') + number('B6', -1234, 5) + number('C6', -5, 5)],
      [7, text('A7', '오전오후') + number('B7', 0.604166666666667, 6)],
      [8, text('A8', '오류') + '<c r="B8" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="C8" t="e"><f>NA()</f><v>#N/A</v></c>'],
      [9, text('A9', '논리') + '<c r="B9" t="b"><v>1</v></c>'],
      [10, text('A10', '소수') + number('B10', '0.30000000000000004') + '<c r="C10" t="str"><f>TEXT(1,"0")</f><v>0012</v></c>'],
    ] }],
  });
  const book = model.readWorkbookModel(file, 'D:\\문서\\시험.XLSX');
  assert.equal(book.named, true);
  const sheet = book.sheets[0];
  assert.deepEqual([sheet.name, sheet.kind, sheet.rowCount, sheet.colCount], ['서식', 'grid', 10, 3]);
  assert.deepEqual(plain(['A1', 'B2', 'B3', 'C3', 'B4', 'B5', 'C5', 'B6', 'C6', 'B7', 'B8', 'C8', 'B9', 'B10', 'C10'].map(ref => at(sheet, ref))), [
    ['이름', L], ['1,234,567', R], ['2026-11-20', R], ['2026-11-21', R], ['2026-11-20 14:30', R],
    // Built-in 31 is yyyy"년" mm"월" dd"일" in Korean Excel; SheetJS cannot tell it from the short date.
    ['2026-11-20', R], ['2026-11-21', R],
    ['-1,234', R], ['-5', R], ['오후 2:30', R], ['#DIV/0!', C], ['#N/A', C], ['TRUE', C], ['0.3', R], ['0012', L],
  ]);
});

test('cells keep their real position and the grid is as large as its content', () => {
  const file = xlsx({ sheets: [
    // Data starts at C5; row 7 is empty and row 9 exists without cells.
    { name: '오프셋', dimension: 'C5:G8', rows: [[5, text('C5', '머리') + text('D5', 'D5')], [6, text('C6', 'C6') + number('D6', 100)], [8, text('C8', 'C8')], [9, '']] },
    // A stray formatted cell at the far corner: five values, 17 billion declared cells.
    { name: '부풀림', dimension: 'A1:XFD1048576', rows: [[1, text('A1', '행1') + number('B1', 1)], [2, text('A2', '행2') + number('B2', 2) + number('C2', 3)], [1048576, '<c r="XFD1048576" s="0"/>']] },
    { name: '빈시트', rows: [] },
  ] });
  const started = Date.now();
  const book = model.readWorkbookModel(file, 'offset.xlsx');
  assert.ok(Date.now() - started < 2000, 'opens at once');
  const [offset, inflated, empty] = book.sheets;
  assert.deepEqual([offset.rowCount, offset.colCount], [8, 4]);
  assert.deepEqual(plain([at(offset, 'C5'), at(offset, 'D6'), at(offset, 'C8'), at(offset, 'A1')]), [['머리', L], ['100', R], ['C8', L], ['', L]]);
  assert.deepEqual(plain(offset.rows.slice(0, 4)), [null, null, null, null], 'rows above the data stay empty');
  assert.deepEqual([inflated.rowCount, inflated.colCount], [2, 3]);
  assert.deepEqual([empty.rowCount, empty.colCount, empty.kind], [0, 0, 'grid']);
});

test('a real value at the last cell of a sheet does not allocate by area', () => {
  const last = []; last[16383] = { t: 'n', v: 1, z: 'General', w: '1' };
  const data = [[{ t: 's', v: '처음' }]]; data[1048575] = last;
  for (const ws of [{ '!ref': 'A1:XFD1048576', '!data': data }, { '!ref': 'A1:XFD1048576', A1: { t: 's', v: '처음' }, XFD1048576: last[16383] }]) {
    const sheet = model.buildSheetModel(ws, '끝');
    assert.deepEqual([sheet.rowCount, sheet.colCount], [1048576, 16384]);
    assert.equal(Object.keys(sheet.rows).length, 2, 'only the two rows that hold something exist');
    assert.deepEqual(plain([at(sheet, 'A1'), at(sheet, 'XFD1048576'), at(sheet, 'B2')]), [['처음', L], ['1', R], ['', L]]);
    assert.equal(model.columnWidths(sheet, 56, 360).length, 16384);
  }
});

test('hidden and very hidden sheets are not listed; a workbook of only hidden sheets shows its first', () => {
  const rows = [[1, text('A1', '값')]];
  const names = file => model.readWorkbookModel(file, 'a.xlsx').sheets.map(s => s.name);
  assert.deepEqual(plain(names(xlsx({ sheets: [{ name: '보임', rows }, { name: '숨김', state: 'hidden', rows }, { name: '매우숨김', state: 'veryHidden', rows }, { name: '끝', rows }] }))), ['보임', '끝']);
  assert.deepEqual(plain(names(xlsx({ sheets: [{ name: '숨김1', state: 'hidden', rows }, { name: '숨김2', state: 'hidden', rows }] }))), ['숨김1']);
});

test('the 1904 date system of a workbook reaches its cells', () => {
  const sheet = model.readWorkbookModel(xlsx({ date1904: true, formats: [14, 164], custom: [[164, 'yyyy/mm/dd\\ hh:mm']], sheets: [{ name: 'S', rows: [[1, number('A1', DAY - 1462, 1) + number('B1', MOMENT - 1462, 2)]] }] }), 'a.xlsx').sheets[0];
  assert.deepEqual(plain([at(sheet, 'A1'), at(sheet, 'B1')]), [['2026-11-20', R], ['2026-11-20 14:30', R]]);
});

test('merged areas are part of the model', () => {
  const file = xlsx({ sheets: [{ name: '병합', merges: ['A1:F1', 'A3:A5', 'H2:H2', 'D2:H3', 'K20:L21'], rows: [
    [1, text('A1', '제목')], [2, text('A2', '지역') + text('B2', '담당')], [3, text('A3', '수도권') + text('B3', '김민수')], [4, text('B4', '이서연')], [5, text('B5', '박지훈')],
  ] }] });
  const sheet = model.readWorkbookModel(file, 'a.xlsx').sheets[0];
  // The title's merge reaches column F although the data ends at B. An empty merge does not
  // enlarge the grid: D2:H3 is cut at column F, K20:L21 lies outside and is dropped, and a
  // "merge" of one cell is nothing.
  assert.deepEqual([sheet.rowCount, sheet.colCount], [5, 6]);
  assert.deepEqual(plain(sheet.merges), [{ r: 0, c: 0, r2: 0, c2: 5 }, { r: 2, c: 0, r2: 4, c2: 0 }, { r: 1, c: 3, r2: 2, c2: 5 }]);
  // A title merged across columns does not widen its first column.
  const widths = plain(model.columnWidths(sheet, 56, 360));
  assert.equal(widths.length, 6);
  assert.ok(widths[0] < 100, 'column A fits 수도권, not the merged title: ' + widths[0]);
});

test('column widths count Hangul as two cells and stay within the limits', () => {
  const sheet = model.textSheetModel([['a', '가나다라마바사아자차', 'x'.repeat(500)], ['', 'ab', '']]);
  assert.deepEqual(plain(model.columnWidths(sheet, 56, 360)), [56, Math.round(20 * 7.2 + 18), 360]);
});

test('a chart sheet is a sheet without cells', () => {
  const sheet = model.buildSheetModel({ '!type': 'chart', '!ref': 'A1:B6', A1: { t: 's', v: '차트의 원본 값' } }, '차트');
  assert.deepEqual([sheet.kind, sheet.rowCount, sheet.colCount], ['chart', 0, 0]);
});

// ───────── CSV / TSV ─────────
const ascii = s => [...Buffer.from(s, 'latin1')];
const CP949 = { 이름: [0xc0, 0xcc, 0xb8, 0xa7], 김민수: [0xb1, 0xe8, 0xb9, 0xce, 0xbc, 0xf6] };

test('text files are decoded by BOM, then strict UTF-8, then CP949', () => {
  const korean = '이름,김민수';
  assert.equal(model.decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from(korean, 'utf8')])), korean, 'UTF-8 with BOM');
  assert.equal(model.decodeText(new Uint8Array(Buffer.from(korean, 'utf8'))), korean, 'UTF-8 without BOM');
  assert.equal(model.decodeText(new Uint8Array([...CP949.이름, 0x2c, ...CP949.김민수])), korean, 'CP949');
  assert.equal(model.decodeText(new Uint8Array([0xff, 0xfe, ...Buffer.from(korean, 'utf16le')])), korean, 'UTF-16 LE');
  assert.equal(model.decodeText(new Uint8Array([0xfe, 0xff, ...Buffer.from(korean, 'utf16le').swap16()])), korean, 'UTF-16 BE');
  assert.equal(model.decodeText(new Uint8Array(ascii('a,b'))), 'a,b');
});

test('delimited text is split without changing any field', () => {
  assert.deepEqual(plain(model.parseDelimited('a,b,c\r\n1,"x, y","줄\n바꿈"\r\n"따옴표 ""안""",,\r\n', ',')), [['a', 'b', 'c'], ['1', 'x, y', '줄\n바꿈'], ['따옴표 "안"', '', '']]);
  assert.deepEqual(plain(model.parseDelimited('a\tb\nc\td', '\t')), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(plain(model.parseDelimited('a,b\rc,d\r', ',')), [['a', 'b'], ['c', 'd']], 'old Mac line ends');
  assert.deepEqual(plain(model.parseDelimited('', ',')), []);
  assert.deepEqual(plain(model.parseDelimited('"끝나지 않은, 따옴표', ',')), [['끝나지 않은, 따옴표']]);
  assert.equal(model.guessDelimiter('이름;값;비고\r\n가;1,5;x'), ';');
  assert.equal(model.guessDelimiter('a,b;c\r\n'), ',');
  assert.equal(model.guessDelimiter('a\tb\tc,d\n'), '\t');
  assert.equal(model.guessDelimiter('한 칸'), ',');
});

test('CSV values stay as typed: no numbers, dates or formulas are made of them', () => {
  const body = ',0012,1e5,2026-11-20,=1+1,"1,234,567",1234567890123456,010-1234-5678,50%,TRUE\r\n';
  const book = model.readWorkbookModel(new Uint8Array([...CP949.이름, ...ascii(',code,exp,date,formula,amount,id,phone,rate,flag\r\n'), ...CP949.김민수, ...ascii(body)]), 'D:\\자료\\명단.csv');
  assert.equal(book.named, false, 'a text file has no sheet name to show');
  const sheet = book.sheets[0];
  assert.deepEqual([sheet.rowCount, sheet.colCount], [2, 10]);
  assert.deepEqual(plain(sheet.rows[1]), ['김민수', '0012', '1e5', '2026-11-20', '=1+1', '1,234,567', '1234567890123456', '010-1234-5678', '50%', 'TRUE']);
  assert.equal(sheet.rows[0][0], '이름');
  assert.deepEqual(plain(sheet.aligns), [], 'typed text is left aligned');
});

test('the extension decides how a text file is read, not its first characters', () => {
  const read = (content, name) => plain(model.readWorkbookModel(new Uint8Array(Buffer.from(content, 'utf8')), name).sheets[0].rows);
  // Leading "ID", "PK" and "<" make format sniffers take a CSV for SYLK, a zip or HTML.
  assert.deepEqual(read('ID,이름\r\n1,가\r\n', 'a.csv'), [['ID', '이름'], ['1', '가']]);
  assert.deepEqual(read('PK,값\r\n<b>,1\r\n', 'a.csv'), [['PK', '값'], ['<b>', '1']]);
  assert.deepEqual(read('<html>,x\r\n', 'a.CSV'), [['<html>', 'x']]);
  assert.deepEqual(read('a\tb,c\r\n0012\t1e5\r\n', 'a.tsv'), [['a', 'b,c'], ['0012', '1e5']]);
  assert.deepEqual(read('이름;값\r\n가;1,5\r\n', 'a.csv'), [['이름', '값'], ['가', '1,5']], 'semicolon list');
  assert.deepEqual(read('sep=|\r\na|b,c\r\n', 'a.csv'), [['a', 'b,c']], 'Excel separator hint');
  assert.deepEqual(read('a,b\r\n\r\n,\r\nc\r\n\r\n', 'a.csv'), [['a', 'b'], null, null, ['c']], 'blank lines keep their place, trailing ones are dropped');
});

test('column letters', () => {
  assert.deepEqual([0, 25, 26, 701, 702, 16383].map(model.colLabel), ['A', 'Z', 'AA', 'ZZ', 'AAA', 'XFD']);
});
