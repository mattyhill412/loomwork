# Loomwork: build plan

This is the original plan for turning a clickable prototype into a real desktop app, kept as background; some details have changed since. The work is split into waves: a commander plans, at most 4 workers run at once (each in its own git worktree), and every wave merges into `dev` and is released as a version branch.

## Decisions to make before Wave 1

1. **How users pay for AI: they use their own Claude Code.** Loomwork is free and open source (MIT): no paid licence and no credits. Loomwork runs the user's own installed, **unmodified** Claude Code CLI, and the user signs in to it themselves (their Claude subscription, or their own API key) through Anthropic's own sign-in flow. Anthropic's Claude Code legal page (code.claude.com/docs/en/legal-and-compliance) allows this:
   - *"Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription…"*
   - *"Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential."*

   The same page sets rules Loomwork must follow:
   - Never collect, store or pass around Claude tokens. Sign-in always happens in Claude Code itself.
   - Never modify the Claude Code binary or disable any of its sign-in methods.
   - Never pay for, resell or route Claude usage on users' behalf. That rules out credits while Loomwork works this way.
   - Don't use the Claude Code or Anthropic names or logos in Loomwork's name or branding.
   - Shipping Claude Code inside a product falls under Anthropic's Commercial Terms.
   - Subscription limits assume "ordinary, individual usage", so several parallel workers will use up a plan's limits faster. Show this in the usage meter.
   - Building on the Agent SDK with Claude sign-in is **not** allowed. That page says SDK products must use API keys. Loomwork therefore drives the CLI, not the SDK.
2. **Stack.** Recommendation: Electron + TypeScript + React (Vite), with SQLite (better-sqlite3) for local state. Electron's Node main process can start Claude Code processes and terminals (node-pty) and read their `stream-json` output.
3. **Repo layout.** Put the app in `app/`. Add a `dev` branch, and use version branches from v0.1.0.
4. **Branding.** The SDK terms allow "Powered by Claude" but not "Claude Code" naming or look-alike visuals. The current UI is fine.

## What the user's Claude Code gives us (so we don't build it)

Loomwork finds `claude` on the user's computer. If it's missing, Loomwork links to Anthropic's install page and lets the user sign in in a terminal. Each agent is a Claude Code process.

- **Tools:** Claude Code's built-in tools (Read, Write, Edit, Bash, Grep and so on). Each worker process starts in its own worktree.
- **Sessions:** `--resume` and `--session-id`. The commander keeps one long session per project, and each worker gets one session per task.
- **Output and status:** `-p --output-format stream-json` for runs Loomwork watches, or an interactive terminal (node-pty) when you want to watch or type to an agent.
- **Permissions:** `--permission-mode` and the project's `.claude/settings.json`. A hook (PermissionRequest/Notification) tells Loomwork when a worker is waiting, which becomes a "Blocked" card.
- **Hooks:** progress events, the activity feed and usage.
- **Subagents:** read-only review and exploration inside the commander.
- **MCP:** Unity MCP for the commander only; workers run code-first, as now.
- **Skills, commands and memory:** loaded from `.claude/`. Loomwork's "preloaded engine context" ships as an engine pack of skills plus a CLAUDE.md template written into the game project.

## Waves

Each wave lists its parallel tasks (at most 4). A task is one worker that owns separate files. Version numbers assume the bump rules: new systems are minor, fixes and polish are patch.

### Wave 0: foundations (commander only, no workers), about 1 day
- Write down decisions 1–4 above.
- Scaffold `app/`: Electron + Vite + React + TS, ESLint, Vitest, and a CI workflow (build + test on Windows).
- Write a `CLAUDE.md` for the Loomwork repo with the worker contract, and adapt `tools/agents/` (new-task, status, remove-task, plus a `check.ps1` that runs typecheck + tests in place of the Unity compile check).
- Release: **v0.1.0** (empty shell).

### Wave 1: app shell and local services → v0.2.0
1. **ui-shell**: port the prototype's layout, rail, title bar, status bar, project switcher and theme to React components, with static data. Owns `app/src/renderer/shell/*`.
2. **project-store**: SQLite schema for projects, waves, ideas, questions, workers, builds and settings. Detect Unity projects (version from `ProjectVersion.txt`) and keep a recent-projects list. Owns `app/src/main/store/*`.
3. **agent-runtime**: runs Claude Code processes, with these parts:
   - find `claude` and check that it's signed in, by running it, never by reading its token files;
   - start or resume sessions, headless (`stream-json`) or in a terminal;
   - stream events to the renderer over IPC;
   - turn hook events into Blocked questions;
   - track usage.

   It includes a spike test that runs one real prompt in a temp repo. Owns `app/src/main/agents/*`.
4. **git-service**: worktree create and remove, branch, merge `--no-ff`, status, ahead/behind, and log. It shells out to git (no libgit2). Tests run against temp repos. Owns `app/src/main/git/*`.

### Wave 2: commander and workers (the core loop) → v0.3.0
1. **worker-manager**: launch a worker for a brief, which does three things: creates the worktree, seeds `Library/` and starts an SDK session. Enforce a machine-wide concurrency cap, with a queue and a RAM check. Report each worker's state (running, blocked, done, failed). Read `.task/REPORT.md` when a worker finishes. Never kill running workers to enforce the cap.
2. **commander**: the design doc → plan step, using structured output (tasks, owned files, interfaces, order, version bump with a reason, as in the prototype). It also writes briefs, reviews `git diff dev...task/x` when a worker reports done, merges, and records each wave's history.
3. **unity-pack**: the engine pack. It provides the batch-mode compile check and the EditMode/PlayMode test runner, sets up Unity MCP for the commander, and adds skills and a CLAUDE.md template for Unity projects (code-first, never hand-edit `.meta`, and so on). It is the first plugin of an `EnginePack` interface.
4. **views-core**: wire the Design doc, Workers (live logs, Blocked questions → answer or escalate) and History views to real data.
- **Dogfood checkpoint:** build a real Unity project's next wave with Loomwork itself. Fix whatever breaks before Wave 3.

### Wave 3: GitHub, versions and builds → v0.4.0
1. **github-auth**: real GitHub device-flow sign-in through a registered OAuth app. Supports several accounts, each project picks one, and tokens go in the OS keychain. Includes a check that warns when the account that signed in in the browser isn't the one you meant.
2. **releases**: version branches (`vX.Y.Z[a-z]`). The commander picks the bump from the commits since the last version (rules plus the reasons recorded at planning time), and you can override it. Includes release notes, check GitHub, pull, and a repo-creation flow.
3. **builds**: a Unity player build through batch mode. The Builds view lists each build's exe, size, test counts and screenshots. A failed build blocks the release.
4. **git-view**: wire the Git view (branches, versions, commits, uncommitted changes, activity) to the git service and GitHub.

### Wave 4: code and assets → v0.5.0
1. **code-view**: a Monaco editor (read-only by default) with a file tree.
2. **detailed-look**: you ask about a mechanic and the agent returns files, line ranges and plain-English notes as structured output. These show up as highlights and hover comments in Monaco. Includes highlight-to-describe.
3. **unity-asset-export**: a small Unity editor package that exports a scene's meshes and materials (including code-built ones, captured from Play mode) to glTF, and sprites to PNG, grouped by area.
4. **asset-viewer**: a three.js viewer (orbit, zoom, rotate) for glTF, and a 2D viewer with pan and zoom, browsable by area.

### Wave 5: shipping the product → v0.6.0 … v1.0.0
1. **cli**: installed with the app. Commands: `loomwork new <name> --engine unity`, `loomwork open`, `loomwork status`, `loomwork push`. It talks to the running app or starts it.
2. **installer**: electron-builder for Windows, with code signing, auto-update, and first-run onboarding that does three things: finds Unity Hub and its editors, checks for git, and checks that Claude Code is installed and signed in.
3. **usage**: a usage meter in the status bar, including a warning when parallel workers are using up subscription limits quickly.
- No paid licence and no credits.
- **v1.0.0** is the first public release. It's a major bump by the rules.

### Later (placeholders in the UI until then)
- **Store publishing:** itch.io first (butler, easiest), then Steam (steamcmd + Steamworks app ID), then Epic.
- **More engines:** a Godot engine pack using the same `EnginePack` interface, then Unreal.
- **Creative inspiration:** idea prompts from the design doc and play-test notes.
- **Mac build.**

## Risks
- **Claude Code's terms** (decision 1). Loomwork depends on users running their own Claude Code, so keep to Anthropic's rules.
- **Unity Library seeding and batch-mode compiles use a lot of RAM.** Keep the worker cap low, and make the cap a setting.
- **Agent SDK changes.** Pin the version and keep all SDK calls inside `agents/`.
- **Exporting code-built meshes** (some games have no model files) needs a Play-mode capture. Spike it early in Wave 4.
