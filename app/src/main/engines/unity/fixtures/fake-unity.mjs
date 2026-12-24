// Test stand-in for Unity.exe. Never starts Unity.
// Env:
//   FAKE_UNITY_LOG       path of a canned log to copy to the -logFile path
//   FAKE_UNITY_RESULTS   path of a canned NUnit XML to copy to the -testResults path
//   FAKE_UNITY_EXIT      exit code (default 0)
//   FAKE_UNITY_RECORD    path to write {argv, cwd, path} as JSON
//   FAKE_UNITY_HANG      "1" to keep running (for cancel tests)
//   FAKE_UNITY_QUIT_HANG "1" to append Unity's quit line to the log, then keep running (the batch-mode hang)
//   FAKE_UNITY_LOCK      "1" to write Temp/UnityLockfile in -projectPath, like Unity does
import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const env = process.env;
const argv = process.argv.slice(2);
const argAfter = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

if (env.FAKE_UNITY_RECORD) {
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path");
  writeFileSync(env.FAKE_UNITY_RECORD, JSON.stringify({ argv, cwd: process.cwd(), path: pathKey ? env[pathKey] : "" }));
}
const logFile = argAfter("-logFile");
if (logFile && env.FAKE_UNITY_LOG) copyFileSync(env.FAKE_UNITY_LOG, logFile);
const results = argAfter("-testResults");
if (results && env.FAKE_UNITY_RESULTS) copyFileSync(env.FAKE_UNITY_RESULTS, results);

const project = argAfter("-projectPath");
if (project && env.FAKE_UNITY_LOCK === "1") {
  mkdirSync(join(project, "Temp"), { recursive: true });
  writeFileSync(join(project, "Temp", "UnityLockfile"), "");
}
if (logFile && env.FAKE_UNITY_QUIT_HANG === "1") {
  appendFileSync(logFile, ["", "Batchmode quit successfully invoked - shutting down!", "Curl error 42: Callback aborted", ""].join("\n"));
}

if (env.FAKE_UNITY_HANG === "1" || env.FAKE_UNITY_QUIT_HANG === "1") setInterval(() => {}, 1000);
else process.exitCode = Number(env.FAKE_UNITY_EXIT ?? 0);
