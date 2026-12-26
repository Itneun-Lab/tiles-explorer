// Spreadsheet viewer: sheet.xlsx and names-cp949.csv (make-document-fixtures.py) must show what
// Excel shows on a Korean PC - formatted text at its real cell, merged areas as one cell, hidden
// sheets left out - and the grid must hold together when scrolled, narrowed or zoomed.
export async function runXlsxViewQA(page, url) {
  const e = page.evaluate, c = page.command;
  const assert = (value, message) => { if (!value) throw Error(message); };
  const same = (actual, expected, message) => assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${JSON.stringify(actual)}`);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function wait(expression) { for (let i = 0; i < 200; i++) { if (await e(`Boolean(${expression})`)) return; await pause(100); } throw Error('Timeout: ' + expression); }
  const open = async (target = url) => {
    await c('Page.navigate', {url: target}); await c('Page.bringToFront');
    await wait(`document.querySelector('.xl-grid-scroll')||document.querySelector('.xl-error')`);
    assert(!await e(`document.querySelector('.xl-error')?.textContent`), 'The file opens: ' + await e(`document.querySelector('.xl-error')?.textContent`));
  };
  const tab = async name => { await e(`[...document.querySelectorAll('.xl-tab')].find(t=>t.textContent===${JSON.stringify(name)}).click()`); await pause(250); };
  // Everything in the grid by its own address: column letter from the header above it, row from the number beside it.
  const grid = `(()=>{
    const sc=document.querySelector('.xl-grid-scroll'), rowsEl=document.querySelector('.xl-rows');
    const heads=[...document.querySelectorAll('.xl-col-head')].map(h=>({label:h.textContent,left:parseFloat(h.style.left),width:parseFloat(h.style.width)}));
    const byLeft=new Map(heads.map(h=>[h.left,h.label]));
    const info=el=>({text:el.textContent,align:getComputedStyle(el).textAlign,width:el.offsetWidth,height:el.offsetHeight});
    const cells={}, merged={};
    for(const row of document.querySelectorAll('.xl-row')){
      const n=row.querySelector('.xl-row-head').textContent;
      for(const cell of row.querySelectorAll('.xl-cell')) cells[byLeft.get(parseFloat(cell.style.left))+n]=info(cell);
    }
    for(const cell of document.querySelectorAll('.xl-merged')) merged[byLeft.get(parseFloat(cell.style.left))+(Math.round(parseFloat(cell.style.top)/24)+1)]=info(cell);
    const rowNumbers=[...document.querySelectorAll('.xl-row-head')].map(h=>+h.textContent);
    return {cells,merged,heads,rows:rowsEl?Math.round(parseFloat(rowsEl.style.height)/24):0,cols:heads.length,rendered:rowNumbers.length,first:Math.min(...rowNumbers),last:Math.max(...rowNumbers),
      empty:document.querySelector('.xl-empty')?.textContent??null,tabs:[...document.querySelectorAll('.xl-tab')].map(t=>t.textContent),active:document.querySelector('.xl-tab.xl-active')?.textContent??null};
  })()`;
  const texts = (g, refs) => refs.map(ref => g.cells[ref]?.text ?? g.merged[ref]?.text ?? null);
  const aligns = (g, refs) => refs.map(ref => (g.cells[ref] ?? g.merged[ref])?.align);

  await open();
  // ── sheets: hidden and very hidden ones are not listed
  const sales = await e(grid);
  same(sales.tabs, ['매출', '서식', '오프셋', '빈시트', '긴병합', '아주 긴 한글 시트 이름 2026년 결산'], 'Sheet tabs leave out hidden sheets');
  assert(sales.active === '매출', 'The first sheet is shown');
  // ── size: the declared A1:XFD1048576 is ignored, the six rows and five columns that hold something are drawn
  same([sales.rows, sales.cols], [6, 5], 'The grid is as large as its content');
  // ── displayed text and alignment
  same(texts(sales, ['A2', 'B3', 'C3', 'D3', 'C5', 'D5', 'C6', 'A5']), ['지역', '김민수', '12,500,000', '2026-11-20', '-1,234', '2026-11-22', '22,298,766', '영남권'], 'Numbers and dates are shown in their format');
  same(aligns(sales, ['B3', 'C3', 'D3', 'C6']), ['start', 'right', 'right', 'right'], 'Numbers and dates are right aligned, text left');
  // ── merged cells: one box over the columns / rows it spans, the cells under it not drawn
  const span = (from, to) => sales.heads.filter(h => h.label >= from && h.label <= to).reduce((sum, h) => sum + h.width, 0);
  same(Object.keys(sales.merged).sort(), ['A1', 'A3'], 'Merged areas are drawn once');
  same([sales.merged.A1.text, sales.merged.A1.width, sales.merged.A1.height], ['2026년 3분기 지역별 매출 현황', span('A', 'E'), 24], 'A title merged across A1:E1 spans those columns');
  same([sales.merged.A3.text, sales.merged.A3.width, sales.merged.A3.height], ['수도권', span('A', 'A'), 48], 'A cell merged down A3:A4 spans two rows');
  assert(!['A1', 'B1', 'E1', 'A3', 'A4'].some(ref => ref in sales.cells) && 'B3' in sales.cells, 'Cells covered by a merge are not drawn separately');
  assert(sales.heads[0].width < 110, 'A merged title does not widen its first column: ' + sales.heads[0].width);
  // ── clipped text ends in an ellipsis
  const clipped = await e(`(()=>{const cell=[...document.querySelectorAll('.xl-cell')].find(c=>c.textContent.startsWith('이 칸의 글자'));const s=getComputedStyle(cell);return{over:cell.scrollWidth>cell.clientWidth,ellipsis:s.textOverflow,display:s.display,title:cell.title.length};})()`);
  assert(clipped.over && clipped.ellipsis === 'ellipsis' && clipped.display === 'block' && clipped.title > 50, 'Text longer than its column is cut with an ellipsis and kept in the tooltip: ' + JSON.stringify(clipped));
  // ── row numbers and the corner fill their boxes
  const boxes = `(()=>{const q=s=>document.querySelector(s);return{head:q('.xl-row-head').offsetHeight,row:q('.xl-row').offsetHeight,corner:q('.xl-corner').offsetHeight,header:q('.xl-header-row').clientHeight,cornerWidth:q('.xl-corner').offsetWidth,headWidth:q('.xl-row-head').offsetWidth};})()`;
  const box = await e(boxes);
  assert(box.head === box.row && box.row === 24 && box.corner === box.header && box.cornerWidth === 48 && box.headWidth === 48, 'Row numbers and the corner are as tall as their row: ' + JSON.stringify(box));

  await tab('서식');
  const formats = await e(grid);
  same(texts(formats, ['B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'C9']), ['2026-11-20 14:30', '오후 2:30', '2026-11-20(금)', '12.34%', '#DIV/0!', 'TRUE', '0.3', '0012', '12:00'], 'Date-time, 오전/오후, weekday, percent, error, boolean, General and text cells');
  same(aligns(formats, ['B2', 'B6', 'B7', 'B8', 'B9']), ['right', 'center', 'center', 'right', 'start'], 'Errors and booleans are centred');
  assert(formats.heads[1].width !== sales.heads[1].width || formats.heads[0].width !== sales.heads[0].width, 'Each sheet gets its own column widths');

  await tab('오프셋');
  const offset = await e(grid);
  same([offset.rows, offset.cols], [6, 4], 'Data that starts at C5 keeps the empty rows and columns before it');
  same(texts(offset, ['C5', 'D5', 'C6', 'D6', 'A1', 'C4']), ['머리', 'D5', 'C6', '100', '', ''], 'Cells sit at their real address');

  await tab('빈시트');
  const blank = await e(grid);
  assert(blank.empty === '빈 시트입니다.' && blank.rows === 0, 'An empty sheet says so: ' + blank.empty);

  // ── a tall merge stays whole when the row holding its text has scrolled out and unmounted
  await tab('긴병합');
  const top = await e(grid);
  same([top.rows, top.merged.A1?.text, top.merged.A1?.height], [200, '세로 병합', 60 * 24], 'A1:A60 is one cell');
  assert(top.rendered < 60, 'Rows are virtualized: ' + top.rendered);
  await e(`document.querySelector('.xl-grid-scroll').scrollTop=45*24`); await pause(300);
  const middle = await e(grid);
  assert(middle.first > 1 && middle.merged.A1?.height === 60 * 24, 'The merged cell is still drawn after row 1 left the rendered rows: ' + JSON.stringify([middle.first, middle.last]));
  assert(!Object.keys(middle.cells).some(ref => ref[0] === 'A' && +ref.slice(1) <= 60) && middle.cells.A61 && middle.cells.B50?.text === '50,000', 'Rows under the merge draw only their own cells');
  await e(`document.querySelector('.xl-grid-scroll').scrollTop=1e7`); await pause(300);
  const bottom = await e(grid);
  assert(bottom.last === 200 && bottom.cells.B200?.text === '200,000' && !('A1' in bottom.merged), 'The last row is reached and the merge is dropped once it is out of range');

  // ── narrow pane: tabs keep their names and scroll; headers stay on top when scrolled sideways
  await open(url.replace(/([?&])w=\d+/, '$1w=300'));
  const narrow = await e(`(()=>{const bar=document.querySelector('.xl-tabs');const tabs=[...bar.children];return{scrolls:bar.scrollWidth>bar.clientWidth,cut:tabs.filter(t=>t.scrollWidth>t.clientWidth).map(t=>t.textContent),widths:tabs.map(t=>t.offsetWidth)};})()`);
  assert(narrow.scrolls && narrow.cut.length <= 1 && narrow.widths.every(w => w >= 40), 'With little room the tab bar scrolls instead of squeezing every name: ' + JSON.stringify(narrow));
  const under = await e(`(()=>{const sc=document.querySelector('.xl-grid-scroll');sc.scrollLeft=70;return new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>{const r=sc.getBoundingClientRect();const at=(x,y)=>document.elementFromPoint(r.left+x,r.top+y)?.closest('.xl-cell,.xl-row-head,.xl-corner')?.className;done({scrolled:sc.scrollLeft,corner:at(10,10),rowOne:at(10,22+12),rowThree:at(10,22+24*2+20),cell:at(60,22+12)});})));})()`);
  assert(under.scrolled === 70 && under.corner === 'xl-corner' && under.rowOne === 'xl-row-head' && under.rowThree === 'xl-row-head' && String(under.cell).includes('xl-merged'), 'Scrolled sideways, the corner and row numbers cover what passes under them, merged cells included: ' + JSON.stringify(under));

  // ── under the app's zoom, headers, cells and merged cells still line up
  const zoomed = {};
  for (const zoom of [0.85, 1.25]) {
    await open(`${url}&zoom=${zoom}`);
    const at = zoomed[zoom] = await e(`(()=>{const rect=el=>{const r=el.getBoundingClientRect();return[r.left,r.top,r.right,r.bottom];};
      const heads=[...document.querySelectorAll('.xl-col-head')],rows=[...document.querySelectorAll('.xl-row')];
      const cell=(row,i)=>[...rows[row].querySelectorAll('.xl-cell')].find(c=>c.style.left===heads[i].style.left);
      const b=rect(heads[1]),b2=rect(cell(1,1)),a=rect(heads[0]),eHead=rect(heads[4]),title=rect(document.querySelector('.xl-merged')),head=rect(rows[1].querySelector('.xl-row-head')),row=rect(rows[1]);
      return{column:Math.abs(b[0]-b2[0])+Math.abs(b[2]-b2[2]),merge:Math.abs(title[0]-a[0])+Math.abs(title[2]-eHead[2]),rowHead:Math.abs(head[1]-row[1])+Math.abs(head[3]-row[3]),scale:(b[2]-b[0])/heads[1].offsetWidth,rows:rows.length};})()`);
    assert(at.column < 0.6 && at.merge < 0.6 && at.rowHead < 0.6 && Math.abs(at.scale - zoom) < 0.01 && at.rows === 6, `Zoomed ${zoom}, cells stay under their column letters: ` + JSON.stringify(at));
  }

  // ── opened in a tab that is not shown: nothing to measure yet, and the rows appear when it is shown
  await open(url + '&hidden=1');
  await wait(`document.querySelector('.xl-tabs')`);
  await e(`showPanel()`);
  await wait(`document.querySelectorAll('.xl-row').length===6`);
  const revealed = await e(grid);
  same([texts(revealed, ['A1', 'C3', 'D3']), revealed.heads.length], [['2026년 3분기 지역별 매출 현황', '12,500,000', '2026-11-20'], 5], 'A sheet loaded in a background tab is drawn when the tab is shown');
  await e(`document.getElementById('panel').style.display='none'`); await pause(200);
  assert(await e(`document.querySelectorAll('.xl-row').length`) === 6, 'Hiding the tab keeps its rows, so showing it again has nothing to repaint');

  // ── CSV in the Korean legacy code page: readable, and every value as typed
  await open(url.replace(/file=[^&]+/, 'file=/tests/.fixtures/names-cp949.csv'));
  const csv = await e(grid);
  same(csv.tabs, [], 'A text file has no sheet tabs');
  same([csv.rows, csv.cols], [3, 7], 'CSV rows and columns');
  same(texts(csv, ['A1', 'A2', 'B2', 'C2', 'D2', 'E2', 'F2', 'G2', 'E3', 'G3']), ['이름', '김민수', '0012', '1e5', '2026-11-20', '=1+1', '1234567890123456', '쉼표, 포함', '+82-10-1234-5678', '줄바꿈 값'], 'CP949 text is decoded and values are not converted');
  same(aligns(csv, ['B2', 'C2', 'F2']), ['start', 'start', 'start'], 'Typed text is left aligned');
  return {passed: true, sheets: sales.tabs.length, grid: [sales.rows, sales.cols], merged: Object.keys(sales.merged), narrowTabs: narrow.widths, zoomed};
}
