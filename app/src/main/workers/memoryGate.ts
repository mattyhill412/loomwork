// mem-gate: workers wait for free memory before their agent starts (launch, resume, answer). The agent registry asks
// this gate before it starts a gated agent; a held one stays queued with a note and is re-checked every 15 s.
// Running agents are never stopped or paused. If nothing at all is running (no agents, no Unity runs) and memory is
// still low after 2 minutes, one starts anyway, so a PC that's always low still gets work done.
import { freemem } from "node:os";
import { MEMORY_STARVE_MS, memoryWaitNote, STARTED_LOW_MEMORY, WORKER_FREE_GB_DEFAULT } from "@shared/wave13";
import type { StartDecision, StartGate } from "../agents/registry";

const GB = 1024 ** 3;

export interface MemoryGateOptions {
  /** Free memory needed to start a worker, in GB (0 = off). Default 3. */
  minFreeGb?: number;
  /** Injectable for tests. */
  freeMemory?: () => number;
  /** Injectable for tests. */
  now?: () => number;
  /** Other heavy work running right now (Unity runs). Default none. */
  othersRunning?: () => number;
  starveMs?: number;
}

export class MemoryGate implements StartGate {
  private minGb: number;
  private readonly freeMemory: () => number;
  private readonly now: () => number;
  private readonly othersRunning: () => number;
  private readonly starveMs: number;
  /** When the gate first held work while nothing at all was running (null when that isn't the case). */
  private idleSince: number | null = null;

  constructor(o: MemoryGateOptions = {}) {
    this.minGb = Math.max(0, o.minFreeGb ?? WORKER_FREE_GB_DEFAULT);
    this.freeMemory = o.freeMemory ?? freemem;
    this.now = o.now ?? Date.now;
    this.othersRunning = o.othersRunning ?? (() => 0);
    this.starveMs = o.starveMs ?? MEMORY_STARVE_MS;
  }

  get minFreeGb(): number {
    return this.minGb;
  }

  setMinFreeGb(gb: number): void {
    this.minGb = Math.max(0, gb);
  }

  /** Free memory right now, in bytes (never throws). */
  freeBytes(): number {
    try {
      return this.freeMemory();
    } catch {
      return 0;
    }
  }

  /** Whether one more gated agent may start, given how many agents the registry has running. */
  check(running: number): StartDecision {
    if (this.minGb <= 0) return this.open();
    let free: number;
    try {
      free = this.freeMemory();
    } catch {
      return this.open(); // A failed memory read must never stop work.
    }
    if (free >= this.minGb * GB) return this.open();
    let others = 0;
    try {
      others = this.othersRunning();
    } catch {
      others = 0;
    }
    if (running > 0 || others > 0) {
      this.idleSince = null;
      return { start: false, note: memoryWaitNote(free, this.minGb) };
    }
    const t = this.now();
    this.idleSince ??= t;
    if (t - this.idleSince >= this.starveMs) {
      this.idleSince = null;
      return { start: true, note: STARTED_LOW_MEMORY };
    }
    return { start: false, note: memoryWaitNote(free, this.minGb) };
  }

  private open(): StartDecision {
    this.idleSince = null;
    return { start: true };
  }
}
