// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageReport, UsageSummary, UsageTotals, UsageWarningState } from "@shared/wave8";
import { installBridge, project, zeroUsage, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { StatusBar } from "../../shell/StatusBar";
import UsageView from ".";
import { formatDuration, formatMoney, formatTokens, modelLabel, parseTokens } from "./format";

let api: MockBridge;

const t = (total: number, costUsd = 0, extra: Partial<UsageTotals> = {}): UsageTotals => ({ ...zeroUsage(), total, costUsd, ...extra });

const NOW = new Date("2026-11-20T12:00:00").getTime();

function summary(over: Partial<UsageSummary> = {}): UsageSummary {
  return {
    scannedAt: new Date(NOW - 3 * 60_000).toISOString(),
    plan: "max5",
    recentWindows: [],
    week: { start: new Date("2026-11-16T09:00:00").toISOString(), end: new Date(NOW).toISOString(), totals: t(12_400_000, 41.5), greenlight: t(8_000_000) },
    today: t(2_100_000, 6.2, { messages: 42 }),
    burnPerHour: 900_000,
    warnings: [],
    ...over,
  };
}

const activeWindow = {
  start: new Date(NOW - (2 * 60 + 46) * 60_000).toISOString(),
  end: new Date(NOW + (2 * 60 + 14) * 60_000 + 30_000).toISOString(),
  active: true,
  totals: t(3_400_000),
  greenlight: t(1_200_000),
};

function report(range = "7d", over: Partial<UsageReport> = {}): UsageReport {
  return {
    range: range as UsageReport["range"],
    totals: t(10_000_000, 30),
    greenlight: t(6_200_000, 20),
    outside: t(3_800_000, 10),
    days: [
      { key: "2026-11-19", label: "Nov 19", totals: t(4_000_000, 12), byModel: { "claude-opus-5-5": t(3_000_000), "claude-haiku-5-5": t(1_000_000) } },
      { key: "2026-11-20", label: "Nov 20", totals: t(6_000_000, 18), byModel: { "claude-opus-5-5": t(6_000_000) } },
    ],
    byProject: [
      {
        key: "p1",
        label: "Sunny Farm",
        totals: t(5_000_000, 15),
        children: [{ key: "w3", label: "Wave 3", totals: t(4_000_000, 12), children: [{ key: "k1", label: "putting-green", totals: t(2_500_000, 7) }] }],
      },
      { key: "p2", label: "Asteroid Farm", totals: t(1_200_000, 5) },
    ],
    byKind: [
      { key: "worker", label: "worker", totals: t(4_000_000, 12) },
      { key: "other", label: "other", totals: t(3_800_000, 10) },
    ],
    byModel: [{ key: "claude-opus-5-5", label: "claude-opus-5-5", totals: t(9_000_000, 28) }],
    ...over,
  };
}

const warn = (id: "window" | "week", ratio: number, level: UsageWarningState["level"]): UsageWarningState => ({ id, ratio, level, limitTokens: 5_000_000, usedTokens: ratio * 5_000_000 });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.usageSummary.mockResolvedValue(summary());
  api.usageReport.mockImplementation(async (r: string) => report(r));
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

describe("formatting", () => {
  it("tokens, money and durations", () => {
    expect(formatTokens(842)).toBe("842");
    expect(formatTokens(1_234)).toBe("1.2K");
    expect(formatTokens(3_400_000)).toBe("3.4M");
    expect(formatTokens(999_999)).toBe("1M");
    expect(formatMoney(0.42)).toBe("$0.42");
    expect(formatMoney(12.4)).toBe("$12");
    expect(formatDuration((2 * 60 + 14) * 60_000)).toBe("2 h 14 min");
    expect(modelLabel("claude-opus-5-5")).toBe("Opus 5.5");
    expect(modelLabel("claude-3-5-haiku-20241022")).toBe("Haiku 3.5");
    expect(parseTokens("2.5M")).toBe(2_500_000);
    expect(parseTokens("abc")).toBeNull();
  });
});

describe("Usage view cards", () => {
  it("active window: tokens, reset countdown that ticks, burn rate and Loomwork share", async () => {
    api.usageSummary.mockResolvedValue(summary({ window: activeWindow }));
    await renderView();
    const card = screen.getByTestId("usage-window");
    expect(within(card).getByText("3.4M")).toBeTruthy();
    expect(within(card).getByText("Resets in 2 h 14 min")).toBeTruthy();
    expect(within(card).getByText(/900K\/h · Loomwork 1.2M/)).toBeTruthy();
    expect(within(card).queryByTestId("usage-warn-window")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(within(card).getByText("Resets in 2 h 13 min")).toBeTruthy();
    expect(screen.getByTestId("usage-checked").textContent).toMatch(/Last checked 4 min ago/);
  });

  it("idle window", async () => {
    await renderView();
    expect(within(screen.getByTestId("usage-window")).getByText("No active window. One starts with your next message.")).toBeTruthy();
  });

  it("warning bars for the window and the week", async () => {
    api.usageSummary.mockResolvedValue(summary({ window: activeWindow, warnings: [warn("window", 0.85, "near"), warn("week", 1.1, "over")] }));
    await renderView();
    const w = screen.getByTestId("usage-warn-window");
    expect(w.textContent).toMatch(/85 % of your 5M line/);
    expect(w.querySelector(".bar.warn")).toBeTruthy();
    expect(screen.getByTestId("usage-warn-week").querySelector(".bar.bad")).toBeTruthy();
  });

  it("week since the reset when one is set, otherwise the last 7 days", async () => {
    await renderView();
    expect(screen.getByTestId("usage-week").textContent).toMatch(/last 7 days/);
    cleanup();
    api.usageSettingsGet.mockResolvedValue({ plan: "max5", windowWarnTokens: null, weekWarnTokens: null, weeklyReset: { day: 1, time: "09:00" }, includeOutside: true });
    await renderView();
    expect(screen.getByTestId("usage-week").textContent).toMatch(/since Mon 9:00/);
  });

  it("cost card: API-equivalent value on a subscription, Cost on the API plan", async () => {
    await renderView();
    const c = screen.getByTestId("usage-cost");
    expect(c.textContent).toMatch(/API-equivalent value/);
    expect(c.getAttribute("title")).toMatch(/not a bill/);
    expect(c.textContent).toMatch(/\$42/);
    cleanup();
    api.usageSummary.mockResolvedValue(summary({ plan: "api" }));
    await renderView();
    expect(screen.getByTestId("usage-cost").textContent).toMatch(/^Cost/);
  });

  it("shows the note and the Loomwork split", async () => {
    await renderView();
    expect(screen.getByText(/Your plan's exact limits aren't published/)).toBeTruthy();
    expect(screen.getByTestId("usage-split").textContent).toMatch(/Loomwork 62 % · Claude Code outside Loomwork 38 %/);
  });
});

describe("Refresh", () => {
  it("calls usageRescan, shows busy, then updates the summary and report", async () => {
    await renderView();
    let resolve!: (s: UsageSummary) => void;
    api.usageRescan.mockReturnValue(new Promise((r) => (resolve = r)));
    api.usageReport.mockClear();
    const btn = screen.getByRole("button", { name: /Refresh/ });
    fireEvent.click(btn);
    expect(api.usageRescan).toHaveBeenCalled();
    expect((screen.getByRole("button", { name: /Refreshing/ }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => resolve(summary({ today: t(7_700_000, 1, { messages: 3 }) })));
    expect(within(screen.getByTestId("usage-today")).getByText("7.7M")).toBeTruthy();
    expect(api.usageReport).toHaveBeenCalledWith("7d");
    expect((screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows a plain error when it fails", async () => {
    await renderView();
    api.usageRescan.mockRejectedValue(new Error("Error invoking remote method 'usage:rescan': Error: logs folder is locked"));
    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't refresh. logs folder is locked.");
  });
});

describe("report", () => {
  it("range picker calls usageReport", async () => {
    await renderView();
    expect(api.usageReport).toHaveBeenCalledWith("7d");
    fireEvent.click(screen.getByRole("button", { name: "30 days" }));
    expect(api.usageReport).toHaveBeenCalledWith("30d");
    await act(async () => {});
    expect(screen.getByRole("button", { name: "30 days" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("chart renders stacked bars and the hover", async () => {
    await renderView();
    const day = screen.getByTestId("usage-day-2026-11-19");
    expect(day.querySelectorAll("rect:not(.usage-hit)")).toHaveLength(2);
    expect(screen.getByTestId("usage-day-2026-11-20").querySelectorAll("rect:not(.usage-hit)")).toHaveLength(1);
    expect(screen.queryByTestId("usage-tip")).toBeNull();
    fireEvent.mouseEnter(day);
    const tip = screen.getByTestId("usage-tip");
    expect(tip.textContent).toMatch(/Nov 19/);
    expect(tip.textContent).toMatch(/4M · \$12/);
    expect(tip.textContent).toMatch(/Opus 5.5\s*3M/);
    expect(tip.textContent).toMatch(/Haiku 5.5\s*1M/);
  });

  it("project tree expands, and sorts by column", async () => {
    await renderView();
    const tree = screen.getByTestId("usage-projects");
    expect(within(tree).queryByText("Wave 3")).toBeNull();
    fireEvent.click(within(tree).getByRole("button", { name: "Expand Sunny Farm" }));
    expect(within(tree).getByText("Wave 3")).toBeTruthy();
    fireEvent.click(within(tree).getByRole("button", { name: "Expand Wave 3" }));
    expect(within(tree).getByText("putting-green")).toBeTruthy();
    const names = (): string[] => within(tree).getAllByRole("row").slice(1).map((r) => r.querySelector("td")!.textContent!.replace(/[▸▾]/g, ""));
    expect(names()[0]).toBe("Sunny Farm");
    fireEvent.click(within(tree).getByRole("button", { name: /^Project/ }));
    expect(names()[0]).toBe("Asteroid Farm");
  });

  it("friendly kind and model labels", async () => {
    await renderView();
    expect(within(screen.getByTestId("usage-kinds")).getByText("Workers")).toBeTruthy();
    expect(within(screen.getByTestId("usage-kinds")).getByText("Outside Loomwork")).toBeTruthy();
    expect(within(screen.getByTestId("usage-models")).getByText("Opus 5.5")).toBeTruthy();
  });

  it("re-requests the report (throttled) when an update is pushed", async () => {
    let push!: (s: UsageSummary) => void;
    api.onUsageUpdate.mockImplementation((fn: (s: UsageSummary) => void) => {
      push = fn;
      return () => {};
    });
    await renderView();
    api.usageReport.mockClear();
    await act(async () => {
      push(summary({ today: t(9_900_000) }));
      push(summary({ today: t(9_900_000) }));
      vi.advanceTimersByTime(10);
    });
    expect(within(screen.getByTestId("usage-today")).getByText("9.9M")).toBeTruthy();
    expect(api.usageReport).toHaveBeenCalledTimes(1);
  });
});

describe("missing logs", () => {
  it("names the folder and still shows Loomwork's counts", async () => {
    api.usageSummary.mockResolvedValue(summary({ logsMissing: true, logsDir: "C:\\Users\\me\\.claude\\projects" }));
    await renderView();
    const m = screen.getByTestId("usage-missing");
    expect(m.textContent).toMatch(/C:\\Users\\me\\.claude\\projects/);
    expect(m.textContent).toMatch(/Loomwork's own counts still show below/);
    expect(screen.getByTestId("usage-projects")).toBeTruthy();
  });
});

describe("plan settings", () => {
  it("plan chip opens the modal and saves a round-trip", async () => {
    api.usageSettingsGet.mockResolvedValue({ plan: "max5", windowWarnTokens: null, weekWarnTokens: null, weeklyReset: null, includeOutside: true });
    await renderView();
    fireEvent.click(screen.getByRole("button", { name: "Max 5x" }));
    const dlg = await screen.findByRole("dialog");
    await within(dlg).findByLabelText("Your plan");
    fireEvent.change(within(dlg).getByLabelText("Your plan"), { target: { value: "max20" } });
    fireEvent.click(within(dlg).getAllByRole("button", { name: "5M" })[0]!);
    fireEvent.change(within(dlg).getByLabelText("Weekly warning: custom tokens"), { target: { value: "40M" } });
    fireEvent.click(within(dlg).getByLabelText("I know when my week resets"));
    fireEvent.change(within(dlg).getByLabelText("Reset day"), { target: { value: "4" } });
    fireEvent.change(within(dlg).getByLabelText("Reset time"), { target: { value: "18:30" } });
    fireEvent.click(within(dlg).getByLabelText("Include Claude Code use outside Loomwork"));
    await act(async () => {
      fireEvent.click(within(dlg).getByRole("button", { name: "Save" }));
    });
    expect(api.usageSettingsSave).toHaveBeenCalledWith({
      plan: "max20",
      windowWarnTokens: 5_000_000,
      weekWarnTokens: 40_000_000,
      weeklyReset: { day: 4, time: "18:30" },
      includeOutside: false,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Max 20x" })).toBeTruthy();
  });

  it("Settings has a Usage card that saves", async () => {
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("usage-card");
    await within(card).findByLabelText("Your plan");
    fireEvent.change(within(card).getByLabelText("Your plan"), { target: { value: "api" } });
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Save" }));
    });
    expect(api.usageSettingsSave).toHaveBeenCalledWith(expect.objectContaining({ plan: "api" }));
    expect(within(card).getByText("Saved")).toBeTruthy();
  });

  it("shows 'Set your plan' when the plan is unknown", async () => {
    api.usageSummary.mockResolvedValue(summary({ plan: "unknown" }));
    await renderView(); // the settings mock's plan is "unknown" too
    expect(screen.getByRole("button", { name: "Set your plan" })).toBeTruthy();
  });
});

describe("status bar chip", () => {
  const data = { engine: { text: "Unity", tone: "ok" as const }, workersRunning: 0, usage: null, git: { text: "clean", tone: "ok" as const }, note: "" };

  it("near: amber chip", async () => {
    api.usageSummary.mockResolvedValue(summary({ warnings: [warn("window", 0.85, "near")] }));
    render(<StatusBar data={data} />);
    const chip = await screen.findByTestId("usage-status-chip");
    expect(chip.textContent).toBe("Usage: 85 % of your window line");
    expect(chip.className).toMatch(/warn/);
  });

  it("over: red chip, and clicking it opens Usage", async () => {
    api.usageSummary.mockResolvedValue(summary({ warnings: [warn("window", 0.85, "near"), warn("week", 1.12, "over")] }));
    render(<Shell initialView="doc" />);
    const chip = await screen.findByTestId("usage-status-chip");
    expect(chip.textContent).toBe("Usage: 112 % of your weekly line");
    expect(chip.className).toMatch(/bad/);
    fireEvent.click(chip);
    expect((await screen.findByRole("tab", { name: /^Usage/ })).getAttribute("aria-selected")).toBe("true");
  });

  it("hidden at ok, and updates from onUsageUpdate", async () => {
    let push!: (s: UsageSummary) => void;
    api.onUsageUpdate.mockImplementation((fn: (s: UsageSummary) => void) => {
      push = fn;
      return () => {};
    });
    api.usageSummary.mockResolvedValue(summary({ warnings: [warn("window", 0.3, "ok")] }));
    render(<StatusBar data={data} />);
    await act(async () => {});
    expect(screen.queryByTestId("usage-status-chip")).toBeNull();
    await act(async () => push(summary({ warnings: [warn("window", 0.9, "near")] })));
    expect(screen.getByTestId("usage-status-chip")).toBeTruthy();
  });
});
