import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {fileURLToPath} from 'node:url';
import {runExplorerLayoutQA} from './explorer-layout.qa.mjs';
import {runMediaInputQA} from './media-viewer.qa.mjs';
import {runTabGroupsQA} from './tab-groups.qa.mjs';
import {runWorkspaceV2QA} from './workspace-v2.qa.mjs';
import {runReadingViewerQA} from './reading-viewer.qa.mjs';
import {runRenderAuditQA} from './render-audit.qa.mjs';
import {runFeatureAdditionsQA} from './feature-additions.qa.mjs';
import {runDocxLayoutQA} from './docx-layout.qa.mjs';
import {runPptxViewQA} from './pptx-view.qa.mjs';
import {runXlsxViewQA} from './xlsx-view.qa.mjs';
import {runHwpLayoutQA} from './hwp-layout.qa.mjs';
import {runPdfLayoutQA} from './pdf-layout.qa.mjs';
import {runTerminalInputQA} from './terminal-input.qa.mjs';
import {runFileIconsQA} from './file-icons.qa.mjs';
import {runSetupWizardQA} from './setup-wizard.qa.mjs';

const endpoint = process.env.BROWSER_CDP_ENDPOINT ?? 'http://127.0.0.1:9228';
const documentHost = process.env.DOCUMENT_QA_URL ?? 'http://127.0.0.1:5414';
const tabHost = process.env.TAB_QA_URL ?? 'http://127.0.0.1:5415';
const explorerHost = process.env.EXPLORER_QA_URL ?? documentHost;
let nextId = 0;

async function openPage(url) {
  const response = await fetch(`${endpoint}/json/new?about:blank`, { method: 'PUT' });
  if (!response.ok) throw new Error(`Cannot open browser page: ${response.status}`);
  const target = await response.json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  const events = [];
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id) {
      events.push(message);
      if(message.method==='Page.javascriptDialogOpening')socket.send(JSON.stringify({id:++nextId,method:'Page.handleJavaScriptDialog',params:{accept:false}}));
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + (result.result?.description ?? ''));
    return result.result.value;
  };
  const close = async () => {
    socket.close();
    await fetch(`${endpoint}/json/close/${target.id}`);
  };
  await command('Runtime.enable');
  await command('Page.enable');
  await command('Page.navigate',{url});
  await command('Page.bringToFront'); // Activate only this headless target for focus/blur tests.
  return { evaluate, close, command, events };
}

async function waitFor(page, expression) {
  for (let attempt = 0; attempt < 200; attempt++) {
    try { if (await page.evaluate(expression)) return; }
    catch(error) { if(!/Execution context was destroyed|Cannot find context/.test(String(error)))throw error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${expression}`);
}

const cases = process.env.BROWSER_QA_FILTER === 'theme design' ? [
  ['theme design', `${documentHost}/@fs/${fileURLToPath(new URL('../../docs/design/v2-theme-lab.html', import.meta.url)).replaceAll('\\','/')}`, 'themeDesign'],
] : process.env.BROWSER_QA_FILTER === 'feature additions' ? [
  ['feature additions',`${documentHost}/tests/workspace-v2.html`,'featureAdditions'],
] : process.env.BROWSER_QA_FILTER === 'render audit' ? [
  ['render audit',`${documentHost}/tests/workspace-v2.html`,'renderAudit'],
] : process.env.BROWSER_QA_FILTER === 'setup wizard' ? [
  ['setup wizard',`${documentHost}/tests/workspace-v2.html?setup=pending`,'setupWizard'],
] : process.env.BROWSER_QA_FILTER === 'reading viewer' ? [
  ['reading viewer',`${documentHost}/tests/workspace-v2.html?reading=1`,'reading'],
] : process.env.BROWSER_QA_FILTER === 'new theme viewers' ? ['pdf','docx'].flatMap(kind=>['classic-light','classic-dark','vscode-light','vscode-dark'].map(theme=>[
  `${kind} new theme viewers ${theme}`, `${documentHost}/tests/document-viewers.html?kind=${kind}&zoom=1&theme=${theme}`, 'window.documentRegression',
])) : [
  ['workspace v2', `${documentHost}/tests/workspace-v2.html`, 'workspace'],
  ['render audit', `${documentHost}/tests/workspace-v2.html`, 'renderAudit'],
  ['feature additions', `${documentHost}/tests/workspace-v2.html`, 'featureAdditions'],
  ['setup wizard', `${documentHost}/tests/workspace-v2.html?setup=pending`, 'setupWizard'],
  ['tab resources', `${tabHost}/tests/tab-resources.html`, 'window.resourceRegression'],
  ...['horizontal','vertical'].map(orientation=>[`tab groups ${orientation}`,`${tabHost}/tests/tab-groups.html?orientation=${orientation}`,'groups']),
  ['explorer UI', `${documentHost}/tests/explorer-browser.html`, 'window.explorerRegression'],
  ['explorer layout', `${explorerHost}/tests/explorer-layout.html`, 'layout'],
  ['media viewer', `${documentHost}/tests/media-viewer.html`, 'window.mediaRegression'],
  ['docx layout', `${documentHost}/tests/document-audit.html?kind=docx&file=/tests/.fixtures/flow.docx&h=800`, 'docxLayout'],
  ['pptx view', `${documentHost}/tests/document-audit.html?kind=pptx&file=/tests/.fixtures/view.pptx&h=800`, 'pptxView'],
  ['xlsx view', `${documentHost}/tests/document-audit.html?kind=xlsx&file=/tests/.fixtures/sheet.xlsx&w=900&h=500`, 'xlsxView'],
  ['hwp layout', `${documentHost}/tests/hwp-layout.html`, 'hwpLayout'],
  ['pdf layout', `${documentHost}/tests/document-audit.html?kind=pdf&file=/tests/.fixtures/layout.pdf`, 'pdfLayout'],
  ['terminal input', `${documentHost}/tests/terminal-input.html`, 'terminalInput'],
  ['file icons', `${documentHost}/tests/file-icons.html`, 'fileIcons'],
  ...['pdf', 'docx', 'pptx', 'hwp', 'hwpx'].flatMap(kind =>
    [0.85, 1, 1.25].map(zoom => [
      `${kind} viewer zoom ${zoom}`,
      `${documentHost}/tests/document-viewers.html?kind=${kind}&zoom=${zoom}`,
      'window.documentRegression',
    ]),
  ),
];
const documentScript = readFileSync(new URL('./document-viewers.browser.js', import.meta.url), 'utf8');
const mediaScript = readFileSync(new URL('./media-viewer.browser.js', import.meta.url), 'utf8');
let failures = 0;
const selectedCases = cases.filter(([name]) => !process.env.BROWSER_QA_FILTER || name.includes(process.env.BROWSER_QA_FILTER));
if (!selectedCases.length) throw Error(`No browser QA cases match: ${process.env.BROWSER_QA_FILTER}`);
for (const [name, url, resultName] of selectedCases) {
  const page = await openPage(url);
  try {
    await page.command('Emulation.setDeviceMetricsOverride',{width:1600,height:1100,deviceScaleFactor:1,mobile:false});
    await waitFor(page, `location.href === ${JSON.stringify(url)} && document.readyState === "complete" && ${resultName==='themeDesign'?'Boolean(window.themeLab)':"Boolean(document.querySelector('#root')?.childElementCount)"}`);
    if (resultName === 'window.documentRegression') await page.evaluate(documentScript + '\ntrue');
    if (resultName === 'window.mediaRegression') await page.evaluate(mediaScript + '\ntrue');
    if(!['layout','groups','workspace','setupWizard','themeDesign','reading','renderAudit','featureAdditions','docxLayout','pptxView','xlsxView','hwpLayout','pdfLayout','terminalInput','fileIcons'].includes(resultName))await waitFor(page, `Boolean(${resultName})`);
    const result = resultName==='setupWizard'?await runSetupWizardQA(page,url,process.env.BROWSER_QA_OUTPUT):resultName==='fileIcons'?await runFileIconsQA(page,process.env.BROWSER_QA_OUTPUT):resultName==='terminalInput'?await runTerminalInputQA(page):resultName==='hwpLayout'?await runHwpLayoutQA(page,url):resultName==='pdfLayout'?await runPdfLayoutQA(page,url):resultName==='pptxView'?await runPptxViewQA(page,url):resultName==='xlsxView'?await runXlsxViewQA(page,url):resultName==='docxLayout'?await runDocxLayoutQA(page,url):resultName==='featureAdditions'?await runFeatureAdditionsQA(page,url,process.env.BROWSER_QA_OUTPUT):resultName==='renderAudit'?await runRenderAuditQA(page,url,process.env.BROWSER_QA_OUTPUT):resultName==='reading'?await runReadingViewerQA(page,process.env.BROWSER_QA_OUTPUT):resultName==='themeDesign'?await runThemeDesignQA(page):resultName==='workspace'?await runWorkspaceV2QA(page,url,process.env.BROWSER_QA_OUTPUT):resultName==='groups'?await runTabGroupsQA(page,new URL(url).searchParams.get('orientation'),process.env.BROWSER_QA_OUTPUT):resultName==='layout'?await runExplorerLayoutQA(page,url,process.env.BROWSER_QA_OUTPUT):await page.evaluate(resultName);
    if (!result?.passed) throw new Error(`Unexpected result: ${JSON.stringify(result)}`);
    if(resultName==='window.mediaRegression')result.pointerChecks=await runMediaInputQA(page);
    if(process.env.BROWSER_QA_OUTPUT && name.includes('viewer')){
      const png=await page.command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      writeFileSync(join(process.env.BROWSER_QA_OUTPUT,name.replaceAll(/[^a-z0-9]+/gi,'-')+'.png'),Buffer.from(png.data,'base64'));
    }
    console.log(`PASS ${name}: ${JSON.stringify(result)}`);
  } catch (error) {
    failures++;
    console.error(`FAIL ${name}: ${error.stack ?? error}`);
    console.error('BROWSER_EVENTS '+JSON.stringify(page.events.filter(event=>event.method==='Runtime.exceptionThrown'||event.method==='Runtime.consoleAPICalled'&&event.params.type==='error').slice(-12)));
    console.error('STATE '+JSON.stringify(await page.evaluate(`({checks:window.explorerChecks,paths:window.qaPaths,text:document.body.innerText.slice(0,1500)})`).catch(()=>null)));
  } finally {
    await page.close();
  }
}
if (failures) process.exitCode = 1;

async function runThemeDesignQA(page) {
  await waitFor(page,'Boolean(window.themeLab)');
  await page.command('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
  const themes=await page.evaluate('themeLab.themes.map(theme=>({id:theme.id,name:theme.name}))');
  const shot=async name=>{if(!process.env.BROWSER_QA_OUTPUT)return;const png=await page.command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(join(process.env.BROWSER_QA_OUTPUT,name+'.png'),Buffer.from(png.data,'base64'));};
  for(const theme of themes){
    const result=await page.evaluate(`(()=>{themeLab.selectTheme(${JSON.stringify(theme.id)});const theme=themeLab.themes.find(theme=>theme.id===${JSON.stringify(theme.id)});document.body.classList.add('immersive');return{panes:document.querySelectorAll('#window-a .pane').length,text:themeLab.ratio(theme.colors[5],theme.colors[3]),muted:themeLab.ratio(theme.colors[6],theme.colors[3]),paper:getComputedStyle(document.querySelector('.paper')).backgroundColor,theme:document.getElementById('window-a').dataset.theme};})()`);
    if(result.panes!==4||result.text<4.5||result.muted<4.5||result.paper!=='rgb(255, 255, 255)'||result.theme!==theme.id)throw Error('Theme design invariant failed: '+JSON.stringify(result));
    await shot('theme-'+theme.id);
  }
  const controls=await page.evaluate(`(()=>{document.body.classList.remove('immersive');document.getElementById('compare').click();const compare=document.body.classList.contains('compare');document.querySelector('#window-a .next').click();document.querySelector('#window-a .file').click();const result={compare,page:document.querySelector('#window-a .page-number').textContent,selected:document.querySelector('#window-a .file').getAttribute('aria-pressed')};document.getElementById('immersive').click();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));result.escape=!document.body.classList.contains('immersive');return result;})()`);
  if(!controls.compare||controls.page!=='5 / 24'||controls.selected!=='true'||!controls.escape)throw Error('Theme preview controls failed: '+JSON.stringify(controls));
  await page.evaluate(`document.body.classList.remove('compare');themeLab.selectTheme('classic-light');true`);await shot('theme-overview');
  return{passed:true,themes:themes.length,contrast:'body and secondary text >= 4.5:1 against content',paperPreserved:true,controls,desktopInput:false};
}
