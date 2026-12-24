// @vitest-environment jsdom
// The model editor in the Assets view, with a stand-in for the 3D view (jsdom has no WebGL).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerView } from "@shared/wave";
import type { AssetIndex, AssetInfo } from "@shared/wave6";
import { MODEL_EXPORT_ON_MAC_NOTE, type ModelEditRequest } from "@shared/wave17";
import { installBridge, project, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { describeModel } from "./describeModel";
import { type EditView, type ModelInfo, PAINTED_REASON, partAt } from "./editModel";
import { ROOT_REASON, roundStep, TILTED_NOTE } from "./EditPanel";
import { modelGlb } from "./editorGlb.testkit";
import { stepMarks } from "./editSteps";
import { EDIT_EXPORT_AGAIN, EDIT_FILES_NOTE, sourceFileOf } from "./index";
import { loadModel } from "./loadModel";

/** Which model each file holds, and the main viewer's last props. */
const models = new Map<string, ModelInfo>();
let view: { edit?: EditView | null; onPick?: (index: string) => void } = {};
vi.mock("./ModelViewer", () => ({
  default: (p: { name: string; bytes: Uint8Array; compact?: boolean; edit?: EditView | null; onModel?: (i: ModelInfo) => void; onPick?: (i: string) => void }) => {
    if (!p.compact) view = p;
    useEffect(() => p.onModel?.(models.get(new TextDecoder().decode(p.bytes))!), [p.bytes]);
    return <div data-testid="model-viewer">3D {p.name}</div>;
  },
}));

let api: MockBridge;
let settings: Record<string, unknown>;
let frog: ModelInfo;
const FILE: AssetInfo = {
  path: "export/Enemies-Frog Boss.glb", name: "Frog Boss", ext: "glb", kind: "model", sizeBytes: 5000, area: "Enemies", modifiedAt: "2026-12-20T10:00:00.000Z",
  source: "export", exportSource: "code", provider: "Game.EnemyModels.LoomworkAssets", providerKey: "Enemies/Frog Boss",
};
const OTHER: AssetInfo = { ...FILE, path: "export/Enemies-Crab.glb", name: "Crab", providerKey: "Enemies/Crab" };
const OLD: AssetInfo = { ...FILE, path: "export/Enemies-Old.glb", name: "Old", providerKey: "Enemies/Old" };
const FBX: AssetInfo = { path: "Assets/Art/Tree.fbx", name: "Tree", ext: "fbx", kind: "model", sizeBytes: 5, area: "Art", modifiedAt: "2026-12-20T10:00:00.000Z", source: "file" };
const index = (): AssetIndex => ({
  projectId: "p1", root: "/games/pond", assets: [FILE, OTHER, OLD, FBX], areas: ["Art", "Enemies"], truncated: false,
  scannedAt: "2026-12-20T10:00:00.000Z", hasAssetsFolder: true, lastExport: { ok: true, count: 3 }, exporting: false,
});
const change = (over: Partial<WorkerView> = {}): WorkerView => worker({ id: 9, waveN: null, slug: "edit-frog-boss-crown-size", state: "queued", bump: "patch", ...over });
const KEY = "assets.edits.p1.Game.EnemyModels.LoomworkAssets:Enemies/Frog Boss";

beforeAll(async () => {
  frog = describeModel(await loadModel(modelGlb(), "glb"));
});
beforeEach(() => {
  api = installBridge();
  settings = {};
  models.clear();
  for (const p of [FILE.path, OTHER.path]) models.set(p, frog);
  models.set(OLD.path, { parts: [], materials: [] });
  models.set(FBX.path, { parts: [], materials: [] });
  api.projectsList.mockResolvedValue([project()]);
  api.assetsIndex.mockImplementation(async () => index());
  api.assetsFile.mockImplementation(async (_p: string, path: string) => ({ path, mime: "model/gltf-binary", sizeBytes: 9, bytes: new TextEncoder().encode(path) }));
  api.settingsGet.mockImplementation(async (k: string) => (settings[k] ?? null) as never);
  api.settingsSet.mockImplementation(async (k: string, v: unknown) => {
    settings[k] = JSON.parse(JSON.stringify(v));
  });
});
afterEach(() => cleanup());

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
};
async function open(): Promise<void> {
  render(<Shell initialView="assets" />);
  await screen.findByRole("heading", { name: "Art and models" });
  await settle();
}
async function choose(a: AssetInfo): Promise<HTMLElement> {
  fireEvent.click(screen.getByTestId(`asset-${a.path}`));
  await settle();
  return screen.getByTestId("viewer");
}
async function startEditing(): Promise<HTMLElement> {
  const viewer = await choose(FILE);
  fireEvent.click(within(viewer).getByRole("button", { name: "Edit" }));
  await screen.findByRole("tree", { name: "Parts" });
  await settle();
  return viewer;
}
const row = (name: string): HTMLElement => screen.getByRole("treeitem", { name });
const pickRow = (name: string): void => void fireEvent.click(row(name));
const slide = (name: string, value: number): void => void fireEvent.change(screen.getByRole("slider", { name }), { target: { value: String(value) } });
const lines = (): string[] => [...document.querySelectorAll(".edit-changes li")].map((l) => l.textContent!.replace(/Remove$/, ""));
const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole("button", { name });

describe("picking a part", () => {
  it("keeps the list and the 3D view in step", async () => {
    await open();
    await startEditing();
    expect(screen.getAllByRole("treeitem").map((r) => r.getAttribute("aria-label"))).toEqual([
      "Frog Boss", "Body", "Leg (1 of 2)", "Leg (2 of 2)", "Belly", "Head", "Crown", "Eye", "Staff", "Orb", // no "Socket": there's nothing to see in it
    ]);
    pickRow("Crown");
    expect(view.edit).toMatchObject({ selected: "1/0", original: false });
    expect(screen.getByTestId("edit-tag").textContent).toBe("Crown");
    act(() => view.onPick!("0/1"));
    expect(row("Leg (2 of 2)").getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("treeitem").filter((r) => r.tabIndex === 0)).toEqual([row("Leg (2 of 2)")]);
  });

  it("works from the keyboard, and by searching", async () => {
    await open();
    await startEditing();
    pickRow("Body");
    fireEvent.keyDown(row("Body"), { key: "ArrowLeft" });
    expect(screen.queryByRole("treeitem", { name: "Belly" })).toBeNull();
    fireEvent.keyDown(row("Body"), { key: "ArrowDown" });
    expect(view.edit!.selected).toBe("1");
    act(() => view.onPick!("0/2")); // picking inside a folded group opens it
    expect(row("Belly").getAttribute("aria-selected")).toBe("true");
    fireEvent.change(screen.getByLabelText("Search parts"), { target: { value: "body leg" } });
    expect(screen.getAllByRole("treeitem").map((r) => r.textContent)).toEqual(["Leg (1 of 2)Body/Leg", "Leg (2 of 2)Body/Leg"]);
  });
});

describe("changing a part", () => {
  it("shows it live, and lists it in plain words with a way to remove it", async () => {
    await open();
    await startEditing();
    pickRow("Crown");
    slide("Size", 130);
    fireEvent.click(button("Blue"));
    expect(view.edit!.state.parts["1/0"].scale).toEqual([0.91, 0.325, 0.91]);
    expect(lines()).toEqual(["Crown size 130%", "Crown colour #2f7fb8"]);
    expect(row("Crown, changed")).toBeTruthy();
    fireEvent.doubleClick(screen.getByText("Size"));
    expect(lines()).toEqual(["Crown colour #2f7fb8"]);
    fireEvent.click(button("Remove: Crown colour #2f7fb8"));
    expect(screen.getByText("None yet")).toBeTruthy();
    expect(button("Save to game").disabled).toBe(true);
  });

  it("takes exact numbers, on every axis", async () => {
    await open();
    await startEditing();
    pickRow("Crown");
    const box = screen.getByRole("spinbutton", { name: "Roll (around Z), exact" });
    fireEvent.change(box, { target: { value: "12.5" } });
    expect(lines()).toEqual([]);
    fireEvent.blur(box);
    expect(lines()).toEqual(["Crown roll +12.5°"]);
    for (const n of ["Height (up and down, Y)", "Turn (around Y)", "Across (left and right, X)", "Along (forward and back, Z)", "Tilt (around X)"]) expect(screen.getByRole("slider", { name: n })).toBeTruthy();
    expect([roundStep(0.0123), roundStep(0.6), roundStep(0.03)]).toEqual([0.01, 0.5, 0.02]);
  });

  it("asks where a shared colour goes, and warns about project files", async () => {
    await open();
    await startEditing();
    pickRow("Leg (1 of 2)");
    fireEvent.click(button("Red"));
    expect(screen.getByRole("group", { name: "Also used by 2 other parts" })).toBeTruthy();
    expect(lines()).toEqual(["Leg (1 of 2) colour #c8452f"]);
    fireEvent.click(screen.getByLabelText("Everywhere in this model"));
    expect(lines()).toEqual(["All 3 parts using Skin: colour #c8452f"]);
    fireEvent.click(screen.getByLabelText("Only this part"));
    expect(lines()).toEqual(["Leg (1 of 2) colour #c8452f"]);
    expect(screen.queryByText(/is a file in your project/)).toBeNull();
    pickRow("Crown");
    expect(screen.getByText("Gold.mat").closest("p")!.textContent).toBe("Gold.mat is a file in your project, so other models may use it too. Only Frog Boss will change.");
    // Two materials: choose which.
    const which = screen.getByLabelText("Material");
    expect([...which.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Gold", "Dark"]);
  });

  it("says why something can't be changed", async () => {
    await open();
    await startEditing();
    pickRow("Belly");
    expect(screen.getByTestId("no-colour").textContent).toBe(PAINTED_REASON);
    expect(screen.queryByRole("button", { name: "Blue" })).toBeNull();
    expect(screen.getByRole("slider", { name: "Shine" })).toBeTruthy();
    pickRow("Frog Boss");
    expect(screen.getByText(ROOT_REASON)).toBeTruthy();
    expect(screen.queryByRole("slider", { name: "Size" })).toBeNull();
    pickRow("Orb");
    expect(screen.getByText(new RegExp(TILTED_NOTE))).toBeTruthy();
  });
});

describe("undo, redo and compare", () => {
  it("makes one step of a drag, and follows the keys", async () => {
    await open();
    await startEditing();
    pickRow("Crown");
    const size = screen.getByRole("slider", { name: "Size" });
    for (const v of [110, 120, 130]) slide("Size", v);
    fireEvent.pointerUp(size);
    slide("Size", 140);
    fireEvent.pointerUp(size);
    fireEvent.keyDown(size, { key: "z", ctrlKey: true });
    expect(lines()).toEqual(["Crown size 130%"]);
    fireEvent.click(button("Undo"));
    expect(lines()).toEqual([]);
    expect(button("Undo").disabled).toBe(true);
    fireEvent.keyDown(row("Crown"), { key: "y", ctrlKey: true });
    fireEvent.click(button("Redo"));
    expect(lines()).toEqual(["Crown size 140%"]);
  });

  it("leaves a text box its own undo", async () => {
    await open();
    await startEditing();
    pickRow("Crown");
    slide("Size", 130);
    for (const box of [screen.getByLabelText("Bigger changes"), screen.getByLabelText("Search parts"), screen.getByRole("spinbutton", { name: "Size, exact" })]) {
      expect(fireEvent.keyDown(box, { key: "z", ctrlKey: true })).toBe(true); // not prevented
    }
    expect(lines()).toEqual(["Crown size 130%"]);
  });

  it("shows the original until something changes", async () => {
    await open();
    await startEditing();
    fireEvent.click(button("Show original"));
    expect(view.edit!.original).toBe(true);
    expect(screen.getByTestId("edit-tag").textContent).toBe("Original");
    expect(button("Show my version").getAttribute("aria-pressed")).toBe("true");
    slide("Turn (around Y)", 45);
    expect(view.edit!.original).toBe(false);
  });
});

describe("drafts", () => {
  it("survive closing the editor, other models and a restart", async () => {
    await open();
    const viewer = await startEditing();
    pickRow("Crown");
    slide("Size", 130);
    fireEvent.change(screen.getByLabelText("Bigger changes"), { target: { value: "give him a cape" } });
    await choose(OTHER);
    expect(settings[KEY]).toMatchObject({ v: 1, description: "give him a cape", parts: [{ part: { path: "Head/Crown" } }] });
    expect(within(screen.getByTestId("viewer")).queryByText(/unsaved change/)).toBeNull();
    cleanup();
    await open();
    await choose(FILE);
    expect(screen.getByText("2 unsaved changes are kept for this model.")).toBeTruthy();
    await startEditing();
    expect(lines()).toEqual(["Crown size 130%", "Your description"]);
    expect(viewer).toBeTruthy();
    // Taking everything back leaves nothing behind.
    fireEvent.click(button("Remove: Crown size 130%"));
    fireEvent.click(button("Remove: your description"));
    fireEvent.click(button("Close"));
    await settle();
    expect(settings[KEY]).toBeNull();
    expect(view.edit).toBeNull();
  });

  it("say what no longer fits after another export, and keep it until it's forgotten", async () => {
    settings[KEY] = {
      v: 1, description: "", surfaces: [],
      parts: [
        { part: { path: "Head/Crown", index: "1/0", name: "Crown", twins: 1, nth: 1 }, edit: { ry: 30 } },
        { part: { path: "Head/Horn", index: "1/2", name: "Horn", twins: 1, nth: 1 }, edit: { y: 2 } },
      ],
    };
    await open();
    await startEditing();
    expect(lines()).toEqual(["Crown turn +30°"]);
    expect(within(screen.getByTestId("unfit")).getByText("Horn height")).toBeTruthy();
    slide("Turn (around Y)", 40);
    fireEvent.click(button("Close"));
    await settle();
    expect((settings[KEY] as { parts: unknown[] }).parts).toHaveLength(2);
    await startEditing();
    fireEvent.click(button("Forget them"));
    expect(screen.queryByTestId("unfit")).toBeNull();
  });
});

describe("saving", () => {
  async function save(): Promise<ModelEditRequest> {
    api.assetsEditModel.mockResolvedValue(change());
    await open();
    await startEditing();
    pickRow("Crown");
    slide("Size", 150);
    slide("Turn (around Y)", 45);
    fireEvent.change(screen.getByLabelText("Bigger changes"), { target: { value: "  give him a cape " } });
    await act(async () => void fireEvent.click(button("Save to game")));
    await settle();
    return api.assetsEditModel.mock.calls[0][0];
  }
  const emit = async (w: WorkerView): Promise<void> => {
    act(() => api.emitWorker(w));
    await settle();
  };
  const steps = (): string[] => [...document.querySelectorAll(".change-card .save-steps li")].map((l) => l.className);

  it("sends the exact Unity values and follows the worker's real state", async () => {
    const req = await save();
    expect(req).toMatchObject({
      projectId: "p1", title: "Frog Boss: Crown rotation and 1 more", description: "give him a cape", exportedAt: FILE.modifiedAt,
      target: { kind: "asset", assetPath: FILE.path, exportSource: "code", providerKey: "Enemies/Frog Boss" },
      edits: [{ kind: "rotation", before: [0, 0, 0], after: [0, 45, 0] }, { kind: "scale", before: [0.7, 0.25, 0.7], after: [1.05, 0.375, 1.05] }],
    });
    expect(screen.queryByRole("tree")).toBeNull();
    expect(steps()).toEqual(["on", "", "", ""]);
    await emit(change({ state: "running" }));
    expect(steps()).toEqual(["ok", "on", "", ""]);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull(); // one change at a time

    // The new version has the size, not the turn.
    models.set("preview/before.glb", frog);
    const crown = partAt(frog, "1/0")!;
    models.set("preview/after.glb", { ...frog, parts: frog.parts.map((p) => (p === crown ? { ...p, scale: [1.05, 0.375, 1.05] } : p)) });
    api.assetsPreviewChange.mockResolvedValue({ ok: true, count: 1, before: "preview/before.glb", after: "preview/after.glb" });
    await emit(change({ state: "done" }));
    expect(steps()).toEqual(["ok", "ok", "on", ""]);
    await act(async () => void fireEvent.click(button("Preview")));
    await settle();
    expect(steps()).toEqual(["ok", "ok", "ok", "on"]);
    const check = screen.getByTestId("landed");
    expect(within(check).getByRole("status").textContent).toBe("1 of your 2 edits is in the new version.");
    expect(check.querySelector("li")!.textContent).toBe("Crown rotation isn't what you asked for: (0, 45, 0) wanted, (0, 0, 0) now.");
    expect(within(check).getByText(/What you described in words can't be checked/)).toBeTruthy();

    await emit(change({ state: "merged" }));
    expect(steps()).toEqual(["ok", "ok", "ok", "ok"]);
    expect(settings[KEY]).toBeNull(); // merged: the draft is done with
  });

  it("keeps the edits when the change is thrown away", async () => {
    await save();
    await emit(change({ state: "done" }));
    api.workersDiscard.mockResolvedValue(change({ state: "discarded" }) as never);
    fireEvent.click(button("Throw it away"));
    await act(async () => void fireEvent.click(button("Throw it away")));
    await emit(change({ state: "discarded" }));
    expect(screen.getByText("Thrown away. Nothing changed in your game. Your edits are still here: press Edit to try again.")).toBeTruthy();
    await startEditing();
    expect(lines()).toEqual(["Crown size 150%", "Crown turn +45°", "Your description"]);
  });

  it("stays open with the reason when it can't start", async () => {
    api.assetsEditModel.mockRejectedValue(new Error("Branch dev is missing."));
    await open();
    await startEditing();
    slide("Shine", 80);
    await act(async () => void fireEvent.click(button("Save to game")));
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Branch dev is missing.");
    expect(button("Save to game").disabled).toBe(false);
  });

  it("only marks steps the state proves", () => {
    expect(stepMarks(null, false)).toEqual(["", "", "", ""]);
    expect(stepMarks("failed", false)).toEqual(["ok", "bad", "", ""]);
    expect(stepMarks("merged", false)).toEqual(["ok", "ok", "", "ok"]); // merged without comparing
  });
});

describe("where editing isn't possible", () => {
  it("offers a new export for older ones, and still offers Change this…", async () => {
    api.assetsExport.mockResolvedValue({ ok: true, count: 3 });
    await open();
    const viewer = await choose(OLD);
    expect(within(viewer).getByText(EDIT_EXPORT_AGAIN)).toBeTruthy();
    expect(within(viewer).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(viewer).getByRole("button", { name: "Change this…" })).toBeTruthy();
    await act(async () => void fireEvent.click(within(viewer).getByRole("button", { name: "Export again" })));
    expect(api.assetsExport).toHaveBeenCalledWith("p1");
  });

  it("says so on a Mac, without a dead button", async () => {
    api.appInfo.mockResolvedValue({ name: "Loomwork", version: "0.9.8", platform: "darwin" });
    await open();
    const viewer = await choose(OLD);
    expect(within(viewer).getByText(MODEL_EXPORT_ON_MAC_NOTE)).toBeTruthy();
    expect(within(viewer).queryByRole("button", { name: "Export again" })).toBeNull();
  });

  it("keeps other model files to Change this…, with one line saying why", async () => {
    await open();
    const viewer = await choose(FBX);
    expect(within(viewer).getByText(EDIT_FILES_NOTE)).toBeTruthy();
    expect(within(viewer).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(viewer).getByRole("button", { name: "Change this…" })).toBeTruthy();
  });

  it("names the prefab or scene file only when it's sure", () => {
    const prefab = (path: string, area = "Enemies"): AssetInfo => ({ ...FBX, path, name: "Frog Boss", ext: "prefab", kind: "prefab", area });
    const exported: AssetInfo = { ...FILE, exportSource: "prefab" };
    expect(sourceFileOf(exported, [prefab("Assets/A/Frog Boss.prefab"), prefab("Assets/B/Frog Boss.prefab", "Props")])).toBe("Assets/A/Frog Boss.prefab");
    expect(sourceFileOf(exported, [prefab("Assets/A/Frog Boss.prefab"), prefab("Assets/B/Frog Boss.prefab")])).toBeUndefined();
    expect(sourceFileOf(FILE, [prefab("Assets/A/Frog Boss.prefab")])).toBeUndefined();
  });
});
