// Wave 17 contract (cleanup and the asset viewer overhaul). Append-only. One section per task: add your types ONLY inside your own section.

// ---------- cleanup-perf ----------
/** What the status bar shows about a project's repo. One `git status`, unlike the Git view's full overview. */
export interface GitQuickStatus {
  isRepo: boolean;
  /** The checked-out branch, or null when detached (or not a repo). */
  branch: string | null;
  /** Anything uncommitted, new files included. */
  changed: boolean;
}

export interface GitStatusApi {
  gitStatus(projectId: string): Promise<GitQuickStatus>;
}

export const GitStatusChannels = {
  status: "gitview:status",
} as const;

// ---------- asset-coverage ----------
import type { WorkerView } from "./wave";

/** Why one model is missing from the last export: its "Area/Name" key (or prefab path, or scene object) and the reason. */
export interface ModelExportFailure {
  key: string;
  source: "code" | "prefab" | "scene";
  reason: string;
  /** The provider that listed it, for models built in code: "Namespace.Class.LoomworkAssets". */
  provider?: string;
}

declare module "./wave6" {
  interface AssetExportResult {
    /** Models that couldn't be exported (the rest were). Left out when there were none. */
    failed?: number;
  }
  interface AssetIndex {
    /** What the last good export had to leave out. */
    exportFailures?: ModelExportFailure[];
  }
}

/** Code that looks like it builds a model. Found by reading the C#, so it's a hint, not a fact. */
export interface ModelBuilder {
  /** What it seems to build, e.g. "Frog". */
  name: string;
  /** "FrogBuilder.Build", or the class name for a component that builds its own meshes. */
  symbol: string;
  /** Project-relative path with forward slashes. */
  path: string;
  line: number;
  /** How many models it seems to build: 1, or the values of an enum it picks between. */
  models: number;
}

export interface ModelBuilderGroup {
  /** The feature folder, e.g. "Enemies". */
  area: string;
  builders: ModelBuilder[];
}

/** What the game seems to build in code, against what the Assets view shows. Everything here is an estimate. */
export interface ModelCoverage {
  projectId: string;
  /** Builders with no exported model and no provider that lists them, by feature folder. */
  missing: ModelBuilderGroup[];
  /** Roughly how many models `missing` stands for (already rounded; show it with "about"). */
  aboutMissing: number;
  /** The game has a LoomworkAssets() (or old GreenlightAssets()) method. */
  hasProvider: boolean;
  /** A provider exists but the last export has no models from code: exporting is all that's left to do. */
  readyToExport: boolean;
  /** The scan stopped at its file limit. */
  truncated: boolean;
}

export interface ShowModelsRequest {
  projectId: string;
  /** The scan's findings, as the view showed them. They go into the worker's brief. */
  coverage: Pick<ModelCoverage, "missing" | "aboutMissing" | "hasProvider">;
}

/** Quick changes started by "Show models built in code" are recorded under this in place of an asset path. */
export const SHOW_MODELS_TARGET = "code-models";
export const SHOW_MODELS_TITLE = "Show models built in code";

export interface AssetCoverageApi {
  /** Reads the project's C# (no Unity, changes nothing) and compares it with the exported models. */
  assetsCoverage(projectId: string): Promise<ModelCoverage>;
  /** Starts a quick change that writes (or extends) the game's LoomworkAssets() provider. Merges like any worker. */
  assetsShowModels(req: ShowModelsRequest): Promise<WorkerView>;
}

export const AssetCoverageChannels = {
  coverage: "assets:coverage",
  showModels: "quick:showModels",
} as const;

/** Where an exported node sits in the model, in glTF `extras.loomwork` (three.js: `userData.loomwork`). */
export interface GlbNodeExtras {
  /** Names from the model's root down, e.g. "Body/Leg L". "" for the root. */
  path: string;
  /** Sibling indexes from the root down, e.g. "0/3": unique even when siblings share a name. "" for the root. */
  index: string;
}

/** The Unity material behind an exported one, in glTF `extras.loomwork`. */
export interface GlbMaterialExtras {
  name: string;
  /** Project-relative path, when the material is a file (not made in code). */
  file?: string;
}

/** Shown on a Mac where the export button would be, with UNITY_ON_MAC_NOTE. */
export const MODEL_EXPORT_ON_MAC_NOTE = "Exporting models isn't available on a Mac yet.";
