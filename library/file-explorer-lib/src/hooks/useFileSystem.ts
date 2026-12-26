import { invoke } from '@tauri-apps/api/core';
import { observeDirectoryRead, publishRename } from '../lib/directoryChanges';
import { pinFolder, removeFavoriteFolder, unhideFavoriteFolder, unpinFolder } from '../lib/explorerPreferences';
import type { FileEntry, DriveInfo, SpecialFolder, PortableDevice } from '../types';
import { driveDisplayName } from '../lib/driveKind';

export async function listDirectory(path: string): Promise<FileEntry[]> {
  return (await observeDirectoryRead(path, requested => invoke<FileEntry[]>('list_directory', { path: requested }))).entries;
}

/** 하위 폴더만 — 폴더 트리용. 파일이 많은 폴더(특히 NAS)에서 전체 목록을
 *  직렬화해 IPC 로 넘기던 낭비를 없앤다. */
export async function listSubdirectories(path: string): Promise<FileEntry[]> {
  return invoke<FileEntry[]>('list_subdirectories', { path });
}

/** The "내 PC" view (empty path) lists the drives only, in drive-letter order — like "장치 및 드라이브" in
 *  Windows. Desktop, Documents, … are reached from the favorites, not from here. */
export function thisPcEntries(drives: DriveInfo[]): FileEntry[] {
  return [...drives].sort((a, b) => a.path.localeCompare(b.path, 'en', { sensitivity: 'base' })).map(d => ({
    name: driveDisplayName(d),
    path: d.path,
    drive: d,
    isDir: true,
    size: 0,
    modified: null,
    extension: null,
    isHidden: false,
  }));
}

/** What a breadcrumb segment contains — the address-bar dropdown previews it. The root segment is the same
 *  "내 PC" view FileList shows; any other path is a plain directory listing. */
export async function listSegmentEntries(path: string): Promise<FileEntry[]> {
  return path ? listDirectory(path) : thisPcEntries(await getDrives());
}

export async function getDrives(): Promise<DriveInfo[]> {
  return invoke<DriveInfo[]>('get_drives');
}

/** Capacity / filesystem snapshot for a single drive root. Fed to the
 *  Properties dialog when the user opens 속성 on a drive entry. Returns
 *  zeros (and empty strings) if the drive isn't ready. */
export interface DriveCapacity {
  path: string;
  label: string;
  fileSystem: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
}

export async function getDriveCapacity(path: string): Promise<DriveCapacity> {
  return invoke<DriveCapacity>('get_drive_capacity', { path });
}

export async function getParentPath(path: string): Promise<string | null> {
  return invoke<string | null>('get_parent_path', { path });
}

/** Cheap signature of a directory's current state (`mtime-count`). The
 *  frontend polls this to detect external file changes without re-listing. */
export async function dirSignature(path: string): Promise<string> {
  return invoke<string>('dir_signature', { path });
}

/** Conflict-resolution mode passed to copy/move when destination has same-named
 *  items. "rename" → auto-suffix; "replace" → overwrite; "skip" → leave alone. */
export type PasteMode = 'rename' | 'replace' | 'skip';

export async function copyItems(
  sources: string[],
  destination: string,
  mode: PasteMode = 'rename',
  progressId?: string,
): Promise<string[]> {
  // Final destination paths (after any " (2)" rename), in source order; skipped items are left out.
  return invoke<string[]>('copy_items', { sources, destination, mode, progressId });
}

export async function moveItems(
  sources: string[],
  destination: string,
  mode: PasteMode = 'rename',
  progressId?: string,
): Promise<string[]> {
  // Final destination paths (after any " (2)" rename), in source order; skipped items are left out.
  return invoke<string[]>('move_items', { sources, destination, mode, progressId });
}

/** Pre-scan for would-be conflicts so the UI can prompt before pasting.
 *  Same-folder duplicate-creation is NOT reported as a conflict. */
export async function findPasteConflicts(
  sources: string[],
  destination: string,
): Promise<string[]> {
  return invoke<string[]>('find_paste_conflicts', { sources, destination });
}

/** Aborts an in-flight paste at the next file boundary. */
export async function cancelPaste(progressId: string): Promise<void> {
  return invoke<void>('cancel_paste', { progressId });
}

/** Totals for everything inside a folder (Properties dialog). Links inside it are counted, not
 *  followed; `unreadable` items (access denied, removed meanwhile) are left out of the totals. */
export interface FolderSize {
  bytes: number;
  files: number;
  folders: number;
  unreadable: number;
}

/** Measures a folder. The totals so far arrive about every 100 ms as the event
 *  `folder-size:progress:{requestId}`; `cancelFolderSize(requestId)` stops it (rejects "Cancelled"). */
export async function measureFolder(path: string, requestId: string): Promise<FolderSize> {
  return invoke<FolderSize>('measure_folder', { path, requestId });
}

export async function cancelFolderSize(requestId: string): Promise<void> {
  return invoke<void>('cancel_folder_size', { requestId });
}

export async function deleteItems(paths: string[]): Promise<void> {
  return invoke<void>('delete_items', { paths });
}

export async function renameItem(path: string, newName: string): Promise<string> {
  const newPath = await invoke<string>('rename_item', { path, newName });
  publishRename({ oldPath: path, newPath });
  return newPath;
}

export async function createFolder(parent: string, name: string): Promise<string> {
  return invoke<string>('create_folder', { parent, name });
}

export async function openItem(path: string): Promise<void> {
  return invoke<void>('open_item', { path });
}

export async function getSpecialFolders(): Promise<SpecialFolder[]> {
  return invoke<SpecialFolder[]>('get_special_folders');
}

/** Phones/cameras connected over MTP (no drive letter). Empty when unavailable. */
export async function getPortableDevices(): Promise<PortableDevice[]> {
  try {
    const devices = await invoke<PortableDevice[]>('get_portable_devices');
    return Array.isArray(devices) ? devices : [];
  } catch { return []; }
}

/** The app reads files by path, which MTP devices don't have — Windows Explorer opens them. */
export async function openPortableDevice(id: string): Promise<void> {
  return invoke<void>('open_portable_device', { id });
}

/** Changes when a drive letter or portable device appears/disappears. */
export async function deviceSignature(): Promise<string> {
  try { return String(await invoke<string>('device_signature')); } catch { return ''; }
}

/** Windows Quick Access pins are the favorites source; set once a read succeeds. */
let quickAccessAvailable = false;
export const QUICK_ACCESS_CHANGED = 'tiles-quick-access-changed';

/** Folders pinned to Windows Quick Access, or null when it can't be read (callers fall back). */
export async function getQuickAccessFolders(): Promise<SpecialFolder[] | null> {
  try {
    const folders = await invoke<SpecialFolder[] | null>('get_quick_access_folders');
    quickAccessAvailable = Array.isArray(folders);
    return quickAccessAvailable ? folders : null;
  } catch {
    quickAccessAvailable = false;
    return null;
  }
}

export async function openTerminal(path: string): Promise<void> {
  return invoke<void>('open_terminal', { path });
}

export async function compressToZip(sources: string[], outputPath: string): Promise<void> {
  return invoke<void>('compress_to_zip', { sources, outputPath });
}

export async function extractZip(zipPath: string, destination: string): Promise<void> {
  return invoke<void>('extract_zip', { zipPath, destination });
}

export async function createFile(parent: string, name: string): Promise<string> {
  return invoke<string>('create_file', { parent, name });
}

// The Windows Shell context menu lives in a nested message loop on the main
// thread. If a second invocation lands while the first is still running, the
// WndProc subclassing inside the Rust impl nests and overwrites the shared
// thread-local SHELL_OLD_PROC, which leaks the subclass once the menus
// unwind. Net effect: phantom popups, mismatched menus, ghost shell menus on
// later clicks. Until the Rust side is restructured to keep the previous
// WndProc on a per-call basis, gate the JS-side invocations behind a single
// module-level promise.
let shellMenuChain: Promise<unknown> = Promise.resolve();
let shellMenuOpen = false;

function runShellMenuSerial<T>(idleValue: T, op: () => Promise<T>): Promise<T> {
  if (shellMenuOpen) {
    // Drop the second click silently. Returning `idleValue` ( = "no action
    // taken") avoids tripping callers' .catch fallbacks that would otherwise
    // pop up an alternative menu at an unrelated location.
    return Promise.resolve(idleValue);
  }
  shellMenuOpen = true;
  const next = shellMenuChain.catch(() => undefined).then(op);
  shellMenuChain = next.then(() => undefined, () => undefined).finally(() => { shellMenuOpen = false; });
  return next;
}

export async function showShellContextMenu(paths: string[]): Promise<boolean> {
  return runShellMenuSerial(false, async () => {
    const result = await invoke<boolean | {acted:boolean;favoriteAction:boolean|null;favoritePaths:string[];invokeError?:string|null}>('show_shell_context_menu', { paths });
    if (typeof result === 'boolean') return result;
    // The menu was shown and the picked command failed: tell the user, and never fall
    // back to the app's own menu (that is only for a menu that could not open).
    if (result.invokeError) reportShellCommandError(result.invokeError);
    if (typeof result.favoriteAction === 'boolean') {
      for (const path of result.favoritePaths) {
        if (quickAccessAvailable) {
          // Windows itself changed Quick Access; re-read it instead of keeping an app copy.
          // Unpinning drops any app-side pin too, and pinning undoes an app-side hide.
          if (result.favoriteAction) unhideFavoriteFolder(path); else unpinFolder(path);
        } else if (result.favoriteAction) pinFolder(path); else removeFavoriteFolder(path);
      }
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(QUICK_ACCESS_CHANGED));
    }
    return result.acted;
  });
}

/** Outcome of a shell background-menu invocation:
 *   ''            — user dismissed without choosing anything
 *   'acted'       — a shell verb was invoked normally (paste, third-party
 *                   extensions like 반디집 / 7-Zip / Git Bash)
 *   'new-folder'  — user picked "새로 만들기 → 폴더"; the lib bypassed shell's
 *                   InvokeCommand because that verb requires an IShellView
 *                   host. Caller should run its own folder-creation flow. */
export type ShellBgResult = '' | 'acted' | 'new-folder';

export async function showShellBackgroundMenu(folderPath: string): Promise<ShellBgResult> {
  return runShellMenuSerial<ShellBgResult>('', async () => {
    const result = await invoke<string>('show_shell_background_menu', { folderPath });
    if (result.startsWith('error:')) { reportShellCommandError(result.slice(6)); return 'acted'; }
    return result as ShellBgResult;
  });
}

function reportShellCommandError(message: string) {
  if (typeof window !== 'undefined' && typeof window.alert === 'function') window.alert(message);
}

export type ShellKind = 'cmd' | 'cmd-admin' | 'powershell' | 'powershell-admin';
export async function runShell(kind: ShellKind, path: string): Promise<void> {
  return invoke<void>('run_shell', { kind, path });
}

/** 휴지통 이동 결과. status: 전부('ok') / 일부만('partial') / 취소('cancelled') / 실패('failed').
 *  canPermanent: 실패 시 영구 삭제 폴백이 안전·합리적인지(잠긴 파일 등 일시적 실패는 false). */
export interface RecycleOutcome {
  status: 'ok' | 'partial' | 'cancelled' | 'refused' | 'failed';
  message: string | null;
  canPermanent: boolean;
}
export async function recycleItems(paths: string[]): Promise<RecycleOutcome> {
  return invoke<RecycleOutcome>('recycle_items', { paths });
}

export async function prewarmShell(): Promise<void> {
  return invoke<void>('prewarm_shell');
}

/** Places the given absolute paths on the OS clipboard as CF_HDROP so
 *  Windows Explorer and remote/RDP sessions can paste them. When `cut` is
 *  true the "Preferred DropEffect" secondary format is set to move (2),
 *  otherwise copy (1). Fire-and-forget — callers may `.catch(()=>{})`. */
export async function setClipboardFiles(paths: string[], cut: boolean): Promise<void> {
  return invoke<void>('set_clipboard_files', { paths, cut });
}

/** 대상 폴더에 OS 클립보드 내용을 셸 "붙여넣기"로 붙여넣는다. CF_HDROP(로컬 경로) 외에
 *  FileDescriptor/FileContents(원격 RDP·메일 첨부·압축 내부 등 가상 파일)까지 Explorer 가
 *  처리한다. CF_HDROP 가 비어 일반 경로(copy_items)로 붙여넣을 수 없을 때의 폴백. */
/** Drops `sources` on `destination` as with the right mouse button: Windows shows its drop menu
 *  (copy, move, shortcut, archivers) at the pointer and runs the chosen item. */
export async function shellRightDrop(sources: string[], destination: string): Promise<number> {
  return invoke<number>('shell_right_drop', { sources, destination });
}

export async function shellPasteTo(destination: string): Promise<void> {
  return invoke<void>('shell_paste_to', { destination });
}

export interface ClipboardFiles {
  paths: string[];
  /** true = 마지막으로 클립보드를 쓴 쪽(Explorer 또는 이 앱)이 잘라내기
   *  (DROPEFFECT_MOVE)였다는 뜻. "Preferred DropEffect" 포맷이 없으면 false
   *  (복사로 간주). */
  cut: boolean;
  /** true = 이 앱이 마지막으로 클립보드에 쓴(또는 쓰려던) 뒤 다른 프로그램이 클립보드를
   *  바꿨다. 경로가 비어 있어도 그렇다(원격 데스크톱 파일 복사는 CF_HDROP 없이 올라온다). */
  replaced: boolean;
}

/** Returns the file paths currently on the OS clipboard (CF_HDROP) plus its
 *  cut/copy intent, or an empty result when the clipboard holds no file data. */
export async function getClipboardFiles(): Promise<ClipboardFiles> {
  return invoke<ClipboardFiles>('get_clipboard_files');
}

/** Connect to a UNC network share, optionally with credentials.
 *  Rejects with a user-friendly Korean message on failure. */
export async function connectNetworkShare(
  server: string,
  username: string | null,
  password: string | null,
): Promise<void> {
  return invoke<void>('connect_network_share', { server, username, password });
}

/** 네트워크 경로 연결 미리 데우기(fire-and-forget). NAS 첫 진입 비용은 대부분
 *  SMB 세션 설정이라, 쓸 만한 시점에 미리 접속해 두면 체감이 크게 줄어든다. */
export async function prewarmNetworkPath(path: string): Promise<void> {
  return invoke<void>('prewarm_network_path', { path }).catch(() => { /* 꺼진 NAS 등 — 무시 */ });
}
