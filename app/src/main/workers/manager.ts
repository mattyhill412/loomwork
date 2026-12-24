// WorkerManager: the in-app version of tools/agents/new-task.ps1, status.ps1 and remove-task.ps1.
// One worker = one task branch off dev, in its own worktree, with one `claude -p` agent (no MCP).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import type { AgentEvent, Project } from "@shared/ipc";
import type { Bump, PlannedTask, WorkerState, WorkerView } from "@shared/wave";
import type { AgentExit, RunAgentOptions } from "../agents/runAgent";
import type { AgentRegistry } from "../agents/registry";
import type { ClaudeCommand } from "../agents/exec";
import type { EnginePack, WorkerManager } from "../contracts";
import type { GitClient } from "../git";
import type { Store } from "../store";
import { blockedSection, denialQuestion, permissionDenials } from "./report";
import { appLaunchGate, type LaunchGate } from "../usage/gate";
import { RESUME_PROMPT, RESUMED_AFTER_CRASH, RESUMED_FRESH, RESUMED_NOTE, WORKER_APP_CLOSED, type WorkerResumeRecord } from "@shared/wave9"; // resume-workers
import { UNFINISHED_RESUME_PROMPT, unfinishedNote, type DoneCheckFacts } from "@shared/wave11"; // done-check
import { damagedResumeBlock, type DamagedFile } from "@shared/wave11"; // crash-scan
import { scanWorktree } from "./integrity"; // crash-scan
import { PRODUCT_NAME } from "@shared/wave14";

export const SLUG_RE = /^[a-z][a-z0-9-]{1,30}$/;
export const BASE_BRANCH = "dev";
export const WORKER_MODEL = "opus";
export const APP_CLOSED = WORKER_APP_CLOSED;
/** resume-workers: settings key for the workers found "app closed while running" at startup (the Workers banner). */
export const INTERRUPTED_KEY = "workers.interrupted";
export const resumesKey = (workerId: number): string => `workers.resumes.${workerId}`;

/** resume-workers: the prompt for a resumed worker, with the user's optional note. */
export const resumePrompt = (note?: string): string =>
  note?.trim() ? `${RESUME_PROMPT}\n\nA note from the user:\n\n${note.trim()}` : RESUME_PROMPT;

/** done-check: `.task/` is the worker's own notes, never part of its work. */
export const isTaskPath = (path: string): boolean => /^\.task([\\/]|$)/.test(path);

/** done-check: commits on the worktree's branch since its merge base with dev, and uncommitted files outside `.task/`. */
export async function doneCheck(g: GitClient, base = BASE_BRANCH): Promise<DoneCheckFacts> {
  const commits = Number((await g.run(["rev-list", "--count", `${base}..HEAD`])).trim());
  // status() lists untracked files too and leaves gitignored ones out.
  const uncommitted = (await g.status()).changes.filter((c) => !isTaskPath(c.path)).length;
  return { commits: Number.isFinite(commits) ? commits : 0, uncommitted };
}

/** done-check: the Resume prompt for an unfinished worker, with the user's optional note. */
export const unfinishedResumePrompt = (note?: string): string =>
  note?.trim() ? `${UNFINISHED_RESUME_PROMPT}\n\nA note from the user:\n\n${note.trim()}` : UNFINISHED_RESUME_PROMPT;

export const workerPrompt = (slug: string): string =>
  `You are worker agent '${slug}' in an isolated git worktree. Read .task/BRIEF.md and complete the task, ` +
  `following the 'Worker contract' section of CLAUDE.md exactly. Finish by writing .task/REPORT.md.`;

export const answerPrompt = (answer: string): string =>
  [
    "The user answered your blocked question:",
    "",
    answer,
    "",
    "Continue the task in .task/BRIEF.md, following the 'Worker contract' section of CLAUDE.md exactly. " +
      "When you finish (or are blocked again), update .task/REPORT.md, and empty its Blocked section if nothing is blocking you any more.",
  ].join("\n");

/** A worker action was refused (bad slug, branch exists, not merged, dirty worktree, wrong state, ...). */
export class WorkerRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerRefusedError";
  }
}

export interface WorkerManagerDeps {
  store: Store;
  registry: AgentRegistry;
  git: (repoPath: string) => GitClient;
  /** The project's engine pack, or null when none applies (the worktree is then used as-is). */
  enginePackFor: (project: Project) => EnginePack | null | Promise<EnginePack | null>;
  /** Worktrees go in `<worktreeRoot>/<project folder name>/<slug>`. */
  worktreeRoot: string;
  /** The user's installed `claude`, or a function that finds it when a worker starts. */
  claude: ClaudeCommand | (() => Promise<ClaudeCommand>);
  logsDir: string;
  now?: () => Date;
  /** usage-plus: holds new workers while the usage window is near the user's line (default: the app-wide usage gate). */
  launchGate?: LaunchGate;
}

type Row = Record<string, unknown>;

/** WorkerView field → workers column. */
const COLS = {
  waveN: "wave",
  branch: "branch",
  worktree: "worktree",
  state: "state",
  bump: "bump",
  why: "why",
  startedAt: "started_at",
  finishedAt: "finished_at",
  lastText: "last_text",
  blockedQuestion: "blocked_question",
  report: "report",
  costUsd: "cost_usd",
  sessionId: "session_id",
} as const;

type Patch = { -readonly [K in keyof typeof COLS]?: (WorkerView & { sessionId?: string })[K] | null };

const opt = <T>(v: unknown): T | undefined => (v === null || v === undefined ? undefined : (v as T));

function toView(r: Row): WorkerView & { sessionId?: string } {
  const v: WorkerView & { sessionId?: string } = {
    id: Number(r["id"]),
    projectId: String(r["project"]),
    waveN: (r["wave"] as number | null) ?? null,
    slug: String(r["slug"]),
    branch: (r["branch"] as string | null) ?? `task/${String(r["slug"])}`,
    worktree: (r["worktree"] as string | null) ?? "",
    state: r["state"] as WorkerState,
    bump: (r["bump"] as WorkerView["bump"]) ?? null,
    why: (r["why"] as string | null) ?? null,
    startedAt: (r["started_at"] as string | null) ?? null,
    finishedAt: (r["finished_at"] as string | null) ?? null,
  };
  const extras = {
    lastText: opt<string>(r["last_text"]),
    blockedQuestion: opt<string>(r["blocked_question"]),
    report: opt<string>(r["report"]),
    costUsd: opt<number>(r["cost_usd"]),
    sessionId: opt<string>(r["session_id"]),
  };
  for (const [k, val] of Object.entries(extras)) if (val !== undefined) (v as unknown as Record<string, unknown>)[k] = val;
  return v;
}

/** What the UI gets: the view without internal fields. */
function publicView(v: WorkerView & { sessionId?: string }): WorkerView {
  const { sessionId: _s, ...rest } = v;
  return rest;
}

const pad = (n: number): string => String(n).padStart(2, "0");
const stamp = (d: Date): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function briefMarkdown(o: { slug: string; branch: string; base: string; worktree: string; created: Date; brief: string }): string {
  return [
    `# Task: ${o.slug}`,
    "",
    `- Branch: \`${o.branch}\` (based on \`${o.base}\`)`,
    `- Worktree: \`${o.worktree}\``,
    `- Created: ${stamp(o.created)}`,
    "",
    "## Brief",
    "",
    o.brief.trim(),
    "",
  ].join("\n");
}

const isInside = (parent: string, child: string): boolean => {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

const agentId = (workerId: number): string => `worker-${workerId}`;

/** The manager plus what manual edits (main/quick) need: workers with no agent and no wave. */
export interface WorkerManagerExt extends WorkerManager {
  startManual(projectId: string, slug: string, o: { bump: Bump; why: string; brief: string }): Promise<WorkerView>;
  setManualState(workerId: number, p: { state: WorkerState; lastText?: string | null; finishedAt?: string | null }): WorkerView;
  discard(workerId: number, state: WorkerState): Promise<WorkerView>;
  /** worker-lifecycle: stops the worker's agent if it's queued or running (only ever on the user's click), and waits for it to end. */
  stop(workerId: number): Promise<void>;
  /** worker-lifecycle: whether the worker's agent is queued or running in this app session. */
  isActive(workerId: number): boolean;
  /** resume-workers: resumes a failed (or orphaned) worker in its own worktree, only ever on the user's click. */
  resume(workerId: number, note?: string): Promise<WorkerView>;
  /** resume-workers: why the worker can't be resumed now, or null when it can. */
  resumeRefusal(workerId: number): string | null;
  /** resume-workers: the project's workers that can be resumed now. */
  resumable(projectId: string): number[];
  /** resume-workers: workers found "app closed while running" at startup, not yet resumed or dismissed. */
  interrupted(projectId: string): WorkerView[];
  resumeAll(projectId: string): Promise<WorkerView[]>;
  dismissInterrupted(projectId: string): void;
  resumes(workerId: number): WorkerResumeRecord[];
  /** crash-scan: files in the worker's folder or on its branch that a crash damaged (empty when its folder is gone). */
  integrity(workerId: number): Promise<DamagedFile[]>;
}

/** crash-scan: a resume prompt with the damaged files listed, so the worker rewrites them instead of trusting them. */
export const withDamaged = (prompt: string, files: readonly DamagedFile[]): string =>
  files.length ? `${prompt}\n\n${damagedResumeBlock(files)}` : prompt;

export function createWorkerManager(deps: WorkerManagerDeps): WorkerManagerExt {
  const { store, registry, worktreeRoot, logsDir } = deps;
  const db = store.db;
  const now = deps.now ?? (() => new Date());
  const listeners = new Set<(w: WorkerView) => void>();
  /** Workers whose agent is queued or running in this app session. */
  const active = new Set<number>();
  /** worker-lifecycle: per active worker, resolves once its agent has ended and its state is recorded. */
  const ended = new Map<number, Promise<void>>();

  const getRow = (id: number): (WorkerView & { sessionId?: string }) | undefined => {
    const r = db.prepare("SELECT * FROM workers WHERE id = ?").get(id) as Row | undefined;
    return r ? toView(r) : undefined;
  };
  const mustRow = (id: number): WorkerView & { sessionId?: string } => {
    const w = getRow(id);
    if (!w) throw new WorkerRefusedError(`Worker ${id} not found`);
    return w;
  };

  const patch = (id: number, p: Patch): WorkerView & { sessionId?: string } => {
    const sets: string[] = [];
    const params: SQLInputValue[] = [];
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined) continue;
      sets.push(`"${COLS[k as keyof typeof COLS]}" = ?`);
      params.push(v as SQLInputValue);
    }
    if (sets.length > 0) db.prepare(`UPDATE workers SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
    return mustRow(id);
  };

  const emit = (w: WorkerView & { sessionId?: string }): WorkerView => {
    const v = publicView(w);
    for (const l of listeners) {
      try {
        l(v);
      } catch {
        // A broken listener must not stop state tracking.
      }
    }
    return v;
  };
  const update = (id: number, p: Patch): WorkerView => emit(patch(id, p));

  // Agents from a previous app session are gone; their workers can't still be running.
  const stale = db
    .prepare("SELECT id FROM workers WHERE state IN ('queued', 'starting', 'running')")
    .all() as { id: number }[];
  for (const { id } of stale) patch(id, { state: "failed", lastText: APP_CLOSED, finishedAt: now().toISOString() });
  // resume-workers: remember them for the "stopped when Greenlight closed" banner. Never resumed without a click.
  {
    const kept = (store.settings.get<number[]>(INTERRUPTED_KEY) ?? []).filter((id) => getRow(id)?.state === "failed");
    const ids = [...new Set([...kept, ...stale.map((r) => r.id)])];
    store.settings.set(INTERRUPTED_KEY, ids.length ? ids : null);
  }

  const resolveClaude = async (): Promise<ClaudeCommand> =>
    typeof deps.claude === "function" ? deps.claude() : deps.claude;

  const project = (projectId: string): Project => {
    const p = store.projects.get(projectId);
    if (!p) throw new WorkerRefusedError(`Project ${projectId} not found`);
    return p;
  };

  /** Makes sure git ignores .task/ in the worktree, via the repo's info/exclude when the project doesn't. */
  async function ensureTaskIgnored(wt: string): Promise<void> {
    const g = deps.git(wt);
    if ((await g.exec(["check-ignore", "-q", ".task/BRIEF.md"])).code === 0) return;
    const common = (await g.run(["rev-parse", "--git-common-dir"])).trim();
    const infoDir = join(resolve(wt, common), "info");
    mkdirSync(infoDir, { recursive: true });
    const exclude = join(infoDir, "exclude");
    const existing = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    appendFileSync(exclude, `${existing === "" || existing.endsWith("\n") ? "" : "\n"}.task/\n`);
  }

  /** Starts (or resumes) the worker's agent and tracks its events until it ends. */
  async function startAgent(
    workerId: number,
    prompt: string,
    resume?: string,
    o: { onSessionGone?: () => Promise<void> } = {},
  ): Promise<void> {
    const w = mustRow(workerId);
    const id = agentId(workerId);
    const baseCost = w.costUsd ?? 0;
    const opts: RunAgentOptions = {
      claude: await resolveClaude(),
      prompt,
      cwd: w.worktree,
      logsDir,
      model: WORKER_MODEL,
      permissionMode: "auto",
      strictMcpConfig: true,
      mcpConfig: ['{"mcpServers":{}}'],
      ...(resume ? { resume } : {}),
      usageTag: { kind: w.waveN === null ? "quick-change" : "worker", projectId: w.projectId, ...(w.waveN !== null ? { waveId: w.waveN } : {}), workerId, label: w.slug },
    };

    let sawInit = false;
    const onEvent = (e: AgentEvent): void => {
      if (e.kind === "init") sawInit = true;
      const cur = mustRow(workerId);
      const p: Patch = {};
      if (cur.state === "queued") {
        p.state = "running";
        p.startedAt = cur.startedAt ?? now().toISOString();
      }
      if (e.kind === "init") p.sessionId = e.sessionId;
      else if (e.kind === "text" && e.text.trim()) p.lastText = e.text.trim();
      else if (e.kind === "result") {
        if (e.costUsd !== undefined) p.costUsd = baseCost + e.costUsd;
        if (e.sessionId) p.sessionId = e.sessionId;
      }
      if (Object.keys(p).length > 0) update(workerId, p);
    };
    const off = registry.onEvent((m) => {
      if (m.agentId === id) onEvent(m.event);
    });

    active.add(workerId);
    let queued;
    try {
      queued = registry.start(id, opts, { gated: true }); // mem-gate: workers wait for free memory
    } catch (err) {
      off();
      active.delete(workerId);
      throw err;
    }
    if (registry.get(id)?.status === "running" && mustRow(workerId).state === "queued") {
      update(workerId, { state: "running", startedAt: mustRow(workerId).startedAt ?? now().toISOString() });
    }
    const settled = queued.done.then(
      async (exit) => {
        off();
        // resume-workers: `--resume` ended before a session started (the session is gone): carry on with a fresh agent.
        // The worker stays active through the hand-over, so stop() and isActive() see it.
        if (resume && o.onSessionGone && !sawInit && !("queued" in exit) && !exit.cancelled) {
          try {
            await o.onSessionGone();
          } catch (err) {
            active.delete(workerId);
            const msg = err instanceof Error ? err.message : String(err);
            update(workerId, { state: "failed", lastText: `Resume failed: ${msg}`, finishedAt: now().toISOString() });
          }
          return;
        }
        try {
          await finish(workerId, exit, baseCost);
        } finally {
          active.delete(workerId);
        }
      },
      (err: unknown) => {
        off();
        active.delete(workerId);
        update(workerId, { state: "failed", lastText: String(err), finishedAt: now().toISOString() });
      },
    );
    ended.set(workerId, settled.catch(() => {}));
  }

  async function finish(workerId: number, exit: AgentExit | { cancelled: true; queued: true }, baseCost: number): Promise<void> {
    const w = mustRow(workerId);
    const finishedAt = now().toISOString();
    if ("queued" in exit) {
      active.delete(workerId);
      update(workerId, { state: "failed", lastText: "cancelled before it started", finishedAt });
      return;
    }
    const p: Patch = { finishedAt, sessionId: exit.sessionId ?? w.sessionId };
    if (exit.costUsd !== undefined) p.costUsd = baseCost + exit.costUsd;
    const reportPath = join(w.worktree, ".task", "REPORT.md");
    const report = existsSync(reportPath) ? readFileSync(reportPath, "utf8") : undefined;
    const blocked = report !== undefined ? blockedSection(report) : null;
    const denials = blocked ? [] : permissionDenials(exit.transcriptPath);
    if (report !== undefined) p.report = report;
    if (blocked) {
      Object.assign(p, { state: "blocked", blockedQuestion: blocked });
    } else if (denials.length > 0) {
      Object.assign(p, { state: "blocked", blockedQuestion: denialQuestion(denials) });
    } else if (report !== undefined) {
      // done-check: "done" only once the work is committed (at least one commit, nothing left uncommitted).
      let note: string | null;
      try {
        const facts = await doneCheck(deps.git(w.worktree));
        note = facts.commits > 0 && facts.uncommitted === 0 ? null : unfinishedNote(facts);
      } catch (err) {
        note = `It wrote its report but ${PRODUCT_NAME} couldn't check its commits: ${err instanceof Error ? err.message : String(err)}`;
      }
      if (note === null) Object.assign(p, { state: "done", blockedQuestion: null });
      else Object.assign(p, { state: "unfinished", blockedQuestion: null, lastText: note });
    } else {
      const reason =
        w.lastText ||
        exit.error ||
        exit.result ||
        (exit.cancelled ? "cancelled" : `claude exited with code ${String(exit.exitCode)} without writing .task/REPORT.md`);
      Object.assign(p, { state: "failed", lastText: reason });
    }
    active.delete(workerId); // done-check: only now, after the (async) commit check
    update(workerId, p);
  }

  // ---------- mem-gate ----------
  // The registry holds a worker's agent while memory is low (launch, resume and answer all start agents through it):
  // the worker shows as queued with the reason, and gets the "Started with low memory" note if it started anyway.
  registry.onGate?.((m) => {
    const match = /^worker-(\d+)$/.exec(m.agentId);
    if (!match) return;
    const workerId = Number(match[1]);
    const w = getRow(workerId);
    if (!w || !active.has(workerId)) return;
    if (m.held) update(workerId, { state: "queued", lastText: m.note });
    else if (m.note !== null) update(workerId, { lastText: m.note });
    else if (w.state === "queued") update(workerId, { lastText: null });
  });
  // ---------- end mem-gate ----------

  // ---------- usage-plus: launch gate ----------
  // A new worker launched while the usage gate is closed stays "queued" (worktree made, no agent) with the gate's reason
  // as its note, and starts on its own once the gate opens. Running workers and answers to blocked ones are never held.
  const gate = deps.launchGate ?? appLaunchGate;
  /** Worker ids held by the gate, oldest first. */
  const held: number[] = [];
  const releaseHeld = (): void => {
    if (held.length === 0) return;
    const reason = gate.blocked();
    if (reason) {
      for (const id of held) if (getRow(id)?.state === "queued") update(id, { lastText: reason });
      return;
    }
    for (const id of held.splice(0)) {
      const w = getRow(id);
      if (!w || w.state !== "queued" || active.has(id)) continue; // removed or discarded while waiting
      update(id, { lastText: null });
      startAgent(id, workerPrompt(w.slug)).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        update(id, { state: "failed", lastText: `Launch failed: ${msg}`, finishedAt: now().toISOString() });
      });
    }
  };
  gate.onChange(releaseHeld);
  /** True when the worker was held instead of started. */
  const holdIfGated = (id: number): boolean => {
    const reason = gate.blocked();
    if (!reason) return false;
    held.push(id);
    update(id, { lastText: reason });
    return true;
  };
  // ---------- end usage-plus ----------

  async function launch(projectId: string, waveN: number | null, task: PlannedTask): Promise<WorkerView> {
    const slug = task.slug;
    const { id, proj, branch, wt } = await claimSlug(projectId, waveN, slug);
    patch(id, { bump: task.bump, why: task.why });
    try {
      await createWorktree(proj, slug, branch, wt, task.brief);
      emit(mustRow(id));
      if (holdIfGated(id)) return publicView(mustRow(id)); // usage-plus
      await startAgent(id, workerPrompt(slug));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update(id, { state: "failed", lastText: `Launch failed: ${msg}`, finishedAt: now().toISOString() });
      throw err;
    }
    return publicView(mustRow(id));
  }

  /** A worker with no agent and no wave (a manual edit): the branch and worktree only, in state "editing". */
  async function startManual(projectId: string, slug: string, o: { bump: Bump; why: string; brief: string }): Promise<WorkerView> {
    const { id, proj, branch, wt } = await claimSlug(projectId, null, slug);
    patch(id, { bump: o.bump, why: o.why, state: "editing", startedAt: now().toISOString() });
    try {
      await createWorktree(proj, slug, branch, wt, o.brief);
    } catch (err) {
      // Leave nothing half-made behind: the row goes, and so do the branch and folder if they were made.
      await dropWorktree(proj, branch, wt).catch(() => {});
      db.prepare("DELETE FROM workers WHERE id = ?").run(id);
      throw err;
    }
    return emit(mustRow(id));
  }

  /** Sets the state (and note) of a worker with no agent running (manual edits). */
  function setManualState(workerId: number, p: { state: WorkerState; lastText?: string | null; finishedAt?: string | null }): WorkerView {
    const w = mustRow(workerId);
    if (active.has(workerId)) throw new WorkerRefusedError(`Worker ${w.slug} is still running.`);
    return update(workerId, p);
  }

  /** Force-removes a worktree (leftover ignored folders too, only inside our root) and deletes its branch. */
  async function dropWorktree(proj: Project, branch: string, wt: string): Promise<void> {
    const repo = deps.git(proj.path);
    if (wt !== "" && existsSync(wt)) {
      await repo.exec(["worktree", "remove", "--force", wt]);
      if (existsSync(wt) && isInside(worktreeRoot, wt)) await rm(wt, { recursive: true, force: true, maxRetries: 5 });
    }
    await repo.worktreePrune();
    if (await repo.branchExists(branch)) await repo.run(["branch", "-D", branch]);
  }

  /** Throws away a worker with no agent running, merged or not (a discarded manual edit), and sets `state`. */
  async function discard(workerId: number, state: WorkerState): Promise<WorkerView> {
    const w = mustRow(workerId);
    if (active.has(workerId)) throw new WorkerRefusedError(`Worker ${w.slug} is still running; wait for it to finish.`);
    await dropWorktree(project(w.projectId), w.branch, w.worktree);
    return update(workerId, { state, finishedAt: now().toISOString() });
  }

  /** Checks the slug, branch and folder are free, then inserts the workers row (a removed namesake is replaced). */
  async function claimSlug(projectId: string, waveN: number | null, slug: string): Promise<{ id: number; proj: Project; branch: string; wt: string }> {
    if (!SLUG_RE.test(slug)) {
      throw new WorkerRefusedError(`Invalid task slug ${JSON.stringify(slug)}: use lowercase letters, digits and dashes (2–31 chars, starting with a letter).`);
    }
    const proj = project(projectId);
    const branch = `task/${slug}`;
    const wt = join(worktreeRoot, basename(proj.path), slug);
    const repo = deps.git(proj.path);
    if (await repo.branchExists(branch)) throw new WorkerRefusedError(`Branch ${branch} already exists.`);
    if (existsSync(wt)) throw new WorkerRefusedError(`Worktree folder already exists: ${wt}`);
    const prev = store.workers.getBySlug(projectId, slug);
    if (prev && prev.state !== "removed") {
      throw new WorkerRefusedError(`A worker named ${slug} already exists in this project (${prev.state}).`);
    }
    if (prev) db.prepare("DELETE FROM workers WHERE id = ?").run(prev.id);

    const created = store.workers.create({ slug, project: projectId, wave: waveN, state: "queued", branch, worktree: wt });
    return { id: created.id, proj, branch, wt };
  }

  /** The task branch off dev in its own worktree, seeded by the engine pack (Unity: Library/), with .task/ ignored. */
  async function createWorktree(proj: Project, slug: string, branch: string, wt: string, brief: string): Promise<void> {
    mkdirSync(join(worktreeRoot, basename(proj.path)), { recursive: true });
    await deps.git(proj.path).worktreeAdd(wt, branch, BASE_BRANCH);
    const pack = await deps.enginePackFor(proj);
    if (pack) await pack.prepareWorktree(proj.path, wt);
    await ensureTaskIgnored(wt);
    mkdirSync(join(wt, ".task"), { recursive: true });
    writeFileSync(
      join(wt, ".task", "BRIEF.md"),
      briefMarkdown({ slug, branch, base: BASE_BRANCH, worktree: wt, created: now(), brief }),
      "utf8",
    );
  }

  async function answer(workerId: number, text: string): Promise<WorkerView> {
    const w = mustRow(workerId);
    if (w.state !== "blocked") throw new WorkerRefusedError(`Worker ${w.slug} isn't blocked (it's ${w.state}).`);
    if (active.has(workerId)) throw new WorkerRefusedError(`Worker ${w.slug} is still running.`);
    if (!w.sessionId) throw new WorkerRefusedError(`Worker ${w.slug} has no session to resume.`);
    if (!text.trim()) throw new WorkerRefusedError("The answer is empty.");
    update(workerId, { state: "running", blockedQuestion: null, finishedAt: null });
    try {
      await startAgent(workerId, answerPrompt(text.trim()), w.sessionId);
    } catch (err) {
      update(workerId, { state: "blocked", blockedQuestion: w.blockedQuestion ?? null });
      throw err;
    }
    return publicView(mustRow(workerId));
  }

  function markMerged(workerId: number): WorkerView {
    const w = mustRow(workerId);
    if (active.has(workerId)) throw new WorkerRefusedError(`Worker ${w.slug} is still running.`);
    if (w.state === "removed") throw new WorkerRefusedError(`Worker ${w.slug} was already removed.`);
    return update(workerId, { state: "merged" });
  }

  async function remove(workerId: number): Promise<void> {
    const w = mustRow(workerId);
    // Never stop a running agent.
    if (active.has(workerId)) throw new WorkerRefusedError(`Worker ${w.slug} is still running; wait for it to finish.`);
    if (w.state === "removed") return;
    const proj = project(w.projectId);
    const repo = deps.git(proj.path);
    const hasBranch = await repo.branchExists(w.branch);
    if (hasBranch && !(await repo.isMerged(w.branch, BASE_BRANCH))) {
      throw new WorkerRefusedError(`${w.branch} is not merged into ${BASE_BRANCH}. Merge it first.`);
    }
    const wtExists = w.worktree !== "" && existsSync(w.worktree);
    if (wtExists) {
      const dirty = (await deps.git(w.worktree).status()).changes.filter((c) => c.kind !== "untracked");
      if (dirty.length > 0) {
        throw new WorkerRefusedError(
          `${w.worktree} has uncommitted changes to tracked files:\n${dirty.map((c) => c.path).join("\n")}\nCommit them first.`,
        );
      }
      // Force: ignored files (Unity's Library, node_modules) would otherwise block the removal.
      await repo.worktreeRemove(w.worktree, { force: true });
      // Leftover ignored folders on Windows. Only ever delete inside our own worktree root.
      if (existsSync(w.worktree) && isInside(worktreeRoot, w.worktree)) {
        await rm(w.worktree, { recursive: true, force: true, maxRetries: 5 }); // a Unity Library takes a while: don't block
      }
    }
    await repo.worktreePrune();
    // -D, not -d: -d checks against the main checkout's HEAD, which may not be dev. Merged into dev was checked above.
    if (hasBranch) await repo.run(["branch", "-D", w.branch]);
    update(workerId, { state: "removed", finishedAt: w.finishedAt ?? now().toISOString() });
  }

  async function stop(workerId: number): Promise<void> {
    mustRow(workerId);
    // A resume can hand over to a fresh agent, so keep going until none is left.
    while (active.has(workerId)) {
      registry.cancel(agentId(workerId));
      await ended.get(workerId);
    }
  }

  // ---------- resume-workers ----------
  const ORPHAN_STATES: readonly WorkerState[] = ["queued", "starting", "running"];
  const interruptedIds = (): number[] => store.settings.get<number[]>(INTERRUPTED_KEY) ?? [];
  const setInterrupted = (ids: number[]): void => store.settings.set(INTERRUPTED_KEY, ids.length ? ids : null);
  const resumesOf = (id: number): WorkerResumeRecord[] => store.settings.get<WorkerResumeRecord[]>(resumesKey(id)) ?? [];

  function refusal(w: WorkerView): string | null {
    if (active.has(w.id)) return `${w.slug} is still running.`;
    if (w.state === "merged" || w.state === "removed" || w.state === "discarded") return `${w.slug} was already ${w.state}, so there's nothing to resume.`;
    // Orphaned: a queued or running row with no agent behind it (and not one the usage gate is holding on purpose).
    const orphan = ORPHAN_STATES.includes(w.state) && !held.includes(w.id);
    if (w.state !== "failed" && w.state !== "unfinished" && !orphan) return `${w.slug} hasn't stopped (it's ${w.state}).`;
    if (!w.worktree || !existsSync(w.worktree)) return `${w.slug}'s folder is gone, so there's nothing to resume.`;
    return null;
  }

  async function resume(workerId: number, note?: string): Promise<WorkerView> {
    const w = mustRow(workerId);
    const why = refusal(w);
    if (why) throw new WorkerRefusedError(why);
    const afterCrash = w.lastText === APP_CLOSED || ORPHAN_STATES.includes(w.state);
    // done-check: an unfinished worker is told exactly what's missing.
    // crash-scan: and every resumed worker is told which files the crash damaged.
    const prompt = withDamaged(w.state === "unfinished" ? unfinishedResumePrompt(note) : resumePrompt(note), await integrity(workerId));
    const record: WorkerResumeRecord = { at: now().toISOString(), afterCrash, ...(note?.trim() ? { note: note.trim() } : {}) };
    const records = [...resumesOf(workerId), record];
    const saveRecords = (): void => store.settings.set(resumesKey(workerId), records);
    const before = { lastText: w.lastText ?? null, finishedAt: w.finishedAt };

    update(workerId, { state: "running", finishedAt: null, blockedQuestion: null, lastText: afterCrash ? RESUMED_AFTER_CRASH : RESUMED_NOTE });
    saveRecords();
    setInterrupted(interruptedIds().filter((id) => id !== workerId));

    // Never recreate or reset the worktree: a fresh agent starts in the same folder, with the brief, and carries on.
    const fresh = async (): Promise<void> => {
      record.fresh = true;
      saveRecords();
      update(workerId, { state: "running", finishedAt: null, lastText: RESUMED_FRESH });
      await startAgent(workerId, `${workerPrompt(w.slug)}\n\n${prompt}`);
      queuedIfWaiting(workerId);
    };
    try {
      if (w.sessionId) await startAgent(workerId, prompt, w.sessionId, { onSessionGone: fresh });
      else await fresh();
    } catch (err) {
      update(workerId, { state: w.state === "unfinished" ? "unfinished" : "failed", lastText: before.lastText, finishedAt: before.finishedAt ?? now().toISOString() });
      throw err;
    }
    queuedIfWaiting(workerId);
    return publicView(mustRow(workerId));
  }

  /** When the registry is full the agent waits its turn: show the worker as queued until it starts. */
  function queuedIfWaiting(workerId: number): void {
    if (registry.get(agentId(workerId))?.status === "queued" && mustRow(workerId).state === "running") update(workerId, { state: "queued" });
  }

  function interrupted(projectId: string): WorkerView[] {
    return interruptedIds()
      .map((id) => getRow(id))
      .filter((w): w is WorkerView & { sessionId?: string } => !!w && w.projectId === projectId && w.state === "failed")
      .map(publicView);
  }

  async function resumeAll(projectId: string): Promise<WorkerView[]> {
    const out: WorkerView[] = [];
    // One by one; the registry's cap queues the rest, so they start as slots free up.
    for (const w of interrupted(projectId)) {
      if (refusal(mustRow(w.id))) continue;
      try {
        out.push(await resume(w.id));
      } catch {
        // One that can't start mustn't stop the others; its card still offers Resume.
      }
    }
    return out;
  }

  function dismissInterrupted(projectId: string): void {
    setInterrupted(interruptedIds().filter((id) => getRow(id)?.projectId !== projectId));
  }

  /** crash-scan: never throws; a scan that can't run (no dev, odd repo) finds nothing rather than blocking a resume. */
  async function integrity(workerId: number): Promise<DamagedFile[]> {
    const w = mustRow(workerId);
    if (!w.worktree || !existsSync(w.worktree)) return [];
    try {
      return await scanWorktree(deps.git(w.worktree));
    } catch {
      return [];
    }
  }
  // ---------- end resume-workers ----------

  return {
    launch,
    startManual,
    stop,
    isActive: (workerId) => active.has(workerId),
    resume,
    resumeRefusal: (workerId) => refusal(mustRow(workerId)),
    resumable: (projectId) =>
      (db.prepare("SELECT * FROM workers WHERE project = ? ORDER BY id").all(projectId) as Row[])
        .map(toView)
        .filter((w) => refusal(w) === null)
        .map((w) => w.id),
    interrupted,
    resumeAll,
    dismissInterrupted,
    resumes: resumesOf,
    integrity,
    setManualState,
    discard,
    list: (projectId) =>
      (db.prepare("SELECT * FROM workers WHERE project = ? ORDER BY id").all(projectId) as Row[]).map((r) =>
        publicView(toView(r)),
      ),
    get: (workerId) => {
      const w = getRow(workerId);
      return w ? publicView(w) : undefined;
    },
    answer,
    markMerged,
    remove,
    onUpdate(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
