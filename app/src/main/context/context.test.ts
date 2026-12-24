import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ContextChannels } from "@shared/wave";
import type { EnginePack } from "../contracts";
import { unityPack } from "../engines";
import { BEGIN_MARKER, END_MARKER, UNITY_CONTEXT_MARKDOWN } from "../engines/unity/context";
import { createContext, registerContextIpc, type ContextProject } from "./index";

const SAMPLE = join(__dirname, "fixtures", "sample-CLAUDE.md");
const temp = (): string => mkdtempSync(join(tmpdir(), "greenlight-ctx-"));

function setup(engine = "unity", packFor: (p: ContextProject) => EnginePack | null = (p) => (p.engine === "unity" ? unityPack : null)) {
  const dir = temp();
  const projects: Record<string, ContextProject> = { p1: { path: dir, engine } };
  const api = createContext({ getProject: (id) => projects[id], enginePackFor: packFor });
  const claudeMd = join(dir, "CLAUDE.md");
  return { dir, api, claudeMd };
}

describe("contextStatus", () => {
  it("missing CLAUDE.md: supported, not installed, and writes nothing", async () => {
    const { api, claudeMd } = setup();
    expect(await api.contextStatus("p1")).toEqual({ supported: true, installed: false, upToDate: false, file: claudeMd });
    expect(() => readFileSync(claudeMd)).toThrow();
  });

  it("CLAUDE.md with no markers: not installed, file untouched", async () => {
    const { api, claudeMd } = setup();
    copyFileSync(SAMPLE, claudeMd);
    const before = readFileSync(claudeMd, "utf8");
    expect(await api.contextStatus("p1")).toMatchObject({ supported: true, installed: false, upToDate: false });
    expect(readFileSync(claudeMd, "utf8")).toBe(before);
  });

  it("stale section: installed but not up to date", async () => {
    const { api, claudeMd } = setup();
    writeFileSync(claudeMd, `# Game\n\n${BEGIN_MARKER}\n## Loomwork (Unity)\nOld rules.\n${END_MARKER}\n`);
    expect(await api.contextStatus("p1")).toMatchObject({ supported: true, installed: true, upToDate: false });
  });

  // project-contract: the 0.9.5 section under the old markers is out of date, flagged so it doesn't block planning.
  it("old greenlight section: installed, not up to date, legacySection", async () => {
    const { api, claudeMd } = setup();
    writeFileSync(claudeMd, `# Game\n\n<!-- greenlight:begin -->\n## Greenlight (Unity)\nOld rules.\n<!-- greenlight:end -->\n`);
    expect(await api.contextStatus("p1")).toMatchObject({ supported: true, installed: true, upToDate: false, legacySection: true });
    await api.contextInstall("p1");
    const after = readFileSync(claudeMd, "utf8");
    expect(after).not.toContain("greenlight:begin");
    expect(after.split("<!-- loomwork:begin -->")).toHaveLength(2);
    expect(await api.contextStatus("p1")).toEqual({ supported: true, installed: true, upToDate: true, file: claudeMd });
  });

  it("broken markers: installed but not up to date (never throws)", async () => {
    const { api, claudeMd } = setup();
    writeFileSync(claudeMd, `# Game\n${BEGIN_MARKER}\nno end\n`);
    expect(await api.contextStatus("p1")).toMatchObject({ installed: true, upToDate: false });
  });

  it("current section (LF or CRLF): installed and up to date", async () => {
    const { api, claudeMd } = setup();
    await api.contextInstall("p1");
    expect(await api.contextStatus("p1")).toMatchObject({ supported: true, installed: true, upToDate: true });
    writeFileSync(claudeMd, readFileSync(claudeMd, "utf8").replace(/\r?\n/g, "\r\n"));
    expect(await api.contextStatus("p1")).toMatchObject({ installed: true, upToDate: true });
  });

  it("unknown engine: unsupported", async () => {
    const { api, claudeMd } = setup("godot");
    expect(await api.contextStatus("p1")).toEqual({ supported: false, installed: false, upToDate: false, file: claudeMd });
  });

  it("unknown project: rejects", async () => {
    const { api } = setup();
    await expect(api.contextStatus("nope")).rejects.toThrow(/no project/);
  });
});

describe("contextInstall", () => {
  it("a project with its own rules: appends the section after the hand-written rules, never replacing them", async () => {
    const { api, claudeMd } = setup();
    copyFileSync(SAMPLE, claudeMd);
    const user = readFileSync(claudeMd, "utf8");
    expect(await api.contextInstall("p1")).toEqual({ changed: ["CLAUDE.md", "tools/loomwork/check.ps1"] });
    const after = readFileSync(claudeMd, "utf8");
    expect(after.startsWith(user)).toBe(true);
    const tail = after.slice(user.length);
    expect(tail.trimStart().startsWith(BEGIN_MARKER)).toBe(true);
    expect(tail).toContain(UNITY_CONTEXT_MARKDOWN.trim().split("\n")[0]);
    expect(tail.trimEnd().endsWith(END_MARKER)).toBe(true);
    expect(after).toContain("tools/agents/compile-check.ps1"); // the user's own rule is still there
    expect(await api.contextStatus("p1")).toMatchObject({ installed: true, upToDate: true });
  });

  it("updates only the marked section of a stale file", async () => {
    const { api, claudeMd } = setup();
    writeFileSync(claudeMd, `# Game\n\nMine.\n\n${BEGIN_MARKER}\nOld rules.\n${END_MARKER}\n\nAlso mine.\n`);
    await api.contextInstall("p1");
    const after = readFileSync(claudeMd, "utf8");
    expect(after.startsWith(`# Game\n\nMine.\n\n${BEGIN_MARKER}\n`)).toBe(true);
    expect(after.endsWith(`${END_MARKER}\n\nAlso mine.\n`)).toBe(true);
    expect(after).not.toContain("Old rules.");
  });

  it("is idempotent", async () => {
    const { api, claudeMd } = setup();
    copyFileSync(SAMPLE, claudeMd);
    await api.contextInstall("p1");
    const once = readFileSync(claudeMd, "utf8");
    expect(await api.contextInstall("p1")).toEqual({ changed: [] });
    expect(readFileSync(claudeMd, "utf8")).toBe(once);
  });

  it("never runs git: in a game repo the change is left uncommitted", async () => {
    const { api, dir, claudeMd } = setup();
    const g = (...args: string[]): string => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    g("init", "-q");
    g("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "init");
    copyFileSync(SAMPLE, claudeMd);
    const head = g("rev-parse", "HEAD");
    await api.contextInstall("p1");
    expect(g("rev-parse", "HEAD")).toBe(head);
    expect(g("status", "--porcelain")).toContain("CLAUDE.md");
  });

  it("delegates to the pack, and rejects for an unknown engine", async () => {
    const installContext = vi.fn().mockResolvedValue({ changed: ["CLAUDE.md"] });
    const fake = { ...unityPack, installContext } as EnginePack;
    const { api, dir } = setup("unity", () => fake);
    expect(await api.contextInstall("p1")).toEqual({ changed: ["CLAUDE.md"] });
    expect(installContext).toHaveBeenCalledWith(dir);
    await expect(setup("godot").api.contextInstall("p1")).rejects.toThrow(/no agent rules/);
  });
});

describe("registerContextIpc", () => {
  it("registers both channels and validates the project id", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const api = { contextStatus: vi.fn().mockResolvedValue("s"), contextInstall: vi.fn().mockResolvedValue("i") };
    registerContextIpc({ handle: (c, l) => void handlers.set(c, l) }, api);
    expect(await handlers.get(ContextChannels.status)!(null, "p1")).toBe("s");
    expect(await handlers.get(ContextChannels.install)!(null, "p1")).toBe("i");
    expect(() => handlers.get(ContextChannels.status)!(null, 5)).toThrow(/projectId/);
    expect(() => handlers.get(ContextChannels.install)!(null, " ")).toThrow(/projectId/);
    expect(api.contextInstall).toHaveBeenCalledTimes(1);
  });
});
