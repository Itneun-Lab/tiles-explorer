// PowerPoint viewer: decks written by make-document-fixtures.py (no Office) must keep what PowerPoint
// shows for them, and files that cannot be shown must say why in Korean.
//  - view.pptx: "Wingdings 3" bullets, a second body placeholder (idx 2, the index PowerPoint's masters give
//    the date placeholder), text shrunk by PowerPoint's autofit, an East Asian font, an automatic number.
//  - view-large.pptx opens although one entry is above 32 MiB; view-bomb.pptx (96 MiB out of 100 KB) does not.
//  - view-empty.pptx has no slides; view-encrypted.pptx is an OLE file, as a password-protected deck is.
// The first group depends on the renderer version (@aiden0z/pptx-renderer 1.4.0 fixed them).
const STALE = ' (if library/pptx-lib has the 1.4.0 renderer, Vite may still serve the pre-bundled old one: remove app/node_modules/.vite-document-regression and run again)';
export async function runPptxViewQA(page, url) {
  const e = page.evaluate, c = page.command;
  const assert = (value, message) => { if (!value) throw Error(message); };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function wait(expression) { for (let i = 0; i < 300; i++) { if (await e(`Boolean(${expression})`)) return; await pause(100); } throw Error('Timeout: ' + expression); }
  const open = async file => {
    const target = url.replace('view.pptx', file);
    await c('Page.navigate', {url: target}); await c('Page.bringToFront');
    await wait(`location.href===${JSON.stringify(target)}&&!document.querySelector('.px-loading')&&(document.querySelector('.dv-page-total')||document.querySelector('.px-error')||document.querySelector('.px-empty'))`);
    return e(`({error:document.querySelector('.px-error')?.textContent??null,empty:document.querySelector('.px-empty')?.textContent??null,total:document.querySelector('.dv-page-total')?.textContent.replace(/\\D/g,'')??null,toolbar:Boolean(document.querySelector('.px-toolbar')),slides:document.querySelectorAll('[data-slide-index]').length})`);
  };
  const mounted = `[...document.querySelectorAll('[data-slide-index]')].filter(item=>item.firstElementChild.dataset.mounted==='1').length`;
  // Sizes are in the slide's own pixels (1280 x 720), whatever the fit or the app zoom.
  const measure = `(()=>{
    const slides=[...document.querySelectorAll('[data-slide-index]')];
    const scale=slides[0].firstElementChild.getBoundingClientRect().width/1280;
    const leaf=text=>[...document.querySelectorAll('.px-host span')].find(s=>!s.children.length&&s.textContent.includes(text));
    const info=text=>{const s=leaf(text);if(!s)return null;const style=getComputedStyle(s),r=s.getBoundingClientRect();
      const para=s.parentElement,marker=para.firstElementChild!==s?para.firstElementChild:null;
      const range=document.createRange();range.selectNodeContents(s);const tops=[...new Set([...range.getClientRects()].map(q=>Math.round(q.top)))].sort((a,b)=>a-b);
      let box=s;while(box&&!(box.style.position==='absolute'&&box.parentElement.style.position==='relative'))box=box.parentElement;
      return {font:style.fontFamily,shown:parseFloat(style.fontSize)*(r.width/s.offsetWidth)/scale,align:getComputedStyle(para).textAlign,
        left:(r.left-slides[0].firstElementChild.getBoundingClientRect().left)/scale,lines:tops.length,pitch:tops.length>1?(tops.at(-1)-tops[0])/(tops.length-1)/scale:null,
        inside:box?r.bottom<=box.getBoundingClientRect().bottom+1:null,
        marker:marker?{text:marker.textContent.trim(),font:getComputedStyle(marker).fontFamily}:null};};
    const appFont=getComputedStyle(document.querySelector('.px-root')).fontFamily,leaks=[];
    for(const slide of slides){const walker=document.createTreeWalker(slide,NodeFilter.SHOW_TEXT);let node;while(node=walker.nextNode()){if(node.nodeValue.trim()&&getComputedStyle(node.parentElement).fontFamily===appFont)leaks.push(node.nodeValue.trim().slice(0,12));}}
    return {slides:slides.length,leaks,left:info('왼쪽 첫째'),leftChild:info('왼쪽 둘째'),right:info('오른쪽 첫째'),rightNext:info('오른쪽 둘째'),
      shrunk:info('넘치는 글은'),fonts:info('한글은 궁서'),number:info('번호 항목 1')};})()`;

  const deck = await open('view.pptx');
  assert(deck.total === '3' && deck.slides === 3 && !deck.error && !deck.empty && deck.toolbar, 'The deck opens with its three slides: ' + JSON.stringify(deck));
  await wait(`${mounted}===3`);
  const m = await e(measure);
  const near = (value, expected, tolerance) => Math.abs(value - expected) <= tolerance;
  // Master body style: 24 pt (32 px) with a "Wingdings 3" bullet; level 2 is 20 pt.
  assert(m.left && near(m.left.shown, 32, 0.6) && m.left.align === 'left' && near(m.leftChild.shown, 26.67, 0.6), 'The first body uses the master body style: ' + JSON.stringify(m.left));
  for (const [name, item] of [['first body', m.left], ['second level', m.leftChild], ['second body', m.right]])
    assert(item?.marker && /Wingdings 3/.test(item.marker.font), `The bullet of the ${name} keeps its symbol font "Wingdings 3": ${JSON.stringify(item?.marker)}` + STALE);
  // The second body (idx 2) is a body, not the master's date placeholder (9 pt, right-aligned, no bullet).
  assert(m.right && near(m.right.shown, m.left.shown, 0.6) && m.right.align === 'left' && m.right.left > 640 && near(m.rightNext.shown, m.left.shown, 0.6),
    'The second body placeholder has the size and alignment of the first: ' + JSON.stringify([m.left.shown, m.right]) + STALE);
  // 18 pt shrunk to 85% is 15.3 pt (20.4 px), once; the lines of the shrunk text do not overlap and stay in the box.
  assert(m.shrunk && near(m.shrunk.shown, 20.4, 0.6) && m.shrunk.lines >= 3 && m.shrunk.pitch >= m.shrunk.shown * 0.95 && m.shrunk.inside,
    'Text shrunk by autofit is drawn at 85% with readable line spacing, inside its box: ' + JSON.stringify(m.shrunk) + STALE);
  assert(m.fonts && /궁서/.test(m.fonts.font) && /Arial/.test(m.fonts.font), 'A run keeps its East Asian font next to its Latin font: ' + m.fonts?.font + STALE);
  assert(m.number?.marker?.text === '1.' && m.leaks.length === 0, 'No slide text (bullets, numbers, footers) falls back to the app UI font: ' + JSON.stringify([m.number?.marker, m.leaks]) + STALE);

  // A pane that was hidden (a background tab) draws its slides again in the frame it comes back, before the
  // renderer's own IntersectionObserver would: this uses a private function of the renderer.
  await e(`document.getElementById('panel').style.display='none'`);
  await wait(`${mounted}===0`);
  const back = await e(`new Promise(resolve=>{const body=document.querySelector('.px-body');const observer=new ResizeObserver(()=>{if(!body.clientWidth)return;observer.disconnect();resolve(${mounted});});observer.observe(body);requestAnimationFrame(()=>{document.getElementById('panel').style.display='flex';});})`);
  assert(back >= 1, 'Slides are drawn in the frame a hidden pane is shown again (renderer mount function still available): ' + back);

  // Large media: a 34 MiB entry opens; an entry far beyond what the file could hold is refused with a reason.
  const large = await open('view-large.pptx');
  assert(large.total === '2' && !large.error, 'A deck with a media entry above 32 MiB opens: ' + JSON.stringify(large));
  const bomb = await open('view-bomb.pptx');
  assert(/커지는 파일/.test(bomb.error ?? '') && !bomb.toolbar && bomb.slides === 0 && !/zip|bytes/i.test(bomb.error), 'A zip bomb is refused with a Korean message: ' + JSON.stringify(bomb));
  const none = await open('view-empty.pptx');
  assert(none.empty === '슬라이드가 없는 프레젠테이션이에요.' && !none.error && !none.toolbar, 'A deck without slides says so: ' + JSON.stringify(none));
  const locked = await open('view-encrypted.pptx');
  assert(/암호로 보호된/.test(locked.error ?? '') && !/zip|jszip|http/i.test(locked.error) && !locked.toolbar, 'A password-protected file is explained in Korean: ' + JSON.stringify(locked));
  return {passed: true, slides: deck.slides, bullet: m.left.marker.font, secondBody: +m.right.shown.toFixed(1), shrunk: +m.shrunk.shown.toFixed(1), eastAsianFont: m.fonts.font,
    remount: back, largeMedia: true, zipBomb: true, emptyDeck: true, encrypted: true};
}
