// Test stand-in for a worker's `claude`: writes .task/REPORT.md (or not), then behaves like agents/fixtures/fake-claude.mjs.
// Never talks to the network. Env (on top of fake-claude's):
//   FAKE_WORKER_REPORT         REPORT.md contents for a fresh run (unset: no report)
//   FAKE_WORKER_RESUME_REPORT  REPORT.md contents for a --resume run (unset: keep the old one)
//   FAKE_WORKER_RESUME_FIXTURE stream-json fixture for a --resume run (default: FAKE_CLAUDE_FIXTURE)
//   FAKE_WORKER_LOG            file to append one JSON line per run: {argv, cwd, briefExists}
//   FAKE_WORKER_RESUME_GONE    "1": a --resume run fails like claude does when the session is gone (no init, exit 1)
//   FAKE_WORKER_COMMIT         done-check: when it writes a report it also commits one work file, unless this is "0"
//                              (a --resume run reads FAKE_WORKER_RESUME_COMMIT first: "1" commits even with no new report)
//   FAKE_WORKER_DIRTY          done-check: leave this many untracked work files behind (a --resume run reads FAKE_WORKER_RESUME_DIRTY first)
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const env = process.env;
const argv = process.argv.slice(2);
const resumed = argv.includes("--resume");
if (env.FAKE_WORKER_LOG) {
  const line = { argv, cwd: process.cwd(), briefExists: existsSync(join(".task", "BRIEF.md")) };
  appendFileSync(env.FAKE_WORKER_LOG, JSON.stringify(line) + "\n");
}
if (resumed && env.FAKE_WORKER_RESUME_GONE === "1") {
  const i = argv.indexOf("--resume");
  process.stderr.write(`No conversation found with session ID: ${argv[i + 1]}\n`);
  process.exit(1);
}
const report = resumed ? env.FAKE_WORKER_RESUME_REPORT : env.FAKE_WORKER_REPORT;
if (report !== undefined) {
  mkdirSync(".task", { recursive: true });
  writeFileSync(join(".task", "REPORT.md"), report);
}
const commit = (resumed ? env.FAKE_WORKER_RESUME_COMMIT : undefined) ?? (report !== undefined ? env.FAKE_WORKER_COMMIT : "0");
if (commit !== "0") {
  const file = `work-${Date.now()}-${process.pid}.txt`;
  writeFileSync(file, "work\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=Fake", "-c", "user.email=fake@example.invalid", "-c", "commit.gpgsign=false", ...a]);
  git("add", "--", file);
  git("commit", "-q", "-m", "fake work", "--", file);
}
const dirty = Number((resumed ? env.FAKE_WORKER_RESUME_DIRTY : undefined) ?? env.FAKE_WORKER_DIRTY ?? 0);
for (let i = 0; i < dirty; i++) writeFileSync(`dirty-${i}.txt`, "not committed\n");
if (resumed && env.FAKE_WORKER_RESUME_FIXTURE) env.FAKE_CLAUDE_FIXTURE = env.FAKE_WORKER_RESUME_FIXTURE;
const here = dirname(fileURLToPath(import.meta.url));
await import(pathToFileURL(join(here, "..", "..", "agents", "fixtures", "fake-claude.mjs")).href);
