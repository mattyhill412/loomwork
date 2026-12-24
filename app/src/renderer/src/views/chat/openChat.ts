// Opening a chat from anywhere in the renderer.
//
//   import { openChat } from "../chat/openChat";
//   const chat = await window.greenlight.chatCreate("Why won't Unity open?", { context: details });
//   openChat(chat.id); // the Shell switches to the Chat view and selects that chat
//
// openChat() dispatches the window CustomEvent OPEN_CHAT_EVENT with detail { chatId }. Dispatching the event
// directly works the same. The Shell listens (useOpenChatEvent) and switches to the Chat view; the Chat view
// selects the chat, whether it was already open or mounts because of the switch.
import { useEffect } from "react";
import { OPEN_CHAT_EVENT } from "@shared/chat";
import type { ViewId } from "../../shell/views";

export interface OpenChatDetail {
  chatId: string;
}

let pending: string | null = null;
/** How many Chat views are mounted; while one is, it handles the event itself. */
let mounted = 0;

export function openChat(chatId: string): void {
  window.dispatchEvent(new CustomEvent<OpenChatDetail>(OPEN_CHAT_EVENT, { detail: { chatId } }));
}

export function chatIdOf(e: Event): string | null {
  const d = (e as CustomEvent<Partial<OpenChatDetail> | undefined>).detail;
  return d && typeof d.chatId === "string" && d.chatId ? d.chatId : null;
}

/** The chat asked for before the Chat view mounted, once. */
export function takePendingChat(): string | null {
  const id = pending;
  pending = null;
  return id;
}

/** The Shell's side: on OPEN_CHAT_EVENT, remember the chat and switch to the Chat view. */
export function useOpenChatEvent(setView: (v: ViewId) => void): void {
  useEffect(() => {
    const onOpen = (e: Event): void => {
      const id = chatIdOf(e);
      if (!id) return;
      if (mounted === 0) pending = id;
      setView("chat");
    };
    window.addEventListener(OPEN_CHAT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_EVENT, onOpen);
  }, [setView]);
}

/** The Chat view's side: select chats opened while it's showing (and the one that made it mount). */
export function useOpenChatSelect(select: (chatId: string) => void): void {
  useEffect(() => {
    mounted++;
    const first = takePendingChat();
    if (first) select(first);
    const onOpen = (e: Event): void => {
      const id = chatIdOf(e);
      if (!id) return;
      select(id);
    };
    window.addEventListener(OPEN_CHAT_EVENT, onOpen);
    return () => {
      mounted--;
      window.removeEventListener(OPEN_CHAT_EVENT, onOpen);
    };
  }, [select]);
}
