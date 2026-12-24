import { describe, expect, it } from "vitest";
import type { ModelEdit, ModelEditRequest, ModelPartRef } from "@shared/wave17";
import { cleanModelEdit, modelEditBrief } from "./editBrief";
import { EditRefusedError } from "./files";

const part = (path: string, index: string, twins = 1, nth = 1): ModelPartRef => ({ path, index, name: path.split("/").pop()!, twins, nth });
const crown = part("Head/Crown", "1/0");
const leg = part("Body/Leg", "0/1", 2, 2);
const EDITS: ModelEdit[] = [
  { kind: "position", part: leg, before: [0.5, -0.5, 0.2], after: [0.5, -0.25, 0.2] },
  { kind: "rotation", part: crown, before: [0, 0, 0], after: [0, -35, 0] },
  { kind: "scale", part: crown, before: [0.7, 0.25, 0.7], after: [0.91, 0.325, 0.91] },
  { kind: "colour", material: { name: "Gold", file: "Assets/Art/Gold.mat" }, scope: "part", within: crown, targets: [{ part: crown, slot: 1 }], before: [0.89, 0.64, 0.23], after: [0.1843, 0.498, 0.7216] },
  { kind: "smoothness", material: { name: "Skin" }, scope: "model", targets: [{ part: leg, slot: 0 }], before: 0.15, after: 0.6 },
];
const request = (over: Partial<ModelEditRequest> = {}): ModelEditRequest => ({
  projectId: "p1",
  title: "Frog Boss: Crown size",
  target: { kind: "asset", assetPath: "export/Enemies-Frog Boss.glb", assetName: "Frog Boss", area: "Enemies", exportSource: "code", provider: "Game.EnemyModels.LoomworkAssets", providerKey: "Enemies/Frog Boss" },
  edits: EDITS,
  ...over,
});
const brief = (over: Partial<ModelEditRequest> = {}): string => modelEditBrief("Frog Boss: Crown size", cleanModelEdit(request(over)));

describe("the brief for exact edits", () => {
  it("names the model, its provider and each part, with exact values before and after", () => {
    const b = brief({ exportedAt: "2026-12-20T10:00:00.000Z" });
    expect(b).toContain("`Game.EnemyModels.LoomworkAssets` under key `Enemies/Frog Boss`");
    expect(b).toContain("1. **localPosition** of `Body/Leg` (index `0/1`, number 2 of 2 parts with this path)\n   - before: `(0.5, -0.5, 0.2)`\n   - after: `(0.5, -0.25, 0.2)`");
    expect(b).toContain("2. **localEulerAngles** of `Head/Crown` (index `1/0`)");
    expect(b).toContain("   - after: `(0.91, 0.325, 0.91)`");
    expect(b).toContain("4. **Base colour** of material `Gold` (`Assets/Art/Gold.mat`)");
    expect(b).toContain("after: `new Color(0.1843f, 0.498f, 0.7216f)` (#2f7fb8)");
    expect(b).toContain("Only on `Head/Crown` (index `1/0`) and what's inside it.");
    expect(b).toContain("`Head/Crown` (index `1/0`), exported submesh 1 (from 0)");
    expect(b).toContain("5. **Smoothness** of material `Skin` (no file: made in code, or built in)");
    expect(b).toContain("the last export had (2026-12-20T10:00:00.000Z)");
  });

  it("tells the worker how to change it", () => {
    const b = brief();
    for (const s of [
      "Change the values where the source defines them.", "Don't add code that patches the finished model afterwards", "Don't negate, swap or convert anything",
      "colliders, hit boxes, speeds", "Only this model changes.", "say in the report how you did it", "An EditMode test builds the model", "## Commits", "**Summary**, **Files**",
    ]) expect(b).toContain(s);
  });

  it("quotes the description exactly, with or without edits", () => {
    expect(brief({ description: "give him a cape\n\n# and a `hat`" })).toContain("They also asked, in their own words:\n\n> give him a cape\n>\n> # and a `hat`\n");
    const only = brief({ edits: [], description: "give him a cape" });
    expect(only).toContain("> give him a cape");
    expect(only).not.toContain("## The edits");
  });

  it("points at the prefab or scene", () => {
    const target = { ...request().target, exportSource: "prefab" as const, provider: undefined, providerKey: undefined };
    const b = brief({ target, sourceFile: "Assets/Art/Frog Boss.prefab" });
    expect(b).toContain("- Its file: `Assets/Art/Frog Boss.prefab`");
    expect(b).toContain("Edit the prefab itself");
    const scene = brief({ target: { ...target, exportSource: "scene", area: "Pond" } });
    expect(scene).toContain("Find its scene by the name `Pond`");
    expect(scene).toContain("the root object `Frog Boss`");
  });
});

describe("checking what the window sent", () => {
  const bad = (over: object): void => expect(() => cleanModelEdit({ ...request(), ...over })).toThrow(EditRefusedError);
  const move = EDITS[0] as Extract<ModelEdit, { kind: "position" | "rotation" | "scale" }>;
  const paint = EDITS[3] as Extract<ModelEdit, { kind: "colour" }>;

  it("refuses numbers that aren't finite or sane", () => {
    for (const after of [[NaN, 0, 0], [Infinity, 0, 0], [1e9, 0, 0], ["1", 0, 0], [0, 0], null]) bad({ edits: [{ ...move, after }] });
    bad({ edits: [{ ...EDITS[1], after: [0, 4000, 0] }] });
    bad({ edits: [{ ...paint, after: [0, 0, 1.2] }] });
    bad({ edits: [{ ...EDITS[4], after: -0.1 }] });
  });

  it("refuses unknown shapes", () => {
    for (const edits of [null, "x", [null], [{ kind: "delete" }], [{ ...move, part: { ...leg, index: "../1" } }], [{ ...move, part: part("", "") }], [{ ...paint, targets: [] }], [{ ...paint, within: undefined }], [{ ...paint, scope: "world" }]]) bad({ edits });
    bad({ edits: [], description: "  " });
    bad({ description: 5 });
    bad({ target: { ...request().target, exportSource: undefined } });
    for (const sourceFile of ["C:/x.prefab", "Assets/../x.prefab"]) bad({ sourceFile });
    expect(() => cleanModelEdit(null)).toThrow(EditRefusedError);
  });

  it("has size limits", () => {
    bad({ edits: Array.from({ length: 501 }, () => move) });
    bad({ edits: [{ ...paint, targets: Array.from({ length: 5001 }, () => paint.targets[0]) }] });
    bad({ description: "x".repeat(4001) });
    bad({ edits: [{ ...move, part: { ...leg, path: "x".repeat(1001) } }] });
  });

  it("keeps names on one line, so they can't add to the brief", () => {
    const c = cleanModelEdit(request({ edits: [{ ...move, part: { ...leg, path: "Body/Leg\n## Injected" } }] }));
    expect("part" in c.edits[0] && c.edits[0].part.path).toBe("Body/Leg ## Injected");
    expect(modelEditBrief("t", c)).not.toMatch(/^## Injected/m);
  });
});
