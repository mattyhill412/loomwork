// crash-history: a small session marker in userData. Written at startup, refreshed every minute, removed on a clean quit.
// If it's still there at the next startup, the last session ended unexpectedly.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SESSION_FILE = "session.json";

export interface SessionMarker {
  startedAt: string;
  pid: number;
  /** Last time the session was known to be alive. */
  heartbeatAt: string;
}

export interface MarkerDeps {
  dir: string;
  now: () => Date;
  pid: number;
}

export interface SessionMarkerFile {
  /** Reads any leftover marker (the last session didn't quit cleanly), then writes a fresh one. */
  start(): SessionMarker | null;
  /** Updates heartbeatAt. */
  heartbeat(): void;
  /** Removes the marker (clean quit). */
  clear(): void;
}

function readMarker(path: string): SessionMarker | null {
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<SessionMarker>;
    const startedAt = typeof raw.startedAt === "string" ? raw.startedAt : null;
    const heartbeatAt = typeof raw.heartbeatAt === "string" ? raw.heartbeatAt : startedAt;
    if (!heartbeatAt || !Number.isFinite(Date.parse(heartbeatAt))) return null;
    return { startedAt: startedAt ?? heartbeatAt, pid: typeof raw.pid === "number" ? raw.pid : 0, heartbeatAt };
  } catch {
    // A broken file has no usable time, so it is skipped rather than recorded at a made-up time.
    return null;
  }
}

export function createSessionMarker(deps: MarkerDeps): SessionMarkerFile {
  const path = join(deps.dir, SESSION_FILE);
  let startedAt = deps.now().toISOString();
  let active = false;
  const write = (heartbeatAt: string): void => {
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ startedAt, pid: deps.pid, heartbeatAt } satisfies SessionMarker));
    renameSync(tmp, path);
  };
  return {
    start() {
      const leftover = readMarker(path);
      startedAt = deps.now().toISOString();
      write(startedAt);
      active = true;
      return leftover;
    },
    heartbeat() {
      if (!active) return;
      try {
        write(deps.now().toISOString());
      } catch {
        // A missed heartbeat only makes the recorded time a little less exact.
      }
    },
    clear() {
      active = false;
      rmSync(path, { force: true });
      rmSync(`${path}.tmp`, { force: true });
    },
  };
}
