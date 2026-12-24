// polish-b (wave 15): each restyled view imports its own CSS file, the moved blocks are gone from views.css,
// and the new files use only theme tokens (no hard-coded hex colours).
import { describe, expect, it } from "vitest";
import { POLISH_B_VIEW_CSS } from "@shared/wave15";

// The renderer tsconfig has no Node types and Vitest stubs CSS imports, so read the files through a plain dynamic import.
const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { readFileSync(path: string, encoding: "utf8"): string };
const root = `${(globalThis as unknown as { process: { cwd(): string } }).process.cwd()}/src/renderer/src`; // Vitest runs from app/
const read = (p: string): string => fs.readFileSync(`${root}/${p}`, "utf8");

describe("polish-b view CSS", () => {
  it.each(POLISH_B_VIEW_CSS.map((v) => [v.view, v] as const))("%s imports its own CSS and uses only theme colours", (_name, v) => {
    const css = read(v.css);
    const file = v.css.split("/").pop()!;
    expect(read(v.importedBy)).toContain(`import "./${file}";`);
    expect(css.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it("removed the moved blocks, the old rail rules and the old modal colours from views.css", () => {
    const views = read("views/views.css");
    for (const sel of [".welcome {", ".onboarding {", ".setup-flow {", ".code-view-real {", ".assets-page {", ".usage {", ".test-times {", ".np-form {", ".worker-limits {", ".gh-share {", ".rail-toggle {", ".rail-wrap {"]) {
      expect(views).not.toContain(sel);
    }
    expect(views).not.toMatch(/\.btn\.danger\s*\{/);
    expect(views).not.toMatch(/\.scrim \{[^}]*background/);
    expect(views).not.toMatch(/\.modal \{[^}]*background/);
  });

  it("loads the base styles before the views so view CSS can override them", () => {
    const main = read("main.tsx");
    expect(main.indexOf('import "./shell/theme.css"')).toBeLessThan(main.indexOf('import { App } from "./App"'));
    expect(main.indexOf('import "./views/views.css"')).toBeLessThan(main.indexOf('import { App } from "./App"'));
  });
});
