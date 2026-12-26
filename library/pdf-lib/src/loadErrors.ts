// Pure message mapping (no imports): the regression suite loads this file directly.

export interface PdfLoadError {
  /** What the user reads. */
  message: string;
  /** The renderer's own text, kept for a tooltip and a small second line. */
  detail: string;
  /** The file is encrypted and needs a password to open. */
  needsPassword: boolean;
}

/** Turn a pdf.js loading failure into a sentence a reader can act on. */
export function describePdfError(error: unknown): PdfLoadError {
  const source = (error ?? {}) as { name?: unknown; message?: unknown };
  const name = typeof source.name === "string" ? source.name : "";
  const text = typeof source.message === "string" ? source.message : String(error);
  const detail = name && !text.startsWith(name) ? `${name}: ${text}` : text;
  if (name === "PasswordException" || /PasswordException|No password given|Incorrect Password/i.test(detail)) {
    return { message: "암호로 보호된 PDF입니다. 이 뷰어는 암호가 걸린 PDF를 열 수 없습니다. 암호를 해제한 사본을 열어 주세요.", detail, needsPassword: true };
  }
  let message = "PDF를 열 수 없습니다.";
  if (name === "InvalidPDFException" || /Invalid PDF structure/i.test(detail)) {
    message = "PDF 파일이 아니거나 손상되어 열 수 없습니다.";
  } else if (name === "MissingPDFException" || name === "UnexpectedResponseException" || /Missing PDF|Unexpected server response|Failed to fetch/i.test(detail)) {
    message = "파일을 불러오지 못했습니다. 파일이 옮겨졌거나 삭제되었는지 확인해 주세요.";
  }
  return { message, detail, needsPassword: false };
}
