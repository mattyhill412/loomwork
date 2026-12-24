// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { THEME_FONTS, THEME_NEW_TOKENS } from "@shared/wave15";
import { PageHeader } from "./PageHeader";
import { ViewPlaceholder } from "./ViewPlaceholder";

// The renderer tsconfig has no Node types and Vitest stubs CSS imports, so read the files through a plain dynamic import.
const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { readFileSync(path: string, encoding: "utf8"): string };
const here = `${(globalThis as unknown as { process: { cwd(): string } }).process.cwd()}/src/renderer/src/shell`; // Vitest runs from app/
const css = fs.readFileSync(`${here}/theme.css`, "utf8");
const fonts = fs.readFileSync(`${here}/fonts.css`, "utf8");

afterEach(() => cleanup());

/** The declarations inside the first block whose selector text matches `selector`. */
function block(selector: string): string {
  const at = css.indexOf(selector);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`unclosed ${selector}`);
}
const vars = (body: string): Map<string, string> =>
  new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim().toLowerCase()]));

describe("Loomwork theme tokens", () => {
  const light = vars(block(":root {"));
  const media = vars(block(':root:not([data-theme="light"])'));
  const forced = vars(block(':root[data-theme="dark"]'));

  it("uses the spec's light and dark values", () => {
    expect(light.get("--bg")).toBe("#f2f3f8");
    expect(light.get("--accent")).toBe("#3949a8");
    expect(light.get("--frame")).toBe("#1b2147");
    expect(light.get("--gold-strong")).toBe("#e3a33a");
    expect(forced.get("--bg")).toBe("#10132a");
    expect(forced.get("--accent")).toBe("#8e9cff");
    expect(forced.get("--frame")).toBe("#0b0d1e");
  });

  it("defines every new token in light and dark", () => {
    for (const t of THEME_NEW_TOKENS) {
      expect(light.has(t), `light ${t}`).toBe(true);
      expect(forced.has(t), `dark ${t}`).toBe(true);
    }
  });

  it("keeps the system-dark block and the forced-dark block identical", () => {
    expect([...media.entries()].sort()).toEqual([...forced.entries()].sort());
  });

  it("gives every colour token a dark value", () => {
    const colours = [...light.entries()].filter(([, v]) => /^(#|rgb)/.test(v)).map(([k]) => k);
    for (const k of colours) {
      if (k.startsWith("--frame-") && ["--frame-hover", "--frame-active", "--frame-pill", "--frame-line"].includes(k)) continue; // translucent cream, same in both
      expect(forced.has(k), k).toBe(true);
    }
  });

  it("puts the bundled fonts first and keeps the Windows fallbacks", () => {
    expect(light.get("--sans")).toMatch(/^"inter".*"segoe ui"/);
    expect(light.get("--display")).toMatch(/^"space grotesk".*"segoe ui"/);
    expect(light.get("--mono")).toMatch(/^"jetbrains mono".*"cascadia mono"/);
  });
});

describe("bundled fonts", () => {
  it("declares exactly the THEME_FONTS weights as local woff2 files", () => {
    const faces = [...fonts.matchAll(/font-family: "([^"]+)"; font-style: normal; font-weight: (\d+);[^}]*src: url\("([^"]+)"\)/g)];
    const want = THEME_FONTS.flatMap((f) => f.weights.map((w) => `${f.family} ${w}`));
    expect(faces.map((m) => `${m[1]} ${m[2]}`).sort()).toEqual(want.sort());
    for (const m of faces) {
      expect(m[3]).toMatch(/^@fontsource\/[\w-]+\/files\/[\w-]+-latin-\d+-normal\.woff2$/);
    }
    expect(fonts).not.toMatch(/https?:/);
    expect(css).toContain('@import "./fonts.css";');
  });
});

describe("PageHeader", () => {
  it("renders the eyebrow, a level-2 title with its id and the actions", () => {
    render(<PageHeader eyebrow="Wave 31" title="Workers" titleId="t" subtitle="Two working" actions={<button type="button">Merge ready work</button>} />);
    const h = screen.getByRole("heading", { level: 2, name: "Workers" });
    expect(h.id).toBe("t");
    expect(screen.getByText("Wave 31").className).toBe("eyebrow");
    expect(screen.getByText("Two working")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Merge ready work" })).toBeTruthy();
  });

  it("can render a level-1 title and leaves out what isn't given", () => {
    const { container } = render(<PageHeader title="Welcome" level={1} />);
    expect(screen.getByRole("heading", { level: 1, name: "Welcome" })).toBeTruthy();
    expect(container.querySelector(".eyebrow")).toBeNull();
    expect(container.querySelector(".page-head-actions")).toBeNull();
  });

  it("is used by the placeholder views", () => {
    render(<ViewPlaceholder id="history" />);
    const section = screen.getByRole("region", { name: "History" });
    expect(section.querySelector(".page-head .eyebrow")?.textContent).toBe("History");
    expect(screen.getByText("Coming soon")).toBeTruthy();
  });
});
