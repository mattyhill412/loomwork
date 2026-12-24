import type { Mesh, MeshStandardMaterial, Object3D } from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { describeModel, ownPart } from "./describeModel";
import { change, endGesture, newHistory, redo, undo } from "./editHistory";
import {
  changeLines, colourBlocked, editPart, editSurface, type EditState, findPart, fromDraft, landed, materialsIn, type ModelInfo, moveSurface, NO_EDITS,
  PAINTED_REASON, partAt, partLabel, removeChange, scaledBy, sizeOf, slotsUsing, toDraft, toEdits, unfitLines,
} from "./editModel";
import { FROG, FROG_MATERIALS, modelGlb, type TestNode } from "./editorGlb.testkit";
import { EditStage } from "./editStage";
import { disposeModel, loadModel } from "./loadModel";
import { hexOf, rgbOf } from "./unitySpace";

const read = async (root: TestNode = FROG, materials = FROG_MATERIALS): Promise<ModelInfo> => describeModel(await loadModel(modelGlb(root, materials), "glb"));
const clone = (): TestNode => structuredClone(FROG);
let info: ModelInfo;
beforeAll(async () => {
  info = await read();
});
const part = (index: string) => partAt(info, index)!;
const material = (name: string) => info.materials.find((m) => m.name === name)!;

describe("reading a model", () => {
  it("keeps the hierarchy, tells twins apart and gives Unity's values", () => {
    expect(info.parts.map((p) => [p.index, partLabel(p)])).toEqual([
      ["", "Frog Boss"], ["0", "Body"], ["0/0", "Leg (1 of 2)"], ["0/1", "Leg (2 of 2)"], ["0/2", "Belly"],
      ["1", "Head"], ["1/0", "Crown"], ["1/1", "Eye"], ["2", "Staff"], ["2/0", "Orb"], ["3", "Socket"],
    ]);
    expect(part("0/0")).toMatchObject({ path: "Body/Leg", parent: "0", depth: 2, position: [-0.5, -0.5, 0.2], scale: [0.3, 0.5, 0.3], tilted: false });
    expect(part("2").rotation).toEqual([90, 0, 0]);
    expect(part("2/0").tilted).toBe(true);
    expect([part("1").visible, part("3").visible]).toEqual([true, false]); // a group with parts inside; an empty socket
  });

  it("knows materials by what Unity shares, and which slot uses which", () => {
    expect(material("Gold")).toMatchObject({ file: "Assets/Art/Gold.mat", smoothness: 0.7 });
    expect(hexOf(material("Skin").colour)).toBe(hexOf([0.3, 0.6, 0.29]));
    expect(part("1/0").slots.map((s) => s.material)).toEqual([material("Gold").id, material("Dark").id]);
    expect(slotsUsing(info, material("Skin").id, null).map((s) => s.part.index)).toEqual(["0", "0/0", "0/1"]);
    expect(materialsIn(info, "1").map((m) => m.name)).toEqual(["Dark", "Gold"]);
    expect(colourBlocked(info, material("Paint").id, null)).toBe(PAINTED_REASON);
    expect(colourBlocked(info, material("Skin").id, null)).toBeNull();
  });

  it("has no parts for older exports", async () => {
    expect(describeModel(await loadModel(modelGlb(FROG, FROG_MATERIALS, false), "glb"))).toEqual({ parts: [], materials: [] });
  });
});

describe("edits", () => {
  it("keep only what differs from the original", () => {
    let s = editPart(NO_EDITS, part("0"), { y: 1.25, scale: scaledBy(part("0"), 1.3) });
    expect(sizeOf(part("0"), s.parts["0"])).toBe(1.3);
    expect(changeLines(info, s).map((l) => l.text)).toEqual(["Body size 130%", "Body height +0.25 m"]);
    s = editPart(s, part("0"), { y: 1 });
    s = removeChange(s, info, "0|scale");
    expect(s).toEqual(NO_EDITS);
  });

  it("limit a colour to one part, or use it everywhere", () => {
    const skin = material("Skin").id;
    const blue = rgbOf("#2f7fb8");
    const red = rgbOf("#c8452f");
    let s = editSurface(NO_EDITS, info, skin, null, { colour: blue });
    s = editSurface(s, info, skin, "0/1", { colour: red });
    expect(changeLines(info, s).map((l) => l.text)).toEqual(["All 3 parts using Skin: colour #2f7fb8", "Leg (2 of 2) colour #c8452f"]);
    const [all, one] = toEdits(info, s);
    // The part with its own colour isn't in the other edit's list: no two edits claim a slot.
    expect(all).toMatchObject({ kind: "colour", scope: "model", targets: [{ part: { index: "0" }, slot: 0 }, { part: { index: "0/0" } }] });
    expect("targets" in all && all.targets).toHaveLength(2);
    expect(one).toMatchObject({ kind: "colour", scope: "part", within: { index: "0/1", twins: 2, nth: 2 }, after: red });
    // Back to the material's own colour is a real edit while the whole model is blue.
    expect(editSurface(s, info, skin, "0/1", { colour: material("Skin").colour }).surfaces).toHaveLength(2);
    // A smaller part's edit doesn't hide that the bigger one changes something.
    expect(editSurface(editSurface(NO_EDITS, info, skin, "0", { colour: red }), info, skin, null, { colour: red }).surfaces).toHaveLength(2);
    expect(moveSurface(editSurface(NO_EDITS, info, skin, "0/1", { colour: red }), info, skin, "0/1", null).surfaces).toEqual([{ material: skin, scope: null, colour: red }]);
  });

  it("go to the worker as Unity values, before and after", () => {
    let s = editPart(NO_EDITS, part("0/0"), { x: -0.7 });
    s = editPart(s, part("2"), { ry: 190 });
    s = editSurface(s, info, material("Gold").id, "1/0", { smoothness: 0.95 });
    expect(toEdits(info, s)).toEqual([
      { kind: "position", part: { path: "Body/Leg", index: "0/0", name: "Leg", twins: 2, nth: 1 }, before: [-0.5, -0.5, 0.2], after: [-0.7, -0.5, 0.2] },
      { kind: "rotation", part: expect.objectContaining({ path: "Staff" }), before: [90, 0, 0], after: [90, -170, 0] },
      {
        kind: "smoothness", material: { name: "Gold", file: "Assets/Art/Gold.mat" }, scope: "part", within: expect.objectContaining({ path: "Head/Crown" }),
        targets: [{ part: expect.objectContaining({ index: "1/0" }), slot: 0 }], before: 0.7, after: 0.95,
      },
    ]);
  });
});

describe("undo and redo", () => {
  it("makes one step of a drag", () => {
    let h = newHistory(0);
    for (const v of [1, 2, 3]) h = change(h, v, "size");
    h = endGesture(h);
    h = change(h, 4, "size");
    expect(h.past).toEqual([0, 3]);
    h = undo(h);
    expect(h.now).toBe(3);
    h = undo(h);
    expect([h.now, h.past.length]).toEqual([0, 0]);
    expect(undo(h).now).toBe(0);
    h = redo(redo(redo(h)));
    expect(h.now).toBe(4);
    expect(change(undo(h), 9).future).toEqual([]);
  });

  it("forgets a drag that ended where it began, and a change that isn't one", () => {
    const h = endGesture(change(change(newHistory(5), 6, "g"), 5, "g"));
    expect(h.past).toEqual([]);
    expect(change(h, 5)).toBe(h);
  });
});

describe("drafts", () => {
  const skin = (): number => material("Skin").id;
  const edits = (): EditState => {
    let s = editPart(NO_EDITS, part("0/1"), { y: 0 });
    s = editPart(s, part("1/0"), { scale: scaledBy(part("1/0"), 1.5) });
    s = editSurface(s, info, skin(), "0/1", { colour: rgbOf("#c8452f") });
    return editSurface(s, info, material("Dark").id, null, { smoothness: 0.9 });
  };

  it("come back exactly on the same model, through JSON", () => {
    const draft = JSON.parse(JSON.stringify(toDraft(info, edits())));
    const { state, unfit } = fromDraft(info, draft);
    expect(toEdits(info, state)).toEqual(expect.arrayContaining(toEdits(info, edits())));
    expect(unfit).toEqual({ parts: [], surfaces: [] });
  });

  it("follow a part that moved among its siblings, when its path is its own", async () => {
    const m = clone();
    m.children!.unshift({ name: "Hat", at: [0, 3, 0], mats: [2] });
    const next = await read(m);
    const { state, unfit } = fromDraft(next, toDraft(info, edits()));
    expect(Object.keys(state.parts)).toEqual(["2/0"]); // the crown; the legs' index changed too, and they share a path
    expect(unfitLines(unfit)).toEqual(["Leg (2 of 2) height", "Leg (2 of 2) colour"]);
  });

  it("never land on the wrong twin", async () => {
    const m = clone();
    m.children![0].children!.splice(0, 1); // one leg gone: index 0/1 is the belly now, and the leg left may be either
    const { state, unfit } = fromDraft(await read(m), toDraft(info, edits()));
    expect(Object.keys(state.parts)).toEqual(["1/0"]);
    expect(unfitLines(unfit)).toEqual(["Leg (2 of 2) height", "Leg (2 of 2) colour"]);
    expect(findPart(info, { path: "Body/Leg", index: "0/1", name: "Leg", twins: 2, nth: 2 })?.index).toBe("0/1");
  });

  it("don't fit a part that has another material now", async () => {
    const m = clone();
    m.children![0].children![1].mats = [2];
    const { unfit } = fromDraft(await read(m), toDraft(info, edits()));
    expect(unfitLines(unfit)).toEqual(["Leg (2 of 2) colour"]);
  });

  it("disappear once the change is in the export", async () => {
    const m = clone();
    m.children![1].children![0].size = [1.05, 0.375, 1.05];
    expect(fromDraft(await read(m), toDraft(info, editPart(NO_EDITS, part("1/0"), { scale: scaledBy(part("1/0"), 1.5) }))).state).toEqual(NO_EDITS);
  });
});

describe("did it land", () => {
  it("says which edits are in the new version, and what's there instead", async () => {
    let s = editPart(NO_EDITS, part("1/0"), { scale: [1.05, 0.375, 1.05], y: 0.5 });
    s = editPart(s, part("2"), { ry: 45 });
    s = editPart(s, part("0/0"), { x: -0.7 });
    s = editSurface(s, info, material("Gold").id, "1/0", { colour: rgbOf("#2f7fb8"), smoothness: 0.2 });
    const asked = toEdits(info, s);

    const m = clone();
    const crown = m.children![1].children![0];
    crown.size = [1.05, 0.375, 1.05];
    crown.mats = [4, 2]; // its own copy of the material, under another name
    m.children![0].children!.splice(1, 1); // a leg went missing
    const half = Math.PI / 8;
    const a = Math.SQRT1_2;
    m.children![2].turn = [Math.cos(half) * a, Math.sin(half) * a, -Math.sin(half) * a, Math.cos(half) * a]; // Euler(90, 45, 0)
    const mats = [...FROG_MATERIALS, { name: "Gold (Frog)", colour: rgbOf("#2f7fb8"), smoothness: 0.7 }];
    expect(landed(asked, await read(m, mats)).map((r) => [r.text, r.result, r.got])).toEqual([
      ["Leg (1 of 2) position", "gone", undefined],
      ["Crown position", "no", "(0, 0.4, 0)"],
      ["Crown size", "yes", "(1.05, 0.375, 1.05)"],
      ["Staff rotation", "yes", "(90, 45, 0)"],
      ["Crown colour", "yes", undefined],
      ["Crown shine", "no", "70%"],
    ]);
    expect(landed(asked, info).every((r) => r.result === "no")).toBe(true);
  });
});

describe("on the 3D model", () => {
  const find = (root: Object3D, index: string): Object3D => {
    let hit: Object3D | null = null;
    root.traverse((o) => {
      if (ownPart(o)?.index === index) hit = o;
    });
    return hit!;
  };
  const colourOf = (o: Object3D): string => `#${((o as Mesh).material as MeshStandardMaterial).color.getHexString()}`;

  it("shows edits where Unity will, colours one part alone, and gives the model back", async () => {
    const root = await loadModel(modelGlb(), "glb");
    const stage = new EditStage(root);
    let s = editPart(NO_EDITS, part("0/0"), { x: -0.7, ry: 90 });
    s = editSurface(s, info, material("Skin").id, "0/0", { colour: rgbOf("#c8452f"), smoothness: 0.9 });
    stage.apply({ state: s, selected: "0/0", original: false }, "#3949a8");
    const leg = find(root, "0/0") as Mesh;
    expect(leg.position.x).toBeCloseTo(0.7); // the file's x is mirrored
    expect(describeModel(root).parts.find((p) => p.index === "0/0")!.rotation).toEqual([0, 90, 0]);
    expect([colourOf(leg), colourOf(find(root, "0/1"))]).toEqual(["#c8452f", hexOf([0.3, 0.6, 0.29])]);
    expect((leg.material as MeshStandardMaterial).roughness).toBeCloseTo(0.1);
    expect(stage.outline.visible).toBe(true);

    stage.apply({ state: s, selected: null, original: true }, "");
    expect([leg.position.x, colourOf(leg), stage.outline.visible]).toEqual([0.5, hexOf([0.3, 0.6, 0.29]), false]);
    stage.dispose();
    expect(leg.material).toBe((find(root, "0/1") as Mesh).material);
    disposeModel(root);
  });
});
