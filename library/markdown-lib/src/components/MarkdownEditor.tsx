import { useState, useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as dialogOpen, save as dialogSave } from "@tauri-apps/plugin-dialog";
import TitleBar from "./TitleBar";
import Editor, { type EditorRef } from "./Editor";
import Preview from "./Preview";
import type { TocItem } from "../hooks/useMarkdown";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";
export type EditorMode = "split" | "edit" | "preview";

export interface MarkdownEditorProps {
  initialFile?: string;
  initialContent?: string;
  defaultMode?: EditorMode;
  theme?: Theme;
  onSave?: (path: string, content: string) => void;
  onThemeChange?: (t: Theme) => void;
  showTitleBar?: boolean;
  /** Read-only viewer mode — toolbar / status bar / mode toggle hidden,
   *  always renders preview only. Use when embedding the lib as a markdown
   *  preview surface (no editing chrome). */
  viewerMode?: boolean;
}

const DEFAULT_CONTENT = `# 새 문서

여기에 마크다운을 입력하세요.

## 기능

- **굵게**, *기울임*, ~~취소선~~
- \`인라인 코드\`
- [링크](https://example.com)

\`\`\`typescript
const greet = (name: string) => \`Hello, \${name}!\`;
console.log(greet("World"));
\`\`\`

| 열 1 | 열 2 | 열 3 |
|------|------|------|
| 값 1 | 값 2 | 값 3 |

> 인용구 텍스트
`;

function wordCount(text: string) {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const chars = text.length;
  const readMin = Math.max(1, Math.round(words / 200));
  return { words, chars, readMin };
}

export default function MarkdownEditor({
  initialFile,
  initialContent,
  defaultMode = "split",
  theme: themeProp,
  onSave,
  showTitleBar = true,
  viewerMode = false,
}: MarkdownEditorProps) {
  // Viewer mode forces preview-only; toolbar/status bar are hidden in render.
  const effectiveDefaultMode: EditorMode = viewerMode ? "preview" : defaultMode;
  // initialFile 로 열리는 경우엔 읽기 전까지 빈 문서로 둔다 — 예전에는 샘플
  // 문서(DEFAULT_CONTENT)가 먼저 그려져 매번 한 프레임 깜빡였고, 읽기에 실패하면
  // (삭제된 파일·권한 없음·끊긴 네트워크) 제목만 실제 파일명인 채 **가짜 샘플
  // 문서를 계속 보여줬다**.
  const [content, setContent] = useState(initialContent ?? (initialFile ? "" : DEFAULT_CONTENT));
  const [loadError, setLoadError] = useState<string | null>(null);
  // Host owns the theme now — no localStorage persistence, no in-lib picker.
  const theme: Theme = themeProp ?? "dark";
  const [mode, setMode] = useState<EditorMode>(effectiveDefaultMode);
  const [filePath, setFilePath] = useState<string>(initialFile ?? "");
  const [unsaved, setUnsaved] = useState(false);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [showToc, setShowToc] = useState(false);
  const [splitRatio, _setSplitRatio] = useState(50);
  const savedContentRef = useRef(content);
  const savingRef = useRef(false);
  const currentContentRef = useRef(content);
  currentContentRef.current = content;
  const editorRef = useRef<EditorRef>(null);
  // 단축키를 이 컴포넌트 안에서 발생한 키로 한정하기 위한 루트(아래 주석 참고).
  const rootRef = useRef<HTMLDivElement>(null);

  const insertWrap = (wrapper: string) => editorRef.current?.insertWrap(wrapper);
  const insertLine = (prefix: string) => editorRef.current?.insertLinePrefix(prefix);
  const insertBlock = (text: string) => editorRef.current?.insertAtCursor(text);
  const insertLink = () => editorRef.current?.insertAtCursor("[텍스트](https://)");

  // Load initial file
  useEffect(() => {
    if (!initialFile) return;
    let cancelled = false;
    setLoadError(null);
    invoke<string>("read_file", { path: initialFile })
      .then((text) => {
        if (cancelled) return;
        setContent(text);
        savedContentRef.current = text;
        setUnsaved(false);
      })
      .catch((err) => {
        if (cancelled) return;
        // 조용히 삼키면 사용자는 빈 문서를 정상으로 오해한다.
        setLoadError(String(err));
      });
    return () => { cancelled = true; };
  }, [initialFile]);

  const handleChange = useCallback((value: string) => {
    setContent(value);
    setUnsaved(value !== savedContentRef.current);
  }, []);

  const handleNew = useCallback(() => {
    setContent(DEFAULT_CONTENT);
    setFilePath("");
    savedContentRef.current = DEFAULT_CONTENT;
    setUnsaved(false);
  }, []);

  const handleOpen = useCallback(async () => {
    const selected = await dialogOpen({
      multiple: false,
      filters: [{ name: "Markdown", extensions: ["md", "markdown", "txt"] }],
    });
    if (!selected || typeof selected !== "string") return;
    const text = await invoke<string>("read_file", { path: selected });
    setContent(text);
    setFilePath(selected);
    savedContentRef.current = text;
    setUnsaved(false);
  }, []);

  const handleSave = useCallback(async () => {
    if (savingRef.current || loadError) return;
    savingRef.current = true;
    try {
    let path = filePath;
    if (!path) {
      const selected = await dialogSave({
        filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
        defaultPath: "untitled.md",
      });
      if (!selected) return;
      path = selected;
    }
    await invoke("write_file", { path, content, expectedContent: filePath ? savedContentRef.current : null });
    setFilePath(path);
    savedContentRef.current = content;
    setUnsaved(currentContentRef.current !== content);
    onSave?.(path, content);
    } catch (error) { alert(`저장 실패: ${error}`); }
    finally { savingRef.current = false; }
  }, [filePath, content, onSave, loadError]);

  const handleSaveAs = useCallback(async () => {
    if (savingRef.current || loadError) return;
    savingRef.current = true;
    try {
    const selected = await dialogSave({
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
      defaultPath: filePath || "untitled.md",
    });
    if (!selected) return;
    await invoke("write_file", { path: selected, content, expectedContent: selected === filePath ? savedContentRef.current : null });
    setFilePath(selected);
    savedContentRef.current = content;
    setUnsaved(currentContentRef.current !== content);
    onSave?.(selected, content);
    } catch (error) { alert(`저장 실패: ${error}`); }
    finally { savingRef.current = false; }
  }, [filePath, content, onSave, loadError]);

  // Keyboard shortcuts.
  //
  // 두 가지 가드가 필수다 — 이 컴포넌트는 호스트 앱(tiles-explorer)에서 여러
  // 패널로 동시에 마운트되고, 그중엔 텍스트 파일 미리보기도 있다:
  //  1) viewerMode 에서는 아예 걸지 않는다. 읽기 전용 미리보기에 새 파일/열기/
  //     저장 단축키가 있을 이유가 없다.
  //  2) 편집 모드라도 이 컴포넌트 DOM 안에서 발생한 키만 처리한다. 예전에는
  //     document 리스너가 포커스와 무관하게 동작해, 다른 패널(폴더 목록 등)에서
  //     Ctrl+N 을 누르면 열려 있던 마크다운 패널 내용이 저장 확인도 없이
  //     기본 문서로 날아갔다.
  useEffect(() => {
    if (viewerMode) return;
    const handler = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return;
      const root = rootRef.current;
      const target = e.target as Node | null;
      if (!root || !target || !root.contains(target)) return;
      if (e.key === "s") { e.preventDefault(); handleSave(); }
      else if (e.key === "o") { e.preventDefault(); handleOpen(); }
      else if (e.key === "n") { e.preventDefault(); handleNew(); }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [viewerMode, handleSave, handleOpen, handleNew]);

  const stats = wordCount(content);
  const fileName = filePath ? filePath.split(/[/\\]/).pop() ?? "무제" : "무제.md";

  const showEditor = mode === "edit" || mode === "split";
  const showPreview = mode === "preview" || mode === "split";

  return (
    <div className="app-container mk-root" data-theme={theme} ref={rootRef}>
      {loadError && (
        <div className="mk-load-error" role="alert">
          파일을 읽지 못했습니다 — {loadError}
        </div>
      )}
      {showTitleBar && (
        <TitleBar title={`${fileName}${unsaved ? " ●" : ""} — 마크다운 편집기`} unsaved={unsaved} />
      )}

      {/* Toolbar — hidden in viewer mode */}
      {!viewerMode && (
      <div className="mk-toolbar">
        {/* File ops */}
        <button className="mk-tb-btn" title="새 파일 (Ctrl+N)" onClick={handleNew}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <rect x="1" y="1" width="12" height="12" rx="1.5" stroke="currentColor" strokeWidth="1.3"/>
            <line x1="4" y1="7" x2="10" y2="7" stroke="currentColor" strokeWidth="1.3"/>
            <line x1="7" y1="4" x2="7" y2="10" stroke="currentColor" strokeWidth="1.3"/>
          </svg>
        </button>
        <button className="mk-tb-btn" title="열기 (Ctrl+O)" onClick={handleOpen}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M1 3A1 1 0 0 1 2 2h3l1.5 2H12a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V3z" stroke="currentColor" strokeWidth="1.2"/>
          </svg>
        </button>
        <button className="mk-tb-btn" title="저장 (Ctrl+S)" onClick={handleSave}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <rect x="1" y="1" width="12" height="12" rx="1.5" stroke="currentColor" strokeWidth="1.3"/>
            <rect x="4" y="1" width="5" height="4" fill="currentColor" opacity="0.5"/>
            <rect x="2" y="8" width="10" height="4" rx="0.5" fill="currentColor" opacity="0.5"/>
          </svg>
        </button>
        <button className="mk-tb-btn" title="다른 이름으로 저장" onClick={handleSaveAs}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <rect x="1" y="1" width="12" height="12" rx="1.5" stroke="currentColor" strokeWidth="1.3"/>
            <rect x="4" y="1" width="5" height="4" fill="currentColor" opacity="0.5"/>
            <rect x="2" y="8" width="10" height="4" rx="0.5" fill="currentColor" opacity="0.5"/>
            <text x="10" y="6" fontSize="5" fill="currentColor">+</text>
          </svg>
        </button>

        <div className="mk-tb-sep" />

        {/* Format shortcuts */}
        <button className="mk-tb-btn" title="굵게 (Ctrl+B)" style={{ fontWeight: 700 }} onClick={() => insertWrap("**")}>B</button>
        <button className="mk-tb-btn" title="기울임 (Ctrl+I)" style={{ fontStyle: "italic" }} onClick={() => insertWrap("*")}>I</button>
        <button className="mk-tb-btn" title="취소선" style={{ textDecoration: "line-through" }} onClick={() => insertWrap("~~")}>S</button>
        <button className="mk-tb-btn" title="인라인 코드" style={{ fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace' }} onClick={() => insertWrap("`")}>{"`"}</button>
        <button className="mk-tb-btn" title="링크" onClick={() => insertLink()}>🔗</button>
        <button className="mk-tb-btn" title="제목 H1" onClick={() => insertLine("# ")}>H1</button>
        <button className="mk-tb-btn" title="제목 H2" onClick={() => insertLine("## ")}>H2</button>
        <button className="mk-tb-btn" title="목록" onClick={() => insertLine("- ")}>≡</button>
        <button className="mk-tb-btn" title="구분선" onClick={() => insertBlock("\n---\n")}>—</button>
        <button className="mk-tb-btn" title="코드 블록" onClick={() => insertBlock("\n```\n\n```\n")}>{"</>"}</button>
        <button className="mk-tb-btn" title="표" onClick={() => insertBlock("\n| 열 1 | 열 2 |\n|------|------|\n| 값 1 | 값 2 |\n")}>⊞</button>

        <div className="mk-tb-sep" />

        <button
          className={`mk-tb-btn${showToc ? " mk-active" : ""}`}
          title="목차"
          onClick={() => setShowToc((v) => !v)}
        >
          ☰
        </button>

        <div className="mk-tb-spacer" />

        {/* Mode toggle */}
        <div className="mk-mode-group">
          {(["edit", "split", "preview"] as EditorMode[]).map((m) => (
            <button
              key={m}
              className={`mk-mode-btn${mode === m ? " mk-active" : ""}`}
              onClick={() => setMode(m)}
            >
              {m === "edit" ? "편집" : m === "split" ? "분할" : "미리보기"}
            </button>
          ))}
        </div>

      </div>
      )}

      {/* Workspace */}
      <div className="mk-workspace">
        {/* TOC */}
        {showToc && toc.length > 0 && (
          <div className="mk-toc-panel">
            <div className="mk-toc-header">목차</div>
            <div className="mk-toc-list">
              {toc.map((item) => (
                <a
                  key={item.id}
                  className={`mk-toc-item mk-toc-h${item.level}`}
                  href={`#${item.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById(item.id)?.scrollIntoView({ behavior: "smooth" });
                  }}
                >
                  {item.text}
                </a>
              ))}
            </div>
          </div>
        )}

        {showEditor && (
          <div className="mk-editor-pane" style={{ flex: mode === "split" ? splitRatio : 1 }}>
            <div className="mk-pane-label">편집</div>
            <Editor
              ref={editorRef}
              content={content}
              onChange={handleChange}
              theme={theme}
            />
          </div>
        )}

        {mode === "split" && <div className="mk-divider-bar" />}

        {showPreview && (
          <div className="mk-preview-pane" style={{ flex: mode === "split" ? 100 - splitRatio : 1 }}>
            {!viewerMode && <div className="mk-pane-label">미리보기</div>}
            <Preview content={content} onTocChange={setToc} viewerControls={viewerMode} />
          </div>
        )}
      </div>

      {/* Status bar — hidden in viewer mode */}
      {!viewerMode && (
      <div className="mk-statusbar">
        <span className="mk-statusbar-item">
          {unsaved
            ? <span className="mk-status-unsaved">● 저장되지 않음</span>
            : <span className="mk-status-saved">✓ 저장됨</span>}
        </span>
        {filePath && <span className="mk-statusbar-item">{filePath}</span>}
        <div className="mk-statusbar-right">
          <span className="mk-statusbar-item">단어 {stats.words.toLocaleString()}</span>
          <span className="mk-statusbar-item">글자 {stats.chars.toLocaleString()}</span>
          <span className="mk-statusbar-item">읽기 약 {stats.readMin}분</span>
        </div>
      </div>
      )}
    </div>
  );
}
