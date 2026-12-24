// @vitest-environment jsdom
// The Mac's wording and hidden features. The Windows side is covered by each view's own tests (platform "win32").
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UNITY_ON_MAC_NOTE, UPDATE_INSTALL_MAC_NOTE, UPDATE_OPENED_MAC_NOTE, noMacDownload } from "@shared/wave16";
import type { UpdateDownloadState } from "@shared/wave12";
import { Shell } from "../shell/Shell";
import type { ViewId } from "../shell/views";
import { NewProjectDialog } from "../views/newProject";
import { installBridge, project, type MockBridge } from "./mockBridge";

const WINDOWS_ONLY = /powershell|winget|git for windows|start menu|windows|\bPC\b/i;
let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  api.appInfo.mockResolvedValue({ name: "Loomwork", version: "0.9.9", platform: "darwin" });
  api.projectsList.mockResolvedValue([project()]);
  api.crashHistory.mockResolvedValue({ systemCrashes: 3, unexpectedExits: 3, showBanner: true, records: [] });
});
afterEach(() => cleanup());

const open = async (view: ViewId): Promise<void> => {
  render(<Shell initialView={view} />);
  await act(async () => {});
  await act(async () => {});
};

describe("on a Mac", () => {
  it("Settings: no Windows wording, Unity settings or crash history", async () => {
    await open("settings");
    const text = (await screen.findByTestId("claude-card")).closest("section")!.textContent!.replace(/claude\.exe|C:\\\S+/g, "");
    expect(text).not.toMatch(WINDOWS_ONLY);
    expect(screen.getByRole("option", { name: "Match macOS" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Theme: Match macOS/ })).toBeTruthy();
    expect(screen.getByTestId("github-hint").textContent).toContain("brew install gh");
    expect(within(screen.getByTestId("unity-settings")).getByText(UNITY_ON_MAC_NOTE)).toBeTruthy();
    expect(screen.queryByLabelText("Unity runs at once")).toBeNull();
    expect(screen.queryByTestId("crash-history-line")).toBeNull();
  });

  it("Workers: no crash banner", async () => {
    await open("workers");
    expect(screen.queryByTestId("crash-banner")).toBeNull();
  });

  it("Builds and Assets: a note instead of Unity buttons", async () => {
    await open("builds");
    expect(screen.getAllByText(UNITY_ON_MAC_NOTE).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Build now" })).toBeNull();
    expect((screen.getByRole("button", { name: "Play latest build" }) as HTMLButtonElement).title).toBe(UNITY_ON_MAC_NOTE);
    cleanup();
    await open("assets");
    expect(screen.getByText(UNITY_ON_MAC_NOTE)).toBeTruthy();
    expect(screen.queryByTestId("export-banner")).toBeNull();
  });

  it("New project: says Unity isn't supported and can't be submitted", async () => {
    render(<NewProjectDialog onClose={() => {}} onOpenProject={() => {}} />);
    expect(await screen.findByText(UNITY_ON_MAC_NOTE)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Create" }) as HTMLButtonElement).disabled).toBe(true);
  });

  const dl = (over: Partial<UpdateDownloadState>): UpdateDownloadState => ({ phase: "idle", version: "0.9.9", startedAt: null, file: null, sizeBytes: null, error: null, ...over });
  const update = { current: "0.9.8", latest: "0.9.9", latestTag: "v0.9.9", available: true, dismissed: false, checkedAt: "2026-12-24T12:00:00.000Z", checking: false, error: null, releaseUrl: "https://example.invalid" };

  it("Updates: a release without a Mac download is a note, not a failure", async () => {
    api.updatesState.mockResolvedValue(update);
    api.updatesDownloadState.mockResolvedValue(dl({ error: noMacDownload("0.9.9") }));
    await open("settings");
    const card = screen.getByTestId("updates-card");
    expect(within(card).getByTestId("updates-download-note").textContent).toBe("There's no Mac download for 0.9.9 yet.");
    expect(within(card).getByText("Download")).toBeTruthy();
    expect(within(card).queryByText("Try again")).toBeNull();
  });

  it("Updates: Install opens the download and then says what to do", async () => {
    api.updatesState.mockResolvedValue(update);
    api.updatesDownloadState.mockResolvedValue(dl({ phase: "downloaded", file: "/tmp/Loomwork-0.9.9-mac-arm64.dmg", sizeBytes: 1 }));
    await open("settings");
    await act(async () => void fireEvent.click(within(screen.getByTestId("updates-card")).getByText("Install now")));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(UPDATE_INSTALL_MAC_NOTE)).toBeTruthy();
    await act(async () => void fireEvent.click(within(dialog).getByText("Open the download")));
    expect(api.updatesInstall).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByText(UPDATE_OPENED_MAC_NOTE)).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Close"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
