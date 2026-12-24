import { describe, expect, it } from "vitest";
import { parseLog, parseLsRemoteHeads, parseNumstat, parseStatusV2, parseWorktreeList } from "./parse";

describe("parseStatusV2", () => {
  it("parses headers and every entry type", () => {
    const out = [
      "# branch.oid 1111111111111111111111111111111111111111",
      "# branch.head task/x",
      "# branch.upstream origin/task/x",
      "# branch.ab +3 -1",
      "1 .M N... 100644 100644 100644 aaa aaa src/with space.ts",
      "1 A. N... 000000 100644 100644 000 bbb new.ts",
      "1 .D N... 100644 100644 000000 ccc ccc gone.ts",
      "2 R. N... 100644 100644 100644 ddd ddd R100 to.ts",
      "from.ts",
      "u UU N... 100644 100644 100644 100644 e1 e2 e3 conflict.ts",
      "? notes.md",
      "",
    ].join("\0");
    const s = parseStatusV2(out);
    expect(s).toMatchObject({ branch: "task/x", upstream: "origin/task/x", ahead: 3, behind: 1 });
    expect(s.changes.map((c) => [c.path, c.kind, c.origPath])).toEqual([
      ["src/with space.ts", "modified", undefined],
      ["new.ts", "added", undefined],
      ["gone.ts", "deleted", undefined],
      ["to.ts", "renamed", "from.ts"],
      ["conflict.ts", "conflicted", undefined],
      ["notes.md", "untracked", undefined],
    ]);
  });

  it("handles a fresh repo and a detached head", () => {
    expect(parseStatusV2("# branch.oid (initial)\0# branch.head dev\0")).toMatchObject({ head: null, branch: "dev" });
    expect(parseStatusV2("# branch.oid abc\0# branch.head (detached)\0").branch).toBeNull();
  });
});

describe("parseLog", () => {
  it("splits records and fields", () => {
    const out = "h1\x1fs1\x1f100\x1fFirst: with | odd chars\x1e\nh2\x1fs2\x1f200\x1f\x1e\n";
    expect(parseLog(out)).toEqual([
      { hash: "h1", shortHash: "s1", authorTime: 100, subject: "First: with | odd chars" },
      { hash: "h2", shortHash: "s2", authorTime: 200, subject: "" },
    ]);
    expect(parseLog("")).toEqual([]);
  });
});

describe("parseWorktreeList", () => {
  it("parses main, linked, detached and bare entries", () => {
    const out = [
      "worktree C:/repo", "HEAD aaa", "branch refs/heads/dev", "",
      "worktree D:/wt/x", "HEAD bbb", "branch refs/heads/task/x", "locked", "prunable gitdir file points to non-existent location", "",
      "worktree D:/wt/y", "HEAD ccc", "detached", "",
      "worktree D:/bare.git", "bare", "",
    ].join("\0");
    const list = parseWorktreeList(out);
    expect(list.map((w) => [w.path, w.branch, w.detached, w.bare, w.locked, w.prunable])).toEqual([
      ["C:/repo", "dev", false, false, false, false],
      ["D:/wt/x", "task/x", false, false, true, true],
      ["D:/wt/y", null, true, false, false, false],
      ["D:/bare.git", null, false, true, false, false],
    ]);
  });
});

describe("parseLsRemoteHeads", () => {
  it("strips refs/heads/", () => {
    expect(parseLsRemoteHeads("abc\trefs/heads/v0.1.0\ndef\trefs/heads/task/x\n")).toEqual([
      { hash: "abc", name: "v0.1.0" },
      { hash: "def", name: "task/x" },
    ]);
  });
});

describe("parseNumstat", () => {
  it("handles plain, binary and renamed files", () => {
    const out = "3\t1\ta.ts\0-\t-\timg.png\x002\t0\t\0old.ts\0new.ts\0";
    expect(parseNumstat(out)).toEqual({
      files: [
        { path: "a.ts", added: 3, deleted: 1 },
        { path: "img.png", added: null, deleted: null },
        { path: "new.ts", origPath: "old.ts", added: 2, deleted: 0 },
      ],
      insertions: 5,
      deletions: 1,
    });
  });
});
