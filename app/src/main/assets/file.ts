// Reading one asset for the renderer. Only paths inside <project>/Assets ("Assets/..."), the export folder ("export/...")
// or the change-preview folder ("preview/<workerId>/...") are allowed; anything else (.., absolute paths, other folders,
// links out) is refused.
import { realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { AssetFile } from "@shared/wave6";
import { extOf } from "./scan";

export const MAX_FILE_BYTES = 50 * 1024 * 1024;

export class AssetPathError extends Error {
  constructor(message = "That file isn't inside the project's Assets folder.") {
    super(message);
    this.name = "AssetPathError";
  }
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", bmp: "image/bmp", tga: "image/x-tga", psd: "image/vnd.adobe.photoshop",
  exr: "image/x-exr", glb: "model/gltf-binary", gltf: "model/gltf+json", obj: "model/obj", fbx: "application/octet-stream",
  wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", aif: "audio/aiff", aiff: "audio/aiff",
  mat: "text/plain", prefab: "text/plain", unity: "text/plain",
};

export const mimeFor = (path: string): string => MIME[extOf(path)] ?? "application/octet-stream";

const inside = (base: string, target: string): boolean => {
  const r = relative(base, target);
  return r !== "" && !r.startsWith("..") && !isAbsolute(r);
};

/**
 * The real path, or for a path that doesn't exist yet, its nearest existing ancestor's real path plus the rest.
 * Resolving only the missing path would leave 8.3 short names (C:\Users\RUNNER~1\...) in it while the existing
 * base gets the long form, so a missing file would wrongly look like it's outside the project.
 */
const real = (p: string): string => {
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
};

/**
 * Resolves a project-relative asset path to an absolute file path, or throws AssetPathError.
 * `previewDir` (`<assetsDir>/<projectId>/preview`) serves "preview/..." paths when given.
 */
export function resolveAssetPath(projectRoot: string, exportDir: string | null, relPath: unknown, previewDir: string | null = null): string {
  if (typeof relPath !== "string" || !relPath.trim()) throw new AssetPathError("No file was given.");
  if (relPath.includes("\0") || isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath) || relPath.startsWith("\\\\")) throw new AssetPathError();
  const parts = relPath.replace(/\\/g, "/").split("/");
  if (parts.some((p) => p === ".." || p === "." || p === "")) throw new AssetPathError();
  let base: string;
  if (parts[0] === "Assets") base = join(projectRoot, "Assets");
  else if (parts[0] === "export" && exportDir) base = exportDir;
  else if (parts[0] === "preview" && previewDir) base = previewDir;
  else throw new AssetPathError();
  const target = resolve(base, ...parts.slice(1));
  if (!inside(resolve(base), target)) throw new AssetPathError();
  // A link inside Assets that points elsewhere is refused too.
  if (!inside(real(base), real(target))) throw new AssetPathError();
  return target;
}

export async function readAssetFile(
  projectRoot: string,
  exportDir: string | null,
  relPath: string,
  maxBytes = MAX_FILE_BYTES,
  previewDir: string | null = null,
): Promise<AssetFile> {
  const abs = resolveAssetPath(projectRoot, exportDir, relPath, previewDir);

  let st;
  try {
    st = await stat(abs);
  } catch {
    throw new AssetPathError("That file doesn't exist any more. Refresh the list.");
  }
  if (!st.isFile()) throw new AssetPathError("That isn't a file.");
  const path = relPath.replace(/\\/g, "/");
  const base = { path, mime: mimeFor(path), sizeBytes: st.size };
  if (st.size > maxBytes) return { ...base, tooLarge: true };
  const buf = await readFile(abs);
  return { ...base, bytes: new Uint8Array(buf) };
}
