import React from 'react';
import type {Theme} from '../src/state/theme';
import { createRoot } from 'react-dom/client';
import PdfViewer from '../../library/pdf-lib/src/components/PdfViewer';
import DocxViewer from '../../library/docx-lib/src/components/DocxViewer';
import HwpViewer from '../../library/hwp-lib/src/components/HwpViewer';
import PptxViewer from '../../library/pptx-lib/src/components/PptxViewer';
import '../../library/pdf-lib/src/pdf.css';
import '../../library/docx-lib/src/docx.css';
import '../../library/hwp-lib/src/hwp.css';
import '../../library/pptx-lib/src/pptx.css';
import { HwpDocument } from '../../library/hwp-lib/node_modules/@rhwp/core/rhwp.js';
import init from '../../library/hwp-lib/node_modules/@rhwp/core/rhwp.js';
import wasm from '../../library/hwp-lib/node_modules/@rhwp/core/rhwp_bg.wasm?url';

// Asset URLs are the only native boundary required by these viewers.
(window as any).__TAURI_INTERNALS__ = { convertFileSrc: (path: string) => path };
// Keep the actual observer, but retain a delivery to reproduce already queued
// callbacks after a user changes fit mode and before React effect cleanup.
const observers: {target: Element; deliver: () => void}[]=[];
const NativeResizeObserver=window.ResizeObserver;
window.ResizeObserver=class extends NativeResizeObserver {
  deliver: () => void;
  constructor(callback: ResizeObserverCallback){
    let lastEntries: ResizeObserverEntry[]=[];
    super((entries,observer)=>{lastEntries=entries;callback(entries,observer);});
    this.deliver=()=>callback(lastEntries,this);
  }
  observe(target: Element, options?: ResizeObserverOptions){observers.push({target,deliver:this.deliver});super.observe(target,options);}
};
(window as any).deliverViewerResize=(target: Element)=>observers.filter(item=>item.target===target).forEach(item=>item.deliver());
await init({ module_or_path: wasm });
const doc = HwpDocument.createEmpty();
doc.createBlankDocument();
doc.insertText(0, 0, 0, 'PAGE 1');
for (let i = 1; i < 4; i++) {
  doc.insertPageBreak(0, i - 1, 6);
  doc.insertText(0, i, 0, `PAGE ${i + 1}`);
}
const hwp = URL.createObjectURL(new Blob([doc.exportHwp() as BlobPart]));
const hwpx = URL.createObjectURL(new Blob([doc.exportHwpx() as BlobPart]));
doc.free();

const params = new URLSearchParams(location.search);
const kind = params.get('kind') ?? 'pdf';
const zoom = Number(params.get('zoom') ?? 1);
const components = { pdf: PdfViewer, docx: DocxViewer, hwp: HwpViewer, hwpx: HwpViewer, pptx: PptxViewer };
const Viewer = components[kind as keyof typeof components];
document.body.style.margin = '0';
const root = createRoot(document.getElementById('root')!);
const originalFile = kind === 'hwp' ? hwp : kind === 'hwpx' ? hwpx : `/tests/.fixtures/pages.${kind}`;
const openDocument = (path: string) => root.render(
  <React.StrictMode>
  <div id="panel" style={{ zoom, width: 700, height: 500, display: 'flex', position: 'relative', marginTop: 70 }}>
    <Viewer initialFile={path} theme={(params.get('theme')??'light') as Theme} showTitleBar={false} viewerMode />
  </div>
  </React.StrictMode>,
);
Object.assign(window, { documentTestOpen: openDocument, documentTestFile: originalFile });
openDocument(originalFile);
