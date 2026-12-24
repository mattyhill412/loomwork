// Read-only scan of a Unity project's Assets folder: classify files, group them by part of the game, detect sprites from
// .meta files and read material colours from .mat YAML. Exported models (from the Unity export) are merged in from
// their manifest.
import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { AssetIndex, AssetInfo, AssetKind } from "@shared/wave6";
import { readManifest } from "../engines/unity/assetExport";

export const MAX_FILES = 20_000;

const KIND_BY_EXT: Record<string, AssetKind> = {
  fbx: "model", obj: "model", glb: "model", gltf: "model", blend: "model", dae: "model",
  png: "texture", jpg: "texture", jpeg: "texture", tga: "texture", psd: "texture", exr: "texture", bmp: "texture",
  mat: "material",
  wav: "audio", mp3: "audio", ogg: "audio", aif: "audio", aiff: "audio",
  prefab: "prefab",
  unity: "scene",
};

/** Code and text files: the Code view shows those, not this one. */
const SKIPPED_EXT = new Set(["meta", "cs", "shader", "hlsl", "cginc", "compute", "json", "md", "asmdef", "asmref", "uss", "uxml", "txt", "xml", "yaml", "yml", "dll", "pdb"]);

export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

/** The kind for a file name, or null when the file isn't an asset worth showing. */
export function classify(name: string): AssetKind | null {
  const ext = extOf(name);
  if (SKIPPED_EXT.has(ext)) return null;
  return KIND_BY_EXT[ext] ?? "other";
}

/** "frog_boss" -> "Frog Boss", "_Project" -> "Project", "UI" -> "UI". */
export function titleCase(s: string): string {
  const words = s.replace(/[_\-]+/g, " ").trim().split(/\s+/).filter(Boolean);
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || "Other";
}

/**
 * The part of the game an asset belongs to, from its path relative to Assets/:
 * the folder under _Project/Art/, else under _Project/, else under Assets/; "Other" for files with no folder.
 */
export function areaFor(relToAssets: string): string {
  const folders = relToAssets.split("/").slice(0, -1);
  if (folders[0] === "_Project") {
    if (folders[1] === "Art" && folders[2]) return titleCase(folders[2]);
    if (folders[1]) return titleCase(folders[1]);
    return "Other";
  }
  return folders[0] ? titleCase(folders[0]) : "Other";
}

/** A texture import is a sprite when its .meta says textureType 8 (Sprite) or spriteMode 1/2 (single/multiple). */
export function isSpriteMeta(meta: string): boolean {
  return /^\s*textureType:\s*8\s*$/m.test(meta) || /^\s*spriteMode:\s*[12]\s*$/m.test(meta);
}

export function metaGuid(meta: string): string | null {
  return /^\s*guid:\s*([0-9a-fA-F]{32})\s*$/m.exec(meta)?.[1].toLowerCase() ?? null;
}

export interface ParsedMaterial {
  /** "#rrggbb" */
  color?: string;
  textureGuid?: string;
}

const hex2 = (v: number): string =>
  Math.round(Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0)) * 255)
    .toString(16)
    .padStart(2, "0");

/** Pulls _BaseColor (else _Color) and the _BaseMap (else _MainTex) texture GUID out of a .mat file. */
export function parseMaterial(yaml: string): ParsedMaterial {
  const out: ParsedMaterial = {};
  const num = "(-?[\\d.]+(?:[eE][-+]?\\d+)?)";
  for (const prop of ["_BaseColor", "_Color"]) {
    const m = new RegExp(`^\\s*-\\s*${prop}:\\s*\\{\\s*r:\\s*${num},\\s*g:\\s*${num},\\s*b:\\s*${num}`, "m").exec(yaml);
    if (m) {
      out.color = `#${hex2(Number(m[1]))}${hex2(Number(m[2]))}${hex2(Number(m[3]))}`;
      break;
    }
  }
  for (const prop of ["_BaseMap", "_MainTex"]) {
    const m = new RegExp(`^\\s*-\\s*${prop}:\\s*\\r?\\n\\s*m_Texture:\\s*\\{[^}]*guid:\\s*([0-9a-fA-F]{32})`, "m").exec(yaml);
    if (m) {
      out.textureGuid = m[1].toLowerCase();
      break;
    }
  }
  return out;
}

const readText = async (p: string): Promise<string | null> => {
  try {
    return await readFile(p, "utf8");
  } catch {
    return null;
  }
};

const isDir = async (p: string): Promise<boolean> => {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
};

export interface ScanOptions {
  projectId: string;
  /** The project folder (holds Assets/). */
  projectRoot: string;
  /** Where exported models live (`<userData>/assets/<projectId>/export`), or null. */
  exportDir: string | null;
  maxFiles?: number;
  now?: () => Date;
}

/** Scans `<projectRoot>/Assets` (read-only) and merges in the exported models. */
export async function scanAssets(opts: ScanOptions): Promise<AssetIndex> {
  const max = opts.maxFiles ?? MAX_FILES;
  const assetsRoot = join(opts.projectRoot, "Assets");
  const hasAssetsFolder = await isDir(assetsRoot);
  const assets: AssetInfo[] = [];
  const textureByGuid = new Map<string, string>();
  const materials: { info: AssetInfo; guid?: string }[] = [];
  let files = 0;
  let truncated = false;

  async function walk(dir: string, rel: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (truncated) return;
      // Hidden folders and Unity's ignored "name~" folders.
      if (e.name.startsWith(".") || e.name.endsWith("~")) continue;
      const abs = join(dir, e.name);
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        await walk(abs, relPath);
        continue;
      }
      if (!e.isFile()) continue;
      const kind0 = classify(e.name);
      if (!kind0) continue;
      if (++files > max) {
        truncated = true;
        return;
      }
      let st;
      try {
        st = await stat(abs);
      } catch {
        continue;
      }
      let kind = kind0;
      const info: AssetInfo = {
        path: `Assets/${relPath}`,
        name: e.name.replace(/\.[^.]+$/, ""),
        ext: extOf(e.name),
        kind,
        sizeBytes: st.size,
        area: areaFor(relPath),
        modifiedAt: st.mtime.toISOString(),
        source: "file",
      };
      if (kind === "texture") {
        const meta = await readText(`${abs}.meta`);
        if (meta) {
          if (isSpriteMeta(meta)) kind = "sprite";
          const guid = metaGuid(meta);
          if (guid) textureByGuid.set(guid, info.path);
        }
        info.kind = kind;
      } else if (kind === "material") {
        const yaml = await readText(abs);
        const parsed = yaml ? parseMaterial(yaml) : {};
        if (parsed.color) info.color = parsed.color;
        materials.push({ info, guid: parsed.textureGuid });
      }
      assets.push(info);
    }
  }

  if (hasAssetsFolder) await walk(assetsRoot, "");
  for (const m of materials) {
    const tex = m.guid ? textureByGuid.get(m.guid) : undefined;
    if (tex) m.info.texture = tex;
  }

  if (opts.exportDir) assets.push(...(await exportedAssets(opts.exportDir)));

  const areas = [...new Set(assets.map((a) => a.area))].sort((a, b) => a.localeCompare(b));
  return {
    projectId: opts.projectId,
    root: opts.projectRoot,
    assets,
    areas,
    truncated,
    scannedAt: (opts.now?.() ?? new Date()).toISOString(),
    hasAssetsFolder,
  };
}

/** The exported models listed in `<exportDir>/manifest.json` whose files exist. */
export async function exportedAssets(exportDir: string): Promise<AssetInfo[]> {
  const manifest = await readManifest(exportDir);
  if (!manifest) return [];
  const out: AssetInfo[] = [];
  for (const m of manifest) {
    let st;
    try {
      st = await stat(join(exportDir, m.file));
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    out.push({
      path: `export/${m.file}`,
      name: m.name,
      ext: "glb",
      kind: "model",
      sizeBytes: st.size,
      area: titleCase(m.area),
      modifiedAt: st.mtime.toISOString(),
      source: "export",
      triangles: m.triangles,
      materialCount: m.materials,
      exportSource: m.source,
      ...(m.provider ? { provider: m.provider } : {}),
      ...(m.providerKey ? { providerKey: m.providerKey } : {}),
    });

  }
  return out;
}
