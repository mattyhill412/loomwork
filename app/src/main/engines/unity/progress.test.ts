// run-all-progress: live test counts from the results file, through runTests' optional onProgress. Fake processes only.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TestCountProgress } from "@shared/wave10";
import { UnityGate } from "./gate";
import { createUnityPack } from "./index";
import { partialTestCounts } from "./progress";
import type { ProcessRunner } from "./run";

const fixture = (name: string): string => join(__dirname, "fixtures", name);
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function unityProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "loomwork-unity-progress-"));
  mkdirSync(join(dir, "ProjectSettings"), { recursive: true });
  writeFileSync(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.23f1\n");
  return dir;
}

const PARTIAL = `<?xml version="1.0"?>\n<test-run id="2" testcasecount="3">\n  <test-suite name="S">\n    <test-case id="1" name="A" result="Passed" />\n    <test-case id="2" name="B" result="Failed">`;

describe("partialTestCounts", () => {
  it("counts finished test cases in a file still being written", () => {
    expect(partialTestCounts(PARTIAL)).toEqual({ passed: 1, failed: 1, skipped: 0 });
  });
  it("reads the total when the run header has it", () => {
    expect(partialTestCounts(readFileSync(fixture("results-passed.xml"), "utf8"))).toEqual({ passed: 3, failed: 0, skipped: 0, total: 3 });
  });
  it("nothing yet: null, never a made-up count", () => {
    expect(partialTestCounts("")).toBeNull();
    expect(partialTestCounts('<?xml version="1.0"?>\n<test-run id="2">')).toBeNull();
  });
});

describe("runTests onProgress", () => {
  function packWith(runProcess: ProcessRunner) {
    return createUnityPack({
      platform: "win32",
      unityCommand: { path: "fake-unity" },
      runProcess,
      gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
      gitDirs: [],
      isEditorOpen: () => false,
      logPollMs: 10,
      progressPollMs: 10,
      killImportWorkers: async () => {},
    });
  }

  it("reports counts from the results file while Unity runs, then the final counts", async () => {
    const pack = packWith(async (_file, args) => {
      const results = args[args.indexOf("-testResults") + 1];
      writeFileSync(results, PARTIAL);
      await delay(120);
      writeFileSync(results, readFileSync(fixture("results-passed.xml"), "utf8"));
      return 0;
    });
    const seen: TestCountProgress[] = [];
    const s = await pack.runTests(unityProject(), "play", { onProgress: (c) => seen.push(c) });
    expect(s.ok).toBe(true);
    expect(seen[0]).toEqual({ passed: 1, failed: 1, skipped: 0 });
    expect(seen[seen.length - 1]).toEqual({ passed: 3, failed: 0, skipped: 0, total: 3 });
  });

  it("no results until the end: only the final counts", async () => {
    const pack = packWith(async (_file, args) => {
      await delay(60);
      writeFileSync(args[args.indexOf("-testResults") + 1], readFileSync(fixture("results-passed.xml"), "utf8"));
      return 0;
    });
    const seen: TestCountProgress[] = [];
    await pack.runTests(unityProject(), "edit", { onProgress: (c) => seen.push(c) });
    expect(seen).toEqual([{ passed: 3, failed: 0, skipped: 0, total: 3 }]);
  });

  it("a throwing listener doesn't break the run", async () => {
    const pack = packWith(async (_file, args) => {
      writeFileSync(args[args.indexOf("-testResults") + 1], readFileSync(fixture("results-passed.xml"), "utf8"));
      return 0;
    });
    const s = await pack.runTests(unityProject(), "edit", {
      onProgress: () => {
        throw new Error("boom");
      },
    });
    expect(s.ok).toBe(true);
  });
});
