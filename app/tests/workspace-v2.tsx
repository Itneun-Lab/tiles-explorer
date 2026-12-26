import {createRoot} from 'react-dom/client';
import {Profiler} from 'react';
import App from '../src/App';
import 'file-explorer-lib/styles.css';
import '../src/App.css';

// Production App/TitleBar/TabBar/Grid/Explorer, but no native/file/clipboard access.
const qa = window as any;
const reading = new URL(location.href).searchParams.get('reading') === '1';
const html = new URL(location.href).searchParams.get('html') === '1';
qa.workspaceQA = {calls:[] as string[],forbidden:[] as string[],commits:[] as number[]};
const base = 'Q:\\QA';
const folderNames = ['01_기획','02_디자인','03_사진','04_영상',...Array.from({length:20},(_,i)=>`folder${i+1}`)];
// `?rows=4` keeps the listing short enough to leave empty space below it (right-click checks).
const rowLimit = Number(new URL(location.href).searchParams.get('rows')) || folderNames.length;
const entries = folderNames.slice(0,rowLimit).map(name=>({name,path:base+'\\'+name,isDir:true,size:0,modified:1794400000,extension:null,isHidden:false}));
qa.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener(){}};
qa.__TAURI_INTERNALS__ = {
  metadata:{currentWindow:{label:'isolated-qa'},currentWebview:{label:'isolated-qa'}},
  transformCallback:()=>1,unregisterCallback(){},convertFileSrc:(path:string)=>html?'http://asset.localhost/'+encodeURIComponent(path):path,
  async invoke(command:string,args:any={}) {
    qa.workspaceQA.calls.push(command);
    if (command==='read_text_file' && String(args.path).endsWith('.html')) return {content:'<!doctype html><html><body style="margin:0"><h1 id=qa-html>HTML 시험 문서</h1><div style="height:2000px"></div></body></html>',truncated:false,encoding:'utf-8'};
    if (command==='read_text_file') return {content:Array.from({length:80},(_,i)=>`${i+1}: `+'long text 한글 horizontal scroll '.repeat(40)).join('\n'),truncated:false,encoding:'utf-8'};
    // The HTML viewer asks the app's loopback file server (html_server.rs) for a base. This host has
    // none: a base of that shape on a closed port keeps the page as in the app, without its files.
    if (command==='html_resource_base') return 'http://127.0.0.1:9/'+'0a'.repeat(16)+'/QA/';
    if (command==='html_blocked_files') return {files:[],pages:[],more:false};
    if (command==='read_file') return '# Markdown preview\n\nParagraph text.\n\n|'+Array.from({length:24},(_,i)=>'Column '+i).join('|')+'|\n|'+Array(24).fill('---').join('|')+'|\n|'+Array(24).fill('wide table value').join('|')+'|';
    if (command==='list_directory'||command==='list_subdirectories') return args.path===base ? entries : [];
    if (command==='get_drives') return [{path:'Q:\\',label:'QA',driveType:'fixed',isCloud:false}];
    if (command==='get_special_folders') return [{name:'시험 폴더',path:base,kind:'documents'}];
    if (command==='get_quick_access_folders') return [{name:'시험 폴더',path:base,kind:'folder'}];
    if (command==='get_portable_devices') return [];
    if (command==='device_signature') return 'qa';
    if (command==='get_drive_capacity') return {path:'Q:\\',totalBytes:1000,freeBytes:900,usedBytes:100};
    if (command==='get_clipboard_files') return {paths:[],cut:false};
    if (command==='get_parent_path') return args.path===base ? 'Q:\\' : null;
    if (command==='dir_signature') return '1';
    if (command==='path_is_dir') return args.path===base || entries.some(entry=>entry.path===args.path);
    if (command==='plugin:event|listen') return 1;
    if (['plugin:event|unlisten','prewarm_shell','prewarm_network_path'].includes(command)) return;
    // The Windows shell menus: record which one a right-click asked for, then dismiss them.
    if (command==='show_shell_context_menu') { qa.workspaceQA.shellMenus=[...(qa.workspaceQA.shellMenus??[]),{item:args.paths}]; return {acted:false,favoriteAction:null,favoritePaths:[]}; }
    if (command==='show_shell_background_menu') { qa.workspaceQA.shellMenus=[...(qa.workspaceQA.shellMenus??[]),{background:args.folderPath}]; return ''; }
    if (command==='document_file_size') return 1024; // small: the viewer opens it in place
    if (command==='html_file_size') return 2048; // small: the HTML viewer opens it without asking
    if (command==='check_cli_installed') return Object.fromEntries(args.names.map((name:string)=>[name,true]));
    if (command==='setup_wizard_auto_open_allowed') return true;
    if (command==='media_cache_stats') return {photo:{bytes:0,files:0,maxBytes:8*1024**3},video:{bytes:0,files:0,maxBytes:8*1024**3},freeBytes:100*1024**3,settings:{photoGb:8,videoGb:8,keepDays:90}};
    qa.workspaceQA.forbidden.push(command); throw Error('Native action forbidden in v2 QA: '+command);
  },
};
if (html) {
  // Stand-in for WebView2's native File→path bridge: resolves by file name inside the QA root.
  const listeners = new Set<(event:{data:unknown})=>void>();
  qa.chrome = Object.assign(qa.chrome ?? {}, {webview:{
    postMessageWithAdditionalObjects(message:string, files:File[]) {
      const {id} = JSON.parse(message); qa.workspaceQA.calls.push('webview:external-files');
      setTimeout(()=>listeners.forEach(listener=>listener({data:{type:'tiles-external-files',id,paths:files.map(file=>base+'\\'+file.name)}})));
    },
    addEventListener(_:string, listener:(event:{data:unknown})=>void) { listeners.add(listener); },
    removeEventListener(_:string, listener:(event:{data:unknown})=>void) { listeners.delete(listener); },
  }});
}
const params = new URL(location.href).searchParams;
const theme = params.get('theme') || 'ink', zoom = params.get('zoom') || '1';
document.documentElement.dataset.uiVersion = '2';
localStorage.clear(); // Only this isolated browser origin/profile.
localStorage.setItem('tiles-explorer:theme',theme);
localStorage.setItem('tiles-explorer:uiScale',zoom);
localStorage.setItem('tiles-explorer:folderTreeCollapsed',params.get('tree')==='collapsed'?'1':'0');
localStorage.setItem('tiles-explorer:workspaceRailCollapsed',params.get('rail')==='collapsed'?'1':'0');
// ?setup=pending: the setup wizard was left unfinished (it opens over this workspace).
// ?setup=fresh: a first run — no saved workspace, so the app starts with its default layout.
const setup = params.get('setup');
if (setup==='pending') localStorage.setItem('tiles-explorer:setupWizard','pending');
const empty = params.get('empty') === '1';
const layout = {version:3,split:'2x2',nextPaneId:4,panes:Array.from({length:4},(_,i)=>({id:'p'+i,type:empty&&i===3?'empty':html&&i===0?'view':reading&&i<3?'view':'folder',path:empty&&i===3?'':html&&i===0?base+'\\page.html':reading&&i<3?base+(i===2?'\\notes.md':i===0?'\\long.txt':'\\other.log'):base,rowStart:Math.floor(i/2),colStart:i%2,rowSpan:1,colSpan:1}))};
// ?merged=1: the bottom row is one empty cell merged across both columns (unmerge menu QA).
const merged = params.get('merged') === '1';
const finalLayout = merged ? {version:3,split:'2x2',nextPaneId:3,panes:[
  {id:'p0',type:'folder',path:base,rowStart:0,colStart:0,rowSpan:1,colSpan:1},
  {id:'p1',type:'folder',path:base,rowStart:0,colStart:1,rowSpan:1,colSpan:1},
  {id:'p2',type:'empty',path:'',rowStart:1,colStart:0,rowSpan:1,colSpan:2}]}
  // ?viewers=1: a folder, a viewer with no file, a viewer showing a file, and an empty cell (cell picker QA).
  : params.get('viewers') === '1' ? {version:3,split:'2x2',nextPaneId:4,panes:[
  {id:'p0',type:'folder',path:base,rowStart:0,colStart:0,rowSpan:1,colSpan:1},
  {id:'p1',type:'view',path:'',rowStart:0,colStart:1,rowSpan:1,colSpan:1},
  {id:'p2',type:'view',path:base+'\\notes.md',rowStart:1,colStart:0,rowSpan:1,colSpan:1},
  {id:'p3',type:'empty',path:'',rowStart:1,colStart:1,rowSpan:1,colSpan:1}]}
  // ?view=/tests/.fixtures/x.docx: that file in a viewer beside a folder (document viewers inside the real app).
  : params.get('view') ? {version:3,split:'1x2',nextPaneId:2,panes:[
  {id:'p0',type:'folder',path:base,rowStart:0,colStart:0,rowSpan:1,colSpan:1},
  {id:'p1',type:'view',path:params.get('view')!,rowStart:0,colStart:1,rowSpan:1,colSpan:1}]} : layout;
if (setup!=='fresh') localStorage.setItem('tiles-explorer:app:v1',JSON.stringify({version:1,activeTabId:'t0',nextTabId:4,recent:[],groups:[{id:'g0',name:'프로젝트',collapsed:false},{id:'g1',name:'개인',collapsed:true}],tabs:[
  {id:'t0',name:'브랜드 리뉴얼',renamed:true,groupId:'g0',layout:finalLayout},
  {id:'t1',name:'자료 정리',renamed:true,groupId:'g0',layout},
  {id:'t2',name:'개인 자료',renamed:true,groupId:'g1',layout},
  {id:'t3',name:'다운로드 정리',renamed:true,layout},
]}));
createRoot(document.getElementById('root')!).render(<Profiler id="workspace" onRender={(_id,_phase,duration)=>qa.workspaceQA.commits.push(duration)}><App/></Profiler>);
