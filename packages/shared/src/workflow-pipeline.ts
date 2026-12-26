import { z } from 'zod';
import type { RedactionReason } from './redaction.js';

// =====================================================================
// Workflow Pipelines & Recovery Memory Pool (APM-33)
// Cross-project persistent state machine for multi-stage async workflows
// (e.g. merge -> build -> sign/verify -> Test Hub -> human signoff -> release)
// =====================================================================

export const WorkflowPipelineStatusSchema = z.enum([
  'pending',
  'running',
  'waiting_external',
  'stalled',
  'failed',
  'completed',
  'canceled',
]);
export type WorkflowPipelineStatus = z.infer<typeof WorkflowPipelineStatusSchema>;

export const WorkflowStepStatusSchema = z.enum([
  'pending',
  'running',
  'waiting_external',
  'stalled',
  'failed',
  'completed',
  'canceled',
]);
export type WorkflowStepStatus = z.infer<typeof WorkflowStepStatusSchema>;

export const WorkflowRecoveryActionSchema = z.enum([
  'none',
  'trigger_next_step',
  'resume_stalled_step',
  'retry_failed_step',
  'escalate_human',
]);
export type WorkflowRecoveryAction = z.infer<typeof WorkflowRecoveryActionSchema>;

export const WorkflowAttentionReasonSchema = z.enum([
  'upstream_completed_next_untriggered',
  'step_heartbeat_timeout',
  'step_failed_retryable',
  'retry_limit_exceeded',
  'pipeline_stalled',
]);
export type WorkflowAttentionReason = z.infer<typeof WorkflowAttentionReasonSchema>;

export const WorkflowPipelineWebhookEventTypeSchema = z.enum([
  'workflow_pipeline.stalled',
  'workflow_pipeline.failed_retryable',
  'workflow_pipeline.circuit_broken',
  'workflow_pipeline.recovery_requested',
]);
export type WorkflowPipelineWebhookEventType = z.infer<
  typeof WorkflowPipelineWebhookEventTypeSchema
>;

export const WorkflowStepKeySchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/,
    'step_key must be 1-80 chars of A-Z, a-z, 0-9, ".", "_", "-" and start with a letter or digit',
  );

export const WorkflowIdempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,159}$/,
    'idempotency_key must be 1-160 chars of A-Z, a-z, 0-9, ".", "_", "-", ":", "/", "@"',
  );

export const WorkflowExternalRefScalarSchema = z.union([
  z.string().max(500),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export const WorkflowExternalRefsSchema = z
  .object({
    commit: z.string().trim().max(120).optional(),
    branch: z.string().trim().max(200).optional(),
    build_number: z.string().trim().max(120).optional(),
    version: z.string().trim().max(80).optional(),
    channel: z.string().trim().max(80).optional(),
    variant_key: z.string().trim().max(120).optional(),
    test_run_id: z.string().trim().max(120).optional(),
    test_task_id: z.string().trim().max(120).optional(),
    worker_dispatch_id: z.string().trim().max(200).optional(),
    worker_session_id: z.string().trim().max(200).optional(),
    linked_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
    artifact_urls: z.array(z.string().trim().min(1).max(2000)).max(20).optional(),
    extra: z
      .record(z.string().trim().min(1).max(80), WorkflowExternalRefScalarSchema)
      .optional(),
  })
  .strict();
export type WorkflowExternalRefs = z.infer<typeof WorkflowExternalRefsSchema>;

export const CreateWorkflowStepInputSchema = z.object({
  step_key: WorkflowStepKeySchema,
  title: z.string().trim().min(1).max(200),
  stage_type: z.string().trim().min(1).max(60).default('action'),
  stall_timeout_seconds: z.number().int().min(10).max(604800).optional(),
  max_retries: z.number().int().min(0).max(20).optional(),
  recovery_hint: z.string().trim().max(2000).optional(),
  external_refs: WorkflowExternalRefsSchema.optional(),
});
export type CreateWorkflowStepInput = z.infer<typeof CreateWorkflowStepInputSchema>;

export const CreateWorkflowPipelineSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    pipeline_type: z.string().trim().min(1).max(60).default('release'),
    idempotency_key: WorkflowIdempotencyKeySchema.optional(),
    on_duplicate: z.enum(['return_existing', 'conflict']).default('return_existing'),
    steps: z.array(CreateWorkflowStepInputSchema).min(1).max(50),
    external_refs: WorkflowExternalRefsSchema.optional(),
    linked_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
    stall_timeout_seconds: z.number().int().min(10).max(604800).default(1800),
    max_retries: z.number().int().min(0).max(20).default(3),
    recovery_hint: z.string().trim().max(2000).optional(),
    auto_start_first_step: z.boolean().default(true),
    initial_step_status: z.enum(['running', 'waiting_external']).default('running'),
    worker_dispatch_id: z.string().trim().max(200).optional(),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.steps.forEach((step, idx) => {
      const norm = step.step_key.toLowerCase();
      if (seen.has(norm)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['steps', idx, 'step_key'],
          message: `Duplicate step_key "${step.step_key}" in pipeline`,
        });
      }
      seen.add(norm);
    });
  });
export type CreateWorkflowPipelineInput = z.infer<typeof CreateWorkflowPipelineSchema>;

export const AdvanceWorkflowStepSchema = z.object({
  step_key: WorkflowStepKeySchema.optional(),
  action: z.enum(['start', 'waiting_external', 'complete']).default('complete'),
  auto_start_next: z.boolean().default(false),
  next_step_status: z.enum(['running', 'waiting_external']).default('running'),
  result_summary: z.string().trim().max(4000).optional(),
  recovery_hint: z.string().trim().max(2000).nullable().optional(),
  external_refs: WorkflowExternalRefsSchema.optional(),
  linked_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  stall_timeout_seconds: z.number().int().min(10).max(604800).optional(),
  worker_dispatch_id: z.string().trim().max(200).optional(),
});
export type AdvanceWorkflowStepInput = z.infer<typeof AdvanceWorkflowStepSchema>;

export const HeartbeatWorkflowPipelineSchema = z.object({
  step_key: WorkflowStepKeySchema.optional(),
  status: z.enum(['running', 'waiting_external']).optional(),
  note: z.string().trim().max(2000).optional(),
  recovery_hint: z.string().trim().max(2000).nullable().optional(),
  external_refs: WorkflowExternalRefsSchema.optional(),
  linked_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  stall_timeout_seconds: z.number().int().min(10).max(604800).optional(),
  worker_dispatch_id: z.string().trim().max(200).optional(),
});
export type HeartbeatWorkflowPipelineInput = z.infer<typeof HeartbeatWorkflowPipelineSchema>;

export const FailWorkflowStepSchema = z.object({
  step_key: WorkflowStepKeySchema.optional(),
  error: z.string().trim().min(1).max(4000),
  retryable: z.boolean().default(true),
  recovery_hint: z.string().trim().max(2000).optional(),
  external_refs: WorkflowExternalRefsSchema.optional(),
  linked_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
});
export type FailWorkflowStepInput = z.infer<typeof FailWorkflowStepSchema>;

export const RecoverWorkflowPipelineSchema = z.object({
  step_key: WorkflowStepKeySchema.optional(),
  next_step_status: z.enum(['running', 'waiting_external', 'pending']).default('running'),
  note: z.string().trim().max(2000).optional(),
  recovery_hint: z.string().trim().max(2000).nullable().optional(),
  worker_dispatch_id: z.string().trim().max(200).optional(),
  external_refs: WorkflowExternalRefsSchema.optional(),
  reset_retries: z.boolean().default(false),
  notify_webhook: z.boolean().default(true),
});
export type RecoverWorkflowPipelineInput = z.infer<typeof RecoverWorkflowPipelineSchema>;

export const CancelWorkflowPipelineSchema = z.object({
  reason: z.string().trim().max(2000).optional(),
});
export type CancelWorkflowPipelineInput = z.infer<typeof CancelWorkflowPipelineSchema>;

export const ListWorkflowPipelinesQuerySchema = z.object({
  status: WorkflowPipelineStatusSchema.optional(),
  actionable_only: z.boolean().optional(),
  include_terminal: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});
export type ListWorkflowPipelinesQuery = z.infer<typeof ListWorkflowPipelinesQuerySchema>;

// --- DTOs ---

export interface WorkflowStepDTO {
  id: string;
  pipeline_id: string;
  project_id: string;
  step_order: number;
  step_key: string;
  title: string;
  stage_type: string;
  status: WorkflowStepStatus;
  external_refs: WorkflowExternalRefs;
  heartbeat_at: string | null;
  stall_timeout_seconds: number;
  stalled_for_seconds: number | null;
  retry_count: number;
  max_retries: number;
  recovery_hint: string | null;
  last_error: string | null;
  result_summary: string | null;
  worker_dispatch_id: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkflowPipelineEventDTO {
  id: number;
  pipeline_id: string;
  project_id: string;
  step_key: string | null;
  event_type: string;
  actor_role: string;
  actor_name: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface WorkflowPipelineDTO {
  id: string;
  pipeline_key: string;
  project_id: string;
  idempotency_key: string | null;
  name: string;
  pipeline_type: string;
  status: WorkflowPipelineStatus;
  current_step_key: string | null;
  current_step_title: string | null;
  current_step_status: WorkflowStepStatus | null;
  steps_completed: number;
  steps_total: number;
  external_refs: WorkflowExternalRefs;
  linked_task_keys: string[];
  heartbeat_at: string | null;
  stall_timeout_seconds: number;
  stalled_for_seconds: number | null;
  retry_count: number;
  max_retries: number;
  needs_human_attention: boolean;
  is_actionable: boolean;
  is_stalled: boolean;
  attention_reason: WorkflowAttentionReason | null;
  recovery_action: WorkflowRecoveryAction;
  target_step_key: string | null;
  recovery_hint: string | null;
  last_error: string | null;
  claimed_by_role: string | null;
  claimed_by_name: string | null;
  claimed_dispatch_id: string | null;
  created_by_role: string;
  created_by_name: string;
  redaction_reasons: RedactionReason[];
  started_at: string | null;
  completed_at: string | null;
  canceled_at: string | null;
  canceled_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkflowPipelineDetailResponse {
  pipeline: WorkflowPipelineDTO;
  steps: WorkflowStepDTO[];
  events: WorkflowPipelineEventDTO[];
}

export interface CreateWorkflowPipelineResponse extends WorkflowPipelineDetailResponse {
  deduplicated: boolean;
}

export interface WorkflowPipelineListResponse {
  pipelines: WorkflowPipelineDTO[];
  total: number;
  limit: number;
  offset: number;
}

/**
 * APM-18 compliant ultra-compact pipeline summary included in `get_project_snapshot`.
 * Strictly omits event history, step arrays, and large free-form logs.
 */
export interface WorkflowPipelineSnapshotDTO {
  id: string;
  pipeline_key: string;
  project_id: string;
  name: string;
  pipeline_type: string;
  status: WorkflowPipelineStatus;
  current_step_key: string | null;
  current_step_title: string | null;
  current_step_status: WorkflowStepStatus | null;
  steps_completed: number;
  steps_total: number;
  build_number: string | null;
  test_run_id: string | null;
  linked_task_keys: string[];
  heartbeat_at: string | null;
  stall_timeout_seconds: number;
  stalled_for_seconds: number | null;
  retry_count: number;
  max_retries: number;
  needs_human_attention: boolean;
  attention_reason: WorkflowAttentionReason | null;
  recovery_action: WorkflowRecoveryAction;
  target_step_key: string | null;
  recovery_hint: string | null;
  updated_at: string;
}

export interface WorkflowPipelineCountsDTO {
  active: number;
  stalled: number;
  actionable: number;
  needs_human_attention: number;
  completed: number;
  canceled: number;
}

export interface WorkflowPipelineWebhookPayload {
  event_type: WorkflowPipelineWebhookEventType;
  event_id: string;
  event_key: string;
  project_id: string;
  pipeline_id: string;
  pipeline_key: string;
  pipeline_name: string;
  pipeline_status: WorkflowPipelineStatus;
  step_key: string | null;
  target_step_key: string | null;
  attention_reason: WorkflowAttentionReason | null;
  recovery_action: WorkflowRecoveryAction;
  recovery_hint: string | null;
  retry_count: number;
  max_retries: number;
  needs_human_attention: boolean;
  build_number: string | null;
  test_run_id: string | null;
  linked_task_keys: string[];
  triggered_at: string;
  actor_role?: string;
  actor_name?: string;
}
