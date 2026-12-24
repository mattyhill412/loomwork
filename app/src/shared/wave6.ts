// Wave 6 contract: assets browser, code viewer, worker check, git/release extras. Append-only.
import type { GitChange } from "./release";

// ---------- assets (task: assets) ----------

export type AssetKind = "model" | "texture" | "sprite" | "material" | "audio" | "prefab" | "scene" | "other";

export interface AssetInfo {
  /** Project-relative path with forward slashes, e.g. "Assets/_Project/Art/Enemies/Frog.fbx". */
  path: string;
  name: string;
  /** Lower-case extension without the dot, e.g. "fbx". */
  ext: string;
  kind: AssetKind;
  sizeBytes: number;
  /** "Part of the game" this asset belongs to, for grouping (e.g. "Enemies", "Greenhouse"); "Other" when unknown. */
  area: string;
  modifiedAt: string;
}

export interface AssetIndex {
  projectId: string;
  /** Absolute project folder the paths are relative to. */
  root: string;
  assets: AssetInfo[];
  /** Distinct areas, sorted, for the sidebar. */
  areas: string[];
  /** True when the scan stopped at its file limit. */
  truncated: boolean;
  scannedAt: string;
}

export interface AssetFile {
  path: string;
  mime: string;
  sizeBytes: number;
  /** The file's bytes, when it is small enough to send (see tooLarge). */
  bytes?: Uint8Array;
  /** Set instead of bytes when the file is over the size limit. */
  tooLarge?: boolean;
}

export interface AssetsApi {
  /** Scans the project's Assets folder (read-only). */
  assetsIndex(projectId: string): Promise<AssetIndex>;
  /** Reads one asset by project-relative path. Rejects paths outside the project's Assets folder. */
  assetsFile(projectId: string, relPath: string): Promise<AssetFile>;
}

export const AssetsChannels = {
  index: "assets:index",
  file: "assets:file",
} as const;

// ---------- code (task: code-view) ----------

export interface CodeFileInfo {
  /** Project-relative path with forward slashes. */
  path: string;
  sizeBytes: number;
  /** e.g. "csharp", "shader", "json", "yaml", "markdown", "text". */
  language: string;
}

export interface CodeTree {
  projectId: string;
  files: CodeFileInfo[];
  truncated: boolean;
}

export interface CodeFile {
  path: string;
  language: string;
  text: string;
  /** True when the text was cut at the size limit. */
  truncated: boolean;
  /** Optional (code-view): the saved explanation for this exact version of the file, if there is one. */
  explanation?: CodeExplanation;
}

export interface CodeExplanation {
  path: string;
  /** Plain-English summary of what the file does (Markdown). */
  summary: string;
  /** Notable parts, by line range, in plain English. */
  highlights: { startLine: number; endLine: number; note: string }[];
  /** Optional (code-view): true when this came from the saved copy, not a new Claude run. */
  cached?: boolean;
  /** Optional (code-view): when the explanation was made (ISO-8601). */
  explainedAt?: string;
}

export interface CodeApi {
  /** Lists the project's own code and text files (read-only; skips Library/, Temp/, packages caches). */
  codeTree(projectId: string): Promise<CodeTree>;
  codeFile(projectId: string, relPath: string): Promise<CodeFile>;
  /** Asks the user's Claude for a read-only, plain-English explanation of one file. */
  codeExplain(projectId: string, relPath: string): Promise<CodeExplanation>;
}

export const CodeChannels = {
  tree: "code:tree",
  file: "code:file",
  explain: "code:explain",
} as const;

// ---------- worker check (task: worker-check) ----------

export type WorkerCheckVerdict = "working" | "waiting-for-you" | "stalled" | "merging" | "done" | "stopped" | "unknown";

export interface WorkerCheckProcess {
  name: string;
  pid: number;
  startedAt: string | null;
  /** What this process is for, in plain words, e.g. "Unity PlayMode tests in the merge copy". */
  role: string;
  /** Set when it looks stuck, e.g. "Unity said it was quitting 24 min ago but hasn't exited". */
  problem?: string;
}

export interface WorkerCheckAction {
  label: string;
  /** What the app does when clicked; omitted for advice-only suggestions. */
  action?: "open-log" | "open-worktree" | "answer-question" | "stop-stuck-process" | "retry-merge";
  /** For stop-stuck-process: the pid to stop (only ever one Greenlight itself started). */
  pid?: number;
}

export interface WorkerCheckResult {
  workerId: number;
  slug: string;
  checkedAt: string;
  verdict: WorkerCheckVerdict;
  /** One plain sentence, e.g. "The worker finished; the merge is stuck on a Unity process that won't exit." */
  headline: string;
  /** Supporting facts, plain English, most useful first. */
  details: string[];
  /** When the worker (or its merge) last did anything visible. */
  lastActivityAt: string | null;
  processes: WorkerCheckProcess[];
  actions: WorkerCheckAction[];
}

export interface WorkerCheckApi {
  /** Inspects one worker and its merge, read-only, and explains what's going on. No Claude call. */
  workersCheck(workerId: number): Promise<WorkerCheckResult>;
  /** Stops a stuck process Greenlight started for this worker or its merge. Refuses any other pid. */
  workersStopStuck(workerId: number, pid: number): Promise<void>;
}

export const WorkerCheckChannels = {
  check: "workers:check",
  stopStuck: "workers:stopStuck",
} as const;

// ---------- git and release extras (task: git-extras) ----------

export interface GitCommitDetail {
  sha: string;
  /** Files changed by this commit (vs its first parent). */
  files: GitChange[];
}

export interface GitExtrasApi {
  gitShow(projectId: string, sha: string): Promise<GitCommitDetail>;
  /** Paths the Release check ignores when deciding "dev has uncommitted changes" (e.g. a doc kept uncommitted on purpose). */
  releaseIgnoredPaths(projectId: string): Promise<string[]>;
  releaseSetIgnoredPaths(projectId: string, paths: string[]): Promise<string[]>;
}

export const GitExtrasChannels = {
  show: "gitview:show",
  ignoredPaths: "release:ignoredPaths",
  setIgnoredPaths: "release:setIgnoredPaths",
} as const;

// --- worker-check (appended): opening the log or folder a check points at. ---

export interface WorkerCheckOpenApi {
  /**
   * Opens what a check's "open-log" / "open-worktree" action points at. Main works out the path itself
   * (the most relevant Unity log or the worker's agent log; the worker's folder), so the renderer never sends one.
   */
  workersCheckOpen(workerId: number, target: "log" | "worktree"): Promise<void>;
}

export const WorkerCheckOpenChannels = {
  open: "workers:checkOpen",
} as const;

// ---------- assets: optional extras and the Unity model export (task: assets) ----------
// Declaration merging: these add optional fields and methods to the interfaces above without changing their shapes.

export interface AssetInfo {
  /** "file": a file under Assets/. "export": a model Greenlight exported from Unity (path "export/<file>.glb"). */
  source?: "file" | "export";
  /** Materials: the parsed _BaseColor/_Color as "#rrggbb". */
  color?: string;
  /** Materials: project-relative path of the _BaseMap/_MainTex texture, when its GUID resolves. */
  texture?: string;
  /** Exported models: triangle count. */
  triangles?: number;
  /** Exported models: number of materials. */
  materialCount?: number;
  /** Exported models: where Unity found it (a GreenlightAssets() method, a prefab, or a scene). */
  exportSource?: "code" | "prefab" | "scene";
}

export interface AssetExportResult {
  ok: boolean;
  /** Models exported (0 when not ok). */
  count: number;
  /** Plain-English reason, when not ok. */
  error?: string;
  /** Unity's log for the export. */
  logPath?: string;
  finishedAt?: string;
}

export interface AssetIndex {
  /** False when the project has no Assets folder. */
  hasAssetsFolder?: boolean;
  /** The last finished model export, or null when there hasn't been one. */
  lastExport?: AssetExportResult | null;
  /** True while a model export is running for this project. */
  exporting?: boolean;
}

/** Pushed while an export runs: `stage` lines first, then one update with `done`. */
export interface AssetExportUpdate {
  projectId: string;
  /** e.g. "Getting the project ready…", "Exporting models…". */
  stage?: string;
  done?: AssetExportResult;
}

export interface AssetsApi {
  /** Exports the models the game builds (code, prefabs, scenes) through a batch-mode Unity run. Resolves when it finishes. */
  assetsExport(projectId: string): Promise<AssetExportResult>;
  onAssetsExportUpdate(listener: (u: AssetExportUpdate) => void): () => void;
}

export const AssetsExportChannels = {
  export: "assets:export",
  update: "assets:exportUpdate",
} as const;

// ---------- assets: provider provenance (Wave 7, task: asset-edit). Optional fields, appended. ----------

export interface AssetInfo {
  /** Exported models from a GreenlightAssets() provider: the method that built it, "Namespace.Class.GreenlightAssets". */
  provider?: string;
  /** Exported models from a provider: the "Area/Name" key the provider returned it under. */
  providerKey?: string;
}

