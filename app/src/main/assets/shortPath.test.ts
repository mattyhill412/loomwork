import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readAssetFile, resolveAssetPath } from "./file";

// GitHub's runner has an 8.3 temp path (C:\Users\RUNNER~1\...). A missing file there used to look "outside the project"
// because only the existing base folder got its long name back.
describe.runIf(process.platform === "win32")("asset paths under a Windows 8.3 short name", () => {
  const shortOf = (long: string): string =>
    spawnSync("cmd", ["/d", "/c", `for %I in ("${long}") do @echo %~sI`], { encoding: "utf8", windowsVerbatimArguments: true }).stdout.trim();

  it("a missing file is 'gone', not 'outside the project'", async () => {
    const long = mkdtempSync(join(tmpdir(), "greenlight long name "));
    try {
      mkdirSync(join(long, "Assets", "Art"), { recursive: true });
      const short = shortOf(long);
      expect(resolveAssetPath(short, null, "Assets/Art/missing.png")).toBe(join(short, "Assets", "Art", "missing.png"));
      await expect(readAssetFile(short, null, "Assets/Art/missing.png")).rejects.toThrow(/doesn't exist/);
      expect(() => resolveAssetPath(short, null, "Assets/../secret.txt")).toThrow(/isn't inside/);
    } finally {
      rmSync(long, { recursive: true, force: true });
    }
  });
});
