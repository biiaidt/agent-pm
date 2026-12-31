import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  AbortRunSchema,
  AcceptanceCriterionSchema,
  AndonScopeSchema,
  ArtifactKindSchema,
  AuditorEvidenceSummarySchema,
  BuildResultSchema,
  ClaimTaskSchema,
  CompensateSubmissionSchema,
  ContextCategorySchema,
  DedupeCheckInputSchema,
  DedupeClassificationSchema,
  HeartbeatRunSchema,
  ImpactScopeCoverageSchema,
  ImplementationDiffSchema,
  KNOWLEDGE_ONE_LINER_MAX_CHARS,
  KnowledgeAppliesToSchema,
  KnowledgeKindSchema,
  KnowledgePrioritySchema,
  KnowledgeProposalActionSchema,
  KnowledgeProposalDecisionSchema,
  KnowledgeSlugSchema,
  KnowledgeStatusFilterSchema,
  MeasurementCheckSchema,
  MeasurementClaimSchema,
  MeasurementSpecSchema,
  RecoverStaleRunSchema,
  RepoDiffSummarySchema,
  ReproAttemptInputSchema,
  ReproGateStateSchema,
  RequirementMatrixItemSchema,
  ReviewableSubmissionStatusSchema,
  ReviewSkillDistillationCandidateSchema,
  ScanSkillDistillationSchema,
  SkillDistillationStatusFilterSchema,
  SnapshotDetailLevelSchema,
  SourceCoordinatesSchema,
  SubmissionCategorySchema,
  TaskStatusSchema,
  TaskTypeSchema,
  TestResultSchema,
  TriageCategorySchema,
  UpdateReproGateSchema,
  UpsertContextBlockSchema,
  VerificationTierSchema,
  VerifyExistingFixResultSchema,
  CancelTestRunSchema,
  ClaimTestCaseSchema,
  CleanupHumanQueueBatchSchema,
  CreateTestRunSchema,
  HeartbeatTestExecutionSchema,
  HumanQueueQuerySchema,
  ImportTestSuiteSchema,
  LinkTestExecutionTaskSchema,
  PauseTestExecutionForHumanSchema,
  PreviewDerivedSuiteSchema,
  RecoverStaleTestExecutionSchema,
  ReportTestResultSchema,
  RequestHumanExecutionRefreshSchema,
  RerunTestRunSchema,
  ResumeTestExecutionFromHumanSchema,
  StartHumanTestExecutionsSchema,
  TestArtifactKindSchema,
  TestBuildArtifactOverrideSchema,
  TestKeySchema,
  TestRerunModeSchema,
  TestRunStatusSchema,
  TestVariantScopeSchema,
  AdvanceWorkflowStepSchema,
  CancelWorkflowPipelineSchema,
  CreateWorkflowPipelineSchema,
  FailWorkflowStepSchema,
  GlobalSkillSlugSchema,
  GlobalSkillStatusFilterSchema,
  HeartbeatWorkflowPipelineSchema,
  ListWorkflowPipelinesQuerySchema,
  RecoverWorkflowPipelineSchema,
  ConversationChatStatusSchema,
  ConversationMessageSourceSchema,
  ConversationRouteScenarioSchema,
  ConversationRouteStatusSchema,
  ConversationTopicCategorySchema,
  ConversationTopicStatusSchema,
  ManageTopicChatBindingBaseSchema,
  PlanGroupConversationRouteBaseSchema,
  RecordConversationRouteResultSchema,
  UpsertConversationTopicBaseSchema,
} from '@agent-pm/shared';
import { z } from 'zod';
import type { AuthActor } from './auth.js';
import type { ConversationsService } from './conversations.js';
import { HttpError, isHttpError } from './errors.js';
import type { GlobalSkillsService } from './global-skills.js';
import { MAX_ARTIFACT_BYTES, type AgentPmService } from './service.js';
import type { TestHubService } from './test-hub.js';
import type { WorkflowPipelineService } from './workflow-pipeline.js';

function jsonResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err: unknown) {
  let payload: Record<string, unknown>;
  if (isHttpError(err)) {
    const extra: Record<string, unknown> = {};
    if (err.details && typeof err.details === 'object' && !Array.isArray(err.details)) {
      const detailsObj = err.details as Record<string, unknown>;
      if ('existing_run' in detailsObj) {
        extra.code = err.code;
        extra.existing_run = detailsObj.existing_run;
      }
      if ('existing_pipeline' in detailsObj) {
        extra.code = err.code;
        extra.existing_pipeline = detailsObj.existing_pipeline;
      }
      if ('linked_task_key' in detailsObj) {
        extra.code = err.code;
        extra.linked_task_key = detailsObj.linked_task_key;
      }
    }
    payload = {
      error: err.code,
      ...extra,
      status: err.status,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    };
  } else {
    payload = {
      error: 'INTERNAL_ERROR',
      message: err instanceof Error ? err.message : String(err),
    };
  }
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

async function runTool(fn: () => unknown) {
  try {
    return jsonResult(await fn());
  } catch (err) {
    return errorResult(err);
  }
}

export function createMcpServer(
  service: AgentPmService,
  actor: AuthActor,
  testHub?: TestHubService,
  workflowPipelines?: WorkflowPipelineService,
  globalSkills?: GlobalSkillsService,
  conversations?: ConversationsService,
): McpServer {
  const server = new McpServer({
    name: 'agent-pm',
    version: '0.1.0',
  });

  // 1. list_projects
  server.registerTool(
    'list_projects',
    {
      description: 'List all projects accessible to the caller token.',
      inputSchema: {},
    },
    async () => runTool(() => ({ projects: service.listProjects(actor) })),
  );

  // 2. get_project_snapshot
  server.registerTool(
    'get_project_snapshot',
    {
      description:
        'Return compact orchestrator snapshot: capacity, active/stale runs, queues (default detail_level="summary" with lightweight task/run fields excluding description & acceptance_criteria; queues.awaiting_device_test defaults to [] unless include_awaiting_device_test=true while counts.awaiting_device_test stays exact; pass detail_level="full" for legacy full records), counts, pending_submissions_count, context_index, Test Hub active/blocked/unlinked/waiting_human summaries, plus APM-33 compact workflow pipeline recovery summaries (active_pipelines, stalled_pipelines, actionable_pipelines, pipeline_counts).',
      inputSchema: {
        project_id: z.string().min(1),
        capabilities: z.array(z.string()).optional(),
        host: z.string().optional(),
        detail_level: SnapshotDetailLevelSchema.optional(),
        include_awaiting_device_test: z.boolean().optional(),
      },
    },
    async ({ project_id, capabilities, host, detail_level, include_awaiting_device_test }) =>
      runTool(() =>
        service.getProjectSnapshot(
          project_id,
          { capabilities, host, detail_level, include_awaiting_device_test },
          actor,
        ),
      ),
  );

  // 3. get_project_context
  server.registerTool(
    'get_project_context',
    {
      description:
        'Progressive disclosure read & hybrid FTS5 trigram + CJK short-term search of project knowledge/context blocks filtered by slugs, tags, category, query, kind, status (default "active"), repos, modules, and include_content (default true for full content; false returns first-hop lightweight cards with snippets).',
      inputSchema: {
        project_id: z.string().min(1),
        slugs: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        category: ContextCategorySchema.optional(),
        query: z.string().max(500).optional(),
        kind: KnowledgeKindSchema.optional(),
        status: KnowledgeStatusFilterSchema.optional(),
        repos: z.array(z.string()).optional(),
        modules: z.array(z.string()).optional(),
        include_content: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async ({
      project_id,
      slugs,
      tags,
      category,
      query,
      kind,
      status,
      repos,
      modules,
      include_content,
      limit,
    }) =>
      runTool(() => ({
        blocks: service.getContextBlocks(
          project_id,
          { slugs, tags, category, query, kind, status, repos, modules, include_content, limit },
          actor,
        ),
      })),
  );

  // 3b. get_task_knowledge_pack (APM-25 #1)
  server.registerTool(
    'get_task_knowledge_pack',
    {
      description:
        'Assemble a strictly budgeted, active-only layered task knowledge pack (default max_chars=8000, clamped 1000..16000): L0 20% redlines (merged & deduped with projects.redlines_json), L1 30% topology/repo-targeted core context, L2 35% + unused rollover task-relevant entries (EN+CJK bigram matching with empty target_repos fallback), L3 15% index-only cards. Always returns budget, omitted_count, omitted_slugs, and truncation_summary.',
      inputSchema: {
        project_id: z.string().min(1).optional(),
        task_key: z.string().min(1).optional(),
        query: z.string().max(500).optional(),
        target_repos: z.array(z.string()).optional(),
        modules: z.array(z.string()).optional(),
        max_chars: z.number().int().optional(),
      },
    },
    async (input) => runTool(() => service.getTaskKnowledgePack(input, actor)),
  );

  // 3c. propose_knowledge_entry (APM-25 #2)
  server.registerTool(
    'propose_knowledge_entry',
    {
      description:
        'Submit a knowledge base change proposal (create | update | deprecate) into the isolated knowledge_proposals queue without mutating active project_contexts. Enforces RBAC (worker/orchestrator/admin; member 403), APM-20 assertNoSecrets (422) + redactBody, (project_id, target_slug) dedupe (same proposer idempotent overwrite, identical active content_sha256 -> 409 NO_EFFECTIVE_CHANGE, other proposer -> 409 DUPLICATE_PENDING_PROPOSAL), and anti-spam quotas (<=50 pending/project, <=5/run).',
      inputSchema: {
        project_id: z.string().min(1),
        action: KnowledgeProposalActionSchema,
        target_slug: KnowledgeSlugSchema,
        title: z.string().trim().min(1).max(160).optional(),
        kind: KnowledgeKindSchema.optional(),
        category: ContextCategorySchema.optional(),
        priority: KnowledgePrioritySchema.optional(),
        one_liner: z.string().trim().min(1).max(KNOWLEDGE_ONE_LINER_MAX_CHARS).optional(),
        summary: z.string().trim().min(1).max(500).optional(),
        content: z.string().min(1).max(200000).optional(),
        tags: z.array(z.string().trim().min(1).max(40)).optional(),
        applies_to: KnowledgeAppliesToSchema.optional(),
        source_task_keys: z.array(z.string().trim().min(1).max(40)).optional(),
        superseded_by: KnowledgeSlugSchema.nullable().optional(),
        rationale: z.string().trim().min(1).max(2000),
        source_run_id: z.string().trim().min(1).max(120).optional(),
      },
    },
    async ({ project_id, ...proposalInput }) =>
      runTool(() => service.proposeKnowledgeEntry(project_id, proposalInput, actor)),
  );

  // 3d. review_knowledge_candidate (APM-25 #3)
  server.registerTool(
    'review_knowledge_candidate',
    {
      description:
        'Approve or reject a pending knowledge proposal (admin/orchestrator only; workers & members 403). On approve, atomically updates project_contexts, records a project_context_revisions snapshot, and synchronizes project_contexts_fts inside a single immediate transaction.',
      inputSchema: {
        proposal_id: z.string().min(1),
        decision: KnowledgeProposalDecisionSchema,
        review_note: z.string().trim().max(2000).optional(),
        title: z.string().trim().min(1).max(160).optional(),
        kind: KnowledgeKindSchema.optional(),
        category: ContextCategorySchema.optional(),
        priority: KnowledgePrioritySchema.optional(),
        one_liner: z.string().trim().min(1).max(KNOWLEDGE_ONE_LINER_MAX_CHARS).optional(),
        summary: z.string().trim().min(1).max(500).optional(),
        content: z.string().min(1).max(200000).optional(),
        tags: z.array(z.string().trim().min(1).max(40)).optional(),
        applies_to: KnowledgeAppliesToSchema.optional(),
        source_task_keys: z.array(z.string().trim().min(1).max(40)).optional(),
        superseded_by: KnowledgeSlugSchema.nullable().optional(),
      },
    },
    async ({ proposal_id, ...reviewInput }) =>
      runTool(() => service.reviewKnowledgeCandidate(proposal_id, reviewInput, actor)),
  );

  // 3e. list_skill_distillation_candidates (APM-41 #1)
  server.registerTool(
    'list_skill_distillation_candidates',
    {
      description:
        'List 0-Token auto-sniffed and worker-proposed skill distillation candidates for a project (filtered by status: pending | approved | rejected | ignored | all), including source_task_keys, repeated_paths, repeated_commands, recommended_scope ("project" or "global_candidate"), target_skill_hint, cooldown_until, and linked_task_key.',
      inputSchema: {
        project_id: z.string().min(1),
        status: SkillDistillationStatusFilterSchema.optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async ({ project_id, status, limit, offset }) =>
      runTool(() =>
        service.listSkillDistillationCandidates(project_id, { status, limit, offset }, actor),
      ),
  );

  // 3f. scan_skill_distillation (APM-41 #2)
  server.registerTool(
    'scan_skill_distillation',
    {
      description:
        'Run the deterministic 0-Token skill distillation sniffer over recent project reports, failure handoffs, and skill-candidate knowledge proposals. Pass dry_run=true for read-only preview (allowed for workers); dry_run=false persists/updates deduplicated candidates (admin/orchestrator only).',
      inputSchema: {
        project_id: z.string().min(1),
        ...ScanSkillDistillationSchema.shape,
      },
    },
    async ({ project_id, ...scanInput }) =>
      runTool(() => service.scanSkillDistillation(project_id, scanInput, actor)),
  );

  // 3g. review_skill_distillation_candidate (APM-41 #3)
  server.registerTool(
    'review_skill_distillation_candidate',
    {
      description:
        'Approve, reject, or ignore a skill distillation candidate (admin/orchestrator ONLY; workers & members 403). On approve, atomically creates a structured project-level thin Skill (<=200 lines) + parameterized CLI improvement Ticket with anti-bloat guardrails, writes back linked_task_key, and rejects duplicate approvals with 409 SKILL_CANDIDATE_ALREADY_APPROVED. On reject/ignore, sets a cooldown window.',
      inputSchema: {
        candidate_id: z.string().min(1),
        ...ReviewSkillDistillationCandidateSchema.shape,
      },
    },
    async ({ candidate_id, ...reviewInput }) =>
      runTool(() => service.reviewSkillDistillationCandidate(candidate_id, reviewInput, actor)),
  );

  // 4. upsert_project_context
  server.registerTool(
    'upsert_project_context',
    {
      description: 'Create or update a project context markdown block by slug (admin/orchestrator only).',
      inputSchema: {
        project_id: z.string().min(1),
        ...UpsertContextBlockSchema.shape,
      },
    },
    async ({ project_id, ...block }) =>
      runTool(() => service.upsertContextBlock(project_id, block, actor)),
  );

  // 5. create_task
  server.registerTool(
    'create_task',
    {
      description:
        'Create a new task in a project with atomic key sequence allocation (admin/orchestrator only). Passing source_test_execution_id (or source_test_run_id + source_test_case_key) automatically links the new task key back to test_executions.linked_task_keys and rejects duplicate active fix tickets with 409 DUPLICATE_TEST_FIX_TASK unless allow_duplicate_test_ticket=true.',
      inputSchema: {
        project_id: z.string().min(1),
        title: z.string().min(1).max(200),
        description: z.string().max(50000).optional(),
        type: TaskTypeSchema.optional(),
        priority: z.number().int().min(0).max(3).optional(),
        status: z.enum(['draft', 'ready', 'blocked']).optional(),
        auto_dispatch: z.boolean().optional(),
        acceptance_criteria: z.array(AcceptanceCriterionSchema).optional(),
        measurements_spec: z.array(MeasurementSpecSchema).optional(),
        required_capabilities: z.array(z.string().min(1).max(60)).optional(),
        target_repos: z.array(z.string().min(1).max(120)).optional(),
        blocked_by: z.array(z.string().min(1).max(40)).optional(),
        related_to: z.array(z.string().min(1).max(40)).optional(),
        max_retries: z.number().int().min(0).max(10).optional(),
        source_submission_id: z.string().trim().min(1).max(80).optional(),
        reporter_name: z.string().trim().min(1).max(120).optional(),
        source_test_run_id: z.string().trim().min(1).max(120).optional(),
        source_test_execution_id: z.string().trim().min(1).max(120).optional(),
        source_test_case_key: z.string().trim().min(1).max(80).optional(),
        allow_duplicate_test_ticket: z.boolean().optional(),
      },
    },
    async ({ project_id, ...taskInput }) =>
      runTool(() => service.createTask(project_id, taskInput, actor)),
  );

  // 6. get_task_detail
  server.registerTool(
    'get_task_detail',
    {
      description: 'Fetch full task detail by task key (e.g., SV-1) or id, including blockers, runs, reports, audits, artifacts, and events.',
      inputSchema: {
        task_key: z.string().min(1),
      },
    },
    async ({ task_key }) => runTool(() => service.getTaskDetail(task_key, actor)),
  );

  // 7. update_task
  server.registerTool(
    'update_task',
    {
      description: 'Update task metadata or status with state machine validation (workers forbidden).',
      inputSchema: {
        task_key: z.string().min(1),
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
      },
    },
    async ({ task_key, ...updates }) =>
      runTool(() => service.updateTask(task_key, updates, actor)),
  );

  // 8. claim_task
  server.registerTool(
    'claim_task',
    {
      description: 'Atomically claim a ready task and start an agent run lease, enforcing blockers and project max_concurrency.',
      inputSchema: {
        task_key: z.string().min(1),
        ...ClaimTaskSchema.shape,
      },
    },
    async ({ task_key, ...claimInput }) =>
      runTool(() => service.claimTask(task_key, claimInput, actor)),
  );

  // 9. heartbeat_run
  server.registerTool(
    'heartbeat_run',
    {
      description: 'Update active run phase/note and extend its lease expiration.',
      inputSchema: {
        run_id: z.string().min(1),
        ...HeartbeatRunSchema.shape,
      },
    },
    async ({ run_id, ...hbInput }) =>
      runTool(() => service.heartbeatRun(run_id, hbInput, actor)),
  );

  // 10. upload_run_artifact
  server.registerTool(
    'upload_run_artifact',
    {
      description:
        'Upload an evidence artifact (log/JSON/text via content_text, or screenshot/binary via content_base64 — mutually exclusive) to an agent run. Enforces 25MB max size (413), secret scanning on filenames and text/JSON/SVG payloads (422), and project_ids scope (403). Returns { artifact_id, artifact } so the worker can reference artifact_id or filename in submit_run_report.evidence_refs.',
      inputSchema: {
        run_id: z.string().min(1),
        kind: ArtifactKindSchema.optional(),
        filename: z.string().min(1).max(200),
        mime_type: z.string().max(120).optional(),
        content_text: z.string().optional(),
        content_base64: z.string().min(1).optional(),
      },
    },
    async ({ run_id, ...artifactInput }) =>
      runTool(() => {
        const artifact = service.uploadRunArtifact(run_id, artifactInput, actor);
        return {
          artifact_id: artifact.id,
          artifact,
        };
      }),
  );

  // 11. submit_run_report
  server.registerTool(
    'submit_run_report',
    {
      description:
        'Submit the strict structured worker run report and move the task to in_audit. Rejects leaked secrets with 422. If required structured sections are missing, atomically persists a synthetic failure_handoff before returning 400 VALIDATION_ERROR.',
      inputSchema: {
        run_id: z.string().min(1),
        summary: z.string().max(5000).optional(),
        conversation_id: z.string().max(200).optional(),
        requirement_matrix: z.array(RequirementMatrixItemSchema).optional(),
        implementation_diffs: z.array(ImplementationDiffSchema).optional(),
        no_diff_confirmed: z.boolean().optional(),
        build_results: z.array(BuildResultSchema).optional(),
        test_results: z.array(TestResultSchema).optional(),
        diff_summary: z
          .object({
            repos: z.array(RepoDiffSummarySchema),
          })
          .optional(),
        device_test_checklist: z.array(z.string()).optional(),
        measurements_claims: z.array(MeasurementClaimSchema).optional(),
        verification_tier: VerificationTierSchema.optional(),
        verification_notes: z.string().max(5000).optional(),
        impact_scope_coverage: ImpactScopeCoverageSchema.optional(),
      },
    },
    async ({ run_id, ...report }) =>
      runTool(() => service.submitRunReport(run_id, report, actor)),
  );

  // 11b. record_measurement_checks
  server.registerTool(
    'record_measurement_checks',
    {
      description:
        'Record externally verified measurement_checks[] or trigger sandboxed server-side re-check (execute=true) of task.measurements_spec against run report measurements_claims[]. Admin/orchestrator only (workers 403).',
      inputSchema: {
        run_id: z.string().min(1),
        checks: z.array(MeasurementCheckSchema).optional(),
        execute: z.boolean().optional(),
        cwd: z.string().trim().min(1).max(500).optional(),
      },
    },
    async ({ run_id, ...checkInput }) =>
      runTool(() => service.recordMeasurementChecks(run_id, checkInput, actor)),
  );

  // 11c. get_run_audit_gate
  server.registerTool(
    'get_run_audit_gate',
    {
      description:
        'Inspect the APM-20 verification_tier & measurement reconciliation gate plus APM-54 blind-audit transcript verification, host screenshot source check, and impact_scope_coverage status before submitting an audit verdict.',
      inputSchema: {
        run_id: z.string().min(1),
        auditor_conversation_id: z.string().max(200).optional(),
      },
    },
    async ({ run_id, auditor_conversation_id }) =>
      runTool(() =>
        service.getRunAuditGate(run_id, actor, {
          ...(auditor_conversation_id !== undefined
            ? { auditor_conversation_id }
            : {}),
        }),
      ),
  );

  // 11. submit_audit_verdict
  server.registerTool(
    'submit_audit_verdict',
    {
      description:
        'Submit a 3-axis orchestrator audit verdict (admin/orchestrator only). decision="pass" enforces APM-54 anti-cheat gates (non-empty/non-self auditor_conversation_id, local transcript real tool/image inspection counts or cross-host auditor_evidence_summary, native host screenshot & impact scope checks) and auto-transitions task to done with human_verification="pending".',
      inputSchema: {
        run_id: z.string().min(1),
        auditor_conversation_id: z.string().max(200).optional(),
        rationality: z.object({
          status: z.enum(['pass', 'warn', 'fail']),
          notes: z.string().min(1).max(5000),
        }),
        completeness: z.object({
          status: z.enum(['pass', 'warn', 'fail']),
          missing_items: z.array(z.string()).optional(),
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
      },
    },
    async ({ run_id, ...verdict }) =>
      runTool(() => service.submitAuditVerdict(run_id, verdict, actor)),
  );

  // 12. recover_stale_run
  server.registerTool(
    'recover_stale_run',
    {
      description:
        'Mark a stale/stuck run as recovered, atomically persist a synthetic failure_handoff, and release the task lock to ready or blocked (admin/orchestrator only).',
      inputSchema: {
        run_id: z.string().min(1),
        ...RecoverStaleRunSchema.shape,
      },
    },
    async ({ run_id, ...input }) =>
      runTool(() => service.recoverStaleRun(run_id, input, actor)),
  );

  // 12b. abort_run
  server.registerTool(
    'abort_run',
    {
      description:
        'Abort an active/stale run that terminated abnormally without a structured report, atomically persisting a synthetic failure_handoff and releasing the task lock.',
      inputSchema: {
        run_id: z.string().min(1),
        ...AbortRunSchema.shape,
      },
    },
    async ({ run_id, ...input }) => runTool(() => service.abortRun(run_id, input, actor)),
  );

  // 12c. Andon (Stop-the-line) tools
  server.registerTool(
    'raise_andon',
    {
      description:
        'Pull the global or project-level Andon stop-the-line cord to halt new task/test claims (409 ANDON_ACTIVE) while allowing running work to finish cleanly. Requires non-empty reason (truncated to <=500 chars).',
      inputSchema: {
        scope: AndonScopeSchema.optional(),
        project_id: z.string().trim().min(1).max(60).optional(),
        reason: z.string(),
        source_run_id: z.string().trim().min(1).max(120).optional(),
      },
    },
    async (input) => runTool(() => service.raiseAndon(input, actor)),
  );

  server.registerTool(
    'clear_andon',
    {
      description:
        'Clear an active global or project-level Andon cord to resume new task/test claims. Admin/orchestrator only (workers receive 403 FORBIDDEN).',
      inputSchema: {
        scope: AndonScopeSchema.optional(),
        project_id: z.string().trim().min(1).max(60).optional(),
        note: z.string().max(1000).optional(),
      },
    },
    async (input) => runTool(() => service.clearAndon(input, actor)),
  );

  server.registerTool(
    'get_andon_status',
    {
      description:
        'Query current global and optional project-level Andon stop-the-line state.',
      inputSchema: {
        project_id: z.string().trim().min(1).max(60).optional(),
      },
    },
    async ({ project_id }) => runTool(() => service.getAndonStatus(project_id, actor)),
  );

  // 13. list_submissions
  server.registerTool(
    'list_submissions',
    {
      description:
        'List problem inbox submissions with attachments metadata (defaults to status="pending_review"; pass status="all" for all statuses). Admin/orchestrator only; enforces token project_ids scope.',
      inputSchema: {
        project_id: z.string().min(1).optional(),
        status: z.string().optional(),
        submitted_by: z.string().optional(),
        search: z.string().optional(),
        sort: z.enum(['asc', 'desc']).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async (filters) => runTool(() => service.listSubmissions(filters, actor)),
  );

  // 14. get_submission_detail
  server.registerTool(
    'get_submission_detail',
    {
      description:
        'Fetch full detail of a single submission by id, including attachment metadata and download URLs. Admin/orchestrator only; enforces token project_ids scope.',
      inputSchema: {
        submission_id: z.string().min(1),
      },
    },
    async ({ submission_id }) => runTool(() => service.getSubmission(submission_id, actor)),
  );

  // 15. review_submission
  server.registerTool(
    'review_submission',
    {
      description:
        'Write back AI/admin review status, triage category, receipt tag, dedupe classification, and repro gate conclusions for a submission. Admin/orchestrator only; enforces immutable source_coordinates, confident_duplicate block, double-repro gate, project_ids scope, and secret scanning.',
      inputSchema: {
        submission_id: z.string().min(1),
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
      },
    },
    async ({ submission_id, ...reviewInput }) =>
      runTool(() => service.reviewSubmission(submission_id, reviewInput, actor)),
  );

  // 15b. create_submission (APM-21)
  server.registerTool(
    'create_submission',
    {
      description:
        'Create a problem inbox submission with optional immutable source_coordinates (permalink idempotency), triage signals, and repro_gate settings. Admin/orchestrator/member only (workers 403).',
      inputSchema: {
        project_id: z.string().min(1),
        title: z.string().trim().min(1).max(200),
        category: SubmissionCategorySchema.optional(),
        description: z.string().max(50000).optional(),
        source_coordinates: SourceCoordinatesSchema.optional(),
        triage_category: TriageCategorySchema.optional(),
        error_signature: z.string().trim().max(500).optional(),
        module_area: z.string().trim().max(200).optional(),
        trigger_path: z.string().trim().max(500).optional(),
        symptom_keywords: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
        require_repro_gate: z.boolean().optional(),
        candidate_fix_ref: z.string().trim().min(1).max(500).optional(),
        external_owner: z.string().trim().min(1).max(200).optional(),
      },
    },
    async ({ project_id, ...submissionInput }) =>
      runTool(() => service.createSubmission(project_id, submissionInput, actor)),
  );

  // 15c. dedupe_check_submission (APM-21 AC-2)
  server.registerTool(
    'dedupe_check_submission',
    {
      description:
        'Run multi-dimensional duplicate check on a submission (error_signature, module_area, trigger_path, symptom_keywords, time_window_hours) returning confident_duplicate | possibly_related | weak_resemblance | no_match. On confident_duplicate, automatically appends source link & increments recurrence_count++ on the existing record and blocks duplicate ticket creation. Admin/orchestrator only (workers 403).',
      inputSchema: {
        submission_id: z.string().min(1),
        ...DedupeCheckInputSchema.shape,
      },
    },
    async ({ submission_id, ...dedupeInput }) =>
      runTool(() => service.dedupeCheckSubmission(submission_id, dedupeInput, actor)),
  );

  // 15d. record_submission_repro_attempt (APM-21 AC-3)
  server.registerTool(
    'record_submission_repro_attempt',
    {
      description:
        'Record an independent reproduction attempt on a submission (steps, expected vs observed divergence_point, state_cross_check, evidence_refs). Upgrades repro_gate to repro_confirmed once >= 2 independent confirmed reproductions exist. Admin/orchestrator only (workers 403).',
      inputSchema: {
        submission_id: z.string().min(1),
        ...ReproAttemptInputSchema.shape,
      },
    },
    async ({ submission_id, ...attemptInput }) =>
      runTool(() => service.recordSubmissionReproAttempt(submission_id, attemptInput, actor)),
  );

  // 15e. update_submission_repro_gate (APM-21 AC-3)
  server.registerTool(
    'update_submission_repro_gate',
    {
      description:
        'Update a submission repro_gate state (pending | reproducing | repro_confirmed | could_not_reproduce | blocked | verify_existing_fix | owned_externally), candidate_fix_ref, external_owner, or require_repro_gate. Enforces >= 2 independent repros for repro_confirmed. Admin/orchestrator only (workers 403).',
      inputSchema: {
        submission_id: z.string().min(1),
        ...UpdateReproGateSchema.shape,
      },
    },
    async ({ submission_id, ...gateInput }) =>
      runTool(() => service.updateSubmissionReproGate(submission_id, gateInput, actor)),
  );

  // 15f. compensate_submission (APM-21 AC-4)
  server.registerTool(
    'compensate_submission',
    {
      description:
        'Atomically cancel newly created linked fix ticket(s), clear linkage, and roll back submission status when downstream channel receipt posting fails. Admin/orchestrator only (workers 403).',
      inputSchema: {
        submission_id: z.string().min(1),
        ...CompensateSubmissionSchema.shape,
      },
    },
    async ({ submission_id, ...compInput }) =>
      runTool(() => service.compensateSubmission(submission_id, compInput, actor)),
  );

  if (testHub) {
    registerTestHubTools(server, testHub, actor);
  }
  if (workflowPipelines) {
    registerWorkflowPipelineTools(server, workflowPipelines, actor);
  }
  if (globalSkills) {
    registerGlobalSkillTools(server, globalSkills, actor);
  }
  if (conversations) {
    registerConversationTools(server, conversations, actor);
  }

  return server;
}

/**
 * APM-6 Test Hub MCP tools (13). Role/project-scope enforcement lives in
 * TestHubService so REST and MCP share identical 403/422 semantics.
 */
function registerTestHubTools(server: McpServer, testHub: TestHubService, actor: AuthActor): void {
  server.registerTool(
    'list_test_suites',
    {
      description: 'List Test Hub suites (pipelines) of a project with stage/case counts. Admin/orchestrator only (workers 403).',
      inputSchema: { project_id: z.string().min(1) },
    },
    async ({ project_id }) => runTool(() => ({ suites: testHub.listSuites(project_id, actor) })),
  );

  server.registerTool(
    'get_test_suite',
    {
      description: 'Fetch one Test Hub suite with ordered stages (serial/parallel, failure_policy) and cases. Admin/orchestrator only.',
      inputSchema: { suite_id: z.string().min(1) },
    },
    async ({ suite_id }) => runTool(() => testHub.getSuite(suite_id, actor)),
  );

  server.registerTool(
    'import_test_suites',
    {
      description:
        'Idempotent JSON bulk upsert of suites/stages/cases keyed by suite_key/stage_key/case_key (prune=true deletes stages/cases absent from payload). Admin/orchestrator only; secrets rejected with 422. Enforces APM-38 admission hard gate (422 HUMAN_ACTION_TYPE_FORBIDDEN / HUMAN_VERIFICATION_FORBIDDEN): forbids device_verify, custom, or subjective/external-device manual verification tasks in templates (only controlled test-driven external cooperation login | payment | auth_challenge is allowed; un-automatable tests should report warning skip instead).',
      inputSchema: {
        project_id: z.string().min(1),
        suites: z.array(ImportTestSuiteSchema).min(1).max(50),
        prune: z.boolean().optional(),
      },
    },
    async ({ project_id, ...payload }) => runTool(() => testHub.importSuites(project_id, payload, actor)),
  );

  server.registerTool(
    'export_test_suites',
    {
      description: 'Export suites as import-compatible JSON (optionally a single suite_id). Admin/orchestrator only.',
      inputSchema: { project_id: z.string().min(1), suite_id: z.string().optional() },
    },
    async ({ project_id, suite_id }) => runTool(() => testHub.exportSuites(project_id, { suite_id }, actor)),
  );

  server.registerTool(
    'delete_test_suite',
    {
      description: 'Delete a Test Hub suite template (existing runs keep their frozen snapshot). Admin/orchestrator only.',
      inputSchema: { suite_id: z.string().min(1) },
    },
    async ({ suite_id }) => runTool(() => testHub.deleteSuite(suite_id, actor)),
  );

  server.registerTool(
    'create_test_run',
    {
      description:
        'Create a Test Run for a released build: derives Base + Variant (variant_key, spec_ref, scope[full|delta_plus_smoke]), freezes 100% concrete checkpoints & enabled stages/cases, automatically creates or links an idempotent WP-* workflow pipeline (auto_stages -> human_signoff -> release_summary, or attaches explicit pipeline_id), and returns a unique test_task_id (TR-<KEY_PREFIX>-<SEQ>). Atomically blocks concurrent duplicate runs (409 ACTIVE_TEST_RUN_EXISTS / DUPLICATE_RERUN_CONFLICT with existing_run summary; no seq burned) unless force_new/allow_concurrent=true. Supports optional idempotency_key (replays return the same run with deduplicated=true). Admin/orchestrator only.',
      inputSchema: { project_id: z.string().min(1), ...CreateTestRunSchema.shape },
    },
    async ({ project_id, ...input }) => runTool(() => testHub.createTestRun(project_id, input, actor)),
  );

  server.registerTool(
    'list_test_runs',
    {
      description: 'List Test Runs of a project (newest first). Admin/orchestrator only.',
      inputSchema: {
        project_id: z.string().min(1),
        suite_id: z.string().optional(),
        status: TestRunStatusSchema.optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async ({ project_id, ...filters }) =>
      runTool(() => ({ runs: testHub.listTestRuns(project_id, filters, actor) })),
  );

  server.registerTool(
    'get_test_run_status',
    {
      description:
        'Real-time Test Run status grouped by stage: per-execution state, progress, warnings list, post_test_self_check («测后自验提醒（Warning 跳过项）» aggregating skipped warning cases & checkpoints with skip_reason, variant/channel, and modules), failures, pending finish_stage_then_block info, blocked detail and stale leases. Workers allowed within project scope.',
      inputSchema: { test_task_id: z.string().min(1) },
    },
    async ({ test_task_id }) => runTool(() => testHub.getTestRunStatus(test_task_id, actor)),
  );

  server.registerTool(
    'claim_next_test_case',
    {
      description:
        'Atomically claim the next dispatchable test case of a run honoring stage order, serial one-at-a-time, parallel concurrency, depends_on and required_capabilities. Returns status assigned | wait_dependencies | pipeline_blocked | run_completed.',
      inputSchema: { test_task_id: z.string().min(1), ...ClaimTestCaseSchema.shape },
    },
    async ({ test_task_id, ...input }) => runTool(() => testHub.claimNextTestCase(test_task_id, input, actor)),
  );

  server.registerTool(
    'heartbeat_test_execution',
    {
      description: 'Extend the lease of a running test execution and update its phase note. should_abort=true when the run got blocked.',
      inputSchema: { execution_id: z.string().min(1), ...HeartbeatTestExecutionSchema.shape },
    },
    async ({ execution_id, ...input }) =>
      runTool(() => testHub.heartbeatTestExecution(execution_id, input, actor)),
  );

  server.registerTool(
    'report_test_result',
    {
      description:
        'Report passed | warning | failed for a running execution (summary, skip_reason?, error_detail, metrics, artifact_ids, checkpoint_results[]). When frozen applicable checkpoints exist, enforces strict 422 anti-skip gates (coverage, valid keys, concrete observed/skip_reason, required evidence, verdict consistency). APM-38 Warning Skip Path: for un-automatable environment-restricted tests (e.g. iOS simulator has no WeChat), report checkpoint_results[].status="warning" with concrete objective skip_reason (exempts evidence_required) and top-level result="warning" — never blocks pipeline, converges run to passed_with_warnings (release_qualified=true), and aggregates into post_test_self_check. Empty/perfunctory placeholders and secrets rejected with 422.',
      inputSchema: { execution_id: z.string().min(1), ...ReportTestResultSchema.shape },
    },
    async ({ execution_id, ...input }) => runTool(() => testHub.reportTestResult(execution_id, input, actor)),
  );

  server.registerTool(
    'recover_stale_test_execution',
    {
      description:
        'Recover expired test execution leases (by execution_id, or all in a test_task_id): requeue (default) or fail. force=true overrides a still-valid lease. Admin/orchestrator only.',
      inputSchema: {
        execution_id: z.string().optional(),
        test_task_id: z.string().optional(),
        ...RecoverStaleTestExecutionSchema.shape,
      },
    },
    async ({ execution_id, test_task_id, ...input }) =>
      runTool(() => testHub.recoverStaleTestExecutions({ execution_id, test_task_id }, input, actor)),
  );

  server.registerTool(
    'upload_test_artifact',
    {
      description:
        'Upload base64 test evidence (screenshot/storyboard/video/log/report_json) for an execution; text files are secret-scanned (422). Returns artifact id to pass in report_test_result.artifact_ids.',
      inputSchema: {
        execution_id: z.string().min(1),
        filename: z.string().min(1).max(200),
        mime_type: z.string().max(120).optional(),
        kind: TestArtifactKindSchema.optional(),
        content_base64: z.string().min(1),
      },
    },
    async ({ execution_id, filename, mime_type, kind, content_base64 }) =>
      runTool(() => {
        const buffer = Buffer.from(content_base64, 'base64');
        if (buffer.byteLength === 0) {
          throw new HttpError(400, 'EMPTY_ARTIFACT', 'content_base64 decoded to an empty file');
        }
        return {
          artifact: testHub.saveTestArtifact(
            execution_id,
            {
              filename,
              mime_type: mime_type ?? 'application/octet-stream',
              kind: kind ?? 'other',
              buffer,
            },
            actor,
          ),
        };
      }),
  );

  // APM-7 Test Hub闭环 MCP tools (3)
  server.registerTool(
    'link_test_execution_task',
    {
      description:
        'Manually link an existing fix Ticket (by task_key) to a failed test execution with bidirectional sync of linked_task_keys (supports multiple parallel failures sharing one root-cause fix ticket). Admin/orchestrator only.',
      inputSchema: {
        execution_id: z.string().min(1),
        ...LinkTestExecutionTaskSchema.shape,
      },
    },
    async ({ execution_id, ...input }) =>
      runTool(() => testHub.linkTestExecutionTask(execution_id, input, actor)),
  );

  server.registerTool(
    'rerun_test_run',
    {
      description:
        'Start Round N+1 rerun from an existing Test Run (parent_run_id accepts run UUID or TR-<PREFIX>-<SEQ>): inherits suite_id, root_run_id, variant_key, spec_ref and scope (unless overridden), auto-increments round, defaults rerun_mode="full", supports rerun_mode="from_failed", and accepts new build artifact metadata. Atomically rejects concurrent active runs (409 ACTIVE_TEST_RUN_EXISTS) and duplicate same-parent/same-build reruns (409 DUPLICATE_RERUN_CONFLICT) with existing_run summary (canceled runs never block) unless force_new/allow_concurrent=true. Supports optional idempotency_key (replays return deduplicated=true). Admin/orchestrator only.',
      inputSchema: {
        project_id: z.string().min(1).optional(),
        parent_run_id: z.string().min(1),
        rerun_mode: TestRerunModeSchema.optional(),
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
        commits: RerunTestRunSchema.shape.commits,
        pipeline_id: RerunTestRunSchema.shape.pipeline_id,
        idempotency_key: RerunTestRunSchema.shape.idempotency_key,
        force_new: RerunTestRunSchema.shape.force_new,
        allow_concurrent: RerunTestRunSchema.shape.allow_concurrent,
      },
    },
    async ({ project_id, parent_run_id, ...input }) =>
      runTool(() =>
        testHub.rerunTestRun({ projectId: project_id, parentRunId: parent_run_id }, input, actor),
      ),
  );

  server.registerTool(
    'get_test_run_lineage',
    {
      description:
        'Query version or root_run_id test lineage chaining R1 failures, real-time linked fix Ticket statuses (key, title, status, human_verification), R2/RN rerun outcomes, warnings_summary, post_test_self_check («测后自验提醒（Warning 跳过项）»), and release_qualified release gate status. Admin/orchestrator only (workers 403).',
      inputSchema: {
        project_id: z.string().min(1),
        root_run_id: z.string().trim().min(1).max(120).optional(),
        version: z.string().trim().min(1).max(80).optional(),
        suite_id: z.string().trim().min(1).max(120).optional(),
      },
    },
    async ({ project_id, ...query }) =>
      runTool(() => testHub.getTestRunLineage(project_id, query, actor)),
  );

  // APM-13 Test Hub Derive & Human-In-The-Loop MCP tools (3)
  server.registerTool(
    'preview_derived_suite',
    {
      description:
        'Read-only preview of a derived test suite for a variant_key and scope (full | delta_plus_smoke): resolves inheritance chain, merges params, renders {{params.*}}, evaluates when conditions, applies overrides, and shows pruned stages and diff annotations. Admin/orchestrator/member only (workers 403).',
      inputSchema: {
        suite_id: z.string().min(1),
        ...PreviewDerivedSuiteSchema.shape,
      },
    },
    async ({ suite_id, ...input }) =>
      runTool(() => testHub.previewDerivedSuite(suite_id, input, actor)),
  );

  server.registerTool(
    'pause_test_execution_for_human',
    {
      description:
        'Pause a running test execution in waiting_for_human status (or update an existing waiting_for_human task from starting/refresh_requested to awaiting_action with fresh screenshots). Supports two-phase human_stage ("awaiting_start" | "awaiting_action", default "awaiting_action"), operation_guide, and strict active human_action_type whitelist ("login" | "payment" | "auth_challenge"). APM-38 HARD REDLINE (422): strictly forbids device_verify, custom, or any subjective/external-device manual verification — only test-driven external auth/payment cooperation followed by automated log & truth verification is permitted; un-automatable tests MUST be reported via report_test_result with warning + concrete skip_reason instead. Rejects revoked tasks or terminated runs with 409. Worker/orchestrator/admin allowed.',
      inputSchema: {
        execution_id: z.string().min(1),
        ...PauseTestExecutionForHumanSchema.shape,
      },
    },
    async ({ execution_id, ...input }) =>
      runTool(() => testHub.pauseTestExecutionForHuman(execution_id, input, actor)),
  );

  server.registerTool(
    'start_human_test_executions',
    {
      description:
        'Atomically start one or multiple awaiting_start human test executions in batch (awaiting_start -> starting), recording human_started_at and refreshing frozen lease buffer. Rejects revoked tasks or terminated runs with 409. Admin/orchestrator only.',
      inputSchema: {
        ...StartHumanTestExecutionsSchema.shape,
      },
    },
    async (input) => runTool(() => testHub.startHumanTestExecutions(input, actor)),
  );

  server.registerTool(
    'request_human_execution_refresh',
    {
      description:
        'Request an in-place refresh (e.g., fresh QR code/screenshot) for an awaiting_action human task (awaiting_action -> refresh_requested, incrementing human_refresh_count). Rejects revoked tasks or terminated runs with 409. Admin/orchestrator only.',
      inputSchema: {
        execution_id: z.string().min(1),
        ...RequestHumanExecutionRefreshSchema.shape,
      },
    },
    async ({ execution_id, ...input }) =>
      runTool(() => testHub.requestHumanExecutionRefresh(execution_id, input, actor)),
  );

  server.registerTool(
    'resume_test_execution_from_human',
    {
      description:
        'Resume a waiting_for_human test execution back to running with structured outcome ("passed" | "failed"), optional operation_notes/human_response_note, and manual_checkpoint_results (auto-populated for waiting_checkpoint_key when outcome is given). Restores lease_expires_at = now + max(remaining_lease_seconds, 600s). Rejects revoked tasks or terminated runs with 409. Admin/orchestrator ONLY.',
      inputSchema: {
        execution_id: z.string().min(1),
        ...ResumeTestExecutionFromHumanSchema.shape,
      },
    },
    async ({ execution_id, ...input }) =>
      runTool(() => testHub.resumeTestExecutionFromHuman(execution_id, input, actor)),
  );

  server.registerTool(
    'get_human_test_queue',
    {
      description:
        'Query the cross-project or single-project waiting human queue (GET /api/test-hub/human-queue) with optional project_id, human_stage, and include_revoked filters plus live stage counts. Defaults to active unrevoked tasks.',
      inputSchema: {
        ...HumanQueueQuerySchema.shape,
      },
    },
    async (input) => runTool(() => testHub.getHumanQueue(input, actor)),
  );

  server.registerTool(
    'cleanup_human_test_queue',
    {
      description:
        'Safely and idempotently clean up / remove one or more hanging or revoked items from the human test queue (POST /api/test-hub/human-queue/cleanup). Active items are atomically revoked (human_stage="revoked") with either mode="cancel_run" (default: cancel owning Test Run & sync WP-* pipeline) or mode="skip_execution" (skip this execution, auto-finalize run if no remaining tasks, sync WP-*). Already-revoked historical items are soft-dismissed from the queue while preserving audit logs. Admin/orchestrator only.',
      inputSchema: {
        ...CleanupHumanQueueBatchSchema.shape,
      },
    },
    async (input) => runTool(() => testHub.cleanupHumanQueue(input, actor)),
  );

  server.registerTool(
    'cancel_test_run',
    {
      description:
        'Explicitly terminate/cancel an active test run (status -> canceled), atomically expiring and revoking ALL waiting human tasks belonging to it (human_stage="revoked") and skipping remaining pending/running executions. Admin/orchestrator only.',
      inputSchema: {
        test_task_id: z.string().min(1),
        ...CancelTestRunSchema.shape,
      },
    },
    async ({ test_task_id, ...input }) =>
      runTool(() => testHub.cancelTestRun(test_task_id, input, actor)),
  );
}

/**
 * APM-33 Cross-project Workflow Pipelines & Recovery Memory Pool MCP tools (8).
 * Role/project-scope & 422 secret scanning live in WorkflowPipelineService so REST
 * and MCP share identical semantics.
 */
function registerWorkflowPipelineTools(
  server: McpServer,
  workflowPipelines: WorkflowPipelineService,
  actor: AuthActor,
): void {
  server.registerTool(
    'create_workflow_pipeline',
    {
      description:
        'Create (or idempotently retrieve by idempotency_key) a persistent multi-stage workflow pipeline in the project memory pool. Supports arbitrary stages, external metadata (commit, build_number, test_run_id, worker_dispatch_id, linked_task_keys), stall_timeout_seconds, max_retries, and on_duplicate ("return_existing" | "conflict" -> 409). Enforces 422 secret scanning. Admin/orchestrator only.',
      inputSchema: {
        project_id: z.string().min(1),
        ...CreateWorkflowPipelineSchema._def.schema.shape,
      },
    },
    async ({ project_id, ...input }) =>
      runTool(() => workflowPipelines.createPipeline(project_id, input, actor)),
  );

  server.registerTool(
    'list_workflow_pipelines',
    {
      description:
        'List workflow pipelines for a project with authoritative live stall/recovery evaluation. Supports optional status, actionable_only, include_terminal, limit, and offset filters.',
      inputSchema: {
        project_id: z.string().min(1),
        ...ListWorkflowPipelinesQuerySchema.shape,
      },
    },
    async ({ project_id, ...query }) =>
      runTool(() => workflowPipelines.listPipelines(project_id, query, actor)),
  );

  server.registerTool(
    'get_workflow_pipeline',
    {
      description:
        'Fetch full workflow pipeline detail by UUID or pipeline_key (e.g., WP-APM-1), including ordered steps, external metadata, authoritative stall/recovery status, and event audit trail.',
      inputSchema: {
        pipeline_id: z.string().min(1),
      },
    },
    async ({ pipeline_id }) =>
      runTool(() => workflowPipelines.getPipeline(pipeline_id, actor)),
  );

  server.registerTool(
    'advance_workflow_step',
    {
      description:
        'Advance a workflow pipeline step (action: "start" | "waiting_external" | "complete"), attach external metadata receipts (commit/build_number/test_run_id/linked_task_keys) and result_summary, optionally auto-starting the next step. If a step completes without auto_start_next, the server authoritatively marks the next pending step as actionable ("trigger_next_step"). Admin/orchestrator/worker allowed; enforces 422 secret scanning.',
      inputSchema: {
        pipeline_id: z.string().min(1),
        ...AdvanceWorkflowStepSchema.shape,
      },
    },
    async ({ pipeline_id, ...input }) =>
      runTool(() => workflowPipelines.advanceStep(pipeline_id, input, actor)),
  );

  server.registerTool(
    'heartbeat_workflow_pipeline',
    {
      description:
        'Refresh pipeline/step heartbeat_at to prevent stall timeout and attach incremental external artifact receipts (build_number, test_run_id, worker_dispatch_id, linked_task_keys, status). Admin/orchestrator/worker allowed; enforces 422 secret scanning.',
      inputSchema: {
        pipeline_id: z.string().min(1),
        ...HeartbeatWorkflowPipelineSchema.shape,
      },
    },
    async ({ pipeline_id, ...input }) =>
      runTool(() => workflowPipelines.heartbeatPipeline(pipeline_id, input, actor)),
  );

  server.registerTool(
    'fail_workflow_step',
    {
      description:
        'Record a failure on a workflow step, increment retry_count, and auto-evaluate circuit breaking: retryable failures under max_retries expose recovery_action="retry_failed_step"; exceeding max_retries or retryable=false automatically trips needs_human_attention=true ("escalate_human") and dispatches an async APM-32 wakeup webhook. Admin/orchestrator/worker allowed; enforces 422 secret scanning.',
      inputSchema: {
        pipeline_id: z.string().min(1),
        ...FailWorkflowStepSchema.shape,
      },
    },
    async ({ pipeline_id, ...input }) =>
      runTool(() => workflowPipelines.failStep(pipeline_id, input, actor)),
  );

  server.registerTool(
    'recover_workflow_pipeline',
    {
      description:
        'Claim recovery or trigger retry on a stalled/failed/untriggered workflow pipeline step, refreshing heartbeat_at and recording the recovery actor/dispatch_id. Circuit-broken pipelines (needs_human_attention=true) require reset_retries=true to prevent runaway auto-loops. Optionally dispatches APM-32 wakeup webhook. Admin/orchestrator only.',
      inputSchema: {
        pipeline_id: z.string().min(1),
        ...RecoverWorkflowPipelineSchema.shape,
      },
    },
    async ({ pipeline_id, ...input }) =>
      runTool(() => workflowPipelines.recoverPipeline(pipeline_id, input, actor)),
  );

  server.registerTool(
    'cancel_workflow_pipeline',
    {
      description:
        'Cancel an active workflow pipeline and mark all unfinished steps as canceled with an optional reason. Admin/orchestrator only.',
      inputSchema: {
        pipeline_id: z.string().min(1),
        ...CancelWorkflowPipelineSchema.shape,
      },
    },
    async ({ pipeline_id, ...input }) =>
      runTool(() => workflowPipelines.cancelPipeline(pipeline_id, input, actor)),
  );
}

/**
 * APM-44 Global Skills Center read-only two-hop token-saving MCP tools (2).
 * Never returns file bodies in list_global_skills, and never injects global skills into get_project_snapshot.
 */
function registerGlobalSkillTools(
  server: McpServer,
  globalSkills: GlobalSkillsService,
  actor: AuthActor,
): void {
  server.registerTool(
    'list_global_skills',
    {
      description:
        'First-hop read-only index of cross-project global skills. Returns ONLY lightweight metadata (slug, name, summary <=140 chars, tags, version, bundle_sha256, file_count, total_bytes, status, updated_at) and NEVER returns file contents. Allowed for admin/orchestrator/worker/member.',
      inputSchema: {
        query: z.string().trim().max(200).optional(),
        tag: z.string().trim().max(40).optional(),
        status: GlobalSkillStatusFilterSchema.optional(),
        limit: z.number().int().min(1).max(500).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async ({ query, tag, status, limit, offset }) =>
      runTool(() => globalSkills.listSkills({ q: query, tag, status, limit, offset }, actor)),
  );

  server.registerTool(
    'get_global_skill',
    {
      description:
        'Second-hop read-only fetch of a global skill by slug. By default returns ONLY SKILL.md (skill_md) and files_manifest (path/sha256/size_bytes, NO ancillary script bodies). Pass file_paths or include_files=true to fetch ancillary files on demand. Allowed for admin/orchestrator/worker/member.',
      inputSchema: {
        slug: GlobalSkillSlugSchema,
        version: z.number().int().min(1).optional(),
        file_paths: z.array(z.string().min(1).max(240)).max(100).optional(),
        include_files: z.boolean().optional(),
      },
    },
    async ({ slug, version, file_paths, include_files }) =>
      runTool(() => globalSkills.getSkill(slug, { version, file_paths, include_files }, actor)),
  );
}

/**
 * APM-46 + APM-48 Project Conversation Archive & Group Chat Routing MCP tools (7):
 * - search_project_conversations (hop 1: topic summaries + independent chat binding summary & snippets)
 * - get_conversation_topic (hop 2: on-demand topic detail, revisions, excerpts, binding & optional routes)
 * - upsert_conversation_topic (RBAC-guarded create/append/merge with N:M message_links & optional binding)
 * - manage_conversation_topic_binding (bind/rebind/unbind/close/mark_failed independent chat binding)
 * - plan_group_conversation_route (source=group strict idempotent split & route planning)
 * - record_conversation_route_result (delivery outcome / orca_chat_id / failure writeback)
 * - list_conversation_routes (read-only paginated route log lookup)
 */
function registerConversationTools(
  server: McpServer,
  conversations: ConversationsService,
  actor: AuthActor,
): void {
  server.registerTool(
    'search_project_conversations',
    {
      description:
        'First-hop read-only hybrid search (FTS5 trigram + CJK short-word LIKE) over project conversation topics and messages. Returns ONLY lightweight topic summaries (including independent chat binding summary: target_bot, orca_chat_id, chat_status, last_routed_at) and bounded message snippets — NEVER raw full message bodies. Strictly project_id isolated; allowed for admin/orchestrator/worker/member.',
      inputSchema: {
        project_id: z.string().min(1),
        query: z.string().trim().max(500).optional(),
        category: ConversationTopicCategorySchema.optional(),
        status: ConversationTopicStatusSchema.optional(),
        chat_status: ConversationChatStatusSchema.optional(),
        source: ConversationMessageSourceSchema.optional(),
        since: z.string().trim().max(80).optional(),
        until: z.string().trim().max(80).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async ({ project_id, ...query }) =>
      runTool(() => conversations.searchConversations(project_id, query, actor)),
  );

  server.registerTool(
    'get_conversation_topic',
    {
      description:
        'Second-hop read-only detail fetch for a single project conversation topic. Expands full summary, independent chat binding metadata (target_bot, orca_chat_id, chat_status, last_routed_at), revision timeline, N:M linked messages with per-topic excerpts, optional surrounding context window, and optional recent route logs (include_routes=true). Strictly project_id isolated; allowed for admin/orchestrator/worker/member.',
      inputSchema: {
        project_id: z.string().min(1),
        topic_id: z.string().min(1),
        include_messages: z.boolean().optional(),
        include_revisions: z.boolean().optional(),
        include_routes: z.boolean().optional(),
        context_message_id: z.string().trim().min(1).max(200).optional(),
        context_window: z.number().int().min(0).max(20).optional(),
      },
    },
    async ({ project_id, topic_id, ...query }) =>
      runTool(() => conversations.getTopicDetail(project_id, topic_id, query, actor)),
  );

  server.registerTool(
    'upsert_conversation_topic',
    {
      description:
        'Create a new project conversation topic or incrementally append/merge into an existing topic (topic_id), supporting N:M cross-message linking with independent excerpt, optional independent chat binding metadata (target_bot, orca_chat_id, chat_title, chat_status, source_group_id), automatic version bumping, and revision history. Admin/orchestrator ONLY (worker/member 403); enforces 422 assertNoSecrets and redaction.',
      inputSchema: {
        project_id: z.string().min(1),
        ...UpsertConversationTopicBaseSchema.shape,
      },
    },
    async ({ project_id, ...input }) =>
      runTool(() => conversations.upsertTopic(project_id, input, actor)),
  );

  server.registerTool(
    'manage_conversation_topic_binding',
    {
      description:
        'Manage a conversation topic independent Orca chat binding (bind, rebind, unbind, close, mark_failed). Defaults target_bot to <project_id>-main. Admin/orchestrator ONLY (worker/member 403); strictly project_id isolated and enforces 422 assertNoSecrets.',
      inputSchema: {
        project_id: z.string().min(1),
        topic_id: z.string().min(1),
        ...ManageTopicChatBindingBaseSchema.shape,
      },
    },
    async ({ project_id, topic_id, ...input }) =>
      runTool(() => conversations.manageTopicChatBinding(project_id, topic_id, input, actor)),
  );

  server.registerTool(
    'plan_group_conversation_route',
    {
      description:
        'Plan and idempotently lock group-chat split routing to project main bot (<project_id>-main) independent conversations. Strictly allows source="group" only (source="home"/"manual" rejected with 422). Supports single-topic new, multi-topic N:M split, active resume, closed/failed summary rebuild, light-interaction skip, and dry_run preview. Admin/orchestrator ONLY (worker/member 403); enforces 422 assertNoSecrets.',
      inputSchema: {
        project_id: z.string().min(1),
        ...PlanGroupConversationRouteBaseSchema.shape,
      },
    },
    async ({ project_id, ...input }) =>
      runTool(() => conversations.planGroupConversationRoute(project_id, input, actor)),
  );

  server.registerTool(
    'record_conversation_route_result',
    {
      description:
        'Write back delivery result (sent, dispatched, failed, skipped), bound orca_chat_id, retry_count, and failure details for a planned conversation route log, atomically updating the linked topic chat binding state. Admin/orchestrator ONLY (worker/member 403); enforces 422 assertNoSecrets.',
      inputSchema: {
        project_id: z.string().min(1),
        route_log_id: z.string().min(1),
        ...RecordConversationRouteResultSchema.shape,
      },
    },
    async ({ project_id, route_log_id, ...input }) =>
      runTool(() =>
        conversations.recordConversationRouteResult(project_id, route_log_id, input, actor),
      ),
  );

  server.registerTool(
    'list_conversation_routes',
    {
      description:
        'Read-only paginated listing of group-chat conversation route logs scoped to project_id, filterable by topic_id, source_group_id, source_message_id, scenario, status, and target_bot. Allowed for admin/orchestrator/worker/member.',
      inputSchema: {
        project_id: z.string().min(1),
        topic_id: z.string().trim().min(1).max(120).optional(),
        source_group_id: z.string().trim().min(1).max(200).optional(),
        source_message_id: z.string().trim().min(1).max(200).optional(),
        scenario: ConversationRouteScenarioSchema.optional(),
        status: ConversationRouteStatusSchema.optional(),
        target_bot: z.string().trim().min(1).max(120).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    async ({ project_id, ...query }) =>
      runTool(() => conversations.listConversationRoutes(project_id, query, actor)),
  );
}

export async function handleMcpRequest(
  request: Request,
  service: AgentPmService,
  actor: AuthActor,
  testHub?: TestHubService,
  workflowPipelines?: WorkflowPipelineService,
  globalSkills?: GlobalSkillsService,
  conversations?: ConversationsService,
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Method not allowed: stateless POST-only MCP endpoint',
        },
        id: null,
      }),
      {
        status: 405,
        headers: {
          'Content-Type': 'application/json',
          Allow: 'POST',
        },
      },
    );
  }

  const server = createMcpServer(
    service,
    actor,
    testHub,
    workflowPipelines,
    globalSkills,
    conversations,
  );
  // Allow up to 25MB binary (base64 ~33.4MB) + JSON-RPC framing so upload_run_artifact
  // and upload_test_artifact honor MAX_ARTIFACT_BYTES (25MB) rather than MCP SDK's 4MB default.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: Math.ceil(MAX_ARTIFACT_BYTES * 1.4) + 2 * 1024 * 1024,
  });

  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}
