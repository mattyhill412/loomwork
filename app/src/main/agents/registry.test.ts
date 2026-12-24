import { describe, expect, it } from "vitest";
import type { AgentEvent, AgentEventMessage } from "@shared/ipc";
import { AgentRegistry } from "./registry";
import type { AgentExit, AgentHandle, RunAgentOptions } from "./runAgent";
import { fakeClaude, fixturePath, tempDir } from "./testkit";
import { COMMANDER_AGENT_PREFIX } from "@shared/wave";

interface Ctl {
  finish: (e?: Partial<AgentExit>) => void;
  emit: (e: AgentEvent) => void;
  cancelled: boolean;
}

/** A controllable in-memory agent. */
function fakeRun() {
  const started: string[] = [];
  const handles = new Map<string, Ctl>();
  const run = (opts: RunAgentOptions): AgentHandle => {
    const id = opts.runId!;
    started.push(id);
    const listeners = new Set<(e: AgentEvent) => void>();
    let finish!: (e?: Partial<AgentExit>) => void;
    const done = new Promise<AgentExit>((r) => {
      finish = (e = {}) => r({ exitCode: 0, signal: null, cancelled: false, isError: false, transcriptPath: "", ...e });
    });
    const ctl: Ctl = { finish, emit: (e) => listeners.forEach((l) => l(e)), cancelled: false };
    handles.set(id, ctl);
    return {
      runId: id,
      transcriptPath: "",
      sessionId: undefined,
      events: [],
      onEvent: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      [Symbol.asyncIterator]: () => ({ next: async () => ({ value: undefined, done: true }) }),
      done,
      cancel: () => {
        ctl.cancelled = true;
        finish({ cancelled: true, isError: true });
      },
    };
  };
  return { run, started, handles };
}

const opts = (id: string): RunAgentOptions => ({ claude: { path: "x" }, prompt: "p", cwd: "C:\\w", logsDir: "C:\\l", runId: id });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("AgentRegistry", () => {
  it("defaults to a cap of 4 and queues the rest FIFO", async () => {
    const f = fakeRun();
    const reg = new AgentRegistry({ run: f.run });
    expect(reg.cap).toBe(4);
    for (const id of ["a", "b", "c", "d", "e", "f"]) reg.start(id, opts(id));
    expect(f.started).toEqual(["a", "b", "c", "d"]);
    expect(reg.queuedIds).toEqual(["e", "f"]);
    expect(reg.list().map((i) => i.status)).toEqual(["running", "running", "running", "running", "queued", "queued"]);

    f.handles.get("c")!.finish();
    await tick();
    expect(f.started).toEqual(["a", "b", "c", "d", "e"]);
    expect(reg.get("c")!.status).toBe("done");
    // Nobody running was killed to make room.
    expect([...f.handles.values()].some((h) => h.cancelled)).toBe(false);
  });

  it("never cancels running agents when the cap is lowered; raising it drains the queue", async () => {
    const f = fakeRun();
    const reg = new AgentRegistry({ maxConcurrent: 2, run: f.run });
    for (const id of ["a", "b", "c", "d"]) reg.start(id, opts(id));
    reg.setCap(1);
    expect(reg.runningCount).toBe(2);
    expect([...f.handles.values()].some((h) => h.cancelled)).toBe(false);
    f.handles.get("a")!.finish();
    await tick();
    expect(f.started).toEqual(["a", "b"]); // b still running, cap 1
    reg.setCap(3);
    expect(f.started).toEqual(["a", "b", "c", "d"]);
  });

  it("cancels queued agents without starting them, and running ones via their handle", async () => {
    const f = fakeRun();
    const reg = new AgentRegistry({ maxConcurrent: 1, run: f.run });
    const a = reg.start("a", opts("a"));
    const b = reg.start("b", opts("b"));
    b.cancel();
    expect(await b.done).toEqual({ cancelled: true, queued: true });
    a.cancel();
    expect(await a.done).toMatchObject({ cancelled: true });
    expect(reg.get("a")!.status).toBe("cancelled");
    expect(f.started).toEqual(["a"]);
  });

  it("forwards events tagged with the agent id and records session id and cost", () => {
    const f = fakeRun();
    const reg = new AgentRegistry({ run: f.run });
    const msgs: AgentEventMessage[] = [];
    reg.onEvent((m) => msgs.push(m));
    reg.start("a", opts("a"));
    f.handles.get("a")!.emit({ kind: "init", sessionId: "s1", tools: [] });
    f.handles.get("a")!.emit({ kind: "result", subtype: "success", isError: false, costUsd: 0.5 });
    expect(msgs.map((m) => m.agentId)).toEqual(["a", "a"]);
    expect(reg.get("a")).toMatchObject({ sessionId: "s1", costUsd: 0.5 });
    expect(() => reg.start("a", opts("a"))).toThrow(/already running/);
  });

  it("marks an agent failed if it can't be started, and moves on", async () => {
    let first = true;
    const f = fakeRun();
    const reg = new AgentRegistry({
      maxConcurrent: 1,
      run: (o) => {
        if (first) {
          first = false;
          throw new Error("bad opts");
        }
        return f.run(o);
      },
    });
    const a = reg.start("a", opts("a"));
    reg.start("b", opts("b"));
    expect(await a.done).toMatchObject({ isError: true, error: "bad opts" });
    expect(f.started).toEqual(["b"]);
  });

  it("runs real (fake-claude) processes through the queue", async () => {
    const dir = tempDir();
    const reg = new AgentRegistry({ maxConcurrent: 1 });
    const mk = (id: string): RunAgentOptions => ({
      claude: fakeClaude({ FAKE_CLAUDE_FIXTURE: fixturePath("hello.jsonl") }),
      prompt: "hi",
      cwd: dir,
      logsDir: dir,
      runId: id,
    });
    const a = reg.start("a", mk("a"));
    const b = reg.start("b", mk("b"));
    expect(reg.get("b")!.status).toBe("queued");
    await Promise.all([a.done, b.done]);
    expect(reg.list().map((i) => [i.status, i.sessionId])).toEqual([
      ["done", "00000000-0000-4000-8000-000000000001"],
      ["done", "00000000-0000-4000-8000-000000000001"],
    ]);
  }, 15_000);

  describe("a final result event on every exit (the status pill never sticks)", () => {
    // The renderer's pill (state/commanderBusy.ts) clears on a result event; polish.test.tsx feeds it these.
    const pill = (msgs: AgentEventMessage[]): boolean => msgs.some((m) => m.event.kind === "init") && msgs.at(-1)?.event.kind !== "result";

    it("a cancelled run without a result line still ends with one, and the pill clears", async () => {
      const f = fakeRun();
      const reg = new AgentRegistry({ run: f.run });
      const msgs: AgentEventMessage[] = [];
      reg.onEvent((m) => msgs.push(m));
      const id = `${COMMANDER_AGENT_PREFIX.plan}x`;
      const q = reg.start(id, opts(id));
      f.handles.get(id)!.emit({ kind: "init", sessionId: "s1", tools: [] });
      expect(pill(msgs)).toBe(true);
      q.cancel();
      await q.done;
      expect(msgs.at(-1)).toEqual({ agentId: id, event: { kind: "result", subtype: "cancelled", isError: true } });
      expect(pill(msgs)).toBe(false);
    });

    it("a crashed run without a result line still ends with one, and the pill clears", async () => {
      const f = fakeRun();
      const reg = new AgentRegistry({ run: f.run });
      const msgs: AgentEventMessage[] = [];
      reg.onEvent((m) => msgs.push(m));
      const id = `${COMMANDER_AGENT_PREFIX.review}y`;
      const q = reg.start(id, opts(id));
      f.handles.get(id)!.emit({ kind: "init", sessionId: "s1", tools: [] });
      expect(pill(msgs)).toBe(true);
      f.handles.get(id)!.finish({ exitCode: 1, isError: true, error: "claude crashed" });
      await q.done;
      expect(msgs.at(-1)!.event).toMatchObject({ kind: "result", subtype: "exited_without_result", isError: true });
      expect(pill(msgs)).toBe(false);
    });

    it("a run that sent its own result doesn't get a second one", async () => {
      const f = fakeRun();
      const reg = new AgentRegistry({ run: f.run });
      const msgs: AgentEventMessage[] = [];
      reg.onEvent((m) => msgs.push(m));
      const q = reg.start("a", opts("a"));
      f.handles.get("a")!.emit({ kind: "result", subtype: "success", isError: false });
      f.handles.get("a")!.finish();
      await q.done;
      expect(msgs.filter((m) => m.event.kind === "result")).toHaveLength(1);
    });
  });
});
