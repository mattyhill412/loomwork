import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project } from "@shared/ipc";
import type { PlannedTask, WorkerState, WorkerView } from "@shared/wave";
import { WorkerLifecycleChannels } from "@shared/wave9";
import { AgentRegistry } from "../agents/registry";
import type { ClaudeCommand } from "../agents/exec";
import { git, type GitClient } from "../git";
import { openStore, type Store } from "../store";
import { createWorkerDiscard } from "./discard";
import { registerWorkerDiscardIpc } from "./ipc";
import { createWorkerManager, type WorkerManagerExt } from "./manager";

// Temp git repos and the fake worker only. Never the real claude, a real project or the network.
const fixture = (name: string): string => join(__dirname, "fixtures", name);
const DONE_REPORT = "# Report\n\n## Summary\nDid it.\n\n## Blocked / follow-ups\nNone.\n";

let root: string;
let gitEnv: Record<string, string>;
let store: Store;
let project: Project;
let repo: GitClient;
let wtRoot: string;
let registry: AgentRegistry;
const gitFor = (p: string): GitClient => git(p, { env: gitEnv });

function claude(env: Record<string, string> = {}): ClaudeCommand {
  return {
    path: process.execPath,
    prefixArgs: [fixture("fake-worker.mjs")],
    env: { FAKE_CLAUDE_FIXTURE: fixture("worker.jsonl"), FAKE_WORKER_LOG: join(root, "runs.jsonl"), ...gitEnv, ...env },
  };
}

function manager(env: Record<string, string> = { FAKE_WORKER_REPORT: DONE_REPORT }): WorkerManagerExt {
  return createWorkerManager({
    store,
    registry,
    git: gitFor,
    enginePackFor: () => null,
    worktreeRoot: wtRoot,
    claude: claude(env),
    logsDir: join(root, "logs"),
  });
}

const task = (slug: string): PlannedTask => ({ slug, goal: "g", owns: [], uses: [], editorSteps: false, bump: "minor", why: "w", brief: "Do it." });

function waitFor(m: WorkerManagerExt, id: number, states: WorkerState[], ms = 15000): Promise<WorkerView> {
  return new Promise((resolve, reject) => {
    const check = (): void => {
      const w = m.get(id);
      if (w && states.includes(w.state)) {
        off();
        clearTimeout(t);
        resolve(w);
      }
    };
    const off = m.onUpdate(check);
    const t = setTimeout(() => {
      off();
      reject(new Error(`worker ${id} stuck in ${m.get(id)?.state}`));
    }, ms);
    check();
  });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "greenlight-discard-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  gitEnv = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  wtRoot = join(root, "worktrees");
  const path = join(root, "My Game");
  mkdirSync(path);
  repo = gitFor(path);
  await repo.run(["init", "-q", "-b", "dev"]);
  await repo.run(["config", "user.name", "Test"]);
  await repo.run(["config", "user.email", "test@example.invalid"]);
  await repo.run(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(path, "README.md"), "game\n");
  await repo.run(["add", "README.md"]);
  await repo.run(["commit", "-q", "-m", "init"]);
  store = openStore(join(root, "db", "greenlight.db"));
  project = store.projects.create({ name: "My Game", path, engine: "unity" });
  registry = new AgentRegistry();
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const notMerging = (): { running: boolean } => ({ running: false });

describe("workersDiscard", () => {
  it("removes the worktree (with uncommitted work) and the branch, marks it discarded, and leaves the main checkout alone", async () => {
    const m = manager();
    const discard = createWorkerDiscard({ store, workers: m, mergeStatus: notMerging });
    const w = await m.launch(project.id, null, task("edit-frog"));
    await waitFor(m, w.id, ["done"]);
    writeFileSync(join(w.worktree, "README.md"), "half-finished\n"); // dirty: force removal copes
    const headBefore = await repo.revParse("dev");

    const out = await discard(w.id);

    expect(out.state).toBe("discarded");
    expect(m.get(w.id)!.state).toBe("discarded");
    expect(existsSync(w.worktree)).toBe(false);
    expect(await repo.branchExists("task/edit-frog")).toBe(false);
    expect((await repo.worktreeList()).length).toBe(1);
    // The main checkout: same branch, same commit, same file, nothing changed.
    expect(await repo.currentBranch()).toBe("dev");
    expect(await repo.revParse("dev")).toBe(headBefore);
    expect(readFileSync(join(project.path, "README.md"), "utf8")).toBe("game\n");
    expect((await repo.status()).changes).toEqual([]);
    // Again is a no-op.
    expect((await discard(w.id)).state).toBe("discarded");
  });

  it("stops a running agent first", async () => {
    const m = manager({ FAKE_CLAUDE_HANG: "1" });
    const discard = createWorkerDiscard({ store, workers: m, mergeStatus: notMerging });
    const w = await m.launch(project.id, 1, task("hanging"));
    await waitFor(m, w.id, ["running"]);
    expect(m.isActive(w.id)).toBe(true);

    const out = await discard(w.id);

    expect(out.state).toBe("discarded");
    expect(m.isActive(w.id)).toBe(false);
    expect(registry.get(`worker-${w.id}`)!.status).not.toBe("running");
    expect(existsSync(w.worktree)).toBe(false);
    expect(await repo.branchExists("task/hanging")).toBe(false);
  });

  it("refuses while the worker is being merged or tested, and once it's merged", async () => {
    const m = manager();
    const w = await m.launch(project.id, null, task("mid-merge"));
    await waitFor(m, w.id, ["done"]);
    const merging = createWorkerDiscard({ store, workers: m, mergeStatus: () => ({ running: true, workerId: w.id }) });
    await expect(merging(w.id)).rejects.toThrow(/being merged right now/);
    expect(existsSync(w.worktree)).toBe(true);
    expect(await repo.branchExists("task/mid-merge")).toBe(true);

    // Another worker's merge doesn't block this one.
    const other = createWorkerDiscard({ store, workers: m, mergeStatus: () => ({ running: true, workerId: w.id + 100 }) });

    m.setManualState(w.id, { state: "testing" });
    await expect(other(w.id)).rejects.toThrow(/being tested right now/);
    m.setManualState(w.id, { state: "merged" });
    await expect(other(w.id)).rejects.toThrow(/already merged/);
    m.setManualState(w.id, { state: "done" });
    expect((await other(w.id)).state).toBe("discarded");
  });

  it("refuses a worker whose copy is the main checkout or whose branch isn't a task branch", async () => {
    const m = manager();
    const discard = createWorkerDiscard({ store, workers: m, mergeStatus: notMerging });
    const bad = store.workers.create({ slug: "rogue", project: project.id, wave: null, state: "failed", branch: "task/rogue", worktree: project.path });
    await expect(discard(bad.id)).rejects.toThrow(/project folder itself/);
    const dev = store.workers.create({ slug: "devy", project: project.id, wave: null, state: "failed", branch: "dev", worktree: join(wtRoot, "x") });
    await expect(discard(dev.id)).rejects.toThrow(/isn't a task branch/);
    expect(existsSync(join(project.path, "README.md"))).toBe(true);
    expect(await repo.branchExists("dev")).toBe(true);
  });

  it("is served on workers:discard and checks the id", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const calls: number[] = [];
    registerWorkerDiscardIpc({ handle: (c, l) => void handlers.set(c, l) }, async (id) => {
      calls.push(id);
      return { id } as WorkerView;
    });
    const h = handlers.get(WorkerLifecycleChannels.discard)!;
    await h(null, 7);
    expect(calls).toEqual([7]);
    expect(() => h(null, "7")).toThrow(/worker id/);
  });
});
