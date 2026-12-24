// Wave 4 contract: the general Chat (task: chat). Append-only.
// Chats are independent of projects, the commander and workers: their own Claude session, their own context.

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** First words of the last message, for the list. */
  preview: string;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  costUsd?: number;
}

export interface Chat extends ChatSummary {
  messages: ChatMessage[];
}

export interface ChatCreateOptions {
  title?: string;
  /** Background the user doesn't type but the agent should know (e.g. troubleshooting details from project setup). Shown collapsed. */
  context?: string;
}

/** Streamed while a reply is being written. */
export type ChatEvent =
  | { chatId: string; kind: "delta"; text: string }
  | { chatId: string; kind: "activity"; text: string }
  | { chatId: string; kind: "done"; message: ChatMessage }
  | { chatId: string; kind: "error"; error: string };

export interface ChatApi {
  chatList(): Promise<ChatSummary[]>;
  chatGet(id: string): Promise<Chat>;
  /** Creates a chat; if `firstMessage` is given, sends it (the reply streams via onChatEvent). */
  chatCreate(firstMessage?: string, opts?: ChatCreateOptions): Promise<Chat>;
  /** Sends a message; resolves when the reply is stored. */
  chatSend(id: string, text: string): Promise<ChatMessage>;
  chatStop(id: string): Promise<void>;
  chatRename(id: string, title: string): Promise<ChatSummary>;
  chatDelete(id: string): Promise<boolean>;
  onChatEvent(listener: (e: ChatEvent) => void): () => void;
}

export const ChatChannels = {
  list: "chat:list",
  get: "chat:get",
  create: "chat:create",
  send: "chat:send",
  stop: "chat:stop",
  rename: "chat:rename",
  delete: "chat:delete",
  /** Push channel, main → renderer. Payload: ChatEvent. */
  event: "chat:event",
} as const;

/** Renderer-side: ask the Shell to switch to the Chat view and open a chat (window CustomEvent name, detail: { chatId }). */
export const OPEN_CHAT_EVENT = "greenlight:open-chat";

// --- Appended by the chat task (optional, so nothing above changes shape) ---

export interface Chat {
  /** The ChatCreateOptions.context this chat started with, shown as a collapsed "Background" block. */
  context?: string;
}

export interface ChatApi {
  /** Chats whose title or message text contains `query` (case-insensitive), newest first. */
  chatSearch?(query: string): Promise<ChatSummary[]>;
}

/** Appended to ChatChannels' set (kept separate so the object above stays untouched). */
export const ChatSearchChannel = "chat:search";
