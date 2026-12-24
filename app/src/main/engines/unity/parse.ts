// Parsing Unity batch-mode output: compile logs and NUnit test results.
import type { CheckSummary } from "@shared/wave";
import { licenceFailure } from "./licence";

export type CheckError = CheckSummary["errors"][number];

const CS_ERROR = /error CS\d+/;
const CS_WARNING = /warning CS\d+/;
// e.g. "Assets/Scripts/Foo.cs(12,5): error CS0103: The name 'x' does not exist in the current context"
const CS_LOCATED = /^(.*?)\((\d+),\d+\):\s*error\s+(CS\d+:.*)$/;

const lines = (text: string): string[] => text.split(/\r?\n/).map((l) => l.trim());

/** Unique `error CS####` lines as {file, line, message}. */
export function parseCompileErrors(log: string): CheckError[] {
  const seen = new Set<string>();
  const out: CheckError[] = [];
  for (const l of lines(log)) {
    if (!CS_ERROR.test(l) || seen.has(l)) continue;
    seen.add(l);
    const m = CS_LOCATED.exec(l);
    if (m) out.push({ file: m[1].trim(), line: Number(m[2]), message: m[3].trim() });
    else out.push({ message: l.slice(l.search(CS_ERROR)).replace(/^error\s+/, "") });
  }
  return out;
}

/** Number of unique `warning CS####` lines (Unity often logs each one twice). */
export function countCompileWarnings(log: string): number {
  return new Set(lines(log).filter((l) => CS_WARNING.test(l))).size;
}

/** The last lines mentioning an error or exception, for "Unity failed but said nothing useful" cases. */
export function lastErrorLines(log: string, max = 15): string[] {
  return lines(log)
    .filter((l) => l && /error|exception/i.test(l))
    .slice(-max);
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

function unexpectedExit(headline: string, log: string, exitCode: number | null, logPath?: string): CheckSummary {
  const licence = licenceFailure(log, exitCode);
  if (licence) return { ok: false, headline: licence, errors: [], logPath };
  const tail = lastErrorLines(log).map((message) => ({ message }));
  return { ok: false, headline, errors: tail.length ? tail : [{ message: "No error lines in the log." }], logPath };
}

/** Turns a compile run (log text + exit code) into a CheckSummary, like compile-check.ps1. */
export function summarizeCompile(log: string, exitCode: number | null, logPath?: string): CheckSummary {
  const errors = parseCompileErrors(log);
  if (errors.length) return { ok: false, headline: plural(errors.length, "compile error"), errors, logPath };
  if (exitCode !== 0) return unexpectedExit(`Unity exited with code ${exitCode ?? "unknown"} and no compile errors`, log, exitCode, logPath);
  return { ok: true, headline: `Compile OK (${plural(countCompileWarnings(log), "warning")})`, errors: [], logPath };
}

export interface NUnitResult {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  inconclusive: number;
  failures: { name: string; message: string }[];
  /** Every test case with its duration in seconds (test-speed). */
  cases: { name: string; seconds: number }[];
  /** The run's duration in seconds (the <test-run> duration attribute), when present. */
  durationSec?: number;
}

const decodeXml = (s: string): string =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, "&");

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1]] = decodeXml(m[3] ?? m[4] ?? "");
  return out;
}

/** Text of an element's body, unwrapping CDATA. */
function innerText(body: string): string {
  const cdata = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(body);
  return (cdata ? cdata[1] : decodeXml(body)).trim();
}

/** Parses an NUnit 3 results file (what Unity's -testResults writes). Returns null if there's no <test-run>. */
export function parseNUnitXml(rawXml: string): NUnitResult | null {
  // Unity on Windows (and git autocrlf checkouts) can write CRLF; messages should read the same either way.
  const xml = rawXml.replace(/\r\n?/g, "\n");
  const run = /<test-run\b[^>]*>/.exec(xml);
  if (!run) return null;
  const a = attrs(run[0]);
  const num = (k: string): number => Number(a[k] ?? 0) || 0;
  const failures: NUnitResult["failures"] = [];
  const cases: NUnitResult["cases"] = [];
  for (const m of xml.matchAll(/<test-case\b([^>]*?)(\/>|>([\s\S]*?)<\/test-case>)/g)) {
    const ca = attrs(m[1]);
    const seconds = Number(ca.duration);
    cases.push({ name: ca.fullname ?? ca.name ?? "(unnamed test)", seconds: Number.isFinite(seconds) ? seconds : 0 });
    if (ca.result !== "Failed") continue;
    const body = m[3] ?? "";
    const msg = /<failure\b[^>]*>[\s\S]*?<message\b[^>]*>([\s\S]*?)<\/message>/.exec(body);
    failures.push({ name: ca.fullname ?? ca.name ?? "(unnamed test)", message: msg ? innerText(msg[1]) : "" });
  }
  return {
    total: num("total"),
    passed: num("passed"),
    failed: num("failed"),
    skipped: num("skipped"),
    inconclusive: num("inconclusive"),
    failures,
    cases,
    ...(a.duration !== undefined && Number.isFinite(Number(a.duration)) ? { durationSec: Number(a.duration) } : {}),
  };
}

/** Turns a test run (log text, results XML or null, exit code) into a CheckSummary, like run-tests.ps1. */
export function summarizeTests(
  mode: "edit" | "play",
  log: string,
  xml: string | null,
  exitCode: number | null,
  logPath?: string,
): CheckSummary {
  const label = mode === "edit" ? "EditMode" : "PlayMode";
  const errors = parseCompileErrors(log);
  if (errors.length) return { ok: false, headline: plural(errors.length, "compile error"), errors, logPath };
  const r = xml ? parseNUnitXml(xml) : null;
  if (!r) return unexpectedExit(`No ${label} test results (Unity exit code ${exitCode ?? "unknown"})`, log, exitCode, logPath);
  const tests = { passed: r.passed, failed: r.failed, skipped: r.skipped };
  const timing = { durations: r.cases, ...(r.durationSec !== undefined ? { durationSec: r.durationSec } : {}) };
  if (r.failed > 0) {
    const failErrors = r.failures.map((f) => ({ message: f.message ? `${f.name}: ${f.message}` : f.name }));
    return {
      ok: false,
      headline: `${plural(r.failed, `${label} test`)} failed`,
      errors: failErrors,
      tests,
      logPath,
      failedTests: r.failures.map((f) => f.name),
      ...timing,
    };
  }
  if (r.total === 0) return { ok: false, headline: `No ${label} tests ran`, errors: [], tests, logPath, ...timing };
  return { ok: true, headline: `${plural(r.passed, `${label} test`)} passed`, errors: [], tests, logPath, ...timing };
}

/** The `n` slowest tests, slowest first (test-speed: the Tests card). Ties keep name order. */
export function slowestTests(durations: { name: string; seconds: number }[], n = 10): { name: string; seconds: number }[] {
  return [...durations].sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name)).slice(0, n);
}
