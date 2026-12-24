// new-project (Wave 12): "+ New project…" in the project switcher. Wires the real machine for the app.
import { BrowserWindow, dialog, ipcMain, app } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store";
import { enginePacks } from "../engines";
import { defaultUnityGate } from "../engines/unity/gate";
import { createTimeoutMs } from "../engines/unity/guard";
import { defaultGitDirs } from "../engines/unity/run";
import { listInstalledEditors, listTemplates } from "./editors";
import { createNewProjectService, type NewProjectService } from "./service";
import { registerNewProjectIpc } from "./ipc";

export { createNewProjectService, LAST_LOCATION_KEY, DEFAULT_FOLDER, FIRST_COMMIT, RULES_COMMIT } from "./service";
export type { NewProjectDeps, NewProjectService } from "./service";
export { registerNewProjectIpc } from "./ipc";
export { compareUnityVersions, listInstalledEditors, listTemplates, orderEditors, templateLabel } from "./editors";

/** Registers newProject:* against the real Unity editors, git and the app's store. */
export function registerAppNewProject(store: Store): NewProjectService {
  const service = createNewProjectService({
    store,
    packs: enginePacks,
    listEditors: () => listInstalledEditors(),
    listTemplates,
    gate: defaultUnityGate,
    gitDirs: defaultGitDirs(),
    documentsDir: app.getPath("documents"),
    logsDir: join(app.getPath("userData"), "logs"),
    timeoutMs: () => createTimeoutMs((k) => store.settings.get(k)),
  });
  registerNewProjectIpc(ipcMain, service, BrowserWindow, async (event, defaultPath) => {
    const sender = (event as { sender?: Electron.WebContents } | null)?.sender;
    const win = sender ? BrowserWindow.fromWebContents(sender) : null;
    const options: Electron.OpenDialogOptions = {
      title: "Where should the project go?",
      properties: ["openDirectory", "createDirectory"],
      ...(existsSync(defaultPath) ? { defaultPath } : {}),
    };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });
  return service;
}
