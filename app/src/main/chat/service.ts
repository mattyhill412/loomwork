// The general Chat: one Claude Code session per chat, in a neutral empty folder, with only the web tools.
// It isn't the commander or a worker and never sees a project. Runs go through the shared AgentRegistry,
// so chat replies count toward the same limit as every other Claude Code process the app starts.
import { mkdirSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { Chat, ChatCreateOptions, ChatEvent, ChatMessage, ChatSummary } from "@shared/chat";
import type { AgentEvent } from "@shared/ipc";
import type { ClaudeCommand } from "../agents/exec";
import type { AgentRegistry } from "../agents/registry";
import type { AgentExit } from "../agents/runAgent";
import { chatRepo, DEFAULT_TITLE, titleFrom, type ChatRepo, type Clock } from "./repo";
import { PRODUCT_NAME } from "@shared/wave14";

/** The only tools a chat may use. */
export const CHAT_TOOLS = ["WebSearch", "WebFetch"] as const;
/** How many earlier messages go into the transcript when a session has to be rebuilt. */
export const TRANSCRIPT_MESSAGES = 20;
export const STOPPED_MARK = "(stopped)";

/**
 * Extra flags for a chat run. They go before runAgent's own flags (via ClaudeCommand.prefixArgs), since runAgent
 * has no option for them: the tool list is restricted to the web tools, the same tools are pre-approved (so
 * `dontAsk` never has to refuse them), and partial messages are on so the reply streams in as it's written.
 */
export const CHAT_FLAGS: readonly string[] = [
  "--tools",
  CHAT_TOOLS.join(","),
  "--allowedTools",
  CHAT_TOOLS.join(","),
  "--include-partial-messages",
];

const SYSTEM_PROMPT =
  `You are a helpful general assistant inside ${PRODUCT_NAME}'s Chat. Answer questions and help with research. ` +
  "You have no project or files here; you can only search and read the web. Reply in Markdown.";

export interface ChatServiceDeps {
  db: DatabaseSync;
  registry: AgentRegistry;
  /** Finds the user's own claude. */
  claude: () => Promise<ClaudeCommand>;
  /** The neutral working directory (`<userData>/chat`). Created if missing; nothing is ever written into it by us. */
  cwd: string;
  logsDir: string;
  /** Pushes a ChatEvent to the renderer(s). */
  emit: (e: ChatEvent) => void;
  now?: Clock;
}

export interface ChatService {
  list(): ChatSummary[];
  search(query: string): ChatSummary[];
  get(id: string): Chat;
  create(firstMessage?: string, opts?: ChatCreateOptions): Promise<Chat>;
  send(id: string, text: string): Promise<ChatMessage>;
  stop(id: string): void;
  rename(id: string, title: string): ChatSummary;
  delete(id: string): boolean;
  /** True while a reply is being written for this chat. */
  busy(id: string): boolean;
  readonly repo: ChatRepo;
}

/** claude's message when `--resume` points at a session it no longer has. */
export function isMissingSession(text: string): boolean {
  return /no conversation found|session[^\n]{0,80}(not found|does not exist|doesn't exist|no longer exists)/i.test(text);
}

/** A short activity line for a tool call ("Searching the web for “x”…"). */
export function describeChatTool(name: string, input: unknown): string {
  const field = (k: string): string | undefined => {
    const v = input && typeof input === "object" ? (input as Record<string, unknown>)[k] : undefined;
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  if (name === "WebSearch") {
    const q = field("query");
    return q ? `Searching the web for “${q.length > 60 ? `${q.slice(0, 59)}…` : q}”…` : "Searching the web…";
  }
  if (name === "WebFetch") {
    const url = field("url");
    let host: string | undefined;
    try {
      host = url ? new URL(url).hostname.replace(/^www\./, "") : undefined;
    } catch {
      host = undefined;
    }
    return host ? `Reading ${host}…` : "Reading a web page…";
  }
  return "Working…";
}

/** The earlier conversation as plain text, for starting a fresh session that picks up where the old one stopped. */
export function transcriptPreamble(messages: ChatMessage[]): string {
  if (messages.length === 0) return "";
  const lines = messages.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text}`);
  return [
    "This continues an earlier conversation. Here are the most recent messages:",
    "<transcript>",
    lines.join("\n\n"),
    "</transcript>",
    "",
    "Carry on from there. The user's new message:",
    "",
  ].join("\n");
}

function backgroundPrompt(context: string, text: string): string {
  return [`Background (from ${PRODUCT_NAME}, not typed by the user):`, "<background>", context, "</background>", "", text].join("\n");
}

class NotFound extends Error {
  constructor() {
    super("That chat doesn't exist any more.");
  }
}

interface Active {
  agentId: string;
  stopped: boolean;
}

/** Folds stream events into the reply text, emitting deltas once per piece of text. */
class ReplyBuilder {
  text = "";
  /** Partial-message text not yet matched by its full assistant message. */
  private pending = "";
  private newBlock = true;
  constructor(private readonly delta: (t: string) => void) {}

  private push(t: string): void {
    if (!t) return;
    let out = t;
    if (this.newBlock && this.text) out = `\n\n${t}`;
    this.newBlock = false;
    this.text += out;
    this.delta(out);
  }

  /** A stream_event from --include-partial-messages. */
  partial(raw: Record<string, unknown>): void {
    const ev = raw["event"] as Record<string, unknown> | undefined;
    if (!ev || typeof ev !== "object") return;
    if (ev["type"] === "content_block_start") {
      const block = ev["content_block"] as Record<string, unknown> | undefined;
      if (block?.["type"] === "text") this.newBlock = true;
      return;
    }
    if (ev["type"] === "content_block_delta") {
      const d = ev["delta"] as Record<string, unknown> | undefined;
      if (d?.["type"] === "text_delta" && typeof d["text"] === "string") {
        this.pending += d["text"];
        this.push(d["text"]);
      }
    }
  }

  /** A full text block. Skipped when its partials already streamed. */
  full(t: string): void {
    if (this.pending && this.pending.startsWith(t)) {
      this.pending = this.pending.slice(t.length);
      return;
    }
    this.pending = "";
    this.newBlock = true;
    this.push(t);
  }
}

export function createChatService(deps: ChatServiceDeps): ChatService {
  const repo = chatRepo(deps.db, deps.now);
  const active = new Map<string, Active>();
  const runCount = new Map<string, number>();
  mkdirSync(deps.cwd, { recursive: true });

  const mustGet = (id: string): Chat => {
    const c = repo.get(id);
    if (!c) throw new NotFound();
    return c;
  };

  /** One claude run. Resolves with its exit (or null if it was cancelled while queued). */
  async function runOnce(
    chatId: string,
    prompt: string,
    resume: string | undefined,
    reply: ReplyBuilder,
    act: Active,
  ): Promise<{ exit: AgentExit | null; errorText: string }> {
    const base = await deps.claude();
    const claude: ClaudeCommand = { ...base, prefixArgs: [...(base.prefixArgs ?? []), ...CHAT_FLAGS] };
    const n = (runCount.get(chatId) ?? 0) + 1;
    runCount.set(chatId, n);
    const agentId = `chat-${chatId}-${n}`;
    act.agentId = agentId;
    let errorText = "";
    const onEvent = (e: AgentEvent): void => {
      if (e.kind === "init" && e.sessionId) repo.setSession(chatId, e.sessionId);
      else if (e.kind === "text") reply.full(e.text);
      else if (e.kind === "tool_use") deps.emit({ chatId, kind: "activity", text: describeChatTool(e.name, e.input) });
      else if (e.kind === "stderr") errorText += `${e.text}\n`;
      else if (e.kind === "result" && e.isError && e.result) errorText += `${e.result}\n`;
      else if (e.kind === "unknown" && e.raw && typeof e.raw === "object") {
        const raw = e.raw as Record<string, unknown>;
        if (raw["type"] === "stream_event") reply.partial(raw);
      }
    };
    const off = deps.registry.onEvent(({ agentId: id, event }) => {
      if (id === agentId) onEvent(event);
    });
    try {
      if (act.stopped) return { exit: null, errorText };
      const q = deps.registry.start(agentId, {
        claude,
        prompt,
        cwd: deps.cwd,
        logsDir: deps.logsDir,
        runId: agentId,
        permissionMode: "dontAsk",
        strictMcpConfig: true,
        appendSystemPrompt: SYSTEM_PROMPT,
        ...(resume ? { resume } : {}),
        usageTag: { kind: "chat", chatKey: chatId, label: repo.get(chatId)?.title ?? "Chat" },
      });
      const exit = await q.done;
      if ("queued" in exit) return { exit: null, errorText };
      if (exit.sessionId) repo.setSession(chatId, exit.sessionId);
      if (exit.error) errorText += `${exit.error}\n`;
      return { exit, errorText };
    } finally {
      off();
    }
  }

  async function reply(chatId: string, text: string): Promise<ChatMessage> {
    const act: Active = { agentId: "", stopped: false };
    active.set(chatId, act);
    try {
      const rec = repo.record(chatId);
      if (!rec) throw new NotFound();
      const history = repo.messages(chatId); // includes the new user message, last
      const earlier = history.slice(0, -1);
      const isFirst = earlier.length === 0;
      const builder = new ReplyBuilder((t) => deps.emit({ chatId, kind: "delta", text: t }));

      let prompt: string;
      if (rec.sessionId) prompt = text;
      else if (isFirst) prompt = rec.context ? backgroundPrompt(rec.context, text) : text;
      else prompt = transcriptPreamble(earlier.slice(-TRANSCRIPT_MESSAGES)) + text; // a session was never stored

      let { exit, errorText } = await runOnce(chatId, prompt, rec.sessionId ?? undefined, builder, act);

      // The stored session is gone: start a fresh one from the recent messages and carry on.
      if (exit && rec.sessionId && exit.isError && !act.stopped && !builder.text && isMissingSession(errorText)) {
        repo.setSession(chatId, null);
        const fresh = transcriptPreamble(earlier.slice(-TRANSCRIPT_MESSAGES)) + text;
        ({ exit, errorText } = await runOnce(chatId, fresh, undefined, builder, act));
      }

      if (!repo.record(chatId)) throw new NotFound(); // deleted while replying
      const stopped = act.stopped || exit === null || exit.cancelled;
      if (!stopped && exit && exit.isError) {
        const why = errorText.trim().split(/\r?\n/).filter(Boolean).pop() ?? "Your Claude stopped unexpectedly.";
        throw new Error(why);
      }
      let body = builder.text.trim();
      if (!body && exit?.result && !stopped) body = exit.result.trim();
      if (stopped) body = body ? `${body}\n\n${STOPPED_MARK}` : STOPPED_MARK;
      const message = repo.addMessage(chatId, "assistant", body, exit?.costUsd);
      const after = repo.record(chatId);
      if (after && after.title === DEFAULT_TITLE) {
        const first = repo.messages(chatId).find((m) => m.role === "user");
        if (first) repo.rename(chatId, titleFrom(first.text));
      }
      deps.emit({ chatId, kind: "done", message });
      return message;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      deps.emit({ chatId, kind: "error", error });
      throw err;
    } finally {
      active.delete(chatId);
    }
  }

  function send(id: string, text: string): Promise<ChatMessage> {
    const t = text.trim();
    if (!t) return Promise.reject(new Error("Type a message first."));
    if (!repo.record(id)) return Promise.reject(new NotFound());
    if (active.has(id)) return Promise.reject(new Error("Your Claude is still replying. Wait, or press Stop."));
    repo.addMessage(id, "user", t);
    return reply(id, t);
  }

  return {
    repo,
    list: () => repo.list(),
    search: (q) => repo.search(q),
    get: mustGet,
    async create(firstMessage, opts = {}) {
      const rec = repo.create({ title: opts.title, context: opts.context });
      const t = firstMessage?.trim();
      if (t) {
        repo.addMessage(rec.id, "user", t);
        // The reply streams via ChatEvents; create() returns as soon as the message is stored.
        reply(rec.id, t).catch(() => {});
      }
      return mustGet(rec.id);
    },
    send,
    stop(id) {
      const act = active.get(id);
      if (!act) return;
      act.stopped = true;
      if (act.agentId) deps.registry.cancel(act.agentId);
    },
    rename(id, title) {
      const t = title.replace(/\s+/g, " ").trim();
      if (!t) throw new Error("A chat needs a name.");
      if (!repo.rename(id, t.slice(0, 120))) throw new NotFound();
      return repo.summary(id)!;
    },
    delete(id) {
      if (active.has(id)) this.stop(id);
      return repo.delete(id);
    },
    busy: (id) => active.has(id),
  };
}
