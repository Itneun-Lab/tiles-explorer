import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { needsDocumentProcess } from "../state/documentPolicy";
import type { Theme } from "../state/theme";

/** Does not mount a parser until metadata confirms that inline preview is appropriate. */
export default function DocumentGate({ path, kind, theme, children }: {
  path: string; kind: "xlsx" | "sqlite"; theme: Theme; children: ReactNode;
}) {
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    let cancelled = false;
    invoke<number>("document_file_size", { path }).then(bytes => {
      if (!cancelled) {
        setSize(bytes);
        if (needsDocumentProcess(kind, bytes)) void open();
      }
    }).catch(reason => { if (!cancelled) setError(String(reason)); });
    return () => { cancelled = true; };
  }, [path]);
  const open = async () => {
    if (opening) return;
    setOpening(true); setError(null);
    try { await invoke("open_document_process", { path, theme }); setOpened(true); }
    catch (reason) { setError(String(reason)); }
    finally { setOpening(false); }
  };
  if (size === null) return <div className="document-gate">
    {error ? <><p className="view-text-error">{error}</p><button onClick={open} disabled={opening}>별도 뷰어로 열기</button></> : "파일 크기 확인 중…"}
  </div>;
  if (needsDocumentProcess(kind, size)) return <div className="document-gate">
    <p>대용량 파일 · {(size / 1024 / 1024).toFixed(1)} MB</p>
    <p>{opened ? "별도 뷰어를 실행했습니다." : "별도 뷰어에서 열어 탐색기의 응답성을 유지합니다."}</p>
    {error && <p className="view-text-error">{error}</p>}
    <button onClick={open} disabled={opening}>{opening ? "여는 중…" : opened ? "다시 열기" : "별도 뷰어로 열기"}</button>
  </div>;
  return <div className="document-inline">
    <button className="document-detach fe-tb-btn" onClick={open} disabled={opening}>별도 뷰어로 열기</button>
    {error && <div className="view-text-error">{error}</div>}
    {children}
  </div>;
}
