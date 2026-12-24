import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatEvent } from "@shared/chat";
import { ChatChannels, ChatSearchChannel } from "@shared/chat";
import { AgentRegistry } from "../agents/registry";
import { runAgent } from "../agents/runAgent";
import type { ClaudeCommand } from "../agents/exec";
import { fakeClaude, tempDir } from "../agents/testkit";
import { MEMORY, openDatabase, migrate, schemaVersion } from "../store/db";
import { migrations } from "../store/migrations";
import {
  CHAT_TOOLS,
  chatRepo,
  createChatService,
  describeChatTool,
  isMissingSession,
  registerChatIpc,
  titleFrom,
  previewOf,
  transcriptPreamble,
  type ChatService,
} from "./index";

const fx = (name: string): string => join(__dirname, "fixtures", name);
const S1 = "00000000-0000-4000-8000-0000000000c1";
const S2 = "00000000-0000-4000-8000-0000000000c2";

interface Rig {
  svc: ChatService;
  events: ChatEvent[];
  dir: string;
  db: DatabaseSync;
  registry: AgentRegistry;
  /** The {argv, stdin} each claude run recorded, in order. */
  records(): { argv: string[]; stdin: string }[];
  cwds: string[];
}

const open: DatabaseSync[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

/** A chat service on the fake claude. `runs` gives each successive run's fake-claude env. */
function rig(runs: Record<string, string>[]): Rig {
  const dir = tempDir();
  const db = openDatabase(MEMORY);
  open.push(db);
  const events: ChatEvent[] = [];
  const cwds: string[] = [];
  let i = 0;
  // The real runAgent, wrapped to see the cwd each run gets.
  const registry = new AgentRegistry({
    run: (opts) => {
      cwds.push(opts.cwd);
      return runAgent(opts);
    },
  });
  const claude = async (): Promise<ClaudeCommand> => {
    const env = runs[Math.min(i, runs.length - 1)]!;
    const n = i++;
    return fakeClaude({ ...env, FAKE_CLAUDE_RECORD: join(dir, `record-${n}.json`) });
  };
  const svc = createChatService({
    db,
    registry,
    claude,
    cwd: join(dir, "userData", "chat"),
    logsDir: join(dir, "logs"),
    emit: (e) => events.push(e),
  });
  return {
    svc,
    events,
    dir,
    db,
    registry,
    cwds,
    records: () =>
      readdirSync(dir)
        .filter((f) => f.startsWith("record-"))
        .sort()
        .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8"))),
  };
}

const flagValue = (argv: string[], flag: string): string | undefined => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

const waitFor = async (cond: () => boolean, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("chat helpers", () => {
  it("titles from the first ~6 words", () => {
    expect(titleFrom("How do hermit crabs pick their new shells in the wild?")).toBe("How do hermit crabs pick their…");
    expect(titleFrom("## Short one")).toBe("Short one");
    expect(titleFrom("   ")).toBe("New chat");
  });
  it("previews as plain text without Markdown", () => {
    expect(previewOf("Only one check failed: the **Unity editor** isn't `found`.")).toBe(
      "Only one check failed: the Unity editor isn't found.",
    );
    expect(previewOf("## Plan\n\n- Read [the docs](https://x.y/z)\n- Run _tests_\n1. Ship ~~it~~")).toBe(
      "Plan Read the docs Run tests Ship it",
    );
    expect(previewOf("> quoted\n```ts\nconst a_b = 2 * 3 * 4;\n```")).toBe("quoted const a_b = 2 * 3 * 4;");
    expect(previewOf("snake_case_name and 5 * 6")).toBe("snake_case_name and 5 * 6");
  });
  it("recognises claude's missing-session message", () => {
    expect(isMissingSession(`No conversation found with session ID: ${S1}`)).toBe(true);
    expect(isMissingSession("Rate limited")).toBe(false);
  });
  it("describes web tool use plainly", () => {
    expect(describeChatTool("WebSearch", { query: "crabs" })).toBe("Searching the web for “crabs”…");
    expect(describeChatTool("WebFetch", { url: "https://www.example.com/a" })).toBe("Reading example.com…");
  });
  it("builds a transcript preamble", () => {
    const t = transcriptPreamble([
      { id: 1, role: "user", text: "Hi", createdAt: "" },
      { id: 2, role: "assistant", text: "Hello", createdAt: "" },
    ]);
    expect(t).toContain("User: Hi");
    expect(t).toContain("Assistant: Hello");
  });
});

describe("chat service (fake claude)", () => {
  it("creates, sends, streams, and resumes with the stored session id", async () => {
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fx("reply.jsonl") }, { FAKE_CLAUDE_FIXTURE: fx("again.jsonl") }]);
    const chat = await r.svc.create();
    expect(chat.title).toBe("New chat");
    expect(chat.messages).toEqual([]);

    const reply = await r.svc.send(chat.id, "Where do crabs live in tide pools?");
    expect(reply.role).toBe("assistant");
    expect(reply.text).toBe("Let me look that up.\n\n**Crabs** live there.");
    expect(reply.costUsd).toBe(0.02);

    const deltas = r.events.filter((e) => e.kind === "delta").map((e) => (e as { text: string }).text);
    expect(deltas.join("")).toBe(reply.text); // streamed once, not twice
    expect(deltas.length).toBeGreaterThan(2);
    expect(r.events).toContainEqual({ chatId: chat.id, kind: "activity", text: "Searching the web for “tide pool crabs”…" });
    expect(r.events.at(-1)).toEqual({ chatId: chat.id, kind: "done", message: reply });

    const after = r.svc.get(chat.id);
    expect(after.title).toBe("Where do crabs live in tide…");
    expect(after.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(r.svc.repo.record(chat.id)!.sessionId).toBe(S1);

    const second = await r.svc.send(chat.id, "And again?");
    expect(second.text).toBe("Again.");
    const [first, again] = r.records();
    expect(first!.argv).not.toContain("--resume");
    expect(first!.stdin).toBe("Where do crabs live in tide pools?");
    expect(flagValue(again!.argv, "--resume")).toBe(S1);
    expect(again!.stdin).toBe("And again?");
    expect(r.svc.list()[0]!.preview).toBe("Again.");
  }, 20_000);

  it("runs in the neutral folder with only the web tools, no MCP and no prompts", async () => {
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fx("again.jsonl") }]);
    const chat = await r.svc.create();
    await r.svc.send(chat.id, "hi");
    const neutral = join(r.dir, "userData", "chat");
    expect(r.cwds).toEqual([neutral]);
    expect(existsSync(neutral)).toBe(true);
    expect(readdirSync(neutral)).toEqual([]); // nothing of ours in it, so no CLAUDE.md can leak in
    const { argv } = r.records()[0]!;
    expect(flagValue(argv, "--tools")).toBe(CHAT_TOOLS.join(","));
    expect(flagValue(argv, "--allowedTools")).toBe("WebSearch,WebFetch");
    expect(flagValue(argv, "--permission-mode")).toBe("dontAsk");
    expect(argv).toContain("--strict-mcp-config");
    expect(argv).not.toContain("--mcp-config");
    expect(argv).toContain("-p");
    expect(argv).toEqual(expect.arrayContaining(["--output-format", "stream-json", "--verbose"]));
    // The run counts toward the shared registry with a chat-<id>-<n> agent id.
    expect(r.registry.list().map((a) => a.id)).toEqual([`chat-${chat.id}-1`]);
  }, 20_000);

  it("prepends context to the first prompt and returns it on the chat", async () => {
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fx("again.jsonl") }, { FAKE_CLAUDE_FIXTURE: fx("again.jsonl") }]);
    const chat = await r.svc.create("Why won't Unity open?", { context: "Unity 6000.2 not found at C:\\Unity" });
    expect(chat.context).toBe("Unity 6000.2 not found at C:\\Unity");
    expect(chat.messages.map((m) => m.text)).toEqual(["Why won't Unity open?"]);
    await waitFor(() => r.events.some((e) => e.kind === "done"));
    const { stdin } = r.records()[0]!;
    expect(stdin).toContain("Unity 6000.2 not found at C:\\Unity");
    expect(stdin.endsWith("Why won't Unity open?")).toBe(true);
    await r.svc.send(chat.id, "Thanks");
    expect(r.records()[1]!.stdin).toBe("Thanks"); // only the first prompt
  }, 20_000);

  it("stop cancels the run and saves the partial reply", async () => {
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fx("hang.jsonl"), FAKE_CLAUDE_HANG: "1" }]);
    const chat = await r.svc.create();
    const pending = r.svc.send(chat.id, "Tell me a long story");
    await waitFor(() => r.events.some((e) => e.kind === "delta"));
    expect(r.svc.busy(chat.id)).toBe(true);
    r.svc.stop(chat.id);
    const msg = await pending;
    expect(msg.text).toBe("Partial answer\n\n(stopped)");
    expect(r.svc.get(chat.id).messages.at(-1)!.text).toBe("Partial answer\n\n(stopped)");
    expect(r.registry.list()[0]!.status).toBe("cancelled");
    expect(r.svc.busy(chat.id)).toBe(false);
  }, 20_000);

  it("falls back to a transcript when the stored session is gone", async () => {
    const r = rig([
      { FAKE_CLAUDE_FIXTURE: fx("again.jsonl") },
      { FAKE_CLAUDE_FIXTURE: fx("missing.jsonl"), FAKE_CLAUDE_EXIT: "1" },
      { FAKE_CLAUDE_FIXTURE: fx("fresh.jsonl") },
    ]);
    const chat = await r.svc.create();
    await r.svc.send(chat.id, "First question");
    const msg = await r.svc.send(chat.id, "Second question");
    expect(msg.text).toBe("Picked up.");
    const [, resumed, fresh] = r.records();
    expect(flagValue(resumed!.argv, "--resume")).toBe(S1);
    expect(fresh!.argv).not.toContain("--resume");
    expect(fresh!.stdin).toContain("User: First question");
    expect(fresh!.stdin).toContain("Assistant: Again.");
    expect(fresh!.stdin.endsWith("Second question")).toBe(true);
    expect(r.svc.repo.record(chat.id)!.sessionId).toBe(S2);
    expect(r.events.some((e) => e.kind === "error")).toBe(false);
  }, 20_000);

  it("reports other failures as an error event", async () => {
    const r = rig([{ FAKE_CLAUDE_EXIT: "2" }]);
    const chat = await r.svc.create();
    await expect(r.svc.send(chat.id, "hi")).rejects.toThrow();
    expect(r.events.some((e) => e.kind === "error")).toBe(true);
    expect(r.svc.busy(chat.id)).toBe(false);
  }, 20_000);

  it("renames, searches and deletes (cascading to messages)", async () => {
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fx("again.jsonl") }]);
    const a = await r.svc.create(undefined, { title: "Crab facts" });
    const b = await r.svc.create();
    r.svc.repo.addMessage(b.id, "user", "Something about lighthouses");
    expect(r.svc.rename(a.id, "  Crab   facts 2 ").title).toBe("Crab facts 2");
    expect(() => r.svc.rename(a.id, " ")).toThrow();
    expect(r.svc.search("crab").map((c) => c.id)).toEqual([a.id]);
    expect(r.svc.search("LIGHTHOUSE").map((c) => c.id)).toEqual([b.id]);
    expect(r.svc.search("100%")).toEqual([]);
    expect(r.svc.list().map((c) => c.id)).toEqual([b.id, a.id]); // newest activity first

    expect(r.svc.delete(b.id)).toBe(true);
    const left = r.db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id = ?").get(b.id) as { n: number };
    expect(left.n).toBe(0);
    expect(() => r.svc.get(b.id)).toThrow();
    expect(r.svc.delete(b.id)).toBe(false);
  });

  it("registers every chat channel", async () => {
    const r = rig([{ FAKE_CLAUDE_FIXTURE: fx("again.jsonl") }]);
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    registerChatIpc({ handle: (c, l) => handlers.set(c, l) }, r.svc);
    const expected = [...Object.values(ChatChannels).filter((c) => c !== ChatChannels.event), ChatSearchChannel];
    expect([...handlers.keys()].sort()).toEqual(expected.sort());
    const chat = (await handlers.get(ChatChannels.create)!(null, undefined, { title: "x" })) as { id: string };
    expect(() => handlers.get(ChatChannels.get)!(null, 42)).toThrow();
    expect((handlers.get(ChatChannels.list)!(null) as unknown[]).length).toBe(1);
    expect(handlers.get(ChatChannels.delete)!(null, chat.id)).toBe(true);
  });
});

describe("migration v4", () => {
  it("applies on an existing v3 database and keeps its data", () => {
    const db = new DatabaseSync(MEMORY);
    open.push(db);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
    for (const m of migrations.slice(0, 3)) db.exec(m);
    db.prepare("INSERT INTO schema_version (version) VALUES (3)").run();
    db.prepare("INSERT INTO projects (id, name, path, engine, added_at) VALUES ('p1', 'Tide', 'D:\\t', 'unity', 'now')").run();
    expect(schemaVersion(db)).toBe(3);

    expect(migrate(db)).toBe(migrations.length);
    expect(migrations.length).toBeGreaterThanOrEqual(4);
    expect((db.prepare("SELECT name FROM projects").get() as { name: string }).name).toBe("Tide");
    const repo = chatRepo(db);
    const c = repo.create({ context: "ctx" });
    repo.addMessage(c.id, "user", "hi");
    expect(repo.get(c.id)).toMatchObject({ title: "New chat", context: "ctx", preview: "hi" });
    repo.delete(c.id);
    expect((db.prepare("SELECT COUNT(*) AS n FROM chat_messages").get() as { n: number }).n).toBe(0);
  });
});

describe("usage tags (usage-data)", () => {
  it("tags a chat run with its kind, chat id and title once the session starts", async () => {
    const { setUsageTagSink } = await import("../usage/tags");
    const tags: import("@shared/wave8").UsageRunTag[] = [];
    const restore = setUsageTagSink((t) => tags.push(t));
    try {
      const r = rig([{ FAKE_CLAUDE_FIXTURE: fx("reply.jsonl") }]);
      const chat = await r.svc.create();
      await r.svc.send(chat.id, "Where do crabs live in tide pools?");
      expect(tags).toHaveLength(1);
      expect(tags[0]).toMatchObject({ sessionId: S1, kind: "chat", chatKey: chat.id });
      expect(tags[0]!.projectId).toBeUndefined();
    } finally {
      restore();
    }
  }, 20_000);
});
