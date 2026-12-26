// 터미널 백엔드(셸/AI CLI) → PTY 실행용 { shell, args } 해석.
// Windows 전용. cmd/powershell 은 OS 셸을 직접 띄우고, AI CLI(claude/codex/
// antigravity)는 `cmd.exe /k "<chcp> & <cli>"` 안에서 실행해 CLI 가
// 끝나도 사용자에게 셸이 남게 한다. (ai-explorer-web 의 resolveShell 이식)
//
// 이름만 쓴 명령은 cmd.exe 가 현재 폴더(= 탭의 작업 폴더, 내려받은 저장소일 수 있음)에서
// 먼저 찾으므로 거기 심어 둔 chcp.bat·claude.cmd 가 진짜 대신 실행될 수 있다. 그래서
//  - shell 은 이름 그대로(`cmd.exe`) 반환하고, pty_create(Rust)가 System32 전체 경로로 바꾼다.
//  - chcp 는 `%SystemRoot%\System32\chcp.com`(cmd.exe 가 줄을 해석하기 전에 펼친다).
//  - CLI 는 `%TILES_CLI_<이름>%`. pty_create 가 PATH 에서 현재 폴더 없이 찾은 따옴표 친 전체
//    경로를 그 환경변수에 넣는다(cli_launch.rs). 줄에 경로를 직접 쓰지 않는 이유: portable-pty
//    는 인자마다 따로 인용하며 안쪽 `"` 를 `\"` 로 바꾸는데 cmd.exe 는 그걸 해석하지 못해,
//    공백 있는 경로(`C:\Program Files\...`)를 줄 안에 인용해 넣을 수 없다.

export type CliKind = "cmd" | "powershell" | "claude" | "codex" | "antigravity";

/** 드롭다운 등에서 순회할 표준 순서. */
export const CLI_KINDS: CliKind[] = [
  "cmd",
  "powershell",
  "claude",
  "codex",
  "antigravity",
];

export interface CliMeta {
  /** 사람이 읽는 이름(탭 라벨·드롭다운). */
  label: string;
  /** 강조 색(드롭다운 점·탭 표시). */
  color: string;
  /** 이전 대화 이어받기(continue)·yolo 플래그를 갖는 AI CLI 인지. */
  ai: boolean;
  /** 실행 바이너리명 — 설치 여부 감지(where.exe)와 AI CLI 실행에 사용. */
  binary: string;
}

export const CLI_META: Record<CliKind, CliMeta> = {
  cmd: { label: "Cmd", color: "#a0a0a0", ai: false, binary: "cmd.exe" },
  powershell: { label: "PowerShell", color: "#4a8fd6", ai: false, binary: "powershell.exe" },
  claude: { label: "Claude", color: "#ffa67d", ai: true, binary: "claude" },
  codex: { label: "Codex", color: "#4fc1ff", ai: true, binary: "codex" },
  // Google Antigravity — 브랜드 레드로 claude/codex 와 구분. 바이너리는 `agy`.
  antigravity: { label: "Antigravity", color: "#ea4335", ai: true, binary: "agy" },
};

/** 미설치 AI CLI 안내용 설치 카탈로그(ai-explorer TOOL_INSTALL 이식). 명령은
 *  best-effort — 공식 배포 방식이 바뀔 수 있어 문서 URL 을 함께 둔다. */
export interface CliInstallInfo {
  label: string;
  commands: Array<{ kind: "npm" | "powershell" | "cmd"; line: string }>;
  url: string;
}

// 명령과 주소는 ai-explorer-web constants.ts(2026-11-25 기준 HEAD)와 같게 유지한다.
export const CLI_INSTALL: Partial<Record<CliKind, CliInstallInfo>> = {
  claude: {
    label: "Claude Code",
    commands: [
      { kind: "npm", line: "npm install -g @anthropic-ai/claude-code" },
      // 공식 설치 프로그램 — Node.js/npm 이 필요 없다.
      { kind: "powershell", line: "irm https://claude.ai/install.ps1 | iex" },
    ],
    url: "https://docs.claude.com/en/docs/claude-code/setup",
  },
  codex: {
    label: "OpenAI Codex",
    commands: [{ kind: "npm", line: "npm install -g @openai/codex" }],
    url: "https://github.com/openai/codex",
  },
  antigravity: {
    label: "Google Antigravity",
    commands: [{ kind: "powershell", line: "irm https://antigravity.google/cli/install.ps1 | iex" }],
    url: "https://antigravity.google/docs/getting-started?tab=cli",
  },
};

/** Node.js — 위 `npm install -g` 명령들의 사전 설치. npm 이 없으면 설치 안내가 이 단계를 먼저 보인다. */
export const NODE_INSTALL = {
  winget: "winget install -e --id OpenJS.NodeJS.LTS",
  url: "https://nodejs.org/ko/download",
} as const;

export interface ResolvedShell {
  shell: string;
  args: string[];
}

export interface ResolveShellOptions {
  kind: CliKind;
  /** 위험 권한 자동승인 플래그 부착(AI CLI 에만 적용). */
  yolo?: boolean;
  /** 직전 대화 이어받기 지시 부착(AI CLI 에만 적용). */
  resume?: boolean;
}

/** 바이너리별 무제한 자동승인 플래그. */
const YOLO_FLAGS: Record<string, string> = {
  claude: "--dangerously-skip-permissions",
  codex: "--dangerously-bypass-approvals-and-sandbox",
  // Antigravity CLI 는 claude 와 동일한 플래그.
  agy: "--dangerously-skip-permissions",
};

/** 바이너리별 기본 실행 플래그(yolo 앞, 이어받기 폴백의 양쪽 모두에 붙는다).
 *  codex 0.17x 는 기본으로 백그라운드 app-server 데몬을 거치는데, 데몬 실행
 *  파일이 없거나 깨지면 "daemon executable not found" 로 바로 끝난다.
 *  `--no-daemon` 은 데몬 없이 직접 실행한다(ai-explorer-web cliOptions 와 같음). */
const DEFAULT_FLAGS: Record<string, string> = {
  codex: "--no-daemon",
};

/**
 * 바이너리별 "직전 대화 이어받기" 지시.
 *  - claude/agy → 최상위 플래그 `--continue`
 *  - codex      → 서브커맨드 `resume --last`(바이너리 바로 뒤)
 */
interface ResumeDirective {
  subcommand?: string;
  flag?: string;
}
const RESUME_DIRECTIVES: Record<string, ResumeDirective> = {
  claude: { flag: "--continue" },
  codex: { subcommand: "resume --last" },
  agy: { flag: "--continue" },
};

const PS_ARGS = [
  "-NoProfile",
  "-ExecutionPolicy",
  "Bypass",
  "-NoExit",
  "-Command",
  "$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8;",
];

/** cmd.exe 가 줄을 해석하기 전에 펼치는 System32 chcp 전체 경로(위 설명). 코드 페이지 설정이 실패해도
 *  CLI 는 시작되도록 뒤에 `&` 로 잇는다(`&&` 면 chcp 실패 때 CLI 가 안 뜬다). */
const CHCP_UTF8 = "%SystemRoot%\\System32\\chcp.com 65001 >nul";

/** CLI 전체 경로를 담을 환경변수 이름(Rust cli_launch.rs 의 CLI_ENV_PREFIX 와 같아야 한다). */
const CLI_ENV_PREFIX = "TILES_CLI_";
const cliVar = (binary: string): string => `%${CLI_ENV_PREFIX}${binary.toUpperCase()}%`;

export function resolveShell(opts: ResolveShellOptions): ResolvedShell {
  const { kind, yolo, resume } = opts;

  // 순수 OS 셸 — 직접 띄운다(shell 은 Rust 에서 System32 전체 경로가 된다).
  if (kind === "cmd") {
    return { shell: "cmd.exe", args: ["/k", CHCP_UTF8] };
  }
  if (kind === "powershell") {
    return { shell: "powershell.exe", args: [...PS_ARGS] };
  }

  // AI CLI — cmd.exe /k 안에서 실행.
  const binary = CLI_META[kind].binary;
  const exe = cliVar(binary);
  const yoloFlag = yolo ? YOLO_FLAGS[binary] ?? "" : "";
  const resumeDir = resume ? RESUME_DIRECTIVES[binary] ?? null : null;

  const baseFlags = [DEFAULT_FLAGS[binary] ?? "", yoloFlag].filter(Boolean).join(" ");
  const bareCmd = baseFlags ? `${exe} ${baseFlags}` : exe;

  let cmdLine = bareCmd;
  if (resumeDir?.subcommand) {
    const resumeCmd = baseFlags
      ? `${exe} ${resumeDir.subcommand} ${baseFlags}`
      : `${exe} ${resumeDir.subcommand}`;
    // 이어받을 대화가 없으면 CLI 가 비정상 종료할 수 있어 새 세션으로 폴백.
    cmdLine = `(${resumeCmd} || ${bareCmd})`;
  } else if (resumeDir?.flag) {
    const resumeCmd = baseFlags
      ? `${exe} ${baseFlags} ${resumeDir.flag}`
      : `${exe} ${resumeDir.flag}`;
    cmdLine = `(${resumeCmd} || ${bareCmd})`;
  }

  return { shell: "cmd.exe", args: ["/k", `${CHCP_UTF8} & ${cmdLine}`] };
}
