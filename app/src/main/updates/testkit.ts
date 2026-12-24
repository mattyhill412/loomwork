// Test helper: a GhCommand that runs the fake gh fixture with node. Never the real GitHub CLI.
import { join } from "node:path";
import type { GhCommand } from "../github/gh";

export const fakeGh = (env: Record<string, string> = {}): GhCommand => ({ path: process.execPath, prefixArgs: [join(__dirname, "fixtures", "fake-gh.mjs")], env });
