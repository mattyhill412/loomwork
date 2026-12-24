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
import { APP_CLOSED, createWorkerManager, WorkerRefusedError, workerPrompt, type WorkerManagerDeps } from "./manager";

// usage-plus: the launch gate. Same setup as manager.test.ts (kept separate so worker-lifecycle merges stay clean).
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

import type { LaunchGate } from "../usage/gate";
import { setLaunchGate } from "../usage/gate";

/** A gate the test opens and closes by hand. */
function fakeGate(reason: string | null = null) {
  const listeners = new Set<() => void>();
  let r = reason;
  const gate: LaunchGate = {
    blocked: () => r,
    onChange: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return {
    gate,
    set(next: string | null) {
      r = next;
      for (const l of [...listeners]) l();
    },
  };
}

const WAIT = "Waiting: your usage is near your 5-hour line. Resets in 1 h 12 min.";

describe("usage launch gate (usage-plus)", () => {
  it("is open by default: with no usage gate plugged in, workers start as before", async () => {
    const m = manager();
    const w = await m.launch(project.id, 1, task("free"));
    expect((await waitFor(m, w.id, ["done", "failed", "blocked"])).state).toBe("done");
    expect(runs()).toHaveLength(1);
  }, 20_000);

  it("holds a new worker as queued with the reason, then starts it when the gate opens", async () => {
    const g = fakeGate(WAIT);
    const m = manager({ launchGate: g.gate });
    const w = await m.launch(project.id, 1, task("held"));
    expect(w.state).toBe("queued");
    expect(w.lastText).toBe(WAIT);
    expect(existsSync(join(w.worktree, ".task", "BRIEF.md"))).toBe(true); // the worktree is ready
    await new Promise((r) => setTimeout(r, 300));
    expect(runs()).toHaveLength(0); // no claude started
    expect(m.get(w.id)!.state).toBe("queued");

    g.set(null);
    const done = await waitFor(m, w.id, ["done", "failed", "blocked"]);
    expect(done.state).toBe("done");
    expect(runs()).toHaveLength(1);
  }, 20_000);

  it("refreshes the reason while still closed, and skips a held worker that was removed meanwhile", async () => {
    const g = fakeGate(WAIT);
    const m = manager({ launchGate: g.gate });
    const w = await m.launch(project.id, 1, task("gone"));
    g.set("Waiting: your usage is near your 5-hour line. Resets in 5 min.");
    expect(m.get(w.id)!.lastText).toMatch(/5 min/);
    store.db.prepare("UPDATE workers SET state = 'removed' WHERE id = ?").run(w.id);
    g.set(null);
    await new Promise((r) => setTimeout(r, 300));
    expect(runs()).toHaveLength(0);
    expect(m.get(w.id)!.state).toBe("removed");
  });

  it("never stops a running worker when the gate closes", async () => {
    const g = fakeGate(null);
    const registry = new AgentRegistry();
    const m = manager({ registry, launchGate: g.gate, claude: claude({ FAKE_CLAUDE_HANG: "1" }) });
    const w = await m.launch(project.id, 1, task("busy"));
    await waitFor(m, w.id, ["running"]);
    g.set(WAIT);
    await new Promise((r) => setTimeout(r, 200));
    expect(m.get(w.id)!.state).toBe("running");
    expect(registry.get(`worker-${w.id}`)!.status).toBe("running");
    registry.cancel(`worker-${w.id}`);
    await waitFor(m, w.id, ["failed"]);
  }, 20_000);

  it("uses the app-wide gate the usage service plugs in", async () => {
    const g = fakeGate(WAIT);
    const unplug = setLaunchGate(g.gate);
    try {
      const m = manager();
      const w = await m.launch(project.id, 1, task("appwide"));
      expect(w).toMatchObject({ state: "queued", lastText: WAIT });
      unplug(); // unplugging opens the gate
      expect((await waitFor(m, w.id, ["done", "failed", "blocked"])).state).toBe("done");
    } finally {
      unplug();
    }
  }, 20_000);
});
