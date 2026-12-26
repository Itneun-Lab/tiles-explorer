import { memo, type ReactNode } from 'react';
import { driveIconKind } from './lib/driveKind';
import { fileKind } from './lib/fileKinds';

interface IconProps {
  size?: number;
  className?: string;
}

export function DesktopIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="2" width="14" height="9" rx="1.5" fill="#3a6ea5" stroke="#5588cc" strokeWidth="0.5" />
      <rect x="3" y="4" width="10" height="5" rx="0.5" fill="#1a3a5c" />
      <rect x="5" y="11" width="6" height="1.5" fill="#3a6ea5" />
      <rect x="4" y="12.5" width="8" height="1" rx="0.5" fill="#2a5080" />
    </svg>
  );
}

export function DownloadsIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
      <path d="M8 1v8M5 7l3 3 3-3" stroke="#4fc3f7" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2 11v2.5A1.5 1.5 0 0 0 3.5 15h9a1.5 1.5 0 0 0 1.5-1.5V11" stroke="#4fc3f7" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

export function DocumentsIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
      <rect x="2" y="1" width="9" height="12" rx="1" fill="#3a5080" stroke="#5588cc" strokeWidth="0.5" />
      <path d="M11 1l3 3h-2a1 1 0 0 1-1-1V1Z" fill="#5588cc" />
      <rect x="4" y="5" width="5" height="1" rx="0.5" fill="#8ab4e8" />
      <rect x="4" y="7" width="7" height="1" rx="0.5" fill="#8ab4e8" />
      <rect x="4" y="9" width="6" height="1" rx="0.5" fill="#8ab4e8" />
    </svg>
  );
}

export function PicturesIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="2" width="14" height="12" rx="1.5" fill="#1e4060" stroke="#2a6aab" strokeWidth="0.5" />
      <circle cx="5" cy="5.5" r="1.5" fill="#ffc107" />
      <path d="M1 9l3.5-3.5L7 8l2.5-3L15 9v4a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 13V9Z" fill="#2a6aab" />
    </svg>
  );
}

export function MusicIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
      <ellipse cx="5.5" cy="11" rx="2.5" ry="2" fill="#34d399" />
      <ellipse cx="12.5" cy="9" rx="2" ry="1.5" fill="#34d399" />
      <line x1="8" y1="11" x2="8" y2="3" stroke="#34d399" strokeWidth="1.2" />
      <line x1="8" y1="3" x2="14.5" y2="1" stroke="#34d399" strokeWidth="1.2" />
      <line x1="14.5" y1="1" x2="14.5" y2="7.5" stroke="#34d399" strokeWidth="1.2" />
    </svg>
  );
}

export function VideosIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="3" width="10" height="10" rx="1.5" fill="#4a1e7a" />
      <path d="M11 6l4-2v8l-4-2V6Z" fill="#6a2ea0" />
      <polygon points="4,6 8,8.5 4,11" fill="#c084fc" />
    </svg>
  );
}

export function SpecialFolderIcon({ kind, size = 16, className }: IconProps & { kind: string }) {
  switch (kind) {
    case 'desktop': return <DesktopIcon size={size} className={className} />;
    case 'downloads': return <DownloadsIcon size={size} className={className} />;
    case 'documents': return <DocumentsIcon size={size} className={className} />;
    case 'pictures': return <PicturesIcon size={size} className={className} />;
    case 'music': return <MusicIcon size={size} className={className} />;
    case 'videos': return <VideosIcon size={size} className={className} />;
    default: return <FolderIcon size={size} className={className} />;
  }
}

export function FolderIcon({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* Back wall — deep amber-brown for depth */}
      <path
        className="fe-fi-folder-back"
        d="M1 3.5A1.5 1.5 0 0 1 2.5 2H6l1.5 1.5H13.5A1.5 1.5 0 0 1 15 5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12V3.5Z"
        fill="#8a5c00"
      />
      {/* Front face — warm amber, lighter than back */}
      <path
        className="fe-fi-folder-front"
        d="M1 6h14v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12V6Z"
        fill="#bf7d00"
      />
      {/* Top rim highlight on front face */}
      <rect className="fe-fi-folder-rim" x="1.5" y="6" width="13" height="0.7" fill="#d9a030" />
    </svg>
  );
}

export function PhoneIcon({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} role="img" aria-label="휴대용 장치" xmlns="http://www.w3.org/2000/svg">
      <rect x="4" y="1" width="8" height="14" rx="1.6" fill="#4a6888" stroke="#7a9ab8" strokeWidth=".7" />
      <rect x="5.2" y="2.6" width="5.6" height="9.4" rx=".4" fill="#9cc8e4" />
      <path d="M7 13.5h2" stroke="#d6e6f2" strokeWidth=".9" strokeLinecap="round" />
    </svg>
  );
}

export function DriveIcon({ size = 16, className, driveType = 'fixed', label = '' }: IconProps & { driveType?: string; label?: string }) {
  const kind = driveIconKind({ driveType, label });
  const names = { local: '로컬 디스크', 'google-drive': 'Google Drive', network: '네트워크 드라이브', removable: '이동식 드라이브', optical: '광학 드라이브', ramdisk: 'RAM 디스크', unknown: '드라이브' };
  if (kind !== 'local' && kind !== 'unknown') return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} role="img" aria-label={names[kind]} data-drive-kind={kind} xmlns="http://www.w3.org/2000/svg">
      {kind === 'google-drive' && <>
        <path d="M6 1L1 10l2.5 4L8.5 5Z" fill="#0f9d58" />
        <path d="M6 1h5l5 9h-5Z" fill="#f4b400" />
        <path d="M1 10h15l-2.5 4h-10Z" fill="#4285f4" />
      </>}
      {kind === 'network' && <>
        <rect x="3" y="1" width="10" height="8" rx="1.5" fill="#4a6888" stroke="#7a9ab8" strokeWidth=".7" />
        <path d="M5 4h6M5 6h4M8 9v3M2 12h12M2 12v2M14 12v2" stroke="#71bdd1" strokeWidth="1.3" strokeLinecap="round" />
        <circle cx="2" cy="14" r="1.4" fill="#71bdd1" /><circle cx="14" cy="14" r="1.4" fill="#71bdd1" />
      </>}
      {kind === 'removable' && <>
        <rect x="5" y="1" width="6" height="5" rx=".5" fill="#a5b4c3" />
        <path d="M7 2v2M9 2v2" stroke="#475569" />
        <rect x="3.5" y="5" width="9" height="10" rx="2" fill="#3f8f96" stroke="#70bcc2" strokeWidth=".7" />
        <path d="M6 10h4M8 8v4" stroke="#b8e4e7" strokeLinecap="round" />
      </>}
      {kind === 'optical' && <>
        <circle cx="8" cy="8" r="6.5" fill="#8c9fb4" stroke="#b8c7d8" strokeWidth=".8" />
        <path d="M5 3.5L7 6M9 10l2 2.5" stroke="#dbe5ef" strokeWidth="2" />
        <circle cx="8" cy="8" r="2" fill="#334155" stroke="#dbe5ef" strokeWidth=".6" />
      </>}
      {kind === 'ramdisk' && <>
        <path d="M4 1v3M8 1v3M12 1v3M4 12v3M8 12v3M12 12v3M1 4h3M1 8h3M1 12h3M12 4h3M12 8h3M12 12h3" stroke="#9db3c4" />
        <rect x="3" y="3" width="10" height="10" rx="1" fill="#49677d" /><rect x="5" y="5" width="6" height="6" rx="1" fill="#294052" />
      </>}
    </svg>
  );
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      role="img"
      aria-label={names[kind]}
      data-drive-kind={kind}
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* Chassis body — medium blue-gray, visible on dark background */}
      <rect className="fe-fi-drive-chassis" x="1" y="3" width="14" height="10" rx="1.5" fill="#4a6888" />
      {/* Chassis outline for definition */}
      <rect x="1" y="3" width="14" height="10" rx="1.5" fill="none" stroke="#5a7898" strokeWidth="0.5" />
      {/* Lower port section */}
      <path className="fe-fi-drive-port" d="M1 9H15V11.5A1.5 1.5 0 0 1 13.5 13H2.5A1.5 1.5 0 0 1 1 11.5Z" fill="#354e68" />
      {/* Divider line */}
      <rect className="fe-fi-drive-div" x="1" y="9" width="14" height="0.8" fill="#5a7898" />
      {/* LED glow halo */}
      <circle cx="12.5" cy="11" r="1.5" fill="#0060cc" opacity="0.4" />
      {/* Windows blue LED */}
      <circle cx="12.5" cy="11" r="0.9" fill="#0078d4" />
      {/* Recessed label slots */}
      <rect x="2.5" y="5" width="6" height="1.2" rx="0.6" fill="#2c4262" />
      <rect x="2.5" y="6.8" width="4" height="1" rx="0.5" fill="#2c4262" />
    </svg>
  );
}

/** Solid rounded-square badge with bold uppercase label — Office-style icon.
 *  Font size & vertical baseline auto-adjust by label length so 1–3 chars
 *  all fit neatly inside the 14x14 plate. `folder` draws the plate as a folder
 *  (project files: App.csproj next to Program.cs). */
function Badge({
  size, bg, label, color = '#fff', className, kind = 'badge', folder = false,
}: { size: number; bg: string; label: string; color?: string; className?: string; kind?: string; folder?: boolean }) {
  const len = label.length;
  const fs = len <= 1 ? 9 : len === 2 ? 7 : len === 3 ? 5.5 : 4.5;
  const dy = (len <= 2 ? 11 : 10.5) + (folder ? 0.8 : 0);
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} data-file-kind={kind} xmlns="http://www.w3.org/2000/svg">
      {folder
        ? <path d="M1 3a1 1 0 0 1 1-1h4.2l1.6 1.8H14a1 1 0 0 1 1 1V14a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V3Z" fill={bg} />
        : <rect x="1" y="1" width="14" height="14" rx="2" fill={bg} />}
      {folder && <path d="M1 5.2h14" stroke={color} strokeOpacity="0.45" strokeWidth="0.8" />}
      <text x="8" y={dy} fontSize={fs} fontWeight="700" fill={color} fontFamily="sans-serif" textAnchor="middle" letterSpacing="-0.3">
        {label}
      </text>
    </svg>
  );
}

/** A coloured tile with a light picture on it, for types better shown than labelled. */
function Tile({ size, bg, kind, className, children }: { size: number; bg: string; kind: string; className?: string; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} data-file-kind={kind} xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="1" width="14" height="14" rx="2" fill={bg} />
      {children}
    </svg>
  );
}

/** File icon by name (Dockerfile, .gitignore, App.csproj) or, without one, by extension.
 *  The mapping is in lib/fileKinds.ts. */
function FileIconInner({ extension, name, size = 16, className }: IconProps & { extension?: string | null; name?: string | null }) {
  const entry = fileKind(name, extension);

  if (entry?.kind === 'badge') {
    return <Badge size={size} bg={entry.bg} label={entry.label} color={entry.color} className={className} />;
  }
  if (entry?.kind === 'project') {
    return <Badge size={size} bg={entry.bg} label={entry.label} color={entry.color} className={className} kind="project" folder />;
  }
  if (entry?.kind === 'solution') {
    // Visual Studio solution: a frame holding stacked projects.
    return (
      <Tile size={size} bg="#3b2470" kind="solution" className={className}>
        <rect x="3" y="3" width="10" height="10" rx="1.2" stroke="#c4b5fd" strokeWidth="1" />
        <rect x="4.8" y="4.8" width="6.4" height="1.7" rx="0.5" fill="#ede9fe" />
        <rect x="4.8" y="7.15" width="6.4" height="1.7" rx="0.5" fill="#c4b5fd" />
        <rect x="4.8" y="9.5" width="6.4" height="1.7" rx="0.5" fill="#a78bfa" />
      </Tile>
    );
  }
  if (entry?.kind === 'package') {
    // A box: packages that install or ship code (nupkg, jar, whl, apk…).
    return (
      <Tile size={size} bg={entry.bg} kind="package" className={className}>
        <path d="M8 3.2 12.6 5.6V10.6L8 13 3.4 10.6V5.6Z" fill="#ffffff" fillOpacity="0.92" />
        <path d="M3.4 5.6 8 8l4.6-2.4M8 8v5" stroke={entry.bg} strokeWidth="0.9" strokeLinejoin="round" />
        <path d="M5.7 4.4 10.3 6.8" stroke={entry.bg} strokeWidth="0.7" strokeOpacity="0.6" />
      </Tile>
    );
  }
  if (entry?.kind === 'cert') {
    // Certificates and keys: a key.
    return (
      <Tile size={size} bg="#6b4f12" kind="cert" className={className}>
        <circle cx="5.6" cy="8" r="2.6" stroke="#fcd34d" strokeWidth="1.5" />
        <path d="M8.2 8h5M11.2 8v2M12.8 8v1.6" stroke="#fcd34d" strokeWidth="1.5" strokeLinecap="round" />
      </Tile>
    );
  }
  if (entry?.kind === 'disk') {
    // Disk images (iso, vhdx…): a disc.
    return (
      <Tile size={size} bg="#334155" kind="disk" className={className}>
        <circle cx="8" cy="8" r="5" fill="#cbd5e1" />
        <circle cx="8" cy="8" r="3.1" fill="#94a3b8" />
        <circle cx="8" cy="8" r="1.1" fill="#334155" />
      </Tile>
    );
  }
  if (entry?.kind === 'git') {
    // Git files: a branch.
    return (
      <Tile size={size} bg="#c2410c" kind="git" className={className}>
        <path d="M5.5 4.5v7M5.5 9.2c0-2 5-1.4 5-4" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" />
        <circle cx="5.5" cy="4.2" r="1.4" fill="#fff" />
        <circle cx="5.5" cy="11.8" r="1.4" fill="#fff" />
        <circle cx="10.5" cy="4.6" r="1.4" fill="#fff" />
      </Tile>
    );
  }
  if (entry?.kind === 'container') {
    // Container files (Dockerfile, compose): stacked crates.
    return (
      <Tile size={size} bg="#1d4ed8" kind="container" className={className}>
        <rect x="3" y="8.4" width="3" height="2.6" rx="0.4" fill="#e0ecff" />
        <rect x="6.5" y="8.4" width="3" height="2.6" rx="0.4" fill="#e0ecff" />
        <rect x="10" y="8.4" width="3" height="2.6" rx="0.4" fill="#e0ecff" />
        <rect x="4.75" y="5.3" width="3" height="2.6" rx="0.4" fill="#bfd6ff" />
        <rect x="8.25" y="5.3" width="3" height="2.6" rx="0.4" fill="#bfd6ff" />
        <path d="M2.5 12.2h11" stroke="#e0ecff" strokeWidth="0.9" strokeLinecap="round" />
      </Tile>
    );
  }
  if (entry?.kind === 'lock') {
    // Lock files (package-lock.json, Cargo.lock): a padlock, kept quiet.
    return (
      <Tile size={size} bg="#3f4a5a" kind="lock" className={className}>
        <path d="M5.6 7.2V5.8a2.4 2.4 0 0 1 4.8 0v1.4" stroke="#cbd5e1" strokeWidth="1.3" />
        <rect x="4.2" y="7.2" width="7.6" height="5.6" rx="1" fill="#cbd5e1" />
        <rect x="7.4" y="9" width="1.2" height="2" rx="0.6" fill="#3f4a5a" />
      </Tile>
    );
  }
  if (entry?.kind === 'config') {
    // Settings files (.config, .editorconfig, appsettings.json): sliders.
    return (
      <Tile size={size} bg="#475569" kind="config" className={className}>
        <path d="M3.5 5h9M3.5 8h9M3.5 11h9" stroke="#cbd5e1" strokeWidth="1.1" strokeLinecap="round" />
        <circle cx="6" cy="5" r="1.4" fill="#f1f5f9" />
        <circle cx="10.2" cy="8" r="1.4" fill="#f1f5f9" />
        <circle cx="7.2" cy="11" r="1.4" fill="#f1f5f9" />
      </Tile>
    );
  }

  if (entry?.kind === 'image') {
    return (
      <svg data-file-kind="image" width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
        <rect x="1" y="1" width="14" height="14" rx="2" fill="#1e4a7a" />
        <circle cx="5" cy="5.5" r="1.5" fill="#ffc107" />
        <path d="M1 10l3.5-3.5L7 9l2.5-3L15 10v4a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 14v-4Z" fill="#2a6aab" />
      </svg>
    );
  }

  if (entry?.kind === 'video') {
    return (
      <svg data-file-kind="video" width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
        <rect x="1" y="1" width="14" height="14" rx="2" fill="#4a1e7a" />
        <polygon points="5.5,4.5 12,8 5.5,11.5" fill="#c084fc" />
      </svg>
    );
  }

  if (entry?.kind === 'audio') {
    return (
      <svg data-file-kind="audio" width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
        <rect x="1" y="1" width="14" height="14" rx="2" fill="#1e4a3a" />
        <ellipse cx="6" cy="10" rx="2.2" ry="1.8" fill="#34d399" />
        <line x1="8.2" y1="10" x2="8.2" y2="4" stroke="#34d399" strokeWidth="1.2" />
        <line x1="8.2" y1="4" x2="12" y2="5.5" stroke="#34d399" strokeWidth="1.2" />
      </svg>
    );
  }

  if (entry?.kind === 'archive') {
    return (
      <svg data-file-kind="archive" width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
        <rect x="1" y="1" width="14" height="14" rx="2" fill="#7a4a1e" />
        <rect x="6.5" y="1" width="3" height="14" fill="#5d3712" />
        <rect x="7.3" y="3" width="1.4" height="1.4" fill="#fbbf24" />
        <rect x="7.3" y="6" width="1.4" height="1.4" fill="#fbbf24" />
        <rect x="7.3" y="9" width="1.4" height="1.4" fill="#fbbf24" />
        <rect x="7.3" y="12" width="1.4" height="1.4" fill="#fbbf24" />
      </svg>
    );
  }

  if (entry?.kind === 'exe') {
    // 실행파일/설치파일 — 일반 문서·DLL(블루그레이)과 확실히 구분되도록
    // 밝은 청록(teal) 앱 윈도우 + 실행 삼각형.
    return (
      <svg data-file-kind="exe" width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
        <rect x="1" y="1" width="14" height="14" rx="2" fill="#127a6e" />
        <rect x="3" y="3.5" width="10" height="9" rx="1" fill="#eaf6f3" />
        <rect x="3" y="3.5" width="10" height="2.6" rx="1" fill="#0e5e54" />
        <circle cx="4.4" cy="4.8" r="0.55" fill="#7fe3d8" />
        <circle cx="6" cy="4.8" r="0.55" fill="#7fe3d8" />
        <polygon points="6.4,7.4 10.2,9.3 6.4,11.2" fill="#127a6e" />
      </svg>
    );
  }

  if (entry?.kind === 'syslib') {
    // 시스템 라이브러리(dll/sys/ocx/drv/cpl) — 직접 실행하는 앱(청록 ▶)과 달리
    // 사용자가 손대지 않는 구성요소이므로, 일부러 채도·대비를 낮춘 무채색
    // 톱니바퀴로 배경처럼 가라앉게 한다.
    return (
      <svg data-file-kind="syslib" width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
        <rect x="1" y="1" width="14" height="14" rx="2" fill="#363b42" />
        <g fill="#7e8691">
          <rect x="6.95" y="2.3" width="2.1" height="11.4" rx="0.7" />
          <rect x="6.95" y="2.3" width="2.1" height="11.4" rx="0.7" transform="rotate(45 8 8)" />
          <rect x="6.95" y="2.3" width="2.1" height="11.4" rx="0.7" transform="rotate(90 8 8)" />
          <rect x="6.95" y="2.3" width="2.1" height="11.4" rx="0.7" transform="rotate(135 8 8)" />
          <circle cx="8" cy="8" r="4.3" />
        </g>
        <circle cx="8" cy="8" r="1.7" fill="#363b42" />
      </svg>
    );
  }

  // Default: paper-fold document for any unrecognized extension.
  return (
    <svg data-file-kind="document" width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} xmlns="http://www.w3.org/2000/svg">
      <path className="fe-fi-file-body" d="M3 1.5A1.5 1.5 0 0 1 4.5 0H10l4 4v10.5A1.5 1.5 0 0 1 12.5 16h-8A1.5 1.5 0 0 1 3 14.5V1.5Z" fill="#364a68" />
      <path className="fe-fi-file-fold" d="M10 0l4 4h-2.5A1.5 1.5 0 0 1 10 2.5V0Z" fill="#4d6890" />
      <rect className="fe-fi-file-lines" x="5" y="7" width="6" height="1" rx="0.5" fill="#6888b0" />
      <rect className="fe-fi-file-lines" x="5" y="9.5" width="6" height="1" rx="0.5" fill="#6888b0" />
      <rect className="fe-fi-file-lines" x="5" y="12" width="4" height="1" rx="0.5" fill="#6888b0" />
    </svg>
  );
}

export const FileIcon = memo(FileIconInner);
