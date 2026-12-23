import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  AcceptanceCriterionSchema,
  BuildResultSchema,
  ClaimTaskSchema,
  ContextCategorySchema,
  HeartbeatRunSchema,
  ImplementationDiffSchema,
  RecoverStaleRunSchema,
  RepoDiffSummarySchema,
  RequirementMatrixItemSchema,
  ReviewableSubmissionStatusSchema,
  TaskStatusSchema,
  TaskTypeSchema,
  TestResultSchema,
  UpsertContextBlockSchema,
} from '@agent-pm/shared';
import { z } from 'zod';
import type { AuthActor } from './auth.js';
import { isHttpError } from './errors.js';
import type { AgentPmService } from './service.js';

function jsonResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err: unknown) {
  const payload = isHttpError(err)
    ? {
        error: err.code,
        status: err.status,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      }
    : {
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      };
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

export function createMcpServer(service: AgentPmService, actor: AuthActor): McpServer {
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
        'Return compact orchestrator snapshot: capacity, active/stale runs, dispatchable/pending_audit/awaiting_device_test/blocked/draft queues, counts, pending_submissions_count, and context_index.',
      inputSchema: {
        project_id: z.string().min(1),
        capabilities: z.array(z.string()).optional(),
        host: z.string().optional(),
      },
    },
    async ({ project_id, capabilities, host }) =>
      runTool(() => service.getProjectSnapshot(project_id, { capabilities, host }, actor)),
  );

  // 3. get_project_context
  server.registerTool(
    'get_project_context',
    {
      description:
        'Progressive disclosure read of full project context markdown blocks filtered by slugs, tags, or category.',
      inputSchema: {
        project_id: z.string().min(1),
        slugs: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        category: ContextCategorySchema.optional(),
      },
    },
    async ({ project_id, slugs, tags, category }) =>
      runTool(() => ({
        blocks: service.getContextBlocks(project_id, { slugs, tags, category }, actor),
      })),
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
      description: 'Create a new task in a project with atomic key sequence allocation (admin/orchestrator only).',
      inputSchema: {
        project_id: z.string().min(1),
        title: z.string().min(1).max(200),
        description: z.string().max(50000).optional(),
        type: TaskTypeSchema.optional(),
        priority: z.number().int().min(0).max(3).optional(),
        status: z.enum(['draft', 'ready', 'blocked']).optional(),
        auto_dispatch: z.boolean().optional(),
        acceptance_criteria: z.array(AcceptanceCriterionSchema).optional(),
        required_capabilities: z.array(z.string().min(1).max(60)).optional(),
        target_repos: z.array(z.string().min(1).max(120)).optional(),
        blocked_by: z.array(z.string().min(1).max(40)).optional(),
        related_to: z.array(z.string().min(1).max(40)).optional(),
        max_retries: z.number().int().min(0).max(10).optional(),
        source_submission_id: z.string().trim().min(1).max(80).optional(),
        reporter_name: z.string().trim().min(1).max(120).optional(),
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

  // 10. submit_run_report
  server.registerTool(
    'submit_run_report',
    {
      description: 'Submit the strict structured worker run report and move the task to in_audit. Rejects leaked secrets with 422.',
      inputSchema: {
        run_id: z.string().min(1),
        summary: z.string().min(10).max(5000),
        conversation_id: z.string().min(1).max(200),
        requirement_matrix: z.array(RequirementMatrixItemSchema).min(1),
        implementation_diffs: z.array(ImplementationDiffSchema),
        no_diff_confirmed: z.boolean(),
        build_results: z.array(BuildResultSchema).min(1),
        test_results: z.array(TestResultSchema).min(1),
        diff_summary: z.object({
          repos: z.array(RepoDiffSummarySchema),
        }),
        device_test_checklist: z.array(z.string()).optional(),
      },
    },
    async ({ run_id, ...report }) =>
      runTool(() => service.submitRunReport(run_id, report, actor)),
  );

  // 11. submit_audit_verdict
  server.registerTool(
    'submit_audit_verdict',
    {
      description: 'Submit a 3-axis orchestrator audit verdict (admin/orchestrator only). decision="pass" auto-transitions task to done with human_verification="pending".',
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
      description: 'Mark a stale/stuck run as recovered and release the task lock to ready or blocked (admin/orchestrator only).',
      inputSchema: {
        run_id: z.string().min(1),
        ...RecoverStaleRunSchema.shape,
      },
    },
    async ({ run_id, ...input }) =>
      runTool(() => service.recoverStaleRun(run_id, input, actor)),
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
        'Write back AI/admin review status and conclusions for a submission (in_review, approved, rejected, already_resolved, duplicate, pending_review). Admin/orchestrator only; enforces project_ids scope and secret scanning.',
      inputSchema: {
        submission_id: z.string().min(1),
        status: ReviewableSubmissionStatusSchema,
        review_note: z.string().max(10000).nullable().optional(),
        linked_task_keys: z.array(z.string().trim().min(1).max(40)).optional(),
        duplicate_of_task_key: z.string().trim().min(1).max(40).nullable().optional(),
        duplicate_of_submission_id: z.string().trim().min(1).max(80).nullable().optional(),
        reviewer_name: z.string().trim().min(1).max(120).optional(),
      },
    },
    async ({ submission_id, ...reviewInput }) =>
      runTool(() => service.reviewSubmission(submission_id, reviewInput, actor)),
  );

  return server;
}

export async function handleMcpRequest(
  request: Request,
  service: AgentPmService,
  actor: AuthActor,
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

  const server = createMcpServer(service, actor);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}
