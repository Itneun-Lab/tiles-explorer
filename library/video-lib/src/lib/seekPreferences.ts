export const SEEK_STEPS = [1, 2, 3, 5, 10, 15, 30, 60] as const;
const KEY = 'vl-seek-step-v1';
const valid = (value: number) => SEEK_STEPS.some(step => step === value);
function read(): number | undefined {
  try {
    const value = localStorage.getItem(KEY);
    if (value !== null && /^\d+$/.test(value) && valid(Number(value))) return Number(value);
  } catch { return undefined; }
  return 5;
}
let step = read() ?? 5;
let unsaved = false;
const listeners = new Set<(value: number) => void>();
export function getSeekStep(): number {
  if (!listeners.size && !unsaved) step = read() ?? step;
  return step;
}
function notify() { for (const listener of listeners) listener(step); }
function onStorage(event: StorageEvent) {
  if (event.key !== KEY && event.key !== null) return;
  const stored = read();
  if (stored === undefined) return;
  step = stored; unsaved = false; notify();
}
export function subscribeSeekStep(listener: (value: number) => void): () => void {
  getSeekStep();
  if (!listeners.size && typeof window !== 'undefined') window.addEventListener?.('storage', onStorage);
  listeners.add(listener);
  listener(step);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && typeof window !== 'undefined') window.removeEventListener?.('storage', onStorage);
  };
}
export function setSeekStep(value: number): void {
  if (!valid(value) || value === step) return;
  step = value;
  try { localStorage.setItem(KEY, String(value)); unsaved = false; } catch { unsaved = true; }
  notify();
}
