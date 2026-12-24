// One user of an integration worktree (`<root>/<project id>/_integrate`) at a time. Merges (commanderIntegrate)
// and player builds (main/builds) both check out, test and reset that copy, so they take this lock first and
// whoever comes second waits its turn (first come, first served).
import { resolve } from "node:path";

export type IntegrationLockUser = "merge" | "build";

export interface IntegrationLockHolder {
  user: IntegrationLockUser;
  since: Date;
}

export interface AcquireOptions {
  /** Abandons the wait (rejects with IntegrationLockAbortedError). Has no effect once the lock is held. */
  signal?: AbortSignal;
  /** Called once, right away, if someone else holds the lock. */
  onWait?: (holder: IntegrationLockHolder) => void;
  now?: () => Date;
}

export class IntegrationLockAbortedError extends Error {
  constructor() {
    super("Cancelled while waiting for the integration copy.");
    this.name = "AbortError";
  }
}

interface Waiter {
  user: IntegrationLockUser;
  grant: () => void;
}

interface PathLock {
  holder: IntegrationLockHolder;
  waiters: Waiter[];
}

const locks = new Map<string, PathLock>();

const keyOf = (path: string): string => {
  const r = resolve(path);
  return process.platform === "win32" ? r.toLowerCase() : r;
};

/** Who holds the lock on `path` right now, if anyone. */
export function integrationLockHolder(path: string): IntegrationLockHolder | null {
  return locks.get(keyOf(path))?.holder ?? null;
}

/** Waits for the lock on `path`. Resolves with a release function (extra calls are ignored). */
export function acquireIntegrationLock(path: string, user: IntegrationLockUser, opts: AcquireOptions = {}): Promise<() => void> {
  const key = keyOf(path);
  const now = opts.now ?? (() => new Date());
  if (opts.signal?.aborted) return Promise.reject(new IntegrationLockAbortedError());

  const releaser = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const lock = locks.get(key);
      if (!lock) return;
      const next = lock.waiters.shift();
      if (next) {
        lock.holder = { user: next.user, since: now() };
        next.grant();
      } else {
        locks.delete(key);
      }
    };
  };

  const lock = locks.get(key);
  if (!lock) {
    locks.set(key, { holder: { user, since: now() }, waiters: [] });
    return Promise.resolve(releaser());
  }
  try {
    opts.onWait?.(lock.holder);
  } catch {
    // a broken listener must not break the queue
  }
  return new Promise((resolvePromise, reject) => {
    const onAbort = (): void => {
      const i = lock.waiters.indexOf(waiter);
      if (i >= 0) lock.waiters.splice(i, 1);
      reject(new IntegrationLockAbortedError());
    };
    const waiter: Waiter = {
      user,
      grant: () => {
        opts.signal?.removeEventListener("abort", onAbort);
        resolvePromise(releaser());
      },
    };
    lock.waiters.push(waiter);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Runs `fn` while holding the lock on `path`. */
export async function withIntegrationLock<T>(
  path: string,
  user: IntegrationLockUser,
  fn: () => Promise<T>,
  opts: AcquireOptions = {},
): Promise<T> {
  const release = await acquireIntegrationLock(path, user, opts);
  try {
    return await fn();
  } finally {
    release();
  }
}
