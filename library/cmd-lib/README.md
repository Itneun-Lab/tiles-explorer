# cmd-lib

Tauri v2 + React 기반 Windows 터미널 라이브러리. 멀티패널 환경에서 임베딩하거나 단독 앱으로 사용할 수 있는 cmd.exe PTY 터미널 컴포넌트.

---

## 주요 기능

| 기능 | 설명 |
|------|------|
| **탭 터미널** | 탭 방식으로 여러 cmd.exe 세션 동시 관리 |
| **PTY 통합** | `portable-pty` (Windows ConPTY) 기반 완전한 터미널 에뮬레이션 |
| **지정 경로 시작** | `initialPath` prop으로 원하는 폴더에서 바로 실행 |
| **관리자 권한** | 일반: 임베딩 / 관리자: `ShellExecuteW("runas")` 팝업 창 |
| **GIF 지원** | xterm.js 기반 완전한 ANSI/VT100 지원 |
| **다크 / 라이트 테마** | CSS 변수 기반 테마 전환 |
| **다중 인스턴스** | 고유 ID로 독립적인 PTY 세션 관리 |
| **명령어 도움말 패널** | 윈도우 기본 / 네트워크 / AI CLI(YOLO 모드) 등 카테고리별 명령어 + 복사·실행 (F1 토글) |

---

## 기술 스택

- **프론트엔드**: React 19, TypeScript, `@xterm/xterm` v5, `@xterm/addon-fit`, `@xterm/addon-web-links`
- **백엔드**: Rust, `portable-pty` 0.8, Tauri v2
- **포트**: 5174 (개발 서버)

---

## 프로젝트 구조

```
cmd-lib/
├── src/
│   ├── index.ts                    # 라이브러리 공개 API
│   ├── App.tsx                     # 단독 앱 데모
│   ├── terminal.css                # CSS 변수 테마 + 전체 스타일
│   └── components/
│       ├── TitleBar.tsx            # 커스텀 타이틀바
│       ├── CmdShell.tsx            # 메인 컨테이너 (테마 관리)
│       ├── TerminalTabs.tsx        # 탭 바 + 탭 관리
│       └── Terminal.tsx            # xterm.js 래퍼 (PTY IPC)
└── src-tauri/src/
    └── lib.rs                      # PTY 관리 + 권한 상승
```

---

## 공개 API

### `<CmdShell>`

```tsx
import { CmdShell } from 'cmd-lib';

<CmdShell
  initialPath="C:/Users/myname/projects"  // 시작 디렉터리 (선택)
  theme="dark"                             // "dark" | "light"
  onThemeChange={(t) => setTheme(t)}       // 테마 변경 콜백 (선택)
/>
```

| Prop | 타입 | 기본값 | 설명 |
|------|------|--------|------|
| `initialPath` | `string` | — | 터미널 시작 경로 |
| `theme` | `"dark" \| "light"` | `"dark"` | 초기 테마 |
| `onThemeChange` | `(t: Theme) => void` | — | 테마 변경 콜백 |
| `defaultHelpOpen` | `boolean` | `false` | 도움말 패널 초기 펼침 여부 |

### `<HelpPanel>` (도움말 패널)

오른쪽에 슬라이드되는 명령어 도움말 패널. `CmdShell` 안에 자동 포함되며, 단독으로도 사용 가능.

```tsx
import { HelpPanel } from 'cmd-lib';

<HelpPanel
  open={open}
  onClose={() => setOpen(false)}
  onRun={(cmd) => sendToTerminal(cmd)}  // 명령 실행 콜백 (선택)
  width={440}
/>
```

#### 단축키

| 키 | 동작 |
|----|------|
| `F1` 또는 `Ctrl + /` | 도움말 패널 토글 |
| `Esc` | 도움말 패널 닫기 |

#### 포함된 카테고리

- 🪟 **윈도우 기본** — dir/cd/copy/robocopy, tasklist/taskkill, set/setx, PowerShell 전환
- 🌐 **네트워크** — ping/tracert, ipconfig, nslookup, netstat, 방화벽/프록시
- 🔍 **검색·텍스트** — findstr, where, Get-ChildItem, Select-String, 파이프/리다이렉트
- 🛠 **개발 도구** — git, npm, python venv
- 🤖 **AI CLI · YOLO** — Claude Code(`--dangerously-skip-permissions`), Codex(`--full-auto`, `--dangerously-bypass-approvals-and-sandbox`), Gemini(`--yolo`), Ollama, Copilot, Aider — 각 도구의 YOLO 모드 옵션과 안전 수칙
- ⚡ **빠른 작업** — 포트 점유 해제, 폴더 열기, 클립보드 연동, 화면 제어

각 명령어 카드에는 **📋 복사** / **▶ 실행** 버튼이 있어, 활성 터미널 탭에 바로 명령을 보낼 수 있습니다. 검색창에 입력하면 전 카테고리에서 명령·설명·예시가 필터링됩니다.

### `<Terminal>`

저수준 xterm.js 래퍼. 단일 PTY 세션을 직접 제어할 때 사용.

```tsx
import { Terminal } from 'cmd-lib';
import type { TerminalRef } from 'cmd-lib';

const ref = useRef<TerminalRef>(null);

<Terminal
  id="my-terminal-1"
  initialPath="C:/projects"
  theme="dark"
  onExit={(id) => console.log('PTY exited:', id)}
  cli="claude"           // 탭 종류(선택): AI CLI 면 Shift+Enter 가 줄바꿈, codex 면 스크롤백 지우기 무시
  ref={ref}
/>

// 메서드
ref.current?.fit();    // 창 크기에 맞게 재조정
ref.current?.focus();  // 포커스
ref.current?.clear();  // 화면 초기화
```

#### 터미널 키

| 키 | 보내는 것 |
|----|-----------|
| `Shift + Enter` | AI CLI 탭(claude·codex·antigravity): 줄바꿈(Ctrl+J 키 이벤트). cmd·PowerShell 탭: Enter |
| `Ctrl + J` | Ctrl+J 키 이벤트(codex 줄바꿈). 바이트를 읽는 프로그램은 그대로 0x0A |
| `Esc` | Esc 키 이벤트 |
| `Ctrl + C` | 선택이 있으면 복사, 없으면 인터럽트(^C). `Ctrl + Shift + C` 는 항상 복사 |
| `Ctrl + V`, `Shift + Insert`, 우클릭 | 붙여넣기(파일을 복사했으면 경로) |

키 이벤트는 ConPTY win32-input-mode 형식으로 보낸다(`src/lib/win32Input.ts`, ai-explorer-web 이식).

---

## Tauri 커맨드

| 커맨드 | 파라미터 | 설명 |
|--------|----------|------|
| `pty_create` | `id, initialPath?, cols, rows` | PTY 세션 생성 및 cmd.exe 실행 |
| `pty_write` | `id, data` | 키보드 입력 전송 |
| `pty_resize` | `id, cols, rows` | PTY 크기 변경 |
| `pty_kill` | `id` | PTY 세션 종료 |
| `check_elevation` | — | 현재 프로세스 관리자 권한 여부 |
| `open_admin_terminal` | `initialPath?` | 관리자 권한 cmd.exe 팝업 실행 |

### Tauri 이벤트

| 이벤트 | 페이로드 | 설명 |
|--------|----------|------|
| `pty-data-{id}` | `string` | PTY 출력 데이터 |
| `pty-exit-{id}` | `number` | PTY 프로세스 종료 코드 |

---

## 개발 실행

```bash
cd cmd-lib
npm install
npm run tauri dev
```

> **참고**: `$HOME/.cargo/bin`이 PATH에 있어야 합니다.

---

## 관리자 권한 동작 방식

- **일반 실행**: `CmdShell` 내 탭으로 임베딩
- **관리자 버튼 클릭**: `ShellExecuteW("runas", "cmd.exe", ...)` 호출 → UAC 프롬프트 → 별도 팝업 창
- 관리자 세션은 앱 프로세스 외부에서 독립적으로 실행

---

## 알려진 제한사항

- Windows 전용 (ConPTY 의존)
- 탭을 닫으면 그 탭에서 시작한 콘솔 프로그램(숨겨 띄운 dev 서버, `start cmd` 로 연 창 포함)도 끝난다. 창 프로그램(브라우저, VS Code 등)은 남는다(`src-tauri/src/job.rs`). 앱 자체를 닫을 때는 이 정리를 하지 않는다.
- 관리자 팝업 창은 임베딩 불가 (UAC 보안 제약)
- CMD 탭(AI CLI 탭 포함)과 관리자 CMD는 드라이브 문자가 없는 작업 폴더(`\\서버\공유` 같은 네트워크 경로)에서 열지 않는다. cmd.exe가 그런 폴더 대신 `C:\Windows`에서 시작하기 때문이다. 드라이브 문자로 연결한 경로나 PowerShell을 쓴다.
- AI CLI가 npm의 배치 shim(`codex.cmd` 등)이거나 전체 경로를 알 수 없으면, 그 탭에서는 현재 폴더의 프로그램을 이름만으로 실행하지 않는다(`NoDefaultCurrentDirectoryInExePath`). 현재 폴더의 프로그램은 `.\이름`으로 실행한다.
- PowerShell은 `cmd.exe` → `powershell.exe`로 변경하면 사용 가능
