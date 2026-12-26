export const SETTINGS_ITEMS = [
  {id:'setup-wizard',section:'general',title:'설정 마법사 다시 하기',keywords:'처음 시작 안내 마법사 초기 설정'},
  {id:'tab-placement',section:'general',title:'탭 배치',keywords:'가로 세로 탭'},
  {id:'tray',section:'general',title:'창 닫기',keywords:'트레이 tray 닫기 종료 숨기기 백그라운드 알림 영역 계속 실행 터미널'},
  {id:'explorer-navigation',section:'general',title:'폴더 탐색기 배치',keywords:'트리 컴팩트 compact 간결 좁은 위치 버튼 내 PC 즐겨찾기'},
  {id:'file-display',section:'general',title:'파일 표시',keywords:'숨김 파일 확장자 표시 hidden extension'},
  {id:'tree-default',section:'general',title:'폴더 트리 기본 상태',keywords:'펼치기 접기 탐색'},
  {id:'path-hover',section:'general',title:'경로 hover 미리보기',keywords:'마우스 오버 경로 하위 목록 지연'},
  {id:'tree-sections',section:'general',title:'탐색 섹션 표시',keywords:'즐겨찾기 드라이브 내 PC 클라우드 네트워크 숨기기'},
  {id:'theme',section:'appearance',title:'테마',keywords:'색상 밝게 어둡게 기본 클래식 vscode visual studio code modern 모던 슬레이트 다크 클린 라이트 옥빛 청자 리파인 수묵 깃허브'},
  {id:'density',section:'appearance',title:'화면 밀도',keywords:'보통 간결 행 높이 간격'},
  {id:'scale',section:'appearance',title:'UI 크기',keywords:'크기 확대 축소 배율 퍼센트'},
  {id:'cli',section:'terminal',title:'AI CLI',keywords:'터미널 권한 자동 승인 yolo'},
  {id:'cache',section:'cache',title:'미리보기 캐시',keywords:'썸네일 사진 동영상 영상 선택 폴더 하위 대상 확인 생성 용량 비우기 저장'},
  {id:'update',section:'general',title:'업데이트',keywords:'새 버전 자동 확인 지금 확인 update 릴리스 현재 버전'},
] as const;
export function searchSettings(query: string) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return SETTINGS_ITEMS.filter(item => words.every(word => `${item.title} ${item.keywords}`.toLocaleLowerCase().includes(word)));
}
