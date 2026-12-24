// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssetExportResult, AssetExportUpdate, AssetIndex, AssetInfo } from "@shared/wave6";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { ALL_AREAS, areaCounts, formatBytes, kindLine, visibleAssets } from "./filters";
import { EXPORT_PROMPT } from "./index";

// jsdom has no WebGL: stand in for the three.js viewer.
vi.mock("./ModelViewer", () => ({
  default: (p: { name: string; ext: string; bytes: Uint8Array; onStats?: (s: { triangles: number; materials: number }) => void }) => {
    p.onStats?.({ triangles: 99, materials: 2 });
    return (
      <div data-testid="model-viewer">
        3D {p.name} .{p.ext} ({p.bytes.length} bytes)
      </div>
    );
  },
}));

let api: MockBridge;
let push: (u: AssetExportUpdate) => void;

const asset = (over: Partial<AssetInfo> & Pick<AssetInfo, "path">): AssetInfo => {
  const file = over.path.split("/").pop()!;
  return {
    name: file.replace(/\.[^.]+$/, ""),
    ext: file.split(".").pop()!.toLowerCase(),
    kind: "other",
    sizeBytes: 2048,
    area: "Other",
    modifiedAt: "2026-11-19T10:00:00.000Z",
    source: "file",
    ...over,
  };
};

const ASSETS: AssetInfo[] = [
  asset({ path: "Assets/_Project/Art/Enemies/frog.png", kind: "sprite", area: "Enemies" }),
  asset({ path: "Assets/_Project/Materials/Grass.mat", kind: "material", area: "Materials", color: "#33aa55", texture: "Assets/_Project/Art/Enemies/frog.png" }),
  asset({ path: "Assets/_Project/Materials/Water.mat", kind: "material", area: "Materials", color: "#2266cc" }),
  asset({ path: "Assets/Audio/hit.wav", kind: "audio", area: "Audio" }),
  asset({ path: "Assets/Scenes/Level1.unity", kind: "scene", area: "Scenes" }),
  {
    path: "export/Enemies-Frog Boss.glb",
    name: "Frog Boss",
    ext: "glb",
    kind: "model",
    sizeBytes: 50_000,
    area: "Enemies",
    modifiedAt: "2026-11-20T10:00:00.000Z",
    source: "export",
    triangles: 1200,
    materialCount: 3,
    exportSource: "code",
  },
];

const index = (over: Partial<AssetIndex> = {}): AssetIndex => ({
  projectId: "p1",
  root: "D:\\games\\tide-pool",
  assets: ASSETS,
  areas: ["Audio", "Enemies", "Materials", "Scenes"],
  truncated: false,
  scannedAt: "2026-11-20T10:00:00.000Z",
  hasAssetsFolder: true,
  lastExport: { ok: true, count: 1, finishedAt: "2026-11-20T10:00:00.000Z" },
  exporting: false,
  ...over,
});

beforeEach(() => {
  const listeners = new Set<(u: AssetExportUpdate) => void>();
  api = installBridge({
    onAssetsExportUpdate: vi.fn((fn: (u: AssetExportUpdate) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }),
  });
  api.projectsList.mockResolvedValue([project()]);
  api.assetsFile.mockImplementation(async (_id: string, path: string) => ({
    path,
    mime: path.endsWith(".png") ? "image/png" : path.endsWith(".wav") ? "audio/wav" : "model/gltf-binary",
    sizeBytes: 4,
    bytes: new Uint8Array([1, 2, 3, 4]),
  }));
  push = (u) => act(() => listeners.forEach((fn) => fn(u)));
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:fake/${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => cleanup());

async function open(idx: AssetIndex | (() => AssetIndex) = index()): Promise<void> {
  api.assetsIndex.mockImplementation(async () => (typeof idx === "function" ? idx() : idx));
  render(<Shell initialView="assets" />);
  await screen.findByRole("heading", { name: "Art and models" });
  await act(async () => {});
}

const areas = (): HTMLElement => screen.getByRole("complementary", { name: "Parts of the game" });
const list = (): HTMLElement => screen.getByTestId("asset-list");
const rowNames = (): string[] => within(list()).queryAllByRole("button").map((b) => b.querySelector("b")!.textContent!);

describe("Assets view", () => {
  it("lists areas with counts, and filters by area, kind and name", async () => {
    await open();
    expect(api.assetsIndex).toHaveBeenCalledWith("p1");
    const area = (name: string) => within(areas()).getByRole("button", { name: new RegExp(`^${name}`) });
    expect(area("Everything").textContent).toBe("Everything6");
    expect(area("Enemies").textContent).toBe("Enemies2");
    expect(area("Materials").textContent).toBe("Materials2");
    // exported models come first
    expect(rowNames()[0]).toBe("Frog Boss");

    fireEvent.click(area("Enemies"));
    expect(rowNames()).toEqual(["Frog Boss", "frog"]);
    expect(within(list()).getByText("Enemies · 2 assets")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Images" }));
    expect(rowNames()).toEqual(["frog"]);
    expect(area("Materials").textContent).toBe("Materials0");

    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.click(area("Everything"));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter by name" }), { target: { value: "wat" } });
    expect(rowNames()).toEqual(["Water"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter by name" }), { target: { value: "zzz" } });
    expect(screen.getByText("Nothing here matches.")).toBeTruthy();
  });

  it("opens an image in the 2D viewer with zoom", async () => {
    await open();
    fireEvent.click(screen.getByTestId("asset-Assets/_Project/Art/Enemies/frog.png"));
    await act(async () => {});
    expect(api.assetsFile).toHaveBeenCalledWith("p1", "Assets/_Project/Art/Enemies/frog.png");
    const viewer = screen.getByTestId("viewer");
    const img = within(viewer).getByRole("img", { name: "frog" }) as HTMLImageElement;
    expect(img.src).toMatch(/^blob:fake\//);
    expect(within(viewer).getByText("Assets/_Project/Art/Enemies/frog.png")).toBeTruthy();
    expect(within(viewer).getByText("Sprite · .png")).toBeTruthy();
    fireEvent.click(within(viewer).getByRole("button", { name: "Zoom in" }));
    expect(within(viewer).getByLabelText("Zoom level").textContent).toBe("125%");
    fireEvent.click(within(viewer).getByRole("button", { name: "Reset view" }));
    expect(within(viewer).getByLabelText("Zoom level").textContent).toBe("100%");
  });

  it("shows a material's swatch, colour and texture", async () => {
    await open();
    fireEvent.click(screen.getByTestId("asset-Assets/_Project/Materials/Grass.mat"));
    await act(async () => {});
    const viewer = screen.getByTestId("viewer");
    const swatch = within(viewer).getByTestId("material-swatch");
    expect(swatch.style.background).toMatch(/#33aa55|rgb\(51, 170, 85\)/);
    expect(within(viewer).getByText("#33aa55")).toBeTruthy();
    expect(within(viewer).getAllByText("Assets/_Project/Art/Enemies/frog.png").length).toBeGreaterThan(0);
    expect(within(swatch).getByRole("img", { name: "Texture of Grass" })).toBeTruthy();
    // the list thumbnail is a swatch too
    const row = screen.getByTestId("asset-Assets/_Project/Materials/Water.mat");
    expect((row.querySelector(".thumb.swatch") as HTMLElement).style.background).toMatch(/#2266cc|rgb\(34, 102, 204\)/);
  });

  it("opens an exported model in the 3D viewer with its info", async () => {
    await open();
    fireEvent.click(screen.getByTestId("asset-export/Enemies-Frog Boss.glb"));
    // The viewer is lazy-loaded: allow for a busy machine.
    const model = await screen.findByTestId("model-viewer", {}, { timeout: 10_000 });
    expect(model.textContent).toBe("3D Frog Boss .glb (4 bytes)");
    const viewer = screen.getByTestId("viewer");
    expect(within(viewer).getByText("1,200")).toBeTruthy();
    expect(within(viewer).getByText("3")).toBeTruthy();
    expect(within(viewer).getByText("Built in code, exported from Unity")).toBeTruthy();
    expect(URL.createObjectURL).not.toHaveBeenCalledWith(expect.objectContaining({ type: "model/gltf-binary" }));
  });

  it("plays sounds, and explains what can't be previewed", async () => {
    await open();
    fireEvent.click(screen.getByTestId("asset-Assets/Audio/hit.wav"));
    await act(async () => {});
    expect((screen.getByLabelText("Play hit") as HTMLAudioElement).src).toMatch(/^blob:fake\//);
    fireEvent.click(screen.getByTestId("asset-Assets/Scenes/Level1.unity"));
    await act(async () => {});
    expect(screen.getByText("Scenes show up as models after you export them.")).toBeTruthy();
  });

  it("says when a file is too big to preview", async () => {
    await open();
    api.assetsFile.mockResolvedValueOnce({ path: "x", mime: "image/png", sizeBytes: 60 * 1024 * 1024, tooLarge: true });
    fireEvent.click(screen.getByTestId("asset-Assets/_Project/Art/Enemies/frog.png"));
    await act(async () => {});
    expect(screen.getByText("This file is too big to preview (60.0 MB).")).toBeTruthy();
  });
});

describe("export banner", () => {
  it("asks to export when there's no export yet, shows live stages, then refreshes the list", async () => {
    let exported = false;
    await open(() =>
      exported ? index() : index({ assets: ASSETS.filter((a) => a.source !== "export"), lastExport: null }),
    );
    const banner = screen.getByTestId("export-banner");
    expect(within(banner).getByText(EXPORT_PROMPT)).toBeTruthy();
    expect(rowNames()).not.toContain("Frog Boss");

    let finish!: (r: AssetExportResult) => void;
    api.assetsExport.mockImplementation(() => new Promise((r) => (finish = r)));
    fireEvent.click(within(banner).getByRole("button", { name: "Export models" }));
    expect(api.assetsExport).toHaveBeenCalledWith("p1");
    expect((within(banner).getByRole("button", { name: "Export models" }) as HTMLButtonElement).disabled).toBe(true);

    push({ projectId: "p1", stage: "Getting the project ready…" });
    expect(within(banner).getByRole("status").textContent).toBe("Getting the project ready…");
    push({ projectId: "other", stage: "Not ours" });
    push({ projectId: "p1", stage: "Exporting models…" });
    expect(within(banner).getByRole("status").textContent).toBe("Exporting models…");

    exported = true;
    const done = { ok: true, count: 1, finishedAt: "2026-11-20T12:00:00.000Z", logPath: "C:\\x\\unity-export.log" };
    push({ projectId: "p1", done });
    await act(async () => finish(done));
    expect(rowNames()).toContain("Frog Boss");
    expect(within(banner).queryByText(EXPORT_PROMPT)).toBeNull();
    expect(within(banner).getByText(/Last export .* · 1 model$/)).toBeTruthy();
    expect(within(banner).getByRole("button", { name: "Export again" })).toBeTruthy();
  });

  it("shows a failed export in plain words with its log", async () => {
    await open(index({ lastExport: null, assets: ASSETS.filter((a) => a.source !== "export") }));
    api.assetsExport.mockResolvedValue({ ok: false, count: 0, error: "Unity 6000.0.23f1 isn't installed.", logPath: "C:\\x\\log.txt" });
    fireEvent.click(screen.getByRole("button", { name: "Export models" }));
    await act(async () => {});
    const alert = within(screen.getByTestId("export-banner")).getByRole("alert");
    expect(alert.textContent).toBe("The export didn't work. Unity 6000.0.23f1 isn't installed. Log: C:\\x\\log.txt");
  });

  it("shows a running export when the view opens mid-export", async () => {
    await open(index({ exporting: true }));
    expect(within(screen.getByTestId("export-banner")).getByRole("status").textContent).toBe("Starting the export…");
  });
});

describe("empty states", () => {
  it("explains a project with no Assets folder", async () => {
    await open(index({ assets: [], areas: [], hasAssetsFolder: false, lastExport: null }));
    expect(screen.getByText("No Assets folder")).toBeTruthy();
    expect(screen.getByText("D:\\games\\tide-pool\\Assets")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export models" })).toBeTruthy();
  });

  it("explains a project with nothing found", async () => {
    await open(index({ assets: [], areas: [], lastExport: null }));
    expect(screen.getByText("No art found yet")).toBeTruthy();
  });

  it("shows a load error", async () => {
    api.assetsIndex.mockRejectedValue(new Error("Error invoking remote method 'assets:index': Error: Project p1 not found."));
    render(<Shell initialView="assets" />);
    await screen.findByRole("heading", { name: "Art and models" });
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load the assets. Project p1 not found.");
  });

  it("hides the export banner for projects that aren't Unity", async () => {
    api.projectsList.mockResolvedValue([project({ engine: "unknown" as "unity" })]);
    await open();
    expect(screen.queryByTestId("export-banner")).toBeNull();
  });
});

describe("filters", () => {
  it("sorts, filters and counts", () => {
    expect(visibleAssets(ASSETS, ALL_AREAS, "materials", "").map((a) => a.name)).toEqual(["Grass", "Water"]);
    expect(visibleAssets(ASSETS, "Enemies", "all", "boss").map((a) => a.name)).toEqual(["Frog Boss"]);
    expect(Object.fromEntries(areaCounts(ASSETS, "audio", ""))).toEqual({ Audio: 1 });
    expect(kindLine(ASSETS[5])).toBe("Model · built in code");
    expect(kindLine(ASSETS[0])).toBe("Sprite · .png");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});

// unity-sturdy: .asset ScriptableObjects are hidden behind a remembered "Show data files" toggle.
describe("data files", () => {
  const DATA = [
    ...ASSETS,
    asset({ path: "Assets/_Project/Data/Level1Config.asset", area: "Data" }),
    asset({ path: "Assets/_Project/Enemies/FrogStats.asset", area: "Enemies" }),
  ];
  const dataIndex = (): AssetIndex => index({ assets: DATA, areas: ["Audio", "Data", "Enemies", "Materials", "Scenes"] });
  const toggle = (): HTMLInputElement => screen.getByRole("checkbox", { name: /Show data files/ }) as HTMLInputElement;
  beforeEach(() => window.localStorage.clear());

  it("hides data files by default, shows them (searchable) when asked, and remembers the choice", async () => {
    await open(dataIndex());
    const area = (name: string) => within(areas()).getByRole("button", { name: new RegExp(`^${name}`) });
    expect(rowNames()).not.toContain("Level1Config");
    expect(rowNames()).not.toContain("FrogStats");
    expect(area("Everything").textContent).toBe("Everything6");
    expect(area("Data").textContent).toBe("Data0");
    expect(toggle().checked).toBe(false);
    expect(toggle().parentElement!.textContent).toBe("Show data files (2)");

    fireEvent.click(toggle());
    expect(toggle().checked).toBe(true);
    expect(rowNames()).toEqual(expect.arrayContaining(["Level1Config", "FrogStats"]));
    expect(area("Everything").textContent).toBe("Everything8");
    expect(area("Data").textContent).toBe("Data1");
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter by name" }), { target: { value: "frogst" } });
    expect(rowNames()).toEqual(["FrogStats"]);
    expect(within(list()).getByText("Data file · .asset")).toBeTruthy();

    // Remembered: a fresh view starts with them shown.
    cleanup();
    await open(dataIndex());
    expect(toggle().checked).toBe(true);
    expect(rowNames()).toContain("Level1Config");
    fireEvent.click(toggle());
    expect(rowNames()).not.toContain("Level1Config");
    cleanup();
    await open(dataIndex());
    expect(toggle().checked).toBe(false);
  });

  it("has no toggle when the project has no data files", async () => {
    await open();
    expect(screen.queryByRole("checkbox", { name: /Show data files/ })).toBeNull();
  });

  it("filters: data files only count when shown; exported models never are data files", () => {
    expect(visibleAssets(DATA, ALL_AREAS, "all", "", false).map((a) => a.ext)).not.toContain("asset");
    expect(visibleAssets(DATA, ALL_AREAS, "all", "stats", true).map((a) => a.name)).toEqual(["FrogStats"]);
    expect(visibleAssets(DATA, ALL_AREAS, "all", "stats").map((a) => a.name)).toEqual(["FrogStats"]); // old callers: shown
    expect(Object.fromEntries(areaCounts(DATA, "all", "", false))).toMatchObject({ Enemies: 2 });
    expect(Object.fromEntries(areaCounts(DATA, "all", "", true))).toMatchObject({ Enemies: 3, Data: 1 });
    expect(kindLine(DATA.at(-1)!)).toBe("Data file · .asset");
  });
});

describe("export note", () => {
  it("shows the plain note when Greenlight had to close Unity after the export", async () => {
    await open(index({ lastExport: { ok: true, count: 2, finishedAt: "2026-11-20T10:00:00.000Z", note: "Unity finished but didn't close; Greenlight closed it." } }));
    expect(within(screen.getByTestId("export-banner")).getByText(/Last export/).textContent).toMatch(
      /· 2 models · Unity finished but didn't close; Greenlight closed it\.$/,
    );
  });
});
