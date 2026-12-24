// Finding the project's Unity version and the matching Unity.exe.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** Where Unity Hub installs editors by default. Each holds `<version>\Editor\Unity.exe`. */
export const DEFAULT_EDITOR_ROOTS = ["C:\\Program Files\\Unity\\Hub\\Editor"];

export const projectVersionFile = (projectPath: string): string => join(projectPath, "ProjectSettings", "ProjectVersion.txt");

/** True if the folder looks like a Unity project. */
export function isUnityProject(projectPath: string): boolean {
  return existsSync(projectVersionFile(projectPath));
}

/** Reads `m_EditorVersion` from ProjectSettings/ProjectVersion.txt, or null. */
export async function readEditorVersion(projectPath: string): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(projectVersionFile(projectPath), "utf8");
  } catch {
    return null;
  }
  const m = /^m_EditorVersion:\s*(\S+)\s*$/m.exec(text);
  return m ? m[1] : null;
}

/** What Unity Hub's own settings say about where editors are. */
export interface HubEditors {
  /** Editor folders (each holds `<version>\Editor\Unity.exe`), from `secondaryInstallPath.json`. */
  roots: string[];
  /** Editors Hub lists by location (`editors-v2.json` / `editors.json`), including ones added by hand. */
  editors: { version: string; path: string }[];
}

const readJson = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse((await readFile(file, "utf8")).replace(/^﻿/, "")) as unknown;
  } catch {
    return null;
  }
};

/** Pulls `{version, location}` entries out of an editors file (v2: `{data: [...]}`; v1: `{"<version>": {...}}`). */
function editorEntries(json: unknown): { version: string; path: string }[] {
  if (!json || typeof json !== "object") return [];
  const data = (json as { data?: unknown }).data;
  const items: unknown[] = Array.isArray(data) ? data : Array.isArray(json) ? json : Object.values(json);
  const out: { version: string; path: string }[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const { version, location } = item as { version?: unknown; location?: unknown };
    if (typeof version !== "string") continue;
    for (const loc of Array.isArray(location) ? location : [location]) {
      if (typeof loc === "string" && loc.trim()) out.push({ version, path: loc.trim() });
    }
  }
  return out;
}

/** Reads Unity Hub's settings under `%APPDATA%\UnityHub`. Missing or broken files are skipped. */
export async function readHubEditors(appData: string | undefined = process.env["APPDATA"]): Promise<HubEditors> {
  if (!appData) return { roots: [], editors: [] };
  const hub = join(appData, "UnityHub");
  const secondary = await readJson(join(hub, "secondaryInstallPath.json"));
  const roots = typeof secondary === "string" && secondary.trim() ? [secondary.trim()] : [];
  const editors = [
    ...editorEntries(await readJson(join(hub, "editors-v2.json"))),
    ...editorEntries(await readJson(join(hub, "editors.json"))),
  ];
  return { roots, editors };
}

/** A Hub location may be Unity.exe itself or its Editor folder. */
const exeAt = (location: string): string => (/\.exe$/i.test(location) ? location : join(location, "Unity.exe"));

/**
 * Looks for the project's editor. When `roots` includes Hub's default folder, Unity Hub's own settings are checked first:
 * editors it lists by location, then its custom install folder, then the roots in order.
 */
export async function findUnityEditor(
  projectPath: string,
  roots: string[] = DEFAULT_EDITOR_ROOTS,
  appData: string | undefined = process.env["APPDATA"],
): Promise<{ path: string; version: string } | null> {
  const version = await readEditorVersion(projectPath);
  if (!version) return null;
  let searchRoots = roots;
  if (roots.some((r) => DEFAULT_EDITOR_ROOTS.includes(r))) {
    const hub = await readHubEditors(appData);
    for (const e of hub.editors) {
      if (e.version === version && existsSync(exeAt(e.path))) return { path: exeAt(e.path), version };
    }
    searchRoots = [...hub.roots.filter((r) => !roots.includes(r)), ...roots];
  }
  for (const root of searchRoots) {
    const exe = join(root, version, "Editor", "Unity.exe");
    if (existsSync(exe)) return { path: exe, version };
  }
  return null;
}
