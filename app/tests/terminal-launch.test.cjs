const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find,loadPure}=require('./helpers/hookFixture.cjs');
test('admin launch preserves the selected shell, rejects double clicks and displays errors for retry',async()=>{
 let reject,resolve;let pending=new Promise((done,fail)=>{resolve=done;reject=fail;});const calls=[];
 const f=fixture('../../../library/cmd-lib/src/components/CmdShell.tsx',{
  '@tauri-apps/api/core':{invoke:async(command,args)=>{calls.push({command,args});return await pending;}},
  './TerminalTabs':{default:'terminal-tabs'},'./HelpPanel':{default:'help-panel'},
  '../lib/resolveShell':loadPure('../../../library/cmd-lib/src/lib/resolveShell.ts'),
 },{localStorage:{getItem:()=>null},console:{error(){}}});
 let tree=f.render({initialCli:'powershell',initialPath:'D:\\한글 & %work%',hideHelp:true,singleMode:true});
 const button=tree=>find(tree,n=>n.props?.className==='cm-qb-btn cm-qb-admin');
 button(tree).props.onClick();button(tree).props.onClick();tree=await f.settle();
 assert.equal(calls.length,1);assert.equal(calls[0].args.shellKind,'powershell');assert.equal(calls[0].args.initialPath,'D:\\한글 & %work%');
 assert.equal(button(tree).props.disabled,true);
 reject(Error('cancelled by user'));tree=await f.settle();assert.match(find(tree,n=>n.props?.role==='alert').props.children,/cancelled by user/);
 assert.equal(button(tree).props.disabled,false);
 pending=Promise.resolve();button(tree).props.onClick();tree=await f.settle();assert.equal(calls.length,2);assert.equal(find(tree,n=>n.props?.role==='alert'),null);
 f.unmount();
});
