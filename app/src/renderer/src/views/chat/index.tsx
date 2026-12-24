// Research (the view id stays "chat"): research notes, questions and ideas outside any project. Chat list on the left,
// conversation on the right.
// Replies come from the main process's chat module (its own Claude Code session per chat, web tools only).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import type { Chat, ChatEvent, ChatMessage, ChatSummary } from "@shared/chat";
import { plainError } from "../../lib/format";
import { Markdown } from "./Markdown";
import { useOpenChatSelect } from "./openChat";
import { Pane, SplitPane } from "../../shell/layout";
import { BrandMark } from "../../shell/icons";
import { RESEARCH_SUGGESTIONS } from "./suggestions";
import "./chat.css";

export { openChat } from "./openChat";

interface Live {
  text: string;
  activity: string | null;
}

/** "$0.02 of your Claude usage", or null when the reply has no cost. */
export function costLine(usd: number | undefined): string | null {
  if (usd === undefined || !Number.isFinite(usd)) return null;
  if (usd > 0 && usd < 0.005) return "Under $0.01 of your Claude usage";
  return `$${usd.toFixed(2)} of your Claude usage`;
}

/** Local filter, used when the bridge has no chatSearch: title and preview. */
export function filterChats(chats: ChatSummary[], query: string): ChatSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return chats;
  return chats.filter((c) => c.title.toLowerCase().includes(q) || c.preview.toLowerCase().includes(q));
}

/** A short date for the chat list: "Today", "Yesterday", a weekday within the week, then "Nov 19" (with the year if it isn't this year). */
export function shortDate(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return d.toLocaleDateString("en-US", { weekday: "short" });
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

const byNewest = (a: ChatSummary, b: ChatSummary): number => b.updatedAt.localeCompare(a.updatedAt);

export default function ChatView(): ReactElement {
  const api = window.greenlight;
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ChatSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [current, setCurrent] = useState<Chat | null>(null);
  const [live, setLive] = useState<Record<string, Live>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;
  const box = useRef<HTMLTextAreaElement>(null);

  // The message box grows with its text (up to the CSS max-height, then it scrolls).
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  const suggest = (text: string): void => {
    setDraft(text);
    box.current?.focus();
  };
  /** Chats whose reply finished before chatCreate() resolved. */
  const finished = useRef(new Set<string>());

  const refreshList = useCallback(async () => {
    try {
      setChats((await api.chatList()).slice().sort(byNewest));
      setListError(null);
    } catch (err) {
      setListError(plainError(err));
    } finally {
      setLoaded(true);
    }
  }, [api]);

  const load = useCallback(
    async (id: string) => {
      try {
        const chat = await api.chatGet(id);
        if (selectedRef.current === id) setCurrent(chat);
      } catch (err) {
        if (selectedRef.current === id) {
          setCurrent(null);
          setErrors((e) => ({ ...e, [id]: plainError(err) }));
        }
      }
    },
    [api],
  );

  const select = useCallback(
    (id: string | null) => {
      selectedRef.current = id;
      setSelectedId(id);
      setCurrent((c) => (c && c.id === id ? c : null));
      if (id) void load(id);
    },
    [load],
  );

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  useOpenChatSelect(
    useCallback(
      (id: string) => {
        select(id);
        void refreshList();
      },
      [select, refreshList],
    ),
  );

  // Streamed reply events, for every chat (a reply keeps going while you look at another chat).
  useEffect(() => {
    return api.onChatEvent((e: ChatEvent) => {
      if (e.kind === "delta" || e.kind === "activity") {
        setLive((all) => {
          const was = all[e.chatId] ?? { text: "", activity: null };
          const next = e.kind === "delta" ? { ...was, text: was.text + e.text } : { ...was, activity: e.text };
          return { ...all, [e.chatId]: next };
        });
        return;
      }
      setLive((all) => {
        const { [e.chatId]: _gone, ...rest } = all;
        return rest;
      });
      finished.current.add(e.chatId);
      if (e.kind === "error") setErrors((all) => ({ ...all, [e.chatId]: plainError(e.error) }));
      if (e.kind === "done" && selectedRef.current === e.chatId) {
        setCurrent((c) =>
          c && c.id === e.chatId && !c.messages.some((m) => m.id === e.message.id) ? { ...c, messages: [...c.messages, e.message] } : c,
        );
        void load(e.chatId); // picks up the new title
      }
      void refreshList();
    });
  }, [api, load, refreshList]);

  // Search: by title and message text in the main process when it can, otherwise title and preview here.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      return;
    }
    if (!api.chatSearch) {
      setResults(filterChats(chats, q));
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      api.chatSearch!(q).then(
        (r) => live && setResults(r.slice().sort(byNewest)),
        () => live && setResults(filterChats(chats, q)),
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [api, query, chats]);

  const replying = selectedId !== null && live[selectedId] !== undefined;
  const busy = sending || replying;

  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (!text || busy) return;
    setSending(true);
    setDraft("");
    try {
      if (!selectedId) {
        const chat = await api.chatCreate(text);
        if (!finished.current.has(chat.id)) setLive((all) => (all[chat.id] ? all : { ...all, [chat.id]: { text: "", activity: null } }));
        selectedRef.current = chat.id;
        setSelectedId(chat.id);
        setCurrent(chat);
        if (finished.current.has(chat.id)) void load(chat.id);
        void refreshList();
      } else {
        const id = selectedId;
        const at = new Date().toISOString();
        const mine: ChatMessage = { id: -Date.now(), role: "user", text, createdAt: at };
        finished.current.delete(id);
        setErrors(({ [id]: _old, ...rest }) => rest);
        setCurrent((c) => (c && c.id === id ? { ...c, messages: [...c.messages, mine] } : c));
        setLive((all) => (all[id] ? all : { ...all, [id]: { text: "", activity: null } }));
        setSending(false);
        await api.chatSend(id, text).catch((err: unknown) => {
          setErrors((all) => ({ ...all, [id]: plainError(err) }));
          setLive(({ [id]: _gone, ...rest }) => rest);
        });
      }
    } catch (err) {
      setDraft(text);
      setErrors((all) => ({ ...all, [selectedId ?? "new"]: plainError(err) }));
    } finally {
      setSending(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  const rename = async (id: string, title: string): Promise<void> => {
    try {
      const s = await api.chatRename(id, title);
      setChats((all) => all.map((c) => (c.id === id ? s : c)));
      setResults((all) => all && all.map((c) => (c.id === id ? s : c)));
      setCurrent((c) => (c && c.id === id ? { ...c, title: s.title } : c));
    } catch (err) {
      setListError(plainError(err));
    }
  };

  const remove = async (id: string): Promise<void> => {
    try {
      await api.chatDelete(id);
      setChats((all) => all.filter((c) => c.id !== id));
      setResults((all) => all && all.filter((c) => c.id !== id));
      if (selectedRef.current === id) select(null);
    } catch (err) {
      setListError(plainError(err));
    }
  };

  const shown = results ?? chats;
  const errorKey = selectedId ?? "new";
  const liveNow = selectedId ? live[selectedId] : undefined;

  return (
    <section className="view chat-view-split research" aria-labelledby="view-title-chat">
      <SplitPane className="chat-split" storageKey="chat">
        <Pane id="list" title="Chats" defaultSize={270} minSize={200} collapsible>
          <aside className="chat-list" aria-label="Chats">
            <div className="chat-list-head">
              <h2 id="view-title-chat">Research</h2>
              <button type="button" className="btn primary small" aria-label="New research chat" title="New research chat" onClick={() => select(null)}>
                New
              </button>
            </div>
            <input
              type="search"
              className="chat-search"
              placeholder="Search"
              aria-label="Search chats"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {listError ? (
              <p className="error" role="alert">
                {listError}
              </p>
            ) : null}
            <ul className="chat-items">
              {shown.map((c) => (
                <ChatItem
                  key={c.id}
                  chat={c}
                  active={c.id === selectedId}
                  replying={live[c.id] !== undefined}
                  onOpen={() => select(c.id)}
                  onRename={(t) => rename(c.id, t)}
                  onDelete={() => remove(c.id)}
                />
              ))}
            </ul>
            {loaded && shown.length === 0 ? <p className="muted small chat-empty">{query.trim() ? "No chats match." : "No research chats yet."}</p> : null}
          </aside>
        </Pane>

        <Pane id="conversation" minSize={360}>
          <div className="chat-main">
            <div className="chat-scroll" aria-live="polite">
              <Conversation chat={selectedId ? current : null} live={liveNow} loading={selectedId !== null && !current} onSuggest={suggest} />
              {errors[errorKey] ? (
                <p className="error chat-error" role="alert">
                  {errors[errorKey]}
                </p>
              ) : null}
            </div>
            <div className="chat-compose-wrap">
              <div className="chat-compose">
                <div className="chat-compose-field">
                  <label htmlFor="research-message" className="chat-sr-only">
                    Message
                  </label>
                  <textarea
                    id="research-message"
                    ref={box}
                    placeholder="Ask a question or paste a link"
                    value={draft}
                    rows={1}
                    aria-describedby="research-hint"
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={onKey}
                  />
                  <span id="research-hint" className="chat-hint">
                    Enter sends · Shift+Enter for a new line
                  </span>
                </div>
                {replying ? (
                  <button type="button" className="btn chat-send stop" aria-label="Stop" title="Stop" onClick={() => selectedId && void api.chatStop(selectedId)}>
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />
                    </svg>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn primary chat-send"
                    aria-label="Send"
                    title="Send"
                    disabled={!draft.trim() || busy}
                    onClick={() => void send()}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M4 12l16-8-6 16-2-7z" />
                    </svg>
                  </button>
                )}
              </div>
            </div>
          </div>
        </Pane>
      </SplitPane>
    </section>
  );
}

function Conversation(props: { chat: Chat | null; live: Live | undefined; loading: boolean; onSuggest: (text: string) => void }): ReactElement {
  const { chat, live, loading } = props;
  const end = useRef<HTMLDivElement>(null);
  const count = chat?.messages.length ?? 0;
  const liveLen = live?.text.length ?? 0;
  useEffect(() => {
    const el = end.current?.parentElement?.parentElement;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, liveLen]);

  if (loading) return <p className="muted chat-loading">Loading the chat</p>;
  if (!chat && !live) {
    return (
      <div className="chat-hello">
        <span className="chat-hello-mark">
          <BrandMark />
        </span>
        <h3>What should we look into?</h3>
        <p className="muted">Research notes, questions and ideas. These chats aren&apos;t tied to a project and can search the web.</p>
        <ul className="chat-suggestions" aria-label="Suggested questions">
          {RESEARCH_SUGGESTIONS.map((q) => (
            <li key={q}>
              <button type="button" className="chat-suggestion" onClick={() => props.onSuggest(q)}>
                {q}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="chat-thread">
      {chat?.context ? (
        <details className="chat-bg">
          <summary>Background</summary>
          <pre>{chat.context}</pre>
        </details>
      ) : null}
      {chat?.messages.map((m) => (
        <Bubble key={m.id} message={m} />
      ))}
      {live ? (
        <div className="bubble assistant" data-testid="live-reply">
          <p className="bubble-who">Research</p>
          {live.text ? <Markdown text={live.text} /> : null}
          <p className="chat-activity muted">{live.activity ?? (live.text ? "Writing…" : "Thinking…")}</p>
        </div>
      ) : null}
      <div ref={end} />
    </div>
  );
}

function Bubble({ message }: { message: ChatMessage }): ReactElement {
  const cost = message.role === "assistant" ? costLine(message.costUsd) : null;
  return (
    <div className={`bubble ${message.role}`}>
      {message.role === "assistant" ? (
        <>
          <p className="bubble-who">Research</p>
          <Markdown text={message.text} />
        </>
      ) : (
        <p className="bubble-plain">{message.text}</p>
      )}
      {cost ? <p className="chat-cost muted">{cost}</p> : null}
    </div>
  );
}

function ChatItem(props: {
  chat: ChatSummary;
  active: boolean;
  replying: boolean;
  onOpen: () => void;
  onRename: (title: string) => Promise<void>;
  onDelete: () => Promise<void>;
}): ReactElement {
  const { chat } = props;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const [confirming, setConfirming] = useState(false);
  const label = useMemo(() => `${chat.title}${props.replying ? " (replying)" : ""}`, [chat.title, props.replying]);

  const save = (): void => {
    setEditing(false);
    const t = title.trim();
    if (t && t !== chat.title) void props.onRename(t);
    else setTitle(chat.title);
  };

  if (editing) {
    return (
      <li className="chat-item editing">
        <input
          aria-label="Chat name"
          value={title}
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") {
              setTitle(chat.title);
              setEditing(false);
            }
          }}
        />
      </li>
    );
  }
  if (confirming) {
    return (
      <li className="chat-item confirming">
        <span className="small">Delete “{chat.title}”?</span>
        <div className="chat-item-actions">
          <button type="button" className="btn small" onClick={() => setConfirming(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn small danger"
            onClick={() => {
              setConfirming(false);
              void props.onDelete();
            }}
          >
            Delete
          </button>
        </div>
      </li>
    );
  }
  return (
    <li className={`chat-item${props.active ? " active" : ""}`}>
      <button type="button" className="chat-open" onClick={props.onOpen} aria-current={props.active ? "true" : undefined} aria-label={label}>
        <b>{chat.title}</b>
        <small>
          <time dateTime={chat.updatedAt}>{shortDate(chat.updatedAt)}</time>
          <span className="chat-preview">{chat.preview || "No messages yet"}</span>
        </small>
      </button>
      <div className="chat-item-actions">
        <button
          type="button"
          className="btn small"
          aria-label={`Rename ${chat.title}`}
          onClick={() => {
            setTitle(chat.title);
            setEditing(true);
          }}
        >
          Rename
        </button>
        <button type="button" className="btn small" aria-label={`Delete ${chat.title}`} onClick={() => setConfirming(true)}>
          Delete
        </button>
      </div>
    </li>
  );
}
