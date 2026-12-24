// The .task/BRIEF.md body for a quick change, in the same shape as the commander's planned briefs
// (Goal, Owns, Interfaces, Acceptance, Don't touch) plus the worker contract's report sections.
import type { QuickChangeRequest, QuickChangeTarget } from "@shared/wave7";
import { PRODUCT_NAME } from "@shared/wave14"; // project-contract
import { LEGACY_PROVIDER_METHOD, PROVIDER_METHOD } from "../engines/unity/assetExport";

/** The user's words as a Markdown quote, line for line, so the worker sees exactly what was asked. */
export function quoteExactly(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
}

export const code = (s: string): string => {
  const ticks = Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length)) + 1;
  const fence = "`".repeat(ticks);
  return ticks > 1 ? `${fence} ${s} ${fence}` : `${fence}${s}${fence}`;
};

const SOURCE_TEXT: Record<NonNullable<Extract<QuickChangeTarget, { kind: "asset" }>["exportSource"]>, string> = {
  code: "Unity found this model in code (it's built by a script, not stored as a model file).",
  prefab: "Unity found this model in a prefab.",
  scene: "Unity found this model in a scene.",
};

/** project-contract: the provider method the game actually has ("Ns.Class.GreenlightAssets" from an older project keeps its name). */
function providerMethod(provider: string | undefined): string {
  const last = provider?.split(".").at(-1);
  return last === LEGACY_PROVIDER_METHOD ? LEGACY_PROVIDER_METHOD : PROVIDER_METHOD;
}

export function targetLines(t: QuickChangeTarget): string[] {
  if (t.kind === "code") {
    return ["The change is about these files:", "", ...t.paths.map((p) => `- ${code(p)}`)];
  }
  const out = [`- Asset: **${t.assetName}** (area: ${t.area})`, `- Path: ${code(t.assetPath)}`];
  if (t.exportSource) out.push(`- Where it comes from: ${SOURCE_TEXT[t.exportSource]}`);
  if (t.provider || t.providerKey) {
    out.push(
      `- This model is built in code by the ${code(`${providerMethod(t.provider)}()`)} provider ${code(t.provider ?? "(unknown)")} ` +
        `under key ${code(t.providerKey ?? "(unknown)")}: find and edit the code that builds it.`,
    );
  }
  if (/\.mat$/i.test(t.assetPath)) out.push("- It's a material: edit this material's properties.");
  return out;
}

function ownsLines(t: QuickChangeTarget): string[] {
  const where =
    t.kind === "code"
      ? "the files above, and whatever else this request clearly needs"
      : t.provider || t.providerKey
        ? "the code that builds this model, and whatever else this request clearly needs"
        : `${code(t.assetPath)} (or the files that make it), and whatever else this request clearly needs`;
  return [
    `- ${where[0].toUpperCase()}${where.slice(1)}.`,
    "- Change only what's needed for this request.",
    "- Never edit scenes, prefabs or ProjectSettings unless the request clearly needs it. If it does, say so in the report.",
  ];
}

/** The brief a quick-change worker gets. */
export function quickChangeBrief(req: Pick<QuickChangeRequest, "title" | "instruction" | "target">): string {
  return [
    `# Quick change: ${req.title.trim()}`,
    "",
    "A small change the user asked for outside any wave. It merges through the usual integration test-merge.",
    "",
    "## Goal",
    "",
    "The user asked, in their own words:",
    "",
    quoteExactly(req.instruction),
    "",
    "## Target",
    "",
    ...targetLines(req.target),
    "",
    "## Owns",
    "",
    ...ownsLines(req.target),
    "",
    "## Interfaces",
    "",
    "- Keep every public type, method and asset name other code uses working, unless the request is to change it.",
    "",
    "## Acceptance",
    "",
    "- The compile check passes (the worker contract's check script prints its OK line).",
    "- Existing tests still pass.",
    "",
    "## Don't touch",
    "",
    "- Scenes, prefabs and ProjectSettings (unless the request clearly needs them; then say so in the report).",
    "- Anything unrelated to this request.",
    "",
    ...closingLines(),
  ].join("\n");
}

/** How every quick change commits and reports. */
export function closingLines(): string[] {
  return [
    "## Commits",
    "",
    "- Commit a checkpoint after each meaningful step, with a message starting `wip: `. Checkpoints may skip the check.",
    `- The final commit must pass the check, and its message must not start with \`wip:\`. ${PRODUCT_NAME} squashes the checkpoints when it merges.`,
    "- Never amend or rebase commits that are already there.",
    "",
    "## Report",
    "",
    "When done, write `.task/REPORT.md` with these sections, as the worker contract says:",
    "**Summary**, **Files**, **Interfaces**, **Commander steps** (or \"None\"), **Testing**, **Version impact**, **Blocked** (\"None\", or only the question you are waiting on), **Follow-ups** (notes and next steps).",
    "If the request is unclear or blocked, write the question under **Blocked** and stop.",
    "",
  ];
}

/** The brief file in a manual edit's copy: there's no agent, but the commander's review reads it for context. */
export function manualEditBrief(title: string): string {
  return [
    `# Manual edit: ${title.trim()}`,
    "",
    "The user is editing files by hand in this copy. No agent works here.",
    "Review the diff as a small, focused hand edit with this title.",
    "",
  ].join("\n");
}
