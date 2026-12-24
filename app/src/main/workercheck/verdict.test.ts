import { describe, expect, it } from "vitest";
import { WAVE28_TAIL } from "./fixtures";
import { UNFINISHED_VERDICT } from "@shared/wave11";
import { ago, countCompileErrors, decide, logSaysQuit, type CheckFacts, type ProcessFact, type UnityLogFact } from "./verdict";

const NOW = Date.parse("2026-11-16T20:09:00Z");
const MIN = 60_000;
const WT = "D:\\wt\\orchard\\greenhouse";
const INT = "D:\\wt\\p1\\_integrate";

function facts(over: Partial<CheckFacts> = {}, worker: Partial<CheckFacts["worker"]> = {}): CheckFacts {
  return {
    now: NOW,
    worker: { id: 7, slug: "greenhouse", state: "running", startedAt: null, finishedAt: null, worktree: WT, ...worker },
    agentLog: null,
    worktree: { exists: true, lastCommitAt: null, reportMtimeMs: null, uncommitted: 0 },
    waveMerging: false,
    logs: [],
    processes: [],
    locks: [],
    ...over,
  };
}

const log = (over: Partial<UnityLogFact> = {}): UnityLogFact => {
  const tail = over.tail ?? "Compiling...";
  return {
    path: `${INT}\\Logs\\loomwork-tests-PlayMode.log`,
    place: "integrate",
    mtimeMs: NOW - 40_000,
    tail,
    quitInvoked: logSaysQuit(tail),
    compileErrors: countCompileErrors(tail),
    ...over,
  };
};

const unity = (over: Partial<ProcessFact> = {}): ProcessFact => ({
  name: "Unity.exe",
  pid: 37356,
  startedAt: "2026-11-16T19:44:00Z",
  place: "integrate",
  projectPath: INT,
  logFile: `${INT}\\Logs\\loomwork-tests-PlayMode.log`,
  batchmode: true,
  kind: "PlayMode tests",
  role: "Unity PlayMode tests in the merge copy",
  ...over,
});

type Case = {
  name: string;
  facts: CheckFacts;
  verdict: string;
  headline: RegExp;
  action?: string;
  pid?: number;
  detail?: RegExp;
};

const cases: Case[] = [
  {
    name: "blocked → waiting-for-you",
    facts: facts({}, { state: "blocked", blockedQuestion: "Which club should the frog use?" }),
    verdict: "waiting-for-you",
    headline: /^Your worker has a question$/,
    action: "answer-question",
    detail: /Which club/,
  },
  {
    name: "wave 28: quit invoked + Curl error 42, process alive, 24 min quiet → stalled",
    facts: facts(
      {
        waveMerging: true,
        logs: [log({ tail: WAVE28_TAIL, mtimeMs: NOW - 24 * MIN, tests: { total: 41, passed: 41, failed: 0, skipped: 0 } })],
        processes: [unity()],
      },
      { state: "done" },
    ),
    verdict: "stalled",
    headline: /^The merge is stuck: Unity finished but didn't close\.$/,
    action: "stop-stuck-process",
    pid: 37356,
    detail: /Tests: all 41 passed/,
  },
  {
    name: "quit invoked but only 1 min quiet → still merging",
    facts: facts({ waveMerging: true, logs: [log({ tail: WAVE28_TAIL, mtimeMs: NOW - MIN })], processes: [unity()] }, { state: "done" }),
    verdict: "merging",
    headline: /^Running PlayMode tests in the merge copy \(started .+, log active 1 min ago\)$/,
  },
  {
    name: "Unity run with an active log → merging",
    facts: facts({ waveMerging: true, logs: [log()], processes: [unity()] }, { state: "done" }),
    verdict: "merging",
    headline: /^Running PlayMode tests in the merge copy \(started \d{1,2}:\d{2} [AP]M, log active 40 s ago\)$/,
  },
  {
    name: "Unity compile check in the worker's copy → working",
    facts: facts({
      logs: [log({ place: "worktree", path: `${WT}\\Logs\\loomwork-check.log` })],
      processes: [unity({ place: "worktree", kind: "compile check", role: "Unity compile check in the worker's copy", logFile: `${WT}\\Logs\\loomwork-check.log` })],
    }),
    verdict: "working",
    headline: /^Running Unity compile check in the worker's copy/,
  },
  {
    name: "agent active in the last 5 min → working, quoting its last step",
    facts: facts({ agentLog: { path: "a.jsonl", mtimeMs: NOW - 2 * MIN, lastStep: "Edit Assets/Frog.cs" } }),
    verdict: "working",
    headline: /^Your worker is busy$/,
    detail: /Last thing it did: Edit Assets\/Frog\.cs/,
  },
  {
    name: "running, 20 min silent, nothing alive → stalled with advice",
    facts: facts({ agentLog: { path: "a.jsonl", mtimeMs: NOW - 20 * MIN } }, { lastText: "Running the tests" }),
    verdict: "stalled",
    headline: /quiet for 20 min/,
    action: "open-log",
    detail: /Last thing it did: Running the tests/,
  },
  {
    name: "running, 8 min silent → unknown",
    facts: facts({ agentLog: { path: "a.jsonl", mtimeMs: NOW - 8 * MIN } }),
    verdict: "unknown",
    headline: /quiet for 8 min/,
  },
  {
    name: "done → done",
    facts: facts({ worktree: { exists: true, lastCommitAt: NOW - 3 * MIN, reportMtimeMs: NOW - 2 * MIN, uncommitted: 0 } }, { state: "done" }),
    verdict: "done",
    headline: /ready to merge/,
    detail: /Last commit 3 min ago/,
  },
  { name: "merged → done", facts: facts({}, { state: "merged" }), verdict: "done", headline: /merged/ },
  {
    name: "done while another merge holds the lock → waits for it",
    facts: facts({ otherMergeRunning: true }, { state: "done" }),
    verdict: "done",
    headline: /^Your worker finished\. A merge is underway; this one can merge after it\.$/,
  },
  {
    name: "done, wave merging another worker → says a merge is underway",
    facts: facts({ waveMerging: true, otherMergeRunning: true }, { state: "done" }),
    verdict: "done",
    headline: /A merge is underway/,
  },
  { name: "failed → stopped", facts: facts({}, { state: "failed", lastText: "app closed while running" }), verdict: "stopped", headline: /stopped/, detail: /app closed/ },
  { name: "queued → unknown", facts: facts({}, { state: "queued" }), verdict: "unknown", headline: /free slot/ },
  {
    name: "leftover lock in the merge copy, no Unity → retry-merge",
    facts: facts({ waveMerging: true, locks: [{ place: "integrate", path: `${INT}\\Temp\\UnityLockfile`, held: false }] }, { state: "done" }),
    verdict: "done",
    headline: /finished/,
    action: "retry-merge",
    detail: /leftover Unity lock file is in the merge copy/,
  },
  {
    name: "held lock with no Unity → says the next run will think the editor is open",
    facts: facts({ locks: [{ place: "integrate", path: `${INT}\\Temp\\UnityLockfile`, held: true }] }, { state: "done" }),
    verdict: "done",
    headline: /finished/,
    detail: /will think the editor is open/,
  },
];

describe("decide", () => {
  it.each(cases)("$name", (c) => {
    const r = decide(c.facts);
    expect(r.verdict).toBe(c.verdict);
    expect(r.headline).toMatch(c.headline);
    if (c.action) {
      const a = r.actions.find((x) => x.action === c.action);
      expect(a, `action ${c.action} in ${JSON.stringify(r.actions)}`).toBeTruthy();
      if (c.pid) expect(a!.pid).toBe(c.pid);
    }
    if (c.detail) expect(r.details.join("\n")).toMatch(c.detail);
  });

  it("blocked wins over a stuck process", () => {
    const r = decide(facts({ logs: [log({ tail: WAVE28_TAIL, mtimeMs: NOW - 24 * MIN })], processes: [unity()] }, { state: "blocked" }));
    expect(r.verdict).toBe("waiting-for-you");
  });

  it("marks the stuck process and reports compile errors from the log", () => {
    const tail = `Assets/Frog.cs(3,1): error CS1002: ; expected\n${WAVE28_TAIL}`;
    const r = decide(facts({ logs: [log({ tail, mtimeMs: NOW - 24 * MIN })], processes: [unity()] }, { state: "done" }));
    expect(r.processes[0]!.problem).toBe("Unity said it was quitting 24 min ago but hasn't exited");
    expect(r.details.join("\n")).toMatch(/1 compile error/);
    expect(r.lastActivityAt).toBe(new Date(NOW - 24 * MIN).toISOString());
  });

  it("never flags the user's own editor", () => {
    const editor = unity({ batchmode: false, kind: "editor", role: "Unity Editor in the merge copy" });
    const r = decide(facts({ logs: [log({ tail: WAVE28_TAIL, mtimeMs: NOW - 24 * MIN })], processes: [editor] }, { state: "done" }));
    expect(r.processes[0]!.problem).toBeUndefined();
    expect(r.verdict).not.toBe("stalled");
  });

  it("formats durations", () => {
    expect(ago(40_000)).toBe("40 s");
    expect(ago(3 * MIN)).toBe("3 min");
    expect(ago(65 * MIN)).toBe("1 h 5 min");
  });
});

// worker-lifecycle: hand edits and the merging worker's name.
describe("manual edit states", () => {
  const manualCases: { state: CheckFacts["worker"]["state"]; verdict: string; headline: RegExp }[] = [
    { state: "editing", verdict: "waiting-for-you", headline: /^You're editing this by hand\. Press Test my changes when you're ready\.$/ },
    { state: "compiling", verdict: "working", headline: /^Loomwork is compiling your copy\.$/ },
    { state: "compile-failed", verdict: "waiting-for-you", headline: /^It didn't compile; open it in Code to fix the lines\.$/ },
    { state: "testing", verdict: "merging", headline: /^Loomwork is testing your change in the merge copy\.$/ },
    { state: "test-failed", verdict: "waiting-for-you", headline: /^The tests didn't pass, so dev didn't change\./ },
    { state: "discarded", verdict: "stopped", headline: /^You threw this away\. Nothing changed in dev\.$/ },
  ];
  it.each(manualCases)("$state → $verdict", (c) => {
    const r = decide(facts({}, { state: c.state }));
    expect(r.verdict).toBe(c.verdict);
    expect(r.headline).toMatch(c.headline);
  });

  it("an interrupted edit shows its note, and a failed compile counts the errors in its copy's log", () => {
    expect(decide(facts({}, { state: "editing", lastText: "Loomwork closed while it was testing this edit." })).details[0]).toMatch(/Loomwork closed/);
    const tail = "Assets/Frog.cs(3,1): error CS1002: ; expected\nAssets/Frog.cs(4,1): error CS1002: ; expected";
    const r = decide(facts({ logs: [log({ place: "worktree", path: `${WT}\Logs\loomwork-check.log`, tail, mtimeMs: NOW - 10 * MIN })] }, { state: "compile-failed" }));
    expect(r.details.join("\n")).toMatch(/2 compile errors/);
  });

  it("a live Unity test run during testing still reads as that run", () => {
    const r = decide(facts({ logs: [log()], processes: [unity()] }, { state: "testing" }));
    expect(r.verdict).toBe("merging");
    expect(r.headline).toMatch(/^Running PlayMode tests in the merge copy/);
  });
});

describe("naming the merging worker", () => {
  it("names the other worker whose merge holds the lock", () => {
    const r = decide(facts({ otherMergeRunning: true, mergingLabel: "frog-boss" }, { state: "done" }));
    expect(r.headline).toBe("Your worker finished. frog-boss is merging; this one can merge after it.");
  });

  it("says when this worker is the one merging", () => {
    const r = decide(facts({ selfMerging: true }, { state: "done", slug: "greenhouse" }));
    expect(r.verdict).toBe("merging");
    expect(r.headline).toBe("Merging greenhouse into dev now");
  });
});

// resume-workers
describe("a worker cut off by a closed app", () => {
  it("says to press Resume", () => {
    const r = decide(facts({}, { state: "failed", lastText: "app closed while running" }));
    expect(r.verdict).toBe("stopped");
    expect(r.headline).toBe("This worker stopped when Loomwork closed. Press Resume to carry on where it left off.");
  });

  it("falls back to the plain verdict when its folder is gone", () => {
    const r = decide(facts({ worktree: { exists: false, lastCommitAt: null, reportMtimeMs: null, uncommitted: null } }, { state: "failed", lastText: "app closed while running" }));
    expect(r.headline).toBe("Your worker stopped");
  });
});

describe("done-check: unfinished", () => {
  it("tells the user to press Resume", () => {
    const r = decide(facts({ worktree: { exists: true, lastCommitAt: null, reportMtimeMs: NOW - MIN, uncommitted: 2 } }, { state: "unfinished", lastText: "It wrote its report but left 2 changed files uncommitted" }));
    expect(r.verdict).toBe("stopped");
    expect(r.headline).toBe("This worker finished writing but didn't commit its work. Press Resume and it will commit and finish.");
    expect(r.headline).toBe(UNFINISHED_VERDICT);
    expect(r.details[0]).toBe("It wrote its report but left 2 changed files uncommitted.");
  });

  it("a real Blocked question still wins", () => {
    const r = decide(facts({}, { state: "blocked", blockedQuestion: "50 or 100 gold?" }));
    expect(r.verdict).toBe("waiting-for-you");
    expect(r.details[0]).toBe("50 or 100 gold?");
  });
});
