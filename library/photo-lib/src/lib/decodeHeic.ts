/**
 * HEIC/HEIF decode helper.
 *
 * Uses `heic2any` (libheif compiled to WASM, fully bundled — no CDN fetch at
 * runtime) to decode a HEIC/HEIF source URL to a JPEG object URL.
 *
 * - Results are cached by source URL so scrolling back through a filmstrip does
 *   not re-decode.
 * - Call `revokeAllHeicObjectUrls()` on component unmount or app teardown to
 *   release object URLs held in memory.
 * - Only the first image in a multi-image HEIC container is used for display.
 */

// heic2any(~1.3MB, libheif WASM 번들)는 HEIC/HEIF 를 실제로 디코드할 때만
// 동적 로드한다 — 일반 이미지 보기에는 포함되지 않도록.
type Heic2Any = (opts: { blob: Blob; toType?: string; quality?: number }) => Promise<Blob | Blob[]>;
let heic2anyPromise: Promise<Heic2Any> | null = null;
function loadHeic2Any(): Promise<Heic2Any> {
  if (!heic2anyPromise) {
    heic2anyPromise = import("heic2any").then((m) => m.default as unknown as Heic2Any);
  }
  return heic2anyPromise;
}

// path → object URL (already decoded). Map 은 삽입 순서를 유지하므로 상한 초과 시
// 가장 오래된 항목부터 버린다(아래 MAX_CACHED). 상한이 없으면 HEIC 가 많은
// 폴더를 훑을 때 디코드된 JPEG blob 을 전부 메모리에 붙들고 있게 된다.
const cache = new Map<string, string>();

/** 캐시에 유지할 디코드 결과 수. 필름스트립을 앞뒤로 오갈 때 재디코드가 없을
 *  만큼은 넉넉하되, 폴더 전체를 붙들지는 않는 선. */
const MAX_CACHED = 40;

// Track all created object URLs so we can revoke them in bulk.
const allObjectUrls = new Set<string>();

// 이 캐시를 쓰는 살아있는 뷰어 수. 캐시가 모듈 전역이라, 예전에는 뷰어 하나가
// 언마운트될 때 revokeAllHeicObjectUrls() 를 불러 **다른 패널이 보고 있던 HEIC
// 까지 전부 무효화**했다(호스트 앱은 PhotoViewer 를 여러 패널에 동시에 띄우고,
// key={pane.path} 라 경로만 바꿔도 언마운트가 일어난다). HeicImage 는 srcUrl 이
// 바뀔 때만 재디코드하므로 살아남은 패널의 이미지는 영구적으로 깨졌다.
// 마지막 뷰어가 사라질 때만 정리한다.
let liveConsumers = 0;

/** 뷰어 마운트 시 호출. */
export function acquireHeicCache(): void {
  liveConsumers += 1;
}

/** 뷰어 언마운트 시 호출 — 마지막 하나가 빠질 때만 실제로 revoke 한다. */
export function releaseHeicCache(): void {
  liveConsumers = Math.max(0, liveConsumers - 1);
  if (liveConsumers === 0) revokeAllHeicObjectUrls();
}

/**
 * Returns true when the path/URL has a .heic or .heif extension (case-insensitive).
 */
export function isHeicPath(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ext === "heic" || ext === "heif";
}

/**
 * Given a `convertFileSrc` URL for a HEIC/HEIF file, fetches and decodes it to
 * a JPEG object URL.  Results are cached by `srcUrl` — repeated calls with the
 * same URL return the cached object URL immediately.
 *
 * @throws if the network fetch or heic2any decode fails.
 */
export async function decodeHeicUrl(srcUrl: string): Promise<string> {
  const cached = cache.get(srcUrl);
  if (cached !== undefined) return cached;

  const response = await fetch(srcUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch HEIC file: ${response.status} ${response.statusText}`);
  }
  const blob = await response.blob();

  const heic2any = await loadHeic2Any();
  const result = await heic2any({ blob, toType: "image/jpeg", quality: 0.92 });

  // heic2any may return Blob | Blob[] depending on whether the container holds
  // multiple images (Live Photo bursts, etc.).  Take the first frame.
  const jpegBlob = Array.isArray(result) ? result[0] : result;

  if (!jpegBlob) {
    throw new Error("heic2any returned an empty result");
  }

  const objectUrl = URL.createObjectURL(jpegBlob);
  cache.set(srcUrl, objectUrl);
  allObjectUrls.add(objectUrl);

  // 상한 초과분은 오래된 것부터 정리(삽입 순서 = Map 순회 순서).
  while (cache.size > MAX_CACHED) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (oldestUrl) {
      URL.revokeObjectURL(oldestUrl);
      allObjectUrls.delete(oldestUrl);
    }
  }

  return objectUrl;
}

/**
 * Revokes the object URL for a specific source URL and removes it from the
 * cache.  Call this when an individual image is unmounted and you know the
 * path will not be visited again soon.
 */
export function revokeHeicObjectUrl(srcUrl: string): void {
  const objectUrl = cache.get(srcUrl);
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    cache.delete(srcUrl);
    allObjectUrls.delete(objectUrl);
  }
}

/**
 * Revokes ALL cached object URLs.  Call on app/component teardown to avoid
 * memory leaks.
 */
export function revokeAllHeicObjectUrls(): void {
  for (const objectUrl of allObjectUrls) {
    URL.revokeObjectURL(objectUrl);
  }
  allObjectUrls.clear();
  cache.clear();
}
