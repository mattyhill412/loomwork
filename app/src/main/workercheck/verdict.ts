// The pure half of "Check on worker": facts in, plain-English verdict out. The first rule that matches wins.
import type { WorkerState } from "@shared/wave";
import type { WorkerCheckAction, WorkerCheckProcess, WorkerCheckResult } from "@shared/wave6";
import type { ProcessPlace } from "./processes";
import { PRODUCT_NAME } from "@shared/wave14"; // project-contract
import { RESUME_VERDICT, WORKER_APP_CLOSED } from "@shared/wave9"; // resume-workers
import { UNFINISHED_VERDICT } from "@shared/wave11"; // done-check
import { damagedVerdict, type DamagedFile } from "@shared/wave11"; // crash-scan

/** A Unity log Loomwork writes (`Logs/loomwork-*.log`, or 0.9.5's `Logs/greenlight-*.log`) in the worker's copy or the merge copy. */
export interface UnityLogFact {
  path: string;
  place: ProcessPlace;
  mtimeMs: number;
  /** The last few KB. */
  tail: string;
  /** Unity printed "Batchmode quit successfully invoked" or "Exiting batchmode". */
  quitInvoked: boolean;
  /** Lines with `error CS` in the tail. */
  compileErrors: number;
  /** Totals from the matching results XML, when there is one. */
  tests?: { total: number; passed: number; failed: number; skipped: number } | null;
}

export interface ProcessFact {
  name: string;
  pid: number;
  startedAt: string | null;
  place: ProcessPlace;
  /** -projectPath, for Unity. */
  projectPath: string | null;
  logFile: string | null;
  batchmode: boolean;
  /** From parseUnityCommandLine, e.g. "PlayMode tests". */
  kind: string;
  role: string;
  /** mac-core: the worker's own Claude (listed on a Mac only), not a Unity run. */
  agent?: true;
}

export interface LockFact {
  place: "worktree" | "integrate";
  path: string;
  /** Something has the lockfile open (what isEditorOpen checks). */
  held: boolean;
}

export interface CheckFacts {
  now: number;
  worker: {
    id: number;
    slug: string;
    state: WorkerState;
    startedAt: string | null;
    finishedAt: string | null;
    blockedQuestion?: string;
    lastText?: string;
    worktree: string;
  };
  /** The worker's newest agent log (JSONL), if found. */
  agentLog: { path: string; mtimeMs: number; lastStep?: string } | null;
  worktree: {
    exists: boolean;
    lastCommitAt: number | null;
    reportMtimeMs: number | null;
    /** Lines in `git status --porcelain`, or null if git couldn't tell. */
    uncommitted: number | null;
  };
  /** The worker's wave is in the merging state. */
  waveMerging: boolean;
  /** merge-status: another worker's merge holds the project's one-merge lock right now. */
  otherMergeRunning?: boolean;
  /** worker-lifecycle: the slug of the worker whose merge holds the lock (from MergeStatus.label), when known. */
  mergingLabel?: string;
  /** worker-lifecycle: this worker's own merge holds the lock right now (started here, elsewhere or before a reload). */
  selfMerging?: boolean;
  logs: UnityLogFact[];
  processes: ProcessFact[];
  locks: LockFact[];
  /** crash-scan: files in the worker's folder or on its branch that a crash left empty or null-filled. */
  damaged?: DamagedFile[];
}

const MIN = 60_000;
export const QUIT_QUIET_MS = 2 * MIN;
export const LOG_ACTIVE_MS = 3 * MIN;
export const AGENT_ACTIVE_MS = 5 * MIN;
export const AGENT_SILENT_MS = 15 * MIN;

/** "40 s", "3 min", "1 h 5 min". */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** "7:44 PM" in the user's local time. */
export const clock = (iso: string | null): string | null =>
  iso ? new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : null;

const QUIT_RE = /Batchmode quit successfully invoked|Exiting batchmode/;
export const logSaysQuit = (tail: string): boolean => QUIT_RE.test(tail);
export const countCompileErrors = (tail: string): number => tail.split(/\r?\n/).filter((l) => /error CS\d+/.test(l)).length;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The log a Unity process writes: its -logFile, else the newest Loomwork log in the same folder. */
export function logFor(p: ProcessFact, logs: UnityLogFact[]): UnityLogFact | undefined {
  const norm = (s: string): string => s.replace(/\//g, "\\").toLowerCase();
  if (p.logFile) {
    const hit = logs.find((l) => norm(l.path) === norm(p.logFile!));
    if (hit) return hit;
  }
  return logs.filter((l) => l.place === p.place).sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
}

/** What the log says about the run's result: compile errors and test totals. */
export function logResult(l: UnityLogFact): string[] {
  const out: string[] = [];
  if (l.compileErrors > 0) out.push(`The log shows ${plural(l.compileErrors, "compile error")} (error CS).`);
  else out.push("No compile errors in the log.");
  if (l.tests) {
    const t = l.tests;
    out.push(
      t.failed > 0
        ? `Tests: ${t.failed} of ${t.total} failed (${t.passed} passed${t.skipped ? `, ${t.skipped} skipped` : ""}).`
        : `Tests: all ${t.total} passed${t.skipped ? ` (${t.skipped} skipped)` : ""}.`,
    );
  }
  return out;
}

/** Whether this process is one Loomwork may stop: a batch Unity run in the worker's copy or the merge copy, or the worker's own Claude. */
export const isOurs = (p: ProcessFact): boolean =>
  (p.agent === true && p.place === "worktree") || isOurUnity(p);

const isOurUnity = (p: ProcessFact): boolean =>
  !p.agent && p.batchmode && p.kind !== "editor" && (p.place === "worktree" || p.place === "integrate");

/**
 * mac-core: how long ago the worker ended, when that's long enough that its Claude should be gone; else null. A worker
 * that's starting or running is never called stuck here (Claude can be quiet for a long time while a command runs).
 */
function leftoverFor(f: CheckFacts): number | null {
  const { state, finishedAt } = f.worker;
  if (state === "queued" || state === "starting" || state === "running" || f.selfMerging || !finishedAt) return null;
  const since = f.now - Date.parse(finishedAt);
  return since > QUIT_QUIET_MS ? since : null;
}

/** Marks stuck processes: Unity said it was quitting, the log has been quiet 2+ min, and it's still alive. */
export function withProblems(f: CheckFacts): WorkerCheckProcess[] {
  return f.processes.map((p) => {
    const out: WorkerCheckProcess = { name: p.name, pid: p.pid, startedAt: p.startedAt, role: p.role };
    if (p.agent) {
      const left = leftoverFor(f);
      if (left !== null) out.problem = `Its worker ended ${ago(left)} ago but it's still running`;
      return out;
    }
    if (!isOurs(p)) return out;
    const log = logFor(p, f.logs);
    if (log && log.quitInvoked && f.now - log.mtimeMs > QUIT_QUIET_MS) {
      out.problem = `Unity said it was quitting ${ago(f.now - log.mtimeMs)} ago but hasn't exited`;
    }
    return out;
  });
}

const openLog: WorkerCheckAction = { label: "Open its log", action: "open-log" };
const openFolder: WorkerCheckAction = { label: "Open its folder", action: "open-worktree" };

/** Facts that apply whatever the verdict: the worktree's state and leftover locks. */
function background(f: CheckFacts): { details: string[]; actions: WorkerCheckAction[] } {
  const details: string[] = [];
  const actions: WorkerCheckAction[] = [];
  const wt = f.worktree;
  if (!wt.exists) details.push("The worker's folder is gone.");
  else {
    if (wt.lastCommitAt !== null) details.push(`Last commit ${ago(f.now - wt.lastCommitAt)} ago.`);
    else details.push("No commits on its branch yet.");
    if (wt.reportMtimeMs !== null) details.push(`It wrote its report ${ago(f.now - wt.reportMtimeMs)} ago.`);
    if (wt.uncommitted) details.push(`${plural(wt.uncommitted, "file")} changed but not committed yet.`);
  }
  for (const lock of f.locks) {
    const unityThere = f.processes.some((p) => p.name.toLowerCase() === "unity.exe" && p.place === lock.place);
    if (unityThere) continue;
    const where = lock.place === "integrate" ? "the merge copy" : "the worker's copy";
    if (lock.held) {
      details.push(
        `Something still holds Unity's lock file in ${where} (Temp/UnityLockfile), so the next Unity run there will think the editor is open and skip it.`,
      );
    } else {
      details.push(
        `A leftover Unity lock file is in ${where} from a run that didn't close cleanly. Nothing holds it, so ${PRODUCT_NAME} won't mistake it for an open editor; retrying the merge should be safe.`,
      );
    }
    if (lock.place === "integrate" && f.worker.state === "done" && !actions.some((a) => a.action === "retry-merge")) {
      actions.push({ label: "Retry the merge", action: "retry-merge" });
    }
  }
  return { details, actions };
}

/** The newest time anything visible happened. */
function lastActivity(f: CheckFacts): number | null {
  const times = [f.agentLog?.mtimeMs, f.worktree.lastCommitAt, f.worktree.reportMtimeMs, ...f.logs.map((l) => l.mtimeMs)].filter(
    (t): t is number => typeof t === "number",
  );
  return times.length ? Math.max(...times) : null;
}

export function decide(f: CheckFacts): WorkerCheckResult {
  const w = f.worker;
  const processes = withProblems(f);
  const bg = background(f);
  const last = lastActivity(f);
  const base = {
    workerId: w.id,
    slug: w.slug,
    checkedAt: new Date(f.now).toISOString(),
    lastActivityAt: last === null ? null : new Date(last).toISOString(),
    processes,
  };
  const result = (
    verdict: WorkerCheckResult["verdict"],
    headline: string,
    details: string[],
    actions: WorkerCheckAction[],
  ): WorkerCheckResult => {
    const all = [...actions];
    for (const a of bg.actions) if (!all.some((b) => b.action === a.action)) all.push(a);
    return { ...base, verdict, headline, details: [...details, ...bg.details], actions: all };
  };
  const ours = f.processes.filter(isOurUnity);
  const agentQuiet = f.agentLog ? f.now - f.agentLog.mtimeMs : null;
  const lastStep = f.agentLog?.lastStep ?? w.lastText;

  // 1. Blocked on a question.
  if (w.state === "blocked") {
    return result(
      "waiting-for-you",
      "Your worker has a question",
      [w.blockedQuestion ?? "It stopped to ask you something but didn't say what. Its report has the details."],
      [{ label: "Answer it", action: "answer-question" }],
    );
  }

  // crash-scan: a crash damaged some of its files. Only a real Blocked question (above) ranks higher. Skipped while
  // its Claude is visibly at work, since it may be rewriting them right now.
  const damaged = f.damaged ?? [];
  const busy = (w.state === "running" || w.state === "starting") && agentQuiet !== null && agentQuiet < AGENT_ACTIVE_MS;
  if (damaged.length && !busy && w.state !== "merged" && w.state !== "removed" && w.state !== "discarded") {
    return result(
      "waiting-for-you",
      damagedVerdict(damaged.length),
      [
        ...damaged.map((d) => `${d.path} is ${d.problem === "emptied" ? "now empty" : "full of null bytes"}${d.committed ? " (and committed)" : ""}.`),
        "It can't be merged until they're fixed.",
      ],
      [openFolder],
    );
  }

  // done-check: it wrote its report but didn't commit its work. A real Blocked question (above) still wins.
  if (w.state === "unfinished") {
    return result("stopped", UNFINISHED_VERDICT, w.lastText ? [`${w.lastText}.`] : [], [openFolder]);
  }

  // 2. Unity finished but didn't close.
  const stuck = processes.find((p) => p.problem);
  if (stuck) {
    const fact = f.processes.find((p) => p.pid === stuck.pid)!;
    if (fact.agent) {
      return result(
        "stalled",
        "The worker ended, but its Claude is still running.",
        [`${fact.role} (pid ${fact.pid}): ${stuck.problem}.`, "Stopping it doesn't change the worker's files or commits."],
        [{ label: "Stop stuck process", action: "stop-stuck-process", pid: fact.pid }, openLog],
      );
    }
    const log = logFor(fact, f.logs);
    const inMerge = fact.place === "integrate";
    return result(
      "stalled",
      inMerge ? "The merge is stuck: Unity finished but didn't close." : "The worker is stuck: Unity finished but didn't close.",
      [
        `${fact.role} (pid ${fact.pid}): ${stuck.problem}.`,
        ...(log ? logResult(log) : []),
        `Stopping it lets ${inMerge ? "the merge" : "the worker"} carry on with that result.`,
      ],
      [{ label: "Stop stuck process", action: "stop-stuck-process", pid: fact.pid }, openLog],
    );
  }

  // 3. A Unity run for this work, with its log written recently.
  const live = ours
    .map((p) => ({ p, log: logFor(p, f.logs) }))
    .sort((a, b) => (b.log?.mtimeMs ?? 0) - (a.log?.mtimeMs ?? 0));
  const active = live.find((x) => x.log && f.now - x.log.mtimeMs <= LOG_ACTIVE_MS);
  if (active) {
    const { p, log } = active;
    const started = clock(p.startedAt);
    const headline = `Running ${p.role.replace(/^Unity (PlayMode|EditMode) tests/, "$1 tests")}${
      started ? ` (started ${started}, log active ${ago(f.now - log!.mtimeMs)} ago)` : ` (log active ${ago(f.now - log!.mtimeMs)} ago)`
    }`;
    return result(p.place === "integrate" ? "merging" : "working", headline, [`Unity is pid ${p.pid}.`], [openLog]);
  }

  // worker-lifecycle: hand edits (manual edits: no agent) have their own states.
  const manual = manualVerdict(f);
  if (manual) return result(manual.verdict, manual.headline, manual.details, manual.actions);

  // worker-lifecycle: this worker's own merge holds the lock (wherever it was started).
  if (f.selfMerging && w.state === "done") {
    return result("merging", `Merging ${w.slug} into dev now`, ["The commander is testing the merge in a separate copy. dev only changes if the checks and tests pass."], []);
  }

  // 4. The worker's Claude is busy.
  if (w.state === "running" && agentQuiet !== null && agentQuiet <= AGENT_ACTIVE_MS) {
    return result(
      "working",
      "Your worker is busy",
      [lastStep ? `Last thing it did: ${lastStep}` : `Its log was written ${ago(agentQuiet)} ago.`],
      [openLog],
    );
  }

  // 5. Running, but silent for a long time and nothing else alive.
  if (w.state === "running" && (agentQuiet === null || agentQuiet >= AGENT_SILENT_MS) && ours.length === 0) {
    return result(
      "stalled",
      agentQuiet === null ? "Your worker hasn't logged anything" : `Your worker has been quiet for ${ago(agentQuiet)}`,
      [
        "Nothing else is running for it either, so it may be stuck waiting on something.",
        ...(lastStep ? [`Last thing it did: ${lastStep}`] : []),
        "Look at its log or folder to see where it stopped.",
      ],
      [openLog, openFolder],
    );
  }

  // A Unity run is alive but its log has gone quiet (not yet stuck).
  if (live.length > 0) {
    const { p, log } = live[0]!;
    return result(
      p.place === "integrate" ? "merging" : "working",
      `${p.role} is still running${log ? `, but its log has been quiet for ${ago(f.now - log.mtimeMs)}` : ""}`,
      ["Unity can go quiet while it imports or compiles. Check again in a few minutes."],
      [openLog],
    );
  }

  // 6. Finished or stopped.
  if (w.state === "done" || w.state === "merged" || w.state === "removed") {
    const headline =
      w.state === "done"
        ? f.otherMergeRunning
          ? f.mergingLabel
            ? `Your worker finished. ${f.mergingLabel} is merging; this one can merge after it.`
            : "Your worker finished. A merge is underway; this one can merge after it."
          : f.waveMerging
            ? "Your worker finished. The wave is merging, but nothing is running for it right now."
            : "Your worker finished and is ready to merge"
        : "Your worker finished and its work is merged";
    return result("done", headline, [], w.state === "done" ? [openFolder] : []);
  }
  // resume-workers: cut off by a crash or a closed app; its card has Resume.
  if (w.state === "failed" && w.lastText === WORKER_APP_CLOSED && f.worktree.exists) {
    return result("stopped", RESUME_VERDICT, [`Its last note: ${w.lastText}.`, "Its work so far is still in its folder. Resume picks up from there."], [openFolder]);
  }
  if (w.state === "failed") {
    return result("stopped", "Your worker stopped", [w.lastText ? `Its last words: ${w.lastText}` : "It didn't say why."], [openLog, openFolder]);
  }

  if (w.state === "running" && agentQuiet !== null) {
    return result(
      "unknown",
      `Your worker has been quiet for ${ago(agentQuiet)}`,
      ["That can be normal while it thinks or runs a long command. Check again in a few minutes.", ...(lastStep ? [`Last thing it did: ${lastStep}`] : [])],
      [openLog],
    );
  }
  return result(
    "unknown",
    w.state === "queued" ? "Your worker is waiting for a free slot" : w.state === "starting" ? "Your worker is starting" : "Couldn't tell what your worker is doing",
    [],
    [],
  );
}

/** worker-lifecycle: plain verdicts for a manual edit's states (editing by hand, then compile, then the test-merge). */
export function manualVerdict(
  f: CheckFacts,
): { verdict: WorkerCheckResult["verdict"]; headline: string; details: string[]; actions: WorkerCheckAction[] } | null {
  const w = f.worker;
  const note = w.lastText ? [w.lastText] : [];
  switch (w.state) {
    case "editing":
      return {
        verdict: "waiting-for-you",
        headline: "You're editing this by hand. Press Test my changes when you're ready.",
        details: [...note, `Nothing runs for it until you do: ${PRODUCT_NAME} then compiles your copy and tests the merge.`],
        actions: [openFolder],
      };
    case "compiling":
      return { verdict: "working", headline: `${PRODUCT_NAME} is compiling your copy.`, details: [`If it compiles, ${PRODUCT_NAME} tests the merge next.`], actions: [] };
    case "compile-failed": {
      const errors = f.logs.filter((l) => l.place === "worktree").reduce((n, l) => n + l.compileErrors, 0);
      return {
        verdict: "waiting-for-you",
        headline: "It didn't compile; open it in Code to fix the lines.",
        details: [
          ...(errors > 0 ? [`The log shows ${plural(errors, "compile error")}.`] : []),
          "Then press Test my changes again. dev hasn't changed.",
        ],
        actions: [],
      };
    }
    case "testing":
      return {
        verdict: "merging",
        headline: `${PRODUCT_NAME} is testing your change in the merge copy.`,
        details: ["It compiles the merged copy and runs the tests. dev only changes if they pass."],
        actions: [],
      };
    case "test-failed":
      return {
        verdict: "waiting-for-you",
        headline: "The tests didn't pass, so dev didn't change. Open it in Code to fix it, then press Test my changes again.",
        details: note,
        actions: [],
      };
    case "discarded":
      return { verdict: "stopped", headline: "You threw this away. Nothing changed in dev.", details: [], actions: [] };
    default:
      return null;
  }
}
