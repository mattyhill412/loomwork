import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAgent } from "../../agents/runAgent";
import { fakeClaude, fixturePath, tempDir } from "../../agents/testkit";
import { runGuarded } from "./guard";
import {
  applyLowPriority,
  liveJobWorkers,
  lowPriorityOn,
  lowerPriority,
  setLightLoadSettings,
  setPriorityDepsForTests,
  withJobWorkers,
  type PriorityDeps,
} from "./lightLoad";
import type { ProcessRunner } from "./run";

const BELOW = 10;
const fakeOs = (platform: NodeJS.Platform = "win32", fail = false) => {
  const setPriority = vi.fn((_pid: number, _p: number) => {
    if (fail) throw new Error("ESRCH");
  });
  const deps: PriorityDeps = { platform, setPriority, belowNormal: BELOW };
  return { deps, setPriority };
};
const settingsOf = (values: Record<string, unknown>) => vi.fn((key: string) => values[key] ?? null);

afterEach(() => {
  setLightLoadSettings(null);
  setPriorityDepsForTests(null);
});

describe("lowerPriority", () => {
  it("sets below-normal on Windows", () => {
    const { deps, setPriority } = fakeOs();
    expect(lowerPriority(1234, deps)).toBe(true);
    expect(setPriority).toHaveBeenCalledWith(1234, BELOW);
  });

  it("sets it on a Mac too", () => {
    const { deps, setPriority } = fakeOs("darwin");
    expect(lowerPriority(1234, deps)).toBe(true);
    expect(setPriority).toHaveBeenCalledWith(1234, BELOW);
  });

  it("does nothing elsewhere or without a real pid (failed spawn)", () => {
    const { deps, setPriority } = fakeOs("linux");
    expect(lowerPriority(1234, deps)).toBe(false);
    const win = fakeOs();
    for (const pid of [undefined, 0, -1, 1.5]) expect(lowerPriority(pid, win.deps)).toBe(false);
    expect(setPriority).not.toHaveBeenCalled();
    expect(win.setPriority).not.toHaveBeenCalled();
  });

  it("never throws when the OS refuses (process gone, no rights)", () => {
    const { deps, setPriority } = fakeOs("win32", true);
    expect(lowerPriority(1234, deps)).toBe(false);
    expect(setPriority).toHaveBeenCalledOnce();
  });
});

describe("live settings", () => {
  it("defaults to lower priority on and Auto threads, with no settings or a broken reader", () => {
    expect(lowPriorityOn()).toBe(true);
    expect(liveJobWorkers()).toBeNull();
    setLightLoadSettings(() => {
      throw new Error("store closed");
    });
    expect(lowPriorityOn()).toBe(true);
    expect(liveJobWorkers()).toBeNull();
  });

  it("reads the settings again at every call", () => {
    const values: Record<string, unknown> = {};
    const read = settingsOf(values);
    setLightLoadSettings(read);
    const { deps, setPriority } = fakeOs();
    setPriorityDepsForTests(deps);

    expect(applyLowPriority(1)).toBe(true);
    values["unity.lowPriority"] = "false";
    expect(applyLowPriority(2)).toBe(false);
    values["unity.lowPriority"] = "true";
    expect(applyLowPriority(3)).toBe(true);
    expect(setPriority.mock.calls).toEqual([[1, BELOW], [3, BELOW]]);

    expect(liveJobWorkers()).toBeNull();
    values["unity.jobWorkers"] = "4";
    expect(liveJobWorkers()).toBe(4);
    values["unity.jobWorkers"] = "3"; // not a choice: Auto
    expect(liveJobWorkers()).toBeNull();
    expect(read).toHaveBeenCalledWith("unity.lowPriority");
  });
});

describe("withJobWorkers", () => {
  it("adds the flag only when a limit is set", () => {
    expect(withJobWorkers(["-batchmode"], null)).toEqual(["-batchmode"]);
    expect(withJobWorkers(["-batchmode"], 2)).toEqual(["-batchmode", "-job-worker-count", "2"]);
    expect(withJobWorkers(["-job-worker-count", "8"], 2)).toEqual(["-job-worker-count", "8"]);
  });
});

describe("runGuarded applies both", () => {
  const guarded = (runProcess: ProcessRunner) =>
    runGuarded({
      runProcess,
      command: { path: "Unity.exe" },
      args: ["-batchmode", "-quit"],
      cwd: tempDir(),
      env: {},
      limitMs: 10_000,
      quitGraceMs: 10_000,
      logPollMs: 1_000,
      killImportWorkers: async () => {},
    });

  it("adds -job-worker-count and lowers the started Unity's priority when set", async () => {
    setLightLoadSettings(settingsOf({ "unity.jobWorkers": "8" }));
    const { deps, setPriority } = fakeOs();
    setPriorityDepsForTests(deps);
    let args: string[] = [];
    const r = await guarded(async (_f, a, o) => {
      args = a;
      o.onSpawn?.(4321);
      return 0;
    });
    expect(r.code).toBe(0);
    expect(args).toEqual(["-batchmode", "-quit", "-job-worker-count", "8"]);
    expect(setPriority).toHaveBeenCalledWith(4321, BELOW);
  });

  it("leaves args and priority alone when Auto and turned off", async () => {
    setLightLoadSettings(settingsOf({ "unity.lowPriority": "false" }));
    const { deps, setPriority } = fakeOs();
    setPriorityDepsForTests(deps);
    let args: string[] = [];
    await guarded(async (_f, a, o) => {
      args = a;
      o.onSpawn?.(4321);
      return 0;
    });
    expect(args).toEqual(["-batchmode", "-quit"]);
    expect(setPriority).not.toHaveBeenCalled();
  });

  it("a Unity that fails to start (no pid) is not touched and the run still ends", async () => {
    const { deps, setPriority } = fakeOs();
    setPriorityDepsForTests(deps);
    const r = await guarded(async (_f, _a, o) => {
      o.onSpawn?.(undefined);
      return null;
    });
    expect(r.code).toBeNull();
    expect(setPriority).not.toHaveBeenCalled();
  });
});

describe("runAgent applies lower priority", () => {
  const run = (claude = fakeClaude({ FAKE_CLAUDE_FIXTURE: fixturePath("tool-use.jsonl") })) => {
    const dir = tempDir();
    return runAgent({ claude, prompt: "hi", cwd: dir, logsDir: join(dir, "logs") });
  };

  it("lowers the Claude process when on", async () => {
    const { deps, setPriority } = fakeOs();
    setPriorityDepsForTests(deps);
    const h = run();
    await h.done;
    expect(setPriority).toHaveBeenCalledOnce();
    const [pid, p] = setPriority.mock.calls[0];
    expect(Number.isInteger(pid) && pid > 0).toBe(true);
    expect(p).toBe(BELOW);
  });

  it("doesn't when turned off", async () => {
    setLightLoadSettings(settingsOf({ "unity.lowPriority": false }));
    const { deps, setPriority } = fakeOs();
    setPriorityDepsForTests(deps);
    await run().done;
    expect(setPriority).not.toHaveBeenCalled();
  });

  it("a claude that fails to start isn't touched and still reports an error", async () => {
    const { deps, setPriority } = fakeOs();
    setPriorityDepsForTests(deps);
    const exit = await run({ path: join(tempDir(), "no-such-claude.exe") }).done;
    expect(exit.isError).toBe(true);
    expect(setPriority).not.toHaveBeenCalled();
  });
});
