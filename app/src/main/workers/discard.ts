// worker-lifecycle: "Throw it away" for real. Stops the worker's agent if it's still going (only ever because the user
// clicked), force-removes its worktree, deletes its task branch and marks it "discarded". Refuses mid-merge or mid-test.
// The removal itself is the manager's `discard` (the same one manual edits use), so both throw work away the same way.
import { isAbsolute, relative, resolve } from "node:path";
import type { WorkerState, WorkerView } from "@shared/wave";
import type { Store } from "../store";
import { WorkerRefusedError, type WorkerManagerExt } from "./manager";
import { PRODUCT_NAME } from "@shared/wave14";

/** States where Greenlight is compiling or testing the worker's copy (manual edits). */
const BUSY: readonly WorkerState[] = ["compiling", "testing"];

export interface WorkerDiscardDeps {
  store: Store;
  workers: Pick<WorkerManagerExt, "get" | "discard" | "stop" | "isActive">;
  /** The commander's one-merge-per-project lock (merge-status). */
  mergeStatus: (projectId: string) => { running: boolean; workerId?: number };
}

/** True when `child` is `parent` or inside it. */
const isInside = (parent: string, child: string): boolean => {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

export function createWorkerDiscard(deps: WorkerDiscardDeps): (workerId: number) => Promise<WorkerView> {
  const { store, workers } = deps;
  /** Discards in flight, so a double click doesn't run two. */
  const inFlight = new Map<number, Promise<WorkerView>>();

  async function run(workerId: number): Promise<WorkerView> {
    const w = workers.get(workerId);
    if (!w) throw new WorkerRefusedError("That worker wasn't found.");
    if (w.state === "discarded") return w;
    if (w.state === "merged" || w.state === "removed") throw new WorkerRefusedError(`${w.slug} is already merged into dev, so there's nothing to throw away.`);
    const m = deps.mergeStatus(w.projectId);
    if (m.running && m.workerId === workerId) throw new WorkerRefusedError(`${w.slug} is being merged right now. Wait for the merge to finish, then throw it away.`);
    if (BUSY.includes(w.state)) throw new WorkerRefusedError(`${w.slug} is being tested right now. Wait for that to finish, then throw it away.`);

    // Never the main checkout: the worker's copy must be a separate folder, and its branch a task branch.
    const proj = store.projects.get(w.projectId);
    if (!proj) throw new WorkerRefusedError(`Project ${w.projectId} not found.`);
    if (!w.branch.startsWith("task/")) throw new WorkerRefusedError(`${w.branch} isn't a task branch, so ${PRODUCT_NAME} won't delete it.`);
    if (w.worktree && isInside(w.worktree, proj.path)) throw new WorkerRefusedError(`That worker's copy is the project folder itself, so ${PRODUCT_NAME} won't remove it.`);

    if (workers.isActive(workerId)) await workers.stop(workerId);
    return workers.discard(workerId, "discarded");
  }

  return (workerId) => {
    if (typeof workerId !== "number" || !Number.isInteger(workerId)) return Promise.reject(new WorkerRefusedError("That worker wasn't found."));
    const cur = inFlight.get(workerId);
    if (cur) return cur;
    const p = run(workerId).finally(() => inFlight.delete(workerId));
    inFlight.set(workerId, p);
    return p;
  };
}
