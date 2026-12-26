import React from 'react';
import { createRoot } from 'react-dom/client';
import type { Theme } from '../src/state/theme';
import PdfViewer from '../../library/pdf-lib/src/components/PdfViewer';
import DocxViewer from '../../library/docx-lib/src/components/DocxViewer';
import HwpViewer from '../../library/hwp-lib/src/components/HwpViewer';
import PptxViewer from '../../library/pptx-lib/src/components/PptxViewer';
import XlsxViewer from '../../library/xlsx-lib/src/components/XlsxViewer';
import '../../library/pdf-lib/src/pdf.css';
import '../../library/docx-lib/src/docx.css';
import '../../library/hwp-lib/src/hwp.css';
import '../../library/pptx-lib/src/pptx.css';
import '../../library/xlsx-lib/src/xlsx.css';

// Fidelity audit host: one real viewer component showing any file the dev server can reach
// (?kind=docx&file=/tests/.fixtures/x.docx&w=1000&h=800&zoom=1&hidden=0&theme=light). Only the native
// asset URL conversion is replaced. Used to compare a viewer against the original application.
// The app draws EMF/WMF pictures for the viewers (`metafile_to_png`). Here a green 8x4 PNG stands in for
// it, and the calls are kept in `auditInvokes`. Every other native call fails as it would in a browser.
const auditInvokes: { command: string; bytes: number; headers: unknown }[] = [];
(window as any).auditInvokes = auditInvokes;
(window as any).__TAURI_INTERNALS__ = {
  convertFileSrc: (path: string) => path,
  async invoke(command: string, args: any, options: any) {
    auditInvokes.push({ command, bytes: args?.byteLength ?? 0, headers: options?.headers });
    if (command !== 'metafile_to_png') throw Error('Native action not available in the audit host: ' + command);
    const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 4 });
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#00a000';
    context.fillRect(0, 0, 8, 4);
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(result => resolve(result!), 'image/png'));
    return blob.arrayBuffer();
  },
};
const params = new URLSearchParams(location.search);
const components = { pdf: PdfViewer, docx: DocxViewer, hwp: HwpViewer, pptx: PptxViewer, xlsx: XlsxViewer };
const Viewer = components[(params.get('kind') ?? 'docx') as keyof typeof components] as React.ComponentType<any>;
// ?hidden=1 loads the document in a pane that is not displayed (a background tab) until showPanel() is called.
(window as any).showPanel = () => { document.getElementById('panel')!.style.display = 'flex'; };
document.body.style.margin = '0';
const root = createRoot(document.getElementById('root')!);
// auditOpen(file) shows another file in a fresh viewer, auditOpen(null) takes the viewer away: the
// open/close cycle of a viewer pane, for watching what a closed document leaves behind.
let opened = 0;
const show = (file: string | null) => root.render(
  <div id="panel" style={{ width: Number(params.get('w') ?? 1000), height: Number(params.get('h') ?? 800), display: params.get('hidden') === '1' ? 'none' : 'flex', position: 'relative', zoom: Number(params.get('zoom') ?? 1) }}>
    {file !== null && <Viewer key={++opened} initialFile={file} theme={(params.get('theme') ?? 'light') as Theme} showTitleBar={false} viewerMode />}
  </div>,
);
(window as any).auditOpen = show;
show(params.get('file') ?? '');
