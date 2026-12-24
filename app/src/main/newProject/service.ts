// new-project (Wave 12): creates a game project from scratch. Make the folder, `Unity.exe -createProject` (through the
// Unity gate and hang guard), .gitignore/.gitattributes, git (main, then dev), Greenlight's rules in CLAUDE.md, and
// finally the project in the store. A failed run keeps its steps and can be retried from the failed step.
// Everything that touches the machine is injectable, so tests use a fake Unity and temp folders.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  NEW_PROJECT_STEPS,
  projectFolderName,
  UNITY_HUB_URL,
  validateNewProject,
  type NewProjectEditor,
  type NewProjectOptions,
  type NewProjectPathCheck,
  type NewProjectRequest,
  type NewProjectRun,
  type NewProjectStep,
  type NewProjectStepId,
  type NewProjectTemplate,
} from "@shared/wave12";
import type { EnginePack } from "../contracts";
import type { Store } from "../store";
import { git as defaultGit, type GitClient } from "../git";
import { defaultUnityGate, GateTimeoutError, type UnityGate } from "../engines/unity/gate";
import { createTimeoutMessage, killImportWorkers, runGuarded, DEFAULT_QUIT_GRACE_MS, type ImportWorkerKiller } from "../engines/unity/guard";
import { licenceFailure } from "../engines/unity/licence";
import { projectVersionFile, readEditorVersion } from "../engines/unity/editor";
import { envWithPath, spawnProcess, type ProcessRunner, type UnityCommand } from "../engines/unity/run";
import { SETTINGS_PREFIX } from "../projectSetup/service";
import { orderEditors } from "./editors";
import { UNITY_GITATTRIBUTES, UNITY_GITIGNORE } from "./files";
import { LEGACY_PRODUCT_NAME, PRODUCT_NAME } from "@shared/wave14";
import { UNITY_ON_MAC_NOTE } from "@shared/wave16";

/** Settings key for the last location used. */
export const LAST_LOCATION_KEY = "newProject.lastLocation";
export const DEFAULT_FOLDER = `${PRODUCT_NAME} Projects`;
/** rebrand: the default folder 0.9.5 used (Documents\Greenlight Projects). Still the default where it exists. */
export const LEGACY_DEFAULT_FOLDER = `${LEGACY_PRODUCT_NAME.split(" ")[0]} Projects`;
export const FIRST_COMMIT = "New project";
export const RULES_COMMIT = `Add ${PRODUCT_NAME}'s agent rules`;
/** How many lines of Unity's log a failed run shows. */
export const LOG_TAIL_LINES = 40;

export interface NewProjectDeps {
  store: Pick<Store, "projects" | "waves" | "settings">;
  /** The engine registry (main/engines). */
  packs: EnginePack[];
  listEditors(): Promise<NewProjectEditor[]>;
  listTemplates(editorPath: string): Promise<NewProjectTemplate[]>;
  /** How to start the editor (tests: node + a fake Unity). Default: the editor's Unity.exe. */
  unityCommand?(editor: NewProjectEditor): UnityCommand;
  runProcess?: ProcessRunner;
  gate?: UnityGate;
  killImportWorkers?: ImportWorkerKiller;
  /** Folders put in front of PATH for Unity (git for git-URL packages). */
  gitDirs?: string[];
  /** The user's Documents folder. */
  documentsDir: string;
  /** Where Unity's create logs go (outside the project, so the folder stays empty for Unity). */
  logsDir: string;
  git?(path: string): GitClient;
  /** The create time limit in ms (read at the start of every run). Default 20 minutes. */
  timeoutMs?(): number;
  quitGraceMs?: number;
  logPollMs?: number;
  newId?(): string;
  now?(): Date;
  /** On "darwin" creating is refused (default: this machine's). */
  platform?: NodeJS.Platform;
}

export interface NewProjectService {
  options(): Promise<NewProjectOptions>;
  templates(editorVersion: string): Promise<NewProjectTemplate[]>;
  checkPath(location: string, name: string): Promise<NewProjectPathCheck>;
  create(req: NewProjectRequest): Promise<NewProjectRun>;
  retry(runId: string): Promise<NewProjectRun>;
  deleteFolder(runId: string): Promise<NewProjectRun>;
  get(runId: string): NewProjectRun | null;
  /** Resolves once the run's current pass has finished (tests). */
  settled(runId: string): Promise<NewProjectRun>;
  onUpdate(listener: (run: NewProjectRun) => void): () => void;
}

class StepError extends Error {}

const clone = (r: NewProjectRun): NewProjectRun => structuredClone(r);

async function tail(path: string, lines: number): Promise<string | null> {
  try {
    const text = await readFile(path, "utf8");
    return text.trimEnd().split(/\r?\n/).slice(-lines).join("\n") || null;
  } catch {
    return null;
  }
}

export function createNewProjectService(deps: NewProjectDeps): NewProjectService {
  const { store } = deps;
  const runProcess = deps.runProcess ?? spawnProcess;
  const gate = deps.gate ?? defaultUnityGate;
  const killWorkers = deps.killImportWorkers ?? killImportWorkers;
  const gitFor = deps.git ?? ((p: string) => defaultGit(p));
  const now = deps.now ?? (() => new Date());
  const platform = deps.platform ?? process.platform;
  const newId = deps.newId ?? randomUUID;
  const runs = new Map<string, NewProjectRun>();
  const passes = new Map<string, Promise<void>>();
  const listeners = new Set<(run: NewProjectRun) => void>();

  const emit = (run: NewProjectRun): void => {
    const snap = clone(run);
    for (const l of [...listeners]) {
      try {
        l(snap);
      } catch {
        // a broken listener never stops the run
      }
    }
  };

  const defaultLocation = (): string => {
    const last = store.settings.get<string>(LAST_LOCATION_KEY);
    if (typeof last === "string" && last.trim()) return last;
    const legacy = join(deps.documentsDir, LEGACY_DEFAULT_FOLDER);
    return existsSync(legacy) ? legacy : join(deps.documentsDir, DEFAULT_FOLDER);
  };

  const editorsInOrder = async (): Promise<NewProjectEditor[]> =>
    orderEditors(
      await deps.listEditors(),
      store.projects
        .list()
        .filter((p) => p.engine === "unity")
        .map((p) => p.engineVersion),
    );

  async function checkPath(location: string, name: string): Promise<NewProjectPathCheck> {
    const folderName = projectFolderName(name);
    if (!folderName) return { folderName, path: "", ok: false, problem: name.trim() ? "Use some letters or numbers in the name." : "Give the project a name." };
    if (!location.trim()) return { folderName, path: "", ok: false, problem: "Choose where the project goes." };
    const path = join(resolve(location), folderName);
    const bad = (problem: string): NewProjectPathCheck => ({ folderName, path, ok: false, problem });
    const info = await stat(path).catch(() => null);
    if (info && !info.isDirectory()) return bad("There's already a file with that name there. Pick another name or place.");
    if (info && (await readdir(path)).length > 0) return bad("That folder already exists and isn't empty. Pick another name or place.");
    if (store.projects.getByPath(path)) return bad(`That folder is already a project in ${PRODUCT_NAME}.`);
    return { folderName, path, ok: true, problem: null };
  }

  const logPath = (run: NewProjectRun): string => join(deps.logsDir, `new-project-${run.id}.log`);

  async function findEditor(version: string): Promise<NewProjectEditor> {
    const editor = (await deps.listEditors()).find((e) => e.version === version);
    if (!editor) throw new StepError(`Unity ${version} isn't installed any more. Install it with Unity Hub, then retry.`);
    return editor;
  }

  // ---------- steps ----------

  async function stepFolder(run: NewProjectRun): Promise<void> {
    const info = await stat(run.path).catch(() => null);
    if (info && (!info.isDirectory() || (await readdir(run.path)).length > 0)) {
      throw new StepError("That folder already exists and isn't empty.");
    }
    await mkdir(run.path, { recursive: true });
  }

  async function stepUnity(run: NewProjectRun): Promise<void> {
    const editor = await findEditor(run.request.editorVersion);
    // Our own folder (it was empty when we made it): clear what a failed earlier try left, so Unity starts clean.
    await rm(run.path, { recursive: true, force: true });
    await mkdir(run.path, { recursive: true });
    await mkdir(deps.logsDir, { recursive: true });
    const log = logPath(run);
    const command = deps.unityCommand?.(editor) ?? { path: editor.path };
    const args = ["-batchmode", "-quit", "-createProject", run.path];
    if (run.request.template) args.push("-cloneFromTemplate", run.request.template);
    args.push("-logFile", log);
    const limitMs = deps.timeoutMs?.() ?? 20 * 60_000;
    let result;
    try {
      result = await gate.run(() =>
        runGuarded({
          runProcess,
          command,
          args,
          cwd: run.path,
          env: envWithPath(deps.gitDirs ?? [], process.env, command.env ?? {}),
          limitMs,
          quitGraceMs: deps.quitGraceMs ?? DEFAULT_QUIT_GRACE_MS,
          logPollMs: deps.logPollMs ?? 1_000,
          killImportWorkers: killWorkers,
        }),
      );
    } catch (e) {
      if (e instanceof GateTimeoutError) throw new StepError(e.message);
      throw e;
    }
    const failWithLog = async (message: string): Promise<never> => {
      run.logTail = await tail(log, LOG_TAIL_LINES);
      throw new StepError(message);
    };
    if (result.ending === "timeout") await failWithLog(createTimeoutMessage(limitMs));
    if (result.code !== 0 && result.ending !== "closed") {
      const licence = licenceFailure(await readFile(log, "utf8").catch(() => ""), result.code);
      if (licence) await failWithLog(licence);
      await failWithLog(result.code === null ? "Unity couldn't start or was stopped." : `Unity stopped with an error (exit code ${result.code}).`);
    }
    if (!existsSync(projectVersionFile(run.path))) await failWithLog("Unity finished but didn't create the project.");
    run.logTail = null;
  }

  async function stepIgnore(run: NewProjectRun): Promise<void> {
    for (const [file, text] of [
      [".gitignore", UNITY_GITIGNORE],
      [".gitattributes", UNITY_GITATTRIBUTES],
    ] as const) {
      const p = join(run.path, file);
      if (!existsSync(p)) await writeFile(p, text, "utf8");
    }
  }

  async function stepGit(run: NewProjectRun): Promise<void> {
    const g = gitFor(run.path);
    if (!existsSync(join(run.path, ".git"))) {
      await g.run(["init", "-q"]);
      await g.run(["symbolic-ref", "HEAD", "refs/heads/main"]);
    }
    const has = async (ref: string): Promise<boolean> => (await g.exec(["rev-parse", "--verify", "--quiet", `refs/heads/${ref}`])).code === 0;
    if (!(await has("main"))) {
      await g.run(["add", "-A"]);
      await g.run(["commit", "-q", "-m", FIRST_COMMIT]);
    }
    if (!(await has("dev"))) await g.run(["branch", "dev", "main"]);
    await g.run(["checkout", "-q", "dev"]);
  }

  async function stepRules(run: NewProjectRun): Promise<void> {
    const pack = deps.packs.find((p) => p.id === run.request.engine);
    if (!pack) throw new StepError(`${PRODUCT_NAME} has no rules for this engine yet.`);
    await pack.installContext(run.path);
    const g = gitFor(run.path);
    await g.run(["add", "-A"]);
    // Committed on dev so every worker's branch starts with the rules.
    if ((await g.exec(["diff", "--cached", "--quiet"])).code === 1) await g.run(["commit", "-q", "-m", RULES_COMMIT]);
  }

  async function stepRegister(run: NewProjectRun): Promise<void> {
    const name = run.request.name.trim();
    const version = (await readEditorVersion(run.path)) ?? run.request.editorVersion;
    const project =
      store.projects.getByPath(run.path) ?? store.projects.create({ name, path: run.path, engine: run.request.engine as "unity", engineVersion: version });
    const doc = run.request.designDoc?.trim();
    if (doc) {
      if (store.waves.get(project.id, 1)) store.waves.update(project.id, 1, { designText: doc });
      else store.waves.create({ project: project.id, n: 1, designText: doc });
    }
    // A seeded design doc would otherwise make setup count as done: open setup like for an opened folder.
    const setupKey = SETTINGS_PREFIX + project.id;
    if (store.settings.get(setupKey) === null) store.settings.set(setupKey, { projectId: project.id, status: "not-started" });
    run.project = store.projects.touch(project.id);
  }

  const STEP_FNS: Record<NewProjectStepId, (run: NewProjectRun) => Promise<void>> = {
    folder: stepFolder,
    unity: stepUnity,
    ignore: stepIgnore,
    git: stepGit,
    rules: stepRules,
    register: stepRegister,
  };

  async function drive(run: NewProjectRun, from: number): Promise<void> {
    run.status = "running";
    for (let i = from; i < run.steps.length; i++) {
      const step = run.steps[i]!;
      step.state = "running";
      step.startedAt = now().toISOString();
      delete step.finishedAt;
      delete step.error;
      emit(run);
      try {
        await STEP_FNS[step.id](run);
      } catch (e) {
        step.state = "failed";
        step.finishedAt = now().toISOString();
        step.error = e instanceof Error ? e.message : String(e);
        run.status = "failed";
        emit(run);
        return;
      }
      step.state = "done";
      step.finishedAt = now().toISOString();
      emit(run);
    }
    run.status = "done";
    emit(run);
  }

  function start(run: NewProjectRun, from: number): void {
    const pass = drive(run, from).catch((e: unknown) => {
      run.status = "failed";
      const step = run.steps.find((s) => s.state === "running");
      if (step) {
        step.state = "failed";
        step.error = e instanceof Error ? e.message : String(e);
      }
      emit(run);
    });
    passes.set(run.id, pass);
  }

  const mustRun = (id: string): NewProjectRun => {
    const run = runs.get(id);
    if (!run) throw new Error("That new project isn't being created any more.");
    return run;
  };

  return {
    async options() {
      const editors = await editorsInOrder();
      return {
        engines: deps.packs.map((p) => ({ id: p.id, label: p.displayName })),
        editors,
        defaultEditor: editors[0]?.version ?? null,
        defaultLocation: defaultLocation(),
        hubUrl: UNITY_HUB_URL,
      };
    },

    async templates(editorVersion) {
      const editor = (await deps.listEditors()).find((e) => e.version === editorVersion);
      if (!editor) return [{ id: null, label: "Empty project (Unity's defaults)" }];
      return deps.listTemplates(editor.path);
    },

    checkPath,

    async create(req) {
      if (platform === "darwin") throw new Error(UNITY_ON_MAC_NOTE);
      const problems = validateNewProject(req);
      const first = problems.name ?? problems.location ?? problems.editor;
      if (first) throw new Error(first);
      if (!deps.packs.some((p) => p.id === req.engine)) throw new Error(`${PRODUCT_NAME} can't create ${req.engine} projects yet.`);
      const installed = await deps.listEditors();
      if (!installed.length) throw new Error("Install Unity with Unity Hub first.");
      if (!installed.some((e) => e.version === req.editorVersion)) {
        throw new Error(`Unity ${req.editorVersion} isn't installed. Install it with Unity Hub first.`);
      }
      const check = await checkPath(req.location, req.name);
      if (!check.ok) throw new Error(check.problem ?? "That folder can't be used.");
      store.settings.set(LAST_LOCATION_KEY, resolve(req.location));
      const steps: NewProjectStep[] = NEW_PROJECT_STEPS.map((s) => ({ ...s, state: "pending" }));
      const run: NewProjectRun = { id: newId(), request: { ...req, name: req.name.trim() }, path: check.path, status: "running", steps, logTail: null, project: null };
      runs.set(run.id, run);
      start(run, 0);
      return clone(run);
    },

    async retry(runId) {
      const run = mustRun(runId);
      if (run.status !== "failed") throw new Error("Only a failed project can be retried.");
      const from = run.steps.findIndex((s) => s.state === "failed");
      start(run, Math.max(0, from));
      return clone(run);
    },

    async deleteFolder(runId) {
      const run = mustRun(runId);
      if (run.status !== "failed") throw new Error("Only a failed project's folder can be deleted.");
      if (run.project) throw new Error(`This project is already in ${PRODUCT_NAME}; remove it there first.`);
      await rm(run.path, { recursive: true, force: true });
      await rm(logPath(run), { force: true }).catch(() => {});
      run.status = "deleted";
      emit(run);
      return clone(run);
    },

    get: (id) => {
      const r = runs.get(id);
      return r ? clone(r) : null;
    },

    async settled(id) {
      await passes.get(id);
      return clone(mustRun(id));
    },

    onUpdate(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
