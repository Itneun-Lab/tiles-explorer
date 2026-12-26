# markdown-lib

Tauri v2 + React 기반 마크다운 편집기 라이브러리. 실시간 분할 편집, 읽기 전용 뷰어, GitHub Flavored Markdown(GFM) 렌더링, 코드 하이라이팅을 제공.

---

## 주요 기능

| 기능 | 설명 |
|------|------|
| **3가지 뷰 모드** | 편집 전용 / 분할(실시간 미리보기) / 미리보기 전용 |
| **CodeMirror 6 에디터** | 마크다운 문법 강조, 줄 번호, 자동 괄호, 검색/바꾸기, 히스토리 |
| **GFM 렌더링** | `marked` + GitHub Flavored Markdown (표, 체크박스, 취소선 등) |
| **코드 하이라이팅** | `highlight.js` — 190+ 언어 지원 |
| **XSS 방어** | `DOMPurify` 렌더링 결과 자동 살균 |
| **목차(TOC)** | 헤딩 자동 파싱, 클릭 시 해당 섹션으로 스크롤 |
| **파일 작업** | 새로 만들기, 열기, 저장, 다른 이름으로 저장 |
| **자동 저장 표시** | 타이틀바 + 상태바에 저장/미저장 표시 |
| **통계** | 단어 수, 글자 수, 예상 읽기 시간 (하단 상태바) |
| **다크 / 라이트 테마** | VS Code 스타일 다크 + 라이트 |

---

## 기술 스택

- **에디터**: CodeMirror 6 (`@codemirror/view`, `@codemirror/state`, `@codemirror/lang-markdown`, `@codemirror/theme-one-dark`)
- **렌더러**: `marked` v15 + GFM + `marked-highlight`
- **하이라이터**: `highlight.js` v11
- **보안**: `DOMPurify` v3
- **백엔드**: Rust, Tauri v2, `tauri-plugin-dialog`, `tauri-plugin-fs`
- **포트**: 5176 (개발 서버)

---

## 프로젝트 구조

```
markdown-lib/
├── src/
│   ├── index.ts                    # 라이브러리 공개 API
│   ├── markdown.css                # CSS 변수 테마 + 전체 스타일
│   ├── hooks/
│   │   └── useMarkdown.ts          # marked 렌더링 + TOC 추출 훅
│   └── components/
│       ├── TitleBar.tsx            # 커스텀 타이틀바 (저장 상태 표시)
│       ├── MarkdownEditor.tsx      # 메인 컨테이너
│       ├── Editor.tsx              # CodeMirror 6 래퍼
│       └── Preview.tsx             # HTML 렌더링 패널
└── src-tauri/src/
    └── lib.rs                      # read_file / write_file
```

---

## 공개 API

### `<MarkdownEditor>`

```tsx
import { MarkdownEditor } from 'markdown-lib';

// 빈 편집기
<MarkdownEditor />

// 파일 열어서 시작
<MarkdownEditor
  initialFile="C:/docs/README.md"
  defaultMode="split"
  theme="dark"
  onSave={(path, content) => console.log('저장됨:', path)}
  onThemeChange={(t) => setTheme(t)}
/>

// 읽기 전용 뷰어
<MarkdownEditor
  initialContent={markdownString}
  defaultMode="preview"
  showTitleBar={false}
/>
```

| Prop | 타입 | 기본값 | 설명 |
|------|------|--------|------|
| `initialFile` | `string` | — | 열 파일 경로 |
| `initialContent` | `string` | 기본 템플릿 | 초기 마크다운 내용 |
| `defaultMode` | `"split" \| "edit" \| "preview"` | `"split"` | 시작 뷰 모드 |
| `theme` | `"dark" \| "light"` | `"dark"` | 초기 테마 |
| `onSave` | `(path: string, content: string) => void` | — | 저장 콜백 |
| `onThemeChange` | `(t: Theme) => void` | — | 테마 변경 콜백 |
| `showTitleBar` | `boolean` | `true` | 타이틀바 표시 여부 |

---

## 뷰 모드

| 모드 | 설명 |
|------|------|
| `edit` | 에디터만 표시 (집중 편집) |
| `split` | 에디터 + 미리보기 분할 (기본) |
| `preview` | 렌더링 결과만 표시 (읽기 모드) |

---

## 키보드 단축키

| 단축키 | 동작 |
|--------|------|
| `Ctrl+S` | 저장 |
| `Ctrl+O` | 파일 열기 |
| `Ctrl+N` | 새 파일 |
| `Ctrl+Z` | 실행 취소 |
| `Ctrl+Y` | 다시 실행 |
| `Ctrl+F` | 찾기 |
| `Ctrl+H` | 찾기/바꾸기 |
| `Tab` | 들여쓰기 |

---

## Tauri 커맨드

| 커맨드 | 파라미터 | 반환 | 설명 |
|--------|----------|------|------|
| `read_file` | `path: string` | `string` | 파일 읽기 (UTF-8) |
| `write_file` | `path: string, content: string` | `void` | 파일 쓰기 (UTF-8) |

---

## `useMarkdown` 훅

마크다운 문자열을 HTML + TOC 배열로 변환하는 훅. `marked` + `highlight.js` + `DOMPurify` 파이프라인.

```typescript
import { useMarkdown } from 'markdown-lib/hooks/useMarkdown';

const { html, toc } = useMarkdown(content);
// html: DOMPurify 살균된 HTML string
// toc: [{ level: 1|2|3..., text: string, id: string }]
```

---

## 개발 실행

```bash
cd markdown-lib
npm install
npm run tauri dev
```

---

## 렌더링 파이프라인

```
마크다운 문자열
  → marked (GFM 파싱, 헤딩 ID 주입, 코드 하이라이팅)
  → DOMPurify (XSS 방어, id 속성 허용)
  → dangerouslySetInnerHTML (React DOM 주입)
```
