import { describe, expect, it } from "vitest";
import type { AgentEvent, AgentEventMessage } from "@shared/ipc";
import {
  ACTIVITY_LOG_SIZE,
  describeEvent,
  describeTool,
  firstLine,
  formatElapsed,
  IDLE_ACTIVITY,
  reduceActivity,
  shortPath,
  START_ACTIVITY,
  type ActivityState,
} from "./agentActivity";

const PREFIX = "commander-plan-";
const tool = (name: string, input: unknown): AgentEvent => ({ kind: "tool_use", id: "t", name, input });
const init: AgentEvent = { kind: "init", sessionId: "s", tools: [] };
const msg = (agentId: string, event: AgentEvent): AgentEventMessage => ({ agentId, event });
const fold = (s: ActivityState, ...ms: AgentEventMessage[]): ActivityState => ms.reduce((acc, m) => reduceActivity(acc, m, PREFIX), s);

describe("describeTool", () => {
  it("Read names the file", () => {
    expect(describeTool("Read", { file_path: "C:\\games\\orchard\\Assets\\Scripts\\SeedCatalog.cs" })).toBe("Reading SeedCatalog.cs");
    expect(describeTool("Read", { file_path: "/a/b/notes.md" })).toBe("Reading notes.md");
    expect(describeTool("Read", {})).toBe("Reading a file");
  });
  it("Grep and Glob search the code", () => {
    expect(describeTool("Grep", { pattern: "class Seed" })).toBe("Searching the code for “class Seed”");
    expect(describeTool("Glob", { pattern: "**/*.cs" })).toBe("Searching the code for “**/*.cs”");
    expect(describeTool("Grep", null)).toBe("Searching the code");
  });
  it("Bash runs a command, without showing it", () => {
    expect(describeTool("Bash", { command: "git log --oneline" })).toBe("Running a command");
  });
  it("other tools fall back to Using <tool>", () => {
    expect(describeTool("WebFetch", { url: "x" })).toBe("Using WebFetch");
    expect(describeTool("", undefined)).toBe("Using a tool");
  });
  it("cuts very long search patterns", () => {
    const line = describeTool("Grep", { pattern: "x".repeat(200) });
    expect(line.length).toBeLessThan(80);
    expect(line.endsWith("…”")).toBe(true);
  });
});

describe("shortPath", () => {
  it("keeps only the file name", () => {
    expect(shortPath("D:\\very\\deep\\folder\\tree\\that\\goes\\on\\Player.cs")).toBe("Player.cs");
    expect(shortPath("Assets/Scenes/")).toBe("Scenes");
  });
  it("shortens long names but keeps the extension", () => {
    const out = shortPath(`/x/${"VeryLongGeneratedName".repeat(5)}.prefab`, 30);
    expect(out.length).toBe(30);
    expect(out.endsWith("….prefab")).toBe(true);
    expect(out.startsWith("VeryLong")).toBe(true);
  });
});

describe("text events", () => {
  it("use the first line with words, trimmed", () => {
    expect(describeEvent({ kind: "text", text: "  Looking at the seed system.  \nMore detail" })).toBe("Looking at the seed system.");
    expect(firstLine('```json\n{\n  "tasks": []')).toBe('"tasks": []');
    expect(firstLine("{\n}\n")).toBeNull();
    expect(describeEvent({ kind: "text", text: "a".repeat(300) })!.length).toBe(80);
  });
  it("non-activity and unknown events give null", () => {
    expect(describeEvent(init)).toBeNull();
    expect(describeEvent({ kind: "unknown", raw: {} })).toBeNull();
    expect(describeEvent({ kind: "stderr", text: "warn" })).toBeNull();
    expect(describeEvent({ kind: "tool_result", toolUseId: "t", content: "", isError: false })).toBeNull();
  });
});

describe("formatElapsed", () => {
  it("formats m:ss and h:mm:ss", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(84)).toBe("1:24");
    expect(formatElapsed(112.9)).toBe("1:52");
    expect(formatElapsed(3723)).toBe("1:02:03");
  });
});

describe("reduceActivity", () => {
  it("ignores everything until started", () => {
    expect(fold(IDLE_ACTIVITY, msg("commander-plan-1", init))).toBe(IDLE_ACTIVITY);
  });
  it("locks onto the first prefixed agent to init and ignores others", () => {
    const s = fold(
      START_ACTIVITY,
      msg("commander-plan-1", tool("Read", { file_path: "a.cs" })), // before init: not ours yet
      msg("worker-3", init),
      msg("commander-review-1", init),
      msg("commander-plan-1", init),
      msg("commander-plan-2", init),
      msg("commander-plan-2", tool("Read", { file_path: "other.cs" })),
      msg("worker-3", tool("Bash", {})),
      msg("commander-plan-1", tool("Read", { file_path: "mine.cs" })),
    );
    expect(s.agentId).toBe("commander-plan-1");
    expect(s.log.map((a) => a.text)).toEqual(["Reading mine.cs"]);
  });
  it("keeps the last 8, collapses repeats and stops at the result", () => {
    let s = fold(START_ACTIVITY, msg("commander-plan-1", init));
    for (let i = 0; i < 12; i++) s = fold(s, msg("commander-plan-1", tool("Read", { file_path: `f${i}.cs` })));
    s = fold(s, msg("commander-plan-1", tool("Read", { file_path: "f11.cs" })));
    expect(s.log).toHaveLength(ACTIVITY_LOG_SIZE);
    expect(s.log[0]!.text).toBe("Reading f4.cs");
    expect(s.log.at(-1)!.text).toBe("Reading f11.cs");
    s = fold(s, msg("commander-plan-1", { kind: "result", subtype: "success", isError: false, costUsd: 0.67, durationMs: 112000 }));
    expect(s.armed).toBe(false);
    expect(s.result).toEqual({ isError: false, costUsd: 0.67, durationMs: 112000, message: undefined });
    expect(fold(s, msg("commander-plan-1", tool("Bash", {})))).toBe(s);
  });
  it("keeps the error message of a failed result", () => {
    const s = fold(
      START_ACTIVITY,
      msg("commander-plan-1", init),
      msg("commander-plan-1", { kind: "result", subtype: "error_max_turns", isError: true, result: "Ran out of turns.\nmore" }),
    );
    expect(s.result).toMatchObject({ isError: true, message: "Ran out of turns." });
  });
});
