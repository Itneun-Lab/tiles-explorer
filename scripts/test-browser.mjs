// Shared-desktop QA: headless browser only, no desktop executable or OS input.
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {copyFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const app=join(root,'app');
const output=join(root,'.cache','browser-qa',new Date().toISOString().replace(/[:.]/g,'-'));
mkdirSync(output,{recursive:true});
const owned=[];let browser,browserProfile,browserName;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const start=(file,args,options={})=>{const p=spawn(file,args,{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],...options});owned.push(p);p.on('error',()=>{});return p;};
const complete=process=>new Promise((resolve,reject)=>{process.once('error',reject);process.once('exit',code=>code===0?resolve():reject(Error('Child failed: '+code)));});
async function port(){const server=createServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const result=server.address().port;await new Promise(resolve=>server.close(resolve));return result;}
async function host(config){const n=await port();const p=start(process.execPath,[join(app,'node_modules/vite/bin/vite.js'),'--config',config,'--port',String(n)],{cwd:app});let log='';p.stdout.on('data',data=>{log+=data;});p.stderr.on('data',data=>{log+=data;});for(let i=0;i<150;i++){try{if((await fetch(`http://127.0.0.1:${n}/`,{signal:AbortSignal.timeout(5000)})).status<500)return `http://127.0.0.1:${n}`;}catch{}if(p.exitCode!==null)throw Error(log);await pause(100);}throw Error('QA host timeout: '+log);}
let passed=false;
try{
 const explorerOnly=process.env.BROWSER_QA_FILTER==='explorer';
 const minimalHost=explorerOnly||process.env.BROWSER_QA_FILTER==='theme design';
 if(!minimalHost){const fixtures=start('python',['app/tests/make-document-fixtures.py']);fixtures.stdout.pipe(process.stdout);fixtures.stderr.pipe(process.stderr);await complete(fixtures);}
 if(!minimalHost && (!process.env.BROWSER_QA_FILTER || process.env.BROWSER_QA_FILTER==='viewer' || process.env.BROWSER_QA_FILTER.includes('media'))){
  // The committed H.264 clip (320x180, 3 s) is what the media viewer pages play; .fixtures is ignored by git.
  mkdirSync(join(app,'tests/.fixtures'),{recursive:true});copyFileSync(join(app,'tests/fixtures/mixed-video.mp4'),join(app,'tests/.fixtures/viewer-video.mp4'));
 }
 const documentHost=await host(minimalHost?'tests/explorer-layout.config.ts':'tests/document-viewers.config.ts');
 const viewerOnly=['viewer','media','pdf','docx','pptx','hwp','hwpx','new theme viewers','reading viewer','render audit','feature additions'].includes(process.env.BROWSER_QA_FILTER);
 const tabHost=minimalHost||viewerOnly?documentHost:await host('tests/tab-resources.config.ts');
 const explorerHost=minimalHost||viewerOnly?documentHost:await host('tests/explorer-layout.config.ts');
 const edge=process.env.HEADLESS_EDGE_EXE??'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
 if(!existsSync(edge))throw Error('Set HEADLESS_EDGE_EXE to the Edge executable');
 const profile=join(output,'profile');
 browserProfile=profile;browserName=basename(edge);
 browser=start(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank']);
 let browserLog='';browser.stderr.on('data',data=>{browserLog+=data;});
 browser.on('error',error=>{browserLog+=String(error);});
 browser.on('close',()=>writeFileSync(join(output,'browser.log'),browserLog));
 // Edge may relaunch itself: launcher exit 0 is not a browser failure.
 for(let i=0;i<150&&!existsSync(join(profile,'DevToolsActivePort'));i++){if(browser.exitCode!==null&&browser.exitCode!==0)throw Error(`Headless browser exited (${browser.exitCode}): ${browserLog.slice(-4000)}`);await pause(100);}
 if(!existsSync(join(profile,'DevToolsActivePort')))throw Error(`Headless browser debugging endpoint did not start: ${browserLog.slice(-4000)}`);
 const cdp=readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];
 const test=start(process.execPath,['app/tests/run-browser-regressions.mjs'],{env:{...process.env,BROWSER_CDP_ENDPOINT:`http://127.0.0.1:${cdp}`,DOCUMENT_QA_URL:documentHost,TAB_QA_URL:tabHost,EXPLORER_QA_URL:explorerHost,BROWSER_QA_OUTPUT:output}});
 let log='';test.stdout.on('data',data=>{log+=data;process.stdout.write(data);});test.stderr.on('data',data=>{log+=data;process.stderr.write(data);});
  // The whole suite takes about nine minutes since the document viewer layout cases were added.
 const timer=setTimeout(()=>{test.kill();},900000);
 try{await complete(test);passed=true;}finally{clearTimeout(timer);writeFileSync(join(output,'results.log'),log);}
}finally{
 // Never search for or terminate a user's browser, app or existing server.
 for(const p of owned.reverse())if(p.exitCode===null&&p.pid){
  if(process.platform==='win32')await new Promise(resolve=>{const stop=spawn('taskkill.exe',['/PID',String(p.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});stop.once('error',resolve);stop.once('exit',resolve);});
  else p.kill();
 }
 // A relaunched browser can outlive its original launcher. Match only this
 // run's unique profile; never terminate a browser by process name alone.
 let cleanupVerified=true;
 if(process.platform==='win32'&&browserProfile){
  const cleanup=`$ErrorActionPreference='Stop';
    $qaProfile=$env:TILES_QA_BROWSER_PROFILE;$qaName=$env:TILES_QA_BROWSER_NAME;
    $qaOwned=@(Get-CimInstance Win32_Process | Where-Object {$_.Name -eq $qaName -and $_.CommandLine -and $_.CommandLine.Contains($qaProfile)});
    $qaIds=@($qaOwned.ProcessId);
    foreach($qaRoot in @($qaOwned | Where-Object {$_.ParentProcessId -notin $qaIds})){
      $qaNow=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$qaRoot.ProcessId);
      if($qaNow -and $qaNow.Name -eq $qaName -and $qaNow.CommandLine -and $qaNow.CommandLine.Contains($qaProfile)){& taskkill.exe /PID $qaNow.ProcessId /T /F | Out-Null}
    }
    for($qaAttempt=0;$qaAttempt -lt 10;$qaAttempt++){
      $qaLeft=@(Get-CimInstance Win32_Process | Where-Object {$_.Name -eq $qaName -and $_.CommandLine -and $_.CommandLine.Contains($qaProfile)});
      if(!$qaLeft.Count){break};Start-Sleep -Milliseconds 100
    }
    if($qaLeft.Count){Write-Error 'Owned QA browser processes remain'}
  `;
  cleanupVerified=await new Promise(resolve=>{const p=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',cleanup],{windowsHide:true,stdio:['ignore','ignore','pipe'],env:{...process.env,TILES_QA_BROWSER_PROFILE:browserProfile,TILES_QA_BROWSER_NAME:browserName}});p.stderr.on('data',data=>process.stderr.write(data));p.once('error',()=>resolve(false));p.once('exit',code=>resolve(code===0));});
  if(!cleanupVerified){passed=false;process.exitCode=1;}
 }
 writeFileSync(join(output,'results.json'),JSON.stringify({passed,mode:'headless-only',desktopInput:false,cleanupVerified},null,2));
 console.log('Browser QA evidence: '+output);
}
