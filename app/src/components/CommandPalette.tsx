import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Theme } from '../state/theme';
import { usePopup } from './usePopup';

export interface AppCommand {id:string; label:string; shortcut?:string; run:() => void;}
export default function CommandPalette({commands, theme, onClose}: {commands:AppCommand[];theme:Theme;onClose:() => void}) {
  const ref = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const keyboardSelection = useRef(false);
  const popup = usePopup({onClose, ref});
  const [query,setQuery] = useState('');
  const [index,setIndex] = useState(0);
  const searchable = useMemo(()=>commands.map(command=>({command,text:`${command.label} ${command.shortcut??''}`.toLocaleLowerCase()})),[commands]);
  const matches = useMemo(()=>{
    const words=query.trim().toLocaleLowerCase().split(/\s+/);
    return searchable.filter(item=>words.every(word=>item.text.includes(word))).map(item=>item.command);
  },[searchable,query]);
  useLayoutEffect(() => {
    ref.current?.showModal(); ref.current?.querySelector('input')?.focus({preventScroll:true});
    return () => { ref.current?.close(); };
  }, []);
  useLayoutEffect(()=>{if(listRef.current)listRef.current.scrollTop=0;},[query]);
  useLayoutEffect(()=>{
    if(!keyboardSelection.current)return;
    keyboardSelection.current=false;
    const list=listRef.current,row=ref.current?.querySelector<HTMLElement>(`#command-${index}`);
    if(!list||!row)return;
    const top=row.offsetTop,bottom=top+row.offsetHeight;
    if(top<list.scrollTop)list.scrollTop=top;
    else if(bottom>list.scrollTop+list.clientHeight)list.scrollTop=bottom-list.clientHeight;
  },[index,query]);
  const execute = (command:AppCommand) => {
    ref.current?.close(); onClose();
    // Restore the old keyboard scope before opening a rename input or another dialog.
    requestAnimationFrame(command.run);
  };
  return createPortal(<dialog className="command-palette" ref={ref} data-theme={theme} aria-label="명령 검색"
    onCancel={event => {event.preventDefault();onClose();}} onKeyDown={event => {
      popup.onKeyDown(event);
      if ((event.nativeEvent as {isComposing?:boolean}).isComposing) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {event.preventDefault();keyboardSelection.current=true;setIndex(value => matches.length ? (value + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length : 0);}
      else if (event.key === 'Enter' && matches[index]) {event.preventDefault();execute(matches[index]);}
    }}>
    <div className="command-search"><input aria-label="명령 검색" placeholder="명령 이름 또는 단축키 검색…" value={query} onChange={event => {setQuery(event.target.value);setIndex(0);}} role="combobox" aria-expanded="true" aria-controls="command-results" aria-activedescendant={matches[index] ? `command-${index}` : undefined}/><button onClick={onClose} aria-label="명령 검색 닫기">×</button></div>
    <div id="command-results" role="listbox" className="command-results" ref={listRef}>{matches.length ? matches.map((command,i) => <button id={`command-${i}`} key={command.id} role="option" aria-selected={i === index} onMouseEnter={() => {keyboardSelection.current=false;setIndex(i);}} onClick={() => execute(command)}><span>{command.label}</span><kbd>{command.shortcut}</kbd></button>) : <p>일치하는 명령이 없습니다.</p>}</div>
  </dialog>,document.body);
}
