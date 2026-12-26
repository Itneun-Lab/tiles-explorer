// 터미널 키 입력 → PTY 로 보낼 것. ProxyInput 의 keydown 규칙을 순수 함수로 분리해 시험한다.
//
// Windows 콘솔 키 이벤트(win32-input-mode, win32Input.ts)로 보내는 키 — ai-explorer-web 이식:
//  - Esc: 맨 0x1b 바이트는 ConPTY 가 "시퀀스 시작?"으로 보고 삼켜, 키 이벤트를 읽는 codex 에
//    Esc 가 아예 닿지 않았다. 바이트를 읽는 프로그램(claude, cmd)은 그대로 0x1b 를 받는다.
//  - Ctrl+J: 0x0A 바이트는 "Ctrl 누른 J" 키 이벤트로 바뀌지 않아 codex 의 줄바꿈이 안 됐다.
//  - Shift+Enter(AI 탭만): claude·codex 모두 Ctrl+J 를 줄바꿈으로 받으므로 Ctrl+J 키로 보낸다.
//    Shift+Enter 키 이벤트를 그대로 보내면 claude 는 Enter(0x0D)를 받아 제출해 버린다.
//    cmd·PowerShell 탭은 예전처럼 Enter.
// 실측(cmd-lib conpty_tests): ConPTY 를 거친 node(raw 모드, claude 와 같은 읽기)는 이 키들을
// 각각 0a, 1b, 0d 로 받는다.

import { WIN32_CTRL_J, WIN32_ESCAPE } from "./win32Input";

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

export interface KeyContext {
  /** AI CLI 탭(claude·codex·antigravity)인지 — Shift+Enter 를 줄바꿈으로 보낸다. */
  aiCli: boolean;
  /** 터미널에 드래그 선택이 있는지 — Ctrl+C 를 복사로 쓸지 인터럽트로 보낼지. */
  hasSelection: boolean;
}

/** keydown 하나에 대한 처리. null 이면 이 함수가 다루지 않는 키(글자 입력은 input 이벤트로). */
export type KeyAction = { send: string } | { paste: true } | { copy: true } | null;

export const SPECIAL_KEYS: Record<string, string> = {
  Enter: "\r",
  Backspace: "\x7f",
  Tab: "\t",
  Escape: WIN32_ESCAPE,
  ArrowUp: "\x1b[A",
  ArrowDown: "\x1b[B",
  ArrowRight: "\x1b[C",
  ArrowLeft: "\x1b[D",
  Home: "\x1b[1~",
  End: "\x1b[4~",
  Delete: "\x1b[3~",
  Insert: "\x1b[2~",
  PageUp: "\x1b[5~",
  PageDown: "\x1b[6~",
  // 프록시가 키 입력을 소유하므로 xterm 이 보내던 특수키도 여기서 인코딩해야
  // PTY 로 전달된다(안 그러면 F키 등이 먹통). 커서키 애플리케이션 모드(DECCKM)는
  // 미반영 — 필요 시 후속.
  F1: "\x1bOP",
  F2: "\x1bOQ",
  F3: "\x1bOR",
  F4: "\x1bOS",
  F5: "\x1b[15~",
  F6: "\x1b[17~",
  F7: "\x1b[18~",
  F8: "\x1b[19~",
  F9: "\x1b[20~",
  F10: "\x1b[21~",
  F11: "\x1b[23~",
  F12: "\x1b[24~",
};

/** Ctrl 조합 시 의도한 알파벳을 구한다. ev.key 가 라틴 글자(a-z)면 그것이 답이다.
 *  한글 IME 처럼 ev.key 가 조합문자(ㅊ 등)일 때만 물리 키 위치(ev.code 'KeyC' 등)로 복구한다 —
 *  ai-explorer-web d1c03a7: code 를 먼저 보면 Dvorak 같은 배열에서 물리 C 자리의 다른 글자
 *  (예: Ctrl+J)를 Ctrl+C 로 잡는다. 알파벳이 아니면 빈 문자열. */
export function ctrlLetter(e: KeyLike): string {
  const k = e.key.toLowerCase();
  if (k.length === 1 && k >= "a" && k <= "z") return k;
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  return "";
}

export function keyAction(e: KeyLike, ctx: KeyContext): KeyAction {
  // Shift+Insert → 붙여넣기(Insert 단독은 아래 SPECIAL_KEYS 로).
  if (e.key === "Insert" && e.shiftKey) return { paste: true };
  // Ctrl/Alt/Meta 가 눌린 조합은 특수키 전송 대상이 아니다. 이 검사가
  // SPECIAL_KEYS 조회보다 **먼저** 와야 한다 — 예전에는 조회가 앞서서
  // 호스트 앱의 단축키가 터미널로도 새어 들어갔다(Ctrl+Tab 탭 전환 시 `\t`
  // 가 함께 전송돼 경로 자동완성이 튀거나 AI 프롬프트에 탭이 박히고,
  // F1·Alt+Shift+←/→ 도 마찬가지). Ctrl+letter 는 아래 전용 분기가 처리한다.
  const hasModifier = e.ctrlKey || e.altKey || e.metaKey;
  if (!hasModifier && e.shiftKey) {
    // Shift+Tab → 역탭.
    if (e.key === "Tab") return { send: "\x1b[Z" };
    // Shift+Enter → AI 탭은 줄바꿈(Ctrl+J 키 이벤트), 셸 탭은 Enter.
    if (e.key === "Enter") return { send: ctx.aiCli ? WIN32_CTRL_J : "\r" };
  }
  if (!hasModifier) {
    const mapped = SPECIAL_KEYS[e.key];
    return mapped === undefined ? null : { send: mapped };
  }
  if (e.ctrlKey && !e.altKey && !e.metaKey) {
    const letter = ctrlLetter(e);
    if (!letter) return null;
    // Ctrl+C: 선택 영역이 있으면 복사(복사 후 선택 해제 → 다음 Ctrl+C 는
    // 인터럽트), 없으면 ^C(0x03) 인터럽트 — Windows Terminal 관례.
    // 반사적으로 Ctrl+C 를 눌러 AI CLI 가 죽는 사고를 막는다.
    // Ctrl+Shift+C 는 항상 복사.
    if (letter === "c" && (e.shiftKey || ctx.hasSelection)) return { copy: true };
    // Ctrl+V / Ctrl+Shift+V → 붙여넣기(host 가 term.paste 로 처리).
    if (letter === "v") return { paste: true };
    // Ctrl+J → 키 이벤트(codex 줄바꿈). 바이트를 읽는 프로그램은 그대로 0x0A 를 받는다.
    if (letter === "j") return { send: WIN32_CTRL_J };
    // 그 외 Ctrl+letter → 제어문자(선택 없는 Ctrl+C 포함 → 0x03 인터럽트).
    return { send: String.fromCharCode(letter.charCodeAt(0) - 96) };
  }
  return null;
}
