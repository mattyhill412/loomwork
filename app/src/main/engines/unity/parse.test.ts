import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { countCompileWarnings, parseCompileErrors, parseNUnitXml, summarizeCompile, summarizeTests } from "./parse";

const fixture = (name: string): string => readFileSync(join(__dirname, "fixtures", name), "utf8");

describe("compile log parsing", () => {
  it("reports OK with deduplicated warnings", () => {
    const s = summarizeCompile(fixture("compile-ok.txt"), 0, "x.log");
    expect(s).toEqual({ ok: true, headline: "Compile OK (2 warnings)", errors: [], logPath: "x.log" });
  });

  it("singular warning", () => {
    expect(summarizeCompile("a.cs(1,1): warning CS0168: x", 0).headline).toBe("Compile OK (1 warning)");
    expect(countCompileWarnings("")).toBe(0);
  });

  it("parses error CS lines with file, line and message, deduplicated", () => {
    const errors = parseCompileErrors(fixture("compile-errors.txt"));
    expect(errors).toEqual([
      { file: "Assets/Game/Scripts/Player.cs", line: 12, message: "CS0103: The name 'speed' does not exist in the current context" },
      { file: "Assets/Game/Scripts/Tower.cs", line: 3, message: "CS1002: ; expected" },
      { message: "CS2001: Source file 'Missing.cs' could not be found." },
    ]);
    const s = summarizeCompile(fixture("compile-errors.txt"), 1);
    expect(s.ok).toBe(false);
    expect(s.headline).toBe("3 compile errors");
  });

  it("CS errors win even when Unity exits 0", () => {
    expect(summarizeCompile("a.cs(1,1): error CS0001: bad", 0)).toMatchObject({ ok: false, headline: "1 compile error" });
  });

  it("an unexpected non-zero exit without CS errors is a failure with the last error lines", () => {
    const s = summarizeCompile(fixture("crash.txt"), 199);
    expect(s.ok).toBe(false);
    expect(s.headline).toBe("Unity exited with code 199 and no compile errors");
    expect(s.errors.map((e) => e.message)).toEqual([
      "An error occurred while resolving packages:",
      "com.example.thing: Error when executing git command. git: command not found",
      "NullReferenceException: Object reference not set to an instance of an object",
    ]);
  });

  it("an empty log with a crash code still explains itself", () => {
    const s = summarizeCompile("", null);
    expect(s.ok).toBe(false);
    expect(s.headline).toContain("unknown");
    expect(s.errors).toHaveLength(1);
  });
});

describe("NUnit XML parsing", () => {
  it("reads counts and failed tests with CDATA messages", () => {
    const r = parseNUnitXml(fixture("results-failed.xml"))!;
    expect(r).toMatchObject({ total: 4, passed: 2, failed: 1, skipped: 1, inconclusive: 0 });
    expect(r.failures).toEqual([{ name: "Game.Tests.ScoreTests.Caps(100)", message: "Expected: 100\n  But was:  150" }]);
  });

  it("returns null without a test-run", () => {
    expect(parseNUnitXml("<nope/>")).toBeNull();
  });

  it("decodes entities in non-CDATA messages", () => {
    const xml = `<test-run total="1" passed="0" failed="1" skipped="0"><test-case fullname="A.B" result="Failed"><failure><message>x &lt; y &amp; z</message></failure></test-case></test-run>`;
    expect(parseNUnitXml(xml)!.failures).toEqual([{ name: "A.B", message: "x < y & z" }]);
  });

  it("summarizes failures, passes, empty runs and missing results", () => {
    const failed = summarizeTests("edit", "", fixture("results-failed.xml"), 2);
    expect(failed).toMatchObject({ ok: false, headline: "1 EditMode test failed", tests: { passed: 2, failed: 1, skipped: 1 } });
    expect(failed.errors).toEqual([{ message: "Game.Tests.ScoreTests.Caps(100): Expected: 100\n  But was:  150" }]);
    expect(failed.failedTests).toEqual(["Game.Tests.ScoreTests.Caps(100)"]);

    expect(summarizeTests("play", "", fixture("results-passed.xml"), 0)).toMatchObject({ ok: true, headline: "3 PlayMode tests passed" });
    expect(summarizeTests("edit", "", `<test-run total="0" passed="0" failed="0" skipped="0"></test-run>`, 0)).toMatchObject({
      ok: false,
      headline: "No EditMode tests ran",
    });
    expect(summarizeTests("edit", fixture("crash.txt"), null, 1)).toMatchObject({ ok: false, headline: "No EditMode test results (Unity exit code 1)" });
    expect(summarizeTests("edit", fixture("compile-errors.txt"), null, 1)).toMatchObject({ ok: false, headline: "3 compile errors" });
  });
});
