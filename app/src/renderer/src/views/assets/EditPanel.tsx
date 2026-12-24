// Edit mode in the Assets view: pick a part, change it with simple controls, see it live, then save. Saving starts a
// normal quick change with the exact Unity values; nothing changes in the game until it's merged. Loaded on demand.
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { WorkerView } from "@shared/wave";
import type { AssetInfo } from "@shared/wave6";
import { MODEL_EDIT_LIMITS, type ModelEdit, type UnityRgb } from "@shared/wave17";
import { plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";
import { CHANGE_NOTE, targetFor, titleFrom } from "./changes";
import { readDraft, writeDraft } from "./drafts";
import { change, endGesture, type History, newHistory, redo, undo } from "./editHistory";
import {
  type Axis,
  axisOf,
  changeLines,
  colourBlocked,
  type Draft,
  draftSize,
  editPart,
  editSurface,
  type EditState,
  type EditView,
  fromDraft,
  isWithin,
  landed,
  materialsIn,
  type ModelInfo,
  moveSurface,
  NO_EDITS,
  partAt,
  partLabel,
  type PartInfo,
  removeChange,
  scaledBy,
  sizeOf,
  slotsUsing,
  surfaceEdit,
  toDraft,
  toEdits,
  type Unfit,
  unfitLines,
  winner,
} from "./editModel";
import { SaveSteps } from "./editSteps";
import { PartTree } from "./PartTree";
import { hexOf, rgbOf, tidy } from "./unitySpace";

export interface EditPanelProps {
  projectId: string;
  asset: AssetInfo;
  info: ModelInfo;
  /** The last part clicked in the 3D view. `n` grows, so clicking the same one again counts. */
  pick: { index: string; n: number } | null;
  /** Undo and redo keys work while the focus is in here. */
  root: RefObject<HTMLElement | null>;
  /** Where the title and the Undo buttons go, above the 3D view. */
  bar: HTMLElement | null;
  /** The prefab or scene file behind the model, when it's known. */
  sourceFile?: string;
  onView: (v: EditView | null) => void;
  onClose: () => void;
  onSaved: (w: WorkerView, title: string, edits: ModelEdit[], description: string) => void;
}

const SWATCHES: [string, string][] = [
  ["Green", "#4c9a4a"],
  ["Blue", "#2f7fb8"],
  ["Purple", "#7a4fb0"],
  ["Red", "#c8452f"],
  ["Gold", "#e3a33a"],
  ["Cream", "#f1e6cc"],
  ["Charcoal", "#2b2f3a"],
];

const NO_UNFIT: Unfit = { parts: [], surfaces: [] };
const SOURCE_LINE = { code: "Built in code", prefab: "From a prefab", scene: "From a scene" };

/** A key press that belongs to a text box: its own undo must keep working. */
export function isTextBox(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t instanceof HTMLInputElement) return !["range", "color", "checkbox", "radio", "button"].includes(t.type);
  return t instanceof HTMLTextAreaElement || t.isContentEditable;
}

type Action = { do: "change"; next: (s: EditState) => EditState; gesture?: string } | { do: "end" | "undo" | "redo" } | { do: "load"; state: EditState };
function reduce(h: History<EditState>, a: Action): History<EditState> {
  if (a.do === "change") return change(h, a.next(h.now), a.gesture ?? null);
  if (a.do === "load") return newHistory(a.state);
  return a.do === "end" ? endGesture(h) : a.do === "undo" ? undo(h) : redo(h);
}

/** What's kept: the edits, and the ones that no longer fit until they're forgotten. */
function draftOf(info: ModelInfo, d: { state: EditState; description: string; unfit: Unfit }): Draft {
  const { parts, surfaces } = toDraft(info, d.state);
  return { v: 1, parts: [...parts, ...d.unfit.parts], surfaces: [...surfaces, ...d.unfit.surfaces], description: d.description };
}

const firstPick = (info: ModelInfo, state: EditState): string => {
  const edited = info.parts.find((p) => state.parts[p.index]);
  return (edited ?? info.parts.find((p) => p.index !== "" && p.slots.length) ?? info.parts[0])?.index ?? "";
};

export default function EditPanel({ projectId, asset, info, pick, root, bar, sourceFile, onView, onClose, onSaved }: EditPanelProps): ReactElement {
  const mac = useIsMac();
  const id = useId();
  const [history, dispatch] = useReducer(reduce, NO_EDITS, newHistory<EditState>);
  const state = history.now;
  const [ready, setReady] = useState(false);
  const [selected, setSelected] = useState(() => firstPick(info, NO_EDITS));
  const [original, setOriginal] = useState(false);
  const [description, setDescription] = useState("");
  const [unfit, setUnfit] = useState<Unfit>(NO_UNFIT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const edit = useCallback((next: (s: EditState) => EditState, gesture?: string) => {
    setOriginal(false);
    dispatch({ do: "change", next, gesture });
  }, []);
  const end = useCallback(() => dispatch({ do: "end" }), []);

  // ---- the draft: read once, then written a moment after each change and when the editor closes ----
  const draftRef = useRef<{ state: EditState; description: string; unfit: Unfit } | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback((): void => {
    if (pending.current === null || !draftRef.current) return;
    clearTimeout(pending.current);
    pending.current = null;
    const draft = draftOf(info, draftRef.current);
    void writeDraft(projectId, asset, draftSize(draft) ? draft : null);
  }, [projectId, asset, info]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    let live = true;
    void readDraft(projectId, asset).then((d) => {
      if (!live) return;
      if (d) {
        const r = fromDraft(info, d);
        dispatch({ do: "load", state: r.state });
        setUnfit(r.unfit);
        setDescription(d.description);
        setSelected(firstPick(info, r.state));
      }
      setReady(true);
    });
    const now = (): void => flushRef.current();
    window.addEventListener("beforeunload", now);
    return () => {
      live = false;
      window.removeEventListener("beforeunload", now);
      now();
    };
    // One editor per model and export: the parent remounts it for another.
  }, []);

  useEffect(() => {
    if (!ready) return;
    const first = draftRef.current === null;
    draftRef.current = { state, description, unfit };
    if (first) return;
    if (pending.current !== null) clearTimeout(pending.current);
    pending.current = setTimeout(() => flushRef.current(), 300);
  }, [ready, state, description, unfit]);

  // ---- the 3D view ----
  const viewRef = useRef(onView);
  viewRef.current = onView;
  useEffect(() => viewRef.current({ state, selected, original }), [state, selected, original]);
  useEffect(() => () => viewRef.current(null), []);
  useEffect(() => {
    if (pick && partAt(info, pick.index)) setSelected(pick.index);
  }, [pick, info]);

  // ---- undo and redo ----
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => {
      if (!(mac ? e.metaKey : e.ctrlKey) || e.altKey || isTextBox(e.target)) return;
      const k = e.key.toLowerCase();
      const what = k === "z" ? (e.shiftKey ? "redo" : "undo") : k === "y" ? "redo" : null;
      if (!what) return;
      e.preventDefault();
      dispatch({ do: what });
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, [root, mac]);

  const lines = useMemo(() => changeLines(info, state), [info, state]);
  const changed = useMemo(() => new Set(lines.map((l) => l.index)), [lines]);
  const part = partAt(info, selected) ?? info.parts[0];
  const words = description.trim();
  const visible = info.parts.filter((p) => p.slots.length).length;

  const save = async (): Promise<void> => {
    const edits = toEdits(info, state);
    const names = landed(edits, info).map((r) => r.text);
    const what = names.length ? `${names[0]}${names.length > 1 ? ` and ${names.length - 1} more` : ""}` : titleFrom(words);
    const title = `${asset.name}: ${what}`.slice(0, 100);
    setBusy(true);
    setError(null);
    try {
      const w = await window.greenlight.assetsEditModel({
        projectId,
        title,
        target: targetFor(asset) as Parameters<typeof window.greenlight.assetsEditModel>[0]["target"],
        ...(sourceFile ? { sourceFile } : {}),
        edits,
        ...(words ? { description: words } : {}),
        exportedAt: asset.modifiedAt,
      });
      // The edits stay as a draft until the change is merged, in case it's thrown away.
      if (pending.current !== null) clearTimeout(pending.current);
      pending.current = null;
      await writeDraft(projectId, asset, { ...draftOf(info, { state, description, unfit }), savedAs: w.id });
      onSaved(w, title, edits, words);
    } catch (e) {
      setError(plainError(e));
      setBusy(false);
    }
  };

  const top = (
    <>
      <div className="edit-title">
        <h2>{asset.name}</h2>
        <p className="muted small">
          {SOURCE_LINE[asset.exportSource ?? "code"]}. {asset.area}, {visible} {visible === 1 ? "part" : "parts"}.
        </p>
      </div>
      <div className="edit-tools">
        <button type="button" className="btn small" disabled={!history.past.length} title={mac ? "Cmd+Z" : "Ctrl+Z"} onClick={() => dispatch({ do: "undo" })}>
          Undo
        </button>
        <button type="button" className="btn small" disabled={!history.future.length} title={mac ? "Cmd+Shift+Z" : "Ctrl+Y"} onClick={() => dispatch({ do: "redo" })}>
          Redo
        </button>
        <button type="button" className="btn small" aria-pressed={original} onClick={() => setOriginal((o) => !o)}>
          {original ? "Show my version" : "Show original"}
        </button>
        <button type="button" className="btn small" onClick={onClose}>
          Close
        </button>
      </div>
    </>
  );

  if (!ready || !part) return <aside className="edit-side" aria-label="Edit this model" />;
  return (
    <aside className="edit-side" aria-label="Edit this model">
      {bar ? createPortal(top, bar) : top}
      {unfit.parts.length + unfit.surfaces.length > 0 ? (
        <div className="edit-note warn" role="status" data-testid="unfit">
          <p>The model was exported again, and these edits no longer fit it. They aren't applied:</p>
          <ul>
            {unfitLines(unfit).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          <button type="button" className="btn small" onClick={() => setUnfit(NO_UNFIT)}>
            Forget them
          </button>
        </div>
      ) : null}

      <section aria-labelledby={`${id}-part`}>
        <h3 id={`${id}-part`}>Part</h3>
        <PartTree info={info} selected={part.index} changed={changed} onSelect={setSelected} />
      </section>
      <PartControls key={part.index} info={info} part={part} state={state} edit={edit} end={end} />

      <section>
        <h3>
          <label htmlFor={`${id}-ask`}>Bigger changes</label>
        </h3>
        <textarea
          id={`${id}-ask`}
          rows={3}
          maxLength={MODEL_EDIT_LIMITS.description}
          placeholder="Describe it, for example: give him a cape"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </section>

      <section aria-labelledby={`${id}-list`}>
        <h3 id={`${id}-list`}>Your changes</h3>
        {lines.length || words ? (
          <ul className="edit-changes" aria-labelledby={`${id}-list`}>
            {lines.map((l) => (
              <li key={l.id}>
                {l.swatch ? <i style={{ background: l.swatch }} aria-hidden="true" /> : null}
                <button type="button" className="linklike" onClick={() => setSelected(l.index)}>
                  {l.text}
                </button>
                <button type="button" className="btn small ghost" aria-label={`Remove: ${l.text}`} onClick={() => edit((s) => removeChange(s, info, l.id))}>
                  Remove
                </button>
              </li>
            ))}
            {words ? (
              <li>
                <span>Your description</span>
                <button type="button" className="btn small ghost" aria-label="Remove: your description" onClick={() => setDescription("")}>
                  Remove
                </button>
              </li>
            ) : null}
          </ul>
        ) : (
          <p className="muted small">None yet</p>
        )}
      </section>

      <section>
        <button type="button" className="btn primary large edit-save" disabled={busy || (!lines.length && !words)} onClick={() => void save()}>
          {busy ? "Starting…" : "Save to game"}
        </button>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
        <p className="muted small">{CHANGE_NOTE}</p>
        <details>
          <summary>What saving does</summary>
          <SaveSteps state={null} source={asset.exportSource} />
        </details>
      </section>
    </aside>
  );
}

// ---------- the controls for one part ----------

interface ControlProps {
  info: ModelInfo;
  part: PartInfo;
  state: EditState;
  edit: (next: (s: EditState) => EditState, gesture?: string) => void;
  end: () => void;
}

export const ROOT_REASON = "The export doesn't say where the whole model stands or how big it is, so it can't be moved or resized here. Pick the parts inside it, or describe it under Bigger changes.";
export const TILTED_NOTE = "This part is in a group that's turned, so height, across and along follow that group.";

/** A round step near `n`: 0.01, 0.02, 0.05… */
export function roundStep(n: number): number {
  const p = 10 ** Math.floor(Math.log10(n));
  return tidy((n / p >= 5 ? 5 : n / p >= 2 ? 2 : 1) * p, 8);
}

function PartControls({ info, part, state, edit, end }: ControlProps): ReactElement {
  const e = state.parts[part.index];
  const step = roundStep(part.reach / 100);
  const reach = Math.ceil(part.reach / step) * step;

  const axis = (a: Axis, label: string, hint: string): ReactElement => {
    const base = axisOf(part, a);
    const turn = a.startsWith("r");
    const set = (v: number | undefined, gesture?: string): void => edit((s) => editPart(s, part, { [a]: v === undefined ? undefined : tidy(base + v) }), gesture);
    return (
      <Row
        label={label}
        name={`${label} (${hint})`}
        value={tidy((e?.[a] ?? base) - base)}
        rest={0}
        min={turn ? -180 : -reach}
        max={turn ? 180 : reach}
        step={turn ? 1 : step}
        limit={turn ? [-360, 360] : [-MODEL_EDIT_LIMITS.position / 2, MODEL_EDIT_LIMITS.position / 2]}
        unit={turn ? "°" : "m"}
        onChange={(v, g) => set(v, g ? `${part.index}|${a}` : undefined)}
        onEnd={end}
        onReset={() => set(undefined)}
      />
    );
  };

  return (
    <>
      <Surface info={info} part={part} state={state} edit={edit} end={end} />
      <section>
        <h3>Size and place</h3>
        {part.index === "" ? (
          <p className="muted small">{ROOT_REASON}</p>
        ) : (
          <>
            <Row
              label="Size"
              name="Size"
              value={tidy(sizeOf(part, e) * 100, 2)}
              rest={100}
              min={10}
              max={300}
              step={1}
              limit={[1, 10_000]}
              unit="%"
              onChange={(v, g) => edit((s) => editPart(s, part, { scale: scaledBy(part, v / 100) }), g ? `${part.index}|scale` : undefined)}
              onEnd={end}
              onReset={() => edit((s) => editPart(s, part, { scale: undefined }))}
            />
            {axis("y", "Height", "up and down, Y")}
            {axis("ry", "Turn", "around Y")}
            <details>
              <summary>More</summary>
              {axis("x", "Across", "left and right, X")}
              {axis("z", "Along", "forward and back, Z")}
              {axis("rx", "Tilt", "around X")}
              {axis("rz", "Roll", "around Z")}
            </details>
            <p className="muted small">Moves are from where the part is now, in Unity units (metres).{part.tilted ? ` ${TILTED_NOTE}` : ""}</p>
          </>
        )}
      </section>
    </>
  );
}

function Surface({ info, part, state, edit, end }: ControlProps): ReactElement {
  const id = useId();
  const used = useMemo(() => materialsIn(info, part.index), [info, part.index]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [wish, setWish] = useState<"part" | "model" | null>(null);
  const colourRef = useRef<HTMLInputElement>(null);
  // React's onChange is the "input" event: the picker's own "change" says the choice is final.
  useEffect(() => {
    const el = colourRef.current;
    el?.addEventListener("change", end);
    return () => el?.removeEventListener("change", end);
  });

  const m = used.find((x) => x.id === chosen) ?? used[0];
  if (!m) {
    return (
      <section>
        <h3>Colour</h3>
        <p className="muted small">This part has no material, so there's no colour or shine to change.</p>
      </section>
    );
  }
  const slots = slotsUsing(info, m.id, part.index);
  const others = new Set(slotsUsing(info, m.id, null).filter((s) => !isWithin(s.part.index, part.index)).map((s) => s.part.index)).size;
  const everywhere = others === 0 || (wish ?? (!surfaceEdit(state, m.id, part.index) && surfaceEdit(state, m.id, null) ? "model" : "part")) === "model";
  const scope = everywhere ? null : part.index;
  const now = { colour: winner(state, slots[0], "colour")?.colour ?? m.colour, smoothness: winner(state, slots[0], "smoothness")?.smoothness ?? m.smoothness };
  const mine = surfaceEdit(state, m.id, scope);
  const blocked = colourBlocked(info, m.id, scope);
  const hex = hexOf(now.colour);
  const key = `${m.id}|${scope ?? "*"}`;
  const setColour = (c: UnityRgb | undefined, gesture?: string): void => edit((s) => editSurface(s, info, m.id, scope, { colour: c }), gesture);
  const setShine = (v: number | undefined, gesture?: string): void => edit((s) => editSurface(s, info, m.id, scope, { smoothness: v }), gesture);
  const setWhere = (to: "part" | "model"): void => {
    setWish(to);
    edit((s) => moveSurface(s, info, m.id, to === "part" ? null : part.index, to === "part" ? part.index : null));
  };
  const file = m.file?.split("/").pop();
  const sameName = (x: { name: string }): boolean => used.filter((y) => y.name === x.name).length > 1;

  return (
    <section aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>Colour</h3>
      {used.length > 1 ? (
        <label className="edit-material">
          Material
          <select value={m.id} onChange={(e) => (setChosen(Number(e.target.value)), setWish(null))}>
            {used.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
                {sameName(x) ? ` (${hexOf(x.colour)})` : ""}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {blocked ? (
        <p className="muted small" data-testid="no-colour">
          {blocked}
        </p>
      ) : (
        <div className="edit-swatches" role="group" aria-label="Colour">
          {SWATCHES.map(([name, c]) => (
            <button key={c} type="button" style={{ background: c }} aria-label={name} title={name} aria-pressed={hex === c} onClick={() => setColour(rgbOf(c))} />
          ))}
          <input ref={colourRef} type="color" aria-label="Any colour" title="Any colour" value={hex} onChange={(e) => setColour(rgbOf(e.target.value), `${key}|colour`)} onBlur={end} />
          <span className="mono">{hex}</span>
          {mine?.colour ? (
            <button type="button" className="btn small ghost" aria-label="Reset colour" onClick={() => setColour(undefined)}>
              Reset
            </button>
          ) : null}
        </div>
      )}
      <Row
        label="Shine"
        name="Shine"
        value={tidy(now.smoothness * 100, 2)}
        rest={mine?.smoothness === undefined ? tidy(now.smoothness * 100, 2) : NaN}
        min={0}
        max={100}
        step={1}
        limit={[0, 100]}
        unit="%"
        onChange={(v, g) => setShine(tidy(v / 100, 4), g ? `${key}|shine` : undefined)}
        onEnd={end}
        onReset={() => setShine(undefined)}
      />
      {others > 0 ? (
        <fieldset className="edit-where">
          <legend>
            Also used by {others} other {others === 1 ? "part" : "parts"}
          </legend>
          <label>
            <input type="radio" name={`${id}-where`} checked={!everywhere} onChange={() => setWhere("part")} /> Only this part
          </label>
          <label>
            <input type="radio" name={`${id}-where`} checked={everywhere} onChange={() => setWhere("model")} /> Everywhere in this model
          </label>
        </fieldset>
      ) : null}
      {file ? (
        <p className="edit-note warn">
          <span className="mono">{file}</span> is a file in your project, so other models may use it too. Only {partLabel(info.parts[0])} will change.
        </p>
      ) : null}
    </section>
  );
}

interface RowProps {
  label: string;
  /** The accessible name, with the axis. */
  name: string;
  value: number;
  /** The value when nothing is changed. */
  rest: number;
  min: number;
  max: number;
  step: number;
  /** What may be typed, beyond the slider's ends. */
  limit: [number, number];
  unit: ReactNode;
  onChange: (v: number, sliding: boolean) => void;
  onEnd: () => void;
  onReset: () => void;
}

/** A slider with its exact number. Double-clicking the label resets it; so does the button that appears once it's changed. */
function Row({ label, name, value, rest, min, max, step, limit, unit, onChange, onEnd, onReset }: RowProps): ReactElement {
  const id = useId();
  const [typed, setTyped] = useState<string | null>(null);
  const commit = (): void => {
    const n = Number(typed);
    if (typed !== null && typed.trim() && Number.isFinite(n) && n !== value) onChange(Math.min(limit[1], Math.max(limit[0], n)), false);
    setTyped(null);
  };
  return (
    <div className="edit-row">
      <label htmlFor={id} title="Double-click to reset" onDoubleClick={onReset}>
        {label}
      </label>
      <input
        id={id}
        type="range"
        aria-label={name}
        aria-valuetext={`${value}${unit}`}
        min={Math.min(min, value)}
        max={Math.max(max, value)}
        step={step}
        value={value}
        onChange={(e) => onChange(tidy(Number(e.target.value)), true)}
        onPointerUp={onEnd}
        onKeyUp={onEnd}
        onBlur={onEnd}
      />
      <span className="edit-number">
        <input
          type="number"
          aria-label={`${name}, exact`}
          step="any"
          value={typed ?? value}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
        />
        <span aria-hidden="true">{unit}</span>
      </span>
      <button type="button" className="btn small ghost" aria-label={`Reset ${label.toLowerCase()}`} style={{ visibility: value === rest ? "hidden" : "visible" }} onClick={onReset}>
        Reset
      </button>
    </div>
  );
}
