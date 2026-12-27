import crypto from 'node:crypto';
import {
  AdvanceWorkflowStepSchema,
  CancelWorkflowPipelineSchema,
  CreateWorkflowPipelineSchema,
  FailWorkflowStepSchema,
  HeartbeatWorkflowPipelineSchema,
  ListWorkflowPipelinesQuerySchema,
  RecoverWorkflowPipelineSchema,
  mergeRedactionReasons,
  redactBody,
  type CreateWorkflowPipelineResponse,
  type RedactionReason,
  type WorkflowAttentionReason,
  type WorkflowExternalRefs,
  type WorkflowPipelineCountsDTO,
  type WorkflowPipelineDTO,
  type WorkflowPipelineDetailResponse,
  type WorkflowPipelineEventDTO,
  type WorkflowPipelineListResponse,
  type WorkflowPipelineSnapshotDTO,
  type WorkflowPipelineStatus,
  type WorkflowPipelineWebhookEventType,
  type WorkflowPipelineWebhookPayload,
  type WorkflowRecoveryAction,
  type WorkflowStepDTO,
  type WorkflowStepStatus,
} from '@agent-pm/shared';
import type { z } from 'zod';
import { assertProjectAccess, assertRole, type AuthActor } from './auth.js';
import { boolToInt, intToBool, parseJson, withImmediateTransaction, type Db } from './db.js';
import { HttpError } from './errors.js';
import type { HumanWebhookDispatcher } from './human-webhook.js';
import { assertNoSecrets } from './service.js';

type Row = Record<string, unknown>;

const PIPELINE_CREATE_ROLES = ['admin', 'orchestrator'] as const;
const PIPELINE_READ_ROLES = ['admin', 'orchestrator', 'worker', 'member'] as const;
const PIPELINE_MUTATE_STEP_ROLES = ['admin', 'orchestrator', 'worker'] as const;
const PIPELINE_RECOVER_ROLES = ['admin', 'orchestrator'] as const;
const PIPELINE_CANCEL_ROLES = ['admin', 'orchestrator'] as const;

function nowIso(): string {
  return new Date().toISOString();
}

function parseOrThrow<S extends z.ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      result.error.issues,
    );
  }
  return result.data;
}

function normalizeTaskKeys(keys: readonly string[] | undefined | null): string[] {
  if (!keys || keys.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keys) {
    const trimmed = String(raw).trim().toUpperCase();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function mergeExternalRefs(
  base: WorkflowExternalRefs | undefined | null,
  patch: WorkflowExternalRefs | undefined | null,
  extraLinkedTaskKeys?: readonly string[],
): WorkflowExternalRefs {
  const merged: WorkflowExternalRefs = { ...(base ?? {}) };
  if (patch) {
    if (patch.commit !== undefined) merged.commit = patch.commit;
    if (patch.branch !== undefined) merged.branch = patch.branch;
    if (patch.build_number !== undefined) merged.build_number = patch.build_number;
    if (patch.version !== undefined) merged.version = patch.version;
    if (patch.channel !== undefined) merged.channel = patch.channel;
    if (patch.variant_key !== undefined) merged.variant_key = patch.variant_key;
    if (patch.test_run_id !== undefined) merged.test_run_id = patch.test_run_id;
    if (patch.test_task_id !== undefined) merged.test_task_id = patch.test_task_id;
    if (patch.worker_dispatch_id !== undefined) {
      merged.worker_dispatch_id = patch.worker_dispatch_id;
    }
    if (patch.worker_session_id !== undefined) merged.worker_session_id = patch.worker_session_id;
    if (patch.artifact_urls !== undefined) {
      merged.artifact_urls = Array.from(
        new Set([...(merged.artifact_urls ?? []), ...patch.artifact_urls]),
      ).slice(0, 20);
    }
    if (patch.extra !== undefined) {
      merged.extra = { ...(merged.extra ?? {}), ...patch.extra };
    }
  }
  const combinedKeys = normalizeTaskKeys([
    ...(merged.linked_task_keys ?? []),
    ...(patch?.linked_task_keys ?? []),
    ...(extraLinkedTaskKeys ?? []),
  ]);
  if (combinedKeys.length > 0) {
    merged.linked_task_keys = combinedKeys.slice(0, 50);
  }
  return merged;
}

function sanitizeOptionalText(
  text: string | null | undefined,
  maxLength = 4000,
): { text: string | null; reasons: RedactionReason[] } {
  if (text === null || text === undefined) return { text: null, reasons: [] };
  const trimmed = text.trim();
  if (!trimmed) return { text: null, reasons: [] };
  const res = redactBody(trimmed, { maxLength });
  return { text: res.text, reasons: res.redaction_reasons };
}

interface PipelineEvaluation {
  effectiveStatus: WorkflowPipelineStatus;
  currentStepKey: string | null;
  currentStepTitle: string | null;
  currentStepStatus: WorkflowStepStatus | null;
  stepsCompleted: number;
  stepsTotal: number;
  stalledForSeconds: number | null;
  needsHumanAttention: boolean;
  isStalled: boolean;
  isActionable: boolean;
  attentionReason: WorkflowAttentionReason | null;
  recoveryAction: WorkflowRecoveryAction;
  targetStepKey: string | null;
  recoveryHint: string | null;
  stepStalledSecondsByKey: Map<string, number | null>;
  stepTimedOutKeys: Set<string>;
}

function evaluatePipelineHealth(
  pipelineRow: Row,
  stepRows: Row[],
  nowMs: number,
): PipelineEvaluation {
  const dbStatus = String(pipelineRow.status) as WorkflowPipelineStatus;
  const dbNeedsHuman = intToBool(pipelineRow.needs_human_attention);
  const pipelineRetry = Number(pipelineRow.retry_count ?? 0);
  const pipelineMaxRetries = Number(pipelineRow.max_retries ?? 3);
  const pipelineTimeoutSec = Math.max(10, Number(pipelineRow.stall_timeout_seconds ?? 1800));
  const pipelineHint =
    pipelineRow.recovery_hint === null || pipelineRow.recovery_hint === undefined
      ? null
      : String(pipelineRow.recovery_hint);

  const stepStalledSecondsByKey = new Map<string, number | null>();
  const stepTimedOutKeys = new Set<string>();
  const stepsTotal = stepRows.length;
  const stepsCompleted = stepRows.filter((s) => String(s.status) === 'completed').length;

  const findStepByKey = (key: string | null): Row | undefined =>
    key ? stepRows.find((s) => String(s.step_key) === key) : undefined;

  if (dbStatus === 'completed' || dbStatus === 'canceled') {
    const cur = findStepByKey(
      pipelineRow.current_step_key ? String(pipelineRow.current_step_key) : null,
    );
    return {
      effectiveStatus: dbStatus,
      currentStepKey: cur ? String(cur.step_key) : null,
      currentStepTitle: cur ? String(cur.title) : null,
      currentStepStatus: cur ? (String(cur.status) as WorkflowStepStatus) : null,
      stepsCompleted,
      stepsTotal,
      stalledForSeconds: null,
      needsHumanAttention: false,
      isStalled: false,
      isActionable: false,
      attentionReason: null,
      recoveryAction: 'none',
      targetStepKey: null,
      recoveryHint: pipelineHint,
      stepStalledSecondsByKey,
      stepTimedOutKeys,
    };
  }

  // Compute timeout per active step
  for (const s of stepRows) {
    const st = String(s.status) as WorkflowStepStatus;
    const key = String(s.step_key);
    if (st === 'running' || st === 'waiting_external' || st === 'stalled') {
      const refIso = String(
        s.heartbeat_at || s.started_at || pipelineRow.heartbeat_at || pipelineRow.updated_at,
      );
      const timeoutSec = Math.max(10, Number(s.stall_timeout_seconds ?? pipelineTimeoutSec));
      const refMs = Date.parse(refIso);
      const elapsedSec = Number.isFinite(refMs) ? Math.floor((nowMs - refMs) / 1000) : 0;
      if (elapsedSec >= timeoutSec) {
        stepTimedOutKeys.add(key);
        stepStalledSecondsByKey.set(key, Math.max(0, elapsedSec - timeoutSec));
      } else if (st === 'stalled') {
        stepStalledSecondsByKey.set(key, Math.max(0, elapsedSec));
      } else {
        stepStalledSecondsByKey.set(key, null);
      }
    } else {
      stepStalledSecondsByKey.set(key, null);
    }
  }

  const failedStep = stepRows.find((s) => String(s.status) === 'failed');
  const activeStep = stepRows.find((s) => {
    const st = String(s.status);
    return st === 'running' || st === 'waiting_external' || st === 'stalled';
  });
  const firstPendingStep = stepRows.find((s) => String(s.status) === 'pending');

  // Case 1: Failed step
  if (failedStep) {
    const key = String(failedStep.step_key);
    const title = String(failedStep.title);
    const stepRetry = Number(failedStep.retry_count ?? 0);
    const stepMaxRetries = Number(failedStep.max_retries ?? pipelineMaxRetries);
    const stepHint =
      failedStep.recovery_hint !== null && failedStep.recovery_hint !== undefined
        ? String(failedStep.recovery_hint)
        : pipelineHint;
    const exhausted =
      dbNeedsHuman || stepRetry >= stepMaxRetries || pipelineRetry >= pipelineMaxRetries;

    return {
      effectiveStatus: 'failed',
      currentStepKey: key,
      currentStepTitle: title,
      currentStepStatus: 'failed',
      stepsCompleted,
      stepsTotal,
      stalledForSeconds: null,
      needsHumanAttention: exhausted,
      isStalled: false,
      isActionable: true,
      attentionReason: exhausted ? 'retry_limit_exceeded' : 'step_failed_retryable',
      recoveryAction: exhausted ? 'escalate_human' : 'retry_failed_step',
      targetStepKey: key,
      recoveryHint:
        stepHint ??
        (exhausted
          ? `Step "${key}" (${title}) exceeded max retries (${stepRetry}/${stepMaxRetries}); human intervention required.`
          : `Retry failed step "${key}" (${title}) (${stepRetry}/${stepMaxRetries}).`),
      stepStalledSecondsByKey,
      stepTimedOutKeys,
    };
  }

  // Case 2: Active step (running / waiting_external / stalled)
  if (activeStep) {
    const key = String(activeStep.step_key);
    const title = String(activeStep.title);
    const st = String(activeStep.status) as WorkflowStepStatus;
    const stepRetry = Number(activeStep.retry_count ?? 0);
    const stepMaxRetries = Number(activeStep.max_retries ?? pipelineMaxRetries);
    const stepHint =
      activeStep.recovery_hint !== null && activeStep.recovery_hint !== undefined
        ? String(activeStep.recovery_hint)
        : pipelineHint;
    const isTimedOut = stepTimedOutKeys.has(key);
    const isStalled = st === 'stalled' || isTimedOut;

    if (isStalled) {
      const exhausted =
        dbNeedsHuman || stepRetry >= stepMaxRetries || pipelineRetry >= pipelineMaxRetries;
      return {
        effectiveStatus: 'stalled',
        currentStepKey: key,
        currentStepTitle: title,
        currentStepStatus: 'stalled',
        stepsCompleted,
        stepsTotal,
        stalledForSeconds: stepStalledSecondsByKey.get(key) ?? 0,
        needsHumanAttention: exhausted,
        isStalled: true,
        isActionable: true,
        attentionReason: exhausted ? 'retry_limit_exceeded' : 'step_heartbeat_timeout',
        recoveryAction: exhausted ? 'escalate_human' : 'resume_stalled_step',
        targetStepKey: key,
        recoveryHint:
          stepHint ??
          (exhausted
            ? `Step "${key}" (${title}) stalled and exceeded retry limit; human intervention required.`
            : `Step "${key}" (${title}) exceeded heartbeat timeout; resume or reclaim recovery.`),
        stepStalledSecondsByKey,
        stepTimedOutKeys,
      };
    }

    return {
      effectiveStatus: st,
      currentStepKey: key,
      currentStepTitle: title,
      currentStepStatus: st,
      stepsCompleted,
      stepsTotal,
      stalledForSeconds: null,
      needsHumanAttention: dbNeedsHuman,
      isStalled: false,
      isActionable: dbNeedsHuman,
      attentionReason: dbNeedsHuman ? 'retry_limit_exceeded' : null,
      recoveryAction: dbNeedsHuman ? 'escalate_human' : 'none',
      targetStepKey: dbNeedsHuman ? key : null,
      recoveryHint: stepHint,
      stepStalledSecondsByKey,
      stepTimedOutKeys,
    };
  }

  // Case 3: Upstream step(s) completed, downstream pending step NOT triggered
  if (firstPendingStep && stepsCompleted > 0) {
    const key = String(firstPendingStep.step_key);
    const title = String(firstPendingStep.title);
    const stepHint =
      firstPendingStep.recovery_hint !== null && firstPendingStep.recovery_hint !== undefined
        ? String(firstPendingStep.recovery_hint)
        : pipelineHint;

    const lastCompleted = [...stepRows]
      .reverse()
      .find((s) => String(s.status) === 'completed');
    const refIso = String(
      lastCompleted?.completed_at || pipelineRow.updated_at || pipelineRow.created_at,
    );
    const refMs = Date.parse(refIso);
    const gapSeconds = Number.isFinite(refMs) ? Math.max(0, Math.floor((nowMs - refMs) / 1000)) : 0;
    const exhausted = dbNeedsHuman || pipelineRetry >= pipelineMaxRetries;

    return {
      effectiveStatus: 'stalled',
      currentStepKey: key,
      currentStepTitle: title,
      currentStepStatus: 'pending',
      stepsCompleted,
      stepsTotal,
      stalledForSeconds: gapSeconds,
      needsHumanAttention: exhausted,
      isStalled: true,
      isActionable: true,
      attentionReason: exhausted ? 'retry_limit_exceeded' : 'upstream_completed_next_untriggered',
      recoveryAction: exhausted ? 'escalate_human' : 'trigger_next_step',
      targetStepKey: key,
      recoveryHint:
        stepHint ??
        `Upstream step completed; trigger next step "${key}" (${title}).`,
      stepStalledSecondsByKey,
      stepTimedOutKeys,
    };
  }

  // Case 4: Pending pipeline (first step never started)
  if (firstPendingStep) {
    const key = String(firstPendingStep.step_key);
    const title = String(firstPendingStep.title);
    const stepHint =
      firstPendingStep.recovery_hint !== null && firstPendingStep.recovery_hint !== undefined
        ? String(firstPendingStep.recovery_hint)
        : pipelineHint;
    const refIso = String(pipelineRow.heartbeat_at || pipelineRow.updated_at || pipelineRow.created_at);
    const refMs = Date.parse(refIso);
    const elapsedSec = Number.isFinite(refMs) ? Math.floor((nowMs - refMs) / 1000) : 0;
    const timedOut = elapsedSec >= pipelineTimeoutSec || dbStatus === 'stalled';

    if (timedOut) {
      const exhausted = dbNeedsHuman || pipelineRetry >= pipelineMaxRetries;
      return {
        effectiveStatus: 'stalled',
        currentStepKey: key,
        currentStepTitle: title,
        currentStepStatus: 'pending',
        stepsCompleted,
        stepsTotal,
        stalledForSeconds: Math.max(0, elapsedSec - pipelineTimeoutSec),
        needsHumanAttention: exhausted,
        isStalled: true,
        isActionable: true,
        attentionReason: exhausted ? 'retry_limit_exceeded' : 'step_heartbeat_timeout',
        recoveryAction: exhausted ? 'escalate_human' : 'trigger_next_step',
        targetStepKey: key,
        recoveryHint:
          stepHint ?? `Pipeline has not started initial step "${key}" (${title}) within timeout.`,
        stepStalledSecondsByKey,
        stepTimedOutKeys,
      };
    }

    return {
      effectiveStatus: 'pending',
      currentStepKey: key,
      currentStepTitle: title,
      currentStepStatus: 'pending',
      stepsCompleted,
      stepsTotal,
      stalledForSeconds: null,
      needsHumanAttention: dbNeedsHuman,
      isStalled: false,
      isActionable: dbNeedsHuman,
      attentionReason: dbNeedsHuman ? 'retry_limit_exceeded' : null,
      recoveryAction: dbNeedsHuman ? 'escalate_human' : 'none',
      targetStepKey: key,
      recoveryHint: stepHint,
      stepStalledSecondsByKey,
      stepTimedOutKeys,
    };
  }

  // All steps completed (defensive fallback)
  return {
    effectiveStatus: 'completed',
    currentStepKey: null,
    currentStepTitle: null,
    currentStepStatus: null,
    stepsCompleted,
    stepsTotal,
    stalledForSeconds: null,
    needsHumanAttention: false,
    isStalled: false,
    isActionable: false,
    attentionReason: null,
    recoveryAction: 'none',
    targetStepKey: null,
    recoveryHint: pipelineHint,
    stepStalledSecondsByKey,
    stepTimedOutKeys,
  };
}

function toStepDTO(row: Row, evalInfo: PipelineEvaluation): WorkflowStepDTO {
  const key = String(row.step_key);
  const dbStatus = String(row.status) as WorkflowStepStatus;
  const effectiveStepStatus: WorkflowStepStatus =
    evalInfo.stepTimedOutKeys.has(key) &&
    (dbStatus === 'running' || dbStatus === 'waiting_external')
      ? 'stalled'
      : dbStatus;
  return {
    id: String(row.id),
    pipeline_id: String(row.pipeline_id),
    project_id: String(row.project_id),
    step_order: Number(row.step_order),
    step_key: key,
    title: String(row.title),
    stage_type: String(row.stage_type),
    status: effectiveStepStatus,
    external_refs: parseJson<WorkflowExternalRefs>(row.external_refs_json, {}),
    heartbeat_at:
      row.heartbeat_at === null || row.heartbeat_at === undefined ? null : String(row.heartbeat_at),
    stall_timeout_seconds: Number(row.stall_timeout_seconds),
    stalled_for_seconds: evalInfo.stepStalledSecondsByKey.get(key) ?? null,
    retry_count: Number(row.retry_count ?? 0),
    max_retries: Number(row.max_retries ?? 3),
    recovery_hint:
      row.recovery_hint === null || row.recovery_hint === undefined
        ? null
        : String(row.recovery_hint),
    last_error:
      row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
    result_summary:
      row.result_summary === null || row.result_summary === undefined
        ? null
        : String(row.result_summary),
    worker_dispatch_id:
      row.worker_dispatch_id === null || row.worker_dispatch_id === undefined
        ? null
        : String(row.worker_dispatch_id),
    started_at:
      row.started_at === null || row.started_at === undefined ? null : String(row.started_at),
    completed_at:
      row.completed_at === null || row.completed_at === undefined ? null : String(row.completed_at),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toEventDTO(row: Row): WorkflowPipelineEventDTO {
  return {
    id: Number(row.id),
    pipeline_id: String(row.pipeline_id),
    project_id: String(row.project_id),
    step_key: row.step_key === null || row.step_key === undefined ? null : String(row.step_key),
    event_type: String(row.event_type),
    actor_role: String(row.actor_role),
    actor_name: String(row.actor_name),
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    created_at: String(row.created_at),
  };
}

function toPipelineDTO(row: Row, evalInfo: PipelineEvaluation): WorkflowPipelineDTO {
  const externalRefs = parseJson<WorkflowExternalRefs>(row.external_refs_json, {});
  const linkedTaskKeys = normalizeTaskKeys([
    ...parseJson<string[]>(row.linked_task_keys_json, []),
    ...(externalRefs.linked_task_keys ?? []),
  ]);
  return {
    id: String(row.id),
    pipeline_key: String(row.pipeline_key),
    project_id: String(row.project_id),
    idempotency_key:
      row.idempotency_key === null || row.idempotency_key === undefined
        ? null
        : String(row.idempotency_key),
    name: String(row.name),
    pipeline_type: String(row.pipeline_type),
    status: evalInfo.effectiveStatus,
    current_step_key: evalInfo.currentStepKey,
    current_step_title: evalInfo.currentStepTitle,
    current_step_status: evalInfo.currentStepStatus,
    steps_completed: evalInfo.stepsCompleted,
    steps_total: evalInfo.stepsTotal,
    external_refs: externalRefs,
    linked_task_keys: linkedTaskKeys,
    heartbeat_at:
      row.heartbeat_at === null || row.heartbeat_at === undefined ? null : String(row.heartbeat_at),
    stall_timeout_seconds: Number(row.stall_timeout_seconds),
    stalled_for_seconds: evalInfo.stalledForSeconds,
    retry_count: Number(row.retry_count ?? 0),
    max_retries: Number(row.max_retries ?? 3),
    needs_human_attention: evalInfo.needsHumanAttention,
    is_actionable: evalInfo.isActionable,
    is_stalled: evalInfo.isStalled,
    attention_reason: evalInfo.attentionReason,
    recovery_action: evalInfo.recoveryAction,
    target_step_key: evalInfo.targetStepKey,
    recovery_hint: evalInfo.recoveryHint,
    last_error:
      row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
    claimed_by_role:
      row.claimed_by_role === null || row.claimed_by_role === undefined
        ? null
        : String(row.claimed_by_role),
    claimed_by_name:
      row.claimed_by_name === null || row.claimed_by_name === undefined
        ? null
        : String(row.claimed_by_name),
    claimed_dispatch_id:
      row.claimed_dispatch_id === null || row.claimed_dispatch_id === undefined
        ? null
        : String(row.claimed_dispatch_id),
    created_by_role: String(row.created_by_role),
    created_by_name: String(row.created_by_name),
    redaction_reasons: parseJson<RedactionReason[]>(row.redaction_reasons_json, []),
    started_at:
      row.started_at === null || row.started_at === undefined ? null : String(row.started_at),
    completed_at:
      row.completed_at === null || row.completed_at === undefined ? null : String(row.completed_at),
    canceled_at:
      row.canceled_at === null || row.canceled_at === undefined ? null : String(row.canceled_at),
    canceled_reason:
      row.canceled_reason === null || row.canceled_reason === undefined
        ? null
        : String(row.canceled_reason),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toSnapshotDTO(dto: WorkflowPipelineDTO): WorkflowPipelineSnapshotDTO {
  const truncatedHint =
    dto.recovery_hint && dto.recovery_hint.length > 240
      ? `${dto.recovery_hint.slice(0, 237)}...`
      : dto.recovery_hint;
  return {
    id: dto.id,
    pipeline_key: dto.pipeline_key,
    project_id: dto.project_id,
    name: dto.name,
    pipeline_type: dto.pipeline_type,
    status: dto.status,
    current_step_key: dto.current_step_key,
    current_step_title: dto.current_step_title,
    current_step_status: dto.current_step_status,
    steps_completed: dto.steps_completed,
    steps_total: dto.steps_total,
    build_number: dto.external_refs.build_number ?? null,
    test_run_id: dto.external_refs.test_task_id ?? dto.external_refs.test_run_id ?? null,
    linked_task_keys: dto.linked_task_keys.slice(0, 12),
    heartbeat_at: dto.heartbeat_at,
    stall_timeout_seconds: dto.stall_timeout_seconds,
    stalled_for_seconds: dto.stalled_for_seconds,
    retry_count: dto.retry_count,
    max_retries: dto.max_retries,
    needs_human_attention: dto.needs_human_attention,
    attention_reason: dto.attention_reason,
    recovery_action: dto.recovery_action,
    target_step_key: dto.target_step_key,
    recovery_hint: truncatedHint,
    updated_at: dto.updated_at,
  };
}

function buildWebhookPayload(
  eventType: WorkflowPipelineWebhookEventType,
  dto: WorkflowPipelineDTO,
  actor?: { role: string; name: string },
): WorkflowPipelineWebhookPayload {
  const now = nowIso();
  const eventId = crypto.randomUUID();
  const stepPart = dto.target_step_key ?? dto.current_step_key ?? 'pipeline';
  const eventKey = `${eventType}:${dto.id}:${stepPart}:${dto.retry_count}:${dto.status}`;
  return {
    event_type: eventType,
    event_id: eventId,
    event_key: eventKey,
    project_id: dto.project_id,
    pipeline_id: dto.id,
    pipeline_key: dto.pipeline_key,
    pipeline_name: dto.name,
    pipeline_status: dto.status,
    step_key: dto.current_step_key,
    target_step_key: dto.target_step_key,
    attention_reason: dto.attention_reason,
    recovery_action: dto.recovery_action,
    recovery_hint: dto.recovery_hint,
    retry_count: dto.retry_count,
    max_retries: dto.max_retries,
    needs_human_attention: dto.needs_human_attention,
    build_number: dto.external_refs.build_number ?? null,
    test_run_id: dto.external_refs.test_task_id ?? dto.external_refs.test_run_id ?? null,
    linked_task_keys: dto.linked_task_keys,
    triggered_at: now,
    ...(actor ? { actor_role: actor.role, actor_name: actor.name } : {}),
  };
}

/**
 * Authoritatively reconciles DB rows when a pipeline transitions into stalled or circuit-broken
 * state on read (snapshot/list/get), appending an audit event once and firing APM-32 webhook wakeup.
 */
function reconcilePipelineState(
  db: Db,
  pipelineRow: Row,
  stepRows: Row[],
  nowMs: number,
  webhookDispatcher?: HumanWebhookDispatcher,
): { pipelineRow: Row; stepRows: Row[]; evaluation: PipelineEvaluation } {
  const evalInfo = evaluatePipelineHealth(pipelineRow, stepRows, nowMs);
  const dbStatus = String(pipelineRow.status) as WorkflowPipelineStatus;
  const dbNeedsHuman = intToBool(pipelineRow.needs_human_attention);
  const dbRecoveryAction = String(pipelineRow.recovery_action ?? 'none');

  const newlyStalled = evalInfo.effectiveStatus === 'stalled' && dbStatus !== 'stalled';
  const newlyCircuitBroken = evalInfo.needsHumanAttention && !dbNeedsHuman;
  const hasStepTimeoutUpdate = Array.from(evalInfo.stepTimedOutKeys).some((k) => {
    const s = stepRows.find((r) => String(r.step_key) === k);
    return s && String(s.status) !== 'stalled';
  });
  const needsPersist =
    newlyStalled ||
    newlyCircuitBroken ||
    hasStepTimeoutUpdate ||
    (evalInfo.recoveryAction !== dbRecoveryAction &&
      dbStatus !== 'completed' &&
      dbStatus !== 'canceled');

  if (!needsPersist) {
    return { pipelineRow, stepRows, evaluation: evalInfo };
  }

  const now = new Date(nowMs).toISOString();
  const pipelineId = String(pipelineRow.id);
  const projectId = String(pipelineRow.project_id);

  let updatedPipelineRow = pipelineRow;
  let updatedStepRows = stepRows;

  withImmediateTransaction(db, () => {
    for (const k of evalInfo.stepTimedOutKeys) {
      db.prepare(
        `UPDATE workflow_steps
         SET status = 'stalled', updated_at = ?
         WHERE pipeline_id = ? AND step_key = ? AND status IN ('running', 'waiting_external')`,
      ).run(now, pipelineId, k);
    }

    db.prepare(
      `UPDATE workflow_pipelines
       SET status = ?,
           current_step_key = ?,
           needs_human_attention = ?,
           recovery_action = ?,
           updated_at = ?
       WHERE id = ? AND status NOT IN ('completed', 'canceled')`,
    ).run(
      evalInfo.effectiveStatus,
      evalInfo.currentStepKey,
      boolToInt(evalInfo.needsHumanAttention),
      evalInfo.recoveryAction,
      now,
      pipelineId,
    );

    if (newlyStalled) {
      db.prepare(
        `INSERT INTO workflow_pipeline_events
          (pipeline_id, project_id, step_key, event_type, actor_role, actor_name, payload_json, created_at)
         VALUES (?, ?, ?, 'pipeline_stalled_detected', 'orchestrator', 'system-stall-detector', ?, ?)`,
      ).run(
        pipelineId,
        projectId,
        evalInfo.targetStepKey,
        JSON.stringify({
          attention_reason: evalInfo.attentionReason,
          recovery_action: evalInfo.recoveryAction,
          target_step_key: evalInfo.targetStepKey,
          stalled_for_seconds: evalInfo.stalledForSeconds,
          recovery_hint: evalInfo.recoveryHint,
        }),
        now,
      );
    }

    if (newlyCircuitBroken) {
      db.prepare(
        `INSERT INTO workflow_pipeline_events
          (pipeline_id, project_id, step_key, event_type, actor_role, actor_name, payload_json, created_at)
         VALUES (?, ?, ?, 'pipeline_circuit_broken', 'orchestrator', 'system-stall-detector', ?, ?)`,
      ).run(
        pipelineId,
        projectId,
        evalInfo.targetStepKey,
        JSON.stringify({
          attention_reason: evalInfo.attentionReason,
          recovery_action: evalInfo.recoveryAction,
          retry_count: Number(pipelineRow.retry_count ?? 0),
          max_retries: Number(pipelineRow.max_retries ?? 3),
        }),
        now,
      );
    }

    updatedPipelineRow =
      (db.prepare('SELECT * FROM workflow_pipelines WHERE id = ?').get(pipelineId) as Row) ??
      pipelineRow;
    updatedStepRows = db
      .prepare('SELECT * FROM workflow_steps WHERE pipeline_id = ? ORDER BY step_order ASC')
      .all(pipelineId) as Row[];
  });

  const refreshedEval = evaluatePipelineHealth(updatedPipelineRow, updatedStepRows, nowMs);
  if (webhookDispatcher && (newlyStalled || newlyCircuitBroken)) {
    const dto = toPipelineDTO(updatedPipelineRow, refreshedEval);
    const eventType: WorkflowPipelineWebhookEventType = newlyCircuitBroken
      ? 'workflow_pipeline.circuit_broken'
      : 'workflow_pipeline.stalled';
    webhookDispatcher.dispatchPipelineEvent(
      buildWebhookPayload(eventType, dto, { role: 'orchestrator', name: 'system-stall-detector' }),
    );
  }

  return {
    pipelineRow: updatedPipelineRow,
    stepRows: updatedStepRows,
    evaluation: refreshedEval,
  };
}

export function buildWorkflowPipelineProjectSnapshot(
  db: Db,
  projectId: string,
  nowMs: number,
  webhookDispatcher?: HumanWebhookDispatcher,
): {
  active_pipelines: WorkflowPipelineSnapshotDTO[];
  stalled_pipelines: WorkflowPipelineSnapshotDTO[];
  actionable_pipelines: WorkflowPipelineSnapshotDTO[];
  pipeline_counts: WorkflowPipelineCountsDTO;
} {
  const rows = db
    .prepare(
      `SELECT * FROM workflow_pipelines
       WHERE project_id = ?
       ORDER BY updated_at DESC`,
    )
    .all(projectId) as Row[];

  const counts: WorkflowPipelineCountsDTO = {
    active: 0,
    stalled: 0,
    actionable: 0,
    needs_human_attention: 0,
    completed: 0,
    canceled: 0,
  };

  if (rows.length === 0) {
    return {
      active_pipelines: [],
      stalled_pipelines: [],
      actionable_pipelines: [],
      pipeline_counts: counts,
    };
  }

  const activeRows: Row[] = [];
  for (const r of rows) {
    const st = String(r.status);
    if (st === 'completed') {
      counts.completed += 1;
    } else if (st === 'canceled') {
      counts.canceled += 1;
    } else {
      activeRows.push(r);
    }
  }

  const activePipelines: WorkflowPipelineSnapshotDTO[] = [];
  const stalledPipelines: WorkflowPipelineSnapshotDTO[] = [];
  const actionablePipelines: WorkflowPipelineSnapshotDTO[] = [];

  const stepsStmt = db.prepare(
    'SELECT * FROM workflow_steps WHERE pipeline_id = ? ORDER BY step_order ASC',
  );

  for (const row of activeRows) {
    const stepRows = stepsStmt.all(String(row.id)) as Row[];
    const reconciled = reconcilePipelineState(db, row, stepRows, nowMs, webhookDispatcher);
    const dto = toPipelineDTO(reconciled.pipelineRow, reconciled.evaluation);
    if (dto.status === 'completed') {
      counts.completed += 1;
      continue;
    }
    if (dto.status === 'canceled') {
      counts.canceled += 1;
      continue;
    }

    const snap = toSnapshotDTO(dto);
    counts.active += 1;
    activePipelines.push(snap);
    if (dto.is_stalled) {
      counts.stalled += 1;
      stalledPipelines.push(snap);
    }
    if (dto.is_actionable) {
      counts.actionable += 1;
      actionablePipelines.push(snap);
    }
    if (dto.needs_human_attention) {
      counts.needs_human_attention += 1;
    }
  }

  return {
    active_pipelines: activePipelines,
    stalled_pipelines: stalledPipelines,
    actionable_pipelines: actionablePipelines,
    pipeline_counts: counts,
  };
}

export class WorkflowPipelineService {
  constructor(
    private readonly db: Db,
    private readonly webhookDispatcher?: HumanWebhookDispatcher,
  ) {}

  private requireProject(projectId: string): Row {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
      | Row
      | undefined;
    if (!row) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project "${projectId}" not found`);
    }
    return row;
  }

  private findPipelineRow(idOrKey: string): Row | undefined {
    const trimmed = idOrKey.trim();
    const byKey = this.db
      .prepare('SELECT * FROM workflow_pipelines WHERE UPPER(pipeline_key) = UPPER(?)')
      .get(trimmed) as Row | undefined;
    if (byKey) return byKey;
    return this.db
      .prepare('SELECT * FROM workflow_pipelines WHERE id = ?')
      .get(trimmed) as Row | undefined;
  }

  private requirePipelineRow(idOrKey: string): Row {
    const row = this.findPipelineRow(idOrKey);
    if (!row) {
      throw new HttpError(404, 'PIPELINE_NOT_FOUND', `Workflow pipeline "${idOrKey}" not found`);
    }
    return row;
  }

  private loadSteps(pipelineId: string): Row[] {
    return this.db
      .prepare('SELECT * FROM workflow_steps WHERE pipeline_id = ? ORDER BY step_order ASC')
      .all(pipelineId) as Row[];
  }

  private loadEvents(pipelineId: string, limit = 100): WorkflowPipelineEventDTO[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM workflow_pipeline_events
         WHERE pipeline_id = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(pipelineId, limit) as Row[];
    return rows.map(toEventDTO);
  }

  private appendEvent(
    pipelineId: string,
    projectId: string,
    stepKey: string | null,
    eventType: string,
    actor: AuthActor,
    payload: Record<string, unknown>,
    createdAt: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO workflow_pipeline_events
          (pipeline_id, project_id, step_key, event_type, actor_role, actor_name, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        pipelineId,
        projectId,
        stepKey,
        eventType,
        actor.role,
        actor.name,
        JSON.stringify(payload),
        createdAt,
      );
  }

  private buildDetail(
    pipelineRow: Row,
    stepRows: Row[],
    nowMs = Date.now(),
  ): WorkflowPipelineDetailResponse {
    const reconciled = reconcilePipelineState(
      this.db,
      pipelineRow,
      stepRows,
      nowMs,
      this.webhookDispatcher,
    );
    const pipeline = toPipelineDTO(reconciled.pipelineRow, reconciled.evaluation);
    const steps = reconciled.stepRows.map((s) => toStepDTO(s, reconciled.evaluation));
    const events = this.loadEvents(pipeline.id);
    return { pipeline, steps, events };
  }

  // --- Create / Idempotent Get ---

  createPipeline(
    projectId: string,
    input: unknown,
    actor: AuthActor,
  ): CreateWorkflowPipelineResponse {
    assertRole(
      actor,
      PIPELINE_CREATE_ROLES,
      'Only admin or orchestrator can create workflow pipelines',
    );
    assertProjectAccess(actor, projectId);
    const data = parseOrThrow(CreateWorkflowPipelineSchema, input);
    assertNoSecrets(data, 'workflow pipeline');

    const now = nowIso();
    const nowMs = Date.parse(now);

    const redactionReasons: RedactionReason[] = [];
    const safePipelineHint = sanitizeOptionalText(data.recovery_hint, 2000);
    redactionReasons.push(...safePipelineHint.reasons);

    const sanitizedSteps = data.steps.map((step) => {
      const hint = sanitizeOptionalText(step.recovery_hint, 2000);
      redactionReasons.push(...hint.reasons);
      return { ...step, recovery_hint: hint.text };
    });

    const outcome = withImmediateTransaction(this.db, () => {
      const projectRow = this.requireProject(projectId);

      if (data.idempotency_key) {
        const existing = this.db
          .prepare(
            'SELECT * FROM workflow_pipelines WHERE project_id = ? AND idempotency_key = ?',
          )
          .get(projectId, data.idempotency_key) as Row | undefined;
        if (existing) {
          const existingSteps = this.loadSteps(String(existing.id));
          const evalInfo = evaluatePipelineHealth(existing, existingSteps, nowMs);
          const existingDto = toPipelineDTO(existing, evalInfo);
          if (data.on_duplicate === 'conflict') {
            throw new HttpError(
              409,
              'PIPELINE_IDEMPOTENCY_CONFLICT',
              `Workflow pipeline with idempotency_key "${data.idempotency_key}" already exists (${existingDto.pipeline_key})`,
              { existing_pipeline: toSnapshotDTO(existingDto) },
            );
          }
          return {
            deduplicated: true,
            pipelineRow: existing,
            stepRows: existingSteps,
          };
        }
      }

      const seq = Math.max(1, Number(projectRow.next_pipeline_seq ?? 1));
      const keyPrefix = String(projectRow.key_prefix);
      const pipelineKey = `WP-${keyPrefix}-${seq}`;
      const pipelineId = crypto.randomUUID();

      this.db
        .prepare('UPDATE projects SET next_pipeline_seq = ?, updated_at = ? WHERE id = ?')
        .run(seq + 1, now, projectId);

      const mergedRefs = mergeExternalRefs(
        data.external_refs,
        data.worker_dispatch_id ? { worker_dispatch_id: data.worker_dispatch_id } : undefined,
        data.linked_task_keys,
      );
      const linkedTaskKeys = mergedRefs.linked_task_keys ?? [];

      const initialStatus: WorkflowPipelineStatus = data.auto_start_first_step
        ? data.initial_step_status
        : 'pending';
      const firstStepKey = sanitizedSteps[0]!.step_key;

      this.db
        .prepare(
          `INSERT INTO workflow_pipelines
            (id, pipeline_key, project_id, idempotency_key, name, pipeline_type, status,
             current_step_key, external_refs_json, linked_task_keys_json, heartbeat_at,
             stall_timeout_seconds, retry_count, max_retries, needs_human_attention,
             recovery_hint, recovery_action, last_error, claimed_by_role, claimed_by_name,
             claimed_dispatch_id, created_by_role, created_by_name, redaction_reasons_json,
             started_at, completed_at, canceled_at, canceled_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 'none', NULL, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
        )
        .run(
          pipelineId,
          pipelineKey,
          projectId,
          data.idempotency_key ?? null,
          data.name,
          data.pipeline_type,
          initialStatus,
          firstStepKey,
          JSON.stringify(mergedRefs),
          JSON.stringify(linkedTaskKeys),
          now,
          data.stall_timeout_seconds,
          data.max_retries,
          safePipelineHint.text,
          data.auto_start_first_step ? actor.role : null,
          data.auto_start_first_step ? actor.name : null,
          data.worker_dispatch_id ?? null,
          actor.role,
          actor.name,
          JSON.stringify(mergeRedactionReasons(redactionReasons)),
          data.auto_start_first_step ? now : null,
          now,
          now,
        );

      const stepStmt = this.db.prepare(
        `INSERT INTO workflow_steps
          (id, pipeline_id, project_id, step_order, step_key, title, stage_type, status,
           external_refs_json, heartbeat_at, stall_timeout_seconds, retry_count, max_retries,
           recovery_hint, last_error, result_summary, worker_dispatch_id, started_at, completed_at,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, NULL, ?, ?, NULL, ?, ?)`,
      );

      sanitizedSteps.forEach((step, idx) => {
        const isFirstActive = idx === 0 && data.auto_start_first_step;
        const stepStatus: WorkflowStepStatus = isFirstActive
          ? data.initial_step_status
          : 'pending';
        stepStmt.run(
          crypto.randomUUID(),
          pipelineId,
          projectId,
          idx + 1,
          step.step_key,
          step.title,
          step.stage_type,
          stepStatus,
          JSON.stringify(step.external_refs ?? {}),
          isFirstActive ? now : null,
          step.stall_timeout_seconds ?? data.stall_timeout_seconds,
          step.max_retries ?? data.max_retries,
          step.recovery_hint,
          isFirstActive ? (data.worker_dispatch_id ?? null) : null,
          isFirstActive ? now : null,
          now,
          now,
        );
      });

      this.appendEvent(
        pipelineId,
        projectId,
        firstStepKey,
        'pipeline_created',
        actor,
        {
          pipeline_key: pipelineKey,
          name: data.name,
          pipeline_type: data.pipeline_type,
          steps_count: sanitizedSteps.length,
          idempotency_key: data.idempotency_key ?? null,
          auto_start_first_step: data.auto_start_first_step,
        },
        now,
      );

      return {
        deduplicated: false,
        pipelineRow: this.db
          .prepare('SELECT * FROM workflow_pipelines WHERE id = ?')
          .get(pipelineId) as Row,
        stepRows: this.loadSteps(pipelineId),
      };
    });

    const detail = this.buildDetail(outcome.pipelineRow, outcome.stepRows, nowMs);
    return { ...detail, deduplicated: outcome.deduplicated };
  }

  // --- List & Get ---

  listPipelines(
    projectId: string,
    rawQuery: unknown,
    actor: AuthActor,
  ): WorkflowPipelineListResponse {
    assertRole(actor, PIPELINE_READ_ROLES);
    assertProjectAccess(actor, projectId);
    this.requireProject(projectId);

    const query = parseOrThrow(ListWorkflowPipelinesQuerySchema, rawQuery ?? {});
    const nowMs = Date.now();
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;

    const rows = this.db
      .prepare('SELECT * FROM workflow_pipelines WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Row[];

    const allDtos: WorkflowPipelineDTO[] = [];
    for (const row of rows) {
      const steps = this.loadSteps(String(row.id));
      const reconciled = reconcilePipelineState(
        this.db,
        row,
        steps,
        nowMs,
        this.webhookDispatcher,
      );
      allDtos.push(toPipelineDTO(reconciled.pipelineRow, reconciled.evaluation));
    }

    const filtered = allDtos.filter((p) => {
      if (query.status && p.status !== query.status) return false;
      if (query.actionable_only && !p.is_actionable) return false;
      if (query.include_terminal === false && (p.status === 'completed' || p.status === 'canceled')) {
        return false;
      }
      return true;
    });

    return {
      pipelines: filtered.slice(offset, offset + limit),
      total: filtered.length,
      limit,
      offset,
    };
  }

  getPipeline(idOrKey: string, actor: AuthActor): WorkflowPipelineDetailResponse {
    assertRole(actor, PIPELINE_READ_ROLES);
    const row = this.requirePipelineRow(idOrKey);
    assertProjectAccess(actor, String(row.project_id));
    const steps = this.loadSteps(String(row.id));
    return this.buildDetail(row, steps, Date.now());
  }

  // --- Advance Step ---

  advanceStep(
    idOrKey: string,
    input: unknown,
    actor: AuthActor,
  ): WorkflowPipelineDetailResponse {
    assertRole(
      actor,
      PIPELINE_MUTATE_STEP_ROLES,
      'Only admin, orchestrator, or worker can advance workflow steps',
    );
    const data = parseOrThrow(AdvanceWorkflowStepSchema, input ?? {});
    assertNoSecrets(data, 'workflow step advance');

    const now = nowIso();
    const nowMs = Date.parse(now);

    const safeSummary = sanitizeOptionalText(data.result_summary, 4000);
    const safeHint =
      data.recovery_hint === undefined
        ? undefined
        : sanitizeOptionalText(data.recovery_hint, 2000);

    const { pipelineRow, stepRows } = withImmediateTransaction(this.db, () => {
      const pRow = this.requirePipelineRow(idOrKey);
      const projectId = String(pRow.project_id);
      assertProjectAccess(actor, projectId);

      const pStatus = String(pRow.status) as WorkflowPipelineStatus;
      if (pStatus === 'completed' || pStatus === 'canceled') {
        throw new HttpError(
          409,
          'PIPELINE_ALREADY_TERMINAL',
          `Workflow pipeline "${String(pRow.pipeline_key)}" is already ${pStatus}`,
        );
      }

      const steps = this.loadSteps(String(pRow.id));
      const targetKey =
        data.step_key ??
        (pRow.current_step_key ? String(pRow.current_step_key) : null) ??
        (steps.find((s) => String(s.status) !== 'completed')?.step_key
          ? String(steps.find((s) => String(s.status) !== 'completed')!.step_key)
          : null);

      const targetStep = targetKey
        ? steps.find((s) => String(s.step_key) === targetKey)
        : undefined;
      if (!targetStep) {
        throw new HttpError(
          404,
          'PIPELINE_STEP_NOT_FOUND',
          `Step "${targetKey ?? ''}" not found in pipeline "${String(pRow.pipeline_key)}"`,
        );
      }

      const stepId = String(targetStep.id);
      const stepKey = String(targetStep.step_key);
      const prevStepStatus = String(targetStep.status) as WorkflowStepStatus;
      if (prevStepStatus === 'canceled') {
        throw new HttpError(409, 'PIPELINE_STEP_CANCELED', `Step "${stepKey}" is canceled`);
      }

      const existingPipelineRefs = parseJson<WorkflowExternalRefs>(pRow.external_refs_json, {});
      const mergedPipelineRefs = mergeExternalRefs(
        existingPipelineRefs,
        {
          ...(data.external_refs ?? {}),
          ...(data.worker_dispatch_id ? { worker_dispatch_id: data.worker_dispatch_id } : {}),
        },
        data.linked_task_keys,
      );
      const existingStepRefs = parseJson<WorkflowExternalRefs>(targetStep.external_refs_json, {});
      const mergedStepRefs = mergeExternalRefs(
        existingStepRefs,
        {
          ...(data.external_refs ?? {}),
          ...(data.worker_dispatch_id ? { worker_dispatch_id: data.worker_dispatch_id } : {}),
        },
        data.linked_task_keys,
      );

      const mergedReasons = mergeRedactionReasons(
        parseJson<string[]>(pRow.redaction_reasons_json, []),
        safeSummary.reasons,
        safeHint?.reasons,
      );

      let nextPipelineStatus: WorkflowPipelineStatus = pStatus;
      let nextCurrentStepKey: string | null = stepKey;
      let nextCompletedAt: string | null = null;
      let nextRecoveryAction: WorkflowRecoveryAction = 'none';
      let eventType = 'step_started';

      if (data.action === 'start' || data.action === 'waiting_external') {
        const nextStepStatus: WorkflowStepStatus =
          data.action === 'waiting_external' ? 'waiting_external' : 'running';
        eventType = data.action === 'waiting_external' ? 'step_waiting_external' : 'step_started';
        nextPipelineStatus = nextStepStatus;

        this.db
          .prepare(
            `UPDATE workflow_steps
             SET status = ?,
                 external_refs_json = ?,
                 heartbeat_at = ?,
                 stall_timeout_seconds = COALESCE(?, stall_timeout_seconds),
                 recovery_hint = CASE WHEN ? THEN ? ELSE recovery_hint END,
                 last_error = NULL,
                 worker_dispatch_id = COALESCE(?, worker_dispatch_id),
                 started_at = COALESCE(started_at, ?),
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            nextStepStatus,
            JSON.stringify(mergedStepRefs),
            now,
            data.stall_timeout_seconds ?? null,
            safeHint !== undefined ? 1 : 0,
            safeHint?.text ?? null,
            data.worker_dispatch_id ?? null,
            now,
            now,
            stepId,
          );
      } else {
        // action === 'complete'
        eventType = 'step_completed';
        this.db
          .prepare(
            `UPDATE workflow_steps
             SET status = 'completed',
                 external_refs_json = ?,
                 heartbeat_at = ?,
                 result_summary = COALESCE(?, result_summary),
                 recovery_hint = CASE WHEN ? THEN ? ELSE recovery_hint END,
                 last_error = NULL,
                 worker_dispatch_id = COALESCE(?, worker_dispatch_id),
                 started_at = COALESCE(started_at, ?),
                 completed_at = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            JSON.stringify(mergedStepRefs),
            now,
            safeSummary.text,
            safeHint !== undefined ? 1 : 0,
            safeHint?.text ?? null,
            data.worker_dispatch_id ?? null,
            now,
            now,
            now,
            stepId,
          );

        const refreshedSteps = this.loadSteps(String(pRow.id));
        const nextPending = refreshedSteps.find((s) => String(s.status) === 'pending');
        const allCompleted = refreshedSteps.every((s) => String(s.status) === 'completed');

        if (allCompleted) {
          nextPipelineStatus = 'completed';
          nextCurrentStepKey = stepKey;
          nextCompletedAt = now;
          nextRecoveryAction = 'none';
        } else if (nextPending && data.auto_start_next) {
          const nextKey = String(nextPending.step_key);
          nextCurrentStepKey = nextKey;
          nextPipelineStatus = data.next_step_status;
          nextRecoveryAction = 'none';
          this.db
            .prepare(
              `UPDATE workflow_steps
               SET status = ?,
                   heartbeat_at = ?,
                   started_at = COALESCE(started_at, ?),
                   updated_at = ?
               WHERE id = ?`,
            )
            .run(data.next_step_status, now, now, now, String(nextPending.id));
        } else if (nextPending) {
          // Upstream completed, downstream not triggered -> authoritative stall/handoff gap!
          nextCurrentStepKey = String(nextPending.step_key);
          nextPipelineStatus = 'stalled';
          nextRecoveryAction = 'trigger_next_step';
        } else {
          const activeOther = refreshedSteps.find((s) => {
            const st = String(s.status);
            return st === 'running' || st === 'waiting_external';
          });
          nextCurrentStepKey = activeOther ? String(activeOther.step_key) : stepKey;
          nextPipelineStatus = activeOther
            ? (String(activeOther.status) as WorkflowPipelineStatus)
            : 'running';
        }
      }

      this.db
        .prepare(
          `UPDATE workflow_pipelines
           SET status = ?,
               current_step_key = ?,
               external_refs_json = ?,
               linked_task_keys_json = ?,
               heartbeat_at = ?,
               recovery_action = ?,
               needs_human_attention = CASE WHEN ? = 'completed' THEN 0 ELSE needs_human_attention END,
               last_error = NULL,
               redaction_reasons_json = ?,
               started_at = COALESCE(started_at, ?),
               completed_at = COALESCE(?, completed_at),
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextPipelineStatus,
          nextCurrentStepKey,
          JSON.stringify(mergedPipelineRefs),
          JSON.stringify(mergedPipelineRefs.linked_task_keys ?? []),
          now,
          nextRecoveryAction,
          nextPipelineStatus,
          JSON.stringify(mergedReasons),
          now,
          nextCompletedAt,
          now,
          String(pRow.id),
        );

      this.appendEvent(
        String(pRow.id),
        projectId,
        stepKey,
        eventType,
        actor,
        {
          action: data.action,
          auto_start_next: data.auto_start_next,
          next_step_key: nextCurrentStepKey,
          pipeline_status: nextPipelineStatus,
          result_summary: safeSummary.text,
          external_refs: data.external_refs ?? null,
        },
        now,
      );

      if (nextPipelineStatus === 'completed') {
        this.appendEvent(
          String(pRow.id),
          projectId,
          stepKey,
          'pipeline_completed',
          actor,
          { completed_at: now },
          now,
        );
      }

      return {
        pipelineRow: this.db
          .prepare('SELECT * FROM workflow_pipelines WHERE id = ?')
          .get(String(pRow.id)) as Row,
        stepRows: this.loadSteps(String(pRow.id)),
      };
    });

    return this.buildDetail(pipelineRow, stepRows, nowMs);
  }

  // --- Heartbeat & External Artifact Receipt ---

  heartbeatPipeline(
    idOrKey: string,
    input: unknown,
    actor: AuthActor,
  ): WorkflowPipelineDetailResponse {
    assertRole(
      actor,
      PIPELINE_MUTATE_STEP_ROLES,
      'Only admin, orchestrator, or worker can send pipeline heartbeats',
    );
    const data = parseOrThrow(HeartbeatWorkflowPipelineSchema, input ?? {});
    assertNoSecrets(data, 'workflow pipeline heartbeat');

    const now = nowIso();
    const nowMs = Date.parse(now);
    const safeNote = sanitizeOptionalText(data.note, 2000);
    const safeHint =
      data.recovery_hint === undefined
        ? undefined
        : sanitizeOptionalText(data.recovery_hint, 2000);

    const { pipelineRow, stepRows } = withImmediateTransaction(this.db, () => {
      const pRow = this.requirePipelineRow(idOrKey);
      const projectId = String(pRow.project_id);
      assertProjectAccess(actor, projectId);

      const pStatus = String(pRow.status) as WorkflowPipelineStatus;
      if (pStatus === 'completed' || pStatus === 'canceled') {
        throw new HttpError(
          409,
          'PIPELINE_ALREADY_TERMINAL',
          `Workflow pipeline "${String(pRow.pipeline_key)}" is already ${pStatus}`,
        );
      }

      const steps = this.loadSteps(String(pRow.id));
      const targetKey =
        data.step_key ??
        (pRow.current_step_key ? String(pRow.current_step_key) : null) ??
        (steps.find((s) => {
          const st = String(s.status);
          return st === 'running' || st === 'waiting_external' || st === 'stalled';
        })?.step_key
          ? String(
              steps.find((s) => {
                const st = String(s.status);
                return st === 'running' || st === 'waiting_external' || st === 'stalled';
              })!.step_key,
            )
          : null);

      const targetStep = targetKey
        ? steps.find((s) => String(s.step_key) === targetKey)
        : undefined;

      const mergedPipelineRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(pRow.external_refs_json, {}),
        {
          ...(data.external_refs ?? {}),
          ...(data.worker_dispatch_id ? { worker_dispatch_id: data.worker_dispatch_id } : {}),
        },
        data.linked_task_keys,
      );

      const mergedReasons = mergeRedactionReasons(
        parseJson<string[]>(pRow.redaction_reasons_json, []),
        safeNote.reasons,
        safeHint?.reasons,
      );

      let nextPipelineStatus = pStatus;
      if (targetStep) {
        const curStepStatus = String(targetStep.status) as WorkflowStepStatus;
        const nextStepStatus: WorkflowStepStatus =
          data.status ??
          (curStepStatus === 'stalled' ? 'running' : curStepStatus);
        const mergedStepRefs = mergeExternalRefs(
          parseJson<WorkflowExternalRefs>(targetStep.external_refs_json, {}),
          {
            ...(data.external_refs ?? {}),
            ...(data.worker_dispatch_id ? { worker_dispatch_id: data.worker_dispatch_id } : {}),
          },
          data.linked_task_keys,
        );

        this.db
          .prepare(
            `UPDATE workflow_steps
             SET status = ?,
                 external_refs_json = ?,
                 heartbeat_at = ?,
                 stall_timeout_seconds = COALESCE(?, stall_timeout_seconds),
                 recovery_hint = CASE WHEN ? THEN ? ELSE recovery_hint END,
                 worker_dispatch_id = COALESCE(?, worker_dispatch_id),
                 started_at = COALESCE(started_at, CASE WHEN ? IN ('running','waiting_external') THEN ? ELSE NULL END),
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            nextStepStatus,
            JSON.stringify(mergedStepRefs),
            now,
            data.stall_timeout_seconds ?? null,
            safeHint !== undefined ? 1 : 0,
            safeHint?.text ?? null,
            data.worker_dispatch_id ?? null,
            nextStepStatus,
            now,
            now,
            String(targetStep.id),
          );

        if (nextStepStatus === 'running' || nextStepStatus === 'waiting_external') {
          nextPipelineStatus = nextStepStatus;
        }
      }

      this.db
        .prepare(
          `UPDATE workflow_pipelines
           SET status = ?,
               current_step_key = COALESCE(?, current_step_key),
               external_refs_json = ?,
               linked_task_keys_json = ?,
               heartbeat_at = ?,
               stall_timeout_seconds = COALESCE(?, stall_timeout_seconds),
               recovery_hint = CASE WHEN ? THEN ? ELSE recovery_hint END,
               recovery_action = CASE WHEN ? IN ('running','waiting_external') THEN 'none' ELSE recovery_action END,
               redaction_reasons_json = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextPipelineStatus,
          targetStep ? String(targetStep.step_key) : null,
          JSON.stringify(mergedPipelineRefs),
          JSON.stringify(mergedPipelineRefs.linked_task_keys ?? []),
          now,
          data.stall_timeout_seconds ?? null,
          safeHint !== undefined ? 1 : 0,
          safeHint?.text ?? null,
          nextPipelineStatus,
          JSON.stringify(mergedReasons),
          now,
          String(pRow.id),
        );

      this.appendEvent(
        String(pRow.id),
        projectId,
        targetStep ? String(targetStep.step_key) : null,
        'step_heartbeat',
        actor,
        {
          status: data.status ?? nextPipelineStatus,
          note: safeNote.text,
          external_refs: data.external_refs ?? null,
        },
        now,
      );

      return {
        pipelineRow: this.db
          .prepare('SELECT * FROM workflow_pipelines WHERE id = ?')
          .get(String(pRow.id)) as Row,
        stepRows: this.loadSteps(String(pRow.id)),
      };
    });

    return this.buildDetail(pipelineRow, stepRows, nowMs);
  }

  // --- Fail Step (with retry counter & auto circuit breaker) ---

  failStep(
    idOrKey: string,
    input: unknown,
    actor: AuthActor,
  ): WorkflowPipelineDetailResponse {
    assertRole(
      actor,
      PIPELINE_MUTATE_STEP_ROLES,
      'Only admin, orchestrator, or worker can fail workflow steps',
    );
    const data = parseOrThrow(FailWorkflowStepSchema, input);
    assertNoSecrets(data, 'workflow step failure');

    const now = nowIso();
    const nowMs = Date.parse(now);
    const safeError = sanitizeOptionalText(data.error, 4000);
    const safeHint = sanitizeOptionalText(data.recovery_hint, 2000);

    let webhookEventType: WorkflowPipelineWebhookEventType | null = null;

    const { pipelineRow, stepRows } = withImmediateTransaction(this.db, () => {
      const pRow = this.requirePipelineRow(idOrKey);
      const projectId = String(pRow.project_id);
      assertProjectAccess(actor, projectId);

      const pStatus = String(pRow.status) as WorkflowPipelineStatus;
      if (pStatus === 'completed' || pStatus === 'canceled') {
        throw new HttpError(
          409,
          'PIPELINE_ALREADY_TERMINAL',
          `Workflow pipeline "${String(pRow.pipeline_key)}" is already ${pStatus}`,
        );
      }

      const steps = this.loadSteps(String(pRow.id));
      const targetKey =
        data.step_key ??
        (pRow.current_step_key ? String(pRow.current_step_key) : null) ??
        (steps.find((s) => String(s.status) !== 'completed')?.step_key
          ? String(steps.find((s) => String(s.status) !== 'completed')!.step_key)
          : null);
      const targetStep = targetKey
        ? steps.find((s) => String(s.step_key) === targetKey)
        : undefined;
      if (!targetStep) {
        throw new HttpError(
          404,
          'PIPELINE_STEP_NOT_FOUND',
          `Step "${targetKey ?? ''}" not found in pipeline "${String(pRow.pipeline_key)}"`,
        );
      }

      const nextStepRetry = Number(targetStep.retry_count ?? 0) + 1;
      const stepMaxRetries = Number(targetStep.max_retries ?? pRow.max_retries ?? 3);
      const nextPipeRetry = Number(pRow.retry_count ?? 0) + 1;
      const pipeMaxRetries = Number(pRow.max_retries ?? 3);

      const circuitBroken =
        !data.retryable || nextStepRetry >= stepMaxRetries || nextPipeRetry >= pipeMaxRetries;
      const recoveryAction: WorkflowRecoveryAction = circuitBroken
        ? 'escalate_human'
        : 'retry_failed_step';
      webhookEventType = circuitBroken
        ? 'workflow_pipeline.circuit_broken'
        : 'workflow_pipeline.failed_retryable';

      const mergedPipelineRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(pRow.external_refs_json, {}),
        data.external_refs,
        data.linked_task_keys,
      );
      const mergedStepRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(targetStep.external_refs_json, {}),
        data.external_refs,
        data.linked_task_keys,
      );
      const mergedReasons = mergeRedactionReasons(
        parseJson<string[]>(pRow.redaction_reasons_json, []),
        safeError.reasons,
        safeHint.reasons,
      );

      this.db
        .prepare(
          `UPDATE workflow_steps
           SET status = 'failed',
               external_refs_json = ?,
               retry_count = ?,
               last_error = ?,
               recovery_hint = COALESCE(?, recovery_hint),
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          JSON.stringify(mergedStepRefs),
          nextStepRetry,
          safeError.text ?? data.error,
          safeHint.text,
          now,
          String(targetStep.id),
        );

      this.db
        .prepare(
          `UPDATE workflow_pipelines
           SET status = 'failed',
               current_step_key = ?,
               external_refs_json = ?,
               linked_task_keys_json = ?,
               retry_count = ?,
               needs_human_attention = ?,
               recovery_action = ?,
               recovery_hint = COALESCE(?, recovery_hint),
               last_error = ?,
               redaction_reasons_json = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          String(targetStep.step_key),
          JSON.stringify(mergedPipelineRefs),
          JSON.stringify(mergedPipelineRefs.linked_task_keys ?? []),
          nextPipeRetry,
          boolToInt(circuitBroken),
          recoveryAction,
          safeHint.text,
          safeError.text ?? data.error,
          JSON.stringify(mergedReasons),
          now,
          String(pRow.id),
        );

      this.appendEvent(
        String(pRow.id),
        projectId,
        String(targetStep.step_key),
        'step_failed',
        actor,
        {
          error: safeError.text ?? data.error,
          retryable: data.retryable,
          step_retry_count: nextStepRetry,
          step_max_retries: stepMaxRetries,
          pipeline_retry_count: nextPipeRetry,
          pipeline_max_retries: pipeMaxRetries,
          circuit_broken: circuitBroken,
        },
        now,
      );

      if (circuitBroken) {
        this.appendEvent(
          String(pRow.id),
          projectId,
          String(targetStep.step_key),
          'pipeline_circuit_broken',
          actor,
          {
            reason: !data.retryable ? 'non_retryable_failure' : 'max_retries_exceeded',
            retry_count: nextPipeRetry,
            max_retries: pipeMaxRetries,
          },
          now,
        );
      }

      return {
        pipelineRow: this.db
          .prepare('SELECT * FROM workflow_pipelines WHERE id = ?')
          .get(String(pRow.id)) as Row,
        stepRows: this.loadSteps(String(pRow.id)),
      };
    });

    const detail = this.buildDetail(pipelineRow, stepRows, nowMs);
    if (this.webhookDispatcher && webhookEventType) {
      this.webhookDispatcher.dispatchPipelineEvent(
        buildWebhookPayload(webhookEventType, detail.pipeline, {
          role: actor.role,
          name: actor.name,
        }),
      );
    }
    return detail;
  }

  // --- Recover / Retry / Claim Recovery ---

  recoverPipeline(
    idOrKey: string,
    input: unknown,
    actor: AuthActor,
  ): WorkflowPipelineDetailResponse {
    assertRole(
      actor,
      PIPELINE_RECOVER_ROLES,
      'Only admin or orchestrator can recover or retry workflow pipelines',
    );
    const data = parseOrThrow(RecoverWorkflowPipelineSchema, input ?? {});
    assertNoSecrets(data, 'workflow pipeline recovery');

    const now = nowIso();
    const nowMs = Date.parse(now);
    const safeNote = sanitizeOptionalText(data.note, 2000);
    const safeHint =
      data.recovery_hint === undefined
        ? undefined
        : sanitizeOptionalText(data.recovery_hint, 2000);

    const { pipelineRow, stepRows } = withImmediateTransaction(this.db, () => {
      const pRow = this.requirePipelineRow(idOrKey);
      const projectId = String(pRow.project_id);
      assertProjectAccess(actor, projectId);

      const pStatus = String(pRow.status) as WorkflowPipelineStatus;
      if (pStatus === 'completed' || pStatus === 'canceled') {
        throw new HttpError(
          409,
          'PIPELINE_ALREADY_TERMINAL',
          `Workflow pipeline "${String(pRow.pipeline_key)}" is already ${pStatus}`,
        );
      }

      const steps = this.loadSteps(String(pRow.id));
      const evalBefore = evaluatePipelineHealth(pRow, steps, nowMs);

      if (evalBefore.needsHumanAttention && !data.reset_retries) {
        throw new HttpError(
          409,
          'PIPELINE_CIRCUIT_BROKEN',
          `Workflow pipeline "${String(pRow.pipeline_key)}" exceeded retry limit and requires human override (pass reset_retries=true to resume)`,
          {
            retry_count: Number(pRow.retry_count ?? 0),
            max_retries: Number(pRow.max_retries ?? 3),
            target_step_key: evalBefore.targetStepKey,
          },
        );
      }

      const targetKey =
        data.step_key ??
        evalBefore.targetStepKey ??
        (pRow.current_step_key ? String(pRow.current_step_key) : null) ??
        (steps.find((s) => String(s.status) !== 'completed')?.step_key
          ? String(steps.find((s) => String(s.status) !== 'completed')!.step_key)
          : null);
      const targetStep = targetKey
        ? steps.find((s) => String(s.step_key) === targetKey)
        : undefined;
      if (!targetStep) {
        throw new HttpError(
          404,
          'PIPELINE_STEP_NOT_FOUND',
          `Step "${targetKey ?? ''}" not found in pipeline "${String(pRow.pipeline_key)}"`,
        );
      }

      const mergedPipelineRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(pRow.external_refs_json, {}),
        {
          ...(data.external_refs ?? {}),
          ...(data.worker_dispatch_id ? { worker_dispatch_id: data.worker_dispatch_id } : {}),
        },
      );
      const mergedStepRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(targetStep.external_refs_json, {}),
        {
          ...(data.external_refs ?? {}),
          ...(data.worker_dispatch_id ? { worker_dispatch_id: data.worker_dispatch_id } : {}),
        },
      );
      const mergedReasons = mergeRedactionReasons(
        parseJson<string[]>(pRow.redaction_reasons_json, []),
        safeNote.reasons,
        safeHint?.reasons,
      );

      // Increment retry count on stalled-timeout recovery if not resetting; failed already incremented on failStep
      const prevStepStatus = String(targetStep.status) as WorkflowStepStatus;
      const shouldIncrementStallRetry =
        !data.reset_retries &&
        (prevStepStatus === 'stalled' || evalBefore.attentionReason === 'step_heartbeat_timeout');
      const nextStepRetry = data.reset_retries
        ? 0
        : Number(targetStep.retry_count ?? 0) + (shouldIncrementStallRetry ? 1 : 0);
      const nextPipeRetry = data.reset_retries
        ? 0
        : Number(pRow.retry_count ?? 0) + (shouldIncrementStallRetry ? 1 : 0);

      const nextStepStatus: WorkflowStepStatus = data.next_step_status;
      const nextPipelineStatus: WorkflowPipelineStatus =
        nextStepStatus === 'pending' ? 'pending' : nextStepStatus;

      this.db
        .prepare(
          `UPDATE workflow_steps
           SET status = ?,
               external_refs_json = ?,
               heartbeat_at = ?,
               retry_count = ?,
               last_error = NULL,
               recovery_hint = CASE WHEN ? THEN ? ELSE recovery_hint END,
               worker_dispatch_id = COALESCE(?, worker_dispatch_id),
               started_at = CASE WHEN ? IN ('running','waiting_external') THEN COALESCE(started_at, ?) ELSE started_at END,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextStepStatus,
          JSON.stringify(mergedStepRefs),
          now,
          nextStepRetry,
          safeHint !== undefined ? 1 : 0,
          safeHint?.text ?? null,
          data.worker_dispatch_id ?? null,
          nextStepStatus,
          now,
          now,
          String(targetStep.id),
        );

      this.db
        .prepare(
          `UPDATE workflow_pipelines
           SET status = ?,
               current_step_key = ?,
               external_refs_json = ?,
               linked_task_keys_json = ?,
               heartbeat_at = ?,
               retry_count = ?,
               needs_human_attention = 0,
               recovery_action = 'none',
               recovery_hint = CASE WHEN ? THEN ? ELSE recovery_hint END,
               last_error = NULL,
               claimed_by_role = ?,
               claimed_by_name = ?,
               claimed_dispatch_id = COALESCE(?, claimed_dispatch_id),
               redaction_reasons_json = ?,
               started_at = COALESCE(started_at, ?),
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextPipelineStatus,
          String(targetStep.step_key),
          JSON.stringify(mergedPipelineRefs),
          JSON.stringify(mergedPipelineRefs.linked_task_keys ?? []),
          now,
          nextPipeRetry,
          safeHint !== undefined ? 1 : 0,
          safeHint?.text ?? null,
          actor.role,
          actor.name,
          data.worker_dispatch_id ?? null,
          JSON.stringify(mergedReasons),
          now,
          now,
          String(pRow.id),
        );

      this.appendEvent(
        String(pRow.id),
        projectId,
        String(targetStep.step_key),
        'pipeline_recovery_claimed',
        actor,
        {
          previous_status: evalBefore.effectiveStatus,
          previous_attention_reason: evalBefore.attentionReason,
          next_step_status: nextStepStatus,
          reset_retries: data.reset_retries,
          retry_count: nextPipeRetry,
          note: safeNote.text,
          worker_dispatch_id: data.worker_dispatch_id ?? null,
        },
        now,
      );

      return {
        pipelineRow: this.db
          .prepare('SELECT * FROM workflow_pipelines WHERE id = ?')
          .get(String(pRow.id)) as Row,
        stepRows: this.loadSteps(String(pRow.id)),
      };
    });

    const detail = this.buildDetail(pipelineRow, stepRows, nowMs);
    if (this.webhookDispatcher && data.notify_webhook !== false) {
      this.webhookDispatcher.dispatchPipelineEvent(
        buildWebhookPayload('workflow_pipeline.recovery_requested', detail.pipeline, {
          role: actor.role,
          name: actor.name,
        }),
      );
    }
    return detail;
  }

  // --- Cancel Pipeline ---

  cancelPipeline(
    idOrKey: string,
    input: unknown,
    actor: AuthActor,
  ): WorkflowPipelineDetailResponse {
    assertRole(
      actor,
      PIPELINE_CANCEL_ROLES,
      'Only admin or orchestrator can cancel workflow pipelines',
    );
    const data = parseOrThrow(CancelWorkflowPipelineSchema, input ?? {});
    assertNoSecrets(data, 'workflow pipeline cancel');

    const now = nowIso();
    const nowMs = Date.parse(now);
    const safeReason = sanitizeOptionalText(data.reason, 2000);

    const { pipelineRow, stepRows } = withImmediateTransaction(this.db, () => {
      const pRow = this.requirePipelineRow(idOrKey);
      const projectId = String(pRow.project_id);
      assertProjectAccess(actor, projectId);

      const pStatus = String(pRow.status) as WorkflowPipelineStatus;
      if (pStatus === 'completed' || pStatus === 'canceled') {
        throw new HttpError(
          409,
          'PIPELINE_ALREADY_TERMINAL',
          `Workflow pipeline "${String(pRow.pipeline_key)}" is already ${pStatus}`,
        );
      }

      const mergedReasons = mergeRedactionReasons(
        parseJson<string[]>(pRow.redaction_reasons_json, []),
        safeReason.reasons,
      );

      this.db
        .prepare(
          `UPDATE workflow_steps
           SET status = 'canceled', updated_at = ?
           WHERE pipeline_id = ? AND status NOT IN ('completed', 'canceled')`,
        )
        .run(now, String(pRow.id));

      this.db
        .prepare(
          `UPDATE workflow_pipelines
           SET status = 'canceled',
               needs_human_attention = 0,
               recovery_action = 'none',
               canceled_at = ?,
               canceled_reason = ?,
               redaction_reasons_json = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(now, safeReason.text, JSON.stringify(mergedReasons), now, String(pRow.id));

      this.appendEvent(
        String(pRow.id),
        projectId,
        pRow.current_step_key ? String(pRow.current_step_key) : null,
        'pipeline_canceled',
        actor,
        { reason: safeReason.text },
        now,
      );

      return {
        pipelineRow: this.db
          .prepare('SELECT * FROM workflow_pipelines WHERE id = ?')
          .get(String(pRow.id)) as Row,
        stepRows: this.loadSteps(String(pRow.id)),
      };
    });

    return this.buildDetail(pipelineRow, stepRows, nowMs);
  }
}

// =====================================================================
// APM-35: Automatic Test Hub <-> Workflow Pipeline In-Transaction Sync
// Must be invoked inside an active `withImmediateTransaction(db, ...)`
// so Test Run mutations and Workflow Pipeline updates commit atomically.
// =====================================================================

export const TEST_HUB_STANDARD_STEPS = [
  {
    step_key: 'auto_stages',
    title: '自动化测试阶段',
    stage_type: 'test_hub',
  },
  {
    step_key: 'human_signoff',
    title: '人工配合与签收',
    stage_type: 'human_signoff',
  },
  {
    step_key: 'release_summary',
    title: '测试结论与发布汇总',
    stage_type: 'release',
  },
] as const;

export function sanitizeWorkflowIdempotencyKey(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._:/@-]+/g, '-');
  const prefixed = /^[A-Za-z0-9]/.test(cleaned) ? cleaned : `k-${cleaned || 'default'}`;
  return prefixed.slice(0, 160);
}

function extractFirstCommitSha(commits: unknown): string | undefined {
  if (!Array.isArray(commits) || commits.length === 0) return undefined;
  const first = commits[0];
  if (typeof first === 'string' && first.trim().length > 0) {
    return first.trim().slice(0, 120);
  }
  if (first && typeof first === 'object' && 'sha' in first) {
    const sha = String((first as { sha?: unknown }).sha ?? '').trim();
    if (sha.length > 0) return sha.slice(0, 120);
  }
  return undefined;
}

function findPipelineRowInTx(db: Db, idOrKey: string): Row | undefined {
  const trimmed = idOrKey.trim();
  const byKey = db
    .prepare('SELECT * FROM workflow_pipelines WHERE UPPER(pipeline_key) = UPPER(?)')
    .get(trimmed) as Row | undefined;
  if (byKey) return byKey;
  return db.prepare('SELECT * FROM workflow_pipelines WHERE id = ?').get(trimmed) as
    | Row
    | undefined;
}

function loadPipelineStepsInTx(db: Db, pipelineId: string): Row[] {
  return db
    .prepare('SELECT * FROM workflow_steps WHERE pipeline_id = ? ORDER BY step_order ASC')
    .all(pipelineId) as Row[];
}

function appendPipelineEventInTx(
  db: Db,
  pipelineId: string,
  projectId: string,
  stepKey: string | null,
  eventType: string,
  actor: { role: string; name: string },
  payload: Record<string, unknown>,
  createdAt: string,
): void {
  db.prepare(
    `INSERT INTO workflow_pipeline_events
      (pipeline_id, project_id, step_key, event_type, actor_role, actor_name, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    pipelineId,
    projectId,
    stepKey,
    eventType,
    actor.role,
    actor.name,
    JSON.stringify(payload),
    createdAt,
  );
}

function isStandardTestHubSteps(stepRows: Row[]): boolean {
  const keys = new Set(stepRows.map((s) => String(s.step_key)));
  return keys.has('auto_stages') && keys.has('human_signoff') && keys.has('release_summary');
}

function findTestHubAutoStep(stepRows: Row[], currentStepKey: string | null): Row | undefined {
  return (
    stepRows.find((s) => String(s.step_key) === 'auto_stages') ??
    stepRows.find((s) => String(s.stage_type) === 'test_hub' || String(s.step_key) === 'test_hub') ??
    (currentStepKey ? stepRows.find((s) => String(s.step_key) === currentStepKey) : undefined) ??
    stepRows.find((s) => String(s.status) !== 'completed') ??
    stepRows[0]
  );
}

function findTestHubHumanStep(stepRows: Row[]): Row | undefined {
  return (
    stepRows.find((s) => String(s.step_key) === 'human_signoff') ??
    stepRows.find((s) => String(s.stage_type) === 'human_signoff')
  );
}

function findTestHubSummaryStep(stepRows: Row[]): Row | undefined {
  return stepRows.find((s) => String(s.step_key) === 'release_summary');
}

function buildTestRunExternalRefs(params: {
  runId: string;
  testTaskId: string;
  rootRunId: string;
  suiteKey: string;
  round: number;
  rerunMode: string;
  variantKey: string | null;
  scope: string;
  runStatus?: string;
  artifact: {
    version?: string;
    build_number?: string;
    channel?: string;
    commits?: unknown[];
  };
  linkedTaskKeys?: string[];
  extraPatch?: Record<string, string | number | boolean | null>;
}): WorkflowExternalRefs {
  const firstCommit = extractFirstCommitSha(params.artifact.commits);
  const refs: WorkflowExternalRefs = {
    test_run_id: params.runId,
    test_task_id: params.testTaskId,
    ...(params.artifact.version ? { version: params.artifact.version.slice(0, 80) } : {}),
    ...(params.artifact.build_number
      ? { build_number: params.artifact.build_number.slice(0, 120) }
      : {}),
    ...(params.artifact.channel ? { channel: params.artifact.channel.slice(0, 80) } : {}),
    ...(params.variantKey ? { variant_key: params.variantKey.slice(0, 120) } : {}),
    ...(firstCommit ? { commit: firstCommit } : {}),
    ...(params.linkedTaskKeys && params.linkedTaskKeys.length > 0
      ? { linked_task_keys: normalizeTaskKeys(params.linkedTaskKeys).slice(0, 50) }
      : {}),
    extra: {
      suite_key: params.suiteKey,
      scope: params.scope,
      round: params.round,
      root_run_id: params.rootRunId,
      rerun_mode: params.rerunMode,
      ...(params.runStatus ? { test_run_status: params.runStatus } : {}),
      ...(params.extraPatch ?? {}),
    },
  };
  return refs;
}

export interface EnsurePipelineForTestRunParams {
  projectId: string;
  projectKeyPrefix: string;
  runId: string;
  testTaskId: string;
  rootRunId: string;
  suiteKey: string;
  suiteName: string;
  round: number;
  rerunMode: string;
  variantKey: string | null;
  scope: string;
  artifact: {
    version: string;
    build_number?: string;
    channel?: string;
    commits?: unknown[];
  };
  explicitPipelineId?: string | null;
  parentPipelineId?: string | null;
  runIdempotencyKey?: string | null;
  linkedTaskKeys?: string[];
}

export interface EnsurePipelineForTestRunResult {
  pipelineId: string;
  pipelineKey: string;
  created: boolean;
  reused: boolean;
}

/**
 * APM-35 AC-1: Automatically creates (idempotently) or links/upgrades a `WP-*`
 * workflow pipeline whenever `create_test_run` or `rerun_test_run` succeeds.
 * Must be called inside an IMMEDIATE transaction.
 */
export function ensureWorkflowPipelineForTestRunInTx(
  db: Db,
  params: EnsurePipelineForTestRunParams,
  actor: AuthActor,
  now: string,
): EnsurePipelineForTestRunResult {
  const actorInfo = { role: actor.role, name: actor.display_name ?? actor.name };
  const refsPatch = buildTestRunExternalRefs({
    runId: params.runId,
    testTaskId: params.testTaskId,
    rootRunId: params.rootRunId,
    suiteKey: params.suiteKey,
    round: params.round,
    rerunMode: params.rerunMode,
    variantKey: params.variantKey,
    scope: params.scope,
    runStatus: 'queued',
    artifact: params.artifact,
    linkedTaskKeys: params.linkedTaskKeys,
  });

  const attachOrUpgradeExisting = (
    pRow: Row,
    options: { isExplicit: boolean; allowReopenTerminal: boolean },
  ): EnsurePipelineForTestRunResult => {
    const pipelineId = String(pRow.id);
    const pipelineKey = String(pRow.pipeline_key);
    const prevStatus = String(pRow.status) as WorkflowPipelineStatus;
    const isTerminal = prevStatus === 'completed' || prevStatus === 'canceled';

    if (isTerminal && !options.allowReopenTerminal) {
      throw new HttpError(
        409,
        'PIPELINE_ALREADY_TERMINAL',
        `Workflow pipeline "${pipelineKey}" is already ${prevStatus} and cannot be attached to a new test run`,
      );
    }

    const stepRows = loadPipelineStepsInTx(db, pipelineId);
    const standard = isStandardTestHubSteps(stepRows);
    const testStep = findTestHubAutoStep(
      stepRows,
      pRow.current_step_key ? String(pRow.current_step_key) : null,
    );

    const existingPipelineRefs = parseJson<WorkflowExternalRefs>(pRow.external_refs_json, {});
    const existingLinkedKeys = parseJson<string[]>(pRow.linked_task_keys_json, []);
    const mergedPipelineRefs = mergeExternalRefs(
      existingPipelineRefs,
      refsPatch,
      [...existingLinkedKeys, ...(params.linkedTaskKeys ?? [])],
    );
    const mergedLinkedKeys = mergedPipelineRefs.linked_task_keys ?? [];

    let nextPipelineStatus: WorkflowPipelineStatus = prevStatus;
    let nextCurrentStepKey: string | null = pRow.current_step_key
      ? String(pRow.current_step_key)
      : testStep
        ? String(testStep.step_key)
        : null;
    let clearTerminalFields = false;

    if (standard) {
      // Standard 3-step Test Hub pipeline: upgrade/reopen for the new round cleanly
      const autoStep = findTestHubAutoStep(stepRows, null);
      const humanStep = findTestHubHumanStep(stepRows);
      const summaryStep = findTestHubSummaryStep(stepRows);
      if (autoStep) {
        const mergedStepRefs = mergeExternalRefs(
          parseJson<WorkflowExternalRefs>(autoStep.external_refs_json, {}),
          refsPatch,
          mergedLinkedKeys,
        );
        db.prepare(
          `UPDATE workflow_steps
           SET status = 'running',
               external_refs_json = ?,
               heartbeat_at = ?,
               last_error = NULL,
               result_summary = NULL,
               started_at = COALESCE(started_at, ?),
               completed_at = NULL,
               updated_at = ?
           WHERE id = ?`,
        ).run(JSON.stringify(mergedStepRefs), now, now, now, String(autoStep.id));
        nextCurrentStepKey = String(autoStep.step_key);
      }
      for (const downstream of [humanStep, summaryStep]) {
        if (!downstream) continue;
        db.prepare(
          `UPDATE workflow_steps
           SET status = 'pending',
               last_error = NULL,
               result_summary = NULL,
               completed_at = NULL,
               updated_at = ?
           WHERE id = ?`,
        ).run(now, String(downstream.id));
      }
      nextPipelineStatus = 'running';
      clearTerminalFields = true;
    } else if (testStep) {
      // Custom pipeline explicitly attached (e.g. merge -> build -> test_hub -> human_signoff -> release)
      const stepOrder = Number(testStep.step_order);
      const hasIncompleteEarlierStep = stepRows.some(
        (s) => Number(s.step_order) < stepOrder && String(s.status) !== 'completed',
      );
      const mergedStepRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(testStep.external_refs_json, {}),
        refsPatch,
        mergedLinkedKeys,
      );
      if (!hasIncompleteEarlierStep) {
        const curStepStatus = String(testStep.status) as WorkflowStepStatus;
        if (
          curStepStatus === 'pending' ||
          curStepStatus === 'stalled' ||
          curStepStatus === 'failed' ||
          curStepStatus === 'canceled' ||
          (curStepStatus === 'completed' && options.allowReopenTerminal)
        ) {
          db.prepare(
            `UPDATE workflow_steps
             SET status = 'running',
                 external_refs_json = ?,
                 heartbeat_at = ?,
                 last_error = NULL,
                 completed_at = NULL,
                 started_at = COALESCE(started_at, ?),
                 updated_at = ?
             WHERE id = ?`,
          ).run(JSON.stringify(mergedStepRefs), now, now, now, String(testStep.id));
          nextPipelineStatus = 'running';
          nextCurrentStepKey = String(testStep.step_key);
          clearTerminalFields = true;
        } else {
          db.prepare(
            `UPDATE workflow_steps
             SET external_refs_json = ?, heartbeat_at = ?, updated_at = ?
             WHERE id = ?`,
          ).run(JSON.stringify(mergedStepRefs), now, now, String(testStep.id));
        }
      } else {
        // Earlier custom steps are still active/pending: preserve order and only attach refs
        db.prepare(
          `UPDATE workflow_steps
           SET external_refs_json = ?, updated_at = ?
           WHERE id = ?`,
        ).run(JSON.stringify(mergedStepRefs), now, String(testStep.id));
      }
    }

    let nextPipelineName = String(pRow.name);
    if (standard && String(pRow.pipeline_type) === 'test_run') {
      const buildTag = params.artifact.build_number ? ` #${params.artifact.build_number}` : '';
      const variantTag = params.variantKey ? ` [${params.variantKey}]` : '';
      nextPipelineName = `${params.suiteName} ${params.artifact.version}${buildTag}${variantTag} (${params.testTaskId})`.slice(0, 200);
    }

    db.prepare(
      `UPDATE workflow_pipelines
       SET name = ?,
           status = ?,
           current_step_key = ?,
           external_refs_json = ?,
           linked_task_keys_json = ?,
           heartbeat_at = ?,
           needs_human_attention = CASE WHEN ? THEN 0 ELSE needs_human_attention END,
           recovery_action = CASE WHEN ? THEN 'none' ELSE recovery_action END,
           last_error = CASE WHEN ? THEN NULL ELSE last_error END,
           completed_at = CASE WHEN ? THEN NULL ELSE completed_at END,
           canceled_at = CASE WHEN ? THEN NULL ELSE canceled_at END,
           canceled_reason = CASE WHEN ? THEN NULL ELSE canceled_reason END,
           started_at = COALESCE(started_at, ?),
           updated_at = ?
       WHERE id = ?`,
    ).run(
      nextPipelineName,
      nextPipelineStatus,
      nextCurrentStepKey,
      JSON.stringify(mergedPipelineRefs),
      JSON.stringify(mergedLinkedKeys),
      now,
      clearTerminalFields ? 1 : 0,
      clearTerminalFields ? 1 : 0,
      clearTerminalFields ? 1 : 0,
      clearTerminalFields ? 1 : 0,
      clearTerminalFields ? 1 : 0,
      clearTerminalFields ? 1 : 0,
      now,
      now,
      pipelineId,
    );

    appendPipelineEventInTx(
      db,
      pipelineId,
      params.projectId,
      nextCurrentStepKey,
      params.round > 1 || params.parentPipelineId ? 'test_run_rerun_linked' : 'test_run_linked',
      actorInfo,
      {
        test_run_id: params.runId,
        test_task_id: params.testTaskId,
        suite_key: params.suiteKey,
        round: params.round,
        rerun_mode: params.rerunMode,
        variant_key: params.variantKey,
        build_number: params.artifact.build_number ?? null,
        version: params.artifact.version,
        previous_pipeline_status: prevStatus,
        explicit: options.isExplicit,
      },
      now,
    );

    return { pipelineId, pipelineKey, created: false, reused: true };
  };

  // 1. Explicit pipeline_id passed by caller
  if (params.explicitPipelineId) {
    const explicitRow = findPipelineRowInTx(db, params.explicitPipelineId);
    if (!explicitRow) {
      throw new HttpError(
        404,
        'PIPELINE_NOT_FOUND',
        `Workflow pipeline "${params.explicitPipelineId}" not found`,
      );
    }
    const targetProjectId = String(explicitRow.project_id);
    assertProjectAccess(actor, targetProjectId);
    if (targetProjectId !== params.projectId) {
      throw new HttpError(
        400,
        'PIPELINE_PROJECT_MISMATCH',
        `Workflow pipeline "${String(explicitRow.pipeline_key)}" belongs to project "${targetProjectId}", not "${params.projectId}"`,
      );
    }
    const isSameAsParent =
      Boolean(params.parentPipelineId) && String(explicitRow.id) === params.parentPipelineId;
    return attachOrUpgradeExisting(explicitRow, {
      isExplicit: true,
      allowReopenTerminal: isSameAsParent || params.round > 1,
    });
  }

  // 2. Reuse existing pipeline from parent_run or same lineage root_run_id
  if (params.parentPipelineId) {
    const parentPipe = findPipelineRowInTx(db, params.parentPipelineId);
    if (parentPipe && String(parentPipe.project_id) === params.projectId) {
      return attachOrUpgradeExisting(parentPipe, {
        isExplicit: false,
        allowReopenTerminal: true,
      });
    }
  }

  const lineageSiblingWithPipe = db
    .prepare(
      `SELECT pipeline_id FROM test_runs
       WHERE project_id = ?
         AND (root_run_id = ? OR id = ?)
         AND pipeline_id IS NOT NULL
       ORDER BY seq DESC
       LIMIT 1`,
    )
    .get(params.projectId, params.rootRunId, params.rootRunId) as
    | { pipeline_id: string }
    | undefined;
  if (lineageSiblingWithPipe?.pipeline_id) {
    const lineagePipe = findPipelineRowInTx(db, String(lineageSiblingWithPipe.pipeline_id));
    if (lineagePipe && String(lineagePipe.project_id) === params.projectId) {
      return attachOrUpgradeExisting(lineagePipe, {
        isExplicit: false,
        allowReopenTerminal: true,
      });
    }
  }

  // 3. Idempotent lookup by derived workflow idempotency_key
  const idempotencyKey = params.runIdempotencyKey
    ? sanitizeWorkflowIdempotencyKey(`testhub:idem:${params.runIdempotencyKey}`)
    : sanitizeWorkflowIdempotencyKey(`testhub:root:${params.rootRunId}`);

  const existingByIdem = db
    .prepare('SELECT * FROM workflow_pipelines WHERE project_id = ? AND idempotency_key = ?')
    .get(params.projectId, idempotencyKey) as Row | undefined;
  if (existingByIdem) {
    return attachOrUpgradeExisting(existingByIdem, {
      isExplicit: false,
      allowReopenTerminal: true,
    });
  }

  // 4. Create new standard 3-step Test Hub pipeline atomically
  const projectRow = db
    .prepare('SELECT next_pipeline_seq, key_prefix FROM projects WHERE id = ?')
    .get(params.projectId) as { next_pipeline_seq?: number; key_prefix: string };
  const seq = Math.max(1, Number(projectRow?.next_pipeline_seq ?? 1));
  const keyPrefix = String(projectRow?.key_prefix ?? params.projectKeyPrefix);
  const pipelineKey = `WP-${keyPrefix}-${seq}`;
  const pipelineId = crypto.randomUUID();

  db.prepare('UPDATE projects SET next_pipeline_seq = ?, updated_at = ? WHERE id = ?').run(
    seq + 1,
    now,
    params.projectId,
  );

  const buildTag = params.artifact.build_number ? ` #${params.artifact.build_number}` : '';
  const variantTag = params.variantKey ? ` [${params.variantKey}]` : '';
  const rawName = `${params.suiteName} ${params.artifact.version}${buildTag}${variantTag} (${params.testTaskId})`;
  const safeName = rawName.slice(0, 200);
  const linkedTaskKeys = normalizeTaskKeys(params.linkedTaskKeys);
  const initialRefs = mergeExternalRefs({}, refsPatch, linkedTaskKeys);

  db.prepare(
    `INSERT INTO workflow_pipelines
      (id, pipeline_key, project_id, idempotency_key, name, pipeline_type, status,
       current_step_key, external_refs_json, linked_task_keys_json, heartbeat_at,
       stall_timeout_seconds, retry_count, max_retries, needs_human_attention,
       recovery_hint, recovery_action, last_error, claimed_by_role, claimed_by_name,
       claimed_dispatch_id, created_by_role, created_by_name, redaction_reasons_json,
       started_at, completed_at, canceled_at, canceled_reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'test_run', 'running', 'auto_stages', ?, ?, ?, 1800, 0, 3, 0, NULL, 'none', NULL, ?, ?, NULL, ?, ?, '[]', ?, NULL, NULL, NULL, ?, ?)`,
  ).run(
    pipelineId,
    pipelineKey,
    params.projectId,
    idempotencyKey,
    safeName,
    JSON.stringify(initialRefs),
    JSON.stringify(initialRefs.linked_task_keys ?? []),
    now,
    actorInfo.role,
    actorInfo.name,
    actorInfo.role,
    actorInfo.name,
    now,
    now,
    now,
  );

  const stepStmt = db.prepare(
    `INSERT INTO workflow_steps
      (id, pipeline_id, project_id, step_order, step_key, title, stage_type, status,
       external_refs_json, heartbeat_at, stall_timeout_seconds, retry_count, max_retries,
       recovery_hint, last_error, result_summary, worker_dispatch_id, started_at, completed_at,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1800, 0, 3, NULL, NULL, NULL, NULL, ?, NULL, ?, ?)`,
  );

  TEST_HUB_STANDARD_STEPS.forEach((step, idx) => {
    const isFirst = idx === 0;
    stepStmt.run(
      crypto.randomUUID(),
      pipelineId,
      params.projectId,
      idx + 1,
      step.step_key,
      step.title,
      step.stage_type,
      isFirst ? 'running' : 'pending',
      JSON.stringify(isFirst ? initialRefs : {}),
      isFirst ? now : null,
      isFirst ? now : null,
      now,
      now,
    );
  });

  appendPipelineEventInTx(
    db,
    pipelineId,
    params.projectId,
    'auto_stages',
    'pipeline_created',
    actorInfo,
    {
      pipeline_key: pipelineKey,
      name: safeName,
      pipeline_type: 'test_run',
      source: 'test_hub_auto',
      steps_count: TEST_HUB_STANDARD_STEPS.length,
      idempotency_key: idempotencyKey,
      test_run_id: params.runId,
      test_task_id: params.testTaskId,
      suite_key: params.suiteKey,
      round: params.round,
      variant_key: params.variantKey,
      build_number: params.artifact.build_number ?? null,
    },
    now,
  );

  return { pipelineId, pipelineKey, created: true, reused: false };
}

export interface SyncPipelineWithTestRunParams {
  pipelineId: string;
  runRow: Row;
  trigger:
    | 'created'
    | 'claimed'
    | 'heartbeat'
    | 'human_paused'
    | 'human_updated'
    | 'human_resumed'
    | 'human_cleaned'
    | 'result_reported'
    | 'blocked'
    | 'completed'
    | 'canceled';
  linkedTaskKeys?: string[];
  waitingForHumanReady?: boolean;
  waitingHumanExecs?: Array<{
    case_key: string;
    title: string;
    human_stage: string | null;
    instruction_for_human: string | null;
  }>;
  executionSummary?: {
    total: number;
    pending: number;
    running: number;
    waiting_for_human: number;
    passed: number;
    warning: number;
    failed: number;
    skipped: number;
  };
  cancelReason?: string;
}

/**
 * APM-35 AC-2: Atomically synchronizes an associated `WP-*` workflow pipeline
 * inside the same IMMEDIATE transaction as Test Run state transitions.
 * Returns an optional webhook payload to dispatch AFTER commit.
 */
export function syncWorkflowPipelineWithTestRunInTx(
  db: Db,
  params: SyncPipelineWithTestRunParams,
  actor: AuthActor | null,
  now: string,
): WorkflowPipelineWebhookPayload | null {
  const pRow = findPipelineRowInTx(db, params.pipelineId);
  if (!pRow) return null;

  const pipelineId = String(pRow.id);
  const projectId = String(pRow.project_id);
  const runId = String(params.runRow.id);
  const testTaskId = String(params.runRow.test_task_id);
  const rootRunId = params.runRow.root_run_id ? String(params.runRow.root_run_id) : runId;
  const runStatus = String(params.runRow.status);
  const actorInfo = actor
    ? { role: actor.role, name: actor.display_name ?? actor.name }
    : { role: 'orchestrator', name: 'test-hub-auto-sync' };

  const existingPipelineRefs = parseJson<WorkflowExternalRefs>(pRow.external_refs_json, {});
  const existingLinkedKeys = parseJson<string[]>(pRow.linked_task_keys_json, []);

  // Guard against out-of-order late updates from an older round overwriting a newer rerun on the same WP-*
  if (
    existingPipelineRefs.test_run_id &&
    existingPipelineRefs.test_run_id !== runId
  ) {
    if (params.linkedTaskKeys && params.linkedTaskKeys.length > 0) {
      syncWorkflowPipelineLinkedTasksInTx(db, pipelineId, params.linkedTaskKeys, actor, now);
    }
    return null;
  }

  const artifact = parseJson<{
    version?: string;
    build_number?: string;
    channel?: string;
    commits?: unknown[];
  }>(params.runRow.artifact_json, {});
  const variantKey =
    params.runRow.variant_key === null || params.runRow.variant_key === undefined
      ? null
      : String(params.runRow.variant_key);
  const scope =
    params.runRow.scope === 'delta_plus_smoke' ? 'delta_plus_smoke' : 'full';
  const summaryCounts = params.executionSummary;

  const refsPatch = buildTestRunExternalRefs({
    runId,
    testTaskId,
    rootRunId,
    suiteKey: String(params.runRow.suite_key ?? ''),
    round: Number(params.runRow.round ?? 1),
    rerunMode: String(params.runRow.rerun_mode ?? 'full'),
    variantKey,
    scope,
    runStatus,
    artifact,
    linkedTaskKeys: params.linkedTaskKeys,
    extraPatch: summaryCounts
      ? {
          exec_total: summaryCounts.total,
          exec_passed: summaryCounts.passed,
          exec_warning: summaryCounts.warning,
          exec_failed: summaryCounts.failed,
          exec_waiting_human: summaryCounts.waiting_for_human,
        }
      : undefined,
  });

  const mergedPipelineRefs = mergeExternalRefs(
    existingPipelineRefs,
    refsPatch,
    [...existingLinkedKeys, ...(params.linkedTaskKeys ?? [])],
  );
  const mergedLinkedKeys = mergedPipelineRefs.linked_task_keys ?? [];

  const pStatus = String(pRow.status) as WorkflowPipelineStatus;
  if (pStatus === 'completed' || pStatus === 'canceled') {
    // Pipeline is already terminal; only keep linked_task_keys/refs fresh if needed
    db.prepare(
      `UPDATE workflow_pipelines
       SET external_refs_json = ?, linked_task_keys_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      JSON.stringify(mergedPipelineRefs),
      JSON.stringify(mergedLinkedKeys),
      now,
      pipelineId,
    );
    return null;
  }

  const stepRows = loadPipelineStepsInTx(db, pipelineId);
  if (stepRows.length === 0) return null;

  const standard = isStandardTestHubSteps(stepRows);
  const currentStepKey = pRow.current_step_key ? String(pRow.current_step_key) : null;
  const autoStep = findTestHubAutoStep(stepRows, currentStepKey);
  const humanStep = findTestHubHumanStep(stepRows);
  const summaryStep = findTestHubSummaryStep(stepRows);
  const nowMs = Date.parse(now);

  // --- Branch A: Test Run canceled -> cancel_workflow_pipeline atomically ---
  if (runStatus === 'canceled') {
    const rawReason =
      params.cancelReason ??
      (params.runRow.blocked_reason ? String(params.runRow.blocked_reason) : null) ??
      `Test run ${testTaskId} canceled`;
    const safeReason = sanitizeOptionalText(rawReason, 2000);
    const mergedReasons = mergeRedactionReasons(
      parseJson<string[]>(pRow.redaction_reasons_json, []),
      safeReason.reasons,
    );

    db.prepare(
      `UPDATE workflow_steps
       SET status = 'canceled', recovery_hint = NULL, updated_at = ?
       WHERE pipeline_id = ? AND status NOT IN ('completed', 'canceled')`,
    ).run(now, pipelineId);

    db.prepare(
      `UPDATE workflow_pipelines
       SET status = 'canceled',
           external_refs_json = ?,
           linked_task_keys_json = ?,
           needs_human_attention = 0,
           recovery_action = 'none',
           recovery_hint = NULL,
           canceled_at = ?,
           canceled_reason = ?,
           redaction_reasons_json = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      JSON.stringify(mergedPipelineRefs),
      JSON.stringify(mergedLinkedKeys),
      now,
      safeReason.text,
      JSON.stringify(mergedReasons),
      now,
      pipelineId,
    );

    appendPipelineEventInTx(
      db,
      pipelineId,
      projectId,
      currentStepKey,
      'pipeline_canceled',
      actorInfo,
      {
        source: 'test_hub_auto_sync',
        test_task_id: testTaskId,
        reason: safeReason.text,
      },
      now,
    );
    return null;
  }

  // --- Branch B: Test Run blocked -> fail_workflow_step atomically ---
  if (runStatus === 'blocked') {
    const humanActive =
      humanStep &&
      (String(humanStep.status) === 'running' ||
        String(humanStep.status) === 'waiting_external' ||
        String(humanStep.status) === 'stalled');
    const targetStep =
      (humanActive ? humanStep : autoStep) ??
      stepRows.find((s) => String(s.status) !== 'completed') ??
      stepRows[0];

    const rawError = params.runRow.blocked_reason
      ? String(params.runRow.blocked_reason)
      : `Test run ${testTaskId} blocked`;
    const safeError = sanitizeOptionalText(rawError, 4000);
    const errorText = safeError.text ?? rawError;
    const hintText = `修复 ${testTaskId} 失败测试项后发起 rerun_test_run，系统将自动复用并恢复当前流程。`;

    // Idempotency guard: if already failed with the same error on this step, only refresh external_refs
    if (
      pStatus === 'failed' &&
      String(targetStep.status) === 'failed' &&
      String(pRow.last_error ?? '') === errorText
    ) {
      db.prepare(
        `UPDATE workflow_pipelines
         SET external_refs_json = ?, linked_task_keys_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        JSON.stringify(mergedPipelineRefs),
        JSON.stringify(mergedLinkedKeys),
        now,
        pipelineId,
      );
      return null;
    }

    const nextStepRetry = Number(targetStep.retry_count ?? 0) + 1;
    const stepMaxRetries = Number(targetStep.max_retries ?? pRow.max_retries ?? 3);
    const nextPipeRetry = Number(pRow.retry_count ?? 0) + 1;
    const pipeMaxRetries = Number(pRow.max_retries ?? 3);

    const circuitBroken = nextStepRetry >= stepMaxRetries || nextPipeRetry >= pipeMaxRetries;
    const recoveryAction: WorkflowRecoveryAction = circuitBroken
      ? 'escalate_human'
      : 'retry_failed_step';

    const mergedStepRefs = mergeExternalRefs(
      parseJson<WorkflowExternalRefs>(targetStep.external_refs_json, {}),
      refsPatch,
      mergedLinkedKeys,
    );
    const mergedReasons = mergeRedactionReasons(
      parseJson<string[]>(pRow.redaction_reasons_json, []),
      safeError.reasons,
    );

    db.prepare(
      `UPDATE workflow_steps
       SET status = 'failed',
           external_refs_json = ?,
           retry_count = ?,
           last_error = ?,
           recovery_hint = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      JSON.stringify(mergedStepRefs),
      nextStepRetry,
      errorText,
      hintText,
      now,
      String(targetStep.id),
    );

    db.prepare(
      `UPDATE workflow_pipelines
       SET status = 'failed',
           current_step_key = ?,
           external_refs_json = ?,
           linked_task_keys_json = ?,
           retry_count = ?,
           needs_human_attention = ?,
           recovery_action = ?,
           recovery_hint = ?,
           last_error = ?,
           redaction_reasons_json = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      String(targetStep.step_key),
      JSON.stringify(mergedPipelineRefs),
      JSON.stringify(mergedLinkedKeys),
      nextPipeRetry,
      boolToInt(circuitBroken),
      recoveryAction,
      hintText,
      errorText,
      JSON.stringify(mergedReasons),
      now,
      pipelineId,
    );

    appendPipelineEventInTx(
      db,
      pipelineId,
      projectId,
      String(targetStep.step_key),
      'step_failed',
      actorInfo,
      {
        source: 'test_hub_auto_sync',
        test_task_id: testTaskId,
        error: errorText,
        retryable: true,
        step_retry_count: nextStepRetry,
        step_max_retries: stepMaxRetries,
        pipeline_retry_count: nextPipeRetry,
        pipeline_max_retries: pipeMaxRetries,
        circuit_broken: circuitBroken,
      },
      now,
    );

    if (circuitBroken) {
      appendPipelineEventInTx(
        db,
        pipelineId,
        projectId,
        String(targetStep.step_key),
        'pipeline_circuit_broken',
        actorInfo,
        {
          source: 'test_hub_auto_sync',
          test_task_id: testTaskId,
          reason: 'max_retries_exceeded',
          retry_count: nextPipeRetry,
          max_retries: pipeMaxRetries,
        },
        now,
      );
    }

    const updatedPipeRow = db
      .prepare('SELECT * FROM workflow_pipelines WHERE id = ?')
      .get(pipelineId) as Row;
    const updatedStepRows = loadPipelineStepsInTx(db, pipelineId);
    const evalInfo = evaluatePipelineHealth(updatedPipeRow, updatedStepRows, nowMs);
    const dto = toPipelineDTO(updatedPipeRow, evalInfo);
    const eventType: WorkflowPipelineWebhookEventType = circuitBroken
      ? 'workflow_pipeline.circuit_broken'
      : 'workflow_pipeline.failed_retryable';
    return buildWebhookPayload(eventType, dto, actorInfo);
  }

  // --- Branch C: Test Run passed / passed_with_warnings -> advance_workflow_step to completed ---
  if (runStatus === 'passed' || runStatus === 'passed_with_warnings') {
    const storedWarnings = parseJson<unknown[]>(params.runRow.warnings_summary_json, []);
    const warningCount = storedWarnings.length;
    const summaryText =
      runStatus === 'passed_with_warnings'
        ? `Test Run ${testTaskId} 通过（含 ${warningCount} 项警告，release_qualified=true）`
        : `Test Run ${testTaskId} 全部通过（release_qualified=true）`;

    if (standard && autoStep && humanStep && summaryStep) {
      if (String(autoStep.status) !== 'completed') {
        const autoRefs = mergeExternalRefs(
          parseJson<WorkflowExternalRefs>(autoStep.external_refs_json, {}),
          refsPatch,
          mergedLinkedKeys,
        );
        db.prepare(
          `UPDATE workflow_steps
           SET status = 'completed',
               external_refs_json = ?,
               heartbeat_at = ?,
               result_summary = COALESCE(result_summary, '自动化测试阶段全部通过'),
               last_error = NULL,
               started_at = COALESCE(started_at, ?),
               completed_at = ?,
               updated_at = ?
           WHERE id = ?`,
        ).run(JSON.stringify(autoRefs), now, now, now, now, String(autoStep.id));
      }

      if (String(humanStep.status) !== 'completed') {
        const humanSummary = humanStep.started_at
          ? '人工配合与签收已通过'
          : '无人工阻塞项，自动通过';
        const humanRefs = mergeExternalRefs(
          parseJson<WorkflowExternalRefs>(humanStep.external_refs_json, {}),
          refsPatch,
          mergedLinkedKeys,
        );
        db.prepare(
          `UPDATE workflow_steps
           SET status = 'completed',
               external_refs_json = ?,
               heartbeat_at = ?,
               result_summary = COALESCE(result_summary, ?),
               recovery_hint = NULL,
               last_error = NULL,
               started_at = COALESCE(started_at, ?),
               completed_at = ?,
               updated_at = ?
           WHERE id = ?`,
        ).run(JSON.stringify(humanRefs), now, humanSummary, now, now, now, String(humanStep.id));
      }

      const summaryRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(summaryStep.external_refs_json, {}),
        refsPatch,
        mergedLinkedKeys,
      );
      db.prepare(
        `UPDATE workflow_steps
         SET status = 'completed',
             external_refs_json = ?,
             heartbeat_at = ?,
             result_summary = ?,
             recovery_hint = NULL,
             last_error = NULL,
             started_at = COALESCE(started_at, ?),
             completed_at = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(JSON.stringify(summaryRefs), now, summaryText, now, now, now, String(summaryStep.id));

      db.prepare(
        `UPDATE workflow_pipelines
         SET status = 'completed',
             current_step_key = 'release_summary',
             external_refs_json = ?,
             linked_task_keys_json = ?,
             heartbeat_at = ?,
             needs_human_attention = 0,
             recovery_action = 'none',
             recovery_hint = NULL,
             last_error = NULL,
             started_at = COALESCE(started_at, ?),
             completed_at = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(
        JSON.stringify(mergedPipelineRefs),
        JSON.stringify(mergedLinkedKeys),
        now,
        now,
        now,
        now,
        pipelineId,
      );

      appendPipelineEventInTx(
        db,
        pipelineId,
        projectId,
        'release_summary',
        'step_completed',
        actorInfo,
        {
          source: 'test_hub_auto_sync',
          test_task_id: testTaskId,
          test_run_status: runStatus,
          result_summary: summaryText,
        },
        now,
      );
      appendPipelineEventInTx(
        db,
        pipelineId,
        projectId,
        'release_summary',
        'pipeline_completed',
        actorInfo,
        {
          source: 'test_hub_auto_sync',
          test_task_id: testTaskId,
          test_run_status: runStatus,
          completed_at: now,
        },
        now,
      );
      return null;
    }

    // Custom pipeline: complete autoStep (and humanStep if active/waiting), preserving downstream custom steps
    const completedStepKeys: string[] = [];
    if (autoStep && String(autoStep.status) !== 'completed') {
      const autoRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(autoStep.external_refs_json, {}),
        refsPatch,
        mergedLinkedKeys,
      );
      db.prepare(
        `UPDATE workflow_steps
         SET status = 'completed',
             external_refs_json = ?,
             heartbeat_at = ?,
             result_summary = ?,
             last_error = NULL,
             started_at = COALESCE(started_at, ?),
             completed_at = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(JSON.stringify(autoRefs), now, summaryText, now, now, now, String(autoStep.id));
      completedStepKeys.push(String(autoStep.step_key));
    }
    if (
      humanStep &&
      humanStep.id !== autoStep?.id &&
      (String(humanStep.status) === 'running' ||
        String(humanStep.status) === 'waiting_external' ||
        String(humanStep.status) === 'stalled')
    ) {
      const humanRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(humanStep.external_refs_json, {}),
        refsPatch,
        mergedLinkedKeys,
      );
      db.prepare(
        `UPDATE workflow_steps
         SET status = 'completed',
             external_refs_json = ?,
             heartbeat_at = ?,
             result_summary = ?,
             recovery_hint = NULL,
             last_error = NULL,
             started_at = COALESCE(started_at, ?),
             completed_at = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(JSON.stringify(humanRefs), now, summaryText, now, now, now, String(humanStep.id));
      completedStepKeys.push(String(humanStep.step_key));
    }

    const refreshedSteps = loadPipelineStepsInTx(db, pipelineId);
    const nextPending = refreshedSteps.find((s) => String(s.status) === 'pending');
    const allCompleted = refreshedSteps.every((s) => String(s.status) === 'completed');

    let nextPipelineStatus: WorkflowPipelineStatus;
    let nextStepKey: string | null;
    let nextRecoveryAction: WorkflowRecoveryAction = 'none';
    let nextCompletedAt: string | null = null;

    if (allCompleted) {
      nextPipelineStatus = 'completed';
      nextStepKey = completedStepKeys[completedStepKeys.length - 1] ?? currentStepKey;
      nextCompletedAt = now;
    } else if (nextPending) {
      nextPipelineStatus = 'stalled';
      nextStepKey = String(nextPending.step_key);
      nextRecoveryAction = 'trigger_next_step';
    } else {
      const activeOther = refreshedSteps.find((s) => {
        const st = String(s.status);
        return st === 'running' || st === 'waiting_external';
      });
      nextStepKey = activeOther ? String(activeOther.step_key) : currentStepKey;
      nextPipelineStatus = activeOther
        ? (String(activeOther.status) as WorkflowPipelineStatus)
        : 'running';
    }

    db.prepare(
      `UPDATE workflow_pipelines
       SET status = ?,
           current_step_key = ?,
           external_refs_json = ?,
           linked_task_keys_json = ?,
           heartbeat_at = ?,
           recovery_action = ?,
           needs_human_attention = CASE WHEN ? = 'completed' THEN 0 ELSE needs_human_attention END,
           last_error = NULL,
           completed_at = COALESCE(?, completed_at),
           updated_at = ?
       WHERE id = ?`,
    ).run(
      nextPipelineStatus,
      nextStepKey,
      JSON.stringify(mergedPipelineRefs),
      JSON.stringify(mergedLinkedKeys),
      now,
      nextRecoveryAction,
      nextPipelineStatus,
      nextCompletedAt,
      now,
      pipelineId,
    );

    if (completedStepKeys.length > 0) {
      appendPipelineEventInTx(
        db,
        pipelineId,
        projectId,
        completedStepKeys[completedStepKeys.length - 1] ?? null,
        'step_completed',
        actorInfo,
        {
          source: 'test_hub_auto_sync',
          test_task_id: testTaskId,
          completed_steps: completedStepKeys,
          next_step_key: nextStepKey,
          pipeline_status: nextPipelineStatus,
          result_summary: summaryText,
        },
        now,
      );
    }
    if (nextPipelineStatus === 'completed') {
      appendPipelineEventInTx(
        db,
        pipelineId,
        projectId,
        nextStepKey,
        'pipeline_completed',
        actorInfo,
        { source: 'test_hub_auto_sync', test_task_id: testTaskId, completed_at: now },
        now,
      );
    }
    return null;
  }

  // --- Branch D: Active run (queued / running) ---
  const waitingList = params.waitingHumanExecs ?? [];
  if (params.waitingForHumanReady && waitingList.length > 0) {
    const waitingDesc = waitingList
      .slice(0, 3)
      .map((w) => `${w.case_key}(${w.human_stage ?? 'awaiting_action'})`)
      .join(', ');
    const safeHint = sanitizeOptionalText(
      `等待人工配合操作：${waitingDesc}${waitingList.length > 3 ? ` 等 ${waitingList.length} 项` : ''}`,
      2000,
    );
    const mergedReasons = mergeRedactionReasons(
      parseJson<string[]>(pRow.redaction_reasons_json, []),
      safeHint.reasons,
    );

    if (humanStep) {
      const autoWasIncomplete =
        autoStep &&
        autoStep.id !== humanStep.id &&
        String(autoStep.status) !== 'completed';
      if (autoWasIncomplete && autoStep) {
        const autoRefs = mergeExternalRefs(
          parseJson<WorkflowExternalRefs>(autoStep.external_refs_json, {}),
          refsPatch,
          mergedLinkedKeys,
        );
        db.prepare(
          `UPDATE workflow_steps
           SET status = 'completed',
               external_refs_json = ?,
               heartbeat_at = ?,
               result_summary = COALESCE(result_summary, '自动化阶段已完成，进入人工配合与签收'),
               last_error = NULL,
               started_at = COALESCE(started_at, ?),
               completed_at = ?,
               updated_at = ?
           WHERE id = ?`,
        ).run(JSON.stringify(autoRefs), now, now, now, now, String(autoStep.id));

        appendPipelineEventInTx(
          db,
          pipelineId,
          projectId,
          String(autoStep.step_key),
          'step_completed',
          actorInfo,
          {
            source: 'test_hub_auto_sync',
            test_task_id: testTaskId,
            next_step_key: String(humanStep.step_key),
            result_summary: '自动化阶段已完成，进入人工配合与签收',
          },
          now,
        );
      }

      const prevHumanStatus = String(humanStep.status) as WorkflowStepStatus;
      const humanRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(humanStep.external_refs_json, {}),
        refsPatch,
        mergedLinkedKeys,
      );
      db.prepare(
        `UPDATE workflow_steps
         SET status = 'waiting_external',
             external_refs_json = ?,
             heartbeat_at = ?,
             recovery_hint = ?,
             last_error = NULL,
             started_at = COALESCE(started_at, ?),
             updated_at = ?
         WHERE id = ?`,
      ).run(JSON.stringify(humanRefs), now, safeHint.text, now, now, String(humanStep.id));

      db.prepare(
        `UPDATE workflow_pipelines
         SET status = 'waiting_external',
             current_step_key = ?,
             external_refs_json = ?,
             linked_task_keys_json = ?,
             heartbeat_at = ?,
             recovery_action = 'none',
             recovery_hint = ?,
             redaction_reasons_json = ?,
             started_at = COALESCE(started_at, ?),
             updated_at = ?
         WHERE id = ?`,
      ).run(
        String(humanStep.step_key),
        JSON.stringify(mergedPipelineRefs),
        JSON.stringify(mergedLinkedKeys),
        now,
        safeHint.text,
        JSON.stringify(mergedReasons),
        now,
        now,
        pipelineId,
      );

      if (
        prevHumanStatus !== 'waiting_external' ||
        params.trigger === 'human_paused' ||
        params.trigger === 'human_updated'
      ) {
        appendPipelineEventInTx(
          db,
          pipelineId,
          projectId,
          String(humanStep.step_key),
          'step_waiting_external',
          actorInfo,
          {
            source: 'test_hub_auto_sync',
            test_task_id: testTaskId,
            waiting_cases: waitingList.map((w) => ({
              case_key: w.case_key,
              human_stage: w.human_stage,
            })),
          },
          now,
        );
      }
      return null;
    }

    // Custom pipeline without dedicated human_signoff step: mark autoStep waiting_external
    if (autoStep) {
      const autoRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(autoStep.external_refs_json, {}),
        refsPatch,
        mergedLinkedKeys,
      );
      db.prepare(
        `UPDATE workflow_steps
         SET status = 'waiting_external',
             external_refs_json = ?,
             heartbeat_at = ?,
             recovery_hint = ?,
             started_at = COALESCE(started_at, ?),
             updated_at = ?
         WHERE id = ?`,
      ).run(JSON.stringify(autoRefs), now, safeHint.text, now, now, String(autoStep.id));

      db.prepare(
        `UPDATE workflow_pipelines
         SET status = 'waiting_external',
             current_step_key = ?,
             external_refs_json = ?,
             linked_task_keys_json = ?,
             heartbeat_at = ?,
             recovery_action = 'none',
             recovery_hint = ?,
             redaction_reasons_json = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(
        String(autoStep.step_key),
        JSON.stringify(mergedPipelineRefs),
        JSON.stringify(mergedLinkedKeys),
        now,
        safeHint.text,
        JSON.stringify(mergedReasons),
        now,
        pipelineId,
      );

      appendPipelineEventInTx(
        db,
        pipelineId,
        projectId,
        String(autoStep.step_key),
        'step_waiting_external',
        actorInfo,
        {
          source: 'test_hub_auto_sync',
          test_task_id: testTaskId,
          waiting_cases: waitingList.map((w) => ({
            case_key: w.case_key,
            human_stage: w.human_stage,
          })),
        },
        now,
      );
    }
    return null;
  }

  // Human resumed or cleaned and no longer waiting on human -> move waiting_external step back to running
  const waitingExternalStep =
    (humanStep && String(humanStep.status) === 'waiting_external' ? humanStep : null) ??
    (autoStep && String(autoStep.status) === 'waiting_external' ? autoStep : null);
  if (
    (params.trigger === 'human_resumed' || params.trigger === 'human_cleaned') &&
    waitingExternalStep
  ) {
    const stepRefs = mergeExternalRefs(
      parseJson<WorkflowExternalRefs>(waitingExternalStep.external_refs_json, {}),
      refsPatch,
      mergedLinkedKeys,
    );
    db.prepare(
      `UPDATE workflow_steps
       SET status = 'running',
           external_refs_json = ?,
           heartbeat_at = ?,
           recovery_hint = NULL,
           updated_at = ?
       WHERE id = ?`,
    ).run(JSON.stringify(stepRefs), now, now, String(waitingExternalStep.id));

    db.prepare(
      `UPDATE workflow_pipelines
       SET status = 'running',
           current_step_key = ?,
           external_refs_json = ?,
           linked_task_keys_json = ?,
           heartbeat_at = ?,
           recovery_action = 'none',
           recovery_hint = NULL,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      String(waitingExternalStep.step_key),
      JSON.stringify(mergedPipelineRefs),
      JSON.stringify(mergedLinkedKeys),
      now,
      now,
      pipelineId,
    );

    appendPipelineEventInTx(
      db,
      pipelineId,
      projectId,
      String(waitingExternalStep.step_key),
      'step_started',
      actorInfo,
      {
        source: 'test_hub_auto_sync',
        reason: params.trigger,
        test_task_id: testTaskId,
      },
      now,
    );
    return null;
  }

  // Regular active heartbeat / progress sync on current active step
  const activeStep =
    stepRows.find((s) => {
      const st = String(s.status);
      return st === 'running' || st === 'waiting_external' || st === 'stalled';
    }) ?? autoStep;

  if (activeStep) {
    const curSt = String(activeStep.status) as WorkflowStepStatus;
    const nextStepSt: WorkflowStepStatus = curSt === 'stalled' ? 'running' : curSt;
    const mergedStepRefs = mergeExternalRefs(
      parseJson<WorkflowExternalRefs>(activeStep.external_refs_json, {}),
      refsPatch,
      mergedLinkedKeys,
    );
    db.prepare(
      `UPDATE workflow_steps
       SET status = ?,
           external_refs_json = ?,
           heartbeat_at = ?,
           started_at = COALESCE(started_at, CASE WHEN ? IN ('running','waiting_external') THEN ? ELSE NULL END),
           updated_at = ?
       WHERE id = ?`,
    ).run(nextStepSt, JSON.stringify(mergedStepRefs), now, nextStepSt, now, now, String(activeStep.id));

    const nextPipeSt: WorkflowPipelineStatus =
      nextStepSt === 'running' || nextStepSt === 'waiting_external' ? nextStepSt : pStatus;
    db.prepare(
      `UPDATE workflow_pipelines
       SET status = ?,
           current_step_key = ?,
           external_refs_json = ?,
           linked_task_keys_json = ?,
           heartbeat_at = ?,
           recovery_action = CASE WHEN ? IN ('running','waiting_external') THEN 'none' ELSE recovery_action END,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      nextPipeSt,
      String(activeStep.step_key),
      JSON.stringify(mergedPipelineRefs),
      JSON.stringify(mergedLinkedKeys),
      now,
      nextPipeSt,
      now,
      pipelineId,
    );
  } else {
    db.prepare(
      `UPDATE workflow_pipelines
       SET external_refs_json = ?, linked_task_keys_json = ?, heartbeat_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      JSON.stringify(mergedPipelineRefs),
      JSON.stringify(mergedLinkedKeys),
      now,
      now,
      pipelineId,
    );
  }

  return null;
}

/**
 * APM-35 AC-2: Syncs newly linked fix ticket keys into the workflow pipeline's
 * `external_refs.linked_task_keys` and `linked_task_keys_json` inside an active transaction.
 */
export function syncWorkflowPipelineLinkedTasksInTx(
  db: Db,
  pipelineIdOrKey: string,
  extraLinkedTaskKeys: readonly string[],
  actor: AuthActor | null,
  now: string,
): void {
  const normalizedExtra = normalizeTaskKeys(extraLinkedTaskKeys);
  if (normalizedExtra.length === 0) return;

  const pRow = findPipelineRowInTx(db, pipelineIdOrKey);
  if (!pRow) return;

  const pipelineId = String(pRow.id);
  const projectId = String(pRow.project_id);
  const existingRefs = parseJson<WorkflowExternalRefs>(pRow.external_refs_json, {});
  const existingKeys = normalizeTaskKeys([
    ...parseJson<string[]>(pRow.linked_task_keys_json, []),
    ...(existingRefs.linked_task_keys ?? []),
  ]);
  const existingSet = new Set(existingKeys);
  const addedKeys = normalizedExtra.filter((k) => !existingSet.has(k));

  const mergedRefs = mergeExternalRefs(existingRefs, undefined, [...existingKeys, ...normalizedExtra]);
  const nextKeys = mergedRefs.linked_task_keys ?? [];

  if (addedKeys.length === 0 && JSON.stringify(existingRefs.linked_task_keys ?? []) === JSON.stringify(nextKeys)) {
    return;
  }

  db.prepare(
    `UPDATE workflow_pipelines
     SET external_refs_json = ?,
         linked_task_keys_json = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(JSON.stringify(mergedRefs), JSON.stringify(nextKeys), now, pipelineId);

  if (pRow.current_step_key) {
    const curStep = db
      .prepare('SELECT id, external_refs_json FROM workflow_steps WHERE pipeline_id = ? AND step_key = ?')
      .get(pipelineId, String(pRow.current_step_key)) as Row | undefined;
    if (curStep) {
      const mergedStepRefs = mergeExternalRefs(
        parseJson<WorkflowExternalRefs>(curStep.external_refs_json, {}),
        undefined,
        nextKeys,
      );
      db.prepare('UPDATE workflow_steps SET external_refs_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(mergedStepRefs),
        now,
        String(curStep.id),
      );
    }
  }

  if (addedKeys.length > 0) {
    const actorInfo = actor
      ? { role: actor.role, name: actor.display_name ?? actor.name }
      : { role: 'orchestrator', name: 'test-hub-auto-sync' };
    appendPipelineEventInTx(
      db,
      pipelineId,
      projectId,
      pRow.current_step_key ? String(pRow.current_step_key) : null,
      'pipeline_linked_tasks_updated',
      actorInfo,
      { added_task_keys: addedKeys, linked_task_keys: nextKeys },
      now,
    );
  }
}
