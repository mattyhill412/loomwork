import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHECK } from "@shared/projectSetup";
import type { SetupCheck } from "@shared/setup";
import { UNITY_ON_MAC_NOTE } from "@shared/wave16";
import { fakeClaude } from "../agents/testkit";
import { git } from "../git";
import { MEMORY, openStore, type Store } from "../store";
import { AGENT_ARGS, AGENT_PROMPT, createProjectSetup, hasRealWaves, MIN_FREE_BYTES, SETTINGS_PREFIX, type ProjectSetupDeps } from "./service";
import { registerProjectSetupIpc } from "./ipc";
import { ProjectSetupExtraChannels, SetupChannels } from "@shared/setup";

let root: string;
let proj: string;
let env: Record<string, string>;
let store: Store;

const PV = "m_EditorVersion: 6000.6.8f1\nm_EditorVersionWithRevision: 6000.6.8f1 (237b6593792b)\n";

function unityProject(): string {
  const p = join(root, "game");
  mkdirSync(join(p, "ProjectSettings"), { recursive: true });
  mkdirSync(join(p, "Packages"), { recursive: true });
  writeFileSync(join(p, "ProjectSettings", "ProjectVersion.txt"), PV);
  writeFileSync(join(p, "Packages", "manifest.json"), JSON.stringify({ dependencies: { "com.unity.ugui": "2.0.0" } }));
  return p;
}

const g = (path = proj) => git(path, { env });
async function initRepo(branch = "main", identity = true): Promise<void> {
  await g().run(["init", "-q", "-b", branch]);
  if (identity) {
    await g().run(["config", "user.name", "Test"]);
    await g().run(["config", "user.email", "test@example.invalid"]);
  }
  await g().run(["config", "commit.gpgsign", "false"]);
  await g().run(["add", "-A"]);
  await g().run(["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"]);
}

function deps(over: Partial<ProjectSetupDeps> = {}): ProjectSetupDeps {
  return {
    getProject: (id) => store.projects.get(id),
    hasWaves: (id) => hasRealWaves(store.waves.list(id)),
    settings: store.settings,
    git: (p) => git(p, { env }),
    findEditor: async () => null,
    findClaude: async () => ({ found: true, path: "C:\\fake\\claude.exe", version: "2.1.0" }),
    claude: async () => fakeClaude({ FAKE_CLAUDE_STDOUT: JSON.stringify({ type: "result", is_error: false, result: "Loomwork connected", total_cost_usd: 0.0012 }) }),
    worktreeRoot: join(root, "worktrees"),
    freeBytes: async () => 100 * 1024 ** 3,
    platform: "win32",
    ...over,
  };
}

const byId = (checks: SetupCheck[]) => new Map(checks.map((c) => [c.id, c]));
let id: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "greenlight-setup-test-"));
  const empty = join(root, "empty.gitconfig");
  writeFileSync(empty, "");
  env = { GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: root };
  proj = unityProject();
  store = openStore(MEMORY);
  id = store.projects.create({ name: "Game", path: proj, engine: "unity" }).id;
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("projectDetect", () => {
  it("no git: says so with init commands, and reads the Unity version", async () => {
    const c = byId(await createProjectSetup(deps()).projectDetect(id));
    expect(c.get(CHECK.engine)?.detail).toBe("Unity");
    expect(c.get(CHECK.gitInstalled)?.status).toBe("ok");
    expect(c.get(CHECK.gitRepo)?.status).toBe("fail");
    expect(c.get(CHECK.gitRepo)?.fix?.[0]?.command).toContain("git init -b dev");
    expect(c.has(CHECK.gitDev)).toBe(false);
    expect(c.get(CHECK.unityVersion)).toMatchObject({ status: "ok", detail: "6000.6.8f1" });
  });

  it("git without dev: gives the switch command; git missing entirely is reported", async () => {
    await initRepo("main");
    const c = byId(await createProjectSetup(deps()).projectDetect(id));
    expect(c.get(CHECK.gitRepo)?.status).toBe("ok");
    expect(c.get(CHECK.gitDev)?.status).toBe("fail");
    expect(c.get(CHECK.gitDev)?.detail).toContain("main");
    expect(c.get(CHECK.gitDev)?.fix?.[0]?.command).toContain("git switch -c dev");
    expect(c.get(CHECK.gitIdentity)?.status).toBe("ok");
    expect(c.get(CHECK.gitRemote)?.status).toBe("warn");

    const noGit = byId(await createProjectSetup(deps({ git: () => ({ exec: () => Promise.reject(new Error("ENOENT")) }) })).projectDetect(id));
    expect(noGit.get(CHECK.gitInstalled)?.status).toBe("fail");
  });

  it("dev checked out but with no commits: asks for a first commit, not for a new branch", async () => {
    await git(proj, { env }).run(["init", "-q", "-b", "dev"]);
    const dev = byId(await createProjectSetup(deps()).projectDetect(id)).get(CHECK.gitDev);
    expect(dev).toMatchObject({ status: "fail", detail: expect.stringContaining("no commits yet") });
    expect(dev?.fix?.[0]?.command).toContain("git commit");
    expect(dev?.fix?.[0]?.command).not.toContain("switch");
  });

  it("on a Mac: Mac steps, and a calm note instead of a missing Unity editor", async () => {
    const mac = byId(await createProjectSetup(deps({ platform: "darwin", findClaude: async () => ({ found: false, searched: [] }) })).projectDetect(id));
    expect(mac.get(CHECK.unityEditor)).toMatchObject({ status: "skipped", detail: UNITY_ON_MAC_NOTE });
    expect(mac.get(CHECK.agentInstalled)?.fix?.[0]).toEqual({ text: "Install Claude Code in Terminal:", command: "curl -fsSL https://claude.ai/install.sh | bash" });
    expect(mac.get(CHECK.gitRepo)?.fix?.[0]?.text).toBe("Open Terminal in the project folder and run:");
    const git = () => ({ exec: () => Promise.reject(new Error("ENOENT")) });
    const noGit = async (platform: string) => byId(await createProjectSetup(deps({ platform, git })).projectDetect(id)).get(CHECK.gitInstalled)?.fix?.map((f) => f.command ?? f.url);
    expect(await noGit("darwin")).toEqual(["xcode-select --install"]);
    expect(await noGit("win32")).toEqual(["https://git-scm.com/download/win", "winget install --id Git.Git -e"]);
  });

  it("dev branch present; identity missing", async () => {
    await initRepo("dev", false);
    const c = byId(await createProjectSetup(deps()).projectDetect(id));
    expect(c.get(CHECK.gitDev)).toMatchObject({ status: "ok", detail: "You're on dev." });
    expect(c.get(CHECK.gitIdentity)?.status).toBe("fail");
    expect(c.get(CHECK.gitIdentity)?.fix?.[0]?.command).toContain("git config --global user.email");
  });

  it("MCP package and .mcp.json absent, then present", async () => {
    let c = byId(await createProjectSetup(deps()).projectDetect(id));
    expect(c.get(CHECK.mcpPackage)?.status).toBe("fail");
    expect(c.get(CHECK.mcpPackage)?.fix?.[1]?.command).toContain('"com.coplaydev.unity-mcp"');
    expect(c.get(CHECK.mcpConfig)?.status).toBe("fail");
    expect(c.get(CHECK.mcpConfig)?.fix?.[0]?.command).toContain("http://127.0.0.1:8080/mcp");

    writeFileSync(join(proj, "Packages", "manifest.json"), JSON.stringify({ dependencies: { "com.coplaydev.unity-mcp": "https://x.git#v1" } }));
    writeFileSync(join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { UnityMCP: { type: "http", url: "http://127.0.0.1:9999/mcp" } } }));
    c = byId(await createProjectSetup(deps()).projectDetect(id));
    expect(c.get(CHECK.mcpPackage)).toMatchObject({ status: "ok", detail: "https://x.git#v1" });
    expect(c.get(CHECK.mcpConfig)).toMatchObject({ status: "ok", detail: "http://127.0.0.1:9999/mcp" });
  });

  it("editor found or missing (Hub deep link from the changeset); low disk warns", async () => {
    let c = byId(await createProjectSetup(deps()).projectDetect(id));
    expect(c.get(CHECK.unityEditor)?.status).toBe("fail");
    expect(c.get(CHECK.unityEditor)?.fix?.map((s) => s.url)).toContain("unityhub://6000.6.8f1/237b6593792b");

    writeFileSync(join(proj, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 2022.3.1f1\n");
    c = byId(await createProjectSetup(deps()).projectDetect(id));
    expect(c.get(CHECK.unityEditor)?.fix?.map((s) => s.url)).toContain("https://unity.com/releases/editor/archive");

    c = byId(await createProjectSetup(deps({ findEditor: async () => ({ path: "C:\\Unity\\Unity.exe", version: "2022.3.1f1" }), freeBytes: async () => MIN_FREE_BYTES / 4 })).projectDetect(id));
    expect(c.get(CHECK.unityEditor)).toMatchObject({ status: "ok", detail: "C:\\Unity\\Unity.exe" });
    expect(c.get(CHECK.disk)?.status).toBe("warn");
  });

  it("reports CLAUDE.md rules from the context module and a missing claude", async () => {
    const c = byId(
      await createProjectSetup(
        deps({
          contextStatus: async () => ({ supported: true, installed: false, upToDate: false, file: "x" }),
          findClaude: async () => ({ found: false, searched: [] }),
        }),
      ).projectDetect(id),
    );
    expect(c.get(CHECK.rules)?.status).toBe("warn");
    expect(c.get(CHECK.agentInstalled)?.status).toBe("fail");
  });
});

describe("projectTestAll", () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });

  async function listen(): Promise<string> {
    server = createServer((_req, res) => {
      res.writeHead(406);
      res.end("Not Acceptable");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/mcp`;
  }
  const bridgeAnswers = async (api: ReturnType<typeof createProjectSetup>) =>
    api.projectSetupSave({ projectId: id, status: "done", answers: { engine: "unity", agent: "claude-code", editorBridge: true, extra: { versionControl: "none" } } });

  it("agent replies via the fake claude with the expected command shape; MCP server up", async () => {
    await initRepo("dev");
    const url = await listen();
    writeFileSync(join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { UnityMCP: { type: "http", url } } }));
    const record = join(root, "rec.json");
    const api = createProjectSetup(
      deps({ claude: async () => fakeClaude({ FAKE_CLAUDE_RECORD: record, FAKE_CLAUDE_STDOUT: JSON.stringify({ result: "Loomwork connected", is_error: false, total_cost_usd: 0.001 }) }) }),
    );
    await bridgeAnswers(api);
    const c = byId(await api.projectTestAll(id));
    expect(c.get(CHECK.agentReply)?.status).toBe("ok");
    expect(c.get(CHECK.mcpServer)?.status).toBe("ok");
    expect(c.has(CHECK.gitRemote)).toBe(false); // version control: none
    const rec = JSON.parse(readFileSync(record, "utf8")) as { argv: string[]; stdin: string };
    expect(rec.argv).toEqual(AGENT_ARGS);
    expect(rec.argv).toContain("--strict-mcp-config");
    expect(rec.stdin).toBe(AGENT_PROMPT);
  });

  it("MCP server down (refused) and agent failing both fail with fixes", async () => {
    const url = await listen();
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    writeFileSync(join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { UnityMCP: { type: "http", url } } }));
    const api = createProjectSetup(deps({ claude: async () => fakeClaude({ FAKE_CLAUDE_STDOUT: "Invalid API key · Please run /login", FAKE_CLAUDE_EXIT: "1" }) }));
    await bridgeAnswers(api);
    const c = byId(await api.projectTestAll(id));
    expect(c.get(CHECK.mcpServer)?.status).toBe("fail");
    expect(c.get(CHECK.mcpServer)?.detail).toContain("refused");
    expect(c.get(CHECK.mcpServer)?.fix?.length).toBeGreaterThan(0);
    expect(c.get(CHECK.agentReply)?.status).toBe("fail");
    expect(c.get(CHECK.agentReply)?.detail).toContain("/login");
  });

  it("without the editor bridge, skips MCP checks", async () => {
    const api = createProjectSetup(deps());
    await api.projectSetupSave({ projectId: id, status: "done", answers: { engine: "unity", agent: "claude-code", editorBridge: false } });
    const c = byId(await api.projectTestAll(id));
    expect([...c.keys()].some((k) => k.startsWith("unity.mcp."))).toBe(false);
    expect(c.has(CHECK.unityEditor)).toBe(true);
  });
});

describe("state", () => {
  it("defaults to not-started, saves and gets, skip stores a time, existing projects with waves count as done", async () => {
    const api = createProjectSetup(deps({ now: () => new Date("2026-11-20T12:00:00.000Z") }));
    expect(await api.projectSetupGet(id)).toEqual({ projectId: id, status: "not-started" });
    const answers = { engine: "unity" as const, agent: "claude-code" as const, editorBridge: true };
    await api.projectSetupSave({ projectId: id, status: "done", answers, finishedAt: "2026-11-20T11:00:00.000Z" });
    expect(await api.projectSetupGet(id)).toEqual({ projectId: id, status: "done", answers, finishedAt: "2026-11-20T11:00:00.000Z" });
    expect(store.settings.get(SETTINGS_PREFIX + id)).toMatchObject({ status: "done" });
    expect(await api.projectSetupSave({ projectId: id, status: "skipped" })).toEqual({ projectId: id, status: "skipped", finishedAt: "2026-11-20T12:00:00.000Z" });

    const other = store.projects.create({ name: "Orchard", path: join(root, "orchard"), engine: "unity" }).id;
    store.waves.create({ project: other, status: "draft" }); // the Design view's auto-created empty draft doesn't count
    expect(await api.projectSetupGet(other)).toEqual({ projectId: other, status: "not-started" });
    store.waves.create({ project: other, status: "shipped" });
    expect(await api.projectSetupGet(other)).toEqual({ projectId: other, status: "done" });
    await expect(api.projectSetupGet("nope")).rejects.toThrow(/no project/);
  });
});

describe("compile check and create dev", () => {
  it("compile: skipped without an integration copy, ok/fail from the summary", async () => {
    expect((await createProjectSetup(deps({ compile: async () => null })).projectCompileCheck(id)).status).toBe("skipped");
    expect((await createProjectSetup(deps({ compile: async () => ({ ok: true, headline: "Compile OK", errors: [] }) })).projectCompileCheck(id)).status).toBe("ok");
    const f = await createProjectSetup(deps({ compile: async () => ({ ok: false, headline: "1 compile error", errors: [{ file: "A.cs", line: 3, message: "CS1002" }] }) })).projectCompileCheck(id);
    expect(f.status).toBe("fail");
    expect(f.detail).toContain("A.cs:3: CS1002");
  });

  it("creates dev only on a clean tree", async () => {
    await initRepo("main");
    const api = createProjectSetup(deps());
    writeFileSync(join(proj, "dirty.txt"), "x");
    await expect(api.projectCreateDevBranch(id)).rejects.toThrow(/uncommitted/);
    rmSync(join(proj, "dirty.txt"));
    const c = byId(await api.projectCreateDevBranch(id));
    expect(c.get(CHECK.gitDev)?.status).toBe("ok");
    expect((await g().run(["branch", "--show-current"])).trim()).toBe("dev");
    await expect(api.projectCreateDevBranch(id)).rejects.toThrow(/already/);
  });
});

describe("ipc", () => {
  it("registers every channel and validates input", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const api = createProjectSetup(deps());
    registerProjectSetupIpc({ handle: (c, l) => void handlers.set(c, l) }, api);
    for (const ch of [SetupChannels.projectDetect, SetupChannels.projectSetupGet, SetupChannels.projectSetupSave, SetupChannels.projectTestAll, ProjectSetupExtraChannels.compileCheck, ProjectSetupExtraChannels.createDevBranch]) {
      expect(handlers.has(ch)).toBe(true);
    }
    expect(() => handlers.get(SetupChannels.projectSetupGet)!({}, "")).toThrow();
    expect(() => handlers.get(SetupChannels.projectSetupSave)!({}, { projectId: id, status: "weird" })).toThrow();
    await expect(handlers.get(SetupChannels.projectSetupGet)!({}, id)).resolves.toMatchObject({ status: "not-started" });
  });
});

