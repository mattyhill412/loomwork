<#
.SYNOPSIS
  Commander: one line per task worktree - branch, commits ahead of dev, dirty files, agent state, report present.
#>
param([string] $Base = 'dev')
$git = 'C:\Program Files\Git\cmd\git.exe'
$repo = (& $git -C $PSScriptRoot rev-parse --show-toplevel).Trim()

$agents = @{}
try {
    $list = herdr agent list | ConvertFrom-Json
    foreach ($a in $list.result.agents) { if ($a.name) { $agents[$a.name] = $a } }
} catch { }

$rows = @()
$lines = & $git -C $repo worktree list --porcelain
$cur = @{}
foreach ($l in ($lines + '')) {
    if ($l -like 'worktree *') { $cur = @{ path = $l.Substring(9) } }
    elseif ($l -like 'branch *') { $cur.branch = $l.Substring(7) -replace '^refs/heads/', '' }
    elseif ($l -eq '' -and $cur.branch -like 'task/*') {
        $slug = $cur.branch.Substring(5)
        $ahead = (& $git -C $repo rev-list --count "$Base..$($cur.branch)").Trim()
        $dirty = (& $git -C $cur.path status --porcelain | Measure-Object).Count
        $state = if ($agents.ContainsKey($slug)) { $agents[$slug].agent_status } else { '-' }
        $rows += [pscustomobject]@{
            Slug = $slug; Ahead = $ahead; Dirty = $dirty; Agent = $state
            Report = (Test-Path (Join-Path $cur.path '.task\REPORT.md'))
            Merged = [bool](& $git -C $repo branch --merged $Base --list $cur.branch)
        }
        $cur = @{}
    }
}
$rows | Sort-Object Slug | Format-Table -AutoSize
"{0} task worktrees" -f $rows.Count
