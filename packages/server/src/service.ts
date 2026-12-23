import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIVE_RUN_STATUSES,
  ChangePasswordSchema,
  CreateProjectSchema,
  CreateTaskSchema,
  CreateTokenSchema,
  CreateUserSchema,
  HeartbeatRunSchema,
  RecoverStaleRunSchema,
  ResetUserPasswordSchema,
  SubmitAuditVerdictSchema,
  SubmitRunReportSchema,
  TaskFeedbackSchema,
  UpdateProjectSchema,
  UpdateTaskSchema,
  UpdateUserSchema,
  UpsertContextBlockSchema,
  ClaimTaskSchema,
  canTransitionTask,
  isActiveRunStatus,
  scanForSecrets,
  type AgentRunDTO,
  type ApiTokenDTO,
  type ArtifactDTO,
  type ArtifactKind,
  type AuditVerdictDTO,
  type ContextBlockDTO,
  type ContextCategory,
  type ContextIndexItemDTO,
  type EventDTO,
  type HumanVerification,
  type ProjectDTO,
  type ProjectSnapshot,
  type Role,
  type RunDetailBundle,
  type RunReportDTO,
  type RunStatus,
  type SubmitAuditVerdictInput,
  type SubmitRunReportInput,
  type TaskDTO,
  type TaskDetailResponse,
  type TaskStatus,
  type TaskType,
  type UserDTO,
  type UserRole,
} from '@agent-pm/shared';
import type { z } from 'zod';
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

export const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;

type Row = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function addMinutes(baseIso: string, minutes: number): string {
  return new Date(Date.parse(baseIso) + minutes * 60_000).toISOString();
}

function parseOrThrow<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid request payload', {
      issues: result.error.issues,
    });
  }
  return result.data;
}

function assertNoSecrets(payload: unknown, label = 'payload'): void {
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
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toContextIndexDTO(row: Row): ContextIndexItemDTO {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    slug: String(row.slug),
    title: String(row.title),
    category: String(row.category) as ContextCategory,
    summary: String(row.summary),
    tags: parseJson<string[]>(row.tags_json, []),
    updated_at: String(row.updated_at),
  };
}

function toContextBlockDTO(row: Row): ContextBlockDTO {
  return {
    ...toContextIndexDTO(row),
    content: String(row.content),
    created_at: String(row.created_at),
  };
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
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    completed_at: row.completed_at === null ? null : String(row.completed_at),
  };
}

function toRunDTO(row: Row, nowMs = Date.now(), holdingTaskLock = false): AgentRunDTO {
  const status = String(row.status) as RunStatus;
  const leaseIso = String(row.lease_expires_at);
  const leaseMs = Date.parse(leaseIso);
  const expiredActive = isActiveRunStatus(status) && leaseMs < nowMs;
  const isStale = expiredActive || (status === 'stale' && holdingTaskLock);
  const remaining = isActiveRunStatus(status)
    ? Math.max(0, Math.floor((leaseMs - nowMs) / 1000))
    : 0;

  return {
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
    lease_expires_at: leaseIso,
    last_heartbeat_at: String(row.last_heartbeat_at),
    started_at: String(row.started_at),
    submitted_at: row.submitted_at === null ? null : String(row.submitted_at),
    finished_at: row.finished_at === null ? null : String(row.finished_at),
    is_stale: isStale,
    lease_remaining_seconds: remaining,
  };
}

function toReportDTO(row: Row): RunReportDTO {
  return {
    id: String(row.id),
    run_id: String(row.run_id),
    task_id: String(row.task_id),
    report: parseJson<SubmitRunReportInput>(row.report_json, {} as SubmitRunReportInput),
    created_at: String(row.created_at),
  };
}

function toAuditDTO(row: Row): AuditVerdictDTO {
  return {
    id: String(row.id),
    run_id: String(row.run_id),
    task_id: String(row.task_id),
    verdict: parseJson<SubmitAuditVerdictInput>(row.verdict_json, {} as SubmitAuditVerdictInput),
    resulting_task_status: String(row.resulting_task_status) as TaskStatus,
    created_by_role: String(row.created_by_role) as Role,
    created_at: String(row.created_at),
  };
}

function toArtifactDTO(row: Row): ArtifactDTO {
  const id = String(row.id);
  return {
    id,
    run_id: String(row.run_id),
    task_id: String(row.task_id),
    project_id: String(row.project_id),
    kind: String(row.kind) as ArtifactKind,
    filename: String(row.filename),
    mime_type: String(row.mime_type),
    size_bytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    download_url: `/api/artifacts/${id}`,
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

function sanitizeFilename(raw: string): string {
  const base = path.posix.basename(raw.replace(/\\/g, '/'));
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!cleaned) return 'artifact.bin';
  return cleaned.slice(0, 120);
}

function recordEvent(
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

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO projects
            (id, key_prefix, name, description, repos_json, redlines_json, max_concurrency, default_lease_minutes, max_retries, next_task_seq, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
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

    this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    return { deleted: true, id: projectId };
  }

  // --- Contexts ---

  listContextIndex(projectId: string, actor: AuthActor): ContextIndexItemDTO[] {
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);
    const rows = this.db
      .prepare(
        `SELECT id, project_id, slug, title, category, summary, tags_json, updated_at
         FROM project_contexts
         WHERE project_id = ?
         ORDER BY category ASC, slug ASC`,
      )
      .all(projectId) as Row[];
    return rows.map(toContextIndexDTO);
  }

  getContextBlocks(
    projectId: string,
    filters: { slugs?: string[]; tags?: string[]; category?: string },
    actor: AuthActor,
  ): ContextBlockDTO[] {
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const rows = this.db
      .prepare(
        `SELECT * FROM project_contexts
         WHERE project_id = ?
         ORDER BY category ASC, slug ASC`,
      )
      .all(projectId) as Row[];

    let blocks = rows.map(toContextBlockDTO);
    if (filters.category) {
      blocks = blocks.filter((b) => b.category === filters.category);
    }
    if (filters.slugs && filters.slugs.length > 0) {
      const slugSet = new Set(filters.slugs);
      blocks = blocks.filter((b) => slugSet.has(b.slug));
    }
    if (filters.tags && filters.tags.length > 0) {
      const tagSet = new Set(filters.tags);
      blocks = blocks.filter((b) => b.tags.some((t) => tagSet.has(t)));
    }
    return blocks;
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

    const now = nowIso();
    const existing = this.db
      .prepare('SELECT id, created_at FROM project_contexts WHERE project_id = ? AND slug = ?')
      .get(projectId, data.slug) as { id: string; created_at: string } | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE project_contexts SET
            title = ?, category = ?, summary = ?, content = ?, tags_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          data.title,
          data.category,
          data.summary,
          data.content,
          JSON.stringify(data.tags),
          now,
          existing.id,
        );
    } else {
      const id = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO project_contexts
            (id, project_id, slug, title, category, summary, content, tags_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          projectId,
          data.slug,
          data.title,
          data.category,
          data.summary,
          data.content,
          JSON.stringify(data.tags),
          now,
          now,
        );
    }

    recordEvent(this.db, {
      project_id: projectId,
      actor_role: actor.role,
      actor_name: actor.name,
      actor_user_id: actor.user_id,
      event_type: existing ? 'context_updated' : 'context_created',
      payload: { slug: data.slug, category: data.category },
      created_at: now,
    });

    const row = this.db
      .prepare('SELECT * FROM project_contexts WHERE project_id = ? AND slug = ?')
      .get(projectId, data.slug) as Row;
    return toContextBlockDTO(row);
  }

  deleteContextBlock(
    projectId: string,
    slug: string,
    actor: AuthActor,
  ): { deleted: true; project_id: string; slug: string } {
    assertRole(actor, ['admin', 'orchestrator']);
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const existing = this.db
      .prepare('SELECT id FROM project_contexts WHERE project_id = ? AND slug = ?')
      .get(projectId, slug);
    if (!existing) {
      throw new HttpError(404, 'CONTEXT_NOT_FOUND', `Context block "${slug}" not found`);
    }
    this.db
      .prepare('DELETE FROM project_contexts WHERE project_id = ? AND slug = ?')
      .run(projectId, slug);
    return { deleted: true, project_id: projectId, slug };
  }

  // --- Snapshot ---

  getProjectSnapshot(
    projectId: string,
    filters: { capabilities?: string[]; host?: string },
    actor: AuthActor,
  ): ProjectSnapshot {
    assertProjectAccess(actor, projectId);
    const project = toProjectDTO(this.requireProjectRow(projectId));
    const now = nowIso();
    const nowMs = Date.parse(now);

    const taskRows = this.db
      .prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY priority ASC, created_at ASC')
      .all(projectId) as Row[];
    const deletedUserIds = this.getDeletedUserIdSet(
      taskRows.map((r) => (r.created_by_user_id ? String(r.created_by_user_id) : null)),
    );
    const tasks = taskRows.map((r) => toTaskDTO(r, deletedUserIds));

    const taskStatusByKey = new Map<string, TaskStatus>();
    const activeRunIds = new Set<string>();
    for (const t of tasks) {
      taskStatusByKey.set(t.key.toUpperCase(), t.status);
      if (t.active_run_id) activeRunIds.add(t.active_run_id);
    }

    const runRows = this.db
      .prepare('SELECT * FROM agent_runs WHERE project_id = ? ORDER BY started_at DESC')
      .all(projectId) as Row[];

    const runsById = new Map<string, AgentRunDTO>();
    const activeRuns: AgentRunDTO[] = [];
    const staleRuns: AgentRunDTO[] = [];

    for (const r of runRows) {
      const id = String(r.id);
      const dto = toRunDTO(r, nowMs, activeRunIds.has(id));
      runsById.set(id, dto);
      if (isActiveRunStatus(dto.status) && !dto.is_stale) {
        activeRuns.push(dto);
      } else if (dto.is_stale) {
        staleRuns.push(dto);
      }
    }

    const capSet =
      filters.capabilities && filters.capabilities.length > 0
        ? new Set(filters.capabilities.map((c) => c.trim()).filter(Boolean))
        : null;

    const dispatchable = tasks.filter((t) => {
      if (t.status !== 'ready') return false;
      if (!t.auto_dispatch) return false;
      if (t.active_run_id !== null) return false;
      if (!t.blocked_by.every((k) => taskStatusByKey.get(k.toUpperCase()) === 'done')) {
        return false;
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

    const contextIndex = this.listContextIndex(projectId, actor);

    return {
      generated_at: now,
      project,
      capacity: {
        active_count: activeRuns.length,
        max_concurrency: project.max_concurrency,
        available_slots: Math.max(0, project.max_concurrency - activeRuns.length),
      },
      active_runs: activeRuns,
      stale_runs: staleRuns,
      queues: {
        dispatchable,
        pending_audit: pendingAudit,
        awaiting_device_test: awaitingDeviceTest,
        blocked,
        draft,
      },
      counts,
      context_index: contextIndex,
    };
  }

  // --- Tasks ---

  listTasks(
    projectId: string,
    filters: {
      status?: string;
      human_verification?: string;
      type?: string;
      search?: string;
    },
    actor: AuthActor,
  ): TaskDTO[] {
    assertProjectAccess(actor, projectId);
    this.requireProjectRow(projectId);

    const rows = this.db
      .prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY priority ASC, seq ASC')
      .all(projectId) as Row[];
    const deletedUserIds = this.getDeletedUserIdSet(
      rows.map((r) => (r.created_by_user_id ? String(r.created_by_user_id) : null)),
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
    if (filters.search && filters.search.trim()) {
      const q = filters.search.trim().toLowerCase();
      tasks = tasks.filter(
        (t) =>
          t.key.toLowerCase().includes(q) ||
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q),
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

    const nowMs = Date.now();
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

      return {
        run,
        report: reportRow ? toReportDTO(reportRow) : null,
        audits: auditRows.map(toAuditDTO),
        artifacts: artifactRows.map(toArtifactDTO),
      };
    });

    const eventRows = this.db
      .prepare('SELECT * FROM events WHERE task_id = ? ORDER BY id DESC LIMIT 200')
      .all(baseTask.id) as Row[];

    const deletedUserIds = this.getDeletedUserIdSet([
      baseTask.created_by_user_id,
      ...eventRows.map((e) => (e.actor_user_id ? String(e.actor_user_id) : null)),
    ]);
    const task = toTaskDTO(row, deletedUserIds);

    return {
      task,
      blockers_resolved: blockersResolved,
      blocking_tasks: blockingTasks,
      related_tasks: relatedTasks,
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

      this.db
        .prepare('UPDATE projects SET next_task_seq = ?, updated_at = ? WHERE id = ?')
        .run(seq + 1, now, projectId);

      this.db
        .prepare(
          `INSERT INTO tasks
            (id, key, project_id, seq, title, description, type, priority, status, auto_dispatch,
             human_verification, acceptance_criteria_json, required_capabilities_json, target_repos_json,
             blocked_by_json, related_to_json, max_retries, created_by_user_id, created_by_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'none', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          JSON.stringify(data.required_capabilities),
          JSON.stringify(data.target_repos),
          JSON.stringify(data.blocked_by),
          JSON.stringify(data.related_to),
          data.max_retries ?? null,
          actor.user_id,
          actor.display_name ?? actor.name,
          now,
          now,
        );

      recordEvent(this.db, {
        project_id: projectId,
        task_id: createdId,
        task_key: key,
        actor_role: actor.role,
        actor_name: actor.name,
        actor_user_id: actor.user_id,
        event_type: 'task_created',
        payload: { title: data.title, type: data.type, status: data.status, priority: data.priority },
        created_at: now,
      });
    });

    return toTaskDTO(this.requireTaskRow(createdId));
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

    const now = nowIso();
    const completedAt =
      nextStatus === 'done'
        ? current.completed_at ?? now
        : data.status !== undefined
          ? null
          : current.completed_at;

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
          required_capabilities_json = ?,
          target_repos_json = ?,
          blocked_by_json = ?,
          related_to_json = ?,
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
        data.max_retries === undefined ? current.max_retries : data.max_retries,
        data.blocked_reason === undefined ? current.blocked_reason : data.blocked_reason,
        completedAt,
        now,
        current.id,
      );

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

    const updatedRow = this.requireTaskRow(current.id);
    const deletedSet = this.getDeletedUserIdSet([
      updatedRow.created_by_user_id ? String(updatedRow.created_by_user_id) : null,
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
  ): { run: AgentRunDTO; task: TaskDTO } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin or orchestrator can recover/release a run',
    );
    const data = parseOrThrow(RecoverStaleRunSchema, input);
    assertNoSecrets(data, 'recover stale run');

    const now = nowIso();
    let taskId = '';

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
        },
        created_at: now,
      });
    });

    return {
      run: toRunDTO(this.requireRunRow(runId), Date.parse(now), false),
      task: toTaskDTO(this.requireTaskRow(taskId)),
    };
  }

  submitRunReport(
    runId: string,
    input: unknown,
    actor: AuthActor,
  ): { run: AgentRunDTO; task: TaskDTO; report: RunReportDTO } {
    assertRole(actor, ['admin', 'orchestrator', 'worker']);
    const data = parseOrThrow(SubmitRunReportSchema, input);
    assertNoSecrets(data, 'run report');

    const now = nowIso();
    let reportId = '';
    let taskId = '';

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

      reportId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO run_reports (id, run_id, task_id, report_json, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(reportId, runId, taskId, JSON.stringify(data), now);

      this.db
        .prepare(
          `UPDATE agent_runs
           SET status = 'submitted', submitted_at = ?, last_heartbeat_at = ?
           WHERE id = ?`,
        )
        .run(now, now, runId);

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
        },
        created_at: now,
      });
    });

    const reportRow = this.db
      .prepare('SELECT * FROM run_reports WHERE id = ?')
      .get(reportId) as Row;
    return {
      run: toRunDTO(this.requireRunRow(runId), Date.parse(now), true),
      task: toTaskDTO(this.requireTaskRow(taskId)),
      report: toReportDTO(reportRow),
    };
  }

  submitAuditVerdict(
    runId: string,
    input: unknown,
    actor: AuthActor,
  ): { run: AgentRunDTO; task: TaskDTO; audit: AuditVerdictDTO } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Worker role is strictly forbidden from submitting audit verdicts',
    );
    const verdict = parseOrThrow(SubmitAuditVerdictSchema, input);
    assertNoSecrets(verdict, 'audit verdict');

    const now = nowIso();
    let auditId = '';
    let taskId = '';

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

      this.db
        .prepare('UPDATE agent_runs SET status = ?, finished_at = ? WHERE id = ?')
        .run(nextRunStatus, now, runId);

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
            (id, run_id, task_id, verdict_json, resulting_task_status, created_by_role, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          auditId,
          runId,
          task.id,
          JSON.stringify(verdict),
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
        },
        created_at: now,
      });
    });

    const auditRow = this.db
      .prepare('SELECT * FROM audit_verdicts WHERE id = ?')
      .get(auditId) as Row;
    return {
      run: toRunDTO(this.requireRunRow(runId), Date.parse(now), false),
      task: toTaskDTO(this.requireTaskRow(taskId)),
      audit: toAuditDTO(auditRow),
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

  saveArtifact(
    runId: string,
    payload: {
      filename: string;
      mime_type: string;
      kind: ArtifactKind;
      buffer: Buffer;
    },
    actor: AuthActor,
  ): ArtifactDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker']);
    if (payload.buffer.byteLength > MAX_ARTIFACT_BYTES) {
      throw new HttpError(
        413,
        'ARTIFACT_TOO_LARGE',
        `Artifact exceeds maximum size of ${MAX_ARTIFACT_BYTES} bytes`,
      );
    }

    const runRow = this.requireRunRow(runId);
    const projectId = String(runRow.project_id);
    const taskId = String(runRow.task_id);
    assertProjectAccess(actor, projectId);

    const safeName = sanitizeFilename(payload.filename);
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
        payload.mime_type || 'application/octet-stream',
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
    const info = this.getArtifactMeta(artifactId, actor);
    if (!fs.existsSync(info.absolute_path)) {
      throw new HttpError(404, 'ARTIFACT_FILE_MISSING', 'Artifact file missing on disk');
    }
    const buffer = fs.readFileSync(info.absolute_path);
    const { absolute_path: _unused, ...meta } = info;
    return { meta, buffer };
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
        `SELECT id, project_id, task_id, task_key, status, lease_expires_at
         FROM agent_runs
         WHERE status IN (${placeholders}) AND lease_expires_at < ?`,
      )
      .all(...ACTIVE_RUN_STATUSES, now) as Row[];

    const updateStmt = db.prepare("UPDATE agent_runs SET status = 'stale' WHERE id = ?");
    for (const r of rows) {
      const id = String(r.id);
      updateStmt.run(id);
      expiredIds.push(id);
      recordEvent(db, {
        project_id: String(r.project_id),
        task_id: String(r.task_id),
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
