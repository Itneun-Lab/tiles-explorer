import { useId, useRef } from "react";
import { usePopup } from "./usePopup";

/** One row in the credits table. `name` is the bundle/identifier, `kind`
 *  groups by tech category (npm / Rust crate / external binary), `purpose`
 *  is a short Korean phrase explaining where in the app it shows up,
 *  `license` is the SPDX-ish short form, `url` links to the project home. */
export interface LibCredit {
  name: string;
  kind: "npm" | "rust" | "binary" | "wasm";
  purpose: string;
  license: string;
  url: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  credits: LibCredit[];
  appVersion?: string;
}

export default function InfoDialog({ open, onClose, credits, appVersion }: Props) {
  const modal = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Esc closes only this dialog (the shared stack stops it reaching the panes underneath);
  // Tab stays inside, focus starts on the close button and returns to the info button.
  const popup = usePopup({ open, onClose, ref: modal, modal: true, focus: ".info-close" });

  if (!open) return null;

  const groups: Record<LibCredit["kind"], LibCredit[]> = {
    npm: [],
    rust: [],
    binary: [],
    wasm: [],
  };
  for (const c of credits) groups[c.kind].push(c);

  const groupLabel: Record<LibCredit["kind"], string> = {
    npm: "Frontend (npm)",
    rust: "Backend (Rust crate)",
    binary: "External binary (사이드카)",
    wasm: "WASM",
  };

  return (
    <div className="info-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="info-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={modal} onKeyDown={popup.onKeyDown}>
        <div className="info-header">
          <div className="info-title" id={titleId}>
            ◧ tiles-explorer
            {appVersion && <span className="info-version">v{appVersion}</span>}
          </div>
          <button className="info-close" onClick={onClose} title="닫기">✕</button>
        </div>
        <div className="info-body">
          <div className="info-intro">
            Copyright 2026 Itneun Lab · Apache License 2.0. 주요 오픈 소스 구성요소입니다.
            전체 목록과 라이선스 원문은 설치 폴더의 THIRD-PARTY-LICENSES.txt에 있습니다.
          </div>
          {(Object.keys(groups) as LibCredit["kind"][]).map((k) =>
            groups[k].length === 0 ? null : (
              <section key={k} className="info-section">
                <h3 className="info-section-title">{groupLabel[k]}</h3>
                <table className="info-table">
                  <tbody>
                    {groups[k].map((c) => (
                      <tr key={c.name}>
                        <td className="info-cell-name">
                          <a href={c.url} target="_blank" rel="noreferrer">{c.name}</a>
                        </td>
                        <td className="info-cell-purpose">{c.purpose}</td>
                        <td className="info-cell-license">{c.license}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
