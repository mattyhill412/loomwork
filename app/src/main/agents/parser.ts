// Stream-json parsing for `claude -p --output-format stream-json --verbose`.
// Tolerates partial lines (chunks split anywhere) and keeps unknown events raw.
import type { AgentEvent, AgentUsage } from "@shared/ipc";

/** Splits a byte/text stream into complete lines. Holds the trailing partial line until more data arrives. */
export class LineSplitter {
  private buf = "";

  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split(/\r?\n/);
    this.buf = parts.pop() ?? "";
    return parts.filter((l) => l.trim().length > 0);
  }

  /** Returns the last unterminated line, if any. */
  flush(): string[] {
    const rest = this.buf;
    this.buf = "";
    return rest.trim().length > 0 ? [rest] : [];
  }
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export function toUsage(v: unknown): AgentUsage | undefined {
  if (!isObj(v)) return undefined;
  return {
    inputTokens: num(v["input_tokens"]) ?? 0,
    outputTokens: num(v["output_tokens"]) ?? 0,
    cacheCreationInputTokens: num(v["cache_creation_input_tokens"]) ?? 0,
    cacheReadInputTokens: num(v["cache_read_input_tokens"]) ?? 0,
  };
}

/** Parses one stream-json line into zero or more typed events. Never throws. */
export function parseLine(line: string): AgentEvent[] {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return [{ kind: "unknown", raw: line }];
  }
  if (!isObj(msg)) return [{ kind: "unknown", raw: msg }];
  const type = msg["type"];

  if (type === "system" && msg["subtype"] === "init" && typeof msg["session_id"] === "string") {
    const tools = Array.isArray(msg["tools"]) ? msg["tools"].filter((t): t is string => typeof t === "string") : [];
    return [
      {
        kind: "init",
        sessionId: msg["session_id"],
        model: str(msg["model"]),
        cwd: str(msg["cwd"]),
        tools,
        permissionMode: str(msg["permissionMode"]),
      },
    ];
  }

  if ((type === "assistant" || type === "user") && isObj(msg["message"])) {
    const content = msg["message"]["content"];
    if (typeof content === "string") return type === "assistant" ? [{ kind: "text", text: content }] : [];
    if (!Array.isArray(content)) return [{ kind: "unknown", raw: msg }];
    const out: AgentEvent[] = [];
    for (const block of content) {
      if (!isObj(block)) continue;
      const bt = block["type"];
      if (bt === "text" && typeof block["text"] === "string") {
        if (type === "assistant") out.push({ kind: "text", text: block["text"] });
      } else if (bt === "tool_use") {
        out.push({ kind: "tool_use", id: str(block["id"]) ?? "", name: str(block["name"]) ?? "", input: block["input"] });
      } else if (bt === "tool_result") {
        out.push({
          kind: "tool_result",
          toolUseId: str(block["tool_use_id"]) ?? "",
          content: block["content"],
          isError: block["is_error"] === true,
        });
      } else {
        out.push({ kind: "unknown", raw: block });
      }
    }
    return out;
  }

  if (type === "result") {
    return [
      {
        kind: "result",
        subtype: str(msg["subtype"]) ?? "unknown",
        isError: msg["is_error"] === true,
        result: str(msg["result"]),
        sessionId: str(msg["session_id"]),
        costUsd: num(msg["total_cost_usd"]),
        usage: toUsage(msg["usage"]),
        numTurns: num(msg["num_turns"]),
        durationMs: num(msg["duration_ms"]),
      },
    ];
  }

  return [{ kind: "unknown", raw: msg }];
}
