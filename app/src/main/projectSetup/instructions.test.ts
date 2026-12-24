import { describe, expect, it } from "vitest";
import { buildInstructions, CHECK, checkApplies, helpContext, missingChecks, prefillAnswers } from "@shared/projectSetup";
import type { AgentChoice, EngineChoice, ProjectSetupAnswers, SetupCheck } from "@shared/setup";
import { mcpServerUrl, parseClaudeJson, parseManifest, parseMcpJson, parseProjectVersion, unityHubLink } from "./parse";

const fail = (id: string, cmd = id): SetupCheck => ({ id, label: id, status: "fail", detail: "missing", fix: [{ text: `fix ${id}`, command: cmd }] });
const okc = (id: string, detail?: string): SetupCheck => ({ id, label: id, status: "ok", ...(detail ? { detail } : {}) });

const checks: SetupCheck[] = [
  okc(CHECK.engine, "Unity"),
  okc(CHECK.gitRepo),
  fail(CHECK.gitDev),
  { ...fail(CHECK.gitRemote), status: "warn" },
  fail(CHECK.unityEditor),
  fail(CHECK.mcpPackage),
  fail(CHECK.mcpConfig),
  okc(CHECK.disk),
];

const commands = (a: ProjectSetupAnswers): (string | undefined)[] => buildInstructions(a, checks).map((s) => s.command);

describe("buildInstructions", () => {
  const engines: EngineChoice[] = ["unity", "godot", "unreal", "other"];
  const agents: AgentChoice[] = ["claude-code", "other"];
  for (const engine of engines)
    for (const agent of agents)
      for (const editorBridge of [true, false])
        for (const vc of ["github", "none"])
          it(`${engine} / ${agent} / bridge ${editorBridge} / ${vc}`, () => {
            const a: ProjectSetupAnswers = { engine, agent, editorBridge, extra: { versionControl: vc } };
            const steps = buildInstructions(a, checks);
            const cmds = steps.map((s) => s.command);
            // git is always needed
            expect(cmds).toContain(CHECK.gitDev);
            expect(cmds.includes(CHECK.gitRemote)).toBe(vc === "github");
            expect(cmds.includes(CHECK.unityEditor)).toBe(engine === "unity");
            expect(cmds.includes(CHECK.mcpPackage)).toBe(engine === "unity" && editorBridge);
            expect(cmds.includes(CHECK.mcpConfig)).toBe(engine === "unity" && editorBridge);
            // never steps for ok checks
            expect(cmds).not.toContain(CHECK.disk);
            const text = steps.map((s) => s.text).join("\n");
            expect(/doesn't support/.test(text)).toBe(engine !== "unity");
            expect(/only works with Claude Code/.test(text)).toBe(agent === "other");
          });

  it("nothing missing → no steps", () => {
    expect(buildInstructions({ engine: "unity", agent: "claude-code", editorBridge: true }, checks.map((c) => ({ ...c, status: "ok" as const })))).toEqual([]);
  });

  it("a failed check without fix steps still shows a line", () => {
    expect(buildInstructions({ engine: "unity", agent: "claude-code", editorBridge: false }, [{ id: CHECK.gitRepo, label: "Repo", status: "fail", detail: "nope" }])).toEqual([{ text: "Repo: nope" }]);
  });

  it("missingChecks / checkApplies", () => {
    const a: ProjectSetupAnswers = { engine: "unity", agent: "claude-code", editorBridge: false, extra: { versionControl: "none" } };
    expect(missingChecks(a, checks).map((c) => c.id)).toEqual([CHECK.gitDev, CHECK.unityEditor]);
    expect(checkApplies(CHECK.agentReply, { ...a, agent: "other" })).toBe(false);
    expect(commands(a)).toEqual([CHECK.gitDev, CHECK.unityEditor]);
  });
});

describe("prefillAnswers", () => {
  it("Unity with MCP + remote", () => {
    expect(prefillAnswers([okc(CHECK.engine, "Unity"), okc(CHECK.mcpPackage), okc(CHECK.gitRemote)])).toEqual({ engine: "unity", agent: "claude-code", editorBridge: true, extra: { versionControl: "github" } });
  });
  it("Godot, nothing else", () => {
    expect(prefillAnswers([okc(CHECK.engine, "Godot"), { ...fail(CHECK.gitRemote), status: "warn" }])).toEqual({ engine: "godot", agent: "claude-code", editorBridge: false, extra: { versionControl: "none" } });
  });
  it("unknown engine → other", () => {
    expect(prefillAnswers([]).engine).toBe("other");
  });
});

describe("helpContext", () => {
  it("lists failed checks, their fixes and the answers", () => {
    const t = helpContext({ project: "Game", os: "win32", answers: { engine: "unity", agent: "claude-code", editorBridge: true }, checks });
    expect(t).toContain("OS: win32");
    expect(t).toContain("editor bridge=yes");
    expect(t).toContain("[unity.mcp.package] (fail): missing");
    expect(t).not.toContain("[disk.space]");
  });
});

describe("parsers", () => {
  it("ProjectVersion.txt", () => {
    expect(parseProjectVersion("m_EditorVersion: 6000.6.8f1\nm_EditorVersionWithRevision: 6000.6.8f1 (237b6593792b)\n")).toEqual({ version: "6000.6.8f1", changeset: "237b6593792b" });
    expect(parseProjectVersion("m_EditorVersion: 2022.3.1f1\r\n")).toEqual({ version: "2022.3.1f1" });
    expect(parseProjectVersion("garbage")).toBeNull();
    expect(unityHubLink({ version: "1", changeset: "ab" })).toBe("unityhub://1/ab");
    expect(unityHubLink({ version: "1" })).toBeNull();
  });
  it("manifest.json", () => {
    expect(parseManifest('{"dependencies":{"com.coplaydev.unity-mcp":"x"}}')).toEqual({ valid: true, mcp: "x" });
    expect(parseManifest('{"dependencies":{}}')).toEqual({ valid: true, mcp: null });
    expect(parseManifest("{")).toEqual({ valid: false });
  });
  it(".mcp.json", () => {
    const info = parseMcpJson('{"mcpServers":{"other":{"command":"x"},"UnityMCP":{"type":"http","url":"http://h/mcp"}}}');
    expect(mcpServerUrl(info)).toBe("http://h/mcp");
    expect(mcpServerUrl(parseMcpJson("{}"))).toBeNull();
    expect(parseMcpJson("nope")).toEqual({ valid: false });
  });
  it("claude json output", () => {
    expect(parseClaudeJson('{"result":"hi","is_error":false,"total_cost_usd":0.1}')).toEqual({ result: "hi", isError: false, costUsd: 0.1 });
    expect(parseClaudeJson("not json")).toBeNull();
  });
});
