// What happens to saved model edits: the steps, from the worker's real state, and whether each edit is in the new version.
import type { ReactElement } from "react";
import type { WorkerState } from "@shared/wave";
import type { ModelEdit } from "@shared/wave17";
import { landed, type ModelInfo } from "./editModel";

/** What a quick change from the editor asked for, kept with its record. */
export interface AskedFor {
  edits: ModelEdit[];
  description?: string;
  exportSource?: "code" | "prefab" | "scene";
}

type Mark = "" | "on" | "ok" | "bad";
const MARK_TEXT: Record<Mark, string> = { "": "", on: "Now: ", ok: "Done: ", bad: "Stopped: " };

/** Where a saved edit is. Only what the worker's state says: nothing is guessed. */
export function stepMarks(state: WorkerState | null, compared: boolean): Mark[] {
  switch (state) {
    case "queued":
    case "starting":
      return ["on", "", "", ""];
    case "running":
    case "blocked":
      return ["ok", "on", "", ""];
    case "failed":
      return ["ok", "bad", "", ""];
    case "done":
      return ["ok", "ok", compared ? "ok" : "on", compared ? "on" : ""];
    case "merged":
      return ["ok", "ok", compared ? "ok" : "", "ok"];
    default:
      return ["", "", "", ""];
  }
}

const EDITS_WHAT = { code: "It edits the code that builds it", prefab: "It edits the prefab", scene: "It edits the scene" };

export function SaveSteps({ state, compared = false, source }: { state: WorkerState | null; compared?: boolean; source?: AskedFor["exportSource"] }): ReactElement {
  const marks = stepMarks(state, compared);
  const steps: [string, string][] = [
    ["Your values go to a worker", "It gets the exact numbers, plus anything you described."],
    [EDITS_WHAT[source ?? "code"], state === "blocked" ? "It has a question for you." : state === "failed" ? "It didn't finish." : "In its own copy. Your game is untouched."],
    ["You compare", "Before and after, side by side."],
    ["You merge it", "The merged game is tested first. Or throw it away."],
  ];
  return (
    <ol className="save-steps" aria-label="What saving does">
      {steps.map(([title, text], i) => (
        <li key={title} className={marks[i]} aria-current={marks[i] === "on" ? "step" : undefined}>
          <b>
            {marks[i] ? <span className="step-mark">{MARK_TEXT[marks[i]]}</span> : null}
            {title}
          </b>
          {text}
        </li>
      ))}
    </ol>
  );
}

/** "Did it land?": the new export against the values asked for. */
export function LandedCheck({ asked, after }: { asked: AskedFor; after: ModelInfo }): ReactElement {
  const results = landed(asked.edits, after);
  const missed = results.filter((r) => r.result !== "yes");
  const n = results.length;
  return (
    <div className="landed" data-testid="landed">
      {!after.parts.length && n ? (
        <p>The new version has no part information, so your edits can't be checked. Compare the two views.</p>
      ) : n ? (
        <>
          <p className={missed.length ? "landed-no" : "landed-yes"} role="status">
            {missed.length === 0
              ? n === 1
                ? "Your edit is in the new version."
                : `All ${n} of your edits are in the new version.`
              : `${n - missed.length} of your ${n} ${n === 1 ? "edit" : "edits"} ${n - missed.length === 1 ? "is" : "are"} in the new version.`}
          </p>
          {missed.length ? (
            <ul>
              {missed.map((r, i) => (
                <li key={i}>
                  <b>{r.text}</b>{" "}
                  {r.result === "gone" ? `couldn't be checked: that part isn't in the new version under the same name. You asked for ${r.wanted}.` : `isn't what you asked for: ${r.wanted} wanted, ${r.got} now.`}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {asked.description ? <p className="muted small">What you described in words can't be checked by numbers. Compare the two views.</p> : null}
    </div>
  );
}
