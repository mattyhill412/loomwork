import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { samePath } from "./commander";

describe("samePath", () => {
  it("matches case and separator differences, and paths that don't exist", () => {
    expect(samePath("C:/Some/Dir", "c:/some/dir/")).toBe(true);
    expect(samePath("C:/nope/a", "C:/nope/b")).toBe(false);
  });

  it.runIf(process.platform === "win32")("matches a Windows 8.3 short name with its long form", () => {
    const long = mkdtempSync(join(tmpdir(), "greenlight long name "));
    try {
      const short = spawnSync("cmd", ["/d", "/c", `for %I in ("${long}") do @echo %~sI`], {
        encoding: "utf8",
        windowsVerbatimArguments: true,
      }).stdout.trim();
      expect(samePath(short, long)).toBe(true);
    } finally {
      rmSync(long, { recursive: true, force: true });
    }
  });
});
