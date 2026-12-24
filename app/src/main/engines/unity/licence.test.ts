import { describe, expect, it } from "vitest";
import { exportFailure } from "./assetExport";
import { summarizeBuild } from "./buildPlayer";
import { licenceFailure, NO_LICENCE_MESSAGE } from "./licence";
import { summarizeCompile, summarizeTests } from "./parse";

const NOISE = "[Licensing::Client] Error: Code 404 while processing request (status: Found 0 entitlement groups)\n[Licensing::Module] Error: Access token is unavailable\n";
const LAPSED = `${NOISE}No valid Unity Editor license found. Please activate your license.\n`;
const COMPILE = "Assets/A.cs(1,1): error CS0103: nope\n";

describe("licenceFailure", () => {
  it("needs exit code 198 or Unity's final line, on a run that failed", () => {
    expect(licenceFailure("", 198)).toBe(NO_LICENCE_MESSAGE);
    expect(licenceFailure(LAPSED, 1)).toBe(NO_LICENCE_MESSAGE);
    expect(licenceFailure(LAPSED, null)).toBe(NO_LICENCE_MESSAGE);
  });

  it("ignores licensing warnings, and anything in a run that worked", () => {
    expect(licenceFailure(NOISE, 1)).toBeNull();
    expect(licenceFailure(NOISE, null)).toBeNull();
    expect(licenceFailure(LAPSED, 0)).toBeNull();
  });
});

describe("messages for a missing licence", () => {
  it("exports, builds, checks and tests all say it the same way", () => {
    expect(exportFailure(LAPSED, 198)).toBe(NO_LICENCE_MESSAGE);
    for (const s of [summarizeBuild(LAPSED, 198, false, "l"), summarizeCompile(LAPSED, 198, "l"), summarizeTests("edit", LAPSED, null, 198, "l")]) {
      expect(s).toEqual({ ok: false, headline: NO_LICENCE_MESSAGE, errors: [], logPath: "l" });
    }
  });

  it("the game's own errors still win, and healthy runs stay healthy", () => {
    expect(exportFailure(LAPSED + COMPILE, 1)).toMatch(/1 compile error/);
    expect(exportFailure(`${LAPSED}[LoomworkAssetExport] Failed: boom\n`, 1)).toBe("Unity couldn't export the models: boom");
    expect(summarizeBuild(`${LAPSED}[LoomworkBuild] Failed: no scenes\n`, 1, false, "l").errors[0].message).toBe("Failed: no scenes");
    expect(summarizeCompile(LAPSED + COMPILE, 1).headline).toBe("1 compile error");
    expect(summarizeCompile(LAPSED, 0).ok).toBe(true);
    expect(summarizeCompile(NOISE, 1).headline).toMatch(/exited with code 1/);
  });
});
