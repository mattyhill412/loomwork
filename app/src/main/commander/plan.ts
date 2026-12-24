// Planning: the prompt the commander sends, the JSON schema for its reply, and strict validation of that reply.
// Pure functions (no processes, no files) so they're easy to test.
import { isTestLevel } from "@shared/wave9";
import { BUMP_ORDER, BUMP_RULES, bumpVersion, highestBump, pendingVersion, type Bump } from "@shared/version";
import type { CommanderQuestion, PlannedTask, WavePlan } from "@shared/wave";

/** Most tasks that may start at once (tasks without `after`). Matches the machine-wide worker cap. */
export const MAX_PARALLEL_START = 4;

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SLUG_LENGTH = 40;

/** JSON Schema for `claude --json-schema`. The same shape is described in the prompt for the fenced-block fallback. */
export const PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["tasks", "checks"],
  properties: {
    tasks: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["slug", "goal", "owns", "uses", "editorSteps", "bump", "why", "brief"],
        properties: {
          slug: { type: "string" },
          goal: { type: "string" },
          owns: { type: "array", items: { type: "string" } },
          uses: { type: "array", items: { type: "string" } },
          after: { type: ["string", "null"] },
          editorSteps: { type: "boolean" },
          bump: { type: "string", enum: [...BUMP_ORDER] },
          why: { type: "string" },
          brief: { type: "string" },
        },
      },
    },
    checks: { type: "array", items: { type: "string" } },
    questions: {
      type: "array",
      items: {
        type: "object",
        required: ["text", "options"],
        properties: {
          text: { type: "string" },
          options: {
            type: "array",
            items: {
              type: "object",
              required: ["label"],
              properties: { label: { type: "string" }, recommended: { type: "boolean" }, detail: { type: "string" } },
            },
          },
        },
      },
    },
  },
} as const;

export interface PlanPromptInput {
  waveN: number;
  designText: string;
  claudeMd: string | null;
  latestVersion: string | null;
  /** Validation errors from the previous attempt, for the single retry. */
  previousErrors?: string[];
}

export function buildPlanPrompt(i: PlanPromptInput): string {
  const bumpRules = BUMP_ORDER.slice()
    .reverse()
    .map((b) => `- ${b}: ${BUMP_RULES[b]}`)
    .join("\n");
  const parts = [
    `You are the commander for wave ${i.waveN} of this game project. Split the wave's design into tasks for parallel worker agents.`,
    `You are read-only: look around the project (Read, Grep, Glob) but don't change anything. Reply with the plan only.`,
    "",
    "## Planning rules",
    "- Tasks must be independent: each worker runs in its own git worktree off `dev` and can't see the others' work.",
    "- No two tasks may edit the same scene, prefab or shared file unless one has `after` set to the other (it then starts only once the other is merged).",
    `- At most ${MAX_PARALLEL_START} tasks may start at once (tasks without \`after\`).`,
    `- Slugs are kebab-case (lowercase letters, digits and single dashes, at most ${MAX_SLUG_LENGTH} characters) and unique. Each becomes the branch \`task/<slug>\`.`,
    "- `after` is the slug of another task in this plan, or null.",
    "- Set `editorSteps` to true if the worker will have to leave steps for someone to do by hand in the engine editor.",
    "- `owns` lists the folders/files the task owns (globs relative to the project root); `uses` lists the interfaces it consumes.",
    "- Each task's `brief` is the full markdown the worker receives as .task/BRIEF.md, with these sections: **Goal**, **Owns** (scope), **Interfaces** (what it uses and what it must provide), **Acceptance** (how we know it's done, including tests), **Don't touch**. Mention editor steps in the brief when there are any.",
    "- Give each task a version `bump` and a one-line `why`.",
    "- `checks`: plain-English checks you ran on the plan (for example, no shared scene edits, shared files sequenced with `after`).",
    "- `questions` (optional): anything you need the user to decide, each with 2–4 options; mark the one you recommend.",
    "",
    "## Version rules",
    bumpRules,
    "",
    `Latest released version: ${i.latestVersion ?? "none yet (the first release will be v0.1.0)"}. Don't compute the next version yourself; just pick each task's bump.`,
    "",
    "## Reply format",
    "If you were given a JSON schema for structured output, use it. Otherwise reply with a single fenced ```json block, and nothing else, of this shape:",
    "```",
    '{"tasks":[{"slug":"…","goal":"…","owns":["…"],"uses":["…"],"after":null,"editorSteps":false,"bump":"minor","why":"…","brief":"…"}],"checks":["…"],"questions":[{"text":"…","options":[{"label":"…","recommended":true,"detail":"…"}]}]}',
    "```",
    "",
    "## Project CLAUDE.md",
    i.claudeMd?.trim() ? i.claudeMd.trim() : "(none)",
    "",
    `## Wave ${i.waveN} design`,
    i.designText.trim(),
  ];
  if (i.previousErrors && i.previousErrors.length > 0) {
    parts.push(
      "",
      "## Your previous reply was rejected",
      "Fix these problems and reply with the whole plan again:",
      ...i.previousErrors.map((e) => `- ${e}`),
    );
  }
  return parts.join("\n");
}

/** Finds the JSON in a reply: a fenced ```json block, any fenced block, or the outermost {...}. */
export function extractJson(text: string): unknown {
  const fences = [...text.matchAll(/```([a-zA-Z]*)\s*\n([\s\S]*?)```/g)];
  const preferred = fences.find((f) => f[1].toLowerCase() === "json") ?? fences[0];
  const candidates: string[] = [];
  if (preferred) candidates.push(preferred[2]);
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      // try the next candidate
    }
  }
  throw new Error("The reply didn't contain a JSON object.");
}

export interface RawPlan {
  tasks: PlannedTask[];
  checks: string[];
  questions: CommanderQuestion[];
}

export type PlanValidation = { ok: true; plan: RawPlan } | { ok: false; errors: string[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

/** Strictly validates the model's plan. Collects every problem so a retry can fix them all at once. */
export function validatePlan(raw: unknown): PlanValidation {
  const errors: string[] = [];
  if (!isObj(raw)) return { ok: false, errors: ["The reply must be a JSON object with `tasks` and `checks`."] };
  if (!Array.isArray(raw.tasks) || raw.tasks.length === 0) {
    return { ok: false, errors: ["`tasks` must be a non-empty array."] };
  }
  const tasks: PlannedTask[] = [];
  const seen = new Set<string>();
  raw.tasks.forEach((t, i) => {
    const at = `tasks[${i}]`;
    if (!isObj(t)) {
      errors.push(`${at} must be an object.`);
      return;
    }
    const slug = t.slug;
    const name = typeof slug === "string" && slug ? `${at} (${slug})` : at;
    if (typeof slug !== "string" || !SLUG_PATTERN.test(slug) || slug.length > MAX_SLUG_LENGTH) {
      errors.push(`${name}: slug must be kebab-case (a-z, 0-9, single dashes), at most ${MAX_SLUG_LENGTH} characters.`);
    } else if (seen.has(slug)) {
      errors.push(`${name}: slug is used by more than one task.`);
    }
    if (typeof slug === "string") seen.add(slug);
    for (const f of ["goal", "why", "brief"] as const) {
      if (typeof t[f] !== "string" || !(t[f] as string).trim()) errors.push(`${name}: \`${f}\` must be a non-empty string.`);
    }
    if (!isStrArray(t.owns)) errors.push(`${name}: \`owns\` must be an array of strings.`);
    if (t.uses !== undefined && !isStrArray(t.uses)) errors.push(`${name}: \`uses\` must be an array of strings.`);
    if (typeof t.editorSteps !== "boolean") errors.push(`${name}: \`editorSteps\` must be true or false.`);
    if (typeof t.bump !== "string" || !BUMP_ORDER.includes(t.bump as Bump)) {
      errors.push(`${name}: \`bump\` must be one of ${BUMP_ORDER.join(", ")}.`);
    }
    if (t.after !== undefined && t.after !== null && typeof t.after !== "string") {
      errors.push(`${name}: \`after\` must be a slug or null.`);
    }
    const task: PlannedTask = {
      slug: String(slug ?? ""),
      goal: String(t.goal ?? ""),
      owns: isStrArray(t.owns) ? t.owns : [],
      uses: isStrArray(t.uses) ? t.uses : [],
      editorSteps: t.editorSteps === true,
      bump: (t.bump as Bump) ?? "patch",
      why: String(t.why ?? ""),
      brief: String(t.brief ?? ""),
    };
    if (typeof t.after === "string" && t.after) task.after = t.after;
    if (isTestLevel(t.testLevel)) task.testLevel = t.testLevel; // test-speed: picked in the plan modal, never by the commander
    tasks.push(task);
  });

  const bySlug = new Map(tasks.map((t) => [t.slug, t]));
  for (const t of tasks) {
    if (t.after === undefined) continue;
    if (t.after === t.slug) errors.push(`${t.slug}: \`after\` can't be the task itself.`);
    else if (!bySlug.has(t.after)) errors.push(`${t.slug}: \`after\` is "${t.after}", which isn't a task in this plan.`);
  }
  // Cycles (a after b after a) would never start.
  for (const t of tasks) {
    const path = new Set<string>([t.slug]);
    let cur = t.after ? bySlug.get(t.after) : undefined;
    while (cur) {
      if (path.has(cur.slug)) {
        errors.push(`${t.slug}: \`after\` chain loops back on itself.`);
        break;
      }
      path.add(cur.slug);
      cur = cur.after ? bySlug.get(cur.after) : undefined;
    }
  }
  const starters = tasks.filter((t) => t.after === undefined).length;
  if (starters > MAX_PARALLEL_START) {
    errors.push(`${starters} tasks start at once; at most ${MAX_PARALLEL_START} may. Sequence the rest with \`after\`.`);
  }

  let checks: string[] = [];
  if (raw.checks === undefined) checks = [];
  else if (isStrArray(raw.checks)) checks = raw.checks;
  else errors.push("`checks` must be an array of strings.");

  const questions: CommanderQuestion[] = [];
  if (raw.questions !== undefined && raw.questions !== null) {
    if (!Array.isArray(raw.questions)) errors.push("`questions` must be an array.");
    else
      raw.questions.forEach((q, i) => {
        if (!isObj(q) || typeof q.text !== "string" || !Array.isArray(q.options)) {
          errors.push(`questions[${i}] must have \`text\` and \`options\`.`);
          return;
        }
        const options = q.options.filter(isObj).filter((o) => typeof o.label === "string");
        questions.push({
          id: i + 1,
          text: q.text,
          options: options.map((o) => ({
            label: o.label as string,
            ...(o.recommended === true ? { recommended: true } : {}),
            ...(typeof o.detail === "string" ? { detail: o.detail } : {}),
          })),
          pick: null,
        });
      });
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, plan: { tasks, checks, questions } };
}

/**
 * The wave's version impact, computed here (never trusted from the model): the biggest task bump applied to the
 * latest version, after the bumps of waves that shipped but aren't pushed yet (`pendingBumps`, see pendingVersion).
 * `from` stays the latest pushed version.
 */
export function computeVersionImpact(tasks: PlannedTask[], latest: string | null, pendingBumps: Bump[] = []): WavePlan["versionImpact"] {
  const bump = highestBump(tasks.map((t) => t.bump));
  const top = tasks.filter((t) => t.bump === bump);
  const base = latest === null ? null : pendingVersion(latest, pendingBumps);
  let why =
    tasks.length === 0
      ? "No tasks."
      : `Biggest bump is ${bump} (${top.map((t) => `${t.slug}: ${t.why}`).join("; ")}).`;
  if (base !== latest) why += ` Waves shipped but not pushed yet already make ${base}.`;
  return { bump, why, from: latest, next: bumpVersion(base, bump) };
}
