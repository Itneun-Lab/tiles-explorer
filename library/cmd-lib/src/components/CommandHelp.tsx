import { useMemo, useState } from "react";
import { HELP_CATEGORIES, type HelpCategory, type HelpCommand } from "../help/data";

// 일관된 stroke 기반 인라인 아이콘(이모지 대신) — currentColor 상속.
const IconCopy = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
    <path d="M3.2 10.4V3.6a1.4 1.4 0 0 1 1.4-1.4h6.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);
const IconRun = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M5 3.4l7.2 4.6L5 12.6z" fill="currentColor" />
  </svg>
);
const IconSearch = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="10.5" cy="10.5" r="6.3" stroke="currentColor" strokeWidth="1.6" />
    <line x1="15.2" y1="15.2" x2="20.5" y2="20.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
const IconInfo = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="8" cy="8" r="6.4" stroke="currentColor" strokeWidth="1.3" />
    <circle cx="8" cy="5" r="0.85" fill="currentColor" />
    <line x1="8" y1="7" x2="8" y2="11.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);
const IconWarn = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 2.2l6.2 11H1.8z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    <line x1="8" y1="6.6" x2="8" y2="9.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    <circle cx="8" cy="11.4" r="0.7" fill="currentColor" />
  </svg>
);

/** 명령어 도움말 '내용' 컴포넌트 — 검색 + 분류 탭 + 카드 목록 + 토스트.
 *  부모 컨테이너를 가득 채우며(height:100%), 표시/숨김·바깥 틀(헤더/닫기)은
 *  부모가 관리한다. cmd-lib 의 도킹 패널(HelpPanel), 호스트 앱의 팝업/패널
 *  어디서든 재사용한다. onRun 이 주어지면 ▶ 실행 버튼이 활성화된다(없으면
 *  복사 전용 — 호스트가 '현재 터미널' 개념이 없을 때). */
export interface CommandHelpProps {
  onRun?: (cmd: string) => void;
  autoFocus?: boolean;
  /** The host's own categories (e.g. its shortcuts), shown before the commands; the first is opened. */
  extraCategories?: HelpCategory[];
}

function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return new Promise((resolve, reject) => {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      resolve();
    } catch (e) {
      reject(e);
    }
  });
}

function highlight(text: string, query: string) {
  if (!query) return text;
  const q = query.toLowerCase();
  const lower = text.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="cm-help-hl">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
}

const PLACEHOLDER_RE = /<[^>\s][^>]*>/;

function hasPlaceholder(cmd: string): boolean {
  return PLACEHOLDER_RE.test(cmd);
}

function CommandCard({
  c,
  query,
  onCopy,
  onRun,
  isComment,
}: {
  c: HelpCommand;
  query: string;
  onCopy: (cmd: string) => void;
  onRun?: (cmd: string, warning?: string) => void;
  isComment: boolean;
}) {
  const placeholder = !isComment && !c.keys && hasPlaceholder(c.cmd);
  const canRun = !isComment && !placeholder && !!onRun;

  return (
    <div className={`cm-help-card${c.warning ? " cm-help-warn" : ""}${isComment ? " cm-help-comment" : ""}`}>
      <div className="cm-help-card-head">
        <code className="cm-help-cmd">{highlight(c.cmd, query)}</code>
        {!isComment && !c.keys && (
          <div className="cm-help-actions">
            <button
              className="cm-help-btn"
              title="클립보드에 복사"
              onClick={(e) => { e.stopPropagation(); onCopy(c.cmd); }}
            >
              <IconCopy />
            </button>
            {onRun && (
              <button
                className={`cm-help-btn cm-help-run${!canRun ? " cm-help-btn-disabled" : ""}`}
                title={
                  placeholder
                    ? "플레이스홀더(<…>)를 채워야 합니다 — 복사 후 직접 입력하세요"
                    : c.warning
                    ? "현재 터미널에서 실행 (확인 필요)"
                    : "현재 터미널에서 실행"
                }
                disabled={!canRun}
                onClick={(e) => {
                  e.stopPropagation();
                  if (canRun) onRun!(c.cmd, c.warning);
                }}
              >
                <IconRun />
              </button>
            )}
          </div>
        )}
      </div>
      <div className="cm-help-desc">{highlight(c.desc, query)}</div>
      {c.example && (
        <div className="cm-help-example">
          <span className="cm-help-example-label">예:</span>
          <code>{c.example}</code>
        </div>
      )}
      {placeholder && (
        <div className="cm-help-hint">
          <span className="cm-help-ic"><IconInfo /></span>
          <span>`&lt;...&gt;` 부분을 실제 값으로 바꿔 사용하세요</span>
        </div>
      )}
      {c.warning && (
        <div className="cm-help-warning">
          <span className="cm-help-ic"><IconWarn /></span>
          <span>{c.warning}</span>
        </div>
      )}
    </div>
  );
}

export default function CommandHelp({ onRun, autoFocus, extraCategories }: CommandHelpProps) {
  const categories = useMemo(() => [...(extraCategories ?? []), ...HELP_CATEGORIES], [extraCategories]);
  const [activeId, setActiveId] = useState(categories[0].id);
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState("");

  const handleCopy = async (cmd: string) => {
    try {
      await copyToClipboard(cmd);
      setToast("복사됨");
      setTimeout(() => setToast(""), 1200);
    } catch {
      setToast("복사 실패");
      setTimeout(() => setToast(""), 1500);
    }
  };

  const handleRun = onRun
    ? (cmd: string, warning?: string) => {
        if (warning) {
          const ok = window.confirm(
            `⚠ 위험할 수 있는 명령입니다:\n\n${cmd}\n\n${warning}\n\n실행하시겠습니까?`
          );
          if (!ok) return;
        }
        onRun(cmd);
        setToast(warning ? "확인 후 실행됨" : "실행됨");
        setTimeout(() => setToast(""), 1000);
      }
    : undefined;

  const filtered = useMemo(() => {
    if (!query.trim()) {
      const cat = categories.find((c) => c.id === activeId) ?? categories[0];
      return [cat];
    }
    const q = query.toLowerCase();
    return categories.map((cat) => ({
      ...cat,
      groups: cat.groups
        .map((g) => ({
          ...g,
          commands: g.commands.filter(
            (c) =>
              c.cmd.toLowerCase().includes(q) ||
              c.desc.toLowerCase().includes(q) ||
              c.example?.toLowerCase().includes(q)
          ),
        }))
        .filter((g) => g.commands.length > 0),
    })).filter((c) => c.groups.length > 0);
  }, [query, activeId, categories]);

  return (
    <div className="cm-help-content">
      <div className="cm-help-search">
        <input
          type="text"
          placeholder="명령·설명·예시 검색…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus={autoFocus}
        />
        {query && (
          <button className="cm-help-clear" onClick={() => setQuery("")} title="지우기">×</button>
        )}
      </div>

      {!query && (
        <div className="cm-help-tabs" role="tablist">
          {categories.map((cat) => (
            <button
              key={cat.id}
              role="tab"
              aria-selected={cat.id === activeId}
              className={`cm-help-tab${cat.id === activeId ? " cm-help-tab-active" : ""}`}
              onClick={() => setActiveId(cat.id)}
              title={cat.label}
            >
              <span className="cm-help-tab-label">{cat.label}</span>
            </button>
          ))}
        </div>
      )}

      <div className="cm-help-body">
        {filtered.length === 0 && (
          <div className="cm-help-empty">
            <div className="cm-help-empty-icon"><IconSearch /></div>
            <div>"{query}"에 해당하는 명령이 없습니다</div>
          </div>
        )}

        {filtered.map((cat) => (
          <div key={cat.id} className="cm-help-cat">
            {query && (
              <div className="cm-help-cat-title">
                {cat.label}
              </div>
            )}
            {cat.groups.map((g) => (
              <div key={g.title} className="cm-help-group">
                <div className="cm-help-group-title">{g.title}</div>
                <div className="cm-help-cards">
                  {g.commands.map((c, i) => (
                    <CommandCard
                      key={`${cat.id}-${g.title}-${i}`}
                      c={c}
                      query={query}
                      onCopy={handleCopy}
                      onRun={handleRun}
                      isComment={c.cmd.startsWith("#")}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>

      {toast && <div className="cm-help-toast">{toast}</div>}
    </div>
  );
}
