// crash-scan: Check on worker's verdict for files a crash damaged, and the service feeding it the scan.
import { describe, expect, it } from "vitest";
import { damagedVerdict, type DamagedFile } from "@shared/wave11";
import type { WorkerView } from "@shared/wave";
import { decide, type CheckFacts } from "./verdict";
import { createWorkerCheck } from "./service";

const NOW = Date.parse("2026-11-22T15:00:00Z");
const MIN = 60_000;
const WT = "D:\wt\game\frog";
const DAMAGED: DamagedFile[] = [
  { path: "Assets/Scripts/Frog.cs", problem: "null-filled" },
  { path: "README.md", problem: "emptied", committed: true },
];

function facts(over: Partial<CheckFacts> = {}, worker: Partial<CheckFacts["worker"]> = {}): CheckFacts {
  return {
    now: NOW,
    worker: { id: 7, slug: "frog", state: "failed", startedAt: null, finishedAt: null, worktree: WT, ...worker },
    agentLog: null,
    worktree: { exists: true, lastCommitAt: null, reportMtimeMs: null, uncommitted: 0 },
    waveMerging: false,
    logs: [],
    processes: [],
    locks: [],
    ...over,
  };
}

describe("damaged files verdict", () => {
  it("tells the user to press Resume and lists the files", () => {
    const r = decide(facts({ damaged: DAMAGED }));
    expect(r.verdict).toBe("waiting-for-you");
    expect(r.headline).toBe(damagedVerdict(2));
    expect(r.headline).toBe("2 files in this worker's folder were damaged by a crash. Press Resume and it will rewrite them.");
    expect(r.details.slice(0, 3)).toEqual([
      "Assets/Scripts/Frog.cs is full of null bytes.",
      "README.md is now empty (and committed).",
      "It can't be merged until they're fixed.",
    ]);
    expect(r.actions.map((a) => a.action)).toContain("open-worktree");
    expect(damagedVerdict(1)).toBe("A file in this worker's folder was damaged by a crash. Press Resume and it will rewrite it.");
  });

  it("ranks above unfinished and done, and below a real Blocked question", () => {
    expect(decide(facts({ damaged: DAMAGED }, { state: "unfinished" })).headline).toBe(damagedVerdict(2));
    expect(decide(facts({ damaged: DAMAGED }, { state: "done" })).headline).toBe(damagedVerdict(2));
    expect(decide(facts({ damaged: DAMAGED }, { state: "blocked", blockedQuestion: "50 or 100 gold?" })).headline).toBe("Your worker has a question");
  });

  it("stays out of the way while its Claude is visibly working, and once merged", () => {
    const busy = decide(facts({ damaged: DAMAGED, agentLog: { path: "x.jsonl", mtimeMs: NOW - MIN } }, { state: "running" }));
    expect(busy.headline).not.toBe(damagedVerdict(2));
    // An orphaned "running" row (the app closed) with a quiet log still gets it.
    const orphan = decide(facts({ damaged: DAMAGED, agentLog: { path: "x.jsonl", mtimeMs: NOW - 60 * MIN } }, { state: "running" }));
    expect(orphan.headline).toBe(damagedVerdict(2));
    expect(decide(facts({ damaged: DAMAGED }, { state: "merged" })).headline).not.toBe(damagedVerdict(2));
  });

  it("no damage, no verdict", () => {
    expect(decide(facts({ damaged: [] }, { state: "unfinished" })).verdict).toBe("stopped");
  });
});

describe("the service", () => {
  it("adds the scan's files to the facts, and survives a scan that fails", async () => {
    const worker: WorkerView = { id: 7, projectId: "p1", waveN: 1, slug: "frog", branch: "task/frog", worktree: __dirname, state: "failed", bump: null, why: null, startedAt: null, finishedAt: null };
    const base = {
      getWorker: () => worker,
      projectPath: () => undefined,
      waveStatus: () => undefined,
      worktreeRoot: "Z:\nowhere",
      logsDir: "Z:\nowhere\logs",
      git: () => ({ exec: async () => ({ code: 1, stdout: "" }) }),
      listProcesses: async () => [],
      killTree: () => {},
      openPath: async () => "",
      isLockHeld: () => false,
      now: () => NOW,
    };
    const scanned: string[] = [];
    const svc = createWorkerCheck({ ...base, scanDamage: async (wt) => (scanned.push(wt), DAMAGED) });
    expect((await svc.facts(7)).damaged).toEqual(DAMAGED);
    expect(scanned).toEqual([__dirname]);
    expect((await svc.check(7)).headline).toBe(damagedVerdict(2));
    const failing = createWorkerCheck({ ...base, scanDamage: async () => Promise.reject(new Error("no git")) });
    expect((await failing.facts(7)).damaged).toBeUndefined();
  });
});
