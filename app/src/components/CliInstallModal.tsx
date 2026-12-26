import { useEffect, useRef, useState } from "react";
import { CLI_INSTALL, CLI_META, NODE_INSTALL, type CliKind } from "cmd-lib/cli";
import { getCliAvailability, isNpmInstalled } from "../state/cliAvail";
import { usePopup } from "./usePopup";

interface Props {
  cli: CliKind;
  onClose: () => void;
  /** [설치 확인] 재조회에서 설치가 확인되면 호출 — 호출자는 원래 하려던
   *  동작(해당 CLI 패널 열기)을 이어간다. */
  onInstalled: () => void;
}

/** 미설치 AI CLI 안내 모달 — 설치 명령 복사 + 문서 URL + 재확인(ai-explorer
 *  ToolInstallModal 이식). URL 은 브라우저로 열지 않고 복사만 제공(WebView2
 *  window.open 의존 제거). npm 으로 설치하는 CLI 인데 npm 이 없으면 Node.js 설치를
 *  1단계로 먼저 보인다(ai-explorer abb9c10). */
export default function CliInstallModal({ cli, onClose, onInstalled }: Props) {
  const info = CLI_INSTALL[cli];
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // null = 아직 모름(그동안은 Node.js 단계 없이 예전처럼 보인다).
  const [npmReady, setNpmReady] = useState<boolean | null>(null);
  const modal = useRef<HTMLDivElement>(null);
  const popup = usePopup({ onClose, ref: modal, modal: true, focus: ".cli-install-primary" });
  const usesNpm = !!info?.commands.some((c) => c.kind === "npm");
  const needsNode = usesNpm && npmReady === false;

  useEffect(() => {
    let live = true;
    if (usesNpm) void isNpmInstalled().then((ready) => { if (live) setNpmReady(ready); });
    return () => { live = false; };
  }, [usesNpm]);

  const copy = (line: string) => {
    navigator.clipboard.writeText(line).catch(() => {});
    setCopied(line);
    setTimeout(() => setCopied(null), 1200);
  };

  const recheck = async () => {
    setChecking(true);
    setNotice(null);
    const hadNode = !needsNode;
    const a = await getCliAvailability(true);
    if (a[cli]) { setChecking(false); onInstalled(); return; }
    if (usesNpm) {
      const ready = await isNpmInstalled();
      if (ready !== null) setNpmReady(ready);
      setChecking(false);
      // Node.js 가 방금 설치됐으면 닫지 않고 2단계(CLI 설치)로 안내한다.
      if (!hadNode && ready) { setNotice({ text: "Node.js(npm) 설치가 확인됐습니다. 이제 아래 명령으로 CLI를 설치하세요.", ok: true }); return; }
      if (ready === false) { setNotice({ text: "아직 npm을 찾을 수 없습니다. Node.js 설치가 끝났는지 확인해 주세요.", ok: false }); return; }
    }
    setChecking(false);
    setNotice({ text: "아직 찾을 수 없습니다. 설치가 끝났는지 확인한 뒤 다시 눌러 주세요.", ok: false });
  };

  const row = (line: string, extra = "", disabled = false) => (
    <div key={line} className={`cli-install-cmd${extra}${disabled ? " cli-install-blocked" : ""}`}>
      <code>{line}</code>
      <button onClick={() => copy(line)} disabled={disabled}>{copied === line ? "복사됨" : "복사"}</button>
    </div>
  );

  return (
    <div
      className="cli-install-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="cli-install-modal" role="dialog" aria-modal="true" aria-label="설치 안내" ref={modal} onKeyDown={popup.onKeyDown}>
        <div className="cli-install-title">
          {info?.label ?? CLI_META[cli].label}
          <span>가 설치되어 있지 않습니다</span>
        </div>
        <p className="cli-install-desc">
          PATH에서 <code>{CLI_META[cli].binary}</code> 실행 파일을 찾지 못했습니다.
          아래 명령으로 설치한 뒤 [설치 확인]을 눌러주세요. 앱을 다시 켤 필요는 없습니다.
        </p>
        {needsNode && (
          <>
            <div className="cli-install-step"><span>1</span> Node.js 설치</div>
            <p className="cli-install-desc">
              npm 명령을 쓰려면 Node.js가 필요합니다. PowerShell에서 아래 명령을 실행하거나 다운로드 페이지에서 설치하세요.
            </p>
            {row(NODE_INSTALL.winget)}
            {row(NODE_INSTALL.url, " cli-install-url")}
            <div className="cli-install-step"><span>2</span> {info?.label ?? CLI_META[cli].label} 설치</div>
          </>
        )}
        {info?.commands.map((c) => row(c.line, "", needsNode && c.kind === "npm"))}
        {info?.url && row(info.url, " cli-install-url")}
        {notice && <p className={notice.ok ? "cli-install-ok" : "cli-install-warn"}>{notice.text}</p>}
        <div className="cli-install-actions">
          <button className="cli-install-primary" onClick={recheck} disabled={checking}>
            {checking ? "확인 중…" : "설치 확인"}
          </button>
          <button onClick={onClose}>닫기</button>
        </div>
      </div>
    </div>
  );
}
