import type {
  ActorRole,
  AgentRunDTO,
  ApiTokenDTO,
  ChangePasswordInput,
  ContextBlockDTO,
  CreateProjectInput,
  CreateSubmissionInput,
  CreateTaskInput,
  CreateTokenInput,
  CreateUserInput,
  ProjectDTO,
  ProjectSnapshot,
  ResetUserPasswordInput,
  ReviewSubmissionInput,
  SubmissionAttachmentDTO,
  SubmissionDTO,
  SubmissionListResponse,
  TaskDTO,
  TaskDetailResponse,
  TaskFeedbackInput,
  UpdateProjectInput,
  UpdateSubmissionInput,
  UpdateTaskInput,
  UpdateUserInput,
  UpsertContextBlockInput,
  UserDTO,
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
      }
      if (typeof obj.message === 'string' && obj.message.trim().length > 0) {
        message = obj.message;
      } else if (typeof obj.error === 'string') {
        message = obj.error;
      }
      details = obj.details ?? obj.issues;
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

  projects: {
    list: () => request<{ projects: ProjectDTO[] }>('/api/projects'),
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
    snapshot: (id: string) =>
      request<ProjectSnapshot>(`/api/projects/${encodeURIComponent(id)}/snapshot`),
  },

  contexts: {
    list: (
      projectId: string,
      filters?: { slugs?: string; tags?: string; category?: string },
    ) =>
      request<{ contexts: ContextBlockDTO[] }>(
        `/api/projects/${encodeURIComponent(projectId)}/contexts${buildQuery({
          slugs: filters?.slugs,
          tags: filters?.tags,
          category: filters?.category,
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
    ) =>
      request<{ tasks: TaskDTO[] }>(
        `/api/projects/${encodeURIComponent(projectId)}/tasks${buildQuery({
          status: filters?.status,
          human_verification: filters?.human_verification,
          type: filters?.type,
          search: filters?.search,
          reporter: filters?.reporter,
        })}`,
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

  runs: {
    recover: (
      runId: string,
      input: { next_task_status: 'ready' | 'blocked'; reason: string },
    ) =>
      request<{ run: AgentRunDTO; task: TaskDTO }>(
        `/api/runs/${encodeURIComponent(runId)}/recover`,
        {
          method: 'POST',
          body: input,
        },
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
};
