// resume-workers: workers:resume* and workers:limits IPC.
import { describe, expect, it, vi } from "vitest";
import { ResumeWorkersChannels as C } from "@shared/wave9";
import { registerResumeWorkersIpc } from "./ipc";

describe("registerResumeWorkersIpc", () => {
  it("routes every channel and checks its arguments", async () => {
    const h = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const m = {
      resume: vi.fn(async () => ({ id: 1 })),
      resumable: vi.fn(() => [1]),
      interrupted: vi.fn(() => []),
      resumeAll: vi.fn(async () => []),
      dismissInterrupted: vi.fn(),
      resumes: vi.fn(() => []),
    };
    const limits = { get: vi.fn(() => ({ maxWorkers: 4, unityRuns: 2, unityFreeGb: 8 })), set: vi.fn((p) => ({ maxWorkers: 4, unityRuns: 2, unityFreeGb: 8, ...p })), use: vi.fn(() => ({ running: 0, waiting: 0, cap: 4 })) };
    registerResumeWorkersIpc({ handle: (c, l) => void h.set(c, l) }, m as never, limits);
    expect([...h.keys()].sort()).toEqual(Object.values(C).sort());
    await h.get(C.resume)!(null, 1, "note");
    expect(m.resume).toHaveBeenCalledWith(1, "note");
    await h.get(C.resume)!(null, 2, 42);
    expect(m.resume).toHaveBeenLastCalledWith(2, undefined);
    expect(() => h.get(C.resume)!(null, "x")).toThrow(/worker id/);
    expect(() => h.get(C.resumeAll)!(null, "")).toThrow(/project id/);
    expect(h.get(C.resumable)!(null, "p1")).toEqual([1]);
    h.get(C.dismissInterrupted)!(null, "p1");
    expect(m.dismissInterrupted).toHaveBeenCalledWith("p1");
    expect(h.get(C.limitsSet)!(null, { maxWorkers: 6 })).toMatchObject({ maxWorkers: 6 });
    expect(() => h.get(C.limitsSet)!(null, null)).toThrow();
    expect(h.get(C.use)!(null)).toEqual({ running: 0, waiting: 0, cap: 4 });
  });
});
