/** Top-layer menus inherit their viewer theme/zoom and escape split-pane clipping. */
export function openViewerPopover(panel: HTMLElement, anchor: HTMLElement, above = false): void {
  panel.showPopover();
  const rect = anchor.getBoundingClientRect();
  const zoom = anchor.offsetWidth ? rect.width / anchor.offsetWidth : 1;
  panel.style.minWidth = '0';
  panel.style.maxWidth = `${Math.max(80, window.innerWidth - 16) / zoom}px`;
  panel.style.maxHeight = `${Math.max(80, window.innerHeight - 16) / zoom}px`;
  const bounds = panel.getBoundingClientRect();
  const desiredTop = above ? rect.top - bounds.height - 4 : rect.bottom + 4;
  panel.style.left = `${Math.max(8, Math.min(rect.right - bounds.width, window.innerWidth - bounds.width - 8)) / zoom}px`;
  panel.style.top = `${Math.max(8, Math.min(desiredTop, window.innerHeight - bounds.height - 8)) / zoom}px`;
}
