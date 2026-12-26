import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { publishRename } from 'file-explorer-lib';

/** Native notifications carry actual conflict-resolved, committed destinations. */
export default function useFilePathChanges() {
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ oldPath: string; newPath: string }>('explorer:path-moved', event => {
      if (!disposed) publishRename(event.payload);
    }).then(stop => { if (disposed) stop(); else unlisten = stop; })
      .catch(error => { if (!disposed) console.error('File move notifications unavailable:', error); });
    return () => { disposed = true; unlisten?.(); };
  }, []);
}
