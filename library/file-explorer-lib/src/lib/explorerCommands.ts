export const EXPLORER_COMMAND_EVENT = 'tiles:explorer-command';
export const EXPLORER_COMMANDS = [
  {id:'back', label:'뒤로 이동', shortcut:'Alt+←'}, {id:'forward',label:'앞으로 이동',shortcut:'Alt+→'},
  {id:'up',label:'상위 폴더',shortcut:'Alt+↑'}, {id:'refresh',label:'새로고침',shortcut:'F5'},
  {id:'path',label:'경로 편집',shortcut:'Ctrl+L'}, {id:'filter',label:'파일 이름 필터',shortcut:'Ctrl+F'},
  {id:'hidden',label:'숨김 파일 표시 전환',shortcut:'Ctrl+H'}, {id:'tree',label:'폴더 트리 표시 전환',shortcut:''},
  {id:'copy',label:'선택 파일 복사',shortcut:'Ctrl+C'}, {id:'cut',label:'선택 파일 잘라내기',shortcut:'Ctrl+X'},
  {id:'paste',label:'붙여넣기',shortcut:'Ctrl+V'}, {id:'rename',label:'선택 파일 이름 변경',shortcut:'F2'},
  {id:'delete',label:'선택 파일 삭제',shortcut:'Delete'},
  {id:'new-folder',label:'새 폴더',shortcut:'Ctrl+Shift+N'},
  {id:'details',label:'자세히 보기',shortcut:''}, {id:'list',label:'목록 보기',shortcut:''},
  {id:'tiles',label:'타일 보기',shortcut:''}, {id:'icons',label:'큰 아이콘 보기',shortcut:''},
  {id:'preview',label:'선택 파일 미리보기 연결',shortcut:''}, {id:'open-folder',label:'다른 셀에서 폴더 열기',shortcut:''},
] as const;
export type ExplorerCommandId = typeof EXPLORER_COMMANDS[number]['id'];
