import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerView } from "@shared/wave";
import { samePath as commanderSamePath } from "../commander/commander";
import { isClaudeCommand, isWorkerRun, macProcessLister, parseClaudePs, parseLsofCwds, samePath, type RawProcess } from "./processes";
import { createWorkerCheck, type WorkerCheckDeps } from "./index";

const RUN = "/Users/a b/.local/bin/claude -p --output-format stream-json --verbose --model opus";
const PS = [
  `  410     1 Thu Dec 24 10:02:00 2026     ${RUN}`,
  "  411   400 Thu Dec  4 09:00:00 2026     claude",
  "  412   400 Thu Dec 24 10:02:00 2026     node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js -p",
  "  413   400 Thu Dec 24 10:02:00 2026     vim /tmp/claude-notes.md",
].join("\n");

describe("listing Claude on a Mac", () => {
  it("reads ps and lsof, keeping only Claude's rows", async () => {
    expect(parseClaudePs(PS).map((p) => p.pid)).toEqual([410, 411, 412]);
    expect(parseClaudePs(PS)[0]).toMatchObject({ parentPid: 1, name: "claude", commandLine: RUN, startedAt: new Date(2026, 11, 24, 10, 2).toISOString() });
    expect(parseLsofCwds("p410\nfcwd\nn/wt/a\np411\nfcwd\nn/wt/b\n")).toEqual(new Map([[410, "/wt/a"], [411, "/wt/b"]]));
    const run = vi.fn(async (file: string) => (file === "/bin/ps" ? PS : "p410\nfcwd\nn/wt/a\n"));
    expect(await macProcessLister(run)()).toMatchObject([{ pid: 410, cwd: "/wt/a" }]);
    expect(run.mock.calls[1]).toEqual(["/usr/sbin/lsof", ["-a", "-d", "cwd", "-p", "410,411,412", "-Fpn"]]);
  });

  it("finds nothing, without lsof, when no Claude runs", async () => {
    const run = vi.fn(async () => "");
    expect(await macProcessLister(run)()).toEqual([]);
    expect(run).toHaveBeenCalledOnce();
  });

  it("tells a worker's run from the user's own and the commander's review", () => {
    expect(isClaudeCommand("/x/claude-notes -p")).toBe(false);
    expect(isWorkerRun(RUN)).toBe(true);
    expect(isWorkerRun("claude --resume abc")).toBe(false);
    expect(isWorkerRun(`${RUN} --json-schema {}`)).toBe(false);
  });
});

describe("a worker's leftover Claude", () => {
  let root: string;
  let wt: string;
  const now = Date.now();
  const ago = (min: number): string => new Date(now - min * 60_000).toISOString();
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "gl-maccheck-"));
    wt = join(root, "game", "frog");
    mkdirSync(join(wt, "Temp"), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function make(worker: Partial<WorkerView>, procs: Partial<RawProcess>[], over: Partial<WorkerCheckDeps> = {}) {
    const killTree = vi.fn();
    const service = createWorkerCheck({
      getWorker: () => ({ id: 7, projectId: "p1", waveN: null, slug: "frog", branch: "task/frog", worktree: wt, state: "failed", bump: null, why: null, startedAt: null, finishedAt: ago(10), ...worker }),
      projectPath: () => join(root, "main"),
      waveStatus: () => undefined,
      worktreeRoot: root,
      logsDir: join(root, "logs"),
      git: () => ({ exec: async () => ({ code: 0, stdout: "" }) }),
      listProcesses: async () => procs.map((p) => ({ pid: 410, parentPid: 1, name: "claude", commandLine: RUN, startedAt: ago(30), cwd: wt, ...p })),
      killTree,
      openPath: async () => "",
      now: () => now,
      ...over,
    });
    return { service, killTree };
  }

  it("is found and can be stopped", async () => {
    const { service, killTree } = make({}, [{}]);
    expect(await service.check(7)).toMatchObject({ verdict: "stalled", headline: "The worker ended, but its Claude is still running.", processes: [{ pid: 410, problem: "Its worker ended 10 min ago but it's still running" }] });
    await service.stopStuck(7, 410);
    expect(killTree).toHaveBeenCalledWith(410);
  });

  it("isn't called stuck while the worker runs, just ended or is merging", async () => {
    for (const [w, over] of [
      [{ state: "running", finishedAt: null }, {}],
      [{ state: "done", finishedAt: ago(1) }, {}],
      [{ state: "done" }, { mergeStatus: () => ({ running: true, workerId: 7 }) }],
    ] as [Partial<WorkerView>, Partial<WorkerCheckDeps>][]) {
      const { service, killTree } = make(w, [{}], over);
      expect((await service.check(7)).processes).toMatchObject([{ pid: 410 }]);
      expect((await service.check(7)).processes[0]!.problem).toBeUndefined();
      await expect(service.stopStuck(7, 410)).rejects.toThrow();
      expect(killTree).not.toHaveBeenCalled();
    }
  });

  it("ignores other folders, the user's own claude and the commander's review", async () => {
    const { service } = make({}, [{ cwd: join(root, "main") }, { commandLine: "claude" }, { commandLine: `${RUN} --json-schema {}` }]);
    expect((await service.check(7)).processes).toEqual([]);
  });

  it("knows a run from this session by its pid, whatever ps calls it", async () => {
    const { service } = make({}, [{ commandLine: "claude" }], { startedHere: (pid) => pid === 410 });
    expect((await service.check(7)).processes).toMatchObject([{ pid: 410 }]);
  });
});

describe.skipIf(process.platform === "win32")("comparing folders through a link (like /var on a Mac)", () => {
  it("matches the linked and the real path, also for a folder that doesn't exist yet", () => {
    const root = mkdtempSync(join(tmpdir(), "gl-link-"));
    try {
      mkdirSync(join(root, "real", "wt"), { recursive: true });
      symlinkSync(join(root, "real"), join(root, "link"));
      for (const same of [samePath, commanderSamePath]) {
        expect(same(join(root, "link", "wt"), join(root, "real", "wt"))).toBe(true);
        expect(same(join(root, "link", "new"), join(root, "real", "new"))).toBe(true);
        expect(same(join(root, "link", "a"), join(root, "real", "b"))).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
