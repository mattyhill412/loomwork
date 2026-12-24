// resume-workers: the Workers limits apply live to the shared registry and the Unity gate.
import { describe, expect, it } from "vitest";
import { WORKER_LIMIT_KEYS, workerUseSentence } from "@shared/wave9";
import { AgentRegistry } from "../agents/registry";
import type { AgentExit, AgentHandle, RunAgentOptions } from "../agents/runAgent";
import { UnityGate } from "../engines/unity/gate";
import { createWorkerLimits } from "./limits";

const GB = 1024 ** 3;

function settings(init: Record<string, unknown> = {}) {
  const m = new Map(Object.entries(init));
  return {
    map: m,
    get: <T,>(k: string): T | null => (m.has(k) ? (m.get(k) as T) : null),
    set: (k: string, v: unknown): void => void (v === null || v === undefined ? m.delete(k) : m.set(k, v)),
  };
}

/** In-memory agents that run until finished or cancelled. */
function fakeAgents() {
  const finishers = new Map<string, (e?: Partial<AgentExit>) => void>();
  const cancelled: string[] = [];
  const run = (opts: RunAgentOptions): AgentHandle => {
    const id = opts.cwd;
    let finish!: (e?: Partial<AgentExit>) => void;
    const done = new Promise<AgentExit>((r) => (finish = (e = {}) => r({ exitCode: 0, signal: null, cancelled: false, isError: false, transcriptPath: "", ...e })));
    finishers.set(id, finish);
    return {
      runId: id,
      transcriptPath: "",
      sessionId: undefined,
      events: [],
      onEvent: () => () => {},
      [Symbol.asyncIterator]: () => ({ next: async () => ({ value: undefined, done: true }) }),
      done,
      cancel: () => {
        cancelled.push(id);
        finish({ cancelled: true, isError: true });
      },
    } as unknown as AgentHandle;
  };
  return { run, finishers, cancelled };
}

const opts = (id: string): RunAgentOptions => ({ claude: { path: "x" }, prompt: "p", cwd: id, logsDir: "" }) as RunAgentOptions;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

describe("createWorkerLimits", () => {
  it("defaults to 4 workers, 2 Unity runs and 8 GB, and applies the saved values at startup", () => {
    const registry = new AgentRegistry();
    const gate = new UnityGate();
    expect(createWorkerLimits({ settings: settings(), registry, gate }).get()).toEqual({ maxWorkers: 4, unityRuns: 2, unityFreeGb: 8 });
    expect(gate.minFreeBytes).toBe(8 * GB);
    createWorkerLimits({ settings: settings({ [WORKER_LIMIT_KEYS.maxWorkers]: 6, [WORKER_LIMIT_KEYS.unityRuns]: 3, [WORKER_LIMIT_KEYS.unityFreeGb]: 12 }), registry, gate });
    expect(registry.cap).toBe(6);
    expect(gate.maxConcurrent).toBe(3);
    expect(gate.minFreeBytes).toBe(12 * GB);
  });

  it("stores clamped values", () => {
    const s = settings();
    const l = createWorkerLimits({ settings: s, registry: new AgentRegistry(), gate: new UnityGate() });
    expect(l.set({ maxWorkers: 20, unityRuns: 0 })).toEqual({ maxWorkers: 8, unityRuns: 1, unityFreeGb: 8 });
    expect(s.map.get(WORKER_LIMIT_KEYS.maxWorkers)).toBe(8);
    expect(l.get().unityRuns).toBe(1);
  });

  it("raising the cap starts waiting work; lowering it never stops running work", async () => {
    const a = fakeAgents();
    const registry = new AgentRegistry({ run: a.run });
    const l = createWorkerLimits({ settings: settings({ [WORKER_LIMIT_KEYS.maxWorkers]: 2 }), registry, gate: new UnityGate() });
    for (const id of ["w1", "w2", "w3", "w4"]) registry.start(id, opts(id));
    expect(l.use()).toEqual({ running: 2, waiting: 2, cap: 2 });
    expect(workerUseSentence(l.use())).toBe("2 of 2 running, 2 waiting");

    l.set({ maxWorkers: 3 });
    expect(l.use()).toEqual({ running: 3, waiting: 1, cap: 3 });

    l.set({ maxWorkers: 1 });
    expect(a.cancelled).toEqual([]);
    expect(l.use()).toEqual({ running: 3, waiting: 1, cap: 1 });
    a.finishers.get("w1")!();
    a.finishers.get("w2")!();
    await tick();
    expect(l.use().running).toBe(1); // w3 still runs; w4 waits for it
    a.finishers.get("w3")!();
    await tick();
    expect(registry.get("w4")?.status).toBe("running");
  });

  it("the Unity gate uses the new values", async () => {
    const gate = new UnityGate({ freeMemory: () => 10 * GB, pollMs: 60_000 });
    const l = createWorkerLimits({ settings: settings({ [WORKER_LIMIT_KEYS.unityFreeGb]: 12 }), registry: new AgentRegistry(), gate });
    let started = false;
    void gate.run(async () => {
      started = true;
    });
    await tick();
    expect(started).toBe(false);
    l.set({ unityFreeGb: 8 });
    await tick();
    expect(started).toBe(true);
  });
});
