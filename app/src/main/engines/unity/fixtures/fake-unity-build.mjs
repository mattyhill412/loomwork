// Test stand-in for a Unity player build. Never starts Unity.
// Env:
//   FAKE_BUILD_RESULT   "ok" (write the exe and a data file), "noexe" (exit 0, no exe), "fail" (exit 1), "compile" (exit 1, compile error)
//   FAKE_BUILD_RECORD   path to write {argv, cwd, scriptExists, script} as JSON
//   FAKE_BUILD_HANG     "1" to keep running (cancel tests)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const env = process.env;
const argv = process.argv.slice(2);
const argAfter = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};
const project = argAfter("-projectPath") ?? process.cwd();
const scriptPath = join(project, "Assets", "Editor", "LoomworkBuild.cs");
const scriptExists = existsSync(scriptPath);
if (env.FAKE_BUILD_RECORD) {
  writeFileSync(
    env.FAKE_BUILD_RECORD,
    JSON.stringify({ argv, cwd: process.cwd(), scriptExists, script: scriptExists ? readFileSync(scriptPath, "utf8") : null }),
  );
}
// Unity writes a .meta next to new assets; the cleanup must remove it.
if (scriptExists) writeFileSync(`${scriptPath}.meta`, "fileFormatVersion: 2\n");

const log = argAfter("-logFile");
const exe = argAfter("-loomworkOutput");
const result = env.FAKE_BUILD_RESULT ?? "ok";
const say = (text) => log && writeFileSync(log, text);

if (env.FAKE_BUILD_HANG === "1") {
  setInterval(() => {}, 1000);
} else if (result === "ok") {
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(exe, "MZ fake exe");
  mkdirSync(join(dirname(exe), "Game_Data"), { recursive: true });
  writeFileSync(join(dirname(exe), "Game_Data", "data.bin"), "0123456789");
  say("[LoomworkBuild] Succeeded: " + exe + "\n");
  process.exitCode = 0;
} else if (result === "noexe") {
  say("nothing\n");
  process.exitCode = 0;
} else if (result === "compile") {
  say("Assets/Scripts/Foo.cs(3,5): error CS1002: ; expected\n");
  process.exitCode = 1;
} else {
  say("[LoomworkBuild] Failed: Build Settings has no scenes\n");
  process.exitCode = 1;
}
