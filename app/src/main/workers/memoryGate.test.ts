// mem-gate: the memory gate on its own, and inside the agent registry, with fake free memory and a fake clock.
// Never the real claude or the real machine's memory.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clampFreeGb, formatGb, memoryWaitNote, STARTED_LOW_MEMORY, WORKER_FREE_GB_KEY } from "@shared/wave13";
import { AgentRegistry, type GateMessage } from "../agents/registry";
import type { AgentExit, AgentHandle, RunAgentOptions } from "../agents/runAgent";
import { createWorkerMemory } from "./limits";
import { MemoryGate } from "./memoryGate";

const GB = 1024 ** 3;

/** In-memory agents (keyed by cwd) that run until finished or cancelled. */
function fakeAgents() {
  const finishers = new Map<string, (e?: Partial<AgentExit>) => void>();
  const cancelled: string[] = [];
  const started: string[] = [];
  const run = (opts: RunAgentOptions): AgentHandle => {
    const id = opts.cwd;
    started.push(id);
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
    };
  };
  return { run, started, cancelled, finish: (id: string) => finishers.get(id)!() };
}

const opts = (cwd: string): RunAgentOptions => ({ claude: { path: "x" }, prompt: "p", cwd, logsDir: "l" });

function setup(o: { free?: number; minFreeGb?: number; unity?: number; cap?: number } = {}) {
  let free = o.free ?? 2.1 * GB;
  let unity = o.unity ?? 0;
  const gate = new MemoryGate({ minFreeGb: o.minFreeGb ?? 3, freeMemory: () => free, othersRunning: () => unity });
  const agents = fakeAgents();
  const registry = new AgentRegistry({ run: agents.run, startGate: gate, maxConcurrent: o.cap ?? 4 });
  const messages: GateMessage[] = [];
  registry.onGate((m) => messages.push(m));
  return {
    gate,
    agents,
    registry,
    messages,
    setFree: (gb: number) => (free = gb * GB),
    setUnity: (n: number) => (unity = n),
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-07T12:00:00"));
});
afterEach(() => vi.useRealTimers());

describe("the words", () => {
  it("formats free memory and the waiting note", () => {
    expect(formatGb(9.8 * GB)).toBe("9.8 GB");
    expect(memoryWaitNote(2.1 * GB, 3)).toBe("Waiting for free memory (2.1 GB free, needs 3 GB)");
  });

  it("clamps the setting to whole GB from 0 to 64", () => {
    expect(clampFreeGb(-2)).toBe(0);
    expect(clampFreeGb(100)).toBe(64);
    expect(clampFreeGb(2.6)).toBe(3);
    expect(clampFreeGb("8")).toBe(3);
    expect(clampFreeGb(null)).toBe(3);
  });
});

describe("MemoryGate", () => {
  it("opens with enough free memory and holds below the line", () => {
    let free = 4 * GB;
    const g = new MemoryGate({ minFreeGb: 3, freeMemory: () => free });
    expect(g.check(1)).toEqual({ start: true });
    free = 2.1 * GB;
    expect(g.check(1)).toEqual({ start: false, note: "Waiting for free memory (2.1 GB free, needs 3 GB)" });
  });

  it("0 means off", () => {
    const g = new MemoryGate({ minFreeGb: 0, freeMemory: () => 0 });
    expect(g.check(3)).toEqual({ start: true });
  });

  it("never stops work when reading memory fails", () => {
    const g = new MemoryGate({
      minFreeGb: 3,
      freeMemory: () => {
        throw new Error("no");
      },
    });
    expect(g.check(0)).toEqual({ start: true });
    expect(g.freeBytes()).toBe(0);
  });
});

describe("the registry with the memory gate", () => {
  it("holds a worker below the line, re-checks every 15 s and starts it when memory recovers", async () => {
    const s = setup();
    s.registry.start("worker-1", opts("a"), { gated: true });
    expect(s.registry.get("worker-1")!.status).toBe("queued");
    expect(s.agents.started).toEqual([]);
    expect(s.messages).toEqual([{ agentId: "worker-1", held: true, note: "Waiting for free memory (2.1 GB free, needs 3 GB)" }]);

    // Running work keeps the starvation fallback away; the note follows the free memory.
    s.setUnity(1);
    s.setFree(2.5);
    vi.advanceTimersByTime(15_000);
    expect(s.agents.started).toEqual([]);
    expect(s.messages.at(-1)!.note).toBe("Waiting for free memory (2.5 GB free, needs 3 GB)");

    s.setFree(3.2);
    vi.advanceTimersByTime(14_999);
    expect(s.agents.started).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(s.agents.started).toEqual(["a"]);
    expect(s.registry.get("worker-1")!.status).toBe("running");
    expect(s.messages.at(-1)).toEqual({ agentId: "worker-1", held: false, note: null });
    expect(vi.getTimerCount()).toBe(0); // nothing held, no more re-checks
  });

  it("0 means off: a gated worker starts at once whatever is free", () => {
    const s = setup({ minFreeGb: 0, free: 0.1 * GB });
    s.registry.start("worker-1", opts("a"), { gated: true });
    expect(s.agents.started).toEqual(["a"]);
    expect(s.messages).toEqual([]);
  });

  it("only gates agents that ask for it (chat and other app agents start as before)", () => {
    const s = setup();
    s.registry.start("worker-1", opts("w"), { gated: true });
    s.registry.start("chat-1", opts("c"));
    expect(s.agents.started).toEqual(["c"]);
    expect(s.registry.queuedIds).toEqual(["worker-1"]);
  });

  it("starts one anyway after 2 minutes when nothing at all is running", async () => {
    const s = setup();
    s.registry.start("worker-1", opts("a"), { gated: true });
    s.registry.start("worker-2", opts("b"), { gated: true });
    vi.advanceTimersByTime(105_000);
    expect(s.agents.started).toEqual([]);
    vi.advanceTimersByTime(15_000); // 2 minutes
    expect(s.agents.started).toEqual(["a"]); // just one
    expect(s.messages).toContainEqual({ agentId: "worker-1", held: false, note: STARTED_LOW_MEMORY });
    // The second waits while the first runs.
    vi.advanceTimersByTime(10 * 60_000);
    expect(s.agents.started).toEqual(["a"]);
    // When the first ends, the clock starts again.
    s.agents.finish("a");
    await flush();
    vi.advanceTimersByTime(105_000);
    expect(s.agents.started).toEqual(["a"]);
    vi.advanceTimersByTime(15_000);
    expect(s.agents.started).toEqual(["a", "b"]);
  });

  it("no fallback while a Unity run is going", () => {
    const s = setup({ unity: 1 });
    s.registry.start("worker-1", opts("a"), { gated: true });
    vi.advanceTimersByTime(10 * 60_000);
    expect(s.agents.started).toEqual([]);
  });

  it("never stops or pauses running workers when memory drops or the line goes up", () => {
    const s = setup({ free: 10 * GB });
    s.registry.start("worker-1", opts("a"), { gated: true });
    expect(s.registry.get("worker-1")!.status).toBe("running");
    s.setFree(0.5);
    s.gate.setMinFreeGb(16);
    s.registry.recheck();
    s.registry.start("worker-2", opts("b"), { gated: true });
    vi.advanceTimersByTime(5 * 60_000);
    expect(s.registry.get("worker-1")!.status).toBe("running");
    expect(s.agents.cancelled).toEqual([]);
    expect(s.registry.get("worker-2")!.status).toBe("queued");
  });

  it("a cancelled waiting worker is dropped and the re-checks stop", async () => {
    const s = setup({ unity: 1 });
    const q = s.registry.start("worker-1", opts("a"), { gated: true });
    q.cancel();
    expect(await q.done).toEqual({ cancelled: true, queued: true });
    vi.advanceTimersByTime(15_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(s.agents.started).toEqual([]);
  });
});

describe("the worker memory setting", () => {
  function settings(init: Record<string, unknown> = {}) {
    const m = new Map(Object.entries(init));
    return { map: m, get: <T,>(k: string): T | null => (m.has(k) ? (m.get(k) as T) : null), set: (k: string, v: unknown): void => void m.set(k, v) };
  }

  it("defaults to 3 GB and shows the free memory now", () => {
    const s = setup({ free: 9.8 * GB });
    const mem = createWorkerMemory({ settings: settings(), registry: s.registry, gate: s.gate });
    expect(mem.get()).toEqual({ minFreeGb: 3, freeBytes: 9.8 * GB });
    expect(s.gate.minFreeGb).toBe(3);
  });

  it("loads the saved value into the gate at startup", () => {
    const s = setup();
    createWorkerMemory({ settings: settings({ [WORKER_FREE_GB_KEY]: 6 }), registry: s.registry, gate: s.gate });
    expect(s.gate.minFreeGb).toBe(6);
  });

  it("saves, applies live (waiting workers start when it's lowered) and clamps", () => {
    const s = setup({ unity: 1 });
    const store = settings();
    const mem = createWorkerMemory({ settings: store, registry: s.registry, gate: s.gate });
    s.registry.start("worker-1", opts("a"), { gated: true });
    expect(s.agents.started).toEqual([]);
    expect(mem.set(2)).toEqual({ minFreeGb: 2, freeBytes: 2.1 * GB });
    expect(store.map.get(WORKER_FREE_GB_KEY)).toBe(2);
    expect(s.agents.started).toEqual(["a"]); // no 15 s wait
    expect(mem.set(99).minFreeGb).toBe(64);
    expect(mem.set(-1).minFreeGb).toBe(0);
    expect(() => mem.set(Number.NaN)).toThrow(/number/);
  });
});
