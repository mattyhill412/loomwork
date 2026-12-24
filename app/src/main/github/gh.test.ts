import { join, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { assertAllowedGhArgs, findGh, GH_ENV, GhRefusedError, ghStatus, parseGhAuthStatus, runGh, runGhJson, type FindGhDeps } from "./gh";
import { fakeGh, json } from "./testkit";

const NEW_SIGNED_IN = `github.com
  ✓ Logged in to github.com account octo-cat (keyring)
  - Active account: true
  - Git operations protocol: https
  - Token: gho_************************************
  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'
`;
const OLD_SIGNED_IN = `github.com
  ✓ Logged in to github.com as octocat (oauth_token: C:\\Users\\x\\AppData\\Roaming\\GitHub CLI\\hosts.yml)
  ✓ Git operations for github.com configured to use https protocol.
  ✓ Token: *******************
`;
const SIGNED_OUT = "You are not logged into any GitHub hosts. To log in, run: gh auth login\n";
const TWO_ACCOUNTS = `github.com
  ✓ Logged in to github.com account work-account (keyring)
  - Active account: false
  ✓ Logged in to github.com account home-account (keyring)
  - Active account: true
`;
const ACTIVE_FAILED = `github.com
  X Failed to log in to github.com account octocat (keyring)
  - Active account: true
  - The token in keyring is invalid.
`;

describe("parseGhAuthStatus", () => {
  it("reads the login from new and old gh output", () => {
    expect(parseGhAuthStatus(NEW_SIGNED_IN)).toEqual({ signedIn: true, login: "octo-cat" });
    expect(parseGhAuthStatus(OLD_SIGNED_IN)).toEqual({ signedIn: true, login: "octocat" });
  });
  it("is signed out when gh says so or says nothing useful", () => {
    expect(parseGhAuthStatus(SIGNED_OUT)).toEqual({ signedIn: false });
    expect(parseGhAuthStatus("")).toEqual({ signedIn: false });
  });
  it("picks the active account, and a failed active account is signed out", () => {
    expect(parseGhAuthStatus(TWO_ACCOUNTS)).toEqual({ signedIn: true, login: "home-account" });
    expect(parseGhAuthStatus(ACTIVE_FAILED)).toEqual({ signedIn: false });
  });
});

describe("ghStatus (fake gh)", () => {
  it("not installed when there's no gh", async () => {
    expect(await ghStatus(async () => null)).toEqual({ installed: false, signedIn: false });
  });
  it("signed out", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": { stderr: SIGNED_OUT, code: 1 } });
    expect(await ghStatus(async () => gh.cmd)).toEqual({ installed: true, signedIn: false });
  });
  it("signed in (stdout or stderr), keeping only the status and login", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": { stdout: NEW_SIGNED_IN } });
    const st = await ghStatus(async () => gh.cmd);
    expect(st).toEqual({ installed: true, signedIn: true, login: "octo-cat" });
    expect(Object.keys(st).sort()).toEqual(["installed", "login", "signedIn"]);
    expect(JSON.stringify(st)).not.toMatch(/gho_|Token|scopes|keyring|https/);
    gh.set({ "auth status": { stderr: OLD_SIGNED_IN } });
    expect(JSON.stringify(await ghStatus(async () => gh.cmd))).toBe(JSON.stringify({ installed: true, signedIn: true, login: "octocat" }));
  });
  it("runs only gh auth status, never token or login", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": { stdout: NEW_SIGNED_IN } });
    await ghStatus(async () => gh.cmd);
    expect(gh.calls().map((c) => c.argv)).toEqual([["auth", "status", "--hostname", "github.com"]]);
  });
});

describe("runGh", () => {
  it("sets GH_PROMPT_DISABLED and GH_NO_UPDATE_NOTIFIER on every call", async () => {
    const gh = fakeGh();
    gh.set({ "run list": json([]) });
    const r = await runGh({ ...gh.cmd, env: { ...gh.cmd.env, GH_PROMPT_DISABLED: "0" } }, ["run", "list"]);
    expect(r.code).toBe(0);
    expect(gh.calls()[0].env).toEqual({ GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" });
    expect(GH_ENV.GH_PROMPT_DISABLED).toBe("1");
  });
  it("refuses gh auth token / login / refresh", () => {
    expect(() => assertAllowedGhArgs(["auth", "token"])).toThrow(GhRefusedError);
    expect(() => assertAllowedGhArgs(["auth", "login", "--web"])).toThrow(GhRefusedError);
    expect(() => assertAllowedGhArgs(["auth", "refresh"])).toThrow(GhRefusedError);
    expect(() => assertAllowedGhArgs(["auth", "status"])).not.toThrow();
    expect(() => runGh({ path: "gh" }, ["auth", "token"])).toThrow(GhRefusedError);
  });
  it("kills gh after the time limit", async () => {
    const gh = fakeGh();
    gh.set({ "run list": { hangMs: 10_000, stdout: "[]" } });
    const t0 = Date.now();
    const r = await runGh(gh.cmd, ["run", "list"], { timeoutMs: 500 });
    expect(r.timedOut).toBe(true);
    expect(r.code).toBeNull();
    expect(Date.now() - t0).toBeLessThan(5_000);
    const j = await runGhJson(gh.cmd, ["run", "list"], { timeoutMs: 500 });
    expect(j.ok).toBe(false);
    if (!j.ok) expect(j.message).toMatch(/longer than/);
  });
  it("parses JSON, and reports gh's error line on failure", async () => {
    const gh = fakeGh();
    gh.set({ "run list": json([{ status: "queued" }]), "release view": { stderr: "release not found\n", code: 1 } });
    expect(await runGhJson(gh.cmd, ["run", "list"])).toEqual({ ok: true, data: [{ status: "queued" }] });
    const bad = await runGhJson(gh.cmd, ["release", "view", "v1.0.0"]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toBe("release not found");
  });
});

describe("findGh", () => {
  const deps = (over: Partial<FindGhDeps>): FindGhDeps => ({
    where: async () => [],
    exists: () => false,
    homedir: () => "C:\\Users\\me",
    platform: "win32",
    env: { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" },
    ...over,
  });
  it("prefers an .exe on PATH", async () => {
    const r = await findGh(deps({ where: async () => ["C:\\x\\gh.cmd", "C:\\y\\gh.exe"], exists: () => true }));
    expect(r).toEqual({ found: true, path: "C:\\y\\gh.exe" });
  });
  it("falls back to the usual install folders", async () => {
    const msi = win32.join("C:\\Program Files", "GitHub CLI", "gh.exe");
    expect(await findGh(deps({ exists: (p) => p === msi }))).toEqual({ found: true, path: msi });
    const user = win32.join("C:\\Users\\me\\AppData\\Local", "Programs", "GitHub CLI", "gh.exe");
    expect(await findGh(deps({ exists: (p) => p === user }))).toEqual({ found: true, path: user });
  });
  it("reports where it looked when gh is missing", async () => {
    const r = await findGh(deps({}));
    expect(r.found).toBe(false);
    if (!r.found) expect(r.searched.some((p) => p.includes("WinGet"))).toBe(true);
  });
});
