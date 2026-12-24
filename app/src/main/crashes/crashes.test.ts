// crash-history: marker lifecycle, heartbeat, System log parsing, matching, wevtutil failure and the IPC.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CRASH_RECORDS_KEY, CrashHistoryChannels } from "@shared/wave13";
import { MEMORY, openStore, type Store } from "../store";
import {
  createCrashHistory,
  createSessionMarker,
  matchCrash,
  parseSystemEvents,
  readSystemRestarts,
  registerCrashHistoryIpc,
  SESSION_FILE,
  startCrashWatch,
  WEVTUTIL_ARGS,
  type WevtutilRunner,
} from "./index";

const FIXTURE = readFileSync(join(__dirname, "fixtures", "system-events.xml"), "utf8");

let dir: string;
let store: Store;
let clock: Date;
const now = (): Date => clock;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gl-crashes-"));
  store = openStore(MEMORY);
  clock = new Date("2026-12-05T18:00:00.000Z");
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A fake interval: tick() runs the heartbeat. */
function fakeTimer() {
  let fn: (() => void) | null = null;
  let cleared = false;
  return {
    setInterval: (f: () => void, ms: number) => {
      expect(ms).toBe(60_000);
      fn = f;
      return 1;
    },
    clearInterval: () => {
      cleared = true;
    },
    tick: () => fn?.(),
    get cleared() {
      return cleared;
    },
  };
}

const neverRun: WevtutilRunner = async () => {
  throw new Error("wevtutil should not run");
};

function watch(over: { wevtutil?: WevtutilRunner; platform?: string; timer?: ReturnType<typeof fakeTimer> } = {}) {
  const timer = over.timer ?? fakeTimer();
  const w = startCrashWatch({
    userData: dir,
    settings: store.settings,
    now,
    pid: 4242,
    platform: over.platform ?? "win32",
    wevtutil: over.wevtutil ?? neverRun,
    setInterval: timer.setInterval,
    clearInterval: timer.clearInterval,
  });
  return { w, timer };
}

describe("session marker", () => {
  it("is written at startup with the start time and pid, and a clean quit removes it", () => {
    const m = createSessionMarker({ dir, now, pid: 77 });
    expect(m.start()).toBeNull();
    const path = join(dir, SESSION_FILE);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ startedAt: clock.toISOString(), pid: 77, heartbeatAt: clock.toISOString() });
    m.clear();
    expect(existsSync(path)).toBe(false);
    // A fresh start after a clean quit finds nothing.
    expect(createSessionMarker({ dir, now, pid: 78 }).start()).toBeNull();
  });

  it("a leftover marker from a session that didn't quit is returned at the next start", () => {
    createSessionMarker({ dir, now, pid: 77 }).start();
    clock = new Date("2026-12-05T19:00:00.000Z");
    const left = createSessionMarker({ dir, now, pid: 78 }).start();
    expect(left).toEqual({ startedAt: "2026-12-05T18:00:00.000Z", pid: 77, heartbeatAt: "2026-12-05T18:00:00.000Z" });
    expect(JSON.parse(readFileSync(join(dir, SESSION_FILE), "utf8")).pid).toBe(78);
  });

  it("the heartbeat moves heartbeatAt forward and keeps startedAt", () => {
    const m = createSessionMarker({ dir, now, pid: 77 });
    m.start();
    clock = new Date("2026-12-05T18:01:00.000Z");
    m.heartbeat();
    const saved = JSON.parse(readFileSync(join(dir, SESSION_FILE), "utf8"));
    expect(saved).toEqual({ startedAt: "2026-12-05T18:00:00.000Z", pid: 77, heartbeatAt: "2026-12-05T18:01:00.000Z" });
    m.clear();
    m.heartbeat(); // after a clean quit the heartbeat doesn't bring the marker back
    expect(existsSync(join(dir, SESSION_FILE))).toBe(false);
  });

  it("a broken marker file is ignored", () => {
    writeFileSync(join(dir, SESSION_FILE), "{not json");
    expect(createSessionMarker({ dir, now, pid: 1 }).start()).toBeNull();
  });
});

describe("System log", () => {
  it("parses 41, 1001 with its bugcheck code and 6008, keeping only id, time and code", () => {
    const events = parseSystemEvents(FIXTURE);
    expect(events).toEqual([
      { id: 41, at: "2026-12-05T18:03:12.451Z" },
      { id: 1001, at: "2026-12-05T18:03:40.000Z", bugcheck: "0x1A" },
      { id: 6008, at: "2026-12-01T09:15:00.000Z" },
    ]);
    for (const e of events) expect(Object.keys(e).every((k) => ["id", "at", "bugcheck"].includes(k))).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/SECRET|Someone|MEMORY|S-1-5/);
  });

  it("reads the code from 'bugcheck was:' when there's no param1", () => {
    const xml = "<Event><System><EventID>1001</EventID><TimeCreated SystemTime='2026-12-05T18:00:00Z'/></System><RenderingInfo><Message>The computer has rebooted from a bugcheck.  The bugcheck was: 0x0000003b (0x1, 0x2).</Message></RenderingInfo></Event>";
    expect(parseSystemEvents(xml)).toEqual([{ id: 1001, at: "2026-12-05T18:00:00.000Z", bugcheck: "0x3B" }]);
  });

  it("asks wevtutil for only these ids, newest 20, as XML", async () => {
    const seen: string[][] = [];
    const out = await readSystemRestarts(async (args) => (seen.push(args), FIXTURE), "win32");
    expect(seen).toEqual([WEVTUTIL_ARGS]);
    expect(WEVTUTIL_ARGS).toEqual(["qe", "System", "/q:*[System[(EventID=41 or EventID=1001 or EventID=6008)]]", "/c:20", "/rd:true", "/f:xml"]);
    expect(out).toHaveLength(3);
  });

  it("is null when wevtutil fails or isn't Windows", async () => {
    expect(await readSystemRestarts(async () => Promise.reject(new Error("Access is denied.")), "win32")).toBeNull();
    expect(await readSystemRestarts(neverRun, "darwin")).toBeNull();
  });
});

describe("matching", () => {
  const events = parseSystemEvents(FIXTURE);
  it("a restart within 10 minutes makes it a system crash with the code", () => {
    expect(matchCrash("2026-12-05T17:55:00.000Z", events)).toEqual({ at: "2026-12-05T17:55:00.000Z", kind: "system-crash", bugcheck: "0x1A" });
    expect(matchCrash("2026-12-01T09:24:00.000Z", events)).toEqual({ at: "2026-12-01T09:24:00.000Z", kind: "system-crash", bugcheck: null });
  });
  it("further than 10 minutes, or no log, is just unexpected", () => {
    expect(matchCrash("2026-12-05T17:50:00.000Z", events)).toEqual({ at: "2026-12-05T17:50:00.000Z", kind: "unexpected" });
    expect(matchCrash("2026-12-05T18:15:00.000Z", events)).toEqual({ at: "2026-12-05T18:15:00.000Z", kind: "unexpected" });
    expect(matchCrash("2026-12-05T18:00:00.000Z", null)).toEqual({ at: "2026-12-05T18:00:00.000Z", kind: "unexpected" });
  });
});

describe("crash watch", () => {
  it("a clean run leaves no record and no marker", async () => {
    const { w, timer } = watch();
    await w.ready;
    expect(existsSync(join(dir, SESSION_FILE))).toBe(true);
    w.stop();
    expect(timer.cleared).toBe(true);
    expect(existsSync(join(dir, SESSION_FILE))).toBe(false);
    const again = watch();
    await again.w.ready;
    expect(store.settings.get(CRASH_RECORDS_KEY)).toBeNull();
  });

  it("a leftover marker produces a record at its last heartbeat, matched to the System log", async () => {
    const first = watch();
    clock = new Date("2026-12-05T18:01:00.000Z");
    first.timer.tick(); // heartbeat at 18:01, then the PC crashes (no stop)
    clock = new Date("2026-12-05T18:06:00.000Z");
    const { w } = watch({ wevtutil: async () => FIXTURE });
    await w.ready;
    expect(w.history.records()).toEqual([{ at: "2026-12-05T18:01:00.000Z", kind: "system-crash", bugcheck: "0x1A" }]);
  });

  it("falls back to 'closed unexpectedly' when wevtutil fails", async () => {
    watch();
    const { w } = watch({ wevtutil: async () => Promise.reject(new Error("denied")) });
    await w.ready;
    expect(w.history.records()).toEqual([{ at: "2026-12-05T18:00:00.000Z", kind: "unexpected" }]);
  });

  it("does nothing on a Mac: no marker, no records", async () => {
    watch({ platform: "darwin" });
    const { w } = watch({ platform: "darwin" });
    await w.ready;
    expect(existsSync(join(dir, SESSION_FILE))).toBe(false);
    expect(w.history.records()).toEqual([]);
    w.stop();
  });

  it("off Windows it never runs wevtutil", async () => {
    watch({ platform: "linux" });
    const { w } = watch({ platform: "linux" });
    await w.ready;
    expect(w.history.records()).toEqual([{ at: "2026-12-05T18:00:00.000Z", kind: "unexpected" }]);
  });
});

describe("history", () => {
  it("keeps the last 20, newest first", () => {
    const h = createCrashHistory({ settings: store.settings, now });
    for (let i = 0; i < 25; i++) h.add({ at: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(), kind: "unexpected" });
    const r = h.records();
    expect(r).toHaveLength(20);
    expect(r[0]!.at).toBe("2026-11-25T00:00:00.000Z");
    expect(r[19]!.at).toBe("2026-11-06T00:00:00.000Z");
  });

  it("dismiss hides the banner for 7 days, over IPC", async () => {
    const h = createCrashHistory({ settings: store.settings, now });
    h.add({ at: "2026-12-04T10:00:00.000Z", kind: "system-crash", bugcheck: "0x1A" });
    h.add({ at: "2026-12-05T10:00:00.000Z", kind: "system-crash", bugcheck: null });
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    registerCrashHistoryIpc({ handle: (c, l) => handlers.set(c, l) }, h);
    expect(await handlers.get(CrashHistoryChannels.summary)!(null)).toMatchObject({ systemCrashes: 2, showBanner: true });
    expect(await handlers.get(CrashHistoryChannels.dismiss)!(null)).toMatchObject({ showBanner: false });
    // A new crash a day later: still dismissed.
    clock = new Date("2026-12-06T18:00:00.000Z");
    h.add({ at: "2026-12-06T10:00:00.000Z", kind: "system-crash" });
    expect(h.summary().showBanner).toBe(false);
    clock = new Date("2026-12-12T17:59:00.000Z");
    expect(h.summary().showBanner).toBe(false);
    clock = new Date("2026-12-12T18:00:00.000Z");
    expect(h.summary()).toMatchObject({ systemCrashes: 1, showBanner: false }); // 12-04 and 12-05 are now older than 7 days
    h.add({ at: "2026-12-12T10:00:00.000Z", kind: "system-crash" });
    expect(h.summary()).toMatchObject({ systemCrashes: 2, showBanner: true });
  });
});
