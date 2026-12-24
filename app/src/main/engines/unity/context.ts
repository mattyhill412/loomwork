// The Unity context Loomwork writes into a game project: a CLAUDE.md section (worker contract + Unity rules)
// and tools/loomwork/check.ps1, the gate workers run before every commit.
// Projects set up by 0.9.5 (Greenlight Studio) have the old markers and tools/greenlight/: they keep working, count as
// "installed, out of date", and updating replaces the old section in place.
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LEGACY_PRODUCT_SLUG, PRODUCT_NAME, PRODUCT_SLUG, type ProjectContractContextStatus, type ProjectContractInstallResult } from "@shared/wave14";

export const BEGIN_MARKER = `<!-- ${PRODUCT_SLUG}:begin -->`;
export const END_MARKER = `<!-- ${PRODUCT_SLUG}:end -->`;
/** The markers 0.9.5 wrote. Read (and replaced in place), never written. */
export const LEGACY_BEGIN_MARKER = `<!-- ${LEGACY_PRODUCT_SLUG}:begin -->`;
export const LEGACY_END_MARKER = `<!-- ${LEGACY_PRODUCT_SLUG}:end -->`;
export const CHECK_SCRIPT_DIR = `tools/${PRODUCT_SLUG}`;
export const CHECK_SCRIPT_PATH = `${CHECK_SCRIPT_DIR}/check.ps1`;
/** Where 0.9.5 put the check script. Still used when the new one isn't there. */
export const LEGACY_CHECK_SCRIPT_DIR = `tools/${LEGACY_PRODUCT_SLUG}`;
export const LEGACY_CHECK_SCRIPT_PATH = `${LEGACY_CHECK_SCRIPT_DIR}/check.ps1`;
/** The env var check.ps1 reads for Unity.exe; the old one still works. */
export const UNITY_EXE_ENV = "LOOMWORK_UNITY_EXE";
export const LEGACY_UNITY_EXE_ENV = "GREENLIGHT_UNITY_EXE";

export const UNITY_CONTEXT_MARKDOWN = `## ${PRODUCT_NAME} (Unity)

This section is written by ${PRODUCT_NAME}. Edit outside the ${PRODUCT_SLUG} markers; anything between them is replaced.

### Roles
- If your working directory is the main checkout, you are the **commander**. The main checkout stays on \`dev\`, usually with the Unity Editor open on it.
- If your working directory is a worktree under the ${PRODUCT_NAME} worktree folder, you are a **worker**, on your own \`task/<slug>\` branch.

### Worker contract
- Your task is in \`.task/BRIEF.md\`. Do exactly that scope. If the brief is ambiguous or blocked, write the question in \`.task/REPORT.md\` under **Blocked** and stop.
- Commit only to your \`task/<slug>\` branch. Never check out, merge, rebase or push other branches, and never touch the main checkout or other worktrees.
- You have **no MCP** and must **not** open the Unity Editor GUI. Work code-first.
- Before every **final** commit, run \`powershell -NoProfile -ExecutionPolicy Bypass -File ${CHECK_SCRIPT_PATH}\` from your worktree root. It compiles the project in batch mode and must print \`CHECK OK\`. It also generates \`.meta\` files for new assets: commit those with the assets.
- **Checkpoints:** after each meaningful step (for example a new file that compiles, or a test passing), commit a checkpoint whose message starts with \`wip: \`, without running the full check. A crash then costs minutes, not hours. Checkpoints may fail the check; ${PRODUCT_NAME} squashes them into one commit when it merges.
- Your **final** commit must pass the check and its message must not start with \`wip:\`. Never amend or rebase commits that are already there.
- Make small, focused commits with clear messages. Don't commit \`.task/\`, \`Library/\`, \`Logs/\`, \`Temp/\` or \`UserSettings/\`.
- When done, write \`.task/REPORT.md\` with these sections, then stop and wait:
  - **Summary**: what was built.
  - **Files**: added and changed.
  - **Interfaces**: public types and methods other tasks can use.
  - **Commander editor steps**: or "None".
  - **Testing**: the check result, tests run, anything unverified.
  - **Version impact**: major, minor, patch or letter, with a reason.
  - **Blocked**: "None", or only the question you need answered before you can finish. Anything else here makes ${PRODUCT_NAME} wait for an answer.
  - **Follow-ups**: notes, open design points and suggested next tasks (never a question you are waiting on).

### Unity rules (code-first)
- Never hand-write or hand-edit \`.meta\` files or GUIDs; let Unity generate them. Always commit each \`.meta\` file together with its asset.
- Don't create new top-level folders (under \`Assets/\` or the project's main game folder). Their \`.meta\` GUIDs would clash with other workers'. Create folders only inside the feature folder your brief gives you.
- Prefer data-driven setup (ScriptableObjects, code that builds objects at runtime) over hand-edited scene or prefab YAML.
- Edit scenes, prefabs or \`ProjectSettings/\` only when the brief explicitly says so.
- Put editor-side work you can't do from code (adding components to a scene, wiring references, creating prefabs) in the report under **Commander editor steps**, as precise, ordered instructions.

### Commander editor steps
- After merging a task into \`dev\`, the commander lets the open editor recompile (through MCP if the project has one), checks the console for errors, and then performs the task's **Commander editor steps** in order.
- Then the commander saves the scenes and assets it touched and commits them on \`dev\`, with their \`.meta\` files.
`;

/** Tiny compile gate for workers: batch-mode Unity compile, prints CHECK OK or the errors. Mirrors compile-check.ps1. */
export const CHECK_SCRIPT = `<#
.SYNOPSIS
  Loomwork worker gate (written by Loomwork; don't edit, it is regenerated).
  Batch-mode Unity import + script compile. Prints CHECK OK, or the compile errors.
  Exit 0 = clean compile, 1 = compile errors, 2 = could not run.
  Run from the worktree root: powershell -NoProfile -ExecutionPolicy Bypass -File tools/loomwork/check.ps1
#>
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path (Join-Path $PSScriptRoot '..\\..')).Path

$lock = Join-Path $project 'Temp\\UnityLockfile'
if (Test-Path $lock) {
    try { [IO.File]::Open($lock, 'Open', 'ReadWrite', 'None').Close() }
    catch { Write-Output "CHECK FAILED: a Unity Editor has $project open; not compiling."; exit 2 }
}

$ver = (Select-String -Path (Join-Path $project 'ProjectSettings\\ProjectVersion.txt') -Pattern '^m_EditorVersion: (.+)$').Matches[0].Groups[1].Value.Trim()
$unity = if ($env:LOOMWORK_UNITY_EXE) { $env:LOOMWORK_UNITY_EXE } elseif ($env:GREENLIGHT_UNITY_EXE) { $env:GREENLIGHT_UNITY_EXE } else { "C:\\Program Files\\Unity\\Hub\\Editor\\$ver\\Editor\\Unity.exe" }
if (-not (Test-Path $unity)) { Write-Output "CHECK FAILED: Unity $ver is not installed at $unity"; exit 2 }

# Unity needs git (for git-URL packages) on PATH
$env:PATH = 'C:\\Program Files\\Git\\cmd;' + $env:PATH

# At most 2 batch Unity runs at once on this machine (named mutexes are freed if their holder crashes).
# The mutex name is shared with projects still on the old script, so old and new checks count against the same 2 slots.
$slot = $null
$deadline = (Get-Date).AddMinutes(90)
while (-not $slot) {
    for ($i = 0; $i -lt 2 -and -not $slot; $i++) {
        $m = New-Object System.Threading.Mutex($false, "Global\\Greenlight_BatchUnity_$i")
        try { if ($m.WaitOne(0)) { $slot = $m } else { $m.Dispose() } }
        catch [System.Threading.AbandonedMutexException] { $slot = $m }
    }
    if (-not $slot) {
        if ((Get-Date) -gt $deadline) { Write-Output 'CHECK FAILED: no free Unity slot after 90 minutes.'; exit 2 }
        Start-Sleep -Seconds 5
    }
}

New-Item -ItemType Directory -Force (Join-Path $project 'Logs') | Out-Null
$log = Join-Path $project 'Logs\\loomwork-check.log'
Push-Location $project
try { & $unity -batchmode -quit -nographics -projectPath $project -logFile $log | Out-Null; $code = $LASTEXITCODE }
finally { Pop-Location; try { $slot.ReleaseMutex() } catch { }; $slot.Dispose() }

$errors = Select-String -Path $log -Pattern 'error CS\\d+' | ForEach-Object { $_.Line.Trim() } | Sort-Object -Unique
$warnings = (Select-String -Path $log -Pattern 'warning CS\\d+' | ForEach-Object { $_.Line.Trim() } | Sort-Object -Unique | Measure-Object).Count
if ($errors) {
    Write-Output "CHECK FAILED: $(@($errors).Count) compile errors ($warnings warnings). Log: $log"
    $errors | Select-Object -First 40
    exit 1
}
if ($code -ne 0) {
    Write-Output "CHECK FAILED: Unity exited with code $code but no compile errors were found. Log: $log"
    Select-String -Path $log -Pattern 'error|Exception' | Select-Object -Last 15 | ForEach-Object { $_.Line.Trim() }
    exit 2
}
Write-Output "CHECK OK ($warnings warnings). Log: $log"
exit 0
`;

/**
 * The only check.ps1 0.9.5 and earlier ever wrote to tools/greenlight/ (kept verbatim, never edit: updating the rules
 * deletes the old folder only when its script still matches this text exactly).
 */
export const LEGACY_CHECK_SCRIPT = `<#
.SYNOPSIS
  Greenlight worker gate (written by Greenlight Studio; don't edit, it is regenerated).
  Batch-mode Unity import + script compile. Prints CHECK OK, or the compile errors.
  Exit 0 = clean compile, 1 = compile errors, 2 = could not run.
  Run from the worktree root: powershell -NoProfile -ExecutionPolicy Bypass -File tools/greenlight/check.ps1
#>
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path (Join-Path $PSScriptRoot '..\\..')).Path

$lock = Join-Path $project 'Temp\\UnityLockfile'
if (Test-Path $lock) {
    try { [IO.File]::Open($lock, 'Open', 'ReadWrite', 'None').Close() }
    catch { Write-Output "CHECK FAILED: a Unity Editor has $project open; not compiling."; exit 2 }
}

$ver = (Select-String -Path (Join-Path $project 'ProjectSettings\\ProjectVersion.txt') -Pattern '^m_EditorVersion: (.+)$').Matches[0].Groups[1].Value.Trim()
$unity = if ($env:GREENLIGHT_UNITY_EXE) { $env:GREENLIGHT_UNITY_EXE } else { "C:\\Program Files\\Unity\\Hub\\Editor\\$ver\\Editor\\Unity.exe" }
if (-not (Test-Path $unity)) { Write-Output "CHECK FAILED: Unity $ver is not installed at $unity"; exit 2 }

# Unity needs git (for git-URL packages) on PATH
$env:PATH = 'C:\\Program Files\\Git\\cmd;' + $env:PATH

# At most 2 batch Unity runs at once on this machine (named mutexes are freed if their holder crashes).
$slot = $null
$deadline = (Get-Date).AddMinutes(90)
while (-not $slot) {
    for ($i = 0; $i -lt 2 -and -not $slot; $i++) {
        $m = New-Object System.Threading.Mutex($false, "Global\\Greenlight_BatchUnity_$i")
        try { if ($m.WaitOne(0)) { $slot = $m } else { $m.Dispose() } }
        catch [System.Threading.AbandonedMutexException] { $slot = $m }
    }
    if (-not $slot) {
        if ((Get-Date) -gt $deadline) { Write-Output 'CHECK FAILED: no free Unity slot after 90 minutes.'; exit 2 }
        Start-Sleep -Seconds 5
    }
}

New-Item -ItemType Directory -Force (Join-Path $project 'Logs') | Out-Null
$log = Join-Path $project 'Logs\\greenlight-check.log'
Push-Location $project
try { & $unity -batchmode -quit -nographics -projectPath $project -logFile $log | Out-Null; $code = $LASTEXITCODE }
finally { Pop-Location; try { $slot.ReleaseMutex() } catch { }; $slot.Dispose() }

$errors = Select-String -Path $log -Pattern 'error CS\\d+' | ForEach-Object { $_.Line.Trim() } | Sort-Object -Unique
$warnings = (Select-String -Path $log -Pattern 'warning CS\\d+' | ForEach-Object { $_.Line.Trim() } | Sort-Object -Unique | Measure-Object).Count
if ($errors) {
    Write-Output "CHECK FAILED: $(@($errors).Count) compile errors ($warnings warnings). Log: $log"
    $errors | Select-Object -First 40
    exit 1
}
if ($code -ne 0) {
    Write-Output "CHECK FAILED: Unity exited with code $code but no compile errors were found. Log: $log"
    Select-String -Path $log -Pattern 'error|Exception' | Select-Object -Last 15 | ForEach-Object { $_.Line.Trim() }
    exit 2
}
Write-Output "CHECK OK ($warnings warnings). Log: $log"
exit 0
`;

const toEol = (text: string, eol: string): string => text.replace(/\r?\n/g, eol);

/** Where a marked section starts (its begin marker) and where its end marker starts. Null when neither marker is there. */
function findSection(doc: string, begin: string, end: string): { at: number; endAt: number } | null {
  const at = doc.indexOf(begin);
  const endAt = doc.indexOf(end);
  if (at === -1 && endAt === -1) return null;
  if (at === -1 || endAt === -1 || endAt < at) {
    throw new Error(`CLAUDE.md has a broken ${PRODUCT_NAME} section: it needs both ${begin} and ${end}, in that order.`);
  }
  return { at, endAt };
}

/**
 * Puts `section` between the loomwork markers in `existing`. An old greenlight section (0.9.5) is replaced in place by
 * the new one, at the same spot; with no section at all, a marked block is appended. Only text between the markers
 * changes. Throws if the markers are broken (begin without end, or reversed), rather than guess and clobber the user's text.
 */
export function upsertMarkedSection(existing: string | null, section: string): string {
  const doc = existing ?? "";
  const eol = doc.includes("\r\n") ? "\r\n" : "\n";
  const body = toEol(section.trim(), eol);
  const block = `${BEGIN_MARKER}${eol}${body}${eol}${END_MARKER}`;
  const current = findSection(doc, BEGIN_MARKER, END_MARKER);
  if (current) {
    const out = doc.slice(0, current.at + BEGIN_MARKER.length) + eol + body + eol + doc.slice(current.endAt);
    return dropLegacySection(out, eol);
  }
  const legacy = findSection(doc, LEGACY_BEGIN_MARKER, LEGACY_END_MARKER);
  if (legacy) return doc.slice(0, legacy.at) + block + doc.slice(legacy.endAt + LEGACY_END_MARKER.length);
  if (!doc) return block + eol;
  const sep = doc.endsWith(eol + eol) ? "" : doc.endsWith(eol) ? eol : eol + eol;
  return doc + sep + block + eol;
}

/** Removes a well-formed old section left beside a new one, so CLAUDE.md never has two. A broken old one is left alone. */
function dropLegacySection(doc: string, eol: string): string {
  let old: { at: number; endAt: number } | null;
  try {
    old = findSection(doc, LEGACY_BEGIN_MARKER, LEGACY_END_MARKER);
  } catch {
    return doc;
  }
  if (!old) return doc;
  let stop = old.endAt + LEGACY_END_MARKER.length;
  if (doc.startsWith(eol, stop)) stop += eol.length;
  return doc.slice(0, old.at) + doc.slice(stop);
}

async function readOrNull(path: string): Promise<string | null> {
  return existsSync(path) ? readFile(path, "utf8") : null;
}

const sameText = (a: string, b: string): boolean => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");

/**
 * Removes tools/greenlight/ when it holds nothing but a check.ps1 that 0.9.5 wrote and nobody changed (line endings
 * aside, which git may rewrite). Anything else there is the user's: the folder is kept and the note says so.
 */
export async function removeLegacyCheckFolder(projectPath: string): Promise<{ removed: string[]; note?: string }> {
  const dir = join(projectPath, ...LEGACY_CHECK_SCRIPT_DIR.split("/"));
  if (!existsSync(dir)) return { removed: [] };
  const kept = {
    removed: [],
    note: `Kept ${LEGACY_CHECK_SCRIPT_DIR}/: it has files ${PRODUCT_NAME} didn't write or that were changed. ${PRODUCT_NAME} now uses ${CHECK_SCRIPT_PATH}; delete the old folder yourself when you no longer need it.`,
  };
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return kept;
  }
  if (entries.length !== 1 || !entries[0]!.isFile() || entries[0]!.name !== "check.ps1") return kept;
  const script = join(dir, "check.ps1");
  if (!sameText(await readFile(script, "utf8"), LEGACY_CHECK_SCRIPT)) return kept;
  await rm(script);
  await rmdir(dir);
  return { removed: [LEGACY_CHECK_SCRIPT_PATH] };
}

/**
 * Writes the CLAUDE.md section and tools/loomwork/check.ps1, then removes an untouched tools/greenlight/ (0.9.5).
 * Returns the project-relative paths it changed, and a note when it kept the old folder.
 */
export async function installUnityContext(projectPath: string, markdown = UNITY_CONTEXT_MARKDOWN): Promise<ProjectContractInstallResult> {
  const changed: string[] = [];

  const claudeMd = join(projectPath, "CLAUDE.md");
  const before = await readOrNull(claudeMd);
  const after = upsertMarkedSection(before, markdown);
  if (after !== before) {
    await writeFile(claudeMd, after, "utf8");
    changed.push("CLAUDE.md");
  }

  const script = join(projectPath, ...CHECK_SCRIPT_PATH.split("/"));
  const wanted = toEol(CHECK_SCRIPT, "\r\n");
  if ((await readOrNull(script)) !== wanted) {
    await mkdir(dirname(script), { recursive: true });
    await writeFile(script, wanted, "utf8");
    changed.push(CHECK_SCRIPT_PATH);
  }

  const legacy = await removeLegacyCheckFolder(projectPath);
  changed.push(...legacy.removed);
  return legacy.note ? { changed, note: legacy.note } : { changed };
}

/** The check script a worker runs in this project (project-relative): tools/loomwork, else 0.9.5's tools/greenlight, else null. */
export function checkScriptFor(projectPath: string): string | null {
  for (const rel of [CHECK_SCRIPT_PATH, LEGACY_CHECK_SCRIPT_PATH]) {
    if (existsSync(join(projectPath, ...rel.split("/")))) return rel;
  }
  return null;
}

/**
 * Pure status of a CLAUDE.md text against the section Loomwork would write. `installed`: a begin marker exists (new
 * or old). `upToDate`: writing the section again would change nothing (broken markers count as installed but not up to
 * date). `legacySection`: only the old 0.9.5 section is there, so it's out of date but must not block planning.
 */
export function contextStatusOf(fileText: string | null, expected: string): { installed: boolean; upToDate: boolean } & ProjectContractContextStatus {
  const doc = fileText ?? "";
  const hasNew = doc.includes(BEGIN_MARKER);
  const hasOld = doc.includes(LEGACY_BEGIN_MARKER);
  if (!hasNew && !hasOld) return { installed: false, upToDate: false };
  const legacy = hasNew ? {} : { legacySection: true };
  try {
    return { installed: true, upToDate: upsertMarkedSection(doc, expected) === doc, ...legacy };
  } catch {
    return { installed: true, upToDate: false, ...legacy };
  }
}
