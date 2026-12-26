let revision = 0;
const listeners = new Set<(value: number) => void>();
export const thumbnailRevision = () => revision;
export function refreshThumbnails() {
  ++revision;
  for (const listener of listeners) listener(revision);
}
export function subscribeThumbnails(listener: (value: number) => void) {
  listeners.add(listener);
  listener(revision);
  return () => { listeners.delete(listener); };
}
