import { describe, expect, it } from "vitest";
import type { ReleaseWatch } from "@shared/wave12";
import { createReleaseWatch, watchKey, WATCH_INTERVAL_MS, type ReleaseWatchDeps, type StoredWatch } from "./watch";
import { fakeGh, json, type FakeGh } from "./testkit";

const SIGNED_IN = { stdout: "github.com\n  ✓ Logged in to github.com account octo (keyring)\n  - Active account: true\n" };
const run = (status: string, conclusion = "", id = 42) => ({ status, conclusion, databaseId: id, url: `https://github.com/octo/game/actions/runs/${id}` });

function memSettings() {
  const m = new Map<string, unknown>();
  return {
    map: m,
    get: <T>(k: string) => (m.has(k) ? (m.get(k) as T) : null),
    set: (k: string, v: unknown) => (v === null || v === undefined ? m.delete(k) : m.set(k, v)),
    all: () => Object.fromEntries(m),
  };
}

function setup(gh: FakeGh, over: Partial<ReleaseWatchDeps> = {}) {
  let t = Date.parse("2026-11-22T12:00:00.000Z");
  const queue: (() => void)[] = [];
  const emitted: ReleaseWatch[] = [];
  const settings = memSettings();
  const svc = createReleaseWatch({
    locate: async () => gh.cmd,
    remoteUrl: async () => "git@github.com:octo/game.git",
    pushed: () => true,
    settings,
    emit: (w) => emitted.push(w),
    now: () => new Date(t),
    schedule: (fn, ms) => {
      expect(ms).toBe(WATCH_INTERVAL_MS);
      queue.push(fn);
      return () => {
        const i = queue.indexOf(fn);
        if (i >= 0) queue.splice(i, 1);
      };
    },
    ...over,
  });
  /** Advances the clock and runs the next scheduled poll, waiting for it to settle. */
  const tick = async (ms = WATCH_INTERVAL_MS): Promise<ReleaseWatch> => {
    t += ms;
    const fn = queue.shift();
    if (!fn) throw new Error("nothing scheduled");
    const before = emitted.length;
    fn();
    for (let i = 0; i < 200 && emitted.length === before; i++) await new Promise((r) => setTimeout(r, 10));
    return emitted[emitted.length - 1];
  };
  return { svc, tick, queue, emitted, settings, advance: (ms: number) => (t += ms) };
}

describe("release watch", () => {
  it("goes from waiting to building to released, with the asset names", async () => {
    const gh = fakeGh();
    gh.set({
      "auth status": SIGNED_IN,
      "run list": [json([]), json([run("in_progress")]), json([run("completed", "success")])],
      "release view": json({ url: "https://github.com/octo/game/releases/tag/v0.9.5", publishedAt: "2026-11-22T12:06:00Z", assets: [{ name: "Game-Setup.exe", size: 1 }, { name: "latest.yml" }] }),
    });
    const { svc, tick, queue, settings } = setup(gh);
    const first = await svc.start("p1", "v0.9.5");
    expect(first.phase).toBe("waiting");
    expect(first.slug).toBe("octo/game");
    expect(settings.get<StoredWatch>(watchKey("p1"))).toEqual({ version: "v0.9.5", startedAt: "2026-11-22T12:00:00.000Z" });
    const b = await tick();
    expect(b.phase).toBe("building");
    expect(b.runId).toBe(42);
    expect(settings.get<StoredWatch>(watchKey("p1"))?.runId).toBe(42);
    const done = await tick();
    expect(done.phase).toBe("released");
    expect(done.release).toEqual({ url: "https://github.com/octo/game/releases/tag/v0.9.5", publishedAt: "2026-11-22T12:06:00Z", assets: [{ name: "Game-Setup.exe" }, { name: "latest.yml" }] });
    expect(queue).toHaveLength(0);
    expect(settings.get(watchKey("p1"))).toBeNull();
    expect(svc.get("p1")?.phase).toBe("released");
    expect(svc.get("p1", "v0.9.5")?.phase).toBe("released");
    const runCall = gh.calls().find((c) => c.argv[0] === "run")!;
    expect(runCall.argv).toEqual(["run", "list", "-R", "octo/game", "--branch", "v0.9.5", "--limit", "1", "--json", "status,conclusion,databaseId,url"]);
    expect(gh.calls().find((c) => c.argv[0] === "release")!.argv).toEqual(["release", "view", "v0.9.5", "-R", "octo/game", "--json", "url,assets,publishedAt"]);
    expect(gh.calls().every((c) => c.env.GH_PROMPT_DISABLED === "1" && c.env.GH_NO_UPDATE_NOTIFIER === "1")).toBe(true);
  });

  it("built but no release: phase built", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN, "run list": json([run("completed", "success")]), "release view": { stderr: "release not found", code: 1 } });
    const { svc } = setup(gh);
    expect((await svc.start("p1", "v0.9.5")).phase).toBe("built");
  });

  it("goes from building to failed, then re-runs the failed jobs and passes", async () => {
    const gh = fakeGh();
    gh.set({
      "auth status": SIGNED_IN,
      "run list": [json([run("in_progress")]), json([run("completed", "failure")]), json([run("completed", "failure")]), json([run("queued")]), json([run("completed", "success")])],
      "run rerun": { stdout: "" },
      "release view": json({ url: "https://github.com/octo/game/releases/tag/v0.9.5", publishedAt: null, assets: [] }),
    });
    const { svc, tick, queue, settings } = setup(gh);
    expect((await svc.start("p1", "v0.9.5")).phase).toBe("building");
    const failed = await tick();
    expect(failed.phase).toBe("failed");
    expect(failed.conclusion).toBe("failure");
    expect(failed.runUrl).toBe("https://github.com/octo/game/actions/runs/42");
    expect(queue).toHaveLength(0);

    const again = await svc.rerunFailed("p1", "v0.9.5");
    expect(again.phase).toBe("building");
    expect(again.conclusion).toBeUndefined();
    expect(gh.calls().find((c) => c.argv[1] === "rerun")!.argv).toEqual(["run", "rerun", "42", "--failed", "-R", "octo/game"]);
    expect(settings.get<StoredWatch>(watchKey("p1"))?.runId).toBe(42);
    // GitHub still reports the old failed attempt right after the re-run: ignored during the grace period.
    expect((await tick()).phase).toBe("building");
    expect((await tick()).phase).toBe("building");
    expect((await tick()).phase).toBe("released");
  });

  it("refuses to re-run unless the build failed, and reports gh's error", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN, "run list": json([run("completed", "failure")]), "run rerun": { stderr: "HTTP 403: Must have admin rights", code: 1 } });
    const { svc } = setup(gh);
    await expect(svc.rerunFailed("p1", "v0.9.5")).rejects.toThrow(/no failed build/);
    await svc.start("p1", "v0.9.5");
    await expect(svc.rerunFailed("p1", "v0.9.5")).rejects.toThrow(/didn't re-run the build: HTTP 403/);
  });

  it("times out after 40 minutes", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN, "run list": json([run("in_progress")]) });
    const { svc, tick, queue, settings } = setup(gh);
    await svc.start("p1", "v0.9.5");
    expect((await tick(39 * 60_000)).phase).toBe("building");
    const out = await tick(60_000);
    expect(out.phase).toBe("timed-out");
    expect(out.message).toMatch(/didn't finish within 40 minutes/);
    expect(queue).toHaveLength(0);
    expect(settings.get(watchKey("p1"))).toBeNull();
  });

  it("without gh signed in: no-gh, and nothing is polled", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": { stderr: "You are not logged into any GitHub hosts.", code: 1 } });
    const { svc, queue } = setup(gh);
    expect((await svc.start("p1", "v0.9.5")).phase).toBe("no-gh");
    expect(queue).toHaveLength(0);
    const none = setup(gh, { locate: async () => null });
    expect((await none.svc.start("p1", "v0.9.5")).phase).toBe("no-gh");
  });

  it("not a GitHub remote: not-github", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN });
    const { svc } = setup(gh, { remoteUrl: async () => "D:\\repos\\game.git" });
    expect((await svc.start("p1", "v0.9.5")).phase).toBe("not-github");
  });

  it("only watches versions Greenlight pushed", async () => {
    const gh = fakeGh();
    const { svc } = setup(gh, { pushed: () => false });
    await expect(svc.start("p1", "v9.9.9")).rejects.toThrow(/hasn't been pushed/);
  });

  it("is off when disabled (smoke): gh never runs", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN });
    const { svc } = setup(gh, { enabled: false });
    expect(await svc.status()).toEqual({ installed: false, signedIn: false });
    expect((await svc.start("p1", "v0.9.5")).phase).toBe("no-gh");
    await svc.resume();
    expect(gh.calls()).toHaveLength(0);
  });

  it("resumes an unfinished watch from the settings repo after a restart", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN, "run list": json([run("in_progress", "", 77)]) });
    const { svc, settings, queue } = setup(gh);
    settings.set(watchKey("p1"), { version: "v0.9.5", startedAt: "2026-11-22T11:50:00.000Z", runId: 77 });
    settings.set(watchKey("broken"), { nope: true });
    await svc.resume();
    const w = svc.get("p1")!;
    expect(w.phase).toBe("building");
    expect(w.startedAt).toBe("2026-11-22T11:50:00.000Z");
    expect(w.runId).toBe(77);
    expect(queue).toHaveLength(1);
    expect(settings.get(watchKey("broken"))).toBeNull();
  });

  it("keeps polling through a gh hiccup, with a message", async () => {
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN, "run list": [{ stderr: "error connecting to api.github.com", code: 1 }, json([run("in_progress")])] });
    const { svc, tick } = setup(gh);
    const w = await svc.start("p1", "v0.9.5");
    expect(w.phase).toBe("waiting");
    expect(w.message).toMatch(/error connecting/);
    const b = await tick();
    expect(b.phase).toBe("building");
    expect(b.message).toBeUndefined();
  });
});
