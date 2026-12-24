import { beforeEach, describe, expect, it, vi } from "vitest";
import { UPDATE_CHECK_FAILED, UPDATES_REPO_URL, UpdatesChannels, updateChipText, type UpdateState } from "@shared/wave9";
import type { GitRunner } from "./check";
import { CHECK_INTERVAL_MS, createUpdateService, FIRST_CHECK_DELAY_MS, UPDATE_KEYS, type Timers } from "./service";
import { registerAppUpdates } from "./ipc";

function memSettings(init: Record<string, unknown> = {}) {
  const m = new Map<string, unknown>(Object.entries(init));
  return {
    map: m,
    get: <T,>(k: string) => (m.has(k) ? (m.get(k) as T) : null),
    set: (k: string, v: unknown) => (v == null ? m.delete(k) : m.set(k, JSON.parse(JSON.stringify(v)))),
  };
}

const tags = (...t: string[]): GitRunner => vi.fn(async () => ({ code: 0, stdout: t.map((x, i) => `${i}\trefs/tags/${x}\n`).join(""), stderr: "" }));
const failingRun = (): GitRunner => vi.fn(async () => ({ code: 128, stdout: "", stderr: "fatal: could not read Username" }));
let failing: GitRunner;
beforeEach(() => {
  failing = failingRun();
});

/** A fake clock: timers fire only when advanced. */
function fakeTimers() {
  let t = 0;
  let id = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    setTimeout: (fn, ms) => {
      pending.set(++id, { at: t + ms, fn });
      return id;
    },
    clearTimeout: (h) => void pending.delete(h as number),
  };
  const advance = async (ms: number) => {
    t += ms;
    for (;;) {
      const due = [...pending.entries()].filter(([, p]) => p.at <= t).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      pending.delete(due[0]);
      due[1].fn();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
  };
  return { timers, advance, pending };
}

const base = (over: Partial<Parameters<typeof createUpdateService>[0]> = {}) => ({
  currentVersion: "0.9.0",
  repoUrl: UPDATES_REPO_URL,
  run: tags("v0.9.0"),
  settings: memSettings(),
  now: () => new Date("2026-11-21T12:00:00Z"),
  ...over,
});

describe("update service", () => {
  it("finds a newer release", async () => {
    const svc = createUpdateService(base({ run: tags("v0.8.0", "v0.9.2", "v0.9.1", "junk") }));
    const s = await svc.check();
    expect(s).toMatchObject({ current: "0.9.0", latest: "0.9.2", latestTag: "v0.9.2", available: true, dismissed: false, error: null, checking: false, checkedAt: "2026-11-21T12:00:00.000Z" });
    expect(s.releaseUrl).toBe("https://github.com/mattyhill412/loomwork/releases/tag/v0.9.2");
    expect(updateChipText(s)).toBe("Update: 0.9.2");
  });

  it("up to date: nothing available", async () => {
    const s = await createUpdateService(base({ run: tags("v0.8.0", "v0.9.0") })).check();
    expect(s).toMatchObject({ latest: "0.9.0", available: false, error: null });
    expect(updateChipText(s)).toBeNull();
  });

  it("a letter release counts as newer", async () => {
    const s = await createUpdateService(base({ run: tags("v0.9.0a") })).check();
    expect(s.available).toBe(true);
  });

  it("a failed check is silent: error text for Settings, no chip, nothing thrown", async () => {
    const emitted: UpdateState[] = [];
    const s = await createUpdateService(base({ run: failing, emit: (x) => emitted.push(x) })).check();
    expect(s).toMatchObject({ available: false, error: UPDATE_CHECK_FAILED });
    expect(updateChipText(s)).toBeNull();
    expect(emitted.at(-1)?.error).toBe(UPDATE_CHECK_FAILED);
  });

  it("a failure after a good check hides the chip but keeps the release link", async () => {
    const settings = memSettings();
    let run = tags("v0.9.2");
    const svc = createUpdateService(base({ settings, run: (a, e) => run(a, e) }));
    await svc.check();
    run = failing;
    const s = await svc.check();
    expect(s).toMatchObject({ latestTag: "v0.9.2", available: false, error: UPDATE_CHECK_FAILED });
    expect(updateChipText(s)).toBeNull();
  });

  it("dismiss hides the chip for that version only", async () => {
    const settings = memSettings();
    let run = tags("v0.9.2");
    const svc = createUpdateService(base({ settings, run: (a, e) => run(a, e) }));
    await svc.check();
    const d = svc.dismiss("v0.9.2");
    expect(d.dismissed).toBe(true);
    expect(updateChipText(d)).toBeNull();
    expect(settings.map.get(UPDATE_KEYS.dismissed)).toBe("v0.9.2");
    run = tags("v0.9.3");
    const s = await svc.check();
    expect(s.dismissed).toBe(false);
    expect(updateChipText(s)).toBe("Update: 0.9.3");
    expect(() => svc.dismiss("nope")).toThrow();
  });

  it("remembers the last check and the dismissal across restarts", async () => {
    const settings = memSettings();
    const a = createUpdateService(base({ settings, run: tags("v0.9.2") }));
    await a.check();
    a.dismiss("v0.9.2");
    const b = createUpdateService(base({ settings, run: failing }));
    expect(b.state()).toMatchObject({ latestTag: "v0.9.2", available: true, dismissed: true, checkedAt: "2026-11-21T12:00:00.000Z" });
  });

  it("overlapping checks share one git call", async () => {
    const run = tags("v0.9.2");
    const svc = createUpdateService(base({ run }));
    await Promise.all([svc.check(), svc.check()]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("Download opens the release page", async () => {
    const openExternal = vi.fn();
    const svc = createUpdateService(base({ run: tags("v0.9.2"), openExternal }));
    await svc.openRelease();
    expect(openExternal).not.toHaveBeenCalled();
    await svc.check();
    await svc.openRelease();
    expect(openExternal).toHaveBeenCalledWith("https://github.com/mattyhill412/loomwork/releases/tag/v0.9.2");
  });
});

describe("scheduler", () => {
  it("checks 20 s after start, then every 6 hours, and stops cleanly", async () => {
    const clock = fakeTimers();
    const run = tags("v0.9.2");
    const svc = createUpdateService(base({ run, timers: clock.timers }));
    svc.start();
    svc.start(); // a second start doesn't double up
    await clock.advance(FIRST_CHECK_DELAY_MS - 1);
    expect(run).toHaveBeenCalledTimes(0);
    await clock.advance(1);
    expect(run).toHaveBeenCalledTimes(1);
    await clock.advance(CHECK_INTERVAL_MS - 1);
    expect(run).toHaveBeenCalledTimes(1);
    await clock.advance(1);
    expect(run).toHaveBeenCalledTimes(2);
    svc.stop();
    expect(clock.pending.size).toBe(0);
    await clock.advance(CHECK_INTERVAL_MS * 3);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("keeps going after a failed check", async () => {
    const clock = fakeTimers();
    const svc = createUpdateService(base({ run: failing, timers: clock.timers }));
    svc.start();
    await clock.advance(FIRST_CHECK_DELAY_MS);
    await clock.advance(CHECK_INTERVAL_MS);
    expect(failing).toHaveBeenCalledTimes(2);
    svc.stop();
  });

  it("disabled (smoke): never schedules and Check now runs nothing", async () => {
    const clock = fakeTimers();
    const run = tags("v0.9.2");
    const svc = createUpdateService(base({ run, timers: clock.timers, enabled: false }));
    svc.start();
    expect(clock.pending.size).toBe(0);
    const s = await svc.check();
    expect(run).not.toHaveBeenCalled();
    expect(s).toMatchObject({ checkedAt: null, error: null, available: false });
  });
});

describe("registerAppUpdates", () => {
  const ipcFake = () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    return { handlers, handle: (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handlers.set(c, fn) };
  };
  it("registers updates:* and pushes state to open windows", async () => {
    const ipc = ipcFake();
    const sent: unknown[][] = [];
    const win = { isDestroyed: () => false, webContents: { send: (...a: unknown[]) => void sent.push(a) } };
    const svc = registerAppUpdates(ipc, { settings: memSettings() } as never, {
      version: "0.9.0",
      appPath: "Z:\\definitely-missing",
      cwd: ".",
      windows: { getAllWindows: () => [win] },
      openExternal: async () => {},
      env: {},
      run: tags("v0.9.2"),
    });
    svc.stop();
    expect([...ipc.handlers.keys()].sort()).toEqual([UpdatesChannels.check, UpdatesChannels.dismiss, UpdatesChannels.openRelease, UpdatesChannels.state].sort());
    const s = (await ipc.handlers.get(UpdatesChannels.check)!({})) as UpdateState;
    expect(s.available).toBe(true);
    expect(sent.at(-1)?.[0]).toBe(UpdatesChannels.stateUpdate);
  });
  it("under GREENLIGHT_SMOKE the real check never runs", async () => {
    const ipc = ipcFake();
    const run = tags("v0.9.2");
    registerAppUpdates(ipc, { settings: memSettings() } as never, {
      version: "0.9.0",
      appPath: ".",
      cwd: ".",
      windows: { getAllWindows: () => [] },
      openExternal: async () => {},
      env: { GREENLIGHT_SMOKE: "1" },
      run,
    });
    await ipc.handlers.get(UpdatesChannels.check)!({});
    expect(run).not.toHaveBeenCalled();
  });
});
