import { describe, expect, it, vi } from "vitest";
import { WaveChannels, type WorkerView } from "@shared/wave";
import type { WorkerManager } from "../contracts";
import { registerWorkerIpc, windowsSender } from "./ipc";

const view = { id: 1, slug: "a", state: "running" } as WorkerView;

function fakeManager(): WorkerManager & { emit(w: WorkerView): void } {
  const ls = new Set<(w: WorkerView) => void>();
  return {
    launch: vi.fn(),
    list: vi.fn(() => [view]),
    get: vi.fn(),
    answer: vi.fn(async () => view),
    markMerged: vi.fn(),
    remove: vi.fn(),
    onUpdate: (l) => {
      ls.add(l);
      return () => ls.delete(l);
    },
    emit: (w) => ls.forEach((l) => l(w)),
  };
}

describe("registerWorkerIpc", () => {
  it("handles workers:list and workers:answer and pushes workers:update", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const send = vi.fn();
    const m = fakeManager();
    const off = registerWorkerIpc(m, { handle: (c, l) => void handlers.set(c, l) }, send);

    expect(handlers.get(WaveChannels.workersList)!({}, "p1")).toEqual([view]);
    expect(m.list).toHaveBeenCalledWith("p1");
    await expect(handlers.get(WaveChannels.workersAnswer)!({}, 1, "yes")).resolves.toEqual(view);
    expect(m.answer).toHaveBeenCalledWith(1, "yes");
    expect(() => handlers.get(WaveChannels.workersList)!({}, 5)).toThrow();
    expect(() => handlers.get(WaveChannels.workersAnswer)!({}, "1", "yes")).toThrow();

    m.emit(view);
    expect(send).toHaveBeenCalledWith(WaveChannels.workerUpdate, view);
    off();
    m.emit(view);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("windowsSender skips destroyed windows", () => {
    const a = { isDestroyed: () => false, webContents: { send: vi.fn() } };
    const b = { isDestroyed: () => true, webContents: { send: vi.fn() } };
    windowsSender({ getAllWindows: () => [a, b] })("workers:update", view);
    expect(a.webContents.send).toHaveBeenCalledWith("workers:update", view);
    expect(b.webContents.send).not.toHaveBeenCalled();
  });
});
