/** 파일·폴더 이름 검사와 파일 시스템 오류 판별 — Rust `file_safety::validate_name`
 *  과 같은 규칙을 이름 바꾸기 전에 먼저 적용해, 영어 원문 오류 대신 한국어 안내를
 *  보여 주고 입력한 이름을 잃지 않게 한다. */
import { josa } from './korean';

const RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/i;

/** 사용할 수 없는 이름이면 한국어 사유를, 쓸 수 있으면 null 을 돌려준다. */
export function validateFileName(name: string): string | null {
  if (!name || !name.trim()) return '이름을 입력해 주세요.';
  if (name === '.' || name === '..') return '"." 또는 ".."은 이름으로 쓸 수 없습니다.';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return '이름에 제어 문자는 쓸 수 없습니다.';
  if (/[\\/:*?"<>|]/.test(name)) return `이름에 다음 문자는 쓸 수 없습니다: \\ / : * ? " < > |`;
  if (/[. ]$/.test(name)) return '이름은 마침표(.)나 공백으로 끝날 수 없습니다.';
  const stem = name.split('.')[0].trimEnd();
  if (RESERVED.test(stem)) return `${josa(`"${stem.toUpperCase()}"`, '은/는')} Windows 예약 이름이라 쓸 수 없습니다.`;
  return null;
}

/** Rust io::Error 문자열 끝의 `(os error N)` 코드. 경로 안의 숫자와 섞이지 않게
 *  메시지 끝에 붙은 것만 읽는다. */
export function osErrorCode(message: string): number | null {
  const match = /\(os error (\d+)\)\s*$/.exec(message);
  return match ? Number(match[1]) : null;
}

/** 이미 같은 이름이 있음: ERROR_FILE_EXISTS(80), ERROR_ALREADY_EXISTS(183),
 *  비어 있지 않은 폴더 위로 이동(ERROR_DIR_NOT_EMPTY, 145). */
export function isAlreadyExistsError(message: string): boolean {
  const code = osErrorCode(message);
  return code === 80 || code === 183 || code === 145;
}

/** 대상이 없음: ERROR_FILE_NOT_FOUND(2), ERROR_PATH_NOT_FOUND(3), ERROR_INVALID_NAME(123),
 *  ERROR_DIRECTORY(267, 폴더가 아님). */
export function isNotFoundError(message: string): boolean {
  const code = osErrorCode(message);
  return code === 2 || code === 3 || code === 123 || code === 267;
}

/** 다른 프로그램이 열고 있음: ERROR_SHARING_VIOLATION(32), ERROR_LOCK_VIOLATION(33). */
export function isInUseError(message: string): boolean {
  const code = osErrorCode(message);
  return code === 32 || code === 33;
}

/** 이름 바꾸기 실패 안내. 흔한 OS 오류는 한국어로, 나머지는 Rust 접두어를 뗀 OS 메시지로. */
export function renameErrorMessage(name: string, message: string): string {
  const code = osErrorCode(message);
  if (isInUseError(message)) return `'${name}' 항목을 다른 프로그램에서 사용 중이라 이름을 바꿀 수 없습니다. 해당 프로그램을 닫고 다시 시도해 주세요.`;
  if (code === 5) return `'${name}' 항목의 이름을 바꿀 권한이 없습니다. 읽기 전용이거나 관리자 권한이 필요한 위치일 수 있습니다.`;
  const detail = message.replace(/^Rename error '.*?' -> '.*?':\s*/s, '');
  return `이름을 바꾸지 못했습니다: ${detail}`;
}
