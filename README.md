# Loomwork

Loomwork is a Windows desktop app for building games with Claude. You write your ideas in a design document, and Loomwork plans the work as a "wave" of tasks, runs several Claude Code workers in parallel, each in its own git worktree, then helps you review, merge, build and release the result.

Everything runs on your own machine, with your own Claude Code CLI and your own login. Loomwork never sees your Claude credentials.

## What it does
- **Design and plan:** turn a design document into waves of tasks, with a commander agent that asks questions when something is unclear.
- **Workers:** run tasks in parallel, watch their progress, answer their questions and merge finished work.
- **Code and assets:** browse and edit code with plain-English explanations, and view 3D models and images.
- **Test, build and release:** run Unity tests, make player builds and push version branches to GitHub.
- **Usage:** see what your workers use.

Unity projects get the most support: compile checks, tests, builds and model export.

## Requirements
- Windows 10 or 11 (64-bit). There is also an experimental Mac build: Apple Silicon only, and no Unity projects yet. See [Mac (experimental)](docs/INSTALL.md#mac-experimental).
- [Claude Code](https://code.claude.com/docs), installed and signed in by you with your Claude subscription or API key. Parallel workers use up plan limits faster than a single session.
- [Git for Windows](https://git-scm.com/download/win).
- Optional: the [GitHub CLI](https://cli.github.com) (`gh`), for the GitHub features.
- Optional: Unity Hub and the editor version your project uses, for Unity projects.

## Install
1. Download `Loomwork-Setup-<version>.exe` from [GitHub Releases](https://github.com/mattyhill412/loomwork/releases).
2. Run it. It installs just for you, with no admin prompt.
3. The installer isn't code-signed, so Windows SmartScreen may say "Windows protected your PC". Click **More info**, then **Run anyway**.

[docs/INSTALL.md](docs/INSTALL.md) covers the portable zip, moving projects, updating, uninstalling and troubleshooting.

## Build from source
You need Node.js 26 or newer with npm.

```powershell
cd app
npm ci
npm run dev
```

To build the installer, run `npm run dist` in `app/`. It writes `app/dist/Loomwork-Setup-<version>.exe`. On an Apple Silicon Mac, `npm run dist:mac` writes `app/dist/Loomwork-<version>-mac-arm64.dmg`.

`npm run dev` and the installed app share the same data folder, `%APPDATA%\Loomwork`.

## Test
In `app/`:

- `npm run typecheck` checks the types.
- `npm test` runs the unit tests.
- `npm run smoke` opens the real window with a throwaway profile, prints what it shows and closes it.

From the repo root, this runs the type check and the tests, and prints `CHECK OK` when both pass:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/agents/check.ps1
```

## What's here
- `app/`: the app (Electron, TypeScript and React).
- `docs/`: the [install guide](docs/INSTALL.md), [model export](docs/asset-export.md), the [theme](docs/design/loomwork-theme.md) and the original [build plan](docs/build-plan.md).
- `tools/agents/`: scripts for developing Loomwork with worker agents in git worktrees.

## Contributing
See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## Licence
[MIT](LICENSE).

Loomwork is an independent project and is not affiliated with or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic.
