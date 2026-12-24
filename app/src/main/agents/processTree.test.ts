import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { killTree } from "./exec";
import { parsePs, ProcessTrees, stopOwnedTrees, type Proc, type TreeDeps } from "./processTree";
import { runAgent } from "./runAgent";
import { tempDir } from "./testkit";

const proc = (pid: number, ppid: number, pgid: number, started = "t0"): Proc => ({ pid, ppid, pgid, started });

/** A fake machine: processes only go away when a test removes them. */
function machine(procs: Proc[]) {
  const sent: [number, string][] = [];
  const timers: (() => void)[] = [];
  const m = { procs, sent, runTimers: () => timers.splice(0).forEach((f) => f()), slept: 0 };
  const deps: TreeDeps = {
    list: () => [...m.procs],
    signal: (pid, s) => void sent.push([pid, s]),
    later: (fn) => void timers.push(fn),
    sleep: () => void m.slept++,
    self: 1000,
  };
  return { ...m, m, trees: new ProcessTrees(deps) };
}
const fakeChild = (pid: number) => Object.assign(new EventEmitter(), { pid, exitCode: null as number | null, signalCode: null, stdout: null, stderr: null });
const asChild = (c: ReturnType<typeof fakeChild>): ChildProcess => c as unknown as ChildProcess;

describe("parsePs", () => {
  it("reads the columns and skips zombies", () => {
    const text = "  501     1   501 Ss   Thu Dec 24 10:02:00 2026    \n  502   501   501 Z    Thu Dec  4 10:02:01 2026\nnonsense\n";
    expect(parsePs(text)).toEqual([proc(501, 1, 501, "Thu Dec 24 10:02:00 2026")]);
  });
});

describe("ProcessTrees (fake processes)", () => {
  it("signals the group of a leader it started, and children in their own groups one by one", () => {
    const { trees, sent, m, runTimers } = machine([proc(20, 1000, 20), proc(21, 20, 20), proc(30, 21, 30), proc(99, 1, 99)]);
    trees.track(asChild(fakeChild(20)));
    trees.stop(20);
    expect(sent).toEqual([[-20, "SIGTERM"], [30, "SIGTERM"]]);
    sent.length = 0;
    m.procs = [proc(21, 1, 20), proc(30, 1, 30), proc(99, 1, 99)];
    runTimers();
    expect(sent).toEqual([[-20, "SIGKILL"], [30, "SIGKILL"]]);
  });

  it("sends no SIGKILL when everything ended in time", () => {
    const { trees, sent, m, runTimers } = machine([proc(20, 1000, 20)]);
    const c = fakeChild(20);
    trees.track(asChild(c));
    trees.stop(20);
    c.exitCode = 0;
    c.emit("close");
    m.procs = [];
    runTimers();
    expect(sent).toEqual([[-20, "SIGTERM"]]);
  });

  it("never signals a group for a pid it didn't start, even one that leads a group", () => {
    const { trees, sent, runTimers } = machine([proc(50, 1, 50), proc(51, 50, 50), proc(52, 1, 50)]);
    trees.stop(50);
    runTimers();
    // 52 shares the group but isn't its child: left alone.
    expect(sent).toEqual([[50, "SIGTERM"], [51, "SIGTERM"], [50, "SIGKILL"], [51, "SIGKILL"]]);
  });

  it("leaves a pid alone that was used again by another process during the grace period", () => {
    const { trees, sent, m, runTimers } = machine([proc(50, 1, 50)]);
    trees.stop(50);
    m.procs = [proc(50, 1, 50, "later")];
    runTimers();
    expect(sent).toEqual([[50, "SIGTERM"]]);
  });

  it("still stops the group when the leader has gone but a child holds its output open", () => {
    const { trees, sent } = machine([proc(21, 1, 20)]);
    const c = fakeChild(20);
    c.exitCode = 0;
    trees.track(asChild(c));
    trees.stop(20);
    expect(sent).toEqual([[-20, "SIGTERM"]]);
  });

  it("refuses pid 0, 1, negative pids and Loomwork itself", () => {
    const { trees, sent, runTimers } = machine([proc(1, 0, 1), proc(1000, 1, 1000)]);
    for (const pid of [0, 1, -5, 1.5, 1000]) trees.stop(pid);
    runTimers();
    expect(sent).toEqual([]);
  });

  it("quitting stops running trees and ones already stopping, and drops listeners so nothing is recorded", () => {
    const { trees, sent, m } = machine([proc(20, 1000, 20), proc(40, 1000, 40)]);
    const c = fakeChild(20);
    let heard = false;
    trees.track(asChild(c));
    c.on("close", () => (heard = true));
    trees.stop(40);
    sent.length = 0;
    trees.stopAllNow(200);
    expect(m.slept).toBe(2);
    expect(sent).toEqual([[-20, "SIGTERM"], [40, "SIGKILL"], [-20, "SIGKILL"]]);
    c.emit("close");
    expect(heard).toBe(false);
  });
});

// Real processes: a leader, a child in its group, and a grandchild in a group of its own that ignores SIGTERM.
const LEAF = `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log("up");`;
const PARENT = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const start = (detached) => { const c = spawn(process.execPath, ["-e", ${JSON.stringify(LEAF)}], { detached, stdio: ["ignore", "pipe", "inherit"] }); return new Promise((r) => c.stdout.once("data", () => r(c.pid))); };
Promise.all([start(false), start(true)]).then((kids) => writeFileSync(process.env.PIDS, JSON.stringify([process.pid, ...kids])));
setInterval(() => {}, 1000);
`;
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return !/^Z/.test(readStat(pid));
};
const readStat = (pid: number): string => {
  // An ended process stays listed as a zombie until its parent collects it.
  return spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim() || "Z";
};
async function until(ok: () => boolean, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; !ok(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe.skipIf(process.platform === "win32")("real process trees", () => {
  const started: number[] = [];
  afterEach(() => {
    for (const pid of started.splice(0)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  });

  async function startAgentTree() {
    const dir = tempDir();
    const script = join(dir, "parent.cjs");
    const pidsFile = join(dir, "pids.json");
    writeFileSync(script, PARENT);
    const h = runAgent({ claude: { path: process.execPath, prefixArgs: [script], env: { PIDS: pidsFile } }, prompt: "x", cwd: dir, logsDir: join(dir, "logs") });
    await until(() => existsSync(pidsFile) && readFileSync(pidsFile, "utf8").endsWith("]"));
    const pids = JSON.parse(readFileSync(pidsFile, "utf8")) as number[];
    started.push(...pids);
    expect(pids).toHaveLength(3);
    expect(pids.every(alive)).toBe(true);
    return { h, pids };
  }

  it("cancelling an agent ends its child and grandchild, even ones that ignore SIGTERM", async () => {
    const { h, pids } = await startAgentTree();
    h.cancel();
    expect(await h.done).toMatchObject({ cancelled: true, isError: true });
    await until(() => !pids.some(alive));
  });

  it("quitting ends every tree before it returns", async () => {
    const { h, pids } = await startAgentTree();
    let ended = false;
    void h.done.then(() => (ended = true));
    stopOwnedTrees();
    await until(() => !pids.some(alive), 2_000);
    await new Promise((r) => setTimeout(r, 200));
    expect(ended).toBe(false); // the run isn't reported as failed
  });

  it("killTree on a process it didn't start stops that tree and nothing else in its group", async () => {
    const spawnLeaf = (): ChildProcess => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const target = spawnLeaf();
    const bystander = spawnLeaf(); // same process group as this test
    started.push(target.pid!, bystander.pid!);
    killTree(target.pid, () => {});
    await until(() => !alive(target.pid!));
    expect(alive(bystander.pid!)).toBe(true);
  });
});
