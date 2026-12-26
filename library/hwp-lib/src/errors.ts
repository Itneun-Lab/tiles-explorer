// Pure message mapping (no imports): the regression suite loads this file directly.

export interface HwpLoadError {
  /** What the user reads. */
  message: string;
  /** The parser's own text, kept for a tooltip and a small second line. */
  detail: string;
}

/** Turn the parser's or the loader's raw error text into a sentence a reader can act on. */
export function describeHwpError(raw: string): HwpLoadError {
  const detail = raw.trim();
  let message = "문서를 열 수 없습니다. 파일이 손상되었거나 지원하지 않는 형식일 수 있습니다.";
  if (/암호화된 문서|암호가 걸린|password|encrypt/i.test(detail)) {
    message = "암호로 보호된 문서는 열 수 없습니다. 한글에서 암호를 해제해 다시 저장한 뒤 열어 주세요.";
  } else if (/UNSUPPORTED_FILE_FORMAT|지원하지 않는 포맷|알 수 없는 파일 형식/.test(detail)) {
    message = "지원하지 않는 파일 형식입니다. HWP 5.0, HWPX, 일부 HWP 3.0 문서만 열 수 있습니다.";
  } else if (/UTF-8 변환 실패|invalid utf-8|corrupt deflate stream/i.test(detail)) {
    // What an encrypted HWPX or HWP 3.0 file looks like to the parser: its parts are not readable.
    message = "문서 내용을 읽을 수 없습니다. 암호로 보호되었거나 손상된 파일일 수 있습니다.";
  } else if (/^HTTP \d+|Failed to fetch|NetworkError|Load failed/i.test(detail)) {
    message = "파일을 불러오지 못했습니다. 파일이 옮겨졌거나 삭제되었는지 확인해 주세요.";
  }
  return { message, detail };
}
