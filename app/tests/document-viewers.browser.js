// Run with browse eval after opening document-viewers.html?kind=...&zoom=...
window.documentRegression = (async () => {
  const pause = () => new Promise(resolve => setTimeout(resolve, 150));
  const kind = new URLSearchParams(location.search).get('kind') || 'pdf';
  const prefix = { pdf: 'pd', hwp: 'hwp', hwpx: 'hwp', docx: 'dx', pptx: 'px' }[kind];
  const pageSelector = { pdf: '.pd-page-placeholder', hwp: '.hwp-page', hwpx: '.hwp-page', docx: 'section.docx', pptx: '[data-slide-index]' }[kind];
  for (let attempt = 0; attempt < 40; attempt++) {
    const next = [...document.querySelectorAll('button')].find(b => b.title === '다음 페이지 (Page Down)');
    if (next && !next.disabled && document.querySelector(pageSelector)) break;
    await pause();
  }
  const body = document.querySelector(kind === 'pdf' ? '.pd-viewer' : `.${prefix}-body`);
  const button = text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text);
  const indicator = () => {
    const input = document.querySelector(`.${prefix}-toolbar input`);
    return input ? Number(input.value) : Number(document.querySelector('.dx-page-info').textContent.split('/')[0]);
  };
  const changeDraft = (field, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const check = (expected, label, requireFit = true) => {
    const br = body.getBoundingClientRect();
    const pages = [...document.querySelectorAll(pageSelector)];
    const scored = pages.map((p, i) => {
      const r = p.getBoundingClientRect();
      const index = prefix === 'hwp' ? Number(p.dataset.pageIdx) : kind === 'pptx' ? Number(p.dataset.slideIndex) : i;
      return { page: index + 1, visible: Math.max(0, Math.min(br.bottom, r.bottom) - Math.max(br.top, r.top)), rect: r };
    }).sort((a, b) => b.visible - a.visible);
    const actual = scored[0];
    if (indicator() !== expected || actual?.page !== expected) {
      throw Error(`${kind} ${label}: indicator=${indicator()}, visible=${actual?.page}, expected=${expected}`);
    }
    if (requireFit && (actual.rect.height > br.height + 2 || actual.rect.width > br.width + 2)) {
      throw Error(`${kind} ${label}: page does not fit: ${actual.rect.width}x${actual.rect.height} in ${br.width}x${br.height}`);
    }
  };
  if (!body || !button('페이지 맞춤')) throw Error('Viewer is not ready');
  button('페이지 맞춤').click(); await pause(); await pause();
  check(1, 'fit page');

  const root = body.closest('[aria-keyshortcuts]');
  button('100%').click();
  window.deliverViewerResize(body);
  await pause(); await pause();
  if(document.querySelector('.dv-fit-select').value!=='manual'||document.querySelector('.dv-zoom-value').textContent!=='100%')throw Error(`${kind}: stale fit callback replaced manual zoom`);
  button('페이지 맞춤').click(); await pause(); await pause(); check(1,'fit after manual zoom');
  body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  if (document.activeElement !== root) throw Error('Clicking document must focus its viewer');
  const key = (target, value, extra = {}) => {
    const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...extra });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  if (!key(root, 'PageDown')) throw Error('PageDown default scrolling was not prevented');
  await pause(); await pause(); check(2, 'keyboard next');
  key(root, 'PageDown'); key(root, 'PageDown');
  await pause(); await pause(); check(4, 'keyboard rapid next');
  key(root, 'PageDown'); await pause(); check(4, 'keyboard last boundary');
  key(root, 'PageUp'); await pause(); await pause(); check(3, 'keyboard previous');
  const editor = document.createElement('textarea'); root.append(editor); editor.focus();
  if (key(editor, 'PageDown')) throw Error('Editable input shortcut was intercepted');
  await pause(); check(3, 'keyboard ignores input'); editor.remove();
  if (key(root, 'PageDown', { ctrlKey: true })) throw Error('Modified shortcut was intercepted');
  key(document.body, 'PageDown'); await pause(); check(3, 'keyboard outside viewer');
  root.focus(); key(root, 'PageUp'); key(root, 'PageUp');
  await pause(); await pause(); check(1, 'keyboard return to first');
  key(root, 'PageUp'); await pause(); check(1, 'keyboard first boundary');

  for (let n = 2; n <= 4; n++) {
    document.querySelector('button[title="다음 페이지 (Page Down)"]').click(); await pause();
    check(n, 'next');
  }
  document.querySelector('button[title="이전 페이지 (Page Up)"]').click(); await pause(); check(3, 'previous');
  button('너비 맞춤').click(); await pause(); button('페이지 맞춤').click(); await pause(); await pause();
  check(3, 'fit transition');
  // Reapplying the same scale must align too (no React scale state change).
  body.scrollTop += 35; await pause(); button('페이지 맞춤').click(); await pause(); check(3, 'same-scale fit');
  document.querySelector('#panel').style.height = '430px'; await pause(); await pause(); check(3, 'resize');
  body.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
  await pause(); await pause(); check(2, 'wheel previous');
  document.querySelector('button[title="다음 페이지 (Page Down)"]').click();
  await new Promise(resolve => requestAnimationFrame(resolve));
  document.querySelector('button[title="이전 페이지 (Page Up)"]').click();
  await pause(); await pause();
  // During fast input the latest accepted command may differ, but indicator
  // and geometry must still agree; then explicitly return to page 1.
  check(indicator(), 'rapid direction change');
  while (indicator() > 1) { document.querySelector('button[title="이전 페이지 (Page Up)"]').click(); await pause(); }
  check(1, 'return to first');
  body.scrollTop = body.scrollHeight;
  await pause(); await pause(); check(4, 'scrollbar to last');
  body.scrollTop = 0;
  await pause(); await pause(); check(1, 'scrollbar to first');
  button('너비 맞춤').click(); await pause();
  button('페이지 맞춤').click();
  document.querySelector('button[title="다음 페이지 (Page Down)"]').click();
  await pause(); await pause(); check(2, 'fit and immediate next');
  document.querySelector('button[title="다음 페이지 (Page Down)"]').click();
  document.querySelector('button[title="다음 페이지 (Page Down)"]').click();
  await pause(); await pause(); check(4, 'two immediate next requests');

  // Reuse the component while replacing its document. Deliberately ignore the
  // old fetch's abort signal to exercise late completion, not just cancellation.
  const nativeFetch = window.fetch.bind(window);
  const blob = await (await nativeFetch(window.documentTestFile)).blob();
  // pdf.js uses XHR for blob: URLs; HTTP exercises its fetch streaming path.
  const slowFile = kind === 'pdf' ? new URL(`${window.documentTestFile}?session=slow`, location.href).href : URL.createObjectURL(blob);
  const nextFile = kind === 'pdf' ? new URL(`${window.documentTestFile}?session=next`, location.href).href : URL.createObjectURL(blob);
  let release, seenSlow = false;
  const gate = new Promise(resolve => { release = resolve; });
  window.fetch = async (url, options) => {
    if (String(url) === slowFile) {
      seenSlow = true;
      const response = await nativeFetch(url);
      await gate;
      return response;
    }
    return nativeFetch(url, options);
  };
  try {
    const oldField = document.querySelector('.dv-page-input');
    oldField.focus(); changeDraft(oldField, '99'); await pause();
    window.documentTestOpen(slowFile);
    for (let i = 0; i < 40 && !seenSlow; i++) await pause();
    if (!seenSlow) throw Error(`${kind}: delayed document fetch did not start`);
    window.documentTestOpen(nextFile);
    for (let i = 0; i < 40; i++) {
      await pause();
      const next = document.querySelector('button[title="다음 페이지 (Page Down)"]');
      if (next && !next.disabled && document.querySelector(pageSelector)) break;
    }
    button('페이지 맞춤').click(); await pause(); await pause();
    check(1, 'replacement starts at first page');
    document.querySelector('button[title="다음 페이지 (Page Down)"]').click(); await pause();
    document.querySelector('button[title="다음 페이지 (Page Down)"]').click(); await pause();
    check(3, 'replacement navigation');
    release(); await pause(); await pause(); await pause();
    check(3, 'old document completes late');
    if (kind === 'docx' && document.querySelectorAll(pageSelector).length !== 4) throw Error('Old DOCX appended duplicate pages');
  } finally {
    release();
    window.fetch = nativeFetch;
    URL.revokeObjectURL(slowFile);
    URL.revokeObjectURL(nextFile);
  }
  // Page fields stay drafts until commit; cancelling must not navigate on blur.
  const field = document.querySelector('.dv-page-input');
  const change = value => changeDraft(field, value);
  field.focus(); change('4'); await pause();
  if (body.querySelector(pageSelector) && indicator() !== 4) throw Error('Page draft was not reflected');
  key(field, 'Escape'); await pause(); check(3, 'cancel page draft');
  field.focus(); change('999'); key(field, 'Enter'); await pause(); await pause(); check(4, 'clamp page commit');
  field.focus(); change(''); key(field, 'Enter'); await pause(); check(4, 'empty page commit');
  for (const width of [280, 350, 700]) {
    document.querySelector('#panel').style.width = `${width}px`; await pause(); await pause();
    const toolbar = document.querySelector('.dv-toolbar');
    if (toolbar.scrollWidth > toolbar.clientWidth + 2) throw Error(`${kind} toolbar overflow at ${width}`);
    const select = document.querySelector('.dv-fit-select');
    if (width <= 350 && getComputedStyle(select).display === 'none') throw Error('Compact fit selector hidden');
    check(4, `narrow fit ${width}`);
  }
  button('100%').click();await pause();await pause();
  const zoomValue=()=>Number(document.querySelector('.dv-zoom-value').textContent.replace('%',''));
  const appZoom=getComputedStyle(document.querySelector('#panel')).zoom;
  const wheelIn=new WheelEvent('wheel',{deltaY:-120,ctrlKey:true,bubbles:true,cancelable:true});
  body.dispatchEvent(wheelIn);await pause();await pause();
  if(!wheelIn.defaultPrevented||zoomValue()!==110)throw Error(`${kind}: Ctrl+wheel did not zoom document to 110%`);
  if(document.querySelector('.dv-fit-select').value!=='manual')throw Error(`${kind}: Ctrl+wheel kept auto-fit active`);
  check(4,'Ctrl+wheel zoom keeps current page',false);
  body.dispatchEvent(new WheelEvent('wheel',{deltaY:120,ctrlKey:true,bubbles:true,cancelable:true}));await pause();await pause();
  if(zoomValue()!==100||getComputedStyle(document.querySelector('#panel')).zoom!==appZoom)throw Error(`${kind}: Ctrl+wheel changed app zoom or failed to zoom out`);
  check(4,'Ctrl+wheel zoom out keeps current page',false);
  return { kind, zoom: new URLSearchParams(location.search).get('zoom') || '1', passed: true, pageDraft: true,ctrlWheel:true, widths: [280,350,700] };
})()
