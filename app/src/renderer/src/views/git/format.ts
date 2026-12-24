// Small display helpers for the Git view.
import type { GitBranchInfo } from "@shared/release";
import { parseVersion } from "@shared/version";

/** "just now", "3 min ago", "2 h ago", "yesterday", or a date. */
export function timeAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function kindOf(name: string): GitBranchInfo["kind"] {
  const n = name.replace(/^origin\//, "");
  if (n === "dev") return "dev";
  if (n === "main" || n === "master") return "main";
  if (n.startsWith("task/")) return "task";
  if (parseVersion(n)) return "version";
  return "other";
}

/** The chip class for a ref: versions green, dev blue, task branches grey, the rest neutral. */
export function refChipClass(name: string): string {
  const k = kindOf(name);
  if (k === "version") return "chip plain ok";
  if (k === "dev") return "chip plain info";
  if (k === "task") return "chip plain idle";
  return "chip plain bump";
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "3 ahead of dev, 1 behind", "Up to date with dev". */
export function aheadBehindText(b: GitBranchInfo): string | null {
  if (b.ahead === undefined || b.behind === undefined) return null;
  if (!b.ahead && !b.behind) return "Up to date with dev";
  const parts: string[] = [];
  if (b.ahead) parts.push(`${b.ahead} ahead of dev`);
  if (b.behind) parts.push(b.ahead ? `${b.behind} behind` : `${b.behind} behind dev`);
  return parts.join(", ");
}

const CODE_EXT = /\.(cs|shader|hlsl|compute|cginc|uss|uxml|asmdef)$/i;

/** True for the project's own code files, which the Code view can open. */
export const isCodePath = (path: string): boolean => path.startsWith("Assets/") && CODE_EXT.test(path);
