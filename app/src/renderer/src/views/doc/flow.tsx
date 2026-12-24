// The path from a design doc to a running wave: which step a wave is on and what the main button does next.
import type { ReactElement } from "react";
import type { WaveSummary } from "@shared/wave";
import { PRODUCT_NAME } from "@shared/wave14";

export const FLOW_STEPS = ["Write the wave", "Plan it", "Review the plan", "Start the wave", "Workers running", "Merged"] as const;

/** What the main button does. */
export type FlowAction = "plan" | "planning" | "review" | "start" | "workers" | null;

export interface FlowState {
  /** Index into FLOW_STEPS of the current step; FLOW_STEPS.length when every step is done; null for abandoned waves. */
  step: number | null;
  action: FlowAction;
}

export const START_HINT = `${PRODUCT_NAME} starts one worker per task. Each works on its own copy and merges when its tests pass.`;

/**
 * `hasPlan`: a stored plan for this wave. `reviewed`: the plan has been opened since it was made.
 * `planning`: the commander is planning this wave right now.
 */
export function flowState(status: WaveSummary["status"], o: { planning: boolean; hasPlan: boolean; reviewed: boolean }): FlowState {
  if (status === "abandoned") return { step: null, action: null };
  if (status === "shipped") return { step: FLOW_STEPS.length, action: null };
  if (status === "merging") return { step: 5, action: "workers" };
  if (status === "running") return { step: 4, action: "workers" };
  if (o.planning) return { step: 1, action: "planning" };
  if (!o.hasPlan) return { step: 0, action: "plan" };
  return o.reviewed ? { step: 3, action: "start" } : { step: 2, action: "review" };
}

export function actionLabel(action: Exclude<FlowAction, null>, waveN: number): string {
  switch (action) {
    case "plan":
      return `Plan wave ${waveN}`;
    case "planning":
      return "Planning";
    case "review":
      return "Review plan";
    case "start":
      return "Start wave";
    case "workers":
      return "Watch workers";
  }
}

/** The six steps, with the current one highlighted. */
export function FlowStrip({ waveN, step }: { waveN: number; step: number }): ReactElement {
  return (
    <ol className="flow-steps" aria-label={`Steps for wave ${waveN}`} data-testid="flow-steps">
      {FLOW_STEPS.map((label, i) => {
        const state = i < step ? "done" : i === step ? "current" : "todo";
        return (
          <li key={label} className={state} aria-current={state === "current" ? "step" : undefined}>
            <span className="n" aria-hidden="true">
              {state === "done" ? (
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3.5 8.5l3 3 6-7" />
                </svg>
              ) : (
                i + 1
              )}
            </span>
            <span className="flow-label">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
