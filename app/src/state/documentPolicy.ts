// Initial conservative limits; tune by measuring real files rather than claiming a memory cap.
export const DOCUMENT_LIMITS = { xlsx: 32 * 1024 * 1024, sqlite: 64 * 1024 * 1024 } as const;
export function needsDocumentProcess(kind: "xlsx" | "sqlite", bytes: number): boolean {
  return bytes >= DOCUMENT_LIMITS[kind];
}
