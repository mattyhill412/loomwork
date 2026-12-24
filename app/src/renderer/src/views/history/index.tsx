import { useEffect, useState, type ReactElement } from "react";
import type { WaveSummary, WorkerView } from "@shared/wave";
import { BUMP_LABEL, formatDate, plainError, WORKER_STATE } from "../../lib/format";
import { VIEW_ICONS } from "../../shell/icons";
import { PageHeader } from "../../shell/PageHeader";
import "./history.css";
import { useProjects } from "../../state/projects";
import { useWorkers } from "../../state/workers";
import { CostLine, useWaveUsage } from "../usage/WaveCost"; // usage-plus
import type { TestRunRecord } from "@shared/wave9";
import { LevelBadge } from "../testing"; // test-speed
import { ResumeBadge, useResumesFor, WaveResumesLine } from "./Resumes"; // history-resumes
import type { WorkerResumesMap } from "@shared/wave10"; // history-resumes

/** Shipped waves, newest first, with their tasks when the worker records are still around. */
export default function HistoryView(): ReactElement {
  const { current } = useProjects();
  const { workers } = useWorkers();
  const [waves, setWaves] = useState<WaveSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pid = current?.id ?? null;
  // test-speed: how each merge was tested (the newest merged run per worker).
  const [testedBy, setTestedBy] = useState<Map<number, TestRunRecord>>(new Map());
  useEffect(() => {
    if (!pid || !window.greenlight.testRuns) return;
    let live = true;
    window.greenlight.testRuns(pid, 500).then(
      (runs) => {
        if (!live) return;
        const m = new Map<number, TestRunRecord>();
        for (const r of runs ?? []) if (r.merged && r.workerId !== null && !m.has(r.workerId)) m.set(r.workerId, r);
        setTestedBy(m);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [pid]);

  // history-resumes: every shipped task's resumes in one batched call.
  const shippedNs = new Set((waves ?? []).map((w) => w.n));
  const resumes = useResumesFor(workers.filter((x) => x.waveN !== null && shippedNs.has(x.waveN)).map((x) => x.id));

  useEffect(() => {
    if (!pid) return;
    let live = true;
    window.greenlight.wavesList(pid).then(
      (list) => live && setWaves(list.filter((w) => w.status === "shipped").sort((a, b) => b.n - a.n)),
      (e) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
    };
  }, [pid]);

  return (
    <section className="view pad history-view" aria-labelledby="view-title-history">
      <PageHeader eyebrow="Version history" title="Every shipped wave" titleId="view-title-history" subtitle="Git runs underneath. You never have to touch a branch." />
      {error ? (
        <p className="error" role="alert">
          Couldn't load the history. {error}
        </p>
      ) : waves === null ? (
        <p className="muted">Loading the history</p>
      ) : waves.length === 0 ? (
        <div className="empty">
          {VIEW_ICONS.history}
          <p>Nothing shipped yet. Waves show up here once all their work is merged.</p>
        </div>
      ) : (
        <div className="timeline">
          {waves.map((w) => (
            <HistoryWave key={w.n} w={w} tasks={workers.filter((x) => x.waveN === w.n)} projectId={pid} testedBy={testedBy} resumes={resumes} />
          ))}
        </div>
      )}
    </section>
  );
}

/** One shipped wave on the timeline, with its tokens and cost (usage-plus) and each task's. */
function HistoryWave({ w, tasks, projectId, testedBy, resumes = {} }: { w: WaveSummary; tasks: WorkerView[]; projectId: string | null; testedBy: Map<number, TestRunRecord>; resumes?: WorkerResumesMap }): ReactElement {
  const usage = useWaveUsage(projectId, w.n);
  const runFor = (workerId: number) => usage?.runs.find((r) => r.workerId === workerId)?.totals;
  const first = w.designText.split(/\r?\n/).find((l) => l.trim());
  return (
    <div className="tl-wave" data-testid={`history-wave-${w.n}`}>
      <div className="tl-date">
        <b>Wave {w.n}</b>
        <span className="muted small">{formatDate(w.shippedAt)}</span>
      </div>
      <div className="tl-line">
        <i />
      </div>
      <div className="tl-body">
        <div className="worker-top">
          <span className="chip ok">Shipped</span>
          {w.commit ? (
            <span className="mono muted tl-commit" title="Merge commit on dev">
              {w.commit.slice(0, 7)}
            </span>
          ) : null}
          <CostLine totals={usage?.totals} testId={`history-cost-${w.n}`} />
          <WaveResumesLine waveN={w.n} taskIds={tasks.map((t) => t.id)} map={resumes} />
        </div>
        {first ? <p className="tl-first">{first}</p> : null}
        {tasks.length ? (
          <div className="merges">
            {tasks.map((t) => (
              <div className="merge" key={t.id}>
                <span className="mono merge-slug">{t.slug}</span>
                <span className="muted small merge-why">{t.why ?? ""}</span>
                <span className="small merge-state">
                  {t.bump ? `${BUMP_LABEL[t.bump]} · ` : ""}
                  {WORKER_STATE[t.state].text}
                </span>
                <CostLine totals={runFor(t.id)} testId={`history-task-cost-${t.id}`} />
                {testedBy.get(t.id) ? <LevelBadge run={testedBy.get(t.id)!} /> : null}
                <ResumeBadge workerId={t.id} records={resumes[t.id]} />
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
