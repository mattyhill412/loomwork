<#
.SYNOPSIS
  Commander: tear down a task - close its herdr workspace, remove the worktree, delete the branch if merged.
  Refuses to delete an unmerged branch unless -DiscardUnmerged.
#>
param(
    [Parameter(Mandatory)] [string] $Slug,
    [string] $Base = 'dev',
    [string] $WorktreeRoot = $(if ($env:LOOMWORK_DEV_WORKTREES) { $env:LOOMWORK_DEV_WORKTREES } else { Join-Path $HOME 'loomwork-dev-worktrees' }),
    [switch] $DiscardUnmerged
)
$ErrorActionPreference = 'Stop'
$git = 'C:\Program Files\Git\cmd\git.exe'
$repo = (& $git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
$wt = Join-Path $WorktreeRoot $Slug
$branch = "task/$Slug"

$merged = [bool](& $git -C $repo branch --merged $Base --list $branch)
if (-not $merged -and -not $DiscardUnmerged) { throw "$branch is not merged into $Base. Merge it first or pass -DiscardUnmerged." }
if ((Test-Path $wt) -and -not $DiscardUnmerged) {
    $dirty = & $git -C $wt status --porcelain --untracked-files=no
    if ($dirty) { throw "$wt has uncommitted changes to tracked files:`n$($dirty -join "`n")`nCommit them or pass -DiscardUnmerged." }
}

# Close only the workspace this tooling created for the task
$ws = (herdr workspace list | ConvertFrom-Json).result.workspaces | Where-Object { $_.label -eq "task:$Slug" }
foreach ($w in $ws) { herdr workspace close $w.workspace_id | Out-Null }

if (Test-Path $wt) {
    & $git -C $repo worktree remove --force $wt
    if (Test-Path $wt) { Remove-Item -Recurse -Force $wt }   # leftover ignored dirs (node_modules) on Windows
}
& $git -C $repo worktree prune
if ($merged) { & $git -C $repo branch -d $branch } else { & $git -C $repo branch -D $branch }
"Removed $Slug"
