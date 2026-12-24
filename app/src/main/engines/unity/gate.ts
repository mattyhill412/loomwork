// Process-wide limiter for batch Unity runs (ported from an earlier unity-gate.ps1 script, which was added
// after a crash from too many Unity processes at once):
// - at most `maxConcurrent` runs at a time (default 2);
// - before starting, wait until at least `minFreeBytes` of RAM is free (default 6 GB);
// - give up after `timeoutMs` (default 90 minutes);
// - an AbortSignal cancels a waiting run (and is passed on so the run itself can be cancelled).
import { freemem } from "node:os";
import type { UnityWait } from "@shared/wave9";

export interface UnityGateOptions {
  maxConcurrent?: number;
  minFreeBytes?: number;
  timeoutMs?: number;
  /** How often to re-check free RAM while waiting. */
  pollMs?: number;
  /** Injectable for tests. */
  freeMemory?: () => number;
}

export class GateTimeoutError extends Error {
  constructor(ms: number) {
    super(`Could not get a Unity slot within ${Math.round(ms / 1000)} s (too many Unity runs or too little free RAM).`);
    this.name = "GateTimeoutError";
  }
}

export class AbortedError extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "AbortError";
  }
}

const GB = 1024 ** 3;

export class UnityGate {
  private maxRuns: number;
  private minFree: number;
  readonly timeoutMs: number;
  private readonly pollMs: number;
  private readonly freeMemory: () => number;
  private active = 0;
  private readonly wakers = new Set<() => void>();
  private queued = 0;

  constructor(opts: UnityGateOptions = {}) {
    this.maxRuns = Math.max(1, opts.maxConcurrent ?? 2);
    this.minFree = opts.minFreeBytes ?? 6 * GB;
    this.timeoutMs = opts.timeoutMs ?? 90 * 60_000;
    this.pollMs = opts.pollMs ?? 5_000;
    this.freeMemory = opts.freeMemory ?? freemem;
  }

  get maxConcurrent(): number {
    return this.maxRuns;
  }

  get minFreeBytes(): number {
    return this.minFree;
  }

  /**
   * resume-workers: changes the limits live (the Workers card in Settings). Raising one lets waiting runs start;
   * lowering one never stops a run that holds a slot, new ones just wait.
   */
  setLimits(o: { maxConcurrent?: number; minFreeBytes?: number }): void {
    if (o.maxConcurrent !== undefined) this.maxRuns = Math.max(1, Math.round(o.maxConcurrent));
    if (o.minFreeBytes !== undefined) this.minFree = Math.max(0, o.minFreeBytes);
    for (const wake of [...this.wakers]) wake();
  }

  /** Runs currently holding a slot. */
  get running(): number {
    return this.active;
  }

  /** What waiting runs are waiting for (a free slot, or enough free memory), or null when none is. */
  waitingFor(): UnityWait | null {
    if (this.queued === 0) return null;
    if (this.active >= this.maxRuns) return { reason: "slot", runs: this.maxRuns };
    const free = this.freeMemory();
    // Rounded so it never reads as enough when it isn't ("8 GB free, needs 8 GB").
    return free < this.minFree ? { reason: "memory", freeGb: Math.floor((free / GB) * 10) / 10, needGb: Math.round((this.minFree / GB) * 10) / 10 } : null;
  }

  /**
   * test-speed: how many runs could start right now, counting free slots and RAM for each one (at least 1, so a
   * caller always has its usual one-at-a-time path; that one still waits in acquire like any run).
   */
  freeSlots(): number {
    const bySlots = this.maxConcurrent - this.active;
    const byRam = Math.floor(this.freeMemory() / Math.max(1, this.minFreeBytes));
    return Math.max(1, Math.min(bySlots, byRam));
  }

  /** Waits for a slot. Resolves with a release function (call it exactly once; extra calls are ignored). */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      if (signal?.aborted) throw new AbortedError();
      if (this.active < this.maxConcurrent && this.freeMemory() >= this.minFreeBytes) {
        this.active++;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          this.active--;
          for (const wake of [...this.wakers]) wake();
        };
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new GateTimeoutError(this.timeoutMs);
      this.queued++;
      try {
        await this.waitForChange(Math.min(left, this.pollMs), signal);
      } finally {
        this.queued--;
      }
    }
  }

  /** Runs `fn` inside a slot, releasing it afterwards. */
  async run<T>(fn: (signal?: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn(signal);
    } finally {
      release();
    }
  }

  private waitForChange(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.wakers.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakers.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }
}

/** The one gate every Unity pack in this process shares unless given its own. */
export const defaultUnityGate = new UnityGate();
