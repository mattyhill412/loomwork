// @vitest-environment jsdom
// test-timings: the Test times section renders the data and the empty state, and sits in the Builds view.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestTimes as TestTimesData } from "@shared/wave11";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { copyListText, secs, shortName, sortFixtures, TestTimes } from "./TestTimes";

let api: MockBridge;
beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

const DATA: TestTimesData = {
  runs: [
    { runId: 1, finishedAt: "2026-11-20T10:00:00.000Z", seconds: 40, durationMs: 60_000, tests: 100 },
    { runId: 2, finishedAt: "2026-11-21T10:00:00.000Z", seconds: 75, durationMs: 90_000, tests: 104 },
  ],
  slowest: [
    { name: "PocketOrchard.Tests.Player.MoveTests.Jumps", fixture: "PocketOrchard.Tests.Player.MoveTests", platform: "PlayMode", seconds: 12.5, trend: "up" },
    { name: "PocketOrchard.Tests.Ui.MenuTests.Opens", fixture: "PocketOrchard.Tests.Ui.MenuTests", platform: "EditMode", seconds: 0.4, trend: null },
  ],
  fixtures: [{ name: "PocketOrchard.Tests.Player.MoveTests", seconds: 12.5, tests: 1 }],
  areas: [
    { name: "Player", seconds: 60, tests: 70 },
    { name: "Ui", seconds: 15, tests: 34 },
  ],
  slower: [{ name: "PocketOrchard.Tests.Player.MoveTests.Jumps", fixture: "PocketOrchard.Tests.Player.MoveTests", platform: "PlayMode", beforeSec: 4, afterSec: 12.5 }],
};

describe("Test times", () => {
  it("shows the empty state before any run has times", async () => {
    render(<TestTimes projectId="p1" />);
    expect(await screen.findByText("Run all tests on dev once to see test times.")).toBeTruthy();
    expect(screen.getByText("Use this to find tests worth speeding up.")).toBeTruthy();
    expect(api.testTimes).toHaveBeenCalledWith("p1");
  });

  it("renders the chart, slowest tests with trend, getting slower and time by area", async () => {
    api.testTimes.mockResolvedValue(DATA);
    render(<TestTimes projectId="p1" />);
    const slowest = await screen.findByTestId("test-times-slowest");
    expect(screen.getByRole("img", { name: "Total test time over the last 2 runs" }).querySelectorAll("rect")).toHaveLength(2);
    expect(screen.getByText("Latest run: 1.3 min across 104 tests")).toBeTruthy();
    const rows = within(slowest).getAllByRole("listitem");
    expect(rows[0]!.textContent).toContain("12.5 s");
    expect(rows[0]!.textContent).toContain("Jumps");
    expect(rows[0]!.textContent).toContain("in PocketOrchard.Tests.Player.MoveTests");
    expect(within(rows[0]!).getByLabelText("Slower than before")).toBeTruthy();
    expect(within(rows[1]!).getByLabelText("New")).toBeTruthy();
    const slower = screen.getByTestId("test-times-slower");
    expect(slower.textContent).toContain("4.00 s → 12.5 s");
    const areas = within(screen.getByTestId("test-times-areas")).getAllByRole("listitem");
    expect(areas.map((a) => a.textContent)).toEqual(["Player1.0 min", "Ui15.0 s"]);
    expect(screen.queryByTestId("test-times-empty")).toBeNull();
  });

  it("says when nothing is getting slower", async () => {
    api.testTimes.mockResolvedValue({ ...DATA, slower: [] });
    render(<TestTimes projectId="p1" />);
    expect(await screen.findByText("No tests are getting slower. This needs at least 4 runs.")).toBeTruthy();
  });

  it("appears in the Builds view next to the Tests card", async () => {
    render(<Shell initialView="builds" />);
    expect(await screen.findByTestId("test-times")).toBeTruthy();
  });

  it("formats seconds", () => {
    expect(secs(0.123)).toBe("0.12 s");
    expect(secs(42)).toBe("42.0 s");
    expect(secs(150)).toBe("2.5 min");
  });
});

describe("Slowest test classes", () => {
  const FIX: TestTimesData = {
    ...DATA,
    fixtures: [
      { name: "PocketOrchard.Tests.Player.DashTests", seconds: 61.2, tests: 42, platform: "PlayMode", avgSec: 1.457 },
      { name: "PocketOrchard.Tests.Ui.MenuTests", seconds: 20, tests: 4, platform: "EditMode", avgSec: 5 },
      { name: "PocketOrchard.Tests.Old.LegacyTests", seconds: 3, tests: 1 }, // from an older build: no platform or average
    ] as TestTimesData["fixtures"],
  };

  it("lists classes by total time with short name, full-name tooltip, platform, count, total, average and a bar", async () => {
    api.testTimes.mockResolvedValue(FIX);
    render(<TestTimes projectId="p1" />);
    const list = await screen.findByTestId("test-times-fixtures");
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => within(r).getByTitle(/PocketOrchard/).textContent)).toEqual(["DashTests", "MenuTests", "LegacyTests"]);
    expect(within(rows[0]!).getByTitle("PocketOrchard.Tests.Player.DashTests")).toBeTruthy();
    expect(rows[0]!.textContent).toContain("PlayMode");
    expect(rows[0]!.textContent).toContain("42 tests · 1.0 min total · 1.46 s each");
    expect(rows[1]!.textContent).toContain("EditMode");
    expect(rows[2]!.textContent).toContain("1 test · 3.00 s total · 3.00 s each");
    expect(rows[2]!.textContent).not.toMatch(/EditMode|PlayMode/);
    const bars = within(list).getAllByTestId("test-fixtures-bar").map((b) => (b.firstElementChild as HTMLElement).style.width);
    expect(bars[0]).toBe("100%");
    expect(parseFloat(bars[1]!)).toBeCloseTo((20 / 61.2) * 100, 3);
  });

  it("sits between the slowest tests and getting slower", async () => {
    api.testTimes.mockResolvedValue(FIX);
    render(<TestTimes projectId="p1" />);
    const fixtures = await screen.findByTestId("test-times-fixtures");
    const slowest = screen.getByTestId("test-times-slowest");
    const slower = screen.getByTestId("test-times-slower");
    expect(slowest.compareDocumentPosition(fixtures) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(fixtures.compareDocumentPosition(slower) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sorts by average, rescaling the bars", async () => {
    api.testTimes.mockResolvedValue(FIX);
    render(<TestTimes projectId="p1" />);
    await screen.findByTestId("test-times-fixtures");
    fireEvent.click(screen.getByRole("button", { name: "Average" }));
    expect(screen.getByRole("button", { name: "Average" }).getAttribute("aria-pressed")).toBe("true");
    const list = screen.getByTestId("test-times-fixtures");
    expect(within(list).getAllByRole("listitem").map((r) => within(r).getByTitle(/PocketOrchard/).textContent)).toEqual(["MenuTests", "LegacyTests", "DashTests"]);
    expect((within(list).getAllByTestId("test-fixtures-bar")[0]!.firstElementChild as HTMLElement).style.width).toBe("100%");
  });

  it("copies the top tests and classes as plain text", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    api.testTimes.mockResolvedValue(FIX);
    render(<TestTimes projectId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy list" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(copyListText(FIX)));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("formats the copied list", () => {
    expect(copyListText(FIX).split("\n")).toEqual([
      "Slowest tests",
      "1. PocketOrchard.Tests.Player.MoveTests.Jumps (PlayMode) - 12.5 s",
      "2. PocketOrchard.Tests.Ui.MenuTests.Opens (EditMode) - 0.4 s",
      "",
      "Slowest test classes",
      "1. PocketOrchard.Tests.Player.DashTests (PlayMode) - 42 tests, 61.2 s",
      "2. PocketOrchard.Tests.Ui.MenuTests (EditMode) - 4 tests, 20.0 s",
      "3. PocketOrchard.Tests.Old.LegacyTests - 1 test, 3.0 s",
    ]);
    const many: TestTimesData = {
      ...DATA,
      slowest: Array.from({ length: 25 }, (_, i) => ({ ...DATA.slowest[0]!, name: `T.F.t${i}`, seconds: 25 - i })),
      fixtures: Array.from({ length: 25 }, (_, i) => ({ name: `T.F${i}`, seconds: 25 - i, tests: 1 })),
    };
    const lines = copyListText(many).split("\n");
    expect(lines.filter((l) => /^\d+\. T\.F\.t/.test(l))).toHaveLength(20);
    expect(lines.filter((l) => /^\d+\. T\.F\d/.test(l))).toHaveLength(20);
  });

  it("has no Copy list button before any run has times", async () => {
    render(<TestTimes projectId="p1" />);
    await screen.findByTestId("test-times-empty");
    expect(screen.queryByRole("button", { name: "Copy list" })).toBeNull();
  });

  it("short names and sorting helpers", () => {
    expect(shortName("PocketOrchard.Tests.Player.DashTests")).toBe("DashTests");
    expect(shortName("Solo")).toBe("Solo");
    const f = [
      { name: "B", seconds: 2, tests: 2 },
      { name: "A", seconds: 2, tests: 1 },
    ];
    expect(sortFixtures(f, "total").map((x) => x.name)).toEqual(["A", "B"]);
    expect(sortFixtures(f, "average").map((x) => x.name)).toEqual(["A", "B"]);
  });
});
