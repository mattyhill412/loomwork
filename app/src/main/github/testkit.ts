// Test helpers: a fake gh (node + fixtures/fake-gh.mjs) driven by a scenario file in a temp dir.
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GhCommand } from "./gh";

export interface FakeGhResponse {
  stdout?: string;
  stderr?: string;
  code?: number;
  hangMs?: number;
}

export interface FakeGh {
  cmd: GhCommand;
  /** Replaces the scenario: { "run list": [...], "auth status": {...} }. */
  set(scenario: Record<string, FakeGhResponse | FakeGhResponse[]>): void;
  /** Every call so far. */
  calls(): { argv: string[]; env: { GH_PROMPT_DISABLED: string | null; GH_NO_UPDATE_NOTIFIER: string | null } }[];
}

export function fakeGh(): FakeGh {
  const dir = mkdtempSync(join(tmpdir(), "gl-fake-gh-"));
  const scenario = join(dir, "scenario.json");
  const log = join(dir, "calls.jsonl");
  writeFileSync(scenario, "{}");
  return {
    cmd: { path: process.execPath, prefixArgs: [join(__dirname, "fixtures", "fake-gh.mjs")], env: { FAKE_GH_SCENARIO: scenario, FAKE_GH_LOG: log } },
    set: (s) => writeFileSync(scenario, JSON.stringify(s)),
    calls: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [],
  };
}

export const json = (v: unknown): FakeGhResponse => ({ stdout: JSON.stringify(v) });
