// project-contract (v0.9.6): what Loomwork sends to Claude names Loomwork, never the old name.
import { describe, expect, it } from "vitest";
import { buildPlanPrompt } from "../commander/plan";
import { buildReviewPrompt } from "../commander/review";
import { UNITY_CONTEXT_MARKDOWN } from "../engines/unity/context";
import { manualEditBrief, quickChangeBrief } from "./brief";

const OLD = /greenlight/i;

describe("agent-facing text", () => {
  it("quick change and manual edit briefs say Loomwork, not Greenlight", () => {
    const code = quickChangeBrief({ title: "Fix jump", instruction: "Make the jump higher.", target: { kind: "code", paths: ["Assets/Game/Jump.cs"] } });
    expect(code).toContain("Loomwork squashes the checkpoints when it merges.");
    const asset = quickChangeBrief({
      title: "Greener frog",
      instruction: "Make it greener.",
      target: { kind: "asset", assetPath: "export/Frog.glb", assetName: "Frog", area: "Enemies", exportSource: "code", provider: "Game.Art.LoomworkAssets", providerKey: "Enemies/Frog" },
    });
    expect(asset).toContain("built in code by the `LoomworkAssets()` provider `Game.Art.LoomworkAssets`");
    const unknown = quickChangeBrief({
      title: "Frog",
      instruction: "Bigger.",
      target: { kind: "asset", assetPath: "export/Frog.glb", assetName: "Frog", area: "Enemies", providerKey: "Enemies/Frog" },
    });
    expect(unknown).toContain("`LoomworkAssets()` provider `(unknown)`");
    for (const text of [code, asset, unknown, manualEditBrief("Tweak colours")]) expect(text).not.toMatch(OLD);
  });

  it("a game that still uses the old provider name gets a brief that names its real method", () => {
    const b = quickChangeBrief({
      title: "Frog",
      instruction: "Bigger.",
      target: { kind: "asset", assetPath: "export/Frog.glb", assetName: "Frog", area: "Enemies", provider: "Game.Art.GreenlightAssets", providerKey: "Enemies/Frog" },
    });
    expect(b).toContain("built in code by the `GreenlightAssets()` provider `Game.Art.GreenlightAssets`");
  });

  it("the commander's planning and review prompts and the CLAUDE.md rules don't name Greenlight", () => {
    const plan = buildPlanPrompt({ waveN: 3, designText: "Frogs hop.", claudeMd: UNITY_CONTEXT_MARKDOWN, latestVersion: "0.2.0", previousErrors: ["x"] });
    const review = buildReviewPrompt({ slug: "frogs", stat: "a | 1 +", diff: "+x", report: "done", brief: "goal" });
    for (const text of [plan, review, UNITY_CONTEXT_MARKDOWN]) expect(text).not.toMatch(OLD);
    expect(UNITY_CONTEXT_MARKDOWN).toContain("Loomwork squashes them into one commit");
  });
});
