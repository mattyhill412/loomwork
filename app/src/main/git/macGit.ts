// Finding git on a Mac. Without the Command Line Tools, /usr/bin/git is a stub that opens Apple's install dialog each time
// it runs, so it's only used once `xcode-select -p` says the tools are there.
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { posix } from "node:path";
import { pathPending } from "../paths/shellPath";

const STUB = "/usr/bin/git";

export interface MacGitDeps {
  platform: NodeJS.Platform;
  path(): string | undefined;
  isExecutable(file: string): boolean;
  /** `xcode-select -p` finds the tools. It never opens a dialog. */
  toolsInstalled(): Promise<boolean>;
}

const realDeps: MacGitDeps = {
  platform: process.platform,
  path: () => process.env["PATH"],
  isExecutable(file) {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  },
  toolsInstalled: () => new Promise((done) => execFile("/usr/bin/xcode-select", ["-p"], { timeout: 10_000 }, (err) => done(!err))),
};

export function createGitResolver(deps: MacGitDeps = realDeps): (gitPath: string) => Promise<string | null> {
  // Only "installed" is remembered, so installing the tools while the app is open works on the next try.
  let tools = false;
  return async (gitPath) => {
    if (deps.platform !== "darwin" || (gitPath !== "git" && gitPath !== STUB)) return gitPath;
    await pathPending();
    const found =
      gitPath === STUB
        ? [STUB]
        : (deps.path() ?? "")
            .split(":")
            .filter((d) => d.startsWith("/"))
            .map((d) => posix.join(d, "git"));
    for (const file of found) {
      if (!deps.isExecutable(file)) continue;
      if (file !== STUB) return file;
      tools ||= await deps.toolsInstalled();
      if (tools) return file;
    }
    return null;
  };
}

/** The git to start for `gitPath`: unchanged off a Mac; on one, a real git from PATH, or null when there is none. */
export const resolveGit = createGitResolver();
