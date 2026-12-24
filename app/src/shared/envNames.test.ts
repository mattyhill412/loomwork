import { describe, expect, it } from "vitest";
import { applyEnvAliases, envValue, testWorkers } from "./envNames";

describe("envValue", () => {
  it("reads the new name, falls back to the old one, and the new one wins", () => {
    expect(envValue({}, "LOOMWORK_SMOKE", "GREENLIGHT_SMOKE")).toBeUndefined();
    expect(envValue({ GREENLIGHT_SMOKE: "1" }, "LOOMWORK_SMOKE", "GREENLIGHT_SMOKE")).toBe("1");
    expect(envValue({ LOOMWORK_SMOKE: "1" }, "LOOMWORK_SMOKE", "GREENLIGHT_SMOKE")).toBe("1");
    expect(envValue({ LOOMWORK_SMOKE: "0", GREENLIGHT_SMOKE: "1" }, "LOOMWORK_SMOKE", "GREENLIGHT_SMOKE")).toBe("0");
    expect(envValue({ LOOMWORK_SMOKE: "", GREENLIGHT_SMOKE: "1" }, "LOOMWORK_SMOKE", "GREENLIGHT_SMOKE")).toBe("1");
  });
});

describe("applyEnvAliases", () => {
  it("makes LOOMWORK_SMOKE visible to code reading GREENLIGHT_SMOKE", () => {
    const env: Record<string, string | undefined> = { LOOMWORK_SMOKE: "1" };
    applyEnvAliases(env);
    expect(env["GREENLIGHT_SMOKE"]).toBe("1");
  });
  it("lets the new name override the old one", () => {
    const env: Record<string, string | undefined> = { LOOMWORK_SMOKE: "0", GREENLIGHT_SMOKE: "1" };
    applyEnvAliases(env);
    expect(env["GREENLIGHT_SMOKE"]).toBe("0");
  });
  it("leaves the old name alone when only it is set, and sets nothing when neither is", () => {
    const env: Record<string, string | undefined> = { GREENLIGHT_TEST_WORKERS: "2" };
    applyEnvAliases(env);
    expect(env).toEqual({ GREENLIGHT_TEST_WORKERS: "2" });
  });
});

describe("testWorkers", () => {
  it("defaults to 4 and accepts both names, new first", () => {
    expect(testWorkers({})).toBe(4);
    expect(testWorkers({ GREENLIGHT_TEST_WORKERS: "2" })).toBe(2);
    expect(testWorkers({ LOOMWORK_TEST_WORKERS: "3", GREENLIGHT_TEST_WORKERS: "2" })).toBe(3);
    expect(testWorkers({ LOOMWORK_TEST_WORKERS: "junk" })).toBe(4);
  });
});
