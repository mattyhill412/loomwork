// Installed Unity editors and the project templates they ship with, for the New project dialog.
// Uses the same places findEditor looks (Unity Hub's settings, then its editor folders).
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { NewProjectEditor, NewProjectTemplate } from "@shared/wave12";
import { DEFAULT_EDITOR_ROOTS, readHubEditors } from "../engines/unity/editor";

const exeAt = (location: string): string => (/\.exe$/i.test(location) ? location : join(location, "Unity.exe"));

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)([abfp])(\d+)/;
const STAGE: Record<string, number> = { a: 0, b: 1, f: 2, p: 3 };

/** Compares Unity versions like "6000.2.1f1" (newer is larger). Unparseable ones sort last. */
export function compareUnityVersions(a: string, b: string): number {
  const ma = VERSION_RE.exec(a);
  const mb = VERSION_RE.exec(b);
  if (!ma || !mb) return ma ? 1 : mb ? -1 : a.localeCompare(b);
  const na = [+ma[1]!, +ma[2]!, +ma[3]!, STAGE[ma[4]!]!, +ma[5]!];
  const nb = [+mb[1]!, +mb[2]!, +mb[3]!, STAGE[mb[4]!]!, +mb[5]!];
  for (let i = 0; i < na.length; i++) if (na[i] !== nb[i]) return na[i]! - nb[i]!;
  return 0;
}

/** Every installed editor: the ones Unity Hub lists, then `<root>\<version>\Editor\Unity.exe` in each root. One per version. */
export async function listInstalledEditors(
  roots: string[] = DEFAULT_EDITOR_ROOTS,
  appData: string | undefined = process.env["APPDATA"],
): Promise<NewProjectEditor[]> {
  const found = new Map<string, NewProjectEditor>();
  const hub = await readHubEditors(appData);
  for (const e of hub.editors) {
    const exe = exeAt(e.path);
    if (!found.has(e.version) && existsSync(exe)) found.set(e.version, { version: e.version, path: exe });
  }
  for (const root of [...hub.roots, ...roots]) {
    let names: string[];
    try {
      names = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      continue;
    }
    for (const version of names) {
      const exe = join(root, version, "Editor", "Unity.exe");
      if (!found.has(version) && existsSync(exe)) found.set(version, { version, path: exe });
    }
  }
  return [...found.values()];
}

/**
 * The dialog's order: the version your projects already use first (the most used one if several), then the newest
 * 6000.x, then the rest newest first.
 */
export function orderEditors(editors: NewProjectEditor[], projectVersions: (string | null)[]): NewProjectEditor[] {
  const uses = new Map<string, number>();
  for (const v of projectVersions) if (v) uses.set(v, (uses.get(v) ?? 0) + 1);
  const rank = (e: NewProjectEditor): number => (uses.has(e.version) ? 0 : e.version.startsWith("6000.") ? 1 : 2);
  return [...editors].sort(
    (a, b) => rank(a) - rank(b) || (uses.get(b.version) ?? 0) - (uses.get(a.version) ?? 0) || compareUnityVersions(b.version, a.version),
  );
}

/** Where an editor keeps its bundled templates (`com.unity.template.*.tgz`). */
export const templatesDir = (editorExe: string): string => join(dirname(editorExe), "Data", "Resources", "PackageManager", "ProjectTemplates");

export const EMPTY_TEMPLATE: NewProjectTemplate = { id: null, label: "Empty project (Unity's defaults)" };

/** A friendly name for a template file, e.g. com.unity.template.urp-blank-17.2.6.tgz → "3D (URP)". */
export function templateLabel(file: string): string {
  const name = file.replace(/\.tgz$/i, "").replace(/^com\.unity\.template\./i, "").replace(/-\d+(\.\d+)*(-[\w.]+)?$/, "");
  if (/urp|universal/i.test(name)) return /2d/i.test(name) ? "2D (URP)" : "3D (URP)";
  if (/hdrp|high-definition/i.test(name)) return "3D (HDRP)";
  if (/^3d$/i.test(name)) return "3D (Built-in)";
  if (/2d/i.test(name)) return "2D";
  return name.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** The editor's templates, 3D (URP) first, with "Empty project" last. Always at least the empty one. */
export async function listTemplates(editorExe: string): Promise<NewProjectTemplate[]> {
  let files: string[] = [];
  try {
    files = (await readdir(templatesDir(editorExe))).filter((f) => /^com\.unity\.template\..+\.tgz$/i.test(f));
  } catch {
    // no templates folder: just the empty project
  }
  const seen = new Set<string>();
  const out: NewProjectTemplate[] = [];
  for (const f of files.sort()) {
    const label = templateLabel(f);
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({ id: join(templatesDir(editorExe), f), label });
  }
  out.sort((a, b) => (a.label === "3D (URP)" ? -1 : b.label === "3D (URP)" ? 1 : a.label.localeCompare(b.label)));
  return [...out, EMPTY_TEMPLATE];
}
