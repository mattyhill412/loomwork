// "Check on worker": gathers facts about a worker and its merge (read-only, no Claude call) and explains them.
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { WorkerView } from "@shared/wave";
import type { WorkerCheckResult } from "@shared/wave6";
import type { DamagedFile } from "@shared/wave11"; // crash-scan
import { PRODUCT_NAME } from "@shared/wave14"; // project-contract
import { isEditorOpen, lockfilePath } from "../engines/unity/lock";
import { parseNUnitXml } from "../engines/unity/parse";
import { UNITY_LOG_NAME } from "../engines/unity/leftovers"; // project-contract
import { isCommanderRun, isWorkerRun, parseUnityCommandLine, samePath, unityRole, type ProcessLister, type ProcessPlace, type RawProcess } from "./processes";
import { countCompileErrors, decide, isOurs, logSaysQuit, type CheckFacts, type LockFact, type ProcessFact, type UnityLogFact } from "./verdict";

/** What the check needs from git, so tests can run against temp repos or fakes. */
export interface GitLike {
  exec(args: string[]): Promise<{ code: number | null; stdout: string }>;
}

export interface WorkerCheckDeps {
  getWorker: (id: number) => WorkerView | undefined;
  /** The project's main checkout (the user's own editor works there). */
  projectPath: (projectId: string) => string | undefined;
  waveStatus: (projectId: string, waveN: number) => string | undefined;
  /** Worktrees and the commander's `<worktreeRoot>/<project id>/_integrate` live here. */
  worktreeRoot: string;
  /** `<userData>/agent-logs`: each agent run writes `<runId>.jsonl` there. */
  logsDir: string;
  git: (path: string) => GitLike;
  listProcesses: ProcessLister;
  /** Kills a process and its children (agents/exec killTree in the app). */
  killTree: (pid: number) => void | Promise<void>;
  /** Opens a file or folder with the system (shell.openPath in the app). Resolves "" on success, else an error text. */
  openPath: (path: string) => Promise<string>;
  /** Default: isEditorOpen, except on a Mac, where it can't tell and lock files aren't reported. */
  isLockHeld?: (projectPath: string) => boolean;
  /** mac-core: whether this app session started `pid` as an agent run. */
  startedHere?: (pid: number) => boolean;
  platform?: NodeJS.Platform;
  now?: () => number;
  /** merge-status: the commander's per-project merge lock (absent = unknown, treated as not running). */
  mergeStatus?: (projectId: string) => { running: boolean; workerId?: number; label?: string };
  /** crash-scan: the files a crash damaged in a worktree (absent = not checked). */
  scanDamage?: (worktree: string) => Promise<DamagedFile[]>;
}

export class WorkerCheckRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerCheckRefusedError";
  }
}

export interface WorkerCheckService {
  check(workerId: number): Promise<WorkerCheckResult>;
  stopStuck(workerId: number, pid: number): Promise<void>;
  open(workerId: number, target: "log" | "worktree"): Promise<void>;
  /** The raw facts behind a check (for tests and debugging). */
  facts(workerId: number): Promise<CheckFacts>;
}

const TAIL_BYTES = 16 * 1024;
const HEAD_BYTES = 16 * 1024;
const MAX_AGENT_LOGS = 60;

/** Reads up to `bytes` from the start or end of a file. Never throws. */
function readSlice(path: string, bytes: number, fromEnd: boolean): string {
  try {
    const size = statSync(path).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    const fd = openSync(path, "r");
    try {
      readSync(fd, buf, 0, len, fromEnd ? size - len : 0);
    } finally {
      closeSync(fd);
    }
    return buf.toString("utf8");
  } catch {
    return "";
  }
}

const mtime = async (p: string): Promise<number | null> => {
  try {
    return (await stat(p)).mtimeMs;
  } catch {
    return null;
  }
};

/** The `cwd` from a stream-json transcript's init event, if it's in the first lines. */
export function transcriptCwd(head: string): string | null {
  for (const line of head.split("\n")) {
    if (!line.includes('"init"')) continue;
    try {
      const o = JSON.parse(line) as { type?: string; subtype?: string; cwd?: unknown };
      if (o.type === "system" && o.subtype === "init" && typeof o.cwd === "string") return o.cwd;
    } catch {
      // A cut-off line at the end of the head.
    }
  }
  return null;
}

const short = (s: string, n = 120): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The last tool call or text in a transcript tail, in plain words, e.g. "Edit Assets/Crab.cs". */
export function lastStep(tail: string): string | undefined {
  const lines = tail.split("\n").reverse();
  for (const line of lines) {
    if (!line.includes('"assistant"')) continue;
    try {
      const o = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
      if (o.type !== "assistant" || !Array.isArray(o.message?.content)) continue;
      const parts = [...(o.message!.content as Record<string, unknown>[])].reverse();
      for (const c of parts) {
        if (c["type"] === "tool_use") {
          const input = (c["input"] ?? {}) as Record<string, unknown>;
          const arg = input["file_path"] ?? input["command"] ?? input["pattern"] ?? input["description"];
          return short(`${String(c["name"])}${typeof arg === "string" ? ` ${arg}` : ""}`);
        }
        if (c["type"] === "text" && typeof c["text"] === "string" && c["text"].trim()) return short(c["text"].trim());
      }
    } catch {
      // Partial first line of the tail.
    }
  }
  return undefined;
}

/** Finds the worker's newest agent transcript by matching the init event's cwd to its worktree. */
export async function findAgentLog(logsDir: string, worktree: string): Promise<{ path: string; mtimeMs: number } | null> {
  let names: string[];
  try {
    names = (await readdir(logsDir)).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return null;
  }
  const withTimes = (
    await Promise.all(names.map(async (n) => ({ path: join(logsDir, n), mtimeMs: await mtime(join(logsDir, n)) })))
  )
    .filter((x): x is { path: string; mtimeMs: number } => x.mtimeMs !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_AGENT_LOGS);
  for (const x of withTimes) if (samePath(transcriptCwd(readSlice(x.path, HEAD_BYTES, false)), worktree)) return x;
  return null;
}

/** Loomwork's Unity logs (`Logs/loomwork-*.log`, and 0.9.5's `Logs/greenlight-*.log`) in one project folder. */
export async function unityLogs(projectPath: string, place: ProcessPlace): Promise<UnityLogFact[]> {
  const dir = join(projectPath, "Logs");
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => UNITY_LOG_NAME.test(n)); // project-contract: new and old names
  } catch {
    return [];
  }
  const out: UnityLogFact[] = [];
  for (const n of names) {
    const path = join(dir, n);
    const m = await mtime(path);
    if (m === null) continue;
    const tail = readSlice(path, TAIL_BYTES, true);
    const fact: UnityLogFact = { path, place, mtimeMs: m, tail, quitInvoked: logSaysQuit(tail), compileErrors: countCompileErrors(tail) };
    const xml = join(dirname(path), basename(path).replace(/\.log$/i, ".xml"));
    if (existsSync(xml)) {
      const r = parseNUnitXml(await readFile(xml, "utf8").catch(() => ""));
      fact.tests = r ? { total: r.total, passed: r.passed, failed: r.failed, skipped: r.skipped } : null;
    }
    out.push(fact);
  }
  return out;
}

export function createWorkerCheck(deps: WorkerCheckDeps): WorkerCheckService {
  const now = deps.now ?? Date.now;
  const lockHeld = deps.isLockHeld ?? isEditorOpen;
  const canReadLocks = deps.isLockHeld !== undefined || (deps.platform ?? process.platform) !== "darwin";

  const worker = (id: number): WorkerView => {
    if (typeof id !== "number" || !Number.isInteger(id)) throw new WorkerCheckRefusedError("Check on worker needs a worker id.");
    const w = deps.getWorker(id);
    if (!w) throw new WorkerCheckRefusedError(`Worker ${id} not found.`);
    return w;
  };
  const integratePath = (w: WorkerView): string => join(deps.worktreeRoot, w.projectId, "_integrate");

  async function worktreeFacts(wt: string): Promise<CheckFacts["worktree"]> {
    if (!wt || !existsSync(wt)) return { exists: false, lastCommitAt: null, reportMtimeMs: null, uncommitted: null };
    const g = deps.git(wt);
    const [log, status, report] = await Promise.all([
      g.exec(["log", "-1", "--format=%cI"]).catch(() => null),
      g.exec(["status", "--porcelain"]).catch(() => null),
      mtime(join(wt, ".task", "REPORT.md")),
    ]);
    const iso = log && log.code === 0 ? log.stdout.trim() : "";
    const when = iso ? Date.parse(iso) : NaN;
    return {
      exists: true,
      lastCommitAt: Number.isNaN(when) ? null : when,
      reportMtimeMs: report,
      uncommitted:
        status && status.code === 0
          ? status.stdout.split("\n").filter((l) => l.trim() && !/^\?\? \.task\//.test(l)).length
          : null,
    };
  }

  const otherMergeRunning = (w: WorkerView): boolean => {
    const m = deps.mergeStatus?.(w.projectId);
    return !!m?.running && m.workerId !== w.id;
  };

  /** worker-lifecycle: who holds the merge lock, by name (MergeStatus.label, else the merging worker's slug). */
  const mergeNames = (w: WorkerView): { mergingLabel?: string; selfMerging?: true } => {
    const m = deps.mergeStatus?.(w.projectId);
    if (!m?.running) return {};
    if (m.workerId === w.id) return { selfMerging: true };
    const label = m.label ?? (m.workerId !== undefined ? deps.getWorker(m.workerId)?.slug : undefined);
    return label ? { mergingLabel: label } : {};
  };

  async function facts(workerId: number): Promise<CheckFacts> {
    const w = worker(workerId);
    const integrate = integratePath(w);
    const mainPath = deps.projectPath(w.projectId);
    const waveMerging = w.waveN !== null && deps.waveStatus(w.projectId, w.waveN) === "merging";
    // The merge copy is shared by the project's workers: look at it while the wave merges or this worker waits to.
    const withMerge = waveMerging || w.state === "done" || w.state === "testing"; // testing: a manual edit's test-merge (worker-lifecycle)

    const place = (projectPath: string | null): ProcessPlace =>
      samePath(projectPath, w.worktree) ? "worktree" : samePath(projectPath, integrate) ? "integrate" : samePath(projectPath, mainPath) ? "main" : "other";

    const scanDamage = deps.scanDamage;
    const damageScan = scanDamage && w.worktree && existsSync(w.worktree) ? scanDamage(w.worktree).catch((): DamagedFile[] => []) : Promise.resolve([]); // crash-scan
    const [agentLog, wt, wtLogs, mergeLogs, raw, damaged] = await Promise.all([
      findAgentLog(deps.logsDir, w.worktree),
      worktreeFacts(w.worktree),
      w.worktree ? unityLogs(w.worktree, "worktree") : Promise.resolve([]),
      withMerge ? unityLogs(integrate, "integrate") : Promise.resolve([]),
      deps.listProcesses().catch((): RawProcess[] => []),
      damageScan,
    ]);

    const processes: ProcessFact[] = [];
    for (const p of raw) {
      // mac-core: the worker's own Claude, by the folder it works in. A claude the user opened there themselves is left out.
      if (p.cwd !== undefined) {
        const cmd = p.commandLine ?? "";
        if (samePath(p.cwd, w.worktree) && !isCommanderRun(cmd) && (deps.startedHere?.(p.pid) || isWorkerRun(cmd))) {
          processes.push({ name: p.name, pid: p.pid, startedAt: p.startedAt, place: "worktree", projectPath: p.cwd, logFile: null, batchmode: false, kind: "claude", role: "The worker's Claude", agent: true });
        }
        continue;
      }
      if (p.name.toLowerCase() !== "unity.exe" || !p.commandLine) continue;
      const u = parseUnityCommandLine(p.commandLine);
      const where = place(u.projectPath);
      if (where === "worktree" || (where === "integrate" && withMerge)) {
        processes.push({ name: p.name, pid: p.pid, startedAt: p.startedAt, place: where, ...u, role: unityRole(u.kind, where) });
      }
    }

    const locks: LockFact[] = [];
    const lockAt = (path: string, where: "worktree" | "integrate"): void => {
      if (canReadLocks && path && existsSync(lockfilePath(path))) locks.push({ place: where, path: lockfilePath(path), held: lockHeld(path) });
    };
    lockAt(w.worktree, "worktree");
    if (withMerge) lockAt(integrate, "integrate");

    const fullAgent = agentLog ? { ...agentLog, lastStep: lastStep(readSlice(agentLog.path, TAIL_BYTES, true)) } : null;
    if (fullAgent && fullAgent.lastStep === undefined) delete fullAgent.lastStep;

    return {
      now: now(),
      worker: {
        id: w.id,
        slug: w.slug,
        state: w.state,
        startedAt: w.startedAt,
        finishedAt: w.finishedAt,
        worktree: w.worktree,
        ...(w.blockedQuestion ? { blockedQuestion: w.blockedQuestion } : {}),
        ...(w.lastText ? { lastText: w.lastText } : {}),
      },
      agentLog: fullAgent,
      worktree: wt,
      waveMerging,
      ...(otherMergeRunning(w) ? { otherMergeRunning: true } : {}),
      ...mergeNames(w),
      logs: [...wtLogs, ...mergeLogs],
      processes,
      locks,
      ...(damaged.length ? { damaged } : {}), // crash-scan
    };
  }

  return {
    facts,
    async check(workerId) {
      return decide(await facts(workerId));
    },

    async stopStuck(workerId, pid) {
      if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) throw new WorkerCheckRefusedError("That isn't a process id.");
      const f = await facts(workerId);
      const result = decide(f);
      const fact = f.processes.find((p) => p.pid === pid);
      const listed = result.processes.find((p) => p.pid === pid);
      if (!fact || !listed) {
        throw new WorkerCheckRefusedError(`Process ${pid} isn't one ${PRODUCT_NAME} started for this worker or its merge, so it was left alone.`);
      }
      const w = worker(workerId);
      if (!isOurs(fact) || samePath(fact.projectPath, deps.projectPath(w.projectId))) {
        throw new WorkerCheckRefusedError(`Process ${pid} is a Unity Editor you opened, so it was left alone.`);
      }
      if (!listed.problem) throw new WorkerCheckRefusedError(`Process ${pid} doesn't look stuck any more, so it was left alone. Check again.`);
      await deps.killTree(pid);
    },

    async open(workerId, target) {
      const w = worker(workerId);
      let path: string | null = null;
      if (target === "worktree") path = w.worktree && existsSync(w.worktree) ? w.worktree : null;
      else if (target === "log") {
        const f = await facts(workerId);
        const result = decide(f);
        const stuck = result.processes.find((p) => p.problem) ?? result.processes[0];
        const proc = stuck ? f.processes.find((p) => p.pid === stuck.pid) : undefined;
        const unityLog = proc ? (proc.logFile && existsSync(proc.logFile) ? proc.logFile : f.logs.find((l) => l.place === proc.place)?.path) : undefined;
        path = unityLog ?? f.agentLog?.path ?? [...f.logs].sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.path ?? null;
      } else throw new WorkerCheckRefusedError("Open what? Use the log or the folder.");
      if (!path) throw new WorkerCheckRefusedError(target === "log" ? "No log found for this worker yet." : "The worker's folder is gone.");
      const err = await deps.openPath(path);
      if (err) throw new Error(err);
    },
  };
}
