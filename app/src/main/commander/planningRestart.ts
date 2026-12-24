// planning-restart: planning runs recorded in settings, so a run cut off by closing Greenlight is recovered at startup.
// Recovery only reads the run's own transcript (Greenlight's log of the stream it received); it never starts Claude.
import { existsSync, readFileSync } from "node:fs";
import type { Bump } from "@shared/version";
import type { WavePlan } from "@shared/wave";
import { PLAN_FINISHED_CLOSED_NOTE, type PlanningInterrupted } from "@shared/wave9";
import type { Store } from "../store";
import { computeVersionImpact, extractJson, validatePlan } from "./plan";
import type { PlansRepo } from "./plansRepo";

/** Settings key for a wave's planning run in progress. Removed when the run ends (either way) inside Greenlight. */
export const planningRunKey = (projectId: string, waveN: number): string => `commander.planningRun.${projectId}.${waveN}`;
/** Settings key set when a recorded run couldn't be recovered at startup. */
export const planningInterruptedKey = (projectId: string, waveN: number): string =>
  `commander.planningInterrupted.${projectId}.${waveN}`;
/** Settings key: when the user first opened a wave's current plan. */
export const planReviewedKey = (projectId: string, waveN: number): string => `commander.planReviewed.${projectId}.${waveN}`;

export interface PlanningRunRecord {
  projectId: string;
  waveN: number;
  startedAt: string;
  /** The commander's agent id for the current attempt. */
  agentId: string;
  transcriptPath: string;
  /** What the version impact needs, captured before the run so recovery doesn't touch git. */
  latest: string | null;
  pendingBumps: Bump[];
}

/** The last `result` line of a transcript: its structured output or result text. Undefined when there is none. */
export function readPlanReply(transcriptPath: string): { structured?: unknown; text: string; isError: boolean } | undefined {
  if (!transcriptPath || !existsSync(transcriptPath)) return undefined;
  let found: { structured?: unknown; text: string; isError: boolean } | undefined;
  for (const line of readFileSync(transcriptPath, "utf8").split(/\r?\n/)) {
    if (!line.includes('"result"')) continue;
    try {
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (msg.type !== "result") continue;
      found = {
        ...(msg.structured_output !== undefined && msg.structured_output !== null ? { structured: msg.structured_output } : {}),
        text: typeof msg.result === "string" ? msg.result : "",
        isError: msg.is_error === true,
      };
    } catch {
      // a line cut off mid-write
    }
  }
  return found;
}

/** The plan in a finished transcript, validated, or null. */
export function planFromTranscript(rec: PlanningRunRecord): WavePlan | null {
  const reply = readPlanReply(rec.transcriptPath);
  if (!reply || reply.isError) return null;
  let raw = reply.structured;
  if (raw === undefined) {
    try {
      raw = extractJson(reply.text);
    } catch {
      return null;
    }
  }
  const v = validatePlan(raw);
  if (!v.ok) return null;
  return {
    projectId: rec.projectId,
    waveN: rec.waveN,
    tasks: v.plan.tasks,
    checks: v.plan.checks,
    versionImpact: computeVersionImpact(v.plan.tasks, rec.latest, rec.pendingBumps),
    questions: v.plan.questions,
  };
}

/**
 * Startup: every recorded run belongs to a Greenlight that has closed. Its claude wrote to that Greenlight's pipe, so
 * nothing more reaches the transcript; read what's there. A valid result saves the plan (wave → planned, with a
 * note); anything else marks the run interrupted and leaves the wave as it was. Returns what was done, for tests.
 */
export function recoverPlanningRuns(
  store: Store,
  plans: PlansRepo,
  noteKey: (projectId: string, waveN: number) => string,
): { finished: PlanningInterrupted[]; interrupted: PlanningInterrupted[] } {
  const out = { finished: [] as PlanningInterrupted[], interrupted: [] as PlanningInterrupted[] };
  for (const p of store.projects.list()) {
    for (const w of store.waves.list(p.id)) {
      const key = planningRunKey(p.id, w.n);
      const rec = store.settings.get<PlanningRunRecord>(key);
      if (!rec) continue;
      store.settings.set(key, null);
      if (w.status !== "draft" && w.status !== "planned") continue; // moved on since; nothing to recover
      const ref = { projectId: p.id, waveN: w.n, startedAt: rec.startedAt };
      const plan = planFromTranscript({ ...rec, projectId: p.id, waveN: w.n });
      if (plan) {
        plans.save(plan, { resetLaunched: true });
        store.waves.update(p.id, w.n, { status: "planned" });
        store.settings.set(noteKey(p.id, w.n), PLAN_FINISHED_CLOSED_NOTE);
        store.settings.set(planReviewedKey(p.id, w.n), null);
        out.finished.push(ref);
      } else {
        store.settings.set(planningInterruptedKey(p.id, w.n), ref);
        out.interrupted.push(ref);
      }
    }
  }
  return out;
}

/** Interrupted runs for a project (only for waves still draft or planned). */
export function interruptedRuns(store: Store, projectId: string): PlanningInterrupted[] {
  return store.waves
    .list(projectId)
    .filter((w) => w.status === "draft" || w.status === "planned")
    .map((w) => store.settings.get<PlanningInterrupted>(planningInterruptedKey(projectId, w.n)))
    .filter((r): r is PlanningInterrupted => r !== null);
}
