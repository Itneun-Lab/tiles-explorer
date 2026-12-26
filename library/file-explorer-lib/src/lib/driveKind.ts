import type { DriveInfo } from '../types';

export type DriveIconKind = 'local' | 'google-drive' | 'network' | 'removable' | 'optical' | 'ramdisk' | 'unknown';

const DEFAULT_DRIVE_NAME: Record<string, string> = {
  fixed: '로컬 디스크', removable: '이동식 디스크', network: '네트워크 드라이브',
  cdrom: 'CD 드라이브', ramdisk: 'RAM 디스크',
};

/** "Windows (C:)" 형식 표시 이름. Rust `get_drives` 의 label 은 이미 문자를 붙여
 *  ("Windows (C:)") 주거나 레이블이 없으면 문자만("C:") 준다 — 여기서 한 번만
 *  붙이고, 레이블 없는 드라이브는 탐색기처럼 종류 이름("로컬 디스크 (C:)")을 쓴다. */
export function driveDisplayName(drive: Pick<DriveInfo, 'path' | 'label' | 'driveType'>): string {
  const letter = drive.path.replace(/[\\/]+$/, '').toUpperCase();
  const volume = (drive.label ?? '').replace(/\s*\([a-z]:\)\s*$/i, '').trim();
  const name = volume && volume.toUpperCase() !== letter ? volume : DEFAULT_DRIVE_NAME[drive.driveType] ?? '로컬 디스크';
  return `${name} (${letter})`;
}

/** Drive letters are user-configurable; use volume identity and Windows type. */
export function driveIconKind(drive: Pick<DriveInfo, 'label' | 'driveType'>): DriveIconKind {
  const volume = drive.label.replace(/\s*\([a-z]:\)\s*$/i, '').trim();
  if (/^(google\s*drive|구글\s*드라이브)$/i.test(volume)) return 'google-drive';
  switch (drive.driveType) {
    case 'fixed': return 'local';
    case 'network': return 'network';
    case 'removable': return 'removable';
    case 'cdrom': return 'optical';
    case 'ramdisk': return 'ramdisk';
    default: return 'unknown';
  }
}
