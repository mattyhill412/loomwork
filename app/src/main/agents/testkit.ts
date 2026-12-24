// Test helpers: a ClaudeCommand that runs the fake claude fixture with node. Never the real CLI.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeCommand } from "./exec";

export const fixturePath = (name: string): string => join(__dirname, "fixtures", name);

export function fakeClaude(env: Record<string, string> = {}): ClaudeCommand {
  return { path: process.execPath, prefixArgs: [fixturePath("fake-claude.mjs")], env };
}

export const tempDir = (): string => mkdtempSync(join(tmpdir(), "greenlight-agents-"));
