// merge-status: the commander's per-project merge lock is pushed on every take and release, on every path.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MergeStatus, MergeStatusUpdate } from "@shared/wave8";
import { MergeStatusChannels } from "@shared/wave8";
import type { PlannedTask } from "@shared/wave";
import { AgentRegistry } from "../agents/registry";
import type { GitClient } from "../git";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { createCommander, mergingKey, type Commander } from "./commander";
import { registerMergeStatusIpc } from "./ipc";
import {
  fakePack,
  fakeWorkers,
  makeRepos,
  REVIEW_MERGE,
  REVIEW_NEEDS_CHANGES,
  scriptedClaude,
  structured,
  VALID_PLAN,
  type CannedReply,
  type FakePack,
  type FakeWorkers,
  type TestRepos,
} from "./testkit";

let repos: TestRepos;
let store: Store;
let project: Project;
let pack: FakePack;
let workers: FakeWorkers;
let commander: Commander;
let pushes: { projectId: string; status: MergeStatus }[];

const WATCH = ["src/alpha/file.txt", "src/beta/file.txt", "src/gamma/file.txt"];
const clock = () => new Date("2026-11-20T12:00:00.000Z");

const newCommander = (claude: ReturnType<typeof scriptedClaude>): Commander =>
  createCommander({
    store,
    registry: new AgentRegistry(),
    git: repos.gitFor,
    workers,
    enginePackFor: () => pack,
    claude: claude.resolver,
    logsDir: join(repos.root, "logs"),
    integrationRoot: join(repos.root, "integration"),
    now: clock,
  });

async function setup(replies: CannedReply[], work?: (t: PlannedTask, wt: GitClient) => Promise<void>): Promise<void> {
  repos = await makeRepos({ versions: ["v0.3.0"] });
  store = openStore(MEMORY, { now: clock });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  pack = fakePack(repos, WATCH, null);
  workers = fakeWorkers(repos, work ?? (async (t, wt) => void (await repos.commit(wt, `src/${t.slug}/file.txt`, `${t.slug} work\n`))));
  const scratch = join(repos.root, "claude");
  mkdirSync(scratch);
  commander = newCommander(scriptedClaude(scratch, replies));
  pushes = [];
  commander.onMergeStatus((projectId, status) => pushes.push({ projectId, status }));
  commander.wavesSaveDoc(project.id, 1, "Wave 1: add a frog boss, polish the HUD, fix a typo.");
  await commander.commanderLaunch(await commander.commanderPlan(project.id, 1));
}

afterEach(() => {
  store?.close();
  repos?.cleanup();
  store = undefined as unknown as Store;
  repos = undefined as unknown as TestRepos;
});

const taken = (workerId: number, label: string): MergeStatus => ({ running: true, workerId, waveId: 1, label, startedAt: clock().toISOString() });

describe("merge status", () => {
  it("pushes the lock take and release around a successful merge, and reads running in between", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    const alpha = workers.finish("alpha");
    expect(commander.mergeStatus(project.id)).toEqual({ running: false });

    const merge = commander.commanderIntegrate(alpha.id);
    // Taken synchronously, before anything awaits.
    expect(commander.mergeStatus(project.id)).toEqual(taken(alpha.id, "alpha"));
    expect(pushes).toEqual([{ projectId: project.id, status: taken(alpha.id, "alpha") }]);

    expect((await merge).merged).toBe(true);
    expect(pushes).toEqual([
      { projectId: project.id, status: taken(alpha.id, "alpha") },
      { projectId: project.id, status: { running: false } },
    ]);
    expect(commander.mergeStatus(project.id)).toEqual({ running: false });
  });

  it("releases on a review that says no, on a conflict and on a failure", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_NEEDS_CHANGES), structured(REVIEW_MERGE)], async (t, wt) =>
      void (await repos.commit(wt, "README.md", `line one from ${t.slug}\nline two\n`)),
    );
    await repos.commit(repos.main, "README.md", "line one on dev\nline two\n");
    const alpha = workers.finish("alpha");

    expect((await commander.commanderIntegrate(alpha.id)).merged).toBe(false); // needs changes
    expect(pushes.map((p) => p.status.running)).toEqual([true, false]);

    const conflict = await commander.commanderIntegrate(alpha.id);
    expect(conflict.conflicts).toEqual(["README.md"]);
    expect(pushes.map((p) => p.status.running)).toEqual([true, false, true, false]);

    // No reply left for the review: the run fails and throws.
    await expect(commander.commanderIntegrate(alpha.id)).rejects.toThrow();
    expect(pushes.map((p) => p.status.running)).toEqual([true, false, true, false, true, false]);
    expect(commander.mergeStatus(project.id)).toEqual({ running: false });
  });

  it("a refused second merge doesn't push or release the first one's lock", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    const alpha = workers.finish("alpha");
    const beta = workers.finish("beta");
    const first = commander.commanderIntegrate(alpha.id);
    await expect(commander.commanderIntegrate(beta.id)).rejects.toThrow(/already running/);
    expect(pushes).toHaveLength(1);
    expect(commander.mergeStatus(project.id)).toEqual(taken(alpha.id, "alpha"));
    await first;
    expect(pushes.map((p) => p.status.running)).toEqual([true, false]);
  });

  it("after a restart mid-merge, the status reads not running", async () => {
    await setup([structured(VALID_PLAN)]);
    // As if Greenlight closed mid-merge.
    store.waves.update(project.id, 1, { status: "merging" });
    store.settings.set(mergingKey(project.id, 1), { prevStatus: "running", startedAt: clock().toISOString() });
    const restarted = newCommander(scriptedClaude(join(repos.root, "claude"), []));
    expect(restarted.mergeStatus(project.id)).toEqual({ running: false });
    expect(store.waves.get(project.id, 1)!.status).toBe("running");
  });

  it("a broken listener doesn't break the merge, and unsubscribing stops pushes", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    const off = commander.onMergeStatus(() => {
      throw new Error("boom");
    });
    const seen: boolean[] = [];
    const off2 = commander.onMergeStatus((_p, s) => seen.push(s.running));
    off2();
    expect((await commander.commanderIntegrate(workers.finish("alpha").id)).merged).toBe(true);
    off();
    expect(seen).toEqual([]);
    expect(pushes.map((p) => p.status.running)).toEqual([true, false]);
  });
});

describe("registerMergeStatusIpc", () => {
  it("answers merge:status and pushes merge:statusUpdate to every open window", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const ipc = { handle: (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handlers.set(c, fn) };
    let listener: ((projectId: string, s: MergeStatus) => void) | null = null;
    const fake = {
      mergeStatus: (id: string): MergeStatus => (id === "p1" ? { running: true, workerId: 3 } : { running: false }),
      onMergeStatus: (l: (projectId: string, s: MergeStatus) => void) => {
        listener = l;
        return () => (listener = null);
      },
    };
    const sent: [string, MergeStatusUpdate][] = [];
    const open = { isDestroyed: () => false, webContents: { send: (c: string, u: unknown) => void sent.push([c, u as MergeStatusUpdate]) } };
    const closed = { isDestroyed: () => true, webContents: { send: () => expect.fail("sent to a closed window") } };
    const off = registerMergeStatusIpc(ipc, fake, { getAllWindows: () => [open, closed] });

    expect(await handlers.get(MergeStatusChannels.get)!({}, "p1")).toEqual({ running: true, workerId: 3 });
    expect(() => handlers.get(MergeStatusChannels.get)!({}, "")).toThrow(/projectId/);
    listener!("p1", { running: false });
    expect(sent).toEqual([[MergeStatusChannels.update, { projectId: "p1", status: { running: false } }]]);
    off();
    expect(listener).toBeNull();
  });
});
