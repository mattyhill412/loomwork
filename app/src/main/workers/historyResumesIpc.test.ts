// history-resumes: workers:resumesFor, the batched resume read for the History view.
import { describe, expect, it, vi } from "vitest";
import { HistoryResumesChannels as C, RESUMES_FOR_MAX } from "@shared/wave10";
import type { WorkerResumeRecord } from "@shared/wave9";
import { registerHistoryResumesIpc, resumesFor } from "./ipc";

const rec = (at: string, afterCrash = true): WorkerResumeRecord => ({ at, afterCrash });
const store: Record<number, WorkerResumeRecord[]> = { 1: [rec("2026-11-20T10:00:00.000Z")], 3: [rec("a"), rec("b", false)] };
const resumes = (id: number): WorkerResumeRecord[] => store[id] ?? [];

describe("resumesFor", () => {
  it("returns only the ids that have records, reading each id once", () => {
    const spy = vi.fn(resumes);
    expect(resumesFor([1, 2, 3, 3, 4], spy)).toEqual({ 1: store[1], 3: store[3] });
    expect(spy).toHaveBeenCalledTimes(4);
  });
  it("is empty when no worker was resumed", () => {
    expect(resumesFor([2, 4], resumes)).toEqual({});
    expect(resumesFor([], resumes)).toEqual({});
  });
});

describe("registerHistoryResumesIpc", () => {
  it("serves workers:resumesFor in one call and checks its argument", async () => {
    const h = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const manager = { resumes: vi.fn(resumes) };
    registerHistoryResumesIpc({ handle: (c, l) => void h.set(c, l) }, manager);
    expect([...h.keys()]).toEqual([C.resumesFor]);
    expect(await h.get(C.resumesFor)!(null, [1, 2, 3])).toEqual({ 1: store[1], 3: store[3] });
    expect(() => h.get(C.resumesFor)!(null, 1)).toThrow(/list of worker ids/);
    expect(() => h.get(C.resumesFor)!(null, [1, "x"])).toThrow(/list of worker ids/);
    expect(() => h.get(C.resumesFor)!(null, [1.5])).toThrow(/list of worker ids/);
    expect(() => h.get(C.resumesFor)!(null, Array.from({ length: RESUMES_FOR_MAX + 1 }, (_, i) => i))).toThrow(/at most/);
  });
});
