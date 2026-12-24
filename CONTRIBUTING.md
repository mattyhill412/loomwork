# Contributing to Loomwork

Bug reports, ideas and pull requests are welcome. For a large change, open an issue first so we can agree on the approach.

## Set up

You need Windows, Node.js 26 or newer with npm, and Git for Windows in its default folder (`C:\Program Files\Git`; the scripts in `tools/agents/` expect it there). On an Apple Silicon Mac you need Node.js and git; the `npm` commands below work the same, but the scripts in `tools/agents/` are Windows only.

```powershell
cd app
npm ci
npm run dev
```

`npm run dev` uses the same data folder as an installed Loomwork (`%APPDATA%\Loomwork`). To check the real window without touching your data, use `npm run smoke`: it runs with a fresh throwaway profile, prints what the page shows, and exits.

## Test

In `app/`:

- `npm run typecheck`
- `npm test`

Or run both from the repo root. This must print `CHECK OK` before you commit:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/agents/check.ps1
```

Put Vitest tests next to the code (`*.test.ts` or `*.test.tsx`). Tests must not call the real `claude` or the network: use temp folders and the fakes in the `fixtures/` folders. CI runs the type check, the tests and a build on every pull request, on Windows and on a Mac. Take the platform as a parameter (`process.platform` by default) so both can be tested anywhere.

## Code layout

- `app/src/main/`: the Electron main process. All process, file, git, GitHub and Claude Code work happens here, one folder per feature.
- `app/src/preload/`: the only bridge between the main process and the UI.
- `app/src/renderer/`: the React UI. No Node here.
- `app/src/shared/`: plain TypeScript used by both sides. No Node or DOM imports.
- `docs/`: the install guide, the design notes and the original build plan.
- `tools/agents/`: scripts for running worker agents in git worktrees (optional).

[CLAUDE.md](CLAUDE.md) has the full rules, including the commander and worker workflow for contributors who use Claude Code.

## Security rules

These aren't negotiable, and pull requests that break them won't be merged:

- Never read, store, copy, log or pass around Claude credentials or session tokens. Check sign-in only by running `claude`, never by opening its credential files.
- Never modify, patch or wrap the Claude Code binary in a way that disables any of its sign-in methods.
- Start `claude` processes. Don't build agents on the Claude Agent SDK.
- Never pay for, resell or route Claude usage for users.
- Don't use the "Claude Code" or Anthropic names or logos in Loomwork's name, logo or branding.
- Never commit secrets, personal paths or private project content, including in test fixtures.

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## Pull requests

- Keep each one small and focused, and say what changed and how you tested it.
- Don't bump the version. Maintainers do that at release time.
- Contributions are licensed under the [MIT licence](LICENSE).
