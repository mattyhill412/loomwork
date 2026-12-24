// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReleasePreview } from "@shared/release";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { versionProblem } from ".";

let api: MockBridge;

function preview(over: Partial<ReleasePreview> = {}): ReleasePreview {
  return {
    projectId: "p1",
    latest: "v0.26.1a",
    commits: [
      { sha: "a".repeat(40), subject: "Merge task/frog-boss", waveN: 27 },
      { sha: "b".repeat(40), subject: "Fix a typo" },
    ],
    suggested: { bump: "minor", next: "v0.27.0", why: "Shipped since v0.26.1a: wave 27 (minor)." },
    notes: "## New\n\n- Add a frog boss.\n",
    blockers: [],
    warnings: ["There's no build of this commit yet."],
    history: [],
    ...over,
  };
}

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.releasePreview.mockResolvedValue(preview());
});
afterEach(() => cleanup());

async function open(): Promise<void> {
  render(<Shell initialView="publish" />);
  await screen.findByTestId("release-version");
  await act(async () => {});
}
const input = () => screen.getByRole("textbox", { name: "Version" }) as HTMLInputElement;
const pushButton = () => screen.getByRole("button", { name: /^Push / });

describe("Release view", () => {
  it("shows latest → suggested, why, commits, notes and warnings", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "Release a version" })).toBeTruthy();
    expect(screen.getByTestId("release-next").textContent).toBe("v0.27.0");
    expect(screen.getByText("v0.26.1a")).toBeTruthy();
    expect(screen.getByText(/wave 27 \(minor\)/)).toBeTruthy();
    expect(screen.getByText("Merge task/frog-boss")).toBeTruthy();
    expect(screen.getByText("Wave 27")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Release notes" }) as HTMLTextAreaElement).value).toBe("## New\n\n- Add a frog boss.\n");
    expect(screen.getByTestId("release-warning").textContent).toMatch(/no build/);
    expect((pushButton() as HTMLButtonElement).disabled).toBe(false);
    expect(pushButton().textContent).toBe("Push v0.27.0");
  });

  it("bump buttons recompute from latest", async () => {
    await open();
    const group = screen.getByRole("group", { name: "Version bump" });
    fireEvent.click(within(group).getByRole("button", { name: /Letter/ }));
    expect(input().value).toBe("v0.26.1b");
    fireEvent.click(within(group).getByRole("button", { name: /Patch/ }));
    expect(input().value).toBe("v0.26.2");
    fireEvent.click(within(group).getByRole("button", { name: /Major/ }));
    expect(input().value).toBe("v1.0.0");
    expect(screen.getByTestId("release-next").textContent).toBe("v1.0.0");
  });

  it("validates free text live", async () => {
    await open();
    fireEvent.change(input(), { target: { value: "0.27" } });
    expect(screen.getByTestId("version-problem").textContent).toMatch(/look like v0\.27\.0/);
    expect((pushButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "v0.26.1" } });
    expect(screen.getByTestId("version-problem").textContent).toBe("Pick a version newer than v0.26.1a.");
    fireEvent.change(input(), { target: { value: "v0.26.1c" } });
    expect(screen.queryByTestId("version-problem")).toBeNull();
    expect((pushButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("blockers show in red and disable the push", async () => {
    api.releasePreview.mockResolvedValue(preview({ blockers: ["The latest build of this commit failed. Fix it and build again first."] }));
    await open();
    expect(screen.getByTestId("release-blocker").textContent).toMatch(/build of this commit failed/);
    expect((pushButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it("confirms, pushes, shows the success link and the history", async () => {
    await open();
    api.releasePush.mockResolvedValue({ version: "v0.27.0", commit: "c".repeat(40), url: "https://github.com/o/r/tree/v0.27.0" });
    fireEvent.change(screen.getByRole("textbox", { name: "Release notes" }), { target: { value: "Edited notes" } });
    fireEvent.click(pushButton());
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("This pushes dev to GitHub as v0.27.0. dev itself isn't pushed.")).toBeTruthy();
    expect(api.releasePush).not.toHaveBeenCalled();

    api.releasePreview.mockResolvedValue(
      preview({ latest: "v0.27.0", commits: [], history: [{ version: "v0.27.0", commit: "c".repeat(40), notes: "Edited notes", pushedAt: "2026-11-20T12:00:00.000Z", url: "https://github.com/o/r/tree/v0.27.0" }] }),
    );
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Push v0.27.0" })));
    expect(api.releasePush).toHaveBeenCalledWith("p1", "v0.27.0", "Edited notes");
    expect(screen.queryByRole("dialog")).toBeNull();
    const link = within(screen.getByTestId("release-done")).getByRole("link", { name: "Open v0.27.0 on GitHub" }) as HTMLAnchorElement;
    expect(link.href).toBe("https://github.com/o/r/tree/v0.27.0");
    expect(link.target).toBe("_blank");
    expect(within(screen.getByTestId("release-history")).getByText("v0.27.0")).toBeTruthy();
  });

  it("keeps the dialog open with a plain error when the push fails", async () => {
    await open();
    api.releasePush.mockRejectedValue(new Error("Error invoking remote method 'release:push': ReleaseError: Couldn't reach GitHub. Check your internet connection and try again."));
    fireEvent.click(pushButton());
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Push v0.27.0" })));
    expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toBe("Couldn't reach GitHub. Check your internet connection and try again.");
  });

  it("the rail calls it Release", async () => {
    await open();
    expect(screen.getAllByText("Release").length).toBeGreaterThan(0);
  });
});

describe("versionProblem", () => {
  it("accepts newer versions only", () => {
    expect(versionProblem("v0.1.0", null)).toBeNull();
    expect(versionProblem("", null)).toMatch(/Type a version/);
    expect(versionProblem("v0.27.0ab", "v0.26.1a")).toMatch(/look like/);
    expect(versionProblem("v0.26.1a", "v0.26.1a")).toMatch(/newer than/);
  });
});

describe("Release ignored files", () => {
  const blocked = (): ReleasePreview =>
    preview({ blockers: ["dev has uncommitted changes: Desc/v1 (modified). Commit or undo them first."], uncommitted: [{ path: "Desc/v1", status: "modified" }] });

  it("Ignore for releases saves the path and checks again", async () => {
    api.releasePreview.mockResolvedValue(blocked());
    await open();
    const box = screen.getByTestId("release-uncommitted");
    expect(box.textContent).toContain("These files stay on your computer and aren't part of the release.");
    expect((pushButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("release-ignored")).toBeNull();

    api.releasePreview.mockResolvedValue(preview({ warnings: ["Ignored for releases: Desc/v1 (modified)"] }));
    api.releaseIgnoredPaths.mockResolvedValue(["Desc/v1"]);
    const calls = api.releasePreview.mock.calls.length;
    await act(async () => fireEvent.click(within(box).getByRole("button", { name: "Ignore Desc/v1 for releases" })));
    expect(api.releaseSetIgnoredPaths).toHaveBeenCalledWith("p1", ["Desc/v1"]);
    expect(api.releasePreview.mock.calls.length).toBe(calls + 1);
    expect(screen.queryByTestId("release-blocker")).toBeNull();
    expect(screen.queryByTestId("release-uncommitted")).toBeNull();
    expect(screen.getByText("Ignored for releases: Desc/v1 (modified)")).toBeTruthy();
    expect(within(screen.getByTestId("release-ignored")).getByText("Desc/v1")).toBeTruthy();
    expect((pushButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("lists ignored files, and Stop ignoring removes one and checks again", async () => {
    api.releaseIgnoredPaths.mockResolvedValue(["Desc/", "CLAUDE.md"]);
    await open();
    const box = screen.getByTestId("release-ignored");
    expect(box.textContent).toContain("These files stay on your computer and aren't part of the release.");
    expect(within(box).getByText("Desc/")).toBeTruthy();

    const calls = api.releasePreview.mock.calls.length;
    api.releaseIgnoredPaths.mockResolvedValue(["Desc/"]);
    await act(async () => fireEvent.click(within(box).getByRole("button", { name: "Stop ignoring CLAUDE.md" })));
    expect(api.releaseSetIgnoredPaths).toHaveBeenCalledWith("p1", ["Desc/"]);
    expect(api.releasePreview.mock.calls.length).toBe(calls + 1);
    expect(within(screen.getByTestId("release-ignored")).queryByText("CLAUDE.md")).toBeNull();
  });

  it("shows a plain error when saving fails, and doesn't check again", async () => {
    api.releasePreview.mockResolvedValue(blocked());
    api.releaseSetIgnoredPaths.mockRejectedValue(new Error("Error invoking remote method 'release:setIgnoredPaths': Error: \"../x\" points outside the project."));
    await open();
    const calls = api.releasePreview.mock.calls.length;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Ignore Desc/v1 for releases" })));
    expect(screen.getByRole("alert").textContent).toMatch(/Couldn't change the ignored files/);
    expect(api.releasePreview.mock.calls.length).toBe(calls);
  });
});
