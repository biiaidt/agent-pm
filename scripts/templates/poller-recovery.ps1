<#
.SYNOPSIS
  APM-33 Cross-Project 0-Token Poller Recovery & Reclaimable Worker Cleanup Template (PowerShell 5.1 / 7+)

.DESCRIPTION
  Reusable Windows/PowerShell 0-Token watchdog template for projects such as `uninstaller`, `scenevoca`,
  and `agentpm`:
  1. Fetches compact `GET /api/projects/<ProjectId>/snapshot` and extracts `stalled_pipelines` /
     `actionable_pipelines` alongside task/Test Hub queues.
  2. Applies SHA-256 fingerprint deduplication with TTL re-wake + exponential backoff + circuit breaker
     persisted in `poller-last-state.json` (eliminates permanent mute deadlocks after partial wakeup failures).
  3. Scans `orca orchestration worker-list --json` and safely executes `orca orchestration worker-release`
     ONLY on settled (`succeeded`/`failed`) + `terminalState=reclaimable` sessions owned by this project
     (never harms running sessions or other projects).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectId,

  [string]$BaseUrl = $(if ($env:AGENT_PM_URL) { $env:AGENT_PM_URL } else { 'http://127.0.0.1:3200' }),
  [string]$Token = $(if ($env:AGENT_PM_ORCHESTRATOR_TOKEN) { $env:AGENT_PM_ORCHESTRATOR_TOKEN } else { $env:AGENT_PM_TOKEN }),
  [string]$StateFile = (Join-Path ([System.IO.Path]::GetTempPath()) "$ProjectId-poller-last-state.json"),
  [int]$TtlSeconds = 300,
  [int]$BackoffMultiplier = 2,
  [int]$MaxBackoffSeconds = 1800,
  [int]$MaxConsecutiveWakeups = 5,
  [string[]]$TaskKeyPrefixes = @(),
  [string[]]$WorkspaceHints = @(),
  [string]$FromSession = $env:ORCA_SESSION_ID,
  [switch]$ReclaimWorkers,
  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-Sha256Hex([string]$Text) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
    $hash = $sha.ComputeHash($bytes)
    return ([System.BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Test-WorkerOwnedByProject($Worker, [string]$ProjId, [string[]]$Prefixes, [string[]]$Hints) {
  $projLower = $ProjId.ToLowerInvariant()
  $explicit = ''
  foreach ($prop in @('projectId', 'project_id', 'project')) {
    if ($Worker.PSObject.Properties[$prop] -and $Worker.$prop) {
      $explicit = ([string]$Worker.$prop).Trim().ToLowerInvariant()
      break
    }
  }
  if ($explicit) {
    return ($explicit -eq $projLower)
  }

  $lowerParts = @()
  foreach ($prop in @('workspacePath', 'workspace_path', 'worktree', 'worktreePath', 'cwd', 'repo', 'branch', 'title', 'name', 'spec')) {
    if ($Worker.PSObject.Properties[$prop] -and $Worker.$prop) {
      $lowerParts += ([string]$Worker.$prop).ToLowerInvariant()
    }
  }
  $lowerBlob = $lowerParts -join ' '

  $upperParts = @()
  foreach ($prop in @('taskKey', 'task_key', 'taskId', 'task_id', 'title', 'spec', 'branch')) {
    if ($Worker.PSObject.Properties[$prop] -and $Worker.$prop) {
      $upperParts += ([string]$Worker.$prop).ToUpperInvariant()
    }
  }
  $upperBlob = $upperParts -join ' '

  foreach ($p in $Prefixes) {
    if (-not $p) { continue }
    $norm = $p.Trim().ToUpperInvariant()
    if (-not $norm.EndsWith('-')) { $norm = "$norm-" }
    if ($upperBlob.Contains($norm)) { return $true }
  }
  foreach ($h in $Hints) {
    if (-not $h) { continue }
    if ($lowerBlob.Contains($h.Trim().ToLowerInvariant())) { return $true }
  }
  return $lowerBlob.Contains($projLower)
}

function Invoke-ReclaimSettledWorkers([string]$ProjId, [string[]]$Prefixes, [string[]]$Hints, [string]$From, [bool]$IsDryRun) {
  $listArgs = @('orchestration', 'worker-list', '--json')
  if ($From) { $listArgs += @('--from', $From) }
  $raw = & orca @listArgs 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) {
    return [pscustomobject]@{ ok = $false; error = $raw.Trim(); released = @(); skipped_running = 0; skipped_other_project = 0 }
  }
  $parsed = $raw | ConvertFrom-Json
  $workers = if ($parsed -is [System.Array]) { $parsed }
             elseif ($parsed.PSObject.Properties['workers']) { @($parsed.workers) }
             elseif ($parsed.PSObject.Properties['items']) { @($parsed.items) }
             else { @() }

  $settledOutcomes = @('succeeded', 'failed')
  $settledStatuses = @('succeeded', 'failed', 'completed', 'done')
  $activeStatuses  = @('running', 'pending', 'starting', 'queued', 'active')

  $released = @()
  $skippedRunning = 0
  $skippedOther = 0

  foreach ($w in $workers) {
    if (-not $w) { continue }
    $sid = $null
    foreach ($p in @('id', 'sessionId', 'session_id', 'workerId', 'worker_id', 'orcaSessionId', 'orca_session_id')) {
      if ($w.PSObject.Properties[$p] -and $w.$p) { $sid = ([string]$w.$p).Trim(); break }
    }
    if (-not $sid) { continue }

    $termState = ''
    foreach ($p in @('terminalState', 'terminal_state')) {
      if ($w.PSObject.Properties[$p] -and $w.$p) { $termState = ([string]$w.$p).Trim().ToLowerInvariant(); break }
    }
    $outcome = ''
    foreach ($p in @('outcome', 'finalOutcome', 'final_outcome', 'lastOutcome', 'last_outcome')) {
      if ($w.PSObject.Properties[$p] -and $w.$p) { $outcome = ([string]$w.$p).Trim().ToLowerInvariant(); break }
    }
    $status = ''
    foreach ($p in @('status', 'state')) {
      if ($w.PSObject.Properties[$p] -and $w.$p) { $status = ([string]$w.$p).Trim().ToLowerInvariant(); break }
    }

    $isSettled = ($settledOutcomes -contains $outcome) -or (($settledStatuses -contains $status) -and -not ($activeStatuses -contains $status))
    if (-not $isSettled) { $skippedRunning++; continue }
    if ($termState -ne 'reclaimable') { continue }
    if (-not (Test-WorkerOwnedByProject -Worker $w -ProjId $ProjId -Prefixes $Prefixes -Hints $Hints)) {
      $skippedOther++
      continue
    }

    $relArgs = @('orchestration', 'worker-release', '--worker', $sid)
    if ($From) { $relArgs += @('--from', $From) }
    if ($IsDryRun) {
      $released += [pscustomobject]@{ session_id = $sid; outcome = $(if ($outcome) { $outcome } else { $status }); dry_run = $true }
    } else {
      & orca @relArgs | Out-Null
      if ($LASTEXITCODE -eq 0) {
        $released += [pscustomobject]@{ session_id = $sid; outcome = $(if ($outcome) { $outcome } else { $status }); dry_run = $false }
      }
    }
  }

  return [pscustomobject]@{
    ok = $true
    scanned = $workers.Count
    released = $released
    skipped_running = $skippedRunning
    skipped_other_project = $skippedOther
  }
}

if (-not $Token) {
  throw 'Missing AgentPM API token. Provide -Token or set AGENT_PM_ORCHESTRATOR_TOKEN.'
}

$snapUrl = "$($BaseUrl.TrimEnd('/'))/api/projects/$([uri]::EscapeDataString($ProjectId))/snapshot"
$headers = @{ Authorization = "Bearer $Token"; Accept = 'application/json' }
$snapshot = Invoke-RestMethod -Method Get -Uri $snapUrl -Headers $headers -TimeoutSec 15

$actionablePipelines = @()
if ($snapshot.PSObject.Properties['actionable_pipelines'] -and $snapshot.actionable_pipelines) {
  $actionablePipelines = @($snapshot.actionable_pipelines)
}
$dispatchableCount = @($snapshot.queues.dispatchable).Count
$pendingAuditCount = @($snapshot.queues.pending_audit).Count
$staleRunsCount    = @($snapshot.stale_runs).Count
$waitingHumanCount = @($snapshot.waiting_human_executions).Count
$hasWork = ($dispatchableCount + $pendingAuditCount + $staleRunsCount + $waitingHumanCount + $actionablePipelines.Count + [int]$snapshot.pending_submissions_count) -gt 0

$fpPayload = @{
  project_id = $ProjectId
  dispatchable = @($snapshot.queues.dispatchable | ForEach-Object { "$($_.key):$($_.status)" } | Sort-Object)
  pending_audit = @($snapshot.queues.pending_audit | ForEach-Object { "$($_.task.key):$($_.run.id)" } | Sort-Object)
  stale_runs = @($snapshot.stale_runs | ForEach-Object { "$($_.id):$($_.task_key)" } | Sort-Object)
  waiting_human = @($snapshot.waiting_human_executions | ForEach-Object { "$($_.execution_id):$($_.human_stage):$($_.human_refresh_count)" } | Sort-Object)
  actionable_pipelines = @($actionablePipelines | ForEach-Object { "$($_.pipeline_key):$($_.status):$($_.recovery_action):$($_.target_step_key):$($_.retry_count)" } | Sort-Object)
} | ConvertTo-Json -Depth 6 -Compress
$fingerprint = Get-Sha256Hex $fpPayload

$prev = @{}
if (Test-Path -LiteralPath $StateFile) {
  try {
    $loaded = Get-Content -LiteralPath $StateFile -Raw | ConvertFrom-Json
    if ($loaded) {
      foreach ($p in $loaded.PSObject.Properties) { $prev[$p.Name] = $p.Value }
    }
  } catch {}
}

$nowUtc = [DateTimeOffset]::UtcNow
$nowIso = $nowUtc.ToString('o')
$shouldWake = $false
$wakeReason = 'idle'
$escalateHuman = $false

if (-not $hasWork) {
  $prev['last_fingerprint'] = $null
  $prev['consecutive_same_fingerprint_wakeups'] = 0
  $prev['circuit_broken'] = $false
} elseif ($prev['last_fingerprint'] -ne $fingerprint) {
  $shouldWake = $true
  $wakeReason = 'fingerprint_changed'
  $prev['last_fingerprint'] = $fingerprint
  $prev['last_wake_at'] = $nowIso
  $prev['consecutive_same_fingerprint_wakeups'] = 1
  $prev['circuit_broken'] = $false
} else {
  $count = [Math]::Max(1, [int]$prev['consecutive_same_fingerprint_wakeups'])
  $lastWake = if ($prev['last_wake_at']) { [DateTimeOffset]::Parse([string]$prev['last_wake_at']) } else { $nowUtc.AddSeconds(-$TtlSeconds) }
  $elapsed = [Math]::Max(0, [int]($nowUtc - $lastWake).TotalSeconds)
  $waitSec = [Math]::Min($MaxBackoffSeconds, [int][Math]::Round($TtlSeconds * [Math]::Pow($BackoffMultiplier, [Math]::Max(0, $count - 1))))

  if ($count -ge $MaxConsecutiveWakeups) {
    $escalateHuman = -not [bool]$prev['circuit_broken']
    $prev['circuit_broken'] = $true
    $wakeReason = 'circuit_broken'
  } elseif ($elapsed -lt $waitSec) {
    $wakeReason = 'deduped_within_ttl'
  } else {
    $shouldWake = $true
    $wakeReason = 'ttl_expired_rewake'
    $prev['last_wake_at'] = $nowIso
    $prev['consecutive_same_fingerprint_wakeups'] = $count + 1
  }
}
$prev['last_checked_at'] = $nowIso

$cleanupResult = $null
if ($ReclaimWorkers) {
  $cleanupResult = Invoke-ReclaimSettledWorkers -ProjId $ProjectId -Prefixes $TaskKeyPrefixes -Hints $WorkspaceHints -From $FromSession -IsDryRun ([bool]$DryRun)
}

if (-not $DryRun) {
  $dir = Split-Path -Parent $StateFile
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  ($prev | ConvertTo-Json -Depth 6) | Set-Content -LiteralPath $StateFile -Encoding UTF8
}

[pscustomobject]@{
  project_id = $ProjectId
  checked_at = $nowIso
  fingerprint = $fingerprint
  should_wake = $shouldWake
  wake_reason = $wakeReason
  escalate_human = $escalateHuman
  actionable_pipelines = $actionablePipelines
  worker_cleanup = $cleanupResult
} | ConvertTo-Json -Depth 8
