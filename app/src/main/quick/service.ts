// Changes outside a wave: quick changes by the user's Claude (a worker with no wave and a generated brief) and
// manual edits (a worker with no agent: the user edits files in its own copy, then Loomwork compiles that copy and
// runs the usual integration test-merge, which merges into dev only when the check and tests pass).
// Everything is injected so tests use temp repos, the fake claude and a fake engine pack.
import { existsSync } from "node:fs";
import type { Project } from "@shared/ipc";
import type { TestLevel } from "@shared/wave9"; // test-speed
import { PRODUCT_NAME } from "@shared/wave14"; // project-contract
import type { CheckSummary, IntegrateOptions, IntegrateOutcome, IntegrateStage, IntegrateStageUpdate, WorkerState, WorkerView } from "@shared/wave";
import type { CodeFile } from "@shared/wave6";
import type { ManualEdit, ManualEditError, ManualEditState, QuickChangeApi, QuickChangeRequest } from "@shared/wave7";
import type { EnginePack } from "../contracts";
import type { GitClient } from "../git";
import type { Store } from "../store";
import type { WorkerManagerExt } from "../workers/manager";
import { readText, resolveCodePath } from "../code/file";
import { manualEditBrief, quickChangeBrief } from "./brief";
import { cleanFindings, showModelsBrief } from "./modelsBrief";
import { cleanModelEdit, modelEditBrief } from "./editBrief"; // asset-editor
import { manualEditErrors } from "./errors";
import { changedVsBase, EditRefusedError, pendingPaths, resolveRevertPath, resolveWritePath, revertToDev, writeKeepingLineEndings } from "./files";
import { quickWhy } from "./labels";
import { uniqueSlug } from "./slug";
import { BUMP_ORDER, type Bump } from "@shared/version";
import { quickBumpsKey } from "@shared/wave9";
import { SHOW_MODELS_TITLE, type AssetCoverageApi } from "@shared/wave17"; // asset-coverage
import type { AssetEditorApi } from "@shared/wave17"; // asset-editor

export const BASE = "dev";
export const NOTHING_CHANGED = "There's nothing to test yet: no files changed.";
export const EDIT_INTERRUPTED_NOTE = `${PRODUCT_NAME} closed while it was testing this edit, so it didn't finish. Press Finish to try again.`;
export const COMPILING_STAGE = "Compiling your copy…";

/** Settings key for what a manual edit remembers besides its workers row. */
export const manualEditKey = (workerId: number): string => `quick.manualEdit.${workerId}`;

interface EditMeta {
  title: string;
  compile?: ManualEdit["compile"];
  integrate?: IntegrateOutcome;
  note?: string;
}

const MANUAL_STATES: readonly WorkerState[] = ["editing", "compiling", "compile-failed", "testing", "test-failed", "merged", "discarded"];
const BUSY_STATES: readonly WorkerState[] = ["compiling", "testing"];
const FINISHABLE: readonly WorkerState[] = ["editing", "compile-failed", "test-failed"];

/** Plain words for each integrate stage, shown as the edit's stage line. */
export const STAGE_TEXT: Record<IntegrateStage, string> = {
  reviewing: "Your Claude is reviewing the change…",
  "test-merging": "Trying the merge in the test copy…",
  checking: "Compiling the merged copy…",
  "testing-edit": "Running EditMode tests…",
  "testing-play": "Running PlayMode tests…",
  rerunning: "Rerunning failed tests…",
  merging: "Merging into dev…",
};

export interface QuickChangeDeps {
  store: Store;
  workers: WorkerManagerExt;
  /** The commander's merge (review, test-merge, check, tests, then dev). One per project at a time. */
  integrate(workerId: number, opts: IntegrateOptions, hooks: { onStage?: (u: IntegrateStageUpdate) => void }): Promise<IntegrateOutcome>;
  enginePackFor: (project: Project) => EnginePack | null | Promise<EnginePack | null>;
  git: (repoPath: string) => GitClient;
  /** Pushed on every manual edit state or stage change (manualEdit:update). Must not throw. */
  emit?: (e: ManualEdit) => void;
}

export type QuickChangeService = Omit<QuickChangeApi, "onManualEditUpdate"> & Pick<AssetCoverageApi, "assetsShowModels"> & AssetEditorApi;

export const SHOW_MODELS_RUNNING = "Your Claude is already adding the models built in code. Merge that change or throw it away first.";

export function createQuickChanges(deps: QuickChangeDeps): QuickChangeService {
  const { store, workers } = deps;
  /** Edits whose Finish is running in this app session. */
  const busy = new Set<number>();
  /** Live stage lines, by worker id. */
  const stages = new Map<number, string>();

  const meta = (id: number): EditMeta | null => store.settings.get<EditMeta>(manualEditKey(id));
  const saveMeta = (id: number, m: EditMeta): void => store.settings.set(manualEditKey(id), m);

  const project = (id: string): Project => {
    const p = store.projects.get(id);
    if (!p) throw new EditRefusedError(`Project ${id} not found.`);
    return p;
  };

  // Edits a closed app left compiling or testing go back to editing, with a note.
  for (const p of store.projects.list()) {
    for (const w of workers.list(p.id)) {
      const m = meta(w.id);
      if (!m || !BUSY_STATES.includes(w.state)) continue;
      saveMeta(w.id, { ...m, note: EDIT_INTERRUPTED_NOTE });
      workers.setManualState(w.id, { state: "editing", lastText: EDIT_INTERRUPTED_NOTE });
    }
  }

  const stateOf = (w: WorkerView, m: EditMeta): ManualEditState => {
    if (MANUAL_STATES.includes(w.state)) return w.state as ManualEditState;
    if (w.state === "removed") return m.integrate?.merged ? "merged" : "discarded";
    return "editing";
  };

  async function view(w: WorkerView, m: EditMeta): Promise<ManualEdit> {
    const state = stateOf(w, m);
    const stage = stages.get(w.id); // read before awaiting, so each update carries its own stage line
    const open = state !== "merged" && state !== "discarded";
    let changedFiles: string[] = [];
    if (open && w.worktree && existsSync(w.worktree)) {
      try {
        changedFiles = await changedVsBase(deps.git(w.worktree), BASE);
      } catch {
        changedFiles = [];
      }
    }
    return {
      workerId: w.id,
      projectId: w.projectId,
      title: m.title,
      slug: w.slug,
      branch: w.branch,
      worktree: w.worktree,
      state,
      changedFiles,
      startedAt: w.startedAt ?? "",
      ...(m.compile ? { compile: m.compile } : {}),
      ...(m.integrate ? { integrate: m.integrate } : {}),
      ...(stage ? { stage } : {}),
      ...(m.note ? { note: m.note } : {}),
    };
  }

  function mustEdit(workerId: number): { w: WorkerView; m: EditMeta } {
    if (typeof workerId !== "number" || !Number.isInteger(workerId)) throw new EditRefusedError("That edit wasn't found.");
    const w = workers.get(workerId);
    const m = w ? meta(workerId) : null;
    if (!w || !m) throw new EditRefusedError("That edit wasn't found.");
    return { w, m };
  }

  const current = (workerId: number): Promise<ManualEdit> => {
    const { w, m } = mustEdit(workerId);
    return view(w, m);
  };

  /** Per edit, the last update sent: updates go out in the order they were made, even if a later one is quicker. */
  const sent = new Map<number, Promise<unknown>>();

  function push(workerId: number): Promise<ManualEdit> {
    const snapshot = current(workerId); // state and stage are read now, before any await
    const done = (sent.get(workerId) ?? Promise.resolve()).then(async () => {
      const e = await snapshot;
      try {
        deps.emit?.(e);
      } catch {
        // a broken listener must not break the edit
      }
      return e;
    });
    sent.set(workerId, done.catch(() => {}));
    return done;
  }

  async function setState(workerId: number, state: WorkerState, stage?: string): Promise<ManualEdit> {
    if (stage) stages.set(workerId, stage);
    else stages.delete(workerId);
    workers.setManualState(workerId, { state, ...(state === "editing" ? { lastText: null } : {}) });
    return push(workerId);
  }

  /** An open edit with its copy on disk, not compiling or testing. */
  function editable(workerId: number, doing: string): { w: WorkerView; m: EditMeta } {
    const { w, m } = mustEdit(workerId);
    const state = stateOf(w, m);
    if (state === "merged" || state === "discarded") throw new EditRefusedError(`This edit is ${state === "merged" ? "already merged" : "discarded"}, so it can't ${doing}.`);
    if (busy.has(workerId) || BUSY_STATES.includes(w.state)) throw new EditRefusedError(`This edit is being tested right now. Wait for that to finish before you ${doing}.`);
    if (!w.worktree || !existsSync(w.worktree)) throw new EditRefusedError("This edit's copy of the project is missing. Discard it and start again.");
    return { w, m };
  }

  /** Writing or reverting after a failed check puts the edit back to editing. */
  async function touched(workerId: number, w: WorkerView, m: EditMeta): Promise<ManualEdit> {
    if (m.note) saveMeta(workerId, { ...m, note: undefined });
    if (w.state !== "editing") return setState(workerId, "editing");
    return push(workerId);
  }

  /** worker-lifecycle: the bump the change asked for, by task branch, so Release counts it when the merge ships. */
  const rememberBump = (projectId: string, branch: string, bump: Bump): void => {
    const key = quickBumpsKey(projectId);
    store.settings.set(key, { ...(store.settings.get<Record<string, Bump>>(key) ?? {}), [branch]: bump });
  };

  const takenSlug = async (projectId: string, slug: string): Promise<boolean> => {
    if (store.workers.getBySlug(projectId, slug)) return true;
    return deps.git(project(projectId).path).branchExists(`task/${slug}`);
  };

  const cleanTitle = (title: unknown): string => {
    if (typeof title !== "string" || !title.trim()) throw new EditRefusedError("Give the change a short title first.");
    return title.replace(/\s+/g, " ").trim().slice(0, 120);
  };

  /** Commits the copy's changes on its task branch. False when there was nothing to commit. */
  async function commitChanges(g: GitClient, message: string): Promise<boolean> {
    const paths = await pendingPaths(g);
    if (paths.length === 0) return false;
    // Explicit paths only (never a blind `add -A`); -A here makes deletions of the listed paths count too.
    await g.run(["add", "-A", "--", ...paths]);
    if ((await g.exec(["diff", "--cached", "--quiet"])).code === 0) return false;
    await g.run(["commit", "-q", "-m", message]);
    return true;
  }

  /** Unity writes .meta files for new assets during the check: commit the ones that belong to the edit's files. */
  async function commitNewMetas(g: GitClient, title: string): Promise<void> {
    const changed = await changedVsBase(g, BASE);
    const status = await g.status();
    const metas = status.changes
      .filter((c) => c.kind === "untracked" && c.path.endsWith(".meta") && c.path.startsWith("Assets/"))
      .map((c) => c.path)
      .filter((meta) => {
        const of = meta.slice(0, -".meta".length);
        return changed.some((f) => f === of || f.startsWith(`${of}/`));
      });
    if (metas.length === 0) return;
    await g.run(["add", "--", ...metas]);
    await g.run(["commit", "-q", "-m", `Manual edit: Unity .meta files for ${title}`]);
  }

  async function finish(workerId: number, opts: { message?: string; testLevel?: TestLevel } = {}): Promise<ManualEdit> {
    const { w, m } = mustEdit(workerId);
    if (busy.has(workerId) || BUSY_STATES.includes(w.state)) throw new EditRefusedError("This edit is already being tested.");
    if (!FINISHABLE.includes(w.state)) throw new EditRefusedError(`This edit is ${stateOf(w, m)}, so there's nothing to finish.`);
    if (!w.worktree || !existsSync(w.worktree)) throw new EditRefusedError("This edit's copy of the project is missing. Discard it and start again.");
    busy.add(workerId);
    try {
      const refusal = (await deps.enginePackFor(project(w.projectId)))?.runRefusal?.(); // mac-core: before committing anything
      if (refusal) throw new EditRefusedError(refusal);
      const g = deps.git(w.worktree);
      // 1. Commit. Nothing new is fine when an earlier Finish already committed the changes.
      const message = typeof opts.message === "string" && opts.message.trim() ? opts.message.trim() : `Manual edit: ${m.title}`;
      const committed = await commitChanges(g, message);
      if (!committed && (await g.revCount(BASE, "HEAD")) === 0) throw new EditRefusedError(NOTHING_CHANGED);
      saveMeta(workerId, { title: m.title });

      // 2. Compile the edit's own copy.
      await setState(workerId, "compiling", COMPILING_STAGE);
      const pack = await deps.enginePackFor(project(w.projectId));
      const check: CheckSummary = pack ? await pack.check(w.worktree) : { ok: true, headline: "No compile check for this engine", errors: [] };
      const errors: ManualEditError[] = manualEditErrors(check, w.worktree);
      saveMeta(workerId, { title: m.title, compile: { ...check, errors } });
      if (!check.ok) return await setState(workerId, "compile-failed");
      if (pack) await commitNewMetas(g, m.title);

      // 3. The integration test-merge: merges into dev only when its check and tests pass.
      await setState(workerId, "testing", STAGE_TEXT["reviewing"]);
      const outcome = await deps.integrate(workerId, opts.testLevel ? { testLevel: opts.testLevel } : {}, {
        onStage: (u) => {
          if (u.workerId !== workerId) return;
          stages.set(workerId, `${STAGE_TEXT[u.stage]}${u.detail ? ` (${u.detail})` : ""}`);
          void push(workerId).catch(() => {});
        },
      });
      saveMeta(workerId, { ...(meta(workerId) ?? { title: m.title }), integrate: outcome });
      stages.delete(workerId);
      if (!outcome.merged) return await setState(workerId, "test-failed");

      // Merged: tidy up like a merged worker (worktree and branch go; the row becomes "removed").
      try {
        await workers.remove(workerId);
      } catch (err) {
        saveMeta(workerId, { ...meta(workerId)!, note: `Merged. ${PRODUCT_NAME} couldn't tidy up its copy: ${err instanceof Error ? err.message : String(err)}` });
      }
      return await push(workerId);
    } catch (err) {
      // A failure mid-way (not a failed check or test) leaves the edit editable, with the reason as a note.
      const now = workers.get(workerId);
      if (now && BUSY_STATES.includes(now.state)) {
        const note = err instanceof Error ? err.message : String(err);
        saveMeta(workerId, { ...(meta(workerId) ?? { title: m.title }), note });
        await setState(workerId, "editing").catch(() => {});
      }
      throw err;
    } finally {
      busy.delete(workerId);
      stages.delete(workerId);
    }
  }

  return {
    async quickChangeLaunch(req: QuickChangeRequest): Promise<WorkerView> {
      if (!req || typeof req !== "object") throw new EditRefusedError("That change request is incomplete.");
      const title = cleanTitle(req.title);
      if (typeof req.instruction !== "string" || !req.instruction.trim()) throw new EditRefusedError("Say what you'd like changed first.");
      const t = req.target;
      if (!t || (t.kind !== "asset" && t.kind !== "code")) throw new EditRefusedError("Pick what to change first.");
      if (t.kind === "asset" && (typeof t.assetPath !== "string" || !t.assetPath.trim())) throw new EditRefusedError("Pick what to change first.");
      if (t.kind === "code" && (!Array.isArray(t.paths) || t.paths.length === 0)) throw new EditRefusedError("Pick the files to change first.");
      project(req.projectId);
      const slug = await uniqueSlug("edit", title, (s) => takenSlug(req.projectId, s));
      const bump = req.bump && BUMP_ORDER.includes(req.bump) ? req.bump : "patch";
      rememberBump(req.projectId, `task/${slug}`, bump);
      return workers.launch(req.projectId, null, {
        slug,
        goal: title,
        owns: t.kind === "code" ? [...t.paths] : [t.assetPath],
        uses: [],
        editorSteps: false,
        bump,
        why: quickWhy("quick change", title),
        brief: quickChangeBrief({ title, instruction: req.instruction, target: t }),
      });
    },

    async assetsShowModels(req) {
      if (!req || typeof req !== "object") throw new EditRefusedError("That request is incomplete.");
      const p = project(req.projectId);
      if (p.engine !== "unity") throw new EditRefusedError(`${PRODUCT_NAME} can only show models built in code for Unity projects.`);
      const refusal = (await deps.enginePackFor(p))?.runRefusal?.();
      if (refusal) throw new EditRefusedError(refusal);
      const why = quickWhy("quick change", SHOW_MODELS_TITLE);
      const over: readonly WorkerState[] = ["merged", "removed", "discarded", "failed"];
      if (workers.list(p.id).some((w) => w.why === why && !over.includes(w.state))) throw new EditRefusedError(SHOW_MODELS_RUNNING);
      const slug = await uniqueSlug("edit", SHOW_MODELS_TITLE, (s) => takenSlug(p.id, s));
      rememberBump(p.id, `task/${slug}`, "patch"); // editor-only code: nothing changes for players
      return workers.launch(p.id, null, {
        slug,
        goal: SHOW_MODELS_TITLE,
        owns: ["Assets/**/Editor/**"],
        uses: [],
        editorSteps: false,
        bump: "patch",
        why,
        brief: showModelsBrief(cleanFindings(req.coverage)),
      });
    },

    // asset-editor: exact edits to a model's parts.
    async assetsEditModel(raw) {
      if (!raw || typeof raw !== "object") throw new EditRefusedError("That change request is incomplete.");
      const title = cleanTitle(raw.title);
      const p = project(raw.projectId);
      if (p.engine !== "unity") throw new EditRefusedError(`${PRODUCT_NAME} can only edit models from Unity projects.`);
      const req = cleanModelEdit(raw);
      const slug = await uniqueSlug("edit", title, (s) => takenSlug(p.id, s));
      rememberBump(p.id, `task/${slug}`, "patch");
      return workers.launch(p.id, null, {
        slug,
        goal: title,
        owns: [req.sourceFile ?? req.target.assetPath],
        uses: [],
        editorSteps: false,
        bump: "patch",
        why: quickWhy("quick change", title),
        brief: modelEditBrief(title, req),
      });
    },

    async manualEditStart(projectId, rawTitle) {
      const title = cleanTitle(rawTitle);
      project(projectId);
      const slug = await uniqueSlug("manual", title, (s) => takenSlug(projectId, s));
      rememberBump(projectId, `task/${slug}`, "patch");
      const w = await workers.startManual(projectId, slug, { bump: "patch", why: quickWhy("manual edit", title), brief: manualEditBrief(title) });
      saveMeta(w.id, { title });
      return push(w.id);
    },

    manualEditGet: (workerId) => current(workerId),

    async manualEditList(projectId) {
      project(projectId);
      const out: ManualEdit[] = [];
      for (const w of [...workers.list(projectId)].sort((a, b) => b.id - a.id)) {
        const m = meta(w.id);
        if (!m) continue;
        const e = await view(w, m);
        if (e.state !== "merged" && e.state !== "discarded") out.push(e);
      }
      return out;
    },

    async manualEditRead(workerId, relPath): Promise<CodeFile> {
      const { w } = mustEdit(workerId);
      if (!w.worktree || !existsSync(w.worktree)) throw new EditRefusedError("This edit's copy of the project is missing.");
      const { rel, abs, language } = await resolveCodePath(w.worktree, relPath);
      const { text, truncated } = await readText(abs);
      return { path: rel, language, text, truncated };
    },

    async manualEditWrite(workerId, relPath, text) {
      if (typeof text !== "string") throw new EditRefusedError("Nothing to save.");
      const { w, m } = editable(workerId, "change files");
      const target = await resolveWritePath(w.worktree, relPath);
      writeKeepingLineEndings(target.abs, text, target.exists);
      return touched(workerId, w, m);
    },

    async manualEditRevert(workerId, relPath) {
      const { w, m } = editable(workerId, "undo changes");
      const { rel, abs } = resolveRevertPath(w.worktree, relPath);
      await revertToDev(deps.git(w.worktree), BASE, rel, abs);
      return touched(workerId, w, m);
    },

    manualEditFinish: (workerId, opts) => finish(workerId, opts ?? {}),

    async manualEditDiscard(workerId) {
      const { w, m } = mustEdit(workerId);
      const state = stateOf(w, m);
      if (busy.has(workerId) || BUSY_STATES.includes(w.state)) throw new EditRefusedError("This edit is being tested right now. Wait for that to finish, then discard it.");
      if (state === "merged") throw new EditRefusedError("This edit is already merged into dev.");
      if (state === "discarded") return;
      await workers.discard(workerId, "discarded");
      stages.delete(workerId);
      await push(workerId);
    },
  };
}
