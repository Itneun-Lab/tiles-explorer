import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { getFileOperations, subscribeFileOperations, cancelFileOperation, dismissFileOperation } from 'file-explorer-lib';
import type { Theme } from '../state/theme';
import { usePopup } from './usePopup';

export default function OperationsCenter({theme}: {theme:Theme}) {
  const operations = useSyncExternalStore(subscribeFileOperations,getFileOperations);
  const [open,setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const popup = usePopup({open, onClose: () => setOpen(false), ref});
  const running = operations.filter(item => item.status === 'running').length;
  useEffect(() => {
    if (!open) return;
    ref.current?.showModal();
    return () => {ref.current?.close();};
  }, [open]);
  // Shown only while a copy/move runs (or its window is open); failures still raise an alert.
  return <>{(running > 0 || open) && <button className="win-btn app-operations-btn" title="파일 작업 상태" aria-label={`파일 작업 상태${running ? ` ${running}개 진행 중` : ''}`} onClick={() => setOpen(true)}>작업{running > 0 && <b>{running}</b>}</button>}
    {open && createPortal(<dialog className="operations-dialog" data-theme={theme} ref={ref} aria-labelledby="operations-title" aria-modal="true" onKeyDown={popup.onKeyDown} onCancel={event => {event.preventDefault();setOpen(false);}}>
      <div className="settings-header"><span id="operations-title">파일 작업</span><button onClick={() => setOpen(false)} aria-label="작업 상태 닫기">×</button></div>
      <div className="operation-items">{operations.length === 0 ? <p>진행하거나 완료한 파일 작업이 없습니다.</p> : [...operations].reverse().map(item => <article key={item.id} className={`operation-item operation-${item.status}`}>
        <strong>{item.verb} · {item.status === 'running' ? item.cancelling ? '취소 요청 중' : '진행 중' : item.status === 'completed' ? '완료' : item.status === 'cancelled' ? '취소됨' : '실패'}</strong>
        <span title={item.destination}>{item.destination}</span><progress max={Math.max(1,item.filesTotal)} value={item.filesDone}/><span>{item.filesDone} / {item.filesTotal}개 {item.currentFile.split(/[/\\]/).pop()}</span>
        {item.error && <p className="operation-error" role="alert">{item.error}</p>}
        {item.status === 'running' ? <button disabled={item.cancelling} onClick={() => void cancelFileOperation(item.id)}>취소</button> : <button onClick={() => dismissFileOperation(item.id)}>목록에서 지우기</button>}
      </article>)}</div>
      <div className="settings-footer"><span>완료 기록은 이번 실행 동안 유지됩니다.</span><button onClick={() => dismissFileOperation()}>완료 기록 지우기</button><button onClick={() => setOpen(false)}>닫기</button></div>
    </dialog>,document.body)}
  </>;
}
