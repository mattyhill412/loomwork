// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerView } from "@shared/wave";
import type { AssetIndex, AssetInfo } from "@shared/wave6";
import type { ManualEdit } from "@shared/wave7";
import { installBridge, project, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { CHANGE_NOTE, CODE_BUILT_NOTE, materialDiff, materialProps, reportSummary, titleFrom } from "./changes";

// jsdom has no WebGL: stand in for the three.js viewer.
vi.mock("./ModelViewer", () => ({
  default: (p: { name: string; bytes: Uint8Array }) => <div data-testid="model-viewer">3D {p.name}</div>,
}));

let api: MockBridge;

const FROG: AssetInfo = {
  path: "export/Enemies-Frog Boss.glb",
  name: "Frog Boss",
  ext: "glb",
  kind: "model",
  sizeBytes: 50_000,
  area: "Enemies",
  modifiedAt: "2026-11-20T10:00:00.000Z",
  source: "export",
  exportSource: "code",
  provider: "Game.Models.GreenlightAssets",
  providerKey: "Enemies/Frog Boss",
};
const TREE: AssetInfo = { ...FROG, path: "export/Course-Tree.glb", name: "Tree", area: "Course", provider: undefined, providerKey: undefined };
const GRASS: AssetInfo = {
  path: "Assets/_Project/Materials/Grass.mat",
  name: "Grass",
  ext: "mat",
  kind: "material",
  sizeBytes: 900,
  area: "Materials",
  modifiedAt: "2026-11-19T10:00:00.000Z",
  source: "file",
  color: "#ff0000",
};

const index = (): AssetIndex => ({
  projectId: "p1",
  root: "D:\\games\\tide-pool",
  assets: [FROG, TREE, GRASS],
  areas: ["Course", "Enemies", "Materials"],
  truncated: false,
  scannedAt: "2026-11-20T10:00:00.000Z",
  hasAssetsFolder: true,
  lastExport: { ok: true, count: 2, finishedAt: "2026-11-20T10:00:00.000Z" },
  exporting: false,
});

const MAT = (r: number, g: number, smooth: number): string =>
  `Material:\n  m_SavedProperties:\n    m_TexEnvs:\n    - _BaseMap:\n        m_Texture: {fileID: 0}\n    m_Floats:\n    - _Smoothness: ${smooth}\n    - _Metallic: 0\n    m_Colors:\n    - _BaseColor: {r: ${r}, g: ${g}, b: 0, a: 1}\n`;

const change = (over: Partial<WorkerView> = {}): WorkerView =>
  worker({ id: 7, waveN: null, slug: "edit-make-the-frog-boss-greener", branch: "task/edit-make-the-frog-boss-greener", state: "queued", bump: "patch", ...over });

let settings: Record<string, unknown>;

beforeEach(() => {
  api = installBridge();
  settings = {};
  api.projectsList.mockResolvedValue([project()]);
  api.assetsIndex.mockResolvedValue(index());
  api.settingsGet.mockImplementation(async (k: string) => (settings[k] ?? null) as never);
  api.settingsSet.mockImplementation(async (k: string, v: unknown) => {
    settings[k] = v;
  });
  api.assetsFile.mockImplementation(async (_id: string, path: string) => {
    const text = path.endsWith(".mat") ? (path.includes("/after/") ? MAT(0, 1, 0.8) : MAT(1, 0, 0.5)) : "glb";
    const bytes = new TextEncoder().encode(text);
    return { path, mime: path.endsWith(".mat") ? "text/plain" : "model/gltf-binary", sizeBytes: bytes.length, bytes };
  });
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:fake/${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => cleanup());

async function open(): Promise<void> {
  render(<Shell initialView="assets" />);
  await screen.findByRole("heading", { name: "Art and models" });
  await act(async () => {});
}

const pick = async (a: AssetInfo): Promise<HTMLElement> => {
  fireEvent.click(screen.getByTestId(`asset-${a.path}`));
  await act(async () => {});
  return screen.getByTestId("viewer");
};

const emit = (w: WorkerView): void => act(() => api.emitWorker(w));

async function launchFrogChange(): Promise<HTMLElement> {
  api.quickChangeLaunch.mockResolvedValue(change());
  await open();
  const viewer = await pick(FROG);
  fireEvent.click(within(viewer).getByRole("button", { name: "Change this…" }));
  fireEvent.change(within(viewer).getByLabelText("Describe the change in plain words"), {
    target: { value: "make the frog boss greener and 20% bigger" },
  });
  await act(async () => {
    fireEvent.click(within(viewer).getByRole("button", { name: "Make the change" }));
  });
  return viewer;
}

describe("helpers", () => {
  it("titles from the first words, and summaries from the report's first section", () => {
    expect(titleFrom("  make the frog boss greener and 20% bigger please")).toBe("Make the frog boss greener and 20%");
    expect(titleFrom("brighter!")).toBe("Brighter");
    expect(titleFrom("")).toBe("");
    expect(reportSummary("# Report\n## Summary\nMade it greener.\nAnd bigger.\n\n## Files\n- a.cs\n")).toBe("Made it greener.\nAnd bigger.");
    expect(reportSummary("**Summary**\nShort one.\n**Files**\nx")).toBe("Short one.");
    expect(reportSummary(undefined)).toBe("");
  });

  it("reads material properties and their differences", () => {
    const before = materialProps(MAT(1, 0, 0.5));
    const after = materialProps(MAT(0, 1, 0.8));
    expect(before.get("_BaseColor")).toBe("#ff0000");
    expect(before.has("_BaseMap")).toBe(false);
    expect(materialDiff(before, after)).toEqual([
      { key: "_Smoothness", before: "0.5", after: "0.8" },
      { key: "_BaseColor", before: "#ff0000", after: "#00ff00" },
    ]);
  });
});

describe("Change this…", () => {
  it("opens the panel with example chips and launches a quick change with the asset as target", async () => {
    const viewer = await launchFrogChange();
    expect(api.quickChangeLaunch).toHaveBeenCalledWith({
      projectId: "p1",
      title: "Make the frog boss greener and 20%",
      instruction: "make the frog boss greener and 20% bigger",
      target: {
        kind: "asset",
        assetPath: "export/Enemies-Frog Boss.glb",
        assetName: "Frog Boss",
        area: "Enemies",
        exportSource: "code",
        provider: "Game.Models.GreenlightAssets",
        providerKey: "Enemies/Frog Boss",
      },
    });
    // The change is remembered for this asset, and its card replaces the panel.
    expect(settings["assets.changes.p1"]).toEqual({
      7: { assetPath: FROG.path, assetName: "Frog Boss", title: "Make the frog boss greener and 20%" },
    });
    const card = within(viewer).getByTestId("change-card");
    expect(within(card).getByText("Make the frog boss greener and 20%")).toBeTruthy();
    expect(within(card).getByTestId("change-state").textContent).toBe("Waiting for a free worker");
    expect(within(viewer).queryByRole("button", { name: "Make the change" })).toBeNull();
    expect(within(viewer).queryByRole("button", { name: "Change this…" })).toBeNull();
  });

  it("fills the text from a chip, lets the title be edited, and shows the right chips and notes per kind", async () => {
    api.quickChangeLaunch.mockResolvedValue(change());
    await open();
    let viewer = await pick(FROG);
    fireEvent.click(within(viewer).getByRole("button", { name: "Change this…" }));
    const chips = within(within(viewer).getByRole("group", { name: "Examples" })).getAllByRole("button").map((b) => b.textContent);
    expect(chips).toContain("Make it bigger");
    expect(chips).toContain("Change its colour to…");
    expect(within(viewer).getByText(CHANGE_NOTE)).toBeTruthy();
    expect(within(viewer).queryByText(CODE_BUILT_NOTE)).toBeNull(); // it has a provider
    fireEvent.click(within(viewer).getByRole("button", { name: "Change its colour to…" }));
    const box = within(viewer).getByLabelText("Describe the change in plain words") as HTMLTextAreaElement;
    expect(box.value).toBe("Change its colour to ");
    fireEvent.change(box, { target: { value: "Change its colour to blue" } });
    const title = within(viewer).getByLabelText("Short title (optional)") as HTMLInputElement;
    expect(title.value).toBe("Change its colour to blue");
    fireEvent.change(title, { target: { value: "Blue frog" } });
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Make the change" }));
    });
    expect(api.quickChangeLaunch.mock.calls[0][0]).toMatchObject({ title: "Blue frog", instruction: "Change its colour to blue" });

    // A code-built model without a provider: the worker will look for the code.
    viewer = await pick(TREE);
    fireEvent.click(within(viewer).getByRole("button", { name: "Change this…" }));
    expect(within(viewer).getByText(CODE_BUILT_NOTE)).toBeTruthy();

    viewer = await pick(GRASS);
    fireEvent.click(within(viewer).getByRole("button", { name: "Change this…" }));
    expect(within(viewer).getByRole("button", { name: "Make it shinier" })).toBeTruthy();
    expect(within(viewer).getByRole("button", { name: "Change the colour to…" })).toBeTruthy();
    fireEvent.click(within(viewer).getByRole("button", { name: "Cancel" }));
    expect(within(viewer).queryByLabelText("Describe the change in plain words")).toBeNull();
  });

  it("shows a launch failure in plain words", async () => {
    api.quickChangeLaunch.mockRejectedValue(new Error("Error invoking remote method 'quick:launch': Error: Your Claude isn't signed in"));
    await open();
    const viewer = await pick(FROG);
    fireEvent.click(within(viewer).getByRole("button", { name: "Change this…" }));
    fireEvent.change(within(viewer).getByLabelText("Describe the change in plain words"), { target: { value: "bigger" } });
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Make the change" }));
    });
    expect(within(viewer).getByRole("alert").textContent).toBe("Your Claude isn't signed in.");
  });
});

describe("the change card", () => {
  it("follows the worker: working, a question with an answer, then done with the report summary", async () => {
    const viewer = await launchFrogChange();
    const card = (): HTMLElement => within(viewer).getByTestId("change-card");

    emit(change({ state: "running", lastText: "Looking for the frog builder" }));
    expect(within(card()).getByTestId("change-state").textContent).toBe("Your Claude is working on it…");
    expect(within(card()).getByText("Looking for the frog builder")).toBeTruthy();

    emit(change({ state: "blocked", blockedQuestion: "Should the small frogs change too?" }));
    expect(within(card()).getByTestId("change-state").textContent).toBe("Waiting for you");
    expect(within(card()).getByText("Should the small frogs change too?")).toBeTruthy();
    api.workersAnswer.mockResolvedValue(change({ state: "running" }));
    fireEvent.change(within(card()).getByLabelText("Your answer"), { target: { value: "Just the boss" } });
    await act(async () => {
      fireEvent.click(within(card()).getByRole("button", { name: "Send answer" }));
    });
    expect(api.workersAnswer).toHaveBeenCalledWith(7, "Just the boss");

    emit(change({ state: "done", report: "## Summary\nMade the boss greener and 20% bigger in FrogBuilder.cs.\n\n## Files\n- FrogBuilder.cs\n" }));
    expect(within(card()).getByTestId("change-state").textContent).toBe("Ready to look at");
    expect(within(card()).getByText("Made the boss greener and 20% bigger in FrogBuilder.cs.")).toBeTruthy();
    expect(within(card()).queryByText("FrogBuilder.cs", { exact: true })).toBeNull();
    expect(within(card()).getByRole("button", { name: "Preview" })).toBeTruthy();
    expect(within(card()).getByRole("button", { name: "Merge it" })).toBeTruthy();
  });

  it("merge-status: Merge it waits while another merge runs, then comes back by itself", async () => {
    const viewer = await launchFrogChange();
    const card = (): HTMLElement => within(viewer).getByTestId("change-card");
    emit(change({ state: "done" }));
    act(() => api.emitMergeStatus({ projectId: "p1", status: { running: true, workerId: 99, startedAt: new Date().toISOString() } }));
    expect(within(card()).getByTestId("change-state").textContent).toBe("Merge underway");
    const mergeIt = within(card()).getByRole("button", { name: "Merge it" }) as HTMLButtonElement;
    expect(mergeIt.disabled).toBe(true);
    expect(mergeIt.title).toMatch(/^A merge is already running for this project \(started \d{1,2}:\d\d [AP]M\)\.$/);

    act(() => api.emitMergeStatus({ projectId: "p1", status: { running: false } }));
    expect(within(card()).getByTestId("change-state").textContent).toBe("Ready to look at");
    expect((within(card()).getByRole("button", { name: "Merge it" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("merge-status: its own merge, started before a reload, shows its progress", async () => {
    const viewer = await launchFrogChange();
    const card = (): HTMLElement => within(viewer).getByTestId("change-card");
    emit(change({ state: "done" }));
    act(() => api.emitMergeStatus({ projectId: "p1", status: { running: true, workerId: 7, startedAt: new Date().toISOString() } }));
    expect(within(card()).getByTestId("change-state").textContent).toBe("Merging");
    expect(within(card()).getByTestId("merge-stage").textContent).toBe("Starting");
    expect((within(card()).getByRole("button", { name: "Testing the merge…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("previews a model Before | After", async () => {
    const viewer = await launchFrogChange();
    emit(change({ state: "done" }));
    api.assetsPreviewChange.mockResolvedValue({
      ok: true,
      count: 2,
      before: "preview/7/before/Enemies-Frog Boss.glb",
      after: "preview/7/after/Enemies-Frog Boss.glb",
    });
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Preview" }));
    });
    expect(api.assetsPreviewChange).toHaveBeenCalledWith("p1", 7, "export/Enemies-Frog Boss.glb");
    expect(api.assetsFile).toHaveBeenCalledWith("p1", "preview/7/before/Enemies-Frog Boss.glb");
    expect(api.assetsFile).toHaveBeenCalledWith("p1", "preview/7/after/Enemies-Frog Boss.glb");
    const preview = await within(viewer).findByTestId("change-preview");
    expect(within(within(preview).getByRole("figure", { name: "Before" })).getByTestId("model-viewer").textContent).toBe("3D Frog Boss (before)");
    expect(within(within(preview).getByRole("figure", { name: "After" })).getByTestId("model-viewer").textContent).toBe("3D Frog Boss (after)");
  });

  it("previews a material as two swatches with what changed, and shows preview errors", async () => {
    settings["assets.changes.p1"] = { 9: { assetPath: GRASS.path, assetName: "Grass", title: "Greener grass" } };
    api.workersList.mockResolvedValue([change({ id: 9, slug: "edit-greener-grass", state: "done" })]);
    await open();
    const viewer = await pick(GRASS);
    api.assetsPreviewChange.mockResolvedValueOnce({ ok: false, count: 0, error: "Unity couldn't export the model.", logPath: "C:\\x.log" });
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Preview" }));
    });
    expect(within(viewer).getByRole("alert").textContent).toContain("Unity couldn't export the model.");

    api.assetsPreviewChange.mockResolvedValue({ ok: true, count: 2, before: "preview/9/before/Grass.mat", after: "preview/9/after/Grass.mat" });
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Preview again" }));
    });
    expect(within(viewer).getByTestId("swatch-before").style.background).toBe("rgb(255, 0, 0)");
    expect(within(viewer).getByTestId("swatch-after").style.background).toBe("rgb(0, 255, 0)");
    const diff = within(viewer).getByLabelText("What changed");
    expect(diff.textContent).toContain("Colour#ff0000 → #00ff00");
    expect(diff.textContent).toContain("Smoothness0.5 → 0.8");
    expect(diff.textContent).not.toContain("Metallic");
  });

  it("merges through commanderIntegrate, shows the stage, then Merged into dev and Export again", async () => {
    const viewer = await launchFrogChange();
    emit(change({ state: "done" }));
    let finish!: (v: unknown) => void;
    api.commanderIntegrate.mockReturnValue(new Promise((r) => (finish = r)) as never);
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Merge it" }));
    });
    expect(api.commanderIntegrate).toHaveBeenCalledWith(7, undefined);
    act(() => api.emitStage({ workerId: 7, stage: "testing-play" }));
    expect(within(viewer).getByTestId("merge-stage").textContent).toBe("Running PlayMode tests");
    await act(async () => finish({ slug: "edit-make-the-frog-boss-greener", review: "Looks good.", merged: true }));
    expect(within(viewer).getByText("Merged into dev.")).toBeTruthy();
    expect(within(viewer).getByTestId("change-state").textContent).toBe("Merged into dev");

    api.assetsExport.mockResolvedValue({ ok: true, count: 2 });
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Export again" }));
    });
    expect(api.assetsExport).toHaveBeenCalledWith("p1");
  });

  it("shows why a merge was held back", async () => {
    const viewer = await launchFrogChange();
    emit(change({ state: "done" }));
    api.commanderIntegrate.mockResolvedValue({
      slug: "edit-make-the-frog-boss-greener",
      review: "Compile failed.",
      merged: false,
      check: { ok: false, headline: "1 compile error", errors: [{ message: "CS1002" }] },
    });
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Merge it" }));
    });
    expect(within(viewer).getByRole("region", { name: /Merge result/ })).toBeTruthy();
    expect(within(viewer).getByTestId("change-state").textContent).toBe("Ready to look at");
  });

  it("throws a change away for good: asks first, calls workersDiscard, then hides it", async () => {
    const viewer = await launchFrogChange();
    emit(change({ state: "done" }));
    fireEvent.click(within(viewer).getByRole("button", { name: "Throw it away" }));
    expect(api.workersDiscard).not.toHaveBeenCalled();
    expect(within(viewer).getByText(/Throw this change away\?/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Throw it away" }));
    });
    expect(api.workersDiscard).toHaveBeenCalledWith(7);
    expect(within(viewer).queryByTestId("change-card")).toBeNull();
    expect((settings["assets.changes.p1"] as Record<string, { dismissed?: boolean }>)[7].dismissed).toBe(true);
    expect(within(viewer).getByRole("status").textContent).toBe("Thrown away. Nothing changed in your game.");
    expect(within(viewer).getByRole("button", { name: "Change this…" })).toBeTruthy();
  });

  it("keeps the change and shows why when it can't be thrown away", async () => {
    const viewer = await launchFrogChange();
    emit(change({ state: "done" }));
    api.workersDiscard.mockRejectedValueOnce(new Error("Error invoking remote method 'workers:discard': Error: edit-frog is being merged right now. Wait for the merge to finish, then throw it away."));
    fireEvent.click(within(viewer).getByRole("button", { name: "Throw it away" }));
    await act(async () => {
      fireEvent.click(within(viewer).getByRole("button", { name: "Throw it away" }));
    });
    expect(within(viewer).getByTestId("change-card")).toBeTruthy();
    expect(within(viewer).getByRole("alert").textContent).toMatch(/being merged right now/);
    expect((settings["assets.changes.p1"] as Record<string, { dismissed?: boolean }>)[7].dismissed).toBeUndefined();
  });
});

describe("Changes in progress", () => {
  it("lists this project's open quick changes (not wave workers or manual edits) and opens their asset", async () => {
    settings["assets.changes.p1"] = {
      3: { assetPath: GRASS.path, assetName: "Grass", title: "Make the grass greener" },
      5: { assetPath: FROG.path, assetName: "Frog Boss", title: "Old frog change", dismissed: true },
    };
    api.workersList.mockResolvedValue([
      change({ id: 3, slug: "edit-make-the-grass-greener", state: "running" }),
      change({ id: 5, slug: "edit-old-frog-change", state: "done" }),
      change({ id: 6, slug: "edit-shipped", state: "merged" }),
      worker({ id: 1, slug: "crab-enemy", waveN: 1 }),
      change({ id: 4, slug: "edit-manual-fix", state: "running" }),
      change({ id: 8, slug: "edit-unknown", state: "blocked" }),
    ]);
    api.manualEditList.mockResolvedValue([{ workerId: 4 } as ManualEdit]);
    await open();
    const bar = screen.getByTestId("changes-in-progress");
    const items = within(bar).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["edit-unknownWaiting for you", "Make the grass greenerYour Claude is working on it…"]);

    fireEvent.click(within(bar).getByRole("button", { name: "Make the grass greener" }));
    await act(async () => {});
    const viewer = screen.getByTestId("viewer");
    expect(within(viewer).getByText(GRASS.path)).toBeTruthy();
    expect(within(within(viewer).getByTestId("change-card")).getByText("Make the grass greener")).toBeTruthy();

    // A new update for a launched change shows up in the list.
    emit(change({ id: 3, slug: "edit-make-the-grass-greener", state: "merged" }));
    expect(within(screen.getByTestId("changes-in-progress")).getAllByRole("listitem")).toHaveLength(1);
  });
});
