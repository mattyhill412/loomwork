// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GithubRepoInfo, GithubSharing } from "@shared/wave12";
import { GITHUB_SHARE_EXPLAIN } from "@shared/wave12";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { GithubRepoCard } from "./GithubRepo";

let api: MockBridge;
beforeEach(() => {
  api = installBridge();
});
afterEach(() => cleanup());

const info = (over: Partial<GithubRepoInfo> = {}): GithubRepoInfo => ({
  projectId: "p1",
  gh: { installed: true, signedIn: true, login: "octo" },
  origin: null,
  slug: null,
  url: null,
  suggestedName: "my-game",
  branch: "dev",
  missingIgnores: [],
  largeFiles: [],
  ...over,
});
const connected = info({ origin: "https://github.com/octo/my-game.git", slug: "octo/my-game", url: "https://github.com/octo/my-game" });
const sharing = (over: Partial<GithubSharing> = {}): GithubSharing => ({
  slug: "octo/my-game",
  collaborators: [{ login: "octo", role: "admin", owner: true }, { login: "pal", role: "read" }],
  invites: [{ id: 42, login: "newpal", permission: "read" }],
  ...over,
});

const show = async (): Promise<HTMLElement> => {
  render(<GithubRepoCard project={project()} />);
  const c = await screen.findByTestId("github-repo");
  await act(async () => {});
  return c;
};

describe("Put this project on GitHub", () => {
  it("signed out: points to Settings → GitHub, no form", async () => {
    api.githubRepoInfo.mockResolvedValue(info({ gh: { installed: true, signedIn: false } }));
    const c = await show();
    expect(within(c).getByTestId("github-repo-signin").textContent).toMatch(/Sign in to the GitHub CLI first: see Settings → GitHub/);
    expect(within(c).queryByRole("button", { name: "Put it on GitHub" })).toBeNull();
  });

  it("defaults: suggested name, Private, Upload now off; confirm then create", async () => {
    api.githubRepoInfo.mockResolvedValueOnce(info()).mockResolvedValue(connected);
    api.githubRepoCreate.mockResolvedValue({ slug: "octo/my-game", url: "https://github.com/octo/my-game", pushed: false, message: "Connected to github.com/octo/my-game" });
    const c = await show();
    expect((within(c).getByRole("textbox", { name: "Repo name" }) as HTMLInputElement).value).toBe("my-game");
    expect((within(c).getByRole("radio", { name: /Private/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(c).getByRole("checkbox", { name: /Upload now/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(c).getByRole("button", { name: "Put it on GitHub" }));
    expect(api.githubRepoCreate).not.toHaveBeenCalled();
    const confirm = within(c).getByRole("group", { name: "Create the GitHub repo" });
    expect(confirm.textContent).toMatch(/Create a private repo called octo\/my-game on GitHub\. Nothing is uploaded yet\?/);
    await act(async () => fireEvent.click(within(confirm).getByRole("button", { name: "Yes, create it" })));
    expect(api.githubRepoCreate).toHaveBeenCalledWith({ projectId: "p1", name: "my-game", visibility: "private", push: false });
    const done = within(c).getByTestId("github-repo-connected");
    expect(done.textContent).toMatch(/Connected to github\.com\/octo\/my-game/);
    expect((within(done).getByRole("link") as HTMLAnchorElement).href).toBe("https://github.com/octo/my-game");
  });

  it("public + description + Upload now", async () => {
    api.githubRepoInfo.mockResolvedValue(info());
    api.githubRepoCreate.mockResolvedValue({ slug: "octo/g", url: "https://github.com/octo/g", pushed: true, message: "Connected to github.com/octo/g" });
    const c = await show();
    fireEvent.change(within(c).getByRole("textbox", { name: "Repo name" }), { target: { value: "g" } });
    fireEvent.click(within(c).getByRole("radio", { name: /Public/ }));
    fireEvent.change(within(c).getByRole("textbox", { name: /Description/ }), { target: { value: "Farm" } });
    fireEvent.click(within(c).getByRole("checkbox", { name: /Upload now/ }));
    fireEvent.click(within(c).getByRole("button", { name: "Put it on GitHub" }));
    expect(within(c).getByRole("group", { name: "Create the GitHub repo" }).textContent).toMatch(/public repo .* and upload dev/);
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Yes, create it" })));
    expect(api.githubRepoCreate).toHaveBeenCalledWith({ projectId: "p1", name: "g", visibility: "public", description: "Farm", push: true });
  });

  it("Upload now off dev is blocked; Cancel closes the confirm", async () => {
    api.githubRepoInfo.mockResolvedValue(info({ branch: "main" }));
    const c = await show();
    fireEvent.click(within(c).getByRole("checkbox", { name: /Upload now/ }));
    expect((within(c).getByRole("button", { name: "Put it on GitHub" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(c).getByRole("checkbox", { name: /Upload now/ }));
    fireEvent.click(within(c).getByRole("button", { name: "Put it on GitHub" }));
    fireEvent.click(within(c).getByRole("button", { name: "Cancel" }));
    expect(within(c).queryByRole("group", { name: "Create the GitHub repo" })).toBeNull();
  });

  it("warns about Unity ignores and adds them after a confirm; warns about big files", async () => {
    api.githubRepoInfo.mockResolvedValue(info({ missingIgnores: ["Library/", "Temp/"], largeFiles: [{ path: "Assets/Big.psd", sizeBytes: 150 * 1024 * 1024 }] }));
    api.githubRepoAddIgnores.mockResolvedValue(info({ largeFiles: [] }));
    const c = await show();
    expect(within(c).getByTestId("github-repo-ignores").textContent).toMatch(/Library, Temp folders/);
    expect(within(c).getByTestId("github-repo-large").textContent).toMatch(/over 100 MB.*Assets\/Big\.psd \(150 MB\)/);
    fireEvent.click(within(c).getByRole("button", { name: "Add them to .gitignore" }));
    expect(api.githubRepoAddIgnores).not.toHaveBeenCalled();
    expect(within(c).getByRole("group", { name: "Add to .gitignore" }).textContent).toMatch(/commit just that file on dev/);
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Yes, add them" })));
    expect(api.githubRepoAddIgnores).toHaveBeenCalledWith("p1");
    expect(within(c).queryByTestId("github-repo-ignores")).toBeNull();
  });

  it("shows gh's refusal (origin exists)", async () => {
    api.githubRepoInfo.mockResolvedValue(info());
    api.githubRepoCreate.mockRejectedValue(new Error("This project is already connected to https://x/y.git."));
    const c = await show();
    fireEvent.click(within(c).getByRole("button", { name: "Put it on GitHub" }));
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Yes, create it" })));
    expect(within(c).getByRole("alert").textContent).toMatch(/already connected/);
  });

  it("an origin that isn't GitHub is shown, with no form or sharing", async () => {
    api.githubRepoInfo.mockResolvedValue(info({ origin: "D:/backup/game.git" }));
    const c = await show();
    expect(within(c).getByTestId("github-repo-connected").textContent).toMatch(/D:\/backup\/game\.git/);
    expect(within(c).queryByTestId("github-share")).toBeNull();
  });
});

describe("Invite a friend", () => {
  it("lists collaborators (not the owner) and invites, with the explainer", async () => {
    api.githubRepoInfo.mockResolvedValue(connected);
    api.githubSharing.mockResolvedValue(sharing());
    const c = await show();
    const s = within(c).getByTestId("github-share");
    expect(s.textContent).toContain(GITHUB_SHARE_EXPLAIN);
    const list = within(s).getByTestId("github-share-list");
    expect(list.textContent).toMatch(/@pal/);
    expect(list.textContent).toMatch(/@newpal.*Invited/);
    expect(list.textContent).not.toMatch(/@octo\b/);
  });

  it("invite asks first, naming the repo and read access", async () => {
    api.githubRepoInfo.mockResolvedValue(connected);
    api.githubSharing.mockResolvedValue(sharing({ invites: [] }));
    api.githubInvite.mockResolvedValue(sharing());
    const c = await show();
    fireEvent.change(within(c).getByRole("textbox", { name: "GitHub username" }), { target: { value: "@newpal" } });
    fireEvent.click(within(c).getByRole("button", { name: "Invite" }));
    expect(api.githubInvite).not.toHaveBeenCalled();
    expect(within(c).getByTestId("github-share-confirm").textContent).toBe(
      "Invite @newpal to octo/my-game with read access? They can download releases and get update notices, but can't change anything.",
    );
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Yes, invite" })));
    expect(api.githubInvite).toHaveBeenCalledWith("p1", "newpal");
    expect(within(c).getByTestId("github-share-list").textContent).toMatch(/@newpal/);
  });

  it("remove and cancel ask first", async () => {
    api.githubRepoInfo.mockResolvedValue(connected);
    api.githubSharing.mockResolvedValue(sharing());
    api.githubRemoveCollaborator.mockResolvedValue(sharing({ collaborators: [] }));
    api.githubCancelInvite.mockResolvedValue(sharing({ collaborators: [], invites: [] }));
    const c = await show();
    fireEvent.click(within(c).getByRole("button", { name: "Remove @pal" }));
    expect(within(c).getByTestId("github-share-confirm").textContent).toMatch(/Remove @pal from octo\/my-game\?/);
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Yes, remove" })));
    expect(api.githubRemoveCollaborator).toHaveBeenCalledWith("p1", "pal");
    fireEvent.click(within(c).getByRole("button", { name: "Cancel invite for @newpal" }));
    expect(within(c).getByTestId("github-share-confirm").textContent).toMatch(/Cancel the invite for @newpal/);
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Yes, cancel it" })));
    expect(api.githubCancelInvite).toHaveBeenCalledWith("p1", 42);
    expect(within(c).getByText("Just you so far.")).toBeTruthy();
  });

  it("signed out on a GitHub project: no sharing, a pointer to Settings", async () => {
    api.githubRepoInfo.mockResolvedValue({ ...connected, gh: { installed: true, signedIn: false } });
    const c = await show();
    expect(within(c).queryByTestId("github-share")).toBeNull();
    expect(c.textContent).toMatch(/Sign in to the GitHub CLI to invite friends: see Settings → GitHub/);
    expect(api.githubSharing).not.toHaveBeenCalled();
  });
});
