// crash-history: wiring. At startup, a leftover session marker means the last session ended unexpectedly; it's recorded
// (as a system crash when the Windows System log shows a restart near it). The marker is refreshed every minute and
// removed on a clean quit.
import { CRASH_HEARTBEAT_MS, CrashHistoryChannels } from "@shared/wave13";
import { readSystemRestarts, type WevtutilRunner } from "./eventLog";
import { createCrashHistory, matchCrash, type CrashHistory, type CrashSettings } from "./history";
import { createSessionMarker, type SessionMarker } from "./marker";

export { parseSystemEvents, readSystemRestarts, realWevtutil, WEVTUTIL_ARGS, type SystemRestartEvent, type WevtutilRunner } from "./eventLog";
export { createCrashHistory, matchCrash, type CrashHistory } from "./history";
export { createSessionMarker, SESSION_FILE, type SessionMarker } from "./marker";

export interface CrashWatchDeps {
  userData: string;
  settings: CrashSettings;
  now: () => Date;
  pid: number;
  platform: string;
  wevtutil: WevtutilRunner;
  setInterval?: (fn: () => void, ms: number) => { unref?: () => void } | unknown;
  clearInterval?: (t: unknown) => void;
}

export interface CrashWatch {
  history: CrashHistory;
  /** Resolves once a leftover marker (if any) has been recorded. */
  ready: Promise<void>;
  /** Clean quit: stop the heartbeat and remove the marker. */
  stop(): void;
}

export function startCrashWatch(deps: CrashWatchDeps): CrashWatch {
  const history = createCrashHistory({ settings: deps.settings, now: deps.now });
  // mac-core: crash history reads the Windows System log, so a Mac keeps no marker and records nothing.
  if (deps.platform === "darwin") return { history, ready: Promise.resolve(), stop() {} };
  const marker = createSessionMarker({ dir: deps.userData, now: deps.now, pid: deps.pid });
  const leftover: SessionMarker | null = (() => {
    try {
      return marker.start();
    } catch {
      return null; // userData not writable: no crash history this session.
    }
  })();
  const ready = leftover
    ? readSystemRestarts(deps.wevtutil, deps.platform).then(
        (events) => history.add(matchCrash(leftover.heartbeatAt, events)),
        () => history.add(matchCrash(leftover.heartbeatAt, null)),
      )
    : Promise.resolve();
  const every = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const timer = every(() => marker.heartbeat(), CRASH_HEARTBEAT_MS);
  (timer as { unref?: () => void } | null)?.unref?.();
  let stopped = false;
  return {
    history,
    ready: ready.catch(() => {}),
    stop() {
      if (stopped) return;
      stopped = true;
      (deps.clearInterval ?? ((t) => clearInterval(t as ReturnType<typeof setInterval>)))(timer);
      try {
        marker.clear();
      } catch {
        // Nothing to do; the next start will just record one extra unexpected exit.
      }
    },
  };
}

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export function registerCrashHistoryIpc(ipc: IpcMainLike, history: CrashHistory): void {
  ipc.handle(CrashHistoryChannels.summary, () => history.summary());
  ipc.handle(CrashHistoryChannels.dismiss, () => history.dismiss());
}
