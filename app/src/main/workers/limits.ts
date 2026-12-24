// resume-workers: the Workers card in Settings. The limits live in the settings repo and apply live to the shared
// agent registry (workers' Claude runs) and the Unity gate. Raising one starts waiting work; lowering one never stops
// anything that's running (it finishes; new work waits).
import { clampLimits, WORKER_LIMIT_KEYS, WORKER_LIMITS_DEFAULT, type WorkerLimits, type WorkerUse } from "@shared/wave9";
import type { AgentRegistry } from "../agents/registry";
import type { UnityGate } from "../engines/unity/gate";

const GB = 1024 ** 3;

export interface WorkerLimitsDeps {
  settings: { get<T = unknown>(key: string): T | null; set(key: string, value: unknown): void };
  registry: Pick<AgentRegistry, "setCap" | "cap" | "runningCount" | "queuedIds">;
  gate: Pick<UnityGate, "setLimits"> & Partial<Pick<UnityGate, "waitingFor">>;
}

export interface WorkerLimitsService {
  get(): WorkerLimits;
  set(p: Partial<WorkerLimits>): WorkerLimits;
  use(): WorkerUse;
}

export function createWorkerLimits(deps: WorkerLimitsDeps): WorkerLimitsService {
  const read = (): WorkerLimits =>
    clampLimits(WORKER_LIMITS_DEFAULT, {
      maxWorkers: deps.settings.get(WORKER_LIMIT_KEYS.maxWorkers),
      unityRuns: deps.settings.get(WORKER_LIMIT_KEYS.unityRuns),
      unityFreeGb: deps.settings.get(WORKER_LIMIT_KEYS.unityFreeGb),
    });
  const apply = (l: WorkerLimits): void => {
    deps.registry.setCap(l.maxWorkers);
    deps.gate.setLimits({ maxConcurrent: l.unityRuns, minFreeBytes: l.unityFreeGb * GB });
  };
  apply(read());
  return {
    get: read,
    set(p) {
      const next = clampLimits(read(), p ?? {});
      for (const k of Object.keys(WORKER_LIMIT_KEYS) as (keyof WorkerLimits)[]) deps.settings.set(WORKER_LIMIT_KEYS[k], next[k]);
      apply(next);
      return next;
    },
    use() {
      const unityWait = deps.gate.waitingFor?.();
      return { running: deps.registry.runningCount, waiting: deps.registry.queuedIds.length, cap: deps.registry.cap, ...(unityWait ? { unityWait } : {}) };
    },
  };
}

// ---------- mem-gate ----------
// "Free memory needed to start a worker (GB)" in the Workers card. Stored with the other worker limits in the settings
// repo and applied live: lowering it (or turning it off with 0) lets waiting workers start; raising it never stops any.
import { clampFreeGb, WORKER_FREE_GB_KEY, type WorkerMemory } from "@shared/wave13";
import type { MemoryGate } from "./memoryGate";

export interface WorkerMemoryDeps {
  settings: { get<T = unknown>(key: string): T | null; set(key: string, value: unknown): void };
  registry: Pick<AgentRegistry, "recheck">;
  gate: Pick<MemoryGate, "setMinFreeGb" | "freeBytes">;
}

export interface WorkerMemoryService {
  get(): WorkerMemory;
  set(minFreeGb: number): WorkerMemory;
}

export function createWorkerMemory(deps: WorkerMemoryDeps): WorkerMemoryService {
  const read = (): number => clampFreeGb(deps.settings.get(WORKER_FREE_GB_KEY));
  const view = (minFreeGb: number): WorkerMemory => ({ minFreeGb, freeBytes: deps.gate.freeBytes() });
  deps.gate.setMinFreeGb(read());
  return {
    get: () => view(read()),
    set(gb) {
      if (typeof gb !== "number" || !Number.isFinite(gb)) throw new Error("The free memory setting needs a number of GB.");
      const next = clampFreeGb(gb);
      deps.settings.set(WORKER_FREE_GB_KEY, next);
      deps.gate.setMinFreeGb(next);
      deps.registry.recheck();
      return view(next);
    },
  };
}
// ---------- end mem-gate ----------
