// Per-project setup: read-only detection, saved answers, live connection tests and the optional compile check.
// Everything that touches the machine (git, the editor lookup, claude, fetch, disk) is injected so tests use fakes.
import { recordUsageTag } from "../usage/tags";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, parse as parsePath } from "node:path";
import type { ClaudeInfo } from "@shared/ipc";
import { CHECK, checkApplies, prefillAnswers } from "@shared/projectSetup";
import type { FixStep, ProjectSetupAnswers, ProjectSetupState, SetupApi, SetupCheck } from "@shared/setup";
import type { CheckSummary, ContextStatus } from "@shared/wave";
import { killTree, type ClaudeCommand, type ExecResult } from "../agents/exec";
import { ownTree, TREE_SPAWN } from "../agents/processTree";
import {
  DEFAULT_MCP_URL,
  MCP_JSON_TEMPLATE,
  mcpServerUrl,
  parseClaudeJson,
  parseManifest,
  parseMcpJson,
  parseProjectVersion,
  UNITY_ARCHIVE_URL,
  UNITY_HUB_URL,
  UNITY_MCP_GIT_URL,
  UNITY_MCP_MANIFEST_LINE,
  unityHubLink,
  type McpJsonInfo,
} from "./parse";
import { PRODUCT_NAME } from "@shared/wave14";
import { desktopOs, terminalName, UNITY_ON_MAC_NOTE } from "@shared/wave16";
import { installClaudeCommand } from "../onboarding/fixes";

export interface SetupProject {
  id: string;
  name: string;
  path: string;
  engine: string;
}

/** The slice of GitClient we use. `exec` resolves with the exit code; it rejects only if git can't start. */
export interface SetupGit {
  exec(args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

/** Runs `claude` with `args`, writing `prompt` to stdin, in `cwd`. Never rejects. */
export type ClaudeRunner = (cmd: ClaudeCommand, args: string[], prompt: string, cwd: string, timeoutMs: number) => Promise<ExecResult>;

export interface ProjectSetupDeps {
  getProject(id: string): SetupProject | null | undefined;
  /** True if the project already has real waves (an existing project counts as set up). Empty drafts don't count. */
  hasWaves(id: string): boolean;
  settings: { get<T = unknown>(key: string): T | null; set(key: string, value: unknown): void };
  git(path: string): SetupGit;
  /** The engine editor for the project, or null (not installed or not this engine). */
  findEditor(project: SetupProject): Promise<{ path: string; version: string } | null>;
  findClaude(): Promise<ClaudeInfo>;
  /** The claude command for the live test. */
  claude(): Promise<ClaudeCommand>;
  runClaude?: ClaudeRunner;
  /** CLAUDE.md rules status (the context module). */
  contextStatus?(projectId: string): Promise<ContextStatus>;
  /** Where worktrees go (checked for free space). */
  worktreeRoot: string;
  /** Free bytes on the volume holding `path`, or null if unknown. */
  freeBytes?(path: string): Promise<number | null>;
  fetch?: typeof fetch;
  /** Batch compile in the integration copy, or null when there isn't one yet. */
  compile?(project: SetupProject): Promise<CheckSummary | null>;
  now?: () => Date;
  mcpTimeoutMs?: number;
  agentTimeoutMs?: number;
  /** process.platform by default. Picks the wording of the fix steps. */
  platform?: string;
}

export const SETTINGS_PREFIX = "projectSetup.";

/** The Design view creates an empty draft wave 1 on open, so only waves with work in them count as "existing project". */
export const hasRealWaves = (waves: { status: string; designText: string }[]): boolean => waves.some((w) => w.status !== "draft" || w.designText.trim() !== "");
export const MIN_FREE_BYTES = 20 * 1024 ** 3;
export const AGENT_PROMPT = `Reply with exactly: ${PRODUCT_NAME} connected`;
/** Same shape as the first-run test: print mode, JSON result, no MCP servers, no tools, nothing saved. `--tools ""` stays last (variadic). */
export const AGENT_ARGS = ["-p", "--output-format", "json", "--strict-mcp-config", "--no-session-persistence", "--tools", ""];

export type ProjectSetupApi = Pick<SetupApi, "projectDetect" | "projectSetupGet" | "projectSetupSave" | "projectTestAll"> &
  Required<Pick<SetupApi, "projectCompileCheck" | "projectCreateDevBranch">>;

const readText = async (p: string): Promise<string | null> => {
  try {
    return await readFile(p, "utf8");
  } catch {
    return null;
  }
};

const firstLine = (s: string): string => s.trim().split(/\r?\n/)[0] ?? "";
const gb = (n: number): string => `${(n / 1024 ** 3).toFixed(1)} GB`;

/** Default runner: spawn without a shell, prompt on stdin, kill after the timeout. */
export const spawnClaude: ClaudeRunner = (cmd, args, prompt, cwd, timeoutMs) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const done = (r: ExecResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(cmd.path, [...(cmd.prefixArgs ?? []), ...args], { cwd, env: { ...process.env, ...cmd.env }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], ...TREE_SPAWN });
    ownTree(child);
    const timer = setTimeout(() => {
      if (process.platform === "win32") child.kill();
      else killTree(child.pid, () => child.kill());
      done({ code: null, stdout, stderr, error: `No reply after ${Math.round(timeoutMs / 1000)} seconds.` });
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("error", (e) => done({ code: null, stdout, stderr, error: e.message }));
    child.on("close", (code) => done({ code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });

/** Free space on the volume holding `path` (walks up to the nearest folder that exists). */
export async function defaultFreeBytes(path: string): Promise<number | null> {
  let p = path;
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
  if (!existsSync(p)) p = parsePath(path).root;
  try {
    const s = await statfs(p);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/** Any HTTP response means the server is up; a refused or timed-out connection means it isn't. */
export async function probeUrl(url: string, fetchFn: typeof fetch, timeoutMs: number): Promise<{ up: boolean; detail: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { method: "GET", signal: ctrl.signal });
    return { up: true, detail: `${url} answered (HTTP ${res.status}).` };
  } catch (e) {
    const err = e as { name?: string; cause?: { code?: string }; message?: string };
    const why = err.name === "AbortError" ? "no answer in time" : err.cause?.code === "ECONNREFUSED" ? "connection refused" : (err.cause?.code ?? err.message ?? "unreachable");
    return { up: false, detail: `${url}: ${why}.` };
  } finally {
    clearTimeout(timer);
    ctrl.abort(); // drop any streaming body (MCP servers may hold a GET open)
  }
}

const ok = (id: string, label: string, detail?: string): SetupCheck => ({ id, label, status: "ok", ...(detail ? { detail } : {}) });
const bad = (id: string, label: string, status: "fail" | "warn", detail: string, fix: FixStep[]): SetupCheck => ({ id, label, status, detail, fix });

export function createProjectSetup(deps: ProjectSetupDeps): ProjectSetupApi {
  const now = deps.now ?? (() => new Date());
  const runClaude = deps.runClaude ?? spawnClaude;
  const freeBytes = deps.freeBytes ?? defaultFreeBytes;
  const fetchFn = deps.fetch ?? fetch;
  const platform = deps.platform ?? process.platform;
  const mac = desktopOs(platform) === "mac";
  const terminal = terminalName(platform);

  const project = (id: string): SetupProject => {
    const p = deps.getProject(id);
    if (!p) throw new Error(`There's no project with id ${id}.`);
    return p;
  };

  function get(projectId: string): ProjectSetupState {
    const stored = deps.settings.get<ProjectSetupState>(SETTINGS_PREFIX + projectId);
    if (stored && typeof stored === "object" && typeof stored.status === "string") return { ...stored, projectId };
    return { projectId, status: deps.hasWaves(projectId) ? "done" : "not-started" };
  }

  async function gitChecks(p: SetupProject): Promise<{ checks: SetupCheck[]; repo: boolean; clean: boolean; hasDev: boolean }> {
    const g = deps.git(p.path);
    const checks: SetupCheck[] = [];
    let inside: { code: number; stdout: string };
    try {
      inside = await g.exec(["rev-parse", "--show-toplevel"]);
    } catch {
      checks.push(
        bad(CHECK.gitInstalled, "Git is installed", "fail", `${PRODUCT_NAME} couldn't run git.`, mac
          ? [{ text: `Install Apple's command line tools (they include git) in Terminal, then restart ${PRODUCT_NAME}:`, command: "xcode-select --install" }]
          : [
              { text: `Install Git for Windows, then restart ${PRODUCT_NAME}:`, url: "https://git-scm.com/download/win" },
              { text: "Or with winget:", command: "winget install --id Git.Git -e" },
            ]),
      );
      return { checks, repo: false, clean: false, hasDev: false };
    }
    checks.push(ok(CHECK.gitInstalled, "Git is installed"));
    if (inside.code !== 0) {
      checks.push(
        bad(CHECK.gitRepo, "The project is a git repo", "fail", "This folder isn't a git repo yet.", [
          { text: `Open ${terminal} in the project folder and run:`, command: `cd "${p.path}"\ngit init -b dev\ngit add -A\ngit commit -m "First commit"` },
        ]),
      );
      return { checks, repo: false, clean: false, hasDev: false };
    }
    checks.push(ok(CHECK.gitRepo, "The project is a git repo", inside.stdout.trim()));

    const dev = await g.exec(["rev-parse", "--verify", "--quiet", "refs/heads/dev"]);
    const branch = (await g.exec(["branch", "--show-current"])).stdout.trim();
    const status = await g.exec(["status", "--porcelain"]);
    const clean = status.code === 0 && status.stdout.trim() === "";
    const hasDev = dev.code === 0;
    if (hasDev) checks.push(ok(CHECK.gitDev, "There's a dev branch", branch === "dev" ? "You're on dev." : `You're on ${branch || "a detached HEAD"}.`));
    else if (branch === "dev") {
      // Checked out, but git only creates the branch with its first commit.
      checks.push(
        bad(CHECK.gitDev, "There's a dev branch", "fail", `dev has no commits yet. ${PRODUCT_NAME} merges work into dev, so it needs a first one.`, [
          { text: "Commit what's in the project now:", command: `cd "${p.path}"\ngit add -A\ngit commit -m "First commit"` },
        ]),
      );
    } else {
      checks.push(
        bad(CHECK.gitDev, "There's a dev branch", "fail", `No dev branch yet${branch ? ` (you're on ${branch})` : ""}. ${PRODUCT_NAME} merges work into dev.`, [
          { text: `Create dev from ${branch || "your current branch"} and switch to it:`, command: `cd "${p.path}"\ngit switch -c dev` },
        ]),
      );
    }

    const name = (await g.exec(["config", "--get", "user.name"])).stdout.trim();
    const email = (await g.exec(["config", "--get", "user.email"])).stdout.trim();
    if (name && email) checks.push(ok(CHECK.gitIdentity, "Your git name and email are set", `${name}`));
    else {
      checks.push(
        bad(CHECK.gitIdentity, "Your git name and email are set", "fail", "Git needs a name and email to record merges.", [
          { text: "Set them once for this computer (use your own name and email):", command: 'git config --global user.name "Your Name"\ngit config --global user.email "you@example.com"' },
        ]),
      );
    }

    const remote = await g.exec(["remote", "get-url", "origin"]);
    if (remote.code === 0 && remote.stdout.trim()) checks.push(ok(CHECK.gitRemote, "It's connected to GitHub", remote.stdout.trim()));
    else {
      checks.push(
        bad(CHECK.gitRemote, "It's connected to GitHub", "warn", "No remote called origin.", [
          { text: "Create a private GitHub repo for it with the GitHub CLI:", command: `cd "${p.path}"\ngh repo create --private --source . --remote origin` },
          ...(mac ? [{ text: "Don't have the GitHub CLI? With Homebrew:", command: "brew install gh" }] : []),
          { text: mac ? "Or download it here:" : "Don't have the GitHub CLI? Get it here:", url: "https://cli.github.com" },
        ]),
      );
    }
    return { checks, repo: true, clean, hasDev };
  }

  async function engineKind(p: SetupProject): Promise<string> {
    if (p.engine === "unity" || existsSync(join(p.path, "ProjectSettings", "ProjectVersion.txt"))) return "Unity";
    if (existsSync(join(p.path, "project.godot"))) return "Godot";
    try {
      if ((await readdir(p.path)).some((f) => f.toLowerCase().endsWith(".uproject"))) return "Unreal";
    } catch {
      // unreadable folder: unknown
    }
    return "";
  }

  async function readMcp(p: SetupProject): Promise<McpJsonInfo | null> {
    const text = await readText(join(p.path, ".mcp.json"));
    return text === null ? null : parseMcpJson(text);
  }

  async function unityChecks(p: SetupProject): Promise<SetupCheck[]> {
    const checks: SetupCheck[] = [];
    const pvText = await readText(join(p.path, "ProjectSettings", "ProjectVersion.txt"));
    const pv = pvText ? parseProjectVersion(pvText) : null;
    if (!pv) {
      checks.push(bad(CHECK.unityVersion, "The Unity version is known", "fail", "Couldn't read ProjectSettings/ProjectVersion.txt.", [{ text: "Open the project in Unity once so it writes ProjectSettings/ProjectVersion.txt." }]));
    } else {
      checks.push(ok(CHECK.unityVersion, "The Unity version is known", pv.version));
      const editor = mac ? null : await deps.findEditor(p);
      if (mac) checks.push({ id: CHECK.unityEditor, label: `Unity ${pv.version}`, status: "skipped", detail: UNITY_ON_MAC_NOTE });
      else if (editor) checks.push(ok(CHECK.unityEditor, `Unity ${pv.version} is installed`, editor.path));
      else {
        const link = unityHubLink(pv);
        checks.push(
          bad(CHECK.unityEditor, `Unity ${pv.version} is installed`, "fail", `This project needs Unity ${pv.version}, and ${PRODUCT_NAME} couldn't find it.`, [
            { text: "Install Unity Hub if you don't have it:", url: UNITY_HUB_URL },
            link
              ? { text: `Then install Unity ${pv.version} with Unity Hub:`, url: link }
              : { text: `Then find ${pv.version} in the download archive and click "Install" (it opens Unity Hub):`, url: UNITY_ARCHIVE_URL },
          ]),
        );
      }
    }

    const manifest = await readText(join(p.path, "Packages", "manifest.json"));
    const m = manifest === null ? null : parseManifest(manifest);
    if (m?.valid && m.mcp) checks.push(ok(CHECK.mcpPackage, "The Unity MCP package is installed", m.mcp));
    else {
      checks.push(
        bad(CHECK.mcpPackage, "The Unity MCP package is installed", "fail", m === null ? "There's no Packages/manifest.json." : !m.valid ? "Packages/manifest.json isn't valid JSON." : "MCP for Unity isn't in Packages/manifest.json.", [
          { text: "In Unity: Window > Package Manager > + > Install package from git URL, and paste:", command: UNITY_MCP_GIT_URL },
          { text: 'Or add this line under "dependencies" in Packages/manifest.json:', command: UNITY_MCP_MANIFEST_LINE },
        ]),
      );
    }

    const mcp = await readMcp(p);
    const url = mcp ? mcpServerUrl(mcp) : null;
    if (url) checks.push(ok(CHECK.mcpConfig, ".mcp.json points at the Unity MCP server", url));
    else {
      checks.push(
        bad(CHECK.mcpConfig, ".mcp.json points at the Unity MCP server", "fail", mcp === null ? "There's no .mcp.json in the project folder." : !mcp.valid ? ".mcp.json isn't valid JSON." : ".mcp.json has no server URL.", [
          { text: "Save this as .mcp.json in the project folder:", command: MCP_JSON_TEMPLATE },
          { text: `Don't click "Configure" in the MCP for Unity window: it can empty .mcp.json.` },
        ]),
      );
    }

    if (deps.contextStatus) {
      try {
        const s = await deps.contextStatus(p.id);
        if (s.supported) {
          if (s.installed && s.upToDate) checks.push(ok(CHECK.rules, `${PRODUCT_NAME}'s rules are in CLAUDE.md`));
          else
            checks.push(
              bad(CHECK.rules, `${PRODUCT_NAME}'s rules are in CLAUDE.md`, "warn", s.installed ? "The rules are out of date." : "Your Claude reads these rules before it works on your game.", [
                { text: `Click "${s.installed ? "Update" : "Add rules"}" in the banner at the top. ${PRODUCT_NAME} only changes its own marked section.` },
              ]),
            );
        }
      } catch {
        // Can't tell: leave it out rather than nag.
      }
    }
    return checks;
  }

  async function diskCheck(): Promise<SetupCheck | null> {
    const free = await freeBytes(deps.worktreeRoot);
    if (free === null) return null;
    if (free >= MIN_FREE_BYTES) return ok(CHECK.disk, "There's room for worktrees", `${gb(free)} free at ${deps.worktreeRoot}.`);
    return bad(CHECK.disk, "There's room for worktrees", "warn", `Only ${gb(free)} free at ${deps.worktreeRoot}. Each worker gets its own copy of the project, and Unity's Library folder is big.`, [
      { text: "Free up space on that drive, or pick a roomier worktree folder in Settings. Aim for at least 20 GB." },
    ]);
  }

  async function agentInstalled(): Promise<SetupCheck> {
    const info = await deps.findClaude().catch(() => null);
    if (info?.found) return ok(CHECK.agentInstalled, "Claude Code is installed", `${info.version ?? "Unknown version"} at ${info.path}`);
    return bad(CHECK.agentInstalled, "Claude Code is installed", "fail", `${PRODUCT_NAME} couldn't find claude.`, [
      { text: `Install Claude Code in ${terminal}:`, command: installClaudeCommand(platform) },
      { text: "Then sign in with your own account: run claude and type /login.", command: "claude" },
    ]);
  }

  async function detect(projectId: string): Promise<SetupCheck[]> {
    const p = project(projectId);
    const kind = await engineKind(p);
    const checks: SetupCheck[] = [kind ? ok(CHECK.engine, "The engine is recognised", kind) : bad(CHECK.engine, "The engine is recognised", "warn", `${PRODUCT_NAME} couldn't tell which engine this is.`, [])];
    checks.push(await agentInstalled());
    checks.push(...(await gitChecks(p)).checks);
    if (kind === "Unity") checks.push(...(await unityChecks(p)));
    const disk = await diskCheck();
    if (disk) checks.push(disk);
    return checks;
  }

  async function agentReply(projectId: string): Promise<SetupCheck> {
    const label = "Your Claude replies";
    const signIn: FixStep[] = [
      { text: `Open ${terminal}, run claude, and type /login to sign in with your own account:`, command: "claude" },
      { text: "Then click Try again." },
    ];
    let cmd: ClaudeCommand;
    try {
      cmd = await deps.claude();
    } catch (e) {
      return bad(CHECK.agentReply, label, "fail", (e as Error).message, [{ text: `Install Claude Code in ${terminal}:`, command: installClaudeCommand(platform) }, ...signIn]);
    }
    const dir = await mkdtemp(join(tmpdir(), "greenlight-setup-"));
    try {
      const r = await runClaude(cmd, AGENT_ARGS, AGENT_PROMPT, dir, deps.agentTimeoutMs ?? 90_000);
      const out = parseClaudeJson(r.stdout);
      recordUsageTag({ kind: "project-setup", projectId, label: "Test reply" }, out?.sessionId);
      if (out && !out.isError && out.result && out.result.toLowerCase().includes(`${PRODUCT_NAME} connected`.toLowerCase())) {
        return ok(CHECK.agentReply, label, `Replied "${out.result.trim()}"${out.costUsd !== undefined ? ` ($${out.costUsd.toFixed(4)})` : ""}.`);
      }
      const why = out?.result ? firstLine(out.result) : r.error ?? (firstLine(r.stdout) || firstLine(r.stderr) || `claude exited ${r.code}`);
      return bad(CHECK.agentReply, label, "fail", why, signIn);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function mcpServer(p: SetupProject): Promise<SetupCheck> {
    const mcp = await readMcp(p);
    const url = (mcp && mcpServerUrl(mcp)) || DEFAULT_MCP_URL;
    const r = await probeUrl(url, fetchFn, deps.mcpTimeoutMs ?? 2_000);
    if (r.up) return ok(CHECK.mcpServer, "The Unity editor bridge is running", r.detail);
    return bad(CHECK.mcpServer, "The Unity editor bridge is running", "fail", `${r.detail} The editor isn't open or the bridge isn't running.`, [
      { text: "Open this project in the Unity Editor." },
      { text: "In Unity: Window > MCP for Unity. Choose HTTP, then click Start Server (port 8080)." },
      { text: "Then click Try again." },
    ]);
  }

  return {
    projectDetect: detect,

    async projectSetupGet(projectId) {
      project(projectId);
      return get(projectId);
    },

    async projectSetupSave(state) {
      project(state.projectId);
      const saved: ProjectSetupState = {
        projectId: state.projectId,
        status: state.status,
        ...(state.answers ? { answers: state.answers } : {}),
        ...(state.status !== "not-started" ? { finishedAt: state.finishedAt ?? now().toISOString() } : {}),
      };
      deps.settings.set(SETTINGS_PREFIX + state.projectId, state.status === "not-started" ? null : saved);
      return saved.status === "not-started" ? get(state.projectId) : saved;
    },

    async projectTestAll(projectId) {
      const p = project(projectId);
      const detected = await detect(projectId);
      const answers: ProjectSetupAnswers = get(projectId).answers ?? prefillAnswers(detected);
      const live: SetupCheck[] = [];
      if (answers.agent === "claude-code") live.push(await agentReply(projectId));
      if (answers.engine === "unity" && answers.editorBridge) live.push(await mcpServer(p));
      return [...detected, ...live].filter((c) => checkApplies(c.id, answers));
    },

    async projectCompileCheck(projectId) {
      const p = project(projectId);
      const label = "The project compiles";
      if (!deps.compile) return { id: CHECK.compile, label, status: "skipped", detail: `${PRODUCT_NAME} can't compile this engine yet.` };
      let r: CheckSummary | null;
      try {
        r = await deps.compile(p);
      } catch (e) {
        return bad(CHECK.compile, label, "fail", (e as Error).message, []);
      }
      if (!r) return { id: CHECK.compile, label, status: "skipped", detail: `${PRODUCT_NAME} makes its own copy of the project for compile checks when it merges a wave. Try this again after your first merge.` };
      if (r.ok) return ok(CHECK.compile, label, r.headline);
      return bad(CHECK.compile, label, "fail", [r.headline, ...r.errors.slice(0, 5).map((e) => (e.file ? `${e.file}${e.line ? `:${e.line}` : ""}: ${e.message}` : e.message))].join("\n"), [
        { text: "Open the project in Unity and fix the errors in the Console, or ask your Claude to fix them." },
        ...(r.logPath ? [{ text: "The full log is here:", command: r.logPath }] : []),
      ]);
    },

    async projectCreateDevBranch(projectId) {
      const p = project(projectId);
      const g = await gitChecks(p);
      if (!g.repo) throw new Error("This folder isn't a git repo yet.");
      if (g.hasDev) throw new Error("There's already a dev branch.");
      if (!g.clean) throw new Error("You have uncommitted changes. Commit or stash them first, then try again.");
      const r = await deps.git(p.path).exec(["switch", "-c", "dev"]);
      if (r.code !== 0) throw new Error(firstLine(r.stderr) || "git couldn't create the dev branch.");
      return detect(projectId);
    },
  };
}

