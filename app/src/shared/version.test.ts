import { describe, expect, it } from "vitest";
import { bumpVersion, highestBump, isNewerVersion, parseVersion, pendingVersion, sortVersionsDesc } from "./version";

describe("bumpVersion", () => {
  it.each([
    [null, "minor", "v0.1.0"],
    ["v0.26.1", "letter", "v0.26.1a"],
    ["v0.26.1a", "letter", "v0.26.1b"],
    ["v0.26.1z", "letter", "v0.26.2"],
    ["v0.26.1b", "patch", "v0.26.2"],
    ["v0.26.1b", "minor", "v0.27.0"],
    ["v0.26.1b", "major", "v1.0.0"],
  ] as const)("%s + %s = %s", (from, bump, want) => {
    expect(bumpVersion(from, bump)).toBe(want);
  });

  it("rejects names that aren't versions", () => {
    expect(() => bumpVersion("dev", "patch")).toThrow();
  });
});

describe("parseVersion", () => {
  it("parses letters and rejects junk", () => {
    expect(parseVersion("v1.2.3c")).toEqual({ major: 1, minor: 2, patch: 3, letter: "c" });
    expect(parseVersion("1.2.3")).toBeNull();
    expect(parseVersion("v1.2.3ab")).toBeNull();
  });
});

describe("highestBump", () => {
  it("picks the biggest change", () => {
    expect(highestBump(["patch", "minor", "letter"])).toBe("minor");
    expect(highestBump([])).toBe("letter");
  });
});

describe("sortVersionsDesc", () => {
  it("orders newest first and drops non-versions", () => {
    expect(sortVersionsDesc(["v0.26.0", "dev", "v0.26.1a", "v0.9.0", "v0.26.1", "v0.26.0a"])).toEqual([
      "v0.26.1a",
      "v0.26.1",
      "v0.26.0a",
      "v0.26.0",
      "v0.9.0",
    ]);
  });
});

describe("pendingVersion", () => {
  it("counts a shipped-but-unpushed minor before the next wave's letter (the wave 28 bug)", () => {
    const pending = pendingVersion("v0.26.1a", ["minor"]);
    expect(pending).toBe("v0.27.0");
    // The rules make a letter after v0.27.0 v0.27.0a (not v0.26.1b, which only looked at origin).
    expect(bumpVersion(pending, "letter")).toBe("v0.27.0a");
  });

  it("with nothing unpushed, the next version is a plain bump of latest", () => {
    expect(pendingVersion("v0.26.1a", [])).toBe("v0.26.1a");
    expect(bumpVersion(pendingVersion("v0.26.1a", []), "letter")).toBe("v0.26.1b");
    expect(pendingVersion(null, [])).toBeNull();
  });

  it("several unpushed waves go out together as their biggest bump", () => {
    expect(pendingVersion("v0.26.1a", ["letter", "patch", "letter"])).toBe("v0.26.2");
    expect(pendingVersion("v0.26.1a", ["minor", "letter"])).toBe("v0.27.0");
  });

  it("a major resets minor, patch and letter", () => {
    expect(pendingVersion("v0.26.1a", ["patch", "major"])).toBe("v1.0.0");
    expect(bumpVersion(pendingVersion("v0.26.1a", ["major"]), "minor")).toBe("v1.1.0");
  });

  it("no release yet: the first release is v0.1.0", () => {
    expect(pendingVersion(null, ["minor"])).toBe("v0.1.0");
  });
});

describe("isNewerVersion", () => {
  it("orders versions, letters included", () => {
    expect(isNewerVersion("v0.27.0", "v0.26.1a")).toBe(true);
    expect(isNewerVersion("v0.26.1a", "v0.26.1")).toBe(true);
    expect(isNewerVersion("v0.26.1", "v0.26.1a")).toBe(false);
    expect(isNewerVersion("v0.26.1a", "v0.26.1a")).toBe(false);
    expect(isNewerVersion("v0.1.0", null)).toBe(true);
    expect(() => isNewerVersion("dev", null)).toThrow();
  });
});
