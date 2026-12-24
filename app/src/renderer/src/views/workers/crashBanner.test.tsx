// @vitest-environment jsdom
// crash-history: the restarts banner on Workers and the line in Settings.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;
const summary = (systemCrashes: number, unexpectedExits = 0, showBanner = systemCrashes >= 2) => ({ systemCrashes, unexpectedExits, showBanner, records: [] });

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

async function workersView() {
  render(<Shell initialView="workers" />);
  await act(async () => {});
}

describe("crash banner", () => {
  it("is hidden with fewer than 2 system crashes", async () => {
    api.crashHistory.mockResolvedValue(summary(1));
    await workersView();
    expect(screen.queryByTestId("crash-banner")).toBeNull();
  });

  it("shows the calm message with 2 or more", async () => {
    api.crashHistory.mockResolvedValue(summary(3));
    await workersView();
    const b = await screen.findByTestId("crash-banner");
    expect(b.textContent).toContain(
      "Your PC restarted unexpectedly 3 times in the last 7 days while Loomwork was busy. That usually means the PC is unstable under heavy load (often memory or overclock settings). Running fewer things at once can help.",
    );
  });

  it("Use lighter limits lists the changes first, then saves through the settings APIs", async () => {
    api.crashHistory.mockResolvedValue(summary(2));
    await workersView();
    const b = await screen.findByTestId("crash-banner");
    await act(async () => fireEvent.click(within(b).getByText("Use lighter limits")));
    const confirm = within(b).getByTestId("crash-banner-confirm");
    expect(confirm.textContent).toContain("Maximum workers at once: 4 → 2");
    expect(confirm.textContent).toContain("Unity runs at once: 2 → 1");
    expect(confirm.textContent).toContain("Second test copy: on → off");
    expect(api.workerLimitsSet).not.toHaveBeenCalled();
    expect(api.unitySettingsSave).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(within(b).getByText("Change them")));
    expect(api.workerLimitsSet).toHaveBeenCalledWith({ maxWorkers: 2, unityRuns: 1 });
    expect(api.unitySettingsSave).toHaveBeenCalledWith({ timeoutMinutes: { compile: null, tests: null, build: null }, parallelTests: false });
    expect(within(b).getByTestId("crash-banner-done")).toBeTruthy();
  });

  it("Cancel on the confirm changes nothing", async () => {
    api.crashHistory.mockResolvedValue(summary(2));
    await workersView();
    const b = await screen.findByTestId("crash-banner");
    await act(async () => fireEvent.click(within(b).getByText("Use lighter limits")));
    fireEvent.click(within(b).getByText("Cancel"));
    expect(within(b).queryByTestId("crash-banner-confirm")).toBeNull();
    expect(api.workerLimitsSet).not.toHaveBeenCalled();
    expect(api.unitySettingsSave).not.toHaveBeenCalled();
  });

  it("Dismiss asks main to hide it (for 7 days) and hides it", async () => {
    api.crashHistory.mockResolvedValue(summary(2));
    api.crashHistoryDismiss.mockResolvedValue(summary(2, 0, false));
    await workersView();
    const b = await screen.findByTestId("crash-banner");
    await act(async () => fireEvent.click(within(b).getByText("Dismiss")));
    expect(api.crashHistoryDismiss).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("crash-banner")).toBeNull();
  });
});

describe("Settings line", () => {
  it("says '1 unexpected restart this week' with one crash", async () => {
    api.crashHistory.mockResolvedValue(summary(1));
    render(<Shell initialView="settings" />);
    const line = await screen.findByTestId("crash-history-line");
    expect(line.textContent).toContain("1 unexpected restart this week.");
  });

  it("is absent with none", async () => {
    render(<Shell initialView="settings" />);
    await screen.findByTestId("worker-limits");
    await act(async () => {});
    expect(screen.queryByTestId("crash-history-line")).toBeNull();
  });
});
