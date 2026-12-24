// The brief for "Show models built in code": write (or extend) the game's LoomworkAssets() provider, so the Assets
// view can export every model the game builds in C#. See docs/asset-export.md.
import { PRODUCT_NAME } from "@shared/wave14";
import { SHOW_MODELS_TITLE, type ModelBuilder, type ShowModelsRequest } from "@shared/wave17";
import { LEGACY_PROVIDER_METHOD, PROVIDER_METHOD } from "../engines/unity/assetExport";
import { closingLines, code } from "./brief";

type Findings = ShowModelsRequest["coverage"];

/** More than this and the brief says "and more": the worker searches the code itself anyway. */
const MAX_LISTED = 400;

const oneLine = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 300) : "");
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/** The findings as the window sent them, checked: plain one-line strings and whole numbers only. */
export function cleanFindings(raw: unknown): Findings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const missing = (Array.isArray(r.missing) ? r.missing : []).flatMap((g: unknown) => {
    const group = (g && typeof g === "object" ? g : {}) as Record<string, unknown>;
    const builders = (Array.isArray(group.builders) ? group.builders : []).flatMap((b: unknown): ModelBuilder[] => {
      const x = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
      const symbol = oneLine(x.symbol);
      const path = oneLine(x.path);
      return symbol && path ? [{ name: oneLine(x.name) || symbol, symbol, path, line: count(x.line) || 1, models: count(x.models) || 1 }] : [];
    });
    return builders.length ? [{ area: oneLine(group.area) || "Other", builders }] : [];
  });
  return { missing, aboutMissing: count(r.aboutMissing), hasProvider: r.hasProvider === true };
}

function findingLines(f: Findings): string[] {
  if (!f.missing.length) return ["The scan found nothing in particular. Search the code yourself."];
  const out: string[] = [];
  let listed = 0;
  for (const g of f.missing) {
    const shown = g.builders.slice(0, Math.max(0, MAX_LISTED - listed));
    if (!shown.length) break;
    listed += shown.length;
    out.push(`**${g.area}**`, "");
    for (const b of shown) out.push(`- ${code(b.symbol)} in ${code(`${b.path}:${b.line}`)}${b.models > 1 ? ` (seems to build ${b.models} variants)` : ""}`);
    out.push("");
  }
  const total = f.missing.reduce((n, g) => n + g.builders.length, 0);
  if (total > listed) out.push(`…and ${total - listed} more.`);
  return out;
}

export function showModelsBrief(f: Findings): string {
  const old = code(`${LEGACY_PROVIDER_METHOD}()`);
  const method = code(`${PROVIDER_METHOD}()`);
  return [
    `# Quick change: ${SHOW_MODELS_TITLE}`,
    "",
    "A change the user asked for outside any wave. It merges through the usual integration test-merge.",
    "",
    "## Goal",
    "",
    `This game builds models in C# instead of shipping model files. ${PRODUCT_NAME}'s Assets view can only show them when the game hands them over through an editor-only **provider**.`,
    f.hasProvider
      ? `The game already has a provider (search for ${method}, or the older ${old}). Keep its keys as they are and add every model it's missing.`
      : "The game has no provider yet. Write one that covers **every** distinct model the game builds in code.",
    "",
    "Nothing may change for players: same look, same behaviour, no new code in the player build.",
    "",
    "## What the provider looks like",
    "",
    `Any ${code("public static")} method named ${method} with no parameters. ${PRODUCT_NAME} finds it by name during a batch-mode export, so the game needs no reference to ${PRODUCT_NAME}. There can be several, one per class.`,
    "",
    "```csharp",
    "using System;",
    "using System.Collections.Generic;",
    "using UnityEngine;",
    "",
    "public static class EnemyModels",
    "{",
    `    public static IEnumerable<KeyValuePair<string, Func<GameObject>>> ${PROVIDER_METHOD}()`,
    "    {",
    '        yield return Model("Enemies/Frog", () => FrogBuilder.Build(boss: false));',
    '        yield return Model("Enemies/Frog Boss", () => FrogBuilder.Build(boss: true));',
    "    }",
    "",
    "    static KeyValuePair<string, Func<GameObject>> Model(string key, Func<GameObject> build) =>",
    "        new KeyValuePair<string, Func<GameObject>>(key, build);",
    "}",
    "```",
    "",
    `Use this ${code("Func<GameObject>")} form: each model is built on its own, so one that throws doesn't lose the others. Do all the work inside the function, not while listing.`,
    "",
    "## What to cover",
    "",
    "Every distinct model: characters, enemies **and their variants**, weapons, items, props, buildings and level pieces. If one builder makes several looks (an enum, a tier, a boss flag), list each look. When the game keeps its models in a table or an enum, loop over that, so new ones show up by themselves.",
    "",
    `${PRODUCT_NAME} read the code and found these likely builders that aren't shown yet (about ${f.aboutMissing} models). It's a rough scan, not a list to tick off: it can miss builders and it can name helpers that aren't models. Search the code yourself too.`,
    "",
    ...findingLines(f),
    "",
    "Leave out effects, particles, UI, debug drawing, colliders and helpers that only make a part of something else. List what you left out, and why, in the report.",
    "",
    "## Rules",
    "",
    "- **Editor only.** Put the files in an `Editor` folder, one small file per area (for example `EnemyModels.cs`, `PropModels.cs`). If the game's scripts belong to an `.asmdef`, an `Editor` folder under it needs its own editor-only `.asmdef` that references the game's.",
    "- **Call the game's real builder code.** Never copy it, so the view shows exactly what the game shows, and keeps doing so when the game changes.",
    "- **It runs outside Play mode.** `Awake` and `Start` don't run, there's no game state and no loaded level. If a builder can't work like that, make the smallest safe refactor: usually moving the mesh-building part into a static method that the game calls too. The game must behave exactly as before.",
    "- Don't use `Object.Destroy`, coroutines or `renderer.material` in code the provider reaches: they fail or leak outside Play mode. `DestroyImmediate` and `sharedMaterial` work, but only change game code where the export needs it.",
    '- **Stable keys**, `"Area/Name"`: the part of the game, then the model\'s name in plain words. Unique, and never made from an index, a random value or the date.',
    '- **Meaningful names for child parts** ("Body", "Left Arm", "Lantern"): the user will click parts to change them. Rename objects still called "GameObject", "Cube" or "Quad" where they\'re built, unless other code finds them by that name.',
    "- **A sensible pose:** upright, facing forward, at its normal size, at the origin, idle. Fixed random seeds.",
    "- **No leftovers:** each function returns one root object with everything under it, and leaves nothing else in the scene.",
    "- Never edit scenes, prefabs or ProjectSettings.",
    "- Keep every public type, method and asset name other code uses working.",
    "",
    "## Acceptance",
    "",
    "- The compile check passes (the worker contract's check script prints its OK line), and existing tests still pass.",
    "- An EditMode test goes through every provider: keys are unique and have an area, and each function returns an object with at least one mesh and leaves nothing else in the scene. It destroys what it builds.",
    "- The report lists, per area, how many models the provider covers, every game file you refactored and why it's safe, and what you left out and why.",
    "",
    ...closingLines(),
  ].join("\n");
}
