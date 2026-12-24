// @vitest-environment jsdom
// resume-workers: the "stopped when Greenlight closed" banner and Resume on a stopped worker's card.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;

const crashedA = worker({ id: 1, slug: "seeds-w29-a", state: "failed", lastText: "app closed while running", finishedAt: "2026-11-21T09:00:00.000Z" });
const crashedB = worker({ id: 2, slug: "seeds-w29-b", state: "failed", lastText: "app closed while running", finishedAt: "2026-11-21T09:00:00.000Z" });

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.workersList.mockResolvedValue([crashedA, crashedB]);
});
afterEach(() => cleanup());

const settle = async (): Promise<void> => {
  await act(async () => {});
  await act(async () => {});
};

describe("resuming workers", () => {
  it("shows the banner and never resumes on its own; Resume all resumes them, Dismiss hides it", async () => {
    api.workersInterrupted.mockResolvedValue([crashedA, crashedB]);
    api.workersResumable.mockResolvedValue([1, 2]);
    render(<Shell initialView="workers" />);
    const banner = await screen.findByTestId("resume-banner");
    expect(banner.textContent).toContain("2 workers stopped when Loomwork closed.");
    await settle();
    expect(api.workersResume).not.toHaveBeenCalled();
    expect(api.workersResumeAll).not.toHaveBeenCalled();

    api.workersResumeAll.mockResolvedValue([{ ...crashedA, state: "running", lastText: "Resumed after a crash." }, { ...crashedB, state: "queued" }]);
    api.workersInterrupted.mockResolvedValue([]);
    api.workersResumable.mockResolvedValue([]);
    await act(async () => fireEvent.click(within(banner).getByRole("button", { name: "Resume all" })));
    expect(api.workersResumeAll).toHaveBeenCalledWith("p1");
    await settle();
    expect(screen.queryByTestId("resume-banner")).toBeNull();
    expect(within(screen.getByTestId("worker-seeds-w29-a")).getByText("Resumed after a crash.")).toBeTruthy();
  });

  it("Dismiss hides the banner but keeps Resume on the cards", async () => {
    api.workersInterrupted.mockResolvedValue([crashedA]);
    api.workersResumable.mockResolvedValue([1]);
    render(<Shell initialView="workers" />);
    const banner = await screen.findByTestId("resume-banner");
    expect(banner.textContent).toContain("1 worker stopped when Loomwork closed.");
    await act(async () => fireEvent.click(within(banner).getByRole("button", { name: "Dismiss" })));
    expect(api.workersDismissInterrupted).toHaveBeenCalledWith("p1");
    expect(screen.queryByTestId("resume-banner")).toBeNull();
    expect(within(screen.getByTestId("worker-seeds-w29-a")).getByRole("button", { name: "Resume" })).toBeTruthy();
  });

  it("Resume and Resume with a note on a card", async () => {
    api.workersResumable.mockResolvedValue([1]);
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-seeds-w29-a");
    await settle();
    // Only resumable workers get the button.
    expect(within(screen.getByTestId("worker-seeds-w29-b")).queryByTestId("resume")).toBeNull();
    const card = screen.getByTestId("worker-seeds-w29-a");
    fireEvent.click(within(card).getByRole("button", { name: "Resume with a note…" }));
    fireEvent.change(within(card).getByLabelText("A note for your Claude (optional)"), { target: { value: "The shop is done." } });
    api.workersResume.mockResolvedValue({ ...crashedA, state: "running", lastText: "Resumed after a crash." });
    api.workersResumable.mockResolvedValue([]);
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Resume" })));
    expect(api.workersResume).toHaveBeenCalledWith(1, "The shop is done.");
    await settle();
    expect(within(screen.getByTestId("worker-seeds-w29-a")).queryByTestId("resume")).toBeNull();
  });

  it("shows a refusal in plain English", async () => {
    api.workersResumable.mockResolvedValue([1]);
    api.workersResume.mockRejectedValue(new Error("seeds-w29-a's folder is gone, so there's nothing to resume."));
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-seeds-w29-a");
    await settle();
    const card = screen.getByTestId("worker-seeds-w29-a");
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Resume" })));
    expect(within(card).getByRole("alert").textContent).toContain("folder is gone");
    expect(api.workersResume).toHaveBeenCalledWith(1, undefined);
  });

  it("lists past resumes on the card", async () => {
    api.workersResumes.mockResolvedValue([{ at: "2026-11-21T10:00:00.000Z", afterCrash: true, fresh: true }]);
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-seeds-w29-a");
    await settle();
    const h = within(screen.getByTestId("worker-seeds-w29-a")).getByTestId("resume-history");
    expect(h.textContent).toContain("Resumed after a crash at");
    expect(h.textContent).toContain("fresh Claude");
  });
});
