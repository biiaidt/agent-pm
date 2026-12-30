import type {
  AbortRunInput,
  ActorRole,
  AgentRunDTO,
  AnalyticsOverviewDTO,
  AnalyticsRange,
  AnalyticsScope,
  AnalyticsTypeFilter,
  AndonStatusDTO,
  ApiTokenDTO,
  ArtifactContentResponse,
  CancelTestRunInput,
  ChangePasswordInput,
  CleanupHumanQueueBatchInput,
  CleanupHumanQueueItemInput,
  CleanupHumanQueueItemResultDTO,
  CleanupHumanQueueResponse,
  ClearAndonInput,
  CompensateSubmissionInput,
  CompensateSubmissionResponseDTO,
  ContextBlockDTO,
  ContextCardDTO,
  ContextRevisionDTO,
  BatchIngestConversationMessagesInput,
  BatchIngestConversationMessagesResponse,
  ConversationArchiveStatusDTO,
  ConversationChatStatus,
  ConversationMessageContextWindowDTO,
  ConversationMessageDTO,
  ConversationMessageSource,
  ConversationRouteScenario,
  ConversationRouteStatus,
  ConversationTopicCategory,
  ConversationTopicChatBindingDTO,
  ConversationTopicDetailDTO,
  ConversationTopicStatus,
  ConvertTopicToTicketInput,
  ListConversationRoutesResponse,
  ListConversationTopicsResponse,
  ManageTopicChatBindingInput,
  PromoteTopicToKnowledgeInput,
  SearchProjectConversationsResponse,
  UpdateConversationTopicStatusInput,
  UpsertConversationTopicInput,
  CreateProjectInput,
  CreateGlobalSkillInput,
  CreateSubmissionInput,
  CreateTaskInput,
  CreateTestCaseInput,
  CreateTestRunInput,
  CreateTestStageInput,
  CreateTestSuiteInput,
  CreateTokenInput,
  CreateUserInput,
  DedupeCheckInput,
  DedupeCheckResultDTO,
  DeleteTestRunResponse,
  DerivedSuitePreviewDTO,
  FailureHandoffDTO,
  GlobalSkillDetailDTO,
  GlobalSkillDiffDTO,
  GlobalSkillStatusFilter,
  GlobalSkillSummaryDTO,
  GlobalSkillVersionDetailDTO,
  GlobalSkillVersionSummaryDTO,
  GlobalWebhookConfigResponse,
  HumanQueueCleanupMode,
  HumanQueueCounts,
  HumanQueueResponse,
  HumanStage,
  HumanWebhookConfigDTO,
  HumanWebhookDeliveryDTO,
  ProjectWebhookConfigResponse,
  UpsertHumanWebhookConfigInput,
  WebhookTestPingResultDTO,
  ImportTestSuiteInput,
  ImportTestSuitesInput,
  KnowledgeKind,
  KnowledgeProposalDTO,
  KnowledgeProposalListResponse,
  KnowledgeStatusFilter,
  LinkTestExecutionTaskInput,
  MeasurementCheckDTO,
  PreviewDerivedSuiteInput,
  ProjectDTO,
  ProjectSnapshot,
  ProposeKnowledgeEntryInput,
  RaiseAndonInput,
  RecordMeasurementChecksInput,
  RecoverStaleTestExecutionInput,
  ReproAttemptInput,
  RequestHumanExecutionRefreshInput,
  RerunTestRunInput,
  ResetUserPasswordInput,
  ResumeTestExecutionFromHumanInput,
  ReviewKnowledgeCandidateInput,
  ReviewSkillDistillationCandidateInput,
  ReviewSubmissionInput,
  RollbackGlobalSkillInput,
  ScanSkillDistillationInput,
  SkillDistillationCandidateDTO,
  SkillDistillationCandidateListResponse,
  SkillDistillationScanResponse,
  SnapshotDetailLevel,
  StartHumanTestExecutionsInput,
  SubmissionAttachmentDTO,
  SubmissionDTO,
  SubmissionListResponse,
  TaskDTO,
  TaskDetailResponse,
  TaskFeedbackInput,
  TestCaseDTO,
  TestExecutionDTO,
  TestRunDTO,
  TestRunLineageResponse,
  TestRunStatus,
  TestRunStatusResponse,
  TestStageDTO,
  TestSuiteDTO,
  UpdateProjectInput,
  UpdateReproGateInput,
  UpdateSubmissionInput,
  UpdateTaskInput,
  UpdateTestCaseInput,
  UpdateTestStageInput,
  UpdateTestSuiteInput,
  UpdateUserInput,
  UpsertContextBlockInput,
  UpsertGlobalSkillInput,
  UserDTO,
  VerificationGateResult,
  WaitingHumanExecutionDTO,
  AdvanceWorkflowStepInput,
  CancelWorkflowPipelineInput,
  CreateWorkflowPipelineInput,
  CreateWorkflowPipelineResponse,
  FailWorkflowStepInput,
  HeartbeatWorkflowPipelineInput,
  RecoverWorkflowPipelineInput,
  WorkflowPipelineDetailResponse,
  WorkflowPipelineListResponse,
  WorkflowPipelineStatus,
} from '@agent-pm/shared';

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;
  retryAfterSeconds?: number;

  constructor(
    status: number,
    message: string,
    options: { code?: string; details?: unknown; retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = options.code;
    this.details = options.details;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export interface AuthMeResponse {
  authenticated: true;
  kind: 'cookie' | 'bearer';
  token_id: string | null;
  user_id: string | null;
  username: string | null;
  display_name: string | null;
  role: ActorRole;
  name: string;
  project_ids: string[];
  user_project_ids: string[] | null;
}

export interface LoginResponse {
  ok: true;
  user_id: string;
  username: string;
  display_name: string;
  role: ActorRole;
  name: string;
  project_ids: string[];
  user_project_ids: string[];
}

type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorized = handler;
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  skipAuthRedirect?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, headers, skipAuthRedirect, ...rest } = options;

  const finalHeaders: Record<string, string> = {
    ...(headers as Record<string, string> | undefined),
  };

  let serializedBody: BodyInit | undefined;
  if (body !== undefined) {
    if (body instanceof FormData) {
      serializedBody = body;
    } else {
      finalHeaders['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(body);
    }
  }

  const res = await fetch(path, {
    ...rest,
    credentials: 'same-origin',
    headers: finalHeaders,
    body: serializedBody,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');
  const payload = isJson ? await res.json().catch(() => null) : await res.text().catch(() => '');

  if (!res.ok) {
    if (res.status === 401 && !skipAuthRedirect && onUnauthorized) {
      onUnauthorized();
    }

    let message = `请求失败 (${res.status})`;
    let code: string | undefined;
    let details: unknown = undefined;
    let retryAfterSeconds: number | undefined;

    if (payload && typeof payload === 'object') {
      const obj = payload as Record<string, unknown>;
      if (typeof obj.error === 'string') {
        code = obj.error;
      } else if (typeof obj.code === 'string') {
        code = obj.code;
      }
      if (typeof obj.message === 'string' && obj.message.trim().length > 0) {
        message = obj.message;
      } else if (typeof obj.error === 'string') {
        message = obj.error;
      }
      details =
        obj.details ??
        obj.issues ??
        (obj.existing_run !== undefined
          ? { existing_run: obj.existing_run }
          : obj.linked_task_key !== undefined
            ? { linked_task_key: obj.linked_task_key }
            : undefined);
      if (typeof obj.retry_after_seconds === 'number') {
        retryAfterSeconds = obj.retry_after_seconds;
      }
    } else if (typeof payload === 'string' && payload.trim().length > 0) {
      message = payload.trim().slice(0, 200);
    }

    throw new ApiError(res.status, message, { code, details, retryAfterSeconds });
  }

  return payload as T;
}

function buildQuery(params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      sp.set(k, v);
    }
  }
  const str = sp.toString();
  return str ? `?${str}` : '';
}

export const api = {
  health: () =>
    request<{ status: string; version: string; timestamp: string }>('/api/health', {
      skipAuthRedirect: true,
    }),

  auth: {
    me: () => request<AuthMeResponse>('/api/auth/me', { skipAuthRedirect: true }),
    login: (username: string, password: string) =>
      request<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: { username, password },
        skipAuthRedirect: true,
      }),
    logout: () =>
      request<{ ok: boolean }>('/api/auth/logout', {
        method: 'POST',
        skipAuthRedirect: true,
      }),
    changePassword: (input: ChangePasswordInput) =>
      request<{ ok: true; revoked_sessions: number }>('/api/auth/change-password', {
        method: 'POST',
        body: input,
      }),
  },

  users: {
    list: () => request<{ users: UserDTO[] }>('/api/users'),
    create: (input: CreateUserInput) =>
      request<{ user: UserDTO; generated_password?: string }>('/api/users', {
        method: 'POST',
        body: input,
      }),
    update: (id: string, input: UpdateUserInput) =>
      request<{ user: UserDTO }>(`/api/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: input,
      }),
    resetPassword: (id: string, input: ResetUserPasswordInput) =>
      request<{ user: UserDTO; revoked_sessions: number; generated_password?: string }>(
        `/api/users/${encodeURIComponent(id)}/reset-password`,
        {
          method: 'POST',
          body: input,
        },
      ),
    delete: (id: string) =>
      request<{ user: UserDTO; revoked_sessions: number }>(
        `/api/users/${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
        },
      ),
  },

  analytics: {
    overview: (
      params?: {
        range?: AnalyticsRange;
        scope?: AnalyticsScope;
        project_id?: string;
        type?: AnalyticsTypeFilter;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<AnalyticsOverviewDTO>(
        `/api/analytics/overview${buildQuery({
          range: params?.range,
          scope: params?.scope,
          project_id: params?.project_id,
          type: params?.type,
        })}`,
        { signal: requestOptions?.signal },
      ),
  },

  projects: {
    list: () => request<{ projects: ProjectDTO[] }>('/api/projects'),
    get: (id: string, requestOptions?: { signal?: AbortSignal }) =>
      request<ProjectDTO>(`/api/projects/${encodeURIComponent(id)}`, {
        signal: requestOptions?.signal,
      }),
    create: (input: CreateProjectInput) =>
      request<ProjectDTO>('/api/projects', {
        method: 'POST',
        body: input,
      }),
    update: (id: string, input: UpdateProjectInput) =>
      request<ProjectDTO>(`/api/projects/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: input,
      }),
    delete: (id: string) =>
      request<{ ok?: boolean }>(`/api/projects/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    snapshot: (
      id: string,
      options?: {
        capabilities?: string;
        host?: string;
        detail_level?: SnapshotDetailLevel;
        include_awaiting_device_test?: boolean;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<ProjectSnapshot>(
        `/api/projects/${encodeURIComponent(id)}/snapshot${buildQuery({
          capabilities: options?.capabilities,
          host: options?.host,
          detail_level: options?.detail_level,
          include_awaiting_device_test:
            options?.include_awaiting_device_test !== undefined
              ? String(options.include_awaiting_device_test)
              : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),
  },

  contexts: {
    list: (
      projectId: string,
      filters?: {
        slugs?: string;
        tags?: string;
        category?: string;
        query?: string;
        kind?: KnowledgeKind;
        status?: KnowledgeStatusFilter;
        repos?: string;
        modules?: string;
        include_content?: boolean;
        limit?: number;
      },
    ) =>
      request<{ contexts: ContextBlockDTO[] }>(
        `/api/projects/${encodeURIComponent(projectId)}/contexts${buildQuery({
          slugs: filters?.slugs,
          tags: filters?.tags,
          category: filters?.category,
          query: filters?.query,
          kind: filters?.kind,
          status: filters?.status,
          repos: filters?.repos,
          modules: filters?.modules,
          include_content:
            filters?.include_content !== undefined
              ? String(filters.include_content)
              : undefined,
          limit: filters?.limit !== undefined ? String(filters.limit) : undefined,
        })}`,
      ),
    listCards: (
      projectId: string,
      filters?: {
        slugs?: string;
        tags?: string;
        category?: string;
        query?: string;
        kind?: KnowledgeKind;
        status?: KnowledgeStatusFilter;
        repos?: string;
        modules?: string;
        limit?: number;
      },
    ) =>
      request<{ contexts: ContextCardDTO[] }>(
        `/api/projects/${encodeURIComponent(projectId)}/contexts${buildQuery({
          slugs: filters?.slugs,
          tags: filters?.tags,
          category: filters?.category,
          query: filters?.query,
          kind: filters?.kind,
          status: filters?.status,
          repos: filters?.repos,
          modules: filters?.modules,
          include_content: 'false',
          limit: filters?.limit !== undefined ? String(filters.limit) : undefined,
        })}`,
      ),
    upsert: (projectId: string, slug: string, input: UpsertContextBlockInput) =>
      request<ContextBlockDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/contexts/${encodeURIComponent(slug)}`,
        {
          method: 'PUT',
          body: input,
        },
      ),
    delete: (projectId: string, slug: string) =>
      request<{ ok?: boolean }>(
        `/api/projects/${encodeURIComponent(projectId)}/contexts/${encodeURIComponent(slug)}`,
        {
          method: 'DELETE',
        },
      ),
  },

  knowledge: {
    revisions: (projectId: string, slug: string) =>
      request<{ project_id: string; slug: string; revisions: ContextRevisionDTO[] }>(
        `/api/projects/${encodeURIComponent(projectId)}/knowledge/${encodeURIComponent(slug)}/revisions`,
      ),
    proposals: {
      list: (
        projectId: string,
        filters?: {
          status?: string;
          target_slug?: string;
          limit?: number;
          offset?: number;
        },
      ) =>
        request<KnowledgeProposalListResponse>(
          `/api/projects/${encodeURIComponent(projectId)}/knowledge/proposals${buildQuery({
            status: filters?.status,
            target_slug: filters?.target_slug,
            limit: filters?.limit !== undefined ? String(filters.limit) : undefined,
            offset: filters?.offset !== undefined ? String(filters.offset) : undefined,
          })}`,
        ),
      get: (projectId: string, proposalId: string) =>
        request<KnowledgeProposalDTO>(
          `/api/projects/${encodeURIComponent(projectId)}/knowledge/proposals/${encodeURIComponent(proposalId)}`,
        ),
      create: (projectId: string, input: ProposeKnowledgeEntryInput) =>
        request<KnowledgeProposalDTO>(
          `/api/projects/${encodeURIComponent(projectId)}/knowledge/proposals`,
          {
            method: 'POST',
            body: input,
          },
        ),
      review: (
        projectId: string,
        proposalId: string,
        input: ReviewKnowledgeCandidateInput,
      ) =>
        request<{
          proposal: KnowledgeProposalDTO;
          applied_context: ContextBlockDTO | null;
        }>(
          `/api/projects/${encodeURIComponent(projectId)}/knowledge/proposals/${encodeURIComponent(proposalId)}/review`,
          {
            method: 'POST',
            body: input,
          },
        ),
      withdraw: (projectId: string, proposalId: string) =>
        request<KnowledgeProposalDTO>(
          `/api/projects/${encodeURIComponent(projectId)}/knowledge/proposals/${encodeURIComponent(proposalId)}/withdraw`,
          {
            method: 'POST',
          },
        ),
    },
    skillDistillation: {
      list: (
        projectId: string,
        filters?: {
          status?: string;
          limit?: number;
          offset?: number;
        },
      ) =>
        request<SkillDistillationCandidateListResponse>(
          `/api/projects/${encodeURIComponent(projectId)}/skill-distillation/candidates${buildQuery({
            status: filters?.status,
            limit: filters?.limit !== undefined ? String(filters.limit) : undefined,
            offset: filters?.offset !== undefined ? String(filters.offset) : undefined,
          })}`,
        ),
      previewScan: (
        projectId: string,
        params?: {
          window_tasks?: number;
          window_days?: number;
        },
      ) =>
        request<SkillDistillationScanResponse>(
          `/api/projects/${encodeURIComponent(projectId)}/skill-distillation/scan${buildQuery({
            window_tasks:
              params?.window_tasks !== undefined ? String(params.window_tasks) : undefined,
            window_days:
              params?.window_days !== undefined ? String(params.window_days) : undefined,
          })}`,
        ),
      scan: (projectId: string, input?: Partial<ScanSkillDistillationInput>) =>
        request<SkillDistillationScanResponse>(
          `/api/projects/${encodeURIComponent(projectId)}/skill-distillation/scan`,
          {
            method: 'POST',
            body: input ?? {},
          },
        ),
      review: (
        projectId: string,
        candidateId: string,
        input: Partial<ReviewSkillDistillationCandidateInput> & {
          decision: 'approve' | 'reject' | 'ignore';
        },
      ) =>
        request<{
          candidate: SkillDistillationCandidateDTO;
          created_task: TaskDTO | null;
        }>(
          `/api/projects/${encodeURIComponent(projectId)}/skill-distillation/candidates/${encodeURIComponent(candidateId)}/review`,
          {
            method: 'POST',
            body: input,
          },
        ),
    },
  },

  tasks: {
    list: (
      projectId: string,
      filters?: {
        status?: string;
        human_verification?: string;
        type?: string;
        search?: string;
        reporter?: string;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<{ tasks: TaskDTO[] }>(
        `/api/projects/${encodeURIComponent(projectId)}/tasks${buildQuery({
          status: filters?.status,
          human_verification: filters?.human_verification,
          type: filters?.type,
          search: filters?.search,
          reporter: filters?.reporter,
        })}`,
        { signal: requestOptions?.signal },
      ),
    create: (projectId: string, input: CreateTaskInput) =>
      request<TaskDTO>(`/api/projects/${encodeURIComponent(projectId)}/tasks`, {
        method: 'POST',
        body: input,
      }),
    get: (key: string) =>
      request<TaskDetailResponse>(`/api/tasks/${encodeURIComponent(key)}`),
    update: (key: string, input: UpdateTaskInput) =>
      request<TaskDTO>(`/api/tasks/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        body: input,
      }),
    delete: (key: string) =>
      request<{ ok?: boolean }>(`/api/tasks/${encodeURIComponent(key)}`, {
        method: 'DELETE',
      }),
    feedback: (key: string, input: TaskFeedbackInput) =>
      request<{ task: TaskDTO; created_bug?: TaskDTO }>(
        `/api/tasks/${encodeURIComponent(key)}/feedback`,
        {
          method: 'POST',
          body: input,
        },
      ),
  },

  andon: {
    get: (projectId?: string, requestOptions?: { signal?: AbortSignal }) =>
      request<AndonStatusDTO>(
        projectId
          ? `/api/projects/${encodeURIComponent(projectId)}/andon`
          : '/api/andon',
        { signal: requestOptions?.signal },
      ),
    raise: (input: RaiseAndonInput) =>
      request<AndonStatusDTO>(
        input.scope === 'project' && input.project_id
          ? `/api/projects/${encodeURIComponent(input.project_id)}/andon/raise`
          : '/api/andon/raise',
        {
          method: 'POST',
          body: input,
        },
      ),
    clear: (input: ClearAndonInput) =>
      request<AndonStatusDTO>(
        input.scope === 'project' && input.project_id
          ? `/api/projects/${encodeURIComponent(input.project_id)}/andon/clear`
          : '/api/andon/clear',
        {
          method: 'POST',
          body: input,
        },
      ),
  },

  runs: {
    recover: (
      runId: string,
      input: { next_task_status: 'ready' | 'blocked'; reason: string },
    ) =>
      request<{ run: AgentRunDTO; task: TaskDTO; failure_handoff?: FailureHandoffDTO }>(
        `/api/runs/${encodeURIComponent(runId)}/recover`,
        {
          method: 'POST',
          body: input,
        },
      ),
    abort: (runId: string, input: AbortRunInput) =>
      request<{ run: AgentRunDTO; task: TaskDTO; failure_handoff?: FailureHandoffDTO }>(
        `/api/runs/${encodeURIComponent(runId)}/abort`,
        {
          method: 'POST',
          body: input,
        },
      ),
    measurementChecks: (runId: string) =>
      request<{
        run_id: string;
        task_key: string;
        measurement_checks: MeasurementCheckDTO[];
        verification_gate: VerificationGateResult;
      }>(`/api/runs/${encodeURIComponent(runId)}/measurement-checks`),
    recordMeasurementChecks: (runId: string, input: RecordMeasurementChecksInput) =>
      request<{
        run_id: string;
        task_key: string;
        measurement_checks: MeasurementCheckDTO[];
        verification_gate: VerificationGateResult;
      }>(`/api/runs/${encodeURIComponent(runId)}/measurement-checks`, {
        method: 'POST',
        body: input,
      }),
    auditGate: (runId: string) =>
      request<{
        run_id: string;
        task_key: string;
        verification_gate: VerificationGateResult;
      }>(`/api/runs/${encodeURIComponent(runId)}/audit-gate`),
  },

  artifacts: {
    content: (
      artifactId: string,
      params?: {
        page?: number;
        page_size?: number;
        tail?: boolean;
        q?: string;
      },
    ) =>
      request<ArtifactContentResponse>(
        `/api/artifacts/${encodeURIComponent(artifactId)}/content${buildQuery({
          page: params?.page !== undefined ? String(params.page) : undefined,
          page_size: params?.page_size !== undefined ? String(params.page_size) : undefined,
          tail: params?.tail ? 'true' : undefined,
          q: params?.q !== undefined && params.q.length > 0 ? params.q : undefined,
        })}`,
      ),
  },

  tokens: {
    list: () => request<{ tokens: ApiTokenDTO[] }>('/api/tokens'),
    create: (input: CreateTokenInput) =>
      request<{ token: string; record: ApiTokenDTO }>('/api/tokens', {
        method: 'POST',
        body: input,
      }),
    revoke: (id: string) =>
      request<{ record: ApiTokenDTO }>(`/api/tokens/${encodeURIComponent(id)}/revoke`, {
        method: 'POST',
      }),
  },

  submissions: {
    list: (filters?: {
      project_id?: string;
      status?: string;
      submitted_by?: string;
      mine?: boolean;
      search?: string;
      sort?: 'asc' | 'desc';
      limit?: number;
      offset?: number;
    }) =>
      request<SubmissionListResponse>(
        `/api/submissions${buildQuery({
          project_id: filters?.project_id,
          status: filters?.status,
          submitted_by: filters?.submitted_by,
          mine: filters?.mine ? 'true' : undefined,
          search: filters?.search,
          sort: filters?.sort,
          limit: filters?.limit !== undefined ? String(filters.limit) : undefined,
          offset: filters?.offset !== undefined ? String(filters.offset) : undefined,
        })}`,
      ),
    create: (projectId: string, input: Omit<CreateSubmissionInput, 'project_id'>) =>
      request<SubmissionDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/submissions`,
        {
          method: 'POST',
          body: input,
        },
      ),
    get: (id: string) =>
      request<SubmissionDTO>(`/api/submissions/${encodeURIComponent(id)}`),
    update: (id: string, input: UpdateSubmissionInput) =>
      request<SubmissionDTO>(`/api/submissions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: input,
      }),
    withdraw: (id: string) =>
      request<SubmissionDTO>(`/api/submissions/${encodeURIComponent(id)}/withdraw`, {
        method: 'POST',
      }),
    review: (id: string, input: ReviewSubmissionInput) =>
      request<SubmissionDTO>(`/api/submissions/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        body: input,
      }),
    dedupeCheck: (id: string, input: Partial<DedupeCheckInput> = {}) =>
      request<DedupeCheckResultDTO>(
        `/api/submissions/${encodeURIComponent(id)}/dedupe-check`,
        {
          method: 'POST',
          body: input,
        },
      ),
    recordReproAttempt: (id: string, input: ReproAttemptInput) =>
      request<SubmissionDTO>(
        `/api/submissions/${encodeURIComponent(id)}/repro-attempts`,
        {
          method: 'POST',
          body: input,
        },
      ),
    updateReproGate: (id: string, input: UpdateReproGateInput) =>
      request<SubmissionDTO>(
        `/api/submissions/${encodeURIComponent(id)}/repro-gate`,
        {
          method: 'POST',
          body: input,
        },
      ),
    compensate: (id: string, input: CompensateSubmissionInput) =>
      request<CompensateSubmissionResponseDTO>(
        `/api/submissions/${encodeURIComponent(id)}/compensate`,
        {
          method: 'POST',
          body: input,
        },
      ),
    uploadAttachment: (id: string, file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return request<{ attachment: SubmissionAttachmentDTO }>(
        `/api/submissions/${encodeURIComponent(id)}/attachments`,
        {
          method: 'POST',
          body: fd,
        },
      );
    },
    deleteAttachment: (submissionId: string, attachmentId: string) =>
      request<{ deleted: true; id: string }>(
        `/api/submissions/${encodeURIComponent(submissionId)}/attachments/${encodeURIComponent(attachmentId)}`,
        {
          method: 'DELETE',
        },
      ),
  },

  testHub: {
    suites: {
      list: (projectId: string, requestOptions?: { signal?: AbortSignal }) =>
        request<{ suites: TestSuiteDTO[] }>(
          `/api/projects/${encodeURIComponent(projectId)}/test-suites`,
          { signal: requestOptions?.signal },
        ),
      get: (suiteId: string, requestOptions?: { signal?: AbortSignal }) =>
        request<TestSuiteDTO>(`/api/test-suites/${encodeURIComponent(suiteId)}`, {
          signal: requestOptions?.signal,
        }),
      create: (projectId: string, input: CreateTestSuiteInput) =>
        request<TestSuiteDTO>(`/api/projects/${encodeURIComponent(projectId)}/test-suites`, {
          method: 'POST',
          body: input,
        }),
      update: (suiteId: string, input: UpdateTestSuiteInput) =>
        request<TestSuiteDTO>(`/api/test-suites/${encodeURIComponent(suiteId)}`, {
          method: 'PATCH',
          body: input,
        }),
      delete: (suiteId: string) =>
        request<{ deleted: true; id: string }>(
          `/api/test-suites/${encodeURIComponent(suiteId)}`,
          { method: 'DELETE' },
        ),
      import: (projectId: string, input: ImportTestSuitesInput) =>
        request<{
          project_id: string;
          prune: boolean;
          suites: Array<{
            suite_id: string;
            suite_key: string;
            created: boolean;
            stages: { created: number; updated: number; pruned: number };
            cases: { created: number; updated: number; pruned: number };
          }>;
        }>(`/api/projects/${encodeURIComponent(projectId)}/test-suites/import`, {
          method: 'POST',
          body: input,
        }),
      exportProject: (projectId: string, suiteId?: string) =>
        request<{
          format: string;
          exported_at: string;
          project_id: string;
          suites: ImportTestSuiteInput[];
        }>(
          `/api/projects/${encodeURIComponent(projectId)}/test-suites/export${buildQuery({
            suite_id: suiteId,
          })}`,
        ),
      exportOne: (suiteId: string) =>
        request<{
          format: string;
          exported_at: string;
          project_id: string;
          suites: ImportTestSuiteInput[];
        }>(`/api/test-suites/${encodeURIComponent(suiteId)}/export`),
      previewDerived: (suiteId: string, input?: PreviewDerivedSuiteInput) =>
        request<DerivedSuitePreviewDTO>(
          `/api/test-suites/${encodeURIComponent(suiteId)}/preview-derived`,
          {
            method: 'POST',
            body: input ?? {},
          },
        ),
    },

    stages: {
      create: (suiteId: string, input: CreateTestStageInput) =>
        request<TestStageDTO>(`/api/test-suites/${encodeURIComponent(suiteId)}/stages`, {
          method: 'POST',
          body: input,
        }),
      update: (stageId: string, input: UpdateTestStageInput) =>
        request<TestStageDTO>(`/api/test-stages/${encodeURIComponent(stageId)}`, {
          method: 'PATCH',
          body: input,
        }),
      delete: (stageId: string) =>
        request<{ deleted: true; id: string }>(
          `/api/test-stages/${encodeURIComponent(stageId)}`,
          { method: 'DELETE' },
        ),
    },

    cases: {
      create: (stageId: string, input: CreateTestCaseInput) =>
        request<TestCaseDTO>(`/api/test-stages/${encodeURIComponent(stageId)}/cases`, {
          method: 'POST',
          body: input,
        }),
      update: (caseId: string, input: UpdateTestCaseInput) =>
        request<TestCaseDTO>(`/api/test-cases/${encodeURIComponent(caseId)}`, {
          method: 'PATCH',
          body: input,
        }),
      delete: (caseId: string) =>
        request<{ deleted: true; id: string }>(
          `/api/test-cases/${encodeURIComponent(caseId)}`,
          { method: 'DELETE' },
        ),
    },

    runs: {
      list: (
        projectId: string,
        filters?: { suite_id?: string; status?: string; limit?: number },
        requestOptions?: { signal?: AbortSignal },
      ) =>
        request<{ runs: TestRunDTO[] }>(
          `/api/projects/${encodeURIComponent(projectId)}/test-runs${buildQuery({
            suite_id: filters?.suite_id,
            status: filters?.status,
            limit: filters?.limit !== undefined ? String(filters.limit) : undefined,
          })}`,
          { signal: requestOptions?.signal },
        ),
      create: (projectId: string, input: CreateTestRunInput) =>
        request<TestRunStatusResponse>(
          `/api/projects/${encodeURIComponent(projectId)}/test-runs`,
          {
            method: 'POST',
            body: input,
          },
        ),
      status: (testTaskId: string, requestOptions?: { signal?: AbortSignal }) =>
        request<TestRunStatusResponse>(
          `/api/test-runs/${encodeURIComponent(testTaskId)}`,
          { signal: requestOptions?.signal },
        ),
      lineageByRun: (testTaskId: string) =>
        request<TestRunLineageResponse>(
          `/api/test-runs/${encodeURIComponent(testTaskId)}/lineage`,
        ),
      lineage: (
        projectId: string,
        query: { root_run_id?: string; version?: string; suite_id?: string },
      ) =>
        request<TestRunLineageResponse>(
          `/api/projects/${encodeURIComponent(projectId)}/test-runs/lineage${buildQuery({
            root_run_id: query.root_run_id,
            version: query.version,
            suite_id: query.suite_id,
          })}`,
        ),
      rerun: (testTaskId: string, input: RerunTestRunInput) =>
        request<TestRunStatusResponse>(
          `/api/test-runs/${encodeURIComponent(testTaskId)}/rerun`,
          {
            method: 'POST',
            body: input,
          },
        ),
      recoverStale: (testTaskId: string, input: RecoverStaleTestExecutionInput) =>
        request<{ recovered: TestExecutionDTO[]; run: TestRunDTO | null }>(
          `/api/test-runs/${encodeURIComponent(testTaskId)}/recover-stale`,
          {
            method: 'POST',
            body: input,
          },
        ),
      delete: (testTaskId: string) =>
        request<DeleteTestRunResponse>(
          `/api/test-runs/${encodeURIComponent(testTaskId)}`,
          { method: 'DELETE' },
        ),
      cancel: (testTaskId: string, input?: Partial<CancelTestRunInput>) =>
        request<{
          run: TestRunDTO;
          revoked_human_execution_ids: string[];
          skipped_execution_count: number;
          status: TestRunStatusResponse;
        }>(`/api/test-runs/${encodeURIComponent(testTaskId)}/cancel`, {
          method: 'POST',
          body: input ?? {},
        }),
    },

    humanQueue: (
      params?: {
        project_id?: string;
        human_stage?: HumanStage;
        include_revoked?: boolean;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<HumanQueueResponse>(
        `/api/test-hub/human-queue${buildQuery({
          project_id: params?.project_id,
          human_stage: params?.human_stage,
          include_revoked: params?.include_revoked ? 'true' : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    cleanupHumanQueue: (input: CleanupHumanQueueBatchInput) =>
      request<CleanupHumanQueueResponse>('/api/test-hub/human-queue/cleanup', {
        method: 'POST',
        body: input,
      }),

    cleanupHumanQueueItem: (executionId: string, input?: CleanupHumanQueueItemInput) =>
      request<
        CleanupHumanQueueItemResultDTO & {
          mode: HumanQueueCleanupMode;
          counts?: HumanQueueCounts;
        }
      >(`/api/test-hub/human-queue/${encodeURIComponent(executionId)}/cleanup`, {
        method: 'POST',
        body: input ?? {},
      }),

    executions: {
      linkTask: (executionId: string, input: LinkTestExecutionTaskInput) =>
        request<{
          execution: TestExecutionDTO;
          task_key: string;
          linked_task_keys: string[];
          already_linked: boolean;
        }>(`/api/test-executions/${encodeURIComponent(executionId)}/link-task`, {
          method: 'POST',
          body: input,
        }),
      recover: (executionId: string, input: RecoverStaleTestExecutionInput) =>
        request<{ recovered: TestExecutionDTO[]; run: TestRunDTO | null }>(
          `/api/test-executions/${encodeURIComponent(executionId)}/recover`,
          {
            method: 'POST',
            body: input,
          },
        ),
      startHuman: (input: StartHumanTestExecutionsInput) =>
        request<{
          started_count: number;
          executions: TestExecutionDTO[];
          items: WaitingHumanExecutionDTO[];
        }>('/api/test-executions/human/start', {
          method: 'POST',
          body: input,
        }),
      refreshHuman: (
        executionId: string,
        input?: RequestHumanExecutionRefreshInput,
      ) =>
        request<{
          execution: TestExecutionDTO;
          run_status: TestRunStatus;
          human_refresh_count: number;
        }>(`/api/test-executions/${encodeURIComponent(executionId)}/human/refresh`, {
          method: 'POST',
          body: input ?? {},
        }),
      resumeFromHuman: (
        executionId: string,
        input: ResumeTestExecutionFromHumanInput,
      ) =>
        request<{
          execution: TestExecutionDTO;
          run_status: TestRunStatus;
          restored_lease_seconds: number;
        }>(`/api/test-executions/${encodeURIComponent(executionId)}/resume-from-human`, {
          method: 'POST',
          body: input,
        }),
    },

    artifacts: {
      content: (
        artifactId: string,
        params?: {
          page?: number;
          page_size?: number;
          tail?: boolean;
          q?: string;
        },
      ) =>
        request<ArtifactContentResponse>(
          `/api/test-artifacts/${encodeURIComponent(artifactId)}/content${buildQuery({
            page: params?.page !== undefined ? String(params.page) : undefined,
            page_size: params?.page_size !== undefined ? String(params.page_size) : undefined,
            tail: params?.tail ? 'true' : undefined,
            q: params?.q !== undefined && params.q.length > 0 ? params.q : undefined,
          })}`,
        ),
    },
  },

  pipelines: {
    list: (
      projectId: string,
      params?: {
        status?: WorkflowPipelineStatus;
        actionable_only?: boolean;
        include_terminal?: boolean;
        limit?: number;
        offset?: number;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<WorkflowPipelineListResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/pipelines${buildQuery({
          status: params?.status,
          actionable_only: params?.actionable_only ? 'true' : undefined,
          include_terminal:
            params?.include_terminal === false ? 'false' : undefined,
          limit: params?.limit !== undefined ? String(params.limit) : undefined,
          offset: params?.offset !== undefined ? String(params.offset) : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    create: (projectId: string, input: CreateWorkflowPipelineInput) =>
      request<CreateWorkflowPipelineResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/pipelines`,
        { method: 'POST', body: input },
      ),

    get: (pipelineId: string, requestOptions?: { signal?: AbortSignal }) =>
      request<WorkflowPipelineDetailResponse>(
        `/api/pipelines/${encodeURIComponent(pipelineId)}`,
        { signal: requestOptions?.signal },
      ),

    advance: (pipelineId: string, input: AdvanceWorkflowStepInput) =>
      request<WorkflowPipelineDetailResponse>(
        `/api/pipelines/${encodeURIComponent(pipelineId)}/advance`,
        { method: 'POST', body: input },
      ),

    heartbeat: (pipelineId: string, input: HeartbeatWorkflowPipelineInput) =>
      request<WorkflowPipelineDetailResponse>(
        `/api/pipelines/${encodeURIComponent(pipelineId)}/heartbeat`,
        { method: 'POST', body: input },
      ),

    fail: (pipelineId: string, input: FailWorkflowStepInput) =>
      request<WorkflowPipelineDetailResponse>(
        `/api/pipelines/${encodeURIComponent(pipelineId)}/fail`,
        { method: 'POST', body: input },
      ),

    recover: (pipelineId: string, input: Partial<RecoverWorkflowPipelineInput> = {}) =>
      request<WorkflowPipelineDetailResponse>(
        `/api/pipelines/${encodeURIComponent(pipelineId)}/recover`,
        { method: 'POST', body: input },
      ),

    cancel: (pipelineId: string, input: Partial<CancelWorkflowPipelineInput> = {}) =>
      request<WorkflowPipelineDetailResponse>(
        `/api/pipelines/${encodeURIComponent(pipelineId)}/cancel`,
        { method: 'POST', body: input },
      ),
  },

  webhooks: {
    getGlobalConfig: () =>
      request<GlobalWebhookConfigResponse>('/api/webhooks/human-execution/config'),

    upsertGlobalConfig: (input: UpsertHumanWebhookConfigInput) =>
      request<HumanWebhookConfigDTO>('/api/webhooks/human-execution/config', {
        method: 'PUT',
        body: input,
      }),

    deleteGlobalConfig: () =>
      request<{ deleted: boolean; effective: HumanWebhookConfigDTO }>(
        '/api/webhooks/human-execution/config',
        { method: 'DELETE' },
      ),

    testGlobal: () =>
      request<WebhookTestPingResultDTO>('/api/webhooks/human-execution/test', {
        method: 'POST',
        body: {},
      }),

    getProjectConfig: (projectId: string) =>
      request<ProjectWebhookConfigResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/webhook-config`,
      ),

    upsertProjectConfig: (projectId: string, input: UpsertHumanWebhookConfigInput) =>
      request<HumanWebhookConfigDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/webhook-config`,
        {
          method: 'PUT',
          body: input,
        },
      ),

    deleteProjectConfig: (projectId: string) =>
      request<{ deleted: boolean; effective: HumanWebhookConfigDTO }>(
        `/api/projects/${encodeURIComponent(projectId)}/webhook-config`,
        { method: 'DELETE' },
      ),

    testProject: (projectId: string) =>
      request<WebhookTestPingResultDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/webhook-config/test`,
        {
          method: 'POST',
          body: {},
        },
      ),

    listDeliveries: (params?: {
      project_id?: string;
      execution_id?: string;
      status?: string;
      limit?: number;
    }) =>
      request<{ items: HumanWebhookDeliveryDTO[] }>(
        `/api/webhooks/human-execution/deliveries${buildQuery({
          project_id: params?.project_id,
          execution_id: params?.execution_id,
          status: params?.status,
          limit: params?.limit !== undefined ? String(params.limit) : undefined,
        })}`,
      ),
  },

  globalSkills: {
    list: (
      params?: {
        q?: string;
        tag?: string;
        status?: GlobalSkillStatusFilter;
        limit?: number;
        offset?: number;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<{
        skills: GlobalSkillSummaryDTO[];
        total: number;
        limit: number;
        offset: number;
      }>(
        `/api/global-skills${buildQuery({
          q: params?.q,
          tag: params?.tag,
          status: params?.status,
          limit: params?.limit !== undefined ? String(params.limit) : undefined,
          offset: params?.offset !== undefined ? String(params.offset) : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    get: (
      slug: string,
      params?: {
        version?: number;
        include_files?: boolean;
        file_paths?: string[];
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<{ skill: GlobalSkillDetailDTO }>(
        `/api/global-skills/${encodeURIComponent(slug)}${buildQuery({
          version: params?.version !== undefined ? String(params.version) : undefined,
          include_files:
            params?.include_files !== undefined
              ? String(params.include_files)
              : undefined,
          file_paths:
            params?.file_paths && params.file_paths.length > 0
              ? params.file_paths.join(',')
              : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    create: (input: CreateGlobalSkillInput) =>
      request<{
        skill: GlobalSkillDetailDTO;
        created: boolean;
        changed: boolean;
        skipped: boolean;
      }>('/api/global-skills', {
        method: 'POST',
        body: input,
      }),

    upsert: (slug: string, input: UpsertGlobalSkillInput) =>
      request<{
        skill: GlobalSkillDetailDTO;
        created: boolean;
        changed: boolean;
        skipped: boolean;
      }>(`/api/global-skills/${encodeURIComponent(slug)}`, {
        method: 'PUT',
        body: input,
      }),

    listVersions: (slug: string, requestOptions?: { signal?: AbortSignal }) =>
      request<{ slug: string; versions: GlobalSkillVersionSummaryDTO[] }>(
        `/api/global-skills/${encodeURIComponent(slug)}/versions`,
        { signal: requestOptions?.signal },
      ),

    getVersion: (
      slug: string,
      version: number,
      params?: {
        include_files?: boolean;
        file_paths?: string[];
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<{ version: GlobalSkillVersionDetailDTO }>(
        `/api/global-skills/${encodeURIComponent(slug)}/versions/${version}${buildQuery({
          include_files:
            params?.include_files !== undefined
              ? String(params.include_files)
              : undefined,
          file_paths:
            params?.file_paths && params.file_paths.length > 0
              ? params.file_paths.join(',')
              : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    diff: (
      slug: string,
      from: number,
      to: number,
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<{ diff: GlobalSkillDiffDTO }>(
        `/api/global-skills/${encodeURIComponent(slug)}/diff${buildQuery({
          from: String(from),
          to: String(to),
        })}`,
        { signal: requestOptions?.signal },
      ),

    rollback: (slug: string, input: RollbackGlobalSkillInput) =>
      request<{
        skill: GlobalSkillDetailDTO;
        rolled_back_from_version: number;
        restored_from_version: number;
      }>(`/api/global-skills/${encodeURIComponent(slug)}/rollback`, {
        method: 'POST',
        body: input,
      }),

    archive: (slug: string, changelog?: string) =>
      request<{ skill: GlobalSkillSummaryDTO }>(
        `/api/global-skills/${encodeURIComponent(slug)}/archive`,
        {
          method: 'POST',
          body: changelog ? { changelog } : {},
        },
      ),

    restore: (slug: string, changelog?: string) =>
      request<{ skill: GlobalSkillSummaryDTO }>(
        `/api/global-skills/${encodeURIComponent(slug)}/restore`,
        {
          method: 'POST',
          body: changelog ? { changelog } : {},
        },
      ),

    delete: (slug: string) =>
      request<{ deleted: true; slug: string }>(
        `/api/global-skills/${encodeURIComponent(slug)}`,
        {
          method: 'DELETE',
        },
      ),

    downloadUrl: (slug: string, version?: number) =>
      `/api/global-skills/${encodeURIComponent(slug)}/download${buildQuery({
        version: version !== undefined ? String(version) : undefined,
      })}`,
  },

  conversations: {
    ingestMessages: (
      projectId: string,
      input: BatchIngestConversationMessagesInput,
    ) =>
      request<BatchIngestConversationMessagesResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/messages`,
        {
          method: 'POST',
          body: input,
        },
      ),

    listMessages: (
      projectId: string,
      params?: {
        source?: ConversationMessageSource;
        thread_key?: string;
        since?: string;
        until?: string;
        unlinked_only?: boolean;
        limit?: number;
        offset?: number;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<{
        project_id: string;
        messages: ConversationMessageDTO[];
        total: number;
        limit: number;
        offset: number;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/messages${buildQuery({
          source: params?.source,
          thread_key: params?.thread_key,
          since: params?.since,
          until: params?.until,
          unlinked_only:
            params?.unlinked_only !== undefined
              ? String(params.unlinked_only)
              : undefined,
          limit: params?.limit !== undefined ? String(params.limit) : undefined,
          offset: params?.offset !== undefined ? String(params.offset) : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    getMessageContext: (
      projectId: string,
      messageId: string,
      windowSize?: number,
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<ConversationMessageContextWindowDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/messages/${encodeURIComponent(messageId)}/context${buildQuery({
          window: windowSize !== undefined ? String(windowSize) : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    status: (projectId: string, requestOptions?: { signal?: AbortSignal }) =>
      request<ConversationArchiveStatusDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/status`,
        { signal: requestOptions?.signal },
      ),

    search: (
      projectId: string,
      params?: {
        query?: string;
        category?: ConversationTopicCategory;
        status?: ConversationTopicStatus;
        chat_status?: ConversationChatStatus;
        source?: ConversationMessageSource;
        since?: string;
        until?: string;
        limit?: number;
        offset?: number;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<SearchProjectConversationsResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/search${buildQuery({
          q: params?.query,
          category: params?.category,
          status: params?.status,
          chat_status: params?.chat_status,
          source: params?.source,
          since: params?.since,
          until: params?.until,
          limit: params?.limit !== undefined ? String(params.limit) : undefined,
          offset: params?.offset !== undefined ? String(params.offset) : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    listTopics: (
      projectId: string,
      params?: {
        query?: string;
        category?: ConversationTopicCategory;
        status?: ConversationTopicStatus;
        chat_status?: ConversationChatStatus;
        source?: ConversationMessageSource;
        limit?: number;
        offset?: number;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<ListConversationTopicsResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics${buildQuery({
          q: params?.query,
          category: params?.category,
          status: params?.status,
          chat_status: params?.chat_status,
          source: params?.source,
          limit: params?.limit !== undefined ? String(params.limit) : undefined,
          offset: params?.offset !== undefined ? String(params.offset) : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    getTopic: (
      projectId: string,
      topicId: string,
      params?: {
        include_messages?: boolean;
        include_revisions?: boolean;
        include_routes?: boolean;
        context_message_id?: string;
        context_window?: number;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<ConversationTopicDetailDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics/${encodeURIComponent(topicId)}${buildQuery({
          include_messages:
            params?.include_messages !== undefined
              ? String(params.include_messages)
              : undefined,
          include_revisions:
            params?.include_revisions !== undefined
              ? String(params.include_revisions)
              : undefined,
          include_routes:
            params?.include_routes !== undefined
              ? String(params.include_routes)
              : undefined,
          context_message_id: params?.context_message_id,
          context_window:
            params?.context_window !== undefined
              ? String(params.context_window)
              : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    getTopicBinding: (
      projectId: string,
      topicId: string,
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<ConversationTopicChatBindingDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics/${encodeURIComponent(topicId)}/binding`,
        { signal: requestOptions?.signal },
      ),

    manageTopicBinding: (
      projectId: string,
      topicId: string,
      input: ManageTopicChatBindingInput,
    ) =>
      request<ConversationTopicChatBindingDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics/${encodeURIComponent(topicId)}/binding`,
        {
          method: 'PUT',
          body: input,
        },
      ),

    listRoutes: (
      projectId: string,
      params?: {
        topic_id?: string;
        source_group_id?: string;
        source_message_id?: string;
        scenario?: ConversationRouteScenario;
        status?: ConversationRouteStatus;
        target_bot?: string;
        limit?: number;
        offset?: number;
      },
      requestOptions?: { signal?: AbortSignal },
    ) =>
      request<ListConversationRoutesResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/routes${buildQuery({
          topic_id: params?.topic_id,
          source_group_id: params?.source_group_id,
          source_message_id: params?.source_message_id,
          scenario: params?.scenario,
          status: params?.status,
          target_bot: params?.target_bot,
          limit: params?.limit !== undefined ? String(params.limit) : undefined,
          offset: params?.offset !== undefined ? String(params.offset) : undefined,
        })}`,
        { signal: requestOptions?.signal },
      ),

    createTopic: (projectId: string, input: UpsertConversationTopicInput) =>
      request<{ created: boolean; topic: ConversationTopicDetailDTO }>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics`,
        {
          method: 'POST',
          body: input,
        },
      ),

    updateTopic: (
      projectId: string,
      topicId: string,
      input: Omit<UpsertConversationTopicInput, 'topic_id'>,
    ) =>
      request<{ created: boolean; topic: ConversationTopicDetailDTO }>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics/${encodeURIComponent(topicId)}`,
        {
          method: 'PATCH',
          body: input,
        },
      ),

    mergeTopic: (
      projectId: string,
      topicId: string,
      input: Omit<UpsertConversationTopicInput, 'topic_id'>,
    ) =>
      request<{ created: boolean; topic: ConversationTopicDetailDTO }>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics/${encodeURIComponent(topicId)}/merge`,
        {
          method: 'POST',
          body: input,
        },
      ),

    updateTopicStatus: (
      projectId: string,
      topicId: string,
      input: UpdateConversationTopicStatusInput,
    ) =>
      request<ConversationTopicDetailDTO>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics/${encodeURIComponent(topicId)}/status`,
        {
          method: 'PATCH',
          body: input,
        },
      ),

    deleteTopic: (projectId: string, topicId: string) =>
      request<{ deleted: boolean; topic_id: string }>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics/${encodeURIComponent(topicId)}`,
        {
          method: 'DELETE',
        },
      ),

    convertToTicket: (
      projectId: string,
      topicId: string,
      input: ConvertTopicToTicketInput = {},
    ) =>
      request<{
        topic: ConversationTopicDetailDTO;
        task: TaskDTO;
        task_url: string;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics/${encodeURIComponent(topicId)}/convert-ticket`,
        {
          method: 'POST',
          body: input,
        },
      ),

    promoteToKnowledge: (
      projectId: string,
      topicId: string,
      input: PromoteTopicToKnowledgeInput = {},
    ) =>
      request<{
        topic: ConversationTopicDetailDTO;
        proposal: KnowledgeProposalDTO;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/conversations/topics/${encodeURIComponent(topicId)}/promote-knowledge`,
        {
          method: 'POST',
          body: input,
        },
      ),
  },
};
