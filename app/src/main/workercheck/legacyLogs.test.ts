// project-contract (v0.9.6): worker checks read Unity logs under both names (a run 0.9.5 started writes greenlight-*.log).
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { unityLogs } from "./service";

describe("unityLogs", () => {
  it("finds loomwork-*.log and the old greenlight-*.log, and nothing else", async () => {
    const p = mkdtempSync(join(tmpdir(), "loomwork-workercheck-logs-"));
    mkdirSync(join(p, "Logs"));
    for (const n of ["loomwork-check.log", "greenlight-tests-PlayMode.log", "Editor.log", "loomwork-tests-PlayMode.xml"]) {
      writeFileSync(join(p, "Logs", n), "Exiting batchmode successfully now!\n");
    }
    const names = (await unityLogs(p, "worktree")).map((l) => basename(l.path)).sort();
    expect(names).toEqual(["greenlight-tests-PlayMode.log", "loomwork-check.log"]);
  });
});
