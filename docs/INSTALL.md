# Installing Loomwork

Loomwork is a Windows app (64-bit, Windows 10 or 11). It installs just for you, with no admin prompt. A Mac version is in the works, with no download yet: see [Mac (experimental)](#mac-experimental).

## 1. Get the installer

You need `Loomwork-Setup-<version>.exe` (for example `Loomwork-Setup-0.9.6.exe`). There are two ways to get it.

**From GitHub Releases**
1. Open <https://github.com/mattyhill412/loomwork/releases>. You don't need a GitHub account.
2. Pick the newest version and download `Loomwork-Setup-<version>.exe` from **Assets**. Versions starting with `0.` are marked **Pre-release**. That's expected.

**By copying it**
Copy the `.exe` over by USB stick, cloud drive (OneDrive, Google Drive, Dropbox) or a network share. If you built it from source, it's in `app\dist\` after `npm run dist`.

### "Windows protected your PC"
The installer isn't code-signed. Files that came from the internet (a browser download, most cloud drives, email) carry a "Mark of the Web", so Windows SmartScreen warns about an unknown publisher.
- Click **More info**, then **Run anyway**.
- If there's no **Run anyway** button, or Windows says the file was blocked: right-click the `.exe` → **Properties** → tick **Unblock** at the bottom of the General tab → **OK**, then run it again.
- Files copied from a USB stick usually don't get the warning.

## 2. Install

1. Double-click the installer. It installs for the current Windows user only, with no admin rights needed.
2. The default folder is `%LOCALAPPDATA%\Programs\Loomwork`. You can choose another one.
3. You get a **Loomwork** entry in the Start menu and a desktop shortcut.

**Portable zip (optional).** Each release also has `Loomwork-<version>-win-x64.zip`. Unzip it anywhere and run `Loomwork.exe`, with no installer and no shortcuts. It uses the same data folder as the installed app.

## 3. What else the machine needs

- **Claude Code**, installed and signed in on this machine. Loomwork runs your own Claude Code and never sees your Claude credentials. On first run, Loomwork checks for it and walks you through installing it and signing in. Sign in in your own terminal: run `claude`, then `/login`. Each machine signs in with its own Claude account (subscription) or API key.
  - Loomwork looks for `claude.exe` on your PATH, then in `%USERPROFILE%\.local\bin` (the official installer), WinGet's links folder, and an npm global install. If you installed it with npm and Loomwork still can't find it, use the official installer instead (see Troubleshooting).
- **Git for Windows**, from <https://git-scm.com/download/win>. Keep the default "Git from the command line and also from 3rd-party software" so `git` is on PATH.
- **For Unity projects:** Unity Hub, plus the exact editor version the project uses (shown in the project's `ProjectSettings\ProjectVersion.txt`), installed in Unity Hub's default folder `C:\Program Files\Unity\Hub\Editor`.
- To push version branches to GitHub, you also need to be signed in to GitHub in git on this machine (for example with Git Credential Manager, which comes with Git for Windows).

Restart Loomwork after installing Claude Code or Git, so it picks up the new PATH.

## 4. Moving a project to this machine

Loomwork doesn't copy projects between machines. Your game's git repo does that.
1. On this machine, clone the game repo: `git clone <repo url>`. A short path such as `C:\Games\MyGame` works best for Unity.
2. Loomwork's work lands on a local branch called `dev`. Workers branch from it and their work is merged back into it. If the repo doesn't have `dev` yet, create it: `git checkout -b dev`. **`dev` is never pushed.** Only the version branches you release (`v0.4.0` and so on) go to GitHub, so a new machine starts `dev` from the latest version branch, for example `git checkout -b dev origin/v0.4.0`.
3. Open Loomwork and add the project by opening that folder.
4. Worker copies (git worktrees) are created in `%USERPROFILE%\loomwork-worktrees\<project folder>\<task>` (machines that already have a worker folder from an early version keep using it). The path is kept short on purpose, because Unity's `Library` folder is deep and Windows has a 260-character path limit. To use another folder, change it in Settings. These folders are temporary and safe to delete when no workers are running.

Waves, history and settings are stored per machine (see below). They don't travel with the repo.

## 5. Updating

Run the newer installer over the top. Close Loomwork first. Your projects, waves and settings are kept.

## 6. Uninstalling

Use **Settings → Apps → Installed apps → Loomwork → Uninstall**. Your data stays in `%APPDATA%\Loomwork` (the project list, waves, history, settings and agent logs). To remove it too, delete that folder after uninstalling. Your game repos and the worker folder (`%USERPROFILE%\loomwork-worktrees`) are never touched; delete them yourself if you want.

## 7. Troubleshooting

**SmartScreen blocks the installer.** See ["Windows protected your PC"](#windows-protected-your-pc): **More info → Run anyway**, or right-click → Properties → **Unblock**.

**No Start menu entry.** Search the Start menu for "Loomwork". If it's missing, the installer may have been cancelled, so run it again. The app itself is at `%LOCALAPPDATA%\Programs\Loomwork\Loomwork.exe` (or the folder you chose), and you can pin that to Start. The portable zip never adds shortcuts.

**"Claude not found".**
1. Open a new terminal and run `claude --version`. If that fails, install Claude Code with the official Windows installer (it puts `claude.exe` in `%USERPROFILE%\.local\bin`), then open a new terminal and check again.
2. If it works in the terminal but not in Loomwork, quit Loomwork completely and start it again, so it sees the updated PATH. Signing out of Windows and back in also refreshes PATH.
3. An npm install (`npm install -g @anthropic-ai/claude-code`) only puts a `claude.cmd` shim on PATH. Loomwork can't start `.cmd` shims, so if it can't find the native `claude.exe` that the package ships, use the official installer.
4. If it's found but says you're signed out, run `claude` in a terminal and use `/login`.

**"git not found"**, or errors mentioning `spawn git ENOENT`. Install Git for Windows (see above), make sure `git --version` works in a new terminal, then restart Loomwork.

**Unity editor not found.** Install the project's exact editor version through Unity Hub into the default folder.

## Mac (experimental)

**There is no Mac download yet.** The Mac version still has to be tested on a real Mac. You can build it yourself from the source. It needs a Mac with **Apple Silicon** (M1 or newer) and macOS 13 or newer, which Claude Code also needs. **Unity projects aren't supported on Mac yet.** Everything else in Loomwork works.

### Install
1. Open <https://github.com/mattyhill412/loomwork/releases> and download `Loomwork-<version>-mac-arm64.dmg` from **Assets**. If a version doesn't have one, there's no Mac download for it yet.
2. Open the `.dmg` and drag **Loomwork** to **Applications**.
3. Open Loomwork from Applications. The first time, macOS stops it, because the app isn't signed with an Apple developer certificate or checked by Apple. Only continue if you downloaded it from the page above:
   1. Close the message.
   2. Open **System Settings > Privacy & Security** and scroll down to **Security**.
   3. Click **Open Anyway** next to the message about Loomwork, then confirm with your password. The button is there for about an hour after you tried to open the app.

   macOS remembers your choice for this copy of the app. It may ask again after an update.

### What else the Mac needs
- **Claude Code**, installed and signed in by you. In Terminal, run `curl -fsSL https://claude.ai/install.sh | bash`, open a new Terminal window, then run `claude` and sign in.
- **Git**. In Terminal, run `xcode-select --install`.
- Optional: the **GitHub CLI**, for the GitHub features and for downloading updates inside Loomwork. Run `brew install gh` if you use Homebrew, or download it from <https://cli.github.com>.

Restart Loomwork after installing any of these.

### Updating and uninstalling
- **Update:** download the new `.dmg` (or use **Settings > Updates**, which opens it for you), quit Loomwork, then drag the new app to Applications and replace the old one. Your projects and settings are kept.
- **Uninstall:** quit Loomwork and move it from Applications to the Trash. Your data stays in `~/Library/Application Support/Loomwork`; delete that folder too if you want it gone.

## For maintainers: how releases are built

Pushing a version branch builds and publishes a release automatically (`.github/workflows/ci.yml`, job `release`):
- Push with `git push origin dev:refs/heads/vX.Y.Z` (or `vX.Y.Za` for a letter follow-up).
- The job runs only after the `check` job passes. It builds on `windows-latest` with `npm ci && npm run dist`. Then it creates or updates the GitHub Release named after the branch, points a tag with the same name at the pushed commit, and attaches the installer `.exe` and the portable `.zip`.
- **Version rule:** the branch name without the leading `v` and without a trailing letter must equal `version` in `app/package.json`. `v0.4.0` and `v0.4.0a` both need `0.4.0`. If they disagree, or the branch isn't `vX.Y.Z[a-z]`, the job fails before building. Bump `app/package.json` before you push.
- **Mac:** the Mac jobs are off unless the repository variable `MAC_BUILDS` is `on`. When they run, the `mac-dmg` job builds the `.dmg` on `macos-latest`, checks its ad-hoc signature and architecture, and runs the packaged app in smoke mode. Once `check-mac` has passed too, the `release-mac` job adds it to the release and mentions it in the notes. If any Mac job fails, the Windows release is published as usual, without a new `.dmg`. `ci/**` branches build the `.dmg` too, as a workflow artifact only.
- While the version is `0.x`, the release is marked **Pre-release**.
- Pushing the same branch again rebuilds it, moves the tag to the new commit and replaces the files.
- The tag and branch share a name, so in a local clone use `refs/heads/v0.4.0` or `refs/tags/v0.4.0` if git says a name is ambiguous.
