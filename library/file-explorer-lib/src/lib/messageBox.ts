import { invoke } from '@tauri-apps/api/core';

/** Shows `message` and resolves once the user has closed it. Never rejects.
 *
 *  In the Tauri app `window.alert` is tauri-plugin-dialog's replacement: it starts the message box
 *  and returns at once, dropping the command's promise. Code that has to wait for the box — e.g. to
 *  keep a guard up while the box holds the focus — awaits the same command itself (it answers when
 *  the box closes). Any other `alert` (the browser's own, which blocks; a test's spy) is called as is. */
export async function showMessage(message: string): Promise<void> {
  if (String(window.alert).includes('plugin:dialog|message')) {
    try {
      await invoke('plugin:dialog|message', { message });
      return;
    } catch { /* e.g. no dialog permission: the alert below fails the same way, without throwing */ }
  }
  window.alert(message);
}
