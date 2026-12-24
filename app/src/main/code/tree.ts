// The project's own code and text files: one async walk of Assets/ (plus top-level docs), skipping Unity's caches.
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { CodeFileInfo } from "@shared/wave6";
import { PRODUCT_NAME } from "@shared/wave14";

/** Extension (lower case, no dot) → language id sent to the renderer. */
export const LANGUAGES: Readonly<Record<string, string>> = {
  cs: "csharp",
  shader: "shader",
  hlsl: "shader",
  compute: "shader",
  cginc: "shader",
  uss: "css",
  uxml: "xml",
  json: "json",
  asmdef: "json",
  inputactions: "json",
  md: "markdown",
  txt: "text",
  yml: "yaml",
  yaml: "yaml",
};

/** Folder names never walked into, at any depth (compared case-insensitively). */
export const SKIP_DIRS: ReadonlySet<string> = new Set(["library", "temp", "logs", "obj", "packages", "node_modules", ".git", "usersettings"]);

/** Top-level folders besides Assets/ that hold the project's own docs. */
export const DOC_DIRS: readonly string[] = ["docs", "Docs", "Documentation"];

export const DEFAULT_FILE_LIMIT = 20_000;

export function extOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** The language for a path, or null if it isn't a file the Code view shows. */
export function languageOf(path: string): string | null {
  return LANGUAGES[extOf(path)] ?? null;
}

/** Skipped: the caches above, hidden folders (".x") and Unity's hidden "x~" folders. */
export function isSkippedDir(name: string): boolean {
  return SKIP_DIRS.has(name.toLowerCase()) || name.startsWith(".") || name.endsWith("~");
}

export interface WalkResult {
  files: CodeFileInfo[];
  truncated: boolean;
}

/**
 * Lists code files under `root`: everything under Assets/ and the doc folders, plus code files sitting at the top
 * level (README.md and friends). Paths are project-relative with forward slashes, sorted. Unreadable folders are
 * skipped rather than failing the whole walk.
 */
export async function walkCode(root: string, limit = DEFAULT_FILE_LIMIT): Promise<WalkResult> {
  const files: CodeFileInfo[] = [];
  let truncated = false;

  const addFile = async (rel: string): Promise<void> => {
    const language = languageOf(rel);
    if (!language || rel.slice(rel.lastIndexOf("/") + 1).startsWith(".")) return; // no hidden files (.mcp.json)
    if (files.length >= limit) {
      truncated = true;
      return;
    }
    let sizeBytes = 0;
    try {
      sizeBytes = (await stat(join(root, rel))).size;
    } catch {
      return;
    }
    if (files.length >= limit) {
      truncated = true;
      return;
    }
    files.push({ path: rel, sizeBytes, language });
  };

  const walkDir = async (rel: string): Promise<void> => {
    if (truncated) return;
    let entries;
    try {
      entries = await readdir(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    const jobs: Promise<void>[] = [];
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!isSkippedDir(e.name)) jobs.push(walkDir(child));
      } else if (e.isFile()) {
        jobs.push(addFile(child));
      }
    }
    await Promise.all(jobs);
  };

  let top;
  try {
    top = await readdir(root, { withFileTypes: true });
  } catch {
    throw new Error(`${PRODUCT_NAME} couldn't open this project's folder. Check that it still exists.`);
  }
  const jobs: Promise<void>[] = [];
  for (const e of top) {
    if (e.isFile()) jobs.push(addFile(e.name));
    else if (e.isDirectory() && (e.name === "Assets" || DOC_DIRS.includes(e.name))) jobs.push(walkDir(e.name));
  }
  await Promise.all(jobs);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, truncated };
}
