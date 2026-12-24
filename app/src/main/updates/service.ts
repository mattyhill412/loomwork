// The update notice: checks after startup, then every few hours, plus on demand. No downloads, no installs, no popups.
import { UPDATE_CHECK_FAILED, type UpdateState } from "@shared/wave9";
import { fetchLatestTag, isNewer, releasePageUrl, toTag, type GitRunner } from "./check";

export const FIRST_CHECK_DELAY_MS = 20_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Settings keys (the store's settings repo). */
export const UPDATE_KEYS = {
  /** The tag whose chip the user dismissed. */
  dismissed: "updates.dismissedTag",
  /** The last check: { checkedAt, latestTag, ok }. */
  last: "updates.last",
} as const;

interface LastCheck {
  checkedAt: string;
  latestTag: string | null;
  ok: boolean;
}

export interface SettingsLike {
  get<T = unknown>(key: string): T | null;
  set(key: string, value: unknown): void;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface UpdateServiceDeps {
  /** This build's version, e.g. app.getVersion(). */
  currentVersion: string;
  repoUrl: string;
  run: GitRunner;
  settings: SettingsLike;
  emit?: (s: UpdateState) => void;
  openExternal?: (url: string) => Promise<void> | void;
  now?: () => Date;
  timers?: Timers;
  /** False under smoke: never schedules, and "Check now" does nothing. */
  enabled?: boolean;
}

export interface UpdateService {
  state(): UpdateState;
  check(): Promise<UpdateState>;
  dismiss(tag: string): UpdateState;
  openRelease(): Promise<void>;
  /** First check after FIRST_CHECK_DELAY_MS, then every CHECK_INTERVAL_MS. */
  start(): void;
  stop(): void;
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export function createUpdateService(deps: UpdateServiceDeps): UpdateService {
  const now = deps.now ?? (() => new Date());
  const timers = deps.timers ?? realTimers;
  const enabled = deps.enabled ?? true;
  const currentTag = toTag(deps.currentVersion);
  let last = readLast(deps.settings);
  let checking: Promise<UpdateState> | null = null;
  let timer: unknown = null;
  let running = false;

  const state = (): UpdateState => {
    const latestTag = last?.latestTag ?? null;
    const ok = last?.ok ?? false;
    return {
      current: deps.currentVersion,
      latest: latestTag ? latestTag.slice(1) : null,
      latestTag,
      available: ok && !!latestTag && !!currentTag && isNewer(latestTag, currentTag),
      dismissed: !!latestTag && safeGet(deps.settings, UPDATE_KEYS.dismissed) === latestTag,
      checkedAt: last?.checkedAt ?? null,
      checking: checking !== null,
      error: last && !ok ? UPDATE_CHECK_FAILED : null,
      releaseUrl: latestTag ? releasePageUrl(deps.repoUrl, latestTag) : null,
    };
  };
  const emit = (): UpdateState => {
    const s = state();
    try {
      deps.emit?.(s);
    } catch {
      // a closed window shouldn't break the check
    }
    return s;
  };

  const check = (): Promise<UpdateState> => {
    if (!enabled) return Promise.resolve(state());
    if (checking) return checking;
    checking = (async () => {
      emit();
      const r = await fetchLatestTag(deps.run, deps.repoUrl);
      // A failed check keeps the last good tag (so the release link still works) but marks the error.
      last = r.ok
        ? { checkedAt: now().toISOString(), latestTag: r.tag, ok: true }
        : { checkedAt: now().toISOString(), latestTag: last?.latestTag ?? null, ok: false };
      try {
        deps.settings.set(UPDATE_KEYS.last, last);
      } catch {
        // keep the in-memory result
      }
      checking = null;
      return emit();
    })();
    return checking;
  };

  const schedule = (ms: number): void => {
    timer = timers.setTimeout(() => {
      timer = null;
      if (!running) return;
      void check().finally(() => {
        if (running) schedule(CHECK_INTERVAL_MS);
      });
    }, ms);
  };

  return {
    state,
    check,
    dismiss(tag) {
      if (toTag(tag) !== tag) throw new Error(`Not a version tag: ${JSON.stringify(tag)}`);
      deps.settings.set(UPDATE_KEYS.dismissed, tag);
      return emit();
    },
    async openRelease() {
      const url = state().releaseUrl;
      if (url && deps.openExternal) await deps.openExternal(url);
    },
    start() {
      if (!enabled || running) return;
      running = true;
      schedule(FIRST_CHECK_DELAY_MS);
    },
    stop() {
      running = false;
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
    },
  };
}

function safeGet(settings: SettingsLike, key: string): unknown {
  try {
    return settings.get(key);
  } catch {
    return null;
  }
}

function readLast(settings: SettingsLike): LastCheck | null {
  const v = safeGet(settings, UPDATE_KEYS.last) as Partial<LastCheck> | null;
  if (!v || typeof v !== "object" || typeof v.checkedAt !== "string" || typeof v.ok !== "boolean") return null;
  const tag = typeof v.latestTag === "string" && toTag(v.latestTag) === v.latestTag ? v.latestTag : null;
  return { checkedAt: v.checkedAt, latestTag: tag, ok: v.ok };
}
