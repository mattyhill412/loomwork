import { execFile, spawn } from "node:child_process";
import { pathPending } from "../paths/shellPath";
import { processTrees } from "./processTree";

/** How to start claude. In the app: { path: "...\claude.exe" }. In tests: node + the fake script. */
export interface ClaudeCommand {
  path: string;
  prefixArgs?: string[];
  env?: NodeJS.ProcessEnv;
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

/** Runs a short-lived command without a shell. Resolves (never rejects). */
export function execCapture(file: string, args: string[], opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<ExecResult> {
  const wait = pathPending(); // a Mac just after startup: PATH isn't complete yet
  if (wait) return wait.then(() => execCapture(file, args, opts));
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: opts.timeoutMs ?? 20_000, windowsHide: true, env: { ...process.env, ...opts.env }, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : null) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr), error: err ? err.message : undefined });
      },
    );
  });
}

export function runClaude(cmd: ClaudeCommand, args: string[], timeoutMs?: number): Promise<ExecResult> {
  return execCapture(cmd.path, [...(cmd.prefixArgs ?? []), ...args], { timeoutMs, env: cmd.env });
}

/** Kills a process and its children; claude's tool subprocesses would otherwise survive. Off Windows see processTree.ts. */
export function killTree(pid: number | undefined, fallback: () => void): void {
  if (pid === undefined) return fallback();
  if (process.platform === "win32") {
    const k = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    k.on("error", fallback);
  } else {
    processTrees.stop(pid);
  }
}
