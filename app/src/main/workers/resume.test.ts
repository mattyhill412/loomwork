// resume-workers: resuming workers cut off by a crash or a closed app. Temp git repos and the fake worker only.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { samePath } from "../workercheck/processes";
import type { Project } from "@shared/ipc";
import type { PlannedTask, WorkerState, WorkerView } from "@shared/wave";
import { RESUME_PROMPT, RESUMED_FRESH } from "@shared/wave9";
import { AgentRegistry } from "../agents/registry";
import type { ClaudeCommand } from "../agents/exec";
import { git, type GitClient } from "../git";
import { openStore, type Store } from "../store";
import { APP_CLOSED, createWorkerManager, INTERRUPTED_KEY, WorkerRefusedError, type WorkerManagerDeps, type WorkerManagerExt } from "./manager";

const fixture = (name: string): string => join(__dirname, "fixtures", name);
const DONE_REPORT = "# Report\n\n## Summary\nDid it.\n\n## Blocked / follow-ups\nNone.\n";
const SESSION = "00000000-0000-4000-8000-000000000001";

let root: string;
let gitEnv: Record<string, string>;
let store: Store;
let project: Project;
let wtRoot: string;
let log: string;
let repo: GitClient;

const gitFor = (p: string): GitClient => git(p, { env: gitEnv });

function claude(env: Record<string, string> = {}): ClaudeCommand {
  return {
    path: process.execPath,
    prefixArgs: [fixture("fake-worker.mjs")],
    env: { FAKE_CLAUDE_FIXTURE: fixture("worker.jsonl"), FAKE_WORKER_LOG: log, ...gitEnv, ...env },
  };
}

function manager(over: Partial<WorkerManagerDeps> = {}): WorkerManagerExt {
  return createWorkerManager({
    store,
    registry: new AgentRegistry(),
    git: gitFor,
    enginePackFor: () => null,
    worktreeRoot: wtRoot,
    claude: claude({ FAKE_WORKER_REPORT: DONE_REPORT }),
    logsDir: join(root, "logs"),
    now: () => new Date("2026-11-21T10:00:00"),
    launchGate: { blocked: () => null, onChange: () => () => {} },
    ...over,
  });
}

const task = (slug: string): PlannedTask => ({ slug, goal: "g", owns: [], uses: [], editorSteps: false, bump: "patch", why: "fix", brief: "Build the tower." });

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

const runs = (): { argv: string[]; cwd: string }[] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

/** A worker that finished once, then is put back to "running" as if the PC crashed mid-run, with work in its folder. */
async function crashed(slug: string, o: { session?: boolean } = {}): Promise<{ id: number; worktree: string }> {
  const m = manager({ claude: claude({}) }); // no report: it fails, which is fine; we only need the worktree and session
  const w = await m.launch(project.id, 3, task(slug));
  await waitFor(m, w.id, ["failed", "done"]);
  writeFileSync(join(w.worktree, "wip.txt"), "half done\n");
  // done-check: its work so far is committed, so a resumed run that writes its report finishes done.
  const wg = gitFor(w.worktree);
  await wg.run(["add", "wip.txt"]);
  await wg.run(["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "wip"]);
  store.db
    .prepare("UPDATE workers SET state = 'running', finished_at = NULL, last_text = 'working', session_id = ? WHERE id = ?")
    .run(o.session === false ? null : SESSION, w.id);
  return { id: w.id, worktree: w.worktree };
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "greenlight-resume-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  gitEnv = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  wtRoot = join(root, "worktrees");
  log = join(root, "runs.jsonl");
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
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("startup marker", () => {
  it("marks workers left running as failed and remembers them for the banner, without resuming them", async () => {
    const a = await crashed("seeds-a");
    const b = await crashed("seeds-b");
    const before = runs().length;
    const m = manager();
    expect(m.get(a.id)).toMatchObject({ state: "failed", lastText: APP_CLOSED });
    expect(m.interrupted(project.id).map((w) => w.id)).toEqual([a.id, b.id]);
    expect(store.settings.get(INTERRUPTED_KEY)).toEqual([a.id, b.id]);
    expect(m.resumable(project.id)).toEqual([a.id, b.id]);
    // No auto-resume: nothing starts on its own.
    await new Promise((r) => setTimeout(r, 300));
    expect(runs().length).toBe(before);
    expect(m.isActive(a.id) || m.isActive(b.id)).toBe(false);
  });

  it("keeps the banner across another restart until dismissed", async () => {
    const a = await crashed("seeds-a");
    manager();
    const m2 = manager();
    expect(m2.interrupted(project.id).map((w) => w.id)).toEqual([a.id]);
    m2.dismissInterrupted(project.id);
    expect(m2.interrupted(project.id)).toEqual([]);
    expect(manager().interrupted(project.id)).toEqual([]);
    // Dismissing hides the banner only: the card can still resume it.
    expect(m2.resumable(project.id)).toEqual([a.id]);
  });
});

describe("resume", () => {
  it("resumes a failed worker with --resume <session>, runs and finishes done", async () => {
    const a = await crashed("seeds-a");
    const m = manager({ claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT, FAKE_WORKER_RESUME_FIXTURE: fixture("resumed.jsonl") }) });
    const before = runs().length;
    const w = await m.resume(a.id, "The shop button is already done.");
    expect(w.state).toBe("running");
    expect(w.finishedAt).toBeNull();
    expect(w.lastText).toBe("Resumed after a crash.");
    const done = await waitFor(m, a.id, ["done", "failed", "blocked"]);
    expect(done.state).toBe("done");
    const run = runs()[before]!;
    expect(run.argv[run.argv.indexOf("--resume") + 1]).toBe(SESSION);
    expect(samePath(run.cwd, a.worktree)).toBe(true);
    expect(readFileSync(join(a.worktree, "wip.txt"), "utf8")).toBe("half done\n");
    expect(m.resumes(a.id)).toEqual([{ at: new Date("2026-11-21T10:00:00").toISOString(), afterCrash: true, note: "The shop button is already done." }]);
    expect(m.interrupted(project.id)).toEqual([]);
  });

  it("puts the resume prompt and the user's note on stdin", async () => {
    const a = await crashed("seeds-a");
    const record = join(root, "record.json");
    const m = manager({ claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT, FAKE_CLAUDE_RECORD: record }) });
    await m.resume(a.id, "Skip the sound.");
    await waitFor(m, a.id, ["done", "failed"]);
    const { stdin } = JSON.parse(readFileSync(record, "utf8"));
    expect(stdin).toContain(RESUME_PROMPT);
    expect(stdin).toContain("Skip the sound.");
  });

  it("starts a fresh agent in the same, untouched worktree when the session is gone", async () => {
    const a = await crashed("seeds-a");
    const head = (await gitFor(a.worktree).run(["rev-parse", "HEAD"])).trim();
    const m = manager({ claude: claude({ FAKE_WORKER_RESUME_GONE: "1", FAKE_WORKER_REPORT: DONE_REPORT }) });
    const before = runs().length;
    await m.resume(a.id);
    const done = await waitFor(m, a.id, ["done", "failed", "blocked"]);
    expect(done.state).toBe("done");
    const [gone, fresh] = runs().slice(before);
    expect(gone!.argv).toContain("--resume");
    expect(fresh!.argv).not.toContain("--resume");
    expect(samePath(fresh!.cwd, a.worktree)).toBe(true);
    expect(readFileSync(join(a.worktree, "wip.txt"), "utf8")).toBe("half done\n");
    // Not reset: the old HEAD is still in its history (the fresh fake worker commits on top of it).
    expect((await gitFor(a.worktree).exec(["merge-base", "--is-ancestor", head, "HEAD"])).code).toBe(0);
    expect(m.resumes(a.id)[0]).toMatchObject({ afterCrash: true, fresh: true });
  });

  it("starts a fresh agent straight away when there's no session id", async () => {
    const a = await crashed("seeds-a", { session: false });
    const record = join(root, "record.json");
    const m = manager({ claude: claude({ FAKE_WORKER_REPORT: DONE_REPORT, FAKE_CLAUDE_RECORD: record }) });
    const w = await m.resume(a.id);
    expect(w.lastText).toBe(RESUMED_FRESH);
    await waitFor(m, a.id, ["done", "failed"]);
    const { argv, stdin } = JSON.parse(readFileSync(record, "utf8"));
    expect(argv).not.toContain("--resume");
    expect(stdin).toContain(".task/BRIEF.md");
    expect(stdin).toContain(RESUME_PROMPT);
  });

  it("refuses merged, removed, discarded, active and folder-gone workers", async () => {
    const a = await crashed("seeds-a");
    const m = manager({ claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT, FAKE_CLAUDE_HANG: "1" }) });
    for (const state of ["merged", "removed", "discarded", "done", "blocked"]) {
      store.db.prepare("UPDATE workers SET state = ? WHERE id = ?").run(state, a.id);
      await expect(m.resume(a.id)).rejects.toBeInstanceOf(WorkerRefusedError);
    }
    store.db.prepare("UPDATE workers SET state = 'failed' WHERE id = ?").run(a.id);
    await m.resume(a.id);
    expect(m.isActive(a.id)).toBe(true);
    await expect(m.resume(a.id)).rejects.toThrow(/still running/);
    await m.stop(a.id);

    const b = await crashed("seeds-b");
    const m2 = manager();
    rmSync(b.worktree, { recursive: true, force: true });
    await expect(m2.resume(b.id)).rejects.toThrow(/folder is gone/);
    expect(m2.resumable(project.id)).not.toContain(b.id);
  });

  it("resumes an orphaned running row (no live agent)", async () => {
    const m = manager({ claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT }) });
    const a = await crashed("seeds-a"); // set to running after this manager started: nothing behind it
    expect(m.resumable(project.id)).toEqual([a.id]);
    await m.resume(a.id);
    expect((await waitFor(m, a.id, ["done", "failed"])).state).toBe("done");
  });

  it("queues behind the cap like a launch", async () => {
    const a = await crashed("seeds-a");
    const b = await crashed("seeds-b");
    const registry = new AgentRegistry({ maxConcurrent: 1 });
    const m = manager({ registry, claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT, FAKE_CLAUDE_DELAY_MS: "20" }) });
    expect((await m.resume(a.id)).state).toBe("running");
    expect((await m.resume(b.id)).state).toBe("queued");
    expect(registry.runningCount).toBe(1);
    expect((await waitFor(m, a.id, ["done", "failed"])).state).toBe("done");
    expect((await waitFor(m, b.id, ["done", "failed"])).state).toBe("done");
  });
});

describe("resume all", () => {
  it("resumes every interrupted worker within the cap, then clears the banner", async () => {
    const a = await crashed("seeds-a");
    const b = await crashed("seeds-b");
    const registry = new AgentRegistry({ maxConcurrent: 1 });
    const m = manager({ registry, claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT }) });
    const started = await m.resumeAll(project.id);
    expect(started.map((w) => [w.id, w.state])).toEqual([
      [a.id, "running"],
      [b.id, "queued"],
    ]);
    expect(m.interrupted(project.id)).toEqual([]);
    expect((await waitFor(m, a.id, ["done", "failed"])).state).toBe("done");
    expect((await waitFor(m, b.id, ["done", "failed"])).state).toBe("done");
  });

  it("skips ones whose folder is gone", async () => {
    const a = await crashed("seeds-a");
    const b = await crashed("seeds-b");
    const m = manager({ claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT }) });
    rmSync(a.worktree, { recursive: true, force: true });
    const started = await m.resumeAll(project.id);
    expect(started.map((w) => w.id)).toEqual([b.id]);
    await waitFor(m, b.id, ["done", "failed"]);
  });
});
