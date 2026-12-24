// Reading what a worker left behind: the Blocked section of .task/REPORT.md and permission denials in the transcript.
import { readFileSync } from "node:fs";

interface Heading {
  line: number;
  /** 1–6 for `#` headings; 7 for a bold-only line such as `**Blocked**`, which ends at the next heading of any kind. */
  level: number;
  title: string;
}

function headings(lines: string[]): Heading[] {
  const out: Heading[] = [];
  let fence = false;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (line.startsWith("```")) fence = !fence;
    if (fence) return;
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (h) return void out.push({ line: i, level: h[1]!.length, title: h[2]!.replace(/\*\*|__/g, "").trim() });
    const b = /^(?:[-*]\s+)?\*\*([^*]+)\*\*:?\s*$/.exec(line);
    if (b) out.push({ line: i, level: 7, title: b[1]!.trim() });
  });
  return out;
}

/** "None", "n/a", "-", "nothing" (optionally followed by more text) mean the section isn't a question. */
const NOT_BLOCKED = /^(?:[-*]\s*)?(?:none|n\/a|nothing|no|-|—)(?:\b|[.!:,;)]|$)/i;
/** "Not blocked", "No blockers", "Nothing is blocking…", "Blocked: none" in the section's first line. */
const SAYS_NOT_BLOCKED = /\b(?:not blocked|no blockers?\b|nothing (?:is )?block|nothing blocks|blocked:\s*(?:none|no|nothing|n\/a))/i;
/** A line that asks something: it ends with "?", or starts with "Question:", "Blocked:" or "Q:". */
const ASKS = /\?\s*\**\s*$|^(?:[-*]\s*)?\**\s*(?:question|blocked|q)\s*\**\s*:/i;

/**
 * The text of the report's **Blocked** section (a heading whose title starts with "Blocked", such as
 * `## Blocked` or `## Blocked / follow-ups`), or null if there is none or it says "None".
 *
 * A combined heading such as "Blocked / follow-ups" usually holds ordinary follow-up notes. Those must not make the
 * worker look blocked: it would be asked again after every answer. So under a combined heading the body counts only
 * when it actually asks something, i.e. a line ends in "?" or starts with "Question:" or "Blocked:".
 */
export function blockedSection(report: string): string | null {
  const lines = report.split(/\r?\n/);
  const hs = headings(lines);
  const idx = hs.findIndex((h) => /^blocked\b/i.test(h.title));
  if (idx < 0) return null;
  const h = hs[idx]!;
  const next = hs.slice(idx + 1).find((n) => n.level <= h.level || h.level === 7 || n.level === 7);
  const body = lines
    .slice(h.line + 1, next ? next.line : lines.length)
    .join("\n")
    .trim();
  if (!body || NOT_BLOCKED.test(body)) return null;
  if (SAYS_NOT_BLOCKED.test(body.split(/\r?\n/, 1)[0] ?? "")) return null;
  const combined = /follow|next|notes?\b|open/i.test(h.title.replace(/^blocked\b/i, ""));
  if (combined && !body.split(/\r?\n/).some((l) => ASKS.test(l.trim()))) return null;
  return body;
}

export interface PermissionDenial {
  toolName: string;
  input?: unknown;
}

/** Permission denials from the last `result` line of a stream-json transcript. Missing or unreadable file → []. */
export function permissionDenials(transcriptPath: string): PermissionDenial[] {
  let text: string;
  try {
    text = readFileSync(transcriptPath, "utf8");
  } catch {
    return [];
  }
  let denials: PermissionDenial[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('"result"')) continue;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof msg !== "object" || msg === null || (msg as { type?: unknown }).type !== "result") continue;
    const raw = (msg as { permission_denials?: unknown }).permission_denials;
    denials = Array.isArray(raw)
      ? raw
          .filter((d): d is Record<string, unknown> => typeof d === "object" && d !== null)
          .map((d) => ({ toolName: typeof d["tool_name"] === "string" ? d["tool_name"] : "a tool", input: d["tool_input"] }))
      : [];
  }
  return denials;
}

function describeInput(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const o = input as Record<string, unknown>;
  const v = o["command"] ?? o["file_path"] ?? o["path"] ?? o["url"] ?? o["pattern"];
  if (typeof v === "string") return v.length > 200 ? `${v.slice(0, 200)}…` : v;
  return "";
}

/** A question for the user describing what Claude Code refused to let the worker do. */
export function denialQuestion(denials: PermissionDenial[]): string {
  const items = denials.map((d) => {
    const what = describeInput(d.input);
    return `- ${d.toolName}${what ? `: ${what}` : ""}`;
  });
  return [
    `Claude Code denied ${denials.length === 1 ? "a permission" : `${denials.length} permissions`} the worker asked for:`,
    ...items,
    "How should the worker proceed?",
  ].join("\n");
}
