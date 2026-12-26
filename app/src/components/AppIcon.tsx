import type { CSSProperties } from "react";

export default function AppIcon({ name, style }: { name: "folder" | "terminal" | "viewer" | "help"; style?: CSSProperties }) {
  const paths = {
    folder: <path d="M3 7V5h6l2 2h10v12H3Z" />,
    terminal: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3m6 0h4" /></>,
    viewer: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
    help: <><path d="M12 5v15M3 4h5l4 2 4-2h5v15h-5l-4 2-4-2H3Z" /></>,
  };
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={style}>{paths[name]}</svg>;
}
