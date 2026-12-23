import { z } from 'zod';

// =====================================================================
// Test Hub (APM-6): suites / stages / cases templates, frozen test runs,
// executions, scheduling contract and result reporting.
// =====================================================================

// --- Enums ---

export const TestStageModeSchema = z.enum(['serial', 'parallel']);
export type TestStageMode = z.infer<typeof TestStageModeSchema>;

/**
 * - serial stages: only `block_immediately` (any failed blocks the run at once).
 * - parallel stages: `finish_stage_then_block` (default; let the stage converge,
 *   collect all failures, then block) or `fail_fast` (block at first failure).
 */
export const TestFailurePolicySchema = z.enum([
  'block_immediately',
  'finish_stage_then_block',
  'fail_fast',
]);
export type TestFailurePolicy = z.infer<typeof TestFailurePolicySchema>;

export const TestRerunModeSchema = z.enum(['full', 'from_failed']);
export type TestRerunMode = z.infer<typeof TestRerunModeSchema>;

export const TestCaseOutcomeSchema = z.enum(['passed', 'warning', 'failed']);
export type TestCaseOutcome = z.infer<typeof TestCaseOutcomeSchema>;

export const TestRunStatusSchema = z.enum([
  'queued',
  'running',
  'blocked',
  'passed',
  'passed_with_warnings',
]);
export type TestRunStatus = z.infer<typeof TestRunStatusSchema>;

export const TestExecutionStatusSchema = z.enum([
  'pending',
  'running',
  'passed',
  'warning',
  'failed',
  'skipped',
]);
export type TestExecutionStatus = z.infer<typeof TestExecutionStatusSchema>;

export const TestStageStatusSchema = z.enum([
  'pending',
  'running',
  'converging_to_block',
  'passed',
  'passed_with_warnings',
  'failed',
  'skipped',
]);
export type TestStageStatus = z.infer<typeof TestStageStatusSchema>;

export const TestArtifactKindSchema = z.enum([
  'screenshot',
  'storyboard',
  'video',
  'log',
  'report_json',
  'other',
]);
export type TestArtifactKind = z.infer<typeof TestArtifactKindSchema>;

export const ClaimTestCaseStatusSchema = z.enum([
  'assigned',
  'wait_dependencies',
  'pipeline_blocked',
  'run_completed',
]);
export type ClaimTestCaseStatus = z.infer<typeof ClaimTestCaseStatusSchema>;

// --- Primitive validators ---

export const TestKeySchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/,
    'key must be 1-80 chars of A-Z, a-z, 0-9, ".", "_", "-" and start with a letter or digit',
  );

const CapabilityListSchema = z.array(z.string().trim().min(1).max(60)).max(30);
const TagListSchema = z.array(z.string().trim().min(1).max(60)).max(30);
const ExpectedCriteriaSchema = z.object({
  passed: z.string().max(5000).optional(),
  warning: z.string().max(5000).optional(),
  failed: z.string().max(5000).optional(),
});
export type TestExpectedCriteria = z.infer<typeof ExpectedCriteriaSchema>;
export const TestExpectedCriteriaSchema = ExpectedCriteriaSchema;

// --- Template CRUD ---

export const CreateTestSuiteSchema = z.object({
  suite_key: TestKeySchema,
  name: z.string().trim().min(1).max(160),
  description: z.string().max(10000).default(''),
  default_rerun_mode: TestRerunModeSchema.default('full'),
  enabled: z.boolean().default(true),
});
export type CreateTestSuiteInput = z.infer<typeof CreateTestSuiteSchema>;

export const UpdateTestSuiteSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(10000).optional(),
  default_rerun_mode: TestRerunModeSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateTestSuiteInput = z.infer<typeof UpdateTestSuiteSchema>;

export const CreateTestStageSchema = z.object({
  stage_key: TestKeySchema,
  name: z.string().trim().min(1).max(160),
  stage_order: z.number().int().min(0).max(100000).optional(),
  mode: TestStageModeSchema,
  failure_policy: TestFailurePolicySchema.optional(),
  enabled: z.boolean().default(true),
});
export type CreateTestStageInput = z.infer<typeof CreateTestStageSchema>;

export const UpdateTestStageSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  stage_order: z.number().int().min(0).max(100000).optional(),
  mode: TestStageModeSchema.optional(),
  failure_policy: TestFailurePolicySchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateTestStageInput = z.infer<typeof UpdateTestStageSchema>;

export const CreateTestCaseSchema = z.object({
  case_key: TestKeySchema,
  title: z.string().trim().min(1).max(200),
  feature_tags: TagListSchema.default([]),
  priority: z.number().int().min(0).max(3).default(2),
  enabled: z.boolean().default(true),
  case_order: z.number().int().min(0).max(100000).optional(),
  depends_on: z.array(TestKeySchema).max(50).default([]),
  required_capabilities: CapabilityListSchema.default([]),
  instructions: z.string().max(50000).default(''),
  expected_criteria: ExpectedCriteriaSchema.default({}),
  lease_minutes: z.number().int().min(1).max(240).nullable().optional(),
});
export type CreateTestCaseInput = z.infer<typeof CreateTestCaseSchema>;

export const UpdateTestCaseSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  feature_tags: TagListSchema.optional(),
  priority: z.number().int().min(0).max(3).optional(),
  enabled: z.boolean().optional(),
  case_order: z.number().int().min(0).max(100000).optional(),
  depends_on: z.array(TestKeySchema).max(50).optional(),
  required_capabilities: CapabilityListSchema.optional(),
  instructions: z.string().max(50000).optional(),
  expected_criteria: ExpectedCriteriaSchema.optional(),
  lease_minutes: z.number().int().min(1).max(240).nullable().optional(),
});
export type UpdateTestCaseInput = z.infer<typeof UpdateTestCaseSchema>;

// --- JSON bulk import / export (idempotent upsert by keys) ---

export const ImportTestCaseSchema = CreateTestCaseSchema;
export const ImportTestStageSchema = CreateTestStageSchema.extend({
  cases: z.array(ImportTestCaseSchema).max(500).default([]),
});
export const ImportTestSuiteSchema = CreateTestSuiteSchema.extend({
  stages: z.array(ImportTestStageSchema).max(100).default([]),
});
export type ImportTestSuiteInput = z.infer<typeof ImportTestSuiteSchema>;

export const ImportTestSuitesSchema = z.object({
  suites: z.array(ImportTestSuiteSchema).min(1).max(50),
  /** When true, stages/cases of an imported suite that are absent from the payload are deleted. */
  prune: z.boolean().default(false),
});
export type ImportTestSuitesInput = z.infer<typeof ImportTestSuitesSchema>;

// --- Test runs & executions ---

export const TestBuildArtifactSchema = z.object({
  version: z.string().trim().min(1).max(80),
  build_number: z.string().trim().max(80).optional(),
  channel: z.string().trim().max(80).optional(),
  installer_url: z.string().trim().max(2000).optional(),
  sha256: z
    .string()
    .trim()
    .regex(/^[A-Fa-f0-9]{64}$/, 'sha256 must be 64 hex chars')
    .optional(),
  commits: z
    .array(
      z.union([
        z.string().trim().min(1).max(200),
        z.object({
          repo: z.string().trim().max(120).optional(),
          sha: z.string().trim().min(1).max(80),
          message: z.string().max(500).optional(),
        }),
      ]),
    )
    .max(200)
    .default([]),
});
export type TestBuildArtifact = z.infer<typeof TestBuildArtifactSchema>;

export const CreateTestRunSchema = z.object({
  suite_id: z.string().trim().min(1).max(120),
  artifact: TestBuildArtifactSchema,
  round: z.number().int().min(1).max(10000).optional(),
  parent_run_id: z.string().trim().min(1).max(120).optional(),
  rerun_mode: TestRerunModeSchema.optional(),
  note: z.string().max(5000).optional(),
});
export type CreateTestRunInput = z.infer<typeof CreateTestRunSchema>;

export const ClaimTestCaseSchema = z.object({
  agent_name: z.string().trim().min(1).max(120),
  host: z.string().trim().min(1).max(120),
  capabilities: CapabilityListSchema.optional(),
  lease_minutes: z.number().int().min(1).max(240).optional(),
});
export type ClaimTestCaseInput = z.infer<typeof ClaimTestCaseSchema>;

export const HeartbeatTestExecutionSchema = z.object({
  phase_note: z.string().max(1000).optional(),
  extend_minutes: z.number().int().min(1).max(240).optional(),
});
export type HeartbeatTestExecutionInput = z.infer<typeof HeartbeatTestExecutionSchema>;

export const ReportTestResultSchema = z.object({
  result: TestCaseOutcomeSchema,
  summary: z.string().trim().min(1).max(10000),
  error_detail: z.string().max(50000).optional(),
  metrics: z.record(z.unknown()).optional(),
  artifact_ids: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
});
export type ReportTestResultInput = z.infer<typeof ReportTestResultSchema>;

export const RecoverStaleTestExecutionSchema = z.object({
  /** requeue = put back to pending (default); fail = record as failed and apply failure policy. */
  action: z.enum(['requeue', 'fail']).default('requeue'),
  /** Recover even when the lease has not yet expired (admin/orchestrator only). */
  force: z.boolean().default(false),
  reason: z.string().trim().min(1).max(1000),
});
export type RecoverStaleTestExecutionInput = z.infer<typeof RecoverStaleTestExecutionSchema>;

// --- DTOs ---

export interface TestCaseDTO {
  id: string;
  stage_id: string;
  suite_id: string;
  project_id: string;
  case_key: string;
  title: string;
  feature_tags: string[];
  priority: number;
  enabled: boolean;
  case_order: number;
  depends_on: string[];
  required_capabilities: string[];
  instructions: string;
  expected_criteria: TestExpectedCriteria;
  lease_minutes: number | null;
  created_at: string;
  updated_at: string;
}

export interface TestStageDTO {
  id: string;
  suite_id: string;
  project_id: string;
  stage_key: string;
  name: string;
  stage_order: number;
  mode: TestStageMode;
  failure_policy: TestFailurePolicy;
  enabled: boolean;
  created_at: string;
  updated_at: string;
  cases?: TestCaseDTO[];
}

export interface TestSuiteDTO {
  id: string;
  project_id: string;
  suite_key: string;
  name: string;
  description: string;
  default_rerun_mode: TestRerunMode;
  enabled: boolean;
  created_at: string;
  updated_at: string;
  stage_count?: number;
  case_count?: number;
  stages?: TestStageDTO[];
}

export interface TestRunDTO {
  id: string;
  test_task_id: string;
  project_id: string;
  suite_id: string;
  suite_key: string;
  suite_name: string;
  seq: number;
  round: number;
  parent_run_id: string | null;
  parent_test_task_id: string | null;
  rerun_mode: TestRerunMode;
  status: TestRunStatus;
  artifact: TestBuildArtifact;
  note: string | null;
  blocked_reason: string | null;
  blocked_detail: TestRunBlockedDetail | null;
  created_by_role: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface TestRunBlockedDetail {
  stage_key: string;
  stage_name: string;
  mode: TestStageMode;
  failure_policy: TestFailurePolicy;
  failed_cases: Array<{
    execution_id: string;
    case_key: string;
    title: string;
    summary: string | null;
    error_detail: string | null;
  }>;
  skipped_execution_count: number;
  blocked_at: string;
}

export interface TestCaseSnapshot {
  case_key: string;
  title: string;
  feature_tags: string[];
  priority: number;
  depends_on: string[];
  required_capabilities: string[];
  instructions: string;
  expected_criteria: TestExpectedCriteria;
  lease_minutes: number | null;
}

export interface TestExecutionDTO {
  id: string;
  run_id: string;
  test_task_id: string;
  project_id: string;
  stage_key: string;
  stage_order: number;
  case_key: string;
  case_order: number;
  title: string;
  snapshot: TestCaseSnapshot;
  status: TestExecutionStatus;
  inherited: boolean;
  inherited_from_execution_id: string | null;
  attempt: number;
  agent_name: string | null;
  host: string | null;
  phase_note: string | null;
  lease_minutes: number;
  lease_expires_at: string | null;
  last_heartbeat_at: string | null;
  claimed_at: string | null;
  finished_at: string | null;
  result: TestCaseOutcome | null;
  summary: string | null;
  error_detail: string | null;
  metrics: Record<string, unknown> | null;
  artifact_ids: string[];
  skip_reason: string | null;
  is_stale?: boolean;
  lease_remaining_seconds?: number | null;
}

export interface TestArtifactDTO {
  id: string;
  run_id: string;
  execution_id: string | null;
  project_id: string;
  kind: TestArtifactKind;
  filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  download_url: string;
  created_at: string;
}

export interface TestStageProgress {
  stage_key: string;
  name: string;
  stage_order: number;
  mode: TestStageMode;
  failure_policy: TestFailurePolicy;
  status: TestStageStatus;
  inherited: boolean;
  counts: Record<TestExecutionStatus, number> & { total: number; inherited: number };
  executions: TestExecutionDTO[];
}

export interface TestRunStatusResponse {
  generated_at: string;
  run: TestRunDTO;
  progress: {
    total: number;
    finished: number;
    percent: number;
    counts: Record<TestExecutionStatus, number> & { inherited: number };
  };
  current_stage_key: string | null;
  stages: TestStageProgress[];
  warnings: Array<{
    execution_id: string;
    stage_key: string;
    case_key: string;
    title: string;
    summary: string | null;
    inherited: boolean;
  }>;
  failures: Array<{
    execution_id: string;
    stage_key: string;
    case_key: string;
    title: string;
    summary: string | null;
    error_detail: string | null;
  }>;
  pending_block: {
    stage_key: string;
    failure_policy: TestFailurePolicy;
    failed_case_keys: string[];
    remaining_in_stage: number;
  } | null;
  blocked: TestRunBlockedDetail | null;
  stale_executions: TestExecutionDTO[];
  artifacts: TestArtifactDTO[];
}

export interface ClaimTestCaseResponse {
  status: ClaimTestCaseStatus;
  reason?: string;
  message: string;
  test_task_id: string;
  run_status: TestRunStatus;
  execution?: TestExecutionDTO;
  artifact?: TestBuildArtifact;
  waiting_on?: Array<{ case_key: string; status: TestExecutionStatus; reason: string }>;
  blocked?: TestRunBlockedDetail | null;
}
