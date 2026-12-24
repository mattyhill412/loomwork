// Plain-English explanations of one file: the prompt, checking Claude's JSON reply, and the on-disk cache.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CodeExplanation } from "@shared/wave6";
import { PRODUCT_NAME } from "@shared/wave14";

/** Read-only tools only: the explainer can look, never change anything. */
export const EXPLAIN_TOOLS = ["Read", "Grep", "Glob"] as const;
/** A cheaper, faster model is plenty for explaining one file. */
export const EXPLAIN_MODEL = "sonnet";
export const MIN_HIGHLIGHTS = 3;
export const MAX_HIGHLIGHTS = 8;
const MAX_SUMMARY = 4000;
const MAX_NOTE = 600;

export const EXPLAIN_FLAGS: readonly string[] = ["--tools", EXPLAIN_TOOLS.join(","), "--allowedTools", EXPLAIN_TOOLS.join(",")];

export const EXPLAIN_SYSTEM_PROMPT =
  `You explain game code to someone who is not a programmer, inside ${PRODUCT_NAME}'s Code view. ` +
  "You can only read files; never try to change anything. Reply with JSON only.";

export function explainPrompt(relPath: string, lineCount: number): string {
  return [
    `Read the file ${relPath} in this project (it has ${lineCount} lines) and explain what it does.`,
    "The reader makes games but does not program, so use plain, friendly English: say what the code does in the game,",
    "not how the language works. Avoid jargon; if you must use a technical word, explain it in a few words.",
    "You may look at other files to understand it, but explain only this one.",
    "",
    "Reply with only a JSON object, no other text and no code fence, in exactly this shape:",
    '{"summary": "...", "highlights": [{"startLine": 1, "endLine": 4, "note": "..."}]}',
    "",
    "- summary: 2 to 5 short sentences of Markdown about what this file is for and how it fits into the game.",
    `- highlights: ${MIN_HIGHLIGHTS} to ${MAX_HIGHLIGHTS} notable parts, in file order. startLine and endLine are real line numbers`,
    `  in this file (between 1 and ${lineCount}), and note is one or two plain sentences about what those lines do.`,
  ].join("\n");
}

export class ExplainShapeError extends Error {
  constructor() {
    super("Your Claude's answer didn't come back in the expected shape. Try Explain again.");
  }
}

/** The first JSON object in a reply, tolerating a code fence or a sentence around it. */
function extractJson(reply: string): unknown {
  const t = reply.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a < 0 || b <= a) throw new ExplainShapeError();
    try {
      return JSON.parse(t.slice(a, b + 1));
    } catch {
      throw new ExplainShapeError();
    }
  }
}

const clampInt = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.round(v)));

/** Checks Claude's reply and clamps every line range into 1..lineCount. Throws ExplainShapeError if unusable. */
export function parseExplanation(reply: string, relPath: string, lineCount: number): CodeExplanation {
  const raw = extractJson(reply);
  if (!raw || typeof raw !== "object") throw new ExplainShapeError();
  const o = raw as Record<string, unknown>;
  const summary = typeof o["summary"] === "string" ? o["summary"].trim() : "";
  if (!summary || !Array.isArray(o["highlights"])) throw new ExplainShapeError();
  const last = Math.max(1, lineCount);
  const highlights: CodeExplanation["highlights"] = [];
  for (const h of o["highlights"]) {
    if (!h || typeof h !== "object") continue;
    const r = h as Record<string, unknown>;
    const note = typeof r["note"] === "string" ? r["note"].trim() : "";
    const s = Number(r["startLine"]);
    const eRaw = r["endLine"] === undefined ? s : Number(r["endLine"]);
    if (!note || !Number.isFinite(s) || !Number.isFinite(eRaw)) continue;
    let startLine = clampInt(s, 1, last);
    let endLine = clampInt(eRaw, 1, last);
    if (endLine < startLine) [startLine, endLine] = [endLine, startLine];
    highlights.push({ startLine, endLine, note: note.slice(0, MAX_NOTE) });
  }
  highlights.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  return { path: relPath, summary: summary.slice(0, MAX_SUMMARY), highlights: highlights.slice(0, MAX_HIGHLIGHTS) };
}

/** Number of lines as an editor shows them (a trailing newline doesn't start a new line). */
export function lineCountOf(text: string): number {
  if (!text) return 1;
  const n = text.split("\n").length;
  return text.endsWith("\n") ? n - 1 : n;
}

// ---------- cache ----------

export interface CacheKeyParts {
  path: string;
  mtimeMs: number;
  size: number;
}

export const cacheKey = (k: CacheKeyParts): string =>
  createHash("sha256").update(`${k.path}\n${Math.floor(k.mtimeMs)}\n${k.size}`).digest("hex").slice(0, 40);

const safeId = (projectId: string): string => projectId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "_";

/** Explanations saved under `<dir>/<projectId>/<hash>.json`, keyed by path + mtime + size, so an edit invalidates. */
export function explainCache(dir: string) {
  const fileFor = (projectId: string, k: CacheKeyParts): string => join(dir, safeId(projectId), `${cacheKey(k)}.json`);
  return {
    fileFor,
    async get(projectId: string, k: CacheKeyParts): Promise<CodeExplanation | null> {
      try {
        const saved = JSON.parse(await readFile(fileFor(projectId, k), "utf8")) as Record<string, unknown>;
        if (saved["path"] !== k.path || typeof saved["summary"] !== "string" || !Array.isArray(saved["highlights"])) return null;
        return { ...(saved as unknown as CodeExplanation), cached: true };
      } catch {
        return null;
      }
    },
    async put(projectId: string, k: CacheKeyParts, e: CodeExplanation): Promise<void> {
      const file = fileFor(projectId, k);
      await mkdir(join(dir, safeId(projectId)), { recursive: true });
      const { cached: _drop, ...rest } = e;
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(rest), "utf8");
      await rename(tmp, file);
    },
  };
}
export type ExplainCache = ReturnType<typeof explainCache>;
