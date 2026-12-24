// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Chat, ChatEvent, ChatSummary } from "@shared/chat";
import { OPEN_CHAT_EVENT } from "@shared/chat";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { costLine, filterChats, shortDate } from "./index";
import { RESEARCH_SUGGESTIONS } from "./suggestions";
import { Markdown, safeHref } from "./Markdown";
import { openChat } from "./openChat";

let api: MockBridge;
let emit: (e: ChatEvent) => void;
let search: Mock<(q: string) => Promise<ChatSummary[]>>;

const summary = (over: Partial<ChatSummary> = {}): ChatSummary => ({
  id: "c1",
  title: "Hermit crab shells",
  createdAt: "2026-11-19T10:00:00.000Z",
  updatedAt: "2026-11-19T10:00:00.000Z",
  preview: "They swap shells in chains.",
  ...over,
});
const chat = (over: Partial<Chat> = {}): Chat => ({ ...summary(), messages: [], ...over });

const older = summary();
const newer = summary({ id: "c2", title: "Lighthouse lenses", preview: "Fresnel lenses bend light.", updatedAt: "2026-11-20T09:00:00.000Z" });

beforeEach(() => {
  const listeners = new Set<(e: ChatEvent) => void>();
  emit = (e) => act(() => listeners.forEach((l) => l(e)));
  search = vi.fn<(q: string) => Promise<ChatSummary[]>>().mockResolvedValue([]);
  api = installBridge({ chatSearch: search });
  api.projectsList.mockResolvedValue([project()]);
  api.chatList.mockResolvedValue([older, newer]);
  api.chatGet.mockImplementation(async (id: string) =>
    id === "c1"
      ? chat({
          messages: [
            { id: 1, role: "user", text: "How do hermit crabs pick shells?", createdAt: "" },
            { id: 2, role: "assistant", text: "## Shells\n\n- size\n- weight", createdAt: "", costUsd: 0.0213 },
          ],
        })
      : chat({ ...newer, messages: [] }),
  );
  api.onChatEvent.mockImplementation((l: (e: ChatEvent) => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  });
});
afterEach(() => cleanup());

const items = (): string[] =>
  within(screen.getByRole("complementary", { name: "Chats" }))
    .queryAllByRole("button")
    .filter((b) => b.classList.contains("chat-open"))
    .map((b) => b.querySelector("b")!.textContent ?? "");

const message = (): HTMLTextAreaElement => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;

async function openView(): Promise<void> {
  render(<Shell initialView="chat" />);
  await waitFor(() => expect(items()).toEqual(["Lighthouse lenses", "Hermit crab shells"]));
}

describe("Research view (Chat)", () => {
  it("lists chats newest first with previews, and opens one with Markdown and a cost line", async () => {
    await openView();
    expect(screen.getByText("Fresnel lenses bend light.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hermit crab shells" }));
    expect(await screen.findByRole("heading", { name: "Shells" })).toBeTruthy();
    expect(screen.getByText("size").closest("li")).toBeTruthy();
    expect(screen.getByText("$0.02 of your Claude usage")).toBeTruthy();
  });

  it("works without a project", async () => {
    api.projectsList.mockResolvedValue([]);
    render(<Shell initialView="chat" />);
    expect(await screen.findByRole("textbox", { name: "Message" })).toBeTruthy();
  });

  it("starts a new chat on send, streams the reply, shows activity and then the stored reply", async () => {
    api.chatCreate.mockResolvedValue(chat({ id: "c3", title: "New chat", messages: [{ id: 9, role: "user", text: "Tide tables?", createdAt: "" }] }));
    await openView();
    fireEvent.click(screen.getByRole("button", { name: "New research chat" }));
    fireEvent.change(message(), { target: { value: "Tide tables?" } });
    fireEvent.keyDown(message(), { key: "Enter" });
    await waitFor(() => expect(api.chatCreate).toHaveBeenCalledWith("Tide tables?"));
    expect(await screen.findByText("Tide tables?")).toBeTruthy();
    expect(message().value).toBe("");

    emit({ chatId: "c3", kind: "activity", text: "Searching the web for “tides”…" });
    emit({ chatId: "c3", kind: "delta", text: "High tide " });
    emit({ chatId: "c3", kind: "delta", text: "is at **noon**." });
    const live = screen.getByTestId("live-reply");
    expect(live.textContent).toContain("High tide is at noon.");
    expect(within(live).getByText("noon").tagName).toBe("STRONG");
    expect(live.textContent).toContain("Searching the web for “tides”…");
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();

    api.chatGet.mockResolvedValue(
      chat({
        id: "c3",
        title: "Tide tables?",
        messages: [
          { id: 9, role: "user", text: "Tide tables?", createdAt: "" },
          { id: 10, role: "assistant", text: "High tide is at **noon**.", createdAt: "", costUsd: 0.01 },
        ],
      }),
    );
    emit({ chatId: "c3", kind: "done", message: { id: 10, role: "assistant", text: "High tide is at **noon**.", createdAt: "", costUsd: 0.01 } });
    expect(screen.queryByTestId("live-reply")).toBeNull();
    expect(await screen.findByText("$0.01 of your Claude usage")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("Shift+Enter doesn't send; Enter sends to the open chat", async () => {
    api.chatSend.mockReturnValue(new Promise(() => {}));
    await openView();
    fireEvent.click(screen.getByRole("button", { name: "Hermit crab shells" }));
    await screen.findByRole("heading", { name: "Shells" });
    fireEvent.change(message(), { target: { value: "More?" } });
    fireEvent.keyDown(message(), { key: "Enter", shiftKey: true });
    expect(api.chatSend).not.toHaveBeenCalled();
    fireEvent.keyDown(message(), { key: "Enter" });
    expect(api.chatSend).toHaveBeenCalledWith("c1", "More?");
    expect(screen.getByText("More?")).toBeTruthy();
  });

  it("Stop cancels the reply", async () => {
    api.chatSend.mockReturnValue(new Promise(() => {}));
    await openView();
    fireEvent.click(screen.getByRole("button", { name: "Hermit crab shells" }));
    await screen.findByRole("heading", { name: "Shells" });
    fireEvent.change(message(), { target: { value: "Go on" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    emit({ chatId: "c1", kind: "delta", text: "Partly" });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(api.chatStop).toHaveBeenCalledWith("c1");
    emit({ chatId: "c1", kind: "done", message: { id: 3, role: "assistant", text: "Partly\n\n(stopped)", createdAt: "" } });
    expect(await screen.findByText("(stopped)")).toBeTruthy();
  });

  it("renames inline", async () => {
    api.chatRename.mockImplementation(async (id: string, title: string) => summary({ id, title }));
    await openView();
    fireEvent.click(screen.getByRole("button", { name: "Rename Hermit crab shells" }));
    const box = screen.getByRole("textbox", { name: "Chat name" });
    fireEvent.change(box, { target: { value: "Crab real estate" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(api.chatRename).toHaveBeenCalledWith("c1", "Crab real estate");
    await waitFor(() => expect(items()).toContain("Crab real estate"));
  });

  it("deletes after a confirm", async () => {
    await openView();
    fireEvent.click(screen.getByRole("button", { name: "Delete Lighthouse lenses" }));
    expect(api.chatDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Lighthouse lenses" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(api.chatDelete).toHaveBeenCalledWith("c2");
    await waitFor(() => expect(items()).toEqual(["Hermit crab shells"]));
  });

  it("searches titles and message text", async () => {
    search.mockResolvedValue([older]);
    await openView();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search chats" }), { target: { value: "shell" } });
    await waitFor(() => expect(items()).toEqual(["Hermit crab shells"]));
    expect(search).toHaveBeenCalledWith("shell");
    search.mockResolvedValue([]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search chats" }), { target: { value: "zebra" } });
    expect(await screen.findByText("No chats match.")).toBeTruthy();
  });

  it("shows context as a collapsed Background block", async () => {
    api.chatGet.mockResolvedValue(chat({ context: "Unity 6000.2 wasn't found.", messages: [{ id: 1, role: "user", text: "Help", createdAt: "" }] }));
    await openView();
    fireEvent.click(screen.getByRole("button", { name: "Hermit crab shells" }));
    const summaryEl = await screen.findByText("Background");
    const details = summaryEl.closest("details")!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Unity 6000.2 wasn't found.");
  });

  it("OPEN_CHAT_EVENT switches the Shell to Research and selects the chat", async () => {
    render(<Shell initialView="doc" />);
    await screen.findByRole("button", { name: /Tide Pool/ });
    act(() => openChat("c1"));
    expect(await screen.findByRole("heading", { name: "Shells" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^Research/ }).getAttribute("aria-selected")).toBe("true");
    // While Chat is showing, the event selects another chat.
    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: { chatId: "c2" } }));
    });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Shells" })).toBeNull());
    expect(api.chatGet).toHaveBeenLastCalledWith("c2");
  });

  it("is called Research in the rail and the list heading, with a New button", async () => {
    await openView();
    expect(screen.getByRole("tab", { name: /^Research/ })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /^Chat/ })).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Research" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New research chat" }).textContent).toBe("New");
    expect((screen.getByRole("searchbox", { name: "Search chats" }) as HTMLInputElement).placeholder).toBe("Search");
  });

  it("shows the empty state, and a suggestion fills the message box without sending", async () => {
    await openView();
    expect(screen.getByRole("heading", { name: "What should we look into?" })).toBeTruthy();
    expect(document.querySelector(".chat-hello [data-testid=brand-mark]")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Suggested questions" });
    const buttons = within(list).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([...RESEARCH_SUGGESTIONS]);
    fireEvent.click(buttons[1]!);
    expect(message().value).toBe(RESEARCH_SUGGESTIONS[1]);
    expect(document.activeElement).toBe(message());
    expect(api.chatCreate).not.toHaveBeenCalled();
    expect(api.chatSend).not.toHaveBeenCalled();
  });

  it("disables Send while the box is empty or sending", async () => {
    let resolve!: (c: Chat) => void;
    api.chatCreate.mockReturnValue(new Promise<Chat>((r) => (resolve = r)));
    await openView();
    const send = (): HTMLButtonElement => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    fireEvent.change(message(), { target: { value: "   " } });
    expect(send().disabled).toBe(true);
    fireEvent.change(message(), { target: { value: "Tides?" } });
    expect(send().disabled).toBe(false);
    fireEvent.click(send());
    fireEvent.change(message(), { target: { value: "Another" } });
    expect(send().disabled).toBe(true);
    await act(async () => resolve(chat({ id: "c9", messages: [{ id: 1, role: "user", text: "Tides?", createdAt: "" }] })));
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });

  it("labels answers Research and shows a short date line in the list", async () => {
    await openView();
    expect(screen.getAllByText(/^(Today|Yesterday|Mon|Tue|Wed|Thu|Fri|Sat|Sun|[A-Z][a-z]{2} \d+(, \d{4})?)$/).length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Hermit crab shells" }));
    await screen.findByRole("heading", { name: "Shells" });
    const answer = document.querySelector(".bubble.assistant")!;
    expect(answer.querySelector(".bubble-who")!.textContent).toBe("Research");
    expect(document.querySelector(".bubble.user .bubble-who")).toBeNull();
  });

  it("shows reply errors", async () => {
    api.chatSend.mockRejectedValue(new Error("Error invoking remote method 'chat:send': Error: Your Claude isn't signed in"));
    await openView();
    fireEvent.click(screen.getByRole("button", { name: "Hermit crab shells" }));
    await screen.findByRole("heading", { name: "Shells" });
    fireEvent.change(message(), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Your Claude isn't signed in.");
  });
});

describe("chat helpers", () => {
  it("formats cost", () => {
    expect(costLine(0.02)).toBe("$0.02 of your Claude usage");
    expect(costLine(0.001)).toBe("Under $0.01 of your Claude usage");
    expect(costLine(undefined)).toBeNull();
  });
  it("formats short dates for the list", () => {
    const now = new Date(2026, 11, 10, 15, 0);
    expect(shortDate(new Date(2026, 11, 10, 1, 0).toISOString(), now)).toBe("Today");
    expect(shortDate(new Date(2026, 11, 9, 23, 0).toISOString(), now)).toBe("Yesterday");
    expect(shortDate(new Date(2026, 11, 7, 12, 0).toISOString(), now)).toBe("Mon");
    expect(shortDate(new Date(2026, 10, 19, 12, 0).toISOString(), now)).toBe("Nov 19");
    expect(shortDate(new Date(2025, 10, 19, 12, 0).toISOString(), now)).toBe("Nov 19, 2025");
    expect(shortDate("nope", now)).toBe("");
  });
  it("filters locally by title and preview", () => {
    expect(filterChats([older, newer], "fresnel").map((c) => c.id)).toEqual(["c2"]);
  });
});

describe("Markdown", () => {
  it("never renders raw HTML", () => {
    const { container } = render(<Markdown text={'Hi <img src=x onerror="alert(1)"> <script>bad()</script>\n\n<div>block</div>'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("div.md > div")).toBeNull();
    expect(container.textContent).toContain("<script>bad()</script>");
    expect(container.textContent).toContain("<div>block</div>");
  });
  it("renders https links for the browser and drops other schemes", () => {
    const { container } = render(<Markdown text={"[good](https://example.com) [bad](javascript:alert(1)) [file](file:///C:/x)"} />);
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute("href")).toBe("https://example.com/");
    expect(links[0]!.getAttribute("target")).toBe("_blank");
    expect(container.textContent).toContain("bad");
    expect(safeHref("http://example.com")).toBeNull();
  });
  it("renders code blocks with a copy button", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<Markdown text={"```js\nconst a = 1 < 2 && 3;\n```"} />);
    expect(screen.getByText("const a = 1 < 2 && 3;").tagName).toBe("CODE");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("const a = 1 < 2 && 3;");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });
  it("keeps ampersands and quotes as typed", () => {
    const { container } = render(<Markdown text={'Fish & "chips" <3'} />);
    expect(container.textContent).toBe('Fish & "chips" <3');
  });
});
