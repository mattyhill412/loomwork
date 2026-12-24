// Test stand-in for `Unity.exe -createProject <path>`. Never starts Unity.
// Writes a minimal project (ProjectSettings/ProjectVersion.txt, Assets/) into the -createProject folder, then hands
// over to the shared fake Unity (engines/unity/fixtures/fake-unity.mjs) for the log, exit code and hang options.
// Env (on top of fake-unity.mjs's):
//   FAKE_UNITY_VERSION     version to write (default 6000.2.1f1)
//   FAKE_UNITY_NO_PROJECT  "1" to exit without creating anything
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const i = argv.indexOf("-createProject");
const target = i >= 0 ? argv[i + 1] : undefined;
if (target && process.env.FAKE_UNITY_NO_PROJECT !== "1" && process.env.FAKE_UNITY_EXIT === undefined) {
  mkdirSync(join(target, "ProjectSettings"), { recursive: true });
  mkdirSync(join(target, "Assets", "Scenes"), { recursive: true });
  mkdirSync(join(target, "Library"), { recursive: true });
  writeFileSync(join(target, "ProjectSettings", "ProjectVersion.txt"), `m_EditorVersion: ${process.env.FAKE_UNITY_VERSION ?? "6000.2.1f1"}\n`);
  writeFileSync(join(target, "Assets", "Scenes", "SampleScene.unity"), "%YAML 1.1\n");
  writeFileSync(join(target, "Library", "ArtifactDB"), "cache");
}
await import("../../engines/unity/fixtures/fake-unity.mjs");
