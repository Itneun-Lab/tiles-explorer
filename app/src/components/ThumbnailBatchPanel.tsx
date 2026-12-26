import { refreshThumbnails } from '../../../library/file-domain/thumbnailRefresh';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as chooseFolder } from '@tauri-apps/plugin-dialog';

interface Job {
  id: number; root: string; recursive: boolean; phase: string;
  photos: number; videos: number; total: number; processed: number;
  generated: number; reused: number; skipped: number; failed: number;
  estimatedBytes: number; current: string; warning: string | null; errors: string[];
}
const phases: Record<string, string> = { checking: '대상 확인 중', ready: '확인 완료 · 생성 대기', generating: '썸네일 생성 중', cancelling: '중지 중', cancelled: '중지됨', completed: '완료', blocked: '용량 확인 필요', failed: '실패' };
const busy = (job: Job | null) => !!job && ['checking', 'generating', 'cancelling'].includes(job.phase);
const reserved = (job: Job | null) => busy(job) || job?.phase === 'ready';

export default function ThumbnailBatchPanel({ active, onBusyChange }: { active: boolean; onBusyChange: (value: boolean) => void }) {
  const [path, setPath] = useState('');
  const [recursive, setRecursive] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [review, setReview] = useState<{ id: number; path: string; recursive: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const refreshed = useRef<number | null>(null);
  const context = useRef({ active, job, generation: 0 });
  context.current.active = active; context.current.job = job;
  useEffect(() => { onBusyChange(pending || !!reserved(job)); }, [pending, job?.phase, onBusyChange]);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const generation = context.current.generation;
      try {
        const value = await invoke<Job | null>('thumbnail_batch_status');
        if (stopped || generation !== context.current.generation) return;
        setJob(value);
        if (value && ['completed', 'cancelled', 'blocked', 'failed'].includes(value.phase) && value.generated > 0 && refreshed.current !== value.id) { refreshed.current = value.id; refreshThumbnails(); }
      } catch (reason) { if (!stopped && generation === context.current.generation) setError(String(reason)); }
      finally { if (!stopped) timer = setTimeout(poll, 700); }
    };
    void poll();
    return () => {
      stopped = true; clearTimeout(timer); ++context.current.generation;
      setPending(false); setReview(null);
      const current = context.current.job;
      if (current && reserved(current)) void invoke('cancel_thumbnail_batch', { id: current.id }).catch(() => {});
    };
  }, [active]);
  const check = async () => {
    const generation = ++context.current.generation;
    const selection = { path: path.trim(), recursive };
    setPending(true); setError(''); setReview(null);
    try {
      const value = await invoke<Job>('check_thumbnail_batch', selection);
      if (!context.current.active || generation !== context.current.generation) {
        void invoke('cancel_thumbnail_batch', { id: value.id }).catch(() => {}); return;
      }
      setJob(value); setReview({ id: value.id, ...selection });
    } catch (reason) { if (context.current.active && generation === context.current.generation) setError(String(reason)); }
    finally { if (context.current.active && generation === context.current.generation) setPending(false); }
  };
  const generate = async () => {
    if (!job || !review || job.id !== review.id || job.phase !== 'ready' || path.trim() !== review.path || recursive !== review.recursive) return;
    const generation = ++context.current.generation;
    setPending(true); setError('');
    try {
      await invoke('generate_thumbnail_batch', { id: job.id });
      if (context.current.active && generation === context.current.generation) setJob(current => current?.id === job.id ? { ...current, phase: 'generating' } : current);
    } catch (reason) { if (context.current.active && generation === context.current.generation) setError(String(reason)); }
    finally { if (context.current.active && generation === context.current.generation) setPending(false); }
  };
  const cancel = async () => {
    if (!job) return;
    ++context.current.generation; setError('');
    try { await invoke('cancel_thumbnail_batch', { id: job.id }); if (context.current.active) setJob(current => current?.id === job.id ? { ...current, phase: current.phase === 'ready' ? 'cancelled' : 'cancelling' } : current); }
    catch (reason) { if (context.current.active) setError(String(reason)); }
  };
  const validReview = !!review && job?.id === review.id && review.path === path.trim() && review.recursive === recursive;
  const locked = pending || busy(job);
  return <section className="thumbnail-batch" aria-label="선택 폴더 썸네일 준비">
    <div className="settings-section-label">선택 폴더 썸네일 준비</div>
    <label htmlFor="thumbnail-folder">대상 폴더</label>
    <div className="thumbnail-folder-row">
      <input id="thumbnail-folder" value={path} disabled={locked} placeholder="폴더 경로" onChange={event => { setPath(event.target.value); setReview(null); }} />
      <button disabled={locked} onClick={async () => {
        const generation = context.current.generation;
        try { const selected = await chooseFolder({ directory: true, multiple: false });
          if (context.current.active && generation === context.current.generation && typeof selected === 'string') { setPath(selected); setReview(null); }
        } catch (reason) { if (context.current.active) setError(String(reason)); }
      }}>폴더 선택</button>
    </div>
    <label><input type="checkbox" checked={recursive} disabled={locked} onChange={event => { setRecursive(event.target.checked); setReview(null); }} /> 하위 폴더 포함</label>
    <p className="settings-hint">기본은 현재 폴더만 확인합니다. 대상 확인은 이미지를 생성하지 않으며, 확인 후 별도로 생성해야 시작합니다. 설정 창을 닫거나 다른 설정 탭으로 이동하면 작업을 중지합니다.</p>
    <div className="thumbnail-batch-actions">
      <button disabled={!path.trim() || locked} onClick={() => void check()}>대상 확인</button>
      <button disabled={locked || !validReview || job?.phase !== 'ready' || !job.total} onClick={() => void generate()}>확인한 대상 생성</button>
      <button disabled={pending || !reserved(job) || job?.phase === 'cancelling'} onClick={() => void cancel()}>중지 / 확인 취소</button>
    </div>
    {job && <div className="thumbnail-batch-status">
      <div role="status">{phases[job.phase] ?? job.phase} · 사진 {job.photos}개 / 영상 {job.videos}개</div>
      <div className="thumbnail-batch-path" title={job.root}>{job.root} ({job.recursive ? '하위 포함' : '현재 폴더만'})</div>
      <div>예상 추가 용량: {(job.estimatedBytes / 1024 ** 2).toFixed(1)} MB</div>
      {job.phase === 'ready' && !validReview && <p className="settings-hint">대상을 다시 확인한 뒤 생성하세요.</p>}
      {job.phase !== 'checking' && <progress max={Math.max(1, job.total)} value={job.processed} />}
      <div>{job.processed} / {job.total} · 생성 {job.generated} · 재사용 {job.reused} · 제외 {job.skipped} · 실패 {job.failed}</div>
      {job.current && <div className="thumbnail-batch-path" title={job.current}>{job.current}</div>}
      {job.warning && <p className="media-cache-warning" role="alert">{job.warning}</p>}
      {job.errors.length > 0 && <details><summary>제외·실패 내역</summary>{job.errors.map((error, index) => <div key={index}>{error}</div>)}</details>}
    </div>}
    {error && <p className="media-cache-warning" role="alert">{error}</p>}
  </section>;
}
