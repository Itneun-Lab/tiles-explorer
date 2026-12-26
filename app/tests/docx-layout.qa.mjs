// Word viewer layout: a document that does not say where its pages end (flow.docx from
// make-document-fixtures.py) must come out as pages of the paper's height, with Word's line height,
// list spacing, tab stops and page numbers, whatever zoom the app applies around the viewer.
export async function runDocxLayoutQA(page, url) {
  const e = page.evaluate, c = page.command;
  const assert = (value, message) => { if (!value) throw Error(message); };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function wait(expression) { for (let i = 0; i < 200; i++) { if (await e(`Boolean(${expression})`)) return; await pause(100); } throw Error('Timeout: ' + expression); }
  const open = async (query = '') => {
    await c('Page.navigate', {url: url + query}); await c('Page.bringToFront');
    await wait(`document.querySelector('.dv-page-total')&&document.querySelectorAll('section.docx').length>1`);
  };
  // Everything is measured in the document's own pixels (the viewer or the host may be zoomed).
  const measure = `(()=>{
    const host=document.querySelector('.dx-host'), z=host.getBoundingClientRect().width/host.offsetWidth;
    const pages=[...document.querySelectorAll('section.docx')];
    const rect=el=>{const r=el.getBoundingClientRect();return{top:r.top/z,bottom:r.bottom/z,left:r.left/z,right:r.right/z,height:r.height/z};};
    const body=[...document.querySelectorAll('section.docx article p')].find(p=>p.textContent.startsWith('문단 01'));
    const range=document.createRange();range.selectNodeContents(body);
    const tops=[...new Set([...range.getClientRects()].map(r=>Math.round(r.top/z*4)/4))].sort((a,b)=>a-b);
    const text=host.innerText;
    const count=needle=>text.split(needle).length-1;
    const items=[...document.querySelectorAll('section.docx p')].filter(p=>p.textContent.startsWith('목록 항목'));
    const tabLine=[...document.querySelectorAll('section.docx p')].find(p=>p.textContent.startsWith('탭 항목'));
    const tab=tabLine.querySelector('.docx-tab-stop');
    const amount=[...tabLine.querySelectorAll('span')].find(s=>s.textContent==='1,200원');
    const tables=[...document.querySelectorAll('section.docx table')];
    return {
      pages:pages.length,total:document.querySelector('.dv-page-total').textContent.replace(/\\D/g,''),
      heights:pages.map(p=>Math.round(p.offsetHeight)),widths:[...new Set(pages.map(p=>p.offsetWidth))],
      linePitch:(tops.at(-1)-tops[0])/(tops.length-1)/parseFloat(getComputedStyle(body.querySelector('span')).fontSize),lines:tops.length,
      footers:pages.map(p=>p.querySelector('footer')?.innerText.trim()),
      missing:[...Array(18)].map((_,i)=>'문단 '+String(i+1).padStart(2,'0')+'.').filter(n=>count(n)!==1).concat([...Array(60)].map((_,i)=>'행 '+String(i+1).padStart(2,'0')+' 칸 1').filter(n=>count(n)!==1)),
      listGaps:items.slice(1).map((item,i)=>Math.round(rect(item).top-rect(items[i]).bottom)),
      listBefore:Math.round(rect(items[0]).top-rect(items[0].previousElementSibling).bottom),
      tabRight:Math.round(rect(amount).right-rect(tabLine).left),tabLeader:tab.style.textDecoration,
      tables:tables.length,tableRows:tables.reduce((n,t)=>n+t.rows.length,0),tableColumns:tables.every(t=>t.querySelector('colgroup')?.children.length===3),
      continued:document.querySelectorAll('p.dx-continued').length,
      headingLast:pages.slice(0,-1).filter(p=>{const blocks=[...p.querySelectorAll('article > *')].filter(b=>b.textContent.trim());return blocks.at(-1)?.classList.contains('dx-keep-next');}).length,
      overflow:pages.filter(p=>{const footer=p.querySelector('footer');const last=[...p.querySelectorAll('article')].at(-1);return footer&&last&&rect(last).bottom>rect(footer).top+2;}).length,
      numberFont:getComputedStyle(body).fontFamily,
      footerOffset:(()=>{const f=pages[1].querySelector('footer p'),r=document.createRange();r.selectNodeContents(f);const t=r.getBoundingClientRect(),a=rect(pages[1].querySelector('article'));return Math.round((t.left+t.right)/2/z-(a.left+a.right)/2);})(),
    };})()`;
  await open();
  const first = await e(measure);
  const paper = 1123; // A4 at 96 dpi
  assert(first.pages >= 6 && first.pages <= 8 && String(first.pages) === first.total, `A long document is divided into pages and the toolbar counts them: ${first.pages} / ${first.total}`);
  assert(first.heights.every(h => h >= paper - 1 && h <= paper * 1.06) && first.widths.length === 1 && first.widths[0] === 794, 'Every page has the paper size: ' + JSON.stringify(first.heights));
  assert(first.overflow === 0, 'No page content runs into the footer');
  // 맑은 고딕 single line = 1.725 em in Word (font line height 1.33 x 1.3 for East Asian fonts), times the 1.08 spacing.
  assert(first.lines >= 4 && Math.abs(first.linePitch - 1.725 * 259 / 240) < 0.04, 'Line height matches Word for 맑은 고딕: ' + first.linePitch);
  assert(first.numberFont.includes('맑은 고딕'), 'Paragraphs carry the document font (list numbers, empty lines): ' + first.numberFont);
  assert(first.footers.every((text, index) => text === `${index + 1} / ${first.pages}`), 'Every page, odd and even, shows its own number: ' + JSON.stringify(first.footers));
  assert(Math.abs(first.footerOffset) <= 3, 'A page number placed by a centred frame is centred: ' + first.footerOffset);
  assert(first.missing.length === 0, 'No paragraph or table row is lost or repeated when pages are divided: ' + first.missing.join());
  assert(first.listGaps.every(gap => gap === 0) && first.listBefore > 4, 'List items of one style have no space between them: ' + JSON.stringify([first.listBefore, first.listGaps]));
  // docx-preview places a right tab about one space short of its position; what matters is that the
  // amount is pushed to the stop (533 px) instead of following the label after one space.
  assert(Math.abs(first.tabRight - 8000 / 20 * 96 / 72) <= 12 && first.tabLeader.includes('dotted'), 'A right tab stop ends at its position with a dotted leader: ' + first.tabRight);
  assert(first.tables >= 2 && first.tableRows === 60 && first.tableColumns, 'A table longer than a page continues on the next page with its columns: ' + JSON.stringify([first.tables, first.tableRows]));
  assert(first.continued >= 1, 'A paragraph that crosses the page end is divided at a line');
  assert(first.headingLast === 0, 'A heading is not left at the bottom of a page');
  // Page fit shows one whole page; the page buttons walk through the divided pages.
  await e(`[...document.querySelectorAll('.dv-button')].find(b=>b.textContent==='페이지 맞춤').click()`);
  await wait(`parseInt(document.querySelector('.dv-zoom-value').textContent)<100`);
  const fit = await e(`(()=>{const b=document.querySelector('.dx-body').getBoundingClientRect(),p=document.querySelector('section.docx').getBoundingClientRect();return{zoom:parseInt(document.querySelector('.dv-zoom-value').textContent),inside:p.top>=b.top-1&&p.bottom<=b.bottom+1};})()`);
  assert(fit.zoom > 50 && fit.inside, 'Page fit shows one readable page: ' + JSON.stringify(fit));
  await e(`document.querySelector('button[title="다음 페이지 (Page Down)"]').click()`);
  await wait(`document.querySelector('.dv-page-input').value==='2'`);
  // The same layout when the app around the viewer is zoomed.
  await open('&zoom=1.25');
  const zoomed = await e(measure);
  assert(zoomed.pages === first.pages && Math.abs(zoomed.tabRight - first.tabRight) <= 1 && Math.abs(zoomed.linePitch - first.linePitch) < 0.02 && zoomed.missing.length === 0,
    'App zoom does not change the layout: ' + JSON.stringify([zoomed.pages, zoomed.tabRight, zoomed.linePitch]));
  // Loaded while the pane is not displayed (a tab restored in the background): the layout waits for a
  // real size instead of measuring nothing, and is the same once the pane is shown.
  await c('Page.navigate', {url: url + '&hidden=1'}); await c('Page.bringToFront');
  await wait(`document.querySelectorAll('section.docx').length>0`);
  await pause(900);
  assert(await e(`!document.querySelector('.dv-page-total')&&!document.querySelector('.dx-error')&&!document.querySelector('[data-dx-split]')`), 'A hidden document is not laid out yet');
  await e(`showPanel()`);
  await wait(`document.querySelector('.dv-page-total')`);
  const shown = await e(measure);
  assert(shown.pages === first.pages && Math.abs(shown.tabRight - first.tabRight) <= 1 && shown.missing.length === 0 && shown.footers.at(-1) === `${first.pages} / ${first.pages}`,
    'A document loaded in a hidden pane gets the same layout when shown: ' + JSON.stringify([shown.pages, shown.tabRight]));
  // A pane narrower than the page opens fitted to its width; at 100% the left edge can be scrolled to.
  await open('&w=480');
  await wait(`document.querySelector('.dv-button[aria-pressed="true"]')?.textContent==='너비 맞춤'&&parseInt(document.querySelector('.dv-zoom-value').textContent)<100`);
  const narrow = await e(`(()=>{const b=document.querySelector('.dx-body').getBoundingClientRect(),p=document.querySelector('section.docx').getBoundingClientRect();return{left:p.left-b.left,right:b.right-p.right};})()`);
  assert(narrow.left >= 0 && narrow.right >= 0, 'Fitted to width, the whole page width is visible: ' + JSON.stringify(narrow));
  // Switching away (display:none) and back keeps the reading position inside the page: the fit used
  // to run again on the unchanged size and jump to the top of the current page.
  await e(`(()=>{const body=document.querySelector('.dx-body');body.scrollTop=Math.round(document.querySelector('section.docx').getBoundingClientRect().height/2);return true;})()`);
  await pause(300);
  const before = await e(`document.querySelector('.dx-body').scrollTop`);
  await e(`(()=>{document.getElementById('panel').style.display='none';return true;})()`);
  await pause(300);
  await e(`showPanel()`);
  await pause(500);
  const after = await e(`document.querySelector('.dx-body').scrollTop`);
  assert(before > 0 && Math.abs(after - before) <= 1, `A tab switch keeps the scroll position in width fit: ${before} -> ${after}`);
  await e(`[...document.querySelectorAll('.dv-button')].find(b=>b.textContent==='100%').click()`);
  await wait(`document.querySelector('.dv-zoom-value').textContent==='100%'`);
  const edge = await e(`(()=>{const body=document.querySelector('.dx-body');body.scrollLeft=0;const b=body.getBoundingClientRect(),p=document.querySelector('section.docx').getBoundingClientRect();return{left:p.left-b.left,scrollable:body.scrollWidth>body.clientWidth};})()`);
  assert(edge.left >= 0 && edge.scrollable, 'At 100% in a narrow pane the left edge of the page is reachable: ' + JSON.stringify(edge));
  // A template-style document (form.docx): what office templates rely on beyond plain text.
  await c('Page.navigate', {url: url.replace('flow.docx', 'form.docx')}); await c('Page.bringToFront');
  await wait(`document.querySelector('.dv-page-total')&&document.querySelectorAll('section.docx').length>1`);
  const form = await e(`(()=>{
    const host=document.querySelector('.dx-host'), z=host.getBoundingClientRect().width/host.offsetWidth;
    const pages=[...document.querySelectorAll('section.docx')];
    const width=el=>{const r=document.createRange();r.selectNodeContents(el);return r.getBoundingClientRect().width/z;};
    const para=text=>[...document.querySelectorAll('section.docx p')].find(p=>p.textContent.trim()===text);
    const reference=(text,font)=>{const s=document.createElement('span');s.textContent=text;s.style.cssText='position:absolute;visibility:hidden;white-space:pre;font:'+font;document.body.appendChild(s);const w=s.getBoundingClientRect().width;s.remove();return w;};
    const mixed=para('한글Abc').querySelector('span'), size=getComputedStyle(mixed).fontSize;
    const narrow=[...document.querySelectorAll('section.docx p')].filter(p=>p.textContent.trim()==='장평시험문장');
    const tables=[...document.querySelectorAll('section.docx table')];
    return {
      headers:pages.map(p=>p.querySelector(':scope>header')?.innerText.trim()),
      footers:pages.map(p=>p.querySelector(':scope>footer p')?.innerText.trim()),
      frame:(()=>{const page=pages[2],number=page.querySelector(':scope>footer p'),line=[...page.querySelectorAll(':scope>footer p')].find(p=>p.textContent.trim()==='바닥글 줄');const r=number.getBoundingClientRect(),l=line.getBoundingClientRect(),g=page.getBoundingClientRect();return{left:(r.left-g.left)/z,below:(r.top-l.top)/z};})(),
      subIndent:parseFloat(getComputedStyle(para('첫째 절')).marginLeft),
      texts:pages.map(p=>[...p.querySelectorAll(':scope>article')].map(a=>a.innerText).join(' ').replace(/\\s+/g,' ').trim().slice(0,12)),
      numbers:[...document.querySelectorAll('section.docx p[data-dx-num]')].map(p=>p.dataset.dxNum.trim()+(getComputedStyle(p).display==='none'?'(hidden)':'')),
      shown:[...document.querySelectorAll('section.docx p[data-dx-num]')].filter(p=>getComputedStyle(p).display!=='none').map(p=>getComputedStyle(p,'::before').content.replace(/"/g,'').trim()),
      mixed:[width(mixed),reference('한글',size+' Batang')+reference('Abc',size+' Arial'),reference('한글Abc',size+' "Malgun Gothic"')],
      narrow:[width(narrow[0].querySelector('span')),width(narrow[1].querySelector('span'))],
      bodySize:getComputedStyle(para('연결된 글자 스타일이 문단에 적용되면 안 됩니다').querySelector('span')).fontSize,
      tables:tables.map(t=>[t.rows.length,t.rows[0].innerText.replace(/\\s+/g,' ').trim(),t.rows[0].classList.contains('dx-repeated')]),
      rows:[...Array(50)].map((_,i)=>'표행 '+String(i+1).padStart(2,'0')+' 칸 1').filter(n=>host.innerText.split(n).length!==2),
    };})()`);
  assert(form.texts.every(text => text.length > 0), 'No blank page between a chapter that starts a page and the one before: ' + JSON.stringify(form.texts));
  assert(form.texts[0].startsWith('표지') && form.texts[1].startsWith('머리말') && form.texts[2].startsWith('첫째 장') && form.texts[3].startsWith('둘째 장'),
    'A section that starts on a new page, and a heading whose style starts a page, each begin a page: ' + JSON.stringify(form.texts));
  assert(form.headers.every(text => text === '양식 머리글'), 'Sections without a header of their own continue the previous one: ' + JSON.stringify(form.headers));
  assert(form.footers[0] === '표지 바닥글' && form.footers[1] === '- i -' && form.footers[2] === '- 2 -' && form.footers.at(-1) === `- ${form.footers.length - 1} -`,
    'First-page footer, roman numbers restarting in their section, then plain numbers: ' + JSON.stringify(form.footers));
  assert(Math.abs(form.frame.left - 5797 / 20 * 96 / 72) < 2 && Math.abs(form.frame.below - 400 / 20 * 96 / 72) < 3, 'A page number in a frame sits at its x from the page edge, its y below where the footer text starts: ' + JSON.stringify(form.frame));
  assert(form.subIndent === 0, 'An indent set by the paragraph style overrides the indent of its list level: ' + form.subIndent);
  assert(JSON.stringify(form.numbers) === JSON.stringify(['1.', '1.1', '1.2(hidden)', '1.3(hidden)', '1.4(hidden)', '1.5', '1.5.1', '1.5.2', '2.', '2.1']),
    'Headings are numbered as Word counts them (style-inherited list, hidden paragraphs, a second list continuing the first): ' + JSON.stringify(form.numbers));
  assert(JSON.stringify(form.shown) === JSON.stringify(['1.', '1.1', '1.5', '1.5.1', '1.5.2', '2.', '2.1']), 'The numbers shown are the computed ones on every page: ' + JSON.stringify(form.shown));
  assert(Math.abs(form.mixed[0] - form.mixed[1]) < 0.3 && Math.abs(form.mixed[0] - form.mixed[2]) > 0.5, 'Hangul is set in the East Asian font and Latin text in the Latin font: ' + JSON.stringify(form.mixed));
  assert(Math.abs(form.narrow[0] / form.narrow[1] - 0.5) < 0.06, 'Characters scaled to 50% take half the width: ' + JSON.stringify(form.narrow));
  assert(Math.abs(parseFloat(form.bodySize) - 10 * 96 / 72) < 0.1, 'A linked character style does not format the paragraph; unsized text is 10pt: ' + form.bodySize);
  assert(form.tables.length >= 2 && form.tables.every(table => table[1] === '머리글 행 구분 머리글 행 내용') && form.tables.slice(1).every(table => table[2]) && form.rows.length === 0,
    'A table divided over pages repeats its header row and loses no row: ' + JSON.stringify(form.tables));
  // A picture stored as a metafile is handed to the app and replaced by what comes back.
  await wait(`window.auditInvokes.some(call=>call.command==='metafile_to_png')`);
  const picture = await e(`(async()=>{
    const call=window.auditInvokes.find(item=>item.command==='metafile_to_png');
    for(let i=0;i<50;i++){
      const img=document.querySelector('section.docx img');
      const bytes=new Uint8Array(await (await fetch(img.src)).arrayBuffer());
      if(bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47)return{png:true,natural:[img.naturalWidth,img.naturalHeight],shown:[img.offsetWidth,img.offsetHeight],sent:call.bytes,width:call.headers['x-width']};
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    return{png:false};
  })()`);
  assert(picture.png && picture.sent === 88 && picture.width === '400' && picture.natural[0] === 8 && picture.shown[0] === 200 && picture.shown[1] === 100,
    'An EMF picture is converted by the app at twice its shown width and keeps its place: ' + JSON.stringify(picture));
  // Closing a document gives everything back: the object URLs of its pictures are released, and no
  // element of the drawn document stays alive (the tab-stop timer once kept the whole last document).
  const pictureUrls = await e(`[...document.querySelectorAll('section.docx img')].map(img=>img.src)`);
  await e(`auditOpen('/tests/.fixtures/flow.docx')`);
  await wait(`document.querySelector('.dv-page-total')&&document.querySelectorAll('section.docx').length>1&&document.querySelector('.docx-tab-stop')`);
  await e(`auditOpen(null)`);
  await wait(`!document.querySelector('.dx-root')`);
  await pause(300);
  await c('HeapProfiler.collectGarbage'); await pause(200); await c('HeapProfiler.collectGarbage');
  const prototype = await c('Runtime.evaluate', {expression: 'Element.prototype'});
  const {objects} = await c('Runtime.queryObjects', {prototypeObjectId: prototype.result.objectId});
  const left = await c('Runtime.callFunctionOn', {objectId: objects.objectId, returnByValue: true,
    functionDeclaration: `function(){return this.filter(el=>{try{return !el.isConnected&&(el.closest('.dx-root')||el.matches('.dx-root'))}catch(error){return false}}).length;}`});
  const readable = await e(`(async()=>{let n=0;for(const url of ${JSON.stringify(pictureUrls)}){try{if((await fetch(url)).ok)n++;}catch{}}return n;})()`);
  assert(pictureUrls.length === 2 && readable === 0, `Picture object URLs are released when the document closes: ${readable} of ${pictureUrls.length} still readable`);
  assert(left.result.value === 0, 'No element of a closed document stays in memory: ' + left.result.value);
  return {passed: true, pages: first.pages, linePitch: +first.linePitch.toFixed(3), tables: first.tables, appZoom: true, hiddenLoad: true, narrowPane: true, form: form.numbers.length, released: true};
}
