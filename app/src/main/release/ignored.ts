// Paths the Release check ignores when deciding "dev has uncommitted changes" (files kept uncommitted on purpose).
// Safe because a push sends commits only: uncommitted files can never be part of a release.
import type { Store } from "../store";

export const ignoredPathsKey = (projectId: string): string => `release.ignoredPaths.${projectId}`;

/** One project-relative path with forward slashes. A trailing "/" means "everything in this folder". Throws on absolute paths and "..". */
export function normaliseIgnoredPath(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Each ignored path must be text.");
  let p = raw.trim().replace(/\\/g, "/");
  if (!p) throw new Error("An ignored path can't be empty.");
  if (p.startsWith("/") || /^[a-z]:/i.test(p)) throw new Error(`"${raw}" is a full path. Use a path inside the project, like Desc/v1.`);
  const folder = p.endsWith("/");
  const parts = p.split("/").filter((s) => s && s !== ".");
  if (parts.includes("..")) throw new Error(`"${raw}" points outside the project.`);
  if (parts.length === 0) throw new Error(`"${raw}" isn't a file or folder in the project.`);
  p = parts.join("/");
  return folder ? `${p}/` : p;
}

/** Normalises and dedupes (first one wins, order kept). Throws if any path is refused. */
export function normaliseIgnoredPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error("Ignored paths must be a list.");
  return [...new Set(raw.map(normaliseIgnoredPath))];
}

/** True when `path` (project-relative, forward slashes) is ignored by one of `ignored`. */
export function isIgnoredPath(path: string, ignored: readonly string[]): boolean {
  const p = path.replace(/\\/g, "/");
  return ignored.some((i) => (i.endsWith("/") ? p.startsWith(i) : p === i));
}

export interface IgnoredPaths {
  get(projectId: string): string[];
  set(projectId: string, paths: unknown): string[];
}

export function ignoredPathsRepo(store: Pick<Store, "settings">): IgnoredPaths {
  return {
    get(projectId) {
      const v = store.settings.get<unknown>(ignoredPathsKey(projectId));
      if (!Array.isArray(v)) return [];
      return v.filter((x): x is string => typeof x === "string");
    },
    set(projectId, paths) {
      const clean = normaliseIgnoredPaths(paths);
      store.settings.set(ignoredPathsKey(projectId), clean);
      return clean;
    },
  };
}
