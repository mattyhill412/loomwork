// Pure aggregation over stored usage entries: 5-hour windows, the week, today, burn rate, warnings and the report.
// Times are compared as epoch ms; days and the weekly reset use local time.
import type {
  UsageBucket,
  UsageKind,
  UsageRange,
  UsageReport,
  UsageRunTag,
  UsageSettings,
  UsageSummary,
  UsageTotals,
  UsageWarningState,
  UsageWindow,
} from "@shared/wave8";
import type { UsagePauseState, WaveUsage, WaveUsageRun } from "@shared/wave9";
import type { StoredEntry } from "./repo";
import { priceFor } from "./prices";
import { PRODUCT_NAME } from "@shared/wave14";

export const WINDOW_MS = 5 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const NEAR_RATIO = 0.8;
const MAX_RECENT_WINDOWS = 20;

export const DEFAULT_USAGE_SETTINGS: UsageSettings = {
  plan: "unknown",
  windowWarnTokens: null,
  weekWarnTokens: null,
  weeklyReset: null,
  includeOutside: true,
  countCacheReads: false,
  pauseNearLine: false,
  pausePercent: 90,
};

export const DEFAULT_PAUSE_PERCENT = 90;

export const zeroTotals = (): UsageTotals => ({ input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, total: 0, costUsd: 0, messages: 0, sessions: 0 });

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
export const entryTokens = (e: StoredEntry): number => e.input + e.output + e.cacheWrite5m + e.cacheWrite1h + e.cacheRead;

/** The tokens that count toward windows, the week and warnings: all of them, or all but cache reads (the default). */
export const countedTokens = (t: UsageTotals, countCacheReads: boolean | undefined): number => (countCacheReads ? t.total : t.total - t.cacheRead);
export const entryCounted = (e: StoredEntry, countCacheReads: boolean | undefined): number => (countCacheReads ? entryTokens(e) : entryTokens(e) - e.cacheRead);

/** Adds entries up, counting distinct sessions. */
export class Acc {
  private readonly t = zeroTotals();
  private readonly sessions = new Set<string>();
  add(e: StoredEntry): void {
    this.t.input += e.input;
    this.t.output += e.output;
    this.t.cacheWrite5m += e.cacheWrite5m;
    this.t.cacheWrite1h += e.cacheWrite1h;
    this.t.cacheRead += e.cacheRead;
    this.t.total += entryTokens(e);
    this.t.costUsd += e.costUsd;
    this.t.messages += 1;
    this.sessions.add(e.sessionId);
  }
  totals(): UsageTotals {
    return { ...this.t, costUsd: round6(this.t.costUsd), sessions: this.sessions.size };
  }
}

export function sumTotals(entries: Iterable<StoredEntry>, keep: (e: StoredEntry) => boolean = () => true): UsageTotals {
  const a = new Acc();
  for (const e of entries) if (keep(e)) a.add(e);
  return a.totals();
}

/** a - b. Exact for sessions too, since each session is either Greenlight's or not. */
export function minusTotals(a: UsageTotals, b: UsageTotals): UsageTotals {
  return {
    input: a.input - b.input,
    output: a.output - b.output,
    cacheWrite5m: a.cacheWrite5m - b.cacheWrite5m,
    cacheWrite1h: a.cacheWrite1h - b.cacheWrite1h,
    cacheRead: a.cacheRead - b.cacheRead,
    total: a.total - b.total,
    costUsd: round6(a.costUsd - b.costUsd),
    messages: a.messages - b.messages,
    sessions: a.sessions - b.sessions,
  };
}

export const floorHour = (ms: number): number => {
  const d = new Date(ms);
  d.setMinutes(0, 0, 0);
  return d.getTime();
};

export const localDay = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const startOfLocalDay = (ms: number): number => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/**
 * Splits entries (oldest first) into 5-hour windows: a window starts at the first message after the previous one
 * ended, floored to the hour, and lasts 5 hours. Returns windows oldest first.
 */
export function computeWindows(entries: readonly StoredEntry[], now: number, isGreenlight: (e: StoredEntry) => boolean): UsageWindow[] {
  const out: { start: number; end: number; all: Acc; gl: Acc }[] = [];
  let cur: (typeof out)[number] | undefined;
  for (const e of entries) {
    const t = Date.parse(e.ts);
    if (!cur || t >= cur.end) {
      const start = floorHour(t);
      cur = { start, end: start + WINDOW_MS, all: new Acc(), gl: new Acc() };
      out.push(cur);
    }
    cur.all.add(e);
    if (isGreenlight(e)) cur.gl.add(e);
  }
  return out.map((w) => ({
    start: new Date(w.start).toISOString(),
    end: new Date(w.end).toISOString(),
    active: now < w.end,
    totals: w.all.totals(),
    greenlight: w.gl.totals(),
  }));
}

/** The current week: from the last weekly reset (local day + "HH:MM") if set, otherwise the last 7 days. */
export function weekRange(reset: UsageSettings["weeklyReset"], now: number): { start: number; end: number } {
  if (!reset) return { start: now - 7 * DAY, end: now };
  const [hh, mm] = reset.time.split(":").map((x) => Number(x));
  const d = new Date(now);
  d.setHours(hh ?? 0, mm ?? 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - reset.day + 7) % 7));
  if (d.getTime() > now) d.setDate(d.getDate() - 7);
  const start = d.getTime();
  d.setDate(d.getDate() + 7);
  return { start, end: d.getTime() };
}

export function warningState(id: UsageWarningState["id"], limit: number | null, used: number): UsageWarningState | null {
  if (limit === null || !(limit > 0)) return null;
  const ratio = used / limit;
  return { id, limitTokens: limit, usedTokens: used, ratio, level: ratio >= 1 ? "over" : ratio >= NEAR_RATIO ? "near" : "ok" };
}

/** Tokens in the last 60 minutes of the active window, scaled to an hour (0 when no window is active). */
export function burnPerHour(entries: readonly StoredEntry[], win: UsageWindow | undefined, now: number, countCacheReads = true): number {
  if (!win?.active) return 0;
  const from = Math.max(now - HOUR, Date.parse(win.start));
  const span = Math.max(now - from, 60_000);
  let tokens = 0;
  for (const e of entries) {
    const t = Date.parse(e.ts);
    if (t >= from && t <= now) tokens += entryCounted(e, countCacheReads);
  }
  return Math.round((tokens * HOUR) / span);
}

export interface AggregateInput {
  /** Oldest first. */
  entries: readonly StoredEntry[];
  tags: ReadonlyMap<string, UsageRunTag>;
  settings: UsageSettings;
  now: number;
}

/** With `includeOutside` off, only Greenlight's own sessions count. */
const visible = (i: AggregateInput): readonly StoredEntry[] =>
  i.settings.includeOutside ? i.entries : i.entries.filter((e) => i.tags.has(e.sessionId));

export function summarize(i: AggregateInput, extra: Pick<UsageSummary, "scannedAt" | "logsMissing" | "logsDir"> = {}): UsageSummary {
  const entries = visible(i);
  const gl = (e: StoredEntry): boolean => i.tags.has(e.sessionId);
  const windows = computeWindows(entries, i.now, gl);
  const last = windows[windows.length - 1];
  const window = last?.active ? last : undefined;
  const wk = weekRange(i.settings.weeklyReset, i.now);
  const inWeek = (e: StoredEntry): boolean => {
    const t = Date.parse(e.ts);
    return t >= wk.start && t < wk.end && t <= i.now;
  };
  const weekTotals = sumTotals(entries, inWeek);
  const dayStart = startOfLocalDay(i.now);
  const cc = i.settings.countCacheReads === true;
  const warnings = [
    warningState("window", i.settings.windowWarnTokens, window ? countedTokens(window.totals, cc) : 0),
    warningState("week", i.settings.weekWarnTokens, countedTokens(weekTotals, cc)),
  ].filter((w): w is UsageWarningState => w !== null);
  return {
    ...(extra.scannedAt ? { scannedAt: extra.scannedAt } : {}),
    plan: i.settings.plan,
    ...(window ? { window } : {}),
    recentWindows: windows.slice(-MAX_RECENT_WINDOWS).reverse(),
    week: {
      start: new Date(wk.start).toISOString(),
      end: new Date(wk.end).toISOString(),
      totals: weekTotals,
      greenlight: sumTotals(entries, (e) => inWeek(e) && gl(e)),
    },
    today: sumTotals(entries, (e) => Date.parse(e.ts) >= dayStart),
    burnPerHour: burnPerHour(entries, window, i.now, cc),
    warnings,
    ...(extra.logsMissing ? { logsMissing: true } : {}),
    ...(extra.logsDir ? { logsDir: extra.logsDir } : {}),
  };
}

/** Where a range starts (local midnight), or undefined for "all". */
export function rangeStart(range: UsageRange, now: number): number | undefined {
  const today = startOfLocalDay(now);
  const back = (days: number): number => {
    const d = new Date(today);
    d.setDate(d.getDate() - days);
    return d.getTime();
  };
  if (range === "today") return today;
  if (range === "7d") return back(6);
  if (range === "30d") return back(29);
  return undefined;
}

export const KIND_LABEL: Record<UsageKind, string> = {
  worker: "Workers",
  "quick-change": "Quick changes",
  planning: "Planning",
  review: "Reviews",
  integrate: "Merging",
  chat: "Chat",
  explain: "Code explanations",
  "worker-check": "Worker checks",
  "project-setup": "Project setup",
  onboarding: "First-run checks",
  other: `Your Claude outside ${PRODUCT_NAME}`,
};

const sortBuckets = (b: UsageBucket[]): UsageBucket[] => b.sort((x, y) => y.totals.total - x.totals.total || x.label.localeCompare(y.label));

/** A tree of accumulators, turned into UsageBuckets at the end. */
class Node {
  readonly acc = new Acc();
  readonly kids = new Map<string, Node>();
  constructor(
    readonly key: string,
    readonly label: string,
  ) {}
  child(key: string, label: string): Node {
    let n = this.kids.get(key);
    if (!n) this.kids.set(key, (n = new Node(key, label)));
    return n;
  }
  bucket(): UsageBucket {
    const b: UsageBucket = { key: this.key, label: this.label, totals: this.acc.totals() };
    if (this.kids.size > 0) b.children = sortBuckets([...this.kids.values()].map((k) => k.bucket()));
    return b;
  }
}

const modelLabel = (model: string): string => (priceFor(model) ? model : `${model} (unpriced)`);

/** The drill-down path for a tagged run: project -> wave -> worker/run; chats under "Chats"; the rest under "Setup and checks". */
export function projectPath(t: UsageRunTag, projectName: (id: string) => string | undefined): [key: string, label: string][] {
  const run: [string, string] =
    t.workerId !== undefined && (t.kind === "worker" || t.kind === "quick-change")
      ? [`worker:${t.workerId}`, t.label ?? `Worker ${t.workerId}`]
      : t.kind === "chat"
        ? [`chat:${t.chatKey ?? t.chatId ?? t.sessionId}`, t.label ?? "Chat"]
        : [`${t.kind}:${t.label ?? ""}`, t.label ?? KIND_LABEL[t.kind]];
  if (!t.projectId) return t.kind === "chat" ? [["chats", "Chats"], run] : [["setup", "Setup and checks"], run];
  const wave: [string, string] = t.waveId !== undefined ? [`wave:${t.waveId}`, `Wave ${t.waveId}`] : ["wave:none", "No wave"];
  return [[`project:${t.projectId}`, projectName(t.projectId) ?? "Removed project"], wave, run];
}

function getAcc<K>(m: Map<K, Acc>, k: K): Acc {
  let a = m.get(k);
  if (!a) m.set(k, (a = new Acc()));
  return a;
}

export function buildReport(i: AggregateInput, range: UsageRange, projectName: (id: string) => string | undefined): UsageReport {
  const from = rangeStart(range, i.now);
  const entries = visible(i).filter((e) => {
    const t = Date.parse(e.ts);
    return (from === undefined || t >= from) && t <= i.now;
  });
  const all = new Acc();
  const gl = new Acc();
  const days = new Map<string, { acc: Acc; models: Map<string, Acc> }>();
  const kinds = new Map<UsageKind, Acc>();
  const models = new Map<string, Acc>();
  const projects = new Node("", "");
  // Worked out once per session: the path looks the project's name up in the database.
  const paths = new Map<string, [key: string, label: string][]>();
  const pathOf = (t: UsageRunTag): [key: string, label: string][] => {
    let p = paths.get(t.sessionId);
    if (!p) paths.set(t.sessionId, (p = projectPath(t, projectName)));
    return p;
  };
  for (const e of entries) {
    all.add(e);
    const tag = i.tags.get(e.sessionId);
    if (tag) gl.add(e);
    const dk = localDay(Date.parse(e.ts));
    let d = days.get(dk);
    if (!d) days.set(dk, (d = { acc: new Acc(), models: new Map() }));
    d.acc.add(e);
    getAcc(d.models, e.model).add(e);
    getAcc(kinds, tag?.kind ?? "other").add(e);
    getAcc(models, e.model).add(e);
    if (tag) {
      let n = projects;
      for (const [k, l] of pathOf(tag)) {
        n = n.child(k, l);
        n.acc.add(e);
      }
    }
  }
  // Every day in range, oldest first (empty days included, for charts).
  const first = from ?? (entries.length ? startOfLocalDay(Date.parse(entries[0]!.ts)) : startOfLocalDay(i.now));
  const dayBuckets: UsageBucket[] = [];
  for (let d = new Date(first); d.getTime() <= i.now; d.setDate(d.getDate() + 1)) {
    const key = localDay(d.getTime());
    const got = days.get(key);
    dayBuckets.push({
      key,
      label: key,
      totals: got ? got.acc.totals() : zeroTotals(),
      byModel: got ? Object.fromEntries([...got.models].map(([m, a]) => [m, a.totals()])) : {},
    });
  }
  const totals = all.totals();
  const greenlight = gl.totals();
  return {
    range,
    totals,
    greenlight,
    outside: minusTotals(totals, greenlight),
    days: dayBuckets,
    byProject: projects.bucket().children ?? [],
    byKind: sortBuckets([...kinds].map(([k, a]) => ({ key: k, label: KIND_LABEL[k], totals: a.totals() }))),
    byModel: sortBuckets([...models].map(([m, a]) => ({ key: m, label: modelLabel(m), totals: a.totals() }))),
  };
}

/** Cleans settings from the renderer: unknown fields dropped, bad values replaced by defaults. */
export function sanitizeSettings(s: Partial<UsageSettings> | null | undefined): UsageSettings {
  const plans: readonly string[] = ["pro", "max5", "max20", "team", "enterprise", "api", "unknown"];
  const tokens = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : null);
  const r = s?.weeklyReset;
  const reset =
    r && Number.isInteger(r.day) && r.day >= 0 && r.day <= 6 && typeof r.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)
      ? { day: r.day, time: r.time }
      : null;
  return {
    plan: s && typeof s.plan === "string" && plans.includes(s.plan) ? s.plan : DEFAULT_USAGE_SETTINGS.plan,
    windowWarnTokens: tokens(s?.windowWarnTokens),
    weekWarnTokens: tokens(s?.weekWarnTokens),
    weeklyReset: reset,
    includeOutside: typeof s?.includeOutside === "boolean" ? s.includeOutside : true,
    countCacheReads: s?.countCacheReads === true,
    pauseNearLine: s?.pauseNearLine === true,
    pausePercent:
      typeof s?.pausePercent === "number" && Number.isFinite(s.pausePercent) && s.pausePercent >= 1 && s.pausePercent <= 100
        ? Math.round(s.pausePercent)
        : DEFAULT_PAUSE_PERCENT,
  };
}

/** "1 h 12 min", "45 min", "under a minute" (matches the renderer's wording). */
export function durationText(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60_000));
  if (mins < 1) return "under a minute";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/**
 * Whether new workers should wait: the setting is on, a window line is set, a window is active and its counted tokens
 * have passed `pausePercent` % of the line. Ends when the window resets or the line goes up.
 */
export function pauseState(summary: Pick<UsageSummary, "window">, settings: UsageSettings, now: number): UsagePauseState {
  const limit = settings.windowWarnTokens;
  const win = summary.window;
  if (!settings.pauseNearLine || limit === null || !(limit > 0) || !win?.active) return { paused: false };
  const end = Date.parse(win.end);
  if (!(now < end)) return { paused: false };
  const percent = settings.pausePercent ?? DEFAULT_PAUSE_PERCENT;
  const used = countedTokens(win.totals, settings.countCacheReads);
  if (used < (limit * percent) / 100) return { paused: false };
  return {
    paused: true,
    reason: `Waiting: your usage is near your 5-hour line. Resets in ${durationText(end - now)}.`,
    resetsAt: win.end,
    usedTokens: used,
    limitTokens: limit,
    percent,
  };
}

/** Greenlight's use for one wave: every tagged run with that project and wave, grouped per worker (or per run). */
export function waveUsage(i: AggregateInput, projectId: string, waveN: number): WaveUsage {
  const all = new Acc();
  const runs = new Map<string, { run: Omit<WaveUsageRun, "totals">; acc: Acc }>();
  for (const e of i.entries) {
    const t = i.tags.get(e.sessionId);
    if (!t || t.projectId !== projectId || t.waveId !== waveN) continue;
    all.add(e);
    const isWorker = t.workerId !== undefined && (t.kind === "worker" || t.kind === "quick-change");
    const key = t.workerId !== undefined ? `worker:${t.workerId}` : `${t.kind}:${t.label ?? ""}`;
    let r = runs.get(key);
    if (!r) {
      const run: Omit<WaveUsageRun, "totals"> = { key, label: t.label ?? KIND_LABEL[t.kind], kind: t.kind, ...(t.workerId !== undefined ? { workerId: t.workerId } : {}) };
      runs.set(key, (r = { run, acc: new Acc() }));
    }
    // A worker's own run names the row (its slug), not its merge review.
    if (isWorker) Object.assign(r.run, { label: t.label ?? r.run.label, kind: t.kind });
    r.acc.add(e);
  }
  const list = [...runs.values()].map(({ run, acc }) => ({ ...run, totals: acc.totals() }));
  list.sort((a, b) => b.totals.total - a.totals.total || a.label.localeCompare(b.label));
  return { projectId, waveN, totals: all.totals(), runs: list };
}
