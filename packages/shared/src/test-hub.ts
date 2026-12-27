import { z } from 'zod';
import type { HumanVerification, TaskStatus, TaskType } from './schemas.js';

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
  'canceled',
  'passed',
  'passed_with_warnings',
]);
export type TestRunStatus = z.infer<typeof TestRunStatusSchema>;

export const HumanStageSchema = z.enum([
  'awaiting_start',
  'starting',
  'awaiting_action',
  'refresh_requested',
  'revoked',
]);
export type HumanStage = z.infer<typeof HumanStageSchema>;

export const PauseHumanStageInputSchema = z.enum(['awaiting_start', 'awaiting_action']);
export type PauseHumanStageInput = z.infer<typeof PauseHumanStageInputSchema>;

/**
 * APM-38: Active whitelist of test-driven external cooperation action types allowed
 * to enter the active《待人工配合》queue. Subjective manual testing / external real-device
 * verification (`device_verify`, `custom`) is strictly forbidden for new entries (422).
 */
export const ACTIVE_HUMAN_ACTION_TYPES = ['login', 'payment', 'auth_challenge'] as const;
export const ActiveHumanActionTypeSchema = z.enum(ACTIVE_HUMAN_ACTION_TYPES, {
  errorMap: () => ({
    message:
      '仅允许测试主导发起的外部授权/支付配合（白名单：login / payment / auth_challenge）；严禁 device_verify 及真人主观验证入队，无法自动化完成的测试请直接上报 warning 跳过。',
  }),
});
export type ActiveHumanActionType = z.infer<typeof ActiveHumanActionTypeSchema>;

/**
 * Legacy human action types retained solely for read-only backwards compatibility with
 * historical / completed / revoked database records.
 */
export const LEGACY_HUMAN_ACTION_TYPES = ['device_verify', 'custom'] as const;
export type LegacyHumanActionType = (typeof LEGACY_HUMAN_ACTION_TYPES)[number];

export const HumanActionTypeSchema = z.enum([
  'login',
  'payment',
  'auth_challenge',
  'device_verify',
  'custom',
]);
export type HumanActionType = z.infer<typeof HumanActionTypeSchema>;

export const HumanOutcomeSchema = z.enum(['passed', 'failed']);
export type HumanOutcome = z.infer<typeof HumanOutcomeSchema>;

export const HumanExecutionWebhookEventTypeSchema = z.enum([
  'human_execution.started',
  'human_execution.refresh_requested',
  'human_execution.resumed',
]);
export type HumanExecutionWebhookEventType = z.infer<typeof HumanExecutionWebhookEventTypeSchema>;

export const HumanWebhookDeliveryStatusSchema = z.enum([
  'not_configured',
  'pending',
  'delivered',
  'failed',
  'deduped',
]);
export type HumanWebhookDeliveryStatus = z.infer<typeof HumanWebhookDeliveryStatusSchema>;

export const HumanWebhookConfigSourceSchema = z.enum([
  'project_db',
  'global_db',
  'env',
  'none',
]);
export type HumanWebhookConfigSource = z.infer<typeof HumanWebhookConfigSourceSchema>;

const HttpWebhookUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((val) => {
    if (val === '') return true;
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Webhook url must be a valid http:// or https:// URL');

const SAFE_STATIC_PATH_SEGMENT_RE = /^[a-z][a-z0-9-]{0,15}$/;

/**
 * Masks sensitive credentials, path tokens (e.g., Orca Copy URLs), query params, and fragments
 * while retaining the origin and harmless leading static route prefixes for human recognition.
 */
export function maskWebhookUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const origin = `${parsed.protocol}//${parsed.host}`;
    const segments = parsed.pathname.split('/').filter(Boolean);
    let maskedPath = '';
    if (segments.length > 0) {
      const maskedSegments = segments.map((seg, idx) => {
        const isLast = idx === segments.length - 1;
        const isSafeLeadingPrefix =
          !isLast &&
          idx < 2 &&
          SAFE_STATIC_PATH_SEGMENT_RE.test(seg) &&
          !/\d{4,}/.test(seg);
        if (isSafeLeadingPrefix) {
          return seg;
        }
        if (isLast && seg.length >= 8) {
          return `****${seg.slice(-4)}`;
        }
        return '****';
      });
      maskedPath = `/${maskedSegments.join('/')}`;
    }
    const maskedQuery = parsed.search ? '?...' : '';
    return `${origin}${maskedPath}${maskedQuery}`;
  } catch {
    return '****';
  }
}

export const UpsertHumanWebhookConfigSchema = z.object({
  enabled: z.boolean().default(true),
  url: HttpWebhookUrlSchema.optional(),
  clear_url: z.boolean().optional(),
  token: z.string().max(2000).optional(),
  clear_token: z.boolean().optional(),
  headers: z
    .record(z.string().trim().min(1).max(120), z.string().max(4000))
    .optional(),
  clear_headers: z.boolean().optional(),
  timeout_ms: z.number().int().min(100).max(5000).optional(),
  dedupe_window_ms: z.number().int().min(0).max(60000).optional(),
});
export type UpsertHumanWebhookConfigInput = z.infer<typeof UpsertHumanWebhookConfigSchema>;

export interface HumanExecutionWebhookPayload {
  event_type: HumanExecutionWebhookEventType;
  event_id: string;
  event_key: string;
  project_id: string;
  project_name?: string;
  test_task_id: string | null;
  test_run_id: string;
  execution_id: string;
  case_key: string;
  case_title?: string;
  stage_key?: string;
  stage_name?: string;
  human_stage: HumanStage | 'resumed';
  triggered_at: string;
  human_action?: HumanActionType | null;
  human_action_type?: HumanActionType | null;
  human_outcome?: HumanOutcome | null;
  human_response_note?: string | null;
  refresh_count?: number;
  refresh_note?: string | null;
  checkpoint_key?: string | null;
  batch_size?: number;
  batch_execution_ids?: string[];
  actor_role?: string;
  actor_name?: string;
}

export interface WebhookTestPingPayload {
  event_type: 'webhook.test_ping';
  event_id: string;
  event_key: string;
  scope: 'global' | 'project';
  project_id: string | null;
  project_name?: string;
  test: true;
  config_source: HumanWebhookConfigSource;
  triggered_at: string;
  actor_role?: string;
  actor_name?: string;
  message: string;
}

export interface WebhookTestPingResultDTO {
  delivery_id: string;
  event_id: string;
  event_type: 'webhook.test_ping';
  scope: 'global' | 'project';
  project_id: string | null;
  status: HumanWebhookDeliveryStatus;
  http_status: number | null;
  duration_ms: number;
  source: HumanWebhookConfigSource;
  target_url: string | null;
  response_preview: string | null;
  error_message: string | null;
  triggered_at: string;
  completed_at: string;
}

export interface HumanWebhookConfigDTO {
  scope: 'global' | 'project';
  project_id: string | null;
  enabled: boolean;
  /** Masked URL preview (never returns plaintext secret URL). */
  url: string | null;
  has_url: boolean;
  url_masked: string | null;
  has_token: boolean;
  token_preview: string | null;
  header_names: string[];
  timeout_ms: number;
  dedupe_window_ms: number;
  source: HumanWebhookConfigSource;
  updated_by_role: string | null;
  updated_by_name: string | null;
  updated_at: string | null;
}

export interface GlobalWebhookConfigResponse {
  override: HumanWebhookConfigDTO | null;
  env_default: HumanWebhookConfigDTO;
  effective: HumanWebhookConfigDTO;
}

export interface ProjectWebhookConfigResponse {
  project_id: string;
  override: HumanWebhookConfigDTO | null;
  effective: HumanWebhookConfigDTO;
}

export interface HumanWebhookDeliveryDTO {
  id: string;
  event_id: string;
  event_key: string;
  event_type: HumanExecutionWebhookEventType | 'webhook.test_ping' | string;
  project_id: string | null;
  test_task_id: string | null;
  test_run_id: string;
  execution_id: string;
  case_key: string;
  human_stage: HumanStage | 'resumed' | string;
  target_url: string | null;
  config_source: HumanWebhookConfigSource;
  status: HumanWebhookDeliveryStatus;
  http_status: number | null;
  duration_ms: number | null;
  error_message: string | null;
  payload: HumanExecutionWebhookPayload | WebhookTestPingPayload | Record<string, unknown>;
  triggered_at: string;
  dispatched_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export const TestExecutionStatusSchema = z.enum([
  'pending',
  'running',
  'waiting_for_human',
  'passed',
  'warning',
  'failed',
  'skipped',
]);
export type TestExecutionStatus = z.infer<typeof TestExecutionStatusSchema>;

export const TestCheckpointVerifyTypeSchema = z.enum([
  'registry',
  'file',
  'service',
  'process',
  'ui_state',
  'popup',
  'ui_geometry',
  'telemetry',
  'network',
  'command',
  'manual',
  'other',
]);
export type TestCheckpointVerifyType = z.infer<typeof TestCheckpointVerifyTypeSchema>;

export const TestCheckpointExecutionModeSchema = z.enum(['automated', 'manual_signoff']);
export type TestCheckpointExecutionMode = z.infer<typeof TestCheckpointExecutionModeSchema>;

export const TestCheckpointResultStatusSchema = z.enum([
  'passed',
  'warning',
  'failed',
  'skipped',
]);
export type TestCheckpointResultStatus = z.infer<typeof TestCheckpointResultStatusSchema>;

export const TestVariantScopeSchema = z.enum(['full', 'delta_plus_smoke']);
export type TestVariantScope = z.infer<typeof TestVariantScopeSchema>;

export const TestDerivationSourceSchema = z.enum([
  'base',
  'overridden',
  'added',
  'not_applicable_by_variant',
]);
export type TestDerivationSource = z.infer<typeof TestDerivationSourceSchema>;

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

// --- APM-13: Atomic Checkpoints & Suite Variants ---

export const TestParamKeySchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/,
    'param key must be 1-80 chars of A-Z, a-z, 0-9, "_", ".", "-" and start with a letter, digit or "_"',
  );

export const TestVariantParamValueSchema = z.union([
  z.string().max(2000),
  z.number().finite(),
  z.boolean(),
]);
export type TestVariantParamValue = z.infer<typeof TestVariantParamValueSchema>;

export const TestVariantParamsSchema = z.record(TestParamKeySchema, TestVariantParamValueSchema);
export type TestVariantParams = z.infer<typeof TestVariantParamsSchema>;

export const TestCheckpointSchema = z.object({
  checkpoint_key: TestKeySchema,
  title: z.string().trim().min(1).max(200),
  precondition: z.string().max(5000).default(''),
  action: z.string().max(10000).default(''),
  expected: z.string().trim().min(1).max(2000),
  when: z.string().trim().max(500).optional(),
  verify_type: TestCheckpointVerifyTypeSchema.default('other'),
  execution_mode: TestCheckpointExecutionModeSchema.default('automated'),
  human_action_type: ActiveHumanActionTypeSchema.optional(),
  required: z.boolean().default(true),
  evidence_required: z.boolean().default(false),
  smoke: z.boolean().default(false),
});
export type TestCheckpoint = z.infer<typeof TestCheckpointSchema>;

export const TestCheckpointPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  precondition: z.string().max(5000).optional(),
  action: z.string().max(10000).optional(),
  expected: z.string().trim().min(1).max(2000).optional(),
  when: z.string().trim().max(500).nullable().optional(),
  verify_type: TestCheckpointVerifyTypeSchema.optional(),
  execution_mode: TestCheckpointExecutionModeSchema.optional(),
  human_action_type: ActiveHumanActionTypeSchema.nullable().optional(),
  required: z.boolean().optional(),
  evidence_required: z.boolean().optional(),
  smoke: z.boolean().optional(),
  // Optional case-level fields when checkpoint_key is omitted
  instructions: z.string().max(50000).optional(),
  expected_criteria: ExpectedCriteriaSchema.optional(),
  priority: z.number().int().min(0).max(3).optional(),
  required_capabilities: CapabilityListSchema.optional(),
  feature_tags: TagListSchema.optional(),
  lease_minutes: z.number().int().min(1).max(240).nullable().optional(),
});
export type TestCheckpointPatch = z.infer<typeof TestCheckpointPatchSchema>;

export const CreateTestCaseSchema = z.object({
  case_key: TestKeySchema,
  title: z.string().trim().min(1).max(200),
  feature_tags: TagListSchema.default([]),
  priority: z.number().int().min(0).max(3).default(2),
  enabled: z.boolean().default(true),
  smoke: z.boolean().default(false),
  case_order: z.number().int().min(0).max(100000).optional(),
  depends_on: z.array(TestKeySchema).max(50).default([]),
  required_capabilities: CapabilityListSchema.default([]),
  instructions: z.string().max(50000).default(''),
  expected_criteria: ExpectedCriteriaSchema.default({}),
  checkpoints: z.array(TestCheckpointSchema).max(200).default([]),
  human_action_type: ActiveHumanActionTypeSchema.optional(),
  lease_minutes: z.number().int().min(1).max(240).nullable().optional(),
});
export type CreateTestCaseInput = z.input<typeof CreateTestCaseSchema>;

export const UpdateTestCaseSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  feature_tags: TagListSchema.optional(),
  priority: z.number().int().min(0).max(3).optional(),
  enabled: z.boolean().optional(),
  smoke: z.boolean().optional(),
  case_order: z.number().int().min(0).max(100000).optional(),
  depends_on: z.array(TestKeySchema).max(50).optional(),
  required_capabilities: CapabilityListSchema.optional(),
  instructions: z.string().max(50000).optional(),
  expected_criteria: ExpectedCriteriaSchema.optional(),
  checkpoints: z.array(TestCheckpointSchema).max(200).optional(),
  human_action_type: ActiveHumanActionTypeSchema.nullable().optional(),
  lease_minutes: z.number().int().min(1).max(240).nullable().optional(),
});
export type UpdateTestCaseInput = z.infer<typeof UpdateTestCaseSchema>;

export const TestVariantOverrideSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('override'),
    case_key: TestKeySchema,
    checkpoint_key: TestKeySchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    precondition: z.string().max(5000).optional(),
    action: z.string().max(10000).optional(),
    expected: z.string().trim().min(1).max(2000).optional(),
    when: z.string().trim().max(500).nullable().optional(),
    verify_type: TestCheckpointVerifyTypeSchema.optional(),
    execution_mode: TestCheckpointExecutionModeSchema.optional(),
    human_action_type: ActiveHumanActionTypeSchema.nullable().optional(),
    required: z.boolean().optional(),
    evidence_required: z.boolean().optional(),
    smoke: z.boolean().optional(),
    instructions: z.string().max(50000).optional(),
    expected_criteria: ExpectedCriteriaSchema.optional(),
    priority: z.number().int().min(0).max(3).optional(),
    required_capabilities: CapabilityListSchema.optional(),
    feature_tags: TagListSchema.optional(),
    lease_minutes: z.number().int().min(1).max(240).nullable().optional(),
    patch: TestCheckpointPatchSchema.optional(),
  }),
  z.object({
    op: z.literal('disable'),
    case_key: TestKeySchema,
    checkpoint_key: TestKeySchema.optional(),
    reason: z.string().trim().min(1).max(1000),
  }),
  z.object({
    op: z.literal('add'),
    case_key: TestKeySchema.optional(),
    checkpoint: TestCheckpointSchema.optional(),
    // Flat checkpoint fields accepted as shorthand when adding a checkpoint to an existing case_key
    checkpoint_key: TestKeySchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    precondition: z.string().max(5000).optional(),
    action: z.string().max(10000).optional(),
    expected: z.string().trim().min(1).max(2000).optional(),
    when: z.string().trim().max(500).optional(),
    verify_type: TestCheckpointVerifyTypeSchema.optional(),
    execution_mode: TestCheckpointExecutionModeSchema.optional(),
    human_action_type: ActiveHumanActionTypeSchema.nullable().optional(),
    required: z.boolean().optional(),
    evidence_required: z.boolean().optional(),
    smoke: z.boolean().optional(),
    // Variant-only case addition targeting a stage_key (optionally creating stage metadata)
    stage_key: TestKeySchema.optional(),
    stage_order: z.number().int().min(0).max(100000).optional(),
    stage_name: z.string().trim().min(1).max(160).optional(),
    stage_mode: TestStageModeSchema.optional(),
    stage_failure_policy: TestFailurePolicySchema.optional(),
    case: CreateTestCaseSchema.optional(),
  }),
]);
export type TestVariantOverride = z.infer<typeof TestVariantOverrideSchema>;

export const TestVariantSchema = z.object({
  variant_key: TestKeySchema,
  name: z.string().trim().min(1).max(160),
  description: z.string().max(5000).default(''),
  extends: TestKeySchema.optional(),
  test_scope_default: TestVariantScopeSchema.default('full'),
  params: TestVariantParamsSchema.default({}),
  overrides: z.array(TestVariantOverrideSchema).max(300).default([]),
});
export type TestVariant = z.infer<typeof TestVariantSchema>;

// --- Template CRUD ---

export const CreateTestSuiteSchema = z.object({
  suite_key: TestKeySchema,
  name: z.string().trim().min(1).max(160),
  description: z.string().max(10000).default(''),
  default_rerun_mode: TestRerunModeSchema.default('full'),
  enabled: z.boolean().default(true),
  variants: z.array(TestVariantSchema).max(100).default([]),
});
export type CreateTestSuiteInput = z.input<typeof CreateTestSuiteSchema>;

export const UpdateTestSuiteSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(10000).optional(),
  default_rerun_mode: TestRerunModeSchema.optional(),
  enabled: z.boolean().optional(),
  variants: z.array(TestVariantSchema).max(100).optional(),
});
export type UpdateTestSuiteInput = z.infer<typeof UpdateTestSuiteSchema>;

export const CreateTestStageSchema = z.object({
  stage_key: TestKeySchema,
  name: z.string().trim().min(1).max(160),
  stage_order: z.number().int().min(0).max(100000).optional(),
  mode: TestStageModeSchema,
  failure_policy: TestFailurePolicySchema.optional(),
  enabled: z.boolean().default(true),
  smoke: z.boolean().default(false),
});
export type CreateTestStageInput = z.input<typeof CreateTestStageSchema>;

export const UpdateTestStageSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  stage_order: z.number().int().min(0).max(100000).optional(),
  mode: TestStageModeSchema.optional(),
  failure_policy: TestFailurePolicySchema.optional(),
  enabled: z.boolean().optional(),
  smoke: z.boolean().optional(),
});
export type UpdateTestStageInput = z.infer<typeof UpdateTestStageSchema>;

export const PreviewDerivedSuiteSchema = z.object({
  variant_key: TestKeySchema.optional(),
  scope: TestVariantScopeSchema.optional(),
});
export type PreviewDerivedSuiteInput = z.infer<typeof PreviewDerivedSuiteSchema>;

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

const TestCommitItemSchema = z.union([
  z.string().trim().min(1).max(200),
  z.object({
    repo: z.string().trim().max(120).optional(),
    sha: z.string().trim().min(1).max(80),
    message: z.string().max(500).optional(),
  }),
]);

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
  commits: z.array(TestCommitItemSchema).max(200).default([]),
});
export type TestBuildArtifact = z.infer<typeof TestBuildArtifactSchema>;

export const TestBuildArtifactOverrideSchema = z.object({
  version: z.string().trim().min(1).max(80).optional(),
  build_number: z.string().trim().max(80).optional(),
  channel: z.string().trim().max(80).optional(),
  installer_url: z.string().trim().max(2000).optional(),
  sha256: z
    .string()
    .trim()
    .regex(/^[A-Fa-f0-9]{64}$/, 'sha256 must be 64 hex chars')
    .optional(),
  commits: z.array(TestCommitItemSchema).max(200).optional(),
});
export type TestBuildArtifactOverride = z.infer<typeof TestBuildArtifactOverrideSchema>;

export const CreateTestRunSchema = z.object({
  suite_id: z.string().trim().min(1).max(120),
  artifact: TestBuildArtifactSchema,
  round: z.number().int().min(1).max(10000).optional(),
  parent_run_id: z.string().trim().min(1).max(120).optional(),
  rerun_mode: TestRerunModeSchema.optional(),
  variant_key: TestKeySchema.optional(),
  spec_ref: z.string().trim().min(1).max(200).optional(),
  scope: TestVariantScopeSchema.optional(),
  note: z.string().max(5000).optional(),
  pipeline_id: z.string().trim().min(1).max(120).optional(),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
  force_new: z.boolean().optional(),
  allow_concurrent: z.boolean().optional(),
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

export const TestCheckpointResultSchema = z.object({
  checkpoint_key: TestKeySchema,
  status: TestCheckpointResultStatusSchema,
  observed: z.string().max(10000).default(''),
  skip_reason: z.string().max(2000).optional(),
  artifact_ids: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
});
export type TestCheckpointResultInput = z.infer<typeof TestCheckpointResultSchema>;
export type TestCheckpointResultDTO = TestCheckpointResultInput;

export const ReportTestResultSchema = z.object({
  result: TestCaseOutcomeSchema,
  summary: z.string().trim().min(1).max(10000),
  skip_reason: z.string().trim().max(2000).optional(),
  error_detail: z.string().max(50000).optional(),
  metrics: z.record(z.unknown()).optional(),
  artifact_ids: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
  checkpoint_results: z.array(TestCheckpointResultSchema).max(300).optional(),
});
export type ReportTestResultInput = z.infer<typeof ReportTestResultSchema>;

export const PauseTestExecutionForHumanSchema = z.object({
  checkpoint_key: TestKeySchema.optional(),
  instruction_for_human: z.string().trim().min(1).max(10000),
  artifact_ids: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
  human_stage: PauseHumanStageInputSchema.optional(),
  operation_guide: z.string().max(20000).optional(),
  human_action_type: ActiveHumanActionTypeSchema.optional(),
});
export type PauseTestExecutionForHumanInput = z.infer<typeof PauseTestExecutionForHumanSchema>;

export const StartHumanTestExecutionsSchema = z.object({
  execution_ids: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
});
export type StartHumanTestExecutionsInput = z.infer<typeof StartHumanTestExecutionsSchema>;

export const RequestHumanExecutionRefreshSchema = z.object({
  note: z.string().max(2000).optional(),
});
export type RequestHumanExecutionRefreshInput = z.infer<typeof RequestHumanExecutionRefreshSchema>;

export const ResumeTestExecutionFromHumanSchema = z.object({
  outcome: HumanOutcomeSchema.optional(),
  operation_notes: z.string().max(10000).optional(),
  human_response_note: z.string().max(10000).optional(),
  manual_checkpoint_results: z.array(TestCheckpointResultSchema).max(200).optional(),
});
export type ResumeTestExecutionFromHumanInput = z.infer<typeof ResumeTestExecutionFromHumanSchema>;

export const CancelTestRunSchema = z.object({
  reason: z.string().trim().min(1).max(2000).default('Canceled by operator'),
});
export type CancelTestRunInput = z.infer<typeof CancelTestRunSchema>;

export const HumanQueueQuerySchema = z.object({
  project_id: z.string().trim().min(1).max(120).optional(),
  human_stage: HumanStageSchema.optional(),
  include_revoked: z.boolean().default(false),
});
export type HumanQueueQueryInput = z.infer<typeof HumanQueueQuerySchema>;

// --- APM-42: Safe & Idempotent Human Queue Single/Batch Cleanup ---

export const HumanQueueCleanupModeSchema = z.enum(['cancel_run', 'skip_execution']);
export type HumanQueueCleanupMode = z.infer<typeof HumanQueueCleanupModeSchema>;

export const CleanupHumanQueueItemSchema = z.object({
  project_id: z.string().trim().min(1).max(120).optional(),
  mode: HumanQueueCleanupModeSchema.default('cancel_run'),
  reason: z.string().trim().max(1000).optional(),
  dismiss_from_queue: z.boolean().default(true),
});
export type CleanupHumanQueueItemInput = z.input<typeof CleanupHumanQueueItemSchema>;

export const CleanupHumanQueueBatchSchema = z.object({
  project_id: z.string().trim().min(1).max(120).optional(),
  execution_ids: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
  mode: HumanQueueCleanupModeSchema.default('cancel_run'),
  reason: z.string().trim().max(1000).optional(),
  dismiss_from_queue: z.boolean().default(true),
});
export type CleanupHumanQueueBatchInput = z.input<typeof CleanupHumanQueueBatchSchema>;

export const RecoverStaleTestExecutionSchema = z.object({
  /** requeue = put back to pending (default); fail = record as failed and apply failure policy. */
  action: z.enum(['requeue', 'fail']).default('requeue'),
  /** Recover even when the lease has not yet expired (admin/orchestrator only). */
  force: z.boolean().default(false),
  reason: z.string().trim().min(1).max(1000),
});
export type RecoverStaleTestExecutionInput = z.infer<typeof RecoverStaleTestExecutionSchema>;

// --- APM-7: failure ticket linking, multi-round rerun & version lineage ---

export const LinkTestExecutionTaskSchema = z.object({
  task_key: z.string().trim().min(1).max(80),
  note: z.string().max(2000).optional(),
});
export type LinkTestExecutionTaskInput = z.infer<typeof LinkTestExecutionTaskSchema>;

export const RerunTestRunSchema = z.object({
  parent_run_id: z.string().trim().min(1).max(120).optional(),
  rerun_mode: TestRerunModeSchema.default('full'),
  round: z.number().int().min(1).max(10000).optional(),
  variant_key: TestKeySchema.optional(),
  spec_ref: z.string().trim().min(1).max(200).optional(),
  scope: TestVariantScopeSchema.optional(),
  note: z.string().max(5000).optional(),
  artifact: TestBuildArtifactOverrideSchema.optional(),
  version: z.string().trim().min(1).max(80).optional(),
  build_number: z.string().trim().max(80).optional(),
  channel: z.string().trim().max(80).optional(),
  installer_url: z.string().trim().max(2000).optional(),
  sha256: z
    .string()
    .trim()
    .regex(/^[A-Fa-f0-9]{64}$/, 'sha256 must be 64 hex chars')
    .optional(),
  commits: z.array(TestCommitItemSchema).max(200).optional(),
  pipeline_id: z.string().trim().min(1).max(120).optional(),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
  force_new: z.boolean().optional(),
  allow_concurrent: z.boolean().optional(),
});
export type RerunTestRunInput = z.infer<typeof RerunTestRunSchema>;

export const TestRunLineageQuerySchema = z
  .object({
    root_run_id: z.string().trim().min(1).max(120).optional(),
    version: z.string().trim().min(1).max(80).optional(),
    suite_id: z.string().trim().min(1).max(120).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.root_run_id && !data.version) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['root_run_id'],
        message: 'At least one of "root_run_id" or "version" is required',
      });
    }
  });
export type TestRunLineageQueryInput = z.infer<typeof TestRunLineageQuerySchema>;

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
  smoke: boolean;
  case_order: number;
  depends_on: string[];
  required_capabilities: string[];
  instructions: string;
  expected_criteria: TestExpectedCriteria;
  checkpoints: TestCheckpoint[];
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
  smoke: boolean;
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
  variants: TestVariant[];
  created_at: string;
  updated_at: string;
  stage_count?: number;
  case_count?: number;
  stages?: TestStageDTO[];
}

export interface FrozenTestCheckpoint extends TestCheckpoint {
  applicable: boolean;
  derivation_source: TestDerivationSource;
  skip_reason: string | null;
  referenced_params?: string[];
  matched_by?: string[];
}

export interface DerivedCaseDTO {
  case_key: string;
  title: string;
  feature_tags: string[];
  priority: number;
  case_order: number;
  depends_on: string[];
  required_capabilities: string[];
  instructions: string;
  expected_criteria: TestExpectedCriteria;
  lease_minutes: number | null;
  smoke: boolean;
  applicable: boolean;
  derivation_source: TestDerivationSource;
  skip_reason: string | null;
  checkpoints: FrozenTestCheckpoint[];
}

export interface DerivedStageDTO {
  stage_key: string;
  name: string;
  stage_order: number;
  mode: TestStageMode;
  failure_policy: TestFailurePolicy;
  smoke: boolean;
  derivation_source: 'base' | 'added';
  cases: DerivedCaseDTO[];
}

export interface DerivedSuitePreviewDTO {
  suite_id: string;
  suite_key: string;
  suite_name: string;
  variant_key: string | null;
  variant_name: string | null;
  scope: TestVariantScope;
  inheritance_chain: string[];
  effective_params: TestVariantParams;
  changed_params: string[];
  pruned_stage_keys: string[];
  summary: {
    total_stages: number;
    included_stages: number;
    pruned_stages: number;
    total_cases: number;
    included_cases: number;
    not_applicable_cases: number;
    total_checkpoints: number;
    applicable_checkpoints: number;
    not_applicable_checkpoints: number;
    overridden_checkpoints: number;
    added_checkpoints: number;
    smoke_checkpoints: number;
  };
  stages: DerivedStageDTO[];
}

export interface TestCheckpointStats {
  total: number;
  applicable: number;
  passed: number;
  warning: number;
  failed: number;
  skipped: number;
  not_applicable_by_variant: number;
  pending_manual_signoff: number;
}

export interface TestCheckpointIssueDTO {
  execution_id: string;
  stage_key: string;
  stage_name?: string;
  case_key: string;
  case_title: string;
  checkpoint_key: string;
  checkpoint_title: string;
  status: 'failed' | 'warning';
  required: boolean;
  execution_mode: TestCheckpointExecutionMode;
  expected: string;
  observed: string;
  skip_reason?: string | null;
  artifact_ids: string[];
  artifact_urls: string[];
}

export interface HumanExecutionArtifactDTO {
  id: string;
  filename: string;
  kind: TestArtifactKind;
  mime_type: string;
  size_bytes: number;
  download_url: string;
  content_url?: string | null;
  created_at?: string;
}

export interface WaitingHumanExecutionDTO {
  project_id?: string;
  project_name?: string;
  test_task_id: string;
  test_run_id: string;
  run_status?: TestRunStatus;
  suite_name?: string;
  round?: number;
  artifact_version?: string;
  execution_id: string;
  case_key: string;
  case_title: string;
  title?: string;
  stage_key: string;
  stage_name: string;
  checkpoint_key: string | null;
  waiting_checkpoint_key?: string | null;
  human_stage: HumanStage;
  human_action_type: HumanActionType | null;
  operation_guide: string | null;
  instruction_for_human: string | null;
  waiting_artifact_ids: string[];
  artifact_ids: string[];
  artifact_urls: string[];
  artifacts?: HumanExecutionArtifactDTO[];
  human_refresh_count: number;
  paused_at: string | null;
  human_started_at: string | null;
  human_refresh_requested_at?: string | null;
  human_outcome: HumanOutcome | null;
  human_revoked_at: string | null;
  human_revoked_reason: string | null;
  human_queue_dismissed_at?: string | null;
  human_queue_dismissed_reason?: string | null;
  human_queue_dismissed_by?: string | null;
  remaining_lease_seconds: number | null;
  variant_key: string | null;
  spec_ref: string | null;
  webhook_status?: HumanWebhookDeliveryStatus | null;
  webhook_event_type?: HumanExecutionWebhookEventType | null;
  webhook_dispatched_at?: string | null;
  webhook_last_http_status?: number | null;
  webhook_last_error?: string | null;
}

export interface HumanQueueCounts {
  total: number;
  awaiting_start: number;
  starting: number;
  awaiting_action: number;
  refresh_requested: number;
  revoked: number;
}

export interface HumanQueueResponse {
  generated_at: string;
  counts: HumanQueueCounts;
  items: WaitingHumanExecutionDTO[];
}

export type HumanQueueCleanupAction =
  | 'revoked_and_run_canceled'
  | 'revoked_and_execution_skipped'
  | 'dismissed_revoked'
  | 'already_cleaned'
  | 'failed';

export interface CleanupHumanQueueItemResultDTO {
  execution_id: string;
  test_task_id: string | null;
  test_run_id: string | null;
  project_id: string | null;
  case_key: string | null;
  status: 'succeeded' | 'skipped' | 'failed';
  action: HumanQueueCleanupAction;
  idempotent: boolean;
  previous_human_stage: HumanStage | null;
  current_human_stage: HumanStage | null;
  run_status: TestRunStatus | null;
  run_canceled: boolean;
  co_revoked_execution_ids: string[];
  pipeline_id: string | null;
  pipeline_status: string | null;
  reason: string | null;
  cleaned_at: string | null;
  error_code?: string;
  error_message?: string;
}

export interface CleanupHumanQueueResponse {
  mode: HumanQueueCleanupMode;
  reason: string;
  cleaned_at: string;
  requested_count: number;
  succeeded_count: number;
  skipped_count: number;
  failed_count: number;
  revoked_count: number;
  dismissed_count: number;
  canceled_test_task_ids: string[];
  affected_run_ids: string[];
  results: CleanupHumanQueueItemResultDTO[];
  counts?: HumanQueueCounts;
}

export interface TestWarningSummaryItem {
  execution_id: string;
  stage_key: string;
  stage_name?: string;
  case_key: string;
  title: string;
  summary: string | null;
  skip_reason?: string | null;
  variant_key?: string | null;
  spec_ref?: string | null;
  channel?: string | null;
  feature_tags?: string[];
  warning_checkpoints?: Array<{
    checkpoint_key: string;
    checkpoint_title: string;
    observed: string;
    skip_reason: string | null;
    required: boolean;
  }>;
  inherited: boolean;
}

export interface PostTestSelfCheckItemDTO {
  item_type: 'execution' | 'checkpoint';
  execution_id: string;
  test_task_id?: string;
  round?: number;
  stage_key: string;
  stage_name: string;
  case_key: string;
  case_title: string;
  checkpoint_key: string | null;
  checkpoint_title: string | null;
  reason: string;
  skip_reason: string | null;
  observed: string | null;
  summary: string | null;
  variant_key: string | null;
  spec_ref: string | null;
  channel: string | null;
  feature_tags: string[];
  inherited: boolean;
  artifact_urls: string[];
}

export interface PostTestSelfCheckSummaryDTO {
  title: string;
  total_warning_executions: number;
  total_warning_checkpoints: number;
  total_items: number;
  variant_key: string | null;
  channel: string | null;
  modules: string[];
  items: PostTestSelfCheckItemDTO[];
}

export type TestRunExecutionCounts = Omit<Record<TestExecutionStatus, number>, 'waiting_for_human'> & {
  waiting_for_human?: number;
  total: number;
  inherited: number;
};

export interface TestRunDTO {
  id: string;
  test_task_id: string;
  project_id: string;
  suite_id: string;
  suite_key: string;
  suite_name: string;
  seq: number;
  round: number;
  root_run_id: string;
  root_test_task_id: string;
  parent_run_id: string | null;
  parent_test_task_id: string | null;
  rerun_mode: TestRerunMode;
  variant_key: string | null;
  spec_ref: string | null;
  scope: TestVariantScope;
  status: TestRunStatus;
  release_qualified: boolean;
  warnings_summary: TestWarningSummaryItem[];
  counts?: TestRunExecutionCounts;
  artifact_count?: number;
  artifact: TestBuildArtifact;
  note: string | null;
  blocked_reason: string | null;
  blocked_detail: TestRunBlockedDetail | null;
  pipeline_id?: string | null;
  pipeline_key?: string | null;
  idempotency_key?: string | null;
  created_by_role: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export type TestRunConflictCode = 'ACTIVE_TEST_RUN_EXISTS' | 'DUPLICATE_RERUN_CONFLICT';

export interface TestRunConflictExistingDTO {
  id: string;
  key: string;
  test_task_id: string;
  project_id: string;
  suite_id: string;
  suite_key: string;
  suite_name: string;
  status: TestRunStatus;
  variant_key: string | null;
  scope: TestVariantScope;
  spec_ref: string | null;
  round: number;
  round_no: number;
  parent_run_id: string | null;
  parent_test_task_id: string | null;
  root_run_id: string;
  root_test_task_id: string;
  artifact: TestBuildArtifact;
  idempotency_key: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeleteTestRunResponse {
  deleted: true;
  id: string;
  test_task_id: string;
  project_id: string;
  previous_status: TestRunStatus;
  deleted_executions_count: number;
  deleted_artifacts_count: number;
  deleted_files_count: number;
  unbound_task_keys: string[];
  relinked_child_run_ids: string[];
  new_root_run_id: string | null;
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
  checkpoints?: FrozenTestCheckpoint[];
  smoke?: boolean;
  derivation_source?: TestDerivationSource;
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
  artifacts?: HumanExecutionArtifactDTO[];
  linked_task_keys: string[];
  skip_reason: string | null;
  checkpoint_results: TestCheckpointResultDTO[];
  checkpoint_stats: TestCheckpointStats;
  failed_checkpoints: TestCheckpointIssueDTO[];
  warning_checkpoints: TestCheckpointIssueDTO[];
  paused_at: string | null;
  resumed_at: string | null;
  remaining_lease_seconds: number | null;
  waiting_checkpoint_key: string | null;
  instruction_for_human: string | null;
  waiting_artifact_ids: string[];
  human_stage: HumanStage | null;
  operation_guide: string | null;
  human_action_type: HumanActionType | null;
  human_refresh_count: number;
  human_started_at: string | null;
  human_refresh_requested_at?: string | null;
  human_outcome: HumanOutcome | null;
  human_revoked_at: string | null;
  human_revoked_reason: string | null;
  human_queue_dismissed_at?: string | null;
  human_queue_dismissed_reason?: string | null;
  human_queue_dismissed_by?: string | null;
  human_response_note: string | null;
  human_resumed: boolean;
  manual_checkpoint_results: TestCheckpointResultDTO[];
  webhook_status?: HumanWebhookDeliveryStatus | null;
  webhook_event_type?: HumanExecutionWebhookEventType | null;
  webhook_dispatched_at?: string | null;
  webhook_last_http_status?: number | null;
  webhook_last_error?: string | null;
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
  deduplicated?: boolean;
  run: TestRunDTO;
  release_qualified: boolean;
  warnings_summary: TestWarningSummaryItem[];
  post_test_self_check: PostTestSelfCheckSummaryDTO;
  checkpoint_stats: TestCheckpointStats;
  failed_checkpoints: TestCheckpointIssueDTO[];
  warning_checkpoints: TestCheckpointIssueDTO[];
  waiting_human_executions: WaitingHumanExecutionDTO[];
  progress: {
    total: number;
    finished: number;
    percent: number;
    counts: Record<TestExecutionStatus, number> & { inherited: number };
  };
  current_stage_key: string | null;
  stages: TestStageProgress[];
  warnings: TestWarningSummaryItem[];
  failures: Array<{
    execution_id: string;
    stage_key: string;
    case_key: string;
    title: string;
    summary: string | null;
    error_detail: string | null;
    artifact_urls: string[];
    linked_task_keys: string[];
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

// --- APM-7: Snapshot & Lineage DTOs ---

export interface ActiveTestRunSnapshotDTO {
  test_run_id: string;
  test_task_id: string;
  root_run_id: string;
  suite_id: string;
  suite_key: string;
  suite_name: string;
  variant_key: string | null;
  spec_ref: string | null;
  scope: TestVariantScope;
  status: TestRunStatus;
  round: number;
  rerun_mode: TestRerunMode;
  version: string;
  build_number: string | null;
  channel: string | null;
  current_stage: string | null;
  current_stage_name: string | null;
  progress: {
    total: number;
    finished: number;
    percent: number;
    counts: Record<TestExecutionStatus, number> & { inherited: number };
  };
  checkpoint_stats: TestCheckpointStats;
  waiting_human_count: number;
  stale_executions_count: number;
  pending_block: boolean;
  started_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BlockedTestRunSnapshotDTO {
  test_run_id: string;
  test_task_id: string;
  root_run_id: string;
  parent_run_id: string | null;
  suite_id: string;
  suite_key: string;
  suite_name: string;
  variant_key: string | null;
  spec_ref: string | null;
  scope: TestVariantScope;
  round: number;
  rerun_mode: TestRerunMode;
  version: string;
  build_number: string | null;
  channel: string | null;
  blocked_stage_key: string | null;
  blocked_stage_name: string | null;
  mode: TestStageMode | null;
  failure_policy: TestFailurePolicy | null;
  blocked_reason: string | null;
  failed_count: number;
  unlinked_failed_count: number;
  failed_case_keys: string[];
  linked_task_keys: string[];
  child_test_task_ids: string[];
  checkpoint_stats: TestCheckpointStats;
  failed_checkpoints: TestCheckpointIssueDTO[];
  warning_checkpoints: TestCheckpointIssueDTO[];
  blocked_at: string | null;
}

export interface UnlinkedFailedExecutionSnapshotDTO {
  test_run_id: string;
  test_task_id: string;
  root_run_id: string;
  round: number;
  run_status: TestRunStatus;
  suite_id: string;
  suite_key: string;
  variant_key: string | null;
  spec_ref: string | null;
  scope: TestVariantScope;
  execution_id: string;
  case_key: string;
  case_title: string;
  stage_key: string;
  stage_name: string;
  summary: string | null;
  error_detail: string | null;
  artifact_ids: string[];
  artifact_urls: string[];
  checkpoint_stats: TestCheckpointStats;
  failed_checkpoints: TestCheckpointIssueDTO[];
  warning_checkpoints: TestCheckpointIssueDTO[];
  version: string;
  build_number: string | null;
  channel: string | null;
  commits: TestBuildArtifact['commits'];
  finished_at: string | null;
}

export interface LineageLinkedTaskDTO {
  id: string;
  key: string;
  title: string;
  type: TaskType;
  priority: number;
  status: TaskStatus;
  human_verification: HumanVerification;
  active_run_id: string | null;
  updated_at: string;
  completed_at: string | null;
}

export interface TestRunLineageFailedExecutionDTO {
  execution_id: string;
  stage_key: string;
  stage_name: string;
  case_key: string;
  case_title: string;
  summary: string | null;
  error_detail: string | null;
  artifact_urls: string[];
  linked_task_keys: string[];
  linked_tasks: LineageLinkedTaskDTO[];
}

export interface TestRunLineageRoundDTO {
  round: number;
  run: TestRunDTO;
  progress: {
    total: number;
    finished: number;
    percent: number;
    counts: Record<TestExecutionStatus, number> & { inherited: number };
  };
  failed_count: number;
  warning_count: number;
  release_qualified: boolean;
  failed_executions: TestRunLineageFailedExecutionDTO[];
  warnings_summary: TestWarningSummaryItem[];
  post_test_self_check: PostTestSelfCheckSummaryDTO;
}

export interface TestRunLineageChainDTO {
  root_run_id: string;
  root_test_task_id: string;
  suite_id: string;
  suite_key: string;
  suite_name: string;
  total_rounds: number;
  latest_round: number;
  latest_test_task_id: string;
  latest_status: TestRunStatus;
  latest_artifact: TestBuildArtifact;
  release_qualified: boolean;
  warnings_summary: TestWarningSummaryItem[];
  post_test_self_check: PostTestSelfCheckSummaryDTO;
  linked_tasks: LineageLinkedTaskDTO[];
  all_linked_tasks_resolved: boolean;
  unlinked_failed_count: number;
  rounds: TestRunLineageRoundDTO[];
}

export interface TestRunLineageResponse {
  generated_at: string;
  project_id: string;
  query: {
    root_run_id?: string;
    version?: string;
    suite_id?: string;
  };
  root_run_id: string | null;
  root_test_task_id: string | null;
  latest_status: TestRunStatus | null;
  release_qualified: boolean;
  warnings_summary: TestWarningSummaryItem[];
  post_test_self_check: PostTestSelfCheckSummaryDTO;
  linked_tasks: LineageLinkedTaskDTO[];
  rounds: TestRunLineageRoundDTO[];
  lineages: TestRunLineageChainDTO[];
}
