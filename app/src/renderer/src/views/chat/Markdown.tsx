// Markdown for chat replies. marked only tokenizes; React builds the elements, so raw HTML in a reply is shown
// as text and never parsed. Links open in the user's browser (target=_blank goes to the main process's window-open
// handler, which calls shell.openExternal for https links).
import { lexer, type Token, type Tokens } from "marked";
import { memo, useState, type ReactElement, type ReactNode } from "react";

/** Only https links become clickable (the main process opens nothing else). */
export function safeHref(href: string | undefined): string | null {
  if (!href) return null;
  try {
    const u = new URL(href);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function CodeBlock({ text, lang }: { text: string; lang?: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };
  return (
    <div className="md-code">
      <div className="md-code-head">
        <span className="muted mono">{lang || "code"}</span>
        <button type="button" className="btn small" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  );
}

function inline(tokens: Token[] | undefined, key = ""): ReactNode[] {
  if (!tokens) return [];
  return tokens.map((t, i) => {
    const k = `${key}${i}`;
    const tok = t as Tokens.Generic;
    switch (t.type) {
      case "strong":
        return <strong key={k}>{inline((t as Tokens.Strong).tokens, `${k}.`)}</strong>;
      case "em":
        return <em key={k}>{inline((t as Tokens.Em).tokens, `${k}.`)}</em>;
      case "del":
        return <del key={k}>{inline((t as Tokens.Del).tokens, `${k}.`)}</del>;
      case "codespan":
        return <code key={k}>{(t as Tokens.Codespan).text}</code>;
      case "br":
        return <br key={k} />;
      case "link": {
        const l = t as Tokens.Link;
        const href = safeHref(l.href);
        const body = inline(l.tokens, `${k}.`);
        return href ? (
          <a key={k} href={href} target="_blank" rel="noreferrer noopener" title={href}>
            {body}
          </a>
        ) : (
          <span key={k}>{body}</span>
        );
      }
      case "image": {
        // No remote images in chat: show the description as a link instead.
        const im = t as Tokens.Image;
        const href = safeHref(im.href);
        const label = im.text || "image";
        return href ? (
          <a key={k} href={href} target="_blank" rel="noreferrer noopener">
            {label}
          </a>
        ) : (
          <span key={k}>{label}</span>
        );
      }
      case "text": {
        const tx = t as Tokens.Text;
        return tx.tokens ? <span key={k}>{inline(tx.tokens, `${k}.`)}</span> : decode(tx.text);
      }
      case "escape":
        return (t as Tokens.Escape).text;
      case "html":
      case "tag":
        return tok.raw ?? ""; // shown as text, never as HTML
      default:
        return tok.raw ?? "";
    }
  });
}

/** marked escapes a few characters in text tokens; React escapes again, so undo marked's. */
function decode(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#39);/g, (_m, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e] ?? _m);
}

function blocks(tokens: Token[], key = ""): ReactNode[] {
  return tokens.map((t, i) => {
    const k = `${key}${i}`;
    switch (t.type) {
      case "space":
        return null;
      case "heading": {
        const h = t as Tokens.Heading;
        // Chat headings sit below the view's own h2, so they start at h3.
        const level = Math.min(6, h.depth + 2);
        const Tag = `h${level}` as "h3";
        return (
          <Tag key={k} className="md-h">
            {inline(h.tokens, `${k}.`)}
          </Tag>
        );
      }
      case "paragraph":
        return <p key={k}>{inline((t as Tokens.Paragraph).tokens, `${k}.`)}</p>;
      case "code": {
        const c = t as Tokens.Code;
        return <CodeBlock key={k} text={c.text} lang={c.lang} />;
      }
      case "blockquote":
        return <blockquote key={k}>{blocks((t as Tokens.Blockquote).tokens, `${k}.`)}</blockquote>;
      case "hr":
        return <hr key={k} />;
      case "list": {
        const l = t as Tokens.List;
        const items = l.items.map((it, j) => (
          <li key={j}>
            {it.task ? <input type="checkbox" checked={!!it.checked} readOnly disabled aria-label={it.checked ? "Done" : "Not done"} /> : null}
            {blocks(it.tokens, `${k}.${j}.`)}
          </li>
        ));
        return l.ordered ? (
          <ol key={k} start={typeof l.start === "number" && l.start !== 1 ? l.start : undefined}>
            {items}
          </ol>
        ) : (
          <ul key={k}>{items}</ul>
        );
      }
      case "table": {
        const tb = t as Tokens.Table;
        return (
          <div key={k} className="md-table">
            <table>
              <thead>
                <tr>
                  {tb.header.map((c, j) => (
                    <th key={j} style={c.align ? { textAlign: c.align } : undefined}>
                      {inline(c.tokens, `${k}.h${j}.`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tb.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((c, j) => (
                      <td key={j} style={c.align ? { textAlign: c.align } : undefined}>
                        {inline(c.tokens, `${k}.${r}.${j}.`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case "text": {
        // Loose text inside list items.
        const tx = t as Tokens.Text;
        return <span key={k}>{tx.tokens ? inline(tx.tokens, `${k}.`) : decode(tx.text)}</span>;
      }
      case "html":
        return (
          <p key={k} className="md-raw">
            {(t as Tokens.HTML).raw}
          </p>
        );
      default:
        return (t as Tokens.Generic).raw ? <p key={k}>{(t as Tokens.Generic).raw}</p> : null;
    }
  });
}

/** Renders a chat message's Markdown as React elements. Memoised: typing in the chat box re-renders the thread, not every message. */
export const Markdown = memo(function Markdown({ text }: { text: string }): ReactElement {
  let tokens: Token[];
  try {
    tokens = lexer(text, { gfm: true, breaks: true });
  } catch {
    return <div className="md">{text}</div>;
  }
  return <div className="md">{blocks(tokens)}</div>;
});
