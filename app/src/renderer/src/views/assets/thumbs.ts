// Thumbnail caches, kept in memory for the session. Images become blob: URLs; models are rendered once, one at a time,
// by a single offscreen three.js renderer and kept as small PNG data URLs.

/** Image formats Chromium can show in an <img>. */
export const BROWSER_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "bmp"]);
/** Files bigger than this get a kind icon instead of a thumbnail. */
export const THUMB_MAX_BYTES = 8 * 1024 * 1024;
const MAX_CACHED = 400;

const cache = new Map<string, Promise<string | null>>();

function remember(key: string, p: Promise<string | null>): Promise<string | null> {
  cache.set(key, p);
  if (cache.size > MAX_CACHED) {
    const [oldKey, old] = cache.entries().next().value as [string, Promise<string | null>];
    cache.delete(oldKey);
    void old.then((u) => u?.startsWith("blob:") && URL.revokeObjectURL(u));
  }
  return p;
}

export function blobUrl(bytes: Uint8Array, mime: string): string {
  return URL.createObjectURL(new Blob([bytes.slice()], { type: mime }));
}

/** A blob: URL for an image asset (cached), or null when it can't be loaded. */
export function imageThumb(projectId: string, path: string): Promise<string | null> {
  const key = `img|${projectId}|${path}`;
  const hit = cache.get(key);
  if (hit) return hit;
  return remember(
    key,
    window.greenlight.assetsFile(projectId, path).then(
      (f) => (f.bytes ? blobUrl(f.bytes, f.mime) : null),
      () => null,
    ),
  );
}

let queue: Promise<unknown> = Promise.resolve();

async function renderModel(projectId: string, path: string, ext: string): Promise<string | null> {
  const f = await window.greenlight.assetsFile(projectId, path);
  if (!f.bytes) return null;
  // three.js loads only when a model thumbnail is first needed.
  const { renderModelThumb } = await import("./renderModelThumb");
  return renderModelThumb(f.bytes, ext);
}

/** A rendered PNG data URL for a model asset (cached, rendered one at a time), or null. */
export function modelThumb(projectId: string, path: string, ext: string): Promise<string | null> {
  const key = `model|${projectId}|${path}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const job = queue.then(() => renderModel(projectId, path, ext)).catch(() => null);
  queue = job;
  return remember(key, job);
}

/** Forgets a project's thumbnails (after an export replaces its models). */
export function forgetThumbs(projectId: string): void {
  for (const [k, p] of [...cache]) {
    if (k.split("|")[1] !== projectId) continue;
    cache.delete(k);
    void p.then((u) => u?.startsWith("blob:") && URL.revokeObjectURL(u));
  }
}
