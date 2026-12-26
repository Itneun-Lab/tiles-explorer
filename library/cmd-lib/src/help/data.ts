export interface HelpCommand {
  cmd: string;
  desc: string;
  example?: string;
  warning?: string;
  /** A key combination, not a command: shown without the copy and run buttons. */
  keys?: boolean;
}

export interface HelpGroup {
  title: string;
  commands: HelpCommand[];
}

export interface HelpCategory {
  id: string;
  label: string;
  icon: string;
  groups: HelpGroup[];
}

export const HELP_CATEGORIES: HelpCategory[] = [
  // ── Windows 기본 ──
  {
    id: "windows",
    label: "윈도우 기본",
    icon: "🪟",
    groups: [
      {
        title: "파일·디렉토리",
        commands: [
          { cmd: "dir", desc: "현재 폴더의 파일/하위 폴더 목록 표시", example: "dir /a /o:n" },
          { cmd: "dir /s <패턴>", desc: "하위 폴더까지 재귀 검색", example: "dir /s *.log" },
          { cmd: "cd <경로>", desc: "디렉토리 이동", example: "cd C:\\Users" },
          { cmd: "cd /d <경로>", desc: "드라이브를 포함해 이동", example: "cd /d D:\\projects" },
          { cmd: "cd ..", desc: "상위 폴더로 이동" },
          { cmd: "mkdir <이름>", desc: "디렉토리 생성", example: "mkdir my-folder" },
          { cmd: "rmdir /s /q <폴더>", desc: "폴더와 내용 강제 삭제", warning: "되돌릴 수 없음" },
          { cmd: "copy <src> <dst>", desc: "파일 복사", example: "copy a.txt b.txt" },
          { cmd: "xcopy /e /i <src> <dst>", desc: "디렉토리 트리 복사", example: "xcopy /e /i src dst" },
          { cmd: "robocopy <src> <dst> /e /mt", desc: "고급 복사(멀티스레드, 재개 가능)", example: "robocopy C:\\src D:\\dst /e /mt:8" },
          { cmd: "move <src> <dst>", desc: "파일/폴더 이동·이름 변경" },
          { cmd: "del <파일>", desc: "파일 삭제", example: "del *.tmp" },
          { cmd: "type <파일>", desc: "파일 내용 표시", example: "type readme.txt" },
          { cmd: "tree /f", desc: "디렉토리 구조 트리로 표시" },
          { cmd: "where <명령>", desc: "실행 파일이 PATH 어디 있는지 표시", example: "where python" },
          { cmd: "attrib +h <파일>", desc: "파일 숨김 속성 설정", example: "attrib -h <파일>  (해제)" },
        ],
      },
      {
        title: "시스템·프로세스",
        commands: [
          { cmd: "tasklist", desc: "실행 중인 프로세스 목록" },
          { cmd: "tasklist /fi \"imagename eq <이름>.exe\"", desc: "특정 프로세스 필터", example: "tasklist /fi \"imagename eq chrome.exe\"" },
          { cmd: "taskkill /f /im <이름>.exe", desc: "프로세스 강제 종료", example: "taskkill /f /im node.exe" },
          { cmd: "taskkill /f /pid <PID>", desc: "PID로 강제 종료" },
          { cmd: "systeminfo", desc: "OS·하드웨어 상세 정보" },
          { cmd: "wmic os get caption,version", desc: "OS 버전 간단 조회" },
          { cmd: "hostname", desc: "현재 컴퓨터 이름" },
          { cmd: "whoami", desc: "현재 사용자 (DOMAIN\\user)" },
          { cmd: "ver", desc: "Windows 버전" },
          { cmd: "shutdown /r /t 0", desc: "즉시 재시작", warning: "저장되지 않은 작업 손실" },
          { cmd: "shutdown /s /t 60", desc: "60초 후 종료" },
          { cmd: "shutdown /a", desc: "예약된 종료 취소" },
        ],
      },
      {
        title: "환경 변수·PATH",
        commands: [
          { cmd: "set", desc: "모든 환경 변수 표시" },
          { cmd: "set <이름>", desc: "특정 환경 변수 표시", example: "set PATH" },
          { cmd: "set <이름>=<값>", desc: "현재 세션에만 설정 (휘발성)", example: "set DEBUG=1" },
          { cmd: "setx <이름> \"<값>\"", desc: "영구적 환경 변수 (새 세션부터 적용)", example: "setx FOO bar" },
          { cmd: "setx PATH \"%PATH%;C:\\new\\bin\"", desc: "PATH에 영구 추가", warning: "기존 PATH가 1024자 초과시 잘림 — UI에서 편집 권장" },
          { cmd: "echo %PATH%", desc: "현재 PATH 출력" },
          { cmd: "refreshenv", desc: "환경 변수 새로고침 (Chocolatey 설치 필요)" },
        ],
      },
      {
        title: "PowerShell 전환",
        commands: [
          { cmd: "powershell", desc: "Windows PowerShell 5.1 실행" },
          { cmd: "pwsh", desc: "PowerShell 7+ 실행 (설치 필요)" },
          { cmd: "powershell -NoProfile -Command \"<cmd>\"", desc: "프로필 없이 단일 명령 실행" },
          { cmd: "powershell -ExecutionPolicy Bypass -File <script>.ps1", desc: "정책 우회 스크립트 실행", warning: "신뢰할 수 있는 스크립트에만 사용" },
        ],
      },
    ],
  },

  // ── 네트워크 ──
  {
    id: "network",
    label: "네트워크",
    icon: "🌐",
    groups: [
      {
        title: "연결 확인",
        commands: [
          { cmd: "ping <호스트>", desc: "ICMP ping 4회", example: "ping google.com" },
          { cmd: "ping -t <호스트>", desc: "중단할 때까지 계속 ping", example: "ping -t 8.8.8.8" },
          { cmd: "ping -n 10 <호스트>", desc: "10회만 ping" },
          { cmd: "tracert <호스트>", desc: "경유 라우터 추적", example: "tracert github.com" },
          { cmd: "pathping <호스트>", desc: "ping + tracert 통합 (지연·손실률)" },
          { cmd: "Test-NetConnection <호스트> -Port <포트>", desc: "PowerShell — TCP 포트 연결 테스트", example: "Test-NetConnection google.com -Port 443" },
          { cmd: "curl -I <URL>", desc: "HTTP 헤더만 확인", example: "curl -I https://api.example.com" },
          { cmd: "curl -v <URL>", desc: "상세 디버그 출력", example: "curl -v https://api.example.com" },
        ],
      },
      {
        title: "IP·인터페이스",
        commands: [
          { cmd: "ipconfig", desc: "IP 정보 요약" },
          { cmd: "ipconfig /all", desc: "MAC·DNS·DHCP 포함 상세" },
          { cmd: "ipconfig /flushdns", desc: "DNS 캐시 비우기" },
          { cmd: "ipconfig /release", desc: "DHCP 임대 반환" },
          { cmd: "ipconfig /renew", desc: "DHCP IP 갱신" },
          { cmd: "getmac /v", desc: "어댑터별 MAC 주소" },
          { cmd: "arp -a", desc: "ARP 테이블 (로컬 네트워크 기기)" },
          { cmd: "route print", desc: "라우팅 테이블" },
        ],
      },
      {
        title: "DNS·이름 해석",
        commands: [
          { cmd: "nslookup <도메인>", desc: "DNS 조회", example: "nslookup github.com" },
          { cmd: "nslookup <도메인> 8.8.8.8", desc: "특정 DNS 서버 사용" },
          { cmd: "nslookup -type=MX <도메인>", desc: "MX 레코드 조회" },
          { cmd: "Resolve-DnsName <도메인>", desc: "PowerShell DNS 조회 (더 상세)" },
        ],
      },
      {
        title: "포트·소켓",
        commands: [
          { cmd: "netstat -ano", desc: "모든 연결 + PID 표시" },
          { cmd: "netstat -ano | findstr <포트>", desc: "특정 포트 점유 확인", example: "netstat -ano | findstr :3000" },
          { cmd: "netstat -ano | findstr LISTENING", desc: "리스닝 중인 포트만" },
          { cmd: "Get-NetTCPConnection -LocalPort <포트>", desc: "PowerShell — 포트 점유 프로세스", example: "Get-NetTCPConnection -LocalPort 5173" },
          { cmd: "netsh interface ipv4 show excludedportrange protocol=tcp", desc: "Hyper-V 등이 점유한 TCP 포트 범위" },
        ],
      },
      {
        title: "방화벽·프록시",
        commands: [
          { cmd: "netsh advfirewall show allprofiles", desc: "방화벽 프로필 상태" },
          { cmd: "netsh advfirewall firewall show rule name=all", desc: "모든 방화벽 규칙" },
          { cmd: "netsh winhttp show proxy", desc: "WinHTTP 프록시 설정 확인" },
          { cmd: "netsh winhttp reset proxy", desc: "WinHTTP 프록시 해제", warning: "관리자 권한 필요" },
        ],
      },
    ],
  },

  // ── 파일 검색 / 텍스트 처리 ──
  {
    id: "search",
    label: "검색·텍스트",
    icon: "🔍",
    groups: [
      {
        title: "파일/내용 검색",
        commands: [
          { cmd: "findstr /s /i \"<패턴>\" *.<ext>", desc: "재귀 + 대소문자 무시 텍스트 검색", example: "findstr /s /i \"TODO\" *.ts" },
          { cmd: "findstr /r \"<정규식>\" <파일>", desc: "정규식 검색", example: "findstr /r \"^Error.*\" log.txt" },
          { cmd: "where /r <경로> <패턴>", desc: "재귀적 파일 이름 검색", example: "where /r C:\\src *.tsx" },
          { cmd: "Get-ChildItem -Recurse -Filter <패턴>", desc: "PowerShell 재귀 파일 검색", example: "Get-ChildItem -Recurse -Filter *.log" },
          { cmd: "Select-String -Path <패턴> -Pattern <문자열>", desc: "PowerShell grep", example: "Select-String -Path *.ts -Pattern \"useState\"" },
        ],
      },
      {
        title: "파이프·필터",
        commands: [
          { cmd: "<cmd> | findstr <문자열>", desc: "출력 필터링", example: "tasklist | findstr chrome" },
          { cmd: "<cmd> | more", desc: "페이지 단위 출력" },
          { cmd: "<cmd> > <파일>", desc: "출력을 파일로 (덮어쓰기)" },
          { cmd: "<cmd> >> <파일>", desc: "출력을 파일에 추가" },
          { cmd: "<cmd> 2>&1 | <cmd2>", desc: "stderr도 파이프로 (Win/PS 호환)" },
          { cmd: "<cmd> 2>nul", desc: "에러 출력 숨김" },
        ],
      },
    ],
  },

  // ── 개발 도구 ──
  {
    id: "devtools",
    label: "개발 도구",
    icon: "🛠",
    groups: [
      {
        title: "Git 자주 쓰는",
        commands: [
          { cmd: "git status -sb", desc: "간결한 상태 + 브랜치" },
          { cmd: "git log --oneline --graph --all -20", desc: "최근 20개 그래프 로그" },
          { cmd: "git stash push -m \"<메시지>\"", desc: "변경사항 임시 저장" },
          { cmd: "git restore --staged <파일>", desc: "스테이징 해제 (변경은 유지)" },
          { cmd: "git reset --hard HEAD", desc: "모든 로컬 변경 폐기", warning: "되돌릴 수 없음" },
          { cmd: "git push --force-with-lease", desc: "안전한 강제 푸시", warning: "팀원과 조율 후" },
        ],
      },
      {
        title: "Node·NPM",
        commands: [
          { cmd: "node -v && npm -v", desc: "Node·NPM 버전" },
          { cmd: "npm ls -g --depth=0", desc: "전역 패키지 목록" },
          { cmd: "npm outdated", desc: "오래된 패키지 확인" },
          { cmd: "npm cache clean --force", desc: "NPM 캐시 비우기" },
          { cmd: "npx <패키지>", desc: "패키지 일회성 실행 (설치 없이)" },
        ],
      },
      {
        title: "Python",
        commands: [
          { cmd: "python -m venv .venv", desc: "가상환경 생성" },
          { cmd: ".venv\\Scripts\\activate", desc: "가상환경 활성화 (cmd)" },
          { cmd: ".venv\\Scripts\\Activate.ps1", desc: "가상환경 활성화 (PowerShell)" },
          { cmd: "pip list --outdated", desc: "업데이트 가능한 패키지" },
          { cmd: "pip freeze > requirements.txt", desc: "현재 의존성 저장" },
        ],
      },
    ],
  },

  // ── CLI AI 도구 (YOLO 모드) ──
  {
    id: "ai-cli",
    label: "AI CLI · YOLO",
    icon: "🤖",
    groups: [
      {
        title: "Claude Code (Anthropic)",
        commands: [
          { cmd: "npm install -g @anthropic-ai/claude-code", desc: "Claude Code 설치/업데이트" },
          { cmd: "claude", desc: "Claude Code 대화형 실행 (권한 프롬프트 모드)" },
          {
            cmd: "claude --dangerously-skip-permissions",
            desc: "YOLO 모드 — 모든 권한 프롬프트를 건너뜀",
            warning: "신뢰할 수 있는 폴더에서만 사용. 파일/명령 무단 실행 가능",
          },
          { cmd: "claude -p \"<프롬프트>\"", desc: "단일 프롬프트 비대화형 실행", example: "claude -p \"이 파일 요약\"" },
          { cmd: "claude --continue", desc: "이전 세션 이어가기 (현재 폴더 기준)" },
          { cmd: "claude --resume", desc: "세션 선택해서 재개" },
          { cmd: "claude /help", desc: "Claude Code 내부 명령 도움말" },
          { cmd: "claude /init", desc: "현재 프로젝트 CLAUDE.md 자동 생성" },
        ],
      },
      {
        title: "OpenAI Codex CLI",
        commands: [
          { cmd: "npm install -g @openai/codex", desc: "Codex CLI 설치/업데이트" },
          { cmd: "codex", desc: "Codex 대화형 실행 (기본 — 승인 필요 모드)" },
          {
            cmd: "codex --full-auto",
            desc: "전자동 모드 — 명령 실행/파일 변경 자동 승인",
            warning: "샌드박스 내에서 동작. 그래도 신뢰 폴더에서만 사용",
          },
          {
            cmd: "codex --dangerously-bypass-approvals-and-sandbox",
            desc: "YOLO 모드 — 승인 + 샌드박스 모두 우회",
            warning: "매우 위험. 네트워크/시스템 전역에 영향 가능",
          },
          { cmd: "codex exec \"<프롬프트>\"", desc: "비대화형 일회 실행", example: "codex exec \"테스트 모두 실행\"" },
          { cmd: "codex resume", desc: "이전 세션 재개" },
          { cmd: "codex --help", desc: "전체 옵션 표시" },
        ],
      },
      {
        title: "Google Gemini CLI",
        commands: [
          { cmd: "npm install -g @google/gemini-cli", desc: "Gemini CLI 설치/업데이트" },
          { cmd: "gemini", desc: "Gemini CLI 대화형 실행" },
          {
            cmd: "gemini --yolo",
            desc: "YOLO 모드 — 도구/명령 호출 자동 승인",
            warning: "신뢰 폴더에서만 사용",
          },
          { cmd: "gemini -p \"<프롬프트>\"", desc: "비대화형 단일 프롬프트", example: "gemini -p \"이 폴더 트리 설명\"" },
          { cmd: "gemini --model gemini-2.5-pro", desc: "모델 지정" },
          { cmd: "gemini --help", desc: "옵션 도움말" },
        ],
      },
      {
        title: "기타 AI/개발 CLI",
        commands: [
          { cmd: "ollama run <모델>", desc: "로컬 LLM 실행", example: "ollama run llama3.2" },
          { cmd: "ollama list", desc: "설치된 로컬 모델 목록" },
          { cmd: "gh copilot suggest \"<질문>\"", desc: "GitHub Copilot CLI 명령 추천", example: "gh copilot suggest \"docker 이미지 정리\"" },
          { cmd: "gh copilot explain \"<명령>\"", desc: "명령 의미 설명" },
          { cmd: "aider --yes-always", desc: "Aider 자동 승인 모드", warning: "코드 변경 자동 적용" },
        ],
      },
      {
        title: "YOLO 모드 안전 수칙",
        commands: [
          {
            cmd: "# 1. 새 폴더에서 실행",
            desc: "민감한 파일이 있는 폴더에서는 절대 YOLO 모드를 사용하지 마세요",
          },
          {
            cmd: "# 2. Git 커밋 후 실행",
            desc: "변경 전 모든 작업을 커밋해 두면 git restore로 되돌릴 수 있음",
          },
          {
            cmd: "# 3. 네트워크 격리 고려",
            desc: "샌드박스/컨테이너/VM 안에서 실행을 권장",
          },
          {
            cmd: "# 4. .env, credentials 분리",
            desc: "비밀 키는 현재 폴더 밖에 두거나 .gitignore 처리",
          },
          {
            cmd: "git stash && git checkout -b yolo-test",
            desc: "안전망: 임시 브랜치 만들어서 시도",
          },
        ],
      },
    ],
  },

  // ── 빠른 작업 ──
  {
    id: "quick",
    label: "빠른 작업",
    icon: "⚡",
    groups: [
      {
        title: "포트 점유 해제",
        commands: [
          { cmd: "netstat -ano | findstr :<포트>", desc: "포트 점유 PID 찾기", example: "netstat -ano | findstr :3000" },
          { cmd: "taskkill /f /pid <PID>", desc: "찾은 PID로 종료" },
        ],
      },
      {
        title: "파일 빠른 작업",
        commands: [
          { cmd: "explorer .", desc: "현재 폴더를 탐색기로 열기" },
          { cmd: "start .", desc: "현재 폴더를 기본 앱으로 열기" },
          { cmd: "code .", desc: "VSCode로 현재 폴더 열기 (VSCode 설치 시)" },
          { cmd: "clip < <파일>", desc: "파일 내용을 클립보드에 복사", example: "clip < readme.txt" },
          { cmd: "echo <텍스트> | clip", desc: "텍스트를 클립보드에 복사" },
        ],
      },
      {
        title: "터미널 제어",
        commands: [
          { cmd: "cls", desc: "화면 지우기" },
          { cmd: "exit", desc: "현재 셸 종료" },
          { cmd: "title <제목>", desc: "창 제목 변경" },
          { cmd: "color 0a", desc: "배경/글자 색 변경 (예: 검정/녹색)" },
          { cmd: "doskey /history", desc: "현재 세션 명령 히스토리" },
        ],
      },
    ],
  },
];
