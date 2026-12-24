// @vitest-environment jsdom
// usage-plus: the "Count cache reads" toggle, the pause near the line, and cost per wave and per task.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageReport, UsageSummary, UsageTotals } from "@shared/wave8";
import type { UsagePauseState, WaveUsage } from "@shared/wave9";
import { installBridge, project, wave, worker, zeroUsage, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { StatusBar } from "../../shell/StatusBar";
import UsageView from ".";
import { CACHE_READS_KEY, counted, storedCountCacheReads } from "./basis";

let api: MockBridge;
const NOW = new Date("2026-11-20T12:00:00").getTime();

/** 1M fresh tokens plus `cacheRead` cache reads. */
const t = (cacheRead: number, costUsd = 0, messages = 1): UsageTotals => ({ ...zeroUsage(), input: 600_000, output: 400_000, cacheRead, total: 1_000_000 + cacheRead, costUsd, messages });

function summary(over: Partial<UsageSummary> = {}): UsageSummary {
  return {
    scannedAt: new Date(NOW).toISOString(),
    plan: "max5",
    window: { start: new Date(NOW - 3600_000).toISOString(), end: new Date(NOW + 72 * 60_000 + 30_000).toISOString(), active: true, totals: t(9_000_000), greenlight: t(4_000_000) },
    recentWindows: [],
    week: { start: new Date(NOW - 7 * 86400_000).toISOString(), end: new Date(NOW).toISOString(), totals: t(19_000_000), greenlight: t(0) },
    today: t(4_000_000),
    burnPerHour: 0,
    warnings: [],
    ...over,
  };
}

function report(): UsageReport {
  return {
    range: "7d",
    totals: t(9_000_000),
    greenlight: t(0),
    outside: t(9_000_000),
    days: [{ key: "2026-11-20", label: "Nov 20", totals: t(9_000_000), byModel: { "claude-opus-5-5": t(9_000_000) } }],
    byProject: [{ key: "p1", label: "Tide Pool", totals: t(2_000_000, 3) }],
    byKind: [{ key: "worker", label: "worker", totals: t(2_000_000) }],
    byModel: [{ key: "claude-opus-5-5", label: "claude-opus-5-5", totals: t(9_000_000) }],
  };
}

const SETTINGS = { plan: "max5" as const, windowWarnTokens: null, weekWarnTokens: null, weeklyReset: null, includeOutside: true };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  window.localStorage.clear();
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.usageSummary.mockResolvedValue(summary());
  api.usageReport.mockResolvedValue(report());
  api.usageSettingsGet.mockResolvedValue({ ...SETTINGS });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const renderView = async (): Promise<void> => {
  render(<UsageView />);
  await screen.findByTestId("usage-window");
  await act(async () => {});
};

describe("Count cache reads", () => {
  it("counts without cache reads by default, on every card, chart and breakdown", async () => {
    expect(counted(t(5), false)).toBe(1_000_000);
    expect(counted(t(5), true)).toBe(1_000_005);
    await renderView();
    const box = screen.getByTestId("usage-cache-reads") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.closest("label")!.getAttribute("title")).toMatch(/Off by default/);
    expect(screen.getByTestId("usage-window").textContent).toContain("1M");
    expect(screen.getByTestId("usage-week").textContent).toContain("1M");
    expect(screen.getByTestId("usage-today").textContent).toContain("1M");
    expect(screen.getByTestId("usage-day-2026-11-20").getAttribute("aria-label")).toBe("Nov 20: 1M tokens");
    expect(screen.getByTestId("usage-projects").textContent).toContain("1M");
    expect(screen.getByTestId("usage-kinds").textContent).toContain("1M");
    expect(api.usageSettingsSave).not.toHaveBeenCalled(); // settings already match (off)
  });

  it("turning it on counts everything, is remembered on this machine and goes to the settings", async () => {
    await renderView();
    fireEvent.click(screen.getByTestId("usage-cache-reads"));
    await act(async () => {});
    expect(screen.getByTestId("usage-window").textContent).toContain("10M");
    expect(screen.getByTestId("usage-week").textContent).toContain("20M");
    expect(window.localStorage.getItem(CACHE_READS_KEY)).toBe("true");
    expect(storedCountCacheReads()).toBe(true);
    await waitFor(() => expect(api.usageSettingsSave).toHaveBeenCalledWith(expect.objectContaining({ countCacheReads: true })));

    // A new visit reads the remembered choice.
    cleanup();
    await renderView();
    expect((screen.getByTestId("usage-cache-reads") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId("usage-window").textContent).toContain("10M");
  });

  it("brings the settings in line with this machine's choice", async () => {
    window.localStorage.setItem(CACHE_READS_KEY, "true");
    await renderView();
    await waitFor(() => expect(api.usageSettingsSave).toHaveBeenCalledWith({ ...SETTINGS, countCacheReads: true }));
  });
});

describe("pause near the line", () => {
  const paused: UsagePauseState = { paused: true, resetsAt: new Date(NOW + 72 * 60_000 + 30_000).toISOString(), usedTokens: 9e6, limitTokens: 1e7, percent: 90 };
  const data = { engine: { text: "Unity", tone: "ok" as const }, workersRunning: 0, usage: null, git: { text: "clean", tone: "ok" as const }, note: "" };

  it("plan settings: the pause is off by default, at 90 %, and saves", async () => {
    await renderView();
    fireEvent.click(screen.getByRole("button", { name: "Max 5x" }));
    const box = (await screen.findByText(/Don't start new workers/)).closest("label")!.querySelector("input[type=checkbox]") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect((screen.getByLabelText("Percent of my warning line") as HTMLInputElement).value).toBe("90");
    fireEvent.click(box);
    fireEvent.change(screen.getByLabelText("Percent of my warning line"), { target: { value: "75" } });
    expect(screen.getByText(/Set a 5-hour window warning above/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.usageSettingsSave).toHaveBeenCalledWith(expect.objectContaining({ pauseNearLine: true, pausePercent: 75 })));
  });

  it("status bar chip shows new workers are paused, and updates when it ends", async () => {
    let push!: (s: UsagePauseState) => void;
    api.usagePause.mockResolvedValue(paused);
    api.onUsagePause.mockImplementation((fn: (s: UsagePauseState) => void) => {
      push = fn;
      return () => {};
    });
    render(<StatusBar data={data} />);
    const chip = await screen.findByTestId("usage-status-chip");
    expect(chip.textContent).toBe("Usage: new workers paused");
    expect(chip.getAttribute("title")).toBe("Waiting: your usage is near your 5-hour line. Resets in 1 h 12 min.");
    await act(async () => push({ paused: false }));
    expect(screen.queryByTestId("usage-status-chip")).toBeNull();
  });

  it("the Workers view explains the pause", async () => {
    api.usagePause.mockResolvedValue(paused);
    render(<Shell initialView="workers" />);
    const note = await screen.findByTestId("usage-pause-note");
    expect(note.textContent).toContain("Waiting: your usage is near your 5-hour line. Resets in 1 h 12 min.");
    expect(note.textContent).toContain("Running workers keep going.");
  });

  it("no note when nothing is paused", async () => {
    render(<Shell initialView="workers" />);
    await screen.findByRole("heading", { name: "Workers" });
    await act(async () => {});
    expect(screen.queryByTestId("usage-pause-note")).toBeNull();
  });
});

describe("cost per wave and per task", () => {
  const usage: WaveUsage = {
    projectId: "p1",
    waveN: 2,
    totals: t(5_000_000, 4.2),
    runs: [
      { key: "worker:7", label: "frog-boss", kind: "worker", workerId: 7, totals: t(0, 1.5) },
      { key: "planning:Plan wave 2", label: "Plan wave 2", kind: "planning", totals: t(0, 0.4) },
    ],
  };

  it("History shows each shipped wave's tokens and cost, and each task's", async () => {
    api.wavesList.mockResolvedValue([wave({ n: 2, status: "shipped", shippedAt: "2026-11-19T10:00:00.000Z", designText: "Frogs" })]);
    api.workersList.mockResolvedValue([worker({ id: 7, slug: "frog-boss", waveN: 2, state: "merged" }), worker({ id: 8, slug: "no-usage", waveN: 2, state: "merged" })]);
    api.usageForWave.mockResolvedValue(usage);
    render(<Shell initialView="history" />);
    expect((await screen.findByTestId("history-cost-2")).textContent).toBe("1M tokens · $4.20");
    expect(api.usageForWave).toHaveBeenCalledWith("p1", 2);
    expect((await screen.findByTestId("history-task-cost-7")).textContent).toBe("1M tokens · $1.50");
    expect(screen.queryByTestId("history-task-cost-8")).toBeNull();
  });

  it("the Design header shows the wave's cost once it has run, counting cache reads when chosen", async () => {
    window.localStorage.setItem(CACHE_READS_KEY, "true");
    api.wavesList.mockResolvedValue([wave({ n: 2, status: "running", designText: "Frogs" })]);
    api.usageForWave.mockResolvedValue(usage);
    render(<Shell initialView="doc" />);
    expect((await screen.findByTestId("wave-cost-2")).textContent).toBe("6M tokens · $4.20");
  });

  it("nothing in the Design header for a draft", async () => {
    api.wavesList.mockResolvedValue([wave({ n: 1, status: "draft" })]);
    render(<Shell initialView="doc" />);
    await screen.findByRole("heading", { name: "Wave 1" });
    await act(async () => {});
    expect(screen.queryByTestId("wave-cost-1")).toBeNull();
    expect(api.usageForWave).not.toHaveBeenCalled();
  });
});
