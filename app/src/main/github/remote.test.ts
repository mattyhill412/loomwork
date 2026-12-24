import { describe, expect, it } from "vitest";
import { githubSlug, parseGithubRemote } from "./remote";
import { githubBranchUrl } from "../release/release";

describe("parseGithubRemote", () => {
  it.each([
    ["https://github.com/octo/game.git", "octo/game"],
    ["https://github.com/octo/game", "octo/game"],
    ["https://user@github.com/octo/game.git/", "octo/game"],
    ["git@github.com:octo/game.git", "octo/game"],
    ["ssh://git@github.com/octo/my.game.git", "octo/my.game"],
    ["  https://GitHub.com/Octo/Game.git  ", "Octo/Game"],
  ])("%s -> %s", (url, slug) => {
    expect(githubSlug(url)).toBe(slug);
  });
  it.each([null, undefined, "", "https://gitlab.com/octo/game.git", "D:\\repos\\game.git", "https://github.com/octo", "https://github.com/octo/game/tree/dev"])(
    "%s isn't a GitHub repo",
    (url) => {
      expect(parseGithubRemote(url)).toBeUndefined();
    },
  );
  it("still backs githubBranchUrl", () => {
    expect(githubBranchUrl("git@github.com:octo/game.git", "v0.9.5")).toBe("https://github.com/octo/game/tree/v0.9.5");
    expect(githubBranchUrl("https://gitlab.com/a/b", "v1")).toBeUndefined();
  });
});
