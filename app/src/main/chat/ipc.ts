// chat:* IPC. No electron import here, so it can be tested with fakes; main/index.ts passes the real ipcMain.
import { ChatChannels, ChatSearchChannel, type ChatCreateOptions, type ChatEvent } from "@shared/chat";
import type { ChatService } from "./service";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

/** Pushes every ChatEvent to every open window on chat:event. Pass electron's BrowserWindow. */
export function chatWindowsSender(windows: { getAllWindows(): WindowLike[] }): (e: ChatEvent) => void {
  return (e) => {
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(ChatChannels.event, e);
  };
}

const id = (v: unknown): string => {
  if (typeof v !== "string" || !v) throw new Error("Missing chat id");
  return v;
};
const text = (v: unknown, what: string): string => {
  if (typeof v !== "string") throw new Error(`Missing ${what}`);
  return v;
};

function createOptions(v: unknown): ChatCreateOptions {
  if (!v || typeof v !== "object") return {};
  const o = v as Record<string, unknown>;
  const out: ChatCreateOptions = {};
  if (typeof o["title"] === "string") out.title = o["title"];
  if (typeof o["context"] === "string") out.context = o["context"];
  return out;
}

/** Registers chat:list/get/create/send/stop/rename/delete and chat:search. */
export function registerChatIpc(ipc: IpcMainLike, chat: ChatService): ChatService {
  ipc.handle(ChatChannels.list, () => chat.list());
  ipc.handle(ChatSearchChannel, (_e, q) => chat.search(typeof q === "string" ? q : ""));
  ipc.handle(ChatChannels.get, (_e, chatId) => chat.get(id(chatId)));
  ipc.handle(ChatChannels.create, (_e, first, opts) =>
    chat.create(typeof first === "string" ? first : undefined, createOptions(opts)),
  );
  ipc.handle(ChatChannels.send, (_e, chatId, msg) => chat.send(id(chatId), text(msg, "message")));
  ipc.handle(ChatChannels.stop, (_e, chatId) => chat.stop(id(chatId)));
  ipc.handle(ChatChannels.rename, (_e, chatId, title) => chat.rename(id(chatId), text(title, "title")));
  ipc.handle(ChatChannels.delete, (_e, chatId) => chat.delete(id(chatId)));
  return chat;
}
