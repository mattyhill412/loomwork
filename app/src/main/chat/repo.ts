// Storage for the general Chat (tables `chats` and `chat_messages`, migration v4).
import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Chat, ChatMessage, ChatSummary } from "@shared/chat";

export type Clock = () => Date;
type Row = Record<string, unknown>;

/** Title a chat has until its first reply names it. */
export const DEFAULT_TITLE = "New chat";
/** How long the list preview is, in characters. */
export const PREVIEW_LENGTH = 90;

export interface ChatRecord {
  id: string;
  title: string;
  sessionId: string | null;
  context: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Plain text from Markdown: keeps link and emphasis text; drops code ticks, headings, quotes and list markers. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(^|[^\w*])[*_](?=\S)([^*_\n]*?\S)[*_](?![\w*])/g, "$1$2")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1");
}

/** The first `max` characters of a message as plain text on one line, cut at a word. */
export function previewOf(text: string, max = PREVIEW_LENGTH): string {
  const flat = stripMarkdown(text).replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A title from the first user message: its first ~6 words, without Markdown punctuation. */
export function titleFrom(text: string, words = 6): string {
  const clean = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`~[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return DEFAULT_TITLE;
  const all = clean.split(" ");
  const title = all.slice(0, words).join(" ").replace(/[\s,.;:!?-]+$/, "");
  const capped = title.length > 60 ? `${title.slice(0, 59).trimEnd()}…` : title;
  return all.length > words ? `${capped}…` : capped;
}

const toMessage = (r: Row): ChatMessage => {
  const m: ChatMessage = {
    id: Number(r["id"]),
    role: r["role"] === "assistant" ? "assistant" : "user",
    text: String(r["text"] ?? ""),
    createdAt: String(r["created_at"]),
  };
  if (typeof r["cost_usd"] === "number") m.costUsd = r["cost_usd"];
  return m;
};

const toRecord = (r: Row): ChatRecord => ({
  id: String(r["id"]),
  title: String(r["title"]),
  sessionId: (r["session_id"] as string | null) ?? null,
  context: (r["context"] as string | null) ?? null,
  createdAt: String(r["created_at"]),
  updatedAt: String(r["updated_at"]),
});

const SUMMARY_SQL = `
  SELECT c.id, c.title, c.created_at, c.updated_at,
         (SELECT m.text FROM chat_messages m WHERE m.chat_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_text
  FROM chats c`;

const toSummary = (r: Row): ChatSummary => ({
  id: String(r["id"]),
  title: String(r["title"]),
  createdAt: String(r["created_at"]),
  updatedAt: String(r["updated_at"]),
  preview: previewOf(String(r["last_text"] ?? "")),
});

/** Escapes LIKE wildcards so a search for "50%" means the text "50%". */
const likeArg = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export type ChatRepo = ReturnType<typeof chatRepo>;

export function chatRepo(db: DatabaseSync, now: Clock = () => new Date()) {
  const stamp = (): string => now().toISOString();
  const touch = (id: string): void => {
    db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?").run(stamp(), id);
  };

  return {
    create(opts: { title?: string; context?: string } = {}): ChatRecord {
      const at = stamp();
      const rec: ChatRecord = {
        id: randomUUID(),
        title: opts.title?.trim() || DEFAULT_TITLE,
        sessionId: null,
        context: opts.context?.trim() || null,
        createdAt: at,
        updatedAt: at,
      };
      db.prepare("INSERT INTO chats (id, title, session_id, context, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
        rec.id,
        rec.title,
        null,
        rec.context,
        at,
        at,
      );
      return rec;
    },

    record(id: string): ChatRecord | undefined {
      const r = db.prepare("SELECT * FROM chats WHERE id = ?").get(id) as Row | undefined;
      return r ? toRecord(r) : undefined;
    },

    /** Newest first (by last activity). */
    list(): ChatSummary[] {
      return (db.prepare(`${SUMMARY_SQL} ORDER BY c.updated_at DESC, c.rowid DESC`).all() as Row[]).map(toSummary);
    },

    search(query: string): ChatSummary[] {
      const q = query.trim();
      if (!q) return this.list();
      const arg = likeArg(q);
      const rows = db
        .prepare(
          `${SUMMARY_SQL}
           WHERE c.title LIKE ? ESCAPE '\\'
              OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.chat_id = c.id AND m.text LIKE ? ESCAPE '\\')
           ORDER BY c.updated_at DESC, c.rowid DESC`,
        )
        .all(arg, arg) as Row[];
      return rows.map(toSummary);
    },

    summary(id: string): ChatSummary | undefined {
      const r = db.prepare(`${SUMMARY_SQL} WHERE c.id = ?`).get(id) as Row | undefined;
      return r ? toSummary(r) : undefined;
    },

    get(id: string): Chat | undefined {
      const s = this.summary(id);
      const rec = this.record(id);
      if (!s || !rec) return undefined;
      const chat: Chat = { ...s, messages: this.messages(id) };
      if (rec.context) chat.context = rec.context;
      return chat;
    },

    messages(chatId: string, limit?: number): ChatMessage[] {
      if (limit !== undefined) {
        const rows = db
          .prepare("SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?")
          .all(chatId, limit) as Row[];
        return rows.map(toMessage).reverse();
      }
      return (db.prepare("SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY id").all(chatId) as Row[]).map(toMessage);
    },

    addMessage(chatId: string, role: ChatMessage["role"], text: string, costUsd?: number): ChatMessage {
      const at = stamp();
      const params: SQLInputValue[] = [chatId, role, text, costUsd ?? null, at];
      const res = db.prepare("INSERT INTO chat_messages (chat_id, role, text, cost_usd, created_at) VALUES (?, ?, ?, ?, ?)").run(...params);
      touch(chatId);
      const m: ChatMessage = { id: Number(res.lastInsertRowid), role, text, createdAt: at };
      if (costUsd !== undefined) m.costUsd = costUsd;
      return m;
    },

    setSession(id: string, sessionId: string | null): void {
      db.prepare("UPDATE chats SET session_id = ? WHERE id = ?").run(sessionId, id);
    },

    rename(id: string, title: string): boolean {
      const res = db.prepare("UPDATE chats SET title = ? WHERE id = ?").run(title, id);
      return Number(res.changes) > 0;
    },

    delete(id: string): boolean {
      return Number(db.prepare("DELETE FROM chats WHERE id = ?").run(id).changes) > 0;
    },
  };
}
