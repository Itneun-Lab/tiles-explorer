// AI CLI 실행 관련 전역 설정. 현재는 yolo(위험 권한 자동승인) 토글 하나.
// (continue/이어받기는 설정이 아니라 AI CLI 실행 시 항상 적용된다.)

const YOLO_KEY = "tiles-explorer:cli:yolo";

/** yolo 켜짐 여부. 기본 false(안전). 앱 창을 새로 열면 해제된다. */
export function loadYolo(): boolean {
  try {
    return sessionStorage.getItem(YOLO_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveYolo(on: boolean): void {
  try {
    sessionStorage.setItem(YOLO_KEY, on ? "1" : "0");
  } catch {
    // swallow
  }
}
