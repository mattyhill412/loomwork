import { describe, expect, it } from "vitest";
import type { ShowModelsRequest } from "@shared/wave17";
import { cleanFindings, showModelsBrief } from "./modelsBrief";

const builder = (symbol: string, models = 1) => ({ name: symbol, symbol, path: `Assets/Scripts/${symbol}.cs`, line: 12, models });
const findings = (over: Partial<ShowModelsRequest["coverage"]> = {}): ShowModelsRequest["coverage"] => ({
  missing: [{ area: "Enemies", builders: [builder("FrogBuilder.Build"), builder("CrabBuilder.Build", 4)] }],
  aboutMissing: 5,
  hasProvider: false,
  ...over,
});

describe("the brief for models built in code", () => {
  it("asks for the documented provider form and carries the scan's findings", () => {
    const b = showModelsBrief(findings());
    expect(b).toContain("public static IEnumerable<KeyValuePair<string, Func<GameObject>>> LoomworkAssets()");
    expect(b).toContain("**Enemies**");
    expect(b).toContain("- `FrogBuilder.Build` in `Assets/Scripts/FrogBuilder.Build.cs:12`\n");
    expect(b).toContain("- `CrabBuilder.Build` in `Assets/Scripts/CrabBuilder.Build.cs:12` (seems to build 4 variants)");
    expect(b).toContain("about 5 models");
    expect(b).toContain("The game has no provider yet.");
  });

  it("asks for everything the view needs", () => {
    const b = showModelsBrief(findings());
    for (const s of ["and their variants", "one small file per area", "Never copy it", "smallest safe refactor", "Stable keys", "child parts", "sensible pose", "No leftovers", "List what you left out, and why, in the report", "Editor only"]) {
      expect(b).toContain(s);
    }
    // The same commit and report rules as every quick change.
    expect(b).toContain("## Commits");
    expect(b).toContain("**Summary**, **Files**");
  });

  it("extends an existing provider instead of writing a new one", () => {
    const b = showModelsBrief(findings({ hasProvider: true }));
    expect(b).toContain("The game already has a provider");
    expect(b).toContain("`GreenlightAssets()`");
    expect(b).not.toContain("has no provider yet");
  });

  it("caps a huge list and copes with an empty one", () => {
    const many = showModelsBrief(findings({ missing: [{ area: "Props", builders: Array.from({ length: 450 }, (_, i) => builder(`P${i}.Build`)) }] }));
    expect(many.match(/^- `P\d+\.Build`/gm)).toHaveLength(400);
    expect(many).toContain("…and 50 more.");
    expect(showModelsBrief(findings({ missing: [] }))).toContain("Search the code yourself.");
  });

  it("checks what the window sent", () => {
    expect(cleanFindings(null)).toEqual({ missing: [], aboutMissing: 0, hasProvider: false });
    expect(
      cleanFindings({ missing: [{ area: "A\n# Injected", builders: [{ symbol: "X.Y\nZ", path: "Assets/x.cs", line: "no", models: -1 }, { symbol: 4 }] }, { area: "B" }, 7], aboutMissing: "many", hasProvider: "yes" }),
    ).toEqual({ missing: [{ area: "A # Injected", builders: [{ name: "X.Y Z", symbol: "X.Y Z", path: "Assets/x.cs", line: 1, models: 1 }] }], aboutMissing: 0, hasProvider: false });
  });
});
