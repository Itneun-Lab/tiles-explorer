export interface FileOperation {
  id: string; verb: string; destination: string; filesDone: number; filesTotal: number; currentFile: string;
  status: 'running' | 'completed' | 'cancelled' | 'failed'; error?: string; cancelling?: boolean;
}
let snapshot: FileOperation[] = [];
const listeners = new Set<() => void>();
const cancellations = new Map<string, () => Promise<void>>();
const queues = new Map<string, Promise<void>>();
/** Serialize requests from one explorer without blocking other panes. */
export function queueFileOperation<T>(scope: string, run: () => Promise<T>): Promise<T> {
  const task = (queues.get(scope) ?? Promise.resolve()).then(run);
  const tail = task.then(() => {}, () => {});
  queues.set(scope, tail);
  void tail.then(() => { if (queues.get(scope) === tail) queues.delete(scope); });
  return task;
}
function publish() {
  const finished = snapshot.filter(item => item.status !== 'running').slice(-30);
  snapshot = snapshot.filter(item => item.status === 'running' || finished.includes(item));
  listeners.forEach(listener => listener());
}
export const getFileOperations = () => snapshot;
export const subscribeFileOperations = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function beginFileOperation(item: Omit<FileOperation, 'status' | 'filesDone' | 'currentFile'>, cancel: () => Promise<void>) {
  cancellations.set(item.id, cancel);
  snapshot = [...snapshot, { ...item, status: 'running', filesDone: 0, currentFile: '' }]; publish();
}
export function updateFileOperation(id: string, progress: Pick<FileOperation, 'filesDone' | 'filesTotal' | 'currentFile'>) {
  snapshot = snapshot.map(item => item.id === id && item.status === 'running' ? { ...item, ...progress } : item); publish();
}
export function finishFileOperation(id: string, status: Exclude<FileOperation['status'], 'running'>, error?: string) {
  cancellations.delete(id);
  snapshot = snapshot.map(item => item.id === id ? { ...item, status, cancelling: false, error,
    filesDone: status === 'completed' ? item.filesTotal : item.filesDone } : item); publish();
}
export async function cancelFileOperation(id: string) {
  const cancel = cancellations.get(id);
  if (!cancel || snapshot.find(item => item.id === id)?.cancelling) return;
  snapshot = snapshot.map(item => item.id === id ? { ...item, cancelling: true, error:undefined } : item); publish();
  try { await cancel(); } catch (error) {
    snapshot = snapshot.map(item => item.id === id && item.status === 'running' ? { ...item, cancelling: false, error: `취소 요청 실패: ${String(error)}` } : item); publish();
  }
}
export function dismissFileOperation(id?: string) {
  snapshot = snapshot.filter(item => item.status === 'running' || (id !== undefined && item.id !== id)); publish();
}
