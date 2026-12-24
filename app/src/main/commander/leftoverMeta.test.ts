// Unity leaves .meta files in Loomwork's own copies of a project. They mustn't block the next export, merge or build.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { git } from "../git";
import { ensureIntegrationWorktreeAt } from "./commander";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("updates the copy when dev or a branch adds a .meta Unity already made there", async () => {
  root = mkdtempSync(join(tmpdir(), "lw-meta-"));
  const main = join(root, "game");
  const copy = join(root, "copy");
  const put = (dir: string, path: string, text: string): void => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  mkdirSync(main);
  const g = git(main);
  await g.run(["init", "-q", "-b", "dev"]);
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"], ["core.autocrlf", "false"]] as const) await g.run(["config", k, v]);
  put(main, "Assets/Code/A.cs", "a");
  await g.run(["add", "-A"]);
  await g.run(["commit", "-qm", "one"]);

  const ensure = (): Promise<string> => ensureIntegrationWorktreeAt(git, { path: main }, null, copy);
  await ensure();
  // Unity ran in the copy.
  put(copy, "Assets/Code/A.cs.meta", "guid from the copy");
  put(copy, "Assets/New/B.cs.meta", "another");
  put(copy, "Library/cache.meta", "cache");
  put(copy, "Assets/notes.txt", "kept");

  put(main, "Assets/Code/A.cs.meta", "the project's guid");
  await g.run(["add", "-A"]);
  await g.run(["commit", "-qm", "two"]);
  await ensure();

  expect(readFileSync(join(copy, "Assets/Code/A.cs.meta"), "utf8")).toBe("the project's guid");
  expect(existsSync(join(copy, "Assets/New/B.cs.meta"))).toBe(false);
  expect(existsSync(join(copy, "Library/cache.meta"))).toBe(true);
  expect(existsSync(join(copy, "Assets/notes.txt"))).toBe(true);
});
