<#
.SYNOPSIS
  Worker gate: typecheck + unit tests for the Loomwork app. Must print CHECK OK before every commit.
  Run from the worktree root: powershell -NoProfile -ExecutionPolicy Bypass -File tools/agents/check.ps1
#>
$ErrorActionPreference = 'Stop'
$root = (& 'C:\Program Files\Git\cmd\git.exe' -C $PSScriptRoot rev-parse --show-toplevel).Trim() -replace '/', '\'
Push-Location (Join-Path $root 'app')
try {
    if (-not (Test-Path node_modules)) { npm ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' } }
    npm run typecheck; if ($LASTEXITCODE -ne 0) { 'CHECK FAILED: typecheck'; exit 1 }
    npm test;          if ($LASTEXITCODE -ne 0) { 'CHECK FAILED: tests'; exit 1 }
    'CHECK OK'
} finally { Pop-Location }
