// @vitest-environment jsdom
// mem-gate: "Free memory needed to start a worker" and "Free now" in the Workers card.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBridge, project, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

const GB = 1024 ** 3;
const LABEL = "Free memory needed to start a worker (GB)";
let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Workers card: worker memory (mem-gate)", () => {
  it("shows the setting and the free memory now, and saves a change", async () => {
    render(<Shell initialView="settings" />);
    const c = await screen.findByTestId("worker-limits");
    await act(async () => {});
    const sel = within(c).getByLabelText(LABEL) as HTMLSelectElement;
    expect(sel.value).toBe("3");
    expect(within(c).getByRole("option", { name: "0 (off)" })).toBeTruthy();
    expect(within(c).getByTestId("free-memory").textContent).toContain("Free now: 9.8 GB");

    api.workerMemorySet.mockResolvedValue({ minFreeGb: 0, freeBytes: 9.8 * GB });
    await act(async () => fireEvent.change(sel, { target: { value: "0" } }));
    expect(api.workerMemorySet).toHaveBeenCalledWith(0);
    expect(sel.value).toBe("0");
  });

  it("refreshes the free memory every 5 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Shell initialView="settings" />);
    const c = await screen.findByTestId("worker-limits");
    await act(async () => {});
    expect(within(c).getByTestId("free-memory").textContent).toContain("9.8 GB");
    api.workerMemory.mockResolvedValue({ minFreeGb: 3, freeBytes: 2.1 * GB });
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(within(c).getByTestId("free-memory").textContent).toContain("Free now: 2.1 GB");
  });

  it("puts the old value back and explains when saving fails", async () => {
    api.workerMemorySet.mockRejectedValue(new Error("disk full"));
    render(<Shell initialView="settings" />);
    const c = await screen.findByTestId("worker-limits");
    await act(async () => {});
    const sel = within(c).getByLabelText(LABEL) as HTMLSelectElement;
    await act(async () => fireEvent.change(sel, { target: { value: "8" } }));
    expect(sel.value).toBe("3");
    expect(within(c).getByRole("alert")).toBeTruthy();
  });
});

describe("Workers view: a worker waiting for memory (mem-gate)", () => {
  it("shows the note on its card", async () => {
    api.workersList.mockResolvedValue([worker({ state: "queued", lastText: "Waiting for free memory (2.1 GB free, needs 3 GB)" })]);
    render(<Shell initialView="workers" />);
    const c = await screen.findByTestId("worker-crab-enemy");
    expect(within(c).getByText("Waiting for free memory (2.1 GB free, needs 3 GB)")).toBeTruthy();
  });
});
