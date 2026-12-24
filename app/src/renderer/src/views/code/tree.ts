// Pure helpers for the Code view's file list: folders, their order, and the name filter.
import type { CodeFileInfo } from "@shared/wave6";

export interface FolderGroup {
  /** Project-relative folder ("" for the project's top level). */
  dir: string;
  /** What the list shows for the folder. */
  label: string;
  files: CodeFileInfo[];
  /** Open by default (the game's own feature scripts). */
  open: boolean;
}

export const SCRIPTS_PREFIX = "Assets/_Project/Scripts/";

export const dirOf = (path: string): string => {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
};
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Feature scripts first, then the rest of the game's own folder, then other Assets, then docs and the top level. */
function rank(dir: string): number {
  if (dir.startsWith(SCRIPTS_PREFIX) || dir === SCRIPTS_PREFIX.slice(0, -1)) return 0;
  if (dir.startsWith("Assets/_Project")) return 1;
  if (dir === "Assets" || dir.startsWith("Assets/")) return 2;
  if (dir === "") return 4;
  return 3;
}

export function folderLabel(dir: string): string {
  if (dir === "") return "Project folder";
  if (dir.startsWith(SCRIPTS_PREFIX)) return dir.slice(SCRIPTS_PREFIX.length);
  return dir.startsWith("Assets/") ? dir.slice("Assets/".length) : dir;
}

export function groupByFolder(files: CodeFileInfo[]): FolderGroup[] {
  const by = new Map<string, CodeFileInfo[]>();
  for (const f of files) {
    const d = dirOf(f.path);
    const list = by.get(d);
    if (list) list.push(f);
    else by.set(d, [f]);
  }
  const groups = [...by.entries()].map(([dir, list]) => ({
    dir,
    label: folderLabel(dir),
    files: list.sort((a, b) => nameOf(a.path).localeCompare(nameOf(b.path))),
    open: rank(dir) === 0,
  }));
  return groups.sort((a, b) => rank(a.dir) - rank(b.dir) || a.dir.localeCompare(b.dir));
}

/**
 * Fuzzy match on the file name: the query's letters appear in order (case-insensitive), so "plctl" finds
 * PlayerController.cs. A query with a "/" also matches against the whole path.
 */
export function fuzzyMatch(query: string, path: string): boolean {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return true;
  const hay = (q.includes("/") ? path : nameOf(path)).toLowerCase();
  let i = 0;
  for (const ch of hay) {
    if (ch === q[i]) i++;
    if (i === q.length) return true;
  }
  return false;
}

export function filterFiles(files: CodeFileInfo[], query: string): CodeFileInfo[] {
  return query.trim() ? files.filter((f) => fuzzyMatch(query, f.path)) : files;
}
