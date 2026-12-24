// github:* IPC. No electron import, so it can be tested with fakes; main/index.ts passes the real pieces.
import { GithubChannels, type ReleaseWatch } from "@shared/wave12";
import { git as realGit, type GitClient } from "../git";
import type { Store } from "../store";
import type { ReleaseRecord } from "@shared/release";
import { releasesKey } from "../release/release";
import { locateGh, type GhCommand } from "./gh";
import { createReleaseWatch, type ReleaseWatchService } from "./watch";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} must be a non-empty string`);
  return v;
}

export function registerGithubIpc(ipc: IpcMainLike, svc: ReleaseWatchService): void {
  ipc.handle(GithubChannels.status, () => svc.status());
  ipc.handle(GithubChannels.watchGet, (_e, projectId: unknown, version: unknown) =>
    svc.get(str(projectId, "projectId"), version === undefined || version === null ? undefined : str(version, "version")),
  );
  ipc.handle(GithubChannels.watchStart, (_e, projectId: unknown, version: unknown) => svc.start(str(projectId, "projectId"), str(version, "version")));
  ipc.handle(GithubChannels.rerunFailed, (_e, projectId: unknown, version: unknown) => svc.rerunFailed(str(projectId, "projectId"), str(version, "version")));
}

/** One-liner for main/index.ts. Off under the smoke profile (GREENLIGHT_SMOKE=1): gh is never run. */
export function registerAppGithub(
  ipc: IpcMainLike,
  store: Pick<Store, "settings" | "projects">,
  opts: {
    windows: { getAllWindows(): WindowLike[] };
    env?: NodeJS.ProcessEnv;
    locate?: () => Promise<GhCommand | null>;
    git?: (repoPath: string) => GitClient;
  },
): ReleaseWatchService {
  const env = opts.env ?? process.env;
  const gitFor = opts.git ?? ((p: string) => realGit(p));
  const svc = createReleaseWatch({
    enabled: env["GREENLIGHT_SMOKE"] !== "1",
    locate: opts.locate ?? (() => locateGh()),
    settings: store.settings,
    async remoteUrl(projectId) {
      const p = store.projects.get(projectId);
      if (!p) return null;
      const r = await gitFor(p.path).exec(["config", "--get", "remote.origin.url"]);
      return r.code === 0 ? r.stdout.trim() || null : null;
    },
    pushed: (projectId, version) => (store.settings.get<ReleaseRecord[]>(releasesKey(projectId)) ?? []).some((r) => r.version === version),
    emit: (w: ReleaseWatch) => {
      for (const win of opts.windows.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(GithubChannels.watchUpdate, w);
    },
  });
  registerGithubIpc(ipc, svc);
  void svc.resume();
  return svc;
}
