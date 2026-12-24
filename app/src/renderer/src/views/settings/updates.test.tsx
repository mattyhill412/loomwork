// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UPDATE_CHECK_FAILED, type UpdateState } from "@shared/wave9";
import { UPDATE_INSTALL_CONFIRM, UPDATE_NEEDS_GH, type UpdateDownloadState } from "@shared/wave12";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;

const st = (over: Partial<UpdateState> = {}): UpdateState => ({
  current: "0.9.0",
  latest: "0.9.2",
  latestTag: "v0.9.2",
  available: true,
  dismissed: false,
  checkedAt: "2026-11-21T12:00:00.000Z",
  checking: false,
  error: null,
  releaseUrl: "https://github.com/mattyhill412/loomwork/releases/tag/v0.9.2",
  ...over,
});

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

const settle = async () => {
  await act(async () => {});
};

describe("update chip", () => {
  it("shows when a newer version is out and opens Settings", async () => {
    api.updatesState.mockResolvedValue(st());
    render(<Shell initialView="doc" />);
    const chip = await screen.findByTestId("update-chip");
    expect(chip.textContent).toContain("Update: 0.9.2");
    fireEvent.click(within(chip).getByText("Update: 0.9.2"));
    expect(await screen.findByTestId("updates-card")).toBeTruthy();
  });

  it("dismiss hides it for that version", async () => {
    api.updatesState.mockResolvedValue(st());
    api.updatesDismiss.mockResolvedValue(st({ dismissed: true }));
    render(<Shell initialView="doc" />);
    const chip = await screen.findByTestId("update-chip");
    await act(async () => {
      fireEvent.click(within(chip).getByLabelText("Hide the 0.9.2 update notice"));
    });
    expect(api.updatesDismiss).toHaveBeenCalledWith("v0.9.2");
    expect(screen.queryByTestId("update-chip")).toBeNull();
  });

  it("hidden when up to date, dismissed or the check failed", async () => {
    for (const s of [st({ available: false }), st({ dismissed: true }), st({ available: false, error: UPDATE_CHECK_FAILED })]) {
      api.updatesState.mockResolvedValue(s);
      render(<Shell initialView="doc" />);
      await settle();
      expect(screen.queryByTestId("update-chip")).toBeNull();
      cleanup();
    }
  });
});

describe("Updates card", () => {
  it("shows versions, carry-over note, Download and Check now", async () => {
    api.updatesState.mockResolvedValue(st());
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("updates-card");
    await settle();
    expect(within(card).getByTestId("updates-latest").textContent).toBe("0.9.2");
    expect(within(card).getByText("0.9.0")).toBeTruthy();
    expect(within(card).getByTestId("updates-available").textContent).toContain("Your projects and settings carry over.");
    expect(within(card).getByTestId("updates-checked").textContent).toMatch(/Nov 21, 2026/);
    fireEvent.click(within(card).getByText("What's new"));
    expect(api.updatesOpenRelease).toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(card).getByText("Download"));
    });
    expect(api.updatesDownload).toHaveBeenCalled();
    api.updatesCheck.mockResolvedValue(st({ latest: "0.9.3", latestTag: "v0.9.3" }));
    await act(async () => {
      fireEvent.click(within(card).getByText("Check now"));
    });
    expect(api.updatesCheck).toHaveBeenCalled();
    expect(within(card).getByTestId("updates-latest").textContent).toBe("0.9.3");
  });

  it("says when the check failed, with no Download", async () => {
    api.updatesState.mockResolvedValue(st({ latest: null, latestTag: null, available: false, error: UPDATE_CHECK_FAILED, releaseUrl: null }));
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("updates-card");
    await settle();
    expect(within(card).getByTestId("updates-error").textContent).toBe(UPDATE_CHECK_FAILED);
    expect(within(card).queryByText("Download")).toBeNull();
  });

  it("never checked yet", async () => {
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("updates-card");
    await settle();
    expect(within(card).getByTestId("updates-latest").textContent).toBe("Not checked yet");
    expect(within(card).getByTestId("updates-checked").textContent).toBe("Never");
  });
});

// ---------- update-download ----------

const dl = (over: Partial<UpdateDownloadState> = {}): UpdateDownloadState => ({ phase: "idle", version: null, startedAt: null, file: null, sizeBytes: null, error: null, ...over });
const done = dl({ phase: "downloaded", version: "0.9.2", file: "C:\Temp\greenlight-updates\Greenlight-Studio-Setup-0.9.2.exe", sizeBytes: 88 * 1024 * 1024 });

describe("update download", () => {
  it("card: Download shows a spinner with elapsed time, then the downloaded offer", async () => {
    api.updatesState.mockResolvedValue(st());
    let finish: (s: UpdateDownloadState) => void = () => {};
    api.updatesDownload.mockImplementation(() => new Promise((r) => (finish = r)));
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("updates-card");
    await settle();
    await act(async () => {
      fireEvent.click(within(card).getByText("Download"));
    });
    await act(async () => api.emitUpdatesDownload(dl({ phase: "downloading", version: "0.9.2", startedAt: new Date(Date.now() - 12_000).toISOString() })));
    expect(within(card).getByTestId("update-downloading").textContent).toMatch(/Downloading 0\.9\.2… 0:1[2-3]/);
    expect((within(card).getByText("Downloading…") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish(done));
    expect(within(card).getByTestId("updates-downloaded").textContent).toContain("Downloaded 0.9.2");
    expect(within(card).getByTestId("updates-downloaded").textContent).toContain("88 MB");
    fireEvent.click(within(card).getByText("Show in folder"));
    expect(api.updatesShowDownloaded).toHaveBeenCalled();
    fireEvent.click(within(card).getByText("Later"));
    expect(within(card).queryByText("Later")).toBeNull();
    expect(within(card).getByText("Install now")).toBeTruthy();
  });

  it("card: no gh shows the sign-in line", async () => {
    api.updatesState.mockResolvedValue(st());
    api.updatesDownloadState.mockResolvedValue(dl({ phase: "browser", version: "0.9.2", error: UPDATE_NEEDS_GH }));
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("updates-card");
    await settle();
    expect(within(card).getByTestId("updates-download-note").textContent).toBe(UPDATE_NEEDS_GH);
    expect(within(card).getByText("Download")).toBeTruthy();
  });

  it("card: a failed download says why and offers Try again", async () => {
    api.updatesState.mockResolvedValue(st());
    api.updatesDownloadState.mockResolvedValue(dl({ phase: "failed", version: "0.9.2", error: "The downloaded installer looks incomplete (0 MB). Try again." }));
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("updates-card");
    await settle();
    expect(within(card).getByTestId("updates-download-note").textContent).toContain("incomplete");
    expect(within(card).getByText("Try again")).toBeTruthy();
  });

  it("Install now asks first, warns about running workers, then installs", async () => {
    api.updatesState.mockResolvedValue(st());
    api.updatesDownloadState.mockResolvedValue(done);
    api.updatesInstallCheck.mockResolvedValue({ runningWorkers: 2 });
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("updates-card");
    await settle();
    await act(async () => {
      fireEvent.click(within(card).getByText("Install now"));
    });
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(UPDATE_INSTALL_CONFIRM)).toBeTruthy();
    expect(within(dialog).getByTestId("update-workers-warning").textContent).toBe("2 workers are running now. They will stop when Loomwork closes.");
    expect(api.updatesInstall).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByText("Close and install"));
    });
    expect(api.updatesInstall).toHaveBeenCalledTimes(1);
  });

  it("Install now: Cancel doesn't install, and no warning with no workers", async () => {
    api.updatesState.mockResolvedValue(st());
    api.updatesDownloadState.mockResolvedValue(done);
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("updates-card");
    await settle();
    await act(async () => {
      fireEvent.click(within(card).getByText("Install now"));
    });
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByTestId("update-workers-warning")).toBeNull();
    fireEvent.click(within(dialog).getByText("Cancel"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.updatesInstall).not.toHaveBeenCalled();
  });

  it("chip: Download, then Downloaded with Install now", async () => {
    api.updatesState.mockResolvedValue(st());
    render(<Shell initialView="doc" />);
    const chip = await screen.findByTestId("update-chip");
    await settle();
    await act(async () => {
      fireEvent.click(within(chip).getByText("Download"));
    });
    expect(api.updatesDownload).toHaveBeenCalled();
    await act(async () => api.emitUpdatesDownload(dl({ phase: "downloading", version: "0.9.2", startedAt: new Date().toISOString() })));
    expect(within(chip).getByTestId("update-downloading").textContent).toContain("Downloading 0.9.2");
    await act(async () => api.emitUpdatesDownload(done));
    expect(chip.textContent).toContain("Downloaded 0.9.2");
    await act(async () => {
      fireEvent.click(within(chip).getByText("Install now"));
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
