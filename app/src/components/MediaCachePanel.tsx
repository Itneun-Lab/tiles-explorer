import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import ThumbnailBatchPanel from './ThumbnailBatchPanel';

interface Usage { bytes: number; files: number; maxBytes: number }
interface CacheSettings { photoGb: number; videoGb: number; keepDays: number }
interface Stats { photo: Usage; video: Usage; freeBytes: number | null; settings: CacheSettings }
const bytes = (value: number) => value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GB` : `${(value / 1024 ** 2).toFixed(1)} MB`;

export default function MediaCachePanel({ active }: { active: boolean }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [draft, setDraft] = useState<CacheSettings | null>(null);
  const [saved, setSaved] = useState(false);
  const working = useRef(false);
  const revision = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; ++revision.current; }; }, []);
  const refresh = async () => {
    const version = ++revision.current;
    const value = await invoke<Stats>('media_cache_stats');
    if (alive.current && version === revision.current) { setStats(value); setDraft(value.settings); }
  };
  useEffect(() => {
    if (!active || batchBusy) return;
    let cancelled = false;
    void refresh().catch(reason => { if (!cancelled && alive.current) setError(String(reason)); });
    return () => { cancelled = true; ++revision.current; };
  }, [active, batchBusy]);

  const clear = async (kind: 'photo' | 'video') => {
    if (working.current) return;
    working.current = true;
    setPending(true); setError('');
    try { await invoke('clear_media_thumbnail_cache', { kind }); await refresh(); }
    catch (reason) { if (alive.current) setError(String(reason)); }
    finally { working.current = false; if (alive.current) setPending(false); }
  };
  const changed = !!draft && !!stats && (draft.photoGb !== stats.settings.photoGb || draft.videoGb !== stats.settings.videoGb || draft.keepDays !== stats.settings.keepDays);
  const save = async () => {
    if (!draft || working.current || batchBusy) return;
    working.current = true; setPending(true); setError(''); setSaved(false);
    try {
      await invoke('set_media_cache_settings', { settings: draft });
      await refresh();
      if (alive.current) setSaved(true);
    } catch (reason) { if (alive.current) setError(String(reason)); }
    finally { working.current = false; if (alive.current) setPending(false); }
  };
  const edit = (key: keyof CacheSettings, value: string) => {
    setDraft(current => current ? { ...current, [key]: Number(value) } : current); setSaved(false);
  };
  return <div className="media-cache-panel">
    <div id="setting-cache" tabIndex={-1} className="settings-section-label">사진·동영상 미리보기 캐시</div>
    <div className="cache-policy">
      {(['photo', 'video'] as const).map(kind => <label className="cache-policy-field" key={kind}>
        <span>{kind === 'photo' ? '사진 캐시 최대 용량' : '영상 캐시 최대 용량'}</span>
        <select aria-label={kind === 'photo' ? '사진 캐시 최대 용량' : '영상 캐시 최대 용량'} disabled={!draft || pending || batchBusy} value={draft?.[kind === 'photo' ? 'photoGb' : 'videoGb'] ?? 8} onChange={event => edit(kind === 'photo' ? 'photoGb' : 'videoGb', event.target.value)}>
          {[2, 4, 8, 16, 32].map(size => <option key={size} value={size}>{size} GB</option>)}
        </select>
      </label>)}
      <label className="cache-policy-field"><span>보관 기간</span>
        <select aria-label="캐시 보관 기간" disabled={!draft || pending || batchBusy} value={draft?.keepDays ?? 90} onChange={event => edit('keepDays', event.target.value)}>
          {[14, 30, 90, 180].map(days => <option key={days} value={days}>{days}일</option>)}
          <option value={0}>기간 제한 없음</option>
        </select>
      </label>
      <button className="cache-clear-btn" disabled={!changed || pending || batchBusy} onClick={() => void save()}>{pending ? '처리 중…' : '캐시 설정 저장'}</button>
    </div>
    {saved && <p className="settings-hint" role="status">캐시 설정을 저장했습니다.</p>}
    {(['photo', 'video'] as const).map(kind => <div className="cache-row" key={kind}>
      <span className="cache-usage">{kind === 'photo' ? '사진' : '동영상'}: {stats ? `${bytes(stats[kind].bytes)} / ${bytes(stats[kind].maxBytes)} · ${stats[kind].files.toLocaleString()}개` : '확인 중…'}</span>
      <button className="cache-clear-btn" disabled={pending || batchBusy || !stats?.[kind].files} onClick={() => void clear(kind)}>{kind === 'photo' ? '사진 캐시 비우기' : '영상 캐시 비우기'}</button>
    </div>)}
    <p className="settings-hint">설정한 용량은 필요할 때만 사용하며 미리 확보하지 않습니다. 용량이나 보관 기간을 넘으면 오래 생성된 썸네일부터 백그라운드에서 정리합니다. 기간 제한 없음도 최대 용량은 적용됩니다. 저장 즉시 캐시를 삭제하지 않습니다. 원본 사진·영상과 재생용 변환 캐시는 별도로 유지됩니다.</p>
    {draft && stats?.freeBytes != null && (Math.max(0, draft.photoGb * 1024 ** 3 - stats.photo.bytes) + Math.max(0, draft.videoGb * 1024 ** 3 - stats.video.bytes) > stats.freeBytes) && <p className="media-cache-warning">설정한 최대 용량까지 채우기에는 디스크 여유가 부족합니다. 실제 생성 시 여유 공간을 확인하고 부족하면 중단합니다.</p>}
    <span className="cache-usage">디스크 여유: {stats?.freeBytes != null ? bytes(stats.freeBytes) : '확인 불가'}</span>
    {error && <p className="media-cache-warning" role="alert">{error}</p>}
    <ThumbnailBatchPanel active={active && !pending} onBusyChange={setBatchBusy} />
  </div>;
}
