import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  CancelTestRunSchema,
  ClaimTestCaseSchema,
  CleanupHumanQueueBatchSchema,
  CleanupHumanQueueItemSchema,
  CreateTestCaseSchema,
  CreateTestRunSchema,
  CreateTestStageSchema,
  CreateTestSuiteSchema,
  HeartbeatTestExecutionSchema,
  HumanQueueQuerySchema,
  ImportTestSuitesSchema,
  LinkTestExecutionTaskSchema,
  PauseTestExecutionForHumanSchema,
  PreviewDerivedSuiteSchema,
  RecoverStaleTestExecutionSchema,
  ReportTestResultSchema,
  RequestHumanExecutionRefreshSchema,
  RerunTestRunSchema,
  ResumeTestExecutionFromHumanSchema,
  StartHumanTestExecutionsSchema,
  TestBuildArtifactSchema,
  TestRunLineageQuerySchema,
  UpdateTestCaseSchema,
  UpdateTestStageSchema,
  UpdateTestSuiteSchema,
  isTextArtifact,
  looksLikeBinaryBytes,
  type ActiveTestRunSnapshotDTO,
  type ActorRole,
  type ArtifactContentLineDTO,
  type ArtifactContentResponse,
  type BlockedTestRunSnapshotDTO,
  type ClaimTestCaseResponse,
  type CleanupHumanQueueItemResultDTO,
  type CleanupHumanQueueResponse,
  type DeleteTestRunResponse,
  type DerivedSuitePreviewDTO,
  type FrozenTestCheckpoint,
  type HumanActionType,
  type HumanExecutionArtifactDTO,
  type HumanExecutionWebhookEventType,
  type HumanExecutionWebhookPayload,
  type HumanOutcome,
  type HumanQueueCleanupAction,
  type HumanQueueCleanupMode,
  type HumanQueueCounts,
  type HumanQueueResponse,
  type HumanStage,
  type HumanVerification,
  type HumanWebhookDeliveryStatus,
  type ImportTestSuiteInput,
  type LineageLinkedTaskDTO,
  type TaskStatus,
  type TaskType,
  type TestArtifactDTO,
  type TestArtifactKind,
  type TestBuildArtifact,
  type TestCaseDTO,
  type TestCaseOutcome,
  type TestCaseSnapshot,
  type TestCheckpoint,
  type TestCheckpointIssueDTO,
  type TestCheckpointResultDTO,
  type TestCheckpointStats,
  type TestExecutionDTO,
  type TestExecutionStatus,
  type TestFailurePolicy,
  type TestRerunMode,
  type TestRunBlockedDetail,
  type TestRunConflictExistingDTO,
  type TestRunDTO,
  type TestRunExecutionCounts,
  type TestRunLineageChainDTO,
  type TestRunLineageFailedExecutionDTO,
  type TestRunLineageResponse,
  type TestRunLineageRoundDTO,
  type TestRunStatus,
  type TestRunStatusResponse,
  type TestStageDTO,
  type TestStageMode,
  type TestStageProgress,
  type TestStageStatus,
  type TestSuiteDTO,
  type TestVariant,
  type TestVariantScope,
  type TestWarningSummaryItem,
  type UnlinkedFailedExecutionSnapshotDTO,
  type WaitingHumanExecutionDTO,
  type WorkflowPipelineWebhookPayload,
} from '@agent-pm/shared';
import { assertAndonNotActive } from './andon.js';
import { assertProjectAccess, assertRole, hasProjectAccess, type AuthActor } from './auth.js';
import { boolToInt, intToBool, parseJson, withImmediateTransaction, type Db } from './db.js';
import { HttpError } from './errors.js';
import type { HumanWebhookDispatcher } from './human-webhook.js';
import {
  ensureWorkflowPipelineForTestRunInTx,
  syncWorkflowPipelineLinkedTasksInTx,
  syncWorkflowPipelineWithTestRunInTx,
  type SyncPipelineWithTestRunParams,
} from './workflow-pipeline.js';
import {
  MAX_ARTIFACT_BYTES,
  addMinutes,
  assertNoSecrets,
  nowIso,
  parseOrThrow,
  recordEvent,
  sanitizeFilename,
} from './service.js';
import {
  addCheckpointStats,
  assertActiveHumanActionTypeAllowed,
  assertNoForbiddenHumanActionInRawPayload,
  assertNoForbiddenManualVerificationText,
  buildPostTestSelfCheckSummary,
  computeExecutionCheckpointSummary,
  deriveSuite,
  emptyCheckpointStats,
  isInsufficientObserved,
  isInsufficientWarningReason,
  mergePostTestSelfCheckSummaries,
  validateCaseHumanAdmissionPolicy,
  validateCheckpointResultsForReport,
  validateCheckpoints,
  validateManualOrPartialCheckpointResults,
  validateVariantHumanAdmissionPolicy,
  validateVariants,
} from './test-hub-engine.js';

type Row = Record<string, unknown>;

// --- Role matrix (least privilege) ---
/** Template (suite/stage/case) mutation + import. */
const TEMPLATE_WRITE_ROLES: readonly ActorRole[] = ['admin', 'orchestrator'];
/** Template read + export (workers are intentionally excluded). */
const TEMPLATE_READ_ROLES: readonly ActorRole[] = ['admin', 'orchestrator', 'member'];
/** Create test runs. */
const RUN_CREATE_ROLES: readonly ActorRole[] = ['admin', 'orchestrator'];
/** Delete test runs (admin only). */
const RUN_DELETE_ROLES: readonly ActorRole[] = ['admin'];
/** List runs of a project. */
const RUN_LIST_ROLES: readonly ActorRole[] = ['admin', 'orchestrator', 'member'];
/** Read the status of a single run (workers may observe the runs they test). */
const RUN_STATUS_ROLES: readonly ActorRole[] = ['admin', 'orchestrator', 'member', 'worker'];
/** Claim / heartbeat / report / upload evidence. */
const AGENT_ROLES: readonly ActorRole[] = ['admin', 'orchestrator', 'worker'];
/** Explicit stale-lease recovery. */
const RECOVER_ROLES: readonly ActorRole[] = ['admin', 'orchestrator'];

/** After this many lease expiries an execution is recorded as failed instead of requeued. */
export const MAX_TEST_EXECUTION_ATTEMPTS = 3;

const TERMINAL_RUN_STATUSES: ReadonlySet<TestRunStatus> = new Set([
  'blocked',
  'canceled',
  'passed',
  'passed_with_warnings',
]);

const ACTIVE_HUMAN_STAGES: ReadonlySet<HumanStage> = new Set([
  'awaiting_start',
  'starting',
  'awaiting_action',
  'refresh_requested',
]);

function resolveEffectiveHumanStage(row: Row): HumanStage | null {
  if (
    row.human_stage !== null &&
    row.human_stage !== undefined &&
    String(row.human_stage).trim().length > 0
  ) {
    return String(row.human_stage) as HumanStage;
  }
  if (String(row.status) === 'waiting_for_human') {
    return 'awaiting_action';
  }
  return null;
}

function formatAutoHumanObserved(
  outcome: HumanOutcome,
  note: string | null,
  checkpointKey: string,
): string {
  const trimmed = (note ?? '').trim();
  const label = outcome === 'passed' ? '完成（通过）' : '失败';
  if (trimmed.length > 0) {
    if (!isInsufficientObserved(trimmed).insufficient) {
      return trimmed;
    }
    return `人工真机操作${label}：${trimmed}（检查点 ${checkpointKey}）`;
  }
  return `人工真机操作${label}（检查点 ${checkpointKey}，已由真人结构化确认回传）`;
}

const ALLOWED_TEST_ARTIFACT_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const ALLOWED_TEST_ARTIFACT_VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv']);
const ALLOWED_TEST_ARTIFACT_TEXT_EXTS = new Set([
  '.log',
  '.txt',
  '.md',
  '.json',
  '.csv',
  '.xml',
  '.yaml',
  '.yml',
  '.har',
  '.crash',
  '.ips',
  '.trace',
  '.html',
]);
const ALLOWED_TEST_ARTIFACT_BINARY_EXTS = new Set([
  '.zip',
  '.apk',
  '.ipa',
  '.dmg',
  '.pdf',
  '.gz',
  '.tgz',
  '.tar',
]);
const EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.xml': 'application/xml',
  '.yaml': 'application/x-yaml',
  '.yml': 'application/x-yaml',
  '.html': 'text/plain',
  '.zip': 'application/zip',
  '.apk': 'application/vnd.android.package-archive',
  '.ipa': 'application/octet-stream',
  '.dmg': 'application/x-apple-diskimage',
  '.pdf': 'application/pdf',
  '.gz': 'application/gzip',
  '.tgz': 'application/gzip',
  '.tar': 'application/x-tar',
};

// --- Small helpers ---

function emptyCounts(): Record<TestExecutionStatus, number> {
  return {
    pending: 0,
    running: 0,
    waiting_for_human: 0,
    passed: 0,
    warning: 0,
    failed: 0,
    skipped: 0,
  };
}

function isNonTerminalExec(status: string): boolean {
  return status === 'pending' || status === 'running' || status === 'waiting_for_human';
}

function isSuccessExec(status: string): boolean {
  return status === 'passed' || status === 'warning';
}

function defaultFailurePolicy(mode: TestStageMode): TestFailurePolicy {
  return mode === 'serial' ? 'block_immediately' : 'finish_stage_then_block';
}

function resolveFailurePolicy(
  mode: TestStageMode,
  policy: TestFailurePolicy | undefined,
  stageKey: string,
): TestFailurePolicy {
  const resolved = policy ?? defaultFailurePolicy(mode);
  if (mode === 'serial' && resolved !== 'block_immediately') {
    throw new HttpError(
      400,
      'INVALID_FAILURE_POLICY',
      `Serial stage "${stageKey}" only supports failure_policy "block_immediately" (got "${resolved}")`,
    );
  }
  if (mode === 'parallel' && resolved === 'block_immediately') {
    throw new HttpError(
      400,
      'INVALID_FAILURE_POLICY',
      `Parallel stage "${stageKey}" supports failure_policy "finish_stage_then_block" (default) or "fail_fast"`,
    );
  }
  return resolved;
}

function sortStages<T extends { stage_order: number; stage_key: string }>(stages: T[]): T[] {
  return [...stages].sort(
    (a, b) => a.stage_order - b.stage_order || a.stage_key.localeCompare(b.stage_key),
  );
}

function sortCases<T extends { case_order: number; case_key: string }>(cases: T[]): T[] {
  return [...cases].sort(
    (a, b) => a.case_order - b.case_order || a.case_key.localeCompare(b.case_key),
  );
}

// --- DTO mappers ---

function toSuiteDTO(row: Row): TestSuiteDTO {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    suite_key: String(row.suite_key),
    name: String(row.name),
    description: String(row.description ?? ''),
    default_rerun_mode: String(row.default_rerun_mode) as TestRerunMode,
    enabled: intToBool(row.enabled),
    variants: parseJson<TestVariant[]>(row.variants_json, []),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    ...(row.stage_count !== undefined ? { stage_count: Number(row.stage_count) } : {}),
    ...(row.case_count !== undefined ? { case_count: Number(row.case_count) } : {}),
  };
}

function toStageDTO(row: Row): TestStageDTO {
  return {
    id: String(row.id),
    suite_id: String(row.suite_id),
    project_id: String(row.project_id),
    stage_key: String(row.stage_key),
    name: String(row.name),
    stage_order: Number(row.stage_order),
    mode: String(row.mode) as TestStageMode,
    failure_policy: String(row.failure_policy) as TestFailurePolicy,
    enabled: intToBool(row.enabled),
    smoke: intToBool(row.smoke),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toCaseDTO(row: Row): TestCaseDTO {
  return {
    id: String(row.id),
    stage_id: String(row.stage_id),
    suite_id: String(row.suite_id),
    project_id: String(row.project_id),
    case_key: String(row.case_key),
    title: String(row.title),
    feature_tags: parseJson<string[]>(row.feature_tags_json, []),
    priority: Number(row.priority),
    enabled: intToBool(row.enabled),
    smoke: intToBool(row.smoke),
    case_order: Number(row.case_order),
    depends_on: parseJson<string[]>(row.depends_on_json, []),
    required_capabilities: parseJson<string[]>(row.required_capabilities_json, []),
    instructions: String(row.instructions ?? ''),
    expected_criteria: parseJson(row.expected_criteria_json, {}),
    checkpoints: parseJson<TestCheckpoint[]>(row.checkpoints_json, []),
    lease_minutes: row.lease_minutes === null || row.lease_minutes === undefined ? null : Number(row.lease_minutes),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toTestRunDTO(
  row: Row,
  warningsOverride?: TestWarningSummaryItem[],
  counts?: TestRunExecutionCounts,
  artifactCount?: number,
): TestRunDTO {
  const id = String(row.id);
  const testTaskId = String(row.test_task_id);
  const status = String(row.status) as TestRunStatus;
  const qualifiedStatus = status === 'passed' || status === 'passed_with_warnings';
  const storedWarnings = parseJson<TestWarningSummaryItem[]>(row.warnings_summary_json, []);
  return {
    id,
    test_task_id: testTaskId,
    project_id: String(row.project_id),
    suite_id: String(row.suite_id),
    suite_key: String(row.suite_key),
    suite_name: String(row.suite_name),
    seq: Number(row.seq),
    round: Number(row.round),
    root_run_id:
      row.root_run_id === null || row.root_run_id === undefined ? id : String(row.root_run_id),
    root_test_task_id:
      row.root_test_task_id === null || row.root_test_task_id === undefined
        ? testTaskId
        : String(row.root_test_task_id),
    parent_run_id: row.parent_run_id === null ? null : String(row.parent_run_id),
    parent_test_task_id:
      row.parent_test_task_id === null || row.parent_test_task_id === undefined
        ? null
        : String(row.parent_test_task_id),
    rerun_mode: String(row.rerun_mode) as TestRerunMode,
    variant_key:
      row.variant_key === null || row.variant_key === undefined ? null : String(row.variant_key),
    spec_ref: row.spec_ref === null || row.spec_ref === undefined ? null : String(row.spec_ref),
    scope: (row.scope === 'delta_plus_smoke' ? 'delta_plus_smoke' : 'full') as TestVariantScope,
    status,
    release_qualified: qualifiedStatus && intToBool(row.release_qualified),
    warnings_summary:
      warningsOverride && warningsOverride.length > 0 ? warningsOverride : storedWarnings,
    ...(counts ? { counts } : {}),
    ...(artifactCount !== undefined ? { artifact_count: artifactCount } : {}),
    artifact: parseJson<TestBuildArtifact>(row.artifact_json, { version: '', commits: [] }),
    note: row.note === null ? null : String(row.note),
    blocked_reason: row.blocked_reason === null ? null : String(row.blocked_reason),
    blocked_detail: parseJson<TestRunBlockedDetail | null>(row.blocked_detail_json, null),
    pipeline_id:
      row.pipeline_id === null || row.pipeline_id === undefined ? null : String(row.pipeline_id),
    pipeline_key:
      row.pipeline_key === null || row.pipeline_key === undefined ? null : String(row.pipeline_key),
    idempotency_key:
      row.idempotency_key === null || row.idempotency_key === undefined
        ? null
        : String(row.idempotency_key),
    created_by_role: String(row.created_by_role),
    created_by_name: String(row.created_by_name),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    started_at: row.started_at === null ? null : String(row.started_at),
    completed_at: row.completed_at === null ? null : String(row.completed_at),
  };
}

function toExecutionDTO(
  row: Row,
  testTaskId: string,
  nowMs: number,
  stageName?: string,
): TestExecutionDTO {
  const status = String(row.status) as TestExecutionStatus;
  const lease =
    row.lease_expires_at === null || row.lease_expires_at === undefined
      ? null
      : String(row.lease_expires_at);
  const leaseMs = lease ? Date.parse(lease) : Number.NaN;
  const running = status === 'running';
  const waitingForHuman = status === 'waiting_for_human';
  const snapshot = parseJson<TestCaseSnapshot>(row.snapshot_json, {
    case_key: String(row.case_key),
    title: String(row.title),
    feature_tags: [],
    priority: 2,
    depends_on: [],
    required_capabilities: [],
    instructions: '',
    expected_criteria: {},
    checkpoints: [],
    lease_minutes: null,
  });
  if (!Array.isArray(snapshot.checkpoints)) {
    snapshot.checkpoints = [];
  }
  const checkpointResults = parseJson<TestCheckpointResultDTO[]>(row.checkpoint_results_json, []);
  const manualCheckpointResults = parseJson<TestCheckpointResultDTO[]>(
    row.manual_checkpoint_results_json,
    [],
  );
  const cpSummary = computeExecutionCheckpointSummary({
    execution_id: String(row.id),
    stage_key: String(row.stage_key),
    stage_name: stageName,
    case_key: String(row.case_key),
    case_title: String(row.title),
    frozenCheckpoints: snapshot.checkpoints ?? [],
    checkpointResults,
    manualCheckpointResults,
  });
  const storedRemaining =
    row.remaining_lease_seconds === null || row.remaining_lease_seconds === undefined
      ? null
      : Number(row.remaining_lease_seconds);
  return {
    id: String(row.id),
    run_id: String(row.run_id),
    test_task_id: testTaskId,
    project_id: String(row.project_id),
    stage_key: String(row.stage_key),
    stage_order: Number(row.stage_order),
    case_key: String(row.case_key),
    case_order: Number(row.case_order),
    title: String(row.title),
    snapshot,
    status,
    inherited: intToBool(row.inherited),
    inherited_from_execution_id:
      row.inherited_from_execution_id === null ? null : String(row.inherited_from_execution_id),
    attempt: Number(row.attempt),
    agent_name: row.agent_name === null ? null : String(row.agent_name),
    host: row.host === null ? null : String(row.host),
    phase_note: row.phase_note === null ? null : String(row.phase_note),
    lease_minutes: Number(row.lease_minutes),
    lease_expires_at: lease,
    last_heartbeat_at: row.last_heartbeat_at === null ? null : String(row.last_heartbeat_at),
    claimed_at: row.claimed_at === null ? null : String(row.claimed_at),
    finished_at: row.finished_at === null ? null : String(row.finished_at),
    result: row.result === null ? null : (String(row.result) as TestCaseOutcome),
    summary: row.summary === null ? null : String(row.summary),
    error_detail: row.error_detail === null ? null : String(row.error_detail),
    metrics: parseJson<Record<string, unknown> | null>(row.metrics_json, null),
    artifact_ids: parseJson<string[]>(row.artifact_ids_json, []),
    linked_task_keys: parseJson<string[]>(row.linked_task_keys_json, []),
    skip_reason: row.skip_reason === null ? null : String(row.skip_reason),
    checkpoint_results: checkpointResults,
    checkpoint_stats: cpSummary.stats,
    failed_checkpoints: cpSummary.failed_checkpoints,
    warning_checkpoints: cpSummary.warning_checkpoints,
    paused_at: row.paused_at === null || row.paused_at === undefined ? null : String(row.paused_at),
    resumed_at:
      row.resumed_at === null || row.resumed_at === undefined ? null : String(row.resumed_at),
    remaining_lease_seconds: storedRemaining,
    waiting_checkpoint_key:
      row.waiting_checkpoint_key === null || row.waiting_checkpoint_key === undefined
        ? null
        : String(row.waiting_checkpoint_key),
    instruction_for_human:
      row.instruction_for_human === null || row.instruction_for_human === undefined
        ? null
        : String(row.instruction_for_human),
    waiting_artifact_ids: parseJson<string[]>(row.waiting_artifact_ids_json, []),
    human_stage: resolveEffectiveHumanStage(row),
    operation_guide:
      row.operation_guide === null || row.operation_guide === undefined
        ? null
        : String(row.operation_guide),
    human_action_type:
      row.human_action_type === null || row.human_action_type === undefined
        ? null
        : (String(row.human_action_type) as HumanActionType),
    human_refresh_count:
      row.human_refresh_count === null || row.human_refresh_count === undefined
        ? 0
        : Number(row.human_refresh_count),
    human_started_at:
      row.human_started_at === null || row.human_started_at === undefined
        ? null
        : String(row.human_started_at),
    human_refresh_requested_at:
      row.human_refresh_requested_at === null || row.human_refresh_requested_at === undefined
        ? null
        : String(row.human_refresh_requested_at),
    human_outcome:
      row.human_outcome === null || row.human_outcome === undefined
        ? null
        : (String(row.human_outcome) as HumanOutcome),
    human_revoked_at:
      row.human_revoked_at === null || row.human_revoked_at === undefined
        ? null
        : String(row.human_revoked_at),
    human_revoked_reason:
      row.human_revoked_reason === null || row.human_revoked_reason === undefined
        ? null
        : String(row.human_revoked_reason),
    human_queue_dismissed_at:
      row.human_queue_dismissed_at === null || row.human_queue_dismissed_at === undefined
        ? null
        : String(row.human_queue_dismissed_at),
    human_queue_dismissed_reason:
      row.human_queue_dismissed_reason === null || row.human_queue_dismissed_reason === undefined
        ? null
        : String(row.human_queue_dismissed_reason),
    human_queue_dismissed_by:
      row.human_queue_dismissed_by === null || row.human_queue_dismissed_by === undefined
        ? null
        : String(row.human_queue_dismissed_by),
    human_response_note:
      row.human_response_note === null || row.human_response_note === undefined
        ? null
        : String(row.human_response_note),
    human_resumed: intToBool(row.human_resumed),
    manual_checkpoint_results: manualCheckpointResults,
    webhook_status:
      row.webhook_status === null || row.webhook_status === undefined
        ? null
        : (String(row.webhook_status) as HumanWebhookDeliveryStatus),
    webhook_event_type:
      row.webhook_event_type === null || row.webhook_event_type === undefined
        ? null
        : (String(row.webhook_event_type) as HumanExecutionWebhookEventType),
    webhook_dispatched_at:
      row.webhook_dispatched_at === null || row.webhook_dispatched_at === undefined
        ? null
        : String(row.webhook_dispatched_at),
    webhook_last_http_status:
      row.webhook_last_http_status === null || row.webhook_last_http_status === undefined
        ? null
        : Number(row.webhook_last_http_status),
    webhook_last_error:
      row.webhook_last_error === null || row.webhook_last_error === undefined
        ? null
        : String(row.webhook_last_error),
    is_stale: running && lease !== null && leaseMs < nowMs,
    lease_remaining_seconds: running && lease !== null
      ? Math.max(0, Math.floor((leaseMs - nowMs) / 1000))
      : waitingForHuman
        ? storedRemaining
        : null,
  };
}

function toTestArtifactDTO(row: Row): TestArtifactDTO {
  return {
    id: String(row.id),
    run_id: String(row.run_id),
    execution_id: row.execution_id === null ? null : String(row.execution_id),
    project_id: String(row.project_id),
    kind: String(row.kind) as TestArtifactKind,
    filename: String(row.filename),
    mime_type: String(row.mime_type),
    size_bytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    download_url: `/api/test-artifacts/${String(row.id)}`,
    created_at: String(row.created_at),
  };
}

function toHumanExecutionArtifactDTO(src: Row | TestArtifactDTO): HumanExecutionArtifactDTO {
  const id = String(src.id);
  const filename = String(src.filename);
  const kind = String(src.kind) as TestArtifactKind;
  const mimeType = String(src.mime_type);
  const sizeBytes = Number(src.size_bytes);
  const downloadUrl = `/api/test-artifacts/${id}`;
  const mappedKind = kind === 'log' || kind === 'report_json' ? 'test_log' : 'other';
  const isText = isTextArtifact(filename, mimeType, mappedKind);
  return {
    id,
    filename,
    kind,
    mime_type: mimeType,
    size_bytes: sizeBytes,
    download_url: downloadUrl,
    content_url: isText ? `${downloadUrl}/content` : null,
    created_at: src.created_at ? String(src.created_at) : undefined,
  };
}

function loadHumanArtifactMetadata(
  db: Db,
  execIds: string[],
  extraArtifactIds: string[] = [],
): {
  byId: Map<string, HumanExecutionArtifactDTO>;
  idsByExecId: Map<string, string[]>;
} {
  const byId = new Map<string, HumanExecutionArtifactDTO>();
  const idsByExecId = new Map<string, string[]>();
  const uniqueExecIds = Array.from(new Set(execIds.filter(Boolean)));
  const uniqueExtraIds = Array.from(new Set(extraArtifactIds.filter(Boolean)));
  if (uniqueExecIds.length === 0 && uniqueExtraIds.length === 0) {
    return { byId, idsByExecId };
  }

  const clauses: string[] = [];
  const params: string[] = [];
  if (uniqueExecIds.length > 0) {
    clauses.push(`execution_id IN (${uniqueExecIds.map(() => '?').join(',')})`);
    params.push(...uniqueExecIds);
  }
  if (uniqueExtraIds.length > 0) {
    clauses.push(`id IN (${uniqueExtraIds.map(() => '?').join(',')})`);
    params.push(...uniqueExtraIds);
  }

  const rows = db
    .prepare(
      `SELECT id, execution_id, kind, filename, mime_type, size_bytes, created_at
       FROM test_artifacts
       WHERE ${clauses.join(' OR ')}
       ORDER BY created_at ASC`,
    )
    .all(...params) as Row[];

  for (const row of rows) {
    const dto = toHumanExecutionArtifactDTO(row);
    byId.set(dto.id, dto);
    if (row.execution_id) {
      const eid = String(row.execution_id);
      const list = idsByExecId.get(eid) ?? [];
      list.push(dto.id);
      idsByExecId.set(eid, list);
    }
  }
  return { byId, idsByExecId };
}

function resolveArtifactsForIds(
  ids: string[],
  byId: Map<string, HumanExecutionArtifactDTO>,
): HumanExecutionArtifactDTO[] {
  const result: HumanExecutionArtifactDTO[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    const dto = byId.get(id);
    if (dto) {
      seen.add(id);
      result.push(dto);
    }
  }
  return result;
}

function normSha256(val?: string): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function normBuildNumber(val?: string): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function matchArtifactFingerprint(
  incoming: TestBuildArtifact,
  existing: TestBuildArtifact,
): { matched: boolean; match_by: 'sha256' | 'build_number' | null } {
  const inSha = normSha256(incoming.sha256);
  const exSha = normSha256(existing.sha256);
  if (inSha && exSha) {
    return inSha === exSha
      ? { matched: true, match_by: 'sha256' }
      : { matched: false, match_by: null };
  }
  const inBuild = normBuildNumber(incoming.build_number);
  const exBuild = normBuildNumber(existing.build_number);
  if (inBuild && exBuild && inBuild === exBuild) {
    return { matched: true, match_by: 'build_number' };
  }
  return { matched: false, match_by: null };
}

function toConflictExistingRun(row: Row): TestRunConflictExistingDTO {
  const id = String(row.id);
  const testTaskId = String(row.test_task_id);
  const round = Number(row.round);
  return {
    id,
    key: testTaskId,
    test_task_id: testTaskId,
    project_id: String(row.project_id),
    suite_id: String(row.suite_id),
    suite_key: String(row.suite_key),
    suite_name: String(row.suite_name),
    status: String(row.status) as TestRunStatus,
    variant_key:
      row.variant_key === null || row.variant_key === undefined ? null : String(row.variant_key),
    scope: (row.scope === 'delta_plus_smoke' ? 'delta_plus_smoke' : 'full') as TestVariantScope,
    spec_ref: row.spec_ref === null || row.spec_ref === undefined ? null : String(row.spec_ref),
    round,
    round_no: round,
    parent_run_id: row.parent_run_id === null ? null : String(row.parent_run_id),
    parent_test_task_id:
      row.parent_test_task_id === null || row.parent_test_task_id === undefined
        ? null
        : String(row.parent_test_task_id),
    root_run_id:
      row.root_run_id === null || row.root_run_id === undefined ? id : String(row.root_run_id),
    root_test_task_id:
      row.root_test_task_id === null || row.root_test_task_id === undefined
        ? testTaskId
        : String(row.root_test_task_id),
    artifact: parseJson<TestBuildArtifact>(row.artifact_json, { version: '', commits: [] }),
    idempotency_key:
      row.idempotency_key === null || row.idempotency_key === undefined
        ? null
        : String(row.idempotency_key),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

// --- Dependency graph validation (shared by CRUD, import and snapshot freeze) ---

interface GraphCase {
  case_key: string;
  case_order: number;
  depends_on: string[];
}
interface GraphStage {
  stage_key: string;
  stage_order: number;
  mode: TestStageMode;
  cases: GraphCase[];
}

/**
 * Validates `depends_on` across a suite:
 * - dependencies must point to the same or an earlier stage (never forward);
 * - inside a serial stage a dependency must point to an earlier case (serial order);
 * - no self-dependency and no cycles inside a parallel stage.
 *
 * `knownKeys`: keys that exist in the template. Dependencies to keys outside the
 * graph but inside `knownKeys` (e.g. disabled cases) are dropped (reported in
 * `dropped`); dependencies to unknown keys are errors when `strictMissing`.
 */
function validateGraph(
  stagesIn: GraphStage[],
  options: { strictMissing: boolean; knownKeys?: Set<string> },
): {
  errors: string[];
  dropped: Array<{ case_key: string; depends_on: string }>;
  resolved: Map<string, string[]>;
} {
  const stages = sortStages(stagesIn).map((s) => ({ ...s, cases: sortCases(s.cases) }));
  const pos = new Map<string, { stageIdx: number; caseIdx: number; mode: TestStageMode }>();
  stages.forEach((s, stageIdx) =>
    s.cases.forEach((c, caseIdx) => pos.set(c.case_key, { stageIdx, caseIdx, mode: s.mode })),
  );
  const errors: string[] = [];
  const dropped: Array<{ case_key: string; depends_on: string }> = [];
  const resolved = new Map<string, string[]>();

  for (const [stageIdx, s] of stages.entries()) {
    for (const [caseIdx, c] of s.cases.entries()) {
      const deps: string[] = [];
      for (const dep of Array.from(new Set(c.depends_on))) {
        if (dep === c.case_key) {
          errors.push(`case "${c.case_key}" cannot depend on itself`);
          continue;
        }
        const target = pos.get(dep);
        if (!target) {
          if (options.strictMissing && !(options.knownKeys?.has(dep) ?? false)) {
            errors.push(`case "${c.case_key}" depends on unknown case "${dep}"`);
          } else {
            dropped.push({ case_key: c.case_key, depends_on: dep });
          }
          continue;
        }
        if (target.stageIdx > stageIdx) {
          errors.push(
            `case "${c.case_key}" (stage "${s.stage_key}") cannot depend on "${dep}" from a later stage`,
          );
          continue;
        }
        if (target.stageIdx === stageIdx && s.mode === 'serial' && target.caseIdx >= caseIdx) {
          errors.push(
            `serial case "${c.case_key}" can only depend on earlier cases of its stage (not "${dep}")`,
          );
          continue;
        }
        deps.push(dep);
      }
      resolved.set(c.case_key, deps);
    }

    // Cycle detection among same-stage dependencies of parallel stages.
    if (s.mode === 'parallel') {
      const inStage = new Set(s.cases.map((c) => c.case_key));
      const color = new Map<string, number>();
      const visit = (key: string, trail: string[]): void => {
        color.set(key, 1);
        for (const dep of resolved.get(key) ?? []) {
          if (!inStage.has(dep)) continue;
          const st = color.get(dep) ?? 0;
          if (st === 1) {
            errors.push(`dependency cycle detected: ${[...trail, key, dep].join(' -> ')}`);
          } else if (st === 0) {
            visit(dep, [...trail, key]);
          }
        }
        color.set(key, 2);
      };
      for (const c of s.cases) {
        if ((color.get(c.case_key) ?? 0) === 0) visit(c.case_key, []);
      }
    }
  }
  return { errors: Array.from(new Set(errors)), dropped, resolved };
}

interface StageBundle {
  stage: Row;
  stage_key: string;
  stage_order: number;
  mode: TestStageMode;
  failure_policy: TestFailurePolicy;
  inherited: boolean;
  execs: Row[];
}

export class TestHubService {
  constructor(
    public readonly db: Db,
    public readonly artifactsDir: string,
    public readonly webhookDispatcher?: HumanWebhookDispatcher,
  ) {}

  // =================================================================
  // Lookups
  // =================================================================

  private requireProjectRow(projectId: string): Row {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as Row | undefined;
    if (!row) throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project "${projectId}" not found`);
    return row;
  }

  private requireSuiteRow(suiteIdOrKey: string, projectId?: string): Row {
    let row = this.db.prepare('SELECT * FROM test_suites WHERE id = ?').get(suiteIdOrKey) as Row | undefined;
    if (!row && projectId) {
      row = this.db
        .prepare('SELECT * FROM test_suites WHERE project_id = ? AND suite_key = ?')
        .get(projectId, suiteIdOrKey) as Row | undefined;
    }
    if (!row || (projectId && String(row.project_id) !== projectId)) {
      throw new HttpError(404, 'TEST_SUITE_NOT_FOUND', `Test suite "${suiteIdOrKey}" not found`);
    }
    return row;
  }

  private requireStageRow(stageId: string): Row {
    const row = this.db.prepare('SELECT * FROM test_stages WHERE id = ?').get(stageId) as Row | undefined;
    if (!row) throw new HttpError(404, 'TEST_STAGE_NOT_FOUND', `Test stage "${stageId}" not found`);
    return row;
  }

  private requireCaseRow(caseId: string): Row {
    const row = this.db.prepare('SELECT * FROM test_cases WHERE id = ?').get(caseId) as Row | undefined;
    if (!row) throw new HttpError(404, 'TEST_CASE_NOT_FOUND', `Test case "${caseId}" not found`);
    return row;
  }

  private findRunRow(idOrTestTaskId: string): Row | undefined {
    return this.db
      .prepare(
        `SELECT r.*, p.test_task_id AS parent_test_task_id, rt.test_task_id AS root_test_task_id,
                wp.pipeline_key AS pipeline_key
         FROM test_runs r
         LEFT JOIN test_runs p ON p.id = r.parent_run_id
         LEFT JOIN test_runs rt ON rt.id = COALESCE(r.root_run_id, r.id)
         LEFT JOIN workflow_pipelines wp ON wp.id = r.pipeline_id
         WHERE r.id = ? OR UPPER(r.test_task_id) = UPPER(?)`,
      )
      .get(idOrTestTaskId, idOrTestTaskId) as Row | undefined;
  }

  private requireRunRow(idOrTestTaskId: string): Row {
    const row = this.findRunRow(idOrTestTaskId);
    if (!row) throw new HttpError(404, 'TEST_RUN_NOT_FOUND', `Test run "${idOrTestTaskId}" not found`);
    return row;
  }

  private requireExecutionRow(executionId: string): Row {
    const row = this.db.prepare('SELECT * FROM test_executions WHERE id = ?').get(executionId) as
      | Row
      | undefined;
    if (!row) {
      throw new HttpError(404, 'TEST_EXECUTION_NOT_FOUND', `Test execution "${executionId}" not found`);
    }
    return row;
  }

  private loadStageBundles(runId: string): StageBundle[] {
    const stageRows = this.db
      .prepare('SELECT * FROM test_run_stages WHERE run_id = ? ORDER BY stage_order ASC, stage_key ASC')
      .all(runId) as Row[];
    const execRows = this.db
      .prepare(
        'SELECT * FROM test_executions WHERE run_id = ? ORDER BY stage_order ASC, case_order ASC, case_key ASC',
      )
      .all(runId) as Row[];
    return stageRows.map((s) => ({
      stage: s,
      stage_key: String(s.stage_key),
      stage_order: Number(s.stage_order),
      mode: String(s.mode) as TestStageMode,
      failure_policy: String(s.failure_policy) as TestFailurePolicy,
      inherited: intToBool(s.inherited),
      execs: execRows.filter((e) => String(e.stage_key) === String(s.stage_key)),
    }));
  }

  private actorEvent(actor: AuthActor | null): { actor_role: string; actor_name: string; actor_user_id: string | null } {
    if (!actor) return { actor_role: 'system', actor_name: 'test-lease-sweeper', actor_user_id: null };
    return {
      actor_role: actor.role,
      actor_name: actor.display_name ?? actor.name,
      actor_user_id: actor.user_id,
    };
  }

  private collectRunLinkedTaskKeysInTx(runId: string): string[] {
    const keys = new Set<string>();
    const execRows = this.db
      .prepare('SELECT id, linked_task_keys_json FROM test_executions WHERE run_id = ?')
      .all(runId) as Row[];
    for (const e of execRows) {
      for (const k of parseJson<string[]>(e.linked_task_keys_json, [])) {
        const trimmed = String(k).trim().toUpperCase();
        if (trimmed) keys.add(trimmed);
      }
    }
    const taskRows = this.db
      .prepare(
        `SELECT key FROM tasks
         WHERE source_test_run_id = ?
            OR source_test_execution_id IN (SELECT id FROM test_executions WHERE run_id = ?)`,
      )
      .all(runId, runId) as Array<{ key: string }>;
    for (const t of taskRows) {
      const trimmed = String(t.key).trim().toUpperCase();
      if (trimmed) keys.add(trimmed);
    }
    return Array.from(keys);
  }

  private syncRunPipelineInTx(
    runId: string,
    trigger: SyncPipelineWithTestRunParams['trigger'],
    actor: AuthActor | null,
    now: string,
    options?: { cancelReason?: string },
  ): WorkflowPipelineWebhookPayload | null {
    const runRow = this.db.prepare('SELECT * FROM test_runs WHERE id = ?').get(runId) as
      | Row
      | undefined;
    if (!runRow || !runRow.pipeline_id) return null;

    const bundles = this.loadStageBundles(runId);
    const counts = {
      total: 0,
      pending: 0,
      running: 0,
      waiting_for_human: 0,
      passed: 0,
      warning: 0,
      failed: 0,
      skipped: 0,
    };
    const waitingHumanExecs: NonNullable<SyncPipelineWithTestRunParams['waitingHumanExecs']> = [];

    for (const b of bundles) {
      for (const e of b.execs) {
        const st = String(e.status) as TestExecutionStatus;
        counts.total += 1;
        if (st in counts) counts[st] += 1;
        if (st === 'waiting_for_human') {
          waitingHumanExecs.push({
            case_key: String(e.case_key),
            title: String(e.title),
            human_stage: resolveEffectiveHumanStage(e),
            instruction_for_human:
              e.instruction_for_human === null || e.instruction_for_human === undefined
                ? null
                : String(e.instruction_for_human),
          });
        }
      }
    }

    let waitingForHumanReady = false;
    if (waitingHumanExecs.length > 0 && counts.running === 0) {
      const activeStage = bundles.find((b) =>
        b.execs.some((e) => isNonTerminalExec(String(e.status))),
      );
      if (activeStage) {
        const stageHasWaiting = activeStage.execs.some(
          (e) => String(e.status) === 'waiting_for_human',
        );
        const stageHasPending = activeStage.execs.some((e) => String(e.status) === 'pending');
        if (stageHasWaiting) {
          waitingForHumanReady = activeStage.mode === 'serial' || !stageHasPending;
        }
      }
    }

    const linkedTaskKeys = this.collectRunLinkedTaskKeysInTx(runId);
    return syncWorkflowPipelineWithTestRunInTx(
      this.db,
      {
        pipelineId: String(runRow.pipeline_id),
        runRow,
        trigger,
        linkedTaskKeys,
        waitingForHumanReady,
        waitingHumanExecs,
        executionSummary: counts,
        cancelReason: options?.cancelReason,
      },
      actor,
      now,
    );
  }

  private dispatchPendingPipelineWebhooks(
    payloads: ReadonlyArray<WorkflowPipelineWebhookPayload | null | undefined>,
  ): void {
    if (!this.webhookDispatcher) return;
    for (const payload of payloads) {
      if (payload) {
        this.webhookDispatcher.dispatchPipelineEvent(payload);
      }
    }
  }

  // =================================================================
  // Templates: suites / stages / cases
  // =================================================================

  private loadSuiteGraph(suiteId: string): { stages: GraphStage[]; allKeys: Set<string> } {
    const stages = this.db.prepare('SELECT * FROM test_stages WHERE suite_id = ?').all(suiteId) as Row[];
    const cases = this.db.prepare('SELECT * FROM test_cases WHERE suite_id = ?').all(suiteId) as Row[];
    return {
      stages: stages.map((s) => ({
        stage_key: String(s.stage_key),
        stage_order: Number(s.stage_order),
        mode: String(s.mode) as TestStageMode,
        cases: cases
          .filter((c) => String(c.stage_id) === String(s.id))
          .map((c) => ({
            case_key: String(c.case_key),
            case_order: Number(c.case_order),
            depends_on: parseJson<string[]>(c.depends_on_json, []),
          })),
      })),
      allKeys: new Set(cases.map((c) => String(c.case_key))),
    };
  }

  private assertSuiteGraphValid(suiteId: string, strictMissing: boolean): void {
    const { stages, allKeys } = this.loadSuiteGraph(suiteId);
    const { errors } = validateGraph(stages, { strictMissing, knownKeys: allKeys });
    if (errors.length > 0) {
      throw new HttpError(400, 'INVALID_DEPENDENCY', 'Test case dependency graph is invalid', { errors });
    }
  }

  private touchSuite(suiteId: string, now: string): void {
    this.db.prepare('UPDATE test_suites SET updated_at = ? WHERE id = ?').run(now, suiteId);
  }

  listSuites(projectId: string, actor: AuthActor): TestSuiteDTO[] {
    assertRole(actor, TEMPLATE_READ_ROLES, 'Worker role cannot read test suite templates');
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    const rows = this.db
      .prepare(
        `SELECT s.*,
           (SELECT COUNT(*) FROM test_stages st WHERE st.suite_id = s.id) AS stage_count,
           (SELECT COUNT(*) FROM test_cases tc WHERE tc.suite_id = s.id) AS case_count
         FROM test_suites s WHERE s.project_id = ? ORDER BY s.suite_key ASC`,
      )
      .all(projectId) as Row[];
    return rows.map(toSuiteDTO);
  }

  private buildSuiteDetail(suiteRow: Row): TestSuiteDTO {
    const suite = toSuiteDTO(suiteRow);
    const stageRows = this.db.prepare('SELECT * FROM test_stages WHERE suite_id = ?').all(suite.id) as Row[];
    const caseRows = this.db.prepare('SELECT * FROM test_cases WHERE suite_id = ?').all(suite.id) as Row[];
    const cases = caseRows.map(toCaseDTO);
    const stages = sortStages(stageRows.map(toStageDTO)).map((st) => ({
      ...st,
      cases: sortCases(cases.filter((c) => c.stage_id === st.id)),
    }));
    return { ...suite, stage_count: stages.length, case_count: cases.length, stages };
  }

  getSuite(suiteId: string, actor: AuthActor): TestSuiteDTO {
    assertRole(actor, TEMPLATE_READ_ROLES, 'Worker role cannot read test suite templates');
    const row = this.requireSuiteRow(suiteId);
    assertProjectAccess(actor, String(row.project_id));
    return this.buildSuiteDetail(row);
  }

  createSuite(projectId: string, input: unknown, actor: AuthActor): TestSuiteDTO {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can modify test suites');
    assertProjectAccess(actor, projectId);
    assertNoForbiddenHumanActionInRawPayload(input, 'create_test_suite');
    const data = parseOrThrow(CreateTestSuiteSchema, input);
    assertNoSecrets(data, 'test suite');
    validateVariants(data.variants);
    validateVariantHumanAdmissionPolicy(data.variants);
    const now = nowIso();
    const id = crypto.randomUUID();
    withImmediateTransaction(this.db, () => {
      this.requireProjectRow(projectId);
      const exists = this.db
        .prepare('SELECT id FROM test_suites WHERE project_id = ? AND suite_key = ?')
        .get(projectId, data.suite_key);
      if (exists) {
        throw new HttpError(409, 'TEST_SUITE_EXISTS', `Suite "${data.suite_key}" already exists in project`);
      }
      this.db
        .prepare(
          `INSERT INTO test_suites (id, project_id, suite_key, name, description, default_rerun_mode, enabled, variants_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          projectId,
          data.suite_key,
          data.name,
          data.description,
          data.default_rerun_mode,
          boolToInt(data.enabled),
          JSON.stringify(data.variants),
          now,
          now,
        );
      recordEvent(this.db, {
        project_id: projectId,
        ...this.actorEvent(actor),
        event_type: 'test_suite_created',
        payload: { suite_id: id, suite_key: data.suite_key },
        created_at: now,
      });
    });
    return this.buildSuiteDetail(this.requireSuiteRow(id));
  }

  updateSuite(suiteId: string, input: unknown, actor: AuthActor): TestSuiteDTO {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can modify test suites');
    assertNoForbiddenHumanActionInRawPayload(input, 'update_test_suite');
    const data = parseOrThrow(UpdateTestSuiteSchema, input);
    assertNoSecrets(data, 'test suite');
    if (data.variants !== undefined) {
      validateVariants(data.variants);
      validateVariantHumanAdmissionPolicy(data.variants);
    }
    const row = this.requireSuiteRow(suiteId);
    assertProjectAccess(actor, String(row.project_id));
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE test_suites SET name = ?, description = ?, default_rerun_mode = ?, enabled = ?, variants_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        data.name ?? String(row.name),
        data.description ?? String(row.description),
        data.default_rerun_mode ?? String(row.default_rerun_mode),
        data.enabled === undefined ? Number(row.enabled) : boolToInt(data.enabled),
        data.variants === undefined ? String(row.variants_json ?? '[]') : JSON.stringify(data.variants),
        now,
        String(row.id),
      );
    return this.buildSuiteDetail(this.requireSuiteRow(String(row.id)));
  }

  /**
   * APM-13 AC-2: Read-only preview of a derived suite for a given variant_key & scope.
   */
  previewDerivedSuite(suiteId: string, input: unknown, actor: AuthActor): DerivedSuitePreviewDTO {
    assertRole(actor, TEMPLATE_READ_ROLES, 'Worker role cannot preview test suite templates');
    const data = parseOrThrow(PreviewDerivedSuiteSchema, input ?? {});
    const row = this.requireSuiteRow(suiteId);
    assertProjectAccess(actor, String(row.project_id));
    const detail = this.buildSuiteDetail(row);
    return deriveSuite(
      { ...detail, stages: detail.stages ?? [] },
      { variant_key: data.variant_key, scope: data.scope },
    );
  }

  deleteSuite(suiteId: string, actor: AuthActor): { deleted: true; id: string } {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can modify test suites');
    const row = this.requireSuiteRow(suiteId);
    const projectId = String(row.project_id);
    assertProjectAccess(actor, projectId);
    withImmediateTransaction(this.db, () => {
      this.db.prepare('DELETE FROM test_suites WHERE id = ?').run(String(row.id));
      recordEvent(this.db, {
        project_id: projectId,
        ...this.actorEvent(actor),
        event_type: 'test_suite_deleted',
        payload: { suite_id: String(row.id), suite_key: String(row.suite_key) },
      });
    });
    return { deleted: true, id: String(row.id) };
  }

  createStage(suiteId: string, input: unknown, actor: AuthActor): TestStageDTO {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can modify test suites');
    const data = parseOrThrow(CreateTestStageSchema, input);
    assertNoSecrets(data, 'test stage');
    const suite = this.requireSuiteRow(suiteId);
    assertProjectAccess(actor, String(suite.project_id));
    const policy = resolveFailurePolicy(data.mode, data.failure_policy, data.stage_key);
    const now = nowIso();
    const id = crypto.randomUUID();
    withImmediateTransaction(this.db, () => {
      const exists = this.db
        .prepare('SELECT id FROM test_stages WHERE suite_id = ? AND stage_key = ?')
        .get(String(suite.id), data.stage_key);
      if (exists) throw new HttpError(409, 'TEST_STAGE_EXISTS', `Stage "${data.stage_key}" already exists in suite`);
      const maxRow = this.db
        .prepare('SELECT COALESCE(MAX(stage_order), 0) AS m FROM test_stages WHERE suite_id = ?')
        .get(String(suite.id)) as { m: number };
      const order = data.stage_order ?? Number(maxRow.m) + 10;
      this.db
        .prepare(
          `INSERT INTO test_stages (id, suite_id, project_id, stage_key, name, stage_order, mode, failure_policy, enabled, smoke, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          String(suite.id),
          String(suite.project_id),
          data.stage_key,
          data.name,
          order,
          data.mode,
          policy,
          boolToInt(data.enabled),
          boolToInt(data.smoke),
          now,
          now,
        );
      this.assertSuiteGraphValid(String(suite.id), false);
      this.touchSuite(String(suite.id), now);
    });
    return toStageDTO(this.requireStageRow(id));
  }

  updateStage(stageId: string, input: unknown, actor: AuthActor): TestStageDTO {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can modify test suites');
    const data = parseOrThrow(UpdateTestStageSchema, input);
    assertNoSecrets(data, 'test stage');
    const row = this.requireStageRow(stageId);
    assertProjectAccess(actor, String(row.project_id));
    const mode = (data.mode ?? String(row.mode)) as TestStageMode;
    const modeChanged = data.mode !== undefined && data.mode !== String(row.mode);
    const policy = resolveFailurePolicy(
      mode,
      data.failure_policy ?? (modeChanged ? undefined : (String(row.failure_policy) as TestFailurePolicy)),
      String(row.stage_key),
    );
    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE test_stages SET name = ?, stage_order = ?, mode = ?, failure_policy = ?, enabled = ?, smoke = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          data.name ?? String(row.name),
          data.stage_order ?? Number(row.stage_order),
          mode,
          policy,
          data.enabled === undefined ? Number(row.enabled) : boolToInt(data.enabled),
          data.smoke === undefined ? Number(row.smoke ?? 0) : boolToInt(data.smoke),
          now,
          stageId,
        );
      this.assertSuiteGraphValid(String(row.suite_id), false);
      this.touchSuite(String(row.suite_id), now);
    });
    return toStageDTO(this.requireStageRow(stageId));
  }

  deleteStage(stageId: string, actor: AuthActor): { deleted: true; id: string } {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can modify test suites');
    const row = this.requireStageRow(stageId);
    assertProjectAccess(actor, String(row.project_id));
    this.db.prepare('DELETE FROM test_stages WHERE id = ?').run(stageId);
    this.touchSuite(String(row.suite_id), nowIso());
    return { deleted: true, id: stageId };
  }

  createCase(stageId: string, input: unknown, actor: AuthActor): TestCaseDTO {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can modify test suites');
    assertNoForbiddenHumanActionInRawPayload(input, 'create_test_case');
    const data = parseOrThrow(CreateTestCaseSchema, input);
    assertNoSecrets(data, 'test case');
    const checkpoints = validateCheckpoints(data.checkpoints, data.case_key);
    validateCaseHumanAdmissionPolicy({ ...data, checkpoints });
    const stage = this.requireStageRow(stageId);
    assertProjectAccess(actor, String(stage.project_id));
    const now = nowIso();
    const id = crypto.randomUUID();
    withImmediateTransaction(this.db, () => {
      const exists = this.db
        .prepare('SELECT id FROM test_cases WHERE suite_id = ? AND case_key = ?')
        .get(String(stage.suite_id), data.case_key);
      if (exists) throw new HttpError(409, 'TEST_CASE_EXISTS', `Case "${data.case_key}" already exists in suite`);
      const maxRow = this.db
        .prepare('SELECT COALESCE(MAX(case_order), 0) AS m FROM test_cases WHERE stage_id = ?')
        .get(stageId) as { m: number };
      this.insertCase(
        id,
        stage,
        { ...data, checkpoints, case_order: data.case_order ?? Number(maxRow.m) + 10 },
        now,
      );
      this.assertSuiteGraphValid(String(stage.suite_id), true);
      this.touchSuite(String(stage.suite_id), now);
    });
    return toCaseDTO(this.requireCaseRow(id));
  }

  private insertCase(
    id: string,
    stage: Row,
    data: ReturnType<typeof CreateTestCaseSchema.parse> & { case_order: number },
    now: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO test_cases
          (id, stage_id, suite_id, project_id, case_key, title, feature_tags_json, priority, enabled, smoke, case_order,
           depends_on_json, required_capabilities_json, instructions, expected_criteria_json, checkpoints_json, lease_minutes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        String(stage.id),
        String(stage.suite_id),
        String(stage.project_id),
        data.case_key,
        data.title,
        JSON.stringify(data.feature_tags),
        data.priority,
        boolToInt(data.enabled),
        boolToInt(data.smoke ?? false),
        data.case_order,
        JSON.stringify(Array.from(new Set(data.depends_on))),
        JSON.stringify(Array.from(new Set(data.required_capabilities))),
        data.instructions,
        JSON.stringify(data.expected_criteria),
        JSON.stringify(data.checkpoints ?? []),
        data.lease_minutes ?? null,
        now,
        now,
      );
  }

  updateCase(caseId: string, input: unknown, actor: AuthActor): TestCaseDTO {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can modify test suites');
    assertNoForbiddenHumanActionInRawPayload(input, 'update_test_case');
    const data = parseOrThrow(UpdateTestCaseSchema, input);
    assertNoSecrets(data, 'test case');
    const row = this.requireCaseRow(caseId);
    assertProjectAccess(actor, String(row.project_id));
    const cur = toCaseDTO(row);
    const nextCheckpoints =
      data.checkpoints !== undefined
        ? validateCheckpoints(data.checkpoints, cur.case_key)
        : cur.checkpoints;
    validateCaseHumanAdmissionPolicy({
      case_key: cur.case_key,
      title: data.title ?? cur.title,
      feature_tags: data.feature_tags ?? cur.feature_tags,
      required_capabilities: data.required_capabilities ?? cur.required_capabilities,
      instructions: data.instructions ?? cur.instructions,
      human_action_type: data.human_action_type ?? undefined,
      checkpoints: nextCheckpoints,
    });
    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE test_cases SET title = ?, feature_tags_json = ?, priority = ?, enabled = ?, smoke = ?, case_order = ?,
             depends_on_json = ?, required_capabilities_json = ?, instructions = ?, expected_criteria_json = ?,
             checkpoints_json = ?, lease_minutes = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          data.title ?? cur.title,
          JSON.stringify(data.feature_tags ?? cur.feature_tags),
          data.priority ?? cur.priority,
          boolToInt(data.enabled ?? cur.enabled),
          boolToInt(data.smoke ?? cur.smoke),
          data.case_order ?? cur.case_order,
          JSON.stringify(Array.from(new Set(data.depends_on ?? cur.depends_on))),
          JSON.stringify(Array.from(new Set(data.required_capabilities ?? cur.required_capabilities))),
          data.instructions ?? cur.instructions,
          JSON.stringify(data.expected_criteria ?? cur.expected_criteria),
          JSON.stringify(nextCheckpoints),
          data.lease_minutes === undefined ? cur.lease_minutes : data.lease_minutes,
          now,
          caseId,
        );
      this.assertSuiteGraphValid(cur.suite_id, data.depends_on !== undefined);
      this.touchSuite(cur.suite_id, now);
    });
    return toCaseDTO(this.requireCaseRow(caseId));
  }

  deleteCase(caseId: string, actor: AuthActor): { deleted: true; id: string } {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can modify test suites');
    const row = this.requireCaseRow(caseId);
    assertProjectAccess(actor, String(row.project_id));
    this.db.prepare('DELETE FROM test_cases WHERE id = ?').run(caseId);
    this.touchSuite(String(row.suite_id), nowIso());
    return { deleted: true, id: caseId };
  }

  // --- Bulk import / export ---

  importSuites(
    projectId: string,
    input: unknown,
    actor: AuthActor,
  ): {
    project_id: string;
    prune: boolean;
    suites: Array<{
      suite_id: string;
      suite_key: string;
      created: boolean;
      stages: { created: number; updated: number; pruned: number };
      cases: { created: number; updated: number; pruned: number };
    }>;
  } {
    assertRole(actor, TEMPLATE_WRITE_ROLES, 'Only admin or orchestrator can import test suites');
    assertProjectAccess(actor, projectId);
    assertNoForbiddenHumanActionInRawPayload(input, 'import_test_suites');
    const data = parseOrThrow(ImportTestSuitesSchema, input);
    assertNoSecrets(data, 'test suite import');

    // Payload-level validation before touching the DB.
    const suiteKeys = new Set<string>();
    for (const s of data.suites) {
      if (suiteKeys.has(s.suite_key)) {
        throw new HttpError(400, 'DUPLICATE_KEY', `Duplicate suite_key "${s.suite_key}" in payload`);
      }
      suiteKeys.add(s.suite_key);
      validateVariants(s.variants ?? []);
      validateVariantHumanAdmissionPolicy(s.variants ?? []);
      const stageKeys = new Set<string>();
      const caseKeys = new Set<string>();
      for (const st of s.stages) {
        if (stageKeys.has(st.stage_key)) {
          throw new HttpError(400, 'DUPLICATE_KEY', `Duplicate stage_key "${st.stage_key}" in suite "${s.suite_key}"`);
        }
        stageKeys.add(st.stage_key);
        resolveFailurePolicy(st.mode, st.failure_policy, st.stage_key);
        for (const c of st.cases) {
          if (caseKeys.has(c.case_key)) {
            throw new HttpError(400, 'DUPLICATE_KEY', `Duplicate case_key "${c.case_key}" in suite "${s.suite_key}"`);
          }
          caseKeys.add(c.case_key);
          const validatedCps = validateCheckpoints(c.checkpoints ?? [], c.case_key);
          validateCaseHumanAdmissionPolicy({ ...c, checkpoints: validatedCps });
        }
      }
    }

    const now = nowIso();
    const results: ReturnType<TestHubService['importSuites']>['suites'] = [];
    withImmediateTransaction(this.db, () => {
      this.requireProjectRow(projectId);
      for (const s of data.suites) {
        results.push(this.importOneSuite(projectId, s, data.prune, now));
      }
      recordEvent(this.db, {
        project_id: projectId,
        ...this.actorEvent(actor),
        event_type: 'test_suites_imported',
        payload: {
          prune: data.prune,
          suites: results.map((r) => ({ suite_key: r.suite_key, created: r.created, stages: r.stages, cases: r.cases })),
        },
        created_at: now,
      });
    });
    return { project_id: projectId, prune: data.prune, suites: results };
  }

  private importOneSuite(
    projectId: string,
    s: ImportTestSuiteInput,
    prune: boolean,
    now: string,
  ): ReturnType<TestHubService['importSuites']>['suites'][number] {
    let suiteRow = this.db
      .prepare('SELECT * FROM test_suites WHERE project_id = ? AND suite_key = ?')
      .get(projectId, s.suite_key) as Row | undefined;
    const created = !suiteRow;
    let suiteId: string;
    if (!suiteRow) {
      suiteId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO test_suites (id, project_id, suite_key, name, description, default_rerun_mode, enabled, variants_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          suiteId,
          projectId,
          s.suite_key,
          s.name,
          s.description,
          s.default_rerun_mode,
          boolToInt(s.enabled),
          JSON.stringify(s.variants ?? []),
          now,
          now,
        );
    } else {
      suiteId = String(suiteRow.id);
      this.db
        .prepare(
          `UPDATE test_suites SET name = ?, description = ?, default_rerun_mode = ?, enabled = ?, variants_json = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          s.name,
          s.description,
          s.default_rerun_mode,
          boolToInt(s.enabled),
          JSON.stringify(s.variants ?? []),
          now,
          suiteId,
        );
    }
    suiteRow = this.requireSuiteRow(suiteId);

    const stageStats = { created: 0, updated: 0, pruned: 0 };
    const caseStats = { created: 0, updated: 0, pruned: 0 };
    const keepStageKeys: string[] = [];
    const keepCaseKeys: string[] = [];

    s.stages.forEach((st, i) => {
      const policy = resolveFailurePolicy(st.mode, st.failure_policy, st.stage_key);
      const order = st.stage_order ?? (i + 1) * 10;
      keepStageKeys.push(st.stage_key);
      let stageRow = this.db
        .prepare('SELECT * FROM test_stages WHERE suite_id = ? AND stage_key = ?')
        .get(suiteId, st.stage_key) as Row | undefined;
      if (!stageRow) {
        const stageId = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO test_stages (id, suite_id, project_id, stage_key, name, stage_order, mode, failure_policy, enabled, smoke, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            stageId,
            suiteId,
            projectId,
            st.stage_key,
            st.name,
            order,
            st.mode,
            policy,
            boolToInt(st.enabled),
            boolToInt(st.smoke ?? false),
            now,
            now,
          );
        stageStats.created += 1;
        stageRow = this.requireStageRow(stageId);
      } else {
        this.db
          .prepare(
            `UPDATE test_stages SET name = ?, stage_order = ?, mode = ?, failure_policy = ?, enabled = ?, smoke = ?, updated_at = ? WHERE id = ?`,
          )
          .run(
            st.name,
            order,
            st.mode,
            policy,
            boolToInt(st.enabled),
            boolToInt(st.smoke ?? false),
            now,
            String(stageRow.id),
          );
        stageStats.updated += 1;
        stageRow = this.requireStageRow(String(stageRow.id));
      }

      st.cases.forEach((c, j) => {
        const caseOrder = c.case_order ?? (j + 1) * 10;
        const normalizedCps = validateCheckpoints(c.checkpoints ?? [], c.case_key);
        keepCaseKeys.push(c.case_key);
        const existing = this.db
          .prepare('SELECT id FROM test_cases WHERE suite_id = ? AND case_key = ?')
          .get(suiteId, c.case_key) as Row | undefined;
        if (!existing) {
          this.insertCase(
            crypto.randomUUID(),
            stageRow as Row,
            { ...c, checkpoints: normalizedCps, case_order: caseOrder },
            now,
          );
          caseStats.created += 1;
        } else {
          this.db
            .prepare(
              `UPDATE test_cases SET stage_id = ?, title = ?, feature_tags_json = ?, priority = ?, enabled = ?, smoke = ?, case_order = ?,
                 depends_on_json = ?, required_capabilities_json = ?, instructions = ?, expected_criteria_json = ?,
                 checkpoints_json = ?, lease_minutes = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(
              String((stageRow as Row).id),
              c.title,
              JSON.stringify(c.feature_tags),
              c.priority,
              boolToInt(c.enabled),
              boolToInt(c.smoke ?? false),
              caseOrder,
              JSON.stringify(Array.from(new Set(c.depends_on))),
              JSON.stringify(Array.from(new Set(c.required_capabilities))),
              c.instructions,
              JSON.stringify(c.expected_criteria),
              JSON.stringify(normalizedCps),
              c.lease_minutes ?? null,
              now,
              String(existing.id),
            );
          caseStats.updated += 1;
        }
      });
    });

    if (prune) {
      const allCases = this.db.prepare('SELECT id, case_key FROM test_cases WHERE suite_id = ?').all(suiteId) as Row[];
      const keepCases = new Set(keepCaseKeys);
      for (const c of allCases) {
        if (!keepCases.has(String(c.case_key))) {
          this.db.prepare('DELETE FROM test_cases WHERE id = ?').run(String(c.id));
          caseStats.pruned += 1;
        }
      }
      const allStages = this.db.prepare('SELECT id, stage_key FROM test_stages WHERE suite_id = ?').all(suiteId) as Row[];
      const keepStages = new Set(keepStageKeys);
      for (const st of allStages) {
        if (!keepStages.has(String(st.stage_key))) {
          this.db.prepare('DELETE FROM test_stages WHERE id = ?').run(String(st.id));
          stageStats.pruned += 1;
        }
      }
    }

    this.assertSuiteGraphValid(suiteId, true);
    return { suite_id: suiteId, suite_key: s.suite_key, created, stages: stageStats, cases: caseStats };
  }

  exportSuites(
    projectId: string,
    options: { suite_id?: string },
    actor: AuthActor,
  ): { format: string; exported_at: string; project_id: string; suites: ImportTestSuiteInput[] } {
    assertRole(actor, TEMPLATE_READ_ROLES, 'Worker role cannot export test suite templates');
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    const suiteRows = options.suite_id
      ? [this.requireSuiteRow(options.suite_id, projectId)]
      : (this.db.prepare('SELECT * FROM test_suites WHERE project_id = ? ORDER BY suite_key ASC').all(projectId) as Row[]);
    const suites = suiteRows.map((r) => {
      const d = this.buildSuiteDetail(r);
      return {
        suite_key: d.suite_key,
        name: d.name,
        description: d.description,
        default_rerun_mode: d.default_rerun_mode,
        enabled: d.enabled,
        variants: d.variants,
        stages: (d.stages ?? []).map((st) => ({
          stage_key: st.stage_key,
          name: st.name,
          stage_order: st.stage_order,
          mode: st.mode,
          failure_policy: st.failure_policy,
          enabled: st.enabled,
          smoke: st.smoke,
          cases: (st.cases ?? []).map((c) => ({
            case_key: c.case_key,
            title: c.title,
            feature_tags: c.feature_tags,
            priority: c.priority,
            enabled: c.enabled,
            smoke: c.smoke,
            case_order: c.case_order,
            depends_on: c.depends_on,
            required_capabilities: c.required_capabilities,
            instructions: c.instructions,
            expected_criteria: c.expected_criteria,
            checkpoints: c.checkpoints,
            lease_minutes: c.lease_minutes,
          })),
        })),
      };
    });
    return { format: 'agent-pm.test-suites/v1', exported_at: nowIso(), project_id: projectId, suites };
  }

  exportSuiteById(suiteId: string, actor: AuthActor) {
    assertRole(actor, TEMPLATE_READ_ROLES, 'Worker role cannot export test suite templates');
    const row = this.requireSuiteRow(suiteId);
    return this.exportSuites(String(row.project_id), { suite_id: String(row.id) }, actor);
  }

  // =================================================================
  // Test runs
  // =================================================================

  createTestRun(projectId: string, input: unknown, actor: AuthActor): TestRunStatusResponse {
    assertRole(actor, RUN_CREATE_ROLES, 'Only admin or orchestrator can create test runs');
    assertProjectAccess(actor, projectId);
    const data = parseOrThrow(CreateTestRunSchema, input);
    assertNoSecrets(data, 'test run');

    const now = nowIso();
    const newRunId = crypto.randomUUID();
    const idempotencyKey = data.idempotency_key ?? null;
    const allowConcurrent = Boolean(data.force_new || data.allow_concurrent);
    const pendingPipelineWebhooks: WorkflowPipelineWebhookPayload[] = [];

    const txOutcome = withImmediateTransaction(this.db, (): { runId: string; deduplicated: boolean } => {
      const project = this.requireProjectRow(projectId);

      // --- APM-31 AC-2: Idempotency key short-circuit (same project_id + idempotency_key) ---
      if (idempotencyKey) {
        const existingByIdem = this.db
          .prepare(
            `SELECT r.id
             FROM test_runs r
             WHERE r.project_id = ? AND r.idempotency_key = ?
             LIMIT 1`,
          )
          .get(projectId, idempotencyKey) as Row | undefined;
        if (existingByIdem) {
          return { runId: String(existingByIdem.id), deduplicated: true };
        }
      }

      const suite = this.requireSuiteRow(data.suite_id, projectId);
      if (!intToBool(suite.enabled)) {
        throw new HttpError(409, 'TEST_SUITE_DISABLED', `Suite "${String(suite.suite_key)}" is disabled`);
      }
      const suiteId = String(suite.id);

      // --- Derive & Freeze enabled stages/cases (APM-13) ---
      const suiteDetail = this.buildSuiteDetail(suite);
      const derived = deriveSuite(
        { ...suiteDetail, stages: suiteDetail.stages ?? [] },
        { variant_key: data.variant_key, scope: data.scope },
      );

      const allKnownKeys = new Set<string>(
        (this.db.prepare('SELECT case_key FROM test_cases WHERE suite_id = ?').all(suiteId) as Row[]).map((r) =>
          String(r.case_key),
        ),
      );
      for (const st of derived.stages) {
        for (const c of st.cases) {
          allKnownKeys.add(c.case_key);
        }
      }

      const frozenStages = derived.stages
        .map((st) => ({
          ...st,
          cases: st.cases.filter((c) => c.applicable),
        }))
        .filter((st) => st.cases.length > 0);
      const totalCases = frozenStages.reduce((n, st) => n + st.cases.length, 0);
      if (totalCases === 0) {
        throw new HttpError(
          422,
          'TEST_SUITE_EMPTY',
          `Suite "${String(suite.suite_key)}" has no applicable cases for variant "${derived.variant_key ?? 'base'}" (scope "${derived.scope}")`,
        );
      }
      const graph = validateGraph(
        frozenStages.map((st) => ({
          stage_key: st.stage_key,
          stage_order: st.stage_order,
          mode: st.mode,
          cases: st.cases.map((c) => ({ case_key: c.case_key, case_order: c.case_order, depends_on: c.depends_on })),
        })),
        { strictMissing: false, knownKeys: allKnownKeys },
      );
      if (graph.errors.length > 0) {
        throw new HttpError(422, 'TEST_TEMPLATE_INVALID', 'Suite dependency graph is invalid', {
          errors: graph.errors,
        });
      }

      // --- Parent / rerun mode ---
      let parent: Row | null = null;
      if (data.parent_run_id) {
        parent = this.requireRunRow(data.parent_run_id);
        if (String(parent.project_id) !== projectId) {
          throw new HttpError(403, 'PROJECT_SCOPE_DENIED', 'parent_run_id belongs to another project');
        }
        if (String(parent.suite_id) !== suiteId) {
          throw new HttpError(409, 'PARENT_SUITE_MISMATCH', 'parent_run_id must belong to the same suite');
        }
      }
      let rerunMode: TestRerunMode = data.rerun_mode ?? (parent ? (String(suite.default_rerun_mode) as TestRerunMode) : 'full');
      if (rerunMode === 'from_failed') {
        if (!parent) {
          if (data.rerun_mode === 'from_failed') {
            throw new HttpError(400, 'PARENT_RUN_REQUIRED', 'rerun_mode "from_failed" requires parent_run_id');
          }
          rerunMode = 'full';
        } else if (String(parent.status) !== 'blocked' && data.rerun_mode !== 'from_failed') {
          // Suite-level default from_failed only applies when the parent actually blocked.
          rerunMode = 'full';
        } else if (String(parent.status) !== 'blocked') {
          throw new HttpError(
            409,
            'PARENT_NOT_BLOCKED',
            `rerun_mode "from_failed" requires a blocked parent run (parent is "${String(parent.status)}")`,
          );
        }
      }

      // --- APM-31 AC-1: Atomic concurrency & duplicate-rerun mutex (before consuming next_test_run_seq) ---
      if (!allowConcurrent) {
        if (parent) {
          const siblingChildren = this.db
            .prepare(
              `SELECT r.*, p.test_task_id AS parent_test_task_id, rt.test_task_id AS root_test_task_id
               FROM test_runs r
               LEFT JOIN test_runs p ON p.id = r.parent_run_id
               LEFT JOIN test_runs rt ON rt.id = COALESCE(r.root_run_id, r.id)
               WHERE r.project_id = ?
                 AND r.parent_run_id = ?
                 AND COALESCE(r.variant_key, '') = COALESCE(?, '')
                 AND r.status != 'canceled'
               ORDER BY r.created_at DESC`,
            )
            .all(projectId, String(parent.id), derived.variant_key ?? null) as Row[];

          for (const sib of siblingChildren) {
            const sibArtifact = parseJson<TestBuildArtifact>(sib.artifact_json, {
              version: '',
              commits: [],
            });
            const fp = matchArtifactFingerprint(data.artifact, sibArtifact);
            if (fp.matched) {
              const existingSummary = toConflictExistingRun(sib);
              throw new HttpError(
                409,
                'DUPLICATE_RERUN_CONFLICT',
                `A non-canceled rerun ${existingSummary.test_task_id} (status=${existingSummary.status}, round=${existingSummary.round}, variant=${existingSummary.variant_key ?? 'base'}) already exists for parent ${String(parent.test_task_id)} with the same build ${fp.match_by}. Reuse it instead of creating a duplicate run, or pass force_new=true / allow_concurrent=true to override.`,
                {
                  conflict_type: 'duplicate_rerun',
                  match_by: fp.match_by,
                  existing_run: existingSummary,
                  hint: 'Reuse existing_run via get_test_run_status / claim_next_test_case instead of creating a duplicate run and canceling it.',
                },
              );
            }
          }
        }

        const activeExisting = this.db
          .prepare(
            `SELECT r.*, p.test_task_id AS parent_test_task_id, rt.test_task_id AS root_test_task_id
             FROM test_runs r
             LEFT JOIN test_runs p ON p.id = r.parent_run_id
             LEFT JOIN test_runs rt ON rt.id = COALESCE(r.root_run_id, r.id)
             WHERE r.project_id = ?
               AND r.suite_id = ?
               AND COALESCE(r.variant_key, '') = COALESCE(?, '')
               AND r.status IN ('queued', 'running')
             ORDER BY r.created_at DESC
             LIMIT 1`,
          )
          .get(projectId, suiteId, derived.variant_key ?? null) as Row | undefined;

        if (activeExisting) {
          const existingSummary = toConflictExistingRun(activeExisting);
          throw new HttpError(
            409,
            'ACTIVE_TEST_RUN_EXISTS',
            `Active test run ${existingSummary.test_task_id} (status=${existingSummary.status}, round=${existingSummary.round}, variant=${existingSummary.variant_key ?? 'base'}) already exists for suite "${existingSummary.suite_key}". Reuse it instead of creating a duplicate run, or pass force_new=true / allow_concurrent=true to override.`,
            {
              conflict_type: 'active_run',
              existing_run: existingSummary,
              hint: 'Reuse existing_run via get_test_run_status / claim_next_test_case instead of creating a duplicate run and canceling it.',
            },
          );
        }
      }

      // --- Round ---
      let round = data.round;
      if (round === undefined) {
        if (parent) {
          round = Number(parent.round) + 1;
        } else {
          const r = this.db
            .prepare(
              `SELECT COALESCE(MAX(round), 0) AS m FROM test_runs
               WHERE suite_id = ? AND json_extract(artifact_json, '$.version') = ?`,
            )
            .get(suiteId, data.artifact.version) as { m: number };
          round = Number(r.m) + 1;
        }
      }

      // --- Allocate test_task_id ---
      const seq = Number(project.next_test_run_seq ?? 1);
      this.db.prepare('UPDATE projects SET next_test_run_seq = ? WHERE id = ?').run(seq + 1, projectId);
      const testTaskId = `TR-${String(project.key_prefix)}-${seq}`;
      const runId = newRunId;

      // --- from_failed inheritance plan ---
      const inheritMap = new Map<string, Row>();
      const inheritedStageKeys = new Set<string>();
      if (parent && rerunMode === 'from_failed') {
        const parentBundles = this.loadStageBundles(String(parent.id));
        const detail = parseJson<TestRunBlockedDetail | null>(parent.blocked_detail_json, null);
        let failedIdx = parentBundles.findIndex((b) => b.stage_key === detail?.stage_key);
        if (failedIdx < 0) {
          failedIdx = parentBundles.findIndex((b) => !b.execs.every((e) => isSuccessExec(String(e.status))));
        }
        if (failedIdx < 0) failedIdx = parentBundles.length;
        for (const b of parentBundles.slice(0, failedIdx)) {
          if (!b.execs.every((e) => isSuccessExec(String(e.status)))) continue;
          inheritedStageKeys.add(b.stage_key);
          for (const e of b.execs) inheritMap.set(`${b.stage_key}::${String(e.case_key)}`, e);
        }
      }

      const defaultLease = Number(project.default_lease_minutes ?? 30);
      const snapshot = {
        frozen_at: now,
        variant_key: derived.variant_key,
        spec_ref: data.spec_ref ?? null,
        scope: derived.scope,
        inheritance_chain: derived.inheritance_chain,
        effective_params: derived.effective_params,
        changed_params: derived.changed_params,
        pruned_stage_keys: derived.pruned_stage_keys,
        suite: {
          id: suiteId,
          suite_key: String(suite.suite_key),
          name: String(suite.name),
          description: String(suite.description ?? ''),
          template_updated_at: String(suite.updated_at),
        },
        stages: frozenStages.map((st) => ({
          stage_key: st.stage_key,
          name: st.name,
          stage_order: st.stage_order,
          mode: st.mode,
          failure_policy: st.failure_policy,
          smoke: st.smoke,
          case_keys: st.cases.map((c) => c.case_key),
        })),
        not_applicable_cases: derived.stages.flatMap((st) =>
          st.cases
            .filter((c) => !c.applicable)
            .map((c) => ({
              stage_key: st.stage_key,
              case_key: c.case_key,
              skip_reason: c.skip_reason,
            })),
        ),
        dropped_dependencies: graph.dropped,
      };

      const rootRunId = parent
        ? parent.root_run_id
          ? String(parent.root_run_id)
          : String(parent.id)
        : runId;

      const parentPipelineId =
        parent && parent.pipeline_id !== null && parent.pipeline_id !== undefined
          ? String(parent.pipeline_id)
          : null;
      const parentLinkedTaskKeys = parent
        ? this.collectRunLinkedTaskKeysInTx(String(parent.id))
        : [];
      const ensuredPipeline = ensureWorkflowPipelineForTestRunInTx(
        this.db,
        {
          projectId,
          projectKeyPrefix: String(project.key_prefix),
          runId,
          testTaskId,
          rootRunId,
          suiteKey: String(suite.suite_key),
          suiteName: String(suite.name),
          round,
          rerunMode,
          variantKey: derived.variant_key,
          scope: derived.scope,
          artifact: data.artifact,
          explicitPipelineId: data.pipeline_id ?? null,
          parentPipelineId,
          runIdempotencyKey: idempotencyKey,
          linkedTaskKeys: parentLinkedTaskKeys,
        },
        actor,
        now,
      );

      this.db
        .prepare(
          `INSERT INTO test_runs
            (id, test_task_id, project_id, suite_id, suite_key, suite_name, seq, round, root_run_id, parent_run_id, rerun_mode,
             variant_key, spec_ref, scope,
             status, release_qualified, warnings_summary_json, artifact_json, snapshot_json, note, blocked_reason,
             blocked_detail_json, pipeline_id, idempotency_key, created_by_role, created_by_name, created_by_user_id, created_at, updated_at, started_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, '[]', ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(
          runId,
          testTaskId,
          projectId,
          suiteId,
          String(suite.suite_key),
          String(suite.name),
          seq,
          round,
          rootRunId,
          parent ? String(parent.id) : null,
          rerunMode,
          derived.variant_key,
          data.spec_ref ?? null,
          derived.scope,
          JSON.stringify(data.artifact),
          JSON.stringify(snapshot),
          data.note ?? null,
          ensuredPipeline.pipelineId,
          idempotencyKey,
          actor.role,
          actor.display_name ?? actor.name,
          actor.user_id,
          now,
          now,
        );

      const insertStage = this.db.prepare(
        `INSERT INTO test_run_stages (id, run_id, project_id, stage_key, name, stage_order, mode, failure_policy, smoke, inherited, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertExec = this.db.prepare(
        `INSERT INTO test_executions
          (id, run_id, project_id, stage_key, stage_order, case_key, case_order, title, snapshot_json, status, inherited,
           inherited_from_execution_id, attempt, agent_name, host, phase_note, lease_minutes, lease_expires_at,
           last_heartbeat_at, claimed_at, finished_at, result, summary, error_detail, metrics_json, artifact_ids_json,
           checkpoint_results_json, skip_reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      );

      let inheritedCount = 0;
      for (const st of frozenStages) {
        let stageAllInherited = inheritedStageKeys.has(st.stage_key);
        for (const c of st.cases) {
          const inheritFrom = inheritedStageKeys.has(st.stage_key)
            ? inheritMap.get(`${st.stage_key}::${c.case_key}`)
            : undefined;
          if (inheritFrom) {
            inheritedCount += 1;
            // Read-only snapshot result of the parent (its own frozen case snapshot is kept).
            insertExec.run(
              crypto.randomUUID(),
              runId,
              projectId,
              st.stage_key,
              st.stage_order,
              c.case_key,
              c.case_order,
              String(inheritFrom.title),
              String(inheritFrom.snapshot_json),
              String(inheritFrom.status),
              1,
              String(inheritFrom.id),
              Number(inheritFrom.attempt),
              inheritFrom.agent_name === null ? null : String(inheritFrom.agent_name),
              inheritFrom.host === null ? null : String(inheritFrom.host),
              `inherited from ${String(parent?.test_task_id)}`,
              Number(inheritFrom.lease_minutes),
              inheritFrom.claimed_at === null ? null : String(inheritFrom.claimed_at),
              inheritFrom.finished_at === null ? null : String(inheritFrom.finished_at),
              inheritFrom.result === null ? null : String(inheritFrom.result),
              inheritFrom.summary === null ? null : String(inheritFrom.summary),
              inheritFrom.error_detail === null ? null : String(inheritFrom.error_detail),
              inheritFrom.metrics_json === null ? null : String(inheritFrom.metrics_json),
              String(inheritFrom.artifact_ids_json ?? '[]'),
              String(inheritFrom.checkpoint_results_json ?? '[]'),
              now,
              now,
            );
          } else {
            stageAllInherited = false;
            const snap: TestCaseSnapshot = {
              case_key: c.case_key,
              title: c.title,
              feature_tags: c.feature_tags,
              priority: c.priority,
              depends_on: graph.resolved.get(c.case_key) ?? [],
              required_capabilities: c.required_capabilities,
              instructions: c.instructions,
              expected_criteria: c.expected_criteria,
              checkpoints: c.checkpoints,
              smoke: c.smoke,
              derivation_source: c.derivation_source,
              lease_minutes: c.lease_minutes,
            };
            insertExec.run(
              crypto.randomUUID(),
              runId,
              projectId,
              st.stage_key,
              st.stage_order,
              c.case_key,
              c.case_order,
              c.title,
              JSON.stringify(snap),
              'pending',
              0,
              null,
              0,
              null,
              null,
              null,
              c.lease_minutes ?? defaultLease,
              null,
              null,
              null,
              null,
              null,
              null,
              '[]',
              '[]',
              now,
              now,
            );
          }
        }
        insertStage.run(
          crypto.randomUUID(),
          runId,
          projectId,
          st.stage_key,
          st.name,
          st.stage_order,
          st.mode,
          st.failure_policy,
          boolToInt(st.smoke),
          boolToInt(stageAllInherited),
          now,
        );
      }

      recordEvent(this.db, {
        project_id: projectId,
        ...this.actorEvent(actor),
        event_type: 'test_run_created',
        payload: {
          test_task_id: testTaskId,
          run_id: runId,
          root_run_id: rootRunId,
          suite_key: String(suite.suite_key),
          variant_key: derived.variant_key,
          spec_ref: data.spec_ref ?? null,
          scope: derived.scope,
          round,
          rerun_mode: rerunMode,
          parent_test_task_id: parent ? String(parent.test_task_id) : null,
          version: data.artifact.version,
          build_number: data.artifact.build_number ?? null,
          pipeline_id: ensuredPipeline.pipelineId,
          pipeline_key: ensuredPipeline.pipelineKey,
          total_cases: totalCases,
          inherited_cases: inheritedCount,
        },
        created_at: now,
      });

      this.advanceRun(runId, now, actor, pendingPipelineWebhooks);
      return { runId, deduplicated: false };
    });

    this.dispatchPendingPipelineWebhooks(pendingPipelineWebhooks);
    const status = this.buildStatus(this.requireRunRow(txOutcome.runId));
    return txOutcome.deduplicated ? { ...status, deduplicated: true } : status;
  }

  listTestRuns(
    projectId: string,
    filters: { suite_id?: string; status?: string; limit?: number },
    actor: AuthActor,
  ): TestRunDTO[] {
    assertRole(actor, RUN_LIST_ROLES, 'Worker role cannot list test runs; use get_test_run_status with a test_task_id');
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    const where: string[] = ['r.project_id = ?'];
    const params: Array<string | number> = [projectId];
    if (filters.suite_id) {
      where.push('(r.suite_id = ? OR r.suite_key = ?)');
      params.push(filters.suite_id, filters.suite_id);
    }
    if (filters.status) {
      where.push('r.status = ?');
      params.push(filters.status);
    }
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const rows = this.db
      .prepare(
        `SELECT r.*, p.test_task_id AS parent_test_task_id, rt.test_task_id AS root_test_task_id,
                wp.pipeline_key AS pipeline_key
         FROM test_runs r
         LEFT JOIN test_runs p ON p.id = r.parent_run_id
         LEFT JOIN test_runs rt ON rt.id = COALESCE(r.root_run_id, r.id)
         LEFT JOIN workflow_pipelines wp ON wp.id = r.pipeline_id
         WHERE ${where.join(' AND ')} ORDER BY r.seq DESC LIMIT ${limit}`,
      )
      .all(...params) as Row[];
    if (rows.length === 0) return [];

    const runIds = rows.map((r) => String(r.id));
    const placeholders = runIds.map(() => '?').join(',');
    const countRows = this.db
      .prepare(
        `SELECT run_id, status, inherited, COUNT(*) AS cnt
         FROM test_executions
         WHERE run_id IN (${placeholders})
         GROUP BY run_id, status, inherited`,
      )
      .all(...runIds) as Array<{ run_id: string; status: string; inherited: number; cnt: number }>;

    const countsByRunId = new Map<string, TestRunExecutionCounts>();
    for (const rid of runIds) {
      countsByRunId.set(rid, {
        pending: 0,
        running: 0,
        passed: 0,
        warning: 0,
        failed: 0,
        skipped: 0,
        total: 0,
        inherited: 0,
      });
    }
    for (const cr of countRows) {
      const bucket = countsByRunId.get(String(cr.run_id));
      if (!bucket) continue;
      const st = String(cr.status) as TestExecutionStatus;
      const cnt = Number(cr.cnt);
      if (st === 'waiting_for_human') {
        bucket.waiting_for_human = (bucket.waiting_for_human ?? 0) + cnt;
      } else if (st in bucket) {
        bucket[st] += cnt;
      }
      bucket.total += cnt;
      if (intToBool(cr.inherited)) {
        bucket.inherited += cnt;
      }
    }

    const artifactCountRows = this.db
      .prepare(
        `SELECT run_id, COUNT(*) AS cnt
         FROM test_artifacts
         WHERE run_id IN (${placeholders})
         GROUP BY run_id`,
      )
      .all(...runIds) as Array<{ run_id: string; cnt: number }>;
    const artifactCountByRunId = new Map<string, number>();
    for (const rid of runIds) artifactCountByRunId.set(rid, 0);
    for (const ar of artifactCountRows) {
      artifactCountByRunId.set(String(ar.run_id), Number(ar.cnt));
    }

    return rows.map((r) =>
      toTestRunDTO(
        r,
        undefined,
        countsByRunId.get(String(r.id)),
        artifactCountByRunId.get(String(r.id)) ?? 0,
      ),
    );
  }

  /**
   * APM-28: Safely delete any Test Run (queued / running / blocked / passed /
   * passed_with_warnings / with waiting_for_human) in a single atomic transaction.
   *
   * - Strictly admin-only + project-scoped RBAC.
   * - Never deletes dev fix tasks in `tasks`; unbinds `source_test_run_id`,
   *   `source_test_execution_id`, and `source_test_case_key`.
   * - Re-parents direct child runs (`parent_run_id`) and re-roots surviving
   *   lineage runs (`root_run_id`) so `getTestRunLineage` always stays valid.
   * - Clears `inherited_from_execution_id` on surviving runs that inherited
   *   from this run's executions.
   * - Atomically removes `test_artifacts`, `test_executions`, `test_run_stages`,
   *   and `test_runs`, records `test_run_deleted` audit event, then safely unlinks
   *   disk artifact files post-commit (tolerating missing files).
   */
  deleteTestRun(testTaskIdOrId: string, actor: AuthActor): DeleteTestRunResponse {
    assertRole(actor, RUN_DELETE_ROLES, 'Only admin can delete test runs');
    const initial = this.requireRunRow(testTaskIdOrId);
    const projectId = String(initial.project_id);
    assertProjectAccess(actor, projectId);

    const now = nowIso();
    let runId = '';
    let testTaskId = '';
    let previousStatus: TestRunStatus = 'queued';
    let deletedExecutionsCount = 0;
    let artifactStoragePaths: string[] = [];
    let unboundTaskKeys: string[] = [];
    let relinkedChildRunIds: string[] = [];
    let newRootRunId: string | null = null;

    withImmediateTransaction(this.db, () => {
      const run = this.requireRunRow(String(initial.id));
      runId = String(run.id);
      testTaskId = String(run.test_task_id);
      previousStatus = String(run.status) as TestRunStatus;
      const parentRunId = run.parent_run_id === null ? null : String(run.parent_run_id);
      const artifactMeta = parseJson<TestBuildArtifact>(run.artifact_json, {
        version: '',
        commits: [],
      });
      const variantKey =
        run.variant_key === null || run.variant_key === undefined
          ? null
          : String(run.variant_key);

      const execRows = this.db
        .prepare('SELECT id, status FROM test_executions WHERE run_id = ?')
        .all(runId) as Array<{ id: string; status: string }>;
      deletedExecutionsCount = execRows.length;
      const waitingHumanCount = execRows.filter(
        (e) => String(e.status) === 'waiting_for_human',
      ).length;

      const artRows = this.db
        .prepare('SELECT id, storage_path FROM test_artifacts WHERE run_id = ?')
        .all(runId) as Array<{ id: string; storage_path: string }>;
      artifactStoragePaths = artRows.map((a) => String(a.storage_path));

      // 1. Unbind linked dev fix tasks without deleting them
      const boundTasks = this.db
        .prepare(
          `SELECT id, key FROM tasks
           WHERE project_id = ?
             AND (
               source_test_run_id = ?
               OR UPPER(COALESCE(source_test_run_id, '')) = UPPER(?)
               OR source_test_execution_id IN (SELECT id FROM test_executions WHERE run_id = ?)
             )`,
        )
        .all(projectId, runId, testTaskId, runId) as Array<{ id: string; key: string }>;
      unboundTaskKeys = boundTasks.map((t) => String(t.key));
      if (boundTasks.length > 0) {
        this.db
          .prepare(
            `UPDATE tasks
             SET source_test_run_id = NULL,
                 source_test_execution_id = NULL,
                 source_test_case_key = NULL,
                 updated_at = ?
             WHERE project_id = ?
               AND (
                 source_test_run_id = ?
                 OR UPPER(COALESCE(source_test_run_id, '')) = UPPER(?)
                 OR source_test_execution_id IN (SELECT id FROM test_executions WHERE run_id = ?)
               )`,
          )
          .run(now, projectId, runId, testTaskId, runId);
      }

      // 2. Clear inherited_from_execution_id on surviving executions referencing this run
      if (execRows.length > 0) {
        this.db
          .prepare(
            `UPDATE test_executions
             SET inherited_from_execution_id = NULL, updated_at = ?
             WHERE run_id != ?
               AND inherited_from_execution_id IN (SELECT id FROM test_executions WHERE run_id = ?)`,
          )
          .run(now, runId, runId);
      }

      // 3. Re-parent direct children so no test_runs.parent_run_id points to the deleted run
      const childRuns = this.db
        .prepare('SELECT id FROM test_runs WHERE project_id = ? AND parent_run_id = ?')
        .all(projectId, runId) as Array<{ id: string }>;
      relinkedChildRunIds = childRuns.map((c) => String(c.id));
      if (childRuns.length > 0) {
        this.db
          .prepare(
            'UPDATE test_runs SET parent_run_id = ?, updated_at = ? WHERE project_id = ? AND parent_run_id = ?',
          )
          .run(parentRunId, now, projectId, runId);
      }

      // 4. Re-root surviving runs in the same lineage if this run was their root_run_id
      const survivingLineageRuns = this.db
        .prepare(
          `SELECT id FROM test_runs
           WHERE project_id = ? AND root_run_id = ? AND id != ?
           ORDER BY round ASC, seq ASC`,
        )
        .all(projectId, runId, runId) as Array<{ id: string }>;
      if (survivingLineageRuns.length > 0) {
        newRootRunId = String(survivingLineageRuns[0].id);
        this.db
          .prepare(
            'UPDATE test_runs SET root_run_id = ?, updated_at = ? WHERE project_id = ? AND root_run_id = ? AND id != ?',
          )
          .run(newRootRunId, now, projectId, runId, runId);
      }

      // 5. Delete artifacts, executions, stages, and the run itself atomically
      this.db.prepare('DELETE FROM test_artifacts WHERE run_id = ?').run(runId);
      this.db.prepare('DELETE FROM test_executions WHERE run_id = ?').run(runId);
      this.db.prepare('DELETE FROM test_run_stages WHERE run_id = ?').run(runId);
      this.db.prepare('DELETE FROM test_runs WHERE id = ?').run(runId);

      // 6. Record deletion audit event
      recordEvent(this.db, {
        project_id: projectId,
        ...this.actorEvent(actor),
        event_type: 'test_run_deleted',
        payload: {
          run_id: runId,
          test_task_id: testTaskId,
          suite_id: String(run.suite_id),
          suite_key: String(run.suite_key),
          suite_name: String(run.suite_name),
          round: Number(run.round),
          previous_status: previousStatus,
          version: artifactMeta.version,
          variant_key: variantKey,
          deleted_executions_count: deletedExecutionsCount,
          deleted_artifacts_count: artifactStoragePaths.length,
          cleared_waiting_human_count: waitingHumanCount,
          unbound_task_keys: unboundTaskKeys,
          relinked_child_run_ids: relinkedChildRunIds,
          new_root_run_id: newRootRunId,
        },
        created_at: now,
      });
    });

    // 7. Post-commit safe cleanup of physical artifact files (tolerates missing files)
    const rootDir = path.resolve(this.artifactsDir);
    let deletedFilesCount = 0;
    for (const relPath of artifactStoragePaths) {
      try {
        const abs = path.resolve(rootDir, relPath);
        if (!abs.startsWith(`${rootDir}${path.sep}`)) continue;
        if (fs.existsSync(abs)) {
          fs.rmSync(abs, { force: true });
          deletedFilesCount += 1;
        }
      } catch {
        // Ignore filesystem errors during best-effort post-commit cleanup
      }
    }
    try {
      const runDir = path.resolve(rootDir, 'test-runs', projectId, runId);
      const projectRunsDir = path.resolve(rootDir, 'test-runs', projectId);
      if (runDir.startsWith(`${projectRunsDir}${path.sep}`) && fs.existsSync(runDir)) {
        fs.rmdirSync(runDir);
      }
    } catch {
      // Directory non-empty or already removed; safe to ignore
    }

    return {
      deleted: true,
      id: runId,
      test_task_id: testTaskId,
      project_id: projectId,
      previous_status: previousStatus,
      deleted_executions_count: deletedExecutionsCount,
      deleted_artifacts_count: artifactStoragePaths.length,
      deleted_files_count: deletedFilesCount,
      unbound_task_keys: unboundTaskKeys,
      relinked_child_run_ids: relinkedChildRunIds,
      new_root_run_id: newRootRunId,
    };
  }

  /**
   * APM-7 AC-3: Shortcut multi-round rerun inheriting suite_id and root_run_id,
   * auto-incrementing round (parent.round + 1), defaulting rerun_mode="full"
   * and supporting rerun_mode="from_failed" plus new build artifact metadata.
   */
  rerunTestRun(
    target: { parentRunId?: string; projectId?: string },
    input: unknown,
    actor: AuthActor,
  ): TestRunStatusResponse {
    assertRole(actor, RUN_CREATE_ROLES, 'Only admin or orchestrator can rerun test runs');
    const data = parseOrThrow(RerunTestRunSchema, input);
    assertNoSecrets(data, 'test rerun');

    const parentRef = target.parentRunId ?? data.parent_run_id;
    if (!parentRef) {
      throw new HttpError(
        400,
        'PARENT_RUN_REQUIRED',
        '"parent_run_id" is required to start a rerun',
      );
    }

    const parent = this.requireRunRow(parentRef);
    const parentProjectId = String(parent.project_id);
    assertProjectAccess(actor, parentProjectId);
    if (target.projectId && target.projectId !== parentProjectId) {
      throw new HttpError(403, 'PROJECT_SCOPE_DENIED', 'parent_run_id belongs to another project');
    }
    if (
      target.parentRunId &&
      data.parent_run_id &&
      data.parent_run_id !== String(parent.id) &&
      data.parent_run_id.toUpperCase() !== String(parent.test_task_id).toUpperCase()
    ) {
      throw new HttpError(
        400,
        'PARENT_RUN_MISMATCH',
        'Body parent_run_id does not match route testTaskId',
      );
    }

    const parentArtifact = parseJson<TestBuildArtifact>(parent.artifact_json, {
      version: '',
      commits: [],
    });
    const ov = data.artifact;
    const hasOverride =
      ov !== undefined ||
      data.version !== undefined ||
      data.build_number !== undefined ||
      data.channel !== undefined ||
      data.installer_url !== undefined ||
      data.sha256 !== undefined ||
      data.commits !== undefined;

    const rawArtifact = hasOverride
      ? {
          version: ov?.version ?? data.version ?? parentArtifact.version,
          build_number:
            ov?.build_number ??
            data.build_number ??
            (ov === undefined ? parentArtifact.build_number : undefined),
          channel: ov?.channel ?? data.channel ?? parentArtifact.channel,
          installer_url:
            ov?.installer_url ??
            data.installer_url ??
            (ov === undefined ? parentArtifact.installer_url : undefined),
          sha256:
            ov?.sha256 ?? data.sha256 ?? (ov === undefined ? parentArtifact.sha256 : undefined),
          commits:
            ov?.commits ?? data.commits ?? (ov === undefined ? parentArtifact.commits : []),
        }
      : parentArtifact;
    const mergedArtifact = parseOrThrow(TestBuildArtifactSchema, rawArtifact);

    const parentVariantKey =
      parent.variant_key === null || parent.variant_key === undefined
        ? undefined
        : String(parent.variant_key);
    const parentSpecRef =
      parent.spec_ref === null || parent.spec_ref === undefined
        ? undefined
        : String(parent.spec_ref);
    const parentScope = (
      parent.scope === 'delta_plus_smoke' ? 'delta_plus_smoke' : 'full'
    ) as TestVariantScope;

    return this.createTestRun(
      parentProjectId,
      {
        suite_id: String(parent.suite_id),
        parent_run_id: String(parent.id),
        round: data.round ?? Number(parent.round) + 1,
        rerun_mode: data.rerun_mode ?? 'full',
        variant_key: data.variant_key ?? parentVariantKey,
        spec_ref: data.spec_ref ?? parentSpecRef,
        scope: data.scope ?? parentScope,
        artifact: mergedArtifact,
        note: data.note,
        ...(data.pipeline_id !== undefined ? { pipeline_id: data.pipeline_id } : {}),
        ...(data.idempotency_key !== undefined ? { idempotency_key: data.idempotency_key } : {}),
        ...(data.force_new !== undefined ? { force_new: data.force_new } : {}),
        ...(data.allow_concurrent !== undefined ? { allow_concurrent: data.allow_concurrent } : {}),
      },
      actor,
    );
  }

  /**
   * APM-7 AC-2: Manually link an existing fix Ticket to a failed execution
   * (supports multiple parallel failures sharing a single root-cause fix ticket).
   */
  linkTestExecutionTask(
    executionId: string,
    input: unknown,
    actor: AuthActor,
  ): {
    execution: TestExecutionDTO;
    task_key: string;
    linked_task_keys: string[];
    already_linked: boolean;
  } {
    assertRole(
      actor,
      RUN_CREATE_ROLES,
      'Only admin or orchestrator can link fix tasks to test executions',
    );
    const data = parseOrThrow(LinkTestExecutionTaskSchema, input);
    assertNoSecrets(data, 'link test execution task');

    const initialExec = this.requireExecutionRow(executionId);
    const projectId = String(initialExec.project_id);
    assertProjectAccess(actor, projectId);

    return withImmediateTransaction(this.db, () => {
      const now = nowIso();
      const execRow = this.requireExecutionRow(executionId);
      const taskRow = (this.db
        .prepare('SELECT * FROM tasks WHERE UPPER(key) = UPPER(?)')
        .get(data.task_key) ??
        this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(data.task_key)) as
        | Row
        | undefined;
      if (!taskRow) {
        throw new HttpError(404, 'TASK_NOT_FOUND', `Task "${data.task_key}" not found`);
      }
      const taskProjectId = String(taskRow.project_id);
      assertProjectAccess(actor, taskProjectId);
      if (taskProjectId !== projectId) {
        throw new HttpError(
          400,
          'TASK_PROJECT_MISMATCH',
          `Task "${String(taskRow.key)}" belongs to project "${taskProjectId}", not "${projectId}"`,
        );
      }
      if (String(execRow.status) !== 'failed') {
        throw new HttpError(
          409,
          'EXECUTION_NOT_FAILED',
          `Cannot link fix task to execution in status "${String(execRow.status)}" (must be "failed")`,
        );
      }
      if (String(taskRow.status) === 'canceled') {
        throw new HttpError(
          409,
          'TASK_CANCELED',
          `Cannot link canceled task "${String(taskRow.key)}" to failed execution`,
        );
      }

      const canonicalKey = String(taskRow.key);
      const existingKeys = parseJson<string[]>(execRow.linked_task_keys_json, []);
      const alreadyLinked = existingKeys.some(
        (k) => k.toUpperCase() === canonicalKey.toUpperCase(),
      );
      const nextKeys = alreadyLinked ? existingKeys : [...existingKeys, canonicalKey];
      const runRow = this.requireRunRow(String(execRow.run_id));

      if (!alreadyLinked) {
        this.db
          .prepare(
            'UPDATE test_executions SET linked_task_keys_json = ?, updated_at = ? WHERE id = ?',
          )
          .run(JSON.stringify(nextKeys), now, executionId);
      }

      if (
        taskRow.source_test_execution_id === null ||
        taskRow.source_test_execution_id === undefined
      ) {
        this.db
          .prepare(
            `UPDATE tasks
             SET source_test_run_id = COALESCE(source_test_run_id, ?),
                 source_test_execution_id = ?,
                 source_test_case_key = COALESCE(source_test_case_key, ?),
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            String(runRow.id),
            executionId,
            String(execRow.case_key),
            now,
            String(taskRow.id),
          );
      }

      if (runRow.pipeline_id) {
        syncWorkflowPipelineLinkedTasksInTx(
          this.db,
          String(runRow.pipeline_id),
          nextKeys,
          actor,
          now,
        );
      }

      if (!alreadyLinked) {
        recordEvent(this.db, {
          project_id: projectId,
          task_id: String(taskRow.id),
          task_key: canonicalKey,
          ...this.actorEvent(actor),
          event_type: 'test_execution_task_linked',
          payload: {
            test_run_id: String(runRow.id),
            test_task_id: String(runRow.test_task_id),
            execution_id: executionId,
            stage_key: String(execRow.stage_key),
            case_key: String(execRow.case_key),
            linked_task_keys: nextKeys,
            via: 'manual_link',
            note: data.note ?? null,
          },
          created_at: now,
        });
      }

      return {
        execution: toExecutionDTO(
          this.requireExecutionRow(executionId),
          String(runRow.test_task_id),
          Date.parse(now),
        ),
        task_key: canonicalKey,
        linked_task_keys: nextKeys,
        already_linked: alreadyLinked,
      };
    });
  }

  /**
   * APM-7 AC-4: Query version / root_run_id test lineage chaining R1 failures,
   * real-time linked fix ticket statuses, R2/RN reruns, warnings_summary, and
   * release_qualified status.
   */
  getTestRunLineage(
    projectId: string,
    queryInput: unknown,
    actor: AuthActor,
  ): TestRunLineageResponse {
    assertRole(actor, RUN_LIST_ROLES, 'Worker role cannot query test run lineage');
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    const query = parseOrThrow(TestRunLineageQuerySchema, queryInput);

    let rootIds: string[] = [];
    if (query.root_run_id) {
      const target = this.findRunRow(query.root_run_id);
      if (!target) {
        throw new HttpError(
          404,
          'TEST_RUN_NOT_FOUND',
          `Test run "${query.root_run_id}" not found`,
        );
      }
      const targetProjectId = String(target.project_id);
      if (targetProjectId !== projectId) {
        if (!hasProjectAccess(actor, targetProjectId)) {
          throw new HttpError(
            403,
            'PROJECT_SCOPE_DENIED',
            `Actor is not authorized to access project "${targetProjectId}"`,
          );
        }
        throw new HttpError(
          400,
          'TEST_RUN_PROJECT_MISMATCH',
          `Test run "${query.root_run_id}" belongs to project "${targetProjectId}", not "${projectId}"`,
        );
      }
      const resolvedRoot = target.root_run_id ? String(target.root_run_id) : String(target.id);
      rootIds = [resolvedRoot];
    } else if (query.version) {
      const where: string[] = ["r.project_id = ?", "json_extract(r.artifact_json, '$.version') = ?"];
      const params: string[] = [projectId, query.version];
      if (query.suite_id) {
        where.push('(r.suite_id = ? OR r.suite_key = ?)');
        params.push(query.suite_id, query.suite_id);
      }
      const matched = this.db
        .prepare(
          `SELECT COALESCE(r.root_run_id, r.id) AS root_id, MIN(r.seq) AS first_seq
           FROM test_runs r
           WHERE ${where.join(' AND ')}
           GROUP BY COALESCE(r.root_run_id, r.id)
           ORDER BY first_seq ASC`,
        )
        .all(...params) as Array<{ root_id: string }>;
      rootIds = matched.map((m) => String(m.root_id));
    }

    const nowMs = Date.now();
    const taskRows = this.db
      .prepare(
        `SELECT id, key, title, type, priority, status, human_verification, active_run_id,
                source_test_run_id, source_test_execution_id, updated_at, completed_at
         FROM tasks WHERE project_id = ?`,
      )
      .all(projectId) as Row[];
    const taskByKeyUpper = new Map<string, LineageLinkedTaskDTO>();
    const tasksByExecId = new Map<string, string[]>();
    for (const tr of taskRows) {
      const dto: LineageLinkedTaskDTO = {
        id: String(tr.id),
        key: String(tr.key),
        title: String(tr.title),
        type: String(tr.type) as TaskType,
        priority: Number(tr.priority),
        status: String(tr.status) as TaskStatus,
        human_verification: String(tr.human_verification) as HumanVerification,
        active_run_id: tr.active_run_id === null ? null : String(tr.active_run_id),
        updated_at: String(tr.updated_at),
        completed_at: tr.completed_at === null ? null : String(tr.completed_at),
      };
      taskByKeyUpper.set(dto.key.toUpperCase(), dto);
      if (tr.source_test_execution_id) {
        const eid = String(tr.source_test_execution_id);
        const list = tasksByExecId.get(eid) ?? [];
        list.push(dto.key);
        tasksByExecId.set(eid, list);
      }
    }

    const lineages: TestRunLineageChainDTO[] = [];
    for (const rootId of rootIds) {
      const runRows = this.db
        .prepare(
          `SELECT r.*, p.test_task_id AS parent_test_task_id, rt.test_task_id AS root_test_task_id,
                  wp.pipeline_key AS pipeline_key
           FROM test_runs r
           LEFT JOIN test_runs p ON p.id = r.parent_run_id
           LEFT JOIN test_runs rt ON rt.id = COALESCE(r.root_run_id, r.id)
           LEFT JOIN workflow_pipelines wp ON wp.id = r.pipeline_id
           WHERE r.project_id = ? AND (r.root_run_id = ? OR r.id = ?)
           ORDER BY r.round ASC, r.seq ASC`,
        )
        .all(projectId, rootId, rootId) as Row[];
      if (runRows.length === 0) continue;
      if (query.suite_id) {
        const first = runRows[0];
        if (String(first.suite_id) !== query.suite_id && String(first.suite_key) !== query.suite_id) {
          continue;
        }
      }

      const chainTaskMap = new Map<string, LineageLinkedTaskDTO>();
      let unlinkedFailedCount = 0;

      const rounds: TestRunLineageRoundDTO[] = runRows.map((rr) => {
        const st = this.buildStatus(rr);
        const artByExec = new Map<string, string[]>();
        for (const a of st.artifacts) {
          if (a.execution_id) {
            const arr = artByExec.get(a.execution_id) ?? [];
            arr.push(a.download_url);
            artByExec.set(a.execution_id, arr);
          }
        }
        const failedExecutions: TestRunLineageFailedExecutionDTO[] = [];
        for (const stage of st.stages) {
          for (const e of stage.executions) {
            if (e.status !== 'failed') continue;
            const mergedKeys = Array.from(
              new Set([...e.linked_task_keys, ...(tasksByExecId.get(e.id) ?? [])]),
            );
            const linkedTasks = mergedKeys
              .map((k) => taskByKeyUpper.get(k.toUpperCase()))
              .filter((x): x is LineageLinkedTaskDTO => Boolean(x));
            for (const lt of linkedTasks) {
              chainTaskMap.set(lt.key.toUpperCase(), lt);
            }
            if (mergedKeys.length === 0) {
              unlinkedFailedCount += 1;
            }
            const urls = Array.from(
              new Set([
                ...e.artifact_ids.map((id) => `/api/test-artifacts/${id}`),
                ...(artByExec.get(e.id) ?? []),
              ]),
            );
            failedExecutions.push({
              execution_id: e.id,
              stage_key: e.stage_key,
              stage_name: stage.name,
              case_key: e.case_key,
              case_title: e.title,
              summary: e.summary,
              error_detail: e.error_detail,
              artifact_urls: urls,
              linked_task_keys: mergedKeys,
              linked_tasks: linkedTasks,
            });
          }
        }

        return {
          round: st.run.round,
          run: st.run,
          progress: st.progress,
          failed_count: st.progress.counts.failed,
          warning_count: st.warnings_summary.length,
          release_qualified: st.release_qualified,
          failed_executions: failedExecutions,
          warnings_summary: st.warnings_summary,
          post_test_self_check: st.post_test_self_check,
        };
      });

      const firstRun = rounds[0].run;
      const latestRoundNode = rounds[rounds.length - 1];
      const chainLinkedTasks = Array.from(chainTaskMap.values());

      lineages.push({
        root_run_id: firstRun.root_run_id,
        root_test_task_id: firstRun.root_test_task_id,
        suite_id: firstRun.suite_id,
        suite_key: firstRun.suite_key,
        suite_name: firstRun.suite_name,
        total_rounds: rounds.length,
        latest_round: latestRoundNode.round,
        latest_test_task_id: latestRoundNode.run.test_task_id,
        latest_status: latestRoundNode.run.status,
        latest_artifact: latestRoundNode.run.artifact,
        release_qualified: latestRoundNode.release_qualified,
        warnings_summary: latestRoundNode.warnings_summary,
        post_test_self_check: latestRoundNode.post_test_self_check,
        linked_tasks: chainLinkedTasks,
        all_linked_tasks_resolved: chainLinkedTasks.every((t) => t.status === 'done'),
        unlinked_failed_count: unlinkedFailedCount,
        rounds,
      });
    }

    const primary = lineages.length > 0 ? lineages[lineages.length - 1] : null;
    const allTasksMap = new Map<string, LineageLinkedTaskDTO>();
    for (const l of lineages) {
      for (const t of l.linked_tasks) {
        allTasksMap.set(t.key.toUpperCase(), t);
      }
    }

    return {
      generated_at: new Date(nowMs).toISOString(),
      project_id: projectId,
      query: {
        ...(query.root_run_id ? { root_run_id: query.root_run_id } : {}),
        ...(query.version ? { version: query.version } : {}),
        ...(query.suite_id ? { suite_id: query.suite_id } : {}),
      },
      root_run_id: primary?.root_run_id ?? null,
      root_test_task_id: primary?.root_test_task_id ?? null,
      latest_status: primary?.latest_status ?? null,
      release_qualified: lineages.length > 0 && lineages.every((l) => l.release_qualified),
      warnings_summary: lineages.flatMap((l) => l.warnings_summary),
      post_test_self_check: mergePostTestSelfCheckSummaries(
        lineages.map((l) => l.post_test_self_check),
      ),
      linked_tasks: Array.from(allTasksMap.values()),
      rounds: primary?.rounds ?? [],
      lineages,
    };
  }

  getTestRunLineageByRun(testTaskIdOrId: string, actor: AuthActor): TestRunLineageResponse {
    assertRole(actor, RUN_LIST_ROLES, 'Worker role cannot query test run lineage');
    const run = this.requireRunRow(testTaskIdOrId);
    const projectId = String(run.project_id);
    assertProjectAccess(actor, projectId);
    const rootId = run.root_run_id ? String(run.root_run_id) : String(run.id);
    return this.getTestRunLineage(projectId, { root_run_id: rootId }, actor);
  }

  getTestRunStatus(testTaskId: string, actor: AuthActor): TestRunStatusResponse {
    assertRole(actor, RUN_STATUS_ROLES);
    const run = this.requireRunRow(testTaskId);
    assertProjectAccess(actor, String(run.project_id));
    return this.buildStatus(run);
  }

  private buildStatus(runRow: Row): TestRunStatusResponse {
    const nowMs = Date.now();
    const baseRun = toTestRunDTO(runRow);
    const projectRow = this.db
      .prepare('SELECT name FROM projects WHERE id = ?')
      .get(baseRun.project_id) as { name: string } | undefined;
    const projectName = projectRow ? String(projectRow.name) : baseRun.project_id;
    const bundles = this.loadStageBundles(baseRun.id);
    const artifacts = (this.db
      .prepare('SELECT * FROM test_artifacts WHERE run_id = ? ORDER BY created_at ASC')
      .all(baseRun.id) as Row[]).map(toTestArtifactDTO);
    const artifactUrlsByExecId = new Map<string, string[]>();
    const humanArtifactById = new Map<string, HumanExecutionArtifactDTO>();
    const artIdsByExecId = new Map<string, string[]>();
    for (const art of artifacts) {
      humanArtifactById.set(art.id, toHumanExecutionArtifactDTO(art));
      if (art.execution_id) {
        const list = artifactUrlsByExecId.get(art.execution_id) ?? [];
        list.push(art.download_url);
        artifactUrlsByExecId.set(art.execution_id, list);
        const idList = artIdsByExecId.get(art.execution_id) ?? [];
        idList.push(art.id);
        artIdsByExecId.set(art.execution_id, idList);
      }
    }

    const totals: Record<TestExecutionStatus, number> & { inherited: number } = { ...emptyCounts(), inherited: 0 };
    const warnings: TestWarningSummaryItem[] = [];
    const failures: TestRunStatusResponse['failures'] = [];
    const stale: TestExecutionDTO[] = [];
    const waitingHumanExecutions: WaitingHumanExecutionDTO[] = [];
    const runCheckpointStats: TestCheckpointStats = emptyCheckpointStats();
    const runFailedCheckpoints: TestCheckpointIssueDTO[] = [];
    const runWarningCheckpoints: TestCheckpointIssueDTO[] = [];
    let currentStageKey: string | null = null;
    let pendingBlock: TestRunStatusResponse['pending_block'] = null;

    const stages: TestStageProgress[] = bundles.map((b) => {
      const stageName = String(b.stage.name);
      const execs = b.execs.map((e) => toExecutionDTO(e, baseRun.test_task_id, nowMs, stageName));
      const counts: TestStageProgress['counts'] = { ...emptyCounts(), total: execs.length, inherited: 0 };
      for (const e of execs) {
        counts[e.status] += 1;
        totals[e.status] += 1;
        addCheckpointStats(runCheckpointStats, e.checkpoint_stats);
        runFailedCheckpoints.push(...e.failed_checkpoints);
        runWarningCheckpoints.push(...e.warning_checkpoints);
        if (e.inherited) {
          counts.inherited += 1;
          totals.inherited += 1;
        }
        if (e.status === 'waiting_for_human') {
          const waitArtIds =
            e.waiting_artifact_ids.length > 0
              ? Array.from(new Set(e.waiting_artifact_ids))
              : Array.from(
                  new Set([
                    ...e.artifact_ids,
                    ...(artIdsByExecId.get(e.id) ?? []),
                  ]),
                );
          const stageVal: HumanStage = e.human_stage ?? 'awaiting_action';
          waitingHumanExecutions.push({
            project_id: baseRun.project_id,
            project_name: projectName,
            test_task_id: baseRun.test_task_id,
            test_run_id: baseRun.id,
            run_status: baseRun.status,
            suite_name: baseRun.suite_name,
            round: baseRun.round,
            artifact_version: baseRun.artifact.version,
            execution_id: e.id,
            case_key: e.case_key,
            case_title: e.title,
            title: e.title,
            stage_key: e.stage_key,
            stage_name: stageName,
            checkpoint_key: e.waiting_checkpoint_key,
            waiting_checkpoint_key: e.waiting_checkpoint_key,
            human_stage: stageVal,
            human_action_type: e.human_action_type,
            operation_guide: e.operation_guide,
            instruction_for_human: e.instruction_for_human,
            waiting_artifact_ids: waitArtIds,
            artifact_ids: waitArtIds,
            artifact_urls: waitArtIds.map((id) => `/api/test-artifacts/${id}`),
            artifacts: resolveArtifactsForIds(waitArtIds, humanArtifactById),
            human_refresh_count: e.human_refresh_count,
            paused_at: e.paused_at,
            human_started_at: e.human_started_at,
            human_refresh_requested_at: e.human_refresh_requested_at ?? null,
            human_outcome: e.human_outcome,
            human_revoked_at: e.human_revoked_at,
            human_revoked_reason: e.human_revoked_reason,
            remaining_lease_seconds: e.remaining_lease_seconds,
            variant_key: baseRun.variant_key,
            spec_ref: baseRun.spec_ref,
            webhook_status: e.webhook_status ?? null,
            webhook_event_type: e.webhook_event_type ?? null,
            webhook_dispatched_at: e.webhook_dispatched_at ?? null,
            webhook_last_http_status: e.webhook_last_http_status ?? null,
            webhook_last_error: e.webhook_last_error ?? null,
          });
        }
        if (e.status === 'warning') {
          warnings.push({
            execution_id: e.id,
            stage_key: e.stage_key,
            stage_name: stageName,
            case_key: e.case_key,
            title: e.title,
            summary: e.summary,
            skip_reason: e.skip_reason,
            variant_key: baseRun.variant_key,
            spec_ref: baseRun.spec_ref,
            channel: baseRun.artifact.channel ?? null,
            feature_tags: e.snapshot.feature_tags ?? [],
            warning_checkpoints: e.warning_checkpoints.map((wc) => ({
              checkpoint_key: wc.checkpoint_key,
              checkpoint_title: wc.checkpoint_title,
              observed: wc.observed,
              skip_reason: wc.skip_reason ?? null,
              required: wc.required,
            })),
            inherited: e.inherited,
          });
        }
        if (e.status === 'failed') {
          const urls = Array.from(
            new Set([
              ...e.artifact_ids.map((id) => `/api/test-artifacts/${id}`),
              ...(artifactUrlsByExecId.get(e.id) ?? []),
            ]),
          );
          failures.push({
            execution_id: e.id,
            stage_key: e.stage_key,
            case_key: e.case_key,
            title: e.title,
            summary: e.summary,
            error_detail: e.error_detail,
            artifact_urls: urls,
            linked_task_keys: e.linked_task_keys,
          });
        }
        if (e.is_stale) stale.push(e);
      }
      const nonTerminal = counts.pending + counts.running + counts.waiting_for_human;
      let status: TestStageStatus;
      if (counts.failed > 0) {
        status = nonTerminal > 0 && baseRun.status !== 'blocked' ? 'converging_to_block' : 'failed';
      } else if (counts.skipped === counts.total) {
        status = 'skipped';
      } else if (nonTerminal === 0) {
        status = counts.skipped > 0 ? 'skipped' : counts.warning > 0 ? 'passed_with_warnings' : 'passed';
      } else if (
        counts.running > 0 ||
        counts.waiting_for_human > 0 ||
        counts.passed + counts.warning > counts.inherited
      ) {
        status = 'running';
      } else {
        status = 'pending';
      }
      if (currentStageKey === null && (nonTerminal > 0 || counts.failed > 0)) currentStageKey = b.stage_key;
      if (
        pendingBlock === null &&
        baseRun.status !== 'blocked' &&
        counts.failed > 0 &&
        nonTerminal > 0 &&
        b.failure_policy === 'finish_stage_then_block'
      ) {
        pendingBlock = {
          stage_key: b.stage_key,
          failure_policy: b.failure_policy,
          failed_case_keys: execs.filter((e) => e.status === 'failed').map((e) => e.case_key),
          remaining_in_stage: nonTerminal,
        };
      }
      return {
        stage_key: b.stage_key,
        name: stageName,
        stage_order: b.stage_order,
        mode: b.mode,
        failure_policy: b.failure_policy,
        status,
        inherited: b.inherited,
        counts,
        executions: execs,
      };
    });

    const total = stages.reduce((n, s) => n + s.counts.total, 0);
    const run = toTestRunDTO(runRow, warnings, { ...totals, total }, artifacts.length);
    const finished = totals.passed + totals.warning + totals.failed + totals.skipped;
    const postTestSelfCheck = buildPostTestSelfCheckSummary({
      test_task_id: run.test_task_id,
      round: run.round,
      variant_key: run.variant_key,
      spec_ref: run.spec_ref,
      channel: run.artifact.channel ?? null,
      entries: stages.flatMap((st) =>
        st.executions.map((e) => ({
          execution_id: e.id,
          stage_key: e.stage_key,
          stage_name: st.name,
          case_key: e.case_key,
          case_title: e.title,
          status: e.status,
          summary: e.summary,
          skip_reason: e.skip_reason,
          feature_tags: e.snapshot.feature_tags ?? [],
          inherited: e.inherited,
          artifact_urls: Array.from(
            new Set([
              ...e.artifact_ids.map((id) => `/api/test-artifacts/${id}`),
              ...(artifactUrlsByExecId.get(e.id) ?? []),
            ]),
          ),
          warning_checkpoints: e.warning_checkpoints,
        })),
      ),
    });
    return {
      generated_at: new Date(nowMs).toISOString(),
      run,
      release_qualified: run.release_qualified,
      warnings_summary: run.warnings_summary,
      post_test_self_check: postTestSelfCheck,
      checkpoint_stats: runCheckpointStats,
      failed_checkpoints: runFailedCheckpoints,
      warning_checkpoints: runWarningCheckpoints,
      waiting_human_executions: waitingHumanExecutions,
      progress: {
        total,
        finished,
        percent: total === 0 ? 100 : Math.round((finished / total) * 1000) / 10,
        counts: totals,
      },
      current_stage_key: run.status === 'blocked' ? (run.blocked_detail?.stage_key ?? currentStageKey) : currentStageKey,
      stages,
      warnings,
      failures,
      pending_block: pendingBlock,
      blocked: run.status === 'blocked' ? run.blocked_detail : null,
      stale_executions: stale,
      artifacts,
    };
  }

  // =================================================================
  // State machine core
  // =================================================================

  /**
   * Recomputes run status after any execution transition. Must be called inside
   * an IMMEDIATE transaction. Implements the 4 locked business rules:
   * 1. serial failed → block immediately; 2. parallel failed → finish stage then
   * block (or fail_fast); 3. warning never blocks, final passed_with_warnings;
   * 4. inherited (from_failed) executions count as satisfied.
   */
  private advanceRun(
    runId: string,
    now: string,
    actor: AuthActor | null,
    pendingWebhooks?: WorkflowPipelineWebhookPayload[],
  ): void {
    const run = this.db.prepare('SELECT * FROM test_runs WHERE id = ?').get(runId) as Row;
    if (TERMINAL_RUN_STATUSES.has(String(run.status) as TestRunStatus)) return;
    const bundles = this.loadStageBundles(runId);

    for (const b of bundles) {
      if (b.mode === 'parallel') this.skipDependencyFailed(b, now);
      const failed = b.execs.filter((e) => String(e.status) === 'failed');
      const nonTerminal = b.execs.filter((e) => isNonTerminalExec(String(e.status)));
      if (failed.length > 0) {
        if (b.failure_policy !== 'finish_stage_then_block' || nonTerminal.length === 0) {
          this.blockRun(run, b, failed, now, actor, pendingWebhooks);
        }
        return;
      }
      if (nonTerminal.length > 0) return;
    }

    const allExecs = bundles.flatMap((b) => b.execs);
    if (allExecs.length === 0 || !allExecs.every((e) => isSuccessExec(String(e.status)))) {
      return;
    }

    const runArtifact = parseJson<TestBuildArtifact>(run.artifact_json, { version: '', commits: [] });
    const runVariantKey =
      run.variant_key === null || run.variant_key === undefined ? null : String(run.variant_key);
    const runSpecRef =
      run.spec_ref === null || run.spec_ref === undefined ? null : String(run.spec_ref);
    const warningsSummary: TestWarningSummaryItem[] = [];
    for (const b of bundles) {
      const stageName = String(b.stage.name);
      for (const e of b.execs) {
        if (String(e.status) === 'warning') {
          const dto = toExecutionDTO(e, String(run.test_task_id), Date.parse(now), stageName);
          warningsSummary.push({
            execution_id: String(e.id),
            stage_key: b.stage_key,
            stage_name: stageName,
            case_key: String(e.case_key),
            title: String(e.title),
            summary: e.summary === null ? null : String(e.summary),
            skip_reason: dto.skip_reason,
            variant_key: runVariantKey,
            spec_ref: runSpecRef,
            channel: runArtifact.channel ?? null,
            feature_tags: dto.snapshot.feature_tags ?? [],
            warning_checkpoints: dto.warning_checkpoints.map((wc) => ({
              checkpoint_key: wc.checkpoint_key,
              checkpoint_title: wc.checkpoint_title,
              observed: wc.observed,
              skip_reason: wc.skip_reason ?? null,
              required: wc.required,
            })),
            inherited: intToBool(e.inherited),
          });
        }
      }
    }

    const finalStatus: TestRunStatus =
      warningsSummary.length > 0 ? 'passed_with_warnings' : 'passed';
    this.revokeHumanTasksForRun(run, `test_run_terminated:${finalStatus}`, now, actor);
    this.db
      .prepare(
        `UPDATE test_runs
         SET status = ?, release_qualified = 1, warnings_summary_json = ?,
             completed_at = ?, started_at = COALESCE(started_at, ?), updated_at = ?
         WHERE id = ?`,
      )
      .run(finalStatus, JSON.stringify(warningsSummary), now, now, now, runId);
    recordEvent(this.db, {
      project_id: String(run.project_id),
      ...this.actorEvent(actor),
      event_type: 'test_run_completed',
      payload: {
        test_task_id: String(run.test_task_id),
        status: finalStatus,
        release_qualified: true,
        warning_count: warningsSummary.length,
      },
      created_at: now,
    });
    const wh = this.syncRunPipelineInTx(runId, 'completed', actor, now);
    if (wh && pendingWebhooks) pendingWebhooks.push(wh);
  }

  /** In parallel stages, pending cases whose dependency failed/skipped can never run → skipped. */
  private skipDependencyFailed(b: StageBundle, now: string): void {
    const statusByKey = new Map(b.execs.map((e) => [String(e.case_key), String(e.status)]));
    let changed = true;
    while (changed) {
      changed = false;
      for (const e of b.execs) {
        if (String(e.status) !== 'pending') continue;
        const snap = parseJson<TestCaseSnapshot>(e.snapshot_json, {} as TestCaseSnapshot);
        const bad = (snap.depends_on ?? []).find((d) => {
          const st = statusByKey.get(d);
          return st === 'failed' || st === 'skipped';
        });
        if (bad) {
          const reason = `dependency_failed:${bad}`;
          this.db
            .prepare(
              `UPDATE test_executions SET status = 'skipped', skip_reason = ?, finished_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
            )
            .run(reason, now, now, String(e.id));
          e.status = 'skipped';
          e.skip_reason = reason;
          statusByKey.set(String(e.case_key), 'skipped');
          changed = true;
        }
      }
    }
  }

  /**
   * APM-29 AC-6: Atomically expire and revoke ALL active human tasks belonging to a
   * test run when that run terminates (blocked / canceled / passed / passed_with_warnings).
   * Must be called inside an IMMEDIATE transaction.
   */
  private revokeHumanTasksForRun(
    run: Row,
    reason: string,
    now: string,
    actor: AuthActor | null,
  ): { revoked_ids: string[]; skipped_from_waiting: number } {
    const runId = String(run.id);
    const rows = this.db
      .prepare(
        `SELECT * FROM test_executions
         WHERE run_id = ?
           AND (
             status = 'waiting_for_human'
             OR human_stage IN ('awaiting_start', 'starting', 'awaiting_action', 'refresh_requested')
           )`,
      )
      .all(runId) as Row[];

    if (rows.length === 0) {
      return { revoked_ids: [], skipped_from_waiting: 0 };
    }

    const revokedIds: string[] = [];
    let skippedFromWaiting = 0;

    for (const e of rows) {
      const execId = String(e.id);
      const prevStatus = String(e.status);
      const prevStage = resolveEffectiveHumanStage(e);
      if (isNonTerminalExec(prevStatus)) {
        if (prevStatus === 'waiting_for_human') skippedFromWaiting += 1;
        this.db
          .prepare(
            `UPDATE test_executions
             SET status = 'skipped',
                 skip_reason = 'human_task_revoked_run_terminated',
                 finished_at = COALESCE(finished_at, ?),
                 lease_expires_at = NULL,
                 remaining_lease_seconds = NULL,
                 human_stage = 'revoked',
                 human_revoked_at = ?,
                 human_revoked_reason = ?,
                 human_resumed = 0,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(now, now, reason.slice(0, 1000), now, execId);
      } else {
        this.db
          .prepare(
            `UPDATE test_executions
             SET human_stage = 'revoked',
                 human_revoked_at = ?,
                 human_revoked_reason = ?,
                 human_resumed = 0,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(now, reason.slice(0, 1000), now, execId);
      }
      revokedIds.push(execId);
      recordEvent(this.db, {
        project_id: String(e.project_id),
        ...this.actorEvent(actor),
        event_type: 'test_execution_human_revoked',
        payload: {
          test_task_id: String(run.test_task_id),
          execution_id: execId,
          stage_key: String(e.stage_key),
          case_key: String(e.case_key),
          previous_status: prevStatus,
          previous_human_stage: prevStage,
          human_revoked_reason: reason,
        },
        created_at: now,
      });
    }

    return { revoked_ids: revokedIds, skipped_from_waiting: skippedFromWaiting };
  }

  private blockRun(
    run: Row,
    b: StageBundle,
    failed: Row[],
    now: string,
    actor: AuthActor | null,
    pendingWebhooks?: WorkflowPipelineWebhookPayload[],
  ): void {
    const revoked = this.revokeHumanTasksForRun(
      run,
      'test_run_terminated:blocked',
      now,
      actor,
    );
    const skipRes = this.db
      .prepare(
        `UPDATE test_executions SET status = 'skipped', skip_reason = 'pipeline_blocked', finished_at = ?, updated_at = ?
         WHERE run_id = ? AND status = 'pending'`,
      )
      .run(now, now, String(run.id));
    const detail: TestRunBlockedDetail = {
      stage_key: b.stage_key,
      stage_name: String(b.stage.name),
      mode: b.mode,
      failure_policy: b.failure_policy,
      failed_cases: failed.map((e) => ({
        execution_id: String(e.id),
        case_key: String(e.case_key),
        title: String(e.title),
        summary: e.summary === null ? null : String(e.summary),
        error_detail: e.error_detail === null ? null : String(e.error_detail),
      })),
      skipped_execution_count: Number(skipRes.changes) + revoked.skipped_from_waiting,
      blocked_at: now,
    };
    const reason = `Stage "${b.stage_key}" (${b.mode}/${b.failure_policy}) failed: ${detail.failed_cases
      .map((f) => f.case_key)
      .join(', ')}`;
    this.db
      .prepare(
        `UPDATE test_runs SET status = 'blocked', release_qualified = 0, blocked_reason = ?, blocked_detail_json = ?, completed_at = ?,
           started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`,
      )
      .run(reason.slice(0, 2000), JSON.stringify(detail), now, now, now, String(run.id));
    recordEvent(this.db, {
      project_id: String(run.project_id),
      ...this.actorEvent(actor),
      event_type: 'test_run_blocked',
      payload: {
        test_task_id: String(run.test_task_id),
        stage_key: b.stage_key,
        failure_policy: b.failure_policy,
        failed_case_keys: detail.failed_cases.map((f) => f.case_key),
        skipped_execution_count: detail.skipped_execution_count,
        revoked_human_execution_ids: revoked.revoked_ids,
      },
      created_at: now,
    });
    const wh = this.syncRunPipelineInTx(String(run.id), 'blocked', actor, now);
    if (wh && pendingWebhooks) pendingWebhooks.push(wh);
  }

  private cancelTestRunInTx(
    run: Row,
    reason: string,
    now: string,
    actor: AuthActor,
    revokePrefix = 'test_run_terminated:canceled:',
  ): { revoked_human_execution_ids: string[]; skipped_execution_count: number } {
    const runId = String(run.id);
    const revokeReason = `${revokePrefix}${reason}`.slice(0, 1000);
    const revoked = this.revokeHumanTasksForRun(run, revokeReason, now, actor);

    const skipRes = this.db
      .prepare(
        `UPDATE test_executions
         SET status = 'skipped',
             skip_reason = 'run_canceled',
             lease_expires_at = NULL,
             remaining_lease_seconds = NULL,
             finished_at = COALESCE(finished_at, ?),
             updated_at = ?
         WHERE run_id = ? AND status IN ('pending', 'running')`,
      )
      .run(now, now, runId);

    const skippedTotal = Number(skipRes.changes) + revoked.skipped_from_waiting;
    this.db
      .prepare(
        `UPDATE test_runs
         SET status = 'canceled',
             release_qualified = 0,
             blocked_reason = ?,
             completed_at = ?,
             started_at = COALESCE(started_at, ?),
             updated_at = ?
         WHERE id = ?`,
      )
      .run(reason.slice(0, 2000), now, now, now, runId);

    recordEvent(this.db, {
      project_id: String(run.project_id),
      ...this.actorEvent(actor),
      event_type: 'test_run_canceled',
      payload: {
        test_task_id: String(run.test_task_id),
        reason,
        revoked_human_execution_ids: revoked.revoked_ids,
        skipped_execution_count: skippedTotal,
      },
      created_at: now,
    });

    this.syncRunPipelineInTx(runId, 'canceled', actor, now, { cancelReason: reason });

    return {
      revoked_human_execution_ids: revoked.revoked_ids,
      skipped_execution_count: skippedTotal,
    };
  }

  /**
   * Cascade-skip any pending executions in a run whose depends_on references a failed/skipped case.
   * Must be called inside an IMMEDIATE transaction.
   */
  private skipDependencyCascadesInTx(runId: string, now: string): number {
    const bundles = this.loadStageBundles(runId);
    const statusByKey = new Map<string, string>();
    for (const b of bundles) {
      for (const e of b.execs) {
        statusByKey.set(String(e.case_key), String(e.status));
      }
    }
    let skipped = 0;
    let changed = true;
    while (changed) {
      changed = false;
      for (const b of bundles) {
        for (const e of b.execs) {
          if (String(e.status) !== 'pending') continue;
          const snap = parseJson<TestCaseSnapshot>(e.snapshot_json, {} as TestCaseSnapshot);
          const bad = (snap.depends_on ?? []).find((d) => {
            const st = statusByKey.get(d);
            return st === 'failed' || st === 'skipped';
          });
          if (bad) {
            const reason = `dependency_skipped:${bad}`;
            this.db
              .prepare(
                `UPDATE test_executions
                 SET status = 'skipped', skip_reason = ?, finished_at = ?, updated_at = ?
                 WHERE id = ? AND status = 'pending'`,
              )
              .run(reason, now, now, String(e.id));
            e.status = 'skipped';
            e.skip_reason = reason;
            statusByKey.set(String(e.case_key), 'skipped');
            skipped += 1;
            changed = true;
          }
        }
      }
    }
    return skipped;
  }

  /**
   * APM-29 AC-6: Explicitly terminate/cancel an active test run and atomically
   * revoke all waiting human tasks belonging to it.
   */
  cancelTestRun(
    testTaskId: string,
    input: unknown,
    actor: AuthActor,
  ): {
    run: TestRunDTO;
    revoked_human_execution_ids: string[];
    skipped_execution_count: number;
    status: TestRunStatusResponse;
  } {
    assertRole(actor, RECOVER_ROLES, 'Only admin or orchestrator can cancel a test run');
    const data = parseOrThrow(CancelTestRunSchema, input ?? {});
    assertNoSecrets(data, 'cancel test run');
    const initial = this.requireRunRow(testTaskId);
    assertProjectAccess(actor, String(initial.project_id));
    const runId = String(initial.id);

    const txResult = withImmediateTransaction(this.db, () => {
      const now = nowIso();
      const run = this.requireRunRow(runId);
      const currentStatus = String(run.status) as TestRunStatus;
      if (TERMINAL_RUN_STATUSES.has(currentStatus)) {
        throw new HttpError(
          409,
          'TEST_RUN_TERMINATED',
          `Test run ${String(run.test_task_id)} is already in terminal status "${currentStatus}"`,
        );
      }

      return this.cancelTestRunInTx(run, data.reason, now, actor);
    });

    const freshRun = this.requireRunRow(runId);
    const status = this.buildStatus(freshRun);
    return {
      run: status.run,
      revoked_human_execution_ids: txResult.revoked_human_execution_ids,
      skipped_execution_count: txResult.skipped_execution_count,
      status,
    };
  }

  /**
   * Recovers running executions whose lease expired (optionally restricted to one
   * run). Not-blocked runs: requeue to pending (or fail once MAX attempts reached).
   * Blocked/terminal runs: skip (`lease_expired_after_block`). Call inside a tx.
   */
  private recoverExpiredInTx(
    filter: { run_id?: string; execution_id?: string },
    now: string,
    actor: AuthActor | null,
    options: {
      force?: boolean;
      action?: 'requeue' | 'fail';
      reason?: string;
      pendingWebhooks?: WorkflowPipelineWebhookPayload[];
    } = {},
  ): TestExecutionDTO[] {
    const where: string[] = ["status = 'running'"];
    const params: string[] = [];
    if (!options.force) {
      where.push('lease_expires_at < ?');
      params.push(now);
    }
    if (filter.run_id) {
      where.push('run_id = ?');
      params.push(filter.run_id);
    }
    if (filter.execution_id) {
      where.push('id = ?');
      params.push(filter.execution_id);
    }
    const rows = this.db
      .prepare(`SELECT * FROM test_executions WHERE ${where.join(' AND ')}`)
      .all(...params) as Row[];
    const touchedRuns = new Set<string>();
    const recovered: string[] = [];
    for (const e of rows) {
      const run = this.db.prepare('SELECT * FROM test_runs WHERE id = ?').get(String(e.run_id)) as
        | Row
        | undefined;
      if (!run) continue;
      const runTerminal = TERMINAL_RUN_STATUSES.has(String(run.status) as TestRunStatus);
      const attempt = Number(e.attempt);
      const reason = options.reason ?? 'lease expired';
      let outcome: 'requeued' | 'failed' | 'skipped';
      if (runTerminal) {
        outcome = 'skipped';
        this.db
          .prepare(
            `UPDATE test_executions SET status = 'skipped', skip_reason = 'lease_expired_after_block', finished_at = ?, updated_at = ? WHERE id = ?`,
          )
          .run(now, now, String(e.id));
      } else if (options.action === 'fail' || attempt >= MAX_TEST_EXECUTION_ATTEMPTS) {
        outcome = 'failed';
        this.db
          .prepare(
            `UPDATE test_executions SET status = 'failed', result = 'failed', summary = ?, error_detail = ?, finished_at = ?, updated_at = ? WHERE id = ?`,
          )
          .run(
            `Recovered as failed: ${reason}`.slice(0, 10000),
            `lease_expires_at=${String(e.lease_expires_at)} attempt=${attempt}/${MAX_TEST_EXECUTION_ATTEMPTS} agent=${String(e.agent_name)}`,
            now,
            now,
            String(e.id),
          );
      } else {
        outcome = 'requeued';
        this.db
          .prepare(
            `UPDATE test_executions SET status = 'pending', agent_name = NULL, host = NULL, lease_expires_at = NULL,
               last_heartbeat_at = NULL, claimed_at = NULL, phase_note = ?, updated_at = ? WHERE id = ?`,
          )
          .run(`requeued after ${reason} (attempt ${attempt})`.slice(0, 1000), now, String(e.id));
      }
      recordEvent(this.db, {
        project_id: String(e.project_id),
        ...this.actorEvent(actor),
        event_type: 'test_execution_recovered',
        payload: {
          test_task_id: String(run.test_task_id),
          execution_id: String(e.id),
          case_key: String(e.case_key),
          previous_agent: e.agent_name === null ? null : String(e.agent_name),
          lease_expires_at: e.lease_expires_at === null ? null : String(e.lease_expires_at),
          attempt,
          outcome,
          reason,
        },
        created_at: now,
      });
      touchedRuns.add(String(e.run_id));
      recovered.push(String(e.id));
    }
    for (const runId of touchedRuns) this.advanceRun(runId, now, actor, options.pendingWebhooks);
    const nowMs = Date.parse(now);
    return recovered.map((id) => {
      const row = this.requireExecutionRow(id);
      const run = this.db.prepare('SELECT test_task_id FROM test_runs WHERE id = ?').get(String(row.run_id)) as Row;
      return toExecutionDTO(row, String(run.test_task_id), nowMs);
    });
  }

  /** Periodic sweeper hook (server timer). Returns recovered execution ids. */
  sweepExpiredExecutions(): string[] {
    const now = nowIso();
    const pendingWebhooks: WorkflowPipelineWebhookPayload[] = [];
    const ids = withImmediateTransaction(this.db, () =>
      this.recoverExpiredInTx({}, now, null, { pendingWebhooks }),
    ).map((e) => e.id);
    this.dispatchPendingPipelineWebhooks(pendingWebhooks);
    return ids;
  }

  // =================================================================
  // Agent protocol: claim / heartbeat / report
  // =================================================================

  claimNextTestCase(testTaskId: string, input: unknown, actor: AuthActor): ClaimTestCaseResponse {
    assertRole(actor, AGENT_ROLES, 'Role is not permitted to claim test cases');
    const data = parseOrThrow(ClaimTestCaseSchema, input);
    assertNoSecrets(data, 'test claim');
    const initial = this.requireRunRow(testTaskId);
    assertProjectAccess(actor, String(initial.project_id));
    const runId = String(initial.id);
    const caps = data.capabilities ? new Set(data.capabilities) : null;

    const pendingWebhooks: WorkflowPipelineWebhookPayload[] = [];

    const result = withImmediateTransaction(this.db, (): ClaimTestCaseResponse => {
      assertAndonNotActive(this.db, String(initial.project_id));
      const now = nowIso();
      const nowMs = Date.parse(now);
      this.recoverExpiredInTx({ run_id: runId }, now, null, { pendingWebhooks });
      this.advanceRun(runId, now, actor, pendingWebhooks);
      const run = this.requireRunRow(runId);
      const runDto = toTestRunDTO(run);
      const base = { test_task_id: runDto.test_task_id, run_status: runDto.status };

      if (runDto.status === 'blocked') {
        return {
          ...base,
          status: 'pipeline_blocked',
          reason: 'run_blocked',
          message: runDto.blocked_reason ?? 'Test run is blocked',
          blocked: runDto.blocked_detail,
        };
      }
      if (runDto.status === 'canceled') {
        return {
          ...base,
          status: 'pipeline_blocked',
          reason: 'run_canceled',
          message: runDto.blocked_reason ?? 'Test run was canceled',
          blocked: null,
        };
      }
      if (runDto.status === 'passed' || runDto.status === 'passed_with_warnings') {
        return { ...base, status: 'run_completed', reason: runDto.status, message: `Test run finished: ${runDto.status}` };
      }

      const bundles = this.loadStageBundles(runId);
      const statusByKey = new Map<string, string>();
      for (const b of bundles) for (const e of b.execs) statusByKey.set(String(e.case_key), String(e.status));
      const snapOf = (e: Row) => parseJson<TestCaseSnapshot>(e.snapshot_json, {} as TestCaseSnapshot);
      const unsatisfied = (e: Row): string[] =>
        (snapOf(e).depends_on ?? []).filter((d) => statusByKey.has(d) && !isSuccessExec(statusByKey.get(d) as string));
      const capsOk = (e: Row): boolean =>
        caps === null || (snapOf(e).required_capabilities ?? []).every((c) => caps.has(c));
      const waitEntry = (e: Row, reason: string) => ({
        case_key: String(e.case_key),
        status: String(e.status) as TestExecutionStatus,
        reason,
      });

      let pick: Row | null = null;
      let wait: { reason: string; message: string; waiting_on: ClaimTestCaseResponse['waiting_on'] } | null = null;

      for (const b of bundles) {
        const nonTerminal = b.execs.filter((e) => isNonTerminalExec(String(e.status)));
        const hasFailed = b.execs.some((e) => String(e.status) === 'failed');
        if (nonTerminal.length === 0 && !hasFailed) continue;
        const pending = b.execs.filter((e) => String(e.status) === 'pending');
        const running = b.execs.filter((e) => String(e.status) === 'running');
        const waitingHuman = b.execs.filter((e) => String(e.status) === 'waiting_for_human');
        const activeInStage = [...running, ...waitingHuman];
        if (b.mode === 'serial') {
          if (activeInStage.length > 0) {
            const isHumanWait = waitingHuman.length > 0;
            wait = {
              reason: isHumanWait ? 'waiting_for_human' : 'serial_in_progress',
              message: isHumanWait
                ? `Serial stage "${b.stage_key}" is waiting for human action on "${String(waitingHuman[0].case_key)}"; next case unlocks after it resumes and completes`
                : `Serial stage "${b.stage_key}" is executing "${String(running[0].case_key)}"; next case unlocks after it passes`,
              waiting_on: activeInStage.map((e) => waitEntry(e, String(e.status))),
            };
          } else if (pending.length > 0) {
            const next = pending[0];
            const unsat = unsatisfied(next);
            if (unsat.length > 0) {
              wait = {
                reason: 'depends_on_pending',
                message: `Case "${String(next.case_key)}" waits for dependencies: ${unsat.join(', ')}`,
                waiting_on: unsat.map((k) => ({ case_key: k, status: statusByKey.get(k) as TestExecutionStatus, reason: 'dependency' })),
              };
            } else if (!capsOk(next)) {
              wait = {
                reason: 'capability_mismatch',
                message: `Next serial case "${String(next.case_key)}" requires capabilities [${snapOf(next).required_capabilities.join(', ')}]`,
                waiting_on: [waitEntry(next, 'capability_mismatch')],
              };
            } else {
              pick = next;
            }
          }
        } else {
          const candidates = [...pending].sort(
            (x, y) =>
              Number(snapOf(x).priority ?? 2) - Number(snapOf(y).priority ?? 2) ||
              Number(x.case_order) - Number(y.case_order) ||
              String(x.case_key).localeCompare(String(y.case_key)),
          );
          const depWait: Row[] = [];
          const capWait: Row[] = [];
          for (const e of candidates) {
            if (unsatisfied(e).length > 0) {
              depWait.push(e);
              continue;
            }
            if (!capsOk(e)) {
              capWait.push(e);
              continue;
            }
            pick = e;
            break;
          }
          if (!pick) {
            if (depWait.length > 0) {
              wait = {
                reason: 'depends_on_pending',
                message: `Parallel stage "${b.stage_key}": remaining cases wait for in-stage dependencies`,
                waiting_on: depWait.map((e) => waitEntry(e, `depends_on:${unsatisfied(e).join(',')}`)),
              };
            } else if (capWait.length > 0) {
              wait = {
                reason: 'capability_mismatch',
                message: `Parallel stage "${b.stage_key}": remaining cases need capabilities this agent lacks`,
                waiting_on: capWait.map((e) => waitEntry(e, 'capability_mismatch')),
              };
            } else {
              const onlyHumanWait = running.length === 0 && waitingHuman.length > 0;
              wait = {
                reason: hasFailed
                  ? 'stage_converging_to_block'
                  : onlyHumanWait
                    ? 'waiting_for_human'
                    : 'parallel_stage_converging',
                message: hasFailed
                  ? `Parallel stage "${b.stage_key}" has failures; waiting for active cases to finish before blocking`
                  : onlyHumanWait
                    ? `Parallel stage "${b.stage_key}" is waiting for human action on ${waitingHuman.map((e) => String(e.case_key)).join(', ')}`
                    : `Parallel stage "${b.stage_key}" is converging; next stage unlocks when all active cases finish`,
                waiting_on: activeInStage.map((e) => waitEntry(e, String(e.status))),
              };
            }
          }
        }
        break;
      }

      if (!pick) {
        return {
          ...base,
          status: 'wait_dependencies',
          reason: wait?.reason ?? 'no_claimable_case',
          message: wait?.message ?? 'No claimable case right now',
          waiting_on: wait?.waiting_on ?? [],
        };
      }

      const snap = snapOf(pick);
      const leaseMinutes = data.lease_minutes ?? Number(pick.lease_minutes);
      const leaseExpiresAt = addMinutes(now, leaseMinutes);
      const upd = this.db
        .prepare(
          `UPDATE test_executions SET status = 'running', attempt = attempt + 1, agent_name = ?, host = ?, phase_note = NULL,
             lease_minutes = ?, lease_expires_at = ?, last_heartbeat_at = ?, claimed_at = ?, updated_at = ?
           WHERE id = ? AND status = 'pending'`,
        )
        .run(data.agent_name, data.host, leaseMinutes, leaseExpiresAt, now, now, now, String(pick.id));
      if (Number(upd.changes) !== 1) {
        throw new HttpError(409, 'CLAIM_CONFLICT', `Execution ${String(pick.id)} was claimed concurrently`);
      }
      if (runDto.status === 'queued') {
        this.db
          .prepare(`UPDATE test_runs SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`)
          .run(now, now, runId);
      } else {
        this.db.prepare('UPDATE test_runs SET updated_at = ? WHERE id = ?').run(now, runId);
      }
      recordEvent(this.db, {
        project_id: String(run.project_id),
        ...this.actorEvent(actor),
        event_type: 'test_execution_claimed',
        payload: {
          test_task_id: runDto.test_task_id,
          execution_id: String(pick.id),
          stage_key: String(pick.stage_key),
          case_key: String(pick.case_key),
          agent_name: data.agent_name,
          host: data.host,
          attempt: Number(pick.attempt) + 1,
          lease_expires_at: leaseExpiresAt,
        },
        created_at: now,
      });
      this.syncRunPipelineInTx(runId, 'claimed', actor, now);
      const execution = toExecutionDTO(this.requireExecutionRow(String(pick.id)), runDto.test_task_id, nowMs);
      return {
        test_task_id: runDto.test_task_id,
        run_status: 'running',
        status: 'assigned',
        message: `Assigned "${snap.case_key}" (${String(pick.stage_key)}) to ${data.agent_name}`,
        execution,
        artifact: runDto.artifact,
      };
    });
    this.dispatchPendingPipelineWebhooks(pendingWebhooks);
    return result;
  }

  heartbeatTestExecution(
    executionId: string,
    input: unknown,
    actor: AuthActor,
  ): { execution: TestExecutionDTO; run_status: TestRunStatus; should_abort: boolean } {
    assertRole(actor, AGENT_ROLES, 'Role is not permitted to heartbeat test executions');
    const data = parseOrThrow(HeartbeatTestExecutionSchema, input);
    assertNoSecrets(data, 'test heartbeat');
    const initial = this.requireExecutionRow(executionId);
    assertProjectAccess(actor, String(initial.project_id));
    return withImmediateTransaction(this.db, () => {
      const now = nowIso();
      const e = this.requireExecutionRow(executionId);
      if (String(e.status) !== 'running') {
        throw new HttpError(
          409,
          'EXECUTION_NOT_RUNNING',
          `Cannot heartbeat execution ${executionId} in status "${String(e.status)}"`,
        );
      }
      const extend = data.extend_minutes ?? Number(e.lease_minutes);
      const newLease = addMinutes(now, extend);
      this.db
        .prepare(
          `UPDATE test_executions SET phase_note = ?, last_heartbeat_at = ?, lease_expires_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(data.phase_note ?? (e.phase_note === null ? null : String(e.phase_note)), now, newLease, now, executionId);
      const run = this.db.prepare('SELECT * FROM test_runs WHERE id = ?').get(String(e.run_id)) as
        | Row
        | undefined;
      if (!run) {
        throw new HttpError(404, 'TEST_RUN_NOT_FOUND', `Test run "${String(e.run_id)}" not found`);
      }
      recordEvent(this.db, {
        project_id: String(e.project_id),
        ...this.actorEvent(actor),
        event_type: 'test_execution_heartbeat',
        payload: {
          test_task_id: String(run.test_task_id),
          execution_id: executionId,
          phase_note: data.phase_note ?? null,
          lease_expires_at: newLease,
        },
        created_at: now,
      });
      this.syncRunPipelineInTx(String(e.run_id), 'heartbeat', actor, now);
      const runStatus = String(run.status) as TestRunStatus;
      return {
        execution: toExecutionDTO(this.requireExecutionRow(executionId), String(run.test_task_id), Date.parse(now)),
        run_status: runStatus,
        should_abort: runStatus === 'blocked' || runStatus === 'canceled',
      };
    });
  }

  getTestExecution(
    executionId: string,
    actor: AuthActor,
  ): {
    execution: TestExecutionDTO;
    run_status: TestRunStatus;
    artifacts: HumanExecutionArtifactDTO[];
  } {
    assertRole(actor, RUN_STATUS_ROLES);
    const e = this.requireExecutionRow(executionId);
    assertProjectAccess(actor, String(e.project_id));
    const run = this.requireRunRow(String(e.run_id));
    const stageRow = this.db
      .prepare('SELECT name FROM test_run_stages WHERE run_id = ? AND stage_key = ?')
      .get(String(run.id), String(e.stage_key)) as { name: string } | undefined;
    const dto = toExecutionDTO(e, String(run.test_task_id), Date.now(), stageRow?.name);
    const { byId, idsByExecId } = loadHumanArtifactMetadata(
      this.db,
      [dto.id],
      [...dto.waiting_artifact_ids, ...dto.artifact_ids],
    );
    const orderedIds = Array.from(
      new Set([
        ...dto.waiting_artifact_ids,
        ...dto.artifact_ids,
        ...(idsByExecId.get(dto.id) ?? []),
      ]),
    );
    const artifacts = resolveArtifactsForIds(orderedIds, byId);
    dto.artifacts = artifacts;
    return {
      execution: dto,
      run_status: String(run.status) as TestRunStatus,
      artifacts,
    };
  }

  /**
   * APM-13 AC-4 & APM-29 AC-1/2/6: Pause a running execution in `waiting_for_human` state,
   * or allow the Worker to push fresh screenshots / guide and transition `starting` /
   * `refresh_requested` -> `awaiting_action`. Rejects terminated runs and revoked tasks with 409.
   */
  pauseTestExecutionForHuman(
    executionId: string,
    input: unknown,
    actor: AuthActor,
  ): { execution: TestExecutionDTO; run_status: TestRunStatus } {
    assertRole(actor, AGENT_ROLES, 'Role is not permitted to pause test executions for human action');
    // APM-38 AC-1: Enforce strict 422 admission gate BEFORE Zod parsing so forbidden
    // human_action_type (e.g. `device_verify`, `custom`) always returns 422 with clear guidance.
    assertNoForbiddenHumanActionInRawPayload(input, 'pause_test_execution_for_human');
    const data = parseOrThrow(PauseTestExecutionForHumanSchema, input);
    assertNoSecrets(data, 'pause test execution for human');
    assertNoForbiddenManualVerificationText(
      [data.instruction_for_human, data.operation_guide],
      'pause_test_execution_for_human',
    );
    const initial = this.requireExecutionRow(executionId);
    assertProjectAccess(actor, String(initial.project_id));

    return withImmediateTransaction(this.db, () => {
      const now = nowIso();
      const nowMs = Date.parse(now);
      const e = this.requireExecutionRow(executionId);
      const runId = String(e.run_id);
      const run = this.requireRunRow(runId);
      const runStatus = String(run.status) as TestRunStatus;

      if (resolveEffectiveHumanStage(e) === 'revoked') {
        throw new HttpError(
          409,
          'HUMAN_TASK_REVOKED',
          `Human task for execution ${executionId} has been expired/revoked and cannot be paused or updated`,
        );
      }
      if (TERMINAL_RUN_STATUSES.has(runStatus)) {
        throw new HttpError(
          409,
          'TEST_RUN_TERMINATED',
          `Cannot pause or update human task because test run ${String(run.test_task_id)} is already terminated ("${runStatus}")`,
        );
      }

      const currentStatus = String(e.status);
      const isAlreadyWaiting = currentStatus === 'waiting_for_human';
      if (currentStatus !== 'running' && !isAlreadyWaiting) {
        throw new HttpError(
          409,
          'EXECUTION_NOT_RUNNING',
          `Cannot pause execution ${executionId} for human in status "${currentStatus}" (must be "running" or "waiting_for_human")`,
        );
      }

      const snap = parseJson<TestCaseSnapshot>(e.snapshot_json, {} as TestCaseSnapshot);
      const frozenCps = Array.isArray(snap.checkpoints) ? snap.checkpoints : [];
      const effectiveCheckpointKey =
        data.checkpoint_key !== undefined
          ? data.checkpoint_key
          : isAlreadyWaiting && e.waiting_checkpoint_key !== null && e.waiting_checkpoint_key !== undefined
            ? String(e.waiting_checkpoint_key)
            : null;
      if (effectiveCheckpointKey && frozenCps.length > 0) {
        const cp = frozenCps.find((c) => c.checkpoint_key === effectiveCheckpointKey);
        if (!cp || cp.applicable === false) {
          throw new HttpError(
            422,
            'CHECKPOINT_INVALID_KEY',
            `Checkpoint "${effectiveCheckpointKey}" is unknown or not applicable for this execution`,
            { checkpoint_key: effectiveCheckpointKey },
          );
        }
      }

      const artifactIds = Array.from(new Set(data.artifact_ids ?? []));
      if (artifactIds.length > 0) {
        const placeholders = artifactIds.map(() => '?').join(',');
        const rows = this.db
          .prepare(`SELECT id, run_id, execution_id FROM test_artifacts WHERE id IN (${placeholders})`)
          .all(...artifactIds) as Row[];
        const valid = new Set(
          rows
            .filter(
              (r) =>
                String(r.run_id) === runId &&
                (r.execution_id === null || String(r.execution_id) === executionId),
            )
            .map((r) => String(r.id)),
        );
        const invalid = artifactIds.filter((id) => !valid.has(id));
        if (invalid.length > 0) {
          throw new HttpError(400, 'INVALID_ARTIFACT_IDS', `Unknown or foreign artifact ids: ${invalid.join(', ')}`, {
            invalid,
          });
        }
        this.db
          .prepare(`UPDATE test_artifacts SET execution_id = ? WHERE id IN (${placeholders})`)
          .run(executionId, ...artifactIds);
      }

      const nextHumanStage: HumanStage = data.human_stage ?? 'awaiting_action';
      const nextOperationGuide =
        data.operation_guide !== undefined
          ? data.operation_guide
          : isAlreadyWaiting && e.operation_guide !== null && e.operation_guide !== undefined
            ? String(e.operation_guide)
            : null;
      const nextActionType =
        data.human_action_type !== undefined
          ? data.human_action_type
          : isAlreadyWaiting && e.human_action_type !== null && e.human_action_type !== undefined
            ? String(e.human_action_type)
            : null;
      // APM-38 AC-1: Even when updating an already-waiting legacy execution, refuse keeping
      // forbidden legacy action types (device_verify / custom) active in the queue.
      if (nextActionType !== null) {
        assertActiveHumanActionTypeAllowed(nextActionType, 'pause_test_execution_for_human');
      }

      if (isAlreadyWaiting) {
        const existingWaitArtifacts = parseJson<string[]>(e.waiting_artifact_ids_json, []);
        const nextWaitArtifacts =
          artifactIds.length > 0 ? artifactIds : existingWaitArtifacts;
        this.db
          .prepare(
            `UPDATE test_executions
             SET waiting_checkpoint_key = ?,
                 instruction_for_human = ?,
                 waiting_artifact_ids_json = ?,
                 human_stage = ?,
                 operation_guide = ?,
                 human_action_type = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'waiting_for_human'`,
          )
          .run(
            effectiveCheckpointKey,
            data.instruction_for_human,
            JSON.stringify(nextWaitArtifacts),
            nextHumanStage,
            nextOperationGuide,
            nextActionType,
            now,
            executionId,
          );
      } else {
        const remainingSeconds =
          e.lease_expires_at !== null && e.lease_expires_at !== undefined
            ? Math.max(0, Math.floor((Date.parse(String(e.lease_expires_at)) - nowMs) / 1000))
            : Number(e.lease_minutes ?? 30) * 60;

        this.db
          .prepare(
            `UPDATE test_executions
             SET status = 'waiting_for_human',
                 paused_at = ?,
                 remaining_lease_seconds = ?,
                 lease_expires_at = NULL,
                 waiting_checkpoint_key = ?,
                 instruction_for_human = ?,
                 waiting_artifact_ids_json = ?,
                 human_stage = ?,
                 operation_guide = ?,
                 human_action_type = ?,
                 human_refresh_count = 0,
                 human_started_at = NULL,
                 human_refresh_requested_at = NULL,
                 human_outcome = NULL,
                 human_revoked_at = NULL,
                 human_revoked_reason = NULL,
                 human_queue_dismissed_at = NULL,
                 human_queue_dismissed_reason = NULL,
                 human_queue_dismissed_by = NULL,
                 human_resumed = 0,
                 webhook_status = NULL,
                 webhook_event_type = NULL,
                 webhook_event_id = NULL,
                 webhook_dispatched_at = NULL,
                 webhook_last_http_status = NULL,
                 webhook_last_error = NULL,
                 updated_at = ?
             WHERE id = ? AND status = 'running'`,
          )
          .run(
            now,
            remainingSeconds,
            effectiveCheckpointKey,
            data.instruction_for_human,
            JSON.stringify(artifactIds),
            nextHumanStage,
            nextOperationGuide,
            nextActionType,
            now,
            executionId,
          );
      }

      this.db.prepare('UPDATE test_runs SET updated_at = ? WHERE id = ?').run(now, runId);
      const refreshedRow = this.requireExecutionRow(executionId);
      recordEvent(this.db, {
        project_id: String(e.project_id),
        ...this.actorEvent(actor),
        event_type: isAlreadyWaiting
          ? 'test_execution_human_ready'
          : 'test_execution_paused_for_human',
        payload: {
          test_task_id: String(run.test_task_id),
          execution_id: executionId,
          stage_key: String(e.stage_key),
          case_key: String(e.case_key),
          checkpoint_key: effectiveCheckpointKey,
          human_stage: nextHumanStage,
          human_action_type: nextActionType,
          remaining_lease_seconds:
            refreshedRow.remaining_lease_seconds === null
              ? null
              : Number(refreshedRow.remaining_lease_seconds),
          artifact_count: artifactIds.length,
          updated: isAlreadyWaiting,
        },
        created_at: now,
      });

      this.syncRunPipelineInTx(
        runId,
        isAlreadyWaiting ? 'human_updated' : 'human_paused',
        actor,
        now,
      );

      const stageRow = this.db
        .prepare('SELECT name FROM test_run_stages WHERE run_id = ? AND stage_key = ?')
        .get(runId, String(e.stage_key)) as { name: string } | undefined;
      return {
        execution: toExecutionDTO(
          refreshedRow,
          String(run.test_task_id),
          nowMs,
          stageRow?.name,
        ),
        run_status: runStatus,
      };
    });
  }

  /**
   * APM-29 AC-2/AC-6: Batch or single start for awaiting_start human tasks
   * (`awaiting_start` -> `starting`), writing `human_started_at` and refreshing
   * frozen remaining lease seconds. Atomic across all execution_ids.
   */
  startHumanTestExecutions(
    input: unknown,
    actor: AuthActor,
  ): {
    started_count: number;
    executions: TestExecutionDTO[];
    items: WaitingHumanExecutionDTO[];
  } {
    assertRole(
      actor,
      RECOVER_ROLES,
      'Only admin or orchestrator can start waiting human test executions',
    );
    const data = parseOrThrow(StartHumanTestExecutionsSchema, input);
    const uniqueIds = Array.from(new Set(data.execution_ids));

    const txResult = withImmediateTransaction(this.db, () => {
      const now = nowIso();
      const nowMs = Date.parse(now);
      const targets: Array<{ e: Row; run: Row; projectName: string; stageName: string }> = [];

      for (const execId of uniqueIds) {
        const e = this.requireExecutionRow(execId);
        assertProjectAccess(actor, String(e.project_id));
        const run = this.requireRunRow(String(e.run_id));
        const runStatus = String(run.status) as TestRunStatus;
        const stage = resolveEffectiveHumanStage(e);

        if (stage === 'revoked') {
          throw new HttpError(
            409,
            'HUMAN_TASK_REVOKED',
            `Human task ${execId} (${String(e.case_key)}) has been expired/revoked and cannot be started`,
            { execution_id: execId, case_key: String(e.case_key) },
          );
        }
        if (TERMINAL_RUN_STATUSES.has(runStatus)) {
          throw new HttpError(
            409,
            'TEST_RUN_TERMINATED',
            `Cannot start human task ${execId}: test run ${String(run.test_task_id)} is terminated ("${runStatus}")`,
            { execution_id: execId, test_task_id: String(run.test_task_id), run_status: runStatus },
          );
        }
        if (String(e.status) !== 'waiting_for_human' || stage !== 'awaiting_start') {
          throw new HttpError(
            409,
            'INVALID_HUMAN_STAGE',
            `Cannot start execution ${execId} (${String(e.case_key)}): expected status="waiting_for_human" and human_stage="awaiting_start" (got status="${String(e.status)}", human_stage="${String(stage)}")`,
            { execution_id: execId, status: String(e.status), human_stage: stage },
          );
        }

        const projRow = this.db
          .prepare('SELECT name FROM projects WHERE id = ?')
          .get(String(e.project_id)) as { name: string } | undefined;
        const stageRow = this.db
          .prepare('SELECT name FROM test_run_stages WHERE run_id = ? AND stage_key = ?')
          .get(String(run.id), String(e.stage_key)) as { name: string } | undefined;
        targets.push({
          e,
          run,
          projectName: projRow ? String(projRow.name) : String(e.project_id),
          stageName: stageRow ? String(stageRow.name) : String(e.stage_key),
        });
      }

      const touchedRunIds = new Set<string>();
      const executions: TestExecutionDTO[] = [];
      const items: WaitingHumanExecutionDTO[] = [];

      for (const { e, run, projectName, stageName } of targets) {
        const execId = String(e.id);
        const runId = String(run.id);
        const savedRemaining =
          e.remaining_lease_seconds !== null && e.remaining_lease_seconds !== undefined
            ? Math.max(0, Number(e.remaining_lease_seconds))
            : Number(e.lease_minutes ?? 30) * 60;
        const refreshedRemaining = Math.max(savedRemaining, 600);

        this.db
          .prepare(
            `UPDATE test_executions
             SET human_stage = 'starting',
                 human_started_at = ?,
                 remaining_lease_seconds = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'waiting_for_human'`,
          )
          .run(now, refreshedRemaining, now, execId);
        touchedRunIds.add(runId);

        recordEvent(this.db, {
          project_id: String(e.project_id),
          ...this.actorEvent(actor),
          event_type: 'test_execution_human_started',
          payload: {
            test_task_id: String(run.test_task_id),
            execution_id: execId,
            stage_key: String(e.stage_key),
            case_key: String(e.case_key),
            batch_size: targets.length,
            human_started_at: now,
            remaining_lease_seconds: refreshedRemaining,
          },
          created_at: now,
        });

        const freshRow = this.requireExecutionRow(execId);
        const dto = toExecutionDTO(freshRow, String(run.test_task_id), nowMs, stageName);
        executions.push(dto);

        const baseRun = toTestRunDTO(run);
        const { byId: startArtById, idsByExecId: startArtIdsByExec } = loadHumanArtifactMetadata(
          this.db,
          [dto.id],
          [...dto.waiting_artifact_ids, ...dto.artifact_ids],
        );
        const waitArtIds =
          dto.waiting_artifact_ids.length > 0
            ? Array.from(new Set(dto.waiting_artifact_ids))
            : Array.from(
                new Set([
                  ...dto.artifact_ids,
                  ...(startArtIdsByExec.get(dto.id) ?? []),
                ]),
              );
        items.push({
          project_id: baseRun.project_id,
          project_name: projectName,
          test_task_id: baseRun.test_task_id,
          test_run_id: baseRun.id,
          run_status: baseRun.status,
          suite_name: baseRun.suite_name,
          round: baseRun.round,
          artifact_version: baseRun.artifact.version,
          execution_id: dto.id,
          case_key: dto.case_key,
          case_title: dto.title,
          title: dto.title,
          stage_key: dto.stage_key,
          stage_name: stageName,
          checkpoint_key: dto.waiting_checkpoint_key,
          waiting_checkpoint_key: dto.waiting_checkpoint_key,
          human_stage: dto.human_stage ?? 'starting',
          human_action_type: dto.human_action_type,
          operation_guide: dto.operation_guide,
          instruction_for_human: dto.instruction_for_human,
          waiting_artifact_ids: waitArtIds,
          artifact_ids: waitArtIds,
          artifact_urls: waitArtIds.map((id) => `/api/test-artifacts/${id}`),
          artifacts: resolveArtifactsForIds(waitArtIds, startArtById),
          human_refresh_count: dto.human_refresh_count,
          paused_at: dto.paused_at,
          human_started_at: dto.human_started_at,
          human_refresh_requested_at: dto.human_refresh_requested_at ?? null,
          human_outcome: dto.human_outcome,
          human_revoked_at: dto.human_revoked_at,
          human_revoked_reason: dto.human_revoked_reason,
          remaining_lease_seconds: dto.remaining_lease_seconds,
          variant_key: baseRun.variant_key,
          spec_ref: baseRun.spec_ref,
          webhook_status: dto.webhook_status ?? null,
          webhook_event_type: dto.webhook_event_type ?? null,
          webhook_dispatched_at: dto.webhook_dispatched_at ?? null,
          webhook_last_http_status: dto.webhook_last_http_status ?? null,
          webhook_last_error: dto.webhook_last_error ?? null,
        });
      }

      for (const rid of touchedRunIds) {
        this.db.prepare('UPDATE test_runs SET updated_at = ? WHERE id = ?').run(now, rid);
        this.syncRunPipelineInTx(rid, 'human_updated', actor, now);
      }

      return {
        started_count: executions.length,
        executions,
        items,
        triggeredAt: now,
      };
    });

    // APM-32 AC-1/AC-2: Async non-blocking webhook dispatch AFTER DB commit.
    if (this.webhookDispatcher) {
      const batchExecutionIds = txResult.items.map((item) => item.execution_id);
      for (let i = 0; i < txResult.items.length; i++) {
        const item = txResult.items[i]!;
        const execDto = txResult.executions[i]!;
        const eventId = crypto.randomUUID();
        const eventType: HumanExecutionWebhookEventType = 'human_execution.started';
        const payload: HumanExecutionWebhookPayload = {
          event_type: eventType,
          event_id: eventId,
          event_key: `${eventType}:${item.execution_id}:${item.checkpoint_key ?? 'default'}`,
          project_id: item.project_id ?? execDto.project_id,
          project_name: item.project_name,
          test_task_id: item.test_task_id || null,
          test_run_id: item.test_run_id,
          execution_id: item.execution_id,
          case_key: item.case_key,
          case_title: item.case_title,
          stage_key: item.stage_key,
          stage_name: item.stage_name,
          human_stage: 'starting',
          triggered_at: txResult.triggeredAt,
          human_action: item.human_action_type,
          human_action_type: item.human_action_type,
          checkpoint_key: item.checkpoint_key,
          batch_size: batchExecutionIds.length,
          batch_execution_ids: batchExecutionIds,
          actor_role: actor.role,
          actor_name: actor.name,
        };
        const dispatched = this.webhookDispatcher.dispatchHumanEvent(payload);
        if (dispatched.status !== 'deduped') {
          item.webhook_status = dispatched.status;
          item.webhook_event_type = eventType;
          item.webhook_dispatched_at = dispatched.dispatched_at;
          item.webhook_last_http_status = null;
          item.webhook_last_error = null;
          execDto.webhook_status = dispatched.status;
          execDto.webhook_event_type = eventType;
          execDto.webhook_dispatched_at = dispatched.dispatched_at;
          execDto.webhook_last_http_status = null;
          execDto.webhook_last_error = null;
        }
      }
    }

    return {
      started_count: txResult.started_count,
      executions: txResult.executions,
      items: txResult.items,
    };
  }

  /**
   * APM-29 AC-2/AC-6: Request an in-place refresh (e.g., new QR code) for an
   * `awaiting_action` human task (`awaiting_action` -> `refresh_requested`,
   * incrementing `human_refresh_count`).
   */
  requestHumanExecutionRefresh(
    executionId: string,
    input: unknown,
    actor: AuthActor,
  ): { execution: TestExecutionDTO; run_status: TestRunStatus; human_refresh_count: number } {
    assertRole(
      actor,
      RECOVER_ROLES,
      'Only admin or orchestrator can request a human execution refresh',
    );
    const data = parseOrThrow(RequestHumanExecutionRefreshSchema, input ?? {});
    assertNoSecrets(data, 'request human execution refresh');
    const initial = this.requireExecutionRow(executionId);
    assertProjectAccess(actor, String(initial.project_id));

    const txResult = withImmediateTransaction(this.db, () => {
      const now = nowIso();
      const nowMs = Date.parse(now);
      const e = this.requireExecutionRow(executionId);
      const runId = String(e.run_id);
      const run = this.requireRunRow(runId);
      const runStatus = String(run.status) as TestRunStatus;
      const stage = resolveEffectiveHumanStage(e);

      if (stage === 'revoked') {
        throw new HttpError(
          409,
          'HUMAN_TASK_REVOKED',
          `Human task for execution ${executionId} has been expired/revoked and cannot be refreshed`,
        );
      }
      if (TERMINAL_RUN_STATUSES.has(runStatus)) {
        throw new HttpError(
          409,
          'TEST_RUN_TERMINATED',
          `Cannot refresh human task because test run ${String(run.test_task_id)} is terminated ("${runStatus}")`,
        );
      }
      if (String(e.status) !== 'waiting_for_human' || stage !== 'awaiting_action') {
        throw new HttpError(
          409,
          'INVALID_HUMAN_STAGE',
          `Cannot refresh execution ${executionId}: expected status="waiting_for_human" and human_stage="awaiting_action" (got status="${String(e.status)}", human_stage="${String(stage)}")`,
          { execution_id: executionId, status: String(e.status), human_stage: stage },
        );
      }

      const nextCount = Number(e.human_refresh_count ?? 0) + 1;
      const savedRemaining =
        e.remaining_lease_seconds !== null && e.remaining_lease_seconds !== undefined
          ? Math.max(0, Number(e.remaining_lease_seconds))
          : Number(e.lease_minutes ?? 30) * 60;
      const refreshedRemaining = Math.max(savedRemaining, 600);
      const nextPhaseNote = data.note
        ? `human_refresh_requested (#${nextCount}): ${data.note}`.slice(0, 1000)
        : e.phase_note === null
          ? null
          : String(e.phase_note);

      this.db
        .prepare(
          `UPDATE test_executions
           SET human_stage = 'refresh_requested',
               human_refresh_count = ?,
               human_refresh_requested_at = ?,
               remaining_lease_seconds = ?,
               phase_note = ?,
               updated_at = ?
           WHERE id = ? AND status = 'waiting_for_human'`,
        )
        .run(nextCount, now, refreshedRemaining, nextPhaseNote, now, executionId);
      this.db.prepare('UPDATE test_runs SET updated_at = ? WHERE id = ?').run(now, runId);

      recordEvent(this.db, {
        project_id: String(e.project_id),
        ...this.actorEvent(actor),
        event_type: 'test_execution_human_refresh_requested',
        payload: {
          test_task_id: String(run.test_task_id),
          execution_id: executionId,
          stage_key: String(e.stage_key),
          case_key: String(e.case_key),
          human_refresh_count: nextCount,
          human_refresh_requested_at: now,
          note: data.note ?? null,
        },
        created_at: now,
      });

      this.syncRunPipelineInTx(runId, 'human_updated', actor, now);

      const projRow = this.db
        .prepare('SELECT name FROM projects WHERE id = ?')
        .get(String(e.project_id)) as { name: string } | undefined;
      const stageRow = this.db
        .prepare('SELECT name FROM test_run_stages WHERE run_id = ? AND stage_key = ?')
        .get(runId, String(e.stage_key)) as { name: string } | undefined;
      const dto = toExecutionDTO(
        this.requireExecutionRow(executionId),
        String(run.test_task_id),
        nowMs,
        stageRow?.name,
      );
      return {
        execution: dto,
        run_status: runStatus,
        human_refresh_count: nextCount,
        projectName: projRow ? String(projRow.name) : String(e.project_id),
        stageName: stageRow ? String(stageRow.name) : String(e.stage_key),
        triggeredAt: now,
        refreshNote: data.note ?? null,
      };
    });

    // APM-32 AC-1/AC-2: Async non-blocking webhook dispatch AFTER DB commit.
    if (this.webhookDispatcher) {
      const dto = txResult.execution;
      const eventId = crypto.randomUUID();
      const eventType: HumanExecutionWebhookEventType = 'human_execution.refresh_requested';
      const payload: HumanExecutionWebhookPayload = {
        event_type: eventType,
        event_id: eventId,
        event_key: `${eventType}:${dto.id}:${dto.waiting_checkpoint_key ?? 'default'}`,
        project_id: dto.project_id,
        project_name: txResult.projectName,
        test_task_id: dto.test_task_id || null,
        test_run_id: dto.run_id,
        execution_id: dto.id,
        case_key: dto.case_key,
        case_title: dto.title,
        stage_key: dto.stage_key,
        stage_name: txResult.stageName,
        human_stage: 'refresh_requested',
        triggered_at: txResult.triggeredAt,
        human_action: dto.human_action_type,
        human_action_type: dto.human_action_type,
        refresh_count: txResult.human_refresh_count,
        refresh_note: txResult.refreshNote,
        checkpoint_key: dto.waiting_checkpoint_key,
        actor_role: actor.role,
        actor_name: actor.name,
      };
      const dispatched = this.webhookDispatcher.dispatchHumanEvent(payload);
      if (dispatched.status !== 'deduped') {
        dto.webhook_status = dispatched.status;
        dto.webhook_event_type = eventType;
        dto.webhook_dispatched_at = dispatched.dispatched_at;
        dto.webhook_last_http_status = null;
        dto.webhook_last_error = null;
      }
    }

    return {
      execution: txResult.execution,
      run_status: txResult.run_status,
      human_refresh_count: txResult.human_refresh_count,
    };
  }

  /**
   * APM-13 AC-4 & APM-29 AC-2/AC-6: Resume a `waiting_for_human` execution (admin/orchestrator ONLY).
   * Restores lease_expires_at = now + max(remaining_lease_seconds, 600) seconds.
   * When `outcome` ("passed" | "failed") is provided without explicit `manual_checkpoint_results`,
   * automatically populates structured `manual_checkpoint_results` for `waiting_checkpoint_key`
   * (with non-empty concrete `observed` and `waiting_artifact_ids`) and persists `human_outcome`.
   */
  resumeTestExecutionFromHuman(
    executionId: string,
    input: unknown,
    actor: AuthActor,
  ): { execution: TestExecutionDTO; run_status: TestRunStatus; restored_lease_seconds: number } {
    assertRole(
      actor,
      RECOVER_ROLES,
      'Only admin or orchestrator can resume test executions from human wait',
    );
    const data = parseOrThrow(ResumeTestExecutionFromHumanSchema, input ?? {});
    assertNoSecrets(data, 'resume test execution from human');
    const initial = this.requireExecutionRow(executionId);
    assertProjectAccess(actor, String(initial.project_id));

    const txResult = withImmediateTransaction(this.db, () => {
      const now = nowIso();
      const nowMs = Date.parse(now);
      const e = this.requireExecutionRow(executionId);
      const runId = String(e.run_id);
      const run = this.requireRunRow(runId);
      const runStatus = String(run.status) as TestRunStatus;
      const stage = resolveEffectiveHumanStage(e);

      if (stage === 'revoked') {
        throw new HttpError(
          409,
          'HUMAN_TASK_REVOKED',
          `Human task for execution ${executionId} has been expired/revoked and cannot be resumed`,
        );
      }
      if (TERMINAL_RUN_STATUSES.has(runStatus)) {
        throw new HttpError(
          409,
          'TEST_RUN_TERMINATED',
          `Cannot resume human task because test run ${String(run.test_task_id)} is terminated ("${runStatus}")`,
        );
      }
      if (String(e.status) !== 'waiting_for_human') {
        throw new HttpError(
          409,
          'EXECUTION_NOT_WAITING_FOR_HUMAN',
          `Cannot resume execution ${executionId} from human in status "${String(e.status)}" (must be "waiting_for_human")`,
        );
      }
      if (stage === 'awaiting_start') {
        throw new HttpError(
          409,
          'INVALID_HUMAN_STAGE',
          `Human task ${executionId} is still in "awaiting_start"; call start_human_test_executions before submitting feedback`,
          { execution_id: executionId, human_stage: stage },
        );
      }

      const noteParts: string[] = [];
      const respNote = (data.human_response_note ?? '').trim();
      const opNote = (data.operation_notes ?? '').trim();
      if (respNote) noteParts.push(respNote);
      if (opNote && opNote !== respNote) noteParts.push(opNote);
      const combinedNote = noteParts.length > 0 ? noteParts.join('\n') : null;

      const snap = parseJson<TestCaseSnapshot>(e.snapshot_json, {} as TestCaseSnapshot);
      const frozenCps: FrozenTestCheckpoint[] = Array.isArray(snap.checkpoints) ? snap.checkpoints : [];
      const existingManual = parseJson<TestCheckpointResultDTO[]>(e.manual_checkpoint_results_json, []);
      const waitingCpKey =
        e.waiting_checkpoint_key === null || e.waiting_checkpoint_key === undefined
          ? null
          : String(e.waiting_checkpoint_key);
      const waitingArtIds = parseJson<string[]>(e.waiting_artifact_ids_json, []);
      const validWaitingArtSet = this.loadValidArtifactIdSet(runId, executionId, waitingArtIds);
      const validWaitingArtIds = waitingArtIds.filter((id) => validWaitingArtSet.has(id));

      const incomingManual: TestCheckpointResultDTO[] = [
        ...(data.manual_checkpoint_results ?? []),
      ];

      // Auto-generate structured manual_checkpoint_results when outcome is supplied
      if (data.outcome) {
        const providedKeys = new Set(incomingManual.map((r) => r.checkpoint_key));
        if (frozenCps.length > 0) {
          const applicableByKey = new Map(
            frozenCps.filter((cp) => cp.applicable !== false).map((cp) => [cp.checkpoint_key, cp]),
          );
          if (waitingCpKey && applicableByKey.has(waitingCpKey) && !providedKeys.has(waitingCpKey)) {
            incomingManual.push({
              checkpoint_key: waitingCpKey,
              status: data.outcome,
              observed: formatAutoHumanObserved(data.outcome, combinedNote, waitingCpKey),
              artifact_ids: validWaitingArtIds,
            });
            providedKeys.add(waitingCpKey);
          } else if (!waitingCpKey && incomingManual.length === 0) {
            const existingKeys = new Set(existingManual.map((r) => r.checkpoint_key));
            const pendingManualCps = frozenCps.filter(
              (cp) =>
                cp.applicable !== false &&
                cp.execution_mode === 'manual_signoff' &&
                !existingKeys.has(cp.checkpoint_key),
            );
            for (const cp of pendingManualCps) {
              incomingManual.push({
                checkpoint_key: cp.checkpoint_key,
                status: data.outcome,
                observed: formatAutoHumanObserved(data.outcome, combinedNote, cp.checkpoint_key),
                artifact_ids: validWaitingArtIds,
              });
              providedKeys.add(cp.checkpoint_key);
            }
          }
        } else if (waitingCpKey && !providedKeys.has(waitingCpKey)) {
          // 0-checkpoint legacy case with explicit waiting_checkpoint_key
          incomingManual.push({
            checkpoint_key: waitingCpKey,
            status: data.outcome,
            observed: formatAutoHumanObserved(data.outcome, combinedNote, waitingCpKey),
            artifact_ids: validWaitingArtIds,
          });
          providedKeys.add(waitingCpKey);
        }
      }

      let nextManual = existingManual;
      if (incomingManual.length > 0) {
        const allArtIds = Array.from(
          new Set(incomingManual.flatMap((r) => r.artifact_ids ?? [])),
        );
        const validArtIds = this.loadValidArtifactIdSet(runId, executionId, allArtIds);
        // Validate against frozenCps when frozen checkpoints exist (or when user explicitly passed manual_checkpoint_results)
        if (frozenCps.length > 0 || (data.manual_checkpoint_results && data.manual_checkpoint_results.length > 0)) {
          validateManualOrPartialCheckpointResults(
            frozenCps,
            incomingManual,
            validArtIds,
          );
        }
        if (allArtIds.length > 0) {
          const validList = allArtIds.filter((id) => validArtIds.has(id));
          if (validList.length > 0) {
            const ph = validList.map(() => '?').join(',');
            this.db
              .prepare(`UPDATE test_artifacts SET execution_id = ? WHERE id IN (${ph})`)
              .run(executionId, ...validList);
          }
        }
        const mergedMap = new Map<string, TestCheckpointResultDTO>();
        for (const item of existingManual) mergedMap.set(item.checkpoint_key, item);
        for (const item of incomingManual) mergedMap.set(item.checkpoint_key, item);
        nextManual = Array.from(mergedMap.values());
      }

      let resolvedOutcome: HumanOutcome | null = data.outcome ?? null;
      if (!resolvedOutcome && incomingManual.length > 0) {
        if (incomingManual.some((r) => r.status === 'failed')) resolvedOutcome = 'failed';
        else if (incomingManual.every((r) => r.status === 'passed')) resolvedOutcome = 'passed';
      }

      const savedRemaining =
        e.remaining_lease_seconds !== null && e.remaining_lease_seconds !== undefined
          ? Math.max(0, Number(e.remaining_lease_seconds))
          : 0;
      const restoredSeconds = Math.max(savedRemaining, 600);
      const newLeaseExpiresAt = new Date(nowMs + restoredSeconds * 1000).toISOString();

      this.db
        .prepare(
          `UPDATE test_executions
           SET status = 'running',
               resumed_at = ?,
               lease_expires_at = ?,
               last_heartbeat_at = ?,
               human_stage = NULL,
               human_outcome = ?,
               human_resumed = 1,
               human_response_note = ?,
               manual_checkpoint_results_json = ?,
               updated_at = ?
           WHERE id = ? AND status = 'waiting_for_human'`,
        )
        .run(
          now,
          newLeaseExpiresAt,
          now,
          resolvedOutcome,
          combinedNote ??
            (e.human_response_note === null ? null : String(e.human_response_note)),
          JSON.stringify(nextManual),
          now,
          executionId,
        );

      this.db.prepare('UPDATE test_runs SET updated_at = ? WHERE id = ?').run(now, runId);
      recordEvent(this.db, {
        project_id: String(e.project_id),
        ...this.actorEvent(actor),
        event_type: 'test_execution_resumed_from_human',
        payload: {
          test_task_id: String(run.test_task_id),
          execution_id: executionId,
          stage_key: String(e.stage_key),
          case_key: String(e.case_key),
          outcome: resolvedOutcome,
          restored_lease_seconds: restoredSeconds,
          lease_expires_at: newLeaseExpiresAt,
          manual_checkpoint_count: nextManual.length,
        },
        created_at: now,
      });

      this.syncRunPipelineInTx(runId, 'human_resumed', actor, now);

      const projRow = this.db
        .prepare('SELECT name FROM projects WHERE id = ?')
        .get(String(e.project_id)) as { name: string } | undefined;
      const stageRow = this.db
        .prepare('SELECT name FROM test_run_stages WHERE run_id = ? AND stage_key = ?')
        .get(runId, String(e.stage_key)) as { name: string } | undefined;
      return {
        execution: toExecutionDTO(
          this.requireExecutionRow(executionId),
          String(run.test_task_id),
          nowMs,
          stageRow?.name,
        ),
        run_status: runStatus,
        restored_lease_seconds: restoredSeconds,
        projectName: projRow ? String(projRow.name) : String(e.project_id),
        stageName: stageRow ? String(stageRow.name) : String(e.stage_key),
        triggeredAt: now,
      };
    });

    // APM-32 AC-1/AC-2: Async non-blocking webhook dispatch AFTER DB commit.
    if (this.webhookDispatcher) {
      const dto = txResult.execution;
      const eventId = crypto.randomUUID();
      const eventType: HumanExecutionWebhookEventType = 'human_execution.resumed';
      const payload: HumanExecutionWebhookPayload = {
        event_type: eventType,
        event_id: eventId,
        event_key: `${eventType}:${dto.id}:${dto.waiting_checkpoint_key ?? 'default'}`,
        project_id: dto.project_id,
        project_name: txResult.projectName,
        test_task_id: dto.test_task_id || null,
        test_run_id: dto.run_id,
        execution_id: dto.id,
        case_key: dto.case_key,
        case_title: dto.title,
        stage_key: dto.stage_key,
        stage_name: txResult.stageName,
        human_stage: 'resumed',
        triggered_at: txResult.triggeredAt,
        human_action: dto.human_action_type,
        human_action_type: dto.human_action_type,
        human_outcome: dto.human_outcome,
        human_response_note: dto.human_response_note,
        refresh_count: dto.human_refresh_count,
        checkpoint_key: dto.waiting_checkpoint_key,
        actor_role: actor.role,
        actor_name: actor.name,
      };
      const dispatched = this.webhookDispatcher.dispatchHumanEvent(payload);
      if (dispatched.status !== 'deduped') {
        dto.webhook_status = dispatched.status;
        dto.webhook_event_type = eventType;
        dto.webhook_dispatched_at = dispatched.dispatched_at;
        dto.webhook_last_http_status = null;
        dto.webhook_last_error = null;
      }
    }

    return {
      execution: txResult.execution,
      run_status: txResult.run_status,
      restored_lease_seconds: txResult.restored_lease_seconds,
    };
  }

  /**
   * APM-29 AC-3 & AC-6: Cross-project global human queue (`GET /api/test-hub/human-queue`).
   * Defaults to active unrevoked tasks (`status = 'waiting_for_human'`); supports
   * `?project_id=...&human_stage=...&include_revoked=true` with strict project RBAC.
   */
  getHumanQueue(query: unknown, actor: AuthActor): HumanQueueResponse {
    assertRole(actor, RUN_STATUS_ROLES);
    const parsed = parseOrThrow(HumanQueueQuerySchema, query ?? {});
    if (parsed.project_id) {
      assertProjectAccess(actor, parsed.project_id);
      this.requireProjectRow(parsed.project_id);
    }

    const where: string[] = [
      "(e.status = 'waiting_for_human' OR e.human_stage = 'revoked')",
      'e.human_queue_dismissed_at IS NULL',
    ];
    const params: string[] = [];
    if (parsed.project_id) {
      where.push('e.project_id = ?');
      params.push(parsed.project_id);
    }

    const rows = this.db
      .prepare(
        `SELECT e.*,
                r.test_task_id AS run_test_task_id,
                r.status AS run_status,
                r.suite_name AS run_suite_name,
                r.round AS run_round,
                r.artifact_json AS run_artifact_json,
                r.variant_key AS run_variant_key,
                r.spec_ref AS run_spec_ref,
                p.name AS project_name,
                st.name AS stage_name
         FROM test_executions e
         JOIN test_runs r ON r.id = e.run_id
         JOIN projects p ON p.id = e.project_id
         LEFT JOIN test_run_stages st ON st.run_id = e.run_id AND st.stage_key = e.stage_key
         WHERE ${where.join(' AND ')}
         ORDER BY COALESCE(e.paused_at, e.updated_at) ASC`,
      )
      .all(...params) as Row[];

    const counts: HumanQueueCounts = {
      total: 0,
      awaiting_start: 0,
      starting: 0,
      awaiting_action: 0,
      refresh_requested: 0,
      revoked: 0,
    };

    const authorizedRows = rows.filter((row) => hasProjectAccess(actor, String(row.project_id)));
    const execIds = authorizedRows.map((r) => String(r.id));
    const referencedArtIds: string[] = [];
    for (const row of authorizedRows) {
      referencedArtIds.push(...parseJson<string[]>(row.waiting_artifact_ids_json, []));
      referencedArtIds.push(...parseJson<string[]>(row.artifact_ids_json, []));
    }
    const { byId: artById, idsByExecId: artIdsByExecId } = loadHumanArtifactMetadata(
      this.db,
      execIds,
      referencedArtIds,
    );

    const allDtos: WaitingHumanExecutionDTO[] = [];
    for (const row of authorizedRows) {
      const runStatus = String(row.run_status) as TestRunStatus;
      const execStatus = String(row.status) as TestExecutionStatus;
      const rawStage = resolveEffectiveHumanStage(row);
      const isRevoked =
        rawStage === 'revoked' ||
        execStatus !== 'waiting_for_human' ||
        TERMINAL_RUN_STATUSES.has(runStatus);
      const effectiveStage: HumanStage = isRevoked
        ? 'revoked'
        : rawStage ?? 'awaiting_action';

      if (effectiveStage === 'revoked') {
        counts.revoked += 1;
      } else {
        counts[effectiveStage] += 1;
        counts.total += 1;
      }

      const eid = String(row.id);
      const explicitWaitArts = parseJson<string[]>(row.waiting_artifact_ids_json, []);
      const waitArtIds =
        explicitWaitArts.length > 0
          ? Array.from(new Set(explicitWaitArts))
          : Array.from(
              new Set([
                ...parseJson<string[]>(row.artifact_ids_json, []),
                ...(artIdsByExecId.get(eid) ?? []),
              ]),
            );
      const runArtifact = parseJson<TestBuildArtifact>(row.run_artifact_json, {
        version: '',
        commits: [],
      });
      const cpKey =
        row.waiting_checkpoint_key === null || row.waiting_checkpoint_key === undefined
          ? null
          : String(row.waiting_checkpoint_key);

      allDtos.push({
        project_id: String(row.project_id),
        project_name: String(row.project_name ?? row.project_id),
        test_task_id: String(row.run_test_task_id),
        test_run_id: String(row.run_id),
        run_status: runStatus,
        suite_name: String(row.run_suite_name ?? ''),
        round: Number(row.run_round ?? 1),
        artifact_version: runArtifact.version || undefined,
        execution_id: eid,
        case_key: String(row.case_key),
        case_title: String(row.title),
        title: String(row.title),
        stage_key: String(row.stage_key),
        stage_name: String(row.stage_name ?? row.stage_key),
        checkpoint_key: cpKey,
        waiting_checkpoint_key: cpKey,
        human_stage: effectiveStage,
        human_action_type:
          row.human_action_type === null || row.human_action_type === undefined
            ? null
            : (String(row.human_action_type) as HumanActionType),
        operation_guide:
          row.operation_guide === null || row.operation_guide === undefined
            ? null
            : String(row.operation_guide),
        instruction_for_human:
          row.instruction_for_human === null || row.instruction_for_human === undefined
            ? null
            : String(row.instruction_for_human),
        waiting_artifact_ids: waitArtIds,
        artifact_ids: waitArtIds,
        artifact_urls: waitArtIds.map((id) => `/api/test-artifacts/${id}`),
        artifacts: resolveArtifactsForIds(waitArtIds, artById),
        human_refresh_count:
          row.human_refresh_count === null || row.human_refresh_count === undefined
            ? 0
            : Number(row.human_refresh_count),
        paused_at:
          row.paused_at === null || row.paused_at === undefined ? null : String(row.paused_at),
        human_started_at:
          row.human_started_at === null || row.human_started_at === undefined
            ? null
            : String(row.human_started_at),
        human_refresh_requested_at:
          row.human_refresh_requested_at === null || row.human_refresh_requested_at === undefined
            ? null
            : String(row.human_refresh_requested_at),
        human_outcome:
          row.human_outcome === null || row.human_outcome === undefined
            ? null
            : (String(row.human_outcome) as HumanOutcome),
        human_revoked_at:
          row.human_revoked_at === null || row.human_revoked_at === undefined
            ? null
            : String(row.human_revoked_at),
        human_revoked_reason:
          row.human_revoked_reason === null || row.human_revoked_reason === undefined
            ? null
            : String(row.human_revoked_reason),
        remaining_lease_seconds:
          row.remaining_lease_seconds === null || row.remaining_lease_seconds === undefined
            ? null
            : Number(row.remaining_lease_seconds),
        variant_key:
          row.run_variant_key === null || row.run_variant_key === undefined
            ? null
            : String(row.run_variant_key),
        spec_ref:
          row.run_spec_ref === null || row.run_spec_ref === undefined
            ? null
            : String(row.run_spec_ref),
        webhook_status:
          row.webhook_status === null || row.webhook_status === undefined
            ? null
            : (String(row.webhook_status) as HumanWebhookDeliveryStatus),
        webhook_event_type:
          row.webhook_event_type === null || row.webhook_event_type === undefined
            ? null
            : (String(row.webhook_event_type) as HumanExecutionWebhookEventType),
        webhook_dispatched_at:
          row.webhook_dispatched_at === null || row.webhook_dispatched_at === undefined
            ? null
            : String(row.webhook_dispatched_at),
        webhook_last_http_status:
          row.webhook_last_http_status === null || row.webhook_last_http_status === undefined
            ? null
            : Number(row.webhook_last_http_status),
        webhook_last_error:
          row.webhook_last_error === null || row.webhook_last_error === undefined
            ? null
            : String(row.webhook_last_error),
      });
    }

    const wantRevoked = parsed.include_revoked || parsed.human_stage === 'revoked';
    const filtered = allDtos.filter((item) => {
      if (parsed.human_stage) {
        return item.human_stage === parsed.human_stage;
      }
      if (!wantRevoked && item.human_stage === 'revoked') {
        return false;
      }
      return true;
    });

    // Active items first (ordered by stage priority & paused_at), revoked last (newest revoked first)
    const stageWeight: Record<HumanStage, number> = {
      awaiting_action: 0,
      refresh_requested: 1,
      starting: 2,
      awaiting_start: 3,
      revoked: 4,
    };
    filtered.sort((a, b) => {
      const wa = stageWeight[a.human_stage] ?? 9;
      const wb = stageWeight[b.human_stage] ?? 9;
      if (wa !== wb) return wa - wb;
      if (a.human_stage === 'revoked' && b.human_stage === 'revoked') {
        return (b.human_revoked_at ?? '').localeCompare(a.human_revoked_at ?? '');
      }
      return (a.paused_at ?? '').localeCompare(b.paused_at ?? '');
    });

    return {
      generated_at: nowIso(),
      counts,
      items: filtered,
    };
  }

  /**
   * APM-42 AC-1: Safe & idempotent single-item cleanup/delete for《待人工配合》queue.
   * Rejects missing execution with 404, unauthorized/cross-project with 403, and
   * non-human-queue execution with 400. Repeat cleanup on an already-cleaned item is idempotent (200).
   */
  cleanupHumanQueueItem(
    executionId: string,
    input: unknown,
    actor: AuthActor,
  ): CleanupHumanQueueItemResultDTO & {
    mode: HumanQueueCleanupMode;
    counts?: HumanQueueCounts;
  } {
    assertRole(
      actor,
      RECOVER_ROLES,
      'Only admin or orchestrator can clean up human test queue items',
    );
    const data = parseOrThrow(CleanupHumanQueueItemSchema, input ?? {});
    assertNoSecrets(data, 'cleanup human queue item');
    if (data.project_id) {
      assertProjectAccess(actor, data.project_id);
      this.requireProjectRow(data.project_id);
    }

    const row = this.requireExecutionRow(executionId);
    const execProjectId = String(row.project_id);
    assertProjectAccess(actor, execProjectId);
    if (data.project_id && execProjectId !== data.project_id) {
      throw new HttpError(
        403,
        'PROJECT_SCOPE_MISMATCH',
        `Execution "${executionId}" belongs to project "${execProjectId}", not "${data.project_id}"`,
        { execution_id: executionId, project_id: data.project_id, actual_project_id: execProjectId },
      );
    }

    const initialStage = resolveEffectiveHumanStage(row);
    const isHumanItem =
      String(row.status) === 'waiting_for_human' ||
      initialStage !== null ||
      row.paused_at !== null ||
      row.human_revoked_at !== null ||
      row.human_queue_dismissed_at !== null;
    if (!isHumanItem) {
      throw new HttpError(
        400,
        'NOT_A_HUMAN_QUEUE_ITEM',
        `Execution "${executionId}" (${String(row.case_key)}) is not a human queue task (status="${String(row.status)}")`,
        { execution_id: executionId, case_key: String(row.case_key), status: String(row.status) },
      );
    }

    const batch = this.cleanupHumanQueue(
      {
        project_id: data.project_id ?? execProjectId,
        execution_ids: [executionId],
        mode: data.mode,
        reason: data.reason,
        dismiss_from_queue: data.dismiss_from_queue,
      },
      actor,
    );
    const item = batch.results[0];
    if (!item) {
      throw new HttpError(404, 'TEST_EXECUTION_NOT_FOUND', `Test execution "${executionId}" not found`);
    }
    return {
      ...item,
      mode: batch.mode,
      ...(batch.counts ? { counts: batch.counts } : {}),
    };
  }

  /**
   * APM-42 AC-1: Safe & idempotent single/batch cleanup for《待人工配合》queue.
   * - Active hanging items (`awaiting_start` / `starting` / `awaiting_action` / `refresh_requested`):
   *   atomically revokes `human_stage -> 'revoked'`, records reason & timestamp, handles owning
   *   Test Run per `mode` (`cancel_run` default or `skip_execution`), and syncs linked `WP-*`
   *   workflow pipeline so no stale `waiting_external` remains.
   * - Already-`revoked` historical residue items: dismisses from queue view (`human_queue_dismissed_at`)
   *   while retaining DB & event audit trail.
   * - Already-cleaned items: idempotent no-op (`status: 'skipped'`, `action: 'already_cleaned'`).
   */
  cleanupHumanQueue(input: unknown, actor: AuthActor): CleanupHumanQueueResponse {
    assertRole(
      actor,
      RECOVER_ROLES,
      'Only admin or orchestrator can clean up human test queue items',
    );
    const data = parseOrThrow(CleanupHumanQueueBatchSchema, input ?? {});
    assertNoSecrets(data, 'cleanup human queue');

    const uniqueIds = Array.from(new Set(data.execution_ids));
    if (data.project_id) {
      assertProjectAccess(actor, data.project_id);
      this.requireProjectRow(data.project_id);
    }

    const effectiveReason = (
      data.reason?.trim() || 'Web 控制台清理挂起/已吊销人工任务'
    ).slice(0, 1000);
    const actorLabel = `${actor.role}:${actor.display_name ?? actor.name}`.slice(0, 200);
    const pendingWebhooks: WorkflowPipelineWebhookPayload[] = [];

    const txResult = withImmediateTransaction(this.db, () => {
      const now = nowIso();

      // Phase 1: Upfront RBAC & project-isolation check + pre-mutation state snapshot
      interface InitialSnap {
        row: Row;
        run: Row;
        status: TestExecutionStatus;
        stage: HumanStage | null;
        isActiveHuman: boolean;
        isHumanItem: boolean;
        dismissedAt: string | null;
      }
      const initialById = new Map<string, InitialSnap | null>();

      for (const execId of uniqueIds) {
        const e = this.db
          .prepare('SELECT * FROM test_executions WHERE id = ?')
          .get(execId) as Row | undefined;
        if (!e) {
          initialById.set(execId, null);
          continue;
        }
        const execProjectId = String(e.project_id);
        assertProjectAccess(actor, execProjectId);
        if (data.project_id && execProjectId !== data.project_id) {
          throw new HttpError(
            403,
            'PROJECT_SCOPE_MISMATCH',
            `Execution "${execId}" belongs to project "${execProjectId}", not "${data.project_id}"`,
            { execution_id: execId, project_id: data.project_id, actual_project_id: execProjectId },
          );
        }
        const run = this.requireRunRow(String(e.run_id));
        const st = String(e.status) as TestExecutionStatus;
        const stage = resolveEffectiveHumanStage(e);
        const runStatus = String(run.status) as TestRunStatus;
        const isActiveHuman =
          st === 'waiting_for_human' &&
          stage !== null &&
          ACTIVE_HUMAN_STAGES.has(stage) &&
          !TERMINAL_RUN_STATUSES.has(runStatus);
        const isHumanItem =
          st === 'waiting_for_human' ||
          stage !== null ||
          e.paused_at !== null ||
          e.human_revoked_at !== null ||
          e.human_queue_dismissed_at !== null;
        initialById.set(execId, {
          row: e,
          run,
          status: st,
          stage,
          isActiveHuman,
          isHumanItem,
          dismissedAt:
            e.human_queue_dismissed_at === null || e.human_queue_dismissed_at === undefined
              ? null
              : String(e.human_queue_dismissed_at),
        });
      }

      const results: CleanupHumanQueueItemResultDTO[] = [];
      const canceledTestTaskIds = new Set<string>();
      const affectedRunIds = new Set<string>();
      const runsCanceledInBatch = new Set<string>();
      let succeededCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      let revokedCount = 0;
      let dismissedCount = 0;

      const loadPipelineStatus = (pipelineId: unknown): string | null => {
        if (pipelineId === null || pipelineId === undefined || String(pipelineId).trim() === '') {
          return null;
        }
        const p = this.db
          .prepare('SELECT status FROM workflow_pipelines WHERE id = ?')
          .get(String(pipelineId)) as { status: string } | undefined;
        return p ? String(p.status) : null;
      };

      const markDismissedInTx = (execId: string) => {
        this.db
          .prepare(
            `UPDATE test_executions
             SET human_queue_dismissed_at = COALESCE(human_queue_dismissed_at, ?),
                 human_queue_dismissed_reason = ?,
                 human_queue_dismissed_by = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(now, effectiveReason, actorLabel, now, execId);
      };

      for (const execId of uniqueIds) {
        const snap = initialById.get(execId);
        if (!snap) {
          failedCount += 1;
          results.push({
            execution_id: execId,
            test_task_id: null,
            test_run_id: null,
            project_id: data.project_id ?? null,
            case_key: null,
            status: 'failed',
            action: 'failed',
            idempotent: false,
            previous_human_stage: null,
            current_human_stage: null,
            run_status: null,
            run_canceled: false,
            co_revoked_execution_ids: [],
            pipeline_id: null,
            pipeline_status: null,
            reason: null,
            cleaned_at: null,
            error_code: 'TEST_EXECUTION_NOT_FOUND',
            error_message: `Test execution "${execId}" not found`,
          });
          continue;
        }

        const runId = String(snap.run.id);
        const testTaskId = String(snap.run.test_task_id);
        const execProjectId = String(snap.row.project_id);
        const caseKey = String(snap.row.case_key);
        const pipelineId =
          snap.run.pipeline_id === null || snap.run.pipeline_id === undefined
            ? null
            : String(snap.run.pipeline_id);

        if (!snap.isHumanItem) {
          failedCount += 1;
          results.push({
            execution_id: execId,
            test_task_id: testTaskId,
            test_run_id: runId,
            project_id: execProjectId,
            case_key: caseKey,
            status: 'failed',
            action: 'failed',
            idempotent: false,
            previous_human_stage: snap.stage,
            current_human_stage: snap.stage,
            run_status: String(snap.run.status) as TestRunStatus,
            run_canceled: false,
            co_revoked_execution_ids: [],
            pipeline_id: pipelineId,
            pipeline_status: loadPipelineStatus(pipelineId),
            reason: null,
            cleaned_at: null,
            error_code: 'NOT_A_HUMAN_QUEUE_ITEM',
            error_message: `Execution "${execId}" (${caseKey}) is not a human queue task`,
          });
          continue;
        }

        // Non-active human item (already revoked, or already resumed/completed)
        if (!snap.isActiveHuman) {
          const alreadyDismissed = snap.dismissedAt !== null;
          const isRevokedOrTerminal =
            snap.stage === 'revoked' ||
            snap.status !== 'waiting_for_human' ||
            TERMINAL_RUN_STATUSES.has(String(snap.run.status) as TestRunStatus);

          if (!isRevokedOrTerminal || alreadyDismissed || !data.dismiss_from_queue) {
            skippedCount += 1;
            const existingReason =
              snap.row.human_queue_dismissed_reason !== null &&
              snap.row.human_queue_dismissed_reason !== undefined
                ? String(snap.row.human_queue_dismissed_reason)
                : snap.row.human_revoked_reason !== null &&
                    snap.row.human_revoked_reason !== undefined
                  ? String(snap.row.human_revoked_reason)
                  : null;
            const existingCleanedAt =
              snap.dismissedAt ??
              (snap.row.human_revoked_at !== null && snap.row.human_revoked_at !== undefined
                ? String(snap.row.human_revoked_at)
                : null);
            results.push({
              execution_id: execId,
              test_task_id: testTaskId,
              test_run_id: runId,
              project_id: execProjectId,
              case_key: caseKey,
              status: 'skipped',
              action: 'already_cleaned',
              idempotent: true,
              previous_human_stage: snap.stage,
              current_human_stage: snap.stage,
              run_status: String(snap.run.status) as TestRunStatus,
              run_canceled: false,
              co_revoked_execution_ids: [],
              pipeline_id: pipelineId,
              pipeline_status: loadPipelineStatus(pipelineId),
              reason: existingReason,
              cleaned_at: existingCleanedAt,
            });
            continue;
          }

          // Historical revoked residue -> dismiss from queue view while preserving DB audit record
          markDismissedInTx(execId);
          recordEvent(this.db, {
            project_id: execProjectId,
            ...this.actorEvent(actor),
            event_type: 'test_execution_human_queue_dismissed',
            payload: {
              test_task_id: testTaskId,
              execution_id: execId,
              case_key: caseKey,
              previous_human_stage: snap.stage,
              reason: effectiveReason,
            },
            created_at: now,
          });
          succeededCount += 1;
          dismissedCount += 1;
          affectedRunIds.add(runId);
          results.push({
            execution_id: execId,
            test_task_id: testTaskId,
            test_run_id: runId,
            project_id: execProjectId,
            case_key: caseKey,
            status: 'succeeded',
            action: 'dismissed_revoked',
            idempotent: false,
            previous_human_stage: snap.stage,
            current_human_stage: snap.stage ?? 'revoked',
            run_status: String(snap.run.status) as TestRunStatus,
            run_canceled: false,
            co_revoked_execution_ids: [],
            pipeline_id: pipelineId,
            pipeline_status: loadPipelineStatus(pipelineId),
            reason: effectiveReason,
            cleaned_at: now,
          });
          continue;
        }

        // Active hanging item (`awaiting_start` | `starting` | `awaiting_action` | `refresh_requested`)
        const curRun = this.requireRunRow(runId);
        const curRunStatus = String(curRun.status) as TestRunStatus;
        let actionTaken: HumanQueueCleanupAction;
        let runCanceled = false;
        let coRevokedIds: string[] = [];

        if (data.mode === 'cancel_run') {
          actionTaken = 'revoked_and_run_canceled';
          if (!TERMINAL_RUN_STATUSES.has(curRunStatus)) {
            const canceled = this.cancelTestRunInTx(
              curRun,
              effectiveReason,
              now,
              actor,
              'human_queue_cleanup:cancel_run:',
            );
            coRevokedIds = canceled.revoked_human_execution_ids.filter((id) => id !== execId);
            runsCanceledInBatch.add(runId);
            canceledTestTaskIds.add(testTaskId);
            runCanceled = true;
          } else if (runsCanceledInBatch.has(runId)) {
            // Same run was just canceled by an earlier execution in this same batch
            runCanceled = true;
          }

          if (data.dismiss_from_queue) {
            markDismissedInTx(execId);
            dismissedCount += 1;
          }
          revokedCount += 1;
          affectedRunIds.add(runId);
        } else {
          // mode === 'skip_execution': revoke & skip ONLY this execution, advance run & sync WP-*
          actionTaken = 'revoked_and_execution_skipped';
          const curExec = this.requireExecutionRow(execId);
          if (String(curExec.status) === 'waiting_for_human') {
            const skipReason = `human_task_cleaned:${effectiveReason}`.slice(0, 1000);
            const revokeReason = `human_queue_cleanup:skip_execution:${effectiveReason}`.slice(0, 1000);
            this.db
              .prepare(
                `UPDATE test_executions
                 SET status = 'skipped',
                     skip_reason = ?,
                     finished_at = COALESCE(finished_at, ?),
                     lease_expires_at = NULL,
                     remaining_lease_seconds = NULL,
                     human_stage = 'revoked',
                     human_revoked_at = ?,
                     human_revoked_reason = ?,
                     human_resumed = 0,
                     updated_at = ?
                 WHERE id = ?`,
              )
              .run(skipReason, now, now, revokeReason, now, execId);

            if (data.dismiss_from_queue) {
              markDismissedInTx(execId);
              dismissedCount += 1;
            }
            revokedCount += 1;

            recordEvent(this.db, {
              project_id: execProjectId,
              ...this.actorEvent(actor),
              event_type: 'test_execution_human_revoked',
              payload: {
                test_task_id: testTaskId,
                execution_id: execId,
                stage_key: String(snap.row.stage_key),
                case_key: caseKey,
                previous_status: snap.status,
                previous_human_stage: snap.stage,
                human_revoked_reason: revokeReason,
                cleanup_mode: 'skip_execution',
              },
              created_at: now,
            });

            this.skipDependencyCascadesInTx(runId, now);
            this.advanceRun(runId, now, actor, pendingWebhooks);

            const afterAdvanceRun = this.requireRunRow(runId);
            const afterAdvanceStatus = String(afterAdvanceRun.status) as TestRunStatus;
            if (!TERMINAL_RUN_STATUSES.has(afterAdvanceStatus)) {
              const remainingRow = this.db
                .prepare(
                  `SELECT COUNT(*) AS cnt FROM test_executions
                   WHERE run_id = ? AND status IN ('pending', 'running', 'waiting_for_human')`,
                )
                .get(runId) as { cnt: number };
              if (Number(remainingRow.cnt) === 0) {
                // No executable tasks remain after skipping this human task -> finalize run as canceled
                // so no orphan running test run or false release_qualified=true can ever occur.
                const finalCancelReason =
                  `所有剩余待人工配合项已清理跳过：${effectiveReason}`.slice(0, 2000);
                this.db
                  .prepare(
                    `UPDATE test_runs
                     SET status = 'canceled',
                         release_qualified = 0,
                         blocked_reason = ?,
                         completed_at = ?,
                         started_at = COALESCE(started_at, ?),
                         updated_at = ?
                     WHERE id = ?`,
                  )
                  .run(finalCancelReason, now, now, now, runId);
                recordEvent(this.db, {
                  project_id: execProjectId,
                  ...this.actorEvent(actor),
                  event_type: 'test_run_canceled',
                  payload: {
                    test_task_id: testTaskId,
                    reason: finalCancelReason,
                    trigger: 'human_queue_skip_exhausted',
                    revoked_human_execution_ids: [execId],
                  },
                  created_at: now,
                });
                this.syncRunPipelineInTx(runId, 'canceled', actor, now, {
                  cancelReason: finalCancelReason,
                });
                runsCanceledInBatch.add(runId);
                canceledTestTaskIds.add(testTaskId);
                runCanceled = true;
              } else {
                const wh = this.syncRunPipelineInTx(runId, 'human_cleaned', actor, now);
                if (wh) pendingWebhooks.push(wh);
              }
            }
          } else if (data.dismiss_from_queue) {
            markDismissedInTx(execId);
            dismissedCount += 1;
          }
          affectedRunIds.add(runId);
        }

        recordEvent(this.db, {
          project_id: execProjectId,
          ...this.actorEvent(actor),
          event_type: 'test_execution_human_queue_cleaned',
          payload: {
            test_task_id: testTaskId,
            execution_id: execId,
            case_key: caseKey,
            mode: data.mode,
            action: actionTaken,
            previous_human_stage: snap.stage,
            dismiss_from_queue: data.dismiss_from_queue,
            run_canceled: runCanceled,
            co_revoked_execution_ids: coRevokedIds,
            reason: effectiveReason,
          },
          created_at: now,
        });

        const freshRun = this.requireRunRow(runId);
        const freshExec = this.requireExecutionRow(execId);
        succeededCount += 1;
        results.push({
          execution_id: execId,
          test_task_id: testTaskId,
          test_run_id: runId,
          project_id: execProjectId,
          case_key: caseKey,
          status: 'succeeded',
          action: actionTaken,
          idempotent: false,
          previous_human_stage: snap.stage,
          current_human_stage: resolveEffectiveHumanStage(freshExec),
          run_status: String(freshRun.status) as TestRunStatus,
          run_canceled: runCanceled,
          co_revoked_execution_ids: coRevokedIds,
          pipeline_id: pipelineId,
          pipeline_status: loadPipelineStatus(pipelineId),
          reason: effectiveReason,
          cleaned_at: now,
        });
      }

      return {
        cleanedAt: now,
        succeededCount,
        skippedCount,
        failedCount,
        revokedCount,
        dismissedCount,
        canceledTestTaskIds: Array.from(canceledTestTaskIds),
        affectedRunIds: Array.from(affectedRunIds),
        results,
      };
    });

    this.dispatchPendingPipelineWebhooks(pendingWebhooks);

    const freshQueue = this.getHumanQueue(
      { ...(data.project_id ? { project_id: data.project_id } : {}) },
      actor,
    );

    return {
      mode: data.mode,
      reason: effectiveReason,
      cleaned_at: txResult.cleanedAt,
      requested_count: uniqueIds.length,
      succeeded_count: txResult.succeededCount,
      skipped_count: txResult.skippedCount,
      failed_count: txResult.failedCount,
      revoked_count: txResult.revokedCount,
      dismissed_count: txResult.dismissedCount,
      canceled_test_task_ids: txResult.canceledTestTaskIds,
      affected_run_ids: txResult.affectedRunIds,
      results: txResult.results,
      counts: freshQueue.counts,
    };
  }

  private loadValidArtifactIdSet(
    runId: string,
    executionId: string,
    candidateIds: string[],
  ): Set<string> {
    if (candidateIds.length === 0) return new Set();
    const placeholders = candidateIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT id, run_id, execution_id FROM test_artifacts WHERE id IN (${placeholders})`)
      .all(...candidateIds) as Row[];
    return new Set(
      rows
        .filter(
          (r) =>
            String(r.run_id) === runId &&
            (r.execution_id === null || String(r.execution_id) === executionId),
        )
        .map((r) => String(r.id)),
    );
  }

  reportTestResult(
    executionId: string,
    input: unknown,
    actor: AuthActor,
  ): { execution: TestExecutionDTO; run: TestRunDTO; blocked: TestRunBlockedDetail | null } {
    assertRole(actor, AGENT_ROLES, 'Role is not permitted to report test results');
    const data = parseOrThrow(ReportTestResultSchema, input);
    assertNoSecrets(data, 'test result');
    const initial = this.requireExecutionRow(executionId);
    assertProjectAccess(actor, String(initial.project_id));

    let runId = '';
    const pendingWebhooks: WorkflowPipelineWebhookPayload[] = [];
    withImmediateTransaction(this.db, () => {
      const now = nowIso();
      const e = this.requireExecutionRow(executionId);
      runId = String(e.run_id);
      if (String(e.status) !== 'running') {
        throw new HttpError(
          409,
          'EXECUTION_NOT_RUNNING',
          `Cannot report result for execution ${executionId} in status "${String(e.status)}"`,
        );
      }

      const topArtifactIds = Array.from(new Set(data.artifact_ids));
      const snap = parseJson<TestCaseSnapshot>(e.snapshot_json, {} as TestCaseSnapshot);
      const frozenCheckpoints: FrozenTestCheckpoint[] = Array.isArray(snap.checkpoints)
        ? snap.checkpoints
        : [];
      const storedManualResults = parseJson<TestCheckpointResultDTO[]>(
        e.manual_checkpoint_results_json,
        [],
      );
      const cpCandidateArtifactIds = Array.from(
        new Set([
          ...topArtifactIds,
          ...(data.checkpoint_results ?? []).flatMap((r) => r.artifact_ids ?? []),
          ...storedManualResults.flatMap((r) => r.artifact_ids ?? []),
        ]),
      );
      const validArtifactSet = this.loadValidArtifactIdSet(
        runId,
        executionId,
        cpCandidateArtifactIds,
      );

      // Validate top-level artifact_ids first (400 INVALID_ARTIFACT_IDS for backwards compat)
      const invalidTop = topArtifactIds.filter((id) => !validArtifactSet.has(id));
      if (invalidTop.length > 0) {
        throw new HttpError(400, 'INVALID_ARTIFACT_IDS', `Unknown or foreign artifact ids: ${invalidTop.join(', ')}`, {
          invalid: invalidTop,
        });
      }

      // APM-13 AC-3 & APM-38 AC-2: Enforce strict 422 anti-skip checkpoint gate when applicable
      // checkpoints exist, while supporting concrete environment-restricted `warning` skips.
      const validatedCheckpointResults = validateCheckpointResultsForReport({
        frozenCheckpoints,
        submittedResults: data.checkpoint_results,
        storedManualResults,
        topLevelResult: data.result,
        validArtifactIds: validArtifactSet,
      });

      // APM-38 AC-2: Prevent perfunctory empty-talk warning reports at top level as well
      const explicitSkipReason = (data.skip_reason ?? '').trim();
      if (data.result === 'warning') {
        const cpSkipReasons = validatedCheckpointResults
          .filter((r) => r.status === 'warning')
          .map((r) => (r.skip_reason ?? '').trim() || (r.observed ?? '').trim())
          .filter((s) => s.length > 0);
        const topReasonCandidate = explicitSkipReason || data.summary.trim();
        const topCheck = isInsufficientWarningReason(topReasonCandidate);
        const hasConcreteCpReason = cpSkipReasons.some(
          (r) => !isInsufficientWarningReason(r).insufficient,
        );
        if (topCheck.insufficient && !hasConcreteCpReason) {
          throw new HttpError(
            422,
            'WARNING_REASON_INSUFFICIENT',
            `Warning 上报说明过于敷衍或为空：${topCheck.reason}。请通过 skip_reason 或 summary 写明具体受限环境与客观原因（例如：iOS 模拟器无微信且不能安装，跳过原生微信登录自动化）。`,
            {
              summary: data.summary,
              skip_reason: explicitSkipReason || null,
            },
          );
        }
      }

      const derivedWarningSkipReason =
        data.result === 'warning'
          ? explicitSkipReason ||
            Array.from(
              new Set(
                validatedCheckpointResults
                  .filter((r) => r.status === 'warning' && (r.skip_reason ?? '').trim().length > 0)
                  .map((r) => (r.skip_reason ?? '').trim()),
              ),
            )
              .join('；')
              .slice(0, 2000) ||
            null
          : null;

      const allBoundArtifactIds = Array.from(
        new Set([
          ...topArtifactIds,
          ...validatedCheckpointResults.flatMap((r) => r.artifact_ids ?? []),
        ]),
      );
      if (allBoundArtifactIds.length > 0) {
        const placeholders = allBoundArtifactIds.map(() => '?').join(',');
        this.db
          .prepare(`UPDATE test_artifacts SET execution_id = ? WHERE id IN (${placeholders})`)
          .run(executionId, ...allBoundArtifactIds);
      }
      this.db
        .prepare(
          `UPDATE test_executions SET status = ?, result = ?, summary = ?, skip_reason = COALESCE(?, skip_reason), error_detail = ?, metrics_json = ?,
             artifact_ids_json = ?, checkpoint_results_json = ?, finished_at = ?, updated_at = ?
           WHERE id = ? AND status = 'running'`,
        )
        .run(
          data.result,
          data.result,
          data.summary,
          derivedWarningSkipReason,
          data.error_detail ?? null,
          data.metrics ? JSON.stringify(data.metrics) : null,
          JSON.stringify(allBoundArtifactIds),
          JSON.stringify(validatedCheckpointResults),
          now,
          now,
          executionId,
        );
      const run = this.db.prepare('SELECT * FROM test_runs WHERE id = ?').get(runId) as
        | Row
        | undefined;
      if (!run) {
        throw new HttpError(404, 'TEST_RUN_NOT_FOUND', `Test run "${runId}" not found`);
      }
      recordEvent(this.db, {
        project_id: String(e.project_id),
        ...this.actorEvent(actor),
        event_type: 'test_result_reported',
        payload: {
          test_task_id: String(run.test_task_id),
          execution_id: executionId,
          stage_key: String(e.stage_key),
          case_key: String(e.case_key),
          result: data.result,
          artifact_count: allBoundArtifactIds.length,
          checkpoint_result_count: validatedCheckpointResults.length,
        },
        created_at: now,
      });

      if (String(run.status) === 'blocked') {
        // Late report on an already blocked run (e.g. fail_fast siblings still running):
        // record it and fold extra failures of the blocking stage into the block detail.
        const detail = parseJson<TestRunBlockedDetail | null>(run.blocked_detail_json, null);
        if (detail && data.result === 'failed' && detail.stage_key === String(e.stage_key)) {
          detail.failed_cases.push({
            execution_id: executionId,
            case_key: String(e.case_key),
            title: String(e.title),
            summary: data.summary,
            error_detail: data.error_detail ?? null,
          });
          this.db
            .prepare('UPDATE test_runs SET blocked_detail_json = ?, updated_at = ? WHERE id = ?')
            .run(JSON.stringify(detail), now, runId);
        }
      } else {
        this.db.prepare('UPDATE test_runs SET updated_at = ? WHERE id = ?').run(now, runId);
        this.advanceRun(runId, now, actor, pendingWebhooks);
        const afterRun = this.db.prepare('SELECT status FROM test_runs WHERE id = ?').get(runId) as
          | { status: string }
          | undefined;
        if (afterRun && !TERMINAL_RUN_STATUSES.has(String(afterRun.status) as TestRunStatus)) {
          const wh = this.syncRunPipelineInTx(runId, 'result_reported', actor, now);
          if (wh) pendingWebhooks.push(wh);
        }
      }
    });

    this.dispatchPendingPipelineWebhooks(pendingWebhooks);
    const run = toTestRunDTO(this.requireRunRow(runId));
    return {
      execution: toExecutionDTO(this.requireExecutionRow(executionId), run.test_task_id, Date.now()),
      run,
      blocked: run.status === 'blocked' ? run.blocked_detail : null,
    };
  }

  recoverStaleTestExecutions(
    target: { execution_id?: string; test_task_id?: string },
    input: unknown,
    actor: AuthActor,
  ): { recovered: TestExecutionDTO[]; run: TestRunDTO | null } {
    assertRole(actor, RECOVER_ROLES, 'Only admin or orchestrator can recover stale test executions');
    const data = parseOrThrow(RecoverStaleTestExecutionSchema, input);
    assertNoSecrets(data, 'test recovery');
    if (!target.execution_id && !target.test_task_id) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'execution_id or test_task_id is required');
    }
    let runRow: Row;
    if (target.execution_id) {
      const e = this.requireExecutionRow(target.execution_id);
      assertProjectAccess(actor, String(e.project_id));
      if (String(e.status) === 'waiting_for_human') {
        throw new HttpError(
          409,
          'EXECUTION_WAITING_FOR_HUMAN',
          `Execution ${target.execution_id} is in status "waiting_for_human" (lease countdown is paused; use resume_test_execution_from_human instead)`,
        );
      }
      if (String(e.status) !== 'running') {
        throw new HttpError(409, 'EXECUTION_NOT_RUNNING', `Execution is in status "${String(e.status)}"`);
      }
      if (!data.force && e.lease_expires_at !== null && Date.parse(String(e.lease_expires_at)) >= Date.now()) {
        throw new HttpError(
          409,
          'LEASE_NOT_EXPIRED',
          `Execution lease is still valid until ${String(e.lease_expires_at)} (pass force=true to override)`,
        );
      }
      runRow = this.requireRunRow(String(e.run_id));
    } else {
      runRow = this.requireRunRow(target.test_task_id as string);
      assertProjectAccess(actor, String(runRow.project_id));
    }
    const pendingWebhooks: WorkflowPipelineWebhookPayload[] = [];
    const recovered = withImmediateTransaction(this.db, () =>
      this.recoverExpiredInTx(
        target.execution_id ? { execution_id: target.execution_id } : { run_id: String(runRow.id) },
        nowIso(),
        actor,
        { force: data.force, action: data.action, reason: data.reason, pendingWebhooks },
      ),
    );
    this.dispatchPendingPipelineWebhooks(pendingWebhooks);
    return { recovered, run: toTestRunDTO(this.requireRunRow(String(runRow.id))) };
  }

  // =================================================================
  // Evidence artifacts
  // =================================================================

  saveTestArtifact(
    executionId: string,
    payload: { filename: string; mime_type: string; kind: TestArtifactKind; buffer: Buffer },
    actor: AuthActor,
  ): TestArtifactDTO {
    assertRole(actor, AGENT_ROLES, 'Role is not permitted to upload test evidence');
    if (payload.buffer.byteLength === 0) {
      throw new HttpError(400, 'EMPTY_ARTIFACT', 'Artifact file cannot be empty');
    }
    if (payload.buffer.byteLength > MAX_ARTIFACT_BYTES) {
      throw new HttpError(413, 'ARTIFACT_TOO_LARGE', `Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`);
    }
    const e = this.requireExecutionRow(executionId);
    const projectId = String(e.project_id);
    assertProjectAccess(actor, projectId);
    const status = String(e.status);
    if (resolveEffectiveHumanStage(e) === 'revoked') {
      throw new HttpError(
        409,
        'HUMAN_TASK_REVOKED',
        `Cannot attach evidence to revoked human task execution ${executionId}`,
      );
    }
    if (status === 'pending' || status === 'skipped' || intToBool(e.inherited)) {
      throw new HttpError(
        409,
        'EXECUTION_NOT_ATTACHABLE',
        `Cannot attach evidence to execution in status "${status}"${intToBool(e.inherited) ? ' (inherited read-only)' : ''}`,
      );
    }

    const safeName = sanitizeFilename(payload.filename);
    assertNoSecrets(safeName, 'artifact filename');
    const ext = path.extname(safeName).toLowerCase();
    const rawMime = (payload.mime_type || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const isImage = ALLOWED_TEST_ARTIFACT_IMAGE_EXTS.has(ext) && (rawMime.startsWith('image/') || rawMime === 'application/octet-stream');
    const isVideo = ALLOWED_TEST_ARTIFACT_VIDEO_EXTS.has(ext) && (rawMime.startsWith('video/') || rawMime === 'application/octet-stream');
    const isText =
      ALLOWED_TEST_ARTIFACT_TEXT_EXTS.has(ext) &&
      (rawMime.startsWith('text/') ||
        rawMime === 'application/json' ||
        rawMime === 'application/xml' ||
        rawMime === 'application/x-yaml' ||
        rawMime === 'application/octet-stream');
    const isBinaryPackage =
      ALLOWED_TEST_ARTIFACT_BINARY_EXTS.has(ext) &&
      rawMime !== 'text/html' &&
      rawMime !== 'image/svg+xml';
    if (!isImage && !isVideo && !isText && !isBinaryPackage) {
      throw new HttpError(
        415,
        'UNSUPPORTED_ARTIFACT_TYPE',
        `Unsupported test artifact type (${ext || 'no extension'} / ${rawMime}). Allowed: images, videos (.mp4/.webm/.mov/.mkv), text/log/report files, and archive/package attachments (.zip/.apk/.ipa/.dmg/.pdf/.tar/.gz).`,
      );
    }
    if (isText) {
      assertNoSecrets(payload.buffer.toString('utf8'), 'test artifact');
    }
    // Text artifacts are always served as plain/JSON types (never as active HTML).
    const resolvedMime = isText
      ? (EXT_MIME[ext] ?? 'text/plain')
      : isBinaryPackage
        ? (EXT_MIME[ext] ?? (rawMime || 'application/octet-stream'))
        : rawMime !== 'application/octet-stream'
          ? rawMime
          : (EXT_MIME[ext] ?? 'application/octet-stream');

    const id = crypto.randomUUID();
    const sha256 = crypto.createHash('sha256').update(payload.buffer).digest('hex');
    const runId = String(e.run_id);
    const rootDir = path.resolve(this.artifactsDir);
    const targetDir = path.resolve(rootDir, 'test-runs', projectId, runId);
    const targetPath = path.resolve(targetDir, `${id}-${safeName}`);
    if (!targetPath.startsWith(`${rootDir}${path.sep}`)) {
      throw new HttpError(400, 'INVALID_PATH', 'Resolved artifact path escapes storage root');
    }
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(targetPath, payload.buffer);
    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO test_artifacts (id, run_id, execution_id, project_id, kind, filename, storage_path, mime_type, size_bytes, sha256, created_by_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          runId,
          executionId,
          projectId,
          payload.kind,
          safeName,
          path.relative(rootDir, targetPath),
          resolvedMime,
          payload.buffer.byteLength,
          sha256,
          actor.display_name ?? actor.name,
          now,
        );
      const run = this.db.prepare('SELECT test_task_id FROM test_runs WHERE id = ?').get(runId) as Row;
      recordEvent(this.db, {
        project_id: projectId,
        ...this.actorEvent(actor),
        event_type: 'test_artifact_uploaded',
        payload: {
          test_task_id: String(run.test_task_id),
          execution_id: executionId,
          artifact_id: id,
          kind: payload.kind,
          filename: safeName,
          size_bytes: payload.buffer.byteLength,
          sha256,
        },
        created_at: now,
      });
    });
    return toTestArtifactDTO(this.db.prepare('SELECT * FROM test_artifacts WHERE id = ?').get(id) as Row);
  }

  readTestArtifact(artifactId: string, actor: AuthActor): { meta: TestArtifactDTO; buffer: Buffer } {
    assertRole(actor, RUN_STATUS_ROLES);
    const row = this.db.prepare('SELECT * FROM test_artifacts WHERE id = ?').get(artifactId) as Row | undefined;
    if (!row) throw new HttpError(404, 'TEST_ARTIFACT_NOT_FOUND', `Test artifact "${artifactId}" not found`);
    const meta = toTestArtifactDTO(row);
    if (!hasProjectAccess(actor, meta.project_id)) {
      throw new HttpError(403, 'PROJECT_SCOPE_DENIED', `Actor is not authorized to access project "${meta.project_id}"`);
    }
    const rootDir = path.resolve(this.artifactsDir);
    const abs = path.resolve(rootDir, String(row.storage_path));
    if (!abs.startsWith(`${rootDir}${path.sep}`)) {
      throw new HttpError(400, 'INVALID_PATH', 'Stored artifact path is invalid');
    }
    if (!fs.existsSync(abs)) throw new HttpError(404, 'ARTIFACT_FILE_MISSING', 'Artifact file missing on disk');
    return { meta, buffer: fs.readFileSync(abs) };
  }

  async readTestArtifactContent(
    artifactId: string,
    options: {
      page?: number;
      page_size?: number;
      tail?: boolean;
      q?: string;
    },
    actor: AuthActor,
  ): Promise<ArtifactContentResponse> {
    assertRole(actor, RUN_STATUS_ROLES);
    const row = this.db.prepare('SELECT * FROM test_artifacts WHERE id = ?').get(artifactId) as Row | undefined;
    if (!row) throw new HttpError(404, 'TEST_ARTIFACT_NOT_FOUND', `Test artifact "${artifactId}" not found`);
    const meta = toTestArtifactDTO(row);
    if (!hasProjectAccess(actor, meta.project_id)) {
      throw new HttpError(403, 'PROJECT_SCOPE_DENIED', `Actor is not authorized to access project "${meta.project_id}"`);
    }
    const rootDir = path.resolve(this.artifactsDir);
    const abs = path.resolve(rootDir, String(row.storage_path));
    if (!abs.startsWith(`${rootDir}${path.sep}`)) {
      throw new HttpError(400, 'INVALID_PATH', 'Stored artifact path is invalid');
    }
    if (!fs.existsSync(abs)) throw new HttpError(404, 'ARTIFACT_FILE_MISSING', 'Artifact file missing on disk');

    const mappedKind =
      meta.kind === 'log' || meta.kind === 'report_json' ? 'test_log' : 'other';
    if (!isTextArtifact(meta.filename, meta.mime_type, mappedKind)) {
      throw new HttpError(
        415,
        'UNSUPPORTED_ARTIFACT_CONTENT_TYPE',
        `Test artifact "${meta.filename}" (${meta.mime_type}) is a non-text/binary file and does not support line pagination.`,
      );
    }

    const probeBuf = Buffer.alloc(8192);
    let probeLen = 0;
    const fd = fs.openSync(abs, 'r');
    try {
      probeLen = fs.readSync(fd, probeBuf, 0, probeBuf.byteLength, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (looksLikeBinaryBytes(probeBuf.subarray(0, probeLen))) {
      throw new HttpError(
        415,
        'UNSUPPORTED_ARTIFACT_CONTENT_TYPE',
        `Test artifact "${meta.filename}" contains binary data and cannot be read as paginated text lines.`,
      );
    }

    const pageSize = Math.min(
      1000,
      Math.max(1, Math.floor(options.page_size ?? 200)),
    );
    const requestedPage = Math.max(1, Math.floor(options.page ?? 1));
    const tail = Boolean(options.tail);
    const query = options.q !== undefined && options.q.length > 0 ? options.q : undefined;
    const queryLower = query !== undefined ? query.toLowerCase() : null;

    let rawTotalLines = 0;
    let matchedTotalLines = 0;
    const pageStartMatchIndex = (requestedPage - 1) * pageSize + 1;
    const pageEndMatchIndex = requestedPage * pageSize;
    const collected: ArtifactContentLineDTO[] = [];

    const ring: ArtifactContentLineDTO[] = tail ? new Array(pageSize) : [];
    let ringWriteIdx = 0;
    let ringCount = 0;

    const stream = fs.createReadStream(abs, {
      encoding: 'utf8',
      highWaterMark: 64 * 1024,
    });
    const rl = readline.createInterface({
      input: stream,
      crlfDelay: Infinity,
    });

    try {
      for await (const line of rl) {
        rawTotalLines += 1;
        if (queryLower !== null && !line.toLowerCase().includes(queryLower)) {
          continue;
        }
        matchedTotalLines += 1;
        if (tail) {
          ring[ringWriteIdx] = { line_number: rawTotalLines, text: line };
          ringWriteIdx = (ringWriteIdx + 1) % pageSize;
          if (ringCount < pageSize) ringCount += 1;
        } else if (
          matchedTotalLines >= pageStartMatchIndex &&
          matchedTotalLines <= pageEndMatchIndex
        ) {
          collected.push({ line_number: rawTotalLines, text: line });
        }
      }
    } finally {
      rl.close();
      stream.destroy();
    }

    const totalPages = matchedTotalLines === 0 ? 0 : Math.ceil(matchedTotalLines / pageSize);
    const effectivePage = tail ? (totalPages === 0 ? 1 : totalPages) : requestedPage;

    let lines: ArtifactContentLineDTO[];
    if (tail) {
      if (matchedTotalLines === 0) {
        lines = [];
      } else {
        const lastPageItemCount = matchedTotalLines - (totalPages - 1) * pageSize;
        const startOffsetInRing =
          ringCount < pageSize
            ? ringCount - lastPageItemCount
            : (ringWriteIdx + (pageSize - lastPageItemCount)) % pageSize;
        lines = new Array(lastPageItemCount);
        for (let i = 0; i < lastPageItemCount; i++) {
          lines[i] = ring[(startOffsetInRing + i) % pageSize];
        }
      }
    } else {
      lines = collected;
    }

    const startLine = lines.length > 0 ? lines[0].line_number : 0;
    const endLine = lines.length > 0 ? lines[lines.length - 1].line_number : 0;

    return {
      artifact_id: meta.id,
      filename: meta.filename,
      mime_type: meta.mime_type,
      file_size: meta.size_bytes,
      page: effectivePage,
      page_size: pageSize,
      total_lines: matchedTotalLines,
      raw_total_lines: rawTotalLines,
      total_pages: totalPages,
      start_line: startLine,
      end_line: endLine,
      has_prev: effectivePage > 1 && totalPages > 0,
      has_next: effectivePage < totalPages,
      tail,
      ...(query !== undefined ? { query } : {}),
      lines,
    };
  }
}

/**
 * APM-7 AC-1: Lightweight Test Hub situational awareness blocks embedded inside
 * `get_project_snapshot` (`active_test_runs`, `blocked_test_runs`, and
 * `unlinked_failed_executions`).
 */
export function buildTestHubProjectSnapshot(
  db: Db,
  projectId: string,
  nowMs: number,
): {
  active_test_runs: ActiveTestRunSnapshotDTO[];
  blocked_test_runs: BlockedTestRunSnapshotDTO[];
  unlinked_failed_executions: UnlinkedFailedExecutionSnapshotDTO[];
  waiting_human_executions: WaitingHumanExecutionDTO[];
} {
  const projectRow = db
    .prepare('SELECT name FROM projects WHERE id = ?')
    .get(projectId) as { name: string } | undefined;
  const projectName = projectRow ? String(projectRow.name) : projectId;

  const runRows = db
    .prepare('SELECT * FROM test_runs WHERE project_id = ? ORDER BY seq DESC')
    .all(projectId) as Row[];
  if (runRows.length === 0) {
    return {
      active_test_runs: [],
      blocked_test_runs: [],
      unlinked_failed_executions: [],
      waiting_human_executions: [],
    };
  }

  const childrenByParentId = new Map<string, string[]>();
  const qualifiedRootIds = new Set<string>();
  for (const r of runRows) {
    const id = String(r.id);
    const rootId = r.root_run_id ? String(r.root_run_id) : id;
    const st = String(r.status);
    if ((st === 'passed' || st === 'passed_with_warnings') && intToBool(r.release_qualified)) {
      qualifiedRootIds.add(rootId);
    }
    if (r.parent_run_id) {
      const pid = String(r.parent_run_id);
      const list = childrenByParentId.get(pid) ?? [];
      list.push(String(r.test_task_id));
      childrenByParentId.set(pid, list);
    }
  }

  const stageRows = db
    .prepare(
      'SELECT * FROM test_run_stages WHERE project_id = ? ORDER BY stage_order ASC, stage_key ASC',
    )
    .all(projectId) as Row[];
  const stagesByRunId = new Map<string, Row[]>();
  const stageNameByRunAndKey = new Map<string, string>();
  for (const s of stageRows) {
    const rid = String(s.run_id);
    const list = stagesByRunId.get(rid) ?? [];
    list.push(s);
    stagesByRunId.set(rid, list);
    stageNameByRunAndKey.set(`${rid}::${String(s.stage_key)}`, String(s.name));
  }

  const execRows = db
    .prepare(
      'SELECT * FROM test_executions WHERE project_id = ? ORDER BY stage_order ASC, case_order ASC, case_key ASC',
    )
    .all(projectId) as Row[];
  const execsByRunId = new Map<string, Row[]>();
  for (const e of execRows) {
    const rid = String(e.run_id);
    const list = execsByRunId.get(rid) ?? [];
    list.push(e);
    execsByRunId.set(rid, list);
  }

  const artifactRows = db
    .prepare(
      'SELECT id, execution_id, kind, filename, mime_type, size_bytes, created_at FROM test_artifacts WHERE project_id = ? ORDER BY created_at ASC',
    )
    .all(projectId) as Row[];
  const artIdsByExecId = new Map<string, string[]>();
  const artById = new Map<string, HumanExecutionArtifactDTO>();
  for (const a of artifactRows) {
    const dto = toHumanExecutionArtifactDTO(a);
    artById.set(dto.id, dto);
    if (a.execution_id) {
      const eid = String(a.execution_id);
      const list = artIdsByExecId.get(eid) ?? [];
      list.push(dto.id);
      artIdsByExecId.set(eid, list);
    }
  }

  const taskRows = db
    .prepare(
      'SELECT key, source_test_execution_id FROM tasks WHERE project_id = ? AND source_test_execution_id IS NOT NULL',
    )
    .all(projectId) as Row[];
  const taskKeysByExecId = new Map<string, string[]>();
  for (const t of taskRows) {
    const eid = String(t.source_test_execution_id);
    const list = taskKeysByExecId.get(eid) ?? [];
    list.push(String(t.key));
    taskKeysByExecId.set(eid, list);
  }

  const activeTestRuns: ActiveTestRunSnapshotDTO[] = [];
  const blockedTestRuns: BlockedTestRunSnapshotDTO[] = [];
  const unlinkedFailedExecutions: UnlinkedFailedExecutionSnapshotDTO[] = [];
  const waitingHumanExecutions: WaitingHumanExecutionDTO[] = [];

  for (const r of runRows) {
    const runId = String(r.id);
    const testTaskId = String(r.test_task_id);
    const rootRunId = r.root_run_id ? String(r.root_run_id) : runId;
    const status = String(r.status) as TestRunStatus;
    const variantKey =
      r.variant_key === null || r.variant_key === undefined ? null : String(r.variant_key);
    const specRef = r.spec_ref === null || r.spec_ref === undefined ? null : String(r.spec_ref);
    const scope = (r.scope === 'delta_plus_smoke' ? 'delta_plus_smoke' : 'full') as TestVariantScope;
    const artifact = parseJson<TestBuildArtifact>(r.artifact_json, { version: '', commits: [] });
    const runExecs = execsByRunId.get(runId) ?? [];
    const runStages = stagesByRunId.get(runId) ?? [];

    // Compute per-execution and per-run checkpoint summaries + waiting_human_executions
    const runCpStats = emptyCheckpointStats();
    const runFailedCps: TestCheckpointIssueDTO[] = [];
    const runWarningCps: TestCheckpointIssueDTO[] = [];
    const execSummaryMap = new Map<
      string,
      ReturnType<typeof computeExecutionCheckpointSummary>
    >();
    let runWaitingHumanCount = 0;

    for (const e of runExecs) {
      const eid = String(e.id);
      const stageKey = String(e.stage_key);
      const stageName = stageNameByRunAndKey.get(`${runId}::${stageKey}`) ?? stageKey;
      const snap = parseJson<TestCaseSnapshot>(e.snapshot_json, {} as TestCaseSnapshot);
      const cpResults = parseJson<TestCheckpointResultDTO[]>(e.checkpoint_results_json, []);
      const manualResults = parseJson<TestCheckpointResultDTO[]>(
        e.manual_checkpoint_results_json,
        [],
      );
      const cpSummary = computeExecutionCheckpointSummary({
        execution_id: eid,
        stage_key: stageKey,
        stage_name: stageName,
        case_key: String(e.case_key),
        case_title: String(e.title),
        frozenCheckpoints: Array.isArray(snap.checkpoints) ? snap.checkpoints : [],
        checkpointResults: cpResults,
        manualCheckpointResults: manualResults,
      });
      execSummaryMap.set(eid, cpSummary);
      addCheckpointStats(runCpStats, cpSummary.stats);
      runFailedCps.push(...cpSummary.failed_checkpoints);
      runWarningCps.push(...cpSummary.warning_checkpoints);

      const rawHumanStage = resolveEffectiveHumanStage(e);
      if (
        String(e.status) === 'waiting_for_human' &&
        rawHumanStage !== 'revoked' &&
        !TERMINAL_RUN_STATUSES.has(status)
      ) {
        runWaitingHumanCount += 1;
        const explicitWaitArts = parseJson<string[]>(e.waiting_artifact_ids_json, []);
        const waitArtIds =
          explicitWaitArts.length > 0
            ? Array.from(new Set(explicitWaitArts))
            : Array.from(
                new Set([
                  ...parseJson<string[]>(e.artifact_ids_json, []),
                  ...(artIdsByExecId.get(eid) ?? []),
                ]),
              );
        const cpKey =
          e.waiting_checkpoint_key === null || e.waiting_checkpoint_key === undefined
            ? null
            : String(e.waiting_checkpoint_key);
        const stageVal = rawHumanStage ?? 'awaiting_action';
        waitingHumanExecutions.push({
          project_id: projectId,
          project_name: projectName,
          test_task_id: testTaskId,
          test_run_id: runId,
          run_status: status,
          suite_name: String(r.suite_name ?? ''),
          round: Number(r.round ?? 1),
          artifact_version: artifact.version || undefined,
          execution_id: eid,
          case_key: String(e.case_key),
          case_title: String(e.title),
          title: String(e.title),
          stage_key: stageKey,
          stage_name: stageName,
          checkpoint_key: cpKey,
          waiting_checkpoint_key: cpKey,
          human_stage: stageVal,
          human_action_type:
            e.human_action_type === null || e.human_action_type === undefined
              ? null
              : (String(e.human_action_type) as HumanActionType),
          operation_guide:
            e.operation_guide === null || e.operation_guide === undefined
              ? null
              : String(e.operation_guide),
          instruction_for_human:
            e.instruction_for_human === null || e.instruction_for_human === undefined
              ? null
              : String(e.instruction_for_human),
          waiting_artifact_ids: waitArtIds,
          artifact_ids: waitArtIds,
          artifact_urls: waitArtIds.map((id) => `/api/test-artifacts/${id}`),
          artifacts: resolveArtifactsForIds(waitArtIds, artById),
          human_refresh_count:
            e.human_refresh_count === null || e.human_refresh_count === undefined
              ? 0
              : Number(e.human_refresh_count),
          paused_at: e.paused_at === null || e.paused_at === undefined ? null : String(e.paused_at),
          human_started_at:
            e.human_started_at === null || e.human_started_at === undefined
              ? null
              : String(e.human_started_at),
          human_refresh_requested_at:
            e.human_refresh_requested_at === null || e.human_refresh_requested_at === undefined
              ? null
              : String(e.human_refresh_requested_at),
          human_outcome:
            e.human_outcome === null || e.human_outcome === undefined
              ? null
              : (String(e.human_outcome) as HumanOutcome),
          human_revoked_at:
            e.human_revoked_at === null || e.human_revoked_at === undefined
              ? null
              : String(e.human_revoked_at),
          human_revoked_reason:
            e.human_revoked_reason === null || e.human_revoked_reason === undefined
              ? null
              : String(e.human_revoked_reason),
          remaining_lease_seconds:
            e.remaining_lease_seconds === null || e.remaining_lease_seconds === undefined
              ? null
              : Number(e.remaining_lease_seconds),
          variant_key: variantKey,
          spec_ref: specRef,
          webhook_status:
            e.webhook_status === null || e.webhook_status === undefined
              ? null
              : (String(e.webhook_status) as HumanWebhookDeliveryStatus),
          webhook_event_type:
            e.webhook_event_type === null || e.webhook_event_type === undefined
              ? null
              : (String(e.webhook_event_type) as HumanExecutionWebhookEventType),
          webhook_dispatched_at:
            e.webhook_dispatched_at === null || e.webhook_dispatched_at === undefined
              ? null
              : String(e.webhook_dispatched_at),
          webhook_last_http_status:
            e.webhook_last_http_status === null || e.webhook_last_http_status === undefined
              ? null
              : Number(e.webhook_last_http_status),
          webhook_last_error:
            e.webhook_last_error === null || e.webhook_last_error === undefined
              ? null
              : String(e.webhook_last_error),
        });
      }
    }

    if (status === 'queued' || status === 'running') {
      const counts: Record<TestExecutionStatus, number> & { inherited: number } = {
        ...emptyCounts(),
        inherited: 0,
      };
      let staleCount = 0;
      for (const e of runExecs) {
        const es = String(e.status) as TestExecutionStatus;
        counts[es] += 1;
        if (intToBool(e.inherited)) counts.inherited += 1;
        if (es === 'running' && e.lease_expires_at !== null && Date.parse(String(e.lease_expires_at)) < nowMs) {
          staleCount += 1;
        }
      }
      let currentStage: string | null = null;
      let currentStageName: string | null = null;
      let pendingBlock = false;
      for (const st of runStages) {
        const sk = String(st.stage_key);
        const stExecs = runExecs.filter((e) => String(e.stage_key) === sk);
        const nonTerm = stExecs.filter((e) => isNonTerminalExec(String(e.status))).length;
        const failedCnt = stExecs.filter((e) => String(e.status) === 'failed').length;
        if (currentStage === null && (nonTerm > 0 || failedCnt > 0)) {
          currentStage = sk;
          currentStageName = String(st.name);
        }
        if (
          failedCnt > 0 &&
          nonTerm > 0 &&
          String(st.failure_policy) === 'finish_stage_then_block'
        ) {
          pendingBlock = true;
        }
      }
      const total = runExecs.length;
      const finished = counts.passed + counts.warning + counts.failed + counts.skipped;
      activeTestRuns.push({
        test_run_id: runId,
        test_task_id: testTaskId,
        root_run_id: rootRunId,
        suite_id: String(r.suite_id),
        suite_key: String(r.suite_key),
        suite_name: String(r.suite_name),
        variant_key: variantKey,
        spec_ref: specRef,
        scope,
        status,
        round: Number(r.round),
        rerun_mode: String(r.rerun_mode) as TestRerunMode,
        version: artifact.version,
        build_number: artifact.build_number ?? null,
        channel: artifact.channel ?? null,
        current_stage: currentStage,
        current_stage_name: currentStageName,
        progress: {
          total,
          finished,
          percent: total === 0 ? 100 : Math.round((finished / total) * 1000) / 10,
          counts,
        },
        checkpoint_stats: runCpStats,
        waiting_human_count: runWaitingHumanCount,
        stale_executions_count: staleCount,
        pending_block: pendingBlock,
        started_at: r.started_at === null ? null : String(r.started_at),
        created_at: String(r.created_at),
        updated_at: String(r.updated_at),
      });
    }

    const childTestTaskIds = childrenByParentId.get(runId) ?? [];
    if (status === 'blocked' && childTestTaskIds.length === 0) {
      const detail = parseJson<TestRunBlockedDetail | null>(r.blocked_detail_json, null);
      const failedExecs = runExecs.filter((e) => String(e.status) === 'failed');
      const runLinkedKeys = new Set<string>();
      let unlinkedCnt = 0;
      for (const fe of failedExecs) {
        const eid = String(fe.id);
        const keys = Array.from(
          new Set([
            ...parseJson<string[]>(fe.linked_task_keys_json, []),
            ...(taskKeysByExecId.get(eid) ?? []),
          ]),
        );
        if (keys.length === 0) unlinkedCnt += 1;
        for (const k of keys) runLinkedKeys.add(k);
      }
      blockedTestRuns.push({
        test_run_id: runId,
        test_task_id: testTaskId,
        root_run_id: rootRunId,
        parent_run_id: r.parent_run_id === null ? null : String(r.parent_run_id),
        suite_id: String(r.suite_id),
        suite_key: String(r.suite_key),
        suite_name: String(r.suite_name),
        variant_key: variantKey,
        spec_ref: specRef,
        scope,
        round: Number(r.round),
        rerun_mode: String(r.rerun_mode) as TestRerunMode,
        version: artifact.version,
        build_number: artifact.build_number ?? null,
        channel: artifact.channel ?? null,
        blocked_stage_key: detail?.stage_key ?? null,
        blocked_stage_name: detail?.stage_name ?? null,
        mode: detail?.mode ?? null,
        failure_policy: detail?.failure_policy ?? null,
        blocked_reason: r.blocked_reason === null ? null : String(r.blocked_reason),
        failed_count: failedExecs.length,
        unlinked_failed_count: unlinkedCnt,
        failed_case_keys: failedExecs.map((e) => String(e.case_key)),
        linked_task_keys: Array.from(runLinkedKeys),
        child_test_task_ids: childTestTaskIds,
        checkpoint_stats: runCpStats,
        failed_checkpoints: runFailedCps,
        warning_checkpoints: runWarningCps,
        blocked_at: detail?.blocked_at ?? (r.completed_at === null ? null : String(r.completed_at)),
      });
    }

    if (!qualifiedRootIds.has(rootRunId)) {
      for (const e of runExecs) {
        if (String(e.status) !== 'failed') continue;
        const eid = String(e.id);
        const linkedKeys = Array.from(
          new Set([
            ...parseJson<string[]>(e.linked_task_keys_json, []),
            ...(taskKeysByExecId.get(eid) ?? []),
          ]),
        );
        if (linkedKeys.length > 0) continue;
        const stageKey = String(e.stage_key);
        const stageName = stageNameByRunAndKey.get(`${runId}::${stageKey}`) ?? stageKey;
        const artIds = Array.from(
          new Set([
            ...parseJson<string[]>(e.artifact_ids_json, []),
            ...(artIdsByExecId.get(eid) ?? []),
          ]),
        );
        const execCp = execSummaryMap.get(eid) ?? {
          stats: emptyCheckpointStats(),
          failed_checkpoints: [],
          warning_checkpoints: [],
        };
        unlinkedFailedExecutions.push({
          test_run_id: runId,
          test_task_id: testTaskId,
          root_run_id: rootRunId,
          round: Number(r.round),
          run_status: status,
          suite_id: String(r.suite_id),
          suite_key: String(r.suite_key),
          variant_key: variantKey,
          spec_ref: specRef,
          scope,
          execution_id: eid,
          case_key: String(e.case_key),
          case_title: String(e.title),
          stage_key: stageKey,
          stage_name: stageName,
          summary: e.summary === null ? null : String(e.summary),
          error_detail: e.error_detail === null ? null : String(e.error_detail),
          artifact_ids: artIds,
          artifact_urls: artIds.map((id) => `/api/test-artifacts/${id}`),
          checkpoint_stats: execCp.stats,
          failed_checkpoints: execCp.failed_checkpoints,
          warning_checkpoints: execCp.warning_checkpoints,
          version: artifact.version,
          build_number: artifact.build_number ?? null,
          channel: artifact.channel ?? null,
          commits: artifact.commits ?? [],
          finished_at: e.finished_at === null ? null : String(e.finished_at),
        });
      }
    }
  }

  return {
    active_test_runs: activeTestRuns,
    blocked_test_runs: blockedTestRuns,
    unlinked_failed_executions: unlinkedFailedExecutions,
    waiting_human_executions: waitingHumanExecutions,
  };
}
