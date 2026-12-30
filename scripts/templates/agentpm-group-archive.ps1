<#
.SYNOPSIS
  APM-51 0-Token Incremental Group Archive Wrapper for Windows (AgentPM工作群 Pilot ONLY)

.DESCRIPTION
  Runs `skills/agent-pm/scripts/orca-group-archive.mjs` with zero LLM token consumption.
  Intended to be triggered every 3-5 minutes by Windows Task Scheduler or appended as a
  lightweight step inside a project-scoped `precheck.ps1`.

  SCOPE REDLINE:
  Pilot defaults are strictly scoped to `agentpm` / `AgentPM工作群`.
  DO NOT attach `uninstaller` (`卸载任务群`) or `scenevoca` (`SceneVoca任务组`) seats
  or any Home Chat / poller / Worker session IDs.
#>
[CmdletBinding()]
param(
  [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
  [string]$ProjectId = 'agentpm',
  [string]$GroupLabel = 'AgentPM工作群',
  [string[]]$GroupIds = @(
    'bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db', # agentpm-main
    'bot-group-member-d80bb8fe-c930-4130-b0e8-59aeb901c536'  # agentpm-copilot
  ),
  [string]$BaseUrl = $(if ($env:AGENT_PM_URL) { $env:AGENT_PM_URL } else { 'http://127.0.0.1:3200' }),
  [string]$Token = $(if ($env:AGENT_PM_TOKEN) { $env:AGENT_PM_TOKEN } elseif ($env:AGENT_PM_WORKER_TOKEN) { $env:AGENT_PM_WORKER_TOKEN } else { '' }),
  [int]$Limit = 50,
  [string]$CursorFile = (Join-Path $env:USERPROFILE '.agent-pm\agentpm-group-archive-cursor.json'),
  [string]$OrcaBin = $(if ($env:ORCA_BIN) { $env:ORCA_BIN } else { 'orca' }),
  [switch]$DryRun,
  [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Ensure UTF-8 I/O for Chinese group labels & messages on Windows PowerShell 5.1 / 7+
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$scriptPath = Join-Path $RepoRoot 'skills\agent-pm\scripts\orca-group-archive.mjs'
if (-not (Test-Path -LiteralPath $scriptPath)) {
  throw "Archive script not found: $scriptPath"
}

$nodeArgs = @(
  $scriptPath,
  '-p', $ProjectId,
  '--group-label', $GroupLabel,
  '--limit', [string]$Limit,
  '--cursor-file', $CursorFile,
  '--orca-bin', $OrcaBin
)

foreach ($gid in $GroupIds) {
  if ($gid) {
    $nodeArgs += @('--group-id', $gid)
  }
}

if ($BaseUrl) {
  $nodeArgs += @('--url', $BaseUrl)
}
if ($Token) {
  $nodeArgs += @('--token', $Token)
}
if ($DryRun) {
  $nodeArgs += '--dry-run'
}
if ($Json) {
  $nodeArgs += '--json'
}

& node @nodeArgs
exit $LASTEXITCODE
