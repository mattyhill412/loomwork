// "Change this…" in the Assets viewer: describe a change in plain words, your Claude makes it as a quick change (a worker
// outside any wave), then preview Before | After and merge it through the usual tested merge, or throw it away.
import { TestLevelPicker, useTestLevel } from "../testing"; // test-speed
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";
import { COMMANDER_AGENT_PREFIX, type IntegrateOutcome, type WorkerView } from "@shared/wave";
import type { AssetFile, AssetInfo } from "@shared/wave6";
import type { AssetChangePreview, QuickChangeTarget } from "@shared/wave7";
import { MERGE_UNDERWAY, plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";
import { UnityOnMacNote } from "../../shell/UnityOnMacNote";
import { useView } from "../../shell/useView";
import { useAgentActivity } from "../../state/agentActivity";
import { mergeBlockedBy, useMergeStatus } from "../../state/mergeStatus";
import { MergeOutcome } from "../workers/MergeOutcome";
import { MergeProgress, useMergeProgress } from "../workers/MergeProgress";
import { blobUrl } from "./thumbs";
import type { OrbitSync } from "./ModelViewer";
import { PRODUCT_NAME } from "@shared/wave14";
import type { ModelInfo } from "./editModel"; // asset-editor
import { LandedCheck, SaveSteps, type AskedFor } from "./editSteps";

const ModelViewer = lazy(() => import("./ModelViewer"));

/** Quick changes get slugs "edit-<words>" and no wave. */
export const QUICK_CHANGE_PREFIX = "edit-";

export const CHANGE_NOTE = "Uses your Claude. Runs as its own worker, and nothing changes in your game until you merge it.";
export const CODE_BUILT_NOTE = `${PRODUCT_NAME} will find the code that builds this model.`;

type ChangeKind = "model" | "material" | "image";

export const changeKind = (a: AssetInfo): ChangeKind | null =>
  a.kind === "model" ? "model" : a.kind === "material" ? "material" : a.kind === "texture" || a.kind === "sprite" ? "image" : null;

export const CHANGE_CHIPS: Record<ChangeKind, string[]> = {
  model: ["Make it bigger", "Make it smaller", "Change its colour to…", "Add more detail"],
  material: ["Make it shinier", "Make it rougher", "Change the colour to…", "Make it glow"],
  image: ["Make it brighter", "Change the colour to…", "Give it a softer look"],
};

/** A short title from the first words of the instruction, e.g. "Make the frog boss greener". */
export function titleFrom(instruction: string): string {
  const words = instruction.trim().split(/\s+/).filter(Boolean).slice(0, 7);
  let t = words.join(" ").replace(/[\s,.;:!?…-]+$/, "");
  if (t.length > 60) t = t.slice(0, 60).replace(/\s+\S*$/, "");
  return t ? t[0].toUpperCase() + t.slice(1) : "";
}

/** The **Summary** section of a worker's REPORT.md (else its first section with text), without its heading. */
export function reportSummary(report: string | undefined): string {
  if (!report?.trim()) return "";
  const lines = report.replace(/\r\n/g, "\n").split("\n");
  const isHeading = (l: string): boolean => /^#{1,6}\s/.test(l) || /^\*\*[^*]+\*\*:?\s*$/.test(l.trim());
  // A "# Report" title has no text of its own, so it never wins.
  const sections: { heading: string; body: string[] }[] = [{ heading: "", body: [] }];
  for (const l of lines) {
    if (isHeading(l)) sections.push({ heading: l.replace(/[#*:]/g, "").trim().toLowerCase(), body: [] });
    else sections[sections.length - 1].body.push(l);
  }
  const withText = sections.filter((x) => x.body.join("").trim());
  const text = ((withText.find((x) => x.heading === "summary") ?? withText[0])?.body.join("\n") ?? "").trim();
  return text.length > 800 ? `${text.slice(0, 800).trimEnd()}…` : text;
}

/** Builds the quick-change target for an asset. Optional fields are left out when unknown. */
export function targetFor(a: AssetInfo): QuickChangeTarget {
  return {
    kind: "asset",
    assetPath: a.path,
    assetName: a.name,
    area: a.area,
    ...(a.exportSource ? { exportSource: a.exportSource } : {}),
    ...(a.provider ? { provider: a.provider } : {}),
    ...(a.providerKey ? { providerKey: a.providerKey } : {}),
  };
}

// ---------- which quick changes exist, and which asset each one is about ----------

export interface ChangeTargetRecord {
  assetPath: string;
  assetName: string;
  title: string;
  /** Set by "Throw it away" (after workersDiscard removed its copy) or "Done" after a merge: hidden here. */
  dismissed?: boolean;
  /** asset-editor: the exact edits it was started with, to compare with the new version. */
  asked?: AskedFor;
}

export const changesKey = (projectId: string): string => `assets.changes.${projectId}`;

export interface QuickChanges {
  /** Quick changes for this project (slug "edit-…", no wave), newest first, excluding manual code edits. */
  workers: WorkerView[];
  targets: Record<string, ChangeTargetRecord>;
  /** The newest change for an asset that hasn't been thrown away. */
  forAsset(path: string): WorkerView | null;
  record(workerId: number, t: ChangeTargetRecord): void;
  dismiss(workerId: number): void;
  upsert(w: WorkerView): void;
}

const isQuickChange = (w: WorkerView, projectId: string | null): boolean =>
  w.projectId === projectId && w.waveN === null && w.slug.startsWith(QUICK_CHANGE_PREFIX);

export function useQuickChanges(projectId: string | null): QuickChanges {
  const [workers, setWorkers] = useState<WorkerView[]>([]);
  const [targets, setTargets] = useState<Record<string, ChangeTargetRecord>>({});
  const [manual, setManual] = useState<Set<number>>(new Set());
  const targetsRef = useRef(targets);
  targetsRef.current = targets;

  const upsert = useCallback(
    (w: WorkerView) => {
      if (!isQuickChange(w, projectId)) return;
      setWorkers((prev) => {
        const i = prev.findIndex((x) => x.id === w.id);
        if (i < 0) return [w, ...prev];
        const next = prev.slice();
        next[i] = w;
        return next;
      });
    },
    [projectId],
  );

  useEffect(() => {
    let live = true;
    setWorkers([]);
    setTargets({});
    setManual(new Set());
    if (!projectId) return;
    window.greenlight.workersList(projectId).then(
      (list) => live && setWorkers(list.filter((w) => isQuickChange(w, projectId)).sort((a, b) => b.id - a.id)),
      () => {},
    );
    window.greenlight.settingsGet<Record<string, ChangeTargetRecord>>(changesKey(projectId)).then(
      (t) => live && t && typeof t === "object" && setTargets(t),
      () => {},
    );
    window.greenlight.manualEditList(projectId).then(
      (edits) => live && setManual(new Set(edits.map((e) => e.workerId))),
      () => {},
    );
    const offWorker = window.greenlight.onWorkerUpdate((w) => live && upsert(w));
    const offEdit = window.greenlight.onManualEditUpdate((e) => live && setManual((prev) => (prev.has(e.workerId) ? prev : new Set(prev).add(e.workerId))));
    return () => {
      live = false;
      offWorker();
      offEdit();
    };
  }, [projectId, upsert]);

  const save = useCallback(
    (next: Record<string, ChangeTargetRecord>) => {
      setTargets(next);
      if (!projectId) return;
      void window.greenlight.settingsSet(changesKey(projectId), next).catch(() => {});
    },
    [projectId],
  );

  const visible = useMemo(() => workers.filter((w) => !manual.has(w.id) && w.state !== "removed"), [workers, manual]);

  return {
    workers: visible,
    targets,
    forAsset: (path) => visible.find((w) => targets[w.id]?.assetPath === path && !targets[w.id]?.dismissed) ?? null,
    record: (workerId, t) => save({ ...targetsRef.current, [workerId]: t }),
    dismiss: (workerId) => {
      const t = targetsRef.current[workerId];
      if (t) save({ ...targetsRef.current, [workerId]: { ...t, dismissed: true } });
    },
    upsert,
  };
}

const STATE_LINE: Record<WorkerView["state"], string> = {
  queued: "Waiting for a free worker",
  starting: "Your Claude is working on it…",
  running: "Your Claude is working on it…",
  blocked: "Waiting for you",
  done: "Ready to look at",
  failed: "Didn't finish",
  merged: "Merged into dev",
  removed: "Removed",
  // Manual-edit states (wave 7): asset changes never use them, but the map must cover every WorkerState.
  editing: "Being edited",
  compiling: "Compiling…",
  "compile-failed": "Didn't compile",
  testing: "Testing…",
  "test-failed": "Tests failed",
  discarded: "Thrown away",
  unfinished: "Not committed yet",
};

const STATE_TONE: Record<WorkerView["state"], string> = {
  queued: "idle",
  starting: "info",
  running: "info",
  blocked: "warn",
  done: "ok",
  failed: "bad",
  merged: "ok",
  removed: "idle",
  editing: "info",
  compiling: "info",
  "compile-failed": "bad",
  testing: "info",
  "test-failed": "bad",
  discarded: "idle",
  unfinished: "warn",
};

/** "Changes in progress" at the top of the viewer: open quick changes for this project. */
export function ChangesInProgress({ changes, onOpen }: { changes: QuickChanges; onOpen: (assetPath: string) => void }): ReactElement | null {
  const open = changes.workers.filter((w) => w.state !== "merged" && !changes.targets[w.id]?.dismissed);
  if (open.length === 0) return null;
  return (
    <div className="changes-bar" aria-label="Changes in progress" data-testid="changes-in-progress">
      <span className="label">Changes in progress</span>
      <ul>
        {open.map((w) => {
          const t = changes.targets[w.id];
          return (
            <li key={w.id}>
              {t ? (
                <button type="button" className="linklike" onClick={() => onOpen(t.assetPath)}>
                  {t.title || t.assetName}
                </button>
              ) : (
                <span className="mono">{w.slug}</span>
              )}
              <span className={`chip ${STATE_TONE[w.state]}`}>{STATE_LINE[w.state]}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------- the "Change this…" panel ----------

export interface ChangePanelProps {
  projectId: string;
  asset: AssetInfo;
  onLaunched: (w: WorkerView, title: string) => void;
  onCancel: () => void;
}

export function ChangePanel({ projectId, asset, onLaunched, onCancel }: ChangePanelProps): ReactElement {
  const id = useId();
  const kind = changeKind(asset) ?? "model";
  const [instruction, setInstruction] = useState("");
  const [title, setTitle] = useState("");
  const [titleEdited, setTitleEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const autoTitle = titleFrom(instruction);
  const shownTitle = titleEdited ? title : autoTitle;
  const codeBuilt = asset.kind === "model" && asset.source === "export" && !asset.provider && (asset.exportSource === "code" || asset.exportSource === "scene");

  const pickChip = (chip: string): void => {
    const text = chip.endsWith("…") ? `${chip.slice(0, -1)} ` : chip;
    setInstruction(text);
    boxRef.current?.focus();
  };

  const launch = async (): Promise<void> => {
    const what = instruction.trim();
    if (!what) return;
    const t = shownTitle.trim() || titleFrom(what) || `Change ${asset.name}`;
    setBusy(true);
    setError(null);
    try {
      const w = await window.greenlight.quickChangeLaunch({ projectId, title: t, instruction: what, target: targetFor(asset) });
      onLaunched(w, t);
    } catch (e) {
      setError(plainError(e));
      setBusy(false);
    }
  };

  return (
    <form
      className="change-panel"
      aria-label={`Change ${asset.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        void launch();
      }}
    >
      <label className="label" htmlFor={`${id}-what`}>
        Describe the change in plain words
      </label>
      <textarea
        id={`${id}-what`}
        ref={boxRef}
        rows={3}
        value={instruction}
        placeholder={kind === "model" ? `e.g. make the ${asset.name.toLowerCase()} greener and 20% bigger` : "e.g. make it a warmer green"}
        onChange={(e) => setInstruction(e.target.value)}
      />
      <div className="kind-chips" role="group" aria-label="Examples">
        {CHANGE_CHIPS[kind].map((c) => (
          <button key={c} type="button" className="kind-chip" onClick={() => pickChip(c)}>
            {c}
          </button>
        ))}
      </div>
      <label className="label" htmlFor={`${id}-title`}>
        Short title (optional)
      </label>
      <input
        id={`${id}-title`}
        className="change-title"
        value={shownTitle}
        maxLength={80}
        onChange={(e) => {
          setTitleEdited(true);
          setTitle(e.target.value);
        }}
      />
      {codeBuilt ? <p className="muted small">{CODE_BUILT_NOTE}</p> : null}
      <div className="worker-actions">
        <button type="submit" className="btn primary small" disabled={busy || !instruction.trim()}>
          {busy ? "Starting…" : "Make the change"}
        </button>
        <button type="button" className="btn small" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      <p className="muted small">{CHANGE_NOTE}</p>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

// ---------- the change card ----------

export interface ChangeCardProps {
  projectId: string;
  /** Null for a change that isn't about one asset ("Show models built in code"): no preview, and the export is offered after the merge. */
  asset: AssetInfo | null;
  worker: WorkerView;
  title: string;
  /** asset-editor: set for changes saved from the model editor. */
  asked?: AskedFor;
  onDismiss: () => void;
  onMerged: () => void;
  onExportAgain: () => void;
}

export function ChangeCard({ projectId, asset, worker: w, title, asked, onDismiss, onMerged, onExportAgain }: ChangeCardProps): ReactElement {
  const mac = useIsMac();
  const id = useId();
  const { setView } = useView();
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState<"answer" | "merge" | "discard" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<IntegrateOutcome | null>(null);
  const [confirmThrow, setConfirmThrow] = useState(false);
  const [compared, setCompared] = useState(false);
  const review = useAgentActivity(COMMANDER_AGENT_PREFIX.review);
  const testing = useTestLevel(projectId, w.id); // test-speed: testing level for "Merge it"
  // merge-status: one merge per project. Another one running blocks "Merge it"; this one's own shows its progress.
  const mergeStatus = useMergeStatus(projectId);
  const mergeBlocked = mergeBlockedBy(mergeStatus);
  const selfMerging = busy === "merge" || (mergeStatus.running && mergeStatus.workerId === w.id);
  const otherMerging = mergeStatus.running && mergeStatus.workerId !== w.id;
  const progress = useMergeProgress(w.id, selfMerging);
  const merged = w.state === "merged" || outcome?.merged === true;
  const summary = reportSummary(w.report);

  const sendAnswer = async (): Promise<void> => {
    const a = answer.trim();
    if (!a) return;
    setBusy("answer");
    setError(null);
    try {
      await window.greenlight.workersAnswer(w.id, a);
      setAnswer("");
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(null);
    }
  };

  // worker-lifecycle: throws the change away for good (its worktree and branch go), then hides the card.
  const throwAway = async (): Promise<void> => {
    setBusy("discard");
    setError(null);
    try {
      await window.greenlight.workersDiscard(w.id);
      onDismiss();
    } catch (e) {
      setError(plainError(e));
      setBusy(null);
    }
  };

  const merge = async (force = false): Promise<void> => {
    setBusy("merge");
    setError(null);
    review.start();
    try {
      const opts = { ...(force ? { force: true } : {}), ...(testing.picked ? { testLevel: testing.picked } : {}) };
      const o = await window.greenlight.commanderIntegrate(w.id, Object.keys(opts).length ? opts : undefined);
      setOutcome(o);
      if (o.merged) onMerged();
    } catch (e) {
      setError(plainError(e));
    } finally {
      review.finish();
      setBusy(null);
    }
  };

  return (
    <section className="change-card" aria-labelledby={`${id}-title`} data-testid="change-card">
      <div className="worker-top">
        <b id={`${id}-title`}>{title}</b>
        <span className={`chip ${merged ? "ok" : w.state === "done" && otherMerging ? "warn" : STATE_TONE[w.state]}`} data-testid="change-state">
          {merged ? STATE_LINE.merged : w.state === "done" && selfMerging ? "Merging" : w.state === "done" && otherMerging ? MERGE_UNDERWAY : STATE_LINE[w.state]}
        </span>
      </div>

      {asked ? <SaveSteps state={merged ? "merged" : w.state} compared={compared} source={asked.exportSource} /> : null}
      {w.state === "queued" || w.state === "starting" || w.state === "running" ? (
        <p className="muted small" role="status">
          {w.state === "queued" ? "It starts as soon as a worker is free." : (w.lastText ?? "Your Claude is working on it…")}
        </p>
      ) : null}

      {w.state === "blocked" ? (
        <form
          className="blocked-box"
          onSubmit={(e) => {
            e.preventDefault();
            void sendAnswer();
          }}
        >
          <b>Your Claude has a question</b>
          <p>{w.blockedQuestion ?? "It's waiting for you but didn't say why. Open the Workers view for details."}</p>
          <label htmlFor={`${id}-answer`} className="label">
            Your answer
          </label>
          <textarea id={`${id}-answer`} rows={2} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          <div className="worker-actions">
            <button type="submit" className="btn primary small" disabled={busy !== null || !answer.trim()}>
              {busy === "answer" ? "Sending…" : "Send answer"}
            </button>
          </div>
        </form>
      ) : null}

      {w.state === "failed" ? (
        <p className="small">
          Your Claude couldn't finish this change.{" "}
          <button type="button" className="linklike" onClick={() => setView("workers")}>
            See it on the Workers view
          </button>
        </p>
      ) : null}

      {asset && (w.state === "done" || merged) ? <ChangePreview projectId={projectId} asset={asset} workerId={w.id} asked={asked} onCompared={() => setCompared(true)} /> : null}
      {summary && (w.state === "done" || merged) ? (
        <div className="change-summary" aria-label="What your Claude did">
          <span className="label">What your Claude did</span>
          <p>{summary}</p>
        </div>
      ) : null}

      {merged ? (
        <div className="change-merged">
          <span>Merged into dev.</span>
          {(!asset || asset.source === "export") && !mac ? (
            <>
              <span className="muted small">
                {asset ? "Export the models again to see the new version everywhere." : "Export the models now to see the ones built in code."}
              </span>
              <button
                type="button"
                className={asset ? "btn small" : "btn primary small"}
                onClick={() => {
                  onExportAgain();
                  if (!asset) onDismiss();
                }}
              >
                {asset ? "Export again" : "Export models"}
              </button>
            </>
          ) : null}
          <button type="button" className="linklike small" onClick={onDismiss}>
            Done
          </button>
        </div>
      ) : w.state === "done" ? (
        <div className="worker-actions">
          <button
            type="button"
            className="btn primary small"
            onClick={() => void merge()}
            disabled={busy !== null || mergeBlocked !== undefined}
            title={mergeBlocked}
          >
            {selfMerging ? "Testing the merge…" : "Merge it"}
          </button>
          <TestLevelPicker value={testing.level} levels={testing.levels} onChange={testing.setLevel} disabled={busy !== null} />
          {confirmThrow ? (
            <>
              <span className="small">Throw this change away? Its copy is deleted and your game stays as it is.</span>
              <button type="button" className="btn small danger" onClick={() => void throwAway()} disabled={busy !== null}>
                {busy === "discard" ? "Throwing it away…" : "Throw it away"}
              </button>
              <button type="button" className="btn small" onClick={() => setConfirmThrow(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button type="button" className="btn small" onClick={() => setConfirmThrow(true)} disabled={busy !== null}>
              Throw it away
            </button>
          )}
        </div>
      ) : null}
      {w.state === "done" && !merged && busy === null ? (
        <span className="muted small">Merging tests it in a separate copy first. dev only changes if the checks and tests pass.</span>
      ) : null}

      {selfMerging ? <MergeProgress progress={progress} activity={review} /> : null}
      {outcome && !outcome.merged ? (
        <MergeOutcome outcome={outcome} canForce={w.state === "done" && busy === null} forceBlocked={mergeBlocked} onForce={() => merge(true)} />
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

// ---------- Before | After ----------

interface Side {
  file: AssetFile;
  url: string | null;
  text: string | null;
}

/** Material properties from Unity's .mat YAML: floats and colours ("_Smoothness" → "0.5", "_BaseColor" → "#33aa55"). */
export function materialProps(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const toHex = (v: string): string | null => {
    const m = /\{\s*r:\s*([\d.eE+-]+),\s*g:\s*([\d.eE+-]+),\s*b:\s*([\d.eE+-]+)/.exec(v);
    if (!m) return null;
    const c = (s: string): string =>
      Math.round(Math.min(1, Math.max(0, Number(s) || 0)) * 255)
        .toString(16)
        .padStart(2, "0");
    return `#${c(m[1])}${c(m[2])}${c(m[3])}`;
  };
  let section = "";
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const sec = /^\s*(m_Floats|m_Colors|m_Ints|m_TexEnvs):/.exec(line);
    if (sec) {
      section = sec[1];
      continue;
    }
    if (section !== "m_Floats" && section !== "m_Colors" && section !== "m_Ints") continue;
    const m = /^\s*-\s*(_\w+):\s*(.+?)\s*$/.exec(line);
    if (!m) {
      if (/^\s*m_\w+:/.test(line)) section = "";
      continue;
    }
    out.set(m[1], section === "m_Colors" ? (toHex(m[2]) ?? m[2]) : m[2]);
  }
  return out;
}

const PROP_LABEL: Record<string, string> = {
  _BaseColor: "Colour",
  _Color: "Colour",
  _Smoothness: "Smoothness",
  _Glossiness: "Smoothness",
  _Metallic: "Metallic",
  _EmissionColor: "Glow colour",
  _BumpScale: "Bumpiness",
};

export const propLabel = (k: string): string =>
  PROP_LABEL[k] ??
  k
    .replace(/^_/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());

/** Properties whose value differs between two materials, in the after material's order. */
export function materialDiff(before: Map<string, string>, after: Map<string, string>): { key: string; before?: string; after?: string }[] {
  const keys = [...new Set([...after.keys(), ...before.keys()])];
  return keys.filter((k) => before.get(k) !== after.get(k)).map((k) => ({ key: k, before: before.get(k), after: after.get(k) }));
}

const colourOf = (props: Map<string, string>): string | undefined => {
  const c = props.get("_BaseColor") ?? props.get("_Color");
  return c && c.startsWith("#") ? c : undefined;
};

async function loadSide(projectId: string, path: string | undefined, kind: ChangeKind): Promise<Side | null> {
  if (!path) return null;
  const file = await window.greenlight.assetsFile(projectId, path);
  const text = kind === "material" && file.bytes ? new TextDecoder().decode(file.bytes) : null;
  const url = kind === "image" && file.bytes ? blobUrl(file.bytes, file.mime) : null;
  return { file, url, text };
}

/** Keeps two orbit-control cameras together: whichever one the user moves, the other follows. */
function useOrbitSync(): OrbitSync {
  return useMemo<OrbitSync>(() => {
    const listeners = new Set<(s: { position: number[]; target: number[] }, from: unknown) => void>();
    return {
      subscribe: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      publish: (s, from) => listeners.forEach((fn) => fn(s, from)),
    };
  }, []);
}

export interface ChangePreviewProps {
  projectId: string;
  asset: AssetInfo;
  workerId: number;
  asked?: AskedFor;
  /** Both versions are on screen. */
  onCompared?: () => void;
}

export function ChangePreview({ projectId, asset, workerId, asked, onCompared }: ChangePreviewProps): ReactElement {
  const [after, setAfter] = useState<ModelInfo | null>(null); // asset-editor: the new version's parts
  const kind = changeKind(asset) ?? "model";
  const [state, setState] = useState<"idle" | "loading" | "shown">("idle");
  const [preview, setPreview] = useState<AssetChangePreview | null>(null);
  const [sides, setSides] = useState<{ before: Side | null; after: Side | null }>({ before: null, after: null });
  const [error, setError] = useState<string | null>(null);
  const sync = useOrbitSync();
  const mac = useIsMac();

  useEffect(
    () => () => {
      if (sides.before?.url) URL.revokeObjectURL(sides.before.url);
      if (sides.after?.url) URL.revokeObjectURL(sides.after.url);
    },
    [sides],
  );

  const load = async (): Promise<void> => {
    setState("loading");
    setError(null);
    setAfter(null);
    try {
      const p = await window.greenlight.assetsPreviewChange(projectId, workerId, asset.path);
      setPreview(p);
      const [before, after] = await Promise.all([loadSide(projectId, p.before, kind), loadSide(projectId, p.after, kind)]);
      setSides({ before, after });
      if (p.ok && before && after) onCompared?.();
      if (!p.ok) setError(p.error ?? `${PRODUCT_NAME} couldn't make the preview.`);
      setState("shown");
    } catch (e) {
      setError(plainError(e));
      setState("idle");
    }
  };

  // A model preview exports the new version with Unity.
  if (mac && kind === "model") return <UnityOnMacNote />;

  if (state !== "shown") {
    return (
      <div className="worker-actions">
        <button type="button" className="btn small" onClick={() => void load()} disabled={state === "loading"}>
          {state === "loading" ? (kind === "model" ? "Exporting the new version…" : "Loading…") : "Preview"}
        </button>
        {state === "loading" && kind === "model" ? <span className="muted small">Unity runs in the background. It can take a few minutes.</span> : null}
        {error ? (
          <span className="error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    );
  }

  const beforeProps = sides.before?.text ? materialProps(sides.before.text) : null;
  const afterProps = sides.after?.text ? materialProps(sides.after.text) : null;
  const diff = beforeProps && afterProps ? materialDiff(beforeProps, afterProps) : [];

  const stage = (side: Side | null, label: "Before" | "After"): ReactElement => {
    let body: ReactElement;
    if (!side) body = <div className="viewer-message muted small">{label === "Before" ? "Not on dev yet" : "Not there"}</div>;
    else if (side.file.tooLarge) body = <div className="viewer-message muted small">Too big to preview</div>;
    else if (kind === "model" && side.file.bytes)
      body = (
        <Suspense fallback={<div className="viewer-message muted small">Starting the 3D viewer</div>}>
          <ModelViewer bytes={side.file.bytes} ext="glb" name={`${asset.name} (${label.toLowerCase()})`} sync={sync} compact onModel={asked && label === "After" ? setAfter : undefined} />
        </Suspense>
      );
    else if (kind === "image" && side.url)
      body = (
        <div className="viewer-message checker">
          <img src={side.url} alt={`${asset.name} (${label.toLowerCase()})`} className="compare-img" />
        </div>
      );
    else if (kind === "material") {
      const props = label === "Before" ? beforeProps : afterProps;
      body = (
        <div className="viewer-message">
          <div className="material-swatch compare-swatch" data-testid={`swatch-${label.toLowerCase()}`} style={{ background: (props && colourOf(props)) ?? "var(--panel-2)" }} />
        </div>
      );
    } else body = <div className="viewer-message muted small">No preview</div>;
    return (
      <figure className="compare-side" aria-label={label}>
        <figcaption className="label">{label}</figcaption>
        <div className="viewer-stage compare-stage">{body}</div>
      </figure>
    );
  };

  return (
    <div className="change-preview" data-testid="change-preview">
      <div className="compare">
        {stage(sides.before, "Before")}
        {stage(sides.after, "After")}
      </div>
      {kind === "model" && sides.before && sides.after ? <span className="muted small">Both views turn together.</span> : null}
      {asked && after ? <LandedCheck asked={asked} after={after} /> : null}
      {kind === "material" && beforeProps && afterProps ? (
        diff.length ? (
          <dl className="change-diff" aria-label="What changed">
            {diff.map((d) => (
              <div key={d.key} style={{ display: "contents" }}>
                <dt>{propLabel(d.key)}</dt>
                <dd className="mono">
                  {d.before ?? "none"} → {d.after ?? "none"}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <span className="muted small">No property changed.</span>
        )
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
          {preview?.logPath ? (
            <>
              {" "}
              Log: <span className="mono">{preview.logPath}</span>
            </>
          ) : null}
        </p>
      ) : null}
      <div className="worker-actions">
        <button type="button" className="btn small" onClick={() => void load()}>
          Preview again
        </button>
      </div>
    </div>
  );
}
