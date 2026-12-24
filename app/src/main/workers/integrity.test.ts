// crash-scan: finding files a crash left empty or full of null bytes. Temp git repos only.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { damagedMergeRefusal, damagedResumeBlock, DAMAGED_RESUME_INTRO } from "@shared/wave11";
import { git, type GitClient } from "../git";
import { isTextPath, nullBlobOid, nullShare, scanCommitted, scanWorkingTree, scanWorktree } from "./integrity";
import { withDamaged } from "./manager";

let root: string;
let main: GitClient;
let wt: GitClient;
let env: Record<string, string>;

const nulls = (n: number): Buffer => Buffer.alloc(n);
/** A real binary: a PNG-ish header, then mostly nulls (as image data often is). */
const pngWithNulls = (): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), nulls(4000), Buffer.from("IEND")]);

function write(g: GitClient, path: string, content: string | Buffer): void {
  const abs = join(g.repoPath, path);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

async function commit(g: GitClient, files: Record<string, string | Buffer>, message = "edit"): Promise<void> {
  for (const [p, c] of Object.entries(files)) write(g, p, c);
  await g.run(["add", "-A", "--", ...Object.keys(files)]);
  await g.run(["commit", "-q", "-m", message]);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "greenlight-crashscan-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  env = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  const path = join(root, "game");
  mkdirSync(path);
  main = git(path, { env });
  await main.run(["init", "-q", "-b", "dev"]);
  await main.run(["config", "user.name", "Test"]);
  await main.run(["config", "user.email", "test@example.invalid"]);
  await main.run(["config", "commit.gpgsign", "false"]);
  await commit(main, {
    "README.md": "game\n",
    ".gitignore": "Library/\n",
    "Assets/Scripts/Tower.cs": "public class Tower {}\n",
    "Assets/Art/logo.png": pngWithNulls(),
  }, "init");
  await main.run(["worktree", "add", "-q", "-b", "task/frog", join(root, "wt")]);
  wt = git(join(root, "wt"), { env });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("helpers", () => {
  it("knows text extensions and dotfiles", () => {
    expect(isTextPath("Assets/Scripts/Tower.cs")).toBe(true);
    expect(isTextPath("Assets/Scenes/Main.unity")).toBe(true);
    expect(isTextPath("Assets/Anim/Frog.overrideController")).toBe(true);
    expect(isTextPath(".gitignore")).toBe(true);
    expect(isTextPath("Assets/Art/logo.png")).toBe(false);
    expect(isTextPath("Assets/Audio/croak.wav")).toBe(false);
  });

  it("counts nulls", () => {
    expect(nullShare(nulls(10))).toBe(1);
    expect(nullShare(Buffer.from("abc"))).toBe(0);
    expect(nullShare("\0\0a")).toBeCloseTo(2 / 3);
    expect(nullShare(Buffer.alloc(0))).toBe(0);
  });

  it("matches git's oid for an all-null blob", async () => {
    write(main, "z.bin", nulls(70_000));
    expect((await main.run(["hash-object", "z.bin"])).trim()).toBe(nullBlobOid(70_000));
    write(main, "e.bin", "");
    expect((await main.run(["hash-object", "e.bin"])).trim()).toBe(nullBlobOid(0));
  });
});

describe("the working tree", () => {
  it("flags a null-filled new file", async () => {
    write(wt, "Assets/Scripts/Frog.cs", nulls(2048));
    expect(await scanWorkingTree(wt)).toEqual([{ path: "Assets/Scripts/Frog.cs", problem: "null-filled" }]);
  });

  it("flags a text file that's mostly nulls in its first 64 KB", async () => {
    write(wt, "Assets/Scenes/Main.unity", Buffer.concat([Buffer.from("%YAML 1.1\n"), nulls(90_000)]));
    expect(await scanWorkingTree(wt)).toEqual([{ path: "Assets/Scenes/Main.unity", problem: "null-filled" }]);
  });

  it("flags a tracked file that was emptied", async () => {
    write(wt, "Assets/Scripts/Tower.cs", "");
    expect(await scanWorkingTree(wt)).toEqual([{ path: "Assets/Scripts/Tower.cs", problem: "emptied" }]);
  });

  it("leaves a new empty file alone (nothing says it ever had content)", async () => {
    write(wt, "Assets/Scripts/Empty.cs", "");
    expect(await scanWorkingTree(wt)).toEqual([]);
  });

  it("doesn't flag a real binary with nulls, but does flag one that's entirely null", async () => {
    write(wt, "Assets/Art/frog.png", pngWithNulls());
    write(wt, "Assets/Art/logo.png", Buffer.concat([pngWithNulls(), Buffer.from("more")]));
    expect(await scanWorkingTree(wt)).toEqual([]);
    write(wt, "Assets/Art/frog.png", nulls(200_000));
    expect(await scanWorkingTree(wt)).toEqual([{ path: "Assets/Art/frog.png", problem: "null-filled" }]);
  });

  it("ignores .task/ and gitignored files, and healthy edits", async () => {
    write(wt, ".task/REPORT.md", nulls(100));
    write(wt, ".task/BRIEF.md", "");
    write(wt, "Library/cache.json", nulls(100));
    write(wt, "Assets/Scripts/Tower.cs", "public class Tower { int hp; }\n");
    write(wt, "Assets/Scripts/Frog.cs", "public class Frog {}\n");
    expect(await scanWorkingTree(wt)).toEqual([]);
  });
});

describe("committed files", () => {
  it("catches a damaged file the worker committed", async () => {
    await commit(wt, { "Assets/Scripts/Frog.cs": nulls(1500), "Assets/Scripts/Tower.cs": "", "Assets/Art/frog.png": pngWithNulls() }, "Add frog");
    const found = await scanCommitted(wt, "HEAD");
    expect(found).toEqual(
      expect.arrayContaining([
        { path: "Assets/Scripts/Frog.cs", problem: "null-filled", committed: true },
        { path: "Assets/Scripts/Tower.cs", problem: "emptied", committed: true },
      ]),
    );
    expect(found).toHaveLength(2);
    // The same from the main checkout, by branch name (what the merge guard runs).
    expect(await scanCommitted(main, "task/frog")).toHaveLength(2);
  });

  it("catches a committed binary that's entirely null", async () => {
    await commit(wt, { "Assets/Audio/croak.wav": nulls(5000) }, "Add croak");
    expect(await scanCommitted(wt, "HEAD")).toEqual([{ path: "Assets/Audio/croak.wav", problem: "null-filled", committed: true }]);
  });

  it("finds nothing on a healthy branch, or one with no commits", async () => {
    expect(await scanCommitted(wt, "HEAD")).toEqual([]);
    await commit(wt, { "Assets/Scripts/Frog.cs": "public class Frog {}\n", "Assets/Art/frog.png": pngWithNulls() }, "Add frog");
    expect(await scanCommitted(wt, "HEAD")).toEqual([]);
  });

  it("only looks at the branch's own changes, not dev's", async () => {
    await commit(main, { "Assets/Scripts/Old.cs": nulls(10) }, "a bad file already on dev");
    await commit(wt, { "Assets/Scripts/Frog.cs": "ok\n" }, "Add frog");
    expect(await scanCommitted(wt, "HEAD")).toEqual([]);
  });
});

describe("scanWorktree", () => {
  it("combines the folder and the branch, once per file", async () => {
    await commit(wt, { "Assets/Scripts/Frog.cs": nulls(100) }, "Add frog");
    write(wt, "Assets/Scripts/Frog.cs", nulls(120)); // still damaged in the folder too
    write(wt, "README.md", "");
    expect(await scanWorktree(wt)).toEqual([
      { path: "Assets/Scripts/Frog.cs", problem: "null-filled" },
      { path: "README.md", problem: "emptied" },
    ]);
  });
});

describe("wording", () => {
  const files = [
    { path: "Assets/Scripts/Frog.cs", problem: "null-filled" as const },
    { path: "README.md", problem: "emptied" as const },
  ];
  it("lists the files in the resume prompt", () => {
    const p = withDamaged("Carry on.", files);
    expect(p.startsWith("Carry on.\n\n")).toBe(true);
    expect(p).toContain(DAMAGED_RESUME_INTRO);
    expect(p).toContain("- Assets/Scripts/Frog.cs (full of null bytes)");
    expect(p).toContain("- README.md (now empty)");
    expect(withDamaged("Carry on.", [])).toBe("Carry on.");
    expect(damagedResumeBlock(files).split("\n")).toHaveLength(3);
  });
  it("names the files in the merge refusal", () => {
    expect(damagedMergeRefusal(files)).toBe("This branch has files damaged by a crash: Assets/Scripts/Frog.cs, README.md. Resume the worker to fix them.");
  });
});
