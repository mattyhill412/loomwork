// Test stand-in for the `claude` CLI. Never talks to the network.
// Env:
//   FAKE_CLAUDE_FIXTURE   path to a .jsonl file to print, line by line
//   FAKE_CLAUDE_DELAY_MS  delay between lines (default 0)
//   FAKE_CLAUDE_HANG      "1" to keep running after printing (for cancel tests)
//   FAKE_CLAUDE_EXIT      exit code (default 0)
//   FAKE_CLAUDE_RECORD    path to write {argv, stdin} as JSON
//   FAKE_CLAUDE_STDOUT    literal text for non-stream calls (e.g. --version, auth status)
import { readFileSync, writeFileSync } from "node:fs";

const env = process.env;
const argv = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let stdin = "";
const readStdin = argv.includes("-p")
  ? new Promise((resolve) => {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (d) => (stdin += d));
      process.stdin.on("end", resolve);
    })
  : Promise.resolve();

await readStdin;
if (env.FAKE_CLAUDE_RECORD) writeFileSync(env.FAKE_CLAUDE_RECORD, JSON.stringify({ argv, stdin }));
if (env.FAKE_CLAUDE_STDOUT) process.stdout.write(env.FAKE_CLAUDE_STDOUT);
if (env.FAKE_CLAUDE_FIXTURE) {
  const delay = Number(env.FAKE_CLAUDE_DELAY_MS ?? 0);
  // Write a line in two halves to exercise partial-line handling.
  for (const line of readFileSync(env.FAKE_CLAUDE_FIXTURE, "utf8").split(/\r?\n/).filter(Boolean)) {
    const mid = Math.floor(line.length / 2);
    process.stdout.write(line.slice(0, mid));
    if (delay) await sleep(delay);
    process.stdout.write(line.slice(mid) + "\n");
  }
}
process.stderr.write("fake-claude: done\n");
if (env.FAKE_CLAUDE_HANG === "1") setInterval(() => {}, 1000);
else process.exitCode = Number(env.FAKE_CLAUDE_EXIT ?? 0);
