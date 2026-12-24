// Thumbnails for the asset list, kept in memory for the session. Only rows on screen ask for one, and a row that
// scrolls away before its turn takes its request back. Finished pictures are cached by the file's content, so an export
// that rewrites 500 unchanged models doesn't draw them again. The oldest are freed when the cache is over its budget.

/** Image formats Chromium can show in an <img>. */
export const BROWSER_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "bmp"]);
/** Files bigger than this get a kind icon instead of a thumbnail. */
export const THUMB_MAX_BYTES = 8 * 1024 * 1024;
/** What the cached pictures may hold together. The newest one always stays. */
export const THUMB_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHED = 1_000;

interface Picture {
  /** null: this content can't be drawn (so it isn't tried again). */
  url: string | null;
  bytes: number;
}

/** By content, least recently used first. */
const pictures = new Map<string, Picture>();
/** Which content a file version had: "project|path|stamp" → content key. */
const contentOf = new Map<string, string>();
let cachedBytes = 0;

function drop(key: string): void {
  const p = pictures.get(key);
  if (!p) return;
  pictures.delete(key);
  cachedBytes -= p.bytes;
  if (p.url?.startsWith("blob:")) URL.revokeObjectURL(p.url);
}

function store(key: string, url: string | null, bytes: number): void {
  drop(key);
  pictures.set(key, { url, bytes });
  cachedBytes += bytes;
  for (const old of [...pictures.keys()]) {
    if (old === key || (cachedBytes <= THUMB_CACHE_BYTES && pictures.size <= MAX_CACHED)) break;
    drop(old);
  }
}

function cached(version: string): Picture | undefined {
  const key = contentOf.get(version);
  const p = key === undefined ? undefined : pictures.get(key);
  if (key !== undefined && p) {
    pictures.delete(key); // back in as the most recently used
    pictures.set(key, p);
  }
  return p;
}

/** A quick 53-bit hash of the bytes. Not for security: it only tells one file's content from another's. */
export function contentHash(bytes: Uint8Array): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i++) {
    a = Math.imul(a ^ bytes[i], 2654435761);
    b = Math.imul(b ^ bytes[i], 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${bytes.length}-${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`;
}

export function blobUrl(bytes: Uint8Array, mime: string): string {
  return URL.createObjectURL(new Blob([bytes.slice()], { type: mime }));
}

interface Job {
  version: string;
  waiting: number;
  started: boolean;
  run: () => Promise<string | null>;
  promise: Promise<string | null>;
  settle: (url: string | null) => void;
}

/** Runs a few jobs at a time, in order; jobs nobody waits for any more are skipped. */
class Lane {
  private queue: Job[] = [];
  private active = 0;
  constructor(private readonly atOnce: number) {}
  add(job: Job): void {
    this.queue.push(job);
    this.next();
  }
  remove(job: Job): void {
    this.queue = this.queue.filter((j) => j !== job);
  }
  private next(): void {
    while (this.active < this.atOnce) {
      const job = this.queue.shift();
      if (!job) return;
      job.started = true;
      this.active++;
      void job
        .run()
        .catch(() => null)
        .then((url) => {
          this.active--;
          jobs.delete(job.version);
          job.settle(url);
          this.next();
        });
    }
  }
}

const jobs = new Map<string, Job>();
const images = new Lane(4);
const models = new Lane(1); // one offscreen renderer

export interface ThumbRequest {
  promise: Promise<string | null>;
  /** Call when the picture isn't wanted any more (the row scrolled away). */
  release: () => void;
}

export interface ThumbFile {
  projectId: string;
  path: string;
  ext: string;
  /** Changes when the file does (its modified time), so a new version is read again. */
  stamp: string;
}

async function make(f: ThumbFile, version: string, kind: "image" | "model"): Promise<string | null> {
  const file = await window.greenlight.assetsFile(f.projectId, f.path);
  if (!file.bytes) return null;
  const key = `${kind}|${contentHash(file.bytes)}`;
  contentOf.set(version, key);
  const hit = cached(version);
  if (hit) return hit.url;
  if (kind === "image") {
    const url = blobUrl(file.bytes, file.mime);
    store(key, url, file.bytes.length);
    return url;
  }
  // three.js loads only when a model thumbnail is first needed.
  const { renderModelThumb } = await import("./renderModelThumb");
  const url = await renderModelThumb(file.bytes, f.ext).catch(() => null);
  store(key, url, url ? url.length : 0);
  return url;
}

/** Asks for a thumbnail: a blob: URL for an image, a PNG data URL for a model, or null when there can't be one. */
export function requestThumb(kind: "image" | "model", f: ThumbFile): ThumbRequest {
  const version = `${f.projectId}|${kind}|${f.path}|${f.stamp}`;
  const hit = cached(version);
  if (hit) return { promise: Promise.resolve(hit.url), release: () => {} };
  const lane = kind === "image" ? images : models;
  let job = jobs.get(version);
  if (!job) {
    let settle!: (url: string | null) => void;
    const promise = new Promise<string | null>((r) => (settle = r));
    job = { version, waiting: 0, started: false, run: () => make(f, version, kind), promise, settle };
    jobs.set(version, job);
    lane.add(job);
  }
  const mine = job;
  mine.waiting++;
  let released = false;
  return {
    promise: mine.promise,
    release: () => {
      if (released) return;
      released = true;
      if (--mine.waiting > 0 || mine.started) return;
      lane.remove(mine);
      jobs.delete(version);
      mine.settle(null);
    },
  };
}

/** Reads a project's files again (after an export replaces its models). Pictures of unchanged content are kept. */
export function forgetThumbs(projectId: string): void {
  for (const version of [...contentOf.keys()]) if (version.startsWith(`${projectId}|`)) contentOf.delete(version);
}

/** Tests: empties everything. */
export function clearThumbs(): void {
  for (const key of [...pictures.keys()]) drop(key);
  contentOf.clear();
}

export const thumbCacheSize = (): { pictures: number; bytes: number } => ({ pictures: pictures.size, bytes: cachedBytes });
