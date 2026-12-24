// Player builds: test, build and screenshot dev's current commit in the commander's integration worktree
// (never the main checkout, whose editor may be open). One build at a time per project; more are queued.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BuildInfo, BuildStage, BuildStartOptions, TestCounts } from "@shared/release";
import type { CheckSummary } from "@shared/wave";
import { acquireIntegrationLock, ensureIntegrationWorktreeAt, integrationPathFor } from "../commander";
import type { EnginePack } from "../contracts";
import { git as realGit, type GitClient } from "../git";
import type { Project, Store } from "../store";
import { buildsRepo } from "./repo";
import type { ScreenshotCapturer } from "./screenshots";
import { PRODUCT_NAME } from "@shared/wave14";

export const NO_BUILD_MESSAGE = "No build yet. Build the game from the Builds view first.";

export class BuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BuildError";
  }
}

export interface BuildServiceDeps {
  store: Pick<Store, "db" | "projects">;
  enginePackFor: (p: Project) => EnginePack | null;
  /** Integration worktrees live at `<integrationRoot>/<project id>/_integrate` (shared with the commander). */
  integrationRoot: string;
  /** `<userData>/builds`. Each build goes in `<buildsDir>/<projectId>/<buildId>/`. */
  buildsDir: string;
  git?: (repoPath: string) => GitClient;
  now?: () => Date;
  /** Screenshot taker; null skips screenshots. */
  capturer?: ScreenshotCapturer | null;
  /** Starts the game, detached. */
  launch?: (exePath: string) => void;
  /** Called with every state change (pushed to the renderer). Must not throw. */
  emit?: (b: BuildInfo) => void;
  /** Opens Explorer on a path. */
  showItem?: (path: string) => void;
}

export interface BuildService {
  list(projectId: string): BuildInfo[];
  start(projectId: string, opts?: BuildStartOptions): BuildInfo;
  cancel(buildId: number): Promise<void>;
  playLatest(projectId: string): Promise<void>;
  /** Launches one ok build's exe. */
  play(buildId: number): Promise<void>;
  /** The build's `index`th screenshot as a PNG data URL. */
  screenshot(buildId: number, index: number): Promise<string>;
  showInFolder(buildId: number): Promise<void>;
  /** Resolves when the project's queue is empty (tests). */
  idle(projectId: string): Promise<void>;
}

export const defaultLaunch = (exePath: string): void => {
  const child = spawn(exePath, [], { cwd: dirname(exePath), detached: true, stdio: "ignore", windowsHide: false });
  child.on("error", () => {});
  child.unref();
};

async function folderSize(dir: string): Promise<number> {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += await folderSize(p);
    else if (e.isFile()) total += (await stat(p)).size;
  }
  return total;
}

const LABEL = { edit: "EditMode", play: "PlayMode" } as const;

/** A test run that found nothing to run (no tests of that kind) isn't a failure for a build. */
const noTestsRan = (s: CheckSummary): boolean => !s.ok && s.tests !== undefined && s.tests.failed === 0 && s.errors.length === 0;

function testFailure(mode: "edit" | "play", s: CheckSummary): string {
  const names = s.failedTests?.length ? s.failedTests : s.errors.map((e) => e.message);
  const shown = names.slice(0, 3).join(", ");
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  const detail = shown && shown !== s.headline ? ` (${shown}${more})` : "";
  return `The ${LABEL[mode]} tests didn't pass, so the game wasn't built: ${s.headline}${detail}.`;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

class Cancelled extends Error {}

export function createBuildService(deps: BuildServiceDeps): BuildService {
  const now = deps.now ?? (() => new Date());
  const repo = buildsRepo(deps.store.db, now);
  const gitFor = deps.git ?? ((p: string) => realGit(p));
  const capturer = deps.capturer === undefined ? null : deps.capturer;
  const launch = deps.launch ?? defaultLaunch;
  const stages = new Map<number, BuildStage>();
  const controllers = new Map<number, AbortController>();
  const queues = new Map<string, Promise<void>>();

  // A build left queued or running means the app closed mid-build: it never finished.
  for (const b of repo.unfinished()) {
    repo.update(b.id, { status: "failed", finishedAt: now().toISOString(), error: `${PRODUCT_NAME} closed before this build finished.` });
  }

  const view = (b: BuildInfo): BuildInfo => {
    const stage = stages.get(b.id);
    return stage && b.status === "running" ? { ...b, stage } : b;
  };
  const emit = (b: BuildInfo): BuildInfo => {
    const v = view(b);
    try {
      deps.emit?.(v);
    } catch {
      // a closed window must not break the build
    }
    return v;
  };

  function project(id: string): Project {
    const p = deps.store.projects.get(id);
    if (!p) throw new BuildError(`Project ${id} not found.`);
    return p;
  }

  async function run(buildId: number, p: Project, runTests: boolean): Promise<void> {
    const ac = controllers.get(buildId) ?? new AbortController();
    controllers.set(buildId, ac);
    const signal = ac.signal;
    const dir = join(deps.buildsDir, p.id, String(buildId));
    const playerDir = join(dir, "player");
    const logPath = join(dir, "build.log");
    const log = async (line: string): Promise<void> => {
      try {
        await appendFile(logPath, `[${now().toISOString()}] ${line}\n`, "utf8");
      } catch {
        // logging is best effort
      }
    };
    const stage = (s: BuildStage): void => {
      stages.set(buildId, s);
      emit(repo.get(buildId)!);
    };
    const check = (): void => {
      if (signal.aborted) throw new Cancelled();
    };
    let worktree: string | null = null;
    let release: (() => void) | null = null;
    const tests: { edit?: TestCounts; play?: TestCounts } = {};

    try {
      await mkdir(dir, { recursive: true });
      stages.set(buildId, "preparing");
      emit(repo.update(buildId, { status: "running", logPath }));
      await log(`Build ${buildId} of ${p.name} (${p.path}).`);

      const pack = deps.enginePackFor(p);
      if (!pack?.buildPlayer) throw new BuildError(`${PRODUCT_NAME} can't build games for this project's engine yet.`);
      const refusal = pack.runRefusal?.(); // mac-core: before waiting for or making the integration copy
      if (refusal) throw new BuildError(refusal);

      // The integration copy is shared with merges: wait for one that's running (cancel still works while waiting).
      const intPath = integrationPathFor(deps.integrationRoot, p.id);
      release = await acquireIntegrationLock(intPath, "build", {
        signal,
        onWait: (holder) => {
          if (holder.user === "merge") stage("waiting-for-merge");
        },
      });
      if (stages.get(buildId) !== "preparing") stage("preparing");
      check();
      worktree = await ensureIntegrationWorktreeAt(gitFor, p, pack, intPath);
      const commit = (await gitFor(worktree).run(["rev-parse", "HEAD"])).trim();
      emit(repo.update(buildId, { commit }));
      await log(`Building dev at ${commit} in ${worktree}.`);
      check();

      if (runTests) {
        for (const mode of ["edit", "play"] as const) {
          stage(mode === "edit" ? "testing-edit" : "testing-play");
          await log(`Running ${LABEL[mode]} tests.`);
          const s = await pack.runTests(worktree, mode, { signal });
          check();
          if (s.tests) tests[mode] = s.tests;
          emit(repo.update(buildId, { tests }));
          await log(`${LABEL[mode]}: ${s.headline}${s.logPath ? ` (log: ${s.logPath})` : ""}`);
          if (noTestsRan(s)) continue;
          if (!s.ok) throw new BuildError(testFailure(mode, s));
        }
      } else {
        await log("Tests skipped.");
      }

      stage("building");
      await log("Building the player.");
      const res = await pack.buildPlayer(worktree, playerDir, { signal });
      if (res.logPath && existsSync(res.logPath)) {
        // The worktree's log is overwritten by the next build: keep a copy with this build.
        await copyFile(res.logPath, join(dir, "unity-build.log")).catch(() => {});
        await log(`Unity's build log: ${join(dir, "unity-build.log")}`);
      }
      check();
      if (!res.ok || !res.exePath) throw new BuildError(res.error ?? "Unity didn't produce the game exe.");
      const sizeBytes = await folderSize(playerDir);
      emit(repo.update(buildId, { exePath: res.exePath, sizeBytes }));
      await log(`Built ${res.exePath} (${sizeBytes} bytes).`);

      let screenshots: string[] = [];
      if (capturer) {
        stage("screenshots");
        try {
          screenshots = (await capturer(res.exePath, join(dir, "screenshots"), { signal, log: (l) => void log(l) })).filter((f) => existsSync(f));
          await log(screenshots.length ? `Took ${screenshots.length} screenshots.` : "No screenshots were taken.");
        } catch (e) {
          await log(`No screenshots: ${message(e)}`);
        }
        check();
      } else {
        await log("Screenshots skipped.");
      }

      stages.delete(buildId);
      emit(repo.update(buildId, { status: "ok", screenshots, finishedAt: now().toISOString() }));
      await log("Build OK.");
    } catch (e) {
      stages.delete(buildId);
      if (e instanceof Cancelled || signal.aborted) {
        await log("Cancelled.");
        emit(repo.update(buildId, { status: "cancelled", finishedAt: now().toISOString() }));
      } else {
        const error = e instanceof BuildError ? e.message : `Something went wrong while building: ${message(e)}`;
        await log(`Failed: ${error}`);
        emit(repo.update(buildId, { status: "failed", error, finishedAt: now().toISOString() }));
      }
    } finally {
      controllers.delete(buildId);
      // Leave the integration worktree on a clean, detached dev (a Unity build can touch tracked files).
      if (worktree) {
        try {
          const g = gitFor(worktree);
          await g.run(["reset", "-q", "--hard"]);
          await g.run(["checkout", "-q", "--detach", "-f", "dev"]);
        } catch {
          // the next build or integrate checks out dev again
        }
      }
      release?.();
    }
  }

  return {
    list(projectId) {
      project(projectId);
      return repo.list(projectId).map(view);
    },

    start(projectId, opts = {}) {
      const p = project(projectId);
      if (opts.version !== undefined && (typeof opts.version !== "string" || !opts.version.trim())) {
        throw new BuildError("The build's version must be a non-empty string.");
      }
      const b = repo.create(p.id, opts.version ?? null);
      controllers.set(b.id, new AbortController());
      const prev = queues.get(p.id) ?? Promise.resolve();
      const next = prev.then(async () => {
        const fresh = repo.get(b.id);
        if (!fresh || fresh.status !== "queued") return; // cancelled while queued
        await run(b.id, p, opts.runTests !== false);
      });
      queues.set(p.id, next.catch(() => {}));
      return emit(b);
    },

    async cancel(buildId) {
      const b = repo.get(buildId);
      if (!b) throw new BuildError(`Build ${buildId} not found.`);
      if (b.status === "queued") {
        controllers.delete(buildId);
        emit(repo.update(buildId, { status: "cancelled", finishedAt: now().toISOString() }));
        return;
      }
      if (b.status !== "running") return;
      controllers.get(buildId)?.abort();
    },

    async playLatest(projectId) {
      project(projectId);
      const b = repo.latestOk(projectId);
      if (!b?.exePath) throw new BuildError(NO_BUILD_MESSAGE);
      if (!existsSync(b.exePath)) throw new BuildError("The latest build's files are gone. Build the game again from the Builds view.");
      launch(b.exePath);
    },

    async play(buildId) {
      const b = repo.get(buildId);
      if (!b || b.status !== "ok" || !b.exePath) throw new BuildError("Only finished, successful builds can be played.");
      if (!existsSync(b.exePath)) throw new BuildError("This build's files are gone. Build the game again.");
      launch(b.exePath);
    },

    async screenshot(buildId, index) {
      const b = repo.get(buildId);
      const file = b?.screenshots[index];
      if (!file) throw new BuildError("That screenshot doesn't exist.");
      return `data:image/png;base64,${(await readFile(file)).toString("base64")}`;
    },

    async showInFolder(buildId) {
      const b = repo.get(buildId);
      if (!b) throw new BuildError(`Build ${buildId} not found.`);
      const target = b.exePath && existsSync(b.exePath) ? b.exePath : b.logPath && existsSync(b.logPath) ? b.logPath : null;
      if (!target) throw new BuildError("This build's files are gone.");
      deps.showItem?.(target);
    },

    async idle(projectId) {
      await (queues.get(projectId) ?? Promise.resolve());
    },
  };
}
