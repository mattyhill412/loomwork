// Pure helpers for editing code by hand in the Code view: titles, states, and plain-English test results.
import type { IntegrateOutcome } from "@shared/wave";
import type { ManualEdit, ManualEditError, ManualEditState } from "@shared/wave7";
import { nameOf } from "./tree";
import { PRODUCT_NAME } from "@shared/wave14";

/** While Greenlight compiles or tests the edit, nothing in it can change. */
export const isBusy = (s: ManualEditState): boolean => s === "compiling" || s === "testing";
/** States the user can keep editing in. */
export const isEditable = (s: ManualEditState): boolean => s === "editing" || s === "compile-failed" || s === "test-failed";
/** Merged and discarded edits are over. */
export const isOpen = (s: ManualEditState): boolean => s !== "merged" && s !== "discarded";

export const BUSY_TIP = `${PRODUCT_NAME} is testing your change. Wait for it to finish.`;

export const defaultTitle = (path: string | null): string => (path ? `Edit ${nameOf(path)}` : "Edit code");

export const filesChanged = (n: number): string => `${n} ${n === 1 ? "file" : "files"} changed`;

/** "Assets/X.cs:12: CS1002: ; expected", or just the message when the compiler named no file. */
export function errorLabel(e: ManualEditError): string {
  if (!e.file) return e.message;
  return e.line ? `${e.file}:${e.line}: ${e.message}` : `${e.file}: ${e.message}`;
}

export const compileErrors = (edit: ManualEdit): ManualEditError[] => edit.compile?.errors ?? [];

export interface TestCount {
  label: "EditMode" | "PlayMode";
  passed: number;
  failed: number;
  skipped: number;
  /** Names of the tests that failed (blocking first). */
  failing: string[];
}

export function testCounts(out: IntegrateOutcome | undefined): TestCount[] {
  return (out?.tests ?? []).map((t) => ({
    label: t.mode === "edit" ? "EditMode" : "PlayMode",
    passed: t.summary.tests?.passed ?? 0,
    failed: t.summary.tests?.failed ?? 0,
    skipped: t.summary.tests?.skipped ?? 0,
    failing: t.failing.length ? t.failing : (t.summary.failedTests ?? []),
  }));
}

/** Last part of a full test name ("Game.Tests.FrogTests.Hops" → "Hops"). */
const shortTest = (name: string): string => name.slice(name.lastIndexOf(".") + 1) || name;

const listNames = (names: string[], short: (n: string) => string = shortTest): string => {
  const shown = names.slice(0, 3).map(short).join(", ");
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown;
};

/** Why the integration test didn't merge, in plain words. Always ends with "Your change wasn't merged." */
export function integrationProblem(out: IntegrateOutcome | undefined): string {
  const tail = "Your change wasn't merged.";
  if (!out) return `The integration test didn't finish. ${tail}`;
  if (out.conflicts?.length) {
    const n = out.conflicts.length;
    return `Your change clashes with newer changes on dev in ${n === 1 ? "1 file" : `${n} files`}: ${listNames(out.conflicts, nameOf)}. ${tail}`;
  }
  const failedRuns = testCounts(out).filter((t) => t.failed > 0 || t.failing.length > 0);
  if (failedRuns.length) {
    const parts = failedRuns.map((t) => {
      const n = t.failed || t.failing.length;
      const what = `${n} ${t.label} ${n === 1 ? "test" : "tests"} failed`;
      return t.failing.length ? `${what}: ${listNames(t.failing)}.` : `${what}.`;
    });
    return `${parts.join(" ")} ${tail}`;
  }
  if (out.check && !out.check.ok) return `The merged copy didn't compile (${out.check.headline}). ${tail}`;
  return tail;
}
