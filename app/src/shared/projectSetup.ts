// Project setup (task: project-setup): pure rules shared by the main process and the setup flow.
// Which checks matter for which answers, the questionnaire's pre-fill, and the instruction list. No Node or DOM.
import type { EngineChoice, FixStep, ProjectSetupAnswers, SetupCheck } from "./setup";
import { PRODUCT_NAME } from "./wave14";

/** Stable check ids used by project detection and the live tests. */
export const CHECK = {
  engine: "engine.detected",
  gitInstalled: "git.installed",
  gitRepo: "git.repo",
  gitDev: "git.dev",
  gitIdentity: "git.identity",
  gitRemote: "git.remote",
  agentInstalled: "agent.installed",
  agentReply: "agent.reply",
  unityVersion: "unity.version",
  unityEditor: "unity.editor",
  mcpPackage: "unity.mcp.package",
  mcpConfig: "unity.mcp.config",
  mcpServer: "unity.mcp.server",
  rules: "context.rules",
  disk: "disk.space",
  compile: "engine.compile",
} as const;

export const SUPPORTED_ENGINES: readonly EngineChoice[] = ["unity"];
export const ENGINE_LABEL: Record<EngineChoice, string> = { unity: "Unity", godot: "Godot", unreal: "Unreal", other: "Something else" };

/** `extra.versionControl` values. */
export type VersionControl = "github" | "none";
export const versionControlOf = (a: ProjectSetupAnswers): VersionControl => (a.extra?.["versionControl"] === "none" ? "none" : "github");

const isOk = (c: SetupCheck | undefined): boolean => !!c && (c.status === "ok" || c.status === "skipped");

/** Pre-fills the questionnaire from what detection found. */
export function prefillAnswers(checks: SetupCheck[]): ProjectSetupAnswers {
  const by = new Map(checks.map((c) => [c.id, c]));
  const engineDetail = by.get(CHECK.engine)?.detail?.toLowerCase() ?? "";
  const engine: EngineChoice = engineDetail.startsWith("unity")
    ? "unity"
    : engineDetail.startsWith("godot")
      ? "godot"
      : engineDetail.startsWith("unreal")
        ? "unreal"
        : by.has(CHECK.unityVersion) && isOk(by.get(CHECK.unityVersion))
          ? "unity"
          : "other";
  const editorBridge = engine === "unity" && (isOk(by.get(CHECK.mcpPackage)) || isOk(by.get(CHECK.mcpConfig)));
  const remote = by.get(CHECK.gitRemote);
  return { engine, agent: "claude-code", editorBridge, extra: { versionControl: remote?.status === "ok" ? "github" : "none" } };
}

/** True if a check applies to these answers (e.g. Unity MCP checks only when the editor bridge is chosen). */
export function checkApplies(id: string, a: ProjectSetupAnswers): boolean {
  if (id.startsWith("unity.mcp.")) return a.engine === "unity" && a.editorBridge;
  if (id.startsWith("unity.")) return a.engine === "unity";
  if (id === CHECK.rules) return a.engine === "unity";
  if (id === CHECK.compile) return a.engine === "unity";
  if (id === CHECK.gitRemote) return versionControlOf(a) === "github";
  if (id.startsWith("agent.")) return a.agent === "claude-code";
  return true;
}

/** The checks that apply to the answers and still need something done, in order. */
export function missingChecks(a: ProjectSetupAnswers, checks: SetupCheck[]): SetupCheck[] {
  return checks.filter((c) => checkApplies(c.id, a) && (c.status === "fail" || c.status === "warn"));
}

/** Guidance for choices Greenlight doesn't support yet (shown before the per-check steps). */
export function notYetSupported(a: ProjectSetupAnswers): FixStep[] {
  const out: FixStep[] = [];
  if (!SUPPORTED_ENGINES.includes(a.engine)) {
    out.push({
      text: `${PRODUCT_NAME} doesn't support ${a.engine === "other" ? "this engine" : ENGINE_LABEL[a.engine]} yet. You can still use it: your Claude works on the code, and ${PRODUCT_NAME} handles branches, workers and merges with git. Compile checks and editor steps are up to you for now.`,
    });
  }
  if (a.agent !== "claude-code") {
    out.push({
      text: `${PRODUCT_NAME} only works with Claude Code for now. Install it to run waves:`,
      command: "irm https://claude.ai/install.ps1 | iex",
    });
  }
  return out;
}

/** Answers + detection → the steps the user still has to do. Only covers what's missing. */
export function buildInstructions(a: ProjectSetupAnswers, checks: SetupCheck[]): FixStep[] {
  const steps = notYetSupported(a);
  for (const c of missingChecks(a, checks)) {
    const fix = c.fix ?? [];
    if (fix.length === 0) steps.push({ text: `${c.label}: ${c.detail ?? "needs attention."}` });
    else steps.push(...fix);
  }
  return steps;
}

/** Plain-text summary of failed checks for "Ask Claude for help". */
export function helpContext(opts: { project: string; os: string; answers: ProjectSetupAnswers; checks: SetupCheck[] }): string {
  const failed = opts.checks.filter((c) => c.status === "fail" || c.status === "warn");
  const lines = [
    `Project: ${opts.project}`,
    `OS: ${opts.os}`,
    `Answers: engine=${opts.answers.engine}, agent=${opts.answers.agent}, editor bridge=${opts.answers.editorBridge ? "yes" : "no"}, version control=${versionControlOf(opts.answers)}`,
    "",
    "Checks that failed:",
    ...failed.flatMap((c) => [
      `- ${c.label} [${c.id}] (${c.status})${c.detail ? `: ${c.detail}` : ""}`,
      ...(c.fix ?? []).map((s) => `    fix: ${s.text}${s.command ? ` \`${s.command}\`` : ""}${s.url ? ` ${s.url}` : ""}`),
    ]),
  ];
  return lines.join("\n");
}
