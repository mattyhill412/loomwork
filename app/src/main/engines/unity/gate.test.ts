import { describe, expect, it } from "vitest";
import { GateTimeoutError, UnityGate } from "./gate";

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));
const plenty = (): number => 64 * 1024 ** 3;

describe("UnityGate", () => {
  it("defaults to 2 slots and 6 GB", () => {
    const g = new UnityGate();
    expect(g.maxConcurrent).toBe(2);
    expect(g.minFreeBytes).toBe(6 * 1024 ** 3);
  });

  it("caps concurrent runs and hands slots on as runs finish", async () => {
    const gate = new UnityGate({ maxConcurrent: 2, freeMemory: plenty, pollMs: 1000 });
    let peak = 0;
    const finishers: (() => void)[] = [];
    const started: number[] = [];
    const runs = [0, 1, 2, 3].map((i) =>
      gate.run(
        () =>
          new Promise<number>((resolve) => {
            started.push(i);
            peak = Math.max(peak, gate.running);
            finishers.push(() => resolve(i));
          }),
      ),
    );
    await tick(10);
    expect(started).toHaveLength(2);
    expect(gate.running).toBe(2);
    finishers.shift()!();
    await tick(10);
    expect(started).toHaveLength(3);
    while (finishers.length) {
      finishers.shift()!();
      await tick(10);
    }
    expect(await Promise.all(runs)).toEqual([0, 1, 2, 3]);
    expect(peak).toBe(2);
    expect(gate.running).toBe(0);
  });

  it("releases the slot when the run throws", async () => {
    const gate = new UnityGate({ maxConcurrent: 1, freeMemory: plenty });
    await expect(gate.run(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(gate.running).toBe(0);
  });

  it("waits while free RAM is below the threshold", async () => {
    let free = 1 * 1024 ** 3;
    const gate = new UnityGate({ minFreeBytes: 6 * 1024 ** 3, freeMemory: () => free, pollMs: 5 });
    let ran = false;
    const p = gate.run(async () => {
      ran = true;
    });
    await tick(30);
    expect(ran).toBe(false);
    free = 8 * 1024 ** 3;
    await p;
    expect(ran).toBe(true);
  });

  it("times out when RAM never frees up", async () => {
    const gate = new UnityGate({ freeMemory: () => 0, pollMs: 5, timeoutMs: 30 });
    await expect(gate.acquire()).rejects.toBeInstanceOf(GateTimeoutError);
  });

  it("an abort cancels a waiting run without taking a slot", async () => {
    const gate = new UnityGate({ maxConcurrent: 1, freeMemory: plenty, pollMs: 10_000 });
    const release = await gate.acquire();
    const ac = new AbortController();
    const waiting = gate.acquire(ac.signal);
    await tick(5);
    ac.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    expect(gate.running).toBe(1);
    release();
    release(); // double release is ignored
    expect(gate.running).toBe(0);
  });

  it("an already-aborted signal never runs", async () => {
    const gate = new UnityGate({ freeMemory: plenty });
    const ac = new AbortController();
    ac.abort();
    let ran = false;
    await expect(gate.run(async () => void (ran = true), ac.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(ran).toBe(false);
  });

  it("passes the signal to the running function", async () => {
    const gate = new UnityGate({ freeMemory: plenty });
    const ac = new AbortController();
    const seen = await gate.run(async (s) => s, ac.signal);
    expect(seen).toBe(ac.signal);
  });
});
