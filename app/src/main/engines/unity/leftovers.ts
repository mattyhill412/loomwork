// project-contract (v0.9.6): files 0.9.5 (Greenlight Studio) wrote into a project under the old name and was meant to
// delete again. A run that crashed can leave one behind; the next run removes it, but only if it's still ours.
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { LEGACY_PRODUCT_NAME, LEGACY_PRODUCT_SLUG, PRODUCT_SLUG } from "@shared/wave14";

/** The temporary editor scripts 0.9.5 wrote, and the first line each one started with. */
export const LEGACY_EDITOR_SCRIPTS = {
  build: { path: join("Assets", "Editor", "GreenlightBuild.cs"), header: `// Written by ${LEGACY_PRODUCT_NAME} for one player build` },
  export: { path: join("Assets", "Editor", "GreenlightAssetExport.cs"), header: `// Written by ${LEGACY_PRODUCT_NAME} for one model export` },
} as const;

/**
 * Removes a leftover old editor script (and its .meta) when its first line is the one 0.9.5 wrote. A file at that path
 * with anything else in it is the user's and stays. Returns whether it removed something. Never throws.
 */
export async function removeLeftoverScript(projectPath: string, script: { path: string; header: string }): Promise<boolean> {
  const file = join(projectPath, script.path);
  if (!existsSync(file)) return false;
  try {
    if (!(await readFile(file, "utf8")).startsWith(script.header)) return false;
    await rm(file, { force: true });
    await rm(`${file}.meta`, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** The Logs/ file prefix Loomwork writes, and 0.9.5's, which is still read. */
export const LOG_PREFIX = `${PRODUCT_SLUG}-`;
export const LEGACY_LOG_PREFIX = `${LEGACY_PRODUCT_SLUG}-`;
/** Matches a Unity log either name wrote (`Logs/loomwork-*.log` or `Logs/greenlight-*.log`). */
export const UNITY_LOG_NAME = new RegExp(`^(?:${PRODUCT_SLUG}|${LEGACY_PRODUCT_SLUG})-.*\\.log$`, "i");
