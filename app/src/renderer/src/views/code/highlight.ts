// Syntax highlighting with highlight.js core plus only the languages a Unity project needs. Bundled, so it works
// under the app's CSP (no remote loads). highlight.js escapes the code itself, so its HTML is safe to insert.
import hljs from "highlight.js/lib/core";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import glsl from "highlight.js/lib/languages/glsl";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import plaintext from "highlight.js/lib/languages/plaintext";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("glsl", glsl);
hljs.registerLanguage("json", json);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("plaintext", plaintext);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);

/** CodeFileInfo.language → highlight.js language. Shaders (ShaderLab/HLSL) read well enough as GLSL. */
const HLJS_LANG: Record<string, string> = {
  csharp: "csharp",
  shader: "glsl",
  css: "css",
  xml: "xml",
  json: "json",
  yaml: "yaml",
  markdown: "markdown",
  text: "plaintext",
};

/** Past this, highlighting is skipped so huge files still open instantly. */
export const MAX_HIGHLIGHT_CHARS = 400_000;

export const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Splits highlighted HTML into one string per line, closing the spans still open at each line end and reopening
 * them on the next line (block comments and strings can span lines).
 */
export function splitHtmlLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let cur = "";
  const tag = /<\/?span[^>]*>|\n/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(html))) {
    cur += html.slice(last, m.index);
    last = tag.lastIndex;
    const t = m[0];
    if (t === "\n") {
      lines.push(cur + "</span>".repeat(open.length));
      cur = open.join("");
    } else if (t.startsWith("</")) {
      open.pop();
      cur += t;
    } else {
      open.push(t);
      cur += t;
    }
  }
  cur += html.slice(last);
  lines.push(cur + "</span>".repeat(open.length));
  return lines;
}

/** One HTML string per line of `text`. A trailing newline doesn't add an empty last line. */
export function highlightLines(text: string, language: string): string[] {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  const lang = HLJS_LANG[language] ?? "plaintext";
  let html: string;
  if (body.length > MAX_HIGHLIGHT_CHARS || lang === "plaintext") html = escapeHtml(body);
  else {
    try {
      html = hljs.highlight(body, { language: lang, ignoreIllegals: true }).value;
    } catch {
      html = escapeHtml(body);
    }
  }
  return splitHtmlLines(html.replace(/\r/g, ""));
}
