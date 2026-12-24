import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { execCapture } from "../agents/exec";
import { fixMacPath, mergePath, pathPending, runShell, startPathFix, type ShellRunner } from "./shellPath";

const HOME = "/Users/someone";
const shellSays =
  (path: string, around = ["", ""]): ShellRunner =>
  async (_s, args, end) => {
    const begin = /printf %s (\S+);/.exec(args[1]!)![1]!;
    return `${around[0]}${begin}${path}\n${end}${around[1]}`;
  };
const fix = async (env: NodeJS.ProcessEnv, run: ShellRunner, platform: NodeJS.Platform = "darwin") => {
  await fixMacPath({ platform, env, homedir: HOME, run });
  return env["PATH"];
};

describe("fixMacPath", () => {
  it("puts the shell's folders first, keeps the existing ones and drops duplicates", async () => {
    expect(await fix({ PATH: "/usr/bin:/bin:/extra" }, shellSays("/opt/homebrew/bin:/usr/bin:/bin"))).toBe("/opt/homebrew/bin:/usr/bin:/bin:/extra");
  });

  it("ignores everything outside the markers, and relative folders", async () => {
    const env: NodeJS.ProcessEnv = { PATH: "/bin" };
    expect(await fix(env, shellSays("/a:.:b:/c", ["Welcome! PATH=/evil TOKEN=x\n", "bye"]))).toBe("/a:/c:/bin");
    expect(Object.keys(env)).toEqual(["PATH"]);
  });

  it("adds the usual folders at the end when the shell fails or prints no markers", async () => {
    const usual = `/usr/bin:/bin:${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin`;
    expect(await fix({ PATH: "/usr/bin:/bin" }, async () => null)).toBe(usual);
    expect(await fix({ PATH: "/usr/bin:/bin" }, async () => "garbage")).toBe(usual);
    expect(await fix({ PATH: "/usr/bin:/bin" }, async () => Promise.reject(new Error("x")))).toBe(usual);
  });

  it("uses $SHELL, or /bin/zsh, and asks only for PATH", async () => {
    const run = vi.fn<ShellRunner>(async () => null);
    await fix({ SHELL: "/bin/bash" }, run);
    await fix({ SHELL: "bash" }, run);
    expect(run.mock.calls.map((c) => c[0])).toEqual(["/bin/bash", "/bin/zsh"]);
    expect(run.mock.calls[0]![1][1]).toMatch(/^\/usr\/bin\/printf %s \S+; \/usr\/bin\/printenv PATH; \/usr\/bin\/printf %s \S+$/);
  });

  it("does nothing on Windows", async () => {
    const run = vi.fn<ShellRunner>();
    expect(await fix({ PATH: "C:\\Windows" }, run, "win32")).toBe("C:\\Windows");
    expect(run).not.toHaveBeenCalled();
  });

  it("mergePath handles missing lists", () => expect(mergePath(undefined, "", "/a:/a")).toBe("/a"));
});

describe("startPathFix", () => {
  it("doesn't run under smoke or on Windows", () => {
    const run = vi.fn<ShellRunner>();
    startPathFix({ smoke: true, platform: "darwin", env: {}, run });
    startPathFix({ smoke: false, platform: "win32", env: {}, run });
    expect(pathPending()).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("makes commands wait until PATH is ready", async () => {
    let answer!: (v: null) => void;
    const env: NodeJS.ProcessEnv = { PATH: "/bin" };
    startPathFix({ smoke: false, platform: "darwin", env, run: () => new Promise((r) => (answer = r)) });
    let done = false;
    const cmd = execCapture(process.execPath, ["-e", "console.log(1)"]).then((r) => ((done = true), r));
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);
    answer(null);
    expect((await cmd).stdout.trim()).toBe("1");
    expect(env["PATH"]).toContain("/opt/homebrew/bin");
    expect(pathPending()).toBeNull();
  });
});

describe.skipIf(process.platform === "win32")("runShell (real /bin/sh)", () => {
  it("returns at the end marker even if something keeps the output open", async () => {
    const at = Date.now();
    expect(await runShell("/bin/sh", ["-c", "echo hi; echo END; sleep 3"], "END", 5_000)).toContain("hi");
    expect(Date.now() - at).toBeLessThan(2_500);
  });

  it("gives up after the timeout, and on a shell that isn't there", async () => {
    expect(await runShell("/bin/sh", ["-c", "sleep 30"], "END", 200)).toBeNull();
    expect(await runShell("/no/such/shell", [], "END", 1_000)).toBeNull();
  });

  it("reads PATH through a shell with noisy startup output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-shell-"));
    try {
      const shell = join(dir, "shell");
      writeFileSync(shell, '#!/bin/sh\necho "welcome"\nPATH=/from/shell:/usr/bin\nexport PATH\neval "$2"\n', { mode: 0o755 });
      const env: NodeJS.ProcessEnv = { SHELL: shell, PATH: "/usr/bin:/bin" };
      await fixMacPath({ platform: "darwin", env, homedir: HOME });
      expect(env["PATH"]).toBe("/from/shell:/usr/bin:/bin");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
