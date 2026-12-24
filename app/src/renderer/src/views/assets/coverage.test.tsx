// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerView } from "@shared/wave";
import type { AssetIndex, AssetInfo } from "@shared/wave6";
import { MODEL_EXPORT_ON_MAC_NOTE, SHOW_MODELS_TARGET, SHOW_MODELS_TITLE, type ModelCoverage } from "@shared/wave17";
import { installBridge, project, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { ADD_MISSING, ESTIMATE_NOTE } from "./coverage";
import { ALL_AREAS, visibleAssets } from "./filters";
import { visibleRange } from "./VirtualList";

vi.mock("./ModelViewer", () => ({ default: () => <div data-testid="model-viewer" /> }));

let api: MockBridge;
let settings: Record<string, unknown>;

const model = (i: number, over: Partial<AssetInfo> = {}): AssetInfo => {
  const name = `Model ${String(i).padStart(3, "0")}`;
  return { path: `export/${name}.glb`, name, ext: "glb", kind: "model", sizeBytes: 10, area: i % 2 ? "Enemies" : "Props", modifiedAt: "2026-12-20T10:00:00.000Z", source: "export", exportSource: "code", ...over };
};
const index = (over: Partial<AssetIndex> = {}): AssetIndex => ({
  projectId: "p1", root: "/games/pond", assets: [model(1, { exportSource: "scene" })], areas: ["Enemies", "Props"], truncated: false,
  scannedAt: "2026-12-20T10:00:00.000Z", hasAssetsFolder: true, lastExport: { ok: true, count: 1 }, exporting: false, ...over,
});
const coverage = (over: Partial<ModelCoverage> = {}): ModelCoverage => ({
  projectId: "p1",
  missing: [
    { area: "Enemies", builders: [{ name: "Frog", symbol: "FrogBuilder.Build", path: "Assets/Scripts/Enemies/FrogBuilder.cs", line: 4, models: 3 }] },
    { area: "Props", builders: [{ name: "Barrel", symbol: "Barrel", path: "Assets/Scripts/Props/Barrel.cs", line: 9, models: 1 }] },
  ],
  aboutMissing: 4, hasProvider: false, readyToExport: false, truncated: false, ...over,
});
const change = (over: Partial<WorkerView> = {}): WorkerView => worker({ id: 9, waveN: null, slug: "edit-show-models-built-in", state: "running", bump: "patch", ...over });

beforeEach(() => {
  api = installBridge();
  settings = {};
  api.projectsList.mockResolvedValue([project()]);
  api.assetsIndex.mockResolvedValue(index());
  api.assetsCoverage.mockResolvedValue(coverage());
  api.settingsGet.mockImplementation(async (k: string) => (settings[k] ?? null) as never);
  api.settingsSet.mockImplementation(async (k: string, v: unknown) => {
    settings[k] = v;
  });
});
afterEach(() => cleanup());

async function open(): Promise<void> {
  render(<Shell initialView="assets" />);
  await screen.findByRole("heading", { name: "Art and models" });
  await act(async () => {});
}
const notice = (): HTMLElement => screen.getByTestId("coverage");
const rows = (): string[] => within(screen.getByTestId("asset-list")).queryAllByRole("button").map((b) => b.querySelector("b")!.textContent!);

describe("models that aren't shown yet", () => {
  it("says about how many, that it's an estimate, and lists them by feature", async () => {
    await open();
    expect(within(notice()).getByText("Loomwork found code that builds about 4 models that aren't shown yet.")).toBeTruthy();
    expect(within(notice()).getByText(ESTIMATE_NOTE)).toBeTruthy();
    expect(within(notice()).getByText("What it found (2 places in the code)")).toBeTruthy();
    expect([...notice().querySelectorAll("li")].map((l) => l.textContent)).toEqual(["Frog (about 3 variants) FrogBuilder.Build", "Barrel Barrel"]);
  });

  it("starts the change with what it found, then offers the export right after the merge", async () => {
    api.assetsShowModels.mockResolvedValue(change());
    await open();
    await act(async () => void fireEvent.click(within(notice()).getByRole("button", { name: SHOW_MODELS_TITLE })));
    const { missing } = coverage();
    expect(api.assetsShowModels).toHaveBeenCalledWith({ projectId: "p1", coverage: { missing, aboutMissing: 4, hasProvider: false } });
    expect(settings["assets.changes.p1"]).toMatchObject({ 9: { assetPath: SHOW_MODELS_TARGET } });
    expect(screen.queryByTestId("coverage")).toBeNull();
    const card = screen.getByTestId("change-card");
    expect(within(card).getByTestId("change-state").textContent).toBe("Your Claude is working on it…");

    act(() => api.emitWorker(change({ state: "done", report: "## Summary\nAdded 40 models." })));
    expect(within(card).getByText("Added 40 models.")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Preview" })).toBeNull(); // there's no single model to compare
    act(() => api.emitWorker(change({ state: "merged" })));
    api.assetsExport.mockResolvedValue({ ok: true, count: 41 });
    await act(async () => void fireEvent.click(within(card).getByRole("button", { name: "Export models" })));
    expect(api.assetsExport).toHaveBeenCalledWith("p1");
    expect(screen.queryByTestId("change-card")).toBeNull();
  });

  it("offers to add the missing ones when a provider exists, and to try again after a failure", async () => {
    api.assetsCoverage.mockResolvedValue(coverage({ hasProvider: true }));
    settings["assets.changes.p1"] = { 9: { assetPath: SHOW_MODELS_TARGET, assetName: "x", title: SHOW_MODELS_TITLE } };
    api.workersList.mockResolvedValue([change({ state: "failed" })]);
    await open();
    expect(screen.getByTestId("change-card")).toBeTruthy();
    api.assetsShowModels.mockRejectedValue(new Error("No Claude."));
    await act(async () => void fireEvent.click(within(notice()).getByRole("button", { name: ADD_MISSING })));
    expect(within(notice()).getByRole("alert").textContent).toBe("No Claude.");
  });

  it("points at the export when the provider is there but nothing was exported from it", async () => {
    api.assetsCoverage.mockResolvedValue(coverage({ missing: [], aboutMissing: 0, hasProvider: true, readyToExport: true }));
    await open();
    expect(screen.getByTestId("ready-to-export")).toBeTruthy();
  });

  it("on a Mac: says export isn't available, and shows the list without the button", async () => {
    api.appInfo.mockResolvedValue({ ...(await api.appInfo()), platform: "darwin" });
    await open();
    expect(screen.getByText(MODEL_EXPORT_ON_MAC_NOTE)).toBeTruthy();
    expect(within(notice()).queryByRole("button")).toBeNull();
  });

  it("lists models the export had to leave out, with the reason", async () => {
    api.assetsIndex.mockResolvedValue(index({ exportFailures: [{ key: "Props/Lamp", source: "code", reason: "NullReferenceException: no bulb" }], lastExport: { ok: true, count: 1, failed: 1 } }));
    await open();
    const f = screen.getByTestId("export-failures");
    expect(f.querySelector("summary")!.textContent).toBe("1 model couldn't be exported. The rest are here.");
    expect(within(f).getByText("NullReferenceException: no bulb")).toBeTruthy();
    expect(within(screen.getByTestId("export-banner")).getByText(/1 model · 1 failed$/)).toBeTruthy();
  });
});

describe("a big list", () => {
  it("only draws the rows on screen, and follows the scroll", async () => {
    api.assetsIndex.mockResolvedValue(index({ assets: Array.from({ length: 500 }, (_, i) => model(i)) }));
    await open();
    expect(rows()[0]).toBe("Model 000");
    expect(rows().length).toBeLessThan(30);
    const scroller = document.querySelector(".virtual-list") as HTMLElement;
    fireEvent.scroll(scroller, { target: { scrollTop: 74 * 250 } });
    expect(rows()).toContain("Model 250");
    expect(rows()).not.toContain("Model 000");
    expect(rows().length).toBeLessThan(30);
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter by name" }), { target: { value: "model enem" } });
    expect(rows().slice(0, 2)).toEqual(["Model 001", "Model 003"]); // back at the top
  });

  it("works out which rows to draw", () => {
    expect(visibleRange(500, 74, 0, 740)).toEqual({ first: 0, end: 16 });
    expect(visibleRange(500, 74, 7400, 740)).toEqual({ first: 94, end: 116 });
    expect(visibleRange(5, 74, 9999, 740)).toEqual({ first: 0, end: 5 }); // the list got shorter
    expect(visibleRange(0, 74, 0, 740)).toEqual({ first: 0, end: 0 });
  });

  it("filters by where a model comes from", async () => {
    const file: AssetInfo = { ...model(4), path: "Assets/Art/Boat.fbx", name: "Boat", ext: "fbx", source: "file", exportSource: undefined };
    const all = [model(1), model(2, { exportSource: "prefab" }), model(3, { exportSource: "scene" }), file];
    expect((["code", "prefab", "scene", "file"] as const).map((s) => visibleAssets(all, ALL_AREAS, "all", "", true, s).map((a) => a.name))).toEqual([["Model 001"], ["Model 002"], ["Model 003"], ["Boat"]]);
    api.assetsIndex.mockResolvedValue(index({ assets: all }));
    await open();
    fireEvent.change(screen.getByRole("combobox", { name: "Where it comes from" }), { target: { value: "prefab" } });
    expect(rows()).toEqual(["Model 002"]);
  });
});
