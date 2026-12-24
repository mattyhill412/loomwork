import { describe, expect, it } from "vitest";
import { buildPlanPrompt, computeVersionImpact, extractJson, validatePlan } from "./plan";
import { buildReviewPrompt, parseReview, truncateDiff } from "./review";
import { INVALID_PLAN, task, VALID_PLAN } from "./testkit";

describe("validatePlan", () => {
  it("accepts a valid plan and numbers the questions", () => {
    const v = validatePlan(VALID_PLAN);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.plan.tasks.map((t) => t.slug)).toEqual(["alpha", "beta", "gamma"]);
    expect(v.plan.tasks[2].after).toBe("alpha");
    expect(v.plan.tasks[0].after).toBeUndefined();
    expect(v.plan.questions).toEqual([
      { id: 1, text: "Boss or no boss?", options: [{ label: "Boss", recommended: true }, { label: "No boss" }], pick: null },
    ]);
  });

  it("treats after: null as no dependency", () => {
    const v = validatePlan({ tasks: [{ ...task("a"), after: null }], checks: [] });
    expect(v.ok && v.plan.tasks[0].after).toBeUndefined();
  });

  it("collects every problem: bad slug, duplicate slug, unknown after, bad bump", () => {
    const v = validatePlan(INVALID_PLAN);
    expect(v.ok).toBe(false);
    if (v.ok) return;
    const all = v.errors.join("\n");
    expect(all).toMatch(/Bad_Slug.*kebab-case/);
    expect(all).toMatch(/beta.*more than one task/);
    expect(all).toMatch(/"nope", which isn't a task/);
    expect(all).toMatch(/bump.*one of letter, patch, minor, major/);
  });

  it("rejects self-references, cycles, missing fields and too many starters", () => {
    const self = validatePlan({ tasks: [task("a", { after: "a" })], checks: [] });
    expect(!self.ok && self.errors.join()).toMatch(/itself/);
    const cycle = validatePlan({ tasks: [task("a", { after: "b" }), task("b", { after: "a" })], checks: [] });
    expect(!cycle.ok && cycle.errors.join()).toMatch(/loops/);
    const missing = validatePlan({ tasks: [{ slug: "a", owns: "x" }], checks: [] });
    expect(!missing.ok && missing.errors.join("\n")).toMatch(/goal[\s\S]*brief[\s\S]*owns[\s\S]*editorSteps[\s\S]*bump/);
    const five = validatePlan({ tasks: ["a", "b", "c", "d", "e"].map((s) => task(s)), checks: [] });
    expect(!five.ok && five.errors.join()).toMatch(/5 tasks start at once/);
    expect(validatePlan({ tasks: [] }).ok).toBe(false);
    expect(validatePlan("nope").ok).toBe(false);
  });
});

describe("computeVersionImpact", () => {
  it("applies the biggest bump to the latest version", () => {
    const tasks = [task("a", { bump: "patch" }), task("b", { bump: "minor", why: "new boss" }), task("c", { bump: "letter" })];
    expect(computeVersionImpact(tasks, "v0.26.1a")).toEqual({
      bump: "minor",
      why: "Biggest bump is minor (b: new boss).",
      from: "v0.26.1a",
      next: "v0.27.0",
    });
  });

  it("starts at v0.1.0 when there are no versions", () => {
    expect(computeVersionImpact([task("a", { bump: "major" })], null).next).toBe("v0.1.0");
  });

  it("handles letters and majors", () => {
    expect(computeVersionImpact([task("a", { bump: "letter" })], "v0.26.1a").next).toBe("v0.26.1b");
    expect(computeVersionImpact([task("a", { bump: "patch" })], "v0.26.1a").next).toBe("v0.26.2");
    expect(computeVersionImpact([task("a", { bump: "major" })], "v0.26.1a").next).toBe("v1.0.0");
  });
});

describe("extractJson", () => {
  it("prefers a fenced json block, then the outermost object", () => {
    expect(extractJson('blah\n```json\n{"a":1}\n```\nmore {"b":2}')).toEqual({ a: 1 });
    expect(extractJson('```\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson('Sure: {"a":{"b":3}} done')).toEqual({ a: { b: 3 } });
    expect(() => extractJson("no json here")).toThrow(/didn't contain/);
  });
});

describe("buildPlanPrompt", () => {
  it("includes the design, CLAUDE.md, rules, bump rules, latest version and previous errors", () => {
    const p = buildPlanPrompt({
      waveN: 3,
      designText: "Add a frog boss.",
      claudeMd: "Never hand-edit .meta",
      latestVersion: "v0.26.1a",
      previousErrors: ["slug bad"],
    });
    for (const s of [
      "Add a frog boss.",
      "Never hand-edit .meta",
      "same scene, prefab or shared file",
      "At most 4 tasks",
      "**Goal**",
      "**Don't touch**",
      "editorSteps",
      "Breaks things for players",
      "v0.26.1a",
      "- slug bad",
      "```json",
    ]) {
      expect(p).toContain(s);
    }
    expect(buildPlanPrompt({ waveN: 0, designText: "x", claudeMd: null, latestVersion: null })).toContain("v0.1.0");
  });
});

describe("review helpers", () => {
  it("truncates long diffs but keeps the stat", () => {
    const diff = Array.from({ length: 10000 }, (_, i) => `+line ${i}`).join("\n");
    const cut = truncateDiff(diff, 1000);
    expect(cut.length).toBeLessThan(1200);
    expect(cut).toContain("diff truncated");
    const prompt = buildReviewPrompt({ slug: "a", stat: " a.txt | 5000 +", diff, report: "done", brief: "goal" });
    expect(prompt).toContain("a.txt | 5000 +");
    expect(prompt).toContain("diff truncated");
    expect(truncateDiff("short")).toBe("short");
  });

  it("parses verdicts strictly", () => {
    expect(parseReview({ verdict: "merge", review: "ok", reasons: ["x", 3] })).toEqual({ verdict: "merge", review: "ok", reasons: ["x"] });
    expect(() => parseReview({ verdict: "maybe", review: "ok" })).toThrow(/verdict/);
    expect(() => parseReview({ verdict: "merge", review: "" })).toThrow(/review text/);
  });
});

describe("computeVersionImpact with shipped-but-unpushed waves", () => {
  it("counts a pending minor before this wave's letter (v0.26.1a + [minor] + letter)", () => {
    const vi = computeVersionImpact([task("a", { bump: "letter" })], "v0.26.1a", ["minor"]);
    expect(vi).toMatchObject({ bump: "letter", from: "v0.26.1a", next: "v0.27.0a" });
    expect(vi.why).toMatch(/already make v0\.27\.0/);
  });

  it("no pending waves: a plain bump; nothing released yet: v0.1.0", () => {
    expect(computeVersionImpact([task("a", { bump: "letter" })], "v0.26.1a", []).next).toBe("v0.26.1b");
    expect(computeVersionImpact([task("a", { bump: "letter" })], null, ["minor"]).next).toBe("v0.1.0");
  });

  it("a pending major resets", () => {
    expect(computeVersionImpact([task("a", { bump: "patch" })], "v0.26.1a", ["letter", "major"]).next).toBe("v1.0.1");
  });
});
