// run-all-progress: test counts from a results XML that may still be being written. Unity usually writes the file
// only at the end, so most runs report nothing until then; that's fine, the UI shows "running…" without numbers.
import type { TestCountProgress } from "@shared/wave10";

/** Counts the finished <test-case> elements in a (possibly partial) NUnit results file. Null when there's nothing yet. */
export function partialTestCounts(xml: string): TestCountProgress | null {
  const run = /<test-run\b[^>]*>/.exec(xml);
  if (!run) return null;
  const c: TestCountProgress = { passed: 0, failed: 0, skipped: 0 };
  let any = false;
  for (const m of xml.matchAll(/<test-case\b[^>]*?\bresult\s*=\s*["']([^"']*)["']/g)) {
    any = true;
    if (m[1] === "Passed") c.passed++;
    else if (m[1] === "Failed") c.failed++;
    else c.skipped++;
  }
  const total = /\btotal\s*=\s*["'](\d+)["']/.exec(run[0]);
  if (total && Number(total[1]) > 0) c.total = Number(total[1]);
  return any || c.total !== undefined ? c : null;
}

export const sameCounts = (a: TestCountProgress | null, b: TestCountProgress | null): boolean =>
  !!a && !!b && a.passed === b.passed && a.failed === b.failed && a.skipped === b.skipped && a.total === b.total;
