/** How the viewer gets an archive's file list.
 *
 *  The ZIP family is listed in Rust (`list_archive`) from the archive's own
 *  index, so its size does not matter and none of its contents reach the page.
 *  Other formats (7z, RAR, TAR, gz…) are read by libarchive.js, which needs the
 *  whole file in memory — several copies of it on the way from disk to the
 *  worker. That path runs only for a file whose size is known and within
 *  WHOLE_FILE_LIMIT_BYTES; an 800 MB archive used to freeze the whole app. */

export const WHOLE_FILE_LIMIT_BYTES = 200 * 1024 * 1024;

export interface Entry {
  name: string;
  size: number;
  isDir: boolean;
  lastModified: number;
}

export interface Listing {
  entries: Entry[];
  encrypted: boolean;
}

export interface NativeEntry {
  name: string;
  size: number;
  isDir: boolean;
  encrypted: boolean;
  /** Local time stored in the archive: [year, month, day, hour, minute, second]. */
  modified: number[] | null;
}

export type NativeListing =
  | { kind: "listed"; format: string; entries: NativeEntry[] }
  | { kind: "unlisted"; size: number };

export interface ListingDeps {
  invoke: (command: "list_archive", args: { path: string }) => Promise<NativeListing>;
  /** Loads the whole file into memory and lists it (libarchive.js). */
  readWhole: (path: string) => Promise<Listing>;
  log?: (stage: string) => void;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export class ArchiveTooLargeError extends Error {
  constructor(readonly size: number) {
    super(`압축 파일이 커서(${megabytes(size)}) 뷰어에서 목록을 읽지 않았습니다. ZIP은 크기와 상관없이 볼 수 있지만, 7z·RAR·TAR 같은 형식은 파일 전체를 메모리에 올려야 해서 ${megabytes(WHOLE_FILE_LIMIT_BYTES)}까지만 엽니다.`);
    this.name = "ArchiveTooLargeError";
  }
}

export function sortEntries(list: Entry[]): Entry[] {
  return list.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name, "ko")));
}

export function fromNative(entries: NativeEntry[]): Listing {
  return {
    encrypted: entries.some(entry => entry.encrypted),
    entries: sortEntries(entries.map(entry => {
      const t = entry.modified;
      return {
        name: entry.name,
        size: entry.size,
        isDir: entry.isDir,
        lastModified: t && t.length === 6 ? new Date(t[0], t[1] - 1, t[2], t[3], t[4], t[5]).getTime() : 0,
      };
    })),
  };
}

/** Never loads a file whole unless Rust said what it is and how big it is. */
export async function loadListing(path: string, deps: ListingDeps): Promise<Listing> {
  deps.log?.("목록 읽기");
  const native = await deps.invoke("list_archive", { path });
  if (native.kind === "listed") return fromNative(native.entries);
  if (native.kind !== "unlisted" || typeof native.size !== "number" || !Number.isFinite(native.size)) {
    throw new Error("압축 파일의 크기를 알 수 없어 읽지 않았습니다.");
  }
  if (native.size > WHOLE_FILE_LIMIT_BYTES) throw new ArchiveTooLargeError(native.size);
  return deps.readWhole(path);
}
