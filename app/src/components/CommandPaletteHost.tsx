import {forwardRef,useImperativeHandle,useState} from 'react';
import CommandPalette, {type AppCommand} from './CommandPalette';
import type {Theme} from '../state/theme';

export interface CommandPaletteHandle { open: (commands:AppCommand[])=>void }

// Popup interaction updates this small subtree, not App/TabBar/all workspace chrome.
export default forwardRef<CommandPaletteHandle,{theme:Theme}>(function CommandPaletteHost({theme},ref){
  const [commands,setCommands]=useState<AppCommand[]|null>(null);
  useImperativeHandle(ref,()=>({open:setCommands}),[]);
  return commands ? <CommandPalette commands={commands} theme={theme} onClose={()=>setCommands(null)}/> : null;
});
