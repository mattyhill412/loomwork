// Renders build/icon.svg into build/icon.png (1024x1024) and build/icon.ico (16-256 px).
// Run with `node scripts/make-icons.mjs` from app/. The generated files are committed, so builds don't need this.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import pngToIco from "png-to-ico";

const buildDir = join(dirname(fileURLToPath(import.meta.url)), "..", "build");
const svg = readFileSync(join(buildDir, "icon.svg"), "utf8");
const render = (size) => Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng());

writeFileSync(join(buildDir, "icon.png"), render(1024));
const sizes = [16, 24, 32, 48, 64, 128, 256];
writeFileSync(join(buildDir, "icon.ico"), await pngToIco(sizes.map(render)));
const out = process.argv[2];
if (out) writeFileSync(out, render(256)); // optional preview path
console.log(`icons: build/icon.png (1024), build/icon.ico (${sizes.join(", ")})`);
