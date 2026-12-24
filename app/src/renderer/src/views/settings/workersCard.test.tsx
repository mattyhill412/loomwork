// @vitest-environment jsdom
// resume-workers: the Workers card in Settings.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

describe("Workers card", () => {
  it("shows the limits and the current use, and saves a change", async () => {
    api.workerUse.mockResolvedValue({ running: 3, waiting: 1, cap: 4 });
    render(<Shell initialView="settings" />);
    const c = await screen.findByTestId("worker-limits");
    await act(async () => {});
    expect(within(c).getByText("Lower this if your PC runs out of memory or crashes while workers run.")).toBeTruthy();
    expect(within(c).getByTestId("worker-use").textContent).toContain("3 of 4 running, 1 waiting");
    const max = within(c).getByLabelText("Maximum workers at once") as HTMLSelectElement;
    expect(max.value).toBe("4");
    expect(max.options).toHaveLength(8);
    expect((within(c).getByLabelText("Unity runs at once") as HTMLSelectElement).value).toBe("2");
    expect((within(c).getByLabelText("Free memory needed to start a Unity run (GB)") as HTMLSelectElement).value).toBe("8");

    api.workerUse.mockResolvedValue({ running: 3, waiting: 0, cap: 6 });
    await act(async () => fireEvent.change(max, { target: { value: "6" } }));
    expect(api.workerLimitsSet).toHaveBeenCalledWith({ maxWorkers: 6 });
    expect(max.value).toBe("6");
    expect(within(c).getByTestId("worker-use").textContent).toContain("3 of 6 running");
  });

  it("puts the old value back and explains when saving fails", async () => {
    api.workerLimitsSet.mockRejectedValue(new Error("disk full"));
    render(<Shell initialView="settings" />);
    const c = await screen.findByTestId("worker-limits");
    await act(async () => {});
    const runs = within(c).getByLabelText("Unity runs at once") as HTMLSelectElement;
    await act(async () => fireEvent.change(runs, { target: { value: "3" } }));
    expect(runs.value).toBe("2");
    expect(within(c).getByRole("alert")).toBeTruthy();
  });
});
