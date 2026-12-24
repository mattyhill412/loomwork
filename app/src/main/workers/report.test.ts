import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blockedSection, denialQuestion, permissionDenials } from "./report";

describe("blockedSection", () => {
  it("returns the Blocked section's text", () => {
    expect(blockedSection("## Summary\nx\n\n## Blocked\nWhich colour?\nRed or blue.\n\n## Testing\ny")).toBe(
      "Which colour?\nRed or blue.",
    );
  });
  it("reads 'Blocked / follow-ups' headings and bold headings, keeping sub-headings", () => {
    expect(blockedSection("## Blocked / follow-ups\n### Q\nWhich?\n## Next\n")).toBe("### Q\nWhich?");
    expect(blockedSection("**Summary**\nx\n**Blocked**\nWhich?\n**Testing**\nok")).toBe("Which?");
  });
  it("doesn't treat follow-up notes under a combined heading as a question", () => {
    const notes = "- **Teleprompter counting:** the 8th hit crits.\n- **Untuned constants:** jet altitude is a guess.";
    expect(blockedSection(`## Summary\nx\n## Blocked / follow-ups\n${notes}\n## Version impact\nminor`)).toBeNull();
    expect(blockedSection(`**Blocked / follow-ups**\n${notes}`)).toBeNull();
  });
  it("still reads a real question under a combined heading", () => {
    expect(blockedSection("## Blocked / follow-ups\n- Should the radius be 6 m or scale with stacks?\n- Note: x")).toContain("6 m");
    expect(blockedSection("## Blocked / follow-ups\nQuestion: which save slot do I use\n")).toContain("save slot");
  });
  it("keeps a plain Blocked heading's text as the question", () => {
    expect(blockedSection("## Blocked\nThe brief names two folders; I need the right one.\n## Follow-ups\n- y")).toBe(
      "The brief names two folders; I need the right one.",
    );
  });
  it("reads 'Nothing is blocking…', 'Not blocked' and 'No blockers' as not blocked", () => {
    for (const body of ["Nothing is blocking the task. Notes: a, b.", "Not blocked. Follow-ups: x", "No blockers; see below."])
      expect(blockedSection(`## Blocked\n${body}\n- more?`)).toBeNull();
  });
  it("treats empty, None and n/a as not blocked", () => {
    for (const body of ["", "None.", "None", "- None", "n/a", "None. Follow-up: tidy the CSS.", "Nothing."]) {
      expect(blockedSection(`## Summary\nx\n## Blocked / follow-ups\n${body}\n## Version impact\nminor`)).toBeNull();
    }
    expect(blockedSection("## Summary\nNo blocked section here.")).toBeNull();
  });
  it("ignores headings inside code fences and doesn't mistake 'Nonexistent' for None", () => {
    expect(blockedSection("```\n## Blocked\n```\n## Summary\nx")).toBeNull();
    expect(blockedSection("## Blocked\nNonexistent API: which one?")).toBe("Nonexistent API: which one?");
  });
});

describe("permissionDenials", () => {
  it("reads the last result line and describes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "greenlight-report-"));
    try {
      const p = join(dir, "t.jsonl");
      writeFileSync(
        p,
        [
          '{"type":"system","subtype":"init","session_id":"s"}',
          "not json",
          '{"type":"result","permission_denials":[{"tool_name":"Bash","tool_input":{"command":"rm -rf x"}},{"tool_name":"WebFetch","tool_input":{"url":"https://x.invalid"}}]}',
        ].join("\n"),
      );
      const d = permissionDenials(p);
      expect(d.map((x) => x.toolName)).toEqual(["Bash", "WebFetch"]);
      const q = denialQuestion(d);
      expect(q).toContain("2 permissions");
      expect(q).toContain("- Bash: rm -rf x");
      expect(q).toContain("- WebFetch: https://x.invalid");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("returns [] for a missing file or no denials", () => {
    expect(permissionDenials(join(tmpdir(), "no-such-greenlight-transcript.jsonl"))).toEqual([]);
  });
});
