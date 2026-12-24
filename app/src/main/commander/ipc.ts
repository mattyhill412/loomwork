import { join } from "node:path";
import { IntegrateStageChannels, WaveChannels, type IntegrateOptions, type IntegrateStageUpdate, type WavePlan } from "@shared/wave";
import { MergeStatusChannels, type MergeStatusUpdate } from "@shared/wave8";
import { DesignFlowChannels } from "@shared/wave8";
import { PlanningRestartChannels } from "@shared/wave9";
import { isTestLevel } from "@shared/wave9";
import { findClaude } from "../agents/findClaude";
import { AgentRegistry } from "../agents/registry";
import type { EnginePack, WorkerManager } from "../contracts";
import type { Store } from "../store";
import { createCommander, type Commander } from "./commander";
import { parallelTestsFromSettings } from "../engines/unity/settingsIpc"; // unity-settings

/** The slice of `ipcMain` we use, so tests can pass a fake. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} must be a non-empty string`);
  return v;
}
function int(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`${what} must be a non-negative integer`);
  return v;
}

/** Only `force` (a boolean) is accepted; anything else is refused rather than ignored. */
function integrateOptions(v: unknown): IntegrateOptions {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new Error("opts must be an object");
  const force = (v as { force?: unknown }).force;
  if (force !== undefined && typeof force !== "boolean") throw new Error("opts.force must be a boolean");
  // test-speed: optional testing level.
  const testLevel = (v as { testLevel?: unknown }).testLevel;
  if (testLevel !== undefined && !isTestLevel(testLevel)) throw new Error("opts.testLevel must be full, quick or minimal");
  return { ...(force === undefined ? {} : { force }), ...(testLevel === undefined ? {} : { testLevel }) };
}

/** Registers the waves:* and commander:* handlers (workers:* belong to the worker manager). */
export function registerCommanderIpc(ipc: IpcMainLike, commander: Commander): void {
  ipc.handle(WaveChannels.wavesList, (_e, projectId: unknown) => commander.wavesList(str(projectId, "projectId")));
  ipc.handle(WaveChannels.wavesSaveDoc, (_e, projectId: unknown, waveN: unknown, designText: unknown) => {
    if (typeof designText !== "string") throw new Error("designText must be a string");
    return commander.wavesSaveDoc(str(projectId, "projectId"), int(waveN, "waveN"), designText);
  });
  ipc.handle(WaveChannels.commanderPlan, (_e, projectId: unknown, waveN: unknown) =>
    commander.commanderPlan(str(projectId, "projectId"), int(waveN, "waveN")),
  );
  ipc.handle(WaveChannels.commanderLaunch, (_e, plan: unknown) => {
    if (typeof plan !== "object" || plan === null) throw new Error("plan must be an object");
    return commander.commanderLaunch(plan as WavePlan);
  });
  ipc.handle(WaveChannels.commanderIntegrate, (_e, workerId: unknown, opts: unknown) =>
    commander.commanderIntegrate(int(workerId, "workerId"), integrateOptions(opts)),
  );
  // design-flow: stored plans and planning runs, so the Design view can leave and come back.
  ipc.handle(DesignFlowChannels.planGet, (_e, projectId: unknown, waveN: unknown) =>
    commander.storedPlan(str(projectId, "projectId"), int(waveN, "waveN")),
  );
  ipc.handle(DesignFlowChannels.planning, (_e, projectId: unknown) => commander.planningRuns(str(projectId, "projectId")));
  ipc.handle(DesignFlowChannels.planWait, (_e, projectId: unknown, waveN: unknown) =>
    commander.waitForPlan(str(projectId, "projectId"), int(waveN, "waveN")),
  );
  ipc.handle(DesignFlowChannels.planSave, (_e, plan: unknown) => {
    if (typeof plan !== "object" || plan === null) throw new Error("plan must be an object");
    commander.savePlanEdits(plan as WavePlan);
  });
  // planning-restart: planning runs cut off by closing Greenlight, and plans the user has opened.
  ipc.handle(PlanningRestartChannels.interrupted, (_e, projectId: unknown) => commander.planningInterrupted(str(projectId, "projectId")));
  ipc.handle(PlanningRestartChannels.reviewed, (_e, projectId: unknown, waveN: unknown) =>
    commander.markPlanReviewed(str(projectId, "projectId"), int(waveN, "waveN")),
  );
}

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

/** Pushes integrate stages to every open window. Pass electron's BrowserWindow. */
export function windowsStageSender(windows: { getAllWindows(): WindowLike[] }): (u: IntegrateStageUpdate) => void {
  return (u) => {
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(IntegrateStageChannels.stage, u);
  };
}

const notAvailable = (what: string) => (): never => {
  throw new Error(`${what} is not available yet`);
};

// TODO(commander): wire the real WorkerManager (main/workers) at merge.
const stubWorkers: WorkerManager = {
  launch: notAvailable("The worker manager"),
  list: () => [],
  get: () => undefined,
  answer: notAvailable("The worker manager"),
  markMerged: notAvailable("The worker manager"),
  remove: notAvailable("The worker manager"),
  onUpdate: () => () => {},
};

/** App wiring, so main/index.ts needs one line. */
export function createAppCommander(
  store: Store,
  userData: string,
  opts: { workers?: WorkerManager; enginePackFor?: (p: { path: string; engine: string }) => EnginePack | null; registry?: AgentRegistry; integrationRoot?: string; onStage?: (u: IntegrateStageUpdate) => void } = {},
): Commander {
  return createCommander({
    store,
    // TODO(commander): wire the shared AgentRegistry from registerAgentIpc so commander runs share its cap.
    registry: opts.registry ?? new AgentRegistry({ maxConcurrent: 2 }),
    workers: opts.workers ?? stubWorkers,
    // TODO(commander): wire enginePackFor (main/engines) at merge.
    enginePackFor:
      opts.enginePackFor ??
      (() => {
        throw new Error("Engine packs are not available yet");
      }),
    claude: async () => {
      const info = await findClaude();
      if (!info.found) throw new Error("Claude Code (claude) wasn't found. Install it and sign in, then try again.");
      return { path: info.path };
    },
    logsDir: join(userData, "agent-logs", "commander"),
    integrationRoot: opts.integrationRoot ?? join(userData, "integration"),
    onStage: opts.onStage,
    parallelTestsSetting: () => parallelTestsFromSettings((key) => store.settings.get(key)), // unity-settings
  });
}

/**
 * merge-status: `merge:status` (whether a merge holds a project's lock) and the `merge:statusUpdate` push to every
 * open window on each lock take and release. Pass electron's BrowserWindow as `windows`.
 */
export function registerMergeStatusIpc(
  ipc: IpcMainLike,
  commander: Pick<Commander, "mergeStatus" | "onMergeStatus">,
  windows: { getAllWindows(): WindowLike[] },
): () => void {
  ipc.handle(MergeStatusChannels.get, (_e, projectId: unknown) => commander.mergeStatus(str(projectId, "projectId")));
  return commander.onMergeStatus((projectId, status) => {
    const u: MergeStatusUpdate = { projectId, status };
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(MergeStatusChannels.update, u);
  });
}
