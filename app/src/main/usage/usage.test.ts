import { appendFileSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { UsageRunTag, UsageSettings } from "@shared/wave8";
import { UsageChannels } from "@shared/wave8";
import { UsagePlusChannels } from "@shared/wave9";
import { fakeClaude } from "../agents/testkit";
import { runAgent } from "../agents/runAgent";
import { MEMORY, openStore, type Store } from "../store";
import { buildReport, computeWindows, summarize, weekRange, warningState, type AggregateInput } from "./aggregate";
import { claudeLogsDir, parseUsageLine } from "./logs";
import { costUsd, normalizeModel, priceFor } from "./prices";
import type { StoredEntry } from "./repo";
import { createUsageService, USAGE_SETTINGS_KEY, type UsageService } from "./service";
import { registerUsageIpc } from "./ipc";
import { setUsageTagSink } from "./tags";

const dirs: string[] = [];
const stores: Store[] = [];
const services: UsageService[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.stop();
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "greenlight-usage-"));
  dirs.push(d);
  return d;
};

interface LineOpts {
  session?: string;
  id?: string;
  req?: string;
  ts?: string;
  model?: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheCreate?: number;
  split?: { m5?: number; h1?: number };
  text?: string;
}

/** One assistant line in Claude Code's session log format. */
function line(o: LineOpts = {}): string {
  const usage: Record<string, unknown> = {
    input_tokens: o.input ?? 10,
    output_tokens: o.output ?? 20,
    cache_read_input_tokens: o.cacheRead ?? 0,
    cache_creation_input_tokens: o.cacheCreate ?? 0,
  };
  if (o.split) usage["cache_creation"] = { ephemeral_5m_input_tokens: o.split.m5 ?? 0, ephemeral_1h_input_tokens: o.split.h1 ?? 0 };
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: "assistant",
    sessionId: o.session ?? "s1",
    timestamp: o.ts ?? "2026-11-20T10:00:00.000Z",
    requestId: o.req ?? "req_1",
    uuid: "u-" + (o.id ?? "m1"),
    cwd: "C:\\secret\\folder",
    message: {
      id: o.id ?? "msg_1",
      type: "message",
      role: "assistant",
      model: o.model ?? "claude-opus-5-5",
      content: [{ type: "text", text: o.text ?? "hello" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "echo TOOL-INPUT-SECRET" } }],
      usage,
    },
  });
}

const userLine = (text: string): string =>
  JSON.stringify({ type: "user", sessionId: "s1", timestamp: "2026-11-20T10:00:00.000Z", message: { role: "user", content: text } });

/** A temp CLAUDE_CONFIG_DIR with `projects/<folder>/<file>.jsonl` logs. */
function logs() {
  const cfg = temp();
  const root = join(cfg, "projects");
  mkdirSync(root, { recursive: true });
  const write = (rel: string, lines: string[], end = "\n"): string => {
    const p = join(root, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, lines.join("\n") + (lines.length ? end : ""));
    return p;
  };
  return { cfg, root, write };
}

function service(root: string | null, opts: { now?: Date; settings?: Partial<UsageSettings>; yieldEvery?: number } = {}) {
  const store = openStore(MEMORY);
  stores.push(store);
  if (opts.settings) store.settings.set(USAGE_SETTINGS_KEY, { plan: "unknown", windowWarnTokens: null, weekWarnTokens: null, weeklyReset: null, includeOutside: true, ...opts.settings });
  const emitted: unknown[] = [];
  const svc = createUsageService({
    db: store.db,
    settings: store.settings,
    logsDir: root,
    now: () => opts.now ?? new Date("2026-11-20T12:00:00.000Z"),
    emit: (s) => emitted.push(s),
    projectName: (id) => store.projects.get(id)?.name,
    ...(opts.yieldEvery ? { yieldEvery: opts.yieldEvery } : {}),
  });
  services.push(svc);
  return { store, svc, emitted };
}

const entry = (ts: Date | string, o: Partial<StoredEntry> = {}): StoredEntry => ({
  sessionId: "s1",
  ts: typeof ts === "string" ? ts : ts.toISOString(),
  model: "claude-opus-5-5",
  input: 100,
  output: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  cacheRead: 0,
  costUsd: 0,
  ...o,
});

const settings = (o: Partial<UsageSettings> = {}): UsageSettings => ({ plan: "unknown", windowWarnTokens: null, weekWarnTokens: null, weeklyReset: null, includeOutside: true, ...o });

describe("log folder", () => {
  it("uses CLAUDE_CONFIG_DIR when set, otherwise ~/.claude", () => {
    expect(claudeLogsDir({ CLAUDE_CONFIG_DIR: "D:\\cfg" }, "C:\\Users\\x")).toBe(join("D:\\cfg", "projects"));
    expect(claudeLogsDir({}, "C:\\Users\\x")).toBe(join("C:\\Users\\x", ".claude", "projects"));
  });

  it("sets logsMissing (and logsDir) when the folder is missing, without throwing", async () => {
    const missing = join(temp(), "nope", "projects");
    const { svc } = service(missing);
    const s = await svc.usageRescan();
    expect(s.logsMissing).toBe(true);
    expect(s.logsDir).toBe(missing);
    expect(s.recentWindows).toEqual([]);
  });
});

describe("parsing lines", () => {
  it("splits cache writes by lifetime, falling back to cache_creation_input_tokens as 5m", () => {
    const split = parseUsageLine(line({ cacheCreate: 999, split: { m5: 30, h1: 70 }, cacheRead: 5 }), "p")!;
    expect(split).toMatchObject({ cacheWrite5m: 30, cacheWrite1h: 70, cacheRead: 5, input: 10, output: 20, key: "msg_1:req_1", sessionId: "s1", logProject: "p" });
    const fallback = parseUsageLine(line({ cacheCreate: 40 }), "p")!;
    expect(fallback).toMatchObject({ cacheWrite5m: 40, cacheWrite1h: 0 });
  });

  it("skips synthetic models, other line types and malformed lines", () => {
    expect(parseUsageLine(line({ model: "<synthetic>" }), "p")).toBeNull();
    expect(parseUsageLine(userLine("hi"), "p")).toBeNull();
    expect(parseUsageLine('{"type":"assistant","message":{"usage":', "p")).toBeNull();
    expect(parseUsageLine('{"type":"assistant","usage":1}', "p")).toBeNull();
    expect(parseUsageLine("not json at all", "p")).toBeNull();
  });
});

describe("scanning", () => {
  it("dedupes a message written over several lines, keeping the last values", async () => {
    const l = logs();
    l.write("C--game/s1.jsonl", [line({ output: 1 }), userLine("x"), line({ output: 5 }), line({ output: 9 }), line({ id: "msg_2", output: 1 })]);
    const { svc, emitted } = service(l.root);
    expect(await svc.scan()).toBe(true);
    const r = await svc.usageReport("all");
    expect(r.totals.messages).toBe(2);
    expect(r.totals.output).toBe(10);
    expect(emitted).toHaveLength(1);
    expect(await svc.scan()).toBe(false); // nothing new
    expect(emitted).toHaveLength(1);
  });

  it("reads subagent transcripts in subfolders", async () => {
    const l = logs();
    l.write("C--game/s1.jsonl", [line()]);
    l.write("C--game/s1/subagents/agent-1.jsonl", [line({ id: "msg_sub" })]);
    const { svc } = service(l.root);
    await svc.scan();
    expect((await svc.usageReport("all")).totals.messages).toBe(2);
  });

  it("reads only appended bytes, waits for a partial last line, and re-reads a shrunk file", async () => {
    const l = logs();
    const file = l.write("C--game/s1.jsonl", [line({ id: "a" })]);
    const { svc } = service(l.root);
    await svc.scan();
    const half = line({ id: "b", output: 7 });
    appendFileSync(file, half.slice(0, 40));
    expect(await svc.scan()).toBe(false); // partial line: not consumed yet
    appendFileSync(file, half.slice(40) + "\n");
    expect(await svc.scan()).toBe(true);
    let r = await svc.usageReport("all");
    expect(r.totals.messages).toBe(2);
    expect(r.totals.output).toBe(27);

    // Rewritten shorter (e.g. compacted): read again from the start; upserts mean nothing doubles.
    truncateSync(file, 0);
    appendFileSync(file, line({ id: "c", output: 1 }) + "\n");
    expect(await svc.scan()).toBe(true);
    r = await svc.usageReport("all");
    expect(r.totals.messages).toBe(3);
  });

  it("keeps only Loomwork's sessions when includeOutside is off", async () => {
    const l = logs();
    l.write("C--game/s1.jsonl", [line({ session: "gl", id: "m1" })]);
    l.write("C--other/s2.jsonl", [line({ session: "outside", id: "m2" })]);
    const { svc, store } = service(l.root, { settings: { includeOutside: false } });
    svc.saveTag({ sessionId: "gl", kind: "chat", chatKey: "c1", label: "Crabs", startedAt: "2026-11-20T09:00:00.000Z" });
    await svc.scan();
    const r = await svc.usageReport("all");
    expect(r.totals.messages).toBe(1);
    expect(r.outside.messages).toBe(0);
    expect(r.byKind.map((b) => b.key)).toEqual(["chat"]);
    const n = (store.db.prepare("SELECT COUNT(*) AS n FROM usage_entries").get() as { n: number }).n;
    expect(n).toBe(1); // the outside session wasn't stored at all
  });

  it("never stores message text, tool input or anything but the usage fields (privacy)", async () => {
    const l = logs();
    l.write("C--game/s1.jsonl", [userLine("USER-PROMPT-SECRET"), line({ text: "ASSISTANT-TEXT-SECRET" })]);
    const { svc, store } = service(l.root);
    await svc.scan();
    const cols = (store.db.prepare("PRAGMA table_info(usage_entries)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(["key", "session_id", "ts", "model", "input", "output", "cache_write_5m", "cache_write_1h", "cache_read", "cost_usd", "log_project"]);
    const dump = JSON.stringify([
      store.db.prepare("SELECT * FROM usage_entries").all(),
      store.db.prepare("SELECT * FROM usage_files").all(),
      store.db.prepare("SELECT * FROM usage_runs").all(),
      store.db.prepare("SELECT * FROM settings").all(),
    ]);
    expect(dump).toContain("msg_1:req_1");
    for (const secret of ["SECRET", "hello", "echo", "secret\\\\folder", "Bash"]) expect(dump).not.toContain(secret);
    const report = JSON.stringify([await svc.usageReport("all"), await svc.usageSummary()]);
    expect(report).not.toContain("SECRET");
  });

  it("never blocks the event loop for long while scanning ~50 MB of logs", async () => {
    const l = logs();
    // 40 files x ~1.25 MB: assistant lines with big text plus big tool-result user lines (like real histories).
    const big = "x".repeat(2000);
    for (let f = 0; f < 40; f++) {
      const lines: string[] = [];
      for (let i = 0; i < 250; i++) {
        lines.push(line({ session: `s${f}`, id: `m${f}-${i}`, text: big }));
        lines.push(userLine(big + big));
      }
      l.write(`C--proj${f % 4}/s${f}.jsonl`, lines);
    }
    const { svc } = service(l.root);
    let maxGap = 0;
    let last = performance.now();
    const tick = setInterval(() => {
      const t = performance.now();
      maxGap = Math.max(maxGap, t - last);
      last = t;
    }, 5);
    try {
      await svc.scan();
    } finally {
      clearInterval(tick);
    }
    expect((await svc.usageReport("all")).totals.messages).toBe(40 * 250);
    expect(maxGap).toBeLessThan(100);
  }, 60_000);
});

describe("prices", () => {
  it("prices a known model, a dated id and an unknown model", () => {
    expect(priceFor("claude-opus-5-5")).toMatchObject({ input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8 });
    expect(normalizeModel("claude-sonnet-4-5-20250929")).toBe("claude-sonnet-4-5");
    expect(priceFor("claude-sonnet-4-5-20250929")).toMatchObject({ input: 3, output: 15 });
    expect(priceFor("claude-fable-5-2")).toMatchObject({ cacheWrite5m: 10, cacheWrite1h: 16 });
    expect(priceFor("claude-opus-5")).toMatchObject({ input: 5 }); // not confused with opus-5-5
    expect(priceFor("gpt-9")).toBeNull();
    const t = { input: 1_000_000, output: 1_000_000, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 1_000_000 };
    expect(costUsd("claude-opus-5-5", t)).toBeCloseTo(24.2);
    expect(costUsd("gpt-9", t)).toBe(0);
  });

  it("marks unknown models as unpriced in byModel", () => {
    const now = new Date(2026, 10, 20, 12).getTime();
    const r = buildReport({ entries: [entry(new Date(2026, 10, 20, 9), { model: "mystery-1" })], tags: new Map(), settings: settings(), now }, "today", () => undefined);
    expect(r.byModel).toEqual([expect.objectContaining({ key: "mystery-1", label: "mystery-1 (unpriced)" })]);
  });
});

describe("aggregation", () => {
  const gl = (): boolean => false;

  it("starts windows at the hour, and a new one after the 5 hours end", () => {
    const at = (h: number, m = 0): Date => new Date(2026, 10, 20, h, m);
    const w = computeWindows([entry(at(9, 40)), entry(at(13, 59)), entry(at(14, 5)), entry(at(20, 30))], at(21).getTime(), gl);
    expect(w.map((x) => [new Date(x.start).getHours(), new Date(x.end).getHours(), x.totals.messages])).toEqual([
      [9, 14, 2],
      [14, 19, 1],
      [20, 1, 1],
    ]);
    expect(w.map((x) => x.active)).toEqual([false, false, true]);
  });

  it("takes the week from the weekly reset, or the last 7 days", () => {
    const now = new Date(2026, 10, 20, 12); // Friday
    const r = weekRange({ day: 3, time: "09:30" }, now.getTime()); // Wednesday 09:30
    expect(new Date(r.start)).toEqual(new Date(2026, 10, 18, 9, 30));
    expect(new Date(r.end)).toEqual(new Date(2026, 10, 25, 9, 30));
    const same = weekRange({ day: 5, time: "13:00" }, now.getTime()); // later today -> last Friday
    expect(new Date(same.start)).toEqual(new Date(2026, 10, 13, 13, 0));
    const none = weekRange(null, now.getTime());
    expect(none.end - none.start).toBe(7 * 24 * 3600 * 1000);
  });

  it("warns near at 80% and over at 100%", () => {
    expect(warningState("window", null, 5)).toBeNull();
    expect(warningState("window", 100, 79)!.level).toBe("ok");
    expect(warningState("window", 100, 80)!.level).toBe("near");
    expect(warningState("week", 100, 100)).toMatchObject({ level: "over", ratio: 1, limitTokens: 100, usedTokens: 100 });
  });

  it("summarizes the active window, week, today, burn rate and warnings", () => {
    const now = new Date(2026, 10, 20, 12, 30).getTime();
    const i: AggregateInput = {
      entries: [entry(new Date(2026, 10, 19, 8)), entry(new Date(2026, 10, 20, 11, 10)), entry(new Date(2026, 10, 20, 12, 0), { sessionId: "gl" })],
      tags: new Map([["gl", { sessionId: "gl", kind: "worker", projectId: "p1", startedAt: "" } as UsageRunTag]]),
      settings: settings({ windowWarnTokens: 250, weekWarnTokens: 300 }),
      now,
    };
    const s = summarize(i);
    expect(s.window).toMatchObject({ active: true });
    expect(s.window!.totals.total).toBe(200);
    expect(s.window!.greenlight.total).toBe(100);
    expect(s.recentWindows).toHaveLength(2);
    expect(s.recentWindows[0]!.active).toBe(true); // newest first
    expect(s.today.total).toBe(200);
    expect(s.week.totals.total).toBe(300);
    expect(s.burnPerHour).toBe(100); // only the 12:00 message is in the last 60 minutes
    expect(s.warnings).toEqual([
      expect.objectContaining({ id: "window", level: "near" }),
      expect.objectContaining({ id: "week", level: "over" }),
    ]);
  });

  it("attributes Loomwork's use by project, wave and worker, with chats in their own group", () => {
    const now = new Date(2026, 10, 20, 12).getTime();
    const at = new Date(2026, 10, 20, 10);
    const tag = (t: Partial<UsageRunTag> & Pick<UsageRunTag, "sessionId" | "kind">): [string, UsageRunTag] => [t.sessionId, { startedAt: "", ...t }];
    const tags = new Map([
      tag({ sessionId: "w1", kind: "worker", projectId: "p1", waveId: 3, workerId: 7, label: "frog-boss" }),
      tag({ sessionId: "w1b", kind: "worker", projectId: "p1", waveId: 3, workerId: 7, label: "frog-boss" }),
      tag({ sessionId: "pl", kind: "planning", projectId: "p1", waveId: 3, label: "Plan wave 3" }),
      tag({ sessionId: "q", kind: "quick-change", projectId: "p1", workerId: 9, label: "fix-typo" }),
      tag({ sessionId: "c", kind: "chat", chatKey: "abc", label: "Crabs" }),
    ]);
    const entries = ["w1", "w1b", "pl", "q", "c", "outside"].map((s) => entry(at, { sessionId: s }));
    const r = buildReport({ entries, tags, settings: settings(), now }, "7d", (id) => (id === "p1" ? "Pocket Orchard" : undefined));
    expect(r.totals.total).toBe(600);
    expect(r.greenlight.total).toBe(500);
    expect(r.outside).toMatchObject({ total: 100, messages: 1, sessions: 1 });
    const simplify = (b: { label: string; totals: { total: number }; children?: unknown[] }): unknown => [b.label, b.totals.total, ...(b.children ? [(b.children as never[]).map(simplify)] : [])];
    expect(r.byProject.map(simplify)).toEqual([
      ["Pocket Orchard", 400, [["Wave 3", 300, [["frog-boss", 200], ["Plan wave 3", 100]]], ["No wave", 100, [["fix-typo", 100]]]]],
      ["Chats", 100, [["Crabs", 100]]],
    ]);
    expect(r.byKind.find((b) => b.key === "other")).toMatchObject({ label: "Your Claude outside Loomwork" });
    expect(r.byKind.find((b) => b.key === "worker")!.totals.sessions).toBe(2);
    expect(r.days).toHaveLength(7);
    expect(r.days.at(-1)!.byModel!["claude-opus-5-5"]!.total).toBe(600);
  });
});

describe("service and IPC", () => {
  it("stores settings with defaults and sanitizes what the renderer sends", async () => {
    const { svc, emitted } = service(null);
    const plus = { countCacheReads: false, pauseNearLine: false, pausePercent: 90 }; // usage-plus defaults
    expect(await svc.usageSettingsGet()).toEqual({ plan: "unknown", windowWarnTokens: null, weekWarnTokens: null, weeklyReset: null, includeOutside: true, ...plus });
    const saved = await svc.usageSettingsSave({ plan: "max5", windowWarnTokens: 1e6, weekWarnTokens: -3, weeklyReset: { day: 9, time: "25:00" }, includeOutside: false });
    expect(saved).toEqual({ plan: "max5", windowWarnTokens: 1e6, weekWarnTokens: null, weeklyReset: null, includeOutside: false, ...plus });
    expect(await svc.usageSettingsGet()).toEqual(saved);
    expect(emitted).toHaveLength(1);
  });

  it("registers every usage channel", () => {
    const { svc } = service(null);
    const seen: string[] = [];
    registerUsageIpc({ handle: (c) => void seen.push(c) }, svc);
    const { update: _push, ...invoke } = UsageChannels;
    const { pauseUpdate: _push2, ...plusInvoke } = UsagePlusChannels;
    expect(seen.sort()).toEqual([...Object.values(invoke), ...Object.values(plusInvoke)].sort());
  });

  it("start() records tags from runs through the sink", async () => {
    const { svc, store } = service(null);
    svc.start();
    const cwd = temp();
    const fx = join(cwd, "run.jsonl");
    writeFileSync(fx, JSON.stringify({ type: "system", subtype: "init", session_id: "sess-tag", model: "fake" }) + "\n");
    const h = runAgent({ claude: fakeClaude({ FAKE_CLAUDE_FIXTURE: fx }), prompt: "hi", cwd, logsDir: join(cwd, "logs"), usageTag: { kind: "explain", projectId: "p1", label: "Explain a.ts" } });
    await h.done;
    const rows = store.db.prepare("SELECT session_id, kind, project_id, label FROM usage_runs").all();
    expect(rows).toEqual([{ session_id: "sess-tag", kind: "explain", project_id: "p1", label: "Explain a.ts" }]);
  });
});

describe("tagging runs", () => {
  it("records nothing when a run fails before init", async () => {
    const tags: UsageRunTag[] = [];
    const restore = setUsageTagSink((t) => tags.push(t));
    try {
      const cwd = temp();
      const h = runAgent({ claude: fakeClaude({ FAKE_CLAUDE_EXIT: "1" }), prompt: "hi", cwd, logsDir: join(cwd, "logs"), usageTag: { kind: "worker", projectId: "p" } });
      const exit = await h.done;
      expect(exit.isError).toBe(true);
      expect(tags).toEqual([]);
    } finally {
      restore();
    }
  });
});
