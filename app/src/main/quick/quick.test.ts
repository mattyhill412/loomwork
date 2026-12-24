import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CheckSummary, WorkerState, WorkerView } from "@shared/wave";
import type { ManualEdit } from "@shared/wave7";
import { AgentRegistry } from "../agents/registry";
import type { ClaudeCommand } from "../agents/exec";
import { createCommander, type Commander } from "../commander/commander";
import { failedRun, fakePack, makeRepos, REVIEW_MERGE, scriptedClaude, type FakePack, type TestRepos } from "../commander/testkit";
import { quickBumpsKey } from "@shared/wave9";
import { createRelease } from "../release/release";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { createWorkerManager, type WorkerManagerExt } from "../workers/manager";
import { quickChangeBrief } from "./brief";
import { manualEditErrors, parseCompileLog } from "./errors";
import { withLineEndings } from "./files";
import { mergeMessageFor, parseQuickMerge } from "./labels";
import { createQuickChanges, EDIT_INTERRUPTED_NOTE, NOTHING_CHANGED, SHOW_MODELS_RUNNING, type QuickChangeService } from "./service";
import { baseSlug, uniqueSlug } from "./slug";

// Temp repos, the fake claude (scripted reviews, the fake worker) and a fake Unity pack. Never the real claude or Unity.
const workerFixture = (name: string): string => join(__dirname, "..", "workers", "fixtures", name);
const DONE_REPORT = "# Report\n\n## Summary\nMade the frog greener.\n\n## Blocked / follow-ups\nNone.\n";

let repos: TestRepos | null = null;
let store: Store;
let storeOpen = false;
let project: Project;
let pack: FakePack;
let workers: WorkerManagerExt;
let commander: Commander;
let quick: QuickChangeService;
let claude: ReturnType<typeof scriptedClaude>;
let updates: ManualEdit[];

afterEach(() => {
  if (storeOpen) store.close();
  storeOpen = false;
  repos?.cleanup();
  repos = null;
});

function newService(): QuickChangeService {
  return createQuickChanges({
    store,
    workers,
    integrate: (id, o, h) => commander.commanderIntegrate(id, o, h),
    enginePackFor: () => pack,
    git: repos!.gitFor,
    emit: (e) => updates.push(e),
  });
}

async function setup(reviews = 3): Promise<TestRepos> {
  repos = await makeRepos({ versions: ["v0.6.0"] });
  const r = repos;
  // A CRLF code file and an LF one on dev.
  await r.commit(r.main, "Assets/Scripts/Frog.cs", "class Frog {\r\n  int hp = 3;\r\n}\r\n", "frog");
  await r.commit(r.main, "Assets/Scripts/Boss.cs", "class Boss {\n}\n", "boss");
  await r.main.run(["push", "-q", "origin", "dev:refs/heads/v0.6.1"]);
  store = openStore(MEMORY, { now: () => new Date("2026-11-20T12:00:00.000Z") });
  storeOpen = true;
  project = store.projects.create({ name: "Game", path: r.main.repoPath, engine: "unity" });
  pack = fakePack(r);
  const workerClaude: ClaudeCommand = {
    path: process.execPath,
    prefixArgs: [workerFixture("fake-worker.mjs")],
    env: { FAKE_CLAUDE_FIXTURE: workerFixture("worker.jsonl"), FAKE_WORKER_REPORT: DONE_REPORT },
  };
  workers = createWorkerManager({
    store,
    registry: new AgentRegistry(),
    git: r.gitFor,
    enginePackFor: () => pack,
    worktreeRoot: join(r.root, "worktrees"),
    claude: workerClaude,
    logsDir: join(r.root, "logs"),
  });
  const scratch = join(r.root, "claude");
  mkdirSync(scratch);
  claude = scriptedClaude(scratch, Array.from({ length: reviews }, () => ({ text: "", structured: REVIEW_MERGE })));
  commander = createCommander({
    store,
    registry: new AgentRegistry(),
    git: r.gitFor,
    workers,
    enginePackFor: () => pack,
    claude: claude.resolver,
    logsDir: join(r.root, "logs"),
    integrationRoot: join(r.root, "integration"),
  });
  updates = [];
  quick = newService();
  return r;
}

function waitFor(id: number, states: WorkerState[], ms = 20000): Promise<WorkerView> {
  return new Promise((resolve, reject) => {
    const check = (): boolean => {
      const w = workers.get(id);
      if (w && states.includes(w.state)) {
        off();
        clearTimeout(t);
        resolve(w);
        return true;
      }
      return false;
    };
    const off = workers.onUpdate(() => void check());
    const t = setTimeout(() => {
      off();
      reject(new Error(`worker ${id} is ${workers.get(id)?.state}, wanted ${states.join("/")}`));
    }, ms);
    check();
  });
}

const devFile = (r: TestRepos, rel: string): Promise<string> => r.main.run(["show", `dev:${rel}`]);
const devSubjects = async (r: TestRepos): Promise<string[]> => (await r.main.run(["log", "--format=%s", "dev"])).split("\n").filter(Boolean);

describe("slugs", () => {
  it("kebabs the first five words and keeps within the slug limit", () => {
    expect(baseSlug("edit", "Make the frog greener!")).toBe("edit-make-the-frog-greener");
    expect(baseSlug("edit", "Make the frog boss greener and bigger")).toBe("edit-make-the-frog-boss");
    expect(baseSlug("manual", "Fix Frog.cs typo")).toBe("manual-fix-frog-cs-typo");
    expect(baseSlug("edit", "!!!")).toBe("edit-change");
    expect(baseSlug("edit", "Überlong-namedthingthatgoesonandonforever")).toMatch(/^edit-change$|^edit-[a-z0-9-]{1,23}$/);
  });

  it("adds -2, -3 when a name is taken", async () => {
    const taken = new Set(["edit-make-it-pop", "edit-make-it-pop-2"]);
    expect(await uniqueSlug("edit", "Make it pop", (s) => taken.has(s))).toBe("edit-make-it-pop-3");
    expect(await uniqueSlug("edit", "Something else", (s) => taken.has(s))).toBe("edit-something-else");
  });

  it("gives a second quick change with the same title a new slug", async () => {
    await setup(0);
    const req = { projectId: project.id, title: "Make the frog greener", instruction: "Greener please.", target: { kind: "code" as const, paths: ["Assets/Scripts/Frog.cs"] } };
    const a = await quick.quickChangeLaunch(req);
    const b = await quick.quickChangeLaunch(req);
    expect(a.slug).toBe("edit-make-the-frog-greener");
    expect(b.slug).toBe("edit-make-the-frog-greener-2");
    await waitFor(a.id, ["done"]);
    await waitFor(b.id, ["done"]);
  });
});

describe("exact edits from the model editor", () => {
  const part = { path: "Head/Crown", index: "1/0", name: "Crown", twins: 1, nth: 1 };
  const req = () => ({
    projectId: project.id,
    title: "Frog Boss: Crown size",
    target: { kind: "asset" as const, assetPath: "export/Enemies-Frog Boss.glb", assetName: "Frog Boss", area: "Enemies", exportSource: "code" as const, provider: "Game.EnemyModels.LoomworkAssets", providerKey: "Enemies/Frog Boss" },
    edits: [{ kind: "scale" as const, part, before: [1, 1, 1] as [number, number, number], after: [1.3, 1.3, 1.3] as [number, number, number] }],
    description: "give him a cape",
  });

  it("start an ordinary quick-change worker whose brief has the values", async () => {
    await setup(0);
    const w = await quick.assetsEditModel(req());
    expect(w).toMatchObject({ waveN: null, bump: "patch", why: "Quick change: Frog Boss: Crown size" });
    expect(w.slug).toBe("edit-frog-boss-crown-size");
    const brief = readFileSync(join(w.worktree, ".task", "BRIEF.md"), "utf8");
    expect(brief).toContain("after: `(1.3, 1.3, 1.3)`");
    expect(brief).toContain("> give him a cape");
    await waitFor(w.id, ["done"]);
  });

  it("start nothing when the request doesn't check out", async () => {
    await setup(0);
    await expect(quick.assetsEditModel({ ...req(), edits: [{ ...req().edits[0], after: [NaN, 1, 1] }] })).rejects.toThrow(/couldn't be read/);
    await expect(quick.assetsEditModel({ ...req(), edits: [], description: "" })).rejects.toThrow(/Change something first/);
    expect(workers.list(project.id)).toEqual([]);
  });
});

describe("show models built in code", () => {
  const coverage = {
    missing: [{ area: "Enemies", builders: [{ name: "Frog", symbol: "FrogBuilder.Build", path: "Assets/Scripts/FrogBuilder.cs", line: 3, models: 1 }] }],
    aboutMissing: 1,
    hasProvider: false,
  };

  it("starts an ordinary quick-change worker with its own brief, one at a time", async () => {
    await setup(0);
    const w = await quick.assetsShowModels({ projectId: project.id, coverage });
    expect(w).toMatchObject({ waveN: null, bump: "patch", why: "Quick change: Show models built in code" });
    expect(w.slug).toMatch(/^edit-show-models/);
    const brief = readFileSync(join(w.worktree, ".task", "BRIEF.md"), "utf8");
    expect(brief).toContain("# Quick change: Show models built in code");
    expect(brief).toContain("`FrogBuilder.Build` in `Assets/Scripts/FrogBuilder.cs:3`");
    await waitFor(w.id, ["done"]);
    await expect(quick.assetsShowModels({ projectId: project.id, coverage })).rejects.toThrow(SHOW_MODELS_RUNNING);
    await workers.discard(w.id, "discarded");
    const again = await quick.assetsShowModels({ projectId: project.id, coverage });
    await waitFor(again.id, ["done"]);
  });

  it("refuses where Unity can't run, before starting anything", async () => {
    await setup(0);
    pack.runRefusal = () => "No Unity here.";
    await expect(quick.assetsShowModels({ projectId: project.id, coverage })).rejects.toThrow("No Unity here.");
    expect(workers.list(project.id)).toEqual([]);
  });
});

describe("the quick change brief", () => {
  it("quotes the instruction exactly and names the target", () => {
    const instruction = "Make the frog boss *greener*,\nlike a lime.";
    const b = quickChangeBrief({
      title: "Make the frog boss greener",
      instruction,
      target: { kind: "asset", assetPath: "export/FrogBoss.glb", assetName: "Frog Boss", area: "Enemies", exportSource: "code", provider: "Game.Art.Enemies.GreenlightAssets", providerKey: "Enemies/FrogBoss" },
    });
    expect(b).toContain("> Make the frog boss *greener*,\n> like a lime.");
    expect(b).toContain("`export/FrogBoss.glb`");
    expect(b).toContain("**Frog Boss** (area: Enemies)");
    expect(b).toContain("Unity found this model in code");
    expect(b).toContain("built in code by the `GreenlightAssets()` provider `Game.Art.Enemies.GreenlightAssets` under key `Enemies/FrogBoss`: find and edit the code that builds it");
    expect(b).toMatch(/never edit scenes, prefabs or ProjectSettings unless the request clearly needs it/i);
    expect(b).toContain("The compile check passes");
    expect(b).toContain("Existing tests still pass");
    expect(b).toContain("message starting `wip: `");
    expect(b).toContain("The final commit must pass the check, and its message must not start with `wip:`");
    expect(b).toContain("Never amend or rebase");
    for (const s of ["**Summary**", "**Files**", "**Interfaces**", "**Commander steps**", "**Testing**", "**Version impact**", "**Blocked**", "**Follow-ups**"]) expect(b).toContain(s);
  });

  it("says to edit a material's properties", () => {
    const b = quickChangeBrief({ title: "Shinier", instruction: "More shine", target: { kind: "asset", assetPath: "Assets/Art/Frog.mat", assetName: "Frog", area: "Art" } });
    expect(b).toContain("edit this material's properties");
    expect(b).not.toContain("provider");
  });

  it("lists code targets", () => {
    const b = quickChangeBrief({ title: "Faster", instruction: "Speed up", target: { kind: "code", paths: ["Assets/A.cs", "Assets/B.cs"] } });
    expect(b).toContain("- `Assets/A.cs`\n- `Assets/B.cs`");
  });
});

describe("compile errors", () => {
  it("parses Unity lines with file, line and column, project-relative", () => {
    const root = "C:\\proj\\wt";
    const log = [
      "Assets\\Foo.cs(12,5): error CS1002: ; expected",
      "Assets\\Foo.cs(12,5): error CS1002: ; expected",
      "C:\\proj\\wt\\Assets\\Bar.cs(3,1): error CS0103: The name 'x' does not exist",
      "Assets/Baz.cs(1,1): warning CS0414: unused",
      "error CS2001: Source file 'Missing.cs' could not be found.",
    ].join("\r\n");
    const errs = parseCompileLog(log, root);
    expect(errs[0]).toEqual({ file: "Assets/Foo.cs", line: 12, column: 5, message: "CS1002: ; expected" });
    if (process.platform === "win32") expect(errs[1]).toMatchObject({ file: "Assets/Bar.cs", line: 3, column: 1 });
    expect(errs[2]).toEqual({ message: "CS2001: Source file 'Missing.cs' could not be found." });
    expect(errs).toHaveLength(3);
  });

  it("falls back to the summary's errors without a log", () => {
    const s: CheckSummary = { ok: false, headline: "1 compile error", errors: [{ file: "Assets\\A.cs", line: 2, message: "CS1002: ; expected" }] };
    expect(manualEditErrors(s, "/x")).toEqual([{ file: "Assets/A.cs", line: 2, message: "CS1002: ; expected" }]);
  });
});

describe("labels", () => {
  it("names wave-less merges and reads them back", () => {
    expect(mergeMessageFor("task/edit-frog", { waveN: null, why: "Quick change: Make the frog boss greener" })).toBe(
      "Merge task/edit-frog (quick change: Make the frog boss greener)",
    );
    expect(mergeMessageFor("task/alpha", { waveN: 2, why: "Quick change: x" })).toBe("Merge task/alpha");
    expect(mergeMessageFor("task/alpha", { waveN: null, why: "new enemy" })).toBe("Merge task/alpha");
    expect(parseQuickMerge("Merge task/manual-fix (manual edit: Fix typo)")).toEqual({ branch: "task/manual-fix", kind: "manual edit", title: "Fix typo" });
    expect(parseQuickMerge("Merge task/alpha")).toBeNull();
  });

  it("keeps line endings", () => {
    expect(withLineEndings("a\nb\r\nc", "x\r\ny")).toBe("a\r\nb\r\nc");
    expect(withLineEndings("\uFEFFa\r\nb", "x\ny")).toBe("a\nb");
    expect(withLineEndings("a\r\nb", null)).toBe("a\nb");
  });
});

describe("quick changes", () => {
  it("launches a wave-less worker with the generated brief, which integrates into dev and reads clearly in Release notes", async () => {
    const r = await setup(1);
    const w = await quick.quickChangeLaunch({
      projectId: project.id,
      title: "Make the frog boss greener",
      instruction: "Make the frog boss greener.",
      target: { kind: "asset", assetPath: "Assets/Art/Frog.mat", assetName: "Frog", area: "Art" },
    });
    expect(w).toMatchObject({ waveN: null, slug: "edit-make-the-frog-boss", bump: "patch", why: "Quick change: Make the frog boss greener" });
    const brief = readFileSync(join(w.worktree, ".task", "BRIEF.md"), "utf8");
    expect(brief).toContain("> Make the frog boss greener.");
    expect(brief).toContain("edit this material's properties");
    await waitFor(w.id, ["done"]);
    // What the worker did.
    await r.commit(r.gitFor(w.worktree), "Assets/Art/Frog.mat", "color: green\n", "Greener frog material");

    const out = await commander.commanderIntegrate(w.id);
    expect(out.merged).toBe(true);
    expect(workers.get(w.id)!.state).toBe("merged");
    expect(await devFile(r, "Assets/Art/Frog.mat")).toBe("color: green\n");
    expect((await devSubjects(r))[0]).toBe("Merge task/edit-make-the-frog-boss (quick change: Make the frog boss greener)");

    const release = createRelease({ store, git: r.gitFor });
    const pv = await release.releasePreview(project.id);
    expect(pv.notes).toContain("## Fixes\n\n- Make the frog boss greener (quick change, patch).");
    expect(pv.notes).not.toContain("Greener frog material");
    expect(pv.suggested).toMatchObject({ bump: "patch", next: "v0.6.2" });
    expect(pv.commits.map((c) => c.subject)).toContain("Merge task/edit-make-the-frog-boss (quick change: Make the frog boss greener)");
  });

  it("worker-lifecycle: a quick change's own bump (minor) is stored and counted by the release preview", async () => {
    const r = await setup(1);
    const w = await quick.quickChangeLaunch({
      projectId: project.id,
      title: "Add a frog hat",
      instruction: "Give the frog boss a hat.",
      target: { kind: "asset", assetPath: "Assets/Art/Frog.mat", assetName: "Frog", area: "Art" },
      bump: "minor",
    });
    expect(w.bump).toBe("minor");
    expect(store.settings.get(quickBumpsKey(project.id))).toEqual({ [w.branch]: "minor" });
    await waitFor(w.id, ["done"]);
    await r.commit(r.gitFor(w.worktree), "Assets/Art/Hat.mat", "hat\n", "Hat");
    expect((await commander.commanderIntegrate(w.id)).merged).toBe(true);
    // A plain hand commit on top counts as a patch; the quick change's minor wins.
    await r.commit(r.main, "notes.txt", "x\n", "Hand note");

    const pv = await createRelease({ store, git: r.gitFor }).releasePreview(project.id);
    expect(pv.suggested).toMatchObject({ bump: "minor", next: "v0.7.0" });
    expect(pv.suggested.why).toMatch(/quick change "Add a frog hat" \(minor\)/);
    expect(pv.notes).toContain("## New\n\n- Add a frog hat (quick change, minor).");
    expect(pv.notes).toContain("## Other\n\n- Hand note.");
  });

  it("refuses a request with no instruction or target", async () => {
    await setup(0);
    await expect(quick.quickChangeLaunch({ projectId: project.id, title: "x", instruction: " ", target: { kind: "code", paths: ["a.cs"] } })).rejects.toThrow(/what you'd like changed/);
    await expect(quick.quickChangeLaunch({ projectId: project.id, title: "x", instruction: "y", target: { kind: "code", paths: [] } })).rejects.toThrow(/files/);
  });
});

describe("manual edits", () => {
  it("starts with its own branch and worktree from dev, no agent", async () => {
    const r = await setup(0);
    const e = await quick.manualEditStart(project.id, "Fix the frog's HP");
    expect(e).toMatchObject({ slug: "manual-fix-the-frogs-hp", branch: "task/manual-fix-the-frogs-hp", state: "editing", changedFiles: [], title: "Fix the frog's HP" });
    expect(await r.main.branchExists(e.branch)).toBe(true);
    expect(existsSync(join(e.worktree, "Assets", "Scripts", "Frog.cs"))).toBe(true);
    expect(pack.prepared.map((p) => p.worktree)).toContain(e.worktree);
    expect(workers.get(e.workerId)).toMatchObject({ state: "editing", waveN: null, bump: "patch" });
    expect((await quick.manualEditList(project.id)).map((x) => x.workerId)).toEqual([e.workerId]);
    const again = await quick.manualEditStart(project.id, "Fix the frog's HP");
    expect(again.slug).toBe("manual-fix-the-frogs-hp-2");
    expect((await quick.manualEditList(project.id)).map((x) => x.workerId)).toEqual([again.workerId, e.workerId]);
  });

  it("writes and reverts in its own copy, keeping line endings, and refuses unsafe paths", async () => {
    const r = await setup(0);
    const e = await quick.manualEditStart(project.id, "Tweak frog");
    const crlf = join(e.worktree, "Assets", "Scripts", "Frog.cs");
    const after = await quick.manualEditWrite(e.workerId, "Assets/Scripts/Frog.cs", "class Frog {\n  int hp = 5;\n}\n");
    expect(readFileSync(crlf, "utf8")).toBe("class Frog {\r\n  int hp = 5;\r\n}\r\n");
    expect(after.changedFiles).toEqual(["Assets/Scripts/Frog.cs"]);
    await quick.manualEditWrite(e.workerId, "Assets/Scripts/Boss.cs", "class Boss {\r\n  // big\r\n}\r\n");
    expect(readFileSync(join(e.worktree, "Assets", "Scripts", "Boss.cs"), "utf8")).toBe("class Boss {\n  // big\n}\n");
    const added = await quick.manualEditWrite(e.workerId, "Assets/New/Toad.cs", "\uFEFFclass Toad {}\n");
    expect(readFileSync(join(e.worktree, "Assets", "New", "Toad.cs"))[0]).toBe(0x63); // no BOM
    expect(added.changedFiles).toEqual(["Assets/New/Toad.cs", "Assets/Scripts/Boss.cs", "Assets/Scripts/Frog.cs"]);
    expect((await quick.manualEditRead(e.workerId, "Assets/New/Toad.cs")).text).toBe("class Toad {}\n");

    await expect(quick.manualEditWrite(e.workerId, "../escape.cs", "x")).rejects.toThrow(/isn't part of this project/);
    await expect(quick.manualEditWrite(e.workerId, "C:/Windows/x.cs", "x")).rejects.toThrow(/isn't part of this project/);
    await expect(quick.manualEditWrite(e.workerId, "Library/x.json", "x")).rejects.toThrow(/isn't part of this project/);
    await expect(quick.manualEditWrite(e.workerId, "Assets/Art/frog.png", "x")).rejects.toThrow(/Only code and text files/);
    await expect(quick.manualEditWrite(e.workerId, "NewRoot.cs", "x")).rejects.toThrow(/Assets folder/);
    await expect(quick.manualEditWrite(e.workerId, "Assets/Scripts/Frog.cs.meta", "x")).rejects.toThrow(/Only code and text files/);

    await quick.manualEditRevert(e.workerId, "Assets/Scripts/Frog.cs");
    expect(readFileSync(crlf, "utf8")).toBe("class Frog {\r\n  int hp = 3;\r\n}\r\n");
    const reverted = await quick.manualEditRevert(e.workerId, "Assets/New/Toad.cs");
    expect(existsSync(join(e.worktree, "Assets", "New", "Toad.cs"))).toBe(false);
    expect(reverted.changedFiles).toEqual(["Assets/Scripts/Boss.cs"]);
    // The main checkout is never touched.
    expect(readFileSync(join(r.main.repoPath, "Assets", "Scripts", "Boss.cs"), "utf8")).toBe("class Boss {\n}\n");
  });

  it("refuses to finish with nothing changed", async () => {
    await setup(0);
    const e = await quick.manualEditStart(project.id, "Nothing");
    await expect(quick.manualEditFinish(e.workerId)).rejects.toThrow(NOTHING_CHANGED);
    expect((await quick.manualEditGet(e.workerId)).state).toBe("editing");
  });

  it("reports parsed compile errors and stays editable", async () => {
    const r = await setup(0);
    const e = await quick.manualEditStart(project.id, "Break it");
    await quick.manualEditWrite(e.workerId, "Assets/Scripts/Boss.cs", "class Boss {\n  int x\n}\n");
    const log = join(r.root, "compile.log");
    writeFileSync(log, `${e.worktree}\\Assets\\Scripts\\Boss.cs(2,8): error CS1002: ; expected\n`);
    pack.result = { ok: false, headline: "1 compile error", errors: [{ file: "Assets/Scripts/Boss.cs", line: 2, message: "CS1002: ; expected" }], logPath: log };
    const out = await quick.manualEditFinish(e.workerId);
    expect(out.state).toBe("compile-failed");
    expect(out.compile?.headline).toBe("1 compile error");
    if (process.platform === "win32") expect(out.compile?.errors).toEqual([{ file: "Assets/Scripts/Boss.cs", line: 2, column: 8, message: "CS1002: ; expected" }]);
    expect(pack.checks.map((c) => c.path)).toEqual([e.worktree]);
    expect(updates.some((u) => u.state === "compiling" && u.stage === "Compiling your copy…")).toBe(true);
    expect(claude.calls()).toHaveLength(0); // never got to the integration review
    // The commit is on the task branch, not dev.
    expect((await r.gitFor(e.worktree).run(["log", "-1", "--format=%s"])).trim()).toBe("Manual edit: Break it");
    expect(await devFile(r, "Assets/Scripts/Boss.cs")).toBe("class Boss {\n}\n");

    const fixed = await quick.manualEditWrite(e.workerId, "Assets/Scripts/Boss.cs", "class Boss {\n  int x;\n}\n");
    expect(fixed.state).toBe("editing");
  });

  it("compiles, test-merges and merges, then cleans up its copy", async () => {
    const r = await setup(1);
    const e = await quick.manualEditStart(project.id, "Bigger boss");
    await quick.manualEditWrite(e.workerId, "Assets/Scripts/Boss.cs", "class Boss {\n  int size = 2;\n}\n");
    const out = await quick.manualEditFinish(e.workerId, { message: "Make the boss bigger" });
    expect(out.state).toBe("merged");
    expect(out.integrate?.merged).toBe(true);
    expect(await devFile(r, "Assets/Scripts/Boss.cs")).toBe("class Boss {\n  int size = 2;\n}\n");
    const subjects = await devSubjects(r);
    expect(subjects[0]).toBe("Merge task/manual-bigger-boss (manual edit: Bigger boss)");
    expect((await r.main.run(["log", "-1", "--format=%s", "dev^2"])).trim()).toBe("Make the boss bigger");
    expect(existsSync(e.worktree)).toBe(false);
    expect(await r.main.branchExists(e.branch)).toBe(false);
    expect(workers.get(e.workerId)!.state).toBe("removed");
    expect(await quick.manualEditList(project.id)).toEqual([]);
    expect((await quick.manualEditGet(e.workerId)).state).toBe("merged");
    const stagesSeen = updates.map((u) => u.stage).filter(Boolean);
    expect(stagesSeen).toContain("Compiling your copy…");
    expect(stagesSeen).toContain("Running EditMode tests…");
    expect(stagesSeen).toContain("Merging into dev…");
    expect(updates.map((u) => u.state)).toEqual(expect.arrayContaining(["compiling", "testing", "merged"]));
    // Its own copy was compiled before the integration copy.
    expect(pack.checks[0].path).toBe(e.worktree);
  });

  it("goes to test-failed when the test-merge holds it back, then merges after a fix", async () => {
    const r = await setup(2);
    const e = await quick.manualEditStart(project.id, "Speedy frog");
    await quick.manualEditWrite(e.workerId, "Assets/Scripts/Frog.cs", "class Frog {\n  int hp = 3; int speed = 9;\n}\n");
    pack.tests = (mode) => (mode === "edit" ? failedRun("edit", ["FrogTests.Speed"]) : { ok: true, headline: "ok", errors: [] });
    const held = await quick.manualEditFinish(e.workerId);
    expect(held.state).toBe("test-failed");
    expect(held.integrate?.heldBack).toBe(true);
    expect(held.integrate?.merged).toBe(false);
    expect(await devFile(r, "Assets/Scripts/Frog.cs")).toBe("class Frog {\r\n  int hp = 3;\r\n}\r\n");
    expect(existsSync(e.worktree)).toBe(true);

    pack.tests = undefined;
    const fixed = await quick.manualEditWrite(e.workerId, "Assets/Scripts/Frog.cs", "class Frog {\n  int hp = 3; int speed = 4;\n}\n");
    expect(fixed.state).toBe("editing");
    const merged = await quick.manualEditFinish(e.workerId);
    expect(merged.state).toBe("merged");
    expect(await devFile(r, "Assets/Scripts/Frog.cs")).toBe("class Frog {\r\n  int hp = 3; int speed = 4;\r\n}\r\n");
  });

  it("finishes again without new changes after a held-back test", async () => {
    await setup(2);
    const e = await quick.manualEditStart(project.id, "Retry");
    await quick.manualEditWrite(e.workerId, "Assets/Scripts/Boss.cs", "class Boss { }\n");
    pack.tests = () => failedRun("edit", ["T.Flaky"]);
    expect((await quick.manualEditFinish(e.workerId)).state).toBe("test-failed");
    pack.tests = undefined;
    expect((await quick.manualEditFinish(e.workerId)).state).toBe("merged");
  });

  it("discards, but not while compiling", async () => {
    const r = await setup(0);
    const e = await quick.manualEditStart(project.id, "Throwaway");
    await quick.manualEditWrite(e.workerId, "Assets/Scripts/Boss.cs", "class Boss { int nope; }\n");
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const fail: CheckSummary = { ok: false, headline: "1 compile error", errors: [{ message: "CS1002: ; expected" }] };
    pack.check = async () => {
      await gate;
      return fail;
    };
    const finishing = quick.manualEditFinish(e.workerId);
    // Wait for it to reach the compile step (slow CI machines can take well over 300 ms).
    for (let i = 0; i < 200 && (await quick.manualEditGet(e.workerId)).state !== "compiling"; i++) await new Promise((res) => setTimeout(res, 50));
    expect((await quick.manualEditGet(e.workerId)).state).toBe("compiling");
    await expect(quick.manualEditDiscard(e.workerId)).rejects.toThrow(/being tested/);
    await expect(quick.manualEditWrite(e.workerId, "Assets/Scripts/Boss.cs", "x")).rejects.toThrow(/being tested/);
    await expect(quick.manualEditFinish(e.workerId)).rejects.toThrow(/already being tested/);
    release();
    expect((await finishing).state).toBe("compile-failed");

    await quick.manualEditDiscard(e.workerId);
    expect(existsSync(e.worktree)).toBe(false);
    expect(await r.main.branchExists(e.branch)).toBe(false);
    expect(workers.get(e.workerId)!.state).toBe("discarded");
    expect((await quick.manualEditGet(e.workerId)).state).toBe("discarded");
    expect(await quick.manualEditList(project.id)).toEqual([]);
    expect(await r.main.currentBranch()).toBe("dev");
    expect(await devFile(r, "Assets/Scripts/Boss.cs")).toBe("class Boss {\n}\n");
  });

  it("puts edits a closed app left compiling or testing back to editing, with a note", async () => {
    await setup(0);
    const a = await quick.manualEditStart(project.id, "Was compiling");
    const b = await quick.manualEditStart(project.id, "Was testing");
    const c = await quick.manualEditStart(project.id, "Was failing");
    workers.setManualState(a.workerId, { state: "compiling" });
    workers.setManualState(b.workerId, { state: "testing" });
    workers.setManualState(c.workerId, { state: "compile-failed" });
    quick = newService();
    expect(await quick.manualEditGet(a.workerId)).toMatchObject({ state: "editing", note: EDIT_INTERRUPTED_NOTE });
    expect(await quick.manualEditGet(b.workerId)).toMatchObject({ state: "editing", note: EDIT_INTERRUPTED_NOTE });
    expect((await quick.manualEditGet(c.workerId)).state).toBe("compile-failed");
    expect(workers.get(b.workerId)!.lastText).toBe(EDIT_INTERRUPTED_NOTE);
  });
});

describe("test-speed: a manual edit's testing level", () => {
  it("threads the level from Finish through the integration test-merge", async () => {
    await setup(1);
    const e = await quick.manualEditStart(project.id, "Tiny boss");
    await quick.manualEditWrite(e.workerId, "Assets/Scripts/Boss.cs", "class Boss {\n  int size = 1;\n}\n");
    const out = await quick.manualEditFinish(e.workerId, { testLevel: "minimal" });
    expect(out.state).toBe("merged");
    expect(out.integrate?.testing?.level).toBe("minimal");
    expect(pack.testRuns.map((t) => t.mode)).toEqual(["edit"]); // no PlayMode at minimal
  });
});
