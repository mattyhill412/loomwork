import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acquireIntegrationLock, integrationLockHolder, IntegrationLockAbortedError, withIntegrationLock } from "./integrationLock";

const path = (name: string): string => join("C:\\wt", name, "_integrate");

describe("integration lock", () => {
  it("runs users of one path one after the other, first come first served", async () => {
    const p = path("order");
    const order: string[] = [];
    const waitedOn: string[] = [];
    const step = (name: string, ms: number) => async () => {
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}:end`);
    };
    await Promise.all([
      withIntegrationLock(p, "merge", step("merge", 30)),
      withIntegrationLock(p, "build", step("build1", 5), { onWait: (h) => waitedOn.push(h.user) }),
      withIntegrationLock(p, "build", step("build2", 5)),
    ]);
    expect(order).toEqual(["merge:start", "merge:end", "build1:start", "build1:end", "build2:start", "build2:end"]);
    expect(waitedOn).toEqual(["merge"]);
    expect(integrationLockHolder(p)).toBeNull();
  });

  it("different paths don't wait for each other; the same path in another case does (Windows)", async () => {
    const release = await acquireIntegrationLock(path("a"), "merge");
    const other = await acquireIntegrationLock(path("b"), "build");
    other();
    expect(integrationLockHolder(path("a"))?.user).toBe("merge");
    if (process.platform === "win32") expect(integrationLockHolder(path("A"))?.user).toBe("merge");
    release();
    release(); // extra calls are ignored
    expect(integrationLockHolder(path("a"))).toBeNull();
  });

  it("a cancelled waiter leaves the queue", async () => {
    const p = path("abort");
    const release = await acquireIntegrationLock(p, "merge");
    const ac = new AbortController();
    const waiting = acquireIntegrationLock(p, "build", { signal: ac.signal });
    ac.abort();
    await expect(waiting).rejects.toBeInstanceOf(IntegrationLockAbortedError);
    release();
    expect(integrationLockHolder(p)).toBeNull();
    await expect(acquireIntegrationLock(p, "build", { signal: ac.signal })).rejects.toBeInstanceOf(IntegrationLockAbortedError);
  });

  it("releases after a throw", async () => {
    const p = path("throw");
    await expect(withIntegrationLock(p, "merge", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(integrationLockHolder(p)).toBeNull();
  });
});
