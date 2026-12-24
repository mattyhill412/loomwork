// @vitest-environment jsdom
// test-speed: the per-worker testing control, the plan task level, the default setting, the outcome text,
// the History badge, the safety net and the Tests card.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntegrateOutcome } from "@shared/wave";
import type { TestRunRecord } from "@shared/wave9";
import { installBridge, plan, project, wave, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { PlanModal } from "../doc/PlanModal";
import { MergeOutcome } from "../workers/MergeOutcome";
import { TestsCard } from ".";

let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

const run = (over: Partial<TestRunRecord> = {}): TestRunRecord => ({
  id: 1, projectId: "p1", workerId: 1, waveId: 1, kind: "merge", label: "crab-enemy", level: "quick", treeHash: "abc",
  edit: { passed: 20, failed: 0, skipped: 0 }, play: { passed: 3, failed: 0, skipped: 0 }, editMs: 1000, playMs: 2000,
  durationMs: 3000, ok: true, merged: true, reused: false, scope: null, finishedAt: "2026-11-21T10:00:00.000Z", ...over,
});

describe("worker card testing control", () => {
  it("starts at the worker's level and sends the picked level with Merge", async () => {
    api.workersList.mockResolvedValue([worker({ state: "done" })]);
    api.testLevelChoice.mockResolvedValue({ level: "quick", levels: ["full", "quick", "minimal"] });
    api.commanderIntegrate.mockResolvedValue({ slug: "crab-enemy", review: "ok", merged: true });
    render(<Shell initialView="workers" />);
    const c = await screen.findByTestId("worker-crab-enemy");
    const select = within(c).getByLabelText("Testing") as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("quick"));
    expect(api.testLevelChoice).toHaveBeenCalledWith("p1", 1);
    expect(within(c).getByText(/Quick: only the tests for what changed\. Faster, but a bug elsewhere could slip into dev\./)).toBeTruthy();
    fireEvent.change(select, { target: { value: "minimal" } });
    expect(within(c).getByText("Minimal: compile and quick checks only. Fastest, riskiest.")).toBeTruthy();
    fireEvent.click(within(c).getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(api.commanderIntegrate).toHaveBeenCalledWith(1, { testLevel: "minimal" }));
  });

  it("offers Merge again with full tests after a lighter-tested merge was held back", async () => {
    const onRetry = vi.fn();
    const o: IntegrateOutcome = {
      slug: "crab-enemy", review: "Looks fine.", merged: false, heldBack: true,
      testing: { level: "quick", ok: false, playRan: 3, playTotal: 884, durationMs: 1, quick: { scope: "Crab tests", skipped: "Slow tests and other features", features: ["Crab"] } },
    };
    render(<MergeOutcome outcome={o} canForce onForce={() => {}} onRetryFull={onRetry} />);
    expect(screen.getByTestId("testing-line").textContent).toContain("Quick test: 3 of 884 PlayMode tests ran, some failed. Skipped: Slow tests and other features.");
    fireEvent.click(screen.getByRole("button", { name: "Merge again with full tests" }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe("merge outcome testing line", () => {
  it("says what ran and what was skipped", () => {
    const o: IntegrateOutcome = {
      slug: "x", review: "", merged: true,
      testing: { level: "quick", ok: true, editRan: 2096, playRan: 214, playTotal: 884, durationMs: 1, quick: { scope: "", skipped: "Slow tests and other features", features: ["A"] } },
    };
    render(<MergeOutcome outcome={o} canForce={false} onForce={() => {}} />);
    expect(screen.getByTestId("testing-line").textContent).toContain("Quick test: 214 of 884 PlayMode tests ran, all passed. Skipped: Slow tests and other features.");
    expect(screen.queryByRole("button", { name: "Merge again with full tests" })).toBeNull();
    cleanup();
    render(<MergeOutcome outcome={{ ...o, testing: { level: "quick", ok: true, durationMs: 0, reused: { level: "full", finishedAt: "" } } }} canForce={false} onForce={() => {}} />);
    expect(screen.getByTestId("testing-line").textContent).toContain("Tests skipped: this exact code already passed a full test.");
  });
});

describe("plan task testing level", () => {
  it("picks a level per task, with the project default as the blank choice", () => {
    const onTestLevel = vi.fn();
    const p = plan();
    const slug = p.tasks[0]!.slug;
    render(<PlanModal plan={p} onPick={() => {}} onClose={() => {}} onLaunch={() => {}} launching={false} error={null} onTestLevel={onTestLevel} />);
    const select = screen.getByLabelText(`Testing for ${slug}`) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(within(select).getByText("Project default")).toBeTruthy();
    fireEvent.change(select, { target: { value: "quick" } });
    expect(onTestLevel).toHaveBeenCalledWith(slug, "quick");
    fireEvent.change(select, { target: { value: "" } });
    expect(onTestLevel).toHaveBeenLastCalledWith(slug, undefined);
  });
});

describe("Settings: Testing for merges", () => {
  it("shows the project default (Full) and saves a change", async () => {
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("testing-default");
    const select = within(card).getByLabelText("Testing for merges") as HTMLSelectElement;
    await act(async () => {});
    expect(select.value).toBe("full");
    fireEvent.change(select, { target: { value: "quick" } });
    await waitFor(() => expect(api.testSetDefaultLevel).toHaveBeenCalledWith("p1", "quick"));
    await waitFor(() => expect(select.value).toBe("quick"));
  });
});

describe("History badge", () => {
  it("shows how each merged task was tested", async () => {
    api.wavesList.mockResolvedValue([wave({ status: "shipped", shippedAt: "2026-11-21T10:00:00.000Z" })]);
    api.workersList.mockResolvedValue([worker({ state: "merged" })]);
    api.testRuns.mockResolvedValue([run()]);
    render(<Shell initialView="history" />);
    const w = await screen.findByTestId("history-wave-1");
    expect(await within(w).findByText("Quick test")).toBeTruthy();
  });
});

describe("safety net and Tests card", () => {
  it("warns about lighter-tested merges in Release and runs all tests on dev", async () => {
    api.testSafetyNet.mockResolvedValueOnce({ mergesSinceFull: 3, lastFullAt: null }).mockResolvedValue({ mergesSinceFull: 0, lastFullAt: "2026-11-21T11:00:00.000Z" });
    api.testRunAllOnDev.mockResolvedValue(run({ kind: "dev", level: "full" }));
    render(<Shell initialView="builds" />);
    const net = await screen.findByTestId("safety-net");
    expect(within(net).getByText("3 merges since dev last passed every test.")).toBeTruthy();
    fireEvent.click(within(net).getByRole("button", { name: "Run all tests on dev" }));
    await waitFor(() => expect(api.testRunAllOnDev).toHaveBeenCalledWith("p1"));
    expect(await within(net).findByText("dev passed every test.")).toBeTruthy();
  });

  it("shows suite time, per-mode times, the 10 slowest tests and the Slow hint", async () => {
    api.testCreep.mockResolvedValue({
      runs: [
        { finishedAt: "a", durationMs: 600_000, editMs: 80_000, playMs: 520_000 },
        { finishedAt: "b", durationMs: 793_000, editMs: 88_000, playMs: 705_000 },
      ],
      slowest: [{ name: "PocketOrchard.Tests.Season.FullYear", seconds: 41.2, mode: "play" }],
    });
    render(<TestsCard projectId="p1" />);
    expect(await screen.findByText("Last full run: 13.2 min")).toBeTruthy();
    expect(screen.getByTestId("tests-latest").textContent).toBe("EditMode 1.5 min · PlayMode 11.8 min");
    expect(screen.getByRole("img", { name: "Suite time over the last 2 full runs" })).toBeTruthy();
    expect(screen.getByText("PocketOrchard.Tests.Season.FullYear")).toBeTruthy();
    expect(screen.getByText('Mark slow tests with [Category("Slow")] so Quick skips them.')).toBeTruthy();
  });

  it("explains an empty Tests card", async () => {
    render(<TestsCard projectId="p1" />);
    expect(await screen.findByText(/No full test runs yet/)).toBeTruthy();
  });
});
