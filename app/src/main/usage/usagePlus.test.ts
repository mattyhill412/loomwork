// usage-plus: counting without cache reads, the pause near the window line, and per-wave usage.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UsageRunTag, UsageSettings } from "@shared/wave8";
import { MEMORY, openStore, type Store } from "../store";
import { countedTokens, sanitizeSettings, summarize, waveUsage, pauseState, type AggregateInput } from "./aggregate";
import { appLaunchGate } from "./gate";
import type { StoredEntry } from "./repo";
import { usageRepo } from "./repo";
import { createUsageService, USAGE_SETTINGS_KEY, type UsageService } from "./service";

const stores: Store[] = [];
const services: UsageService[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.stop();
  for (const s of stores.splice(0)) s.close();
  vi.useRealTimers();
});

const entry = (ts: Date, o: Partial<StoredEntry> = {}): StoredEntry => ({
  sessionId: "s1",
  ts: ts.toISOString(),
  model: "claude-opus-5-5",
  input: 100,
  output: 50,
  cacheWrite5m: 25,
  cacheWrite1h: 25,
  cacheRead: 800,
  costUsd: 0.01,
  ...o,
});

const settings = (o: Partial<UsageSettings> = {}): UsageSettings => sanitizeSettings({ plan: "max5", windowWarnTokens: null, weekWarnTokens: null, weeklyReset: null, includeOutside: true, ...o });

describe("counting cache reads", () => {
  it("counts input + output + cache writes by default, everything when asked", () => {
    const t = { input: 100, output: 50, cacheWrite5m: 25, cacheWrite1h: 25, cacheRead: 800, total: 1000, costUsd: 0, messages: 1, sessions: 1 };
    expect(countedTokens(t, false)).toBe(200);
    expect(countedTokens(t, undefined)).toBe(200);
    expect(countedTokens(t, true)).toBe(1000);
  });

  it("defaults countCacheReads off and the pause off at 90 %", () => {
    expect(sanitizeSettings({})).toMatchObject({ countCacheReads: false, pauseNearLine: false, pausePercent: 90 });
    expect(sanitizeSettings({ countCacheReads: true, pauseNearLine: true, pausePercent: 75 })).toMatchObject({ countCacheReads: true, pauseNearLine: true, pausePercent: 75 });
    expect(sanitizeSettings({ pausePercent: 0 }).pausePercent).toBe(90);
    expect(sanitizeSettings({ pausePercent: 140 }).pausePercent).toBe(90);
  });

  it("computes warning levels and burn rate on the chosen basis", () => {
    const now = new Date(2026, 10, 20, 12, 30).getTime();
    const base: AggregateInput = {
      entries: [entry(new Date(2026, 10, 20, 12, 0)), entry(new Date(2026, 10, 20, 12, 10))],
      tags: new Map(),
      settings: settings({ windowWarnTokens: 1000, weekWarnTokens: 500 }),
      now,
    };
    // Without cache reads: 400 of 1000 (ok), 400 of 500 (near).
    const off = summarize(base);
    expect(off.window!.totals.total).toBe(2000); // the totals still carry every count
    expect(off.warnings).toEqual([
      expect.objectContaining({ id: "window", usedTokens: 400, level: "ok" }),
      expect.objectContaining({ id: "week", usedTokens: 400, level: "near" }),
    ]);
    expect(off.burnPerHour).toBe(800); // 400 in the 30 minutes since the window started
    // With cache reads: 2000 of 1000 and of 500, both over.
    const on = summarize({ ...base, settings: settings({ windowWarnTokens: 1000, weekWarnTokens: 500, countCacheReads: true }) });
    expect(on.warnings.map((w) => [w.id, w.usedTokens, w.level])).toEqual([
      ["window", 2000, "over"],
      ["week", 2000, "over"],
    ]);
    expect(on.burnPerHour).toBe(4000);
  });
});

describe("pause near the window line", () => {
  const now = new Date(2026, 10, 20, 12, 48).getTime();
  const win = { window: summarize({ entries: [entry(new Date(2026, 10, 20, 12, 0), { cacheRead: 0 })], tags: new Map(), settings: settings(), now }).window };

  it("is off by default and needs a window line and an active window", () => {
    expect(pauseState(win, settings({ windowWarnTokens: 100 }), now)).toEqual({ paused: false });
    expect(pauseState(win, settings({ pauseNearLine: true }), now)).toEqual({ paused: false });
    expect(pauseState({}, settings({ pauseNearLine: true, windowWarnTokens: 100 }), now)).toEqual({ paused: false });
  });

  it("pauses at N % of the line with a plain reason", () => {
    // 200 counted tokens; line 220 -> 91 % >= 90 %.
    const p = pauseState(win, settings({ pauseNearLine: true, windowWarnTokens: 220 }), now);
    expect(p).toMatchObject({ paused: true, usedTokens: 200, limitTokens: 220, percent: 90 });
    expect(p.reason).toBe("Waiting: your usage is near your 5-hour line. Resets in 4 h 12 min.");
    expect(pauseState(win, settings({ pauseNearLine: true, windowWarnTokens: 250 }), now).paused).toBe(false); // 80 %
    expect(pauseState(win, settings({ pauseNearLine: true, windowWarnTokens: 250, pausePercent: 80 }), now).paused).toBe(true);
  });
});

describe("pause gate in the service (fake clock, fake usage)", () => {
  function setup(s: Partial<UsageSettings>) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 20, 12, 48));
    const store = openStore(MEMORY);
    stores.push(store);
    store.settings.set(USAGE_SETTINGS_KEY, { plan: "max5", windowWarnTokens: null, weekWarnTokens: null, weeklyReset: null, includeOutside: true, ...s });
    usageRepo(store.db).saveEntries([
      { key: "m1:r1", sessionId: "s1", ts: new Date(2026, 10, 20, 12, 0).toISOString(), model: "claude-opus-5-5", input: 100, output: 100, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 5000, logProject: "x" },
    ]);
    const pauses: unknown[] = [];
    const svc = createUsageService({ db: store.db, settings: store.settings, logsDir: null, now: () => new Date(Date.now()), emitPause: (p) => pauses.push(p) });
    services.push(svc);
    return { svc, pauses };
  }

  it("is off by default: the app gate stays open", async () => {
    const { svc } = setup({ windowWarnTokens: 100 });
    svc.start();
    expect(appLaunchGate.blocked()).toBeNull();
    expect(await svc.usagePause()).toEqual({ paused: false });
  });

  it("closes near the line, and opens on its own when the window resets", async () => {
    const { svc, pauses } = setup({ windowWarnTokens: 210, pauseNearLine: true });
    const changes = vi.fn();
    const off = appLaunchGate.onChange(changes);
    svc.start();
    expect(appLaunchGate.blocked()).toBe("Waiting: your usage is near your 5-hour line. Resets in 4 h 12 min.");
    expect(await svc.usagePause()).toMatchObject({ paused: true, usedTokens: 200, limitTokens: 210 });
    expect(pauses).toEqual([expect.objectContaining({ paused: true })]);

    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(appLaunchGate.blocked()).toMatch(/Resets in 3 h 12 min\.$/);

    changes.mockClear();
    vi.advanceTimersByTime(3 * 60 * 60 * 1000 + 13 * 60 * 1000); // past 17:00, the window's end
    expect(appLaunchGate.blocked()).toBeNull();
    expect(changes).toHaveBeenCalled();
    expect(pauses.at(-1)).toEqual({ paused: false });
    off();
  });

  it("opens when the user raises the line, and counts cache reads only when asked", async () => {
    const { svc } = setup({ windowWarnTokens: 210, pauseNearLine: true });
    svc.start();
    expect(appLaunchGate.blocked()).not.toBeNull();
    const cur = await svc.usageSettingsGet();
    await svc.usageSettingsSave({ ...cur, windowWarnTokens: 1000 });
    expect(appLaunchGate.blocked()).toBeNull();
    await svc.usageSettingsSave({ ...cur, windowWarnTokens: 1000, countCacheReads: true }); // 5200 of 1000
    expect(appLaunchGate.blocked()).not.toBeNull();
    svc.stop();
    expect(appLaunchGate.blocked()).toBeNull(); // unplugged
  });
});

describe("usage per wave and per task", () => {
  it("adds up every run tagged with the project and wave, grouped per worker", () => {
    const at = new Date(2026, 10, 20, 10);
    const tag = (t: Partial<UsageRunTag> & Pick<UsageRunTag, "sessionId" | "kind">): [string, UsageRunTag] => [t.sessionId, { startedAt: "", ...t }];
    const tags = new Map([
      tag({ sessionId: "w1", kind: "worker", projectId: "p1", waveId: 3, workerId: 7, label: "frog-boss" }),
      tag({ sessionId: "w1b", kind: "worker", projectId: "p1", waveId: 3, workerId: 7, label: "frog-boss" }),
      tag({ sessionId: "rv", kind: "review", projectId: "p1", waveId: 3, workerId: 7, label: "Review frog-boss" }),
      tag({ sessionId: "w2", kind: "worker", projectId: "p1", waveId: 3, workerId: 8, label: "shop" }),
      tag({ sessionId: "pl", kind: "planning", projectId: "p1", waveId: 3, label: "Plan wave 3" }),
      tag({ sessionId: "other-wave", kind: "worker", projectId: "p1", waveId: 4, workerId: 9, label: "later" }),
      tag({ sessionId: "other-project", kind: "worker", projectId: "p2", waveId: 3, workerId: 10, label: "elsewhere" }),
    ]);
    const entries = ["rv", "w1", "w1b", "w2", "pl", "other-wave", "other-project", "outside"].map((s) => entry(at, { sessionId: s }));
    const r = waveUsage({ entries, tags, settings: settings(), now: at.getTime() + 1000 }, "p1", 3);
    expect(r.totals).toMatchObject({ total: 5000, messages: 5, sessions: 5, costUsd: 0.05 });
    expect(r.runs.map((x) => [x.key, x.label, x.kind, x.totals.total])).toEqual([
      ["worker:7", "frog-boss", "worker", 3000],
      ["planning:Plan wave 3", "Plan wave 3", "planning", 1000],
      ["worker:8", "shop", "worker", 1000],
    ]);
    expect(r.runs[0]!.workerId).toBe(7);
  });

  it("is served by the service", async () => {
    const store = openStore(MEMORY);
    stores.push(store);
    const svc = createUsageService({ db: store.db, settings: store.settings, logsDir: null });
    services.push(svc);
    svc.saveTag({ sessionId: "w1", kind: "worker", projectId: "p1", waveId: 2, workerId: 1, label: "a", startedAt: "" });
    usageRepo(store.db).saveEntries([{ key: "k", sessionId: "w1", ts: new Date().toISOString(), model: "claude-opus-5-5", input: 10, output: 5, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, logProject: "x" }]);
    const r = await svc.usageForWave("p1", 2);
    expect(r).toMatchObject({ projectId: "p1", waveN: 2, totals: { total: 15 } });
    expect(r.runs).toHaveLength(1);
    await expect(svc.usageForWave("p1", Number.NaN)).rejects.toThrow();
  });
});
