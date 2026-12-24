// profile-move: imported FIRST by main/index.ts, so it runs before any other module, the store, the agent logs or any
// app.getPath("userData") call. Picks the profile folder (moving the old Greenlight Studio one once), points Electron at
// it, rewrites stored paths after a move, and maps the new LOOMWORK_* env vars onto the old names the code still reads.
import { join } from "node:path";
import { app } from "electron";
import { applyEnvAliases } from "@shared/envNames";
import { DB_FILE } from "../store";
import { rewriteStoredPathsOnce } from "../store/profilePaths";
import { chooseProfile, logProfileChoice, readMovedFrom, type ProfileChoice } from "./profile";

applyEnvAliases(process.env);

/** What this run decided about the profile folder (for logs and support). */
export const profileChoice: ProfileChoice = (() => {
  const now = new Date();
  const choice = chooseProfile({ argv: process.argv, appData: app.getPath("appData"), now });
  if (choice.dir) app.setPath("userData", choice.dir);
  logProfileChoice(choice, now);
  const log = choice.action === "rename-failed" ? console.warn : console.log;
  if (choice.action !== "new" && choice.action !== "custom") log(`[profile] ${choice.message}`);
  // After a move (this run or an earlier one interrupted before it finished), stored paths into the old folder follow it.
  if (choice.dir && choice.dir === choice.newDir) {
    const from = readMovedFrom(choice.dir);
    if (from) {
      try {
        const counts = rewriteStoredPathsOnce({ profileDir: choice.dir, dbPath: join(choice.dir, DB_FILE), from, now });
        if (counts) console.log(`[profile] Rewrote stored paths from ${from}: ${JSON.stringify(counts)}`);
      } catch (err) {
        console.warn(`[profile] Couldn't rewrite stored paths from ${from}; will try again next launch.`, err);
      }
    }
  }
  return choice;
})();
