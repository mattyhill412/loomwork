// Test stand-in for the GitHub CLI (`gh`). Never talks to the network.
// Env:
//   FAKE_GH_RECORD      file to append each call's argv to (one JSON array per line)
//   FAKE_GH_AUTH        "in" (default) or "out" for `gh auth status`
//   FAKE_GH_ACCOUNT     account name printed by `gh auth status` (default "octo")
//   FAKE_GH_ASSET       the release's assets, comma-separated: `gh release download` writes the ones matching -p
//                       into -D (none, or none matching: exits 1, "no assets match")
//   FAKE_GH_SIZE        size in bytes of that file (sparse, written instantly)
//   FAKE_GH_EXIT        exit code for `gh release download` (default 0)
import { appendFileSync, closeSync, ftruncateSync, openSync } from "node:fs";
import { join } from "node:path";

const env = process.env;
const argv = process.argv.slice(2);
if (env.FAKE_GH_RECORD) appendFileSync(env.FAKE_GH_RECORD, JSON.stringify(argv) + "\n");

if (argv[0] === "auth" && argv[1] === "status") {
  if ((env.FAKE_GH_AUTH ?? "in") === "out") {
    process.stderr.write("You are not logged into any GitHub hosts. To log in, run: gh auth login\n");
    process.exit(1);
  }
  process.stdout.write(`github.com\n  ✓ Logged in to github.com account ${env.FAKE_GH_ACCOUNT ?? "octo"} (keyring)\n  - Token: gho_************************************\n`);
  process.exit(0);
}

if (argv[0] === "release" && argv[1] === "download") {
  const exit = Number(env.FAKE_GH_EXIT ?? 0);
  if (exit !== 0) {
    process.stderr.write("HTTP 502: network trouble\n");
    process.exit(exit);
  }
  const dir = argv[argv.indexOf("-D") + 1];
  // Only the assets matching -p, like the real gh (a glob with * only).
  const pattern = argv.includes("-p") ? argv[argv.indexOf("-p") + 1] : "*";
  const glob = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
  const assets = (env.FAKE_GH_ASSET ?? "").split(",").filter((a) => a && glob.test(a));
  if (!assets.length) {
    process.stderr.write("no assets match the file pattern\n");
    process.exit(1);
  }
  for (const a of assets) {
    const fd = openSync(join(dir, a), "w");
    ftruncateSync(fd, Number(env.FAKE_GH_SIZE ?? 0));
    closeSync(fd);
  }
  process.exit(0);
}

process.stderr.write(`fake gh: unknown command ${argv.join(" ")}\n`);
process.exit(2);
