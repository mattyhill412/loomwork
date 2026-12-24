// The model editor's data: what a model is made of, the edits made to it, and what they mean. All values are Unity's
// (see unitySpace.ts). Pure: no three.js and no DOM, so the Assets view can import the types and tests can run it.
import type { ModelEdit, ModelPartRef, ModelSlotRef, UnityRgb, UnityVec3 } from "@shared/wave17";
import { degreesBetween, hexOf, tidy, wrapDegrees } from "./unitySpace";

// ---------- what a model is made of ----------

export interface SlotInfo {
  slot: number;
  /** MaterialInfo.id, or null when the mesh has no material in Unity. */
  material: number | null;
  /** Colours are painted onto the mesh itself. */
  painted: boolean;
}

export interface PartInfo extends ModelPartRef {
  /** Index of the part it's in; null for the root. */
  parent: string | null;
  depth: number;
  position: UnityVec3;
  /** Degrees. */
  rotation: UnityVec3;
  scale: UnityVec3;
  slots: SlotInfo[];
  /** Something inside it (or itself) can be seen. */
  visible: boolean;
  /** The group it's in is turned, so its own "up" isn't the model's. */
  tilted: boolean;
  /** How far the move sliders go either way, in its own units. */
  reach: number;
}

export interface MaterialInfo {
  id: number;
  name: string;
  file?: string;
  colour: UnityRgb;
  smoothness: number;
  textured: boolean;
}

export interface ModelInfo {
  /** Parents before children. Empty for models exported before parts were kept. */
  parts: PartInfo[];
  materials: MaterialInfo[];
}

export const partAt = (info: ModelInfo, index: string): PartInfo | undefined => info.parts.find((p) => p.index === index);
export const refOf = (p: ModelPartRef): ModelPartRef => ({ path: p.path, index: p.index, name: p.name, twins: p.twins, nth: p.nth });
/** "Leg", or "Leg (2 of 4)" when several parts have the same path. */
export const partLabel = (p: ModelPartRef): string => (p.twins > 1 ? `${p.name || "Unnamed"} (${p.nth} of ${p.twins})` : p.name || "Unnamed");

/** True for the part itself and everything inside it. */
export const isWithin = (index: string, scope: string): boolean => scope === "" || index === scope || index.startsWith(`${scope}/`);

/**
 * The same part in another export. A path only one part had is enough, even if it moved among its siblings. Parts that
 * share a path are told apart by index, and only while there are as many of them: otherwise it could be the wrong one.
 */
export function findPart(info: ModelInfo, ref: ModelPartRef): PartInfo | null {
  const same = info.parts.filter((p) => p.path === ref.path);
  if (same.length !== ref.twins) return null;
  return same.length === 1 ? same[0] : (same.find((p) => p.index === ref.index) ?? null);
}

// ---------- the edits ----------

export type Axis = "x" | "y" | "z" | "rx" | "ry" | "rz";
const MOVE: Axis[] = ["x", "y", "z"];
const TURN: Axis[] = ["rx", "ry", "rz"];

/** New values for a part: only the axes that were changed. */
export type PartEdit = Partial<Record<Axis, number>> & { scale?: UnityVec3 };

export interface SurfaceEdit {
  material: number;
  /** The part it's limited to (with everything inside it), or null for the whole model. */
  scope: string | null;
  colour?: UnityRgb;
  smoothness?: number;
}

export interface EditState {
  parts: Record<string, PartEdit>;
  surfaces: SurfaceEdit[];
}

export const NO_EDITS: EditState = { parts: {}, surfaces: [] };

/** What the 3D view shows. */
export interface EditView {
  state: EditState;
  selected: string | null;
  /** "Show original". */
  original: boolean;
}

export const axisOf = (p: PartInfo, a: Axis): number => (MOVE.includes(a) ? p.position[MOVE.indexOf(a)] : p.rotation[TURN.indexOf(a)]);

const same = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;
const same3 = (a: readonly number[], b: readonly number[]): boolean => a.every((v, i) => same(v, b[i]));

/** Changes one part. Values equal to the original's stop being edits. */
export function editPart(state: EditState, part: PartInfo, patch: PartEdit): EditState {
  const next: PartEdit = { ...state.parts[part.index], ...patch };
  for (const a of [...MOVE, ...TURN]) if (next[a] === undefined || same(next[a], axisOf(part, a))) delete next[a];
  if (!next.scale || same3(next.scale, part.scale)) delete next.scale;
  const parts = { ...state.parts };
  if (Object.keys(next).length) parts[part.index] = next;
  else delete parts[part.index];
  return { ...state, parts };
}

export const positionOf = (p: PartInfo, e?: PartEdit): UnityVec3 => MOVE.map((a) => e?.[a] ?? axisOf(p, a)) as UnityVec3;
export const rotationOf = (p: PartInfo, e?: PartEdit): UnityVec3 => TURN.map((a) => e?.[a] ?? axisOf(p, a)) as UnityVec3;

/** Size as a share of the original: 1.3 is 130%. */
export function sizeOf(p: PartInfo, e?: PartEdit): number {
  if (!e?.scale) return 1;
  const i = p.scale.reduce((best, v, k) => (Math.abs(v) > Math.abs(p.scale[best]) ? k : best), 0);
  return p.scale[i] ? tidy(e.scale[i] / p.scale[i], 4) : 1;
}
export const scaledBy = (p: PartInfo, factor: number): UnityVec3 => p.scale.map((v) => tidy(v * factor)) as UnityVec3;

export interface Slot extends SlotInfo {
  part: PartInfo;
}
/** Every slot that uses a material, inside a part or in the whole model. */
export const slotsUsing = (info: ModelInfo, material: number, scope: string | null): Slot[] =>
  info.parts.flatMap((part) => (scope === null || isWithin(part.index, scope) ? part.slots.filter((s) => s.material === material).map((s) => ({ ...s, part })) : []));

/** The materials used by a part and everything inside it: its own first, then the most used. */
export function materialsIn(info: ModelInfo, index: string): MaterialInfo[] {
  const uses = new Map<number, number>();
  for (const p of info.parts) {
    if (!isWithin(p.index, index)) continue;
    for (const s of p.slots) if (s.material !== null) uses.set(s.material, (uses.get(s.material) ?? 0) + 1 + (p.index === index ? 1e6 : 0));
  }
  return [...uses].sort((a, b) => b[1] - a[1]).flatMap(([id]) => info.materials.find((m) => m.id === id) ?? []);
}

type SurfaceProp = "colour" | "smoothness";
const depthOf = (scope: string | null): number => (scope === null ? -1 : scope === "" ? 0 : scope.split("/").length);

/** The edit that decides a slot's colour or smoothness: the one limited to the smallest part around it. */
export function winner(state: EditState, slot: { part: { index: string }; material: number | null }, prop: SurfaceProp): SurfaceEdit | null {
  let best: SurfaceEdit | null = null;
  for (const s of state.surfaces) {
    if (s.material !== slot.material || s[prop] === undefined) continue;
    if (s.scope !== null && !isWithin(slot.part.index, s.scope)) continue;
    if (!best || depthOf(s.scope) > depthOf(best.scope)) best = s;
  }
  return best;
}

export const surfaceEdit = (state: EditState, material: number, scope: string | null): SurfaceEdit | undefined =>
  state.surfaces.find((s) => s.material === material && s.scope === scope);

/** Sets a colour or smoothness, or takes it back (undefined). A value that changes nothing isn't kept. */
export function editSurface(state: EditState, info: ModelInfo, material: number, scope: string | null, patch: { colour?: UnityRgb; smoothness?: number }): EditState {
  const next: SurfaceEdit = { ...(surfaceEdit(state, material, scope) ?? { material, scope }), ...patch };
  const others: EditState = { ...state, surfaces: state.surfaces.filter((s) => !(s.material === material && s.scope === scope)) };
  const base = info.materials.find((m) => m.id === material);
  const slot = slotsUsing(info, material, scope)[0];
  if (!base || !slot) return others;
  // What shows without this edit: only edits to bigger parts (or the whole model) count, not ones further inside.
  const outer: EditState = { ...others, surfaces: others.surfaces.filter((s) => depthOf(s.scope) < depthOf(scope)) };
  const under = <P extends SurfaceProp>(p: P): MaterialInfo[P] => (winner(outer, slot, p)?.[p] as MaterialInfo[P] | undefined) ?? base[p];
  if (!next.colour || hexOf(next.colour) === hexOf(under("colour"))) delete next.colour;
  if (next.smoothness === undefined || same(next.smoothness, under("smoothness"))) delete next.smoothness;
  return next.colour || next.smoothness !== undefined ? { ...others, surfaces: [...others.surfaces, next] } : others;
}

/** "Only this part" / "Everywhere in this model" for an edit already made: it moves with its values. */
export function moveSurface(state: EditState, info: ModelInfo, material: number, from: string | null, to: string | null): EditState {
  const e = surfaceEdit(state, material, from);
  if (!e || from === to) return state;
  const without = { ...state, surfaces: state.surfaces.filter((s) => s !== e) };
  return editSurface(without, info, material, to, { ...(e.colour ? { colour: e.colour } : {}), ...(e.smoothness !== undefined ? { smoothness: e.smoothness } : {}) });
}

// ---------- "Your changes" ----------

export interface ChangeLine {
  id: string;
  text: string;
  swatch?: string;
  /** The part to select when the line is clicked. */
  index: string;
}

const signed = (n: number, digits = 3): string => `${n > 0 ? "+" : n < 0 ? "-" : ""}${Math.abs(tidy(n, digits))}`;
export const AXIS_NAME: Record<Axis, string> = { x: "across", y: "height", z: "along", rx: "tilt", ry: "turn", rz: "roll" };
const percent = (n: number): string => `${tidy(n * 100, 1)}%`;

/** Each change in plain words, in the model's order. */
export function changeLines(info: ModelInfo, state: EditState): ChangeLine[] {
  const out: ChangeLine[] = [];
  for (const p of info.parts) {
    const e = state.parts[p.index];
    if (!e) continue;
    const add = (key: string, text: string): void => void out.push({ id: `${p.index}|${key}`, text: `${partLabel(p)} ${text}`, index: p.index });
    if (e.scale) add("scale", `size ${percent(sizeOf(p, e))}`);
    for (const a of MOVE) if (e[a] !== undefined) add(a, `${AXIS_NAME[a]} ${signed(e[a] - axisOf(p, a))} m`);
    for (const a of TURN) if (e[a] !== undefined) add(a, `${AXIS_NAME[a]} ${signed(e[a] - axisOf(p, a), 1)}°`);
  }
  for (const s of state.surfaces) {
    const m = info.materials.find((x) => x.id === s.material);
    const first = slotsUsing(info, s.material, s.scope)[0];
    if (!m || !first) continue;
    const scope = s.scope === null ? null : partAt(info, s.scope);
    const everywhere = new Set(slotsUsing(info, s.material, null).map((x) => x.part.index)).size;
    const who = scope ? partLabel(scope) : everywhere === 1 ? partLabel(first.part) : `All ${everywhere} parts using ${m.name}:`;
    const index = scope?.index ?? first.part.index;
    const id = (prop: string): string => `surface|${s.material}|${s.scope ?? "*"}|${prop}`;
    if (s.colour) out.push({ id: id("colour"), text: `${who} colour ${hexOf(s.colour)}`, swatch: hexOf(s.colour), index });
    if (s.smoothness !== undefined) out.push({ id: id("smoothness"), text: `${who} shine ${percent(s.smoothness)}`, index });
  }
  return out;
}

export function removeChange(state: EditState, info: ModelInfo, id: string): EditState {
  if (id.startsWith("surface|")) {
    const [, material, scope, prop] = id.split("|");
    return editSurface(state, info, Number(material), scope === "*" ? null : scope, { [prop]: undefined });
  }
  const [index, key] = id.split("|");
  const part = partAt(info, index);
  return part ? editPart(state, part, { [key]: undefined }) : state;
}

// ---------- what goes to the worker ----------

/** The edits as exact Unity values, before and after. */
export function toEdits(info: ModelInfo, state: EditState): ModelEdit[] {
  const out: ModelEdit[] = [];
  for (const p of info.parts) {
    const e = state.parts[p.index];
    if (!e) continue;
    const part = refOf(p);
    if (MOVE.some((a) => e[a] !== undefined)) out.push({ kind: "position", part, before: p.position, after: positionOf(p, e).map((v) => tidy(v)) as UnityVec3 });
    if (TURN.some((a) => e[a] !== undefined)) out.push({ kind: "rotation", part, before: p.rotation, after: rotationOf(p, e).map(wrapDegrees) as UnityVec3 });
    if (e.scale) out.push({ kind: "scale", part, before: p.scale, after: e.scale });
  }
  for (const s of state.surfaces) {
    const m = info.materials.find((x) => x.id === s.material);
    if (!m) continue;
    const within = s.scope === null ? undefined : partAt(info, s.scope);
    const surface = (prop: SurfaceProp) => ({
      material: { name: m.name, ...(m.file ? { file: m.file } : {}) },
      scope: within ? ("part" as const) : ("model" as const),
      ...(within ? { within: refOf(within) } : {}),
      targets: slotsUsing(info, s.material, s.scope)
        .filter((x) => winner(state, x, prop) === s) // a smaller part's own edit goes first
        .map((x): ModelSlotRef => ({ part: refOf(x.part), slot: x.slot })),
    });
    if (s.colour) out.push({ kind: "colour", ...surface("colour"), before: m.colour, after: s.colour });
    if (s.smoothness !== undefined) out.push({ kind: "smoothness", ...surface("smoothness"), before: m.smoothness, after: s.smoothness });
  }
  return out.filter((e) => !("targets" in e) || e.targets.length > 0);
}

// ---------- drafts ----------

export interface SavedPart {
  part: ModelPartRef;
  edit: PartEdit;
}
export interface SavedSurface {
  /** A slot that used the material: how it's found again. */
  at: ModelSlotRef;
  material: { name: string; file?: string };
  scope: ModelPartRef | null;
  colour?: UnityRgb;
  smoothness?: number;
}
export interface Draft {
  v: 1;
  parts: SavedPart[];
  surfaces: SavedSurface[];
  description: string;
  /** The quick change these edits were last saved as. */
  savedAs?: number;
}

export function toDraft(info: ModelInfo, state: EditState): Pick<Draft, "parts" | "surfaces"> {
  return {
    parts: info.parts.flatMap((p) => (state.parts[p.index] ? [{ part: refOf(p), edit: state.parts[p.index] }] : [])),
    surfaces: state.surfaces.flatMap((s): SavedSurface[] => {
      const slot = slotsUsing(info, s.material, s.scope)[0];
      const m = info.materials.find((x) => x.id === s.material);
      const scope = s.scope === null ? null : partAt(info, s.scope);
      if (!slot || !m || scope === undefined) return [];
      return [
        {
          at: { part: refOf(slot.part), slot: slot.slot },
          material: { name: m.name, ...(m.file ? { file: m.file } : {}) },
          scope: scope && refOf(scope),
          ...(s.colour ? { colour: s.colour } : {}),
          ...(s.smoothness !== undefined ? { smoothness: s.smoothness } : {}),
        },
      ];
    }),
  };
}

export interface Unfit {
  parts: SavedPart[];
  surfaces: SavedSurface[];
}

/** Puts a draft onto the model as it is now. What no longer fits comes back separately, never on another part. */
export function fromDraft(info: ModelInfo, draft: Pick<Draft, "parts" | "surfaces">): { state: EditState; unfit: Unfit } {
  let state = NO_EDITS;
  const unfit: Unfit = { parts: [], surfaces: [] };
  for (const s of draft.parts) {
    const p = findPart(info, s.part);
    if (p && p.index !== "" && p.visible) state = editPart(state, p, s.edit);
    else unfit.parts.push(s);
  }
  // Whole-model edits first, so a part's own edit is compared with what's under it.
  for (const s of [...draft.surfaces].sort((a, b) => Number(a.scope !== null) - Number(b.scope !== null))) {
    const p = findPart(info, s.at.part);
    const scope = s.scope && findPart(info, s.scope);
    const id = p?.slots.find((x) => x.slot === s.at.slot)?.material ?? null;
    const m = info.materials.find((x) => x.id === id);
    if (!p || !m || (s.scope && !scope) || m.name !== s.material.name || (m.file ?? "") !== (s.material.file ?? "") || (s.colour && colourBlocked(info, m.id, scope?.index ?? null))) {
      unfit.surfaces.push(s);
      continue;
    }
    state = editSurface(state, info, m.id, scope?.index ?? null, { ...(s.colour ? { colour: s.colour } : {}), ...(s.smoothness !== undefined ? { smoothness: s.smoothness } : {}) });
  }
  return { state, unfit };
}

/** Plain words for edits that no longer fit. */
export function unfitLines(u: Unfit): string[] {
  const what = (e: PartEdit): string =>
    [...(e.scale ? ["size"] : []), ...[...MOVE, ...TURN].filter((a) => e[a] !== undefined).map((a) => AXIS_NAME[a])].join(", ");
  return [
    ...u.parts.map((s) => `${partLabel(s.part)} ${what(s.edit)}`),
    ...u.surfaces.map((s) => `${partLabel(s.scope ?? s.at.part)} ${[...(s.colour ? ["colour"] : []), ...(s.smoothness !== undefined ? ["shine"] : [])].join(", ")}`),
  ];
}

export const draftSize = (d: Pick<Draft, "parts" | "surfaces" | "description"> | null): number =>
  d
    ? d.parts.reduce((n, p) => n + Object.keys(p.edit).length, 0) +
      d.surfaces.reduce((n, s) => n + (s.colour ? 1 : 0) + (s.smoothness !== undefined ? 1 : 0), 0) +
      (d.description.trim() ? 1 : 0)
    : 0;

// ---------- where colour can't work ----------

export const TEXTURED_REASON = "Its colour comes from a picture (a texture), so a single colour can't replace it. Describe the change under Bigger changes instead.";
export const PAINTED_REASON = "Its colours are painted onto the shape itself (vertex colours), so a single colour can't replace them. Describe the change under Bigger changes instead.";

/** Why a material's colour can't be changed here, or null when it can. */
export function colourBlocked(info: ModelInfo, material: number, scope: string | null): string | null {
  if (info.materials.find((m) => m.id === material)?.textured) return TEXTURED_REASON;
  return slotsUsing(info, material, scope).some((s) => s.painted) ? PAINTED_REASON : null;
}

// ---------- did it land? ----------

export interface Landed {
  text: string;
  /** "gone": the part can't be found in the new version, so there's nothing to compare. */
  result: "yes" | "no" | "gone";
  wanted: string;
  got?: string;
}

const vec = (v: readonly number[]): string => `(${v.map((n) => tidy(n, 3)).join(", ")})`;
/** Close enough: rounding in the export and in the code that sets the value. */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(0.001, Math.abs(b) * 0.002);
const EDIT_NAME: Record<ModelEdit["kind"], string> = { position: "position", rotation: "rotation", scale: "size", colour: "colour", smoothness: "shine" };

/** Compares the worker's version of the model with what was asked for, edit by edit. */
export function landed(edits: readonly ModelEdit[], after: ModelInfo): Landed[] {
  return edits.map((e): Landed => {
    if ("part" in e) {
      const text = `${partLabel(e.part)} ${EDIT_NAME[e.kind]}`;
      const p = findPart(after, e.part);
      const wanted = vec(e.after);
      if (!p) return { text, result: "gone", wanted };
      const got = p[e.kind];
      const ok = e.kind === "rotation" ? degreesBetween(got, e.after) <= 0.5 : got.every((v, i) => near(v, e.after[i]));
      return { text, result: ok ? "yes" : "no", wanted, got: vec(got) };
    }
    const text = `${e.within ? partLabel(e.within) : e.targets.length === 1 ? partLabel(e.targets[0].part) : e.material.name} ${EDIT_NAME[e.kind]}`;
    const wanted = e.kind === "colour" ? hexOf(e.after) : percent(e.after);
    let missing = false;
    for (const t of e.targets) {
      const id = findPart(after, t.part)?.slots.find((s) => s.slot === t.slot)?.material;
      const m = id === undefined ? undefined : after.materials.find((x) => x.id === id);
      if (!m) {
        missing = true;
        continue;
      }
      // 1.5 steps of 255: a colour typed as a rounded decimal.
      const ok = e.kind === "colour" ? m.colour.every((v, i) => Math.abs(v - e.after[i]) <= 1.5 / 255) : Math.abs(m.smoothness - e.after) <= 0.01;
      if (!ok) return { text, result: "no", wanted, got: e.kind === "colour" ? hexOf(m.colour) : percent(m.smoothness) };
    }
    return { text, result: missing ? "gone" : "yes", wanted };
  });
}
