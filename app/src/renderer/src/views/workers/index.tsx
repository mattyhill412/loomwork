import { useCallback, type ReactElement } from "react";
import { formatClockTime, type IntegrateOptions, type WorkerState, type WorkerView } from "@shared/wave";
import { VIEW_ICONS } from "../../shell/icons";
import { PageHeader } from "../../shell/PageHeader";
import "./workers.css";
import { useView } from "../../shell/useView";
import { useWorkers } from "../../state/workers";
import { mergeBlockedBy } from "../../state/mergeStatus";
import { WorkerCard } from "./WorkerCard";
import { UsagePauseNote } from "../usage/usePause"; // usage-plus
import { InterruptedBanner, useResume } from "./Resume"; // resume-workers
import { useProjects } from "../../state/projects"; // resume-workers
import { CrashBanner } from "./CrashBanner"; // crash-history

/** Cards that need the user first. */
const ORDER: WorkerState[] = ["blocked", "unfinished", "done", "running", "starting", "queued", "failed", "merged", "removed"];

export default function WorkersView(): ReactElement {
  const { workers, loading, error, upsert, outcomes, setOutcome, counts, mergeStatus } = useWorkers();
  const { setView } = useView();
  // resume-workers: stopped workers that can carry on, and the "stopped when Greenlight closed" banner.
  const { current } = useProjects();
  const resume = useResume(current?.id ?? null, workers, upsert);

  const visible = workers
    .filter((w) => w.state !== "removed" && w.state !== "discarded")
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.id - a.id);
  const waveN = visible.reduce<number | null>((max, w) => (w.waveN !== null && (max === null || w.waveN > max) ? w.waveN : max), null);
  const queued = visible.filter((w) => w.state === "queued").length;

  // Stable callbacks, so the memoised cards only re-render for their own news.
  const onAnswer = useCallback(
    async (w: WorkerView, answer: string): Promise<void> => {
      upsert(await window.greenlight.workersAnswer(w.id, answer));
    },
    [upsert],
  );
  const onMerge = useCallback(
    async (w: WorkerView, opts?: IntegrateOptions): Promise<void> => {
      // The main process pushes the merge status as it takes and releases the lock (state/mergeStatus).
      const api = window.greenlight;
      setOutcome(w.id, await (opts ? api.commanderIntegrate(w.id, opts) : api.commanderIntegrate(w.id)));
    },
    [setOutcome],
  );
  // worker-lifecycle: throw a worker away for good; the push (workers:update) also brings the new state.
  const onDiscard = useCallback(
    async (w: WorkerView): Promise<void> => {
      upsert(await window.greenlight.workersDiscard(w.id));
    },
    [upsert],
  );
  const mergeBlocked = mergeBlockedBy(mergeStatus);
  // worker-lifecycle: the merging worker by name, from the merge status (so it's right after a reload or a merge started elsewhere).
  const mergingName = mergeStatus.running ? (mergeStatus.label ?? workers.find((w) => w.id === mergeStatus.workerId)?.slug) : undefined;
  // While a merge runs, finished workers wait for it (the one merging isn't waiting).
  const waiting = counts.done - (mergeStatus.running && visible.some((w) => w.id === mergeStatus.workerId && w.state === "done") ? 1 : 0);

  return (
    <section className="view pad workers-view" aria-labelledby="view-title-workers">
      <PageHeader eyebrow={waveN !== null ? `Wave ${waveN}` : "No wave running"} title="Workers" titleId="view-title-workers" />
      <div className="meters">
        <Meter label="Working" value={counts.running} tone="accent" />
        <Meter label="Need you" value={counts.blocked} tone="gold" />
        {mergeStatus.running ? (
          <Meter label="Waiting to merge" value={waiting} title={mergeBlocked} tone="gold" />
        ) : (
          <Meter label="Ready to merge" value={counts.done} tone="ok" />
        )}
        <Meter label="Queued" value={queued} tone="muted" />
      </div>
      {mergeStatus.running ? (
        <p className="muted small" role="status" data-testid="merging-now">
          {mergingName ? `Merging ${mergingName} into dev` : "A merge is running"}
          {mergeStatus.startedAt ? ` (started ${formatClockTime(mergeStatus.startedAt)})` : ""}. Other merges wait for it.
        </p>
      ) : null}
      <UsagePauseNote />
      <InterruptedBanner state={resume} />
      <CrashBanner /> {/* crash-history */}
      {error ? (
        <p className="error" role="alert">
          Couldn't load the workers. {error}
        </p>
      ) : null}
      {loading && !visible.length ? <p className="muted">Loading workers</p> : null}
      {!loading && !error && !visible.length ? (
        <div className="empty">
          {VIEW_ICONS.workers}
          <p>No workers yet. Plan a wave in the design doc and launch it.</p>
          <button type="button" className="btn small" onClick={() => setView("doc")}>
            Open the design doc
          </button>
        </div>
      ) : null}
      <div className="worker-list">
        {visible.map((w) => (
          <WorkerCard key={w.id} worker={w} outcome={outcomes[w.id]} onAnswer={onAnswer} onMerge={onMerge} mergeBlocked={mergeBlocked} merge={mergeStatus} onDiscard={onDiscard} onResume={resume.resumable.has(w.id) ? resume.resume : undefined} />
        ))}
      </div>
    </section>
  );
}

/** A stat tile: a big coloured number beside its label (a zero stays muted). */
function Meter({ label, value, title, tone }: { label: string; value: number; title?: string; tone: "accent" | "gold" | "ok" | "muted" }): ReactElement {
  return (
    <div className={`meter ${value ? tone : "muted"}`} title={title}>
      <span className="val num">{value}</span>
      <span className="meter-label">{label}</span>
    </div>
  );
}
