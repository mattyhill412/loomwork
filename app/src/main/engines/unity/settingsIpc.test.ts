import { describe, expect, it } from "vitest";
import { UnitySettingsChannels } from "@shared/wave10";
import { MEMORY, openStore } from "../../store";
import { timeoutFromSettings } from "./guard";
import { getUnitySettings, parallelTestsFromSettings, registerUnitySettingsIpc, saveUnitySettings } from "./settingsIpc";
import { UnityLightChannels } from "@shared/wave13"; // unity-light
import { getUnityLightSettings, registerUnityLightIpc, saveUnityLightSettings } from "./settingsIpc"; // unity-light

describe("Unity settings", () => {
  it("reads defaults (nulls and on) from an empty store", () => {
    const store = openStore(MEMORY);
    expect(getUnitySettings(store.settings)).toEqual({ timeoutMinutes: { compile: null, tests: null, build: null }, parallelTests: true });
    store.close();
  });

  it("save writes and clears the timeout keys guard.ts reads, and the parallel key", () => {
    const store = openStore(MEMORY);
    store.settings.set("unity.timeoutMinutes.build", 90);
    const out = saveUnitySettings(store.settings, { timeoutMinutes: { compile: 5, tests: 120, build: null }, parallelTests: false });
    expect(out).toEqual({ timeoutMinutes: { compile: 5, tests: 120, build: null }, parallelTests: false });
    expect(store.settings.get("unity.timeoutMinutes.compile")).toBe(5);
    expect(store.settings.get("unity.timeoutMinutes.tests")).toBe(120);
    expect(store.settings.get("unity.timeoutMinutes.build")).toBeNull();
    expect(store.settings.all()).not.toHaveProperty("unity.timeoutMinutes.build");
    expect(store.settings.get("unity.parallelTests")).toBe("false");
    const read = (k: string) => store.settings.get(k);
    expect(timeoutFromSettings(read, "compile")).toBe(5 * 60_000);
    expect(timeoutFromSettings(read, "build")).toBeUndefined();

    saveUnitySettings(store.settings, { timeoutMinutes: { compile: null, tests: null, build: null }, parallelTests: true });
    expect(store.settings.all()).toEqual({ "unity.parallelTests": "true" });
    store.close();
  });

  it("refuses limits out of range or not whole", () => {
    const store = openStore(MEMORY);
    for (const bad of [0, 601, 2.5]) {
      expect(() => saveUnitySettings(store.settings, { timeoutMinutes: { compile: bad, tests: null, build: null }, parallelTests: true })).toThrow(/whole minutes/);
    }
    expect(store.settings.all()).toEqual({});
    store.close();
  });

  it("parallel tests: missing or 'true' is on, 'false' is off", () => {
    expect(parallelTestsFromSettings(() => null)).toBe(true);
    expect(parallelTestsFromSettings(() => "true")).toBe(true);
    expect(parallelTestsFromSettings(() => "false")).toBe(false);
    expect(parallelTestsFromSettings(() => false)).toBe(false);
    expect(parallelTestsFromSettings(() => { throw new Error("closed"); })).toBe(true);
  });

  it("registers get and save", async () => {
    const store = openStore(MEMORY);
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    registerUnitySettingsIpc({ handle: (c, l) => void handlers.set(c, l) }, store.settings);
    await handlers.get(UnitySettingsChannels.save)!(null, { timeoutMinutes: { compile: 10, tests: null, build: null }, parallelTests: false });
    expect(await handlers.get(UnitySettingsChannels.get)!(null)).toEqual({ timeoutMinutes: { compile: 10, tests: null, build: null }, parallelTests: false });
    expect(() => handlers.get(UnitySettingsChannels.save)!(null, "nope")).toThrow();
    store.close();
  });
});

// unity-light
describe("Unity light settings", () => {
  it("reads lower priority on and Auto threads from an empty store", () => {
    const store = openStore(MEMORY);
    expect(getUnityLightSettings(store.settings)).toEqual({ lowPriority: true, jobWorkers: null });
    store.close();
  });

  it("saves the keys lightLoad reads, and Auto clears the thread key", () => {
    const store = openStore(MEMORY);
    expect(saveUnityLightSettings(store.settings, { lowPriority: false, jobWorkers: 4 })).toEqual({ lowPriority: false, jobWorkers: 4 });
    expect(store.settings.get("unity.lowPriority")).toBe("false");
    expect(store.settings.get("unity.jobWorkers")).toBe("4");
    saveUnityLightSettings(store.settings, { lowPriority: true, jobWorkers: null });
    expect(store.settings.all()).toEqual({ "unity.lowPriority": "true" });
    store.close();
  });

  it("refuses thread counts that aren't a choice", () => {
    const store = openStore(MEMORY);
    expect(() => saveUnityLightSettings(store.settings, { lowPriority: true, jobWorkers: 3 as never })).toThrow(/Auto, 2, 4, 8/);
    expect(() => saveUnityLightSettings(store.settings, null as never)).toThrow();
    expect(store.settings.all()).toEqual({});
    store.close();
  });

  it("registers its channels", async () => {
    const store = openStore(MEMORY);
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    registerUnityLightIpc({ handle: (c, l) => void handlers.set(c, l) }, store.settings);
    expect(await handlers.get(UnityLightChannels.save)!(null, { lowPriority: false, jobWorkers: 2 })).toEqual({ lowPriority: false, jobWorkers: 2 });
    expect(await handlers.get(UnityLightChannels.get)!(null)).toEqual({ lowPriority: false, jobWorkers: 2 });
    store.close();
  });
});
