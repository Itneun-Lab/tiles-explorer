/** Which documents ask before they are drawn.
 *
 *  Measured in a 4 GB VM (docs/v2-upgrade.md, 2026-12-11): what freezes a viewer is the amount of
 *  content, not the file size. A docx is laid out whole by docx-preview, so its body text decides:
 *  8.5 MB of `word/document.xml` (1,451 pages) froze the window for 5.4 s, 85 MB ran out of memory.
 *  A deck is drawn in windows, but 23,000 slides still froze for 7 s and took 2 GB. Pictures cost
 *  little, so a 200 MB file of pictures opens without asking. Both figures come from the ZIP's own
 *  directory, without unpacking anything. */

export const DOCX_BODY_LIMIT_BYTES = 5 * 1024 * 1024;
export const PPTX_SLIDE_LIMIT = 5000;

export interface ZipEntry {
  name: string;
  /** Uncompressed size. */
  size: number;
}

/** The entries listed in a ZIP's central directory, or null when the bytes are not a readable ZIP. */
export function zipEntries(bytes: Uint8Array): ZipEntry[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const u64 = (at: number) => u32(at) + u32(at + 4) * 0x100000000;
  // The end record sits in the last 22 bytes plus a comment of at most 65,535 bytes.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (u32(at) === 0x06054b50) { end = at; break; }
  }
  if (end < 0) return null;
  let count = u16(end + 10);
  let offset = u32(end + 16);
  // ZIP64: the real figures are in the ZIP64 end record its locator points at.
  if ((count === 0xffff || offset === 0xffffffff) && end >= 20 && u32(end - 20) === 0x07064b50) {
    const record = u64(end - 12);
    if (record + 56 > bytes.length || u32(record) !== 0x06064b50) return null;
    count = u64(record + 32);
    offset = u64(record + 48);
  }
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let i = 0, at = offset; i < count; i++) {
    if (at + 46 > bytes.length || u32(at) !== 0x02014b50) return null;
    const nameLength = u16(at + 28), extraLength = u16(at + 30), commentLength = u16(at + 32);
    if (at + 46 + nameLength + extraLength > bytes.length) return null;
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    let size = u32(at + 24);
    if (size === 0xffffffff) {
      // The ZIP64 extra field starts with the uncompressed size when that field overflowed.
      for (let x = at + 46 + nameLength; x + 4 <= at + 46 + nameLength + extraLength;) {
        const id = u16(x), length = u16(x + 2);
        if (id === 0x0001 && length >= 8) { size = u64(x + 4); break; }
        x += 4 + length;
      }
    }
    entries.push({ name, size });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

export interface LargeDocument {
  /** Short line for the card title, e.g. "본문 8.5MB". */
  title: string;
  /** Why it may be slow. */
  detail: string;
}

/** A docx whose body text is over the limit, or null (also for a file that is not a readable ZIP). */
export function largeDocx(bytes: Uint8Array): LargeDocument | null {
  // Word names the main part word/document.xml; files saved through some services use document2.xml.
  const body = zipEntries(bytes)?.filter(entry => /^word\/document\d*\.xml$/.test(entry.name))
    .reduce<ZipEntry | null>((largest, entry) => (largest && largest.size >= entry.size ? largest : entry), null);
  if (!body || !(body.size > DOCX_BODY_LIMIT_BYTES)) return null;
  return {
    title: `본문 ${megabytes(body.size)}`,
    detail: "글이 많은 문서는 모든 쪽을 한 번에 그려서, 여는 동안 앱이 멈추고 메모리를 많이 쓸 수 있어요.",
  };
}

/** A deck with more slides than the limit, or null. */
export function largePptx(bytes: Uint8Array): LargeDocument | null {
  const slides = zipEntries(bytes)?.filter(entry => /^ppt\/slides\/slide\d+\.xml$/.test(entry.name)).length ?? 0;
  if (!(slides > PPTX_SLIDE_LIMIT)) return null;
  return {
    title: `슬라이드 ${slides.toLocaleString("ko-KR")}장`,
    detail: "슬라이드가 아주 많으면 여는 동안 앱이 멈추고 메모리를 많이 쓸 수 있어요.",
  };
}
