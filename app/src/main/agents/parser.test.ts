import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LineSplitter, parseLine } from "./parser";

const fixture = (name: string): string => readFileSync(join(__dirname, "fixtures", name), "utf8");

describe("LineSplitter", () => {
  it("joins lines split across chunks and handles CRLF", () => {
    const s = new LineSplitter();
    expect(s.push('{"a":')).toEqual([]);
    expect(s.push('1}\r\n{"b"')).toEqual(['{"a":1}']);
    expect(s.push(":2}\n\n")).toEqual(['{"b":2}']);
    expect(s.flush()).toEqual([]);
  });

  it("flushes a final unterminated line", () => {
    const s = new LineSplitter();
    s.push('{"x":1}');
    expect(s.flush()).toEqual(['{"x":1}']);
  });

  it("parses the recorded fixture identically whatever the chunk size", () => {
    const text = fixture("hello.jsonl");
    const whole = new LineSplitter().push(text).flatMap(parseLine);
    for (const size of [1, 3, 17, 200]) {
      const s = new LineSplitter();
      const lines: string[] = [];
      for (let i = 0; i < text.length; i += size) lines.push(...s.push(text.slice(i, i + size)));
      lines.push(...s.flush());
      expect(lines.flatMap(parseLine)).toEqual(whole);
    }
  });
});

describe("parseLine", () => {
  it("maps the recorded run to typed events", () => {
    const events = new LineSplitter().push(fixture("hello.jsonl")).flatMap(parseLine);
    const kinds = events.map((e) => e.kind);
    expect(kinds).toEqual(["unknown", "unknown", "init", "text", "unknown", "result"]);
    expect(events[2]).toMatchObject({ kind: "init", sessionId: "00000000-0000-4000-8000-000000000001" });
    expect(events[3]).toEqual({ kind: "text", text: "OK" });
    expect(events[5]).toMatchObject({
      kind: "result",
      subtype: "success",
      isError: false,
      result: "OK",
      costUsd: 0.0023,
      numTurns: 1,
      usage: { inputTokens: 2, outputTokens: 4, cacheCreationInputTokens: 10710, cacheReadInputTokens: 17421 },
    });
  });

  it("maps tool use and tool results", () => {
    const events = new LineSplitter().push(fixture("tool-use.jsonl")).flatMap(parseLine);
    expect(events.find((e) => e.kind === "tool_use")).toEqual({
      kind: "tool_use",
      id: "toolu_fixture_1",
      name: "Read",
      input: { file_path: "README.md" },
    });
    expect(events.find((e) => e.kind === "tool_result")).toMatchObject({ toolUseId: "toolu_fixture_1", isError: false });
  });

  it("keeps unknown event types and non-JSON lines raw", () => {
    expect(parseLine('{"type":"future_thing","x":1}')).toEqual([{ kind: "unknown", raw: { type: "future_thing", x: 1 } }]);
    expect(parseLine("not json")).toEqual([{ kind: "unknown", raw: "not json" }]);
    expect(parseLine("42")).toEqual([{ kind: "unknown", raw: 42 }]);
    expect(
      parseLine('{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"hm"}]}}'),
    ).toEqual([{ kind: "unknown", raw: { type: "thinking", thinking: "hm" } }]);
  });
});
