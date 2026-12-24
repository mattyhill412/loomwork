// @vitest-environment jsdom
// history-resumes: the "Resumed" badge on History tasks, its detail, and the wave line.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkerResumeRecord } from "@shared/wave9";
import { resumeBadgeText, resumedTasksSentence } from "@shared/wave10";
import { installBridge, project, wave, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { resumeLine } from "./Resumes";

let api: MockBridge;
const crash = (over: Partial<WorkerResumeRecord> = {}): WorkerResumeRecord => ({ at: "2026-11-20T19:44:00", afterCrash: true, ...over });

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.wavesList.mockResolvedValue([wave({ n: 2, status: "shipped", shippedAt: "2026-11-19T10:00:00.000Z", designText: "Frogs" })]);
  api.workersList.mockResolvedValue([
    worker({ id: 7, slug: "frog-boss", waveN: 2, state: "merged" }),
    worker({ id: 8, slug: "lily-pads", waveN: 2, state: "merged" }),
    worker({ id: 9, slug: "pond", waveN: 2, state: "merged" }),
  ]);
});
afterEach(cleanup);

describe("History resumes", () => {
  it("shows a badge for resumed tasks only, with each resume in its tooltip and detail, and the wave line", async () => {
    api.workersResumesFor.mockResolvedValue({
      7: [crash()],
      8: [crash({ fresh: true }), crash({ at: "2026-11-20T21:05:00", afterCrash: false, note: "Try the pond first" })],
    });
    render(<Shell initialView="history" />);
    const one = await screen.findByTestId("history-resumes-7");
    expect(one.querySelector("summary")!.textContent).toBe("Resumed after a crash");
    const two = screen.getByTestId("history-resumes-8");
    const summary = two.querySelector("summary")!;
    expect(summary.textContent).toBe("Resumed ×2");
    expect(summary.getAttribute("title")).toContain("with a fresh Claude");
    expect(summary.getAttribute("title")).toContain("Your note: Try the pond first");
    fireEvent.click(summary);
    const items = [...two.querySelectorAll("li")].map((l) => l.textContent);
    expect(items).toEqual([
      "Nov 20, 2026, 7:44 PM: after a crash, with a fresh Claude as the old session was gone",
      "Nov 20, 2026, 9:05 PM: resumed by you. Your note: Try the pond first",
    ]);
    expect(screen.queryByTestId("history-resumes-9")).toBeNull();
    expect(screen.getByTestId("history-wave-resumes-2").textContent).toBe("2 tasks resumed after a crash");
    // One batched call for the whole view.
    expect(api.workersResumesFor).toHaveBeenCalledTimes(1);
    expect(api.workersResumesFor.mock.calls[0]![0]).toEqual([7, 8, 9]);
    expect(api.workersResumes).not.toHaveBeenCalled();
  });

  it("shows nothing when no task was resumed", async () => {
    render(<Shell initialView="history" />);
    await screen.findByTestId("history-wave-2");
    await waitFor(() => expect(api.workersResumesFor).toHaveBeenCalled());
    expect(document.querySelector(".resume-badge")).toBeNull();
    expect(screen.queryByTestId("history-wave-resumes-2")).toBeNull();
  });
});

describe("resume copy", () => {
  it("uses the singular and plural forms", () => {
    expect(resumeBadgeText([crash()])).toBe("Resumed after a crash");
    expect(resumeBadgeText([crash({ afterCrash: false })])).toBe("Resumed");
    expect(resumeBadgeText([crash(), crash(), crash()])).toBe("Resumed ×3");
    expect(resumedTasksSentence([[crash()], []])).toBe("1 task resumed after a crash");
    expect(resumedTasksSentence([[crash()], [crash()]])).toBe("2 tasks resumed after a crash");
    expect(resumedTasksSentence([[crash({ afterCrash: false })]])).toBe("1 task resumed");
    expect(resumedTasksSentence([[], []])).toBeNull();
    expect(resumeLine(crash())).toBe("Nov 20, 2026, 7:44 PM: after a crash");
  });
});
