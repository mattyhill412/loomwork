// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReleasePreview } from "@shared/release";
import type { ReleaseWatch } from "@shared/wave12";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { elapsedText } from "./BuildWatch";

let api: MockBridge;

const preview = (): ReleasePreview => ({
  projectId: "p1",
  latest: "v0.9.4",
  commits: [{ sha: "a".repeat(40), subject: "Fix a typo" }],
  suggested: { bump: "patch", next: "v0.9.5", why: "Only hand-made commits." },
  notes: "",
  blockers: [],
  warnings: [],
  history: [],
});

const watch = (over: Partial<ReleaseWatch> = {}): ReleaseWatch => ({
  projectId: "p1",
  version: "v0.9.5",
  phase: "building",
  slug: "octo/game",
  startedAt: new Date(Date.now() - 6 * 60_000 - 5_000).toISOString(),
  updatedAt: new Date().toISOString(),
  runId: 42,
  runUrl: "https://github.com/octo/game/actions/runs/42",
  runStatus: "in_progress",
  ...over,
});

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

async function pushIt(): Promise<void> {
  api.releasePush.mockResolvedValue({ version: "v0.9.5", commit: "a".repeat(40), url: "https://github.com/octo/game/tree/v0.9.5" });
  fireEvent.click(screen.getByRole("button", { name: "Push v0.9.5" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Push v0.9.5" }));
  await screen.findByTestId("release-done");
  await act(async () => {});
}

describe("Release build watch", () => {
  it("elapsed text", () => {
    expect(elapsedText(new Date(1000).toISOString(), 1000 + 30_000)).toBe("under a minute");
    expect(elapsedText(new Date(0).toISOString(), 6 * 60_000 + 1)).toBe("6 min");
  });

  it("after a push, starts watching and shows GitHub building, then the release with its files", async () => {
    api.githubWatchRelease.mockResolvedValue(watch());
    await open();
    await pushIt();
    expect(api.githubWatchRelease).toHaveBeenCalledWith("p1", "v0.9.5");
    const w = await screen.findByTestId("release-watch");
    expect(w.textContent).toMatch(/GitHub is building 0\.9\.5… 6 min/);
    expect((within(w).getByRole("link", { name: "Watch it on GitHub" }) as HTMLAnchorElement).href).toBe("https://github.com/octo/game/actions/runs/42");

    act(() =>
      api.emitReleaseWatch(
        watch({ phase: "released", conclusion: "success", release: { url: "https://github.com/octo/game/releases/tag/v0.9.5", publishedAt: null, assets: [{ name: "Game-Setup.exe" }, { name: "latest.yml" }] } }),
      ),
    );
    const done = screen.getByTestId("release-watch");
    expect(done.dataset["phase"]).toBe("released");
    expect(done.textContent).toMatch(/Released: open the release/);
    expect((within(done).getByRole("link", { name: "open the release" }) as HTMLAnchorElement).href).toBe("https://github.com/octo/game/releases/tag/v0.9.5");
    expect(within(done).getByText("Game-Setup.exe")).toBeTruthy();
    expect(within(done).getByText("latest.yml")).toBeTruthy();
  });

  it("a failed build links to the run and re-runs the failed jobs after a confirm", async () => {
    api.githubReleaseWatch.mockResolvedValue(watch({ phase: "failed", conclusion: "failure", runStatus: "completed" }));
    api.githubRerunFailed.mockResolvedValue(watch({ startedAt: new Date().toISOString() }));
    await open();
    const w = await screen.findByTestId("release-watch");
    expect(w.textContent).toMatch(/GitHub's build failed/);
    expect((within(w).getByRole("link", { name: "Open the run on GitHub" }) as HTMLAnchorElement).href).toBe("https://github.com/octo/game/actions/runs/42");
    fireEvent.click(within(w).getByRole("button", { name: "Re-run failed jobs" }));
    expect(api.githubRerunFailed).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Re-run failed jobs" }));
    await act(async () => {});
    expect(api.githubRerunFailed).toHaveBeenCalledWith("p1", "v0.9.5");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("release-watch").textContent).toMatch(/GitHub is building 0\.9\.5… under a minute/);
  });

  it("a re-run gh refuses shows the reason in the dialog", async () => {
    api.githubReleaseWatch.mockResolvedValue(watch({ phase: "failed", conclusion: "failure" }));
    api.githubRerunFailed.mockRejectedValue(new Error("GitHub didn't re-run the build: HTTP 403"));
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Re-run failed jobs" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Re-run failed jobs" }));
    await act(async () => {});
    expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toMatch(/HTTP 403/);
  });

  it("without gh: today's view plus a pointer to Settings", async () => {
    api.githubWatchRelease.mockResolvedValue(watch({ phase: "no-gh", slug: undefined, runId: undefined, runUrl: undefined }));
    await open();
    await pushIt();
    expect(screen.getByTestId("release-done").textContent).toMatch(/v0\.9\.5 is on GitHub/);
    const w = await screen.findByTestId("release-watch");
    expect(w.textContent).toMatch(/Connect GitHub in Settings to see the build here/);
    fireEvent.click(within(w).getByRole("button", { name: "Connect GitHub in Settings" }));
    expect(await screen.findByTestId("github-card")).toBeTruthy();
  });

  it("a remote that isn't on GitHub shows nothing extra", async () => {
    api.githubWatchRelease.mockResolvedValue(watch({ phase: "not-github" }));
    await open();
    await pushIt();
    expect(screen.queryByTestId("release-watch")).toBeNull();
  });

  it("an earlier watch is still shown after coming back to the view, and ignores other projects", async () => {
    api.githubReleaseWatch.mockResolvedValue(watch());
    await open();
    expect((await screen.findByTestId("release-watch")).textContent).toMatch(/GitHub is building/);
    expect(api.githubReleaseWatch).toHaveBeenCalledWith("p1");
    act(() => api.emitReleaseWatch(watch({ projectId: "other", phase: "failed" })));
    expect(screen.getByTestId("release-watch").dataset["phase"]).toBe("building");
  });

  it("timed out shows the reason", async () => {
    api.githubReleaseWatch.mockResolvedValue(watch({ phase: "timed-out", message: "GitHub's build of v0.9.5 didn't finish within 40 minutes." }));
    await open();
    const w = await screen.findByTestId("release-watch");
    expect(w.textContent).toMatch(/Stopped watching 0\.9\.5/);
    expect(w.textContent).toMatch(/40 minutes/);
  });
});
