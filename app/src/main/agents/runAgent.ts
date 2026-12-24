import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentEvent, AgentUsage } from "@shared/ipc";
import { killTree, type ClaudeCommand } from "./exec";
import { LineSplitter, parseLine } from "./parser";
import { ownTree, TREE_SPAWN } from "./processTree";
import { recordUsageTag, type UsageTagInfo } from "../usage/tags";
import { applyLowPriority } from "../engines/unity/lightLoad"; // unity-light

export type PermissionMode = "acceptEdits" | "auto" | "bypassPermissions" | "manual" | "dontAsk" | "plan";

export interface RunAgentOptions {
  claude: ClaudeCommand;
  /** Sent on stdin, so long prompts don't hit Windows' command-line limit or need quoting. */
  prompt: string;
  cwd: string;
  /** Directory for the per-run JSONL transcript. */
  logsDir: string;
  runId?: string;
  model?: string;
  permissionMode?: PermissionMode;
  /** Start a new session with this UUID. Mutually exclusive with `resume`. */
  sessionId?: string;
  /** Resume an existing session by id. */
  resume?: string;
  appendSystemPrompt?: string;
  /** Only use MCP servers from `mcpConfig` (none if it's empty). Workers get no MCP. */
  strictMcpConfig?: boolean;
  mcpConfig?: string[];
  /** Usage tracking: why Greenlight started this run. Recorded once the session id is known (never if it fails before init). */
  usageTag?: UsageTagInfo;
}

export interface AgentExit {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  cancelled: boolean;
  /** Set when the process couldn't be started (e.g. ENOENT). */
  error?: string;
  sessionId?: string;
  isError: boolean;
  result?: string;
  costUsd?: number;
  usage?: AgentUsage;
  transcriptPath: string;
}

export interface AgentHandle {
  readonly runId: string;
  readonly transcriptPath: string;
  /** Session id, once `system/init` has arrived. */
  readonly sessionId: string | undefined;
  /** Every event so far, in order. */
  readonly events: readonly AgentEvent[];
  /** Listen for events. Returns an unsubscribe function. */
  onEvent(listener: (e: AgentEvent) => void): () => void;
  /** Async iteration over all events (past and future) until the run ends. */
  [Symbol.asyncIterator](): AsyncIterator<AgentEvent>;
  readonly done: Promise<AgentExit>;
  cancel(): void;
}

export function buildArgs(opts: Omit<RunAgentOptions, "claude" | "prompt" | "cwd" | "logsDir">): string[] {
  if (opts.sessionId && opts.resume) throw new Error("runAgent: pass sessionId or resume, not both");
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  if (opts.model) args.push("--model", opts.model);
  if (opts.permissionMode) args.push("--permission-mode", opts.permissionMode);
  if (opts.sessionId) args.push("--session-id", opts.sessionId);
  if (opts.resume) args.push("--resume", opts.resume);
  if (opts.appendSystemPrompt) args.push("--append-system-prompt", opts.appendSystemPrompt);
  if (opts.strictMcpConfig) args.push("--strict-mcp-config");
  // Variadic flag: keep it last so it can't swallow anything after it.
  if (opts.mcpConfig && opts.mcpConfig.length > 0) args.push("--mcp-config", ...opts.mcpConfig);
  return args;
}

export function runAgent(opts: RunAgentOptions): AgentHandle {
  const args = buildArgs(opts);
  const runId = opts.runId ?? randomUUID();
  mkdirSync(opts.logsDir, { recursive: true });
  const transcriptPath = join(opts.logsDir, `${runId}.jsonl`);
  const transcript = createWriteStream(transcriptPath, { flags: "a" });

  const events: AgentEvent[] = [];
  const listeners = new Set<(e: AgentEvent) => void>();
  const waiters = new Set<() => void>();
  let sessionId: string | undefined = opts.sessionId ?? opts.resume;
  let finalResult: Extract<AgentEvent, { kind: "result" }> | undefined;
  let cancelled = false;
  let finished = false;
  let tagged = false;
  const tag = (id: string | undefined): void => {
    if (tagged || !id || !opts.usageTag) return;
    tagged = true;
    recordUsageTag(opts.usageTag, id);
  };

  const emit = (e: AgentEvent): void => {
    if (e.kind === "init") {
      sessionId = e.sessionId;
      tag(e.sessionId);
    }
    if (e.kind === "result") {
      finalResult = e;
      if (e.sessionId) sessionId = e.sessionId;
      tag(e.sessionId);
    }
    events.push(e);
    for (const l of listeners) l(e);
    for (const w of waiters) w();
  };

  const child = spawn(opts.claude.path, [...(opts.claude.prefixArgs ?? []), ...args], {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.claude.env },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    ...TREE_SPAWN,
  });
  ownTree(child);
  applyLowPriority(child.pid); // unity-light: below-normal priority unless Settings > Unity turns it off (Windows and Mac)

  child.stdin.on("error", () => {}); // EPIPE if claude exits before reading the prompt.
  child.stdin.end(opts.prompt, "utf8");

  const out = new LineSplitter();
  const onLine = (line: string): void => {
    transcript.write(line + "\n");
    for (const e of parseLine(line)) emit(e);
  };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => out.push(chunk).forEach(onLine));

  const err = new LineSplitter();
  const onErrLine = (line: string): void => {
    transcript.write(JSON.stringify({ type: "greenlight_stderr", text: line }) + "\n");
    emit({ kind: "stderr", text: line });
  };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => err.push(chunk).forEach(onErrLine));

  const done = new Promise<AgentExit>((resolve) => {
    let spawnError: string | undefined;
    child.on("error", (e) => {
      spawnError = e.message;
      // 'close' still fires after a spawn error in current Node; guard anyway.
      setTimeout(() => finish(null, null), 50);
    });
    child.on("close", (code, signal) => finish(code, signal));

    function finish(code: number | null, signal: NodeJS.Signals | null): void {
      if (finished) return;
      finished = true;
      out.flush().forEach(onLine);
      err.flush().forEach(onErrLine);
      for (const w of waiters) w();
      const exit: AgentExit = {
        exitCode: code,
        signal,
        cancelled,
        error: spawnError,
        sessionId,
        isError: cancelled || spawnError !== undefined || code !== 0 || finalResult?.isError === true,
        result: finalResult?.result,
        costUsd: finalResult?.costUsd,
        usage: finalResult?.usage,
        transcriptPath,
      };
      transcript.end(() => resolve(exit));
    }
  });

  return {
    runId,
    transcriptPath,
    get sessionId() {
      return sessionId;
    },
    events,
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    [Symbol.asyncIterator]() {
      let i = 0;
      return {
        next: () =>
          new Promise<IteratorResult<AgentEvent>>((resolve) => {
            const tryNext = (): boolean => {
              if (i < events.length) {
                resolve({ value: events[i++]!, done: false });
                return true;
              }
              if (finished) {
                resolve({ value: undefined, done: true });
                return true;
              }
              return false;
            };
            if (tryNext()) return;
            const w = (): void => {
              if (tryNext()) waiters.delete(w);
            };
            waiters.add(w);
          }),
      };
    },
    done,
    cancel() {
      if (finished || cancelled) return;
      cancelled = true;
      killTree(child.pid, () => child.kill());
    },
  };
}
