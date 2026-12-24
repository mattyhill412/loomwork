// planning-restart: a planning run cut off by closing Greenlight is recovered (or marked interrupted) at startup.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLAN_FINISHED_CLOSED_NOTE } from "@shared/wave9";
import { LEGACY_PLAN_FINISHED_CLOSED_NOTE } from "@shared/wave14";
import { AgentRegistry } from "../agents/registry";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { createCommander, waveNoteKey, type Commander } from "./commander";
import { planningRunKey, readPlanReply, type PlanningRunRecord } from "./planningRestart";
import { fakePack, fakeWorkers, fenced, makeRepos, replyJsonl, scriptedClaude, structured, VALID_PLAN, type CannedReply, type TestRepos } from "./testkit";

let repos: TestRepos | undefined;
let store: Store | undefined;
let project: Project;
const clock = () => new Date("2026-11-21T12:00:00.000Z");

function teardown(): void {
  store?.close();
  repos?.cleanup();
  store = undefined;
  repos = undefined;
}
afterEach(teardown);

async function setup() {
  repos = await makeRepos({ versions: ["v0.3.0"] });
  store = openStore(MEMORY, { now: clock });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  store.waves.create({ project: project.id, n: 1, designText: "Add a frog boss." });
  mkdirSync(join(repos.root, "claude"));
}

let starts = 0;
/** A fresh commander on the same store, as when Greenlight starts. Counts every claude it would start. */
function start(replies: CannedReply[] = []) {
  const claude = scriptedClaude(join(repos!.root, "claude", `s${++starts}`), replies);
  mkdirSync(join(repos!.root, "claude", `s${starts}`));
  const resolver = vi.fn(claude.resolver);
  const registry = new AgentRegistry();
  const startSpy = vi.spyOn(registry, "start");
  const pack = fakePack(repos!);
  const c: Commander = createCommander({
    store: store!,
    registry,
    git: repos!.gitFor,
    workers: fakeWorkers(repos!),
    enginePackFor: () => pack,
    claude: resolver,
    logsDir: join(repos!.root, "logs"),
    integrationRoot: join(repos!.root, "integration"),
    now: clock,
  });
  return { c, resolver, startSpy };
}

/** What a Greenlight that closed mid-plan left behind: the record, and the transcript so far. */
function leftBehind(transcript: string | null): PlanningRunRecord {
  const logs = join(repos!.root, "logs");
  mkdirSync(logs, { recursive: true });
  const rec: PlanningRunRecord = {
    projectId: project.id,
    waveN: 1,
    startedAt: "2026-11-21T11:50:00.000Z",
    agentId: "commander-plan-old",
    transcriptPath: join(logs, "commander-plan-old.jsonl"),
    latest: "v0.3.0",
    pendingBumps: [],
  };
  if (transcript !== null) writeFileSync(rec.transcriptPath, transcript);
  store!.settings.set(planningRunKey(project.id, 1), rec);
  return rec;
}

const runRecord = () => store!.settings.get<PlanningRunRecord>(planningRunKey(project.id, 1));

describe("planning survives a restart", () => {
  it("records each planning run while it runs and forgets it when it ends", async () => {
    await setup();
    const { c } = start([structured(VALID_PLAN)]);
    const seen: (PlanningRunRecord | null)[] = [];
    const p = c.commanderPlan(project.id, 1);
    const timer = setInterval(() => seen.push(runRecord()), 2);
    await p;
    clearInterval(timer);
    const rec = seen.find((r) => r !== null)!;
    expect(rec).toMatchObject({ projectId: project.id, waveN: 1, startedAt: clock().toISOString(), latest: "v0.3.0", pendingBumps: [] });
    expect(rec.agentId).toMatch(/^commander-plan-/);
    expect(rec.transcriptPath).toBe(join(repos!.root, "logs", `${rec.agentId}.jsonl`));
    expect(runRecord()).toBeNull();
  });

  it("a finished transcript: saves the plan, marks the wave planned with a note, and starts no claude", async () => {
    await setup();
    leftBehind(replyJsonl(structured(VALID_PLAN)));
    const { c, resolver, startSpy } = start();

    const stored = c.storedPlan(project.id, 1)!;
    expect(stored.plan.tasks.map((t) => t.slug)).toEqual(["alpha", "beta", "gamma"]);
    expect(stored.plan.versionImpact).toMatchObject({ bump: "minor", from: "v0.3.0", next: "v0.4.0" });
    expect(stored.reviewedAt).toBeUndefined();
    expect(c.wavesList(project.id)[0]).toMatchObject({ status: "planned", note: PLAN_FINISHED_CLOSED_NOTE });
    expect(c.planningInterrupted(project.id)).toEqual([]);
    expect(runRecord()).toBeNull();
    expect(resolver).not.toHaveBeenCalled();
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("also reads a fenced-JSON reply from the transcript", async () => {
    await setup();
    leftBehind(replyJsonl(fenced(VALID_PLAN)));
    const { c } = start();
    expect(c.storedPlan(project.id, 1)!.plan.tasks).toHaveLength(3);
  });

  it("an unfinished transcript: interrupted, the wave stays draft, no claude; Plan again clears it", async () => {
    await setup();
    // Cut off mid-run: init and some assistant text, no result line (and a half-written last line).
    const partial = replyJsonl(structured(VALID_PLAN)).split("\n").slice(0, 2).join("\n") + '\n{"type":"resu';
    leftBehind(partial);
    const { c, resolver, startSpy } = start([structured(VALID_PLAN)]);

    expect(c.wavesList(project.id)[0]).toMatchObject({ status: "draft" });
    expect(c.wavesList(project.id)[0]!.note).toBeUndefined();
    expect(c.storedPlan(project.id, 1)).toBeNull();
    expect(c.planningInterrupted(project.id)).toEqual([{ projectId: project.id, waveN: 1, startedAt: "2026-11-21T11:50:00.000Z" }]);
    expect(c.planningRuns(project.id)).toEqual([]);
    expect(resolver).not.toHaveBeenCalled();
    expect(startSpy).not.toHaveBeenCalled();

    // A second restart keeps the interrupted state (and still starts nothing).
    const again = start();
    expect(again.c.planningInterrupted(project.id)).toHaveLength(1);
    expect(again.startSpy).not.toHaveBeenCalled();

    // Plan again (the user's click) clears it.
    await c.commanderPlan(project.id, 1);
    expect(c.planningInterrupted(project.id)).toEqual([]);
    expect(c.wavesList(project.id)[0]).toMatchObject({ status: "planned" });
  });

  it.each([
    ["no transcript", null],
    ["an error result", replyJsonl({ isError: true, text: "boom" })],
    ["an invalid plan", replyJsonl(structured({ tasks: [] }))],
  ])("%s counts as interrupted", async (_name, transcript) => {
    await setup();
    leftBehind(transcript);
    const { c, startSpy } = start();
    expect(c.planningInterrupted(project.id)).toHaveLength(1);
    expect(c.storedPlan(project.id, 1)).toBeNull();
    expect(c.wavesList(project.id)[0]!.status).toBe("draft");
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("ignores a record for a wave that has moved on", async () => {
    await setup();
    store!.waves.update(project.id, 1, { status: "running" });
    leftBehind(replyJsonl(structured(VALID_PLAN)));
    const { c } = start();
    expect(c.storedPlan(project.id, 1)).toBeNull();
    expect(c.planningInterrupted(project.id)).toEqual([]);
    expect(runRecord()).toBeNull();
  });

  it("replanning clears the finished-while-closed note", async () => {
    await setup();
    leftBehind(replyJsonl(structured(VALID_PLAN)));
    const { c } = start([structured(VALID_PLAN)]);
    expect(store!.settings.get(waveNoteKey(project.id, 1))).toBe(PLAN_FINISHED_CLOSED_NOTE);
    await c.commanderPlan(project.id, 1);
    expect(c.wavesList(project.id)[0]!.note).toBeUndefined();
  });

  it("rebrand: replanning also clears the note as 0.9.5 stored it (old name)", async () => {
    await setup();
    const { c } = start([structured(VALID_PLAN)]);
    store!.settings.set(waveNoteKey(project.id, 1), LEGACY_PLAN_FINISHED_CLOSED_NOTE);
    await c.commanderPlan(project.id, 1);
    expect(c.wavesList(project.id)[0]!.note).toBeUndefined();
  });
});

describe("reviewed is kept with the plan", () => {
  it("survives a restart, and a new plan resets it", async () => {
    await setup();
    const { c } = start([structured(VALID_PLAN), structured(VALID_PLAN)]);
    c.markPlanReviewed(project.id, 1); // no plan yet: nothing to remember
    await c.commanderPlan(project.id, 1);
    expect(c.storedPlan(project.id, 1)!.reviewedAt).toBeUndefined();
    c.markPlanReviewed(project.id, 1);
    expect(c.storedPlan(project.id, 1)!.reviewedAt).toBe(clock().toISOString());

    const restarted = start();
    expect(restarted.c.storedPlan(project.id, 1)!.reviewedAt).toBe(clock().toISOString());
    expect(restarted.startSpy).not.toHaveBeenCalled();

    await c.commanderPlan(project.id, 1);
    expect(c.storedPlan(project.id, 1)!.reviewedAt).toBeUndefined();
  });
});

describe("readPlanReply", () => {
  it("reads the last result line and skips broken lines", async () => {
    await setup();
    const p = join(repos!.root, "t.jsonl");
    writeFileSync(p, replyJsonl({ text: "first" }) + "{not json\n" + replyJsonl(structured({ a: 1 })));
    expect(readPlanReply(p)).toEqual({ structured: { a: 1 }, text: "", isError: false });
    expect(readPlanReply(join(repos!.root, "missing.jsonl"))).toBeUndefined();
  });
});
