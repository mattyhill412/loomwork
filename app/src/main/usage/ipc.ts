// usage:* IPC. No electron import here, so it can be tested with fakes; main/index.ts passes the real ipcMain.
import { UsageChannels, type UsageRange, type UsageSettings, type UsageSummary } from "@shared/wave8";
import { UsagePlusChannels, type UsagePauseState } from "@shared/wave9";
import type { Store } from "../store";
import { claudeLogsDir } from "./logs";
import { createUsageService, type UsageService } from "./service";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

export function registerUsageIpc(ipc: IpcMainLike, api: UsageService): void {
  ipc.handle(UsageChannels.summary, () => api.usageSummary());
  ipc.handle(UsageChannels.report, (_e, range: unknown) => api.usageReport(range as UsageRange));
  ipc.handle(UsageChannels.rescan, () => api.usageRescan());
  ipc.handle(UsageChannels.settingsGet, () => api.usageSettingsGet());
  ipc.handle(UsageChannels.settingsSave, (_e, s: unknown) => {
    if (typeof s !== "object" || s === null) throw new Error("settings must be an object");
    return api.usageSettingsSave(s as UsageSettings);
  });
  // usage-plus
  ipc.handle(UsagePlusChannels.pause, () => api.usagePause());
  ipc.handle(UsagePlusChannels.forWave, (_e, projectId: unknown, waveN: unknown) => api.usageForWave(String(projectId), Number(waveN)));
}

export function windowsUsageSender(windows: { getAllWindows(): WindowLike[] }): (s: UsageSummary) => void {
  return (s) => {
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(UsageChannels.update, s);
  };
}

/**
 * One-liner for main/index.ts. Scanning is off under the smoke profile (GREENLIGHT_SMOKE=1) so smoke runs never read
 * the real ~/.claude; tags are still recorded.
 */
export function registerAppUsage(ipc: IpcMainLike, store: Store, opts: { windows: { getAllWindows(): WindowLike[] }; env?: NodeJS.ProcessEnv }): UsageService {
  const env = opts.env ?? process.env;
  const api = createUsageService({
    db: store.db,
    settings: store.settings,
    logsDir: env["GREENLIGHT_SMOKE"] === "1" ? null : claudeLogsDir(env),
    projectName: (id) => store.projects.get(id)?.name,
    emit: windowsUsageSender(opts.windows),
    emitPause: (s: UsagePauseState) => {
      for (const w of opts.windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(UsagePlusChannels.pauseUpdate, s);
    },
  });
  registerUsageIpc(ipc, api);
  api.start();
  return api;
}
