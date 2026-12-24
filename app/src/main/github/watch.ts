// Watches GitHub build a version branch Greenlight just pushed: polls `gh run list` every 20 s until the run completes
// or 40 minutes pass, then reads `gh release view`. State is kept per project and version in memory (so it survives
// leaving the Release view); the active watch per project is also kept in the settings repo (version, start, run id)
// so a restart can pick it up again.
import type { GithubStatus, ReleaseWatch, ReleaseWatchPhase } from "@shared/wave12";
import { ghErrorLine, ghStatus, runGh, runGhJson, type GhCommand } from "./gh";
import { githubSlug } from "./remote";
import { PRODUCT_NAME } from "@shared/wave14";

export const WATCH_INTERVAL_MS = 20_000;
export const WATCH_LIMIT_MS = 40 * 60_000;
/** After a re-run, a "completed" answer is ignored for this long while GitHub registers the new attempt. */
export const RERUN_GRACE_MS = 2 * 60_000;
export const watchKey = (projectId: string): string => `githubWatch.${projectId}`;

/** What the settings repo holds for an unfinished watch. */
export interface StoredWatch {
  version: string;
  startedAt: string;
  runId?: number;
}

export interface SettingsLike {
  get<T = unknown>(key: string): T | null;
  set(key: string, value: unknown): void;
  all(): Record<string, unknown>;
}

export interface ReleaseWatchDeps {
  /** The user's gh, or null when it isn't installed. */
  locate: () => Promise<GhCommand | null>;
  /** The configured origin URL of a project, or null. */
  remoteUrl: (projectId: string) => Promise<string | null>;
  /** Whether Greenlight pushed this version (it's in the project's release history). */
  pushed: (projectId: string, version: string) => boolean;
  settings: SettingsLike;
  emit: (w: ReleaseWatch) => void;
  /** False under the smoke profile: gh is never run. */
  enabled?: boolean;
  now?: () => Date;
  schedule?: (fn: () => void, ms: number) => () => void;
  intervalMs?: number;
  limitMs?: number;
}

export interface ReleaseWatchService {
  status(): Promise<GithubStatus>;
  get(projectId: string, version?: string): ReleaseWatch | null;
  start(projectId: string, version: string): Promise<ReleaseWatch>;
  rerunFailed(projectId: string, version: string): Promise<ReleaseWatch>;
  /** Picks up watches left unfinished in the settings repo (after a restart). */
  resume(): Promise<void>;
  /** Cancels every timer (tests, quit). */
  stop(): void;
}

interface GhRun {
  status?: string;
  conclusion?: string;
  databaseId?: number;
  url?: string;
}

interface GhRelease {
  url?: string;
  publishedAt?: string | null;
  assets?: { name?: string }[];
}

const ACTIVE: ReadonlySet<ReleaseWatchPhase> = new Set(["waiting", "building"]);
export const isWatching = (w: Pick<ReleaseWatch, "phase">): boolean => ACTIVE.has(w.phase);

export function createReleaseWatch(deps: ReleaseWatchDeps): ReleaseWatchService {
  const enabled = deps.enabled ?? true;
  const now = deps.now ?? (() => new Date());
  const interval = deps.intervalMs ?? WATCH_INTERVAL_MS;
  const limit = deps.limitMs ?? WATCH_LIMIT_MS;
  const schedule =
    deps.schedule ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    });

  const watches = new Map<string, ReleaseWatch>();
  const timers = new Map<string, () => void>();
  const rerunAt = new Map<string, number>();
  const k = (projectId: string, version: string): string => `${projectId}\u0000${version}`;

  const cancel = (key: string): void => {
    timers.get(key)?.();
    timers.delete(key);
  };

  const persist = (w: ReleaseWatch): void => {
    const key = watchKey(w.projectId);
    if (isWatching(w)) {
      const stored: StoredWatch = { version: w.version, startedAt: w.startedAt, ...(w.runId !== undefined ? { runId: w.runId } : {}) };
      deps.settings.set(key, stored);
    } else if (deps.settings.get<StoredWatch>(key)?.version === w.version) {
      deps.settings.set(key, null);
    }
  };

  const put = (w: ReleaseWatch, fresh = false): ReleaseWatch => {
    const key = k(w.projectId, w.version);
    if (fresh) watches.delete(key); // newest last, so get(projectId) finds it
    const next = { ...w, updatedAt: now().toISOString() };
    watches.set(key, next);
    persist(next);
    deps.emit(next);
    return next;
  };

  const status = async (): Promise<GithubStatus> => (enabled ? ghStatus(deps.locate) : { installed: false, signedIn: false });

  const scheduleNext = (key: string): void => {
    cancel(key);
    timers.set(
      key,
      schedule(() => {
        timers.delete(key);
        void poll(key);
      }, interval),
    );
  };

  async function finishSuccess(cmd: GhCommand, w: ReleaseWatch): Promise<ReleaseWatch> {
    const r = await runGhJson<GhRelease>(cmd, ["release", "view", w.version, "-R", w.slug!, "--json", "url,assets,publishedAt"]);
    if (!r.ok || typeof r.data?.url !== "string") return { ...w, phase: "built" };
    const assets = (Array.isArray(r.data.assets) ? r.data.assets : []).filter((a) => typeof a?.name === "string").map((a) => ({ name: a.name! }));
    return { ...w, phase: "released", release: { url: r.data.url, publishedAt: typeof r.data.publishedAt === "string" ? r.data.publishedAt : null, assets } };
  }

  async function poll(key: string): Promise<void> {
    const w = watches.get(key);
    if (!w || !isWatching(w) || !w.slug) return;
    const cmd = await deps.locate().catch(() => null);
    if (!cmd) {
      put({ ...w, phase: "error", message: `The GitHub CLI isn't installed any more, so ${PRODUCT_NAME} stopped watching the build.` });
      return;
    }
    const r = await runGhJson<GhRun[]>(cmd, ["run", "list", "-R", w.slug, "--branch", w.version, "--limit", "1", "--json", "status,conclusion,databaseId,url"]);
    let next: ReleaseWatch = { ...w };
    if (!r.ok) {
      next.message = `Couldn't ask GitHub about the build: ${r.message}`;
    } else {
      delete next.message;
      const runInfo = Array.isArray(r.data) ? r.data[0] : undefined;
      if (runInfo && typeof runInfo.databaseId === "number") {
        const graceSince = rerunAt.get(key);
        const inGrace = graceSince !== undefined && now().getTime() - graceSince < RERUN_GRACE_MS;
        if (runInfo.status !== "completed") rerunAt.delete(key);
        next = { ...next, runId: runInfo.databaseId, ...(runInfo.url ? { runUrl: runInfo.url } : {}), runStatus: runInfo.status ?? "unknown" };
        if (runInfo.status === "completed" && inGrace) {
          next = { ...next, phase: "building", runStatus: "queued" };
        } else if (runInfo.status === "completed") {
          rerunAt.delete(key);
          next.conclusion = runInfo.conclusion ?? "unknown";
          next = runInfo.conclusion === "success" ? await finishSuccess(cmd, next) : { ...next, phase: "failed" };
        } else {
          next.phase = "building";
          delete next.conclusion;
        }
      }
    }
    if (watches.get(key) !== w) return; // replaced (re-run or restarted) while we were asking
    if (isWatching(next) && now().getTime() - Date.parse(next.startedAt) >= limit) {
      next = {
        ...next,
        phase: "timed-out",
        message:
          next.runId === undefined
            ? `GitHub didn't start a build of ${next.version} within 40 minutes. The repo may not have a build workflow for version branches.`
            : `GitHub's build of ${next.version} didn't finish within 40 minutes. It may still be running on GitHub.`,
      };
    }
    put(next);
    if (isWatching(next)) scheduleNext(key);
  }

  async function begin(projectId: string, version: string, stored?: StoredWatch): Promise<ReleaseWatch> {
    const key = k(projectId, version);
    cancel(key);
    rerunAt.delete(key);
    const at = now().toISOString();
    const base: ReleaseWatch = { projectId, version, phase: "waiting", startedAt: stored?.startedAt ?? at, updatedAt: at };
    const st = await status();
    if (!st.signedIn) return put({ ...base, phase: "no-gh" }, true);
    const slug = githubSlug(await deps.remoteUrl(projectId).catch(() => null));
    if (!slug) return put({ ...base, phase: "not-github" }, true);
    put({ ...base, slug, ...(stored?.runId !== undefined ? { runId: stored.runId } : {}) }, true);
    await poll(key);
    return watches.get(key)!;
  }

  return {
    status,
    get(projectId, version) {
      if (version !== undefined) return watches.get(k(projectId, version)) ?? null;
      let found: ReleaseWatch | null = null;
      for (const w of watches.values()) if (w.projectId === projectId) found = w;
      return found;
    },
    async start(projectId, version) {
      if (!deps.pushed(projectId, version)) throw new Error(`${version} hasn't been pushed from ${PRODUCT_NAME}, so there's no build to watch.`);
      return begin(projectId, version);
    },
    async rerunFailed(projectId, version) {
      const key = k(projectId, version);
      const w = watches.get(key);
      if (!w || w.phase !== "failed" || w.runId === undefined || !w.slug) throw new Error("There's no failed build of this version to re-run.");
      const cmd = await deps.locate().catch(() => null);
      if (!cmd) throw new Error(`The GitHub CLI isn't installed, so ${PRODUCT_NAME} can't re-run the build.`);
      const r = await runGh(cmd, ["run", "rerun", String(w.runId), "--failed", "-R", w.slug]);
      if (r.code !== 0) throw new Error(`GitHub didn't re-run the build: ${ghErrorLine(r)}`);
      rerunAt.set(key, now().getTime());
      const { conclusion: _c, message: _m, ...rest } = w;
      const next = put({ ...rest, phase: "building", runStatus: "queued", startedAt: now().toISOString() });
      scheduleNext(key);
      return next;
    },
    async resume() {
      if (!enabled) return;
      for (const [key, value] of Object.entries(deps.settings.all())) {
        if (!key.startsWith("githubWatch.")) continue;
        const projectId = key.slice("githubWatch.".length);
        const s = value as Partial<StoredWatch> | null;
        if (!s || typeof s.version !== "string" || typeof s.startedAt !== "string") {
          deps.settings.set(key, null);
          continue;
        }
        await begin(projectId, s.version, { version: s.version, startedAt: s.startedAt, ...(typeof s.runId === "number" ? { runId: s.runId } : {}) }).catch(() => undefined);
      }
    },
    stop() {
      for (const key of [...timers.keys()]) cancel(key);
    },
  };
}
