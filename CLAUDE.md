# Loomwork

*Some internal identifiers (such as the preload bridge on `window`) still use an earlier project name. Leave them as they are unless a task is about renaming them.*

A Windows desktop app for building games with Claude. It turns a design doc into waves, runs parallel worker agents, merges their work, builds the game and releases version branches. The original build plan is in `docs/build-plan.md`. How to set up, build and test is in `CONTRIBUTING.md`.

## Layout
- `app/`: the real app. Electron + TypeScript + React, built with electron-vite and tested with Vitest.
  - `src/main/`: the Electron main process. All process, file, git, GitHub and Claude Code work happens here. Each feature has its own folder (`store/`, `agents/`, `git/`, `workers/`, `engines/unity/`, …).
  - `src/preload/`: the only bridge to the renderer, through `contextBridge`. No Node in the renderer.
  - `src/renderer/`: the React UI. Each view has its own folder (`views/<view>/`), and the shared layout is in `shell/`.
  - `src/shared/`: pure TypeScript used by both sides (IPC channel types, version-bump rules). No Node or DOM imports.
- `docs/`: the install guide, design notes and build plan.
- `tools/agents/`: worker tooling (`new-task`, `status`, `remove-task`, `check`).

## Rules from Anthropic (non-negotiable)
Loomwork runs the **user's own installed, unmodified Claude Code CLI** (`claude`). The user signs in to it themselves, with their Claude subscription or their own API key.
- Never read, store, copy or pass around Claude credentials or session tokens. Check sign-in only by running `claude` (for example, a trivial `-p` call or `claude auth status`), never by opening its credential files.
- Never modify, patch or wrap the Claude Code binary in a way that disables any of its sign-in methods.
- Don't build agents on the Claude Agent SDK. That SDK requires API-key auth for third-party products. Start `claude` processes instead (`-p --output-format stream-json`, or a node-pty terminal).
- Never pay for, resell or route Claude usage for users. There are no paid licences and no credits.
- Don't use the "Claude Code" or Anthropic names or logos in Loomwork's name, logo or branding. "Powered by Claude" in plain text is fine.

## Branches and versions
- `dev`: the integration branch. In the commander workflow, the main checkout stays on `dev`. **dev is never pushed.**
- `task/<slug>`: one per task, branched from `dev`, each in its own worktree at `<worktree root>\<slug>`. The worktree root is `$HOME\loomwork-dev-worktrees`, or the `LOOMWORK_DEV_WORKTREES` environment variable if it's set, or the scripts' `-WorktreeRoot` parameter.
- Releases are pushed only by a maintainer, or when they ask for it, as a new branch named after the version: `git push origin dev:refs/heads/vX.Y.Z[a-z]`.
  - **Major:** breaks things for users, or 1.0.
  - **Minor:** new features or systems.
  - **Patch:** fixes, polish, tooling.
  - **Letter a–z:** tiny follow-ups (build fixes, typos).
  - The commander picks the bump, explains why, and the user can override it.
- Outside contributors work on a branch in their own fork and open a pull request.

## Roles
Loomwork can be developed with several Claude Code agents: a commander that plans and merges, and workers that each do one task. The scripts in `tools/agents/` start the workers through `herdr`, a terminal workspace manager. This is optional; a normal branch and pull request is fine too, and then only the shared rules in the worker contract (tests, the check, small commits) apply.

If your working directory is the main checkout, you are the **commander**. If it is a task worktree (branch `task/<slug>`, with a `.task/BRIEF.md`), you are a **worker**.

### Commander
- Splits waves into independent tasks (at most 4 workers at once on one machine). Launches them with `./tools/agents/new-task.ps1 -Slug <slug> -BriefFile <brief.md>` and monitors them with `./tools/agents/status.ps1` and `herdr agent read <slug>`.
- To integrate a task: review `git diff dev...task/<slug>`, then `git merge --no-ff task/<slug>`, then run `tools/agents/check.ps1`, then commit on `dev`, then `./tools/agents/remove-task.ps1 -Slug <slug>`.
- Commits and pushes only when the user asks.

### Worker contract
- Your task is in `.task/BRIEF.md`. Do exactly that scope. If it's ambiguous or blocked, write the question in `.task/REPORT.md` under **Blocked** and stop.
- Commit only to your `task/<slug>` branch. Never check out, merge, rebase or push other branches, and never touch the main checkout or other worktrees.
- Stay inside the folders your brief says you own. Shared files (`src/shared/ipc.ts`, `package.json`, `src/preload/index.ts`) are append-only: add your entries and don't reorder or rewrite others'. List any dependencies you added in the report.
- Write tests with Vitest next to the code (`*.test.ts`). Code that starts processes (git, claude, Unity) must be testable against temp directories or injectable fakes; tests never call the real `claude` or the network.
- To check the real window without looking at it, run `npm run smoke` in `app/`. It prints `SMOKE "<page text>"` and exits non-zero if the page is still loading. It always uses a fresh throwaway profile (never the user's real `%APPDATA%\Loomwork`, whose database a newer build would migrate); never launch the app against the real profile from a worktree.
- Before **every** commit, run `powershell -NoProfile -ExecutionPolicy Bypass -File tools/agents/check.ps1` from your worktree root. It must print `CHECK OK`.
- Make small, focused commits. Don't commit `.task/`, `node_modules/` or `app/out/`.
- When done, write `.task/REPORT.md` with these sections, then stop and wait:
  - **Summary**
  - **Files**
  - **Interfaces** (IPC channels and exported types)
  - **Commander steps** (or "None")
  - **Testing**
  - **Version impact** (major, minor, patch or letter, with a reason)
  - **Blocked / follow-ups**
