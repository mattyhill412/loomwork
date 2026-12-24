import { describe, expect, it } from "vitest";
import { GithubRepoChannels } from "@shared/wave12";
import { fakeGh } from "../github/testkit";
import { registerAppGithubRepo } from "./github";

function fakeIpc() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  return { handlers, handle: (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handlers.set(c, fn) };
}

const store = { projects: { get: (id: string) => (id === "p1" ? { id: "p1", path: "D:/nowhere/my game", engine: "godot" } : null) } };
const noOrigin = () => ({ exec: async () => ({ code: 1, stdout: "", stderr: "" }) });

describe("githubRepo:* IPC", () => {
  it("registers every channel and validates input", async () => {
    const ipc = fakeIpc();
    const gh = fakeGh();
    registerAppGithubRepo(ipc, store, { env: {}, locate: async () => gh.cmd, git: noOrigin });
    expect([...ipc.handlers.keys()].sort()).toEqual(Object.values(GithubRepoChannels).sort());
    await expect(Promise.resolve().then(() => ipc.handlers.get(GithubRepoChannels.info)!(null, ""))).rejects.toThrow(/projectId/);
    await expect(Promise.resolve().then(() => ipc.handlers.get(GithubRepoChannels.cancelInvite)!(null, "p1", "42"))).rejects.toThrow(/number/);
    await expect(Promise.resolve().then(() => ipc.handlers.get(GithubRepoChannels.create)!(null, null))).rejects.toThrow(/object/);
  });

  it("off under smoke: info works and gh is never run", async () => {
    const ipc = fakeIpc();
    const gh = fakeGh();
    registerAppGithubRepo(ipc, store, { env: { GREENLIGHT_SMOKE: "1" }, locate: async () => gh.cmd, git: noOrigin });
    const info = (await ipc.handlers.get(GithubRepoChannels.info)!(null, "p1")) as { gh: unknown; suggestedName: string };
    expect(info.gh).toEqual({ installed: false, signedIn: false });
    expect(info.suggestedName).toBe("my-game");
    await expect(ipc.handlers.get(GithubRepoChannels.create)!(null, { projectId: "p1", name: "x", visibility: "private", push: false })).rejects.toThrow(/Settings → GitHub/);
    expect(gh.calls()).toEqual([]);
  });
});
