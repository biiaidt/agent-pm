import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  ACTIVE_RUN_STATUSES,
  AbortRunSchema,
  ChangePasswordSchema,
  ClearAndonSchema,
  CreateProjectSchema,
  CreateSubmissionSchema,
  CreateTaskSchema,
  CreateTokenSchema,
  CreateUserSchema,
  GetProjectContextFiltersSchema,
  GetTaskKnowledgePackSchema,
  HeartbeatRunSchema,
  RaiseAndonSchema,
  RecordMeasurementChecksSchema,
  RecoverStaleRunSchema,
  ResetUserPasswordSchema,
  ReviewSubmissionSchema,
  SNAPSHOT_SUMMARY_CONTEXT_INDEX_LIMIT,
  SnapshotDetailLevelSchema,
  SubmitAuditVerdictSchema,
  SubmitRunReportSchema,
  TaskFeedbackSchema,
  UpdateProjectSchema,
  UpdateSubmissionSchema,
  UpdateTaskSchema,
  UpdateUserSchema,
  UploadRunArtifactSchema,
  UpsertContextBlockSchema,
  ClaimTaskSchema,
  CompensateSubmissionSchema,
  DedupeCheckInputSchema,
  REQUIRED_INDEPENDENT_REPRO_ATTEMPTS,
  ReproAttemptInputSchema,
  SourceCoordinatesSchema,
  UpdateReproGateSchema,
  buildSuggestedNextSteps,
  canTransitionSubmission,
  canTransitionTask,
  categoryToDefaultKind,
  classifyFailureMode,
  countConfirmedIndependentReproAttempts,
  defaultPriorityForKind,
  deriveOneLiner,
  evaluateDedupeCandidate,
  evaluateHostScreenshotCheck,
  evaluateImpactScopeCoverage,
  evaluateReproAttemptIndependence,
  evaluateVerificationGate,
  extractTriageSignals,
  formatTriageReceiptTag,
  isActiveRunStatus,
  isSafeInlineImageArtifact,
  isTextArtifact,
  looksLikeBinaryBytes,
  looksLikeSvgBytes,
  mergeRedactionReasons,
  normalizeAppliesTo,
  normalizePermalink,
  normalizeProjectAuditPolicy,
  normalizeSourceTaskKeys,
  recommendedActionForDedupe,
  redactBody,
  resolveArtifactMimeType,
  resolveRunEvidenceRefs,
  scanForSecrets,
  summarizeTaskDescription,
  truncateAndonReason,
  truncateFailureError,
  type AgentRunDTO,
  type AndonScope,
  type AndonStatusDTO,
  type ApiTokenDTO,
  type ArtifactContentLineDTO,
  type ArtifactContentResponse,
  type ArtifactDTO,
  type ArtifactKind,
  type AuditVerdictDTO,
  type AuditorVerificationResult,
  type CompensateSubmissionResponseDTO,
  type CompensationRecordDTO,
  type ContextBlockDTO,
  type ContextCardDTO,
  type ContextCategory,
  type ContextIndexItemDTO,
  type ContextRevisionDTO,
  type DedupeAppliedDuplicateActionDTO,
  type DedupeCandidateDTO,
  type DedupeCheckResultDTO,
  type DedupeClassification,
  type EventDTO,
  type FailureHandoffDTO,
  type FailureHandoffSummaryDTO,
  type FailureHandoffTrigger,
  type FailureMode,
  type GetProjectContextFilters,
  type HostScreenshotCheckResult,
  type HumanVerification,
  type ImpactScopeCoverageCheckResult,
  type KnowledgeKind,
  type KnowledgeProposalDTO,
  type KnowledgeProposalListResponse,
  type KnowledgeStatus,
  type LinkedTestExecutionSummaryDTO,
  type MeasurementCheckDTO,
  type MeasurementSpec,
  type ProjectDTO,
  type ProjectSnapshot,
  type RedactionReason,
  type ReproAttemptDTO,
  type ReproGateState,
  type Role,
  type RunAuditGateResponse,
  type RunDetailBundle,
  type RunReportDTO,
  type RunStatus,
  type SkillDistillationCandidateDTO,
  type SkillDistillationCandidateListResponse,
  type SkillDistillationScanResponse,
  type SnapshotDetailLevel,
  ScanSkillDistillationSchema,
  SKILL_CANDIDATE_TAG,
  type SnapshotPendingAuditItem,
  type SnapshotPendingAuditRunSummaryDTO,
  type SnapshotTaskItem,
  type SnapshotTaskSummaryDTO,
  type SourceCoordinates,
  type SubmissionAttachmentDTO,
  type SubmissionCategory,
  type SubmissionDTO,
  type SubmissionListResponse,
  type SubmissionStatus,
  type SubmitAuditVerdictInput,
  type SubmitRunReportInput,
  type TaskDTO,
  type TaskDetailResponse,
  type TaskKnowledgePackDTO,
  type TaskStatus,
  type TaskType,
  type TestExecutionStatus,
  type TriageCategory,
  type UserDTO,
  type UserRole,
  type VerificationGateResult,
  type VerificationTier,
  type VerifyExistingFixResult,
} from '@agent-pm/shared';
import type { z } from 'zod';
import {
  andonScopeKey,
  assertAndonNotActive,
  buildAndonStatusDTO,
  toSnapshotAndonDTO,
} from './andon.js';
import {
  evaluateAuditorVerification,
  type TranscriptLookupConfig,
} from './audit-transcript.js';
import {
  assertProjectAccess,
  assertRole,
  createSession,
  generateRandomPassword,
  hashPassword,
  hasProjectAccess,
  revokeAllUserSessions,
  verifyPassword,
  type AuthActor,
} from './auth.js';
import {
  boolToInt,
  generateRawToken,
  hashToken,
  intToBool,
  parseJson,
  tokenPrefix,
  withImmediateTransaction,
  type Db,
} from './db.js';
import { HttpError } from './errors.js';
import {
  buildTaskKnowledgePack,
  deleteContextFtsByIdInTx,
  deleteProjectContextFtsInTx,
  insertContextRevisionInTx,
  isSameProposalOwner,
  listKnowledgeProposalsQuery,
  proposeKnowledgeEntryInTx,
  queryProjectContexts,
  reviewKnowledgeCandidateInTx,
  sanitizeKnowledgeText,
  syncContextFtsRowInTx,
  toContextBlockDTO,
  toContextIndexItemDTO,
  toContextRevisionDTO,
  toKnowledgeProposalDTO,
} from './knowledge.js';
import { recheckMeasurements } from './measurements.js';
import {
  buildSkillDistillationProjectSnapshot,
  listSkillDistillationCandidatesQuery,
  reviewSkillDistillationCandidateInTx,
  scanSkillDistillationForProject,
} from './skill-distillation.js';
import {
  applyDuplicateRecurrenceInTx,
  assertSubmissionAllowsTaskCreation,
  assertSubmissionAllowsTaskDispatch,
  captureOrUpdateTriageSnapshotInTx,
  evaluateSubmissionReproGateBlock,
  resolveReproGateTransition,
  type SubmissionTriageSnapshot,
} from './submission-triage.js';
import { buildTestHubProjectSnapshot } from './test-hub.js';
import type { HumanWebhookDispatcher } from './human-webhook.js';
import {
  buildWorkflowPipelineProjectSnapshot,
  syncWorkflowPipelineLinkedTasksInTx,
} from './workflow-pipeline.js';

export const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;
export const MAX_SUBMISSION_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const DEFAULT_ARTIFACT_PAGE_SIZE = 200;
export const MAX_ARTIFACT_PAGE_SIZE = 1000;

const ALLOWED_SUBMISSION_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const ALLOWED_SUBMISSION_TEXT_EXTS = new Set([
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
]);
const ALLOWED_SUBMISSION_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
]);
const ALLOWED_SUBMISSION_TEXT_MIMES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/xml',
  'text/yaml',
  'application/json',
  'application/xml',
  'application/x-yaml',
]);

type Row = Record<string, unknown>;

export function nowIso(): string {
  return new Date().toISOString();
}

export function addMinutes(baseIso: string, minutes: number): string {
  return new Date(Date.parse(baseIso) + minutes * 60_000).toISOString();
}

export function parseOrThrow<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid request payload', {
      issues: result.error.issues,
    });
  }
  return result.data;
}

export function assertNoSecrets(payload: unknown, label = 'payload'): void {
  const hits = scanForSecrets(payload);
  if (hits.length > 0) {
    throw new HttpError(
      422,
      'SECRET_LEAK_DETECTED',
      `Refused ${label}: detected potential secret(s) matching [${hits.join(', ')}]`,
      { rules: hits },
    );
  }
}

function toProjectDTO(row: Row): ProjectDTO {
  return {
    id: String(row.id),
    key_prefix: String(row.key_prefix),
    name: String(row.name),
    description: String(row.description ?? ''),
    repos: parseJson(row.repos_json, []),
    redlines: parseJson(row.redlines_json, []),
    max_concurrency: Number(row.max_concurrency),
    default_lease_minutes: Number(row.default_lease_minutes),
    max_retries: Number(row.max_retries),
    next_task_seq: Number(row.next_task_seq),
    audit_policy: normalizeProjectAuditPolicy(parseJson(row.audit_policy_json, {})),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toContextIndexDTO(
  row: Row,
  options: { summaryMode?: boolean } = {},
): ContextIndexItemDTO {
  return toContextIndexItemDTO(row, options);
}

function toTaskDTO(row: Row, deletedUserIds?: Set<string>): TaskDTO {
  const createdByUserId =
    row.created_by_user_id === null || row.created_by_user_id === undefined
      ? null
      : String(row.created_by_user_id);
  const createdByName =
    row.created_by_name === null || row.created_by_name === undefined
      ? null
      : String(row.created_by_name);
  const sourceSubmissionId =
    row.source_submission_id === null || row.source_submission_id === undefined
      ? null
      : String(row.source_submission_id);
  const sourceTestRunId =
    row.source_test_run_id === null || row.source_test_run_id === undefined
      ? null
      : String(row.source_test_run_id);
  const sourceTestExecutionId =
    row.source_test_execution_id === null || row.source_test_execution_id === undefined
      ? null
      : String(row.source_test_execution_id);
  const sourceTestCaseKey =
    row.source_test_case_key === null || row.source_test_case_key === undefined
      ? null
      : String(row.source_test_case_key);
  const reporterUserId =
    row.reporter_user_id === null || row.reporter_user_id === undefined
      ? createdByUserId
      : String(row.reporter_user_id);
  const reporterName =
    row.reporter_name === null || row.reporter_name === undefined
      ? createdByName
      : String(row.reporter_name);

  return {
    id: String(row.id),
    key: String(row.key),
    project_id: String(row.project_id),
    seq: Number(row.seq),
    title: String(row.title),
    description: String(row.description ?? ''),
    type: String(row.type) as TaskType,
    priority: Number(row.priority),
    status: String(row.status) as TaskStatus,
    auto_dispatch: intToBool(row.auto_dispatch),
    human_verification: String(row.human_verification) as HumanVerification,
    human_feedback_note: row.human_feedback_note === null ? null : String(row.human_feedback_note),
    acceptance_criteria: parseJson(row.acceptance_criteria_json, []),
    measurements_spec: parseJson<MeasurementSpec[]>(row.measurements_spec_json, []),
    required_capabilities: parseJson<string[]>(row.required_capabilities_json, []),
    target_repos: parseJson<string[]>(row.target_repos_json, []),
    blocked_by: parseJson<string[]>(row.blocked_by_json, []),
    related_to: parseJson<string[]>(row.related_to_json, []),
    active_run_id: row.active_run_id === null ? null : String(row.active_run_id),
    retry_count: Number(row.retry_count),
    max_retries: row.max_retries === null ? null : Number(row.max_retries),
    blocked_reason: row.blocked_reason === null ? null : String(row.blocked_reason),
    created_by_user_id: createdByUserId,
    created_by_name: createdByName,
    created_by_deleted: Boolean(createdByUserId && deletedUserIds?.has(createdByUserId)),
    source_submission_id: sourceSubmissionId,
    source_test_run_id: sourceTestRunId,
    source_test_execution_id: sourceTestExecutionId,
    source_test_case_key: sourceTestCaseKey,
    reporter_user_id: reporterUserId,
    reporter_name: reporterName,
    reporter_deleted: Boolean(reporterUserId && deletedUserIds?.has(reporterUserId)),
    recurrence_count: Number(row.recurrence_count ?? 1),
    source_links: parseJson<string[]>(row.source_links_json, []),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    completed_at: row.completed_at === null ? null : String(row.completed_at),
  };
}

function toTaskSummaryDTO(task: TaskDTO): SnapshotTaskSummaryDTO {
  return {
    id: task.id,
    key: task.key,
    project_id: task.project_id,
    seq: task.seq,
    title: task.title,
    type: task.type,
    priority: task.priority,
    status: task.status,
    auto_dispatch: task.auto_dispatch,
    human_verification: task.human_verification,
    required_capabilities: task.required_capabilities,
    target_repos: task.target_repos,
    blocked_by: task.blocked_by,
    related_to: task.related_to,
    active_run_id: task.active_run_id,
    retry_count: task.retry_count,
    max_retries: task.max_retries,
    blocked_reason: task.blocked_reason,
    source_submission_id: task.source_submission_id,
    source_test_run_id: task.source_test_run_id,
    source_test_execution_id: task.source_test_execution_id,
    source_test_case_key: task.source_test_case_key,
    reporter_name: task.reporter_name,
    created_at: task.created_at,
    updated_at: task.updated_at,
    completed_at: task.completed_at,
  };
}

function toPendingAuditRunSummaryDTO(run: AgentRunDTO): SnapshotPendingAuditRunSummaryDTO {
  return {
    id: run.id,
    task_id: run.task_id,
    task_key: run.task_key,
    attempt: run.attempt,
    host: run.host,
    agent_name: run.agent_name,
    conversation_id: run.conversation_id,
    branch: run.branch,
    model: run.model,
    status: run.status,
    started_at: run.started_at,
    submitted_at: run.submitted_at,
  };
}

function toSubmissionAttachmentDTO(row: Row): SubmissionAttachmentDTO {
  const id = String(row.id);
  return {
    id,
    submission_id: String(row.submission_id),
    project_id: String(row.project_id),
    filename: String(row.filename),
    mime_type: String(row.mime_type),
    size_bytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    download_url: `/api/submission-attachments/${id}`,
    created_at: String(row.created_at),
  };
}

function toSubmissionDTO(
  row: Row,
  attachments: SubmissionAttachmentDTO[],
  deletedUserIds?: Set<string>,
): SubmissionDTO {
  const submittedByUserId =
    row.submitted_by_user_id === null || row.submitted_by_user_id === undefined
      ? null
      : String(row.submitted_by_user_id);
  const reviewedByUserId =
    row.reviewed_by_user_id === null || row.reviewed_by_user_id === undefined
      ? null
      : String(row.reviewed_by_user_id);

  const rawTitle = String(row.title);
  const rawDescription = String(row.description ?? '');
  const rawReviewNote =
    row.review_note === null || row.review_note === undefined ? null : String(row.review_note);

  const titleRes = redactBody(rawTitle, { truncate: false });
  const descRes = redactBody(rawDescription);
  const noteRes = rawReviewNote !== null ? redactBody(rawReviewNote) : null;
  const storedReasons = parseJson<string[]>(row.redaction_reasons_json, []);
  const redactionReasons = mergeRedactionReasons(
    storedReasons,
    titleRes.redaction_reasons,
    descRes.redaction_reasons,
    noteRes?.redaction_reasons,
  );

  return {
    id: String(row.id),
    project_id: String(row.project_id),
    title: titleRes.text,
    category: String(row.category) as SubmissionCategory,
    description: descRes.text,
    status: String(row.status) as SubmissionStatus,
    submitted_by_user_id: submittedByUserId,
    submitted_by_name: String(row.submitted_by_name),
    submitted_by_deleted: Boolean(submittedByUserId && deletedUserIds?.has(submittedByUserId)),
    reviewed_by_role:
      row.reviewed_by_role === null || row.reviewed_by_role === undefined
        ? null
        : String(row.reviewed_by_role),
    reviewed_by_name:
      row.reviewed_by_name === null || row.reviewed_by_name === undefined
        ? null
        : String(row.reviewed_by_name),
    reviewed_by_user_id: reviewedByUserId,
    reviewed_by_deleted: Boolean(reviewedByUserId && deletedUserIds?.has(reviewedByUserId)),
    reviewed_at:
      row.reviewed_at === null || row.reviewed_at === undefined ? null : String(row.reviewed_at),
    review_note: noteRes !== null ? noteRes.text : null,
    linked_task_keys: parseJson<string[]>(row.linked_task_keys_json, []),
    duplicate_of_task_key:
      row.duplicate_of_task_key === null || row.duplicate_of_task_key === undefined
        ? null
        : String(row.duplicate_of_task_key),
    duplicate_of_submission_id:
      row.duplicate_of_submission_id === null || row.duplicate_of_submission_id === undefined
        ? null
        : String(row.duplicate_of_submission_id),
    source_coordinates: parseJson<SourceCoordinates | null>(row.source_coordinates_json, null),
    triage_category:
      row.triage_category === null || row.triage_category === undefined
        ? null
        : (String(row.triage_category) as TriageCategory),
    triage_receipt_tag:
      row.triage_receipt_tag === null || row.triage_receipt_tag === undefined
        ? null
        : String(row.triage_receipt_tag),
    error_signature:
      row.error_signature === null || row.error_signature === undefined
        ? null
        : String(row.error_signature),
    module_area:
      row.module_area === null || row.module_area === undefined ? null : String(row.module_area),
    trigger_path:
      row.trigger_path === null || row.trigger_path === undefined
        ? null
        : String(row.trigger_path),
    symptom_keywords: parseJson<string[]>(row.symptom_keywords_json, []),
    dedupe_classification:
      row.dedupe_classification === null || row.dedupe_classification === undefined
        ? null
        : (String(row.dedupe_classification) as DedupeClassification),
    dedupe_result: parseJson<DedupeCheckResultDTO | null>(row.dedupe_result_json, null),
    recurrence_count: Number(row.recurrence_count ?? 1),
    source_links: parseJson<string[]>(row.source_links_json, []),
    require_repro_gate: intToBool(row.require_repro_gate),
    repro_gate: (row.repro_gate ? String(row.repro_gate) : 'pending') as ReproGateState,
    repro_attempts: parseJson<ReproAttemptDTO[]>(row.repro_attempts_json, []),
    candidate_fix_ref:
      row.candidate_fix_ref === null || row.candidate_fix_ref === undefined
        ? null
        : String(row.candidate_fix_ref),
    external_owner:
      row.external_owner === null || row.external_owner === undefined
        ? null
        : String(row.external_owner),
    verify_fix_result: parseJson<VerifyExistingFixResult | null>(row.verify_fix_result_json, null),
    compensation_history: parseJson<CompensationRecordDTO[]>(row.compensation_history_json, []),
    attachments,
    redaction_reasons: redactionReasons,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toRunDTO(
  row: Row,
  nowMs = Date.now(),
  holdingTaskLock = false,
  task?: TaskDTO,
): AgentRunDTO {
  const status = String(row.status) as RunStatus;
  const leaseIso = String(row.lease_expires_at);
  const leaseMs = Date.parse(leaseIso);
  const expiredActive = isActiveRunStatus(status) && leaseMs < nowMs;
  const isStale = expiredActive || (status === 'stale' && holdingTaskLock);
  const remaining = isActiveRunStatus(status)
    ? Math.max(0, Math.floor((leaseMs - nowMs) / 1000))
    : 0;

  const dto: AgentRunDTO = {
    id: String(row.id),
    task_id: String(row.task_id),
    task_key: String(row.task_key),
    project_id: String(row.project_id),
    attempt: Number(row.attempt),
    host: String(row.host),
    agent_name: String(row.agent_name),
    conversation_id: String(row.conversation_id),
    branch: row.branch === null ? null : String(row.branch),
    workspace_path: row.workspace_path === null ? null : String(row.workspace_path),
    model: row.model === null ? null : String(row.model),
    status,
    phase_note: row.phase_note === null ? null : String(row.phase_note),
    verification_tier:
      row.verification_tier === null || row.verification_tier === undefined
        ? null
        : (String(row.verification_tier) as VerificationTier),
    lease_expires_at: leaseIso,
    last_heartbeat_at: String(row.last_heartbeat_at),
    started_at: String(row.started_at),
    submitted_at: row.submitted_at === null ? null : String(row.submitted_at),
    finished_at: row.finished_at === null ? null : String(row.finished_at),
    is_stale: isStale,
    lease_remaining_seconds: remaining,
  };

  if (task) {
    dto.task_title = task.title;
    dto.task_type = task.type;
    dto.task_priority = task.priority;
    dto.task_summary = summarizeTaskDescription(task.description);
    dto.task_reporter_name = task.reporter_name ?? task.created_by_name ?? null;
  }

  return dto;
}

function toReportDTO(row: Row): RunReportDTO {
  const parsedReport = parseJson<SubmitRunReportInput>(
    row.report_json,
    {} as SubmitRunReportInput,
  );
  const summaryRes =
    typeof parsedReport.summary === 'string'
      ? redactBody(parsedReport.summary)
      : { text: '', redacted: false, redaction_reasons: [] as RedactionReason[] };
  const sanitizedReport: SubmitRunReportInput = {
    ...parsedReport,
    summary: summaryRes.text,
  };
  const storedReasons = parseJson<string[]>(row.redaction_reasons_json, []);
  const redactionReasons = mergeRedactionReasons(storedReasons, summaryRes.redaction_reasons);
  const verificationTier: VerificationTier | null =
    row.verification_tier !== null && row.verification_tier !== undefined
      ? (String(row.verification_tier) as VerificationTier)
      : (parsedReport.verification_tier ?? null);

  return {
    id: String(row.id),
    run_id: String(row.run_id),
    task_id: String(row.task_id),
    report: sanitizedReport,
    verification_tier: verificationTier,
    redaction_reasons: redactionReasons,
    measurement_checks: parseJson<MeasurementCheckDTO[]>(row.measurement_checks_json, []),
    created_at: String(row.created_at),
  };
}

function toFailureHandoffDTO(row: Row): FailureHandoffDTO {
  const rawLastActivity = String(row.last_activity);
  const rawTruncatedError =
    row.truncated_error === null || row.truncated_error === undefined
      ? null
      : String(row.truncated_error);
  const lastActivityRes = redactBody(rawLastActivity);
  const errorRes = rawTruncatedError !== null ? redactBody(rawTruncatedError) : null;
  const storedReasons = parseJson<string[]>(row.redaction_reasons_json, []);
  const redactionReasons = mergeRedactionReasons(
    storedReasons,
    lastActivityRes.redaction_reasons,
    errorRes?.redaction_reasons,
  );

  return {
    id: String(row.id),
    run_id: String(row.run_id),
    task_id: String(row.task_id),
    task_key: String(row.task_key),
    project_id: String(row.project_id),
    trigger: String(row.trigger) as FailureHandoffTrigger,
    failure_mode: String(row.failure_mode) as FailureMode,
    duration_ms: Number(row.duration_ms),
    last_activity: lastActivityRes.text,
    truncated_error: errorRes !== null ? errorRes.text : null,
    suggested_next_steps: parseJson<string[]>(row.suggested_next_steps_json, []),
    missing_sections: parseJson<string[]>(row.missing_sections_json, []),
    retry_count: Number(row.retry_count ?? 0),
    max_retries: Number(row.max_retries ?? 2),
    redaction_reasons: redactionReasons,
    created_at: String(row.created_at),
  };
}

function toFailureHandoffSummaryDTO(dto: FailureHandoffDTO): FailureHandoffSummaryDTO {
  return {
    run_id: dto.run_id,
    trigger: dto.trigger,
    failure_mode: dto.failure_mode,
    duration_ms: dto.duration_ms,
    last_activity: dto.last_activity,
    truncated_error: dto.truncated_error,
    suggested_next_steps: dto.suggested_next_steps,
    redaction_reasons: dto.redaction_reasons ?? [],
    created_at: dto.created_at,
  };
}

function formatRunLastActivity(runRow: Row): string {
  const status = String(runRow.status ?? 'unknown');
  const phaseNote =
    runRow.phase_note === null || runRow.phase_note === undefined
      ? ''
      : String(runRow.phase_note).trim();
  const lastHb = String(runRow.last_heartbeat_at ?? runRow.started_at ?? '');
  if (phaseNote) {
    return `${status}: ${phaseNote} (last_heartbeat=${lastHb})`;
  }
  return `${status} (last_heartbeat=${lastHb})`;
}

function upsertFailureHandoffInTx(
  db: Db,
  params: {
    runRow: Row;
    taskRow: Row;
    projectMaxRetries: number;
    trigger: FailureHandoffTrigger;
    errorText?: string | null;
    durationMs?: number | null;
    maxDurationMs?: number | null;
    exitCode?: number | null;
    noHandoff?: boolean;
    missingSections?: string[];
    now: string;
    actorRole: string;
    actorName: string;
    actorUserId?: string | null;
    emitEvent?: boolean;
  },
): FailureHandoffDTO {
  const runId = String(params.runRow.id);
  const taskId = String(params.runRow.task_id);
  const taskKey = String(params.runRow.task_key);
  const projectId = String(params.runRow.project_id);

  const startedMs = Date.parse(String(params.runRow.started_at));
  const nowMs = Date.parse(params.now);
  const durationMs =
    params.durationMs !== undefined && params.durationMs !== null
      ? Math.max(0, Math.floor(params.durationMs))
      : Number.isFinite(startedMs) && Number.isFinite(nowMs)
        ? Math.max(0, nowMs - startedMs)
        : 0;

  const rawLastActivity = formatRunLastActivity(params.runRow);
  const fallbackNote =
    params.runRow.phase_note === null || params.runRow.phase_note === undefined
      ? null
      : String(params.runRow.phase_note);
  const rawError = params.errorText && params.errorText.trim() ? params.errorText : fallbackNote;
  const failureMode = classifyFailureMode({
    errorText: rawError,
    durationMs,
    maxDurationMs: params.maxDurationMs,
    exitCode: params.exitCode,
    noHandoff: params.noHandoff,
  });
  const redactedActivity = redactBody(rawLastActivity);
  const redactedError = rawError ? redactBody(rawError, { truncate: false }) : null;
  const lastActivity = redactedActivity.text;
  const truncatedError = truncateFailureError(redactedError?.text ?? null);
  const redactionReasons = mergeRedactionReasons(
    redactedActivity.redaction_reasons,
    redactedError?.redaction_reasons,
  );
  const retryCount = Number(params.taskRow.retry_count ?? 0);
  const maxRetries =
    params.taskRow.max_retries === null || params.taskRow.max_retries === undefined
      ? params.projectMaxRetries
      : Number(params.taskRow.max_retries);
  const missingSections = params.missingSections ?? [];
  const suggestedNextSteps = buildSuggestedNextSteps(failureMode, {
    retryCount,
    maxRetries,
    trigger: params.trigger,
    missingSections,
  });

  const existing = db
    .prepare('SELECT id FROM run_failure_handoffs WHERE run_id = ?')
    .get(runId) as { id: string } | undefined;
  const handoffId = existing ? String(existing.id) : crypto.randomUUID();

  db.prepare(
    `INSERT INTO run_failure_handoffs
      (id, run_id, task_id, task_key, project_id, trigger, failure_mode, duration_ms,
       last_activity, truncated_error, suggested_next_steps_json, missing_sections_json,
       retry_count, max_retries, redaction_reasons_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       trigger = excluded.trigger,
       failure_mode = excluded.failure_mode,
       duration_ms = excluded.duration_ms,
       last_activity = excluded.last_activity,
       truncated_error = excluded.truncated_error,
       suggested_next_steps_json = excluded.suggested_next_steps_json,
       missing_sections_json = excluded.missing_sections_json,
       retry_count = excluded.retry_count,
       max_retries = excluded.max_retries,
       redaction_reasons_json = excluded.redaction_reasons_json,
       created_at = excluded.created_at`,
  ).run(
    handoffId,
    runId,
    taskId,
    taskKey,
    projectId,
    params.trigger,
    failureMode,
    durationMs,
    lastActivity,
    truncatedError,
    JSON.stringify(suggestedNextSteps),
    JSON.stringify(missingSections),
    retryCount,
    maxRetries,
    JSON.stringify(redactionReasons),
    params.now,
  );

  if (params.emitEvent !== false) {
    recordEvent(db, {
      project_id: projectId,
      task_id: taskId,
      task_key: taskKey,
      run_id: runId,
      actor_role: params.actorRole,
      actor_name: params.actorName,
      actor_user_id: params.actorUserId ?? null,
      event_type: 'failure_handoff_synthesized',
      payload: {
        handoff_id: handoffId,
        trigger: params.trigger,
        failure_mode: failureMode,
        duration_ms: durationMs,
        missing_sections: missingSections,
        suggested_next_steps_count: suggestedNextSteps.length,
        ...(redactionReasons.length > 0 ? { redaction_reasons: redactionReasons } : {}),
      },
      created_at: params.now,
    });
  }

  const saved = db
    .prepare('SELECT * FROM run_failure_handoffs WHERE id = ?')
    .get(handoffId) as Row;
  return toFailureHandoffDTO(saved);
}

function toAuditDTO(row: Row): AuditVerdictDTO {
  const verdict = parseJson<SubmitAuditVerdictInput>(
    row.verdict_json,
    {} as SubmitAuditVerdictInput,
  );
  const verificationTier: VerificationTier | null =
    row.verification_tier !== null && row.verification_tier !== undefined
      ? (String(row.verification_tier) as VerificationTier)
      : (verdict.verification_tier ?? null);
  return {
    id: String(row.id),
    run_id: String(row.run_id),
    task_id: String(row.task_id),
    verdict,
    verification_tier: verificationTier,
    resulting_task_status: String(row.resulting_task_status) as TaskStatus,
    created_by_role: String(row.created_by_role) as Role,
    created_at: String(row.created_at),
  };
}

function toArtifactDTO(row: Row): ArtifactDTO {
  const id = String(row.id);
  const filename = String(row.filename);
  const kind = String(row.kind) as ArtifactKind;
  const mimeType = resolveArtifactMimeType(filename, String(row.mime_type));
  const isImage = isSafeInlineImageArtifact(filename, mimeType);
  const isText = !isImage && isTextArtifact(filename, mimeType, kind);
  const url = `/api/artifacts/${id}`;
  return {
    id,
    run_id: String(row.run_id),
    task_id: String(row.task_id),
    project_id: String(row.project_id),
    kind,
    filename,
    mime_type: mimeType,
    size_bytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    url,
    download_url: url,
    attachment_url: `${url}?download=1`,
    content_url: isText ? `${url}/content` : null,
    is_image: isImage,
    is_text: isText,
    created_at: String(row.created_at),
  };
}

function toEventDTO(row: Row, deletedUserIds?: Set<string>): EventDTO {
  const actorUserId =
    row.actor_user_id === null || row.actor_user_id === undefined
      ? null
      : String(row.actor_user_id);

  return {
    id: Number(row.id),
    project_id: String(row.project_id),
    task_id: row.task_id === null ? null : String(row.task_id),
    task_key: row.task_key === null ? null : String(row.task_key),
    run_id: row.run_id === null ? null : String(row.run_id),
    actor_role: String(row.actor_role),
    actor_name: String(row.actor_name),
    actor_user_id: actorUserId,
    actor_deleted: Boolean(actorUserId && deletedUserIds?.has(actorUserId)),
    event_type: String(row.event_type),
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    created_at: String(row.created_at),
  };
}

function toUserDTO(row: Row, activeSessionsCount = 0): UserDTO {
  return {
    id: String(row.id),
    username: String(row.username),
    display_name: String(row.display_name),
    role: String(row.role) as UserRole,
    project_ids: parseJson<string[]>(row.project_ids_json, []),
    active_sessions_count: activeSessionsCount,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    deleted_at: row.deleted_at === null || row.deleted_at === undefined ? null : String(row.deleted_at),
  };
}

function toTokenDTO(row: Row): ApiTokenDTO {
  return {
    id: String(row.id),
    name: String(row.name),
    role: String(row.role) as Role,
    project_ids: parseJson<string[]>(row.project_ids_json, ['*']),
    token_prefix: String(row.token_prefix),
    created_at: String(row.created_at),
    last_used_at: row.last_used_at === null ? null : String(row.last_used_at),
    revoked_at: row.revoked_at === null ? null : String(row.revoked_at),
  };
}

export function sanitizeFilename(raw: string): string {
  const base = path.posix.basename(raw.replace(/\\/g, '/'));
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!cleaned) return 'artifact.bin';
  return cleaned.slice(0, 120);
}

export function recordEvent(
  db: Db,
  params: {
    project_id: string;
    task_id?: string | null;
    task_key?: string | null;
    run_id?: string | null;
    actor_role: string;
    actor_name: string;
    actor_user_id?: string | null;
    event_type: string;
    payload?: Record<string, unknown>;
    created_at?: string;
  },
): void {
  db.prepare(
    `INSERT INTO events
      (project_id, task_id, task_key, run_id, actor_role, actor_name, actor_user_id, event_type, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    params.project_id,
    params.task_id ?? null,
    params.task_key ?? null,
    params.run_id ?? null,
    params.actor_role,
    params.actor_name,
    params.actor_user_id ?? null,
    params.event_type,
    JSON.stringify(params.payload ?? {}),
    params.created_at ?? nowIso(),
  );
}

export class AgentPmService {
  constructor(
    public readonly db: Db,
    public readonly artifactsDir: string,
    private readonly webhookDispatcher?: HumanWebhookDispatcher,
    private readonly transcriptLookupConfig?: TranscriptLookupConfig,
  ) {}

  private requireProjectRow(projectId: string): Row {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
      | Row
      | undefined;
    if (!row) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project "${projectId}" not found`);
    }
    return row;
  }

  private findTaskRow(taskKeyOrId: string): Row | undefined {
    const byKey = this.db
      .prepare('SELECT * FROM tasks WHERE UPPER(key) = UPPER(?)')
      .get(taskKeyOrId) as Row | undefined;
    if (byKey) return byKey;
    return this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskKeyOrId) as
      | Row
      | undefined;
  }

  private requireTaskRow(taskKeyOrId: string): Row {
    const row = this.findTaskRow(taskKeyOrId);
    if (!row) {
      throw new HttpError(404, 'TASK_NOT_FOUND', `Task "${taskKeyOrId}" not found`);
    }
    return row;
  }

  private requireRunRow(runId: string): Row {
    const row = this.db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(runId) as
      | Row
      | undefined;
    if (!row) {
      throw new HttpError(404, 'RUN_NOT_FOUND', `Run "${runId}" not found`);
    }
    return row;
  }

  private getDeletedUserIdSet(ids: Iterable<string | null | undefined>): Set<string> {
    const unique = new Set<string>();
    for (const id of ids) {
      if (id && id.length > 0) unique.add(id);
    }
    if (unique.size === 0) return new Set();
    const arr = Array.from(unique);
    const placeholders = arr.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT id FROM users WHERE deleted_at IS NOT NULL AND id IN (${placeholders})`)
      .all(...arr) as Array<{ id: string }>;
    return new Set(rows.map((r) => String(r.id)));
  }

  private requireUserRow(userId: string): Row {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Row | undefined;
    if (!row) {
      throw new HttpError(404, 'USER_NOT_FOUND', `User "${userId}" not found`);
    }
    return row;
  }

  private countActiveAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND deleted_at IS NULL")
      .get() as { cnt: number } | undefined;
    return row ? Number(row.cnt) : 0;
  }

  private countUserActiveSessions(userId: string, now = nowIso()): number {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS cnt FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?',
      )
      .get(userId, now) as { cnt: number } | undefined;
    return row ? Number(row.cnt) : 0;
  }

  private normalizeUserProjectIds(projectIds: string[]): string[] {
    const cleaned = Array.from(
      new Set(projectIds.map((id) => id.trim()).filter(Boolean)),
    );
    if (cleaned.length === 0 || cleaned.includes('*')) {
      return [];
    }
    const placeholders = cleaned.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT id FROM projects WHERE id IN (${placeholders})`)
      .all(...cleaned) as Array<{ id: string }>;
    const existing = new Set(rows.map((r) => String(r.id)));
    const unknown = cleaned.filter((id) => !existing.has(id));
    if (unknown.length > 0) {
      throw new HttpError(
        400,
        'INVALID_PROJECT_ID',
        `Unknown project_id(s): ${unknown.join(', ')}`,
      );
    }
    return cleaned;
  }

  private getTaskStatusMap(projectId: string, keys: string[]): Map<string, { key: string; title: string; status: TaskStatus; type: TaskType }> {
    const map = new Map<string, { key: string; title: string; status: TaskStatus; type: TaskType }>();
    if (keys.length === 0) return map;
    const placeholders = keys.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT key, title, status, type FROM tasks WHERE project_id = ? AND UPPER(key) IN (${placeholders})`,
      )
      .all(projectId, ...keys.map((k) => k.toUpperCase())) as Row[];
    for (const r of rows) {
      const k = String(r.key).toUpperCase();
      map.set(k, {
        key: String(r.key),
        title: String(r.title),
        status: String(r.status) as TaskStatus,
        type: String(r.type) as TaskType,
      });
    }
    return map;
  }

  private areBlockersResolved(projectId: string, blockedBy: string[]): boolean {
    if (blockedBy.length === 0) return true;
    const map = this.getTaskStatusMap(projectId, blockedBy);
    return blockedBy.every((k) => map.get(k.toUpperCase())?.status === 'done');
  }

  private countNonStaleActiveRuns(projectId: string, now = nowIso()): number {
    const placeholders = ACTIVE_RUN_STATUSES.map(() => '?').join(',');
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM agent_runs
         WHERE project_id = ? AND status IN (${placeholders}) AND lease_expires_at >= ?`,
      )
      .get(projectId, ...ACTIVE_RUN_STATUSES, now) as { cnt: number } | undefined;
    return row ? Number(row.cnt) : 0;
  }

  // --- Projects ---

  listProjects(actor: AuthActor): ProjectDTO[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY created_at ASC').all() as Row[];
    return rows
      .filter((r) => hasProjectAccess(actor, String(r.id)))
      .map(toProjectDTO);
  }

  getProject(projectId: string, actor: AuthActor): ProjectDTO {
    assertProjectAccess(actor, projectId);
    return toProjectDTO(this.requireProjectRow(projectId));
  }

  createProject(input: unknown, actor: AuthActor): ProjectDTO {
    assertRole(actor, ['admin', 'orchestrator']);
    const data = parseOrThrow(CreateProjectSchema, input);
    assertNoSecrets(data, 'project');
    assertProjectAccess(actor, data.id);

    const existingId = this.db.prepare('SELECT id FROM projects WHERE id = ?').get(data.id);
    if (existingId) {
      throw new HttpError(409, 'PROJECT_EXISTS', `Project "${data.id}" already exists`);
    }
    const existingPrefix = this.db
      .prepare('SELECT id FROM projects WHERE key_prefix = ?')
      .get(data.key_prefix);
    if (existingPrefix) {
      throw new HttpError(
        409,
        'KEY_PREFIX_EXISTS',
        `Key prefix "${data.key_prefix}" is already in use`,
      );
    }

    const auditPolicy = normalizeProjectAuditPolicy(data.audit_policy);
    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO projects
            (id, key_prefix, name, description, repos_json, redlines_json, max_concurrency, default_lease_minutes, max_retries, next_task_seq, audit_policy_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          data.id,
          data.key_prefix,
          data.name,
          data.description,
          JSON.stringify(data.repos),
          JSON.stringify(data.redlines),
          data.max_concurrency,
          data.default_lease_minutes,
          data.max_retries,
          JSON.stringify(auditPolicy),
          now,
          now,
        );

      recordEvent(this.db, {
        project_id: data.id,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'project_created',
        payload: { key_prefix: data.key_prefix, name: data.name },
        created_at: now,
      });
    });

    return toProjectDTO(this.requireProjectRow(data.id));
  }

  updateProject(projectId: string, input: unknown, actor: AuthActor): ProjectDTO {
    assertRole(actor, ['admin', 'orchestrator']);
    assertProjectAccess(actor, projectId);
    const data = parseOrThrow(UpdateProjectSchema, input);
    assertNoSecrets(data, 'project update');

    const current = this.requireProjectRow(projectId);
    const currentAuditPolicy = normalizeProjectAuditPolicy(parseJson(current.audit_policy_json, {}));
    const nextAuditPolicy =
      data.audit_policy !== undefined
        ? normalizeProjectAuditPolicy(data.audit_policy, currentAuditPolicy)
        : currentAuditPolicy;
    const now = nowIso();

    this.db
      .prepare(
        `UPDATE projects SET
          name = ?,
          description = ?,
          repos_json = ?,
          redlines_json = ?,
          max_concurrency = ?,
          default_lease_minutes = ?,
          max_retries = ?,
          audit_policy_json = ?,
          updated_at = ?
         WHERE id = ?`,
      )
      .run(
        data.name ?? String(current.name),
        data.description ?? String(current.description),
        data.repos !== undefined ? JSON.stringify(data.repos) : String(current.repos_json),
        data.redlines !== undefined ? JSON.stringify(data.redlines) : String(current.redlines_json),
        data.max_concurrency ?? Number(current.max_concurrency),
        data.default_lease_minutes ?? Number(current.default_lease_minutes),
        data.max_retries ?? Number(current.max_retries),
        JSON.stringify(nextAuditPolicy),
        now,
        projectId,
      );

    recordEvent(this.db, {
      project_id: projectId,
      actor_role: actor.role,
      actor_name: actor.name,
      actor_user_id: actor.user_id,
      event_type: 'project_updated',
      payload: { fields: Object.keys(data) },
      created_at: now,
    });

    return toProjectDTO(this.requireProjectRow(projectId));
  }

  deleteProject(projectId: string, actor: AuthActor): { deleted: true; id: string } {
    assertRole(actor, ['admin'], 'Only admin can delete projects');
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    withImmediateTransaction(this.db, () => {
      deleteProjectContextFtsInTx(this.db, projectId);
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    });
    return { deleted: true, id: projectId };
  }

  // --- Contexts & Knowledge Base (APM-25) ---

  listContextIndex(
    projectId: string,
    actor: AuthActor,
    options: { summaryMode?: boolean } = {},
  ): ContextIndexItemDTO[] {
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    const sql = options.summaryMode
      ? `SELECT id, project_id, slug, title, kind, category, priority, summary, one_liner, tags_json, version, updated_at
         FROM project_contexts
         WHERE project_id = ? AND status = 'active'
         ORDER BY priority ASC, updated_at DESC, slug ASC
         LIMIT ?`
      : `SELECT id, project_id, slug, title, kind, category, priority, summary, one_liner, tags_json, version, updated_at
         FROM project_contexts
         WHERE project_id = ? AND status = 'active'
         ORDER BY category ASC, slug ASC`;
    const rows = (
      options.summaryMode
        ? this.db.prepare(sql).all(projectId, SNAPSHOT_SUMMARY_CONTEXT_INDEX_LIMIT)
        : this.db.prepare(sql).all(projectId)
    ) as Row[];
    return rows.map((row) => toContextIndexDTO(row, options));
  }

  getContextBlocks(
    projectId: string,
    filters: GetProjectContextFilters,
    actor: AuthActor,
  ): Array<ContextBlockDTO | ContextCardDTO> {
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    const parsedFilters = parseOrThrow(GetProjectContextFiltersSchema, filters ?? {});
    return queryProjectContexts(this.db, projectId, parsedFilters);
  }

  upsertContextBlock(
    projectId: string,
    input: unknown,
    actor: AuthActor,
  ): ContextBlockDTO {
    assertRole(actor, ['admin', 'orchestrator']);
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const data = parseOrThrow(UpsertContextBlockSchema, input);
    assertNoSecrets(data, 'context block');

    const titleSan = sanitizeKnowledgeText(data.title, { maxLength: 160, truncate: false });
    const summarySan = sanitizeKnowledgeText(data.summary, { maxLength: 500, truncate: false });
    const oneLinerRaw = data.one_liner ?? deriveOneLiner(summarySan.text, titleSan.text);
    const oneLinerSan = sanitizeKnowledgeText(oneLinerRaw, { maxLength: 140, truncate: false });
    const contentSan = sanitizeKnowledgeText(data.content, { maxLength: 200_000, truncate: false });
    const finalOneLiner = deriveOneLiner(oneLinerSan.text, titleSan.text);

    const now = nowIso();
    const savedRow = withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT * FROM project_contexts WHERE project_id = ? AND slug = ?')
        .get(projectId, data.slug) as Row | undefined;

      const nextKind: KnowledgeKind =
        data.kind ??
        (existing
          ? (String(existing.kind ?? categoryToDefaultKind(data.category)) as KnowledgeKind)
          : categoryToDefaultKind(data.category));
      const nextStatus: KnowledgeStatus =
        data.status ??
        (existing && String(existing.status) === 'deprecated' ? 'deprecated' : 'active');
      const nextPriority =
        data.priority ??
        (existing && Number.isInteger(Number(existing.priority))
          ? Number(existing.priority)
          : defaultPriorityForKind(nextKind));
      const nextAppliesTo = data.applies_to
        ? normalizeAppliesTo(data.applies_to)
        : existing
          ? normalizeAppliesTo(parseJson(existing.applies_to_json, {}))
          : { repos: [], modules: [], capabilities: [] };
      const nextSourceTaskKeys = data.source_task_keys
        ? normalizeSourceTaskKeys(data.source_task_keys)
        : existing
          ? normalizeSourceTaskKeys(parseJson<string[]>(existing.source_task_keys_json, []))
          : [];
      const nextSupersededBy =
        data.superseded_by !== undefined
          ? data.superseded_by
          : existing && existing.superseded_by !== null && existing.superseded_by !== undefined
            ? String(existing.superseded_by)
            : null;
      const nextVersion = existing ? Number(existing.version ?? 1) + 1 : 1;

      if (existing) {
        this.db
          .prepare(
            `UPDATE project_contexts SET
              title = ?, category = ?, summary = ?, content = ?, tags_json = ?,
              kind = ?, status = ?, priority = ?, applies_to_json = ?, one_liner = ?,
              source_task_keys_json = ?, version = ?, superseded_by = ?, verified_at = ?,
              updated_at = ?
             WHERE id = ?`,
          )
          .run(
            titleSan.text,
            data.category,
            summarySan.text,
            contentSan.text,
            JSON.stringify(data.tags),
            nextKind,
            nextStatus,
            nextPriority,
            JSON.stringify(nextAppliesTo),
            finalOneLiner,
            JSON.stringify(nextSourceTaskKeys),
            nextVersion,
            nextSupersededBy,
            now,
            now,
            String(existing.id),
          );
      } else {
        const id = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO project_contexts
              (id, project_id, slug, title, category, summary, content, tags_json,
               kind, status, priority, applies_to_json, one_liner, source_task_keys_json,
               version, superseded_by, verified_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            projectId,
            data.slug,
            titleSan.text,
            data.category,
            summarySan.text,
            contentSan.text,
            JSON.stringify(data.tags),
            nextKind,
            nextStatus,
            nextPriority,
            JSON.stringify(nextAppliesTo),
            finalOneLiner,
            JSON.stringify(nextSourceTaskKeys),
            nextVersion,
            nextSupersededBy,
            now,
            now,
            now,
          );
      }

      const row = this.db
        .prepare('SELECT * FROM project_contexts WHERE project_id = ? AND slug = ?')
        .get(projectId, data.slug) as Row;

      insertContextRevisionInTx(this.db, {
        contextRow: row,
        changeType: existing ? (nextStatus === 'deprecated' ? 'deprecate' : 'update') : 'create',
        changeNote: null,
        proposalId: null,
        actor,
        createdAt: now,
      });
      syncContextFtsRowInTx(this.db, row);

      recordEvent(this.db, {
        project_id: projectId,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: existing ? 'context_updated' : 'context_created',
        payload: {
          slug: data.slug,
          category: data.category,
          kind: nextKind,
          status: nextStatus,
          version: nextVersion,
        },
        created_at: now,
      });

      return row;
    });

    return toContextBlockDTO(savedRow);
  }

  deleteContextBlock(
    projectId: string,
    slug: string,
    actor: AuthActor,
  ): { deleted: true; project_id: string; slug: string } {
    assertRole(actor, ['admin', 'orchestrator']);
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT id FROM project_contexts WHERE project_id = ? AND slug = ?')
        .get(projectId, slug) as { id: string } | undefined;
      if (!existing) {
        throw new HttpError(404, 'CONTEXT_NOT_FOUND', `Context block "${slug}" not found`);
      }
      deleteContextFtsByIdInTx(this.db, String(existing.id));
      this.db
        .prepare('DELETE FROM project_contexts WHERE id = ?')
        .run(String(existing.id));
    });
    return { deleted: true, project_id: projectId, slug };
  }

  getTaskKnowledgePack(input: unknown, actor: AuthActor): TaskKnowledgePackDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    const data = parseOrThrow(GetTaskKnowledgePackSchema, input);

    let task: TaskDTO | null = null;
    let projectId = data.project_id;

    if (data.task_key) {
      const taskRow = this.requireTaskRow(data.task_key);
      task = toTaskDTO(taskRow);
      if (projectId && projectId !== task.project_id) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          `Task "${task.key}" belongs to project "${task.project_id}", not "${projectId}"`,
        );
      }
      projectId = task.project_id;
    }

    if (!projectId) {
      throw new HttpError(400, 'VALIDATION_ERROR', '"project_id" or "task_key" is required');
    }

    assertProjectAccess(actor, projectId);
    const project = toProjectDTO(this.requireProjectRow(projectId));
    return buildTaskKnowledgePack(this.db, project, task, data, nowIso());
  }

  proposeKnowledgeEntry(
    projectId: string,
    input: unknown,
    actor: AuthActor,
  ): KnowledgeProposalDTO {
    assertRole(
      actor,
      ['admin', 'orchestrator', 'worker'],
      'Members are read-only and cannot propose knowledge changes',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const proposal = proposeKnowledgeEntryInTx(this.db, {
      projectId,
      input,
      actor,
      now: nowIso(),
      assertNoSecretsFn: assertNoSecrets,
      recordEventFn: (ev) => recordEvent(this.db, ev),
    });

    if (proposal.tags.some((t) => t.trim().toLowerCase() === SKILL_CANDIDATE_TAG)) {
      this.runSilentSkillDistillationHook(projectId, actor);
    }

    return proposal;
  }

  // --- Skill Distillation (APM-41: 0-Token Sniffer & Auto-Ticket Loop) ---

  private runSilentSkillDistillationHook(projectId: string, actor: AuthActor): void {
    try {
      scanSkillDistillationForProject(this.db, {
        projectId,
        input: { dry_run: false },
        now: nowIso(),
        actor,
        recordEventFn: (ev) => recordEvent(this.db, ev),
      });
    } catch {
      // Non-fatal 0-Token side hook: never block report/audit/proposal persistence
    }
  }

  listSkillDistillationCandidates(
    projectId: string,
    filters: {
      status?: string;
      limit?: number;
      offset?: number;
    },
    actor: AuthActor,
  ): SkillDistillationCandidateListResponse {
    assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    return listSkillDistillationCandidatesQuery(this.db, projectId, filters);
  }

  scanSkillDistillation(
    projectId: string,
    input: unknown,
    actor: AuthActor,
  ): SkillDistillationScanResponse {
    assertNoSecrets(input, 'skill distillation scan');
    const data = parseOrThrow(ScanSkillDistillationSchema, input ?? {});
    if (data.dry_run) {
      assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    } else {
      assertRole(
        actor,
        ['admin', 'orchestrator'],
        'Only admin or orchestrator can persist skill distillation scans; use dry_run=true for read-only preview',
      );
    }
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    return scanSkillDistillationForProject(this.db, {
      projectId,
      input: data,
      now: nowIso(),
      actor,
      recordEventFn: (ev) => recordEvent(this.db, ev),
    });
  }

  reviewSkillDistillationCandidate(
    candidateId: string,
    input: unknown,
    actor: AuthActor,
    expectedProjectId?: string,
  ): {
    candidate: SkillDistillationCandidateDTO;
    created_task: TaskDTO | null;
  } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can review or approve skill distillation candidates',
    );
    if (expectedProjectId) {
      assertProjectAccess(actor, expectedProjectId);
      this.requireProjectRow(expectedProjectId);
    }

    return reviewSkillDistillationCandidateInTx(this.db, {
      candidateId,
      expectedProjectId,
      input,
      actor,
      now: nowIso(),
      assertProjectAccessFn: assertProjectAccess,
      assertNoSecretsFn: assertNoSecrets,
      toTaskDTOFn: (row) => toTaskDTO(row),
      recordEventFn: (ev) => recordEvent(this.db, ev),
    });
  }

  reviewKnowledgeCandidate(
    proposalId: string,
    input: unknown,
    actor: AuthActor,
    expectedProjectId?: string,
  ): { proposal: KnowledgeProposalDTO; applied_context: ContextBlockDTO | null } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can review knowledge proposals',
    );
    if (expectedProjectId) {
      assertProjectAccess(actor, expectedProjectId);
      this.requireProjectRow(expectedProjectId);
    }

    return reviewKnowledgeCandidateInTx(this.db, {
      proposalId,
      expectedProjectId,
      input,
      actor,
      now: nowIso(),
      assertProjectAccessFn: assertProjectAccess,
      assertNoSecretsFn: assertNoSecrets,
      recordEventFn: (ev) => recordEvent(this.db, ev),
    });
  }

  listKnowledgeProposals(
    projectId: string,
    filters: {
      status?: string;
      target_slug?: string;
      limit?: number;
      offset?: number;
    },
    actor: AuthActor,
  ): KnowledgeProposalListResponse {
    assertRole(
      actor,
      ['admin', 'orchestrator', 'worker'],
      'Members are not permitted to inspect pending knowledge proposals',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    return listKnowledgeProposalsQuery(this.db, projectId, filters, actor);
  }

  getKnowledgeProposal(
    projectId: string,
    proposalId: string,
    actor: AuthActor,
  ): KnowledgeProposalDTO {
    assertRole(
      actor,
      ['admin', 'orchestrator', 'worker'],
      'Members are not permitted to inspect pending knowledge proposals',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const row = this.db
      .prepare('SELECT * FROM knowledge_proposals WHERE id = ? AND project_id = ?')
      .get(proposalId, projectId) as Row | undefined;
    if (!row) {
      throw new HttpError(
        404,
        'PROPOSAL_NOT_FOUND',
        `Knowledge proposal "${proposalId}" not found`,
      );
    }
    if (actor.role === 'worker' && !isSameProposalOwner(row, actor)) {
      throw new HttpError(
        403,
        'FORBIDDEN',
        'Workers can only view their own knowledge proposals',
      );
    }
    return toKnowledgeProposalDTO(row);
  }

  withdrawKnowledgeProposal(
    projectId: string,
    proposalId: string,
    actor: AuthActor,
  ): KnowledgeProposalDTO {
    assertRole(
      actor,
      ['admin', 'orchestrator', 'worker'],
      'Members are read-only and cannot withdraw knowledge proposals',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const now = nowIso();
    return withImmediateTransaction(this.db, () => {
      const row = this.db
        .prepare('SELECT * FROM knowledge_proposals WHERE id = ? AND project_id = ?')
        .get(proposalId, projectId) as Row | undefined;
      if (!row) {
        throw new HttpError(
          404,
          'PROPOSAL_NOT_FOUND',
          `Knowledge proposal "${proposalId}" not found`,
        );
      }
      if (actor.role === 'worker' && !isSameProposalOwner(row, actor)) {
        throw new HttpError(
          403,
          'FORBIDDEN',
          'Workers can only withdraw their own knowledge proposals',
        );
      }
      if (String(row.status) !== 'pending') {
        throw new HttpError(
          409,
          'PROPOSAL_NOT_PENDING',
          `Knowledge proposal "${proposalId}" is already "${String(row.status)}"`,
        );
      }

      this.db
        .prepare("UPDATE knowledge_proposals SET status = 'withdrawn', updated_at = ? WHERE id = ?")
        .run(now, proposalId);

      recordEvent(this.db, {
        project_id: projectId,
        run_id: row.source_run_id ? String(row.source_run_id) : null,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'knowledge_proposal_withdrawn',
        payload: {
          proposal_id: proposalId,
          target_slug: String(row.target_slug),
        },
        created_at: now,
      });

      const updated = this.db
        .prepare('SELECT * FROM knowledge_proposals WHERE id = ?')
        .get(proposalId) as Row;
      return toKnowledgeProposalDTO(updated);
    });
  }

  listContextRevisions(
    projectId: string,
    slug: string,
    actor: AuthActor,
  ): { project_id: string; slug: string; revisions: ContextRevisionDTO[] } {
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const rows = this.db
      .prepare(
        `SELECT * FROM project_context_revisions
         WHERE project_id = ? AND slug = ?
         ORDER BY version DESC`,
      )
      .all(projectId, slug) as Row[];

    if (rows.length === 0) {
      const exists = this.db
        .prepare('SELECT id FROM project_contexts WHERE project_id = ? AND slug = ?')
        .get(projectId, slug);
      if (!exists) {
        throw new HttpError(404, 'CONTEXT_NOT_FOUND', `Context block "${slug}" not found`);
      }
    }

    return {
      project_id: projectId,
      slug,
      revisions: rows.map(toContextRevisionDTO),
    };
  }

  // --- Snapshot ---

  getProjectSnapshot(
    projectId: string,
    filters: {
      capabilities?: string[];
      host?: string;
      detail_level?: SnapshotDetailLevel;
      include_awaiting_device_test?: boolean;
    },
    actor: AuthActor,
  ): ProjectSnapshot {
    assertProjectAccess(actor, projectId);
    const detailLevel: SnapshotDetailLevel =
      filters.detail_level === undefined
        ? 'summary'
        : parseOrThrow(SnapshotDetailLevelSchema, filters.detail_level);
    if (
      filters.include_awaiting_device_test !== undefined &&
      typeof filters.include_awaiting_device_test !== 'boolean'
    ) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        '"include_awaiting_device_test" must be a boolean',
      );
    }
    const includeAwaitingDeviceTest = filters.include_awaiting_device_test ?? false;

    const project = toProjectDTO(this.requireProjectRow(projectId));
    const now = nowIso();
    const nowMs = Date.parse(now);

    const taskRows = this.db
      .prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY priority ASC, created_at ASC')
      .all(projectId) as Row[];
    const deletedUserIds = this.getDeletedUserIdSet(
      taskRows.flatMap((r) => [
        r.created_by_user_id ? String(r.created_by_user_id) : null,
        r.reporter_user_id ? String(r.reporter_user_id) : null,
      ]),
    );
    const tasks = taskRows.map((r) => toTaskDTO(r, deletedUserIds));

    const taskStatusByKey = new Map<string, TaskStatus>();
    const taskById = new Map<string, TaskDTO>();
    const activeRunIds = new Set<string>();
    for (const t of tasks) {
      taskStatusByKey.set(t.key.toUpperCase(), t.status);
      taskById.set(t.id, t);
      if (t.active_run_id) activeRunIds.add(t.active_run_id);
    }

    const runRows = this.db
      .prepare('SELECT * FROM agent_runs WHERE project_id = ? ORDER BY started_at DESC')
      .all(projectId) as Row[];

    const handoffRows = this.db
      .prepare('SELECT * FROM run_failure_handoffs WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Row[];
    const handoffSummaryByRunId = new Map<string, FailureHandoffSummaryDTO>();
    const latestHandoffSummaryByTaskId = new Map<string, FailureHandoffSummaryDTO>();
    for (const hr of handoffRows) {
      const summary = toFailureHandoffSummaryDTO(toFailureHandoffDTO(hr));
      const rId = String(hr.run_id);
      const tId = String(hr.task_id);
      if (!handoffSummaryByRunId.has(rId)) {
        handoffSummaryByRunId.set(rId, summary);
      }
      if (!latestHandoffSummaryByTaskId.has(tId)) {
        latestHandoffSummaryByTaskId.set(tId, summary);
      }
    }

    const runsById = new Map<string, AgentRunDTO>();
    const activeRuns: AgentRunDTO[] = [];
    const staleRuns: AgentRunDTO[] = [];

    for (const r of runRows) {
      const id = String(r.id);
      const task = taskById.get(String(r.task_id));
      const dto = toRunDTO(r, nowMs, activeRunIds.has(id), task);
      runsById.set(id, dto);
      if (isActiveRunStatus(dto.status) && !dto.is_stale) {
        activeRuns.push(dto);
      } else if (dto.is_stale) {
        const handoffSummary = handoffSummaryByRunId.get(id);
        if (handoffSummary) {
          dto.failure_handoff = handoffSummary;
        }
        staleRuns.push(dto);
      }
    }

    const capSet =
      filters.capabilities && filters.capabilities.length > 0
        ? new Set(filters.capabilities.map((c) => c.trim()).filter(Boolean))
        : null;

    // APM-21 AC-3: Load repro-gate state for tasks linked to submissions so gated tasks are excluded from dispatchable
    const subRowsForGate = this.db
      .prepare(
        `SELECT id, require_repro_gate, repro_gate, repro_attempts_json, candidate_fix_ref, external_owner
         FROM submissions
         WHERE project_id = ?`,
      )
      .all(projectId) as Row[];
    const subGateById = new Map<string, Row>(subRowsForGate.map((r) => [String(r.id), r]));

    const dispatchable = tasks.filter((t) => {
      if (t.status !== 'ready') return false;
      if (!t.auto_dispatch) return false;
      if (t.active_run_id !== null) return false;
      if (!t.blocked_by.every((k) => taskStatusByKey.get(k.toUpperCase()) === 'done')) {
        return false;
      }
      if (t.source_submission_id) {
        const subRow = subGateById.get(t.source_submission_id);
        if (subRow && evaluateSubmissionReproGateBlock(subRow).blocked) {
          return false;
        }
      }
      if (capSet && t.required_capabilities.length > 0) {
        if (!t.required_capabilities.every((c) => capSet.has(c))) {
          return false;
        }
      }
      return true;
    });

    const pendingAudit: Array<{ task: TaskDTO; run: AgentRunDTO }> = [];
    for (const t of tasks) {
      if (t.status !== 'in_audit') continue;
      let matchedRun: AgentRunDTO | undefined;
      if (t.active_run_id) {
        matchedRun = runsById.get(t.active_run_id);
      }
      if (!matchedRun) {
        matchedRun = Array.from(runsById.values()).find(
          (r) => r.task_id === t.id && r.status === 'submitted',
        );
      }
      if (matchedRun) {
        pendingAudit.push({ task: t, run: matchedRun });
      }
    }

    const awaitingDeviceTest = tasks.filter(
      (t) => t.status === 'done' && t.human_verification === 'pending',
    );
    const blocked = tasks.filter((t) => t.status === 'blocked');
    const draft = tasks.filter((t) => t.status === 'draft');

    const counts: ProjectSnapshot['counts'] = {
      draft: 0,
      ready: 0,
      in_progress: 0,
      in_audit: 0,
      done: 0,
      blocked: 0,
      canceled: 0,
      awaiting_device_test: 0,
      verified: 0,
    };
    for (const t of tasks) {
      counts[t.status] += 1;
      if (t.status === 'done' && t.human_verification === 'pending') {
        counts.awaiting_device_test += 1;
      }
      if (t.human_verification === 'verified') {
        counts.verified += 1;
      }
    }

    const contextIndex = this.listContextIndex(projectId, actor, {
      summaryMode: detailLevel === 'summary',
    });
    const pendingSubRow = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM submissions WHERE project_id = ? AND status = 'pending_review'",
      )
      .get(projectId) as { cnt: number } | undefined;
    const pendingSubmissionsCount = pendingSubRow ? Number(pendingSubRow.cnt) : 0;
    const pendingProposalsRow = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM knowledge_proposals WHERE project_id = ? AND status = 'pending'",
      )
      .get(projectId) as { cnt: number } | undefined;
    const pendingKnowledgeProposalsCount = pendingProposalsRow
      ? Number(pendingProposalsRow.cnt)
      : 0;
    const skillDistillationSnapshot = buildSkillDistillationProjectSnapshot(
      this.db,
      projectId,
      detailLevel,
    );
    const testHubSnapshot = buildTestHubProjectSnapshot(this.db, projectId, nowMs);
    const pipelineSnapshot = buildWorkflowPipelineProjectSnapshot(
      this.db,
      projectId,
      nowMs,
      this.webhookDispatcher,
    );

    const formatTask = (task: TaskDTO): SnapshotTaskItem =>
      detailLevel === 'full' ? task : toTaskSummaryDTO(task);
    const formatBlockedTask = (task: TaskDTO): SnapshotTaskItem => {
      const base = formatTask(task);
      const latestHandoff = latestHandoffSummaryByTaskId.get(task.id);
      return latestHandoff ? { ...base, latest_failure_handoff: latestHandoff } : base;
    };
    const formatPendingAudit = (item: {
      task: TaskDTO;
      run: AgentRunDTO;
    }): SnapshotPendingAuditItem =>
      detailLevel === 'full'
        ? item
        : {
            task: toTaskSummaryDTO(item.task),
            run: toPendingAuditRunSummaryDTO(item.run),
          };

    return {
      generated_at: now,
      project,
      andon: toSnapshotAndonDTO(this.db, projectId),
      capacity: {
        active_count: activeRuns.length,
        max_concurrency: project.max_concurrency,
        available_slots: Math.max(0, project.max_concurrency - activeRuns.length),
      },
      active_runs: activeRuns,
      stale_runs: staleRuns,
      queues: {
        dispatchable: dispatchable.map(formatTask),
        pending_audit: pendingAudit.map(formatPendingAudit),
        awaiting_device_test: includeAwaitingDeviceTest
          ? awaitingDeviceTest.map(formatTask)
          : [],
        blocked: blocked.map(formatBlockedTask),
        draft: draft.map(formatTask),
      },
      counts,
      pending_submissions_count: pendingSubmissionsCount,
      pending_knowledge_proposals_count: pendingKnowledgeProposalsCount,
      ...skillDistillationSnapshot,
      context_index: contextIndex,
      ...testHubSnapshot,
      ...pipelineSnapshot,
    };
  }

  // --- Andon (Stop-the-line) ---

  getAndonStatus(projectId: string | undefined, actor: AuthActor): AndonStatusDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    if (projectId) {
      assertProjectAccess(actor, projectId);
      this.requireProjectRow(projectId);
    }
    return buildAndonStatusDTO(this.db, projectId ?? null);
  }

  raiseAndon(input: unknown, actor: AuthActor): AndonStatusDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker']);
    const data = parseOrThrow(RaiseAndonSchema, input);
    assertNoSecrets(data, 'andon');

    const scope: AndonScope = data.scope ?? (data.project_id ? 'project' : 'global');
    const projectId = scope === 'project' ? (data.project_id as string) : null;

    if (scope === 'project' && projectId) {
      assertProjectAccess(actor, projectId);
      this.requireProjectRow(projectId);
    } else if (!actor.project_ids.includes('*')) {
      throw new HttpError(
        403,
        'PROJECT_SCOPE_DENIED',
        'Only wildcard-scoped actors are permitted to raise global Andon',
      );
    }

    const reason = truncateAndonReason(data.reason);
    const now = nowIso();
    const key = andonScopeKey(scope, projectId);

    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO andon_states
            (scope_key, scope, project_id, active, reason, raised_by, raised_at,
             cleared_at, cleared_by, source_run_id, updated_at)
           VALUES (?, ?, ?, 1, ?, ?, ?, NULL, NULL, ?, ?)
           ON CONFLICT(scope_key) DO UPDATE SET
             active = 1,
             reason = excluded.reason,
             raised_by = excluded.raised_by,
             raised_at = excluded.raised_at,
             cleared_at = NULL,
             cleared_by = NULL,
             source_run_id = excluded.source_run_id,
             updated_at = excluded.updated_at`,
        )
        .run(
          key,
          scope,
          projectId,
          reason,
          actor.name,
          now,
          data.source_run_id ?? null,
          now,
        );

      if (scope === 'project' && projectId) {
        recordEvent(this.db, {
          project_id: projectId,
          run_id: data.source_run_id ?? null,
          actor_role: actor.role,
          actor_name: actor.name,
          actor_user_id: actor.user_id,
          event_type: 'andon_raised',
          payload: {
            scope,
            reason,
            source_run_id: data.source_run_id ?? null,
          },
          created_at: now,
        });
      }
    });

    return buildAndonStatusDTO(this.db, projectId);
  }

  clearAndon(input: unknown, actor: AuthActor): AndonStatusDTO {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can clear Andon',
    );
    const data = parseOrThrow(ClearAndonSchema, input ?? {});
    assertNoSecrets(data, 'andon clear');

    const scope: AndonScope = data.scope ?? (data.project_id ? 'project' : 'global');
    const projectId = scope === 'project' ? (data.project_id as string) : null;

    if (scope === 'project' && projectId) {
      assertProjectAccess(actor, projectId);
      this.requireProjectRow(projectId);
    } else if (!actor.project_ids.includes('*')) {
      throw new HttpError(
        403,
        'PROJECT_SCOPE_DENIED',
        'Only wildcard-scoped actors are permitted to clear global Andon',
      );
    }

    const now = nowIso();
    const key = andonScopeKey(scope, projectId);

    withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT scope_key FROM andon_states WHERE scope_key = ?')
        .get(key);
      if (existing) {
        this.db
          .prepare(
            `UPDATE andon_states
             SET active = 0, cleared_at = ?, cleared_by = ?, updated_at = ?
             WHERE scope_key = ?`,
          )
          .run(now, actor.name, now, key);
      } else {
        this.db
          .prepare(
            `INSERT INTO andon_states
              (scope_key, scope, project_id, active, reason, raised_by, raised_at,
               cleared_at, cleared_by, source_run_id, updated_at)
             VALUES (?, ?, ?, 0, NULL, NULL, NULL, ?, ?, NULL, ?)`,
          )
          .run(key, scope, projectId, now, actor.name, now);
      }

      if (scope === 'project' && projectId) {
        recordEvent(this.db, {
          project_id: projectId,
          actor_role: actor.role,
          actor_name: actor.name,
          actor_user_id: actor.user_id,
          event_type: 'andon_cleared',
          payload: {
            scope,
            note: data.note ?? null,
          },
          created_at: now,
        });
      }
    });

    return buildAndonStatusDTO(this.db, projectId);
  }

  // --- Tasks ---

  listTasks(
    projectId: string,
    filters: {
      status?: string;
      human_verification?: string;
      type?: string;
      search?: string;
      reporter?: string;
    },
    actor: AuthActor,
  ): TaskDTO[] {
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const rows = this.db
      .prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY priority ASC, seq ASC')
      .all(projectId) as Row[];
    const deletedUserIds = this.getDeletedUserIdSet(
      rows.flatMap((r) => [
        r.created_by_user_id ? String(r.created_by_user_id) : null,
        r.reporter_user_id ? String(r.reporter_user_id) : null,
      ]),
    );

    let tasks = rows.map((r) => toTaskDTO(r, deletedUserIds));
    if (filters.status) {
      const wanted = new Set(filters.status.split(',').map((s) => s.trim()).filter(Boolean));
      tasks = tasks.filter((t) => wanted.has(t.status));
    }
    if (filters.human_verification) {
      const wanted = new Set(
        filters.human_verification.split(',').map((s) => s.trim()).filter(Boolean),
      );
      tasks = tasks.filter((t) => wanted.has(t.human_verification));
    }
    if (filters.type) {
      const wanted = new Set(filters.type.split(',').map((s) => s.trim()).filter(Boolean));
      tasks = tasks.filter((t) => wanted.has(t.type));
    }
    if (filters.reporter && filters.reporter.trim()) {
      const rawRep = filters.reporter.trim();
      if (rawRep === 'me') {
        tasks = tasks.filter((t) =>
          actor.user_id
            ? t.reporter_user_id === actor.user_id || t.created_by_user_id === actor.user_id
            : t.reporter_name === actor.name || t.created_by_name === actor.name,
        );
      } else {
        const repLower = rawRep.toLowerCase();
        tasks = tasks.filter(
          (t) =>
            (t.reporter_user_id && t.reporter_user_id === rawRep) ||
            (t.reporter_name && t.reporter_name.toLowerCase().includes(repLower)) ||
            (t.created_by_name && t.created_by_name.toLowerCase().includes(repLower)),
        );
      }
    }
    if (filters.search && filters.search.trim()) {
      const q = filters.search.trim().toLowerCase();
      tasks = tasks.filter(
        (t) =>
          t.key.toLowerCase().includes(q) ||
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          (t.reporter_name?.toLowerCase().includes(q) ?? false),
      );
    }
    return tasks;
  }

  getTaskDetail(taskKeyOrId: string, actor: AuthActor): TaskDetailResponse {
    const row = this.requireTaskRow(taskKeyOrId);
    const baseTask = toTaskDTO(row);
    assertProjectAccess(actor, baseTask.project_id);

    const blockingMap = this.getTaskStatusMap(baseTask.project_id, baseTask.blocked_by);
    const blockingTasks = baseTask.blocked_by.map((k) => {
      const found = blockingMap.get(k.toUpperCase());
      return {
        key: found?.key ?? k,
        title: found?.title ?? '(missing task)',
        status: found?.status ?? ('blocked' as TaskStatus),
      };
    });
    const blockersResolved = baseTask.blocked_by.every(
      (k) => blockingMap.get(k.toUpperCase())?.status === 'done',
    );

    const relatedMap = this.getTaskStatusMap(baseTask.project_id, baseTask.related_to);
    const relatedTasks = baseTask.related_to
      .map((k) => relatedMap.get(k.toUpperCase()))
      .filter((x): x is { key: string; title: string; status: TaskStatus; type: TaskType } => Boolean(x));

    const runRows = this.db
      .prepare('SELECT * FROM agent_runs WHERE task_id = ? ORDER BY attempt DESC, started_at DESC')
      .all(baseTask.id) as Row[];

    const handoffRows = this.db
      .prepare('SELECT * FROM run_failure_handoffs WHERE task_id = ? ORDER BY created_at DESC')
      .all(baseTask.id) as Row[];
    const handoffs = handoffRows.map(toFailureHandoffDTO);
    const handoffByRunId = new Map<string, FailureHandoffDTO>(
      handoffs.map((h) => [h.run_id, h]),
    );

    const nowMs = Date.now();
    const project = toProjectDTO(this.requireProjectRow(baseTask.project_id));
    const runs: RunDetailBundle[] = runRows.map((rr) => {
      const run = toRunDTO(rr, nowMs, baseTask.active_run_id === String(rr.id));
      const reportRow = this.db
        .prepare('SELECT * FROM run_reports WHERE run_id = ?')
        .get(run.id) as Row | undefined;
      const auditRows = this.db
        .prepare('SELECT * FROM audit_verdicts WHERE run_id = ? ORDER BY created_at ASC')
        .all(run.id) as Row[];
      const artifactRows = this.db
        .prepare('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at ASC')
        .all(run.id) as Row[];

      const report = reportRow ? toReportDTO(reportRow) : null;
      const audits = auditRows.map(toAuditDTO);
      const artifacts = artifactRows.map(toArtifactDTO);
      const latestAudit = audits.length > 0 ? audits[audits.length - 1] : null;
      const measurementChecks = report ? report.measurement_checks : [];
      const verificationGate = report
        ? evaluateVerificationGate({
            task: baseTask,
            report: report.report,
            auditVerificationTier: latestAudit?.verification_tier ?? null,
            measurementChecks,
          })
        : undefined;
      const hostScreenshotCheck = report
        ? evaluateHostScreenshotCheck({
            auditPolicy: project.audit_policy,
            task: baseTask,
            report: report.report,
            auditVerificationTier: latestAudit?.verification_tier ?? null,
            artifacts,
          })
        : undefined;
      const impactScopeCoverage = report
        ? evaluateImpactScopeCoverage({
            auditPolicy: project.audit_policy,
            report: report.report,
            auditVerificationTier: latestAudit?.verification_tier ?? null,
          })
        : undefined;

      return {
        run,
        report,
        measurement_checks: measurementChecks,
        ...(verificationGate ? { verification_gate: verificationGate } : {}),
        ...(hostScreenshotCheck ? { host_screenshot_check: hostScreenshotCheck } : {}),
        ...(impactScopeCoverage ? { impact_scope_coverage: impactScopeCoverage } : {}),
        failure_handoff: handoffByRunId.get(run.id) ?? null,
        audits,
        artifacts,
        resolved_evidence_refs: resolveRunEvidenceRefs(report?.report, artifacts),
      };
    });

    const eventRows = this.db
      .prepare('SELECT * FROM events WHERE task_id = ? ORDER BY id DESC LIMIT 200')
      .all(baseTask.id) as Row[];

    const deletedUserIds = this.getDeletedUserIdSet([
      baseTask.created_by_user_id,
      baseTask.reporter_user_id,
      ...eventRows.map((e) => (e.actor_user_id ? String(e.actor_user_id) : null)),
    ]);
    const task = toTaskDTO(row, deletedUserIds);

    const linkedExecRows = this.db
      .prepare(
        `SELECT e.id, e.run_id, e.stage_key, e.case_key, e.title, e.status, e.summary, e.error_detail,
                r.test_task_id, r.round
         FROM test_executions e
         JOIN test_runs r ON r.id = e.run_id
         WHERE e.project_id = ?
           AND (
             e.id = ?
             OR EXISTS (
               SELECT 1 FROM json_each(e.linked_task_keys_json)
               WHERE UPPER(CAST(value AS TEXT)) = UPPER(?)
             )
           )
         ORDER BY r.seq DESC, e.stage_order ASC, e.case_order ASC`,
      )
      .all(
        baseTask.project_id,
        baseTask.source_test_execution_id ?? '',
        baseTask.key,
      ) as Row[];
    const linkedTestExecutions: LinkedTestExecutionSummaryDTO[] = linkedExecRows.map((er) => ({
      execution_id: String(er.id),
      test_run_id: String(er.run_id),
      test_task_id: String(er.test_task_id),
      round: Number(er.round),
      stage_key: String(er.stage_key),
      case_key: String(er.case_key),
      title: String(er.title),
      status: String(er.status) as TestExecutionStatus,
      summary: er.summary === null ? null : String(er.summary),
      error_detail: er.error_detail === null ? null : String(er.error_detail),
    }));

    return {
      task,
      blockers_resolved: blockersResolved,
      blocking_tasks: blockingTasks,
      related_tasks: relatedTasks,
      linked_test_executions: linkedTestExecutions,
      latest_failure_handoff: handoffs[0] ?? null,
      runs,
      events: eventRows.map((e) => toEventDTO(e, deletedUserIds)),
    };
  }

  createTask(projectId: string, input: unknown, actor: AuthActor): TaskDTO {
    assertRole(actor, ['admin', 'orchestrator']);
    assertProjectAccess(actor, projectId);
    const data = parseOrThrow(CreateTaskSchema, input);
    assertNoSecrets(data, 'task');

    const now = nowIso();
    let createdId = '';

    withImmediateTransaction(this.db, () => {
      const proj = this.requireProjectRow(projectId);
      const seq = Number(proj.next_task_seq);
      const key = `${String(proj.key_prefix)}-${seq}`;
      createdId = crypto.randomUUID();

      let sourceSubmissionId: string | null = null;
      let sourceSubRow: Row | null = null;
      let reporterUserId: string | null = actor.user_id;
      let reporterName: string | null = actor.display_name ?? actor.name;
      let initialSourceLinks: string[] = [];
      let mergedRelatedTo = [...data.related_to];

      if (data.source_submission_id) {
        const subRow = this.db
          .prepare('SELECT * FROM submissions WHERE id = ?')
          .get(data.source_submission_id) as Row | undefined;
        if (!subRow) {
          throw new HttpError(
            404,
            'SUBMISSION_NOT_FOUND',
            `Source submission "${data.source_submission_id}" not found`,
          );
        }
        if (String(subRow.project_id) !== projectId) {
          throw new HttpError(
            400,
            'SUBMISSION_PROJECT_MISMATCH',
            `Source submission "${data.source_submission_id}" belongs to project "${String(subRow.project_id)}", not "${projectId}"`,
          );
        }

        // APM-21 AC-2 & AC-3: Enforce confident_duplicate block & repro_gate / verify_existing_fix / owned_externally gates
        assertSubmissionAllowsTaskCreation(subRow, {
          status: data.status,
          auto_dispatch: data.auto_dispatch,
        });

        sourceSubRow = subRow;
        sourceSubmissionId = String(subRow.id);
        reporterUserId =
          subRow.submitted_by_user_id === null || subRow.submitted_by_user_id === undefined
            ? null
            : String(subRow.submitted_by_user_id);
        reporterName = data.reporter_name ?? String(subRow.submitted_by_name);

        const coords = parseJson<SourceCoordinates | null>(subRow.source_coordinates_json, null);
        const subLinks = parseJson<string[]>(subRow.source_links_json, []);
        initialSourceLinks = Array.from(
          new Set([...(coords?.permalink ? [coords.permalink] : []), ...subLinks]),
        );

        // If submission had possibly_related task matches, automatically surface them in related_to
        if (String(subRow.dedupe_classification ?? '') === 'possibly_related') {
          const dedupeRes = parseJson<DedupeCheckResultDTO | null>(subRow.dedupe_result_json, null);
          const relatedTaskKeys =
            dedupeRes?.candidates
              .filter((c) => c.target_type === 'task' && c.target_key)
              .map((c) => c.target_key as string) ?? [];
          mergedRelatedTo = Array.from(new Set([...mergedRelatedTo, ...relatedTaskKeys]));
        }
      } else if (data.reporter_name) {
        reporterUserId = null;
        reporterName = data.reporter_name;
      }

      // APM-7 AC-2: Resolve and validate source_test_* linkage + duplicate prevention
      let sourceTestRunId: string | null = null;
      let sourceTestExecutionId: string | null = null;
      let sourceTestCaseKey: string | null = data.source_test_case_key ?? null;
      let targetExecRow: Row | null = null;
      let targetRunRow: Row | null = null;

      if (data.source_test_execution_id) {
        const execRow = this.db
          .prepare('SELECT * FROM test_executions WHERE id = ?')
          .get(data.source_test_execution_id) as Row | undefined;
        if (!execRow) {
          throw new HttpError(
            404,
            'TEST_EXECUTION_NOT_FOUND',
            `Source test execution "${data.source_test_execution_id}" not found`,
          );
        }
        const execProjectId = String(execRow.project_id);
        assertProjectAccess(actor, execProjectId);
        if (execProjectId !== projectId) {
          throw new HttpError(
            400,
            'TEST_EXECUTION_PROJECT_MISMATCH',
            `Source test execution "${data.source_test_execution_id}" belongs to project "${execProjectId}", not "${projectId}"`,
          );
        }
        const runRow = this.db
          .prepare('SELECT * FROM test_runs WHERE id = ?')
          .get(String(execRow.run_id)) as Row | undefined;
        if (!runRow) {
          throw new HttpError(
            404,
            'TEST_RUN_NOT_FOUND',
            `Source test run "${String(execRow.run_id)}" not found`,
          );
        }
        if (
          data.source_test_run_id &&
          data.source_test_run_id !== String(runRow.id) &&
          data.source_test_run_id.toUpperCase() !== String(runRow.test_task_id).toUpperCase()
        ) {
          throw new HttpError(
            400,
            'SOURCE_TEST_MISMATCH',
            `source_test_execution_id "${data.source_test_execution_id}" does not belong to source_test_run_id "${data.source_test_run_id}"`,
          );
        }
        if (
          data.source_test_case_key &&
          data.source_test_case_key !== String(execRow.case_key)
        ) {
          throw new HttpError(
            400,
            'SOURCE_TEST_MISMATCH',
            `source_test_case_key "${data.source_test_case_key}" does not match execution case_key "${String(execRow.case_key)}"`,
          );
        }
        targetExecRow = execRow;
        targetRunRow = runRow;
      } else if (data.source_test_run_id) {
        const runRow = this.db
          .prepare(
            'SELECT * FROM test_runs WHERE id = ? OR UPPER(test_task_id) = UPPER(?)',
          )
          .get(data.source_test_run_id, data.source_test_run_id) as Row | undefined;
        if (!runRow) {
          throw new HttpError(
            404,
            'TEST_RUN_NOT_FOUND',
            `Source test run "${data.source_test_run_id}" not found`,
          );
        }
        const runProjectId = String(runRow.project_id);
        assertProjectAccess(actor, runProjectId);
        if (runProjectId !== projectId) {
          throw new HttpError(
            400,
            'TEST_RUN_PROJECT_MISMATCH',
            `Source test run "${data.source_test_run_id}" belongs to project "${runProjectId}", not "${projectId}"`,
          );
        }
        targetRunRow = runRow;
        sourceTestRunId = String(runRow.id);
        if (data.source_test_case_key) {
          const execRow = this.db
            .prepare('SELECT * FROM test_executions WHERE run_id = ? AND case_key = ?')
            .get(String(runRow.id), data.source_test_case_key) as Row | undefined;
          if (!execRow) {
            throw new HttpError(
              404,
              'TEST_EXECUTION_NOT_FOUND',
              `Case "${data.source_test_case_key}" not found in test run "${String(runRow.test_task_id)}"`,
            );
          }
          targetExecRow = execRow;
        }
      }

      if (targetExecRow && targetRunRow) {
        if (String(targetExecRow.status) !== 'failed') {
          throw new HttpError(
            409,
            'EXECUTION_NOT_FAILED',
            `Source test execution "${String(targetExecRow.id)}" is in status "${String(targetExecRow.status)}" (must be "failed")`,
          );
        }
        sourceTestRunId = String(targetRunRow.id);
        sourceTestExecutionId = String(targetExecRow.id);
        sourceTestCaseKey = String(targetExecRow.case_key);

        if (!data.allow_duplicate_test_ticket) {
          const linkedKeys = parseJson<string[]>(targetExecRow.linked_task_keys_json, []);
          const byExecRows = this.db
            .prepare(
              "SELECT key, status FROM tasks WHERE project_id = ? AND source_test_execution_id = ? AND status != 'canceled'",
            )
            .all(projectId, sourceTestExecutionId) as Array<{ key: string; status: string }>;
          let linkedActiveRows: Array<{ key: string; status: string }> = [];
          if (linkedKeys.length > 0) {
            const ph = linkedKeys.map(() => '?').join(',');
            linkedActiveRows = this.db
              .prepare(
                `SELECT key, status FROM tasks WHERE project_id = ? AND status != 'canceled' AND UPPER(key) IN (${ph})`,
              )
              .all(projectId, ...linkedKeys.map((k) => k.toUpperCase())) as Array<{
              key: string;
              status: string;
            }>;
          }
          const activeKeys = Array.from(
            new Set([
              ...byExecRows.map((r) => String(r.key)),
              ...linkedActiveRows.map((r) => String(r.key)),
            ]),
          );
          if (activeKeys.length > 0) {
            throw new HttpError(
              409,
              'DUPLICATE_TEST_FIX_TASK',
              `Failed test execution "${sourceTestExecutionId}" (${sourceTestCaseKey}) is already linked to active fix task(s): ${activeKeys.join(', ')}`,
              {
                execution_id: sourceTestExecutionId,
                case_key: sourceTestCaseKey,
                existing_task_keys: activeKeys,
              },
            );
          }
        }
      }

      this.db
        .prepare('UPDATE projects SET next_task_seq = ?, updated_at = ? WHERE id = ?')
        .run(seq + 1, now, projectId);

      this.db
        .prepare(
          `INSERT INTO tasks
            (id, key, project_id, seq, title, description, type, priority, status, auto_dispatch,
             human_verification, acceptance_criteria_json, measurements_spec_json, required_capabilities_json, target_repos_json,
             blocked_by_json, related_to_json, max_retries, created_by_user_id, created_by_name,
             source_submission_id, source_test_run_id, source_test_execution_id, source_test_case_key,
             reporter_user_id, reporter_name, recurrence_count, source_links_json, duplicate_submission_ids_json,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'none', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, '[]', ?, ?)`,
        )
        .run(
          createdId,
          key,
          projectId,
          seq,
          data.title,
          data.description,
          data.type,
          data.priority,
          data.status,
          boolToInt(data.auto_dispatch),
          JSON.stringify(data.acceptance_criteria),
          JSON.stringify(data.measurements_spec),
          JSON.stringify(data.required_capabilities),
          JSON.stringify(data.target_repos),
          JSON.stringify(data.blocked_by),
          JSON.stringify(mergedRelatedTo),
          data.max_retries ?? null,
          actor.user_id,
          actor.display_name ?? actor.name,
          sourceSubmissionId,
          sourceTestRunId,
          sourceTestExecutionId,
          sourceTestCaseKey,
          reporterUserId,
          reporterName,
          JSON.stringify(initialSourceLinks),
          now,
          now,
        );

      if (sourceSubRow) {
        captureOrUpdateTriageSnapshotInTx(this.db, sourceSubRow, now, key);
      }

      recordEvent(this.db, {
        project_id: projectId,
        task_id: createdId,
        task_key: key,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'task_created',
        payload: {
          title: data.title,
          type: data.type,
          status: data.status,
          priority: data.priority,
          ...(sourceSubmissionId ? { source_submission_id: sourceSubmissionId } : {}),
          ...(sourceTestRunId ? { source_test_run_id: sourceTestRunId } : {}),
          ...(sourceTestExecutionId ? { source_test_execution_id: sourceTestExecutionId } : {}),
          ...(sourceTestCaseKey ? { source_test_case_key: sourceTestCaseKey } : {}),
          ...(reporterName ? { reporter_name: reporterName } : {}),
        },
        created_at: now,
      });

      if (targetRunRow && targetRunRow.pipeline_id) {
        syncWorkflowPipelineLinkedTasksInTx(
          this.db,
          String(targetRunRow.pipeline_id),
          [key],
          actor,
          now,
        );
      }

      if (targetExecRow && targetRunRow && sourceTestExecutionId) {
        const existingKeys = parseJson<string[]>(targetExecRow.linked_task_keys_json, []);
        const nextLinkedKeys = existingKeys.some((k) => k.toUpperCase() === key.toUpperCase())
          ? existingKeys
          : [...existingKeys, key];
        this.db
          .prepare(
            'UPDATE test_executions SET linked_task_keys_json = ?, updated_at = ? WHERE id = ?',
          )
          .run(JSON.stringify(nextLinkedKeys), now, sourceTestExecutionId);

        recordEvent(this.db, {
          project_id: projectId,
          task_id: createdId,
          task_key: key,
          actor_role: actor.role,
          actor_name: actor.name,
          actor_user_id: actor.user_id,
          event_type: 'test_execution_task_linked',
          payload: {
            test_run_id: sourceTestRunId,
            test_task_id: String(targetRunRow.test_task_id),
            execution_id: sourceTestExecutionId,
            stage_key: String(targetExecRow.stage_key),
            case_key: sourceTestCaseKey,
            linked_task_keys: nextLinkedKeys,
            via: 'create_task',
          },
          created_at: now,
        });
      }
    });

    const createdRow = this.requireTaskRow(createdId);
    const deletedSet = this.getDeletedUserIdSet([
      createdRow.created_by_user_id ? String(createdRow.created_by_user_id) : null,
      createdRow.reporter_user_id ? String(createdRow.reporter_user_id) : null,
    ]);
    return toTaskDTO(createdRow, deletedSet);
  }

  updateTask(taskKeyOrId: string, input: unknown, actor: AuthActor): TaskDTO {
    const data = parseOrThrow(UpdateTaskSchema, input);
    assertNoSecrets(data, 'task update');

    if (actor.role === 'worker') {
      if (data.status === 'done') {
        throw new HttpError(403, 'FORBIDDEN', 'Worker role cannot force task status to "done"');
      }
      throw new HttpError(403, 'FORBIDDEN', 'Worker role cannot directly modify task fields');
    }
    assertRole(actor, ['admin', 'orchestrator']);

    const currentRow = this.requireTaskRow(taskKeyOrId);
    const current = toTaskDTO(currentRow);
    assertProjectAccess(actor, current.project_id);

    const nextStatus = data.status ?? current.status;
    if (!canTransitionTask(current.status, nextStatus)) {
      throw new HttpError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Cannot transition task ${current.key} from "${current.status}" to "${nextStatus}"`,
      );
    }

    const nextAutoDispatch = data.auto_dispatch ?? current.auto_dispatch;
    if (
      current.source_submission_id &&
      nextStatus === 'ready' &&
      nextAutoDispatch &&
      (current.status !== 'ready' || !current.auto_dispatch)
    ) {
      const subRow = this.db
        .prepare('SELECT * FROM submissions WHERE id = ?')
        .get(current.source_submission_id) as Row | undefined;
      if (subRow) {
        assertSubmissionAllowsTaskDispatch(subRow);
      }
    }

    const now = nowIso();
    const completedAt =
      nextStatus === 'done'
        ? current.completed_at ?? now
        : data.status !== undefined
          ? null
          : current.completed_at;
    const shouldAbortOrphanRun =
      current.status === 'in_progress' &&
      nextStatus !== 'in_progress' &&
      nextStatus !== 'in_audit' &&
      current.active_run_id !== null;

    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE tasks SET
            title = ?,
            description = ?,
            type = ?,
            priority = ?,
            status = ?,
            auto_dispatch = ?,
            acceptance_criteria_json = ?,
            measurements_spec_json = ?,
            required_capabilities_json = ?,
            target_repos_json = ?,
            blocked_by_json = ?,
            related_to_json = ?,
            active_run_id = ?,
            max_retries = ?,
            blocked_reason = ?,
            completed_at = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          data.title ?? current.title,
          data.description ?? current.description,
          data.type ?? current.type,
          data.priority ?? current.priority,
          nextStatus,
          boolToInt(data.auto_dispatch ?? current.auto_dispatch),
          data.acceptance_criteria !== undefined
            ? JSON.stringify(data.acceptance_criteria)
            : JSON.stringify(current.acceptance_criteria),
          data.measurements_spec !== undefined
            ? JSON.stringify(data.measurements_spec)
            : JSON.stringify(current.measurements_spec),
          data.required_capabilities !== undefined
            ? JSON.stringify(data.required_capabilities)
            : JSON.stringify(current.required_capabilities),
          data.target_repos !== undefined
            ? JSON.stringify(data.target_repos)
            : JSON.stringify(current.target_repos),
          data.blocked_by !== undefined
            ? JSON.stringify(data.blocked_by)
            : JSON.stringify(current.blocked_by),
          data.related_to !== undefined
            ? JSON.stringify(data.related_to)
            : JSON.stringify(current.related_to),
          shouldAbortOrphanRun ? null : current.active_run_id,
          data.max_retries === undefined ? current.max_retries : data.max_retries,
          data.blocked_reason === undefined ? current.blocked_reason : data.blocked_reason,
          completedAt,
          now,
          current.id,
        );

      if (shouldAbortOrphanRun && current.active_run_id) {
        const orphanRunRow = this.db
          .prepare('SELECT * FROM agent_runs WHERE id = ?')
          .get(current.active_run_id) as Row | undefined;
        if (orphanRunRow && isActiveRunStatus(String(orphanRunRow.status))) {
          const hasReport = Boolean(
            this.db.prepare('SELECT id FROM run_reports WHERE run_id = ?').get(current.active_run_id),
          );
          const abortReason =
            data.blocked_reason && data.blocked_reason.trim()
              ? data.blocked_reason.trim()
              : `Task ${current.key} transitioned from in_progress to ${nextStatus} without submitting a run report`;
          this.db
            .prepare(
              "UPDATE agent_runs SET status = 'aborted', phase_note = ?, finished_at = ? WHERE id = ?",
            )
            .run(abortReason, now, current.active_run_id);

          if (!hasReport) {
            const project = toProjectDTO(this.requireProjectRow(current.project_id));
            const refreshedTaskRow = this.requireTaskRow(current.id);
            upsertFailureHandoffInTx(this.db, {
              runRow: orphanRunRow,
              taskRow: refreshedTaskRow,
              projectMaxRetries: project.max_retries,
              trigger: 'run_aborted',
              errorText: abortReason,
              noHandoff: true,
              now,
              actorRole: actor.role,
              actorName: actor.name,
              actorUserId: actor.user_id,
            });
          }
        }
      }

      recordEvent(this.db, {
        project_id: current.project_id,
        task_id: current.id,
        task_key: current.key,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'task_updated',
        payload: {
          from_status: current.status,
          to_status: nextStatus,
          fields: Object.keys(data),
        },
        created_at: now,
      });
    });

    const updatedRow = this.requireTaskRow(current.id);
    const deletedSet = this.getDeletedUserIdSet([
      updatedRow.created_by_user_id ? String(updatedRow.created_by_user_id) : null,
      updatedRow.reporter_user_id ? String(updatedRow.reporter_user_id) : null,
    ]);
    return toTaskDTO(updatedRow, deletedSet);
  }

  deleteTask(taskKeyOrId: string, actor: AuthActor): { deleted: true; id: string; key: string } {
    assertRole(actor, ['admin'], 'Only admin can delete tasks');
    const row = this.requireTaskRow(taskKeyOrId);
    const task = toTaskDTO(row);
    assertProjectAccess(actor, task.project_id);

    this.db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
    return { deleted: true, id: task.id, key: task.key };
  }

  // --- Runs ---

  claimTask(
    taskKeyOrId: string,
    input: unknown,
    actor: AuthActor,
  ): { task: TaskDTO; run: AgentRunDTO } {
    assertRole(actor, ['admin', 'orchestrator', 'worker']);
    const data = parseOrThrow(ClaimTaskSchema, input);
    assertNoSecrets(data, 'claim');

    const now = nowIso();
    let runId = '';
    let taskId = '';

    withImmediateTransaction(this.db, () => {
      const taskRow = this.requireTaskRow(taskKeyOrId);
      const task = toTaskDTO(taskRow);
      assertProjectAccess(actor, task.project_id);
      taskId = task.id;

      const project = toProjectDTO(this.requireProjectRow(task.project_id));
      assertAndonNotActive(this.db, task.project_id);

      if (task.status !== 'ready') {
        throw new HttpError(
          409,
          'TASK_NOT_READY',
          `Task ${task.key} cannot be claimed in status "${task.status}"`,
        );
      }
      if (task.active_run_id !== null) {
        throw new HttpError(
          409,
          'TASK_ALREADY_LOCKED',
          `Task ${task.key} already has an active run lock (${task.active_run_id})`,
        );
      }
      if (!this.areBlockersResolved(task.project_id, task.blocked_by)) {
        throw new HttpError(
          409,
          'BLOCKERS_UNRESOLVED',
          `Task ${task.key} has unresolved blocked_by dependencies: ${task.blocked_by.join(', ')}`,
        );
      }

      // APM-21 AC-3: Enforce submission repro_gate / verify_existing_fix / owned_externally on claim
      if (task.source_submission_id) {
        const subRow = this.db
          .prepare('SELECT * FROM submissions WHERE id = ?')
          .get(task.source_submission_id) as Row | undefined;
        if (subRow) {
          assertSubmissionAllowsTaskDispatch(subRow);
        }
      }

      const activeCount = this.countNonStaleActiveRuns(task.project_id, now);
      if (activeCount >= project.max_concurrency) {
        throw new HttpError(
          409,
          'CAPACITY_EXCEEDED',
          `Project "${project.id}" is at max concurrency (${activeCount}/${project.max_concurrency})`,
        );
      }

      const attemptRow = this.db
        .prepare('SELECT COALESCE(MAX(attempt), 0) AS max_attempt FROM agent_runs WHERE task_id = ?')
        .get(task.id) as { max_attempt: number };
      const attempt = Number(attemptRow.max_attempt) + 1;

      const leaseMinutes = data.lease_minutes ?? project.default_lease_minutes;
      const leaseExpiresAt = addMinutes(now, leaseMinutes);
      runId = crypto.randomUUID();

      this.db
        .prepare(
          `INSERT INTO agent_runs
            (id, task_id, task_key, project_id, attempt, host, agent_name, conversation_id,
             branch, workspace_path, model, status, phase_note, lease_expires_at, last_heartbeat_at, started_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'claimed', NULL, ?, ?, ?)`,
        )
        .run(
          runId,
          task.id,
          task.key,
          task.project_id,
          attempt,
          data.host,
          data.agent_name,
          data.conversation_id,
          data.branch ?? null,
          data.workspace_path ?? null,
          data.model ?? null,
          leaseExpiresAt,
          now,
          now,
        );

      const updateResult = this.db
        .prepare(
          `UPDATE tasks
           SET status = 'in_progress', active_run_id = ?, updated_at = ?
           WHERE id = ? AND status = 'ready' AND active_run_id IS NULL`,
        )
        .run(runId, now, task.id);

      if (Number(updateResult.changes) !== 1) {
        throw new HttpError(409, 'CLAIM_CONFLICT', `Task ${task.key} was claimed concurrently`);
      }

      recordEvent(this.db, {
        project_id: task.project_id,
        task_id: task.id,
        task_key: task.key,
        run_id: runId,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'task_claimed',
        payload: {
          attempt,
          host: data.host,
          agent_name: data.agent_name,
          conversation_id: data.conversation_id,
          lease_expires_at: leaseExpiresAt,
        },
        created_at: now,
      });
    });

    const updatedTask = toTaskDTO(this.requireTaskRow(taskId));
    const run = toRunDTO(this.requireRunRow(runId), Date.parse(now), true);
    return { task: updatedTask, run };
  }

  heartbeatRun(runId: string, input: unknown, actor: AuthActor): AgentRunDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker']);
    const data = parseOrThrow(HeartbeatRunSchema, input);
    assertNoSecrets(data, 'heartbeat');

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      const runRow = this.requireRunRow(runId);
      const projectId = String(runRow.project_id);
      assertProjectAccess(actor, projectId);

      const status = String(runRow.status);
      if (!isActiveRunStatus(status)) {
        throw new HttpError(
          409,
          'RUN_NOT_ACTIVE',
          `Cannot heartbeat run ${runId} in non-active status "${status}"`,
        );
      }

      const project = toProjectDTO(this.requireProjectRow(projectId));
      const extendMinutes = data.extend_minutes ?? project.default_lease_minutes;
      const newLease = addMinutes(now, extendMinutes);

      this.db
        .prepare(
          `UPDATE agent_runs
           SET status = ?, phase_note = ?, last_heartbeat_at = ?, lease_expires_at = ?
           WHERE id = ?`,
        )
        .run(
          data.phase,
          data.note ?? (runRow.phase_note === null ? null : String(runRow.phase_note)),
          now,
          newLease,
          runId,
        );

      recordEvent(this.db, {
        project_id: projectId,
        task_id: String(runRow.task_id),
        task_key: String(runRow.task_key),
        run_id: runId,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'run_heartbeat',
        payload: { phase: data.phase, note: data.note ?? null, lease_expires_at: newLease },
        created_at: now,
      });
    });

    const refreshed = this.requireRunRow(runId);
    const task = this.requireTaskRow(String(refreshed.task_id));
    return toRunDTO(refreshed, Date.parse(now), task.active_run_id === runId);
  }

  recoverStaleRun(
    runId: string,
    input: unknown,
    actor: AuthActor,
  ): { run: AgentRunDTO; task: TaskDTO; failure_handoff: FailureHandoffDTO } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can recover/release a run',
    );
    const data = parseOrThrow(RecoverStaleRunSchema, input);
    assertNoSecrets(data, 'recover stale run');

    const now = nowIso();
    let taskId = '';
    let failureHandoff!: FailureHandoffDTO;

    withImmediateTransaction(this.db, () => {
      const runRow = this.requireRunRow(runId);
      const projectId = String(runRow.project_id);
      assertProjectAccess(actor, projectId);
      taskId = String(runRow.task_id);

      const currentStatus = String(runRow.status);
      if (
        !isActiveRunStatus(currentStatus) &&
        currentStatus !== 'stale' &&
        currentStatus !== 'submitted'
      ) {
        throw new HttpError(
          409,
          'RUN_ALREADY_TERMINAL',
          `Run ${runId} is already in terminal status "${currentStatus}"`,
        );
      }

      const nextRunStatus: RunStatus =
        currentStatus === 'stale' || isActiveRunStatus(currentStatus) ? 'stale' : 'aborted';

      this.db
        .prepare(
          `UPDATE agent_runs
           SET status = ?, phase_note = ?, finished_at = ?
           WHERE id = ?`,
        )
        .run(nextRunStatus, data.reason, now, runId);

      const taskRow = this.requireTaskRow(taskId);
      if (taskRow.active_run_id === runId || taskRow.active_run_id === null) {
        this.db
          .prepare(
            `UPDATE tasks
             SET status = ?,
                 active_run_id = NULL,
                 auto_dispatch = ?,
                 blocked_reason = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            data.next_task_status,
            boolToInt(data.next_task_status === 'ready'),
            data.next_task_status === 'blocked' ? data.reason : null,
            now,
            taskId,
          );
      }

      const project = toProjectDTO(this.requireProjectRow(projectId));
      const hasReport = Boolean(
        this.db.prepare('SELECT id FROM run_reports WHERE run_id = ?').get(runId),
      );
      const combinedError = [data.error_detail, data.reason]
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .join(' | ');
      const refreshedTaskRow = this.requireTaskRow(taskId);

      failureHandoff = upsertFailureHandoffInTx(this.db, {
        runRow,
        taskRow: refreshedTaskRow,
        projectMaxRetries: project.max_retries,
        trigger: 'recover_stale_run',
        errorText: combinedError,
        durationMs: data.duration_ms,
        maxDurationMs: data.max_duration_ms,
        exitCode: data.exit_code,
        noHandoff: !hasReport,
        now,
        actorRole: actor.role,
        actorName: actor.name,
        actorUserId: actor.user_id,
      });

      recordEvent(this.db, {
        project_id: projectId,
        task_id: taskId,
        task_key: String(runRow.task_key),
        run_id: runId,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'run_recovered',
        payload: {
          previous_run_status: currentStatus,
          new_run_status: nextRunStatus,
          next_task_status: data.next_task_status,
          reason: data.reason,
          failure_mode: failureHandoff.failure_mode,
          failure_handoff_id: failureHandoff.id,
        },
        created_at: now,
      });
    });

    return {
      run: toRunDTO(this.requireRunRow(runId), Date.parse(now), false),
      task: toTaskDTO(this.requireTaskRow(taskId)),
      failure_handoff: failureHandoff,
    };
  }

  abortRun(
    runId: string,
    input: unknown,
    actor: AuthActor,
  ): { run: AgentRunDTO; task: TaskDTO; failure_handoff: FailureHandoffDTO } {
    assertRole(actor, ['admin', 'orchestrator', 'worker']);
    const data = parseOrThrow(AbortRunSchema, input);
    assertNoSecrets(data, 'abort run');

    const now = nowIso();
    let taskId = '';
    let failureHandoff!: FailureHandoffDTO;

    withImmediateTransaction(this.db, () => {
      const runRow = this.requireRunRow(runId);
      const projectId = String(runRow.project_id);
      assertProjectAccess(actor, projectId);
      taskId = String(runRow.task_id);

      const currentStatus = String(runRow.status);
      if (!isActiveRunStatus(currentStatus) && currentStatus !== 'stale') {
        throw new HttpError(
          409,
          'RUN_ALREADY_TERMINAL',
          `Cannot abort run ${runId} in non-active status "${currentStatus}"`,
        );
      }

      const project = toProjectDTO(this.requireProjectRow(projectId));
      const taskRow = this.requireTaskRow(taskId);
      const retryCount = Number(taskRow.retry_count ?? 0);
      const maxRetries =
        taskRow.max_retries === null || taskRow.max_retries === undefined
          ? project.max_retries
          : Number(taskRow.max_retries);
      const nextTaskStatus: 'ready' | 'blocked' =
        data.next_task_status ?? (retryCount >= maxRetries ? 'blocked' : 'ready');

      this.db
        .prepare(
          `UPDATE agent_runs
           SET status = 'aborted', phase_note = ?, finished_at = ?
           WHERE id = ?`,
        )
        .run(data.reason, now, runId);

      if (taskRow.active_run_id === runId || taskRow.active_run_id === null) {
        this.db
          .prepare(
            `UPDATE tasks
             SET status = ?,
                 active_run_id = NULL,
                 auto_dispatch = ?,
                 blocked_reason = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            nextTaskStatus,
            boolToInt(nextTaskStatus === 'ready'),
            nextTaskStatus === 'blocked' ? data.reason : null,
            now,
            taskId,
          );
      }

      const hasReport = Boolean(
        this.db.prepare('SELECT id FROM run_reports WHERE run_id = ?').get(runId),
      );
      const combinedError = [data.error_detail, data.reason]
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .join(' | ');
      const refreshedTaskRow = this.requireTaskRow(taskId);

      failureHandoff = upsertFailureHandoffInTx(this.db, {
        runRow,
        taskRow: refreshedTaskRow,
        projectMaxRetries: project.max_retries,
        trigger: 'run_aborted',
        errorText: combinedError,
        durationMs: data.duration_ms,
        maxDurationMs: data.max_duration_ms,
        exitCode: data.exit_code,
        noHandoff: !hasReport,
        now,
        actorRole: actor.role,
        actorName: actor.name,
        actorUserId: actor.user_id,
      });

      recordEvent(this.db, {
        project_id: projectId,
        task_id: taskId,
        task_key: String(runRow.task_key),
        run_id: runId,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'run_aborted',
        payload: {
          previous_run_status: currentStatus,
          next_task_status: nextTaskStatus,
          reason: data.reason,
          failure_mode: failureHandoff.failure_mode,
          failure_handoff_id: failureHandoff.id,
        },
        created_at: now,
      });
    });

    return {
      run: toRunDTO(this.requireRunRow(runId), Date.parse(now), false),
      task: toTaskDTO(this.requireTaskRow(taskId)),
      failure_handoff: failureHandoff,
    };
  }

  submitRunReport(
    runId: string,
    input: unknown,
    actor: AuthActor,
  ): {
    run: AgentRunDTO;
    task: TaskDTO;
    report: RunReportDTO;
    host_screenshot_check: HostScreenshotCheckResult;
    impact_scope_coverage: ImpactScopeCoverageCheckResult;
  } {
    assertRole(actor, ['admin', 'orchestrator', 'worker']);
    assertNoSecrets(input, 'run report');

    const parsed = SubmitRunReportSchema.safeParse(input);
    if (!parsed.success) {
      const missingSections = Array.from(
        new Set(
          parsed.error.issues
            .map((issue) => (issue.path.length > 0 ? String(issue.path[0]) : 'report'))
            .filter(Boolean),
        ),
      );
      const issueSummary = parsed.error.issues
        .slice(0, 6)
        .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'report'}: ${issue.message}`)
        .join('; ');

      let synthesizedHandoff: FailureHandoffDTO | null = null;
      const now = nowIso();
      const existingRun = this.db
        .prepare('SELECT * FROM agent_runs WHERE id = ?')
        .get(runId) as Row | undefined;

      if (existingRun) {
        const projectId = String(existingRun.project_id);
        assertProjectAccess(actor, projectId);
        if (isActiveRunStatus(String(existingRun.status))) {
          const rawSummary =
            input && typeof input === 'object' && typeof (input as Row).summary === 'string'
              ? String((input as Row).summary).trim()
              : '';
          const errorText = rawSummary
            ? `Incomplete structured run report (missing/invalid: ${missingSections.join(', ')}): ${issueSummary} | summary_excerpt=${rawSummary.slice(0, 200)}`
            : `Incomplete structured run report (missing/invalid: ${missingSections.join(', ')}): ${issueSummary}`;

          synthesizedHandoff = withImmediateTransaction(this.db, () => {
            const runRow = this.requireRunRow(runId);
            const taskRow = this.requireTaskRow(String(runRow.task_id));
            const project = toProjectDTO(this.requireProjectRow(projectId));
            return upsertFailureHandoffInTx(this.db, {
              runRow,
              taskRow,
              projectMaxRetries: project.max_retries,
              trigger: 'incomplete_report',
              errorText,
              noHandoff: true,
              missingSections,
              now,
              actorRole: actor.role,
              actorName: actor.name,
              actorUserId: actor.user_id,
            });
          });
        }
      }

      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        'Invalid request payload: missing required structured run report sections',
        {
          issues: parsed.error.issues,
          missing_sections: missingSections,
          ...(synthesizedHandoff ? { failure_handoff: synthesizedHandoff } : {}),
        },
      );
    }

    const data = parsed.data;
    const summaryRedacted = redactBody(data.summary);
    const sanitizedData: SubmitRunReportInput = {
      ...data,
      summary: summaryRedacted.text,
    };
    const verificationTier: VerificationTier | null = data.verification_tier ?? null;
    const now = nowIso();
    let reportId = '';
    let taskId = '';
    let hostScreenshotCheck!: HostScreenshotCheckResult;
    let impactScopeCoverage!: ImpactScopeCoverageCheckResult;

    withImmediateTransaction(this.db, () => {
      const runRow = this.requireRunRow(runId);
      const projectId = String(runRow.project_id);
      assertProjectAccess(actor, projectId);
      taskId = String(runRow.task_id);

      const status = String(runRow.status);
      if (!isActiveRunStatus(status)) {
        throw new HttpError(
          409,
          'RUN_NOT_ACTIVE',
          `Cannot submit report for run ${runId} in status "${status}"`,
        );
      }

      const existing = this.db
        .prepare('SELECT id FROM run_reports WHERE run_id = ?')
        .get(runId);
      if (existing) {
        throw new HttpError(409, 'REPORT_ALREADY_EXISTS', `Run ${runId} already has a report`);
      }

      const project = toProjectDTO(this.requireProjectRow(projectId));
      const task = toTaskDTO(this.requireTaskRow(taskId));
      const artifactRows = this.db
        .prepare('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at ASC')
        .all(runId) as Row[];
      const artifacts = artifactRows.map(toArtifactDTO);

      hostScreenshotCheck = evaluateHostScreenshotCheck({
        auditPolicy: project.audit_policy,
        task,
        report: sanitizedData,
        artifacts,
      });
      if (!hostScreenshotCheck.allowed_to_pass) {
        throw new HttpError(
          422,
          'FAKE_HOST_SCREENSHOT_DETECTED',
          hostScreenshotCheck.blocking_reasons.join(' | '),
          {
            host_screenshot_check: hostScreenshotCheck,
            remediation: hostScreenshotCheck.remediation,
          },
        );
      }

      impactScopeCoverage = evaluateImpactScopeCoverage({
        auditPolicy: project.audit_policy,
        report: sanitizedData,
      });
      if (
        verificationTier !== 'verifier-failed' &&
        verificationTier !== 'verifier-blocked' &&
        !impactScopeCoverage.allowed_to_pass
      ) {
        throw new HttpError(
          422,
          'IMPACT_SCOPE_COVERAGE_FAILED',
          impactScopeCoverage.blocking_reasons.join(' | '),
          {
            impact_scope_coverage: impactScopeCoverage,
            remediation: impactScopeCoverage.remediation,
          },
        );
      }

      reportId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO run_reports
            (id, run_id, task_id, report_json, verification_tier, redaction_reasons_json, measurement_checks_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, '[]', ?)`,
        )
        .run(
          reportId,
          runId,
          taskId,
          JSON.stringify(sanitizedData),
          verificationTier,
          JSON.stringify(summaryRedacted.redaction_reasons),
          now,
        );

      // Clear any earlier incomplete_report fallback handoff now that a complete report succeeded.
      this.db
        .prepare("DELETE FROM run_failure_handoffs WHERE run_id = ? AND trigger = 'incomplete_report'")
        .run(runId);

      this.db
        .prepare(
          `UPDATE agent_runs
           SET status = 'submitted', verification_tier = ?, submitted_at = ?, last_heartbeat_at = ?
           WHERE id = ?`,
        )
        .run(verificationTier, now, now, runId);

      this.db
        .prepare(
          `UPDATE tasks
           SET status = 'in_audit', active_run_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(runId, now, taskId);

      recordEvent(this.db, {
        project_id: projectId,
        task_id: taskId,
        task_key: String(runRow.task_key),
        run_id: runId,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'run_report_submitted',
        payload: {
          report_id: reportId,
          conversation_id: data.conversation_id,
          requirements_count: data.requirement_matrix.length,
          builds_count: data.build_results.length,
          tests_count: data.test_results.length,
          measurements_claims_count: data.measurements_claims.length,
          ...(verificationTier ? { verification_tier: verificationTier } : {}),
          ...(summaryRedacted.redaction_reasons.length > 0
            ? { redaction_reasons: summaryRedacted.redaction_reasons }
            : {}),
        },
        created_at: now,
      });
    });

    const reportRow = this.db
      .prepare('SELECT * FROM run_reports WHERE id = ?')
      .get(reportId) as Row;
    const submittedRun = this.requireRunRow(runId);
    this.runSilentSkillDistillationHook(String(submittedRun.project_id), actor);
    return {
      run: toRunDTO(submittedRun, Date.parse(now), true),
      task: toTaskDTO(this.requireTaskRow(taskId)),
      report: toReportDTO(reportRow),
      host_screenshot_check: hostScreenshotCheck,
      impact_scope_coverage: impactScopeCoverage,
    };
  }

  async recordMeasurementChecks(
    runId: string,
    input: unknown,
    actor: AuthActor,
  ): Promise<{
    run_id: string;
    task_key: string;
    measurement_checks: MeasurementCheckDTO[];
    summary: {
      total: number;
      matched: number;
      failed: number;
      outcomes: Record<string, number>;
    };
    verification_gate: VerificationGateResult;
  }> {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can record or execute measurement checks',
    );
    const data = parseOrThrow(RecordMeasurementChecksSchema, input);
    assertNoSecrets(data, 'measurement checks');

    const runRow = this.requireRunRow(runId);
    const projectId = String(runRow.project_id);
    assertProjectAccess(actor, projectId);
    const taskId = String(runRow.task_id);
    const task = toTaskDTO(this.requireTaskRow(taskId));

    const reportRow = this.db
      .prepare('SELECT * FROM run_reports WHERE run_id = ?')
      .get(runId) as Row | undefined;
    if (!reportRow) {
      throw new HttpError(
        409,
        'REPORT_NOT_FOUND',
        `Run ${runId} has no submitted report to attach measurement checks`,
      );
    }
    const existingReport = toReportDTO(reportRow);

    const now = nowIso();
    let finalChecks: MeasurementCheckDTO[] = [];

    if (data.execute) {
      finalChecks = await recheckMeasurements(
        task.measurements_spec,
        existingReport.report.measurements_claims ?? [],
        { cwd: data.cwd },
      );
    }

    if (data.checks && data.checks.length > 0) {
      const normalizedManual: MeasurementCheckDTO[] = data.checks.map((c) => ({
        ...c,
        detail: c.detail ? redactBody(c.detail, { maxLength: 2000 }).text : c.detail,
        checked_at: c.checked_at ?? now,
      }));
      if (finalChecks.length === 0) {
        finalChecks = normalizedManual;
      } else {
        const byName = new Map(finalChecks.map((c) => [c.name, c]));
        for (const c of normalizedManual) {
          byName.set(c.name, c);
        }
        finalChecks = Array.from(byName.values());
      }
    }

    withImmediateTransaction(this.db, () => {
      this.db
        .prepare('UPDATE run_reports SET measurement_checks_json = ? WHERE run_id = ?')
        .run(JSON.stringify(finalChecks), runId);

      recordEvent(this.db, {
        project_id: projectId,
        task_id: taskId,
        task_key: task.key,
        run_id: runId,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'measurement_checks_recorded',
        payload: {
          executed: Boolean(data.execute),
          total: finalChecks.length,
          outcomes: finalChecks.map((c) => ({
            name: c.name,
            outcome: c.outcome,
            drift_fraction: c.drift_fraction ?? null,
          })),
        },
        created_at: now,
      });
    });

    const outcomes: Record<string, number> = {};
    let matched = 0;
    for (const c of finalChecks) {
      outcomes[c.outcome] = (outcomes[c.outcome] ?? 0) + 1;
      if (c.outcome === 'match') matched += 1;
    }

    const verificationGate = evaluateVerificationGate({
      task,
      report: existingReport.report,
      measurementChecks: finalChecks,
    });

    return {
      run_id: runId,
      task_key: task.key,
      measurement_checks: finalChecks,
      summary: {
        total: finalChecks.length,
        matched,
        failed: finalChecks.length - matched,
        outcomes,
      },
      verification_gate: verificationGate,
    };
  }

  getMeasurementChecks(
    runId: string,
    actor: AuthActor,
  ): {
    run_id: string;
    task_key: string;
    measurements_spec: MeasurementSpec[];
    measurements_claims: SubmitRunReportInput['measurements_claims'];
    measurement_checks: MeasurementCheckDTO[];
    verification_gate: VerificationGateResult;
  } {
    const runRow = this.requireRunRow(runId);
    assertProjectAccess(actor, String(runRow.project_id));
    const task = toTaskDTO(this.requireTaskRow(String(runRow.task_id)));
    const reportRow = this.db
      .prepare('SELECT * FROM run_reports WHERE run_id = ?')
      .get(runId) as Row | undefined;
    const report = reportRow ? toReportDTO(reportRow) : null;
    const checks = report ? report.measurement_checks : [];
    const gate = evaluateVerificationGate({
      task,
      report: report?.report ?? null,
      measurementChecks: checks,
    });
    return {
      run_id: runId,
      task_key: task.key,
      measurements_spec: task.measurements_spec,
      measurements_claims: report?.report.measurements_claims ?? [],
      measurement_checks: checks,
      verification_gate: gate,
    };
  }

  async getRunAuditGate(
    runId: string,
    actor: AuthActor,
    options: { auditor_conversation_id?: string | null } = {},
  ): Promise<RunAuditGateResponse> {
    const runRow = this.requireRunRow(runId);
    const projectId = String(runRow.project_id);
    assertProjectAccess(actor, projectId);
    const project = toProjectDTO(this.requireProjectRow(projectId));
    const task = toTaskDTO(this.requireTaskRow(String(runRow.task_id)));
    const reportRow = this.db
      .prepare('SELECT * FROM run_reports WHERE run_id = ?')
      .get(runId) as Row | undefined;
    const report = reportRow ? toReportDTO(reportRow) : null;
    const latestAuditRow = this.db
      .prepare('SELECT * FROM audit_verdicts WHERE run_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(runId) as Row | undefined;
    const latestAudit = latestAuditRow ? toAuditDTO(latestAuditRow) : null;
    const artifactRows = this.db
      .prepare('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at ASC')
      .all(runId) as Row[];
    const artifacts = artifactRows.map(toArtifactDTO);
    const screenshotArtifactCount = artifacts.filter(
      (a) => a.kind === 'screenshot' || a.is_image,
    ).length;

    const gate = evaluateVerificationGate({
      task,
      report: report?.report ?? null,
      auditVerificationTier: latestAudit?.verification_tier ?? null,
      measurementChecks: report?.measurement_checks ?? [],
    });
    const hostScreenshotCheck = evaluateHostScreenshotCheck({
      auditPolicy: project.audit_policy,
      task,
      report: report?.report ?? null,
      auditVerificationTier: latestAudit?.verification_tier ?? null,
      artifacts,
    });
    const impactScopeCoverage = evaluateImpactScopeCoverage({
      auditPolicy: project.audit_policy,
      report: report?.report ?? null,
      auditVerificationTier: latestAudit?.verification_tier ?? null,
    });

    const queryAuditorId =
      options.auditor_conversation_id !== undefined
        ? options.auditor_conversation_id
        : (latestAudit?.verdict.auditor_conversation_id ?? null);
    const auditorVerification = await evaluateAuditorVerification({
      auditorConversationId: queryAuditorId,
      runConversationId: String(runRow.conversation_id),
      auditPolicy: project.audit_policy,
      effectiveTier: gate.effective_tier,
      screenshotArtifactCount,
      auditorEvidenceSummary:
        options.auditor_conversation_id !== undefined
          ? null
          : (latestAudit?.verdict.auditor_evidence_summary ?? null),
      transcriptLookupConfig: this.transcriptLookupConfig,
    });

    return {
      run_id: runId,
      task_key: task.key,
      verification_gate: gate,
      auditor_verification: auditorVerification,
      host_screenshot_check: hostScreenshotCheck,
      impact_scope_coverage: impactScopeCoverage,
    };
  }

  exportRunReport(
    runId: string,
    actor: AuthActor,
  ): {
    format: string;
    exported_at: string;
    task_key: string;
    run: AgentRunDTO;
    report: RunReportDTO | null;
    failure_handoff: FailureHandoffDTO | null;
    measurement_checks: MeasurementCheckDTO[];
    audits: AuditVerdictDTO[];
    verification_gate: VerificationGateResult;
    redaction_reasons: RedactionReason[];
  } {
    const runRow = this.requireRunRow(runId);
    assertProjectAccess(actor, String(runRow.project_id));
    const task = toTaskDTO(this.requireTaskRow(String(runRow.task_id)));
    const reportRow = this.db
      .prepare('SELECT * FROM run_reports WHERE run_id = ?')
      .get(runId) as Row | undefined;
    const handoffRow = this.db
      .prepare('SELECT * FROM run_failure_handoffs WHERE run_id = ?')
      .get(runId) as Row | undefined;
    const auditRows = this.db
      .prepare('SELECT * FROM audit_verdicts WHERE run_id = ? ORDER BY created_at ASC')
      .all(runId) as Row[];

    const run = toRunDTO(runRow, Date.now(), task.active_run_id === runId);
    const report = reportRow ? toReportDTO(reportRow) : null;
    const failureHandoff = handoffRow ? toFailureHandoffDTO(handoffRow) : null;
    const audits = auditRows.map(toAuditDTO);
    const measurementChecks = report ? report.measurement_checks : [];
    const latestAudit = audits.length > 0 ? audits[audits.length - 1] : null;
    const verificationGate = evaluateVerificationGate({
      task,
      report: report?.report ?? null,
      auditVerificationTier: latestAudit?.verification_tier ?? null,
      measurementChecks,
    });

    // Sanitize run.phase_note on export as well
    const phaseNoteRes = run.phase_note ? redactBody(run.phase_note) : null;
    const sanitizedRun: AgentRunDTO = phaseNoteRes
      ? { ...run, phase_note: phaseNoteRes.text }
      : run;

    const redactionReasons = mergeRedactionReasons(
      report?.redaction_reasons,
      failureHandoff?.redaction_reasons,
      phaseNoteRes?.redaction_reasons,
    );

    return {
      format: 'agent-pm.run-export/v1',
      exported_at: nowIso(),
      task_key: task.key,
      run: sanitizedRun,
      report,
      failure_handoff: failureHandoff,
      measurement_checks: measurementChecks,
      audits,
      verification_gate: verificationGate,
      redaction_reasons: redactionReasons,
    };
  }

  async submitAuditVerdict(
    runId: string,
    input: unknown,
    actor: AuthActor,
  ): Promise<{
    run: AgentRunDTO;
    task: TaskDTO;
    audit: AuditVerdictDTO;
    verification_gate: VerificationGateResult;
    auditor_verification: AuditorVerificationResult;
    host_screenshot_check: HostScreenshotCheckResult;
    impact_scope_coverage: ImpactScopeCoverageCheckResult;
  }> {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Worker role is strictly forbidden from submitting audit verdicts',
    );
    const verdict = parseOrThrow(SubmitAuditVerdictSchema, input);
    assertNoSecrets(verdict, 'audit verdict');

    // Pre-transaction read + async streaming transcript inspection so SQLite write locks are never held during file I/O
    const preRunRow = this.requireRunRow(runId);
    const preProjectId = String(preRunRow.project_id);
    assertProjectAccess(actor, preProjectId);
    const preStatus = String(preRunRow.status);
    if (preStatus !== 'submitted') {
      throw new HttpError(
        409,
        'RUN_NOT_SUBMITTED',
        `Cannot audit run ${runId} in status "${preStatus}" (must be "submitted")`,
      );
    }
    const preProject = toProjectDTO(this.requireProjectRow(preProjectId));
    const preTask = toTaskDTO(this.requireTaskRow(String(preRunRow.task_id)));
    const preReportRow = this.db
      .prepare('SELECT * FROM run_reports WHERE run_id = ?')
      .get(runId) as Row | undefined;
    const preReport = preReportRow ? toReportDTO(preReportRow) : null;
    const preArtifactRows = this.db
      .prepare('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at ASC')
      .all(runId) as Row[];
    const preArtifacts = preArtifactRows.map(toArtifactDTO);
    const preScreenshotCount = preArtifacts.filter(
      (a) => a.kind === 'screenshot' || a.is_image,
    ).length;
    const preGate = evaluateVerificationGate({
      decision: verdict.decision,
      task: preTask,
      report: preReport?.report ?? null,
      auditVerificationTier: verdict.verification_tier ?? null,
      measurementChecks: preReport?.measurement_checks ?? [],
    });

    const auditorVerification = await evaluateAuditorVerification({
      auditorConversationId: verdict.auditor_conversation_id ?? null,
      runConversationId: String(preRunRow.conversation_id),
      auditPolicy: preProject.audit_policy,
      effectiveTier: preGate.effective_tier,
      screenshotArtifactCount: preScreenshotCount,
      auditorEvidenceSummary: verdict.auditor_evidence_summary ?? null,
      transcriptLookupConfig: this.transcriptLookupConfig,
    });

    const now = nowIso();
    let auditId = '';
    let taskId = '';
    let gate!: VerificationGateResult;
    let hostScreenshotCheck!: HostScreenshotCheckResult;
    let impactScopeCoverage!: ImpactScopeCoverageCheckResult;

    withImmediateTransaction(this.db, () => {
      const runRow = this.requireRunRow(runId);
      const projectId = String(runRow.project_id);
      assertProjectAccess(actor, projectId);
      taskId = String(runRow.task_id);

      const currentRunStatus = String(runRow.status);
      if (currentRunStatus !== 'submitted') {
        throw new HttpError(
          409,
          'RUN_NOT_SUBMITTED',
          `Cannot audit run ${runId} in status "${currentRunStatus}" (must be "submitted")`,
        );
      }

      const project = toProjectDTO(this.requireProjectRow(projectId));
      const task = toTaskDTO(this.requireTaskRow(taskId));
      const reportRow = this.db
        .prepare('SELECT * FROM run_reports WHERE run_id = ?')
        .get(runId) as Row | undefined;
      const report = reportRow ? toReportDTO(reportRow) : null;
      const artifactRows = this.db
        .prepare('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at ASC')
        .all(runId) as Row[];
      const artifacts = artifactRows.map(toArtifactDTO);

      gate = evaluateVerificationGate({
        decision: verdict.decision,
        task,
        report: report?.report ?? null,
        auditVerificationTier: verdict.verification_tier ?? null,
        measurementChecks: report?.measurement_checks ?? [],
      });
      hostScreenshotCheck = evaluateHostScreenshotCheck({
        auditPolicy: project.audit_policy,
        task,
        report: report?.report ?? null,
        auditVerificationTier: verdict.verification_tier ?? null,
        artifacts,
      });
      impactScopeCoverage = evaluateImpactScopeCoverage({
        auditPolicy: project.audit_policy,
        report: report?.report ?? null,
        auditVerificationTier: verdict.verification_tier ?? null,
      });

      if (verdict.decision === 'pass') {
        if (!auditorVerification.allowed_to_pass) {
          throw new HttpError(
            422,
            auditorVerification.error_code ?? 'AUDITOR_VERIFICATION_FAILED',
            auditorVerification.blocking_reasons.join(' | '),
            {
              auditor_verification: auditorVerification,
              verification_gate: gate,
              host_screenshot_check: hostScreenshotCheck,
              impact_scope_coverage: impactScopeCoverage,
              remediation: auditorVerification.remediation,
            },
          );
        }
        if (!hostScreenshotCheck.allowed_to_pass) {
          throw new HttpError(
            422,
            'FAKE_HOST_SCREENSHOT_DETECTED',
            hostScreenshotCheck.blocking_reasons.join(' | '),
            {
              host_screenshot_check: hostScreenshotCheck,
              verification_gate: gate,
              auditor_verification: auditorVerification,
              impact_scope_coverage: impactScopeCoverage,
              remediation: hostScreenshotCheck.remediation,
            },
          );
        }
        if (!impactScopeCoverage.allowed_to_pass) {
          throw new HttpError(
            422,
            'IMPACT_SCOPE_COVERAGE_FAILED',
            impactScopeCoverage.blocking_reasons.join(' | '),
            {
              impact_scope_coverage: impactScopeCoverage,
              verification_gate: gate,
              auditor_verification: auditorVerification,
              host_screenshot_check: hostScreenshotCheck,
              remediation: impactScopeCoverage.remediation,
            },
          );
        }
        if (!gate.allowed_to_pass) {
          const errorCode =
            gate.unmet_measurement_checks.length > 0
              ? 'MEASUREMENT_GATE_FAILED'
              : 'VERIFICATION_GATE_FAILED';
          throw new HttpError(422, errorCode, gate.blocking_reasons.join(' | '), {
            verification_gate: gate,
            auditor_verification: auditorVerification,
            host_screenshot_check: hostScreenshotCheck,
            impact_scope_coverage: impactScopeCoverage,
          });
        }
      }

      let nextRunStatus: RunStatus;
      let nextTaskStatus: TaskStatus;
      let nextAutoDispatch = task.auto_dispatch;
      let nextHumanVerification = task.human_verification;
      let nextRetryCount = task.retry_count;
      let nextBlockedReason = task.blocked_reason;
      let nextCompletedAt = task.completed_at;

      if (verdict.decision === 'pass') {
        nextRunStatus = 'audit_passed';
        nextTaskStatus = 'done';
        nextHumanVerification = 'pending';
        nextCompletedAt = now;
        nextBlockedReason = null;
      } else if (verdict.decision === 'retry') {
        nextRunStatus = 'audit_retry';
        nextRetryCount = task.retry_count + 1;
        const maxRetries = task.max_retries ?? project.max_retries;
        if (nextRetryCount > maxRetries) {
          nextTaskStatus = 'blocked';
          nextBlockedReason = `Max retries exceeded (${nextRetryCount}/${maxRetries}): ${verdict.retry_instructions ?? verdict.summary}`;
        } else {
          nextTaskStatus = 'ready';
          nextAutoDispatch = true;
          nextBlockedReason = null;
        }
      } else if (verdict.decision === 'reject_fabrication') {
        nextRunStatus = 'rejected_fabrication';
        nextTaskStatus = 'blocked';
        nextBlockedReason = `Circuit breaker: fabricated evidence rejected — ${verdict.summary}`;
      } else {
        nextRunStatus = 'aborted';
        nextTaskStatus = 'blocked';
        nextBlockedReason = verdict.summary;
      }

      const persistedVerificationTier: VerificationTier | null =
        verdict.verification_tier ?? gate.effective_tier ?? null;

      this.db
        .prepare(
          'UPDATE agent_runs SET status = ?, verification_tier = COALESCE(?, verification_tier), finished_at = ? WHERE id = ?',
        )
        .run(nextRunStatus, persistedVerificationTier, now, runId);

      this.db
        .prepare(
          `UPDATE tasks SET
            status = ?,
            active_run_id = NULL,
            auto_dispatch = ?,
            human_verification = ?,
            retry_count = ?,
            blocked_reason = ?,
            completed_at = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextTaskStatus,
          boolToInt(nextAutoDispatch),
          nextHumanVerification,
          nextRetryCount,
          nextBlockedReason,
          nextCompletedAt,
          now,
          task.id,
        );

      auditId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO audit_verdicts
            (id, run_id, task_id, verdict_json, verification_tier, resulting_task_status, created_by_role, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          auditId,
          runId,
          task.id,
          JSON.stringify(verdict),
          persistedVerificationTier,
          nextTaskStatus,
          actor.role,
          now,
        );

      recordEvent(this.db, {
        project_id: projectId,
        task_id: task.id,
        task_key: task.key,
        run_id: runId,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'audit_submitted',
        payload: {
          audit_id: auditId,
          decision: verdict.decision,
          resulting_run_status: nextRunStatus,
          resulting_task_status: nextTaskStatus,
          retry_count: nextRetryCount,
          authenticity: verdict.authenticity.status,
          rationality: verdict.rationality.status,
          completeness: verdict.completeness.status,
          ...(persistedVerificationTier ? { verification_tier: persistedVerificationTier } : {}),
          ...(gate.warnings.length > 0 ? { verification_gate_warnings: gate.warnings } : {}),
          auditor_verification: {
            source: auditorVerification.source,
            transcript_found: auditorVerification.transcript_found,
            tool_call_count: auditorVerification.tool_call_count,
            image_read_count: auditorVerification.image_read_count,
          },
        },
        created_at: now,
      });
    });

    const auditRow = this.db
      .prepare('SELECT * FROM audit_verdicts WHERE id = ?')
      .get(auditId) as Row;
    if (verdict.decision === 'pass') {
      const auditedRun = this.requireRunRow(runId);
      this.runSilentSkillDistillationHook(String(auditedRun.project_id), actor);
    }
    return {
      run: toRunDTO(this.requireRunRow(runId), Date.parse(now), false),
      task: toTaskDTO(this.requireTaskRow(taskId)),
      audit: toAuditDTO(auditRow),
      verification_gate: gate,
      auditor_verification: auditorVerification,
      host_screenshot_check: hostScreenshotCheck,
      impact_scope_coverage: impactScopeCoverage,
    };
  }

  // --- Human Feedback ---

  submitHumanFeedback(
    taskKeyOrId: string,
    input: unknown,
    actor: AuthActor,
  ): { task: TaskDTO; created_bug?: TaskDTO } {
    assertRole(actor, ['admin'], 'Only admin can submit human real-device feedback');
    const data = parseOrThrow(TaskFeedbackSchema, input);
    assertNoSecrets(data, 'human feedback');

    const now = nowIso();
    let taskId = '';
    let createdBugId: string | null = null;

    withImmediateTransaction(this.db, () => {
      const task = toTaskDTO(this.requireTaskRow(taskKeyOrId));
      assertProjectAccess(actor, task.project_id);
      taskId = task.id;

      const appendNote = (prev: string | null, addition: string): string =>
        prev ? `${prev}\n\n[${now}] ${addition}` : `[${now}] ${addition}`;

      if (data.action === 'verified') {
        const nextNote = data.note
          ? appendNote(task.human_feedback_note, `VERIFIED: ${data.note}`)
          : task.human_feedback_note;
        this.db
          .prepare(
            `UPDATE tasks
             SET human_verification = 'verified', human_feedback_note = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(nextNote, now, task.id);

        recordEvent(this.db, {
          project_id: task.project_id,
          task_id: task.id,
          task_key: task.key,
          actor_role: actor.role,
          actor_name: actor.name,
          actor_user_id: actor.user_id,
          event_type: 'human_feedback_verified',
          payload: { note: data.note ?? null },
          created_at: now,
        });
      } else if (data.action === 'reopen') {
        const nextNote = appendNote(task.human_feedback_note, `REOPENED: ${data.feedback}`);
        this.db
          .prepare(
            `UPDATE tasks
             SET status = 'ready',
                 auto_dispatch = 1,
                 active_run_id = NULL,
                 human_verification = 'issue_reported',
                 human_feedback_note = ?,
                 priority = ?,
                 completed_at = NULL,
                 blocked_reason = NULL,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(nextNote, data.priority ?? task.priority, now, task.id);

        recordEvent(this.db, {
          project_id: task.project_id,
          task_id: task.id,
          task_key: task.key,
          actor_role: actor.role,
          actor_name: actor.name,
          actor_user_id: actor.user_id,
          event_type: 'human_feedback_reopen',
          payload: { feedback: data.feedback, priority: data.priority ?? task.priority },
          created_at: now,
        });
      } else {
        const proj = this.requireProjectRow(task.project_id);
        const seq = Number(proj.next_task_seq);
        const bugKey = `${String(proj.key_prefix)}-${seq}`;
        createdBugId = crypto.randomUUID();

        this.db
          .prepare('UPDATE projects SET next_task_seq = ?, updated_at = ? WHERE id = ?')
          .run(seq + 1, now, task.project_id);

        this.db
          .prepare(
            `INSERT INTO tasks
              (id, key, project_id, seq, title, description, type, priority, status, auto_dispatch,
               human_verification, acceptance_criteria_json, required_capabilities_json, target_repos_json,
               blocked_by_json, related_to_json, created_by_user_id, created_by_name, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'bug', ?, 'ready', 1, 'none', '[]', ?, ?, '[]', ?, ?, ?, ?, ?)`,
          )
          .run(
            createdBugId,
            bugKey,
            task.project_id,
            seq,
            data.title,
            `Filed from human real-device testing on ${task.key}:\n\n${data.feedback}`,
            data.priority ?? task.priority,
            JSON.stringify(data.required_capabilities ?? task.required_capabilities),
            JSON.stringify(data.target_repos ?? task.target_repos),
            JSON.stringify([task.key]),
            actor.user_id,
            actor.display_name ?? actor.name,
            now,
            now,
          );

        const nextNote = appendNote(
          task.human_feedback_note,
          `BUG FILED (${bugKey}): ${data.title}`,
        );
        this.db
          .prepare(
            `UPDATE tasks
             SET human_verification = 'issue_reported', human_feedback_note = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(nextNote, now, task.id);

        recordEvent(this.db, {
          project_id: task.project_id,
          task_id: task.id,
          task_key: task.key,
          actor_role: actor.role,
          actor_name: actor.name,
          actor_user_id: actor.user_id,
          event_type: 'human_feedback_bug_filed',
          payload: { bug_key: bugKey, title: data.title },
          created_at: now,
        });

        recordEvent(this.db, {
          project_id: task.project_id,
          task_id: createdBugId,
          task_key: bugKey,
          actor_role: actor.role,
          actor_name: actor.name,
          actor_user_id: actor.user_id,
          event_type: 'task_created',
          payload: { title: data.title, type: 'bug', related_to: [task.key] },
          created_at: now,
        });
      }
    });

    const result: { task: TaskDTO; created_bug?: TaskDTO } = {
      task: toTaskDTO(this.requireTaskRow(taskId)),
    };
    if (createdBugId) {
      result.created_bug = toTaskDTO(this.requireTaskRow(createdBugId));
    }
    return result;
  }

  // --- Artifacts ---

  uploadRunArtifact(runId: string, input: unknown, actor: AuthActor): ArtifactDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker']);
    const runRow = this.requireRunRow(runId);
    assertProjectAccess(actor, String(runRow.project_id));

    const data = parseOrThrow(UploadRunArtifactSchema, input);
    let buffer: Buffer;
    let isExplicitText = false;

    if (data.content_text !== undefined) {
      const byteLen = Buffer.byteLength(data.content_text, 'utf8');
      if (byteLen > MAX_ARTIFACT_BYTES) {
        throw new HttpError(
          413,
          'ARTIFACT_TOO_LARGE',
          `Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`,
        );
      }
      buffer = Buffer.from(data.content_text, 'utf8');
      isExplicitText = true;
    } else {
      const rawB64 = data.content_base64 ?? '';
      const cleaned = rawB64.replace(/\s+/g, '');
      if (
        cleaned.length === 0 ||
        cleaned.length % 4 === 1 ||
        !/^[A-Za-z0-9+/_-]*={0,2}$/.test(cleaned)
      ) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          'Invalid base64 payload in "content_base64"',
        );
      }
      if (Math.floor((cleaned.length * 3) / 4) > MAX_ARTIFACT_BYTES + 16) {
        throw new HttpError(
          413,
          'ARTIFACT_TOO_LARGE',
          `Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`,
        );
      }
      buffer = Buffer.from(cleaned, 'base64');
      if (buffer.byteLength === 0) {
        throw new HttpError(
          400,
          'EMPTY_ARTIFACT',
          '"content_base64" decoded to an empty file',
        );
      }
    }

    return this.saveArtifact(
      runId,
      {
        filename: data.filename,
        mime_type: data.mime_type ?? 'application/octet-stream',
        kind: data.kind,
        buffer,
        isExplicitText,
      },
      actor,
    );
  }

  saveArtifact(
    runId: string,
    payload: {
      filename: string;
      mime_type: string;
      kind: ArtifactKind;
      buffer: Buffer;
      isExplicitText?: boolean;
    },
    actor: AuthActor,
  ): ArtifactDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker']);
    const runRow = this.requireRunRow(runId);
    const projectId = String(runRow.project_id);
    const taskId = String(runRow.task_id);
    assertProjectAccess(actor, projectId);

    if (payload.buffer.byteLength > MAX_ARTIFACT_BYTES) {
      throw new HttpError(
        413,
        'ARTIFACT_TOO_LARGE',
        `Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`,
      );
    }

    const safeName = sanitizeFilename(payload.filename);
    assertNoSecrets(safeName, 'artifact filename');

    let resolvedMime = resolveArtifactMimeType(safeName, payload.mime_type, {
      preferText: payload.isExplicitText,
    });
    if (looksLikeSvgBytes(payload.buffer)) {
      resolvedMime = 'image/svg+xml';
    }

    const shouldScanSecrets =
      Boolean(payload.isExplicitText) ||
      resolvedMime === 'image/svg+xml' ||
      (isTextArtifact(safeName, resolvedMime, payload.kind) &&
        !looksLikeBinaryBytes(payload.buffer));
    if (shouldScanSecrets) {
      assertNoSecrets(payload.buffer.toString('utf8'), 'run artifact');
    }

    const id = crypto.randomUUID();
    const sha256 = crypto.createHash('sha256').update(payload.buffer).digest('hex');

    const rootDir = path.resolve(this.artifactsDir);
    const targetDir = path.resolve(rootDir, projectId, runId);
    const targetPath = path.resolve(targetDir, `${id}-${safeName}`);
    if (!targetPath.startsWith(`${rootDir}${path.sep}`)) {
      throw new HttpError(400, 'INVALID_PATH', 'Resolved artifact path escapes storage root');
    }

    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(targetPath, payload.buffer);

    const now = nowIso();
    const relativePath = path.relative(rootDir, targetPath);

    this.db
      .prepare(
        `INSERT INTO artifacts
          (id, run_id, task_id, project_id, kind, filename, storage_path, mime_type, size_bytes, sha256, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        runId,
        taskId,
        projectId,
        payload.kind,
        safeName,
        relativePath,
        resolvedMime,
        payload.buffer.byteLength,
        sha256,
        now,
      );

    recordEvent(this.db, {
      project_id: projectId,
      task_id: taskId,
      task_key: String(runRow.task_key),
      run_id: runId,
      actor_role: actor.role,
      actor_name: actor.name,
      actor_user_id: actor.user_id,
      event_type: 'artifact_uploaded',
      payload: {
        artifact_id: id,
        kind: payload.kind,
        filename: safeName,
        size_bytes: payload.buffer.byteLength,
        sha256,
      },
      created_at: now,
    });

    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id) as Row;
    return toArtifactDTO(row);
  }

  getArtifactMeta(artifactId: string, actor: AuthActor): ArtifactDTO & { absolute_path: string } {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(artifactId) as
      | Row
      | undefined;
    if (!row) {
      throw new HttpError(404, 'ARTIFACT_NOT_FOUND', `Artifact "${artifactId}" not found`);
    }
    const dto = toArtifactDTO(row);
    assertProjectAccess(actor, dto.project_id);

    const rootDir = path.resolve(this.artifactsDir);
    const absPath = path.resolve(rootDir, String(row.storage_path));
    if (!absPath.startsWith(`${rootDir}${path.sep}`)) {
      throw new HttpError(400, 'INVALID_PATH', 'Stored artifact path is invalid');
    }
    return { ...dto, absolute_path: absPath };
  }

  readArtifactBuffer(artifactId: string, actor: AuthActor): { meta: ArtifactDTO; buffer: Buffer } {
    assertRole(actor, ['admin', 'member', 'orchestrator', 'worker']);
    const info = this.getArtifactMeta(artifactId, actor);
    if (!fs.existsSync(info.absolute_path)) {
      throw new HttpError(404, 'ARTIFACT_FILE_MISSING', 'Artifact file missing on disk');
    }
    const buffer = fs.readFileSync(info.absolute_path);
    const { absolute_path: _unused, ...meta } = info;
    return { meta, buffer };
  }

  async readArtifactContent(
    artifactId: string,
    options: {
      page?: number;
      page_size?: number;
      tail?: boolean;
      q?: string;
    },
    actor: AuthActor,
  ): Promise<ArtifactContentResponse> {
    assertRole(actor, ['admin', 'member', 'orchestrator', 'worker']);
    const info = this.getArtifactMeta(artifactId, actor);
    if (!fs.existsSync(info.absolute_path)) {
      throw new HttpError(404, 'ARTIFACT_FILE_MISSING', 'Artifact file missing on disk');
    }

    if (!isTextArtifact(info.filename, info.mime_type, info.kind)) {
      throw new HttpError(
        415,
        'UNSUPPORTED_ARTIFACT_CONTENT_TYPE',
        `Artifact "${info.filename}" (${info.mime_type}) is a non-text/binary file and does not support line pagination. Use GET /api/artifacts/${info.id} instead.`,
      );
    }

    // Sniff leading 8KB on disk so disguised binary files never leak garbled bytes
    const probeBuf = Buffer.alloc(8192);
    let probeLen = 0;
    const fd = fs.openSync(info.absolute_path, 'r');
    try {
      probeLen = fs.readSync(fd, probeBuf, 0, probeBuf.byteLength, 0);
    } finally {
      fs.closeSync(fd);
    }
    const probeSlice = probeBuf.subarray(0, probeLen);
    if (looksLikeBinaryBytes(probeSlice)) {
      throw new HttpError(
        415,
        'UNSUPPORTED_ARTIFACT_CONTENT_TYPE',
        `Artifact "${info.filename}" contains binary data and cannot be read as paginated text lines.`,
      );
    }

    const pageSize = Math.min(
      MAX_ARTIFACT_PAGE_SIZE,
      Math.max(1, Math.floor(options.page_size ?? DEFAULT_ARTIFACT_PAGE_SIZE)),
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

    const stream = fs.createReadStream(info.absolute_path, {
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
          if (ringCount < pageSize) {
            ringCount += 1;
          }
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
      artifact_id: info.id,
      filename: info.filename,
      mime_type: info.mime_type,
      file_size: info.size_bytes,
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

  // --- Tokens ---

  listTokens(actor: AuthActor): ApiTokenDTO[] {
    assertRole(actor, ['admin'], 'Only admin can list API tokens');
    const rows = this.db.prepare('SELECT * FROM api_tokens ORDER BY created_at DESC').all() as Row[];
    return rows.map(toTokenDTO);
  }

  createToken(
    input: unknown,
    actor: AuthActor,
  ): { token: ApiTokenDTO; raw_token: string } {
    assertRole(actor, ['admin'], 'Only admin can create API tokens');
    const data = parseOrThrow(CreateTokenSchema, input);

    const id = crypto.randomUUID();
    const raw = generateRawToken();
    const prefix = tokenPrefix(raw);
    const hash = hashToken(raw);
    const now = nowIso();

    this.db
      .prepare(
        `INSERT INTO api_tokens (id, name, role, project_ids_json, token_prefix, token_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, data.name, data.role, JSON.stringify(data.project_ids), prefix, hash, now);

    const row = this.db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id) as Row;
    return { token: toTokenDTO(row), raw_token: raw };
  }

  revokeToken(tokenId: string, actor: AuthActor): ApiTokenDTO {
    assertRole(actor, ['admin'], 'Only admin can revoke API tokens');
    const row = this.db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(tokenId) as
      | Row
      | undefined;
    if (!row) {
      throw new HttpError(404, 'TOKEN_NOT_FOUND', `Token "${tokenId}" not found`);
    }
    const now = nowIso();
    this.db
      .prepare('UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?')
      .run(now, tokenId);
    const updated = this.db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(tokenId) as Row;
    return toTokenDTO(updated);
  }

  // --- Users & Account Governance ---

  listUsers(actor: AuthActor): UserDTO[] {
    assertRole(actor, ['admin'], 'Only admin can manage users');
    const now = nowIso();
    const rows = this.db
      .prepare(
        `SELECT * FROM users
         ORDER BY CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END ASC, created_at ASC`,
      )
      .all() as Row[];

    const sessionRows = this.db
      .prepare(
        `SELECT user_id, COUNT(*) AS cnt
         FROM user_sessions
         WHERE revoked_at IS NULL AND expires_at > ?
         GROUP BY user_id`,
      )
      .all(now) as Array<{ user_id: string; cnt: number }>;
    const countMap = new Map(sessionRows.map((r) => [String(r.user_id), Number(r.cnt)]));

    return rows.map((r) => toUserDTO(r, countMap.get(String(r.id)) ?? 0));
  }

  createUser(
    input: unknown,
    actor: AuthActor,
  ): { user: UserDTO; generated_password?: string } {
    assertRole(actor, ['admin'], 'Only admin can create users');
    const data = parseOrThrow(CreateUserSchema, input);
    assertNoSecrets(
      { username: data.username, display_name: data.display_name },
      'user metadata',
    );

    const projectIds = this.normalizeUserProjectIds(data.project_ids);
    const shouldGenerate = data.generate_password === true || !data.password;
    const rawPassword = shouldGenerate ? generateRandomPassword(16) : data.password!;
    const passwordHash = hashPassword(rawPassword);

    const id = crypto.randomUUID();
    const now = nowIso();

    withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
        .get(data.username);
      if (existing) {
        throw new HttpError(
          409,
          'USERNAME_EXISTS',
          `Username "${data.username}" is already in use`,
        );
      }

      this.db
        .prepare(
          `INSERT INTO users
            (id, username, display_name, role, project_ids_json, password_hash, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          id,
          data.username,
          data.display_name,
          data.role,
          JSON.stringify(projectIds),
          passwordHash,
          now,
          now,
        );
    });

    const user = toUserDTO(this.requireUserRow(id), 0);
    return shouldGenerate ? { user, generated_password: rawPassword } : { user };
  }

  updateUser(userId: string, input: unknown, actor: AuthActor): UserDTO {
    assertRole(actor, ['admin'], 'Only admin can update users');
    const data = parseOrThrow(UpdateUserSchema, input);
    assertNoSecrets({ display_name: data.display_name }, 'user update');

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      const current = this.requireUserRow(userId);
      if (current.deleted_at !== null) {
        throw new HttpError(409, 'USER_DELETED', 'Cannot update a deleted user');
      }

      const currentRole = String(current.role) as UserRole;
      const nextRole = data.role ?? currentRole;
      if (currentRole === 'admin' && nextRole !== 'admin') {
        if (this.countActiveAdmins() <= 1) {
          throw new HttpError(
            409,
            'LAST_ADMIN_PROTECTED',
            '禁止降级最后一个有效管理员',
          );
        }
      }

      const nextProjectIds =
        data.project_ids !== undefined
          ? this.normalizeUserProjectIds(data.project_ids)
          : parseJson<string[]>(current.project_ids_json, []);

      this.db
        .prepare(
          `UPDATE users
           SET display_name = ?, role = ?, project_ids_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          data.display_name ?? String(current.display_name),
          nextRole,
          JSON.stringify(nextProjectIds),
          now,
          userId,
        );
    });

    return toUserDTO(this.requireUserRow(userId), this.countUserActiveSessions(userId, now));
  }

  resetUserPassword(
    userId: string,
    input: unknown,
    actor: AuthActor,
  ): { user: UserDTO; revoked_sessions: number; generated_password?: string } {
    assertRole(actor, ['admin'], 'Only admin can reset user passwords');
    const data = parseOrThrow(ResetUserPasswordSchema, input ?? {});

    const shouldGenerate = data.generate_password === true || !data.new_password;
    const rawPassword = shouldGenerate ? generateRandomPassword(16) : data.new_password!;
    const passwordHash = hashPassword(rawPassword);

    const now = nowIso();
    let revokedSessions = 0;

    withImmediateTransaction(this.db, () => {
      const target = this.requireUserRow(userId);
      if (target.deleted_at !== null) {
        throw new HttpError(409, 'USER_DELETED', 'Cannot reset password for a deleted user');
      }

      this.db
        .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
        .run(passwordHash, now, userId);

      revokedSessions = revokeAllUserSessions(this.db, userId, now);
    });

    const user = toUserDTO(this.requireUserRow(userId), 0);
    return shouldGenerate
      ? { user, revoked_sessions: revokedSessions, generated_password: rawPassword }
      : { user, revoked_sessions: revokedSessions };
  }

  deleteUser(
    userId: string,
    actor: AuthActor,
  ): { user: UserDTO; revoked_sessions: number } {
    assertRole(actor, ['admin'], 'Only admin can delete users');
    const now = nowIso();
    let revokedSessions = 0;

    withImmediateTransaction(this.db, () => {
      const target = this.requireUserRow(userId);
      if (actor.user_id && actor.user_id === userId) {
        throw new HttpError(409, 'CANNOT_DELETE_SELF', '禁止管理员删除自己的账号');
      }
      if (target.deleted_at !== null) {
        throw new HttpError(409, 'USER_ALREADY_DELETED', '该用户已被删除');
      }
      if (String(target.role) === 'admin' && this.countActiveAdmins() <= 1) {
        throw new HttpError(
          409,
          'LAST_ADMIN_PROTECTED',
          '禁止删除最后一个有效管理员',
        );
      }

      this.db
        .prepare('UPDATE users SET deleted_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now, userId);

      revokedSessions = revokeAllUserSessions(this.db, userId, now);
    });

    return {
      user: toUserDTO(this.requireUserRow(userId), 0),
      revoked_sessions: revokedSessions,
    };
  }

  changeOwnPassword(
    input: unknown,
    actor: AuthActor,
    meta: { ipAddress?: string | null; userAgent?: string | null } = {},
  ): { revoked_sessions: number; new_session_token: string } {
    if (actor.kind !== 'cookie' || !actor.user_id) {
      throw new HttpError(
        403,
        'USER_SESSION_REQUIRED',
        'Only logged-in web users can change their own password',
      );
    }
    const data = parseOrThrow(ChangePasswordSchema, input);
    const now = nowIso();
    let revokedSessions = 0;
    let newSessionToken = '';

    withImmediateTransaction(this.db, () => {
      const userRow = this.requireUserRow(actor.user_id!);
      if (userRow.deleted_at !== null) {
        throw new HttpError(401, 'UNAUTHORIZED', 'User account is deleted');
      }
      if (!verifyPassword(data.current_password, String(userRow.password_hash))) {
        throw new HttpError(400, 'INVALID_CURRENT_PASSWORD', '当前密码不正确');
      }

      const nextHash = hashPassword(data.new_password);
      this.db
        .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
        .run(nextHash, now, actor.user_id);

      revokedSessions = revokeAllUserSessions(this.db, actor.user_id!, now);
      const created = createSession(this.db, actor.user_id!, {
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        nowIso: now,
      });
      newSessionToken = created.rawToken;
    });

    return {
      revoked_sessions: revokedSessions,
      new_session_token: newSessionToken,
    };
  }

  // --- Submissions (Problem Inbox & Review State Machine) ---

  private requireSubmissionRow(submissionId: string): Row {
    const row = this.db
      .prepare('SELECT * FROM submissions WHERE id = ?')
      .get(submissionId) as Row | undefined;
    if (!row) {
      throw new HttpError(404, 'SUBMISSION_NOT_FOUND', `Submission "${submissionId}" not found`);
    }
    return row;
  }

  private isSubmissionOwner(row: Row, actor: AuthActor): boolean {
    const submittedUserId =
      row.submitted_by_user_id === null || row.submitted_by_user_id === undefined
        ? null
        : String(row.submitted_by_user_id);
    if (actor.user_id && submittedUserId) {
      return actor.user_id === submittedUserId;
    }
    if (!actor.user_id && !submittedUserId) {
      return actor.name === String(row.submitted_by_name);
    }
    return false;
  }

  private hydrateSubmissions(rows: Row[]): SubmissionDTO[] {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => String(r.id));
    const placeholders = ids.map(() => '?').join(',');
    const attRows = this.db
      .prepare(
        `SELECT * FROM submission_attachments
         WHERE submission_id IN (${placeholders})
         ORDER BY created_at ASC`,
      )
      .all(...ids) as Row[];

    const attBySub = new Map<string, SubmissionAttachmentDTO[]>();
    for (const ar of attRows) {
      const dto = toSubmissionAttachmentDTO(ar);
      const list = attBySub.get(dto.submission_id) ?? [];
      list.push(dto);
      attBySub.set(dto.submission_id, list);
    }

    const deletedUserIds = this.getDeletedUserIdSet(
      rows.flatMap((r) => [
        r.submitted_by_user_id ? String(r.submitted_by_user_id) : null,
        r.reviewed_by_user_id ? String(r.reviewed_by_user_id) : null,
      ]),
    );

    return rows.map((r) =>
      toSubmissionDTO(r, attBySub.get(String(r.id)) ?? [], deletedUserIds),
    );
  }

  createSubmission(projectId: string, input: unknown, actor: AuthActor): SubmissionDTO {
    assertRole(actor, ['admin', 'member', 'orchestrator'], 'Worker role cannot submit issues');
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const data = parseOrThrow(CreateSubmissionSchema, input);
    assertNoSecrets(
      {
        title: data.title,
        category: data.category,
        description: data.description,
        source_coordinates: data.source_coordinates,
        error_signature: data.error_signature,
        module_area: data.module_area,
        trigger_path: data.trigger_path,
        symptom_keywords: data.symptom_keywords,
        candidate_fix_ref: data.candidate_fix_ref,
        external_owner: data.external_owner,
      },
      'submission',
    );

    const now = nowIso();
    const submittedByName = actor.display_name ?? actor.name;
    const titleRedacted = redactBody(data.title, { truncate: false });
    const descRedacted = redactBody(data.description);
    const redactionReasons = mergeRedactionReasons(
      titleRedacted.redaction_reasons,
      descRedacted.redaction_reasons,
    );

    const sourceCoords = data.source_coordinates ?? null;
    const normPermalink = sourceCoords ? normalizePermalink(sourceCoords.permalink) : null;
    const initialSourceLinks = sourceCoords ? [sourceCoords.permalink] : [];
    const initialReproGate: ReproGateState = data.external_owner
      ? 'owned_externally'
      : data.candidate_fix_ref
        ? 'verify_existing_fix'
        : 'pending';

    let targetId = '';
    let idempotentReplayed = false;

    withImmediateTransaction(this.db, () => {
      // APM-21 AC-1: Same permalink in same project triggers idempotent return of original record
      if (normPermalink) {
        const existing = this.db
          .prepare(
            'SELECT id FROM submissions WHERE project_id = ? AND source_permalink = ? LIMIT 1',
          )
          .get(projectId, normPermalink) as { id: string } | undefined;
        if (existing) {
          targetId = String(existing.id);
          idempotentReplayed = true;
          return;
        }
      }

      targetId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO submissions
            (id, project_id, title, category, description, status,
             submitted_by_user_id, submitted_by_name, linked_task_keys_json,
             source_coordinates_json, source_permalink,
             triage_category, error_signature, module_area, trigger_path, symptom_keywords_json,
             recurrence_count, source_links_json, duplicate_submission_ids_json,
             require_repro_gate, repro_gate, repro_attempts_json,
             candidate_fix_ref, external_owner, compensation_history_json,
             redaction_reasons_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'pending_review', ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, 1, ?, '[]', ?, ?, '[]', ?, ?, '[]', ?, ?, ?)`,
        )
        .run(
          targetId,
          projectId,
          titleRedacted.text,
          data.category,
          descRedacted.text,
          actor.user_id,
          submittedByName,
          sourceCoords ? JSON.stringify(sourceCoords) : null,
          normPermalink,
          data.triage_category ?? null,
          data.error_signature ?? null,
          data.module_area ?? null,
          data.trigger_path ?? null,
          JSON.stringify(data.symptom_keywords ?? []),
          JSON.stringify(initialSourceLinks),
          boolToInt(data.require_repro_gate ?? false),
          initialReproGate,
          data.candidate_fix_ref ?? null,
          data.external_owner ?? null,
          JSON.stringify(redactionReasons),
          now,
          now,
        );

      recordEvent(this.db, {
        project_id: projectId,
        actor_role: actor.role,
        actor_name: submittedByName,
        actor_user_id: actor.user_id,
        event_type: 'submission_created',
        payload: {
          submission_id: targetId,
          title: titleRedacted.text,
          category: data.category,
          ...(sourceCoords ? { source_platform: sourceCoords.platform, permalink: sourceCoords.permalink } : {}),
          ...(initialReproGate !== 'pending' ? { repro_gate: initialReproGate } : {}),
          ...(redactionReasons.length > 0 ? { redaction_reasons: redactionReasons } : {}),
        },
        created_at: now,
      });
    });

    const dto = this.hydrateSubmissions([this.requireSubmissionRow(targetId)])[0];
    if (idempotentReplayed) {
      return { ...dto, idempotent_replayed: true };
    }
    return dto;
  }

  exportSubmissions(
    filters: {
      project_id?: string;
      status?: string;
      submitted_by?: string;
      mine?: boolean;
      search?: string;
      sort?: 'asc' | 'desc';
    },
    actor: AuthActor,
  ): {
    format: string;
    exported_at: string;
    project_id: string | null;
    total: number;
    redaction_reasons: RedactionReason[];
    submissions: SubmissionDTO[];
  } {
    const res = this.listSubmissions(
      {
        ...filters,
        status: filters.status ?? 'all',
        limit: 200,
        offset: 0,
      },
      actor,
    );
    const aggregatedReasons = mergeRedactionReasons(
      ...res.submissions.map((s) => s.redaction_reasons),
    );
    return {
      format: 'agent-pm.submissions/v1',
      exported_at: nowIso(),
      project_id: filters.project_id ?? null,
      total: res.total,
      redaction_reasons: aggregatedReasons,
      submissions: res.submissions,
    };
  }

  listSubmissions(
    filters: {
      project_id?: string;
      status?: string;
      submitted_by?: string;
      mine?: boolean;
      search?: string;
      sort?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
    },
    actor: AuthActor,
  ): SubmissionListResponse {
    assertRole(
      actor,
      ['admin', 'member', 'orchestrator'],
      'Worker role is not permitted to query submissions',
    );

    if (filters.project_id) {
      assertProjectAccess(actor, filters.project_id);
      this.requireProjectRow(filters.project_id);
    }

    const orderDir = filters.sort === 'asc' ? 'ASC' : 'DESC';
    const rawRows = filters.project_id
      ? (this.db
          .prepare(
            `SELECT * FROM submissions WHERE project_id = ? ORDER BY created_at ${orderDir}, rowid ${orderDir}`,
          )
          .all(filters.project_id) as Row[])
      : (this.db
          .prepare(`SELECT * FROM submissions ORDER BY created_at ${orderDir}, rowid ${orderDir}`)
          .all() as Row[]);

    // Enforce project scope isolation across multi-project queries
    const scopedRows = rawRows.filter((r) => hasProjectAccess(actor, String(r.project_id)));
    let items = this.hydrateSubmissions(scopedRows);

    // Status filter: defaults to 'pending_review' unless 'all'/'*' or explicit statuses passed
    const statusRaw =
      filters.status === undefined || filters.status.trim() === ''
        ? 'pending_review'
        : filters.status.trim();
    if (statusRaw !== 'all' && statusRaw !== '*') {
      const wanted = new Set(
        statusRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
      items = items.filter((s) => wanted.has(s.status));
    }

    // Submitter filter
    if (filters.mine || filters.submitted_by?.trim() === 'me') {
      items = items.filter((s) =>
        actor.user_id
          ? s.submitted_by_user_id === actor.user_id
          : s.submitted_by_name === (actor.display_name ?? actor.name),
      );
    } else if (filters.submitted_by && filters.submitted_by.trim()) {
      const q = filters.submitted_by.trim();
      const qLower = q.toLowerCase();
      items = items.filter(
        (s) =>
          (s.submitted_by_user_id && s.submitted_by_user_id === q) ||
          s.submitted_by_name.toLowerCase().includes(qLower),
      );
    }

    // Keyword filter
    if (filters.search && filters.search.trim()) {
      const q = filters.search.trim().toLowerCase();
      items = items.filter(
        (s) =>
          s.id.toLowerCase().includes(q) ||
          s.title.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          s.submitted_by_name.toLowerCase().includes(q) ||
          (s.review_note?.toLowerCase().includes(q) ?? false) ||
          s.linked_task_keys.some((k) => k.toLowerCase().includes(q)) ||
          (s.duplicate_of_task_key?.toLowerCase().includes(q) ?? false),
      );
    }

    const total = items.length;
    const limit = Math.max(1, Math.min(200, Math.floor(filters.limit ?? 50)));
    const offset = Math.max(0, Math.floor(filters.offset ?? 0));
    const paged = items.slice(offset, offset + limit);

    return {
      submissions: paged,
      total,
      limit,
      offset,
    };
  }

  getSubmission(submissionId: string, actor: AuthActor): SubmissionDTO {
    assertRole(
      actor,
      ['admin', 'member', 'orchestrator'],
      'Worker role is not permitted to view submissions',
    );
    const row = this.requireSubmissionRow(submissionId);
    assertProjectAccess(actor, String(row.project_id));
    return this.hydrateSubmissions([row])[0];
  }

  updateSubmission(submissionId: string, input: unknown, actor: AuthActor): SubmissionDTO {
    assertRole(actor, ['admin', 'member', 'orchestrator']);
    const rawObj =
      input && typeof input === 'object' && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : null;
    const hasIncomingCoords = Boolean(
      rawObj && 'source_coordinates' in rawObj && rawObj.source_coordinates !== undefined,
    );
    const data = parseOrThrow(UpdateSubmissionSchema, input);
    assertNoSecrets(
      hasIncomingCoords ? { ...data, source_coordinates: rawObj?.source_coordinates } : data,
      'submission update',
    );

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      const row = this.requireSubmissionRow(submissionId);
      const projectId = String(row.project_id);
      assertProjectAccess(actor, projectId);

      if (!this.isSubmissionOwner(row, actor)) {
        throw new HttpError(
          403,
          'FORBIDDEN',
          'Only the original submitter can edit this submission',
        );
      }

      const currentStatus = String(row.status);
      if (currentStatus !== 'pending_review') {
        throw new HttpError(
          409,
          'SUBMISSION_NOT_EDITABLE',
          `Cannot edit submission in status "${currentStatus}"; editing is only allowed while pending_review`,
        );
      }

      // APM-21 AC-1: source_coordinates is strictly immutable once written
      const existingCoords = parseJson<SourceCoordinates | null>(row.source_coordinates_json, null);
      let nextCoordsJson: string | null =
        row.source_coordinates_json === null || row.source_coordinates_json === undefined
          ? null
          : String(row.source_coordinates_json);
      let nextPermalink: string | null =
        row.source_permalink === null || row.source_permalink === undefined
          ? null
          : String(row.source_permalink);
      let nextSourceLinks = parseJson<string[]>(row.source_links_json, []);

      if (hasIncomingCoords) {
        if (existingCoords !== null) {
          throw new HttpError(
            409,
            'IMMUTABLE_SOURCE_COORDINATES',
            `source_coordinates on submission "${submissionId}" is frozen after initial write and cannot be overwritten or cleared`,
          );
        }
        if (rawObj?.source_coordinates !== null) {
          const parsedCoords = parseOrThrow(SourceCoordinatesSchema, rawObj?.source_coordinates);
          const normPermalink = normalizePermalink(parsedCoords.permalink);
          const collision = this.db
            .prepare(
              'SELECT id FROM submissions WHERE project_id = ? AND source_permalink = ? AND id != ? LIMIT 1',
            )
            .get(projectId, normPermalink, submissionId) as { id: string } | undefined;
          if (collision) {
            throw new HttpError(
              409,
              'DUPLICATE_SOURCE_PERMALINK',
              `Another submission ("${collision.id}") already owns permalink "${parsedCoords.permalink}"`,
              { existing_submission_id: collision.id },
            );
          }
          nextCoordsJson = JSON.stringify(parsedCoords);
          nextPermalink = normPermalink;
          if (!nextSourceLinks.includes(parsedCoords.permalink)) {
            nextSourceLinks = [...nextSourceLinks, parsedCoords.permalink];
          }
        }
      }

      const nextTitleRes = redactBody(data.title ?? String(row.title), { truncate: false });
      const nextDescRes = redactBody(data.description ?? String(row.description));
      const existingNoteRes =
        row.review_note !== null && row.review_note !== undefined
          ? redactBody(String(row.review_note))
          : null;
      const nextReasons = mergeRedactionReasons(
        nextTitleRes.redaction_reasons,
        nextDescRes.redaction_reasons,
        existingNoteRes?.redaction_reasons,
      );

      const nextTriageCat =
        data.triage_category === undefined
          ? row.triage_category === null || row.triage_category === undefined
            ? null
            : String(row.triage_category)
          : data.triage_category;
      const nextErrSig =
        data.error_signature === undefined
          ? row.error_signature === null || row.error_signature === undefined
            ? null
            : String(row.error_signature)
          : data.error_signature;
      const nextModArea =
        data.module_area === undefined
          ? row.module_area === null || row.module_area === undefined
            ? null
            : String(row.module_area)
          : data.module_area;
      const nextTrigPath =
        data.trigger_path === undefined
          ? row.trigger_path === null || row.trigger_path === undefined
            ? null
            : String(row.trigger_path)
          : data.trigger_path;
      const nextSymKeywords =
        data.symptom_keywords === undefined
          ? parseJson<string[]>(row.symptom_keywords_json, [])
          : data.symptom_keywords;
      const nextRequireReproGate =
        data.require_repro_gate === undefined
          ? intToBool(row.require_repro_gate)
          : data.require_repro_gate;

      this.db
        .prepare(
          `UPDATE submissions
           SET title = ?, category = ?, description = ?,
               source_coordinates_json = ?, source_permalink = ?, source_links_json = ?,
               triage_category = ?, error_signature = ?, module_area = ?, trigger_path = ?,
               symptom_keywords_json = ?, require_repro_gate = ?,
               redaction_reasons_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextTitleRes.text,
          data.category ?? String(row.category),
          nextDescRes.text,
          nextCoordsJson,
          nextPermalink,
          JSON.stringify(nextSourceLinks),
          nextTriageCat,
          nextErrSig,
          nextModArea,
          nextTrigPath,
          JSON.stringify(nextSymKeywords),
          boolToInt(nextRequireReproGate),
          JSON.stringify(nextReasons),
          now,
          submissionId,
        );

      recordEvent(this.db, {
        project_id: projectId,
        actor_role: actor.role,
        actor_name: actor.display_name ?? actor.name,
        actor_user_id: actor.user_id,
        event_type: 'submission_updated',
        payload: {
          submission_id: submissionId,
          fields: Object.keys(data),
        },
        created_at: now,
      });
    });

    return this.hydrateSubmissions([this.requireSubmissionRow(submissionId)])[0];
  }

  withdrawSubmission(submissionId: string, actor: AuthActor): SubmissionDTO {
    assertRole(actor, ['admin', 'member', 'orchestrator']);
    const now = nowIso();

    withImmediateTransaction(this.db, () => {
      const row = this.requireSubmissionRow(submissionId);
      const projectId = String(row.project_id);
      assertProjectAccess(actor, projectId);

      if (!this.isSubmissionOwner(row, actor)) {
        throw new HttpError(
          403,
          'FORBIDDEN',
          'Only the original submitter can withdraw this submission',
        );
      }

      const currentStatus = String(row.status);
      if (currentStatus !== 'pending_review') {
        throw new HttpError(
          409,
          'SUBMISSION_NOT_WITHDRAWABLE',
          `Cannot withdraw submission in status "${currentStatus}"; withdrawal is only allowed while pending_review`,
        );
      }

      this.db
        .prepare("UPDATE submissions SET status = 'withdrawn', updated_at = ? WHERE id = ?")
        .run(now, submissionId);

      recordEvent(this.db, {
        project_id: projectId,
        actor_role: actor.role,
        actor_name: actor.display_name ?? actor.name,
        actor_user_id: actor.user_id,
        event_type: 'submission_withdrawn',
        payload: { submission_id: submissionId },
        created_at: now,
      });
    });

    return this.hydrateSubmissions([this.requireSubmissionRow(submissionId)])[0];
  }

  reviewSubmission(submissionId: string, input: unknown, actor: AuthActor): SubmissionDTO {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can review submissions',
    );
    const rawObj =
      input && typeof input === 'object' && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : null;
    if (rawObj && 'source_coordinates' in rawObj && rawObj.source_coordinates !== undefined) {
      throw new HttpError(
        409,
        'IMMUTABLE_SOURCE_COORDINATES',
        'source_coordinates cannot be modified during submission review',
      );
    }

    const data = parseOrThrow(ReviewSubmissionSchema, input);
    assertNoSecrets(data, 'submission review');

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      const row = this.requireSubmissionRow(submissionId);
      const projectId = String(row.project_id);
      assertProjectAccess(actor, projectId);

      const currentStatus = String(row.status);
      if (currentStatus === 'withdrawn') {
        throw new HttpError(
          409,
          'SUBMISSION_WITHDRAWN',
          'Cannot review a submission that was withdrawn by the submitter',
        );
      }
      if (currentStatus === 'in_review' && data.status === 'in_review') {
        throw new HttpError(
          409,
          'SUBMISSION_ALREADY_IN_REVIEW',
          `Submission "${submissionId}" is already in_review`,
        );
      }
      if (!canTransitionSubmission(currentStatus, data.status)) {
        throw new HttpError(
          409,
          'INVALID_SUBMISSION_TRANSITION',
          `Cannot transition submission from "${currentStatus}" to "${data.status}"`,
        );
      }

      const existingDedupeClass =
        row.dedupe_classification === null || row.dedupe_classification === undefined
          ? null
          : (String(row.dedupe_classification) as DedupeClassification);
      const nextDedupeClass =
        data.dedupe_classification === undefined
          ? existingDedupeClass
          : data.dedupe_classification;

      if (data.status === 'approved' && nextDedupeClass === 'confident_duplicate') {
        throw new HttpError(
          409,
          'CONFIDENT_DUPLICATE_BLOCKED',
          `Submission "${submissionId}" is classified as confident_duplicate and cannot be approved as a new ticket; mark status="duplicate" instead`,
        );
      }

      const existingAttempts = parseJson<ReproAttemptDTO[]>(row.repro_attempts_json, []);
      const reviewerName = data.reviewer_name ?? (actor.display_name ?? actor.name);
      let nextAttempts = existingAttempts;
      if (data.repro_attempt) {
        const ind = evaluateReproAttemptIndependence(existingAttempts, data.repro_attempt);
        if (!ind.independent) {
          throw new HttpError(422, 'REPRO_ATTEMPT_NOT_INDEPENDENT', ind.reason);
        }
        nextAttempts = [
          ...existingAttempts,
          {
            attempt_no: existingAttempts.length + 1,
            run_label: data.repro_attempt.run_label ?? null,
            environment: data.repro_attempt.environment,
            steps: data.repro_attempt.steps,
            expected: data.repro_attempt.expected,
            observed: data.repro_attempt.observed,
            divergence_point: data.repro_attempt.divergence_point,
            state_cross_check: data.repro_attempt.state_cross_check,
            evidence_refs: data.repro_attempt.evidence_refs,
            reproduced: data.repro_attempt.reproduced,
            independent_session_id: data.repro_attempt.independent_session_id ?? null,
            recorded_by: data.repro_attempt.recorded_by ?? reviewerName,
            recorded_at: now,
          },
        ];
      }

      const currentGate = (row.repro_gate ? String(row.repro_gate) : 'pending') as ReproGateState;
      const currentCandidateFixRef =
        row.candidate_fix_ref === null || row.candidate_fix_ref === undefined
          ? null
          : String(row.candidate_fix_ref);
      const nextCandidateFixRef =
        data.candidate_fix_ref === undefined ? currentCandidateFixRef : data.candidate_fix_ref;
      const currentExternalOwner =
        row.external_owner === null || row.external_owner === undefined
          ? null
          : String(row.external_owner);
      const nextExternalOwner =
        data.external_owner === undefined ? currentExternalOwner : data.external_owner;

      let nextReproGate = resolveReproGateTransition({
        currentGate,
        requestedGate: data.repro_gate,
        currentCandidateFixRef,
        nextCandidateFixRef,
        candidateFixRefProvided: data.candidate_fix_ref !== undefined,
        currentExternalOwner,
        nextExternalOwner,
        externalOwnerProvided: data.external_owner !== undefined,
        attempts: nextAttempts,
      });

      // Auto-advance repro_gate if a repro_attempt was submitted inline and gate wasn't pinned
      if (
        data.repro_attempt &&
        data.repro_gate === undefined &&
        nextReproGate !== 'verify_existing_fix' &&
        nextReproGate !== 'owned_externally'
      ) {
        const confirmedCount = countConfirmedIndependentReproAttempts(nextAttempts);
        nextReproGate =
          confirmedCount >= REQUIRED_INDEPENDENT_REPRO_ATTEMPTS ? 'repro_confirmed' : 'reproducing';
      }

      const nextRequireReproGate =
        data.require_repro_gate === undefined
          ? intToBool(row.require_repro_gate)
          : data.require_repro_gate;

      const nextVerifyFixResult =
        data.verify_fix_result === undefined
          ? parseJson<VerifyExistingFixResult | null>(row.verify_fix_result_json, null)
          : data.verify_fix_result
            ? {
                ...data.verify_fix_result,
                verified_by: data.verify_fix_result.verified_by ?? reviewerName,
                verified_at: data.verify_fix_result.verified_at ?? now,
              }
            : null;

      // Capture rollback snapshot before moving into terminal/reviewed state
      if (
        (data.status === 'approved' ||
          data.status === 'duplicate' ||
          data.status === 'rejected' ||
          data.status === 'already_resolved') &&
        (currentStatus === 'pending_review' || currentStatus === 'in_review')
      ) {
        captureOrUpdateTriageSnapshotInTx(this.db, row, now);
      }

      const existingLinked = parseJson<string[]>(row.linked_task_keys_json, []);
      const nextLinkedKeys =
        data.linked_task_keys !== undefined
          ? Array.from(
              new Set(
                data.linked_task_keys
                  .map((k) => k.trim().toUpperCase())
                  .filter(Boolean),
              ),
            )
          : existingLinked;

      const rawNextReviewNote =
        data.review_note === undefined
          ? row.review_note === null
            ? null
            : String(row.review_note)
          : data.review_note === null || data.review_note.trim() === ''
            ? null
            : data.review_note.trim();
      const reviewNoteRedacted = rawNextReviewNote !== null ? redactBody(rawNextReviewNote) : null;
      const nextReviewNote = reviewNoteRedacted !== null ? reviewNoteRedacted.text : null;
      const storedReasons = parseJson<string[]>(row.redaction_reasons_json, []);
      const nextReasons = mergeRedactionReasons(
        storedReasons,
        reviewNoteRedacted?.redaction_reasons,
      );

      const nextDupTaskKey =
        data.duplicate_of_task_key === undefined
          ? row.duplicate_of_task_key === null
            ? null
            : String(row.duplicate_of_task_key)
          : data.duplicate_of_task_key === null || data.duplicate_of_task_key.trim() === ''
            ? null
            : data.duplicate_of_task_key.trim().toUpperCase();

      const nextDupSubId =
        data.duplicate_of_submission_id === undefined
          ? row.duplicate_of_submission_id === null
            ? null
            : String(row.duplicate_of_submission_id)
          : data.duplicate_of_submission_id === null ||
              data.duplicate_of_submission_id.trim() === ''
            ? null
            : data.duplicate_of_submission_id.trim();

      const nextTriageCategory =
        data.triage_category === undefined
          ? row.triage_category === null || row.triage_category === undefined
            ? null
            : (String(row.triage_category) as TriageCategory)
          : data.triage_category;

      const nextTriageReceiptTag =
        data.triage_receipt_tag !== undefined
          ? data.triage_receipt_tag
          : nextTriageCategory
            ? formatTriageReceiptTag({
                triage_category: nextTriageCategory,
                linked_task_keys: nextLinkedKeys,
                duplicate_of_task_key: nextDupTaskKey,
                status: data.status,
                repro_gate: nextReproGate,
              })
            : row.triage_receipt_tag === null || row.triage_receipt_tag === undefined
              ? null
              : String(row.triage_receipt_tag);

      const nextErrSig =
        data.error_signature === undefined
          ? row.error_signature === null || row.error_signature === undefined
            ? null
            : String(row.error_signature)
          : data.error_signature;
      const nextModArea =
        data.module_area === undefined
          ? row.module_area === null || row.module_area === undefined
            ? null
            : String(row.module_area)
          : data.module_area;
      const nextTrigPath =
        data.trigger_path === undefined
          ? row.trigger_path === null || row.trigger_path === undefined
            ? null
            : String(row.trigger_path)
          : data.trigger_path;
      const nextSymKeywords =
        data.symptom_keywords === undefined
          ? parseJson<string[]>(row.symptom_keywords_json, [])
          : data.symptom_keywords;

      // If marked duplicate (or confident_duplicate), idempotently append source link & recurrence_count++ on target
      if (
        (data.status === 'duplicate' || nextDedupeClass === 'confident_duplicate') &&
        (nextDupTaskKey || nextDupSubId)
      ) {
        applyDuplicateRecurrenceInTx(this.db, {
          projectId,
          dupSubRow: row,
          targetTaskKey: nextDupTaskKey,
          targetSubId: nextDupSubId,
          actor,
          now,
          recordEventFn: (ev) => recordEvent(this.db, ev),
        });
      }

      this.db
        .prepare(
          `UPDATE submissions SET
            status = ?,
            review_note = ?,
            linked_task_keys_json = ?,
            duplicate_of_task_key = ?,
            duplicate_of_submission_id = ?,
            triage_category = ?,
            triage_receipt_tag = ?,
            dedupe_classification = ?,
            error_signature = ?,
            module_area = ?,
            trigger_path = ?,
            symptom_keywords_json = ?,
            require_repro_gate = ?,
            repro_gate = ?,
            repro_attempts_json = ?,
            candidate_fix_ref = ?,
            external_owner = ?,
            verify_fix_result_json = ?,
            reviewed_by_role = ?,
            reviewed_by_name = ?,
            reviewed_by_user_id = ?,
            reviewed_at = ?,
            redaction_reasons_json = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          data.status,
          nextReviewNote,
          JSON.stringify(nextLinkedKeys),
          nextDupTaskKey,
          nextDupSubId,
          nextTriageCategory,
          nextTriageReceiptTag,
          nextDedupeClass,
          nextErrSig,
          nextModArea,
          nextTrigPath,
          JSON.stringify(nextSymKeywords),
          boolToInt(nextRequireReproGate),
          nextReproGate,
          JSON.stringify(nextAttempts),
          nextCandidateFixRef,
          nextExternalOwner,
          nextVerifyFixResult ? JSON.stringify(nextVerifyFixResult) : null,
          actor.role,
          reviewerName,
          actor.user_id,
          now,
          JSON.stringify(nextReasons),
          now,
          submissionId,
        );

      recordEvent(this.db, {
        project_id: projectId,
        actor_role: actor.role,
        actor_name: reviewerName,
        actor_user_id: actor.user_id,
        event_type: 'submission_reviewed',
        payload: {
          submission_id: submissionId,
          from_status: currentStatus,
          to_status: data.status,
          linked_task_keys: nextLinkedKeys,
          duplicate_of_task_key: nextDupTaskKey,
          duplicate_of_submission_id: nextDupSubId,
          triage_category: nextTriageCategory,
          triage_receipt_tag: nextTriageReceiptTag,
          dedupe_classification: nextDedupeClass,
          repro_gate: nextReproGate,
        },
        created_at: now,
      });
    });

    return this.hydrateSubmissions([this.requireSubmissionRow(submissionId)])[0];
  }

  dedupeCheckSubmission(
    submissionId: string,
    input: unknown,
    actor: AuthActor,
  ): DedupeCheckResultDTO {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can run submission dedupe checks',
    );
    const data = parseOrThrow(DedupeCheckInputSchema, input ?? {});
    assertNoSecrets(data, 'submission dedupe check');

    const now = nowIso();
    let result!: DedupeCheckResultDTO;

    withImmediateTransaction(this.db, () => {
      const subRow = this.requireSubmissionRow(submissionId);
      const projectId = String(subRow.project_id);
      assertProjectAccess(actor, projectId);

      const mergedErrSig =
        data.error_signature ??
        (subRow.error_signature === null || subRow.error_signature === undefined
          ? null
          : String(subRow.error_signature));
      const mergedModArea =
        data.module_area ??
        (subRow.module_area === null || subRow.module_area === undefined
          ? null
          : String(subRow.module_area));
      const mergedTrigPath =
        data.trigger_path ??
        (subRow.trigger_path === null || subRow.trigger_path === undefined
          ? null
          : String(subRow.trigger_path));
      const mergedSymKeywords =
        data.symptom_keywords ?? parseJson<string[]>(subRow.symptom_keywords_json, []);

      const signals = extractTriageSignals({
        title: String(subRow.title),
        description: String(subRow.description ?? ''),
        error_signature: mergedErrSig,
        module_area: mergedModArea,
        trigger_path: mergedTrigPath,
        symptom_keywords: mergedSymKeywords,
      });

      const taskRows = this.db
        .prepare('SELECT * FROM tasks WHERE project_id = ?')
        .all(projectId) as Row[];
      const otherSubRows = this.db
        .prepare("SELECT * FROM submissions WHERE project_id = ? AND id != ? AND status != 'withdrawn'")
        .all(projectId, submissionId) as Row[];

      const evaluated: DedupeCandidateDTO[] = [];

      for (const t of taskRows) {
        const tStatus = String(t.status);
        if (!data.include_closed && (tStatus === 'done' || tStatus === 'canceled')) continue;
        if (tStatus === 'canceled') continue;
        const cand = evaluateDedupeCandidate(
          {
            title: String(subRow.title),
            description: String(subRow.description ?? ''),
            signals,
            created_at: String(subRow.created_at),
          },
          {
            target_type: 'task',
            target_id: String(t.id),
            target_key: String(t.key),
            title: String(t.title),
            description: String(t.description ?? ''),
            status: tStatus,
            created_at: String(t.created_at),
          },
          data.time_window_hours,
        );
        if (cand && cand.classification !== 'no_match') {
          evaluated.push(cand);
        }
      }

      for (const s of otherSubRows) {
        const sStatus = String(s.status);
        if (
          !data.include_closed &&
          (sStatus === 'rejected' || sStatus === 'already_resolved' || sStatus === 'duplicate')
        ) {
          continue;
        }
        const cand = evaluateDedupeCandidate(
          {
            title: String(subRow.title),
            description: String(subRow.description ?? ''),
            signals,
            created_at: String(subRow.created_at),
          },
          {
            target_type: 'submission',
            target_id: String(s.id),
            target_key: null,
            title: String(s.title),
            description: String(s.description ?? ''),
            status: sStatus,
            error_signature:
              s.error_signature === null || s.error_signature === undefined
                ? null
                : String(s.error_signature),
            module_area:
              s.module_area === null || s.module_area === undefined ? null : String(s.module_area),
            trigger_path:
              s.trigger_path === null || s.trigger_path === undefined
                ? null
                : String(s.trigger_path),
            symptom_keywords: parseJson<string[]>(s.symptom_keywords_json, []),
            created_at: String(s.created_at),
          },
          data.time_window_hours,
        );
        if (cand && cand.classification !== 'no_match') {
          evaluated.push(cand);
        }
      }

      const rankOrder: Record<DedupeClassification, number> = {
        confident_duplicate: 4,
        possibly_related: 3,
        weak_resemblance: 2,
        no_match: 1,
      };
      evaluated.sort((a, b) => {
        if (rankOrder[b.classification] !== rankOrder[a.classification]) {
          return rankOrder[b.classification] - rankOrder[a.classification];
        }
        if (b.score !== a.score) return b.score - a.score;
        if (a.target_type !== b.target_type) {
          return a.target_type === 'task' ? -1 : 1;
        }
        return b.created_at.localeCompare(a.created_at);
      });

      const candidates = evaluated.slice(0, data.max_candidates);
      const topMatch = candidates[0] ?? null;
      const classification: DedupeClassification = topMatch?.classification ?? 'no_match';

      let appliedAction: DedupeAppliedDuplicateActionDTO | null = null;
      let nextDupTaskKey =
        subRow.duplicate_of_task_key === null || subRow.duplicate_of_task_key === undefined
          ? null
          : String(subRow.duplicate_of_task_key);
      let nextDupSubId =
        subRow.duplicate_of_submission_id === null || subRow.duplicate_of_submission_id === undefined
          ? null
          : String(subRow.duplicate_of_submission_id);
      let nextStatus = String(subRow.status) as SubmissionStatus;
      let nextTriageReceiptTag =
        subRow.triage_receipt_tag === null || subRow.triage_receipt_tag === undefined
          ? null
          : String(subRow.triage_receipt_tag);

      if (classification === 'confident_duplicate' && topMatch && data.auto_apply_duplicate) {
        if (topMatch.target_type === 'task' && topMatch.target_key) {
          nextDupTaskKey = topMatch.target_key;
        } else if (topMatch.target_type === 'submission') {
          nextDupSubId = topMatch.target_id;
        }

        appliedAction = applyDuplicateRecurrenceInTx(this.db, {
          projectId,
          dupSubRow: subRow,
          targetTaskKey: topMatch.target_type === 'task' ? topMatch.target_key : null,
          targetSubId: topMatch.target_type === 'submission' ? topMatch.target_id : null,
          actor,
          now,
          recordEventFn: (ev) => recordEvent(this.db, ev),
        });

        if (nextStatus === 'pending_review' || nextStatus === 'in_review') {
          captureOrUpdateTriageSnapshotInTx(this.db, subRow, now);
          nextStatus = 'duplicate';
        }
        const effectiveCat: TriageCategory =
          (subRow.triage_category as TriageCategory | null) ??
          (String(subRow.category) === 'bug'
            ? 'bug'
            : String(subRow.category) === 'feature'
              ? 'feature'
              : String(subRow.category) === 'question'
                ? 'question'
                : 'bug');
        nextTriageReceiptTag = formatTriageReceiptTag({
          triage_category: effectiveCat,
          duplicate_of_task_key: nextDupTaskKey,
          status: nextStatus,
        });
      }

      result = {
        submission_id: submissionId,
        classification,
        top_match: topMatch,
        candidates,
        extracted_signals: signals,
        time_window_hours: data.time_window_hours,
        recommended_action: recommendedActionForDedupe(classification),
        applied_duplicate_action: appliedAction,
        checked_at: now,
      };

      this.db
        .prepare(
          `UPDATE submissions SET
            status = ?,
            duplicate_of_task_key = ?,
            duplicate_of_submission_id = ?,
            triage_receipt_tag = ?,
            error_signature = ?,
            module_area = ?,
            trigger_path = ?,
            symptom_keywords_json = ?,
            dedupe_classification = ?,
            dedupe_result_json = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextStatus,
          nextDupTaskKey,
          nextDupSubId,
          nextTriageReceiptTag,
          signals.error_signature,
          signals.module_area,
          signals.trigger_path,
          JSON.stringify(signals.symptom_keywords),
          classification,
          JSON.stringify(result),
          now,
          submissionId,
        );

      recordEvent(this.db, {
        project_id: projectId,
        actor_role: actor.role,
        actor_name: actor.display_name ?? actor.name,
        actor_user_id: actor.user_id,
        event_type: 'submission_dedupe_checked',
        payload: {
          submission_id: submissionId,
          classification,
          top_match_key: topMatch?.target_key ?? topMatch?.target_id ?? null,
          top_score: topMatch?.score ?? 0,
          applied_duplicate: Boolean(appliedAction),
        },
        created_at: now,
      });
    });

    return result;
  }

  recordSubmissionReproAttempt(
    submissionId: string,
    input: unknown,
    actor: AuthActor,
  ): SubmissionDTO {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can record submission repro attempts',
    );
    const data = parseOrThrow(ReproAttemptInputSchema, input);
    assertNoSecrets(data, 'submission repro attempt');

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      const row = this.requireSubmissionRow(submissionId);
      const projectId = String(row.project_id);
      assertProjectAccess(actor, projectId);

      if (String(row.status) === 'withdrawn') {
        throw new HttpError(
          409,
          'SUBMISSION_WITHDRAWN',
          'Cannot record repro attempts on a withdrawn submission',
        );
      }

      const existingAttempts = parseJson<ReproAttemptDTO[]>(row.repro_attempts_json, []);
      const ind = evaluateReproAttemptIndependence(existingAttempts, data);
      if (!ind.independent) {
        throw new HttpError(422, 'REPRO_ATTEMPT_NOT_INDEPENDENT', ind.reason);
      }

      const recordedBy = data.recorded_by ?? (actor.display_name ?? actor.name);
      const newAttempt: ReproAttemptDTO = {
        attempt_no: existingAttempts.length + 1,
        run_label: data.run_label ?? null,
        environment: data.environment,
        steps: data.steps,
        expected: data.expected,
        observed: data.observed,
        divergence_point: data.divergence_point,
        state_cross_check: data.state_cross_check,
        evidence_refs: data.evidence_refs,
        reproduced: data.reproduced,
        independent_session_id: data.independent_session_id ?? null,
        recorded_by: recordedBy,
        recorded_at: now,
      };
      const nextAttempts = [...existingAttempts, newAttempt];
      const confirmedCount = countConfirmedIndependentReproAttempts(nextAttempts);

      const currentGate = (row.repro_gate ? String(row.repro_gate) : 'pending') as ReproGateState;
      let nextGate: ReproGateState = currentGate;
      if (currentGate !== 'verify_existing_fix' && currentGate !== 'owned_externally') {
        nextGate =
          confirmedCount >= REQUIRED_INDEPENDENT_REPRO_ATTEMPTS ? 'repro_confirmed' : 'reproducing';
      }

      this.db
        .prepare(
          `UPDATE submissions
           SET repro_attempts_json = ?, repro_gate = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(JSON.stringify(nextAttempts), nextGate, now, submissionId);

      recordEvent(this.db, {
        project_id: projectId,
        actor_role: actor.role,
        actor_name: recordedBy,
        actor_user_id: actor.user_id,
        event_type: 'submission_repro_attempt_recorded',
        payload: {
          submission_id: submissionId,
          attempt_no: newAttempt.attempt_no,
          reproduced: newAttempt.reproduced,
          confirmed_repro_count: confirmedCount,
          from_gate: currentGate,
          to_gate: nextGate,
        },
        created_at: now,
      });
    });

    return this.hydrateSubmissions([this.requireSubmissionRow(submissionId)])[0];
  }

  updateSubmissionReproGate(
    submissionId: string,
    input: unknown,
    actor: AuthActor,
  ): SubmissionDTO {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can update submission repro gate',
    );
    const data = parseOrThrow(UpdateReproGateSchema, input);
    assertNoSecrets(data, 'submission repro gate');

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      const row = this.requireSubmissionRow(submissionId);
      const projectId = String(row.project_id);
      assertProjectAccess(actor, projectId);

      if (String(row.status) === 'withdrawn') {
        throw new HttpError(
          409,
          'SUBMISSION_WITHDRAWN',
          'Cannot update repro gate on a withdrawn submission',
        );
      }

      const attempts = parseJson<ReproAttemptDTO[]>(row.repro_attempts_json, []);
      const currentGate = (row.repro_gate ? String(row.repro_gate) : 'pending') as ReproGateState;
      const currentCandidateFixRef =
        row.candidate_fix_ref === null || row.candidate_fix_ref === undefined
          ? null
          : String(row.candidate_fix_ref);
      const nextCandidateFixRef =
        data.candidate_fix_ref === undefined ? currentCandidateFixRef : data.candidate_fix_ref;
      const currentExternalOwner =
        row.external_owner === null || row.external_owner === undefined
          ? null
          : String(row.external_owner);
      const nextExternalOwner =
        data.external_owner === undefined ? currentExternalOwner : data.external_owner;

      const nextGate = resolveReproGateTransition({
        currentGate,
        requestedGate: data.repro_gate,
        currentCandidateFixRef,
        nextCandidateFixRef,
        candidateFixRefProvided: data.candidate_fix_ref !== undefined,
        currentExternalOwner,
        nextExternalOwner,
        externalOwnerProvided: data.external_owner !== undefined,
        attempts,
      });

      const nextRequireGate =
        data.require_repro_gate === undefined
          ? intToBool(row.require_repro_gate)
          : data.require_repro_gate;

      const actorName = actor.display_name ?? actor.name;
      const nextVerifyFixResult =
        data.verify_fix_result === undefined
          ? parseJson<VerifyExistingFixResult | null>(row.verify_fix_result_json, null)
          : data.verify_fix_result
            ? {
                ...data.verify_fix_result,
                verified_by: data.verify_fix_result.verified_by ?? actorName,
                verified_at: data.verify_fix_result.verified_at ?? now,
              }
            : null;

      this.db
        .prepare(
          `UPDATE submissions SET
            require_repro_gate = ?,
            repro_gate = ?,
            candidate_fix_ref = ?,
            external_owner = ?,
            verify_fix_result_json = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          boolToInt(nextRequireGate),
          nextGate,
          nextCandidateFixRef,
          nextExternalOwner,
          nextVerifyFixResult ? JSON.stringify(nextVerifyFixResult) : null,
          now,
          submissionId,
        );

      recordEvent(this.db, {
        project_id: projectId,
        actor_role: actor.role,
        actor_name: actorName,
        actor_user_id: actor.user_id,
        event_type: 'submission_repro_gate_updated',
        payload: {
          submission_id: submissionId,
          from_gate: currentGate,
          to_gate: nextGate,
          require_repro_gate: nextRequireGate,
          candidate_fix_ref: nextCandidateFixRef,
          external_owner: nextExternalOwner,
          note: data.note ?? null,
        },
        created_at: now,
      });
    });

    return this.hydrateSubmissions([this.requireSubmissionRow(submissionId)])[0];
  }

  compensateSubmission(
    submissionId: string,
    input: unknown,
    actor: AuthActor,
  ): CompensateSubmissionResponseDTO & { submission: SubmissionDTO } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can execute submission compensation rollback',
    );
    const data = parseOrThrow(CompensateSubmissionSchema, input);
    assertNoSecrets(data, 'submission compensation');

    const now = nowIso();
    const actorName = actor.display_name ?? actor.name;
    let canceledTaskKeys: string[] = [];
    let restoredStatus: SubmissionStatus = 'pending_review';

    withImmediateTransaction(this.db, () => {
      const subRow = this.requireSubmissionRow(submissionId);
      const projectId = String(subRow.project_id);
      assertProjectAccess(actor, projectId);

      const fromStatus = String(subRow.status) as SubmissionStatus;
      if (fromStatus === 'withdrawn') {
        throw new HttpError(
          409,
          'SUBMISSION_WITHDRAWN',
          'Cannot compensate a withdrawn submission',
        );
      }

      const snapshot = parseJson<SubmissionTriageSnapshot | null>(
        subRow.last_triage_snapshot_json,
        null,
      );
      const existingLinked = parseJson<string[]>(subRow.linked_task_keys_json, []);
      const prevLinked = new Set(
        (snapshot?.previous_linked_task_keys ?? []).map((k) => k.toUpperCase()),
      );

      // Determine which task keys to cancel in this compensation transaction
      let targetKeys: string[];
      if (data.task_keys !== undefined) {
        targetKeys = Array.from(
          new Set(data.task_keys.map((k) => k.trim().toUpperCase()).filter(Boolean)),
        );
      } else {
        const directTaskRows = this.db
          .prepare(
            "SELECT key FROM tasks WHERE project_id = ? AND source_submission_id = ? AND status != 'canceled'",
          )
          .all(projectId, submissionId) as Array<{ key: string }>;
        const candidateKeys = new Set<string>([
          ...(snapshot?.created_task_keys ?? []).map((k) => k.toUpperCase()),
          ...existingLinked.map((k) => k.toUpperCase()),
          ...directTaskRows.map((r) => String(r.key).toUpperCase()),
        ]);
        targetKeys = Array.from(candidateKeys).filter((k) => !prevLinked.has(k));
      }

      // Validate all target tasks BEFORE mutating any row to preserve strict atomicity
      const targetTaskRows: Row[] = [];
      for (const taskKey of targetKeys) {
        const taskRow = this.db
          .prepare('SELECT * FROM tasks WHERE project_id = ? AND UPPER(key) = UPPER(?)')
          .get(projectId, taskKey) as Row | undefined;
        if (!taskRow) {
          throw new HttpError(
            404,
            'TASK_NOT_FOUND',
            `Task "${taskKey}" not found in project "${projectId}"`,
          );
        }
        const linkedToSub =
          String(taskRow.source_submission_id ?? '') === submissionId ||
          existingLinked.some((k) => k.toUpperCase() === taskKey) ||
          (snapshot?.created_task_keys ?? []).some((k) => k.toUpperCase() === taskKey);
        if (!linkedToSub) {
          throw new HttpError(
            400,
            'COMPENSATE_TASK_MISMATCH',
            `Task "${taskKey}" is not associated with submission "${submissionId}"`,
          );
        }
        const tStatus = String(taskRow.status);
        if (taskRow.active_run_id !== null || tStatus === 'in_progress' || tStatus === 'done') {
          throw new HttpError(
            409,
            'COMPENSATE_TASK_ALREADY_ACTIVE',
            `Task "${taskKey}" is in status "${tStatus}" (active_run_id=${String(taskRow.active_run_id)}) and cannot be canceled via submission compensation`,
            { task_key: taskKey, status: tStatus },
          );
        }
        targetTaskRows.push(taskRow);
      }

      const cancelReason = data.channel_error
        ? `Compensated (${data.reason}; channel_error=${data.channel_error})`
        : `Compensated (${data.reason})`;

      canceledTaskKeys = [];
      for (const taskRow of targetTaskRows) {
        const tKey = String(taskRow.key);
        const tId = String(taskRow.id);
        this.db
          .prepare(
            `UPDATE tasks
             SET status = 'canceled', auto_dispatch = 0, source_submission_id = NULL,
                 blocked_reason = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(cancelReason, now, tId);

        canceledTaskKeys.push(tKey);

        recordEvent(this.db, {
          project_id: projectId,
          task_id: tId,
          task_key: tKey,
          actor_role: actor.role,
          actor_name: actorName,
          actor_user_id: actor.user_id,
          event_type: 'task_canceled_by_compensation',
          payload: {
            submission_id: submissionId,
            reason: data.reason,
            channel_error: data.channel_error ?? null,
          },
          created_at: now,
        });
      }

      const canceledSet = new Set(canceledTaskKeys.map((k) => k.toUpperCase()));
      const remainingLinkedKeys = (
        snapshot ? snapshot.previous_linked_task_keys : existingLinked
      ).filter((k) => !canceledSet.has(k.toUpperCase()));

      restoredStatus =
        data.rollback_status ??
        (snapshot &&
        (snapshot.previous_status === 'pending_review' || snapshot.previous_status === 'in_review')
          ? snapshot.previous_status
          : 'pending_review');

      const nextReviewNote = snapshot ? snapshot.previous_review_note : null;
      const nextTriageCat = snapshot
        ? snapshot.previous_triage_category
        : subRow.triage_category === null || subRow.triage_category === undefined
          ? null
          : String(subRow.triage_category);
      const nextTriageReceiptTag = snapshot ? snapshot.previous_triage_receipt_tag : null;
      const nextDupTaskKey = snapshot ? snapshot.previous_duplicate_of_task_key : null;
      const nextDupSubId = snapshot ? snapshot.previous_duplicate_of_submission_id : null;

      const history = parseJson<CompensationRecordDTO[]>(subRow.compensation_history_json, []);
      const compRecord: CompensationRecordDTO = {
        compensated_at: now,
        compensated_by: actorName,
        reason: data.reason,
        channel_error: data.channel_error ?? null,
        canceled_task_keys: canceledTaskKeys,
        from_status: fromStatus,
        to_status: restoredStatus,
      };
      const nextHistory = [...history, compRecord];

      // Note: source_coordinates_json & source_permalink are deliberately untouched (immutable)
      this.db
        .prepare(
          `UPDATE submissions SET
            status = ?,
            linked_task_keys_json = ?,
            review_note = ?,
            triage_category = ?,
            triage_receipt_tag = ?,
            duplicate_of_task_key = ?,
            duplicate_of_submission_id = ?,
            reviewed_at = CASE WHEN ? = 'pending_review' THEN NULL ELSE reviewed_at END,
            reviewed_by_role = CASE WHEN ? = 'pending_review' THEN NULL ELSE reviewed_by_role END,
            reviewed_by_name = CASE WHEN ? = 'pending_review' THEN NULL ELSE reviewed_by_name END,
            reviewed_by_user_id = CASE WHEN ? = 'pending_review' THEN NULL ELSE reviewed_by_user_id END,
            last_triage_snapshot_json = NULL,
            compensation_history_json = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          restoredStatus,
          JSON.stringify(remainingLinkedKeys),
          nextReviewNote,
          nextTriageCat,
          nextTriageReceiptTag,
          nextDupTaskKey,
          nextDupSubId,
          restoredStatus,
          restoredStatus,
          restoredStatus,
          restoredStatus,
          JSON.stringify(nextHistory),
          now,
          submissionId,
        );

      recordEvent(this.db, {
        project_id: projectId,
        actor_role: actor.role,
        actor_name: actorName,
        actor_user_id: actor.user_id,
        event_type: 'submission_compensated',
        payload: {
          submission_id: submissionId,
          from_status: fromStatus,
          to_status: restoredStatus,
          canceled_task_keys: canceledTaskKeys,
          reason: data.reason,
          channel_error: data.channel_error ?? null,
        },
        created_at: now,
      });
    });

    const submission = this.hydrateSubmissions([this.requireSubmissionRow(submissionId)])[0];
    return {
      compensated: true,
      submission_id: submissionId,
      canceled_task_keys: canceledTaskKeys,
      restored_status: restoredStatus,
      reason: data.reason,
      channel_error: data.channel_error ?? null,
      compensated_at: now,
      submission,
    };
  }

  saveSubmissionAttachment(
    submissionId: string,
    payload: {
      filename: string;
      mime_type: string;
      buffer: Buffer;
    },
    actor: AuthActor,
  ): SubmissionAttachmentDTO {
    assertRole(actor, ['admin', 'member', 'orchestrator'], 'Worker role cannot upload submission attachments');

    if (payload.buffer.byteLength === 0) {
      throw new HttpError(400, 'EMPTY_ATTACHMENT', 'Attachment file cannot be empty');
    }
    if (payload.buffer.byteLength > MAX_SUBMISSION_ATTACHMENT_BYTES) {
      throw new HttpError(
        413,
        'ATTACHMENT_TOO_LARGE',
        `Attachment exceeds maximum size of ${MAX_SUBMISSION_ATTACHMENT_BYTES} bytes (10MB)`,
      );
    }

    const row = this.requireSubmissionRow(submissionId);
    const projectId = String(row.project_id);
    assertProjectAccess(actor, projectId);

    if (actor.role !== 'admin' && !this.isSubmissionOwner(row, actor)) {
      throw new HttpError(
        403,
        'FORBIDDEN',
        'Only the submission owner or admin can upload attachments to this submission',
      );
    }
    if (String(row.status) !== 'pending_review') {
      throw new HttpError(
        409,
        'SUBMISSION_NOT_EDITABLE',
        `Cannot attach files to submission in status "${String(row.status)}"`,
      );
    }

    const safeName = sanitizeFilename(payload.filename);
    assertNoSecrets(safeName, 'attachment filename');

    const ext = path.extname(safeName).toLowerCase();
    const rawMime = (payload.mime_type || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const isAllowedImage =
      ALLOWED_SUBMISSION_IMAGE_EXTS.has(ext) &&
      (ALLOWED_SUBMISSION_IMAGE_MIMES.has(rawMime) || rawMime === 'application/octet-stream');
    const isAllowedText =
      ALLOWED_SUBMISSION_TEXT_EXTS.has(ext) &&
      (ALLOWED_SUBMISSION_TEXT_MIMES.has(rawMime) ||
        rawMime.startsWith('text/') ||
        rawMime === 'application/octet-stream');

    if (!isAllowedImage && !isAllowedText) {
      throw new HttpError(
        415,
        'UNSUPPORTED_ATTACHMENT_TYPE',
        `Unsupported attachment type (${ext || 'no extension'} / ${rawMime}). Allowed: images (.png/.jpg/.jpeg/.webp/.gif/.bmp) and logs/text (.log/.txt/.md/.json/.csv/.xml/.yaml/.har/.crash/.ips/.trace).`,
      );
    }

    // Secret scanning for text/log attachments
    if (isAllowedText) {
      const textContent = payload.buffer.toString('utf8');
      assertNoSecrets(textContent, 'submission attachment');
    }

    const resolvedMime =
      rawMime !== 'application/octet-stream'
        ? rawMime
        : ext === '.png'
          ? 'image/png'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.webp'
              ? 'image/webp'
              : ext === '.gif'
                ? 'image/gif'
                : ext === '.bmp'
                  ? 'image/bmp'
                  : ext === '.json'
                    ? 'application/json'
                    : ext === '.md'
                      ? 'text/markdown'
                      : 'text/plain';

    const id = crypto.randomUUID();
    const sha256 = crypto.createHash('sha256').update(payload.buffer).digest('hex');
    const rootDir = path.resolve(this.artifactsDir);
    const targetDir = path.resolve(rootDir, 'submissions', projectId, submissionId);
    const targetPath = path.resolve(targetDir, `${id}-${safeName}`);
    if (!targetPath.startsWith(`${rootDir}${path.sep}`)) {
      throw new HttpError(400, 'INVALID_PATH', 'Resolved attachment path escapes storage root');
    }

    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(targetPath, payload.buffer);

    const now = nowIso();
    const relativePath = path.relative(rootDir, targetPath);

    this.db
      .prepare(
        `INSERT INTO submission_attachments
          (id, submission_id, project_id, filename, storage_path, mime_type, size_bytes, sha256, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        submissionId,
        projectId,
        safeName,
        relativePath,
        resolvedMime,
        payload.buffer.byteLength,
        sha256,
        now,
      );

    this.db
      .prepare('UPDATE submissions SET updated_at = ? WHERE id = ?')
      .run(now, submissionId);

    recordEvent(this.db, {
      project_id: projectId,
      actor_role: actor.role,
      actor_name: actor.display_name ?? actor.name,
      actor_user_id: actor.user_id,
      event_type: 'submission_attachment_uploaded',
      payload: {
        submission_id: submissionId,
        attachment_id: id,
        filename: safeName,
        size_bytes: payload.buffer.byteLength,
        sha256,
      },
      created_at: now,
    });

    const attRow = this.db
      .prepare('SELECT * FROM submission_attachments WHERE id = ?')
      .get(id) as Row;
    return toSubmissionAttachmentDTO(attRow);
  }

  deleteSubmissionAttachment(
    submissionId: string,
    attachmentId: string,
    actor: AuthActor,
  ): { deleted: true; id: string } {
    assertRole(actor, ['admin', 'member', 'orchestrator']);
    const subRow = this.requireSubmissionRow(submissionId);
    const projectId = String(subRow.project_id);
    assertProjectAccess(actor, projectId);

    if (actor.role !== 'admin' && !this.isSubmissionOwner(subRow, actor)) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the submission owner or admin can remove attachments');
    }
    if (String(subRow.status) !== 'pending_review') {
      throw new HttpError(
        409,
        'SUBMISSION_NOT_EDITABLE',
        `Cannot remove attachments in status "${String(subRow.status)}"`,
      );
    }

    const attRow = this.db
      .prepare('SELECT * FROM submission_attachments WHERE id = ? AND submission_id = ?')
      .get(attachmentId, submissionId) as Row | undefined;
    if (!attRow) {
      throw new HttpError(404, 'ATTACHMENT_NOT_FOUND', `Attachment "${attachmentId}" not found`);
    }

    this.db.prepare('DELETE FROM submission_attachments WHERE id = ?').run(attachmentId);

    const rootDir = path.resolve(this.artifactsDir);
    const absPath = path.resolve(rootDir, String(attRow.storage_path));
    if (absPath.startsWith(`${rootDir}${path.sep}`)) {
      try {
        fs.unlinkSync(absPath);
      } catch {
        // best-effort file cleanup
      }
    }

    return { deleted: true, id: attachmentId };
  }

  readSubmissionAttachmentBuffer(
    attachmentId: string,
    actor: AuthActor,
  ): { meta: SubmissionAttachmentDTO; buffer: Buffer } {
    assertRole(
      actor,
      ['admin', 'member', 'orchestrator'],
      'Worker role is not permitted to download submission attachments',
    );
    const row = this.db
      .prepare('SELECT * FROM submission_attachments WHERE id = ?')
      .get(attachmentId) as Row | undefined;
    if (!row) {
      throw new HttpError(404, 'ATTACHMENT_NOT_FOUND', `Attachment "${attachmentId}" not found`);
    }
    const meta = toSubmissionAttachmentDTO(row);
    assertProjectAccess(actor, meta.project_id);

    const rootDir = path.resolve(this.artifactsDir);
    const absPath = path.resolve(rootDir, String(row.storage_path));
    if (!absPath.startsWith(`${rootDir}${path.sep}`)) {
      throw new HttpError(400, 'INVALID_PATH', 'Stored attachment path is invalid');
    }
    if (!fs.existsSync(absPath)) {
      throw new HttpError(404, 'ATTACHMENT_FILE_MISSING', 'Attachment file missing on disk');
    }
    const buffer = fs.readFileSync(absPath);
    return { meta, buffer };
  }
}

/**
 * Transitions active runs whose lease has expired into `status = 'stale'`
 * while intentionally keeping `tasks.active_run_id` set so no second worker
 * can double-claim until `recover_stale_run` explicitly clears the lock.
 */
export function markStaleRuns(db: Db): string[] {
  const now = nowIso();
  const expiredIds: string[] = [];

  withImmediateTransaction(db, () => {
    const placeholders = ACTIVE_RUN_STATUSES.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT *
         FROM agent_runs
         WHERE status IN (${placeholders}) AND lease_expires_at < ?`,
      )
      .all(...ACTIVE_RUN_STATUSES, now) as Row[];

    const updateStmt = db.prepare("UPDATE agent_runs SET status = 'stale' WHERE id = ?");
    for (const r of rows) {
      const id = String(r.id);
      const projectId = String(r.project_id);
      const taskId = String(r.task_id);
      updateStmt.run(id);
      expiredIds.push(id);

      const existingHandoff = db
        .prepare('SELECT id FROM run_failure_handoffs WHERE run_id = ?')
        .get(id);
      if (!existingHandoff) {
        const taskRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as Row | undefined;
        const projRow = db
          .prepare('SELECT max_retries FROM projects WHERE id = ?')
          .get(projectId) as { max_retries?: number } | undefined;
        if (taskRow) {
          const noteSuffix = r.phase_note ? `; last_note=${String(r.phase_note)}` : '';
          upsertFailureHandoffInTx(db, {
            runRow: r,
            taskRow,
            projectMaxRetries: Number(projRow?.max_retries ?? 2),
            trigger: 'stale_detected',
            errorText: `Run lease expired in status "${String(r.status)}" without structured report (lease_expires_at=${String(r.lease_expires_at)})${noteSuffix}`,
            noHandoff: true,
            now,
            actorRole: 'system',
            actorName: 'stale-sweeper',
          });
        }
      }

      recordEvent(db, {
        project_id: projectId,
        task_id: taskId,
        task_key: String(r.task_key),
        run_id: id,
        actor_role: 'system',
        actor_name: 'stale-sweeper',
        event_type: 'run_stale_detected',
        payload: {
          previous_status: String(r.status),
          lease_expires_at: String(r.lease_expires_at),
        },
        created_at: now,
      });
    }
  });

  return expiredIds;
}
