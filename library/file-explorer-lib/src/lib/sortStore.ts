import { useState } from 'react';
import type { SortField, SortDir } from '../types';

export interface SortPrefs { field: SortField; dir: SortDir; }

const KEY = 'fe.sortPrefs';
const FIELDS: SortField[] = ['name', 'size', 'modified', 'type'];

function load(): SortPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      // 기존 저장 형식 { sortField, sortDir } 과 호환.
      const p = JSON.parse(raw) as Partial<{ sortField: SortField; sortDir: SortDir }>;
      const field = FIELDS.includes(p.sortField as SortField) ? (p.sortField as SortField) : 'name';
      const dir: SortDir = p.sortDir === 'desc' ? 'desc' : 'asc';
      return { field, dir };
    }
  } catch { /* ignore */ }
  return { field: 'name', dir: 'asc' };
}

/** 정렬은 목록별 상태이며 저장값은 새 목록의 초기값으로만 사용한다. */
export default function useSortPrefs(): [SortPrefs, (prefs: SortPrefs) => void] {
  const [prefs, setPrefs] = useState<SortPrefs>(load);
  return [prefs, next => {
    setPrefs(next);
    try { localStorage.setItem(KEY, JSON.stringify({ sortField: next.field, sortDir: next.dir })); } catch { /* ignore */ }
  }];
}
