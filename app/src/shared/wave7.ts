// Wave 7 contract: quick changes outside a wave. Plain-English asset edits (a Claude worker) and manual code edits
// (no agent), both tested on their own copy first (compile), then by the usual integration test-merge. Append-only.
import type { Bump } from "./version";
import type { CheckSummary, IntegrateOutcome, WorkerView } from "./wave";
import type { AssetExportResult } from "./wave6";
import type { CodeFile } from "./wave6";

// ---------- quick changes by your Claude (task: quick-changes; UI: asset-edit) ----------

/** What a quick change is about, so the generated brief can point the worker at the right files. */
export type QuickChangeTarget =
  | {
      kind: "asset";
      /** The AssetInfo path ("Assets/..." or "export/<file>.glb"). */
      assetPath: string;
      assetName: string;
      area: string;
      /** For exported models: where Unity found it. */
      exportSource?: "code" | "prefab" | "scene";
      /** For models from a GreenlightAssets() provider: "Namespace.Class.GreenlightAssets" and the "Area/Name" key. */
      provider?: string;
      providerKey?: string;
    }
  | { kind: "code"; paths: string[] };

export interface QuickChangeRequest {
  projectId: string;
  /** Short title, e.g. "Make the frog boss greener". Becomes the slug "edit-<words>". */
  title: string;
  /** The user's plain-English description of the change. */
  instruction: string;
  target: QuickChangeTarget;
  /** Defaults to "patch". */
  bump?: Bump;
}

// ---------- manual code edits (task: quick-changes; UI: code-edit) ----------

export type ManualEditState =
  | "editing"
  | "compiling"
  | "compile-failed"
  | "testing"
  | "test-failed"
  | "merged"
  | "discarded";

export interface ManualEditError {
  /** Project-relative path, when the compiler named one. */
  file?: string;
  line?: number;
  column?: number;
  message: string;
}

export interface ManualEdit {
  /** Manual edits are workers too (no agent, no wave), so they show on the Workers view and merge the usual way. */
  workerId: number;
  projectId: string;
  title: string;
  slug: string;
  branch: string;
  worktree: string;
  state: ManualEditState;
  /** Project-relative paths changed vs dev so far. */
  changedFiles: string[];
  startedAt: string;
  /** The last compile check of the edit's own copy. */
  compile?: CheckSummary & { errors?: ManualEditError[] };
  /** The last integration test-merge (compile + tests in the merge copy; merges into dev when it passes). */
  integrate?: IntegrateOutcome;
  /** Live stage line while compiling or testing, e.g. "Compiling your copy…", "Running PlayMode tests…". */
  stage?: string;
}

export interface QuickChangeApi {
  /** Launches a Claude worker outside any wave with a generated brief. It then merges like any worker. */
  quickChangeLaunch(req: QuickChangeRequest): Promise<WorkerView>;

  /** Creates a manual edit: a task branch + worktree from dev, no agent. */
  manualEditStart(projectId: string, title: string): Promise<ManualEdit>;
  manualEditGet(workerId: number): Promise<ManualEdit>;
  /** Open (not merged or discarded) manual edits for a project, newest first. */
  manualEditList(projectId: string): Promise<ManualEdit[]>;
  /** Reads a file from the edit's own copy (path safety as in codeFile). */
  manualEditRead(workerId: number, relPath: string): Promise<CodeFile>;
  /** Writes a file in the edit's own copy (only existing code/text files, or new ones under Assets/). */
  manualEditWrite(workerId: number, relPath: string, text: string): Promise<ManualEdit>;
  /** Reverts one file in the edit's copy to dev. */
  manualEditRevert(workerId: number, relPath: string): Promise<ManualEdit>;
  /**
   * Commits the edit, compiles its own copy, and if that passes runs the integration test-merge
   * (commanderIntegrate), which merges into dev only when the check and tests pass. Resolves when it's done.
   */
  manualEditFinish(workerId: number, opts?: { message?: string; testLevel?: import("./wave9").TestLevel }): Promise<ManualEdit>;
  /** Throws the edit away (removes its worktree and branch). Refuses while compiling or testing. */
  manualEditDiscard(workerId: number): Promise<void>;
  onManualEditUpdate(listener: (e: ManualEdit) => void): () => void;
}

export const QuickChangeChannels = {
  launch: "quick:launch",
  editStart: "manualEdit:start",
  editGet: "manualEdit:get",
  editList: "manualEdit:list",
  editRead: "manualEdit:read",
  editWrite: "manualEdit:write",
  editRevert: "manualEdit:revert",
  editFinish: "manualEdit:finish",
  editDiscard: "manualEdit:discard",
  /** Push channel. Payload: ManualEdit. */
  editUpdate: "manualEdit:update",
} as const;

// ---------- previewing an asset change (task: asset-edit) ----------

export interface AssetChangePreview extends AssetExportResult {
  /** "preview/<workerId>/<file>.glb" paths readable with assetsFile, for the model as it is on dev and on the worker's branch. */
  before?: string;
  after?: string;
}

export interface AssetChangeApi {
  /** Exports the target asset from the worker's copy (and from dev, if not exported yet) so the view can show before/after. */
  assetsPreviewChange(projectId: string, workerId: number, assetPath: string): Promise<AssetChangePreview>;
}

export const AssetChangeChannels = {
  preview: "assets:previewChange",
} as const;

// --- quick-changes: optional fields appended by declaration merging. ---
export interface ManualEdit {
  /** A plain note about the edit, e.g. that Greenlight closed while it was testing, or why the last Finish stopped. */
  note?: string;
}
