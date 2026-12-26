export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: number | null;
  extension: string | null;
  isHidden: boolean;
  /** Present only on synthetic This PC drive entries. */
  drive?: DriveInfo;
}

export interface DriveInfo {
  path: string;
  label: string;
  driveType: string;
}

/** Phone/camera connected over MTP — no path; opened in Windows Explorer. */
export interface PortableDevice {
  name: string;
  id: string;
}

export interface SpecialFolder {
  name: string;
  path: string;
  kind: string;
}

export type SortField = 'name' | 'size' | 'modified' | 'type';
export type SortDir = 'asc' | 'desc';
