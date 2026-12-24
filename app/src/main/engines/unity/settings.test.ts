// Unity time limits come from the app's settings (`unity.timeoutMinutes.<kind>`) and are read at the start of every
// run, so a changed limit applies to the next run without a restart. Fake Unity only.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MEMORY, openStore } from "../../store";
import { createUnityPack, liveTimeoutMs, setUnitySettings } from "./index";
import { UnityGate } from "./gate";
import { timeoutFromSettings, timeoutSettingKey } from "./guard";

const fixture = join(__dirname, "fixtures", "fake-unity.mjs");

function unityProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "loomwork-unity-settings-"));
  mkdirSync(join(dir, "ProjectSettings"), { recursive: true });
  writeFileSync(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.23f1\n");
  return dir;
}

afterEach(() => setUnitySettings(null));

describe("timeoutFromSettings", () => {
  it("turns a positive number of minutes into ms and ignores anything else", () => {
    const values: Record<string, unknown> = {};
    const read = (k: string): unknown => values[k];
    expect(timeoutFromSettings(read, "compile")).toBeUndefined();
    expect(timeoutFromSettings(null, "compile")).toBeUndefined();
    values[timeoutSettingKey("compile")] = 5;
    expect(timeoutFromSettings(read, "compile")).toBe(300_000);
    values[timeoutSettingKey("tests")] = "2";
    expect(timeoutFromSettings(read, "tests")).toBe(120_000);
    for (const bad of [0, -3, "soon", "", Number.NaN, true, { minutes: 4 }]) {
      values[timeoutSettingKey("build")] = bad;
      expect(timeoutFromSettings(read, "build")).toBeUndefined();
    }
    expect(timeoutFromSettings(() => { throw new Error("db closed"); }, "build")).toBeUndefined();
  });
});

describe("live time limits", () => {
  it("are read from the store's settings each time, so changes apply without a restart", () => {
    const store = openStore(MEMORY);
    try {
      expect(liveTimeoutMs("compile")).toBeUndefined(); // before the store opens: the defaults
      setUnitySettings((k) => store.settings.get(k));
      expect(liveTimeoutMs("compile")).toBeUndefined();
      store.settings.set(timeoutSettingKey("compile"), 3);
      expect(liveTimeoutMs("compile")).toBe(180_000);
      store.settings.set(timeoutSettingKey("compile"), 7);
      expect(liveTimeoutMs("compile")).toBe(420_000);
      store.settings.set(timeoutSettingKey("build"), 90);
      expect(liveTimeoutMs("build")).toBe(90 * 60_000);
      expect(liveTimeoutMs("tests")).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it("a changed setting applies to the very next run of the same pack", async () => {
    const store = openStore(MEMORY);
    try {
      setUnitySettings((k) => store.settings.get(k));
      // The same wiring as the app's unityPack: timeoutMs reads the live settings.
      const pack = createUnityPack({
        platform: "win32",
        unityCommand: { path: process.execPath, prefixArgs: [fixture], env: { FAKE_UNITY_HANG: "1" } },
        gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
        gitDirs: [],
        isEditorOpen: () => false,
        logPollMs: 25,
        killImportWorkers: async () => {},
        timeoutMs: liveTimeoutMs,
      });
      store.settings.set(timeoutSettingKey("compile"), 0.005); // 300 ms
      const first = await pack.check(unityProject());
      expect(first).toMatchObject({ ok: false, headline: "Unity took too long" });
      expect(first.errors[0].message).toBe("Unity didn't finish the compile check within 1 second, so Loomwork stopped it.");

      store.settings.set(timeoutSettingKey("compile"), 0.025); // 1.5 s
      const t0 = Date.now();
      const second = await pack.check(unityProject());
      expect(Date.now() - t0).toBeGreaterThanOrEqual(1_400);
      expect(second.errors[0].message).toBe("Unity didn't finish the compile check within 2 seconds, so Loomwork stopped it.");
    } finally {
      store.close();
    }
  }, 15_000);
});
