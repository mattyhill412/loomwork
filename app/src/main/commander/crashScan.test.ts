// crash-scan: the integrate flow refuses a branch with files a crash damaged. Temp repos and the scripted claude only.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentRegistry } from "../agents/registry";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { createCommander, type Commander } from "./commander";
import { fakePack, fakeWorkers, makeRepos, REVIEW_MERGE, scriptedClaude, structured, VALID_PLAN, type FakeWorkers, type TestRepos } from "./testkit";

let repos: TestRepos;
let store: Store;
let project: Project;
let workers: FakeWorkers;
let commander: Commander;

async function setup(): Promise<void> {
  repos = await makeRepos({ versions: ["v0.3.0"] });
  store = openStore(MEMORY, { now: () => new Date("2026-11-22T12:00:00.000Z") });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  const pack = fakePack(repos, ["src/alpha/file.txt", "src/beta/file.txt"]);
  workers = fakeWorkers(repos, async (t, wt) => {
    if (t.slug === "alpha") {
      // A crash left the committed file full of nulls, and emptied the README.
      await repos.commit(wt, "src/alpha/file.txt", "\0".repeat(2000), "wip: alpha");
      await repos.commit(wt, "README.md", "", "Add alpha");
    } else {
      await repos.commit(wt, `src/${t.slug}/file.txt`, `${t.slug} work\n`, `Add ${t.slug}`);
    }
  });
  const scratch = join(repos.root, "claude");
  mkdirSync(scratch);
  const claude = scriptedClaude(scratch, [structured(VALID_PLAN), structured(REVIEW_MERGE), structured(REVIEW_MERGE)]);
  commander = createCommander({
    store,
    registry: new AgentRegistry(),
    git: repos.gitFor,
    workers,
    enginePackFor: () => pack,
    claude: claude.resolver,
    logsDir: join(repos.root, "logs"),
    integrationRoot: join(repos.root, "integration"),
    now: () => new Date("2026-11-22T12:00:00.000Z"),
  });
  commander.wavesSaveDoc(project.id, 1, "Wave 1: alpha and beta.");
  await commander.commanderLaunch(await commander.commanderPlan(project.id, 1));
}

afterEach(() => {
  store?.close();
  repos?.cleanup();
});

describe("merge guard for crash damage", () => {
  it("refuses a branch with damaged files and leaves dev alone, then merges a healthy one", async () => {
    await setup();
    const before = await repos.main.revParse("dev");
    await expect(commander.commanderIntegrate(workers.finish("alpha").id)).rejects.toThrow(
      "This branch has files damaged by a crash: README.md, src/alpha/file.txt. Resume the worker to fix them.",
    );
    expect(await repos.main.revParse("dev")).toBe(before);
    expect(workers.bySlug("alpha").state).toBe("done");
    // The refusal came before the review, so the next merge still gets its review reply.
    const out = await commander.commanderIntegrate(workers.finish("beta").id);
    expect(out.merged).toBe(true);
  });
});
