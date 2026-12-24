import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project } from "@shared/ipc";
import type { PlannedTask, WorkerState, WorkerView } from "@shared/wave";
import { AgentRegistry } from "../agents/registry";
import type { ClaudeCommand } from "../agents/exec";
import type { EnginePack, WorkerManager } from "../contracts";
import { git, type GitClient } from "../git";
import { openStore, type Store } from "../store";
import { APP_CLOSED, createWorkerManager, WorkerRefusedError, workerPrompt, type WorkerManagerDeps, type WorkerManagerExt } from "./manager";

// mem-gate: workers wait for free memory (launch, resume, answer). Same setup as launchGate.test.ts.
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
  await g.run(["add", "README.md"]);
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

function manager(over: Partial<WorkerManagerDeps> = {}): WorkerManagerExt {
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

import { MemoryGate } from "./memoryGate";

const GB = 1024 ** 3;

/** A registry with a memory gate whose free memory the test sets, re-checking every 50 ms. */
function gated(freeGb: number, o: { busy?: () => number } = {}) {
  let free = freeGb * GB;
  const gate = new MemoryGate({ minFreeGb: 3, freeMemory: () => free, othersRunning: o.busy ?? (() => 1) });
  const registry = new AgentRegistry({ startGate: gate, recheckMs: 50 });
  return { gate, registry, setFree: (gb: number) => (free = gb * GB) };
}

const WAITING = "Waiting for free memory (2.1 GB free, needs 3 GB)";

describe("memory gate (mem-gate)", () => {
  it("holds a new worker as queued with the note, then starts it when memory recovers", async () => {
    const g = gated(2.1);
    const m = manager({ registry: g.registry });
    const w = await m.launch(project.id, 1, task("held"));
    expect(w).toMatchObject({ state: "queued", lastText: WAITING });
    await new Promise((r) => setTimeout(r, 300));
    expect(runs()).toHaveLength(0);
    expect(m.get(w.id)!.state).toBe("queued");
    expect(m.isActive(w.id)).toBe(true);
    expect(m.resumeRefusal(w.id)).toMatch(/still running/); // a held worker isn't an orphan

    g.setFree(4);
    expect((await waitFor(m, w.id, ["done", "failed", "blocked"])).state).toBe("done");
    expect(runs()).toHaveLength(1);
  }, 20_000);

  it("0 means off", async () => {
    const g = gated(0.5);
    g.gate.setMinFreeGb(0);
    const m = manager({ registry: g.registry });
    const w = await m.launch(project.id, 1, task("free"));
    expect(w.lastText).toBeUndefined();
    expect((await waitFor(m, w.id, ["done", "failed", "blocked"])).state).toBe("done");
  }, 20_000);

  it("a held worker can be stopped while it waits", async () => {
    const g = gated(2.1);
    const m = manager({ registry: g.registry });
    const w = await m.launch(project.id, 1, task("stopme"));
    await m.stop(w.id);
    expect(m.get(w.id)!.state).toBe("failed");
    expect(runs()).toHaveLength(0);
  }, 20_000);

  it("answers wait for free memory too", async () => {
    const g = gated(8);
    const m = manager({
      registry: g.registry,
      claude: claude({ FAKE_WORKER_REPORT: BLOCKED_REPORT, FAKE_WORKER_RESUME_REPORT: DONE_REPORT, FAKE_WORKER_RESUME_FIXTURE: fixture("resumed.jsonl") }),
    });
    const w = await m.launch(project.id, 1, task("asker"));
    await waitFor(m, w.id, ["blocked"]);
    g.setFree(2.1);
    const held = await m.answer(w.id, "100 gold.");
    expect(held).toMatchObject({ state: "queued", lastText: WAITING });
    await new Promise((r) => setTimeout(r, 300));
    expect(runs()).toHaveLength(1);

    g.setFree(4);
    expect((await waitFor(m, w.id, ["done", "failed", "blocked"])).state).toBe("done");
    const resumed = runs()[1]!;
    expect(resumed.argv).toContain("--resume");
  }, 20_000);

  it("resumes wait for free memory too", async () => {
    const g = gated(8);
    const m = manager({
      registry: g.registry,
      claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT, FAKE_WORKER_RESUME_FIXTURE: fixture("resumed.jsonl") }),
    });
    const w = await m.launch(project.id, 1, task("again"));
    expect((await waitFor(m, w.id, ["failed"])).state).toBe("failed"); // no report
    g.setFree(2.1);
    const held = await m.resume(w.id);
    expect(held).toMatchObject({ state: "queued", lastText: WAITING });
    await new Promise((r) => setTimeout(r, 300));
    expect(runs()).toHaveLength(1);

    g.setFree(4);
    expect((await waitFor(m, w.id, ["done", "failed", "blocked"])).state).toBe("done");
    expect(runs()[1]!.argv).toContain("--resume");
  }, 20_000);

  it("starts one anyway, with a note, when nothing is running and memory stays low", async () => {
    const free = 1;
    const gate = new MemoryGate({ minFreeGb: 3, freeMemory: () => free * GB, starveMs: 200 });
    const registry = new AgentRegistry({ startGate: gate, recheckMs: 50 });
    const m = manager({ registry, claude: claude({ FAKE_CLAUDE_HANG: "1" }) });
    const w = await m.launch(project.id, 1, task("lowmem"));
    expect(w.state).toBe("queued");
    const notes: (string | undefined)[] = [];
    const off = m.onUpdate((v) => v.id === w.id && notes.push(v.lastText));
    await waitFor(m, w.id, ["running"]);
    off();
    expect(notes).toContain("Started with low memory");
    expect(runs()).toHaveLength(1);
    registry.cancel(`worker-${w.id}`);
    await waitFor(m, w.id, ["failed"]);
  }, 20_000);

  it("never stops a running worker when memory drops", async () => {
    const g = gated(8);
    const m = manager({ registry: g.registry, claude: claude({ FAKE_CLAUDE_HANG: "1" }) });
    const w = await m.launch(project.id, 1, task("busy"));
    await waitFor(m, w.id, ["running"]);
    g.setFree(0.2);
    g.gate.setMinFreeGb(32);
    g.registry.recheck();
    await new Promise((r) => setTimeout(r, 300));
    expect(m.get(w.id)!.state).toBe("running");
    expect(g.registry.get(`worker-${w.id}`)!.status).toBe("running");
    g.registry.cancel(`worker-${w.id}`);
    await waitFor(m, w.id, ["failed"]);
  }, 20_000);
});
