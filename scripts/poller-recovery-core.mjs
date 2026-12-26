#!/usr/bin/env node
/**
 * APM-33 Cross-Project 0-Token Poller Recovery Core Module
 *
 * Reusable across all projects (agentpm, uninstaller, scenevoca, and future projects):
 * 1. Consumes `get_project_snapshot` compact pipeline summaries (`stalled_pipelines` / `actionable_pipelines`)
 *    and produces structured recovery/escalation intents.
 * 2. Eliminates `poller-last-state.json` permanent mute deadlocks with deterministic fingerprint dedupe +
 *    TTL re-wake + exponential backoff + circuit breaker.
 * 3. Performs 0-Token `orca orchestration worker-list` scanning to safely `worker-release` ONLY
 *    settled (`succeeded` / `failed`) sessions with `terminalState=reclaimable` that belong to the
 *    target project (never touching running sessions or other projects).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const DEFAULT_TTL_SECONDS = 300;
export const DEFAULT_BACKOFF_MULTIPLIER = 2;
export const DEFAULT_MAX_BACKOFF_SECONDS = 1800;
export const DEFAULT_MAX_CONSECUTIVE_WAKEUPS = 5;

const SETTLED_OUTCOMES = new Set(['succeeded', 'failed']);
const SETTLED_STATUSES = new Set(['succeeded', 'failed', 'completed', 'done']);
const ACTIVE_STATUSES = new Set(['running', 'pending', 'starting', 'queued', 'active']);

/**
 * Extract structured recovery & escalation actions from a project snapshot's
 * `actionable_pipelines` and `stalled_pipelines` arrays.
 */
export function extractPipelineRecoveryActions(snapshot) {
  const actionable = Array.isArray(snapshot?.actionable_pipelines)
    ? snapshot.actionable_pipelines
    : [];
  const stalled = Array.isArray(snapshot?.stalled_pipelines)
    ? snapshot.stalled_pipelines
    : [];

  const byId = new Map();
  for (const p of [...actionable, ...stalled]) {
    if (!p || typeof p !== 'object') continue;
    const key = String(p.id ?? p.pipeline_key ?? '');
    if (!key) continue;
    if (!byId.has(key)) {
      byId.set(key, p);
    }
  }

  const actions = [];
  for (const p of byId.values()) {
    const needsHuman = Boolean(p.needs_human_attention) || p.recovery_action === 'escalate_human';
    actions.push({
      pipeline_id: String(p.id ?? ''),
      pipeline_key: String(p.pipeline_key ?? ''),
      project_id: String(p.project_id ?? snapshot?.project?.id ?? ''),
      name: String(p.name ?? ''),
      status: String(p.status ?? ''),
      mode: needsHuman ? 'escalate_human' : 'auto_recover',
      recovery_action: String(p.recovery_action ?? (needsHuman ? 'escalate_human' : 'resume_stalled_step')),
      attention_reason: p.attention_reason ?? null,
      target_step_key: p.target_step_key ?? p.current_step_key ?? null,
      recovery_hint: p.recovery_hint ?? null,
      retry_count: Number(p.retry_count ?? 0),
      max_retries: Number(p.max_retries ?? 3),
      stalled_for_seconds:
        p.stalled_for_seconds === null || p.stalled_for_seconds === undefined
          ? null
          : Number(p.stalled_for_seconds),
      build_number: p.build_number ?? null,
      test_run_id: p.test_run_id ?? null,
      linked_task_keys: Array.isArray(p.linked_task_keys) ? p.linked_task_keys : [],
    });
  }

  actions.sort((a, b) => a.pipeline_key.localeCompare(b.pipeline_key));
  return actions;
}

/**
 * Determine whether a project snapshot has any actionable work requiring an orchestrator wakeup.
 */
export function summarizeSnapshotWork(snapshot) {
  const dispatchable = Array.isArray(snapshot?.queues?.dispatchable)
    ? snapshot.queues.dispatchable
    : [];
  const pendingAudit = Array.isArray(snapshot?.queues?.pending_audit)
    ? snapshot.queues.pending_audit
    : [];
  const staleRuns = Array.isArray(snapshot?.stale_runs) ? snapshot.stale_runs : [];
  const blockedTestRuns = Array.isArray(snapshot?.blocked_test_runs)
    ? snapshot.blocked_test_runs
    : [];
  const unlinkedFailed = Array.isArray(snapshot?.unlinked_failed_executions)
    ? snapshot.unlinked_failed_executions
    : [];
  const waitingHuman = Array.isArray(snapshot?.waiting_human_executions)
    ? snapshot.waiting_human_executions
    : [];
  const pipelineActions = extractPipelineRecoveryActions(snapshot);
  const pendingSubmissions = Number(snapshot?.pending_submissions_count ?? 0);
  const pendingProposals = Number(snapshot?.pending_knowledge_proposals_count ?? 0);

  const hasWork =
    dispatchable.length > 0 ||
    pendingAudit.length > 0 ||
    staleRuns.length > 0 ||
    blockedTestRuns.length > 0 ||
    unlinkedFailed.length > 0 ||
    waitingHuman.length > 0 ||
    pipelineActions.length > 0 ||
    pendingSubmissions > 0 ||
    pendingProposals > 0;

  return {
    has_work: hasWork,
    dispatchable_count: dispatchable.length,
    pending_audit_count: pendingAudit.length,
    stale_runs_count: staleRuns.length,
    blocked_test_runs_count: blockedTestRuns.length,
    unlinked_failed_count: unlinkedFailed.length,
    waiting_human_count: waitingHuman.length,
    actionable_pipelines_count: pipelineActions.length,
    pending_submissions_count: pendingSubmissions,
    pending_knowledge_proposals_count: pendingProposals,
    pipeline_actions: pipelineActions,
  };
}

/**
 * Compute a stable SHA-256 fingerprint of actionable snapshot state (ignoring volatile timestamps
 * like `generated_at` or `stalled_for_seconds` so genuine state changes wake immediately while
 * identical stuck states follow TTL re-wake + backoff).
 */
export function computeSnapshotFingerprint(snapshot) {
  const pipelineActions = extractPipelineRecoveryActions(snapshot).map((p) => ({
    key: p.pipeline_key,
    status: p.status,
    mode: p.mode,
    action: p.recovery_action,
    reason: p.attention_reason,
    step: p.target_step_key,
    retry: p.retry_count,
    build: p.build_number,
    test_run: p.test_run_id,
  }));

  const canonical = {
    project_id: snapshot?.project?.id ?? '',
    andon_active: Boolean(snapshot?.andon?.active),
    available_slots: Number(snapshot?.capacity?.available_slots ?? 0),
    dispatchable: (snapshot?.queues?.dispatchable ?? []).map((t) => `${t.key}:${t.status}`).sort(),
    pending_audit: (snapshot?.queues?.pending_audit ?? [])
      .map((item) => `${item?.task?.key ?? ''}:${item?.run?.id ?? ''}`)
      .sort(),
    stale_runs: (snapshot?.stale_runs ?? []).map((r) => `${r.id}:${r.task_key}`).sort(),
    blocked_test_runs: (snapshot?.blocked_test_runs ?? [])
      .map((r) => `${r.test_task_id ?? r.id}:${r.status}`)
      .sort(),
    unlinked_failed: (snapshot?.unlinked_failed_executions ?? [])
      .map((e) => `${e.execution_id ?? e.id}:${e.case_key}`)
      .sort(),
    waiting_human: (snapshot?.waiting_human_executions ?? [])
      .map((h) => `${h.execution_id ?? h.id}:${h.human_stage ?? ''}:${h.human_refresh_count ?? 0}`)
      .sort(),
    pending_submissions_count: Number(snapshot?.pending_submissions_count ?? 0),
    pending_knowledge_proposals_count: Number(snapshot?.pending_knowledge_proposals_count ?? 0),
    actionable_pipelines: pipelineActions,
  };

  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Evaluate fingerprint deduplication with TTL re-wake and exponential backoff circuit breaker.
 *
 * Solves permanent mute deadlock when a previous wake failed midway leaving fingerprint unchanged:
 * - New fingerprint -> immediate wake (consecutive=1)
 * - Same fingerprint within TTL/backoff -> muted (`deduped_within_ttl`)
 * - Same fingerprint after TTL/backoff -> re-wakes (`ttl_expired_rewake`) with exponential backoff
 * - Same fingerprint >= maxConsecutiveWakeups -> circuit breaks (`circuit_broken`) and signals escalation
 * - Idle snapshot (`hasWork=false`) -> resets counters cleanly
 */
export function evaluateDedupWithTtl(prevState, fingerprint, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const hasWork = options.hasWork !== false;
  const ttlSeconds = Math.max(10, Number(options.ttlSeconds ?? DEFAULT_TTL_SECONDS));
  const backoffMultiplier = Math.max(1, Number(options.backoffMultiplier ?? DEFAULT_BACKOFF_MULTIPLIER));
  const maxBackoffSeconds = Math.max(
    ttlSeconds,
    Number(options.maxBackoffSeconds ?? DEFAULT_MAX_BACKOFF_SECONDS),
  );
  const maxConsecutiveWakeups = Math.max(
    1,
    Number(options.maxConsecutiveWakeups ?? DEFAULT_MAX_CONSECUTIVE_WAKEUPS),
  );

  const prev = prevState && typeof prevState === 'object' ? prevState : {};

  if (!hasWork) {
    return {
      should_wake: false,
      reason: 'idle',
      escalate_human: false,
      remaining_ttl_seconds: 0,
      next_state: {
        ...prev,
        last_fingerprint: null,
        last_checked_at: nowIso,
        consecutive_same_fingerprint_wakeups: 0,
        circuit_broken: false,
        next_rewake_at: null,
      },
    };
  }

  const sameFingerprint = prev.last_fingerprint === fingerprint;
  if (!sameFingerprint) {
    const nextRewakeAt = new Date(nowMs + ttlSeconds * 1000).toISOString();
    return {
      should_wake: true,
      reason: 'fingerprint_changed',
      escalate_human: false,
      remaining_ttl_seconds: 0,
      next_state: {
        ...prev,
        last_fingerprint: fingerprint,
        last_wake_at: nowIso,
        last_checked_at: nowIso,
        consecutive_same_fingerprint_wakeups: 1,
        circuit_broken: false,
        next_rewake_at: nextRewakeAt,
      },
    };
  }

  const prevCount = Math.max(1, Number(prev.consecutive_same_fingerprint_wakeups ?? 1));
  const lastWakeMs = Date.parse(String(prev.last_wake_at ?? ''));
  const elapsedSec = Number.isFinite(lastWakeMs)
    ? Math.max(0, Math.floor((nowMs - lastWakeMs) / 1000))
    : ttlSeconds;

  const waitSeconds = Math.min(
    maxBackoffSeconds,
    Math.round(ttlSeconds * Math.pow(backoffMultiplier, Math.max(0, prevCount - 1))),
  );

  if (prevCount >= maxConsecutiveWakeups) {
    const newlyBroken = !prev.circuit_broken;
    return {
      should_wake: false,
      reason: 'circuit_broken',
      escalate_human: newlyBroken,
      remaining_ttl_seconds: 0,
      next_state: {
        ...prev,
        last_fingerprint: fingerprint,
        last_checked_at: nowIso,
        consecutive_same_fingerprint_wakeups: prevCount,
        circuit_broken: true,
        circuit_broken_at: prev.circuit_broken_at ?? nowIso,
        next_rewake_at: null,
      },
    };
  }

  if (elapsedSec < waitSeconds) {
    const remaining = waitSeconds - elapsedSec;
    return {
      should_wake: false,
      reason: 'deduped_within_ttl',
      escalate_human: false,
      remaining_ttl_seconds: remaining,
      next_state: {
        ...prev,
        last_fingerprint: fingerprint,
        last_checked_at: nowIso,
        consecutive_same_fingerprint_wakeups: prevCount,
        circuit_broken: false,
        next_rewake_at: new Date(lastWakeMs + waitSeconds * 1000).toISOString(),
      },
    };
  }

  const nextCount = prevCount + 1;
  const nextWait = Math.min(
    maxBackoffSeconds,
    Math.round(ttlSeconds * Math.pow(backoffMultiplier, Math.max(0, nextCount - 1))),
  );

  return {
    should_wake: true,
    reason: 'ttl_expired_rewake',
    escalate_human: false,
    remaining_ttl_seconds: 0,
    next_state: {
      ...prev,
      last_fingerprint: fingerprint,
      last_wake_at: nowIso,
      last_checked_at: nowIso,
      consecutive_same_fingerprint_wakeups: nextCount,
      circuit_broken: false,
      next_rewake_at: new Date(nowMs + nextWait * 1000).toISOString(),
    },
  };
}

/**
 * Parse raw JSON output from `orca orchestration worker-list --json` into a normalized array.
 */
export function parseWorkerListOutput(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    return parseWorkerListOutput(parsed);
  }
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.workers)) return raw.workers;
    if (Array.isArray(raw.items)) return raw.items;
    if (Array.isArray(raw.sessions)) return raw.sessions;
  }
  return [];
}

function getWorkerSessionId(worker) {
  const candidates = [
    worker?.id,
    worker?.sessionId,
    worker?.session_id,
    worker?.workerId,
    worker?.worker_id,
    worker?.orcaSessionId,
    worker?.orca_session_id,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function getWorkerTerminalState(worker) {
  const raw = worker?.terminalState ?? worker?.terminal_state ?? '';
  return String(raw).trim().toLowerCase();
}

function getWorkerOutcome(worker) {
  const candidates = [
    worker?.outcome,
    worker?.finalOutcome,
    worker?.final_outcome,
    worker?.lastOutcome,
    worker?.last_outcome,
    worker?.result?.outcome,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim().toLowerCase();
    }
  }
  return '';
}

function getWorkerStatus(worker) {
  const raw = worker?.status ?? worker?.state ?? '';
  return String(raw).trim().toLowerCase();
}

/**
 * Determine whether a worker entry belongs to the configured project scope.
 */
export function matchesProjectScope(worker, scope = {}) {
  if (scope.allowAllProjects === true) return true;

  const projectId = String(scope.projectId ?? '').trim().toLowerCase();
  const aliases = Array.isArray(scope.projectAliases)
    ? scope.projectAliases.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : [];
  const taskPrefixes = Array.isArray(scope.taskKeyPrefixes)
    ? scope.taskKeyPrefixes.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
    : [];
  const workspaceSubstrings = Array.isArray(scope.workspaceSubstrings)
    ? scope.workspaceSubstrings.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : [];

  const explicitProject = String(
    worker?.projectId ?? worker?.project_id ?? worker?.project ?? '',
  )
    .trim()
    .toLowerCase();
  if (explicitProject) {
    if (projectId && explicitProject === projectId) return true;
    if (aliases.includes(explicitProject)) return true;
    // If worker explicitly declares a DIFFERENT project, never match via fuzzy fallback.
    return false;
  }

  const haystackLower = [
    worker?.workspacePath,
    worker?.workspace_path,
    worker?.worktree,
    worker?.worktreePath,
    worker?.cwd,
    worker?.repo,
    worker?.branch,
    worker?.title,
    worker?.name,
    worker?.spec,
  ]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .toLowerCase();

  const haystackUpper = [
    worker?.taskKey,
    worker?.task_key,
    worker?.taskId,
    worker?.task_id,
    worker?.title,
    worker?.spec,
    worker?.branch,
  ]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .toUpperCase();

  for (const prefix of taskPrefixes) {
    const normalized = prefix.endsWith('-') ? prefix : `${prefix}-`;
    if (haystackUpper.includes(normalized)) return true;
  }

  for (const sub of workspaceSubstrings) {
    if (haystackLower.includes(sub)) return true;
  }

  if (projectId && haystackLower.includes(projectId)) return true;
  for (const alias of aliases) {
    if (haystackLower.includes(alias)) return true;
  }

  return false;
}

/**
 * Filter `orca orchestration worker-list` entries down to ONLY sessions that are:
 * 1. `terminalState === 'reclaimable'`
 * 2. Settled (`outcome` in `succeeded|failed` OR `status` in `succeeded|failed|completed|done`)
 *    - Explicitly handles settled workers whose底层 status anomalously lingers in `working`,
 *      while STRICTLY skipping any running/working session that has NO settled outcome!
 * 3. Owned by the configured project scope (never touches sibling projects).
 */
export function filterReclaimableWorkers(rawWorkers, options = {}) {
  const workers = parseWorkerListOutput(rawWorkers);
  const candidates = [];
  const skippedRunning = [];
  const skippedNotReclaimable = [];
  const skippedOtherProject = [];

  for (const worker of workers) {
    if (!worker || typeof worker !== 'object') continue;
    const sessionId = getWorkerSessionId(worker);
    if (!sessionId) continue;

    const terminalState = getWorkerTerminalState(worker);
    const outcome = getWorkerOutcome(worker);
    const status = getWorkerStatus(worker);

    const isSettled =
      SETTLED_OUTCOMES.has(outcome) ||
      (SETTLED_STATUSES.has(status) && !ACTIVE_STATUSES.has(status));

    if (!isSettled) {
      skippedRunning.push({
        session_id: sessionId,
        status,
        outcome: outcome || null,
        terminal_state: terminalState || null,
        reason: 'not_settled',
      });
      continue;
    }

    if (terminalState !== 'reclaimable') {
      skippedNotReclaimable.push({
        session_id: sessionId,
        status,
        outcome: outcome || status,
        terminal_state: terminalState || null,
        reason: 'terminal_not_reclaimable',
      });
      continue;
    }

    if (!matchesProjectScope(worker, options)) {
      skippedOtherProject.push({
        session_id: sessionId,
        status,
        outcome: outcome || status,
        terminal_state: terminalState,
        reason: 'other_project',
      });
      continue;
    }

    candidates.push({
      session_id: sessionId,
      status,
      outcome: outcome || status,
      terminal_state: terminalState,
      task_key: worker.taskKey ?? worker.task_key ?? null,
      workspace_path: worker.workspacePath ?? worker.workspace_path ?? worker.worktree ?? null,
    });
  }

  return {
    scanned_count: workers.length,
    candidates,
    skipped_running: skippedRunning,
    skipped_not_reclaimable: skippedNotReclaimable,
    skipped_other_project: skippedOtherProject,
  };
}

function defaultExecOrca(args, timeoutMs = 15000) {
  return execFileSync('orca', args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * 0-Token scan of `orca orchestration worker-list --json` + safe `orca orchestration worker-release`
 * for settled (`succeeded`/`failed`) & `terminalState=reclaimable` workers belonging to this project.
 */
export function reclaimSettledWorkers(options = {}) {
  const execFn = options.execFn ?? defaultExecOrca;
  const dryRun = Boolean(options.dryRun);
  const fromSession = options.fromSession ? String(options.fromSession).trim() : '';

  const listArgs = ['orchestration', 'worker-list', '--json'];
  if (fromSession) {
    listArgs.push('--from', fromSession);
  }

  let rawOutput;
  try {
    rawOutput = execFn(listArgs);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      scanned_count: 0,
      matched_count: 0,
      released: [],
      failed_releases: [],
      skipped_running: [],
      skipped_other_project: [],
    };
  }

  const filtered = filterReclaimableWorkers(rawOutput, options);
  const released = [];
  const failedReleases = [];

  for (const item of filtered.candidates) {
    const releaseArgs = ['orchestration', 'worker-release', '--worker', item.session_id];
    if (fromSession) {
      releaseArgs.push('--from', fromSession);
    }

    if (dryRun) {
      released.push({
        ...item,
        dry_run: true,
        command: `orca ${releaseArgs.join(' ')}`,
      });
      continue;
    }

    try {
      const stdout = execFn(releaseArgs);
      released.push({
        ...item,
        dry_run: false,
        command: `orca ${releaseArgs.join(' ')}`,
        output: typeof stdout === 'string' ? stdout.trim().slice(0, 200) : '',
      });
    } catch (err) {
      failedReleases.push({
        ...item,
        command: `orca ${releaseArgs.join(' ')}`,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    ok: failedReleases.length === 0,
    scanned_count: filtered.scanned_count,
    matched_count: filtered.candidates.length,
    released,
    failed_releases: failedReleases,
    skipped_running: filtered.skipped_running,
    skipped_other_project: filtered.skipped_other_project,
  };
}

export function loadPollerState(stateFile) {
  if (!stateFile || !fs.existsSync(stateFile)) return {};
  try {
    const raw = fs.readFileSync(stateFile, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function savePollerStateAtomic(stateFile, state) {
  if (!stateFile) return;
  const dir = path.dirname(stateFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${stateFile}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpFile, stateFile);
}

/**
 * Execute one complete 0-Token poller watchdog cycle:
 * 1. Fetch or accept `snapshot`
 * 2. Extract actionable/stalled workflow pipelines
 * 3. Optional 0-Token `worker-list` -> `worker-release` cleanup for settled `reclaimable` workers
 * 4. Evaluate fingerprint dedupe with TTL re-wake + exponential backoff circuit breaker
 * 5. Persist `poller-last-state.json` atomically
 */
export async function runPollerCycle(options) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  let snapshot = options.snapshot;

  if (!snapshot) {
    if (!options.baseUrl || !options.projectId || !options.token) {
      throw new Error('runPollerCycle requires either `snapshot` or (`baseUrl`, `projectId`, `token`)');
    }
    const fetchFn = options.fetchFn ?? globalThis.fetch;
    const url = `${String(options.baseUrl).replace(/\/+$/, '')}/api/projects/${encodeURIComponent(
      options.projectId,
    )}/snapshot`;
    const res = await fetchFn(url, {
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`Snapshot fetch failed with HTTP ${res.status}`);
    }
    snapshot = await res.json();
  }

  const work = summarizeSnapshotWork(snapshot);
  const fingerprint = computeSnapshotFingerprint(snapshot);
  const prevState = options.stateFile ? loadPollerState(options.stateFile) : (options.prevState ?? {});

  const dedupe = evaluateDedupWithTtl(prevState, fingerprint, {
    nowMs,
    hasWork: work.has_work,
    ttlSeconds: options.ttlSeconds,
    backoffMultiplier: options.backoffMultiplier,
    maxBackoffSeconds: options.maxBackoffSeconds,
    maxConsecutiveWakeups: options.maxConsecutiveWakeups,
  });

  let workerCleanup = null;
  if (options.reclaimWorkers !== false && (options.execFn || options.enableWorkerReclaim)) {
    workerCleanup = reclaimSettledWorkers({
      projectId: options.projectId ?? snapshot?.project?.id,
      projectAliases: options.projectAliases,
      taskKeyPrefixes: options.taskKeyPrefixes,
      workspaceSubstrings: options.workspaceSubstrings,
      allowAllProjects: options.allowAllProjects,
      fromSession: options.fromSession,
      dryRun: options.dryRun,
      execFn: options.execFn,
    });
  }

  const nextState = {
    ...dedupe.next_state,
    project_id: options.projectId ?? snapshot?.project?.id ?? null,
    last_work_summary: {
      dispatchable: work.dispatchable_count,
      pending_audit: work.pending_audit_count,
      stale_runs: work.stale_runs_count,
      actionable_pipelines: work.actionable_pipelines_count,
      waiting_human: work.waiting_human_count,
    },
    ...(workerCleanup
      ? {
          last_worker_cleanup: {
            at: new Date(nowMs).toISOString(),
            scanned: workerCleanup.scanned_count,
            released: workerCleanup.released.length,
            failed: workerCleanup.failed_releases.length,
          },
        }
      : {}),
  };

  if (options.stateFile && !options.dryRun) {
    savePollerStateAtomic(options.stateFile, nextState);
  }

  return {
    project_id: nextState.project_id,
    checked_at: new Date(nowMs).toISOString(),
    fingerprint,
    should_wake: dedupe.should_wake,
    wake_reason: dedupe.reason,
    escalate_human: dedupe.escalate_human,
    remaining_ttl_seconds: dedupe.remaining_ttl_seconds,
    work,
    pipeline_actions: work.pipeline_actions,
    worker_cleanup: workerCleanup,
    state: nextState,
  };
}
