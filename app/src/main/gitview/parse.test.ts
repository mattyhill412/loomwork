import { describe, expect, it } from "vitest";
import { branchKind, githubWebUrl, parseCommits, parseDecorations, parsePorcelainV1, parseRefs } from "./parse";

describe("branchKind", () => {
  it("sorts names into kinds", () => {
    expect(["dev", "main", "master", "task/a-b", "v1.2.3", "v1.2.3a", "v1.2", "feature"].map(branchKind)).toEqual([
      "dev",
      "main",
      "main",
      "task",
      "version",
      "version",
      "other",
      "other",
    ]);
  });
});

describe("parseRefs", () => {
  it("reads local branches, origin versions and ahead/behind", () => {
    const S = "a".repeat(40);
    const out = [
      `refs/heads/dev\x1f${S}\x1f*\x1f0 0`,
      `refs/heads/task/x\x1f${S}\x1f \x1f3 1`,
      `refs/heads/v0.1.0\x1f${S}\x1f \x1f0 4`,
      `refs/remotes/origin/HEAD\x1f${S}\x1f \x1f0 0`,
      `refs/remotes/origin/v0.9.0\x1f${S}\x1f \x1f0 0`,
      `refs/remotes/origin/v0.10.0\x1f${S}\x1f \x1f0 0`,
      `refs/remotes/origin/main\x1f${S}\x1f \x1f0 0`,
      "",
    ].join("\n");
    const r = parseRefs(out);
    expect(r.branch).toBe("dev");
    expect(r.branches.map((b) => b.name)).toEqual(["dev", "v0.1.0", "task/x"]);
    expect(r.branches[2]).toMatchObject({ ahead: 3, behind: 1 });
    expect(r.branches[1].ahead).toBeUndefined();
    expect(r.versions.map((v) => v.name)).toEqual(["v0.10.0", "v0.9.0"]);
  });
});

describe("parseDecorations", () => {
  it("drops HEAD and tag prefixes", () => {
    expect(parseDecorations("HEAD -> dev, origin/v0.4.0, tag: build-1, origin/HEAD, task/x")).toEqual(["dev", "origin/v0.4.0", "build-1", "task/x"]);
    expect(parseDecorations("")).toEqual([]);
    expect(parseDecorations("HEAD")).toEqual([]);
  });
});

describe("parseCommits", () => {
  it("reads subjects, bodies and merges", () => {
    const out = `aaa\x1fp1 p2\x1fAda\x1f2026-11-20T10:00:00-08:00\x1fHEAD -> dev\x1fMerge it\x1fLine one\nLine two\n\x1e\nbbb\x1fp0\x1fBo\x1f2026-11-19T10:00:00-08:00\x1f\x1fWork\x1f\x1e\n`;
    const [m, w] = parseCommits(out);
    expect(m).toMatchObject({ sha: "aaa", isMerge: true, refs: ["dev"], body: "Line one\nLine two", author: "Ada" });
    expect(w).toMatchObject({ sha: "bbb", isMerge: false, refs: [], body: "", subject: "Work" });
  });
});

describe("parsePorcelainV1", () => {
  it("maps statuses to plain words", () => {
    const out = [" M a.txt", "M  b.txt", "A  c.txt", " D d.txt", "R  new.txt", "old.txt", "?? dir/", "UU e.txt", "C  copy.txt", "src.txt", ""].join("\0");
    expect(parsePorcelainV1(out)).toEqual([
      { path: "a.txt", status: "modified" },
      { path: "b.txt", status: "modified" },
      { path: "c.txt", status: "added" },
      { path: "d.txt", status: "deleted" },
      { path: "new.txt", status: "renamed", from: "old.txt" },
      { path: "dir/", status: "untracked" },
      { path: "e.txt", status: "conflicted" },
      { path: "copy.txt", status: "added", from: "src.txt" },
    ]);
  });
});

describe("githubWebUrl", () => {
  it("handles https, ssh and scp-style GitHub remotes", () => {
    expect(githubWebUrl("https://github.com/octo/pocket-orchard.git")).toBe("https://github.com/octo/pocket-orchard");
    expect(githubWebUrl("https://user@github.com/a/b")).toBe("https://github.com/a/b");
    expect(githubWebUrl("git@github.com:a/b.git")).toBe("https://github.com/a/b");
    expect(githubWebUrl("ssh://git@github.com/a/b.git")).toBe("https://github.com/a/b");
    expect(githubWebUrl("https://gitlab.com/a/b.git")).toBeNull();
    expect(githubWebUrl("D:\\repos\\b.git")).toBeNull();
    expect(githubWebUrl(null)).toBeNull();
  });
});
