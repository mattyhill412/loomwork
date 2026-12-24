// Per-project setup (Wave 4, task: project-setup).
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { EnginePack } from "../contracts";
import { findClaude } from "../agents/findClaude";
import { locateClaude } from "../workers";
import { git } from "../git";
import type { Store } from "../store";
import { createContext } from "../context";
import { createProjectSetup, hasRealWaves, type ProjectSetupApi } from "./service";
import { registerProjectSetupIpc, type IpcMainLike } from "./ipc";

export { createProjectSetup, hasRealWaves, probeUrl, spawnClaude, defaultFreeBytes, SETTINGS_PREFIX, AGENT_ARGS, AGENT_PROMPT, MIN_FREE_BYTES } from "./service";
export type { ProjectSetupApi, ProjectSetupDeps, SetupProject, SetupGit, ClaudeRunner } from "./service";
export { registerProjectSetupIpc } from "./ipc";
export * from "./parse";
export { buildInstructions, missingChecks, prefillAnswers, checkApplies, CHECK } from "@shared/projectSetup";

/** Wires the real machine (git, Unity, claude, disk) for the app. Compile checks run in the commander's integration copy. */
export function createAppProjectSetup(store: Store, opts: { enginePackFor: (p: { engine: string }) => EnginePack | null; worktreeRoot: string }): ProjectSetupApi {
  const getProject = (id: string) => store.projects.get(id);
  const context = createContext({ getProject, enginePackFor: opts.enginePackFor });
  return createProjectSetup({
    getProject,
    hasWaves: (id) => hasRealWaves(store.waves.list(id)),
    settings: store.settings,
    git: (p) => git(p),
    findEditor: async (p) => opts.enginePackFor(p)?.findEditor(p.path) ?? null,
    findClaude: () => findClaude(),
    claude: locateClaude,
    contextStatus: (id) => context.contextStatus(id),
    worktreeRoot: opts.worktreeRoot,
    compile: async (p) => {
      const pack = opts.enginePackFor(p);
      const path = resolve(opts.worktreeRoot, p.id, "_integrate"); // same place as the commander's integration worktree
      if (!pack || !existsSync(path)) return null;
      return pack.check(path);
    },
  });
}

/** One-liner for main/index.ts. */
export function registerAppProjectSetup(ipc: IpcMainLike, store: Store, opts: Parameters<typeof createAppProjectSetup>[1]): void {
  registerProjectSetupIpc(ipc, createAppProjectSetup(store, opts));
}
