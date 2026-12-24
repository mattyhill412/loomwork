// Compile errors from a manual edit's own check, with file, line and column, for the Code view.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { realPathOf } from "../paths/realPath";
import type { CheckSummary } from "@shared/wave";
import type { ManualEditError } from "@shared/wave7";

// "Assets\Foo.cs(12,5): error CS1002: ; expected" (Unity uses either slash, sometimes an absolute path).
const LOCATED = /^(.*?)\((\d+),(\d+)\):\s*error\s+(CS\d+:.*)$/;
const ANY_ERROR = /error CS\d+/;

/** A compiler path as project-relative with forward slashes (absolute paths inside `root` too). */
export function projectRelative(root: string, file: string): string {
  let f = file.trim().replace(/^["']|["']$/g, "");
  if (isAbsolute(f) || /^[a-zA-Z]:[\\/]/.test(f)) {
    const real = process.platform === "win32" ? resolve : realPathOf;
    const rel = relative(real(root), real(f));
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) f = rel;
  }
  return f.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Unique `error CS####` lines from a compile log. */
export function parseCompileLog(log: string, root: string): ManualEditError[] {
  const seen = new Set<string>();
  const out: ManualEditError[] = [];
  for (const raw of log.split(/\r?\n/)) {
    const l = raw.trim();
    if (!ANY_ERROR.test(l) || seen.has(l)) continue;
    seen.add(l);
    const m = LOCATED.exec(l);
    if (m) out.push({ file: projectRelative(root, m[1]), line: Number(m[2]), column: Number(m[3]), message: m[4].trim() });
    else out.push({ message: l.slice(l.search(ANY_ERROR)).replace(/^error\s+/, "") });
  }
  return out;
}

/** The check's errors with columns: from its log when there is one, else from the summary (no columns). */
export function manualEditErrors(summary: CheckSummary, root: string): ManualEditError[] {
  if (summary.ok) return [];
  if (summary.logPath && existsSync(summary.logPath)) {
    try {
      const fromLog = parseCompileLog(readFileSync(summary.logPath, "utf8"), root);
      if (fromLog.length > 0) return fromLog;
    } catch {
      // fall back to the summary
    }
  }
  return summary.errors.map((e) => {
    // The summary's message may still be a whole compiler line.
    const m = LOCATED.exec(e.message.trim());
    if (m && !e.file) return { file: projectRelative(root, m[1]), line: Number(m[2]), column: Number(m[3]), message: m[4].trim() };
    return { ...(e.file ? { file: projectRelative(root, e.file) } : {}), ...(e.line !== undefined ? { line: e.line } : {}), message: e.message };
  });
}
