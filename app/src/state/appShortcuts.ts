import type { HelpCategory } from "cmd-lib";

// App and explorer shortcuts for the F1 help. Each line is checked against the key handlers:
// App.tsx (tabs, panes, help), TabBar.tsx (F2 on the tab strip), file-explorer-lib FileExplorer.tsx (navigation, address, filter) and FileList.tsx.
const key = (cmd: string, desc: string) => ({ cmd, desc, keys: true });

export const APP_SHORTCUTS: HelpCategory = {
  id: "app-shortcuts",
  label: "앱 단축키",
  icon: "⌨",
  groups: [
    {
      title: "탭·패널",
      commands: [
        key("Alt+1 ~ Alt+9", "보이는 탭의 패널로 이동 (위 줄부터 왼쪽에서 오른쪽 순서)"),
        key("Ctrl+Tab · Ctrl+Shift+Tab", "다음 탭 · 이전 탭"),
        key("Alt+Shift+→ · Alt+Shift+←", "다음 탭 · 이전 탭"),
        key("F2 (탭 막대)", "포커스가 있는 탭 · 그룹 이름 바꾸기"),
        key("F1 · Ctrl+/", "이 도움말 열기 · 닫기"),
      ],
    },
    {
      title: "탐색기",
      commands: [
        key("Alt+← · Backspace", "뒤로"),
        key("Alt+→", "앞으로"),
        key("Alt+↑", "상위 폴더"),
        key("Alt+D · Ctrl+L · F6", "주소 줄에 경로 입력"),
        key("Ctrl+F", "필터 입력"),
        key("F5", "새로 고침"),
        key("Ctrl+H", "숨김 파일 보기 켜기 · 끄기"),
        key("F2", "이름 바꾸기 (여러 개를 골랐으면 한꺼번에)"),
        key("Ctrl+Shift+N", "새 폴더"),
        key("Delete · Shift+Delete", "휴지통으로 · 영구 삭제"),
        key("Ctrl+C · Ctrl+X · Ctrl+V", "복사 · 잘라내기 · 붙여넣기"),
        key("Ctrl+Shift+C", "경로 복사"),
        key("Ctrl+A", "모두 선택"),
        key("Alt+Enter", "속성"),
        key("Ctrl+휠", "아이콘 · 행 크기"),
      ],
    },
  ],
};
