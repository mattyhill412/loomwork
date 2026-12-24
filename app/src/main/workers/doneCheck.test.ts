// done-check: a worker is "done" only when its work is committed. Temp git repos and the fake worker only.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project } from "@shared/ipc";
import type { PlannedTask, WorkerState, WorkerView } from "@shared/wave";
import { UNFINISHED_NO_COMMITS, UNFINISHED_RESUME_PROMPT, unfinishedNote } from "@shared/wave11";
import { AgentRegistry } from "../agents/registry";
import type { ClaudeCommand } from "../agents/exec";
import { git, type GitClient } from "../git";
import { openStore, type Store } from "../store";
import { createWorkerManager, doneCheck, isTaskPath, unfinishedResumePrompt, type WorkerManagerDeps, type WorkerManagerExt } from "./manager";

const fixture = (name: string): string => join(__dirname, "fixtures", name);
const DONE_REPORT = "# Report\n\n## Summary\nDid it.\n\n## Blocked / follow-ups\nNone.\n";
const BLOCKED_REPORT = "# Report\n\n## Summary\nHalf done.\n\n## Blocked\nShould the tower cost 50 or 100 gold?\n";

let root: string;
let gitEnv: Record<string, string>;
let store: Store;
let project: Project;
let wtRoot: string;
let log: string;

const gitFor = (p: string): GitClient => git(p, { env: gitEnv });

function claude(env: Record<string, string> = {}): ClaudeCommand {
  return {
    path: process.execPath,
    prefixArgs: [fixture("fake-worker.mjs")],
    env: { FAKE_CLAUDE_FIXTURE: fixture("worker.jsonl"), FAKE_WORKER_LOG: log, ...gitEnv, ...env },
  };
}

function manager(env: Record<string, string>, over: Partial<WorkerManagerDeps> = {}): WorkerManagerExt {
  return createWorkerManager({
    store,
    registry: new AgentRegistry(),
    git: gitFor,
    enginePackFor: () => null,
    worktreeRoot: wtRoot,
    claude: claude(env),
    logsDir: join(root, "logs"),
    launchGate: { blocked: () => null, onChange: () => () => {} },
    ...over,
  });
}

const task = (slug: string): PlannedTask => ({ slug, goal: "g", owns: [], uses: [], editorSteps: false, bump: "patch", why: "fix", brief: "Build the tower." });

function waitFor(m: WorkerManagerExt, id: number, states: WorkerState[], ms = 15000): Promise<WorkerView> {
  return new Promise((resolve, reject) => {
    const check = (): void => {
      const w = m.get(id);
      if (w && states.includes(w.state) && !m.isActive(id)) {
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

const ENDED: WorkerState[] = ["done", "unfinished", "failed", "blocked"];

async function run(slug: string, env: Record<string, string>): Promise<{ m: WorkerManagerExt; w: WorkerView }> {
  const m = manager(env);
  const started = await m.launch(project.id, 3, task(slug));
  return { m, w: await waitFor(m, started.id, ENDED) };
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "greenlight-donecheck-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  gitEnv = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  wtRoot = join(root, "worktrees");
  log = join(root, "runs.jsonl");
  const path = join(root, "My Game");
  mkdirSync(path);
  const repo = gitFor(path);
  await repo.run(["init", "-q", "-b", "dev"]);
  await repo.run(["config", "user.name", "Test"]);
  await repo.run(["config", "user.email", "test@example.invalid"]);
  await repo.run(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(path, "README.md"), "game\n");
  writeFileSync(join(path, ".gitignore"), "Library/\n");
  await repo.run(["add", "README.md", ".gitignore"]);
  await repo.run(["commit", "-q", "-m", "init"]);
  store = openStore(join(root, "db", "greenlight.db"));
  project = store.projects.create({ name: "My Game", path, engine: "unity" });
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("the done rule", () => {
  it("report, commits and a clean tree: done", async () => {
    const { w } = await run("clean", { FAKE_WORKER_REPORT: DONE_REPORT });
    expect(w.state).toBe("done");
    expect(w.report).toBe(DONE_REPORT);
  });

  it("report but no commits: unfinished, with the no-commits note", async () => {
    const { w } = await run("no-commits", { FAKE_WORKER_REPORT: DONE_REPORT, FAKE_WORKER_COMMIT: "0" });
    expect(w).toMatchObject({ state: "unfinished", lastText: "It wrote its report but didn't commit its work", report: DONE_REPORT });
    expect(w.finishedAt).not.toBeNull();
  });

  it("report with dirty files: unfinished, with the count", async () => {
    const { w } = await run("dirty", { FAKE_WORKER_REPORT: DONE_REPORT, FAKE_WORKER_DIRTY: "3" });
    expect(w).toMatchObject({ state: "unfinished", lastText: "It wrote its report but left 3 changed files uncommitted" });
  });

  it("counts changes to tracked files as well as untracked ones", async () => {
    const { w } = await run("tracked", { FAKE_WORKER_REPORT: DONE_REPORT });
    expect(w.state).toBe("done");
    writeFileSync(join(w.worktree, "README.md"), "changed\n");
    expect(await doneCheck(gitFor(w.worktree))).toEqual({ commits: 1, uncommitted: 1 });
  });

  it("ignores .task/ and gitignored files", async () => {
    const { w } = await run("notes", { FAKE_WORKER_REPORT: DONE_REPORT });
    expect(w.state).toBe("done");
    writeFileSync(join(w.worktree, ".task", "notes.md"), "scratch\n");
    mkdirSync(join(w.worktree, "Library"), { recursive: true });
    writeFileSync(join(w.worktree, "Library", "cache.bin"), "x");
    expect(await doneCheck(gitFor(w.worktree))).toEqual({ commits: 1, uncommitted: 0 });
  });

  it("leaves .task/ out even when git doesn't ignore it", () => {
    expect(isTaskPath(".task/REPORT.md")).toBe(true);
    expect(isTaskPath(".task\\REPORT.md")).toBe(true);
    expect(isTaskPath(".task")).toBe(true);
    expect(isTaskPath(".tasks/x.md")).toBe(false);
    expect(isTaskPath("src/.task/x.md")).toBe(false);
  });

  it("a real Blocked question still wins over uncommitted work", async () => {
    const { w } = await run("blocked", { FAKE_WORKER_REPORT: BLOCKED_REPORT, FAKE_WORKER_COMMIT: "0" });
    expect(w).toMatchObject({ state: "blocked", blockedQuestion: "Should the tower cost 50 or 100 gold?" });
  });

  it("the note's wording", () => {
    expect(unfinishedNote({ commits: 0, uncommitted: 4 })).toBe(UNFINISHED_NO_COMMITS);
    expect(unfinishedNote({ commits: 2, uncommitted: 1 })).toBe("It wrote its report but left 1 changed file uncommitted");
  });
});

describe("resume from unfinished", () => {
  it("is resumable, says exactly what's missing, and ends done once committed", async () => {
    const record = join(root, "record.json");
    const { m, w } = await run("resume-me", { FAKE_WORKER_REPORT: DONE_REPORT, FAKE_WORKER_COMMIT: "0" });
    expect(w.state).toBe("unfinished");
    expect(m.resumeRefusal(w.id)).toBeNull();
    expect(m.resumable(project.id)).toEqual([w.id]);

    const m2 = manager({ FAKE_WORKER_RESUME_COMMIT: "1", FAKE_CLAUDE_RECORD: record });
    const resumed = await m2.resume(w.id, "Keep the tests.");
    expect(resumed.state).toBe("running");
    const done = await waitFor(m2, w.id, ENDED);
    expect(done.state).toBe("done");
    const stdin = (JSON.parse(readFileSync(record, "utf8")) as { stdin: string }).stdin;
    expect(stdin).toContain(UNFINISHED_RESUME_PROMPT);
    expect(stdin).toContain("Keep the tests.");
    expect(m2.resumes(w.id)[0]).toMatchObject({ afterCrash: false, note: "Keep the tests." });
    expect(existsSync(join(w.worktree, ".task", "REPORT.md"))).toBe(true);
  });

  it("the prompt", () => {
    expect(unfinishedResumePrompt()).toBe("Your report is written but your work isn't committed. Run the check, commit, then finish.");
    expect(unfinishedResumePrompt("  hi ")).toBe(`${UNFINISHED_RESUME_PROMPT}\n\nA note from the user:\n\nhi`);
  });
});
