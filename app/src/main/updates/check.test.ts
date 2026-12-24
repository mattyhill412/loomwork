import { describe, expect, it, vi } from "vitest";
import { UPDATES_REPO_URL } from "@shared/wave9";
import { fetchLatestTag, isNewer, lsRemoteTagArgs, NO_PROMPT_ENV, parseLsRemoteTags, releasePageUrl, repoUrlFrom, toTag, type GitRunner } from "./check";

const ok = (stdout: string): GitRunner => vi.fn(async () => ({ code: 0, stdout, stderr: "" }));

describe("version ordering", () => {
  it("letters sit between patches", () => {
    expect(isNewer("v0.6.0a", "v0.6.0")).toBe(true);
    expect(isNewer("v0.6.1", "v0.6.0a")).toBe(true);
    expect(isNewer("v0.6.0", "v0.6.0a")).toBe(false);
    expect(isNewer("v0.6.0b", "v0.6.0a")).toBe(true);
  });
  it("compares numbers, not strings", () => {
    expect(isNewer("v0.10.0", "v0.9.9")).toBe(true);
    expect(isNewer("v1.0.0", "v0.99.9z")).toBe(true);
    expect(isNewer("v0.9.0", "v0.9.0")).toBe(false);
  });
  it("non-versions are never newer", () => {
    expect(isNewer("v1.0", "v0.9.0")).toBe(false);
    expect(isNewer("v9.9.9", "nope")).toBe(false);
  });
  it("app versions become tags", () => {
    expect(toTag("0.9.0")).toBe("v0.9.0");
    expect(toTag("v0.9.0a")).toBe("v0.9.0a");
    expect(toTag("0.9.0-beta")).toBeNull();
  });
});

describe("parseLsRemoteTags", () => {
  it("returns version tags newest first and ignores everything else", () => {
    const out = [
      "aaa\trefs/tags/v0.9.0",
      "bbb\trefs/tags/v0.10.0",
      "ccc\trefs/tags/v0.9.1a",
      "ddd\trefs/tags/v0.9.1",
      "eee\trefs/tags/vNext",
      "fff\trefs/tags/v1.0.0-rc1",
      "ggg\trefs/heads/v9.9.9",
      "hhh\trefs/tags/v0.8.0^{}",
      "",
    ].join("\r\n");
    expect(parseLsRemoteTags(out)).toEqual(["v0.10.0", "v0.9.1a", "v0.9.1", "v0.9.0", "v0.8.0"]);
  });
  it("empty output is no tags", () => {
    expect(parseLsRemoteTags("")).toEqual([]);
  });
});

describe("repo URL", () => {
  it("defaults to the constant", () => {
    expect(repoUrlFrom({})).toBe(UPDATES_REPO_URL);
    expect(repoUrlFrom(null)).toBe(UPDATES_REPO_URL);
    expect(repoUrlFrom({ repository: "" })).toBe(UPDATES_REPO_URL);
  });
  it("package.json repository overrides it", () => {
    expect(repoUrlFrom({ repository: "https://github.com/a/b.git" })).toBe("https://github.com/a/b.git");
    expect(repoUrlFrom({ repository: { type: "git", url: "git+https://github.com/a/b.git" } })).toBe("https://github.com/a/b.git");
    expect(repoUrlFrom({ repository: "github:a/b" })).toBe("https://github.com/a/b.git");
    expect(repoUrlFrom({ repository: "a/b" })).toBe("https://github.com/a/b.git");
  });
  it("refuses things git could read as options", () => {
    expect(repoUrlFrom({ repository: "--upload-pack=evil" })).toBe(UPDATES_REPO_URL);
    expect(() => lsRemoteTagArgs("--upload-pack=x")).toThrow();
  });
  it("release page", () => {
    expect(releasePageUrl(UPDATES_REPO_URL, "v0.9.2")).toBe("https://github.com/mattyhill412/loomwork/releases/tag/v0.9.2");
  });
});

describe("fetchLatestTag", () => {
  it("runs ls-remote for v* tags with every prompt switched off", async () => {
    const run = ok("a\trefs/tags/v0.9.1\nb\trefs/tags/v0.9.2\n");
    expect(await fetchLatestTag(run, UPDATES_REPO_URL)).toEqual({ ok: true, tag: "v0.9.2" });
    const [args, env] = (run as ReturnType<typeof vi.fn>).mock.calls[0] as [string[], Record<string, string>];
    expect(args.slice(-5)).toEqual(["ls-remote", "--tags", "--refs", UPDATES_REPO_URL, "v*"]);
    expect(args).toContain("credential.interactive=never");
    expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "" });
    expect(NO_PROMPT_ENV.GIT_ASKPASS).toBe("");
  });
  it("no tags is a good check with no latest", async () => {
    expect(await fetchLatestTag(ok(""), UPDATES_REPO_URL)).toEqual({ ok: true, tag: null });
  });
  it("no access (non-zero exit) fails quietly", async () => {
    const run: GitRunner = async () => ({ code: 128, stdout: "", stderr: "fatal: Authentication failed" });
    expect(await fetchLatestTag(run, UPDATES_REPO_URL)).toEqual({ ok: false });
  });
  it("git missing (throws) fails quietly", async () => {
    const run: GitRunner = async () => {
      throw new Error("spawn git ENOENT");
    };
    expect(await fetchLatestTag(run, UPDATES_REPO_URL)).toEqual({ ok: false });
  });
  it("a hung git times out quietly", async () => {
    const run: GitRunner = () => new Promise(() => {});
    expect(await fetchLatestTag(run, UPDATES_REPO_URL, 5)).toEqual({ ok: false });
  });
});
