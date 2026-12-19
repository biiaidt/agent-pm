import type {
  AgentRunDTO,
  ApiTokenDTO,
  ContextBlockDTO,
  CreateProjectInput,
  CreateTaskInput,
  CreateTokenInput,
  ProjectDTO,
  ProjectSnapshot,
  Role,
  TaskDTO,
  TaskDetailResponse,
  TaskFeedbackInput,
  UpdateProjectInput,
  UpdateTaskInput,
  UpsertContextBlockInput,
} from '@agent-pm/shared';

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export interface AuthMeResponse {
  authenticated: true;
  role: Role;
  name: string;
  project_ids: string[];
}

export interface LoginResponse {
  ok: true;
  role: Role;
  name: string;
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

  let serializedBody: string | undefined;
  if (body !== undefined) {
    finalHeaders['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(body);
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
    let details: unknown = undefined;

    if (payload && typeof payload === 'object') {
      const obj = payload as Record<string, unknown>;
      if (typeof obj.error === 'string') {
        message = obj.error;
      } else if (typeof obj.message === 'string') {
        message = obj.message;
      }
      details = obj.details ?? obj.issues;
    } else if (typeof payload === 'string' && payload.trim().length > 0) {
      message = payload.trim().slice(0, 200);
    }

    throw new ApiError(res.status, message, details);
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
    login: (password: string) =>
      request<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: { password },
        skipAuthRedirect: true,
      }),
    logout: () =>
      request<{ ok: boolean }>('/api/auth/logout', {
        method: 'POST',
        skipAuthRedirect: true,
      }),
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
      },
    ) =>
      request<{ tasks: TaskDTO[] }>(
        `/api/projects/${encodeURIComponent(projectId)}/tasks${buildQuery({
          status: filters?.status,
          human_verification: filters?.human_verification,
          type: filters?.type,
          search: filters?.search,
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
};
