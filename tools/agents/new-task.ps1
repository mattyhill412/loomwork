<#
.SYNOPSIS
  Commander: spin up an isolated worktree + herdr workspace + Claude worker for one task.

.EXAMPLE
  ./tools/agents/new-task.ps1 -Slug tower-targeting -BriefFile C:\path\brief.md
  ./tools/agents/new-task.ps1 -Slug ball-physics -Brief "Implement ..." -Model sonnet
#>
param(
    [Parameter(Mandatory)] [ValidatePattern('^[a-z][a-z0-9-]{1,30}$')] [string] $Slug,
    [string] $Brief,
    [string] $BriefFile,
    [string] $Base = 'dev',
    [string] $Model = 'opus',
    [string] $PermissionMode = 'auto',
    [string] $WorktreeRoot = $(if ($env:LOOMWORK_DEV_WORKTREES) { $env:LOOMWORK_DEV_WORKTREES } else { Join-Path $HOME 'loomwork-dev-worktrees' }),
    [switch] $NoInstall,   # skip npm ci in app/ (worker then can't run check.ps1 until it installs)
    [switch] $NoStart      # create worktree + workspace only, don't launch the agent
)
$ErrorActionPreference = 'Stop'

if (-not $Brief -and -not $BriefFile) { throw 'Provide -Brief or -BriefFile.' }
if ($BriefFile) { $Brief = Get-Content -Raw -LiteralPath $BriefFile }

$git = 'C:\Program Files\Git\cmd\git.exe'
$repo = (& $git -C $PSScriptRoot rev-parse --show-toplevel).Trim() -replace '/', '\'
$wt = Join-Path $WorktreeRoot $Slug
$branch = "task/$Slug"

if (Test-Path $wt) { throw "Worktree path already exists: $wt" }
& $git -C $repo show-ref --verify --quiet "refs/heads/$branch"
if ($LASTEXITCODE -eq 0) { throw "Branch $branch already exists." }

# 1. Worktree on its own branch off $Base
New-Item -ItemType Directory -Force $WorktreeRoot | Out-Null
& $git -C $repo worktree add -b $branch $wt $Base
if ($LASTEXITCODE -ne 0) { throw 'git worktree add failed.' }

# 2. Install the app's dependencies in the worktree (npm's cache makes this quick after the first time)
if (-not $NoInstall -and (Test-Path "$wt\app\package-lock.json")) {
    Push-Location "$wt\app"
    try { npm ci --no-audit --no-fund | Out-Null; if ($LASTEXITCODE -ne 0) { Write-Warning "npm ci failed in $wt\app; the worker must install before checking." } }
    finally { Pop-Location }
}

# 3. Task brief (gitignored)
New-Item -ItemType Directory -Force "$wt\.task" | Out-Null
@"
# Task: $Slug

- Branch: ``$branch`` (based on ``$Base``)
- Worktree: ``$wt``
- Created: $(Get-Date -Format 'yyyy-MM-dd HH:mm')

## Brief

$Brief
"@ | Set-Content -Encoding utf8 "$wt\.task\BRIEF.md"

# 4. herdr workspace; pass a fresh PATH because the herdr server may predate git/uv installs
$path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$ws = herdr workspace create --cwd $wt --label "task:$Slug" --no-focus --env "PATH=$path" | ConvertFrom-Json
if (-not $ws.result) { throw "herdr workspace create failed: $($ws | ConvertTo-Json -Depth 5)" }
$wsId = $ws.result.workspace.workspace_id
$pane = $ws.result.root_pane.pane_id

$summary = [ordered]@{ slug = $Slug; branch = $branch; worktree = $wt; workspace = $wsId; pane = $pane; agent = $null }

if (-not $NoStart) {
    # 5. Launch the worker: no MCP (must not touch the commander's editor), auto permissions
    $started = $false
    for ($i = 0; $i -lt 5 -and -not $started; $i++) {
        $r = herdr agent start $Slug --kind claude --pane $pane --timeout 120000 -- `
            --model $Model --permission-mode $PermissionMode --strict-mcp-config -n $Slug 2>&1 | Out-String
        if ($r -match '"error"') {
            if ($r -match 'agent_not_ready') { Write-Warning "Worker '$Slug' is blocked at startup (likely a trust prompt): herdr agent read $Slug"; break }
            Start-Sleep -Seconds 2
        } else { $started = $true }
    }
    if ($started) {
        herdr agent prompt $Slug "You are worker agent '$Slug' in an isolated git worktree. Read .task/BRIEF.md and complete the task, following the 'Worker contract' section of CLAUDE.md exactly. Finish by writing .task/REPORT.md." | Out-Null
        $summary.agent = $Slug
    }
}

$summary | ConvertTo-Json
