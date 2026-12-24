import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROFILE_MOVE_LOG, PROFILE_MOVED_MARKER } from "@shared/wave14";
import { chooseProfile, hasUserDataDirSwitch, logProfileChoice, parseMarker, readMovedFrom, realProfileFs, type ProfileFs } from "./profile";

const now = new Date("2026-12-10T12:00:00.000Z");
let appData: string;
let oldDir: string;
let newDir: string;

beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), "gl-profile-")); // a fake %APPDATA%, never the real one
  oldDir = join(appData, "Greenlight Studio");
  newDir = join(appData, "Loomwork");
});
afterEach(() => rmSync(appData, { recursive: true, force: true }));

const seedOld = (): void => {
  mkdirSync(join(oldDir, "agent-logs"), { recursive: true });
  writeFileSync(join(oldDir, "greenlight.db"), "db bytes");
  writeFileSync(join(oldDir, "agent-logs", "run-1.jsonl"), "{}\n");
};

/** The real fs, except renames throw like a locked file would. */
const lockedFs = (): ProfileFs & { renames: number } => {
  const fs = {
    ...realProfileFs,
    renames: 0,
    rename: () => {
      fs.renames++;
      throw Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
    },
  };
  return fs;
};

describe("chooseProfile", () => {
  it("old only: moves it to the new name, writes the marker and keeps the data", () => {
    seedOld();
    const c = chooseProfile({ argv: ["electron", "."], appData, now });
    expect(c).toMatchObject({ action: "moved", dir: newDir });
    expect(existsSync(oldDir)).toBe(false);
    expect(readFileSync(join(newDir, "greenlight.db"), "utf8")).toBe("db bytes");
    expect(readFileSync(join(newDir, "agent-logs", "run-1.jsonl"), "utf8")).toBe("{}\n");
    const marker = readFileSync(join(newDir, PROFILE_MOVED_MARKER), "utf8");
    expect(marker).toContain(oldDir);
    expect(marker).toContain(now.toISOString());
    expect(readMovedFrom(newDir)).toBe(oldDir);
  });

  it("new only: uses it and changes nothing", () => {
    mkdirSync(newDir);
    writeFileSync(join(newDir, "greenlight.db"), "new db");
    const c = chooseProfile({ argv: [], appData, now });
    expect(c).toMatchObject({ action: "new", dir: newDir });
    expect(existsSync(join(newDir, PROFILE_MOVED_MARKER))).toBe(false);
    expect(readFileSync(join(newDir, "greenlight.db"), "utf8")).toBe("new db");
  });

  it("neither: a fresh profile under the new name", () => {
    expect(chooseProfile({ argv: [], appData, now })).toMatchObject({ action: "fresh", dir: newDir });
    expect(existsSync(oldDir)).toBe(false);
  });

  it("both: uses the new one and leaves the old one untouched", () => {
    seedOld();
    mkdirSync(newDir);
    writeFileSync(join(newDir, "greenlight.db"), "new db");
    const c = chooseProfile({ argv: [], appData, now });
    expect(c).toMatchObject({ action: "both", dir: newDir });
    expect(readFileSync(join(oldDir, "greenlight.db"), "utf8")).toBe("db bytes");
    expect(readFileSync(join(newDir, "greenlight.db"), "utf8")).toBe("new db");
    logProfileChoice(c, now);
    expect(readFileSync(join(newDir, PROFILE_MOVE_LOG), "utf8")).toContain("both:");
    expect(existsSync(join(oldDir, PROFILE_MOVE_LOG))).toBe(false);
  });

  it("an empty new folder (made before we ran) doesn't block the move", () => {
    seedOld();
    mkdirSync(newDir);
    expect(chooseProfile({ argv: [], appData, now })).toMatchObject({ action: "moved", dir: newDir });
    expect(readFileSync(join(newDir, "greenlight.db"), "utf8")).toBe("db bytes");
  });

  it("rename fails: uses the old folder this run, copies nothing, logs why, and tries again next run", () => {
    seedOld();
    const fs = lockedFs();
    const c = chooseProfile({ argv: [], appData, now, fs });
    expect(c).toMatchObject({ action: "rename-failed", dir: oldDir });
    expect(c.message).toContain("EBUSY");
    expect(existsSync(newDir)).toBe(false);
    logProfileChoice(c, now);
    expect(readFileSync(join(oldDir, PROFILE_MOVE_LOG), "utf8")).toContain("rename-failed:");
    // Next launch, nothing locked: the move happens.
    chooseProfile({ argv: [], appData, now, fs });
    expect(fs.renames).toBe(2);
    expect(chooseProfile({ argv: [], appData, now })).toMatchObject({ action: "moved", dir: newDir });
    expect(readFileSync(join(newDir, "greenlight.db"), "utf8")).toBe("db bytes");
  });

  it("--user-data-dir: nothing is moved and Electron's choice stands", () => {
    seedOld();
    for (const argv of [["electron", ".", "--user-data-dir=C:\\tmp\\smoke"], ["electron", "--user-data-dir", "C:\\tmp\\x"]]) {
      expect(chooseProfile({ argv, appData, now })).toMatchObject({ action: "custom", dir: null });
    }
    expect(existsSync(oldDir)).toBe(true);
    expect(existsSync(newDir)).toBe(false);
  });
});

describe("helpers", () => {
  it("spots --user-data-dir in both forms only", () => {
    expect(hasUserDataDirSwitch(["--user-data-dir=x"])).toBe(true);
    expect(hasUserDataDirSwitch(["--user-data-dir"])).toBe(true);
    expect(hasUserDataDirSwitch(["--user-data-directory=x", "user-data-dir"])).toBe(false);
  });
  it("parses the marker", () => {
    expect(parseMarker("from=C:\\a b\\Greenlight Studio\nat=2026\n")).toBe("C:\\a b\\Greenlight Studio");
    expect(parseMarker(null)).toBeNull();
    expect(parseMarker("junk")).toBeNull();
  });
  it("logs only the choices worth telling support about", () => {
    mkdirSync(newDir);
    logProfileChoice({ action: "new", dir: newDir, newDir, legacyDir: oldDir, message: "x" }, now);
    expect(existsSync(join(newDir, PROFILE_MOVE_LOG))).toBe(false);
  });
});
