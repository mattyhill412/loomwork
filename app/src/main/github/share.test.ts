import { describe, expect, it } from "vitest";
import { GITHUB_INVITE_PERMISSION } from "@shared/wave12";
import { REPO_ERRORS } from "./repo";
import { createGithubShare, parseCollaborators, parseInvites, SHARE_ERRORS, shareArgs } from "./share";
import { fakeGh, json, type FakeGh } from "./testkit";

const SIGNED_IN = { stdout: "github.com\n  ✓ Logged in to github.com account octo (keyring)\n  - Active account: true\n" };
const SIGNED_OUT = { stderr: "You are not logged into any GitHub hosts.\n", code: 1 };
const COLLAB_KEY = "api repos/octo/game/collaborators?per_page=100";
const INVITE_KEY = "api repos/octo/game/invitations?per_page=100";

const COLLABS = [
  { login: "octo", role_name: "admin", permissions: { admin: true } },
  { login: "pal", role_name: "read" },
  { login: "bad name!" },
];
const INVITES = [{ id: 42, invitee: { login: "newpal" }, permissions: "read", created_at: "2026-11-22T10:00:00Z" }, { id: "x" }];

function setup(origin: string | null = "https://github.com/octo/game.git", gh: FakeGh | null = fakeGh()) {
  const svc = createGithubShare({
    getProject: (id) => (id === "p1" ? { id: "p1", path: "D:/nowhere/game", engine: "unity" } : null),
    git: () => ({ exec: async () => (origin ? { code: 0, stdout: `${origin}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "" }) }),
    locate: async () => gh?.cmd ?? null,
  });
  return { svc, gh };
}
const argvs = (gh: FakeGh) => gh.calls().map((c) => c.argv);

describe("parsing", () => {
  it("collaborators: marks the owner, drops junk", () => {
    expect(parseCollaborators(COLLABS, "octo")).toEqual([
      { login: "octo", role: "admin", owner: true },
      { login: "pal", role: "read" },
    ]);
    expect(parseCollaborators({ message: "Not Found" }, "octo")).toEqual([]);
  });
  it("invites: id and login, nothing else", () => {
    expect(parseInvites(INVITES)).toEqual([{ id: 42, login: "newpal", permission: "read", createdAt: "2026-11-22T10:00:00Z" }]);
  });
});

describe("sharing (fake gh)", () => {
  it("lists collaborators and pending invites", async () => {
    const { svc, gh } = setup();
    gh!.set({ "auth status": SIGNED_IN, [COLLAB_KEY]: json(COLLABS), [INVITE_KEY]: json(INVITES) });
    expect(await svc.list("p1")).toEqual({
      slug: "octo/game",
      collaborators: [
        { login: "octo", role: "admin", owner: true },
        { login: "pal", role: "read" },
      ],
      invites: [{ id: 42, login: "newpal", permission: "read", createdAt: "2026-11-22T10:00:00Z" }],
    });
    expect(argvs(gh!)).toContainEqual(["api", "repos/octo/game/collaborators?per_page=100"]);
    expect(argvs(gh!)).toContainEqual(["api", "repos/octo/game/invitations?per_page=100"]);
  });

  it("invites with read access, then lists again", async () => {
    const { svc, gh } = setup();
    gh!.set({ "auth status": SIGNED_IN, "api PUT": json({ id: 43 }), [COLLAB_KEY]: json([]), [INVITE_KEY]: json([{ id: 43, invitee: { login: "friend" } }]) });
    const s = await svc.invite("p1", " @friend ");
    expect(s.invites.map((i) => i.login)).toEqual(["friend"]);
    expect(GITHUB_INVITE_PERMISSION).toBe("pull");
    expect(argvs(gh!)).toContainEqual(["api", "-X", "PUT", "repos/octo/game/collaborators/friend", "-f", "permission=pull"]);
  });

  it("rejects bad usernames and yourself before calling GitHub", async () => {
    const { svc, gh } = setup();
    gh!.set({ "auth status": SIGNED_IN });
    await expect(svc.invite("p1", "no spaces")).rejects.toThrow(SHARE_ERRORS.badLogin);
    await expect(svc.invite("p1", "-X")).rejects.toThrow(SHARE_ERRORS.badLogin);
    await expect(svc.invite("p1", "OCTO")).rejects.toThrow(SHARE_ERRORS.self);
    expect(argvs(gh!).some((a) => a[0] === "api")).toBe(false);
  });

  it("removes a collaborator and cancels an invite", async () => {
    const { svc, gh } = setup();
    gh!.set({ "auth status": SIGNED_IN, "api DELETE": { stdout: "" }, [COLLAB_KEY]: json([]), [INVITE_KEY]: json([]) });
    await svc.removeCollaborator("p1", "pal");
    await svc.cancelInvite("p1", 42);
    expect(argvs(gh!)).toContainEqual(shareArgs.removeCollaborator("octo/game", "pal"));
    expect(argvs(gh!)).toContainEqual(["api", "-X", "DELETE", "repos/octo/game/invitations/42"]);
    await expect(svc.cancelInvite("p1", -1)).rejects.toThrow();
  });

  it("reports gh's error line", async () => {
    const { svc, gh } = setup();
    gh!.set({ "auth status": SIGNED_IN, "api PUT": { stderr: "gh: Not Found (HTTP 404)\n", code: 1 } });
    await expect(svc.invite("p1", "ghost")).rejects.toThrow("Couldn't invite @ghost: gh: Not Found (HTTP 404)");
  });

  it("signed out, no gh, or not on GitHub", async () => {
    const out = setup();
    out.gh!.set({ "auth status": SIGNED_OUT });
    await expect(out.svc.list("p1")).rejects.toThrow(REPO_ERRORS.signedOut);
    await expect(out.svc.invite("p1", "friend")).rejects.toThrow(REPO_ERRORS.signedOut);
    expect(argvs(out.gh!).every((a) => a[0] === "auth")).toBe(true);
    await expect(setup(undefined, null).svc.list("p1")).rejects.toThrow(REPO_ERRORS.noGh);
    await expect(setup(null).svc.list("p1")).rejects.toThrow(SHARE_ERRORS.notGithub);
    await expect(setup("https://gitlab.com/a/b.git").svc.list("p1")).rejects.toThrow(SHARE_ERRORS.notGithub);
  });
});
