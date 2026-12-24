import { readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ProjectEngine } from "@shared/ipc";
import { normalizeProjectPath } from "./repos";

export interface DetectedProject {
  name: string;
  path: string;
  engine: ProjectEngine;
  engineVersion: string | null;
}

/** Reads `m_EditorVersion` from a Unity `ProjectVersion.txt`. */
export function parseUnityVersion(text: string): string | null {
  const m = /^\s*m_EditorVersion:\s*(\S+)\s*$/m.exec(text);
  return m?.[1] ?? null;
}

/** Reads `productName` from a Unity `ProjectSettings.asset`. */
export function parseUnityProductName(text: string): string | null {
  const m = /^\s*productName:[ \t]*(.*?)\s*$/m.exec(text);
  let name = m?.[1]?.trim() ?? "";
  if (name.length >= 2 && /^(['"]).*\1$/.test(name)) name = name.slice(1, -1).trim();
  return name || null;
}

/** A folder name as a title: `pocket_orchard` → "Pocket Orchard". Leaves mixed-case words alone. */
export function titleFromFolder(folder: string): string {
  const words = folder.split(/[\s_\-.]+/).filter(Boolean);
  if (words.length === 0) return folder;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/** Recognises the engine of the project folder at `path`. Throws if the folder doesn't exist. */
export async function detectProject(path: string): Promise<DetectedProject> {
  const dir = normalizeProjectPath(path);
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`Not a folder: ${dir}`);
  const folderName = titleFromFolder(basename(dir) || dir);

  const unityFile = join(dir, "ProjectSettings", "ProjectVersion.txt");
  const unityText = await readFile(unityFile, "utf8").catch(() => null);
  if (unityText !== null) {
    const settings = await readFile(join(dir, "ProjectSettings", "ProjectSettings.asset"), "utf8").catch(() => null);
    const name = (settings !== null ? parseUnityProductName(settings) : null) ?? folderName;
    return { name, path: dir, engine: "unity", engineVersion: parseUnityVersion(unityText) };
  }
  return { name: folderName, path: dir, engine: "unknown", engineVersion: null };
}
