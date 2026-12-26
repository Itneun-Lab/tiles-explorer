const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  new Function('exports', 'require', 'console', code)(exports, name => imports[name] ?? require(name), { error() {} });
  return exports;
}
const paths = load('../../library/file-domain/path.ts');
const changes = () => load('../../library/file-explorer-lib/src/lib/directoryChanges.ts', { '../../../file-domain/path': paths });

test('successful native folder pin and unpin synchronize app favorites, other commands and failures do not',async()=>{
 const seen=[];let result={acted:true,favoriteAction:true,favoritePaths:['D:\\Work']};
 const hooks=load('../../library/file-explorer-lib/src/hooks/useFileSystem.ts',{
  '../lib/driveKind':{driveDisplayName:drive=>drive.label},'../lib/directoryChanges':changes(),
  '../lib/explorerPreferences':{pinFolder:path=>seen.push(['pin',path]),removeFavoriteFolder:path=>seen.push(['unpin',path])},
  '@tauri-apps/api/core':{invoke:async()=>{if(result instanceof Error)throw result;return result;}},
 });
 assert.equal(await hooks.showShellContextMenu(['D:\\Work']),true);
 result={...result,favoriteAction:false};await hooks.showShellContextMenu(['D:\\Work']);
 result={acted:true,favoriteAction:null,favoritePaths:[]};await hooks.showShellContextMenu(['D:\\Work']);
 result={acted:false,favoriteAction:null,favoritePaths:[]};assert.equal(await hooks.showShellContextMenu(['D:\\Work']),false);
 result=Error('native failure');await assert.rejects(hooks.showShellContextMenu(['D:\\Work']),/native failure/);
 result=false;await hooks.showShellContextMenu(['D:\\Work']);
 assert.deepEqual(seen,[['pin','D:\\Work'],['unpin','D:\\Work']]);
});

test('the explorer has no app-made fallback menu; a native menu that cannot open shows nothing',()=>{
 // The app's own menu only ever appeared where the shell menu could not open (a missing
 // folder, 내 PC's empty area, a vanished item), and there most of its items failed too.
 const list=fs.readFileSync(path.resolve(__dirname,'../../library/file-explorer-lib/src/components/FileList.tsx'),'utf8');
 assert.doesNotMatch(list,/setContextMenu|buildContextMenuItems|<ContextMenu\b|from '\.\/ContextMenu'/);
 assert.ok(!fs.existsSync(path.resolve(__dirname,'../../library/file-explorer-lib/src/components/ContextMenu.tsx')));
 const handler=list.slice(list.indexOf('function handleContextMenu('),list.indexOf('handleContextMenuRef.current = handleContextMenu'));
 assert.match(handler,/if \(!entry && !path\) return;/,'내 PC (no folder) does not ask for a background menu');
 assert.equal((handler.match(/\.catch\(/g)||[]).length,2);
 assert.doesNotMatch(handler,/alert\(/,'a menu that cannot open must not alert on every right-click');
});

test('a picked shell command that fails is reported as an error, not as a menu that could not open',async()=>{
 // A NanaZip submenu item whose InvokeCommand failed used to reject, which the explorer
 // took for "no native menu" and answered with the app's own menu.
 const alerts=[];const previous=globalThis.window;globalThis.window={alert:message=>alerts.push(message),dispatchEvent(){}};
 try{
  let result;
  const hooks=load('../../library/file-explorer-lib/src/hooks/useFileSystem.ts',{
   '../lib/driveKind':{driveDisplayName:drive=>drive.label},'../lib/directoryChanges':changes(),
   '../lib/explorerPreferences':{},'@tauri-apps/api/core':{invoke:async()=>result},
  });
  result={acted:true,favoriteAction:null,favoritePaths:[],invokeError:'셸 명령 실행 실패: E_FAIL'};
  assert.equal(await hooks.showShellContextMenu(['D:\\a.zip']),true);
  result='error:셸 배경 명령 실행 실패: E_FAIL';
  assert.equal(await hooks.showShellBackgroundMenu('D:\\'),'acted');
  result='new-folder';assert.equal(await hooks.showShellBackgroundMenu('D:\\'),'new-folder');
  result={acted:true,favoriteAction:null,favoritePaths:[],invokeError:null};await hooks.showShellContextMenu(['D:\\a.zip']);
  assert.deepEqual(alerts,['셸 명령 실행 실패: E_FAIL','셸 배경 명령 실행 실패: E_FAIL']);
 }finally{globalThis.window=previous;}
});

test('the native shell menu outlives InvokeCommand',()=>{
 // Submenu items (NanaZip, AI Explorer cascades, 액세스 권한 부여, 보내기) fail with E_FAIL
 // when the menu is destroyed before InvokeCommand — measured with a de-elevated probe.
 const rust=fs.readFileSync(path.resolve(__dirname,'../../library/file-explorer-lib/src-tauri/src/lib.rs'),'utf8');
 const item=rust.slice(rust.indexOf('unsafe fn shell_context_menu_impl('),rust.indexOf('async fn run_on_main_thread_result'));
 assert.equal(item.match(/DestroyMenu\(hmenu\)/g).length,1);
 assert.ok(item.indexOf('ctx_menu.InvokeCommand(')<item.indexOf('DestroyMenu(hmenu)'),'item menu: invoke before DestroyMenu');
 const bg=rust.slice(rust.indexOf('unsafe fn shell_background_menu_impl('),rust.indexOf('/// Site for the folder background menu.'));
 assert.equal(bg.match(/DestroyMenu\(hmenu\)/g).length,1);
 assert.ok(bg.indexOf('shell_background_invoke(')<bg.indexOf('DestroyMenu(hmenu)'),'background menu: invoke before DestroyMenu');
 // The background menu needs a folder-view site before it is built, or the AI Explorer
 // cascade and 액세스 권한 부여 stay empty (1→0 items) and never open.
 assert.ok(bg.indexOf('attach_background_site(')>0&&bg.indexOf('attach_background_site(')<bg.indexOf('QueryContextMenu('),'background site before QueryContextMenu');
 assert.match(bg,/site\.SetSite\(/,'background site cleared afterwards');
});

test('moving a folder removes it from the old tree parent and rebases its cached descendants',()=>{
 const {rebaseDirectoryCache}=changes();
 const cache=new Map([
  ['D:\\',[{name:'Source',path:'D:\\Source'}]],
  ['D:\\Target',[]],
  ['D:\\Source',[{name:'Nested',path:'D:\\Source\\Nested'}]],
  ['D:\\Source\\Nested',[{name:'Keep',path:'D:\\Source\\Nested\\Keep'}]],
 ]);
 const next=rebaseDirectoryCache(cache,{oldPath:'D:\\Source',newPath:'D:\\Target\\Moved'});
 assert.equal(next.get('D:\\').length,0);
 assert.equal(next.get('D:\\Target')[0].path,'D:\\Target\\Moved');
 assert.equal(next.get('D:\\Target\\Moved')[0].path,'D:\\Target\\Moved\\Nested');
 assert.equal(next.get('D:\\Target\\Moved\\Nested')[0].path,'D:\\Target\\Moved\\Nested\\Keep');
 assert.equal(cache.get('D:\\')[0].name,'Source');
});

test('favorite roots and descendants suppress drive reveal across navigation and history', () => {
  const { isFavoriteTreePath } = load('../../library/file-explorer-lib/src/lib/treeReveal.ts', { '../../../file-domain/path': paths });
  const favorites = [{path:'C:\\Users\\User\\Documents'}, {path:'D:\\Videos\\'}];
  for (const path of ['C:\\Users\\User\\Documents','c:/users/user/documents/Sub/Deep','C:\\Users\\User\\Documents\\Sub','C:\\Users\\User\\Documents','D:\\Videos\\Movie']) {
    assert.equal(isFavoriteTreePath(path, favorites), true);
  }
  assert.equal(isFavoriteTreePath('C:\\Users\\User\\Documents-old', favorites), false);
  assert.equal(isFavoriteTreePath('D:\\Work', favorites), false);
  assert.equal(isFavoriteTreePath('C:\\', favorites), false);
  assert.equal(isFavoriteTreePath('D:\\Work', [{path:''}]), false);
});

test('rename updates descendants with their original spelling and excludes similarly named siblings', () => {
  const { renamedPath } = changes();
  const change = { oldPath: 'D:\\Alpha', newPath: 'D:\\Beta' };
  assert.equal(renamedPath('d:/alpha/Nested/Photo.JPG', change), 'D:\\Beta\\Nested\\Photo.JPG');
  assert.equal(renamedPath('D:\\Alphabet\\Photo.JPG', change), 'D:\\Alphabet\\Photo.JPG');
});

test('a native rename notifies all panes only after success and does not fail when an observer throws', async () => {
  const events = changes(); const seen = [];
  const off = events.subscribeRenames(change => seen.push(change));
  events.subscribeRenames(() => { throw Error('stale observer'); });
  const hooks = load('../../library/file-explorer-lib/src/hooks/useFileSystem.ts', {
    '../lib/explorerPreferences':{},
    '../lib/driveKind':{driveDisplayName:drive=>drive.label},'../lib/directoryChanges': events,
    '@tauri-apps/api/core': { invoke: async (_, { newName }) => { if (newName === 'existing') throw Error('duplicate'); return `D:\\${newName}`; } },
  });
  assert.equal(await hooks.renameItem('D:\\old', 'new'), 'D:\\new');
  await assert.rejects(hooks.renameItem('D:\\old', 'existing'), /duplicate/);
  assert.deepEqual(seen, [{ oldPath: 'D:\\old', newPath: 'D:\\new' }]);
  off(); await hooks.renameItem('D:\\new', 'newer'); assert.equal(seen.length, 1);
});

test('file drops accept absolute internal/file URLs and reject relative paths and web URLs', async () => {
  const { resolveDropPaths } = load('../../library/file-explorer-lib/src/lib/fileDrop.ts');
  const data = (type, payload) => ({ files: [], getData: key => key === type ? payload : '' });
  assert.deepEqual(await resolveDropPaths(data('application/x-tiles-paths', JSON.stringify(['D:\\Photos\\a.jpg', '../secret', 'https://example.com']))), ['D:\\Photos\\a.jpg']);
  assert.deepEqual(await resolveDropPaths(data('text/uri-list', '# comment\nfile:///D:/Photos/a%20b.jpg\nfile://server/share/test.txt\nhttps://example.com')), ['D:\\Photos\\a b.jpg', '\\\\server\\share\\test.txt']);
});

test('directory reads publish new listings and retry a path renamed while IO was pending', async () => {
  const events = changes(); const seen = []; let finish;
  events.subscribeDirectoryListings(listing => seen.push(listing));
  const old = new Promise(resolve => { finish = resolve; });
  const requested = [];
  const reading = events.observeDirectoryRead('D:\\Old', async path => {
    requested.push(path);
    return requested.length === 1 ? old : [{ name: 'Nested', path: 'D:\\New\\Nested', isDir: true, isHidden: false }];
  });
  events.publishRename({ oldPath: 'D:\\Old', newPath: 'D:\\New' });
  finish([{ name: 'stale', path: 'D:\\Old\\stale' }]);
  const result = await reading;
  assert.deepEqual(requested, ['D:\\Old', 'D:\\New']);
  assert.equal(result.path, 'D:\\New');
  assert.equal(seen.length, 1); assert.equal(seen[0].entries[0].name, 'Nested');
});

test('a late older directory result cannot overwrite a newer listing', async () => {
  const events = changes(); const seen = []; let finish;
  events.subscribeDirectoryListings(listing => seen.push(listing.entries[0].name));
  const pending = new Promise(resolve => { finish = resolve; });
  const old = events.observeDirectoryRead('D:\\Parent', () => pending);
  await events.observeDirectoryRead('d:/parent/', async () => [{ name: 'new' }]);
  finish([{ name: 'old' }]); await old;
  assert.deepEqual(seen, ['new']);
});

test('a committed move invalidates pending reads in both source and destination parents',async()=>{
 const events=changes();let releaseSource,releaseTarget;const requests=[];
 const reader=async path=>{
  requests.push(path);
  if(requests.length===1)return new Promise(done=>releaseSource=done);
  if(requests.length===2)return new Promise(done=>releaseTarget=done);
  return [{path:path+'\\fresh'}];
 };
 const source=events.observeDirectoryRead('D:\\source',reader),target=events.observeDirectoryRead('D:\\target',reader);
 events.publishRename({oldPath:'D:\\source\\photo.jpg',newPath:'D:\\target\\photo (2).jpg'});
 releaseSource([]);releaseTarget([]);await Promise.all([source,target]);
 assert.deepEqual(requests,['D:\\source','D:\\target','D:\\source','D:\\target']);
});
