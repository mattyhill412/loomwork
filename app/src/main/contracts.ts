// Main-process contracts between Wave 2 tasks (commander, worker-manager, unity-pack).
// Written by the commander before Wave 2. Append-only.
import type { CheckSummary, PlannedTask, WorkerView } from "@shared/wave";

/** An engine pack: everything engine-specific Greenlight needs. Unity is the first (main/engines/unity). */
export interface EnginePack {
  id: "unity";
  displayName: string;
  /** True if `projectPath` is a project for this engine. */
  detect(projectPath: string): Promise<boolean>;
  /** Finds the editor executable for the project's engine version, or null if it isn't installed. */
  findEditor(projectPath: string): Promise<{ path: string; version: string } | null>;
  /**
   * Makes a fresh worktree usable (Unity: copy Library/ from the main checkout, skipping lock files).
   * Must not touch tracked files.
   */
  prepareWorktree(mainPath: string, worktreePath: string): Promise<void>;
  /** Compile check in batch mode (no editor GUI). Used by workers' gate and after every merge. */
  check(projectPath: string, opts?: { signal?: AbortSignal }): Promise<CheckSummary>;
  /** Runs the engine's tests in batch mode. */
  runTests(projectPath: string, mode: "edit" | "play", opts?: { filter?: string; signal?: AbortSignal } & EnginePackTestOptions): Promise<CheckSummary>;
  /**
   * Engine context for agents: a CLAUDE.md section (worker contract, engine rules such as "never hand-edit .meta"),
   * written into the game project by `installContext`.
   */
  contextMarkdown(): string;
  /** Writes/updates the engine context in the project (CLAUDE.md section between markers, tools scripts if any). Idempotent. */
  installContext(projectPath: string): Promise<{ changed: string[] }>;
  /** MCP config JSON for the commander (Unity: the project's .mcp.json if present), or null. Workers never get MCP. */
  commanderMcpConfig(projectPath: string): Promise<string | null>;
}

/** Implemented by worker-manager (main/workers), consumed by the commander. */
export interface WorkerManager {
  /** Creates the worktree + task branch off dev, prepares it via the engine pack, writes .task/BRIEF.md, starts the agent. */
  /** `waveN` is null for a quick change (a worker outside any wave). */
  launch(projectId: string, waveN: number | null, task: PlannedTask): Promise<WorkerView>;
  list(projectId: string): WorkerView[];
  get(workerId: number): WorkerView | undefined;
  answer(workerId: number, answer: string): Promise<WorkerView>;
  /** Marks a worker merged (after the commander merges it). */
  markMerged(workerId: number): WorkerView;
  /** Removes the worktree and branch (refuses unless merged, like tools/agents/remove-task.ps1). */
  remove(workerId: number): Promise<void>;
  onUpdate(listener: (w: WorkerView) => void): () => void;
}

// --- Wave 5 (builds): player builds. Append-only. ---

export interface PlayerBuildOptions {
  signal?: AbortSignal;
}

export interface PlayerBuildResult {
  ok: boolean;
  /** Absolute path of the built game exe, when ok. */
  exePath?: string;
  /** Plain-English reason, when not ok. */
  error?: string;
  /** The engine's own build log. */
  logPath?: string;
}

export interface EnginePack {
  /**
   * Builds the game's Windows player from `projectPath` into `outDir` (batch mode, no editor GUI).
   * Only ever called on a worktree, never the main checkout. Optional: packs without it can't build.
   */
  buildPlayer?(projectPath: string, outDir: string, opts?: PlayerBuildOptions): Promise<PlayerBuildResult>;
}

// --- test-speed (Wave 9): test levels. Append-only. ---
import type { QuickTestScope, TestLevel } from "@shared/wave9";

export interface EnginePackTestOptions {
  /** Engine test category (Unity: `-testCategory`, `;`-separated regexes, `!` negates). */
  category?: string;
}

export interface EnginePack {
  /** Test levels this pack supports. Packs without `quickTestFilter` offer only full and minimal. */
  testLevels?(): TestLevel[];
  /**
   * What a Quick run narrows PlayMode to, given the files the change touched (project-relative, `/`-separated).
   * Null when the pack can't narrow (Quick then runs every PlayMode test).
   */
  quickTestFilter?(projectPath: string, changedFiles: string[]): Promise<QuickTestScope | null>;
  /** How many test runs can start at once right now (Unity: free gate slots with enough RAM). Default 1. */
  parallelTestSlots?(): number;
}

// --- mac-core (Wave 16): engines that can't run on this computer. Append-only. ---

export interface EnginePack {
  /**
   * Why this pack can't run its engine on this computer, or null when it can. Callers ask before they make copies or
   * start anything; check, runTests and buildPlayer refuse with the same words. Absent means it can.
   */
  runRefusal?(): string | null;
}

// --- run-all-progress (Wave 10): live test counts while a test platform runs. Append-only. ---
import type { TestCountProgress } from "@shared/wave10";

export interface EnginePackTestOptions {
  /** Called with the counts the engine knows so far (and once more at the end). Never with guessed numbers. */
  onProgress?: (c: TestCountProgress) => void;
}
