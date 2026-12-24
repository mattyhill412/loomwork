import type { BuildInfo, BuildStage, BuildStatus } from "@shared/release";
import type { Tone } from "../../lib/format";

export const STATUS_CHIP: Record<BuildStatus, { text: string; tone: Tone }> = {
  queued: { text: "Waiting", tone: "idle" },
  running: { text: "Building", tone: "info" },
  ok: { text: "Ready to play", tone: "ok" },
  failed: { text: "Failed", tone: "bad" },
  cancelled: { text: "Cancelled", tone: "idle" },
};

export const STAGE_TEXT: Record<BuildStage, string> = {
  preparing: "Getting dev ready…",
  "testing-edit": "Testing (EditMode)…",
  "testing-play": "Testing (PlayMode)…",
  building: "Building the player…",
  screenshots: "Taking screenshots…",
  "waiting-for-merge": "Waiting for the merge to finish…",
};

/** "414 MB", "88.2 MB", "900 KB". */
export function formatSize(bytes: number | undefined): string | null {
  if (bytes === undefined || !Number.isFinite(bytes)) return null;
  const units = ["bytes", "KB", "MB", "GB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const n = i === 0 || v >= 100 ? Math.round(v).toString() : v.toFixed(1);
  return `${n} ${units[i]}`;
}

/** "1:05", "12:30", "1:02:03". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** "Nov 20, 6:48 PM". */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function testsText(t: BuildInfo["tests"]): string[] {
  const out: string[] = [];
  const one = (label: string, c?: { passed: number; failed: number; skipped: number }): void => {
    if (!c) return;
    out.push(`${label} ${c.passed} passed${c.failed ? `, ${c.failed} failed` : ""}${c.skipped ? `, ${c.skipped} skipped` : ""}`);
  };
  one("EditMode", t?.edit);
  one("PlayMode", t?.play);
  return out;
}

export const isActive = (b: BuildInfo): boolean => b.status === "queued" || b.status === "running";
