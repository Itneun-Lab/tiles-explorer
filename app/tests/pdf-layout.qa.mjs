// PDF viewer layout and rendering, on layout.pdf from make-document-fixtures.py: 40 pages, the first
// three of different sizes (portrait, landscape, one much wider), and a Korean line in a font that is
// not embedded. Checks: that line is drawn (pdf.js needs the bundled CMaps); every page box has its
// own size from the start; page 1 is not pushed aside by the wider pages and every page can be
// scrolled to; the bitmap follows display scaling and the app's zoom; a long read keeps few bitmaps;
// page fit shows each page whole, whatever its size.
export async function runPdfLayoutQA(page, url) {
  const e = page.evaluate, c = page.command;
  const assert = (value, message) => { if (!value) throw Error(message); };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function wait(expression, tries = 200) { for (let i = 0; i < tries; i++) { if (await e(`Boolean(${expression})`)) return; await pause(100); } throw Error('Timeout: ' + expression); }
  const open = async (query = '') => {
    await c('Page.navigate', {url: url + query}); await c('Page.bringToFront');
    await wait(`document.querySelectorAll('.pd-page-placeholder').length===40&&document.querySelector('.pd-page-placeholder canvas')?.width>0`);
    await pause(400);
  };
  // Geometry in the viewer's own CSS pixels (the host may zoom the panel).
  const geometry = `(()=>{const v=document.querySelector('.pd-viewer'),z=v.getBoundingClientRect().width/v.offsetWidth;const slots=[...document.querySelectorAll('.pd-page-placeholder')];
    const edges=(slot,x)=>{v.scrollLeft=x;const b=v.getBoundingClientRect(),r=slot.getBoundingClientRect();return{left:Math.round((r.left-b.left)/z),right:Math.round((b.left+v.clientWidth*z-r.right)/z)};};
    const first={start:edges(slots[0],0)},wide={start:edges(slots[2],0),end:edges(slots[2],1e6)};v.scrollLeft=0;
    const natural=[[595,842],[842,595],[1600,600]];const scale=slots[0].offsetWidth/595;
    return{fit:document.querySelector('.dv-button[aria-pressed="true"]')?.textContent??null,scale,client:v.clientWidth,first,wide,scrollable:v.scrollWidth>v.clientWidth,
      wrong:slots.map((s,i)=>{const n=natural[i]??natural[0];return Math.abs(s.offsetWidth-n[0]*scale)>1.5||Math.abs(s.offsetHeight-n[1]*scale)>1.5?i+1:0;}).filter(Boolean)};})()`;
  // Dark pixels of page 1 inside a band given in PDF points from the top of the page.
  const ink = (top, bottom) => `(()=>{const canvas=document.querySelector('.pd-page-placeholder canvas');if(!canvas||!canvas.width)return -1;const s=canvas.width/595;
    const d=canvas.getContext('2d').getImageData(Math.round(40*s),Math.round(${top}*s),Math.round(360*s),Math.round(${bottom - top}*s)).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i]<128&&d[i+3]>0)n++;return n;})()`;
  const density = `(()=>{const v=document.querySelector('.pd-viewer'),slot=document.querySelector('.pd-page-placeholder'),canvas=slot.querySelector('canvas');
    return canvas?{bitmap:canvas.width,layout:slot.offsetWidth,drawn:canvas.getBoundingClientRect().width*devicePixelRatio,perCssPixel:canvas.width/slot.offsetWidth}:null;})()`;

  // 1. Opened in a pane wider than a page: fitted to the width of page 1.
  await open();
  const opened = await e(geometry);
  assert(opened.fit === '너비 맞춤' && Math.abs(595 * opened.scale - (opened.client - 40)) <= 2, 'The document opens fitted to the width of its first page: ' + JSON.stringify(opened));
  assert(opened.wrong.length === 0, 'Every page box has its own size as soon as the document is open; wrong pages: ' + opened.wrong.join());
  assert(opened.first.start.left >= 0 && opened.first.start.right >= 0, 'Page 1 is fully in view, not pushed aside by the wider pages: ' + JSON.stringify(opened.first));
  assert(opened.scrollable && opened.wide.start.left >= 0 && opened.wide.end.right >= 0, 'A page wider than the pane starts at the left and its right edge can be scrolled to: ' + JSON.stringify(opened.wide));
  // 2. The Korean line in a font that is not embedded is drawn.
  await wait(`${ink(40, 90)}>50`);
  await wait(`${ink(125, 175)}>50`, 60).catch(() => {});
  const text = {latin: await e(ink(40, 90)), korean: await e(ink(125, 175))};
  assert(text.latin > 50 && text.korean > 50, 'Korean text in a non-embedded font is drawn (dark pixels per line): ' + JSON.stringify(text));
  // 3. One bitmap pixel per device pixel: at 100%, and redrawn when the app around the viewer is zoomed
  //    (the app's UI zoom changes the pane's size along with its zoom).
  const plain = await e(density);
  assert(Math.abs(plain.perCssPixel - 1) < 0.02 && Math.abs(plain.bitmap - plain.drawn) <= 1.5, 'At 100% scaling the bitmap matches the page box: ' + JSON.stringify(plain));
  await e(`(()=>{const panel=document.getElementById('panel');panel.style.zoom='1.25';panel.style.width='900px';})()`);
  await wait(`Math.abs(${density}?.perCssPixel-1.25)<0.03`, 80).catch(() => {});
  const zoomed = await e(density);
  assert(Math.abs(zoomed.perCssPixel - 1.25) < 0.03 && Math.abs(zoomed.bitmap - zoomed.drawn) <= 2, 'When the app is zoomed to 125% the visible page is redrawn with 1.25 pixels per CSS pixel: ' + JSON.stringify(zoomed));
  await e(`(()=>{const panel=document.getElementById('panel');panel.style.zoom='1';panel.style.width='1000px';})()`);
  await wait(`Math.abs(${density}?.perCssPixel-1)<0.02`, 80);
  // 4. A hidden tab reads as "every page is far away": its drawn pages must still be there when it is shown again.
  const hidden = await e(`(async()=>{const panel=document.getElementById('panel');const drawn=[...document.querySelectorAll('.pd-page-placeholder canvas')];
    panel.style.display='none';await new Promise(r=>setTimeout(r,400));panel.style.display='flex';await new Promise(r=>setTimeout(r,400));
    return{drawn:drawn.length,kept:drawn.filter(canvas=>canvas.isConnected&&canvas.width>0).length};})()`);
  assert(hidden.drawn > 0 && hidden.kept === hidden.drawn, 'Hiding and showing the pane keeps the drawn pages: ' + JSON.stringify(hidden));
  //    A long read keeps only the bitmaps near the viewport, and the pages come back when returned to.
  const read = await e(`(async()=>{const v=document.querySelector('.pd-viewer'),slots=[...document.querySelectorAll('.pd-page-placeholder')];const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const drawn=slot=>slot.querySelector('canvas')?.width>0;let most=0,missed=0;
    for(let i=0;i<slots.length;i++){v.scrollTop=slots[i].offsetTop;for(let k=0;k<80&&!drawn(slots[i]);k++)await sleep(25);if(!drawn(slots[i]))missed++;most=Math.max(most,slots.filter(drawn).length);}
    await sleep(300);const end=slots.filter(drawn).length;
    // Ordinary scrolling near the end: each page is drawn before it comes into view.
    let blank=0;for(let k=0;k<12;k++){v.scrollTop-=220;await sleep(160);const b=v.getBoundingClientRect();for(const slot of slots){const r=slot.getBoundingClientRect();if(r.bottom>b.top&&r.top<b.bottom&&!drawn(slot))blank++;}}
    v.scrollTop=0;for(let k=0;k<120&&!drawn(slots[0]);k++)await sleep(25);await sleep(300);
    return{pages:slots.length,most,end,missed,blank,firstBack:drawn(slots[0]),afterReturn:slots.filter(drawn).length};})()`);
  assert(read.missed === 0 && read.firstBack, 'Every page is drawn when scrolled to, and page 1 again after returning: ' + JSON.stringify(read));
  assert(read.most <= 14 && read.end <= 14 && read.afterReturn <= 14, `Only the bitmaps near the viewport are kept (of ${read.pages} pages): ` + JSON.stringify(read));
  assert(read.blank === 0, 'Scrolling at reading speed never shows an undrawn page: ' + JSON.stringify(read));
  assert(await e(ink(125, 175)) > 50, 'A page drawn again after its bitmap was released has its text');
  // 5. On a display scaled to 200% the bitmap has twice the pixels; in a narrow pane everything stays reachable.
  await c('Emulation.setDeviceMetricsOverride', {width: 1600, height: 1100, deviceScaleFactor: 2, mobile: false});
  let dense;
  try { await open(); dense = await e(density); }
  finally { await c('Emulation.setDeviceMetricsOverride', {width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false}); }
  assert(Math.abs(dense.perCssPixel - 2) < 0.04 && Math.abs(dense.bitmap - dense.drawn) <= 2, 'On a 2x display the page is drawn with twice the pixels: ' + JSON.stringify(dense));
  await open('&w=480&h=700');
  const narrow = await e(geometry);
  assert(narrow.wrong.length === 0 && narrow.first.start.left >= 0 && narrow.first.start.right >= 0 && narrow.wide.start.left >= 0 && narrow.wide.end.right >= 0, 'In a narrow pane page 1 is fitted and the wide page is reachable: ' + JSON.stringify(narrow));
  await e(`[...document.querySelectorAll('.dv-button')].find(b=>b.title==='원본 배율').click()`);
  await wait(`document.querySelector('.dv-zoom-value').textContent==='100%'`);
  await pause(300);
  const manual = await e(geometry);
  assert(manual.fit === null && manual.first.start.left >= 0 && manual.wide.end.right >= 0 && manual.wrong.length === 0, 'At 100% in a narrow pane the left edge of every page is reachable: ' + JSON.stringify(manual));
  // 6. Page fit shows the page being read in full, whatever its size, and returns to the first page's fit.
  await open();
  const whole = `(()=>{const v=document.querySelector('.pd-viewer'),b=v.getBoundingClientRect(),z=b.width/v.offsetWidth;const n=+document.querySelector('.dv-page-input').value;const r=document.querySelectorAll('.pd-page-placeholder')[n-1].getBoundingClientRect();
    return{page:n,zoom:parseInt(document.querySelector('.dv-zoom-value').textContent),inside:r.top>=b.top-1&&r.left>=b.left-1&&r.bottom<=b.top+v.clientHeight*z+1&&r.right<=b.left+v.clientWidth*z+1};})()`;
  await e(`[...document.querySelectorAll('.dv-button')].find(b=>b.textContent==='페이지 맞춤').click()`);
  await pause(500);
  const fits = [await e(whole)];
  for (const target of [2, 3, 1]) {
    await e(`document.querySelector('button[title="${target === 1 ? '이전 페이지 (Page Up)' : '다음 페이지 (Page Down)'}"]').click()`);
    if (target === 1) await e(`document.querySelector('button[title="이전 페이지 (Page Up)"]').click()`);
    await wait(`document.querySelector('.dv-page-input').value==='${target}'`);
    await pause(500);
    fits.push(await e(whole));
  }
  assert(fits.every(fit => fit.inside) && fits.map(fit => fit.page).join() === '1,2,3,1' && fits[0].zoom === fits[3].zoom && new Set(fits.map(fit => fit.zoom)).size === 3,
    'In page fit each page, portrait, landscape or wide, is shown whole: ' + JSON.stringify(fits));
  // 7. Portrait + landscape in a pane almost as wide as it is tall: fitting the portrait page makes the
  //    landscape one cross the pane's edge, a scrollbar comes, the pane loses its thickness, the fit
  //    changes, the scrollbar goes... The viewer must settle, with the page whole and no scrollbar.
  await c('Page.navigate', {url: url.replace('layout.pdf', 'layout-two.pdf') + '&w=734&h=800'});
  await wait(`document.querySelectorAll('.pd-page-placeholder').length===2&&document.querySelector('.pd-page-placeholder canvas')?.width>0`);
  await pause(400);
  await e(`[...document.querySelectorAll('.dv-button')].find(b=>b.textContent==='페이지 맞춤').click()`);
  await pause(500);
  const settle = await e(`(async()=>{const v=document.querySelector('.pd-viewer');const seen=[];for(let i=0;i<16;i++){seen.push(document.querySelector('.dv-zoom-value').textContent+(v.scrollWidth>v.clientWidth?' scrollbar':''));await new Promise(r=>setTimeout(r,50));}
    const b=v.getBoundingClientRect(),r=document.querySelector('.pd-page-placeholder').getBoundingClientRect();
    return{states:[...new Set(seen)],whole:r.top>=b.top-1&&r.bottom<=b.top+v.clientHeight+1,pane:[v.clientWidth,v.clientHeight]};})()`);
  assert(settle.states.length === 1 && !settle.states[0].includes('scrollbar') && settle.whole, 'Page fit settles when a scrollbar could come and go: ' + JSON.stringify(settle));
  return {passed: true, pageFitZooms: fits.map(fit => fit.zoom), koreanInk: text.korean, bitmapPerCssPixel: {plain: plain.perCssPixel, appZoom125: +zoomed.perCssPixel.toFixed(2), display200: +dense.perCssPixel.toFixed(2)}, bitmapsKept: read.most, pages: read.pages};
}
