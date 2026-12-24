// Test stand-in for a Unity model export. Never starts Unity.
// Env:
//   FAKE_EXPORT_RESULT   "ok" (write a GLB and manifest.json), "nomanifest" (exit 0, nothing), "fail" (exit 1), "compile" (exit 1, compile error),
//                        "textured" (one real GLB laid out like the exporter's, with a texture and vertex colours: fake-glb.mjs)
//                        "some-failed" (as "ok", plus failures.json with one model that threw)
//   FAKE_EXPORT_RECORD   path to write {argv, cwd, scriptExists, script} as JSON
//   FAKE_EXPORT_HANG     "1" to keep running (timeout tests); "after-quit" to export, log the quit line, then never exit
// -loomworkOnly <key or name> limits the export to the matching model. Each GLB's text ends with the contents of
// <project>/Assets/fake-model.txt when that exists, so a worker's copy can export a different model than dev.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { texturedQuadGlb } from "./fake-glb.mjs";

const env = process.env;
const argv = process.argv.slice(2);
const argAfter = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};
const project = argAfter("-projectPath") ?? process.cwd();
const scriptPath = join(project, "Assets", "Editor", "LoomworkAssetExport.cs");
const scriptExists = existsSync(scriptPath);
if (env.FAKE_EXPORT_RECORD) {
  writeFileSync(
    env.FAKE_EXPORT_RECORD,
    JSON.stringify({ argv, cwd: process.cwd(), scriptExists, script: scriptExists ? readFileSync(scriptPath, "utf8") : null }),
  );
}
// Unity writes a .meta next to new assets; the cleanup must remove it.
if (scriptExists) writeFileSync(`${scriptPath}.meta`, "fileFormatVersion: 2\n");

const log = argAfter("-logFile");
const out = argAfter("-loomworkOutput");
const result = env.FAKE_EXPORT_RESULT ?? "ok";
const say = (text) => log && writeFileSync(log, text);

const extraFile = join(project, "Assets", "fake-model.txt");
const extra = existsSync(extraFile) ? readFileSync(extraFile, "utf8") : "";
const only = argAfter("-loomworkOnly");
const MODELS = [
  {
    entry: {
      name: "Frog Boss", area: "Enemies", file: "Enemies-Frog Boss.glb", triangles: 1200, materials: 3, source: "code",
      // An old-name provider on purpose: games written for 0.9.5 keep their GreenlightAssets().
      provider: "Game.Models.GreenlightAssets", providerKey: "Enemies/Frog Boss",
    },
    bytes: "glTF fake",
  },
  { entry: { name: "Flag", area: "barn", file: "Barn-Flag.glb", triangles: 40, materials: 1, source: "prefab" }, bytes: "glTF fake 2" },
];
const norm = (s) => s.toLowerCase().replace(/\.glb$/, "");
const wanted = (m) =>
  !only ||
  [m.entry.providerKey, m.entry.name, `${m.entry.area}/${m.entry.name}`, m.entry.file].some((x) => x && norm(x) === norm(only));

if (env.FAKE_EXPORT_HANG === "1") {
  setInterval(() => {}, 1000);
} else if (result === "ok" || result === "some-failed") {
  mkdirSync(out, { recursive: true });
  const picked = MODELS.filter(wanted);
  for (const m of picked) writeFileSync(join(out, m.entry.file), m.bytes + extra);
  writeFileSync(join(out, "manifest.json"), JSON.stringify(picked.map((m) => m.entry)));
  if (result === "some-failed") {
    const failure = { key: "Props/Barrel", source: "code", reason: "NullReferenceException: no lid", provider: "Game.Models.LoomworkAssets" };
    writeFileSync(join(out, "failures.json"), JSON.stringify([failure]));
  }
  const quit = env.FAKE_EXPORT_HANG === "after-quit" ? "Batchmode quit successfully invoked - shutting down!\n" : "";
  say("[LoomworkAssetExport] Exported " + picked.length + " models to " + out + "\n" + quit);
  process.exitCode = 0;
  if (quit) setInterval(() => {}, 1000);
} else if (result === "textured") {
  mkdirSync(out, { recursive: true });
  const entry = { name: "Low Poly Tree", area: "Props", file: "Props-Low Poly Tree.glb", triangles: 2, materials: 1, source: "prefab" };
  writeFileSync(join(out, entry.file), texturedQuadGlb());
  writeFileSync(join(out, "manifest.json"), JSON.stringify([entry]));
  say("[LoomworkAssetExport] Exported 1 models to " + out + "\n");
  process.exitCode = 0;
} else if (result === "nomanifest") {
  say("nothing\n");
  process.exitCode = 0;
} else if (result === "compile") {
  say("Assets/Scripts/Foo.cs(3,5): error CS1002: ; expected\n");
  process.exitCode = 1;
} else {
  say("[LoomworkAssetExport] Failed: boom\n");
  process.exitCode = 1;
}
