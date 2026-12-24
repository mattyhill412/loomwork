// Wave 4 contract: first-run agent setup and per-project setup. Append-only.

export type CheckStatus = "ok" | "warn" | "fail" | "skipped";

/** One step of a fix, shown in order. */
export interface FixStep {
  /** Plain English, e.g. "Open PowerShell and run:". */
  text: string;
  /** A command the user copies (shown with a Copy button). Never run by Greenlight on the user's behalf unless the step says so. */
  command?: string;
  /** A page to open in the browser. */
  url?: string;
}

/** One thing Greenlight checked. Ids are stable dotted names, e.g. "claude.installed", "unity.mcp.package". */
export interface SetupCheck {
  id: string;
  /** Short plain-English name: "Claude is installed". */
  label: string;
  status: CheckStatus;
  /** What was found: "Version 2.1.330 at C:\\Users\\…\\claude.exe". */
  detail?: string;
  /** How to fix it, when status isn't ok. */
  fix?: FixStep[];
}

export interface AgentTestResult {
  ok: boolean;
  /** The fast checks plus the live test as the last item ("agent.reply"). */
  checks: SetupCheck[];
  /** What the agent replied to the test prompt. */
  reply?: string;
  costUsd?: number;
}

/** Engines and agents the questionnaire offers. Only "unity" and "claude-code" are supported today; others get "not yet" guidance. */
export type EngineChoice = "unity" | "godot" | "unreal" | "other";
export type AgentChoice = "claude-code" | "other";

export interface ProjectSetupAnswers {
  engine: EngineChoice;
  agent: AgentChoice;
  /** Use the editor bridge (Unity MCP) so the commander can drive the open editor. */
  editorBridge: boolean;
  /** Free-form extras the questionnaire collects (e.g. "versionControl": "github"). */
  extra?: Record<string, string>;
}

export interface ProjectSetupState {
  projectId: string;
  status: "not-started" | "skipped" | "done";
  answers?: ProjectSetupAnswers;
  /** ISO time the setup was finished or skipped. */
  finishedAt?: string;
}

export interface SetupApi {
  // --- first run (task: first-run) ---
  /** Whether the first-run agent setup has been completed. */
  onboardingState(): Promise<{ done: boolean }>;
  onboardingComplete(): Promise<void>;
  /** Fast, free checks: Claude installed, version, signed in. Never uses the user's Claude usage. */
  agentChecks(): Promise<SetupCheck[]>;
  /** Runs one tiny real prompt through the user's Claude (costs a fraction of a cent). */
  agentTest(): Promise<AgentTestResult>;

  // --- per project (task: project-setup) ---
  /** Read-only: what the project and machine already have (git, dev branch, engine editor, Unity MCP package, .mcp.json, …). */
  projectDetect(projectId: string): Promise<SetupCheck[]>;
  projectSetupGet(projectId: string): Promise<ProjectSetupState>;
  projectSetupSave(state: ProjectSetupState): Promise<ProjectSetupState>;
  /** Live connection tests after setup (agent reply, MCP server reachable, engine batch compile, …). */
  projectTestAll(projectId: string): Promise<SetupCheck[]>;
}

export const SetupChannels = {
  onboardingState: "setup:onboardingState",
  onboardingComplete: "setup:onboardingComplete",
  agentChecks: "setup:agentChecks",
  agentTest: "setup:agentTest",
  projectDetect: "setup:projectDetect",
  projectSetupGet: "setup:projectSetupGet",
  projectSetupSave: "setup:projectSetupSave",
  projectTestAll: "setup:projectTestAll",
} as const;

// --- project-setup (appended): optional extras. Interface merging, so nothing above changes. ---
export interface SetupApi {
  /** Slow, optional: compiles the project in batch mode in Greenlight's integration copy (check id "engine.compile"). */
  projectCompileCheck?(projectId: string): Promise<SetupCheck>;
  /** Creates and switches to `dev` from the current branch. Refuses unless the project is a git repo with a clean tree and no dev yet. Returns fresh detection. */
  projectCreateDevBranch?(projectId: string): Promise<SetupCheck[]>;
}

export const ProjectSetupExtraChannels = {
  compileCheck: "setup:projectCompileCheck",
  createDevBranch: "setup:projectCreateDevBranch",
} as const;
