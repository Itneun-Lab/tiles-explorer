/**
 * 주소창 "최근 위치" MRU. localStorage 에 영속되어 세션·패널 간 공유되고,
 * 직접 입력한 경로(성공 여부 무관)도 포함된다 — Windows 탐색기 주소창처럼.
 * 가장 최근이 앞. 빈 경로("내 PC")는 저장하지 않는다.
 */
const KEY = 'fe.recentPaths';
const CAP = 30;

export function getRecentPaths(): string[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function addRecentPath(path: string): void {
  const p = (path || '').trim();
  if (!p) return; // "내 PC"(빈 경로) 제외
  const lower = p.toLowerCase();
  const next = [p, ...getRecentPaths().filter((x) => x.toLowerCase() !== lower)].slice(0, CAP);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* 저장 실패는 무시 — 메모리에 없으면 다음 입력 때 다시 시도 */
  }
}
