// Stopping whole process trees on a Mac. Windows uses `taskkill /T`; here every agent run is started as the leader of its
// own process group (`detached: true`), and stopping it signals the group.
// Rules:
// - a group is only ever signalled when we started its leader ourselves and it is still that same group;
// - any other process (the worker check stops ones it found) is stopped one by one with its children, never by group;
// - children in groups of their own (a shell Claude started for a command) are found through their parents;
// - before the final SIGKILL each process must still be the one we saw first (same pid and start time).
import { spawnSync, type ChildProcess } from "node:child_process";

export interface Proc {
  pid: number;
  ppid: number;
  pgid: number;
  /** When it started, as ps prints it. With the pid, this names one process even if the pid is used again. */
  started: string;
}

export interface TreeDeps {
  /** Every live process, or [] when they can't be listed. */
  list(): Proc[];
  signal(pid: number, signal: NodeJS.Signals): void;
  later(fn: () => void, ms: number): void;
  /** Blocks. Only used while quitting. */
  sleep(ms: number): void;
  self: number;
}

/** How long a process gets between SIGTERM and SIGKILL. */
export const STOP_GRACE_MS = 3_000;
export const QUIT_GRACE_MS = 1_500;
const QUIT_POLL_MS = 100;

/** Parses `ps` rows of pid, ppid, pgid, stat, lstart. Zombies are left out: they have already ended. */
export function parsePs(text: string): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/.exec(line);
    if (m && !m[4]!.startsWith("Z")) out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), started: m[5]! });
  }
  return out;
}

/** One -o per column: in the Mac's ps, everything after "=" is the column's title, commas included. */
const PS_ARGS = ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "stat=", "-o", "lstart="];

const realDeps: TreeDeps = {
  list() {
    const r = spawnSync("/bin/ps", PS_ARGS, { encoding: "utf8", timeout: 2_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } });
    return r.status === 0 ? parsePs(r.stdout) : [];
  },
  signal(pid, signal) {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone, or not ours to signal
    }
  },
  later: (fn, ms) => void setTimeout(fn, ms),
  sleep: (ms) => void spawnSync("/bin/sleep", [String(ms / 1000)]),
  self: process.pid,
};

interface Stop {
  root: number;
  /** We started `root` as a group leader. */
  group: boolean;
  members: Proc[];
}

const same = (a: Proc, b: Proc): boolean => a.pid === b.pid && a.started === b.started;

/** The processes in `roots` and everything below them. */
function withDescendants(procs: Proc[], roots: Proc[]): Proc[] {
  const seen = new Map(roots.map((p) => [p.pid, p]));
  const queue = [...roots];
  for (let cur = queue.shift(); cur; cur = queue.shift()) {
    for (const p of procs) {
      if (p.ppid !== cur.pid || seen.has(p.pid)) continue;
      seen.set(p.pid, p);
      queue.push(p);
    }
  }
  return [...seen.values()];
}

export class ProcessTrees {
  /** Children we started as group leaders, by pid, until their output closes (a grandchild can outlive its leader). */
  private readonly leaders = new Map<number, ChildProcess>();
  /** Asked to end, not yet confirmed gone. */
  private readonly stopping = new Set<Stop>();

  constructor(private readonly deps: TreeDeps = realDeps) {}

  /** Remembers a child spawned with `detached: true`. */
  track(child: ChildProcess): void {
    const pid = child.pid;
    if (pid === undefined) return;
    this.leaders.set(pid, child);
    child.once("close", () => {
      if (this.leaders.get(pid) === child) this.leaders.delete(pid);
    });
  }

  /** Whether `pid` is a running child we started as a group leader. */
  owns(pid: number): boolean {
    const child = this.leaders.get(pid);
    return !!child && child.exitCode === null && child.signalCode === null;
  }

  /** SIGTERM to the whole tree now, SIGKILL to whatever is left after the grace period. */
  stop(pid: number, graceMs = STOP_GRACE_MS): void {
    const s = this.begin(pid, this.deps.list());
    if (s) this.deps.later(() => this.finish(s), graceMs);
  }

  /**
   * Quitting: ends every tree we started, blocking until they're gone. It blocks on purpose: nothing else runs in between,
   * so a stopped worker isn't recorded as failed, and the next launch offers to resume it (as on Windows, where the
   * system ends our children after the app has gone).
   */
  stopAllNow(graceMs = QUIT_GRACE_MS): void {
    if (this.leaders.size === 0 && this.stopping.size === 0) return;
    for (const child of this.leaders.values()) {
      // Nothing may react to these exits: the store is already closed.
      for (const e of [child, child.stdout, child.stderr]) e?.removeAllListeners();
      child.on("error", () => {});
    }
    const procs = this.deps.list();
    for (const pid of [...this.leaders.keys()]) this.begin(pid, procs);
    for (let waited = 0; waited < graceMs && this.anyLeft(); waited += QUIT_POLL_MS) this.deps.sleep(QUIT_POLL_MS);
    for (const s of [...this.stopping]) this.finish(s);
    this.leaders.clear();
  }

  private anyLeft(): boolean {
    const now = this.deps.list();
    if (now.length === 0) return true; // can't tell: wait the full grace period
    return [...this.stopping].some((s) => this.survivors(s, now).length > 0);
  }

  private begin(pid: number, procs: Proc[]): Stop | null {
    if (!Number.isInteger(pid) || pid <= 1 || pid === this.deps.self) return null;
    // A leader that has exited leaves its group behind while any member lives, and its pid can't be used again until then.
    // A live process with that pid would be someone else's.
    const orphaned = this.leaders.has(pid) && procs.some((p) => p.pgid === pid) && !procs.some((p) => p.pid === pid);
    const group = this.owns(pid) || orphaned;
    const roots = procs.filter((p) => p.pid === pid || (group && p.pgid === pid));
    const members = withDescendants(procs, roots).filter((p) => p.pid > 1 && p.pid !== this.deps.self);
    const s: Stop = { root: pid, group, members };
    this.stopping.add(s);
    if (group) this.deps.signal(-pid, "SIGTERM");
    for (const p of members) if (!group || p.pgid !== pid) this.deps.signal(p.pid, "SIGTERM");
    // Not listed at all: ps failed (try the one pid we were given), or it had already ended (nothing to do).
    if (!group && procs.length === 0) this.deps.signal(pid, "SIGTERM");
    return s;
  }

  private survivors(s: Stop, now: Proc[]): Proc[] {
    return now.filter((p) => s.members.some((m) => same(m, p)));
  }

  private finish(s: Stop): void {
    this.stopping.delete(s);
    const now = this.deps.list();
    const left = this.survivors(s, now);
    // The group is still ours if its leader is still our child, or a process we saw in it is still there.
    const groupIsOurs = s.group && (this.owns(s.root) || left.some((p) => p.pgid === s.root));
    if (groupIsOurs) this.deps.signal(-s.root, "SIGKILL");
    for (const p of withDescendants(now, left)) {
      if (p.pid > 1 && p.pid !== this.deps.self && !(groupIsOurs && p.pgid === s.root)) this.deps.signal(p.pid, "SIGKILL");
    }
  }
}

/** The app's trees. */
export const processTrees = new ProcessTrees();

/** Spread into spawn options to start a child as its own group leader (nothing on Windows). Pass the child to `ownTree`. */
export const TREE_SPAWN: { detached?: true } = process.platform === "win32" ? {} : { detached: true };

/** Call right after spawning with TREE_SPAWN: killTree and quitting then stop the child's whole group. */
export function ownTree(child: ChildProcess): void {
  if (process.platform !== "win32") processTrees.track(child);
}

/** Quitting: stops every agent run still going. Does nothing on Windows, where the system ends them with the app. */
export function stopOwnedTrees(): void {
  if (process.platform !== "win32") processTrees.stopAllNow();
}
