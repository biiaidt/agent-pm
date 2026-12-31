import { z } from 'zod';
import type { SnapshotAndonDTO } from './andon.js';
import type { FailureHandoffDTO, FailureHandoffSummaryDTO } from './failure-handoff.js';
import {
  MeasurementClaimSchema,
  MeasurementSpecSchema,
  type MeasurementCheckDTO,
  type MeasurementSpec,
} from './measurements.js';
import type { RedactionReason } from './redaction.js';
import {
  AuditorEvidenceSummarySchema,
  ImpactScopeCoverageSchema,
  ProjectAuditPolicyInputSchema,
  VerificationTierSchema,
  type AuditorEvidenceSummary,
  type AuditorVerificationResult,
  type HostScreenshotCheckResult,
  type ImpactScopeCoverage,
  type ImpactScopeCoverageCheckResult,
  type ProjectAuditPolicy,
  type VerificationGateResult,
  type VerificationTier,
} from './verification.js';
import {
  DedupeClassificationSchema,
  ReproAttemptInputSchema,
  ReproGateStateSchema,
  SourceCoordinatesSchema,
  TriageCategorySchema,
  VerifyExistingFixResultSchema,
  type CompensationRecordDTO,
  type DedupeCheckResultDTO,
  type DedupeClassification,
  type ReproAttemptDTO,
  type ReproGateState,
  type SourceCoordinates,
  type TriageCategory,
  type VerifyExistingFixResult,
} from './submission-triage.js';
import type {
  ActiveTestRunSnapshotDTO,
  BlockedTestRunSnapshotDTO,
  TestExecutionStatus,
  UnlinkedFailedExecutionSnapshotDTO,
  WaitingHumanExecutionDTO,
} from './test-hub.js';
import type {
  WorkflowPipelineCountsDTO,
  WorkflowPipelineSnapshotDTO,
} from './workflow-pipeline.js';
import type { SkillDistillationSnapshotDTO } from './skill-distillation.js';
import {
  KNOWLEDGE_ONE_LINER_MAX_CHARS,
  KnowledgeAppliesToSchema,
  KnowledgeKindSchema,
  KnowledgePrioritySchema,
  KnowledgeSlugSchema,
  KnowledgeStatusSchema,
  type KnowledgeAppliesTo,
  type KnowledgeKind,
  type KnowledgeStatus,
} from './knowledge.js';

// --- Enums ---

export const RoleSchema = z.enum(['admin', 'orchestrator', 'worker']);
export type Role = z.infer<typeof RoleSchema>;

export const UserRoleSchema = z.enum(['admin', 'member']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const ActorRoleSchema = z.enum(['admin', 'member', 'orchestrator', 'worker']);
export type ActorRole = z.infer<typeof ActorRoleSchema>;

export const TaskTypeSchema = z.enum(['feature', 'improvement', 'bug', 'chore']);
export type TaskType = z.infer<typeof TaskTypeSchema>;

export const TaskStatusSchema = z.enum([
  'draft',
  'ready',
  'in_progress',
  'in_audit',
  'done',
  'blocked',
  'canceled',
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const HumanVerificationSchema = z.enum([
  'none',
  'pending',
  'verified',
  'issue_reported',
]);
export type HumanVerification = z.infer<typeof HumanVerificationSchema>;

export const SnapshotDetailLevelSchema = z.enum(['summary', 'full']);
export type SnapshotDetailLevel = z.infer<typeof SnapshotDetailLevelSchema>;

export const RunStatusSchema = z.enum([
  'claimed',
  'coding',
  'building',
  'testing',
  'submitted',
  'audit_passed',
  'audit_retry',
  'rejected_fabrication',
  'stale',
  'aborted',
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const RunPhaseSchema = z.enum(['claimed', 'coding', 'building', 'testing']);
export type RunPhase = z.infer<typeof RunPhaseSchema>;

export const ContextCategorySchema = z.enum([
  'architecture',
  'requirements',
  'repo_map',
  'testing',
  'redlines',
  'other',
]);
export type ContextCategory = z.infer<typeof ContextCategorySchema>;

export const ArtifactKindSchema = z.enum([
  'build_log',
  'test_log',
  'screenshot',
  'diff_stat',
  'transcript_excerpt',
  'other',
]);
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

export const UploadRunArtifactSchema = z
  .object({
    kind: ArtifactKindSchema.default('other'),
    filename: z.string().trim().min(1).max(200),
    mime_type: z.string().trim().max(120).optional(),
    content_text: z.string().optional(),
    content_base64: z.string().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    const hasText = data.content_text !== undefined;
    const hasBase64 = data.content_base64 !== undefined;
    if (hasText && hasBase64) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content_base64'],
        message: 'Provide exactly one of "content_text" or "content_base64", not both',
      });
    } else if (!hasText && !hasBase64) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content_text'],
        message: 'Either "content_text" or "content_base64" is required',
      });
    }
  });
export type UploadRunArtifactInput = z.infer<typeof UploadRunArtifactSchema>;

export const SubmissionCategorySchema = z.enum([
  'bug',
  'feature',
  'improvement',
  'question',
]);
export type SubmissionCategory = z.infer<typeof SubmissionCategorySchema>;

export const SubmissionStatusSchema = z.enum([
  'pending_review',
  'in_review',
  'approved',
  'rejected',
  'already_resolved',
  'duplicate',
  'withdrawn',
]);
export type SubmissionStatus = z.infer<typeof SubmissionStatusSchema>;

export const ReviewableSubmissionStatusSchema = z.enum([
  'pending_review',
  'in_review',
  'approved',
  'rejected',
  'already_resolved',
  'duplicate',
]);
export type ReviewableSubmissionStatus = z.infer<typeof ReviewableSubmissionStatusSchema>;

// --- Project & Context ---

export const RepoMappingSchema = z.object({
  name: z.string().min(1).max(120),
  role: z.string().min(1).max(200),
  default_branch: z.string().min(1).max(80).default('main'),
  paths: z
    .object({
      macos: z.string().optional(),
      windows: z.string().optional(),
      linux: z.string().optional(),
    })
    .default({}),
  build_cmd: z.string().optional(),
  test_cmd: z.string().optional(),
});
export type RepoMapping = z.infer<typeof RepoMappingSchema>;

export const ProjectIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,48}$/, 'project id must match ^[a-z0-9][a-z0-9-]{1,48}$');

export const KeyPrefixSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{1,5}$/, 'key_prefix must match ^[A-Z][A-Z0-9]{1,5}$');

export const CreateProjectSchema = z.object({
  id: ProjectIdSchema,
  key_prefix: KeyPrefixSchema,
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
  repos: z.array(RepoMappingSchema).default([]),
  redlines: z.array(z.string().min(1).max(500)).default([]),
  max_concurrency: z.number().int().min(1).max(16).default(1),
  default_lease_minutes: z.number().int().min(5).max(240).default(30),
  max_retries: z.number().int().min(0).max(10).default(2),
  audit_policy: ProjectAuditPolicyInputSchema.optional(),
});
export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;

export const UpdateProjectSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  repos: z.array(RepoMappingSchema).optional(),
  redlines: z.array(z.string().min(1).max(500)).optional(),
  max_concurrency: z.number().int().min(1).max(16).optional(),
  default_lease_minutes: z.number().int().min(5).max(240).optional(),
  max_retries: z.number().int().min(0).max(10).optional(),
  audit_policy: ProjectAuditPolicyInputSchema.optional(),
});
export type UpdateProjectInput = z.infer<typeof UpdateProjectSchema>;

export const UpsertContextBlockSchema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-_]{0,63}$/, 'slug must match ^[a-z0-9][a-z0-9-_]{0,63}$'),
  title: z.string().min(1).max(160),
  category: ContextCategorySchema.default('other'),
  summary: z.string().min(1).max(500),
  content: z.string().min(1).max(200000),
  tags: z.array(z.string().min(1).max(40)).default([]),
  kind: KnowledgeKindSchema.optional(),
  status: KnowledgeStatusSchema.optional(),
  priority: KnowledgePrioritySchema.optional(),
  applies_to: KnowledgeAppliesToSchema.optional(),
  one_liner: z.string().trim().min(1).max(KNOWLEDGE_ONE_LINER_MAX_CHARS).optional(),
  source_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  superseded_by: KnowledgeSlugSchema.nullable().optional(),
});
export type UpsertContextBlockInput = z.infer<typeof UpsertContextBlockSchema>;

// --- Tasks ---

export const AcceptanceCriterionSchema = z.object({
  id: z.string().min(1).max(40),
  text: z.string().min(1).max(1000),
});
export type AcceptanceCriterion = z.infer<typeof AcceptanceCriterionSchema>;

export const CreateTaskSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(50000).default(''),
  type: TaskTypeSchema.default('feature'),
  priority: z.number().int().min(0).max(3).default(2),
  status: z.enum(['draft', 'ready', 'blocked']).default('ready'),
  auto_dispatch: z.boolean().default(true),
  acceptance_criteria: z.array(AcceptanceCriterionSchema).default([]),
  measurements_spec: z.array(MeasurementSpecSchema).default([]),
  required_capabilities: z.array(z.string().min(1).max(60)).default([]),
  target_repos: z.array(z.string().min(1).max(120)).default([]),
  blocked_by: z.array(z.string().min(1).max(40)).default([]),
  related_to: z.array(z.string().min(1).max(40)).default([]),
  max_retries: z.number().int().min(0).max(10).optional(),
  source_submission_id: z.string().trim().min(1).max(80).optional(),
  reporter_name: z.string().trim().min(1).max(120).optional(),
  source_test_run_id: z.string().trim().min(1).max(120).optional(),
  source_test_execution_id: z.string().trim().min(1).max(120).optional(),
  source_test_case_key: z.string().trim().min(1).max(80).optional(),
  /**
   * When false (default), creating a task for a `source_test_execution_id` that already has a
   * non-canceled linked fix ticket is rejected with 409 `DUPLICATE_TEST_FIX_TASK`.
   */
  allow_duplicate_test_ticket: z.boolean().default(false),
});
export type CreateTaskInput = z.infer<typeof CreateTaskSchema>;

export const UpdateTaskSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(50000).optional(),
  type: TaskTypeSchema.optional(),
  priority: z.number().int().min(0).max(3).optional(),
  status: TaskStatusSchema.optional(),
  auto_dispatch: z.boolean().optional(),
  acceptance_criteria: z.array(AcceptanceCriterionSchema).optional(),
  measurements_spec: z.array(MeasurementSpecSchema).optional(),
  required_capabilities: z.array(z.string().min(1).max(60)).optional(),
  target_repos: z.array(z.string().min(1).max(120)).optional(),
  blocked_by: z.array(z.string().min(1).max(40)).optional(),
  related_to: z.array(z.string().min(1).max(40)).optional(),
  max_retries: z.number().int().min(0).max(10).nullable().optional(),
  blocked_reason: z.string().max(2000).nullable().optional(),
});
export type UpdateTaskInput = z.infer<typeof UpdateTaskSchema>;

// --- Agent Runs ---

export const ClaimTaskSchema = z.object({
  host: z.string().min(1).max(120),
  agent_name: z.string().min(1).max(120),
  conversation_id: z.string().min(1).max(200),
  branch: z.string().max(200).optional(),
  workspace_path: z.string().max(500).optional(),
  model: z.string().max(120).optional(),
  lease_minutes: z.number().int().min(1).max(240).optional(),
});
export type ClaimTaskInput = z.infer<typeof ClaimTaskSchema>;

export const HeartbeatRunSchema = z.object({
  phase: RunPhaseSchema,
  note: z.string().max(1000).optional(),
  extend_minutes: z.number().int().min(1).max(240).optional(),
});
export type HeartbeatRunInput = z.infer<typeof HeartbeatRunSchema>;

export const RecoverStaleRunSchema = z.object({
  next_task_status: z.enum(['ready', 'blocked']),
  reason: z.string().min(1).max(1000),
  error_detail: z.string().max(10000).optional(),
  duration_ms: z.number().int().min(0).optional(),
  max_duration_ms: z.number().int().min(1).optional(),
  exit_code: z.number().int().optional(),
});
export type RecoverStaleRunInput = z.infer<typeof RecoverStaleRunSchema>;

export const AbortRunSchema = z.object({
  reason: z.string().trim().min(1).max(1000),
  next_task_status: z.enum(['ready', 'blocked']).optional(),
  error_detail: z.string().max(10000).optional(),
  duration_ms: z.number().int().min(0).optional(),
  max_duration_ms: z.number().int().min(1).optional(),
  exit_code: z.number().int().optional(),
});
export type AbortRunInput = z.infer<typeof AbortRunSchema>;

// --- Human Real-Device Feedback ---

export const TaskFeedbackSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('verified'),
    note: z.string().max(2000).optional(),
  }),
  z.object({
    action: z.literal('reopen'),
    feedback: z.string().min(1).max(10000),
    priority: z.number().int().min(0).max(3).optional(),
  }),
  z.object({
    action: z.literal('file_bug'),
    title: z.string().min(1).max(200),
    feedback: z.string().min(1).max(10000),
    priority: z.number().int().min(0).max(3).optional(),
    required_capabilities: z.array(z.string().min(1).max(60)).optional(),
    target_repos: z.array(z.string().min(1).max(120)).optional(),
  }),
]);
export type TaskFeedbackInput = z.infer<typeof TaskFeedbackSchema>;

// --- Strict Worker Run Report ---

export const RequirementMatrixItemSchema = z.object({
  criterion_id: z.string().min(1).max(60),
  criterion_text: z.string().min(1).max(1000),
  status: z.enum(['met', 'partial', 'unmet', 'blocked_manual']),
  test_case: z.string().min(1).max(1000),
  result: z.string().min(1).max(2000),
  evidence_refs: z.array(z.string()).default([]),
});
export type RequirementMatrixItem = z.infer<typeof RequirementMatrixItemSchema>;

export const ImplementationDiffSchema = z.object({
  kind: z.enum(['gap', 'deviation', 'assumption']),
  summary: z.string().min(1).max(1000),
  reason: z.string().min(1).max(2000),
  impact: z.string().min(1).max(1000),
});
export type ImplementationDiff = z.infer<typeof ImplementationDiffSchema>;

export const BuildResultSchema = z.object({
  repo: z.string().min(1).max(120),
  branch: z.string().max(200).optional(),
  commit_sha: z.string().max(80).optional(),
  command: z.string().min(1).max(1000),
  exit_code: z.number().int(),
  duration_ms: z.number().int().min(0).optional(),
  notes: z.string().max(2000).optional(),
});
export type BuildResult = z.infer<typeof BuildResultSchema>;

export const TestResultSchema = z.object({
  level: z.enum(['L1_unit', 'L2_runtime', 'L3_manual_required']),
  name: z.string().min(1).max(200),
  command: z.string().max(1000).optional(),
  exit_code: z.number().int().optional(),
  passed_count: z.number().int().min(0).optional(),
  failed_count: z.number().int().min(0).optional(),
  summary: z.string().min(1).max(3000),
  evidence_refs: z.array(z.string()).default([]),
  manual_steps: z.array(z.string()).default([]),
});
export type TestResult = z.infer<typeof TestResultSchema>;

export const RepoDiffSummarySchema = z.object({
  repo: z.string().min(1).max(120),
  files_changed: z.number().int().min(0),
  insertions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  changed_files: z.array(z.string()),
  touched_existing_tests: z.boolean(),
});
export type RepoDiffSummary = z.infer<typeof RepoDiffSummarySchema>;

export const SubmitRunReportSchema = z
  .object({
    summary: z.string().trim().min(10).max(5000),
    conversation_id: z.string().min(1).max(200),
    requirement_matrix: z.array(RequirementMatrixItemSchema).min(1),
    implementation_diffs: z.array(ImplementationDiffSchema),
    no_diff_confirmed: z.boolean(),
    build_results: z.array(BuildResultSchema).min(1),
    test_results: z.array(TestResultSchema).min(1),
    diff_summary: z.object({
      repos: z.array(RepoDiffSummarySchema),
    }),
    device_test_checklist: z.array(z.string()).default([]),
    measurements_claims: z.array(MeasurementClaimSchema).default([]),
    verification_tier: VerificationTierSchema.optional(),
    verification_notes: z.string().max(5000).optional(),
    impact_scope_coverage: ImpactScopeCoverageSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.implementation_diffs.length === 0 && !data.no_diff_confirmed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['no_diff_confirmed'],
        message: 'Either provide implementation_diffs entries or set no_diff_confirmed to true',
      });
    }
  });
export type SubmitRunReportInput = z.infer<typeof SubmitRunReportSchema>;

// --- Orchestrator 3-Axis Audit ---

export const SubmitAuditVerdictSchema = z
  .object({
    auditor_conversation_id: z.string().max(200).optional(),
    rationality: z.object({
      status: z.enum(['pass', 'warn', 'fail']),
      notes: z.string().min(1).max(5000),
    }),
    completeness: z.object({
      status: z.enum(['pass', 'warn', 'fail']),
      missing_items: z.array(z.string()).default([]),
      notes: z.string().min(1).max(5000),
    }),
    authenticity: z.object({
      status: z.enum(['verified', 'suspicious', 'fabricated']),
      transcript_checked: z.boolean(),
      evidence_checked: z.boolean(),
      notes: z.string().min(1).max(5000),
    }),
    decision: z.enum(['pass', 'retry', 'reject_fabrication', 'block']),
    retry_instructions: z.string().max(5000).optional(),
    verification_tier: VerificationTierSchema.optional(),
    auditor_evidence_summary: AuditorEvidenceSummarySchema.optional(),
    summary: z.string().min(1).max(5000),
  })
  .superRefine((data, ctx) => {
    if (data.decision === 'pass') {
      if (data.authenticity.status !== 'verified') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['decision'],
          message: 'decision "pass" requires authenticity.status === "verified"',
        });
      }
      if (data.rationality.status === 'fail') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['decision'],
          message: 'decision "pass" is forbidden when rationality.status === "fail"',
        });
      }
      if (data.completeness.status === 'fail') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['decision'],
          message: 'decision "pass" is forbidden when completeness.status === "fail"',
        });
      }
    }
    if (data.decision === 'reject_fabrication' && data.authenticity.status === 'verified') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['authenticity', 'status'],
        message: 'decision "reject_fabrication" requires authenticity.status !== "verified"',
      });
    }
    if (data.decision === 'retry' && (!data.retry_instructions || data.retry_instructions.trim().length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['retry_instructions'],
        message: 'retry_instructions is required when decision === "retry"',
      });
    }
  });
export type SubmitAuditVerdictInput = z.infer<typeof SubmitAuditVerdictSchema>;

// --- Tokens & Auth ---

export const CreateTokenSchema = z.object({
  name: z.string().min(1).max(100),
  role: RoleSchema,
  project_ids: z.array(z.string().min(1).max(60)).min(1).default(['*']),
});
export type CreateTokenInput = z.infer<typeof CreateTokenSchema>;

export const LoginSchema = z.object({
  username: z.string().trim().min(1).max(64).optional(),
  password: z.string().min(1).max(500),
});
export type LoginInput = z.infer<typeof LoginSchema>;

export const UsernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9._-]{1,31}$/,
    'username must be 2-32 chars, starting with a lowercase letter or digit, containing only a-z, 0-9, ., _, -',
  );

export const CreateUserSchema = z.object({
  username: UsernameSchema,
  display_name: z.string().trim().min(1).max(80),
  role: UserRoleSchema.default('member'),
  project_ids: z.array(z.string().min(1).max(60)).default([]),
  password: z.string().min(6).max(200).optional(),
  generate_password: z.boolean().optional(),
});
export type CreateUserInput = z.infer<typeof CreateUserSchema>;

export const UpdateUserSchema = z.object({
  display_name: z.string().trim().min(1).max(80).optional(),
  role: UserRoleSchema.optional(),
  project_ids: z.array(z.string().min(1).max(60)).optional(),
});
export type UpdateUserInput = z.infer<typeof UpdateUserSchema>;

export const ResetUserPasswordSchema = z.object({
  new_password: z.string().min(6).max(200).optional(),
  generate_password: z.boolean().optional(),
});
export type ResetUserPasswordInput = z.infer<typeof ResetUserPasswordSchema>;

export const ChangePasswordSchema = z.object({
  current_password: z.string().min(1).max(500),
  new_password: z.string().min(6).max(200),
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>;

// --- Submissions (Problem Inbox) ---

export const CreateSubmissionSchema = z.object({
  project_id: z.string().trim().min(1).max(60).optional(),
  title: z.string().trim().min(1).max(200),
  category: SubmissionCategorySchema.default('bug'),
  description: z.string().max(50000).default(''),
  source_coordinates: SourceCoordinatesSchema.optional(),
  triage_category: TriageCategorySchema.optional(),
  error_signature: z.string().trim().max(500).optional(),
  module_area: z.string().trim().max(200).optional(),
  trigger_path: z.string().trim().max(500).optional(),
  symptom_keywords: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  require_repro_gate: z.boolean().optional(),
  candidate_fix_ref: z.string().trim().min(1).max(500).optional(),
  external_owner: z.string().trim().min(1).max(200).optional(),
});
export type CreateSubmissionInput = z.infer<typeof CreateSubmissionSchema>;

export const UpdateSubmissionSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  category: SubmissionCategorySchema.optional(),
  description: z.string().max(50000).optional(),
  triage_category: TriageCategorySchema.nullable().optional(),
  error_signature: z.string().trim().max(500).nullable().optional(),
  module_area: z.string().trim().max(200).nullable().optional(),
  trigger_path: z.string().trim().max(500).nullable().optional(),
  symptom_keywords: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  require_repro_gate: z.boolean().optional(),
});
export type UpdateSubmissionInput = z.infer<typeof UpdateSubmissionSchema>;

export const ReviewSubmissionSchema = z
  .object({
    status: ReviewableSubmissionStatusSchema,
    review_note: z.string().max(10000).nullable().optional(),
    linked_task_keys: z.array(z.string().trim().min(1).max(40)).optional(),
    duplicate_of_task_key: z.string().trim().min(1).max(40).nullable().optional(),
    duplicate_of_submission_id: z.string().trim().min(1).max(80).nullable().optional(),
    reviewer_name: z.string().trim().min(1).max(120).optional(),
    triage_category: TriageCategorySchema.nullable().optional(),
    triage_receipt_tag: z.string().trim().max(240).nullable().optional(),
    dedupe_classification: DedupeClassificationSchema.nullable().optional(),
    error_signature: z.string().trim().max(500).nullable().optional(),
    module_area: z.string().trim().max(200).nullable().optional(),
    trigger_path: z.string().trim().max(500).nullable().optional(),
    symptom_keywords: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    require_repro_gate: z.boolean().optional(),
    repro_gate: ReproGateStateSchema.optional(),
    candidate_fix_ref: z.string().trim().min(1).max(500).nullable().optional(),
    external_owner: z.string().trim().min(1).max(200).nullable().optional(),
    verify_fix_result: VerifyExistingFixResultSchema.nullable().optional(),
    repro_attempt: ReproAttemptInputSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.status === 'rejected' &&
      (!data.review_note || data.review_note.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['review_note'],
        message: 'review_note is required when status is "rejected"',
      });
    }
  });
export type ReviewSubmissionInput = z.infer<typeof ReviewSubmissionSchema>;

// --- Response Entity Types ---

export interface ProjectDTO {
  id: string;
  key_prefix: string;
  name: string;
  description: string;
  repos: RepoMapping[];
  redlines: string[];
  max_concurrency: number;
  default_lease_minutes: number;
  max_retries: number;
  next_task_seq: number;
  audit_policy: ProjectAuditPolicy;
  created_at: string;
  updated_at: string;
}

export interface ContextIndexItemDTO {
  id: string;
  project_id: string;
  slug: string;
  title: string;
  kind: KnowledgeKind;
  category: ContextCategory;
  priority: number;
  summary: string;
  tags: string[];
  version: number;
  updated_at: string;
}

export interface ContextBlockDTO extends ContextIndexItemDTO {
  status: KnowledgeStatus;
  one_liner: string;
  applies_to: KnowledgeAppliesTo;
  source_task_keys: string[];
  superseded_by: string | null;
  verified_at: string | null;
  content: string;
  snippet?: string;
  content_chars?: number;
  matched_fields?: string[];
  score?: number;
  created_at: string;
}

export interface TaskDTO {
  id: string;
  key: string;
  project_id: string;
  seq: number;
  title: string;
  description: string;
  type: TaskType;
  priority: number;
  status: TaskStatus;
  auto_dispatch: boolean;
  human_verification: HumanVerification;
  human_feedback_note: string | null;
  acceptance_criteria: AcceptanceCriterion[];
  measurements_spec: MeasurementSpec[];
  required_capabilities: string[];
  target_repos: string[];
  blocked_by: string[];
  related_to: string[];
  active_run_id: string | null;
  retry_count: number;
  max_retries: number | null;
  blocked_reason: string | null;
  created_by_user_id: string | null;
  created_by_name: string | null;
  created_by_deleted: boolean;
  source_submission_id: string | null;
  source_test_run_id: string | null;
  source_test_execution_id: string | null;
  source_test_case_key: string | null;
  reporter_user_id: string | null;
  reporter_name: string | null;
  reporter_deleted: boolean;
  recurrence_count: number;
  source_links: string[];
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  latest_failure_handoff?: FailureHandoffSummaryDTO;
}

export interface SubmissionAttachmentDTO {
  id: string;
  submission_id: string;
  project_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  download_url: string;
  created_at: string;
}

export interface SubmissionDTO {
  id: string;
  project_id: string;
  title: string;
  category: SubmissionCategory;
  description: string;
  status: SubmissionStatus;
  submitted_by_user_id: string | null;
  submitted_by_name: string;
  submitted_by_deleted: boolean;
  reviewed_by_role: string | null;
  reviewed_by_name: string | null;
  reviewed_by_user_id: string | null;
  reviewed_by_deleted: boolean;
  reviewed_at: string | null;
  review_note: string | null;
  linked_task_keys: string[];
  duplicate_of_task_key: string | null;
  duplicate_of_submission_id: string | null;
  source_coordinates: SourceCoordinates | null;
  triage_category: TriageCategory | null;
  triage_receipt_tag: string | null;
  error_signature: string | null;
  module_area: string | null;
  trigger_path: string | null;
  symptom_keywords: string[];
  dedupe_classification: DedupeClassification | null;
  dedupe_result: DedupeCheckResultDTO | null;
  recurrence_count: number;
  source_links: string[];
  require_repro_gate: boolean;
  repro_gate: ReproGateState;
  repro_attempts: ReproAttemptDTO[];
  candidate_fix_ref: string | null;
  external_owner: string | null;
  verify_fix_result: VerifyExistingFixResult | null;
  compensation_history: CompensationRecordDTO[];
  idempotent_replayed?: boolean;
  attachments: SubmissionAttachmentDTO[];
  redaction_reasons?: RedactionReason[];
  created_at: string;
  updated_at: string;
}

export interface SubmissionListResponse {
  submissions: SubmissionDTO[];
  total: number;
  limit: number;
  offset: number;
}

export interface AgentRunDTO {
  id: string;
  task_id: string;
  task_key: string;
  project_id: string;
  attempt: number;
  host: string;
  agent_name: string;
  conversation_id: string;
  branch: string | null;
  workspace_path: string | null;
  model: string | null;
  status: RunStatus;
  phase_note: string | null;
  lease_expires_at: string;
  last_heartbeat_at: string;
  started_at: string;
  submitted_at: string | null;
  finished_at: string | null;
  is_stale?: boolean;
  lease_remaining_seconds?: number;
  task_title?: string;
  task_type?: TaskType;
  task_priority?: number;
  task_summary?: string;
  task_reporter_name?: string | null;
  verification_tier?: VerificationTier | null;
  failure_handoff?: FailureHandoffSummaryDTO;
}

export interface RunReportDTO {
  id: string;
  run_id: string;
  task_id: string;
  report: SubmitRunReportInput;
  verification_tier: VerificationTier | null;
  redaction_reasons: RedactionReason[];
  measurement_checks: MeasurementCheckDTO[];
  created_at: string;
}

export interface AuditVerdictDTO {
  id: string;
  run_id: string;
  task_id: string;
  verdict: SubmitAuditVerdictInput;
  verification_tier: VerificationTier | null;
  resulting_task_status: TaskStatus;
  created_by_role: Role;
  created_at: string;
}

export interface ArtifactDTO {
  id: string;
  run_id: string;
  task_id: string;
  project_id: string;
  kind: ArtifactKind;
  filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  url: string;
  download_url: string;
  attachment_url: string;
  content_url: string | null;
  is_image: boolean;
  is_text: boolean;
  created_at: string;
}

export interface ArtifactContentLineDTO {
  line_number: number;
  text: string;
}

export interface ArtifactContentResponse {
  artifact_id: string;
  filename: string;
  mime_type: string;
  file_size: number;
  page: number;
  page_size: number;
  total_lines: number;
  raw_total_lines: number;
  total_pages: number;
  start_line: number;
  end_line: number;
  has_prev: boolean;
  has_next: boolean;
  tail: boolean;
  query?: string;
  lines: ArtifactContentLineDTO[];
}

export interface ResolvedEvidenceRef {
  raw_ref: string;
  matched: boolean;
  match_by: 'id' | 'filename' | 'basename' | null;
  artifact_id: string | null;
  filename: string | null;
  kind: ArtifactKind | null;
  mime_type: string | null;
  size_bytes: number | null;
  sha256: string | null;
  is_image: boolean;
  is_text: boolean;
  url: string | null;
  download_url: string | null;
  attachment_url: string | null;
  content_url: string | null;
}

export interface EventDTO {
  id: number;
  project_id: string;
  task_id: string | null;
  task_key: string | null;
  run_id: string | null;
  actor_role: string;
  actor_name: string;
  actor_user_id: string | null;
  actor_deleted: boolean;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface UserDTO {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  project_ids: string[];
  active_sessions_count: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ApiTokenDTO {
  id: string;
  name: string;
  role: Role;
  project_ids: string[];
  token_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export type SnapshotTaskSummaryDTO = Pick<
  TaskDTO,
  | 'id'
  | 'key'
  | 'project_id'
  | 'seq'
  | 'title'
  | 'type'
  | 'priority'
  | 'status'
  | 'auto_dispatch'
  | 'human_verification'
  | 'required_capabilities'
  | 'target_repos'
  | 'blocked_by'
  | 'related_to'
  | 'active_run_id'
  | 'retry_count'
  | 'max_retries'
  | 'blocked_reason'
  | 'source_submission_id'
  | 'source_test_run_id'
  | 'source_test_execution_id'
  | 'source_test_case_key'
  | 'reporter_name'
  | 'created_at'
  | 'updated_at'
  | 'completed_at'
> & {
  latest_failure_handoff?: FailureHandoffSummaryDTO;
};

export type SnapshotPendingAuditRunSummaryDTO = Pick<
  AgentRunDTO,
  | 'id'
  | 'task_id'
  | 'task_key'
  | 'attempt'
  | 'host'
  | 'agent_name'
  | 'conversation_id'
  | 'branch'
  | 'model'
  | 'status'
  | 'started_at'
  | 'submitted_at'
>;

export type SnapshotTaskItem = SnapshotTaskSummaryDTO | TaskDTO;

export type SnapshotPendingAuditItem =
  | { task: SnapshotTaskSummaryDTO; run: SnapshotPendingAuditRunSummaryDTO }
  | { task: TaskDTO; run: AgentRunDTO };

export interface ProjectSnapshot {
  generated_at: string;
  project: ProjectDTO;
  andon: SnapshotAndonDTO;
  capacity: {
    active_count: number;
    max_concurrency: number;
    available_slots: number;
  };
  active_runs: AgentRunDTO[];
  stale_runs: AgentRunDTO[];
  queues: {
    dispatchable: SnapshotTaskItem[];
    pending_audit: SnapshotPendingAuditItem[];
    awaiting_device_test: SnapshotTaskItem[];
    blocked: SnapshotTaskItem[];
    draft: SnapshotTaskItem[];
  };
  counts: Record<TaskStatus, number> & {
    awaiting_device_test: number;
    verified: number;
  };
  pending_submissions_count: number;
  pending_knowledge_proposals_count: number;
  pending_skill_distillation_count: number;
  skill_distillation_candidates: SkillDistillationSnapshotDTO[];
  context_index: ContextIndexItemDTO[];
  active_test_runs: ActiveTestRunSnapshotDTO[];
  blocked_test_runs: BlockedTestRunSnapshotDTO[];
  unlinked_failed_executions: UnlinkedFailedExecutionSnapshotDTO[];
  waiting_human_executions: WaitingHumanExecutionDTO[];
  active_pipelines: WorkflowPipelineSnapshotDTO[];
  stalled_pipelines: WorkflowPipelineSnapshotDTO[];
  actionable_pipelines: WorkflowPipelineSnapshotDTO[];
  pipeline_counts: WorkflowPipelineCountsDTO;
}

export interface RunAuditGateResponse {
  run_id: string;
  task_key: string;
  verification_gate: VerificationGateResult;
  auditor_verification: AuditorVerificationResult;
  host_screenshot_check: HostScreenshotCheckResult;
  impact_scope_coverage: ImpactScopeCoverageCheckResult;
}

export interface RunDetailBundle {
  run: AgentRunDTO;
  report: RunReportDTO | null;
  measurement_checks?: MeasurementCheckDTO[];
  verification_gate?: VerificationGateResult;
  host_screenshot_check?: HostScreenshotCheckResult;
  impact_scope_coverage?: ImpactScopeCoverageCheckResult;
  failure_handoff: FailureHandoffDTO | null;
  audits: AuditVerdictDTO[];
  artifacts: ArtifactDTO[];
  resolved_evidence_refs?: Record<string, ResolvedEvidenceRef>;
}

export interface LinkedTestExecutionSummaryDTO {
  execution_id: string;
  test_run_id: string;
  test_task_id: string;
  round: number;
  stage_key: string;
  case_key: string;
  title: string;
  status: TestExecutionStatus;
  summary: string | null;
  error_detail: string | null;
}

export interface TaskDetailResponse {
  task: TaskDTO;
  blockers_resolved: boolean;
  blocking_tasks: Array<{ key: string; title: string; status: TaskStatus }>;
  related_tasks: Array<{ key: string; title: string; status: TaskStatus; type: TaskType }>;
  linked_test_executions: LinkedTestExecutionSummaryDTO[];
  latest_failure_handoff: FailureHandoffDTO | null;
  runs: RunDetailBundle[];
  events: EventDTO[];
}
