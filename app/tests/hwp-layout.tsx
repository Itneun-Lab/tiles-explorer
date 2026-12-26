import React from 'react';
import { createRoot } from 'react-dom/client';
import HwpViewer from '../../library/hwp-lib/src/components/HwpViewer';
import '../../library/hwp-lib/src/hwp.css';
import init, { HwpDocument } from '../../library/hwp-lib/node_modules/@rhwp/core/rhwp.js';
import wasm from '../../library/hwp-lib/node_modules/@rhwp/core/rhwp_bg.wasm?url';

// HWP layout regression host (?w=700&h=900&zoom=1): the real viewer showing a document made here with
// the rhwp API. Two pages, each with a table at a different place, so the renderer gives both pages
// clip paths with the same ids and different rectangles.
(window as any).__TAURI_INTERNALS__ = { convertFileSrc: (path: string) => path };
await init({ module_or_path: wasm });
const doc = HwpDocument.createEmpty();
doc.createBlankDocument();
const log: string[] = [];
const call = (label: string, result: string) => { log.push(`${label} ${result}`); return JSON.parse(result); };
/** Text in paragraph `para`, then a table in the same paragraph with one label per cell. */
function table(para: number, title: string, rows: number, cols: number, label: string) {
  call('text', doc.insertText(0, para, 0, title));
  const made = call('table', doc.createTable(0, para, title.length, rows, cols));
  for (let cell = 0; cell < rows * cols; cell++) {
    call('cell', doc.insertTextInCell(0, made.paraIdx, made.controlIdx ?? 0, cell, 0, 0, `${label}-${cell + 1}`));
  }
  return made.paraIdx as number;
}
const first = table(0, 'PAGE 1', 3, 3, 'A');
// The second page repeats the structure with a table of another shape: same ids, other rectangles.
call('break', doc.insertPageBreak(0, doc.getParagraphCount(0) - 1, 0));
const second = table(doc.getParagraphCount(0) - 1, 'PAGE 2', 2, 4, 'B');
const hwp = URL.createObjectURL(new Blob([doc.exportHwp() as BlobPart]));
const pages = doc.pageCount();
doc.free();

const params = new URLSearchParams(location.search);
document.body.style.margin = '0';
Object.assign(window, { hwpLayout: { pages, first, second, log } });
createRoot(document.getElementById('root')!).render(
  <div id="panel" style={{ width: Number(params.get('w') ?? 1000), height: Number(params.get('h') ?? 900), display: 'flex', position: 'relative', zoom: Number(params.get('zoom') ?? 1) }}>
    <HwpViewer initialFile={hwp} theme="light" showTitleBar={false} viewerMode />
  </div>,
);
