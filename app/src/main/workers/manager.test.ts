import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { samePath } from "../workercheck/processes";
import type { Project } from "@shared/ipc";
import type { PlannedTask, WorkerState, WorkerView } from "@shared/wave";
import { AgentRegistry } from "../agents/registry";
import type { ClaudeCommand } from "../agents/exec";
import type { EnginePack, WorkerManager } from "../contracts";
import { git, type GitClient } from "../git";
import { openStore, type Store } from "../store";
import { APP_CLOSED, createWorkerManager, WorkerRefusedError, workerPrompt, type WorkerManagerDeps } from "./manager";

// Everything runs against temp git repos and the fake worker (which wraps agents/fixtures/fake-claude.mjs).
// Never the real claude, a real project or the network.
const fixture = (name: string): string => join(__dirname, "fixtures", name);

const DONE_REPORT = "# Report\n\n## Summary\nDid it.\n\n## Blocked / follow-ups\nNone.\n";
const BLOCKED_REPORT = "# Report\n\n## Summary\nHalf done.\n\n## Blocked\nShould the tower cost 50 or 100 gold?\n\n## Testing\nn/a\n";

let root: string;
let gitEnv: Record<string, string>;
let store: Store;
let project: Project;
let wtRoot: string;
let log: string;
const managers: WorkerManager[] = [];

const gitFor = (p: string): GitClient => git(p, { env: gitEnv });

async function initRepo(): Promise<GitClient> {
  const path = join(root, "My Game");
  mkdirSync(path);
  const g = gitFor(path);
  await g.run(["init", "-q", "-b", "dev"]);
  await g.run(["config", "user.name", "Test"]);
  await g.run(["config", "user.email", "test@example.invalid"]);
  await g.run(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(path, "README.md"), "game\n");
  writeFileSync(join(path, ".gitignore"), "Library/\n"); // done-check: like a Unity project, so the pack's Library copy is ignored
  await g.run(["add", "README.md", ".gitignore"]);
  await g.run(["commit", "-q", "-m", "init"]);
  return g;
}

function claude(env: Record<string, string> = {}): ClaudeCommand {
  return {
    path: process.execPath,
    prefixArgs: [fixture("fake-worker.mjs")],
    env: { FAKE_CLAUDE_FIXTURE: fixture("worker.jsonl"), FAKE_WORKER_LOG: log, ...gitEnv, ...env },
  };
}

interface FakePack extends EnginePack {
  calls: { mainPath: string; worktreePath: string; worktreeExisted: boolean; briefExisted: boolean }[];
}

function fakePack(): FakePack {
  const calls: FakePack["calls"] = [];
  const pack: FakePack = {
    id: "unity",
    displayName: "Fake",
    calls,
    detect: async () => true,
    findEditor: async () => null,
    prepareWorktree: async (mainPath, worktreePath) => {
      calls.push({
        mainPath,
        worktreePath,
        worktreeExisted: existsSync(join(worktreePath, "README.md")),
        briefExisted: existsSync(join(worktreePath, ".task", "BRIEF.md")),
      });
      // Like Unity's Library copy: an ignored folder the removal must cope with.
      mkdirSync(join(worktreePath, "Library"), { recursive: true });
      writeFileSync(join(worktreePath, "Library", "cache.bin"), "x");
    },
    check: async () => ({ ok: true, headline: "OK", errors: [] }),
    runTests: async () => ({ ok: true, headline: "OK", errors: [] }),
    contextMarkdown: () => "",
    installContext: async () => ({ changed: [] }),
    commanderMcpConfig: async () => null,
  };
  return pack;
}

function manager(over: Partial<WorkerManagerDeps> = {}): WorkerManager {
  const m = createWorkerManager({
    store,
    registry: new AgentRegistry(),
    git: gitFor,
    enginePackFor: () => null,
    worktreeRoot: wtRoot,
    claude: claude({ FAKE_WORKER_REPORT: DONE_REPORT }),
    logsDir: join(root, "logs"),
    now: () => new Date("2026-11-20T15:44:00"),
    ...over,
  });
  managers.push(m);
  return m;
}

const task = (slug: string, brief = "Build the tower."): PlannedTask => ({
  slug,
  goal: "g",
  owns: [],
  uses: [],
  editorSteps: false,
  bump: "minor",
  why: "new feature",
  brief,
});

/** Resolves once the worker reaches one of `states`. */
function waitFor(m: WorkerManager, id: number, states: WorkerState[], ms = 15000): Promise<WorkerView> {
  return new Promise((resolve, reject) => {
    const check = (): boolean => {
      const w = m.get(id);
      if (w && states.includes(w.state)) {
        off();
        clearTimeout(t);
        resolve(w);
        return true;
      }
      return false;
    };
    const off = m.onUpdate(() => void check());
    const t = setTimeout(() => {
      off();
      reject(new Error(`worker ${id} stuck in ${m.get(id)?.state}`));
    }, ms);
    check();
  });
}

const runs = (): { argv: string[]; cwd: string; briefExists: boolean }[] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

let repo: GitClient;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "greenlight-workers-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  gitEnv = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  wtRoot = join(root, "worktrees");
  log = join(root, "runs.jsonl");
  repo = await initRepo();
  store = openStore(join(root, "db", "greenlight.db"));
  project = store.projects.create({ name: "My Game", path: repo.repoPath, engine: "unity" });
});

afterEach(() => {
  managers.length = 0;
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("launch", () => {
  it("creates the worktree, prepares it, writes the brief, ignores .task/ and starts claude with no MCP", async () => {
    const pack = fakePack();
    const m = manager({ enginePackFor: () => pack });
    const w = await m.launch(project.id, 2, task("tower-shop", "Build the **shop**."));
    const wt = join(wtRoot, "My Game", "tower-shop");

    expect(w).toMatchObject({ slug: "tower-shop", branch: "task/tower-shop", worktree: wt, waveN: 2, bump: "minor" });
    expect(await repo.branchExists("task/tower-shop")).toBe(true);
    expect((await gitFor(wt).currentBranch())).toBe("task/tower-shop");

    // prepare ran on the fresh worktree, before the brief was written
    expect(pack.calls).toEqual([{ mainPath: repo.repoPath, worktreePath: wt, worktreeExisted: true, briefExisted: false }]);

    const brief = readFileSync(join(wt, ".task", "BRIEF.md"), "utf8");
    expect(brief).toContain("# Task: tower-shop");
    expect(brief).toContain("- Branch: `task/tower-shop` (based on `dev`)");
    expect(brief).toContain(`- Worktree: \`${wt}\``);
    expect(brief).toContain("- Created: 2026-11-20 15:44");
    expect(brief.indexOf("## Brief")).toBeLessThan(brief.indexOf("Build the **shop**."));

    // .task/ is ignored (the project doesn't ignore it, so via info/exclude); Library is untracked, not tracked
    expect((await gitFor(wt).exec(["check-ignore", "-q", ".task/BRIEF.md"])).code).toBe(0);
    expect(readFileSync(join(repo.repoPath, ".git", "info", "exclude"), "utf8")).toContain(".task/");

    const done = await waitFor(m, w.id, ["done", "failed", "blocked"]);
    expect(done.state).toBe("done");
    const [run] = runs();
    expect(samePath(run!.cwd, wt)).toBe(true);
    expect(run!.briefExists).toBe(true);
    expect(run!.argv).toEqual(
      expect.arrayContaining(["-p", "--output-format", "stream-json", "--model", "opus", "--permission-mode", "auto", "--strict-mcp-config"]),
    );
    const i = run!.argv.indexOf("--mcp-config");
    expect(JSON.parse(run!.argv[i + 1]!)).toEqual({ mcpServers: {} });
    expect(run!.argv.slice(i + 2)).toEqual([]);
  });

  it("sends the worker prompt on stdin", async () => {
    const record = join(root, "record.json");
    const m = manager({ claude: claude({ FAKE_WORKER_REPORT: DONE_REPORT, FAKE_CLAUDE_RECORD: record }) });
    const w = await m.launch(project.id, 1, task("prompt-check"));
    await waitFor(m, w.id, ["done", "failed"]);
    expect(JSON.parse(readFileSync(record, "utf8")).stdin).toBe(workerPrompt("prompt-check"));
  });

  it("does not add an exclude entry when the project already ignores .task/", async () => {
    writeFileSync(join(repo.repoPath, ".gitignore"), ".task/\n");
    await repo.run(["add", ".gitignore"]);
    await repo.run(["commit", "-q", "-m", "ignore"]);
    const m = manager();
    const w = await m.launch(project.id, 1, task("ignored"));
    const exclude = join(repo.repoPath, ".git", "info", "exclude");
    expect(existsSync(exclude) ? readFileSync(exclude, "utf8") : "").not.toContain(".task/");
    await waitFor(m, w.id, ["done"]);
  });

  it("refuses bad slugs, an existing branch and an existing worktree folder", async () => {
    const m = manager();
    for (const slug of ["Bad", "a", "-x", "x_y", "a".repeat(32), "../up"]) {
      await expect(m.launch(project.id, 1, task(slug))).rejects.toBeInstanceOf(WorkerRefusedError);
    }
    await repo.createBranch("task/taken", "dev");
    await expect(m.launch(project.id, 1, task("taken"))).rejects.toThrow(/already exists/);
    mkdirSync(join(wtRoot, "My Game", "squatter"), { recursive: true });
    await expect(m.launch(project.id, 1, task("squatter"))).rejects.toThrow(/already exists/);
    expect(m.list(project.id)).toEqual([]);
    expect(runs()).toEqual([]);
  });
});

describe("state tracking", () => {
  it("goes queued → running → done, keeping the last text, cost and report", async () => {
    const registry = new AgentRegistry({ maxConcurrent: 1 });
    const m = manager({ registry, claude: claude({ FAKE_WORKER_REPORT: DONE_REPORT, FAKE_CLAUDE_DELAY_MS: "150" }) }); // per line: keeps "first" running while "second" launches, even when the full suite loads the machine
    const states = new Map<string, WorkerState[]>();
    m.onUpdate((w) => {
      const s = states.get(w.slug) ?? [];
      if (s[s.length - 1] !== w.state) s.push(w.state);
      states.set(w.slug, s);
    });
    const a = await m.launch(project.id, 1, task("first"));
    const b = await m.launch(project.id, 1, task("second"));
    expect(m.get(a.id)!.state).toBe("running");
    expect(b.state).toBe("queued"); // the registry holds it behind the cap
    const done = await waitFor(m, b.id, ["done", "failed", "blocked"], 25_000);
    expect(states.get("second")).toEqual(["queued", "running", "done"]);
    expect(done).toMatchObject({ state: "done", lastText: "OK", costUsd: 0.0023, report: DONE_REPORT });
    expect(done.blockedQuestion).toBeUndefined();
    expect(done.finishedAt).not.toBeNull();
    expect(done.startedAt).not.toBeNull();
    expect((done as { sessionId?: string }).sessionId).toBeUndefined(); // internal, not sent to the UI
  });

  it("is blocked with the report's Blocked section as the question", async () => {
    const m = manager({ claude: claude({ FAKE_WORKER_REPORT: BLOCKED_REPORT }) });
    const w = await m.launch(project.id, 1, task("blocky"));
    const b = await waitFor(m, w.id, ["done", "failed", "blocked"]);
    expect(b).toMatchObject({ state: "blocked", blockedQuestion: "Should the tower cost 50 or 100 gold?", report: BLOCKED_REPORT });
  });

  it("is blocked when claude reports permission denials", async () => {
    const m = manager({ claude: claude({ FAKE_WORKER_REPORT: DONE_REPORT, FAKE_CLAUDE_FIXTURE: fixture("denied.jsonl") }) });
    const w = await m.launch(project.id, 1, task("denied"));
    const b = await waitFor(m, w.id, ["done", "failed", "blocked"]);
    expect(b.state).toBe("blocked");
    expect(b.blockedQuestion).toContain("Bash: git push origin dev");
  });

  it("fails with the last text when there's no report", async () => {
    const m = manager({ claude: claude() });
    const w = await m.launch(project.id, 1, task("no-report"));
    const f = await waitFor(m, w.id, ["done", "failed", "blocked"]);
    expect(f).toMatchObject({ state: "failed", lastText: "OK" });
    expect(f.report).toBeUndefined();
  });

  it("fails (and says why) when claude can't start", async () => {
    const m = manager({ claude: { path: join(root, "no-such-claude.exe") } });
    const w = await m.launch(project.id, 1, task("no-claude"));
    const f = await waitFor(m, w.id, ["done", "failed", "blocked"]);
    expect(f.state).toBe("failed");
    expect(f.lastText).toMatch(/ENOENT|no-such-claude/);
  });
});

describe("answer", () => {
  it("resumes the blocked session with the answer and tracks the new run", async () => {
    const m = manager({
      claude: claude({
        FAKE_WORKER_REPORT: BLOCKED_REPORT,
        FAKE_WORKER_RESUME_REPORT: DONE_REPORT,
        FAKE_WORKER_RESUME_FIXTURE: fixture("resumed.jsonl"),
      }),
    });
    const w = await m.launch(project.id, 1, task("asker"));
    await waitFor(m, w.id, ["blocked"]);
    await expect(m.answer(w.id, "   ")).rejects.toThrow(/empty/);

    const running = await m.answer(w.id, "100 gold.");
    expect(running.state).toBe("running");
    expect(running.blockedQuestion).toBeUndefined();
    const done = await waitFor(m, w.id, ["done", "failed", "blocked"]);
    expect(done).toMatchObject({ state: "done", report: DONE_REPORT, lastText: "Continuing after your answer." });
    expect(done.costUsd).toBeCloseTo(0.0023 + 0.01);

    const resume = runs()[1]!;
    expect(resume.argv[resume.argv.indexOf("--resume") + 1]).toBe("00000000-0000-4000-8000-000000000001");
    expect(resume.argv).toEqual(expect.arrayContaining(["--strict-mcp-config", "--model", "opus"]));
  });

  it("puts the user's answer in the resume prompt", async () => {
    const record = join(root, "record.json");
    const m = manager({ claude: claude({ FAKE_WORKER_REPORT: BLOCKED_REPORT, FAKE_CLAUDE_RECORD: record }) });
    const w = await m.launch(project.id, 1, task("prompted"));
    await waitFor(m, w.id, ["blocked"]);
    await m.answer(w.id, "Use 100 gold.");
    await waitFor(m, w.id, ["blocked", "done", "failed"]);
    const { stdin, argv } = JSON.parse(readFileSync(record, "utf8"));
    expect(argv).toContain("--resume");
    expect(stdin).toContain("Use 100 gold.");
    expect(stdin).toContain("REPORT.md");
  });

  it("refuses workers that aren't blocked", async () => {
    const m = manager();
    const w = await m.launch(project.id, 1, task("happy"));
    await waitFor(m, w.id, ["done"]);
    await expect(m.answer(w.id, "hi")).rejects.toBeInstanceOf(WorkerRefusedError);
  });
});

describe("remove", () => {
  async function doneWorker(m: WorkerManager, slug: string, commit = true): Promise<WorkerView> {
    const w = await m.launch(project.id, 1, task(slug));
    await waitFor(m, w.id, ["done"]);
    if (commit) {
      const wg = gitFor(w.worktree);
      writeFileSync(join(w.worktree, `${slug}.txt`), "work\n");
      await wg.run(["add", `${slug}.txt`]);
      await wg.run(["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "work"]);
    }
    return w;
  }

  it("refuses an unmerged branch", async () => {
    const m = manager();
    const w = await doneWorker(m, "unmerged");
    await expect(m.remove(w.id)).rejects.toThrow(/not merged into dev/);
    expect(existsSync(w.worktree)).toBe(true);
    expect(m.get(w.id)!.state).toBe("done");
  });

  it("refuses a worktree with changes to tracked files", async () => {
    const m = manager();
    const w = await doneWorker(m, "dirty");
    await repo.mergeNoFf("task/dirty", "Merge task/dirty");
    writeFileSync(join(w.worktree, "README.md"), "changed\n");
    await expect(m.remove(w.id)).rejects.toThrow(/uncommitted changes/);
    expect(existsSync(w.worktree)).toBe(true);
  });

  it("removes a merged worker's worktree (ignored files and all) and branch", async () => {
    const pack = fakePack();
    const m = manager({ enginePackFor: () => pack });
    const w = await doneWorker(m, "merged-one");
    await repo.mergeNoFf("task/merged-one", "Merge task/merged-one");
    expect(m.markMerged(w.id).state).toBe("merged");
    await m.remove(w.id);
    expect(existsSync(w.worktree)).toBe(false);
    expect(await repo.branchExists("task/merged-one")).toBe(false);
    expect((await repo.worktreeList()).length).toBe(1);
    expect(m.get(w.id)!.state).toBe("removed");
    // the slug can be reused after removal
    const again = await m.launch(project.id, 2, task("merged-one"));
    await waitFor(m, again.id, ["done"]);
    expect(m.list(project.id).map((x) => x.slug)).toEqual(["merged-one"]);
  });

  it("never stops a running agent", async () => {
    const registry = new AgentRegistry();
    const m = manager({ registry, claude: claude({ FAKE_CLAUDE_HANG: "1" }) });
    const w = await m.launch(project.id, 1, task("busy"));
    await waitFor(m, w.id, ["running"]);
    await expect(m.remove(w.id)).rejects.toThrow(/still running/);
    expect(() => m.markMerged(w.id)).toThrow(/still running/);
    expect(registry.get(`worker-${w.id}`)!.status).toBe("running");
    expect(existsSync(w.worktree)).toBe(true);
    // Clean up the hanging fake through the registry (the manager itself never stops agents).
    registry.cancel(`worker-${w.id}`);
    await waitFor(m, w.id, ["failed"]);
  });
});

describe("persistence", () => {
  it("comes back from the store in a re-created manager, and running workers become failed", async () => {
    const m1 = manager({ claude: claude({ FAKE_WORKER_REPORT: BLOCKED_REPORT }) });
    const w = await m1.launch(project.id, 3, task("keeper"));
    const blocked = await waitFor(m1, w.id, ["blocked"]);
    // Simulate a worker that was running when the app closed.
    store.db.prepare("UPDATE workers SET state = 'running' WHERE id = ?").run(w.id);
    const ghost = store.workers.create({ slug: "ghost", project: project.id, wave: 3, state: "running" });

    const dbPath = join(root, "db", "greenlight.db");
    store.close();
    store = openStore(dbPath);
    const m2 = manager();
    const list = m2.list(project.id);
    expect(list.map((x) => [x.slug, x.state])).toEqual([
      ["keeper", "failed"],
      ["ghost", "failed"],
    ]);
    expect(m2.get(ghost.id)!.lastText).toBe(APP_CLOSED);
    expect(m2.get(w.id)).toMatchObject({ report: BLOCKED_REPORT, costUsd: 0.0023, waveN: 3, bump: "minor", why: "new feature" });
    expect(blocked.blockedQuestion).toBe(m2.get(w.id)!.blockedQuestion);
  });

  it("keeps a blocked worker answerable across a restart", async () => {
    const m1 = manager({ claude: claude({ FAKE_WORKER_REPORT: BLOCKED_REPORT }) });
    const w = await m1.launch(project.id, 1, task("later"));
    await waitFor(m1, w.id, ["blocked"]);
    const m2 = manager({ claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT }) });
    await m2.answer(w.id, "ok");
    const done = await waitFor(m2, w.id, ["done", "failed", "blocked"]);
    expect(done.state).toBe("done");
    const resume = runs()[1]!;
    expect(resume.argv).toContain("--resume");
  });
});

describe("usage tags (usage-data)", () => {
  it("tags a worker run with its project, wave, worker id and slug", async () => {
    const { setUsageTagSink } = await import("../usage/tags");
    const tags: import("@shared/wave8").UsageRunTag[] = [];
    const restore = setUsageTagSink((t) => tags.push(t));
    try {
      const m = manager();
      const w = await m.launch(project.id, 1, task("tagged"));
      await waitFor(m, w.id, ["done", "failed", "blocked"]);
      expect(tags).toHaveLength(1);
      expect(tags[0]).toMatchObject({ kind: "worker", projectId: project.id, waveId: 1, workerId: w.id, label: "tagged" });
      expect(tags[0]!.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    } finally {
      restore();
    }
  }, 20_000);
});
