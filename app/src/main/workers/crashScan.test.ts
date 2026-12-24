// crash-scan: a resume tells the worker which files the crash damaged. Temp git repos and the fake worker only.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project } from "@shared/ipc";
import type { PlannedTask, WorkerState, WorkerView } from "@shared/wave";
import { RESUME_PROMPT } from "@shared/wave9";
import { DAMAGED_RESUME_INTRO, UNFINISHED_RESUME_PROMPT } from "@shared/wave11";
import { registerCrashScanIpc } from "./ipc";
import { AgentRegistry } from "../agents/registry";
import type { ClaudeCommand } from "../agents/exec";
import { git, type GitClient } from "../git";
import { openStore, type Store } from "../store";
import { createWorkerManager, type WorkerManagerDeps, type WorkerManagerExt } from "./manager";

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

describe("resume after a crash", () => {
  it("lists damaged files in the resume prompt, and the card's check finds them first", async () => {
    const a = await crashed("frog");
    writeFileSync(join(a.worktree, "Frog.cs"), Buffer.alloc(3000)); // the crash left it full of nulls
    writeFileSync(join(a.worktree, "wip.txt"), ""); // and emptied a committed one
    const record = join(root, "record.json");
    const m = manager({ claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT, FAKE_CLAUDE_RECORD: record }) });
    expect(await m.integrity(a.id)).toEqual([
      { path: "Frog.cs", problem: "null-filled" },
      { path: "wip.txt", problem: "emptied" },
    ]);
    await m.resume(a.id);
    await waitFor(m, a.id, ["done", "failed", "unfinished"]);
    const { stdin } = JSON.parse(readFileSync(record, "utf8"));
    expect(stdin).toContain(RESUME_PROMPT);
    expect(stdin).toContain(DAMAGED_RESUME_INTRO);
    expect(stdin).toContain("- Frog.cs (full of null bytes)");
    expect(stdin).toContain("- wip.txt (now empty)");
  });

  it("adds no block when nothing is damaged", async () => {
    const a = await crashed("toad");
    const record = join(root, "record.json");
    const m = manager({ claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT, FAKE_CLAUDE_RECORD: record }) });
    expect(await m.integrity(a.id)).toEqual([]);
    await m.resume(a.id);
    await waitFor(m, a.id, ["done", "failed", "unfinished"]);
    expect(JSON.parse(readFileSync(record, "utf8")).stdin).not.toContain(DAMAGED_RESUME_INTRO);
  });

  it("scans unfinished workers too", async () => {
    const a = await crashed("newt");
    store.db.prepare("UPDATE workers SET state = 'unfinished', last_text = 'x' WHERE id = ?").run(a.id);
    writeFileSync(join(a.worktree, "Newt.cs"), Buffer.alloc(10));
    const record = join(root, "record.json");
    const m = manager({ claude: claude({ FAKE_WORKER_RESUME_REPORT: DONE_REPORT, FAKE_CLAUDE_RECORD: record }) });
    await m.resume(a.id);
    await waitFor(m, a.id, ["done", "failed", "unfinished"]);
    const { stdin } = JSON.parse(readFileSync(record, "utf8"));
    expect(stdin).toContain(UNFINISHED_RESUME_PROMPT);
    expect(stdin).toContain("- Newt.cs (full of null bytes)");
  });

  it("finds nothing when the folder is gone", async () => {
    const a = await crashed("gone");
    const m = manager();
    rmSync(a.worktree, { recursive: true, force: true });
    expect(await m.integrity(a.id)).toEqual([]);
  });

  it("serves workers:integrity", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    registerCrashScanIpc({ handle: (ch, fn) => void handlers.set(ch, fn) }, { integrity: async (id) => [{ path: `f${id}.cs`, problem: "emptied" }] });
    const h = handlers.get("workers:integrity")!;
    expect(await h(null, 4)).toEqual([{ path: "f4.cs", problem: "emptied" }]);
    expect(() => h(null, "4")).toThrow(/worker id/);
  });
});
