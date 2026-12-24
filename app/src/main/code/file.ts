// Reading one code file safely: the path must stay inside the project and be a file the Code view shows.
import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { languageOf } from "./tree";

export const MAX_FILE_BYTES = 1024 * 1024;

export class UnsafePathError extends Error {
  constructor() {
    super("That file isn't part of this project.");
  }
}

/** Normalises a project-relative path ("a\\b" → "a/b"), or throws UnsafePathError for anything that could escape. */
export function normaliseRelPath(relPath: unknown): string {
  if (typeof relPath !== "string") throw new UnsafePathError();
  const p = relPath.trim().replace(/\\/g, "/");
  if (!p || p.includes("\0")) throw new UnsafePathError();
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p) || isAbsolute(relPath)) throw new UnsafePathError();
  const parts = p.split("/");
  if (parts.some((s) => s === ".." || s === "." || s === "")) throw new UnsafePathError();
  return parts.join("/");
}

const inside = (root: string, abs: string): boolean => {
  const r = relative(root, abs);
  return r !== "" && !r.startsWith("..") && !isAbsolute(r) && !r.split(sep).includes("..");
};

/**
 * The absolute path for a project-relative code file. Rejects `..`, absolute paths, files the Code view doesn't
 * show, and links that point outside the project.
 */
export async function resolveCodePath(root: string, relPath: unknown): Promise<{ rel: string; abs: string; language: string }> {
  const rel = normaliseRelPath(relPath);
  const language = languageOf(rel);
  if (!language) throw new UnsafePathError();
  const base = resolve(root);
  const abs = resolve(base, rel);
  if (!inside(base, abs)) throw new UnsafePathError();
  let real: string;
  let realBase: string;
  try {
    [real, realBase] = await Promise.all([realpath(abs), realpath(base)]);
  } catch {
    throw new Error("That file isn't there any more. It may have been moved or deleted.");
  }
  if (!inside(realBase, real)) throw new UnsafePathError();
  return { rel, abs: real, language };
}

/** Reads up to `max` bytes as UTF-8, without a BOM. When cut, it ends at the last whole line. */
export async function readText(abs: string, max = MAX_FILE_BYTES): Promise<{ text: string; truncated: boolean; size: number; mtimeMs: number }> {
  const fh = await open(abs, "r");
  try {
    const st = await fh.stat();
    const want = Math.min(st.size, max);
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await fh.read(buf, got, want - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    const truncated = st.size > max;
    let text = new TextDecoder("utf-8").decode(buf.subarray(0, got));
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    if (truncated) {
      const nl = text.lastIndexOf("\n");
      if (nl > 0) text = text.slice(0, nl + 1);
    }
    return { text, truncated, size: st.size, mtimeMs: st.mtimeMs };
  } finally {
    await fh.close();
  }
}
