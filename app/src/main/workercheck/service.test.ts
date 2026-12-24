import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerView } from "@shared/wave";
import { WorkerCheckChannels, WorkerCheckOpenChannels } from "@shared/wave6";
import { parseProcessJson, parseUnityCommandLine, splitCommandLine, type RawProcess } from "./processes";
import { createWorkerCheck, lastStep, registerWorkerCheckIpc, WorkerCheckRefusedError, type WorkerCheckDeps } from "./index";
import { WAVE28_TAIL } from "./fixtures";

const MIN = 60_000;
let root: string;
let now: number;
let wt: string;
let integrate: string;
let mainPath: string;
let logsDir: string;

const view = (over: Partial<WorkerView> = {}): WorkerView => ({
  id: 7,
  projectId: "p1",
  waveN: 28,
  slug: "greenhouse",
  branch: "task/greenhouse",
  worktree: wt,
  state: "done",
  bump: "minor",
  why: null,
  startedAt: null,
  finishedAt: null,
  ...over,
});

const touch = (path: string, ms: number): void => utimesSync(path, new Date(ms), new Date(ms));
const write = (path: string, text: string, ms: number): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  touch(path, ms);
};

const unityCmd = (project: string, extra: string): string =>
  `"C:\\Program Files\\Unity\\Hub\\Editor\\6000.0.32f1\\Editor\\Unity.exe" -batchmode -nographics -projectPath "${project}" ${extra}`;

function make(over: Partial<WorkerCheckDeps> & { procs?: RawProcess[]; worker?: Partial<WorkerView>; wave?: string } = {}) {
  const kill = vi.fn();
  const openPath = vi.fn().mockResolvedValue("");
  const service = createWorkerCheck({
    getWorker: (id) => (id === 7 ? view(over.worker) : undefined),
    projectPath: () => mainPath,
    waveStatus: () => over.wave ?? "merging",
    worktreeRoot: root,
    logsDir,
    git: () => ({
      exec: async (args) =>
        args[0] === "log" ? { code: 0, stdout: new Date(now - 30 * MIN).toISOString() + "\n" } : { code: 0, stdout: " M Assets/Frog.cs\n?? .task/\n" },
    }),
    listProcesses: async () => over.procs ?? [],
    killTree: kill,
    openPath,
    isLockHeld: () => false,
    now: () => now,
    ...over,
  });
  return { service, kill, openPath };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gl-workercheck-"));
  now = Date.now();
  wt = join(root, "orchard", "greenhouse");
  integrate = join(root, "p1", "_integrate");
  mainPath = join(root, "main", "orchard");
  logsDir = join(root, "agent-logs");
  mkdirSync(join(wt, ".task"), { recursive: true });
  mkdirSync(join(integrate, "Logs"), { recursive: true });
  mkdirSync(logsDir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The wave 28 scene: the PlayMode run in the merge copy said it quit 24 min ago and is still alive. */
function wave28(): RawProcess[] {
  const logPath = join(integrate, "Logs", "loomwork-tests-PlayMode.log");
  write(logPath, `lots of output\n${WAVE28_TAIL}`, now - 24 * MIN);
  write(
    join(integrate, "Logs", "loomwork-tests-PlayMode.xml"),
    '<test-run id="2" testcasecount="41" result="Passed" total="41" passed="41" failed="0" inconclusive="0" skipped="0"></test-run>',
    now - 24 * MIN,
  );
  return [
    {
      pid: 37356,
      parentPid: 1,
      name: "Unity.exe",
      startedAt: new Date(now - 25 * MIN).toISOString(),
      commandLine: unityCmd(integrate, `-logFile "${logPath}" -runTests -testPlatform PlayMode -testResults "${join(integrate, "Logs", "loomwork-tests-PlayMode.xml")}"`),
    },
    { pid: 500, parentPid: 1, name: "Unity.exe", startedAt: null, commandLine: `"C:\\Unity\\Unity.exe" -projectPath "${mainPath}"` },
    { pid: 600, parentPid: 1, name: "Unity.exe", startedAt: null, commandLine: unityCmd(join(root, "p2", "_integrate"), "-quit") },
  ];
}

describe("fact gathering", () => {
  it("merge-status: notes another worker's merge holding the lock, but not this worker's own", async () => {
    expect((await make({ wave: "running" }).service.facts(7)).otherMergeRunning).toBeUndefined();
    const other = await make({ wave: "running", mergeStatus: () => ({ running: true, workerId: 8 }) }).service.facts(7);
    expect(other.otherMergeRunning).toBe(true);
    const own = await make({ wave: "running", mergeStatus: () => ({ running: true, workerId: 7 }) }).service.facts(7);
    expect(own.otherMergeRunning).toBeUndefined();
    const none = await make({ wave: "running", mergeStatus: () => ({ running: false }) }).service.facts(7);
    expect(none.otherMergeRunning).toBeUndefined();
  });

  it("worker-lifecycle: names the merging worker from the merge status alone (as after a reload)", async () => {
    const labelled = await make({ wave: "running", mergeStatus: () => ({ running: true, workerId: 8, label: "frog-boss" }) }).service.facts(7);
    expect(labelled.mergingLabel).toBe("frog-boss");
    const own = await make({ wave: "running", mergeStatus: () => ({ running: true, workerId: 7, label: "greenhouse" }) }).service.facts(7);
    expect(own.selfMerging).toBe(true);
    expect(own.mergingLabel).toBeUndefined();
    const r = await make({ wave: "running", mergeStatus: () => ({ running: true, workerId: 8, label: "frog-boss" }) }).service.check(7);
    expect(r.headline).toBe("Your worker finished. frog-boss is merging; this one can merge after it.");
  });

  it("finds the worker's agent log, report, commits and the stuck merge (wave 28)", async () => {
    write(join(logsDir, "other.jsonl"), JSON.stringify({ type: "system", subtype: "init", cwd: join(root, "else") }) + "\n", now - MIN);
    write(
      join(logsDir, "mine.jsonl"),
      [
        JSON.stringify({ type: "system", subtype: "init", cwd: wt }),
        JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: ".task/REPORT.md" } }] } }),
      ].join("\n") + "\n",
      now - 26 * MIN,
    );
    write(join(wt, ".task", "REPORT.md"), "# Report", now - 26 * MIN);
    const { service } = make({ procs: wave28() });

    const f = await service.facts(7);
    expect(f.agentLog?.path).toBe(join(logsDir, "mine.jsonl"));
    expect(f.agentLog?.lastStep).toBe("Write .task/REPORT.md");
    expect(f.worktree).toEqual({ exists: true, lastCommitAt: Date.parse(new Date(now - 30 * MIN).toISOString()), reportMtimeMs: expect.any(Number), uncommitted: 1 });
    expect(f.waveMerging).toBe(true);
    expect(f.processes.map((p) => [p.pid, p.place, p.role])).toEqual([[37356, "integrate", "Unity PlayMode tests in the merge copy"]]);
    expect(f.logs[0]!.tests).toEqual({ total: 41, passed: 41, failed: 0, skipped: 0 });

    const r = await service.check(7);
    expect(r.verdict).toBe("stalled");
    expect(r.headline).toBe("The merge is stuck: Unity finished but didn't close.");
    expect(r.actions[0]).toEqual({ label: "Stop stuck process", action: "stop-stuck-process", pid: 37356 });
    expect(r.processes[0]!.problem).toMatch(/quitting 24 min ago/);
    expect(r.details.join("\n")).toMatch(/all 41 passed/);
  });

  it("reports a leftover lock in the merge copy when no Unity has it", async () => {
    write(join(integrate, "Temp", "UnityLockfile"), "", now - 60 * MIN);
    const { service } = make();
    const r = await service.check(7);
    expect(r.actions.some((a) => a.action === "retry-merge")).toBe(true);
    expect(r.details.join("\n")).toMatch(/leftover Unity lock file/);
  });

  it("skips the merge copy when the wave isn't merging and the worker is still running", async () => {
    const { service } = make({ procs: wave28(), worker: { state: "running" }, wave: "running" });
    const f = await service.facts(7);
    expect(f.processes).toEqual([]);
    expect(f.logs).toEqual([]);
  });

  it("copes with a missing worktree and no logs", async () => {
    rmSync(wt, { recursive: true, force: true });
    const { service } = make({ worker: { state: "failed", lastText: "app closed while running" } });
    const r = await service.check(7);
    expect(r.verdict).toBe("stopped");
    expect(r.details).toContain("The worker's folder is gone.");
  });

  it("refuses an unknown worker", async () => {
    await expect(make().service.check(99)).rejects.toBeInstanceOf(WorkerCheckRefusedError);
  });
});

describe("workersStopStuck", () => {
  it("stops the stuck merge Unity", async () => {
    const { service, kill } = make({ procs: wave28() });
    await service.stopStuck(7, 37356);
    expect(kill).toHaveBeenCalledWith(37356);
  });

  it("refuses an unlisted pid", async () => {
    const { service, kill } = make({ procs: wave28() });
    await expect(service.stopStuck(7, 4242)).rejects.toThrow(/isn't one Loomwork started/);
    expect(kill).not.toHaveBeenCalled();
  });

  it("refuses the user's main editor", async () => {
    const { service, kill } = make({ procs: wave28() });
    await expect(service.stopStuck(7, 500)).rejects.toThrow(/left alone/);
    expect(kill).not.toHaveBeenCalled();
  });

  it("refuses a Unity editor opened on the worker's own copy", async () => {
    const procs: RawProcess[] = [{ pid: 800, parentPid: 1, name: "Unity.exe", startedAt: null, commandLine: `"C:\\Unity\\Unity.exe" -projectPath "${wt}"` }];
    write(join(wt, "Logs", "loomwork-check.log"), WAVE28_TAIL, now - 24 * MIN);
    const { service, kill } = make({ procs });
    await expect(service.stopStuck(7, 800)).rejects.toThrow(/Unity Editor you opened/);
    expect(kill).not.toHaveBeenCalled();
  });

  it("refuses another project's merge", async () => {
    const { service, kill } = make({ procs: wave28() });
    await expect(service.stopStuck(7, 600)).rejects.toThrow(/left alone/);
    expect(kill).not.toHaveBeenCalled();
  });

  it("refuses a healthy process (no problem set)", async () => {
    const procs = wave28();
    touch(join(integrate, "Logs", "loomwork-tests-PlayMode.log"), now - 30_000);
    const { service, kill } = make({ procs });
    await expect(service.stopStuck(7, 37356)).rejects.toThrow(/doesn't look stuck/);
    expect(kill).not.toHaveBeenCalled();
  });
});

describe("open", () => {
  it("opens the stuck Unity log, or the worktree", async () => {
    const { service, openPath } = make({ procs: wave28() });
    await service.open(7, "log");
    expect(openPath).toHaveBeenLastCalledWith(join(integrate, "Logs", "loomwork-tests-PlayMode.log"));
    await service.open(7, "worktree");
    expect(openPath).toHaveBeenLastCalledWith(wt);
  });

  it("says so when there is no log", async () => {
    await expect(make().service.open(7, "log")).rejects.toThrow(/No log found/);
  });
});

describe("ipc", () => {
  it("registers the three channels and validates arguments", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const { service } = make({ procs: wave28() });
    registerWorkerCheckIpc({ handle: (ch, fn) => void handlers.set(ch, fn) }, service);
    expect([...handlers.keys()]).toEqual([WorkerCheckChannels.check, WorkerCheckChannels.stopStuck, WorkerCheckOpenChannels.open]);
    expect(() => handlers.get(WorkerCheckChannels.check)!(null, "7")).toThrow(/worker id/);
    expect(() => handlers.get(WorkerCheckChannels.stopStuck)!(null, 7, "1")).toThrow(/process id/);
    expect(() => handlers.get(WorkerCheckOpenChannels.open)!(null, 7, "C:\\Windows")).toThrow(/"log" or "worktree"/);
    expect(((await handlers.get(WorkerCheckChannels.check)!(null, 7)) as { verdict: string }).verdict).toBe("stalled");
  });
});

describe("process parsing", () => {
  it("splits quoted command lines", () => {
    expect(splitCommandLine('"C:\\A B\\Unity.exe" -projectPath "D:\\x y" -quit')).toEqual(["C:\\A B\\Unity.exe", "-projectPath", "D:\\x y", "-quit"]);
  });

  it.each([
    ["-batchmode -projectPath D:\\p -runTests -testPlatform PlayMode", "PlayMode tests"],
    ["-batchmode -projectPath D:\\p -runTests -testPlatform EditMode", "EditMode tests"],
    ["-batchmode -quit -projectPath D:\\p -executeMethod Greenlight.Build.BuildPlayer", "player build"],
    ["-batchmode -quit -nographics -projectPath D:\\p -logFile D:\\p\\Logs\\loomwork-check.log", "compile check"],
    ["-adb2 -batchMode -noUpm -name AssetImportWorker0 -projectPath D:\\p", "import worker"],
    ["-projectPath D:\\p", "editor"],
    ["-projectpath D:\\p ", "editor"], // how Unity Hub starts the user's editor
  ])("%s → %s", (args, kind) => {
    const u = parseUnityCommandLine(`Unity.exe ${args}`);
    expect(u.kind).toBe(kind);
    expect(u.projectPath).toBe("D:\\p");
  });

  it("parses the PowerShell JSON (single object or array)", () => {
    expect(parseProcessJson("")).toEqual([]);
    expect(parseProcessJson('{"pid":5,"parentPid":1,"name":"Unity.exe","commandLine":"x","startedAt":null}')).toHaveLength(1);
    expect(parseProcessJson('[{"pid":5,"name":"a"},{"pid":0,"name":"b"}]')).toEqual([{ pid: 5, parentPid: null, name: "a", commandLine: null, startedAt: null }]);
  });

  it("finds the last step in a transcript tail", () => {
    const tail = ['{"type":"assistant","message":{"content":[{"type":"text","text":"Running tests now."}]}}', '{"type":"user"}'].join("\n");
    expect(lastStep(tail)).toBe("Running tests now.");
  });
});
