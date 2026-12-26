// HWP viewer layout: several pages share one DOM, and the renderer numbers its clip paths per page.
// The host (hwp-layout.tsx) builds two pages whose tables get the same clip ids with different
// rectangles: every cell of the second page must still be painted. Drawn pages keep their DOM while
// scrolling. A page wider than the pane must open fitted to its width, and at 100% both of its
// edges must be reachable by scrolling.
export async function runHwpLayoutQA(page, url) {
  const e = page.evaluate, c = page.command;
  const assert = (value, message) => { if (!value) throw Error(message); };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function wait(expression) { for (let i = 0; i < 200; i++) { if (await e(`Boolean(${expression})`)) return; await pause(100); } throw Error('Timeout: ' + expression); }
  const open = async (query = '') => {
    await c('Page.navigate', {url: url + query}); await c('Page.bringToFront');
    await wait(`window.hwpLayout&&document.querySelector('.dv-page-total')&&document.querySelector('.hwp-page svg')`);
  };
  const click = text => e(`[...document.querySelectorAll('.dv-button')].find(b=>b.textContent===${JSON.stringify(text)}||b.title===${JSON.stringify(text)}).click()`);
  const edges = `(()=>{const body=document.querySelector('.hwp-body');const at=x=>{body.scrollLeft=x;const b=body.getBoundingClientRect(),p=document.querySelector('.hwp-page').getBoundingClientRect();return{left:Math.round(p.left-b.left),right:Math.round(b.left+body.clientWidth*(b.width/body.offsetWidth)-p.right)};};
    const start=at(0),end=at(1e6);body.scrollLeft=0;return{leftAtStart:start.left,rightAtEnd:end.right,scrollable:body.scrollWidth>body.clientWidth,zoom:parseInt(document.querySelector('.dv-zoom-value').textContent),fit:document.querySelector('.dv-button[aria-pressed="true"]')?.textContent??null};})()`;

  // 1. Both pages are in the DOM; the second page's table cells are painted (a clipped glyph cannot be hit).
  await open('?w=1000&h=900');
  assert(await e(`window.hwpLayout.pages===2&&document.querySelector('.dv-page-total').textContent.replace(/\\D/g,'')==='2'`), 'The host document has two pages');
  await click('다음 페이지 (Page Down)');
  await wait(`document.querySelector('.dv-page-input').value==='2'&&document.querySelector('.hwp-page[data-page-idx="1"] svg')&&document.querySelector('.hwp-page[data-page-idx="0"] svg')`);
  await pause(300);
  const cells = await e(`(()=>{
    const second=document.querySelector('.hwp-page[data-page-idx="1"]');
    const glyphs=[...second.querySelectorAll('g[clip-path] text')].filter(t=>t.textContent.trim()&&t.closest('g[clip-path]').getAttribute('clip-path').includes('cell'));
    const hidden=glyphs.filter(t=>{const r=t.getBoundingClientRect();const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !(hit&&(hit===t||t.contains(hit)));});
    const ids=[...document.querySelectorAll('.hwp-page [id]')].map(el=>el.id);
    let foreign=0,references=0;
    for(const el of document.querySelectorAll('.hwp-page svg *'))for(const a of el.attributes){const m=/url\\(#([^)]+)\\)/.exec(a.value);if(!m)continue;references++;const target=document.getElementById(m[1]);if(!target||target.closest('.hwp-page')!==el.closest('.hwp-page'))foreign++;}
    return{glyphs:glyphs.length,hidden:hidden.length,text:glyphs.map(t=>t.textContent).join(''),ids:ids.length,duplicateIds:ids.length-new Set(ids).size,references,foreign,mounted:document.querySelectorAll('.hwp-page').length};})()`);
  assert(cells.mounted === 2 && cells.glyphs >= 24 && ['B-1', 'B-4', 'B-8'].every(label => cells.text.includes(label)), 'The second page carries its table text: ' + JSON.stringify(cells));
  assert(cells.duplicateIds === 0 && cells.references > 0 && cells.foreign === 0, 'Every clip path reference stays inside its own page: ' + JSON.stringify(cells));
  assert(cells.hidden === 0, `All table cells of the second page are painted: ${cells.hidden} of ${cells.glyphs} glyphs are clipped away`);
  // Scrolling renders the viewer again; pages already drawn must keep their DOM (re-parsing every
  // mounted page on each scroll event made long documents stutter and dropped text selections).
  const kept = await e(`(async()=>{const body=document.querySelector('.hwp-body');const nodes=[...document.querySelectorAll('.hwp-page')].map(p=>p.querySelector('text'));
    for(let i=0;i<6;i++){body.scrollTop+=3;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));}
    return{pages:nodes.length,connected:nodes.filter(n=>n.isConnected).length};})()`);
  assert(kept.pages === 2 && kept.connected === 2, 'Scrolling does not rebuild the pages that are already drawn: ' + JSON.stringify(kept));
  // A pane wider than the page keeps the document's own size.
  const wide = await e(edges);
  assert(wide.zoom === 100 && wide.fit === null && wide.leftAtStart >= 0, 'A page that fits the pane opens at 100%: ' + JSON.stringify(wide));

  // 2. A pane narrower than the page opens fitted to its width; at 100% both edges can be scrolled to.
  for (const query of ['?w=480&h=700', '?w=480&h=700&zoom=1.25']) {
    await open(query);
    await wait(`document.querySelector('.dv-button[aria-pressed="true"]')?.textContent==='너비 맞춤'&&parseInt(document.querySelector('.dv-zoom-value').textContent)<100`);
    await pause(200);
    const fitted = await e(edges);
    assert(fitted.leftAtStart >= 0 && fitted.rightAtEnd >= 0 && !fitted.scrollable, `${query}: fitted to width, the whole page width is visible: ` + JSON.stringify(fitted));
    await click('원본 배율');
    await wait(`document.querySelector('.dv-zoom-value').textContent==='100%'`);
    await pause(300);
    const manual = await e(edges);
    assert(manual.fit === null && manual.scrollable && manual.leftAtStart >= 0 && manual.rightAtEnd >= 0, `${query}: at 100% the left and right edges of the page are reachable: ` + JSON.stringify(manual));
  }
  return {passed: true, cellGlyphs: cells.glyphs, clipReferences: cells.references, narrowPane: true, appZoom: true};
}
