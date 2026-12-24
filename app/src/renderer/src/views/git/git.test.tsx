// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitOverview } from "@shared/release";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { aheadBehindText, refChipClass, timeAgo } from "./format";
import { GIT_POLL_MS } from "./useGitStatus";

let api: MockBridge;
const S = (c: string): string => c.repeat(40);

function overview(over: Partial<GitOverview> = {}): GitOverview {
  return {
    projectId: "p1",
    isRepo: true,
    branch: "dev",
    remoteUrl: "https://github.com/me/tide-pool.git",
    remoteWebUrl: "https://github.com/me/tide-pool",
    branches: [
      { name: "dev", current: true, sha: S("a"), kind: "dev" },
      { name: "main", current: false, sha: S("b"), kind: "main" },
      { name: "task/seeds", current: false, sha: S("c"), kind: "task", ahead: 3, behind: 0 },
      { name: "v0.1.0", current: false, sha: S("d"), kind: "version" },
    ],
    versions: [
      { name: "v0.2.0", sha: S("e") },
      { name: "v0.1.0", sha: S("d") },
    ],
    commits: [
      { sha: S("a"), subject: "Merge task/seeds", author: "Ada", date: new Date(Date.now() - 5 * 60_000).toISOString(), refs: ["dev", "origin/v0.2.0", "task/seeds"], isMerge: true, body: "Adds three seeds." },
      { sha: S("f"), subject: "Add seeds", author: "Ada", date: new Date(Date.now() - 60 * 60_000).toISOString(), refs: [], isMerge: false },
    ],
    changes: [
      { path: "Assets/a.cs", status: "modified" },
      { path: "Assets/new.cs", status: "renamed", from: "Assets/old.cs" },
      ...Array.from({ length: 10 }, (_, i) => ({ path: `Temp/u${i}.txt`, status: "untracked" })),
    ],
    fetchedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    ...over,
  };
}

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const openGit = async (): Promise<void> => {
  render(<Shell initialView="git" />);
  await screen.findByTestId("git-history");
};

describe("Git view", () => {
  it("renders the header and the three sections from the overview", async () => {
    api.gitOverview.mockResolvedValue(overview());
    await openGit();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Git and GitHub");
    const link = screen.getByRole("link", { name: "github.com/me/tide-pool" });
    expect(link.getAttribute("href")).toBe("https://github.com/me/tide-pool");
    expect(screen.getByTestId("git-fetched").textContent).toBe("Fetched 3 min ago");

    const history = screen.getByTestId("git-history");
    expect(within(history).getByText("Merge task/seeds")).toBeTruthy();
    expect(within(history).getByText("Merge").className).toContain("bump");
    expect(within(history).getByText("origin/v0.2.0").className).toContain("ok");
    expect(within(history).getByText("dev").className).toContain("info");
    expect(within(history).getByText("task/seeds").className).toContain("idle");

    const branches = screen.getByTestId("git-branches");
    const names = within(branches).getAllByRole("listitem").map((li) => li.querySelector(".chip")?.textContent);
    expect(names).toEqual(["dev", "main", "v0.2.0", "v0.1.0", "task/seeds"]);
    expect(within(branches).getByText("3 ahead of dev")).toBeTruthy();
    expect(within(branches).getByText(/belong to workers/)).toBeTruthy();
    expect(within(branches).getAllByText("On GitHub")).toHaveLength(2);

    const changes = screen.getByTestId("git-changes");
    expect(within(changes).getByText(/never commits these for you/)).toBeTruthy();
    expect(within(changes).getByText("Assets/old.cs → Assets/new.cs")).toBeTruthy();
    expect(within(changes).getByText("10 new files git isn't tracking")).toBeTruthy();
    expect(within(changes).queryByText("Temp/u0.txt")).toBeNull();
    fireEvent.click(within(changes).getByRole("button", { name: "Show" }));
    expect(within(changes).getByText("Temp/u0.txt")).toBeTruthy();
  });

  it("expands a commit to show its full message", async () => {
    api.gitOverview.mockResolvedValue(overview());
    await openGit();
    const btn = screen.getByText("Merge task/seeds").closest("button")!;
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(btn);
    expect(screen.getByTestId("git-commit-detail").textContent).toContain("Adds three seeds.");
    fireEvent.click(btn);
    expect(screen.queryByTestId("git-commit-detail")).toBeNull();
  });

  it("fetches and shows the new overview", async () => {
    api.gitOverview.mockResolvedValue(overview({ versions: [], branches: overview().branches.filter((b) => b.kind !== "version") }));
    api.gitFetch.mockResolvedValue(overview({ fetchedAt: new Date().toISOString() }));
    await openGit();
    expect(screen.getByText("No versions released yet.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Fetch" }));
    });
    expect(api.gitFetch).toHaveBeenCalledWith("p1");
    expect(screen.getByTestId("git-fetched").textContent).toBe("Fetched just now");
    expect(within(screen.getByTestId("git-branches")).getByText("v0.2.0")).toBeTruthy();
  });

  it("shows a fetch failure next to the overview", async () => {
    api.gitOverview.mockResolvedValue(overview());
    api.gitFetch.mockResolvedValue(overview({ fetchError: "Couldn't reach GitHub. Check your internet connection and try again.", fetchErrorKind: "offline" }));
    await openGit();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Fetch" }));
    });
    expect(screen.getByRole("alert").textContent).toContain("Couldn't reach GitHub");
    expect(screen.getByTestId("git-history")).toBeTruthy();
  });

  it("shows an empty state for a folder that isn't a git repo", async () => {
    api.gitOverview.mockResolvedValue({ ...overview(), isRepo: false, branch: null, branches: [], commits: [], changes: [], versions: [] });
    render(<Shell initialView="git" />);
    const empty = await screen.findByTestId("git-empty");
    expect(empty.textContent).toContain("isn't using git yet");
    expect(screen.queryByRole("button", { name: "Fetch" })).toBeNull();
  });

  it("disables Fetch without a remote", async () => {
    api.gitOverview.mockResolvedValue(overview({ remoteUrl: null, remoteWebUrl: null, fetchedAt: null }));
    await openGit();
    expect((screen.getByRole("button", { name: "Fetch" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("No remote yet")).toBeTruthy();
    expect(screen.getByTestId("git-fetched").textContent).toBe("Never fetched");
  });
});

describe("files per commit", () => {
  const expand = async (subject: string): Promise<HTMLElement> => {
    const btn = screen.getByText(subject).closest("button")!;
    await act(async () => fireEvent.click(btn));
    return btn;
  };

  it("loads the files on expand, shows chips and renames, and caches per sha", async () => {
    api.gitOverview.mockResolvedValue(overview());
    api.gitShow.mockResolvedValue({
      sha: S("a"),
      files: [
        { path: "Assets/_Project/Scripts/Seed.cs", status: "added" },
        { path: "Assets/new.cs", status: "renamed", from: "Assets/old.cs" },
        { path: "Assets/gone.cs", status: "deleted" },
        { path: "README.md", status: "modified" },
      ],
    });
    await openGit();
    expect(api.gitShow).not.toHaveBeenCalled();
    const btn = await expand("Merge task/seeds");
    expect(api.gitShow).toHaveBeenCalledWith("p1", S("a"));
    const files = within(screen.getByTestId("git-commit-detail")).getByRole("group", { name: "Files in this commit" });
    expect(files.textContent).toContain("4 files changed");
    expect(within(files).getByText("added").className).toContain("ok");
    expect(within(files).getByText("Assets/old.cs → Assets/new.cs")).toBeTruthy();
    // Code files open in the Code view; deleted and non-code files are plain text.
    expect(within(files).getByRole("button", { name: "Assets/_Project/Scripts/Seed.cs" })).toBeTruthy();
    expect(within(files).queryByRole("button", { name: "Assets/gone.cs" })).toBeNull();
    expect(within(files).queryByRole("button", { name: "README.md" })).toBeNull();

    await act(async () => fireEvent.click(btn)); // collapse
    await expand("Merge task/seeds"); // and open again
    expect(within(screen.getByTestId("git-commit-detail")).getByText("Assets/old.cs → Assets/new.cs")).toBeTruthy();
    expect(api.gitShow).toHaveBeenCalledTimes(1);
  });

  it("collapses long lists with +N more", async () => {
    api.gitOverview.mockResolvedValue(overview());
    api.gitShow.mockResolvedValue({ sha: S("f"), files: Array.from({ length: 34 }, (_, i) => ({ path: `Assets/f${i}.txt`, status: "modified" })) });
    await openGit();
    await expand("Add seeds");
    expect(screen.getByText("Assets/f29.txt")).toBeTruthy();
    expect(screen.queryByText("Assets/f30.txt")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "+4 more" }));
    expect(screen.getByText("Assets/f33.txt")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /more$/ })).toBeNull();
  });

  it("opens a code file in the Code view", async () => {
    api.gitOverview.mockResolvedValue(overview());
    api.gitShow.mockResolvedValue({ sha: S("f"), files: [{ path: "Assets/_Project/Scripts/Seed.cs", status: "modified" }] });
    await openGit();
    await expand("Add seeds");
    const seen: string[] = [];
    const onOpen = (e: Event): void => void seen.push((e as CustomEvent<{ path: string }>).detail.path);
    window.addEventListener("greenlight:open-code", onOpen);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Assets/_Project/Scripts/Seed.cs" })));
    window.removeEventListener("greenlight:open-code", onOpen);
    expect(seen).toEqual(["Assets/_Project/Scripts/Seed.cs"]);
    expect(screen.queryByTestId("git-history")).toBeNull();
  });

  it("says so when the files can't be listed", async () => {
    api.gitOverview.mockResolvedValue(overview());
    api.gitShow.mockRejectedValue(new Error("Couldn't find that commit."));
    await openGit();
    await expand("Add seeds");
    expect(screen.getByTestId("git-commit-detail").textContent).toContain("Couldn't list the files in this commit.");
  });
});

describe("status bar git item", () => {
  const dot = (btn: HTMLElement): string => (btn.querySelector(".dot") as HTMLElement).style.background;

  it("shows the branch with a green dot when clean, and opens the Git view", async () => {
    api.gitOverview.mockResolvedValue(overview({ changes: [] }));
    render(<Shell initialView="doc" />);
    const btn = await screen.findByRole("button", { name: "Git: dev" });
    expect(dot(btn)).toBe("var(--ok)");
    fireEvent.click(btn);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Git and GitHub");
  });

  it("shows an amber dot when there are changes", async () => {
    api.gitOverview.mockResolvedValue(overview({ branch: "task/x" }));
    render(<Shell initialView="doc" />);
    const btn = await screen.findByRole("button", { name: "Git: task/x" });
    expect(dot(btn)).toBe("var(--warn)");
  });

  it("polls while the window has focus", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    api.gitOverview.mockResolvedValue(overview({ changes: [] }));
    render(<Shell initialView="doc" />);
    await screen.findByRole("button", { name: "Git: dev" });
    api.gitOverview.mockResolvedValue(overview());
    await act(async () => {
      vi.advanceTimersByTime(GIT_POLL_MS);
    });
    await waitFor(() => expect(dot(screen.getByRole("button", { name: "Git: dev" }))).toBe("var(--warn)"));
  });
});

describe("format helpers", () => {
  it("formats times, chips and ahead/behind", () => {
    const now = Date.parse("2026-11-20T12:00:00Z");
    expect(timeAgo("2026-11-20T11:59:30Z", now)).toBe("just now");
    expect(timeAgo("2026-11-20T11:57:00Z", now)).toBe("3 min ago");
    expect(timeAgo("2026-11-20T09:00:00Z", now)).toBe("3 h ago");
    expect(timeAgo("2026-11-19T10:00:00Z", now)).toBe("yesterday");
    expect(timeAgo(null, now)).toBe("never");
    expect(refChipClass("v1.0.0a")).toContain("ok");
    expect(refChipClass("origin/dev")).toContain("info");
    expect(refChipClass("task/a")).toContain("idle");
    expect(refChipClass("main")).toContain("bump");
    expect(aheadBehindText({ name: "t", current: false, sha: "", kind: "task", ahead: 0, behind: 0 })).toBe("Up to date with dev");
    expect(aheadBehindText({ name: "t", current: false, sha: "", kind: "task", ahead: 0, behind: 2 })).toBe("2 behind dev");
    expect(aheadBehindText({ name: "t", current: false, sha: "", kind: "task", ahead: 3, behind: 1 })).toBe("3 ahead of dev, 1 behind");
  });
});
