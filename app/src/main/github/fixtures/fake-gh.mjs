// Test stand-in for the `gh` CLI. Never talks to the network.
// Env:
//   FAKE_GH_SCENARIO  path to a JSON file: { "<first two args>": response | response[] }. A list is consumed one call at
//                     a time (the last entry repeats). A response is { "stdout"?, "stderr"?, "code"?, "hangMs"? }.
//                     Unknown commands exit 1 with "unknown command".
//   FAKE_GH_LOG       path to append one JSON line per call: { argv, env: { GH_PROMPT_DISABLED, GH_NO_UPDATE_NOTIFIER } }
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const env = process.env;
const argv = process.argv.slice(2);
if (env.FAKE_GH_LOG) {
  appendFileSync(
    env.FAKE_GH_LOG,
    JSON.stringify({ argv, env: { GH_PROMPT_DISABLED: env.GH_PROMPT_DISABLED ?? null, GH_NO_UPDATE_NOTIFIER: env.GH_NO_UPDATE_NOTIFIER ?? null } }) + "\n",
  );
}
const key = argv.filter((a) => !a.startsWith("-")).slice(0, 2).join(" ");
let response = { stderr: `unknown command "${key}"\n`, code: 1 };
if (env.FAKE_GH_SCENARIO) {
  const scenario = JSON.parse(readFileSync(env.FAKE_GH_SCENARIO, "utf8"));
  const entry = scenario[key];
  if (Array.isArray(entry)) {
    response = entry[0];
    if (entry.length > 1) {
      scenario[key] = entry.slice(1);
      writeFileSync(env.FAKE_GH_SCENARIO, JSON.stringify(scenario));
    }
  } else if (entry) {
    response = entry;
  }
}
if (response.hangMs) await new Promise((r) => setTimeout(r, response.hangMs));
if (response.stdout) process.stdout.write(response.stdout);
if (response.stderr) process.stderr.write(response.stderr);
process.exit(response.code ?? 0);
