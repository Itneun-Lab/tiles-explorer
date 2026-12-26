// Real Terminal components in Edge, driven by trusted CDP key and IME input. Checks what reaches the
// PTY (pty_write) per tab kind, and what PTY output does to the screen.
export async function runTerminalInputQA(page){
 const {evaluate:e,command:c}=page;
 const checks=[],issues=[];
 const pause=(ms=60)=>new Promise(resolve=>setTimeout(resolve,ms));
 const assert=(ok,label,detail)=>{if(!ok)throw Error(label+(detail===undefined?'':' '+JSON.stringify(detail)));checks.push(label);};
 async function wait(expression){for(let i=0;i<100;i++){if(await e(expression))return;await pause(50);}throw Error('Timeout: '+expression);}
 const ESC='\x1b',CTRL_J=`${ESC}[74;36;10;1;8;1_${ESC}[74;36;10;0;8;1_`,ESCAPE=`${ESC}[27;1;27;1;0;1_${ESC}[27;1;27;0;0;1_`;
 await wait(`window.ptyCreated?.length===3&&document.querySelectorAll('.cm-proxy-input').length===3`);await pause(200);
 const writes=async id=>(await e(`window.ptyWrites.filter(w=>w.id===${JSON.stringify(id)}).map(w=>w.data)`));
 const focus=async id=>{
  // A real click on the terminal: the input goes to the tab's proxy textarea.
  const p=await e(`(()=>{const r=document.querySelector('[data-tab=${id}] .xterm-screen').getBoundingClientRect();return {x:r.left+40,y:r.top+40};})()`);
  await c('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1});
  await c('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:1});
  await pause(120);
  await e(`window.ptyWrites.length=0`);
  return e(`document.activeElement===document.querySelector('[data-tab=${id}] .cm-proxy-input')`);
 };
 const press=async(key,code,vk,modifiers=0,text)=>{
  await c('Input.dispatchKeyEvent',{type:text?'keyDown':'rawKeyDown',key,code,windowsVirtualKeyCode:vk,modifiers,...(text?{text,unmodifiedText:text}:{})});
  await c('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:vk,modifiers});
  await pause(80);
 };
 const SHIFT=8,CTRL=2;
 try{
  for(const [id,ai] of [['t-claude',true],['t-cmd',false],['t-codex',true]]){
   assert(await focus(id),`${id}: a click puts the keyboard on the tab's input`);
   await press('Enter','Enter',13,SHIFT,'\r');
   await press('Escape','Escape',27);
   await press('j','KeyJ',74,CTRL);
   await press('Enter','Enter',13,0,'\r');
   await press('c','KeyC',67,CTRL);
   await press('Tab','Tab',9,CTRL);
   const got=await writes(id);
   assert(JSON.stringify(got)===JSON.stringify([ai?CTRL_J:'\r',ESCAPE,CTRL_J,'\r','\x03']),`${id}: Shift+Enter ${ai?'is a newline':'is Enter'}, Esc and Ctrl+J are key events, Enter, Ctrl+C interrupts, Ctrl+Tab sends nothing`,got);
  }
  // Typing and Korean composition.
  assert(await focus('t-claude'),'claude tab focused again');
  await c('Input.insertText',{text:'ab'});await pause(80);
  await c('Input.imeSetComposition',{text:'ㅎ',selectionStart:1,selectionEnd:1});
  await c('Input.imeSetComposition',{text:'하',selectionStart:1,selectionEnd:1});
  assert((await writes('t-claude')).join('')==='ab','typed text goes at once, a syllable being composed does not');
  await c('Input.insertText',{text:'하'});await pause(80);
  // The IME puts the committed syllable in again as plain input (a click during composition).
  await c('Input.insertText',{text:'하'});await pause(80);
  assert(JSON.stringify(await writes('t-claude'))===JSON.stringify(['ab','하']),'a committed syllable is sent once, the IME echo is dropped',await writes('t-claude'));
  // The same syllable typed again for real (a key press in between) is sent.
  await c('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Process',code:'KeyG',windowsVirtualKeyCode:229});
  await c('Input.imeSetComposition',{text:'하',selectionStart:1,selectionEnd:1});
  await c('Input.insertText',{text:'하'});await pause(80);
  assert(JSON.stringify(await writes('t-claude'))===JSON.stringify(['ab','하','하']),'a syllable typed twice for real is sent twice',await writes('t-claude'));
  // Output: codex clears its scrollback with ESC[3J when it trims history; only the codex tab ignores it.
  const lines=Array.from({length:80},(_,i)=>`line ${i}\r\n`).join('');
  const scrollable=id=>e(`(()=>{const v=document.querySelector('[data-tab=${id}] .xterm-viewport');return v.scrollHeight-v.clientHeight;})()`);
  for(const id of ['t-codex','t-cmd'])await e(`window.ptyOutput(${JSON.stringify(id)},${JSON.stringify(lines)})`);
  await pause(300);
  const before={codex:await scrollable('t-codex'),cmd:await scrollable('t-cmd')};
  assert(before.codex>100&&before.cmd>100,'80 lines of output fill the scrollback',before);
  for(const id of ['t-codex','t-cmd'])await e(`window.ptyOutput(${JSON.stringify(id)},${JSON.stringify(`${ESC}[2J${ESC}[3J${ESC}[Hfresh frame`)})`);
  await pause(300);
  const after={codex:await scrollable('t-codex'),cmd:await scrollable('t-cmd')};
  assert(after.codex>=before.codex&&after.cmd<before.cmd,'ESC[3J keeps the codex scrollback and still clears it in a cmd tab',{before,after});
  // A cursor shown in mid-redraw is held back; text never is.
  await e(`window.ptyOutput('t-claude',${JSON.stringify(`${ESC}[?25lredraw${ESC}[?25h`)})`);
  await pause(300);
  assert(await e(`document.querySelector('[data-tab=t-claude] .xterm-rows').textContent.includes('redraw')`),'output text is written at once with the cursor guard in the path');
 }catch(error){issues.push({error:String(error)});}
 // Opt-in benchmark (not part of the regular run): heavy streaming through the real output path.
 const bench=[];
 if(process.env.TERMINAL_QA_BENCH){
  for(const [id,kind] of [['t-cmd','text'],['t-claude','tui'],['t-codex','tui']])bench.push(await e(`window.ptyBench(${JSON.stringify(id)},20,${JSON.stringify(kind)})`,true));
  console.log('TERMINAL BENCH '+JSON.stringify(bench));
 }
 const errors=page.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails.exception?.description||event.params.exceptionDetails.text);
 if(errors.length)issues.push({label:'browser exceptions',errors});
 return {passed:issues.length===0,checks,issues};
}
