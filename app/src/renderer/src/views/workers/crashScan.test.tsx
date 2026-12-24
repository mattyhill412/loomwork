// @vitest-environment jsdom
// crash-scan: "N files damaged by the crash" on a stopped worker's card and under the banner, and unfinished in "Need you".
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;

const crashed = worker({ id: 1, slug: "frog", state: "failed", lastText: "app closed while running", finishedAt: "2026-11-22T09:00:00.000Z" });
const healthy = worker({ id: 2, slug: "toad", state: "failed", lastText: "app closed while running", finishedAt: "2026-11-22T09:00:00.000Z" });

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.workersList.mockResolvedValue([crashed, healthy]);
  api.workersIntegrity.mockImplementation(async (id: number) =>
    id === 1
      ? [
          { path: "Assets/Scripts/Frog.cs", problem: "null-filled" },
          { path: "README.md", problem: "emptied" },
        ]
      : [],
  );
});
afterEach(() => cleanup());

const settle = async (): Promise<void> => {
  await act(async () => {});
  await act(async () => {});
};

describe("crash damage in the Workers view", () => {
  it("shows the damaged files on a resumable card, before Resume, and on the banner", async () => {
    api.workersInterrupted.mockResolvedValue([crashed, healthy]);
    api.workersResumable.mockResolvedValue([1, 2]);
    render(<Shell initialView="workers" />);
    await screen.findByTestId("resume-banner");
    await settle();
    const card = screen.getByTestId("worker-frog");
    const note = within(card).getByTestId("damaged-note");
    expect(note.textContent).toContain("2 files damaged by the crash");
    expect(note.textContent).toContain("Assets/Scripts/Frog.cs (full of null bytes)");
    expect(note.textContent).toContain("README.md (now empty)");
    // The note comes before the Resume button.
    const resume = within(card).getByRole("button", { name: "Resume" });
    expect(note.compareDocumentPosition(resume) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(screen.getByTestId("worker-toad")).queryByTestId("damaged-note")).toBeNull();
    expect(screen.getByTestId("banner-damage").textContent).toBe("frog: 2 files damaged by the crash");
    expect(api.workersIntegrity).toHaveBeenCalledWith(1);
  });

  it("doesn't check a card that can't be resumed", async () => {
    api.workersResumable.mockResolvedValue([]);
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-frog");
    await settle();
    expect(screen.queryByTestId("damaged-note")).toBeNull();
  });

  it("counts unfinished workers under Need you", async () => {
    api.workersList.mockResolvedValue([worker({ id: 3, slug: "newt", state: "unfinished" }), worker({ id: 4, slug: "eft", state: "blocked", blockedQuestion: "?" })]);
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-newt");
    const meter = screen.getByText("Need you").parentElement!;
    expect(meter.textContent).toContain("2");
  });
});
