// Test helpers for the commander: canned claude replies (run through the fake claude fixture), temp git repos,
// a fake WorkerManager and a fake engine pack. Never the real claude, Unity, network or a real repo.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckSummary, PlannedTask, WorkerView } from "@shared/wave";
import type { ClaudeCommand } from "../agents/exec";
import { fakeClaude } from "../agents/testkit";
import type { EnginePack, WorkerManager } from "../contracts";
import { git, type GitClient } from "../git";

const SESSION = "00000000-0000-4000-8000-00000000c0de";

/** One canned reply from the fake claude. */
export interface CannedReply {
  /** The final result text. */
  text?: string;
  /** `structured_output` on the result line (what --json-schema produces). */
  structured?: unknown;
  isError?: boolean;
}

/** A reply whose text is a single fenced JSON block (the fallback when structured output isn't used). */
export const fenced = (obj: unknown): CannedReply => ({ text: "Here's the plan.\n\n```json\n" + JSON.stringify(obj, null, 2) + "\n```\n" });
export const structured = (obj: unknown): CannedReply => ({ text: "", structured: obj });

export function replyJsonl(r: CannedReply): string {
  const lines: unknown[] = [
    { type: "system", subtype: "init", cwd: "<cwd>", session_id: SESSION, tools: ["Read", "Grep", "Glob"], mcp_servers: [], model: "fake", permissionMode: "plan" },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: r.text ?? "" }] }, session_id: SESSION },
    {
      type: "result",
      subtype: r.isError ? "error_during_execution" : "success",
      is_error: r.isError === true,
      num_turns: 1,
      result: r.text ?? "",
      session_id: SESSION,
      total_cost_usd: 0.01,
      ...(r.structured !== undefined ? { structured_output: r.structured } : {}),
    },
  ];
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

/** A `claude` resolver that plays the queued replies in order, recording each call's argv and stdin. */
export function scriptedClaude(dir: string, replies: CannedReply[]) {
  const queue = [...replies];
  const calls: { argv: string[]; stdin: string }[] = [];
  const records: string[] = [];
  let i = 0;
  const resolver = async (): Promise<ClaudeCommand> => {
    const r = queue.shift();
    if (!r) throw new Error("scriptedClaude: no more canned replies");
    i++;
    const fixture = join(dir, `reply-${i}.jsonl`);
    const record = join(dir, `record-${i}.json`);
    writeFileSync(fixture, replyJsonl(r));
    records.push(record);
    return fakeClaude({ FAKE_CLAUDE_FIXTURE: fixture, FAKE_CLAUDE_RECORD: record });
  };
  return {
    resolver,
    /** Calls made so far (read from the fake's records). */
    calls(): { argv: string[]; stdin: string }[] {
      calls.length = 0;
      for (const r of records) if (existsSync(r)) calls.push(JSON.parse(readFileSync(r, "utf8")));
      return calls;
    },
    remaining: () => queue.length,
  };
}

// ---------- canned plan and review replies ----------
export function task(slug: string, extra: Partial<PlannedTask> = {}): PlannedTask {
  return {
    slug,
    goal: `Do ${slug}`,
    owns: [`src/${slug}/**`],
    uses: [],
    editorSteps: false,
    bump: "patch",
    why: `${slug} polish`,
    brief: `**Goal** ${slug}\n**Owns** src/${slug}\n**Interfaces** none\n**Acceptance** tests pass\n**Don't touch** anything else`,
    ...extra,
  };
}

export const VALID_PLAN = {
  tasks: [
    task("alpha", { bump: "minor", why: "new enemy" }),
    task("beta"),
    task("gamma", { after: "alpha", bump: "letter", why: "typo" }),
  ],
  checks: ["No two tasks edit the same scene."],
  questions: [{ text: "Boss or no boss?", options: [{ label: "Boss", recommended: true }, { label: "No boss" }] }],
};

export const INVALID_PLAN = {
  tasks: [
    task("Bad_Slug"),
    task("beta", { after: "nope" }),
    task("beta", { bump: "huge" as never }),
  ],
  checks: [],
};

export const REVIEW_MERGE = { verdict: "merge", review: "Small, focused change with tests.", reasons: [] };
export const REVIEW_NEEDS_CHANGES = { verdict: "needs_changes", review: "It edits files outside its scope.", reasons: ["Touches src/other"] };

// ---------- temp git repos ----------
export interface TestRepos {
  root: string;
  env: Record<string, string>;
  gitFor: (p: string) => GitClient;
  /** The project's main checkout, on dev. */
  main: GitClient;
  origin: string;
  commit(g: GitClient, file: string, content: string, message?: string): Promise<string>;
  cleanup(): void;
}

export async function makeRepos(opts: { versions?: string[] } = {}): Promise<TestRepos> {
  const root = mkdtempSync(join(tmpdir(), "greenlight-commander-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  const env = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  const gitFor = (p: string) => git(p, { env });
  const origin = join(root, "origin.git");
  mkdirSync(origin);
  await gitFor(origin).run(["init", "-q", "--bare", "-b", "dev"]);
  const mainPath = join(root, "game");
  mkdirSync(mainPath);
  const main = gitFor(mainPath);
  await main.run(["init", "-q", "-b", "dev"]);
  await main.run(["config", "user.name", "Test"]);
  await main.run(["config", "user.email", "test@example.invalid"]);
  await main.run(["config", "commit.gpgsign", "false"]);
  const commit = async (g: GitClient, file: string, content: string, message = `edit ${file}`): Promise<string> => {
    mkdirSync(join(g.repoPath, file, ".."), { recursive: true });
    writeFileSync(join(g.repoPath, file), content);
    await g.run(["add", "--", file]);
    await g.run(["commit", "-q", "-m", message]);
    return g.revParse("HEAD");
  };
  await commit(main, "README.md", "line one\nline two\n", "initial");
  await commit(main, "CLAUDE.md", "# Test game\nCode first. Never hand-edit .meta files.\n", "claude.md");
  await main.run(["remote", "add", "origin", origin]);
  for (const v of opts.versions ?? []) await main.run(["push", "-q", "origin", `dev:refs/heads/${v}`]);
  return {
    root,
    env,
    gitFor,
    main,
    origin,
    commit,
    cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }),
  };
}

// ---------- fake WorkerManager ----------
export interface FakeWorkers extends WorkerManager {
  launched: { projectId: string; waveN: number | null; slug: string }[];
  /** Simulates the worker finishing: sets state done and its report. */
  finish(slug: string, report?: string): WorkerView;
  bySlug(slug: string): WorkerView;
}

/**
 * Launch creates a real worktree + task branch off dev in the temp repo (like the worker manager), then runs
 * `work(task, worktree)` so tests can commit the worker's changes.
 */
export function fakeWorkers(repos: TestRepos, work: (t: PlannedTask, wt: GitClient) => Promise<void> = async () => {}): FakeWorkers {
  const views = new Map<number, WorkerView>();
  let next = 1;
  const launched: FakeWorkers["launched"] = [];
  const self: FakeWorkers = {
    launched,
    async launch(projectId, waveN, t) {
      const worktree = join(repos.root, "wt", t.slug);
      await repos.main.worktreeAdd(worktree, `task/${t.slug}`, "dev");
      await work(t, repos.gitFor(worktree));
      const v: WorkerView = {
        id: next++,
        projectId,
        waveN,
        slug: t.slug,
        branch: `task/${t.slug}`,
        worktree,
        state: "running",
        bump: t.bump,
        why: t.why,
        startedAt: "2026-11-20T10:00:00.000Z",
        finishedAt: null,
      };
      views.set(v.id, v);
      launched.push({ projectId, waveN, slug: t.slug });
      return { ...v };
    },
    list: (projectId) => [...views.values()].filter((v) => v.projectId === projectId).map((v) => ({ ...v })),
    get: (id) => (views.has(id) ? { ...views.get(id)! } : undefined),
    answer: async (id) => ({ ...views.get(id)! }),
    markMerged(id) {
      const v = views.get(id);
      if (!v) throw new Error(`no worker ${id}`);
      v.state = "merged";
      return { ...v };
    },
    remove: async () => {},
    onUpdate: () => () => {},
    finish(slug, report = `## Summary\nDid ${slug}.`) {
      const v = [...views.values()].find((x) => x.slug === slug);
      if (!v) throw new Error(`no worker ${slug}`);
      v.state = "done";
      v.report = report;
      v.finishedAt = "2026-11-20T11:00:00.000Z";
      return { ...v };
    },
    bySlug(slug) {
      const v = [...views.values()].find((x) => x.slug === slug);
      if (!v) throw new Error(`no worker ${slug}`);
      return { ...v };
    },
  };
  return self;
}

// ---------- fake engine pack ----------
export interface FakePack extends EnginePack {
  prepared: { main: string; worktree: string }[];
  checks: { path: string; head: string; files: Record<string, string | null> }[];
  result: CheckSummary;
  /** Every runTests call, with the worktree HEAD at the time. */
  testRuns: { path: string; head: string; mode: "edit" | "play"; filter?: string; category?: string }[];
  /**
   * Replaces the test result (default: `result`). Return the summary for this call; throw to simulate
   * a pack that can't run tests.
   */
  tests?: (mode: "edit" | "play", filter: string | undefined, call: number) => CheckSummary;
}

/** A failing test-run summary naming `names`. */
export const failedRun = (mode: "edit" | "play", names: string[], passed = 10): CheckSummary => ({
  ok: false,
  headline: `${names.length} ${mode === "edit" ? "EditMode" : "PlayMode"} test${names.length === 1 ? "" : "s"} failed`,
  errors: names.map((n) => ({ message: `${n}: boom` })),
  tests: { passed, failed: names.length, skipped: 0 },
  failedTests: names,
});
export const passedRun = (mode: "edit" | "play", passed = 10): CheckSummary => ({
  ok: true,
  headline: `${passed} ${mode === "edit" ? "EditMode" : "PlayMode"} tests passed`,
  errors: [],
  tests: { passed, failed: 0, skipped: 0 },
});

/** `watch` lists files whose contents the check records, to prove the integration worktree was updated. */
export function fakePack(repos: TestRepos, watch: string[] = [], mcp: string | null = null): FakePack {
  const pack: FakePack = {
    id: "unity",
    displayName: "Fake",
    prepared: [],
    checks: [],
    result: { ok: true, headline: "Compile OK", errors: [] },
    detect: async () => true,
    findEditor: async () => null,
    async prepareWorktree(main, worktree) {
      pack.prepared.push({ main, worktree });
    },
    async check(path) {
      const files: Record<string, string | null> = {};
      for (const f of watch) files[f] = existsSync(join(path, f)) ? readFileSync(join(path, f), "utf8") : null;
      pack.checks.push({ path, head: await repos.gitFor(path).revParse("HEAD"), files });
      return pack.result;
    },
    testRuns: [],
    async runTests(path, mode, o) {
      pack.testRuns.push({ path, head: await repos.gitFor(path).revParse("HEAD"), mode, ...(o?.filter ? { filter: o.filter } : {}), ...(o?.category ? { category: o.category } : {}) });
      return pack.tests ? pack.tests(mode, o?.filter, pack.testRuns.length) : pack.result;
    },
    contextMarkdown: () => "",
    installContext: async () => ({ changed: [] }),
    commanderMcpConfig: async () => mcp,
  };
  return pack;
}
