import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "@shared/ipc";
import { buildArgs, runAgent } from "./runAgent";
import { fakeClaude, fixturePath, tempDir } from "./testkit";

describe("buildArgs", () => {
  it("uses the real flag names", () => {
    expect(
      buildArgs({
        model: "sonnet",
        permissionMode: "acceptEdits",
        sessionId: "s-1",
        appendSystemPrompt: "be brief",
        strictMcpConfig: true,
        mcpConfig: ["a.json"],
      }),
    ).toEqual([
      "-p", "--output-format", "stream-json", "--verbose",
      "--model", "sonnet",
      "--permission-mode", "acceptEdits",
      "--session-id", "s-1",
      "--append-system-prompt", "be brief",
      "--strict-mcp-config",
      "--mcp-config", "a.json",
    ]);
    expect(buildArgs({ resume: "r-1" })).toContain("--resume");
    expect(() => buildArgs({ sessionId: "a", resume: "b" })).toThrow();
  });
});

describe("runAgent (fake claude)", () => {
  it("streams events, reports session id and usage, sends the prompt on stdin, writes a transcript", async () => {
    const dir = tempDir();
    const record = join(dir, "record.json");
    const h = runAgent({
      claude: fakeClaude({ FAKE_CLAUDE_FIXTURE: fixturePath("tool-use.jsonl"), FAKE_CLAUDE_RECORD: record }),
      prompt: "Read the README",
      cwd: dir,
      logsDir: join(dir, "logs"),
      runId: "run-1",
      strictMcpConfig: true,
    });
    const seen: AgentEvent[] = [];
    h.onEvent((e) => seen.push(e));
    const iterated: AgentEvent[] = [];
    for await (const e of h) iterated.push(e);
    const exit = await h.done;

    expect(exit).toMatchObject({
      exitCode: 0,
      cancelled: false,
      isError: false,
      sessionId: "00000000-0000-4000-8000-000000000002",
      result: "It says Hello.",
      costUsd: 0.01,
      usage: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 100, cacheCreationInputTokens: 0 },
    });
    expect(h.sessionId).toBe("00000000-0000-4000-8000-000000000002");
    const kinds = seen.filter((e) => e.kind !== "stderr").map((e) => e.kind);
    expect(kinds).toEqual(["init", "text", "tool_use", "tool_result", "text", "result"]);
    expect(seen.some((e) => e.kind === "stderr" && e.text === "fake-claude: done")).toBe(true);
    expect(iterated).toEqual(seen);

    const rec = JSON.parse(readFileSync(record, "utf8")) as { argv: string[]; stdin: string };
    expect(rec.stdin).toBe("Read the README");
    expect(rec.argv).toContain("--strict-mcp-config");

    const lines = readFileSync(exit.transcriptPath, "utf8").trim().split("\n");
    expect(exit.transcriptPath).toBe(join(dir, "logs", "run-1.jsonl"));
    expect(lines).toHaveLength(6);
    // stdout and stderr are separate pipes, so their relative order isn't fixed.
    expect(lines.map((l) => JSON.parse(l))).toContainEqual({ type: "greenlight_stderr", text: "fake-claude: done" });
    expect(lines.filter((l) => !l.includes("greenlight_stderr"))).toEqual(
      readFileSync(fixturePath("tool-use.jsonl"), "utf8").trim().split(/\r?\n/),
    );
  });

  it("marks a non-zero exit as an error", async () => {
    const dir = tempDir();
    const h = runAgent({ claude: fakeClaude({ FAKE_CLAUDE_EXIT: "3" }), prompt: "x", cwd: dir, logsDir: dir });
    expect(await h.done).toMatchObject({ exitCode: 3, isError: true, cancelled: false });
  });

  it("cancel() stops a running agent", async () => {
    const dir = tempDir();
    const h = runAgent({
      claude: fakeClaude({ FAKE_CLAUDE_FIXTURE: fixturePath("hello.jsonl"), FAKE_CLAUDE_HANG: "1" }),
      prompt: "x",
      cwd: dir,
      logsDir: dir,
    });
    await new Promise<void>((resolve) => h.onEvent((e) => e.kind === "result" && resolve()));
    h.cancel();
    const exit = await h.done;
    expect(exit.cancelled).toBe(true);
    expect(exit.isError).toBe(true);
    expect(exit.sessionId).toBe("00000000-0000-4000-8000-000000000001");
  }, 15_000);

  it("resolves with an error when the binary is missing", async () => {
    const dir = tempDir();
    const h = runAgent({ claude: { path: join(dir, "nope.exe") }, prompt: "x", cwd: dir, logsDir: dir });
    const exit = await h.done;
    expect(exit.error).toBeTruthy();
    expect(exit.isError).toBe(true);
  });
});
