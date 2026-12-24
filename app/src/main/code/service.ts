// The Code view's main-process side: list files, read one, and ask the user's Claude to explain one (read-only).
import type { AgentEvent } from "@shared/ipc";
import type { CodeApi, CodeExplanation } from "@shared/wave6";
import type { ClaudeCommand } from "../agents/exec";
import type { AgentRegistry } from "../agents/registry";
import { explainAgentFailure } from "../onboarding/explain";
import {
  EXPLAIN_FLAGS,
  EXPLAIN_MODEL,
  EXPLAIN_SYSTEM_PROMPT,
  explainCache,
  explainPrompt,
  lineCountOf,
  parseExplanation,
  type CacheKeyParts,
} from "./explain";
import { readText, resolveCodePath } from "./file";
import { walkCode } from "./tree";
import { PRODUCT_NAME } from "@shared/wave14";
import { terminalName } from "@shared/wave16";

export interface CodeServiceDeps {
  getProject(id: string): { path: string } | null | undefined;
  registry: AgentRegistry;
  /** Finds the user's own claude. Throws a plain message when it isn't installed. */
  claude: () => Promise<ClaudeCommand>;
  /** `<userData>/code-explain`. */
  cacheDir: string;
  logsDir: string;
  fileLimit?: number;
  now?: () => Date;
}

export interface CodeService extends CodeApi {
  /** How many explain runs have started (for tests and diagnostics). */
  readonly runs: number;
}

/** A failed explain run, in plain English. */
export function explainErrorMessage(input: { stderr: string; result?: string; exitCode: number | null; spawnError?: string }, platform: string = process.platform): string {
  const f = explainAgentFailure(input, platform);
  if (f.kind === "not-signed-in") return `Your Claude isn't signed in. Open ${terminalName(platform)}, run claude and sign in, then try Explain again.`;
  if (f.kind === "not-found") return `${PRODUCT_NAME} couldn't start Claude Code. Check that it's installed, then try again.`;
  if (f.kind === "network") return "Your Claude couldn't reach the internet. Check your connection, then try again.";
  if (f.kind === "outdated") return `Your Claude Code may be out of date. Run claude update in ${terminalName(platform)}, then try again.`;
  if (f.kind === "unknown") return "Your Claude couldn't explain this file. Try again in a moment.";
  return f.message;
}

export function createCodeService(deps: CodeServiceDeps): CodeService {
  const cache = explainCache(deps.cacheDir);
  const inFlight = new Map<string, Promise<CodeExplanation>>();
  let runs = 0;
  const now = deps.now ?? (() => new Date());

  const rootOf = (projectId: string): string => {
    const p = deps.getProject(projectId);
    if (!p) throw new Error(`That project isn't in ${PRODUCT_NAME} any more.`);
    return p.path;
  };

  async function runExplain(projectId: string, root: string, rel: string, lineCount: number): Promise<CodeExplanation> {
    const base = await deps.claude();
    const claude: ClaudeCommand = { ...base, prefixArgs: [...(base.prefixArgs ?? []), ...EXPLAIN_FLAGS] };
    runs++;
    const agentId = `code-explain-${Date.now().toString(36)}-${runs}`;
    let text = "";
    let stderr = "";
    let resultText: string | undefined;
    const off = deps.registry.onEvent(({ agentId: id, event }: { agentId: string; event: AgentEvent }) => {
      if (id !== agentId) return;
      if (event.kind === "text") text += event.text;
      else if (event.kind === "stderr") stderr += `${event.text}\n`;
      else if (event.kind === "result" && event.result) resultText = event.result;
    });
    try {
      const q = deps.registry.start(agentId, {
        claude,
        prompt: explainPrompt(rel, lineCount),
        cwd: root,
        logsDir: deps.logsDir,
        runId: agentId,
        model: EXPLAIN_MODEL,
        permissionMode: "dontAsk",
        strictMcpConfig: true,
        appendSystemPrompt: EXPLAIN_SYSTEM_PROMPT,
        usageTag: { kind: "explain", projectId, label: `Explain ${rel}` },
      });
      const exit = await q.done;
      if ("queued" in exit || exit.cancelled) throw new Error("The explanation was stopped.");
      if (exit.isError) {
        throw new Error(explainErrorMessage({ stderr, result: exit.result ?? resultText, exitCode: exit.exitCode, spawnError: exit.error }));
      }
      const reply = exit.result ?? resultText ?? text;
      return { ...parseExplanation(reply, rel, lineCount), explainedAt: now().toISOString() };
    } finally {
      off();
    }
  }

  return {
    get runs() {
      return runs;
    },

    async codeTree(projectId) {
      const { files, truncated } = await walkCode(rootOf(projectId), deps.fileLimit);
      return { projectId, files, truncated };
    },

    async codeFile(projectId, relPath) {
      const { rel, abs, language } = await resolveCodePath(rootOf(projectId), relPath);
      const r = await readText(abs);
      const explanation = await cache.get(projectId, { path: rel, mtimeMs: r.mtimeMs, size: r.size });
      return { path: rel, language, text: r.text, truncated: r.truncated, ...(explanation ? { explanation } : {}) };
    },

    async codeExplain(projectId, relPath) {
      const root = rootOf(projectId);
      const { rel, abs } = await resolveCodePath(root, relPath);
      const r = await readText(abs);
      const key: CacheKeyParts = { path: rel, mtimeMs: r.mtimeMs, size: r.size };
      const hit = await cache.get(projectId, key);
      if (hit) return hit;
      const flightKey = `${projectId}\n${cache.fileFor(projectId, key)}`;
      const pending = inFlight.get(flightKey);
      if (pending) return pending;
      const p = (async () => {
        const e = await runExplain(projectId, root, rel, lineCountOf(r.text));
        await cache.put(projectId, key, e).catch(() => {}); // a full disk shouldn't lose the answer
        return { ...e, cached: false };
      })();
      inFlight.set(flightKey, p);
      try {
        return await p;
      } finally {
        inFlight.delete(flightKey);
      }
    },
  };
}
