// polish-a: each restyled view imports its own CSS file, the moved blocks are gone from views.css, and the files use theme tokens only.
import { describe, expect, it } from "vitest";
import { POLISH_A_VIEW_CSS } from "@shared/wave15";

// The renderer tsconfig has no Node types and Vitest stubs CSS imports, so read the files through a plain dynamic import.
const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { readFileSync(path: string, encoding: "utf8"): string };
const views = `${(globalThis as unknown as { process: { cwd(): string } }).process.cwd()}/src/renderer/src/views`; // Vitest runs from app/
const read = (p: string): string => fs.readFileSync(`${views}/${p}`, "utf8");

/** One selector from each block that moved; none of them may start a rule in views.css again. */
const MOVED = [".wave-item {", ".commander {", ".plan-task {", ".worker-list {", ".worker-meta {", ".tl-wave {", ".git-columns {", ".release-big {", ".build-meta {", ".worker-check {", ".flow-steps {", ".resume-box {", ".damaged-note {", ".ctx-banner {", ".activity-log ol {"];

describe("polish-a view CSS", () => {
  it.each(POLISH_A_VIEW_CSS)("$view imports $css", ({ css, importedBy }) => {
    const file = css.split("/").pop()!;
    expect(read(importedBy)).toContain(`import "./${file}";`);
    expect(read(css).length).toBeGreaterThan(0);
  });

  it("the moved blocks are no longer in views.css", () => {
    const starts = read("views.css")
      .split(/\r?\n/)
      .map((l) => l.trim());
    for (const sel of MOVED) expect(starts.some((l) => l.startsWith(sel)), sel).toBe(false);
  });

  it.each(POLISH_A_VIEW_CSS)("$css uses theme variables, not hard-coded colours", ({ css }) => {
    const text = read(css).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(text).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(text).not.toMatch(/\brgba?\(/);
  });
});
