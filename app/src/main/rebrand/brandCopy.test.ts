// rebrand: no visible "Greenlight" left in the renderer (or the shared copy it shows). The app's name comes from
// PRODUCT_NAME; copy about the old name on purpose uses LEGACY_PRODUCT_NAME. Code identifiers (GreenlightApi,
// window.greenlight, storage keys) are lowercase or run into more letters, so they don't match.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const appSrc = join(__dirname, "..", "..");
const ROOTS = [join(appSrc, "renderer", "src"), join(appSrc, "shared")];
/** Where the old name is defined on purpose. */
const ALLOWED = new Set(["shared/wave14.ts"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "test" ? [] : sourceFiles(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

/** Drops comments (block, JSX and line), keeping strings and JSX text. Good enough for this scan. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/(^|[^:"'`\\])\/\/.*$/, "$1"))
    .join("\n");
}

/** Lines showing the old name as a word: "Greenlight", "Greenlight Studio", "Greenlight's". */
function visibleOldName(src: string): string[] {
  return stripComments(src)
    .split(/\r?\n/)
    .filter((l) => /\bGreenlight(?![A-Za-z0-9_])/.test(l))
    .map((l) => l.trim());
}

describe("rebrand: renderer copy", () => {
  it("the scan finds visible text and skips identifiers and comments", () => {
    expect(visibleOldName(`const a = "Open Greenlight";\n<p>Welcome to Greenlight Studio</p>`)).toHaveLength(2);
    expect(visibleOldName(`// Greenlight comment\n/* Greenlight */\ninterface GreenlightApi {}\nwindow.greenlight.x();`)).toEqual([]);
  });

  it("no renderer or shared source shows Greenlight", () => {
    const hits: string[] = [];
    for (const root of ROOTS) {
      for (const file of sourceFiles(root)) {
        const rel = relative(appSrc, file).replace(/\\/g, "/");
        if (ALLOWED.has(rel)) continue;
        for (const line of visibleOldName(readFileSync(file, "utf8"))) hits.push(`${rel}: ${line}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("the page title is Loomwork", () => {
    const html = readFileSync(join(appSrc, "renderer", "index.html"), "utf8");
    expect(html).toContain("<title>Loomwork</title>");
    expect(html).not.toMatch(/Greenlight/);
  });
});
