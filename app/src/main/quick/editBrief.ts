// The brief for edits made in the Assets view's model editor: exact Unity values, before and after, for named parts.
// The window's request is checked here first; nothing from it reaches the brief unchecked.
import { PRODUCT_NAME } from "@shared/wave14";
import { MODEL_EDIT_LIMITS, type ModelEdit, type ModelEditRequest, type ModelPartRef, type ModelSlotRef, type UnityRgb, type UnityVec3 } from "@shared/wave17";
import { closingLines, code, quoteExactly, targetLines } from "./brief";
import { EditRefusedError } from "./files";

export type CleanModelEdit = Pick<ModelEditRequest, "target" | "sourceFile" | "edits" | "description" | "exportedAt">;

const BAD = "Those edits couldn't be read, so nothing was started. Close the editor, open it again and check your changes.";
const TOO_MANY = "That's too many edits for one change. Save some of them first.";
const TEXT_MAX = 1000;
/** More parts than this in one edit and the brief gives the rest as a number. */
const MAX_LISTED = 60;

const refuse = (message = BAD): never => {
  throw new EditRefusedError(message);
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : refuse());
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : refuse());

/** One line of plain text: line breaks and control characters become spaces. */
function text(v: unknown, empty = false): string {
  if (typeof v !== "string" || v.length > TEXT_MAX) return refuse();
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  return s || empty ? s : refuse();
}
const optional = (v: unknown): string | undefined => (v === undefined || v === null || v === "" ? undefined : text(v));
function num(v: unknown, min: number, max: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : refuse();
}
const whole = (v: unknown, min: number, max: number): number => (Number.isInteger(v) ? num(v, min, max) : refuse());
function three(v: unknown, min: number, max: number): UnityVec3 {
  const a = list(v);
  return a.length === 3 ? [num(a[0], min, max), num(a[1], min, max), num(a[2], min, max)] : refuse();
}

function part(v: unknown): ModelPartRef {
  const p = obj(v);
  const index = text(p.index, true);
  if (!/^(\d+(\/\d+)*)?$/.test(index)) return refuse();
  const twins = whole(p.twins, 1, 1e6);
  return { path: text(p.path, true), index, name: text(p.name, true), twins, nth: whole(p.nth, 1, twins) };
}
const slot = (v: unknown): ModelSlotRef => ({ part: part(obj(v).part), slot: whole(obj(v).slot, 0, 1000) });

const RANGE = { position: MODEL_EDIT_LIMITS.position, rotation: 360, scale: MODEL_EDIT_LIMITS.scale };

function edit(v: unknown): ModelEdit {
  const e = obj(v);
  if (e.kind === "position" || e.kind === "rotation" || e.kind === "scale") {
    const most = RANGE[e.kind];
    const p = part(e.part);
    if (p.index === "") return refuse(); // the export doesn't hold the root's own place
    return { kind: e.kind, part: p, before: three(e.before, -most, most), after: three(e.after, -most, most) };
  }
  if (e.kind !== "colour" && e.kind !== "smoothness") return refuse();
  if (e.scope !== "part" && e.scope !== "model") return refuse();
  const m = obj(e.material);
  const file = optional(m.file);
  const targets = list(e.targets);
  if (!targets.length) return refuse();
  if (targets.length > MODEL_EDIT_LIMITS.targets) return refuse(TOO_MANY);
  const surface = {
    material: { name: text(m.name, true), ...(file ? { file } : {}) },
    scope: e.scope as "part" | "model",
    ...(e.scope === "part" ? { within: part(e.within) } : {}),
    targets: targets.map(slot),
  };
  return e.kind === "colour"
    ? { kind: "colour", ...surface, before: three(e.before, 0, 1) as UnityRgb, after: three(e.after, 0, 1) as UnityRgb }
    : { kind: "smoothness", ...surface, before: num(e.before, 0, 1), after: num(e.after, 0, 1) };
}

/** The request as the window sent it, checked: finite numbers in range, plain strings, known shapes. Throws in plain words. */
export function cleanModelEdit(raw: unknown): CleanModelEdit {
  const r = obj(raw);
  const t = obj(r.target);
  if (t.kind !== "asset") return refuse();
  const edits = list(r.edits);
  if (edits.length > MODEL_EDIT_LIMITS.edits) return refuse(TOO_MANY);
  const clean = edits.map(edit);
  if (clean.reduce((n, e) => n + ("targets" in e ? e.targets.length : 1), 0) > MODEL_EDIT_LIMITS.targets) return refuse(TOO_MANY);
  if (r.description !== undefined && typeof r.description !== "string") return refuse();
  const description = ((r.description as string | undefined) ?? "").trim();
  if (description.length > MODEL_EDIT_LIMITS.description) return refuse(`That description is too long. Keep it under ${MODEL_EDIT_LIMITS.description} characters.`);
  if (!clean.length && !description) return refuse("Change something first, or describe what you'd like.");
  const source = t.exportSource;
  if (source !== "code" && source !== "prefab" && source !== "scene") return refuse("Only models built in code, prefabs and scenes can be edited this way.");
  const provider = optional(t.provider);
  const providerKey = optional(t.providerKey);
  const sourceFile = optional(r.sourceFile);
  if (sourceFile && !(sourceFile.startsWith("Assets/") && !sourceFile.split("/").includes(".."))) return refuse();
  const exportedAt = optional(r.exportedAt);
  return {
    target: {
      kind: "asset",
      assetPath: text(t.assetPath),
      assetName: text(t.assetName),
      area: text(t.area, true),
      exportSource: source,
      ...(provider ? { provider } : {}),
      ...(providerKey ? { providerKey } : {}),
    },
    edits: clean,
    ...(sourceFile ? { sourceFile } : {}),
    ...(description ? { description } : {}),
    ...(exportedAt && !Number.isNaN(Date.parse(exportedAt)) ? { exportedAt } : {}),
  };
}

// ---------- the brief ----------

const partText = (p: ModelPartRef): string =>
  p.index === "" ? "the model's root object" : `${code(p.path || p.name || "(no name)")} (index ${code(p.index)}${p.twins > 1 ? `, number ${p.nth} of ${p.twins} parts with this path` : ""})`;

const n = (v: number): string => String(Number(v.toFixed(5)) + 0);
const vector = (v: readonly number[]): string => code(`(${v.map(n).join(", ")})`);
const hex = (c: UnityRgb): string => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
const colour = (c: UnityRgb): string => `${code(`new Color(${c.map((v) => `${n(v)}f`).join(", ")})`)} (${hex(c)})`;

const FIELD = { position: "localPosition", rotation: "localEulerAngles", scale: "localScale" };

function slotLines(targets: readonly ModelSlotRef[]): string[] {
  const byPart = new Map<string, { part: ModelPartRef; slots: number[] }>();
  for (const t of targets) {
    const at = byPart.get(t.part.index) ?? { part: t.part, slots: [] };
    at.slots.push(t.slot);
    byPart.set(t.part.index, at);
  }
  const all = [...byPart.values()];
  const out = all.slice(0, MAX_LISTED).map((x) => `   - ${partText(x.part)}${x.slots.some((s) => s > 0) ? `, exported submesh ${x.slots.join(", ")} (from 0)` : ""}`);
  if (all.length > MAX_LISTED) out.push(`   - …and ${all.length - MAX_LISTED} more parts that use this material`);
  return out;
}

function editLines(e: ModelEdit): string[] {
  if ("part" in e) return [`**${FIELD[e.kind]}** of ${partText(e.part)}`, `   - before: ${vector(e.before)}`, `   - after: ${vector(e.after)}`];
  const m = `material ${code(e.material.name || "(no name)")}${e.material.file ? ` (${code(e.material.file)})` : " (no file: made in code, or built in)"}`;
  const where =
    e.scope === "part" && e.within
      ? `Only on ${partText(e.within)}${e.within.index === "" ? "" : " and what's inside it"}. Other parts that use this material keep their look, so these need a material of their own:`
      : "Everywhere this model uses the material:";
  return [
    e.kind === "colour" ? `**Base colour** of ${m}` : `**Smoothness** of ${m}`,
    `   - before: ${e.kind === "colour" ? colour(e.before) : code(n(e.before))}`,
    `   - after: ${e.kind === "colour" ? colour(e.after) : code(n(e.after))}`,
    `   - ${where}`,
    ...slotLines(e.targets).map((l) => `  ${l}`),
  ];
}

const HOW: Record<NonNullable<CleanModelEdit["target"]["exportSource"]>, string> = {
  code: "Find the C# that builds this model, starting from the provider, and change the numbers and colours where they are written: the constant, the table row, the argument or the builder call.",
  prefab: "Edit the prefab itself (and its materials). If the part comes from a nested prefab or a variant's base, change only this prefab, with an override.",
  scene: "Edit the object in the scene itself (and its materials). If it's an instance of a prefab, change only this instance, with an override.",
};

export function modelEditBrief(title: string, r: CleanModelEdit): string {
  const t = r.target;
  const source = t.exportSource ?? "code";
  const surfaces = r.edits.some((e) => "targets" in e);
  return [
    `# Quick change: ${title}`,
    "",
    "A small change the user made by hand in the model editor, outside any wave. It merges through the usual integration test-merge.",
    "",
    "## Goal",
    "",
    r.edits.length
      ? `The user picked parts of the model **${t.assetName}** and set the exact values below while looking at them. Make the game build the model with exactly these values.`
      : `The user described a change to the model **${t.assetName}**.`,
    ...(r.description ? ["", r.edits.length ? "They also asked, in their own words:" : "They asked, in their own words:", "", quoteExactly(r.description)] : []),
    "",
    "## Target",
    "",
    ...targetLines(t),
    ...(r.sourceFile ? [`- Its file: ${code(r.sourceFile)}`] : source === "code" ? [] : [`- Find its ${source} by the name ${code(source === "scene" ? t.area : t.assetName)}: the export doesn't say which file it is.`]),
    ...(source === "scene" ? [`- In that scene it's the root object ${code(t.assetName)}.`] : []),
    "",
    ...(r.edits.length
      ? [
          "## The edits",
          "",
          ...r.edits.flatMap((e, i) => editLines(e).map((l, k) => (k === 0 ? `${i + 1}. ${l}` : l))),
          "",
          "### Reading the values",
          "",
          `- **They are Unity's own numbers, already converted. Don't negate, swap or convert anything.** Unity is left-handed: x is right, y is up, z is forward.`,
          "- `localPosition`, `localEulerAngles` (degrees, as in `Quaternion.Euler(x, y, z)`) and `localScale` are relative to the part's **parent**, as in the Inspector. The same rotation can be written with other angles, so compare rotations with `Quaternion.Angle`, not number by number.",
          `- The exported GLB file is right-handed, so in it x positions and the y and z of rotations have the opposite sign. That's only true inside the file: never copy numbers from a GLB.`,
          "- A **path** is the names below the model's root object. An **index** is the sibling numbers from the root down: `0/3` is `root.GetChild(0).GetChild(3)`. Use the index when parts share a name.",
          ...(surfaces ? ["- Colours are sRGB, the numbers `new Color(r, g, b)` takes and the Inspector shows (`_BaseColor`, or `_Color`). Don't use `.linear` or `.gamma` on them, and keep the alpha as it is. Smoothness is `_Smoothness` (or `_Glossiness`), 0 to 1."] : []),
          `- "Before" is what the last export had${r.exportedAt ? ` (${r.exportedAt})` : ""}. If the source has another value now, still aim for "after", and say so in the report. If a part can't be found or could be more than one object, ask under **Blocked**: never guess.`,
          "",
        ]
      : []),
    "## How to change it",
    "",
    `- ${HOW[source]}`,
    "- **Change the values where the source defines them.** Don't add code that patches the finished model afterwards (finding a child by name and overriding it, an extra component, a step in the provider).",
    "- The game itself must show the change, not only the Assets view.",
    "- If the game animates a part (a bob, a spin, a pulse), change the rest value the animation starts from, so it isn't overwritten. If a part's mesh is skinned, its own transform does nothing: change the bone or the mesh, and say so.",
    "- **Keep gameplay as it is:** colliders, hit boxes, speeds, spawn and attach points keep their values, unless they follow from the change by themselves (a collider on a part that was resized). List every one that does in the report.",
    `- **Only this model changes.** When a value, a mesh, a method or a material is shared with other models, don't change it for them: give this model its own (a parameter, a variant, a copy of the material) and say in the report how you did it. That goes for material files too, since other models may use them.`,
    "- Don't change anything the edits don't mention. Keep the names and the order of the model's parts, so the user's edits can be checked against the new version. Add new parts after the existing ones.",
    "",
    "## Owns",
    "",
    `- ${source === "code" ? "The code that builds this model" : `The ${source} above`}, its materials, and the test.`,
    "- Change only what's needed for this request.",
    ...(source === "code" ? ["- Never edit scenes, prefabs or ProjectSettings unless the request clearly needs it. If it does, say so in the report."] : [`- Don't edit other scenes or prefabs, or ProjectSettings.`]),
    "",
    "## Interfaces",
    "",
    "- Keep every public type, method and asset name other code uses working, and the model's provider key as it is.",
    "",
    "## Acceptance",
    "",
    ...(r.edits.length
      ? [
          `- An EditMode test ${source === "code" ? "builds the model the way the game does" : `loads the ${source}`}, finds the edited parts, and checks each "after" value: positions, scales and smoothness within 0.001 (or 0.1%), rotations within 0.1° by \`Quaternion.Angle\`, colours within 1/255. It destroys what it builds. If the project has a better place for such a check, use that and say where.`,
          "- The report lists every edit by its number with the file and line that now sets it, or why it couldn't be done.",
        ]
      : []),
    "- The compile check passes (the worker contract's check script prints its OK line), and existing tests still pass.",
    `- ${PRODUCT_NAME} exports the model again and compares it with these values, so the numbers must be exact.`,
    "",
    ...closingLines(),
  ].join("\n");
}
