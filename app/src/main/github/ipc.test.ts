import { describe, expect, it } from "vitest";
import { GithubChannels } from "@shared/wave12";
import { MEMORY, openStore } from "../store";
import { releasesKey } from "../release/release";
import { registerAppGithub } from "./ipc";
import { fakeGh, json } from "./testkit";

function fakeIpc() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  return { handlers, handle: (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handlers.set(c, fn) };
}

const SIGNED_IN = { stdout: "  ✓ Logged in to github.com account octo (keyring)\n  - Active account: true\n" };

describe("registerAppGithub", () => {
  it("registers github:* and only watches versions in the release history", async () => {
    const store = openStore(MEMORY);
    const p = store.projects.create({ name: "Game", path: "D:/nowhere/game", engine: "unity" });
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN, "run list": json([{ status: "completed", conclusion: "failure", databaseId: 5, url: "u" }]) });
    const ipc = fakeIpc();
    const sent: unknown[] = [];
    const svc = registerAppGithub(ipc, store, {
      windows: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (_c: string, w: unknown) => void sent.push(w) } }] },
      env: {},
      locate: async () => gh.cmd,
      git: () => ({ exec: async () => ({ code: 0, stdout: "https://github.com/octo/game.git\n", stderr: "" }) }) as never,
    });
    expect([...ipc.handlers.keys()].sort()).toEqual(Object.values(GithubChannels).filter((c) => c !== GithubChannels.watchUpdate).sort());
    expect(await ipc.handlers.get(GithubChannels.status)!(null)).toEqual({ installed: true, signedIn: true, login: "octo" });
    await expect(Promise.resolve(ipc.handlers.get(GithubChannels.watchStart)!(null, p.id, "v0.9.5"))).rejects.toThrow(/hasn't been pushed/);
    store.settings.set(releasesKey(p.id), [{ version: "v0.9.5", commit: "abc", notes: "", pushedAt: "2026-11-22T12:00:00Z" }]);
    const w = (await ipc.handlers.get(GithubChannels.watchStart)!(null, p.id, "v0.9.5")) as { phase: string; slug: string };
    expect(w.phase).toBe("failed");
    expect(w.slug).toBe("octo/game");
    expect(sent.length).toBeGreaterThan(0);
    expect(await ipc.handlers.get(GithubChannels.watchGet)!(null, p.id)).toMatchObject({ phase: "failed" });
    svc.stop();
    store.close();
  });

  it("is off under smoke: no gh call at all", async () => {
    const store = openStore(MEMORY);
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN });
    const ipc = fakeIpc();
    registerAppGithub(ipc, store, { windows: { getAllWindows: () => [] }, env: { GREENLIGHT_SMOKE: "1" }, locate: async () => gh.cmd });
    expect(await ipc.handlers.get(GithubChannels.status)!(null)).toEqual({ installed: false, signedIn: false });
    expect(gh.calls()).toHaveLength(0);
    store.close();
  });
});
