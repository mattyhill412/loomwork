// Formatting for the Usage view: tokens, money, durations, relative times and friendly labels.
import type { UsageKind, UsagePlan } from "@shared/wave8";
import { PRODUCT_NAME } from "@shared/wave14";

/** 842, 1.2K, 34K, 3.4M, 1.1B. */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  const units: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [size, unit] of units) {
    if (n >= size * 0.9995) {
      const v = n / size;
      const s = v >= 100 ? Math.round(v).toString() : v.toFixed(1).replace(/\.0$/, "");
      return `${s}${unit}`;
    }
  }
  return Math.round(n).toString();
}

/** $0.42 under ten dollars, $12 from there up, $0 for nothing. */
export function formatMoney(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0";
  if (usd < 0.01) return "<$0.01";
  if (usd < 10) return `$${usd.toFixed(2)}`;
  return `$${Math.round(usd).toLocaleString("en-US")}`;
}

/** "2 h 14 min", "45 min", "under a minute". */
export function formatDuration(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60_000));
  if (mins < 1) return "under a minute";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "just now", "3 min ago", "2 h ago", "yesterday", "Nov 3". */
export function timeAgo(iso: string | undefined, now: number): string {
  if (!iso) return "never";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "never";
  const mins = Math.floor((now - t) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} h ago`;
  if (h < 48) return "yesterday";
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Local "Mon 9:00". */
export function dayTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = d.toLocaleDateString("en-US", { weekday: "short" });
  return `${day} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** A "YYYY-MM-DD" day key as "Nov 20" (local, no timezone shift). */
export function dayLabel(key: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return key;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export const PLAN_LABEL: Record<UsagePlan, string> = {
  pro: "Pro",
  max5: "Max 5x",
  max20: "Max 20x",
  team: "Team",
  enterprise: "Enterprise",
  api: "API",
  unknown: "Not sure",
};

/** Plan picker order. */
export const PLANS: UsagePlan[] = ["pro", "max5", "max20", "team", "enterprise", "api", "unknown"];

export const KIND_LABEL: Record<UsageKind, string> = {
  worker: "Workers",
  "quick-change": "Quick changes",
  planning: "Planning waves",
  review: "Merge reviews",
  integrate: "Merging",
  chat: "Research",
  explain: "Code explanations",
  "worker-check": "Worker checks",
  "project-setup": "Project setup",
  onboarding: "First-run setup",
  other: `Outside ${PRODUCT_NAME}`,
};

export function kindLabel(key: string): string {
  return (KIND_LABEL as Record<string, string>)[key] ?? key;
}

/** "claude-opus-5-5" -> "Opus 5.5"; "claude-3-5-haiku-20241022" -> "Haiku 3.5". Unknown shapes come back as-is. */
export function modelLabel(id: string): string {
  const parts = id.toLowerCase().split(/[-_]/).filter((p) => p && p !== "claude" && !/^\d{8}$/.test(p));
  const family = parts.find((p) => /^[a-z]+$/.test(p));
  if (!family || !id.toLowerCase().startsWith("claude")) return id;
  const nums = parts.filter((p) => /^\d+$/.test(p));
  const name = family[0]!.toUpperCase() + family.slice(1);
  return nums.length ? `${name} ${nums.join(".")}` : name;
}

/** Parses "2.5M", "800k", "1,000,000" or "1000000" into tokens. Null when empty or not a number. */
export function parseTokens(text: string): number | null {
  const m = /^\s*([\d.,]+)\s*([kmb])?\s*$/i.exec(text);
  if (!m) return null;
  const v = Number(m[1]!.replace(/,/g, ""));
  if (!Number.isFinite(v) || v <= 0) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? "").toLowerCase() as "k" | "m" | "b"] ?? 1;
  return Math.round(v * mult);
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
