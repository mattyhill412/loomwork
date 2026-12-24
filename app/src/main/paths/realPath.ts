// Real paths, for comparing folders. On a Mac /var, /tmp and /etc are links into /private, and programs report the real
// path of the folder they run in, so comparing paths as written can miss a match.
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** The real path. For a path that doesn't exist (yet), its nearest existing parent's real path plus the rest. */
export function realPathOf(p: string): string {
  const abs = resolve(p);
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...rest);
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return abs;
      rest.unshift(basename(cur));
      cur = parent;
    }
  }
}
