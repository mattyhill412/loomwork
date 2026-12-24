import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type { Project } from "@shared/ipc";
import type { WavePlan, WaveSummary } from "@shared/wave";
import type { PlanningRun } from "@shared/wave8";
import { PLAN_INTERRUPTED_TEXT, type PlanningInterrupted } from "@shared/wave9";
import { formatElapsed, type Activity } from "../../lib/agentActivity";
import { formatCost, plainError, type Tone } from "../../lib/format";
import { Pane, SplitPane } from "../../shell/layout";
import { useView } from "../../shell/useView";
import { PageHeader } from "../../shell/PageHeader";
import "./doc.css";
import { useProjects } from "../../state/projects";
import { useWorkers } from "../../state/workers";
import { PlanModal, withDefaultPicks } from "./PlanModal";
import type { TestLevel } from "@shared/wave9"; // test-speed
import { actionLabel, flowState, FlowStrip, START_HINT, type FlowState } from "./flow";
import { usePlanProgress } from "./planProgress";
import { useContextStatus } from "../context/ContextBanner";
import { WaveCost } from "../usage/WaveCost"; // usage-plus
import { PRODUCT_NAME } from "@shared/wave14";

/** How long typing has to pause before the doc is saved. */
export const SAVE_DELAY_MS = 800;

export const WAVE_STATUS: Record<WaveSummary["status"], { text: string; tone: Tone }> = {
  draft: { text: "Draft", tone: "idle" },
  planned: { text: "Planned", tone: "info" },
  running: { text: "Running", tone: "info" },
  merging: { text: "Merging", tone: "warn" },
  shipped: { text: "Shipped", tone: "ok" },
  abandoned: { text: "Abandoned", tone: "idle" },
};

/** Plans opened since they were made (`${project}:${wave}`), so "Start wave" is still offered after leaving the view. */
const reviewedPlans = new Set<string>();
/** For tests: forget which plans were reviewed. */
export function resetReviewedPlans(): void {
  reviewedPlans.clear();
}

/** The chip a wave shows: "Planning" while the commander plans it, "Plan ready" when it's planned but not started. */
function waveChip(w: WaveSummary | undefined, planningWave: number | null): { text: string; tone: Tone } {
  if (w && planningWave === w.n) return { text: "Planning", tone: "info" };
  if (w?.status === "planned") return { text: "Plan ready", tone: "info" };
  return WAVE_STATUS[w?.status ?? "draft"];
}

const editable = (w: WaveSummary | undefined): boolean => !w || w.status === "draft" || w.status === "planned";

function localDraft(projectId: string, n: number): WaveSummary {
  return { projectId, n, status: "draft", designText: "", createdAt: new Date().toISOString(), shippedAt: null, commit: null };
}

function upsertWave(list: WaveSummary[], w: WaveSummary): WaveSummary[] {
  const next = list.some((x) => x.n === w.n) ? list.map((x) => (x.n === w.n ? w : x)) : [...list, w];
  return next.sort((a, b) => a.n - b.n);
}

type SaveState = { state: "idle" | "pending" | "saving" | "saved" } | { state: "error"; error: string };

export default function DesignDocView(): ReactElement | null {
  const { current } = useProjects();
  return current ? <DesignDoc project={current} /> : null;
}

function DesignDoc({ project }: { project: Project }): ReactElement {
  const pid = project.id;
  const api = window.greenlight;
  const { setView } = useView();
  const { upsert, mergeStatus } = useWorkers();

  const [waves, setWaves] = useState<WaveSummary[]>([]);
  const [load, setLoad] = useState<{ state: "loading" | "ready" } | { state: "error"; error: string }>({ state: "loading" });
  const [selected, setSelected] = useState<number>(1);
  const [text, setText] = useState("");
  const [save, setSave] = useState<SaveState>({ state: "idle" });
  const texts = useRef<Record<number, string>>({});
  const pending = useRef<{ n: number; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** The wave the commander is planning. Main owns the run, so it keeps going when this view unmounts. */
  const [planningWave, setPlanningWave] = useState<number | null>(null);
  const activity = usePlanProgress();
  const { resume, finish } = activity;
  const ctx = useContextStatus(pid);
  const [planError, setPlanError] = useState<string | null>(null);
  /** Stored plans by wave number, loaded from main as waves are opened. */
  const [plans, setPlans] = useState<Record<number, WavePlan>>({});
  const [, setReviewTick] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const planBtn = useRef<HTMLButtonElement>(null);
  const activeItem = useRef<HTMLButtonElement>(null);
  // A long list opens on its newest wave, which would be out of sight.
  useEffect(() => {
    void activeItem.current?.scrollIntoView?.({ block: "nearest" }); // returns a promise: mustn't become the effect's cleanup
  }, [selected, load.state]);
  /** planning-restart: waves whose planning run stopped when Greenlight closed. */
  const [interrupted, setInterrupted] = useState<Set<number>>(() => new Set());
  /** planning-restart: remembers in main that the plan was opened, so "Start wave" survives a restart. */
  const markReviewed = useCallback(
    (n: number): void => {
      reviewedPlans.add(`${pid}:${n}`);
      api.designPlanReviewed(pid, n).catch(() => {});
    },
    [api, pid],
  );

  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  /** A plan arrived for wave n: keep it, mark the wave planned and, if asked, open it. */
  const planned = useCallback(
    (n: number, result: WavePlan, open: boolean): void => {
      if (!live.current) return;
      setPlans((m) => ({ ...m, [n]: result }));
      setLaunchError(null);
      setWaves((list) => list.map((w) => (w.n === n && w.status === "draft" ? { ...w, status: "planned" } : w)));
      if (open) {
        markReviewed(n);
        setModalOpen(true);
      }
    },
    [markReviewed],
  );

  /** Picks up a planning run main is still working on (after leaving the view and coming back). */
  const rejoin = useCallback(
    (run: PlanningRun): void => {
      setPlanningWave(run.waveN);
      resume(run);
      api
        .designPlanWait(pid, run.waveN)
        .then(async (result) => {
          const p = result ?? (await api.designPlanGet(pid, run.waveN))?.plan ?? null;
          if (p) planned(run.waveN, p, false);
        })
        .catch((e: unknown) => {
          if (live.current) setPlanError(plainError(e));
        })
        .finally(() => {
          if (!live.current) return;
          finish();
          setPlanningWave(null);
        });
    },
    [api, pid, planned, resume, finish],
  );

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.wavesList(pid),
      api.designPlanning(pid).catch((): PlanningRun[] => []),
      api.designPlanInterrupted(pid).catch((): PlanningInterrupted[] => []),
    ]).then(
      ([list, runs, cut]) => {
        if (!alive) return;
        setInterrupted(new Set((cut ?? []).map((r) => r.waveN)));
        const sorted = [...list].sort((a, b) => a.n - b.n);
        const all = sorted.length ? sorted : [localDraft(pid, 1)];
        for (const w of all) texts.current[w.n] = w.designText;
        const run = (runs ?? []).find((r) => all.some((w) => w.n === r.waveN));
        const open = (run && all.find((w) => w.n === run.waveN)) ?? [...all].reverse().find((w) => editable(w)) ?? all[all.length - 1]!;
        setWaves(all);
        setSelected(open.n);
        setText(open.designText);
        setLoad({ state: "ready" });
        if (run) rejoin(run);
      },
      (e) => alive && setLoad({ state: "error", error: plainError(e) }),
    );
    return () => {
      alive = false;
    };
  }, [api, pid, rejoin]);

  // Load the selected wave's stored plan: it survives leaving the view and restarts.
  const selectedStatus = waves.find((w) => w.n === selected)?.status;
  const hasLoadedPlan = plans[selected] !== undefined;
  useEffect(() => {
    if (load.state !== "ready" || hasLoadedPlan || !selectedStatus || selectedStatus === "draft") return;
    let alive = true;
    api.designPlanGet(pid, selected).then(
      (stored) => {
        if (!alive || !stored) return;
        if (stored.reviewedAt) {
          reviewedPlans.add(`${pid}:${selected}`);
          setReviewTick((t) => t + 1);
        }
        setPlans((m) => (m[selected] ? m : { ...m, [selected]: stored.plan }));
      },
      () => {}, // no plan to show; planning again still works
    );
    return () => {
      alive = false;
    };
  }, [api, pid, selected, selectedStatus, hasLoadedPlan, load.state]);

  // merge-status: when a merge starts or ends (in any view), reload the waves' statuses so the chips follow it.
  const mergeKey = mergeStatus.running ? `running:${mergeStatus.waveId ?? ""}` : "idle";
  const lastMergeKey = useRef(mergeKey);
  useEffect(() => {
    if (lastMergeKey.current === mergeKey) return;
    lastMergeKey.current = mergeKey;
    let live = true;
    api.wavesList(pid).then(
      (list) => {
        if (!live) return;
        // Statuses only: the texts being edited stay as they are.
        setWaves((cur) => cur.map((w) => {
          const fresh = list.find((x) => x.n === w.n);
          return fresh ? { ...fresh, designText: w.designText } : w;
        }));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, pid, mergeKey]);
  /** A wave whose worker is merging right now reads "Merging", wherever the merge was started. */
  const waveStatus = (w: WaveSummary | undefined): WaveSummary["status"] =>
    w && mergeStatus.running && mergeStatus.waveId === w.n && w.status !== "shipped" ? "merging" : (w?.status ?? "draft");

  /** Saves any pending edit now. Resolves false if the save failed. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const p = pending.current;
    if (!p) return true;
    pending.current = null;
    setSave({ state: "saving" });
    try {
      const w = await api.wavesSaveDoc(pid, p.n, p.text);
      setWaves((list) => upsertWave(list, w));
      setSave(pending.current ? { state: "pending" } : { state: "saved" });
      return true;
    } catch (e) {
      if (!pending.current) pending.current = p; // keep it for the next try
      setSave({ state: "error", error: plainError(e) });
      return false;
    }
  }, [api, pid]);

  // Save whatever is pending when leaving the view or switching project.
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => void flushRef.current(), []);

  const onEdit = (value: string): void => {
    setText(value);
    texts.current[selected] = value;
    pending.current = { n: selected, text: value };
    setSave({ state: "pending" });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  };

  const selectWave = (n: number): void => {
    if (n === selected) return;
    void flush();
    setSelected(n);
    setText(texts.current[n] ?? waves.find((w) => w.n === n)?.designText ?? "");
    setPlanError(null);
    setSave({ state: "idle" });
  };

  const newWave = (): void => {
    const last = waves[waves.length - 1];
    if (last && last.status === "draft" && !(texts.current[last.n] ?? "").trim()) {
      selectWave(last.n);
      return;
    }
    const n = (last?.n ?? 0) + 1;
    texts.current[n] = "";
    setWaves((list) => upsertWave(list, localDraft(pid, n)));
    selectWave(n);
  };

  const planWave = async (): Promise<void> => {
    const n = selected;
    if (!(texts.current[n] ?? "").trim()) {
      setPlanError("Write at least one idea first.");
      return;
    }
    setPlanError(null);
    setPlanningWave(n);
    activity.start();
    reviewedPlans.delete(`${pid}:${n}`);
    setInterrupted((cur) => {
      if (!cur.has(n)) return cur;
      const next = new Set(cur);
      next.delete(n);
      return next;
    });
    try {
      if (!(await flush())) {
        if (live.current) setPlanError("The design doc couldn't be saved, so the commander can't read it yet. Try again in a moment.");
        return;
      }
      const result = await api.commanderPlan(pid, n);
      planned(n, result, true);
    } catch (e) {
      if (live.current) setPlanError(plainError(e));
    } finally {
      if (live.current) {
        activity.finish();
        setPlanningWave(null);
      }
    }
  };

  const openPlan = (): void => {
    markReviewed(selected);
    setReviewTick((t) => t + 1);
    setLaunchError(null);
    setModalOpen(true);
  };

  /** A new answer to one of the commander's questions, saved with the stored plan. */
  const pick = (id: number, label: string): void => {
    const cur = plans[selected];
    if (!cur) return;
    const next = { ...cur, questions: cur.questions.map((q) => (q.id === id ? { ...q, pick: label } : q)) };
    setPlans((m) => ({ ...m, [selected]: next }));
    api.designPlanSave(next).catch(() => {}); // the answer still goes with "Start wave"
  };

  /** test-speed: a task's testing level, saved with the plan and kept by "Start wave". */
  const setTaskLevel = (slug: string, level: TestLevel | undefined): void => {
    const cur = plans[selected];
    if (!cur) return;
    const next = {
      ...cur,
      tasks: cur.tasks.map((t) => {
        if (t.slug !== slug) return t;
        const { testLevel: _old, ...rest } = t;
        return level ? { ...rest, testLevel: level } : rest;
      }),
    };
    setPlans((m) => ({ ...m, [selected]: next }));
    api.designPlanSave(next).catch(() => {});
  };

  const launch = async (): Promise<void> => {
    const plan = plans[selected];
    if (!plan) return;
    setLaunching(true);
    setLaunchError(null);
    try {
      const ws = await api.commanderLaunch(withDefaultPicks(plan));
      upsert(...ws);
      if (!live.current) return;
      setModalOpen(false);
      setWaves((list) => list.map((w) => (w.n === plan.waveN ? { ...w, status: "running" } : w)));
      setView("workers");
    } catch (e) {
      if (live.current) setLaunchError(plainError(e));
    } finally {
      if (live.current) setLaunching(false);
    }
  };

  if (load.state === "loading") {
    return (
      <section className="view pad">
        <p className="muted">Loading the design doc</p>
      </section>
    );
  }
  if (load.state === "error") {
    return (
      <section className="view pad" aria-labelledby="view-title-doc">
        <PageHeader eyebrow="Design" title="Design doc" titleId="view-title-doc" />
        <p className="error" role="alert">
          Couldn't load the waves. {load.error}
        </p>
      </section>
    );
  }

  const wave = waves.find((w) => w.n === selected);
  const canEdit = editable(wave);
  const planning = planningWave === selected;
  const status = waveChip(wave ? { ...wave, status: waveStatus(wave) } : wave, planningWave);
  const planForWave = plans[selected] ?? null;
  const flow: FlowState = flowState(waveStatus(wave), {
    planning,
    hasPlan: planForWave !== null,
    reviewed: reviewedPlans.has(`${pid}:${selected}`),
  });
  const runPrimary = (): void => {
    if (flow.action === "plan") void planWave();
    else if (flow.action === "review") openPlan();
    else if (flow.action === "start") void launch();
    else if (flow.action === "workers") setView("workers");
  };
  const primaryDisabled =
    flow.action === "planning" ||
    (flow.action === "plan" && (planningWave !== null || ctx.needsRules)) ||
    (flow.action === "start" && (launching || !planForWave?.tasks.length));
  const primaryTitle =
    flow.action === "plan" && ctx.needsRules
      ? `Add ${PRODUCT_NAME}'s rules to CLAUDE.md first (see the banner above)`
      : flow.action === "plan" && planningWave !== null
        ? `Wait for wave ${planningWave} to finish planning`
        : undefined;
  const cost = formatCost(activity.result?.costUsd);
  const planNote =
    planForWave && activity.started && !activity.running
      ? `Planned in ${formatElapsed(activity.elapsed)}${cost ? ` · ${cost} of your Claude usage` : ""}`
      : null;
  const saveText =
    save.state === "pending"
      ? "Unsaved changes"
      : save.state === "saving"
        ? "Saving"
        : save.state === "saved"
          ? "Saved"
          : save.state === "error"
            ? `Couldn't save. ${save.error}`
            : "";

  return (
    <section className="view" style={{ height: "100%" }} aria-labelledby="view-title-doc">
      <SplitPane className="doc-split" storageKey="doc">
        <Pane id="waves" title="Waves" defaultSize={230} minSize={160} collapsible>
          <aside className="waves" aria-label="Waves">
            <span className="label">Waves</span>
            <div style={{ display: "grid", gap: 2 }}>
              {waves.map((w) => {
                const s = waveChip({ ...w, status: waveStatus(w) }, planningWave);
                const first = (texts.current[w.n] ?? w.designText).split(/\r?\n/).find((l) => l.trim()) ?? "Empty";
                return (
                  <button
                    key={w.n}
                    type="button"
                    ref={w.n === selected ? activeItem : undefined}
                    className={w.n === selected ? "wave-item active" : "wave-item"}
                    aria-current={w.n === selected ? "true" : undefined}
                    onClick={() => selectWave(w.n)}
                  >
                    <span className="top">
                      <b>Wave {w.n}</b>
                      <span className={`chip ${s.tone}`}>{s.text}</span>
                    </span>
                    <small>{first}</small>
                  </button>
                );
              })}
            </div>
            <button type="button" className="btn small new-wave" onClick={newWave}>
              + New wave
            </button>
          </aside>
        </Pane>

        <Pane id="editor" minSize={340}>
          <div className="editor">
            <div className="editor-head">
              <PageHeader
                eyebrow="Design doc"
                title={`Wave ${selected}`}
                titleId="view-title-doc"
                actions={
                  <>
                    <span className={`chip ${status.tone}`}>{status.text}</span>
                    {wave && wave.status !== "draft" ? <WaveCost projectId={project.id} waveN={selected} refreshKey={wave.status} /> : null /* usage-plus */}
                  </>
                }
              />
              {flow.step !== null ? <FlowStrip waveN={selected} step={flow.step} /> : null}
              {flow.action === "review" || flow.action === "start" ? (
                <p className="muted small" data-testid="start-hint">
                  {START_HINT}
                </p>
              ) : null}
              {wave?.note ? (
                <p className="muted small" data-testid="wave-note">
                  {wave.note}
                </p>
              ) : null}
            </div>
            <div className="editor-body">
              {canEdit ? (
                <textarea
                  aria-label={`Design doc for wave ${selected}`}
                  value={text}
                  placeholder="Write what this wave should add or change, one idea per line. The commander turns it into tasks."
                  onChange={(e) => onEdit(e.target.value)}
                  onBlur={() => void flush()}
                />
              ) : (
                <div className="readonly" aria-label={`Design doc for wave ${selected}`}>
                  {text || "This wave has no notes."}
                </div>
              )}
            </div>
            <div className="editor-foot">
              <span className="saved" role="status" aria-live="polite" data-testid="save-state">
                {saveText}
              </span>
              <span className="spacer" />
              {canEdit && planForWave && (flow.action === "review" || flow.action === "start") ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => void planWave()}
                  disabled={planningWave !== null || ctx.needsRules}
                  title="Ask the commander for a new plan from your notes as they are now"
                >
                  Plan again
                </button>
              ) : null}
              {flow.action === "start" ? (
                <button type="button" className="btn" onClick={openPlan}>
                  Review plan
                </button>
              ) : null}
              {flow.action ? (
                <button
                  ref={planBtn}
                  type="button"
                  className="btn primary"
                  onClick={runPrimary}
                  disabled={primaryDisabled}
                  title={primaryTitle}
                  aria-describedby={planError && flow.action === "plan" ? "plan-error" : undefined}
                  data-testid="flow-primary"
                >
                  {flow.action === "start" && launching ? "Starting" : actionLabel(flow.action, selected)}
                </button>
              ) : null}
            </div>
          </div>
        </Pane>

        <Pane id="commander" title="Commander" defaultSize={320} minSize={240} collapsible>
          <aside className="commander" aria-label="Commander">
            <div className="cmd-head">
              <div className="avatar" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 6h10M4 12h16M4 18h7" />
                  <circle cx="18" cy="6" r="2" />
                  <circle cx="15" cy="18" r="2" />
                </svg>
              </div>
              <div>
                <h3>Commander</h3>
                <span className="muted small">Reads your notes, asks what it needs, plans the work</span>
              </div>
            </div>
            {planning ? (
              <div className="card" role="status" aria-live="polite">
                <h3>Planning wave {selected}</h3>
                <div className="bar indeterminate" aria-hidden="true">
                  <i />
                </div>
                <p className="plan-clock">
                  Planning… <span data-testid="plan-elapsed">{formatElapsed(activity.elapsed)}</span>
                </p>
                <p className="plan-activity" data-testid="plan-activity">
                  {activity.current ?? "Starting up"}
                </p>
                <p className="muted small">
                  The commander is reading your notes and the project. This can take a few minutes. You can leave this page; planning keeps going.
                </p>
                <ActivityLog log={activity.log} />
              </div>
            ) : planError ? (
              <div className="card">
                <h3>Couldn't plan the wave</h3>
                <p className="error" id="plan-error" role="alert">
                  {planError}
                </p>
                {activity.log.length ? <ActivityLog log={activity.log} open /> : null}
              </div>
            ) : canEdit && interrupted.has(selected) ? (
              <div className="card" data-testid="plan-interrupted">
                <h3>Planning stopped</h3>
                <p className="muted">{PLAN_INTERRUPTED_TEXT}</p>
                <button
                  type="button"
                  className="btn small primary"
                  onClick={() => void planWave()}
                  disabled={planningWave !== null || ctx.needsRules}
                  title={ctx.needsRules ? `Add ${PRODUCT_NAME}'s rules to CLAUDE.md first (see the banner above)` : undefined}
                >
                  Plan again
                </button>
              </div>
            ) : wave && (wave.status === "running" || wave.status === "merging") ? (
              <div className="card">
                <h3>Wave {selected} is running</h3>
                <p className="muted">Its workers are building the tasks. Follow each one, answer their questions and merge their work in Workers.</p>
                {mergeStatus.running && mergeStatus.waveId === selected ? (
                  <p className="small" role="status" data-testid="design-merging">
                    Merging {mergeStatus.label ?? "one of its workers"} into dev now.
                  </p>
                ) : null}
                <button type="button" className="btn small" onClick={() => setView("workers")}>
                  Open Workers
                </button>
              </div>
            ) : planForWave && canEdit ? (
              <div className="card">
                <h3>Wave {planForWave.waveN} is planned</h3>
                <p className="muted">
                  {planForWave.tasks.length} {planForWave.tasks.length === 1 ? "task" : "tasks"}. When you push, this becomes{" "}
                  <span className="mono">{planForWave.versionImpact.next}</span>.
                </p>
                {planNote ? (
                  <p className="muted small" data-testid="plan-note">
                    {planNote}
                  </p>
                ) : null}
                <button type="button" className="btn small" onClick={openPlan}>
                  Review the plan
                </button>
              </div>
            ) : (
              <div className="card">
                <h3>How it works</h3>
                <p className="muted">
                  Write your ideas for this wave, then plan it. The commander splits them into tasks that can run side by side, each with its own
                  worker.
                </p>
              </div>
            )}
          </aside>
        </Pane>
      </SplitPane>
      {modalOpen && planForWave && canEdit ? (
        <PlanModal
          plan={planForWave}
          onPick={pick}
          onTestLevel={setTaskLevel}
          onClose={() => setModalOpen(false)}
          onLaunch={() => void launch()}
          launching={launching}
          error={launchError}
          note={planNote}
          returnFocusTo={planBtn}
        />
      ) : null}
    </section>
  );
}

/** The last few things the commander did, collapsed by default. */
function ActivityLog({ log, open }: { log: Activity[]; open?: boolean }): ReactElement {
  return (
    <details className="activity-log" open={open}>
      <summary>{open ? "What the commander did" : "Show details"}</summary>
      {log.length ? (
        <ol aria-label="Recent activity">
          {log.map((a) => (
            <li key={a.seq}>{a.text}</li>
          ))}
        </ol>
      ) : (
        <p className="muted small">Nothing yet.</p>
      )}
    </details>
  );
}
