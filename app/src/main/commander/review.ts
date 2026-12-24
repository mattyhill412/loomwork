// Reviewing a finished worker: the prompt, the reply schema and parsing. Pure functions.
import { extractJson } from "./plan";

/** Diffs longer than this are cut (the stat is always included in full). */
export const MAX_DIFF_CHARS = 60_000;

export const REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "review", "reasons"],
  properties: {
    verdict: { type: "string", enum: ["merge", "needs_changes"] },
    review: { type: "string" },
    reasons: { type: "array", items: { type: "string" } },
  },
} as const;

export interface Review {
  verdict: "merge" | "needs_changes";
  review: string;
  reasons: string[];
}

export function truncateDiff(diff: string, max = MAX_DIFF_CHARS): string {
  if (diff.length <= max) return diff;
  const cut = diff.lastIndexOf("\n", max);
  const head = diff.slice(0, cut > max / 2 ? cut : max);
  return `${head}\n\n[… diff truncated: showing ${head.length} of ${diff.length} characters. Read the files in the worktree for the rest.]`;
}

export interface ReviewPromptInput {
  slug: string;
  stat: string;
  diff: string;
  report: string | null;
  brief: string | null;
}

export function buildReviewPrompt(i: ReviewPromptInput): string {
  return [
    `You are the commander reviewing worker task \`${i.slug}\` before it's merged into \`dev\`.`,
    "You are read-only: you may read files but don't change anything.",
    "Check the diff against the brief: is the scope right, did it stay inside the folders it owns, are there tests, anything risky or broken?",
    'Reply with a short plain-English review (a few sentences, for a non-expert) and a verdict: "merge", or "needs_changes" with reasons.',
    'If you were given a JSON schema for structured output, use it. Otherwise reply with a single fenced ```json block: {"verdict":"merge"|"needs_changes","review":"…","reasons":["…"]}',
    "",
    "## Brief",
    i.brief?.trim() || "(not available)",
    "",
    "## Worker's REPORT.md",
    i.report?.trim() || "(no report)",
    "",
    `## git diff --stat dev...task/${i.slug}`,
    "```",
    i.stat.trim() || "(no changes)",
    "```",
    "",
    `## git diff dev...task/${i.slug}`,
    "```diff",
    truncateDiff(i.diff),
    "```",
  ].join("\n");
}

export function parseReview(raw: unknown): Review {
  if (typeof raw !== "object" || raw === null) throw new Error("The review reply wasn't a JSON object.");
  const r = raw as Record<string, unknown>;
  if (r.verdict !== "merge" && r.verdict !== "needs_changes") {
    throw new Error('The review verdict must be "merge" or "needs_changes".');
  }
  if (typeof r.review !== "string" || !r.review.trim()) throw new Error("The review text is missing.");
  const reasons = Array.isArray(r.reasons) ? r.reasons.filter((s): s is string => typeof s === "string") : [];
  return { verdict: r.verdict, review: r.review.trim(), reasons };
}

/** Parses a review from structured output if present, else from the reply text. */
export function reviewFromReply(structured: unknown, text: string | undefined): Review {
  return parseReview(structured ?? extractJson(text ?? ""));
}
