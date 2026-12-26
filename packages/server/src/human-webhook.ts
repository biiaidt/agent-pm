import crypto from 'node:crypto';
import {
  UpsertHumanWebhookConfigSchema,
  maskWebhookUrl,
  type HumanExecutionWebhookEventType,
  type HumanExecutionWebhookPayload,
  type HumanStage,
  type HumanWebhookConfigDTO,
  type HumanWebhookConfigSource,
  type HumanWebhookDeliveryDTO,
  type HumanWebhookDeliveryStatus,
  type WebhookTestPingPayload,
  type WebhookTestPingResultDTO,
  type WorkflowPipelineWebhookPayload,
} from '@agent-pm/shared';
import { assertProjectAccess, assertRole, hasProjectAccess, type AuthActor } from './auth.js';
import type { ServerConfig } from './config.js';
import { boolToInt, intToBool, parseJson, withImmediateTransaction, type Db } from './db.js';
import { HttpError } from './errors.js';

const GLOBAL_SCOPE_KEY = '__global__';
const MAX_TIMEOUT_MS = 5000;
const MIN_TIMEOUT_MS = 100;
const DEFAULT_TIMEOUT_MS = 4500;
const DEFAULT_DEDUPE_WINDOW_MS = 5000;
const MAX_DEDUPE_WINDOW_MS = 60_000;
const WEBHOOK_MANAGE_ROLES = ['admin', 'orchestrator'] as const;

type Row = Record<string, unknown>;

export interface ResolvedWebhookTarget {
  enabled: boolean;
  url: string | null;
  token: string | null;
  headers: Record<string, string>;
  timeoutMs: number;
  dedupeWindowMs: number;
  source: HumanWebhookConfigSource;
}

export interface WebhookDispatchEnqueueResult {
  delivery_id: string;
  event_id: string;
  event_key: string;
  status: HumanWebhookDeliveryStatus;
  dispatched_at: string | null;
  config_source: HumanWebhookConfigSource;
}

export interface HumanWebhookEnvDefaults {
  url: string | null;
  token: string | null;
  headers: Record<string, string>;
  timeoutMs: number;
  dedupeWindowMs: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function clampTimeoutMs(val: number | undefined | null): number {
  if (val === undefined || val === null || !Number.isFinite(val)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(val)));
}

function clampDedupeWindowMs(val: number | undefined | null): number {
  if (val === undefined || val === null || !Number.isFinite(val)) return DEFAULT_DEDUPE_WINDOW_MS;
  return Math.min(MAX_DEDUPE_WINDOW_MS, Math.max(0, Math.round(val)));
}

function maskTokenPreview(token: string | null | undefined): string | null {
  if (!token) return null;
  const trimmed = token.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return '****';
  return `****${trimmed.slice(-4)}`;
}

function sanitizeUrlForLog(rawUrl: string | null | undefined): string | null {
  return maskWebhookUrl(rawUrl);
}

function sanitizeTextForDisplay(
  rawText: string,
  secretsToRedact: Array<string | null | undefined> = [],
  maxLength = 500,
): string {
  let out = rawText;
  for (const secret of secretsToRedact) {
    const trimmed = secret?.trim();
    if (!trimmed || trimmed.length < 4) continue;
    if (out.includes(trimmed)) {
      const replacement = /^https?:\/\//i.test(trimmed)
        ? (maskWebhookUrl(trimmed) ?? '[REDACTED_URL]')
        : '[REDACTED]';
      out = out.split(trimmed).join(replacement);
    }
  }
  return out
    .replace(/(bearer\s+)[a-zA-Z0-9._~+/=-]{6,}/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|secret|key|auth|signature|api_key)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/[^/\s]+\/(?:[^\s/?#]+\/)*)([^\s/?#]{10,})/gi, (_m, prefix, seg) => {
      const s = String(seg);
      return `${prefix}****${s.slice(-4)}`;
    })
    .slice(0, maxLength);
}

function sanitizeErrorMessage(
  err: unknown,
  secretsToRedact: Array<string | null | undefined> = [],
): string {
  const raw =
    err instanceof Error
      ? err.name === 'TimeoutError' || err.name === 'AbortError'
        ? `Webhook request timed out (${err.message || err.name})`
        : err.message || err.name
      : String(err ?? 'Unknown webhook error');
  return sanitizeTextForDisplay(raw, secretsToRedact, 500);
}

function parseHeadersMap(raw: unknown): Record<string, string> {
  const parsed = parseJson<Record<string, unknown>>(raw, {});
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    const key = k.trim();
    if (!key || v === null || v === undefined) continue;
    out[key] = String(v);
  }
  return out;
}

function toConfigDTO(
  row: Row,
  scope: 'global' | 'project',
  source: HumanWebhookConfigSource,
): HumanWebhookConfigDTO {
  const token = row.token === null || row.token === undefined ? null : String(row.token);
  const headers = parseHeadersMap(row.headers_json);
  const urlStr = typeof row.url === 'string' && row.url.trim().length > 0 ? row.url.trim() : null;
  const maskedUrl = maskWebhookUrl(urlStr);
  return {
    scope,
    project_id: row.project_id === null || row.project_id === undefined ? null : String(row.project_id),
    enabled: intToBool(row.enabled),
    url: maskedUrl,
    has_url: Boolean(urlStr),
    url_masked: maskedUrl,
    has_token: Boolean(token && token.trim().length > 0),
    token_preview: maskTokenPreview(token),
    header_names: Object.keys(headers).sort(),
    timeout_ms: clampTimeoutMs(Number(row.timeout_ms)),
    dedupe_window_ms: clampDedupeWindowMs(Number(row.dedupe_window_ms)),
    source,
    updated_by_role:
      row.updated_by_role === null || row.updated_by_role === undefined
        ? null
        : String(row.updated_by_role),
    updated_by_name:
      row.updated_by_name === null || row.updated_by_name === undefined
        ? null
        : String(row.updated_by_name),
    updated_at:
      row.updated_at === null || row.updated_at === undefined ? null : String(row.updated_at),
  };
}

function toDeliveryDTO(row: Row): HumanWebhookDeliveryDTO {
  return {
    id: String(row.id),
    event_id: String(row.event_id),
    event_key: String(row.event_key),
    event_type: String(row.event_type) as HumanExecutionWebhookEventType | 'webhook.test_ping' | string,
    project_id:
      row.project_id === null || row.project_id === undefined ? null : String(row.project_id),
    test_task_id:
      row.test_task_id === null || row.test_task_id === undefined
        ? null
        : String(row.test_task_id),
    test_run_id: String(row.test_run_id),
    execution_id: String(row.execution_id),
    case_key: String(row.case_key),
    human_stage: String(row.human_stage) as HumanStage | 'resumed' | string,
    target_url:
      row.target_url === null || row.target_url === undefined
        ? null
        : maskWebhookUrl(String(row.target_url)),
    config_source: String(row.config_source) as HumanWebhookConfigSource,
    status: String(row.status) as HumanWebhookDeliveryStatus,
    http_status:
      row.http_status === null || row.http_status === undefined ? null : Number(row.http_status),
    duration_ms:
      row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
    error_message:
      row.error_message === null || row.error_message === undefined
        ? null
        : String(row.error_message),
    payload: parseJson<HumanExecutionWebhookPayload | WebhookTestPingPayload | Record<string, unknown>>(
      row.payload_json,
      {},
    ),
    triggered_at: String(row.triggered_at),
    dispatched_at:
      row.dispatched_at === null || row.dispatched_at === undefined
        ? null
        : String(row.dispatched_at),
    completed_at:
      row.completed_at === null || row.completed_at === undefined
        ? null
        : String(row.completed_at),
    created_at: String(row.created_at),
  };
}

export class HumanWebhookDispatcher {
  private readonly envDefaults: HumanWebhookEnvDefaults;
  private readonly dedupeCache = new Map<string, number>();
  private readonly inflight = new Set<Promise<void>>();
  private closed = false;

  constructor(
    private readonly db: Db,
    config: Pick<
      ServerConfig,
      | 'humanWebhookUrl'
      | 'humanWebhookToken'
      | 'humanWebhookHeaders'
      | 'humanWebhookTimeoutMs'
      | 'humanWebhookDedupeWindowMs'
    >,
  ) {
    this.envDefaults = {
      url: config.humanWebhookUrl,
      token: config.humanWebhookToken,
      headers: { ...config.humanWebhookHeaders },
      timeoutMs: clampTimeoutMs(config.humanWebhookTimeoutMs),
      dedupeWindowMs: clampDedupeWindowMs(config.humanWebhookDedupeWindowMs),
    };
  }

  /**
   * Resolve effective webhook target for a project:
   * project_db override > global_db override > env defaults.
   */
  resolveEffectiveTarget(projectId: string): ResolvedWebhookTarget {
    const projectRow = this.db
      .prepare('SELECT * FROM webhook_configs WHERE scope_key = ?')
      .get(projectId) as Row | undefined;
    if (projectRow) {
      const enabled = intToBool(projectRow.enabled);
      const url = typeof projectRow.url === 'string' && projectRow.url.trim() ? projectRow.url.trim() : null;
      return {
        enabled: enabled && Boolean(url),
        url: enabled ? url : null,
        token:
          projectRow.token === null || projectRow.token === undefined
            ? null
            : String(projectRow.token),
        headers: parseHeadersMap(projectRow.headers_json),
        timeoutMs: clampTimeoutMs(Number(projectRow.timeout_ms)),
        dedupeWindowMs: clampDedupeWindowMs(Number(projectRow.dedupe_window_ms)),
        source: 'project_db',
      };
    }

    const globalRow = this.db
      .prepare('SELECT * FROM webhook_configs WHERE scope_key = ?')
      .get(GLOBAL_SCOPE_KEY) as Row | undefined;
    if (globalRow) {
      const enabled = intToBool(globalRow.enabled);
      const url = typeof globalRow.url === 'string' && globalRow.url.trim() ? globalRow.url.trim() : null;
      return {
        enabled: enabled && Boolean(url),
        url: enabled ? url : null,
        token:
          globalRow.token === null || globalRow.token === undefined
            ? null
            : String(globalRow.token),
        headers: parseHeadersMap(globalRow.headers_json),
        timeoutMs: clampTimeoutMs(Number(globalRow.timeout_ms)),
        dedupeWindowMs: clampDedupeWindowMs(Number(globalRow.dedupe_window_ms)),
        source: 'global_db',
      };
    }

    if (this.envDefaults.url) {
      return {
        enabled: true,
        url: this.envDefaults.url,
        token: this.envDefaults.token,
        headers: { ...this.envDefaults.headers },
        timeoutMs: this.envDefaults.timeoutMs,
        dedupeWindowMs: this.envDefaults.dedupeWindowMs,
        source: 'env',
      };
    }

    return {
      enabled: false,
      url: null,
      token: null,
      headers: {},
      timeoutMs: this.envDefaults.timeoutMs,
      dedupeWindowMs: this.envDefaults.dedupeWindowMs,
      source: 'none',
    };
  }

  /**
   * Resolve effective global webhook target:
   * global_db override > env defaults.
   */
  resolveGlobalEffectiveTarget(): ResolvedWebhookTarget {
    const globalRow = this.db
      .prepare('SELECT * FROM webhook_configs WHERE scope_key = ?')
      .get(GLOBAL_SCOPE_KEY) as Row | undefined;
    if (globalRow) {
      const enabled = intToBool(globalRow.enabled);
      const url = typeof globalRow.url === 'string' && globalRow.url.trim() ? globalRow.url.trim() : null;
      return {
        enabled: enabled && Boolean(url),
        url: enabled ? url : null,
        token:
          globalRow.token === null || globalRow.token === undefined
            ? null
            : String(globalRow.token),
        headers: parseHeadersMap(globalRow.headers_json),
        timeoutMs: clampTimeoutMs(Number(globalRow.timeout_ms)),
        dedupeWindowMs: clampDedupeWindowMs(Number(globalRow.dedupe_window_ms)),
        source: 'global_db',
      };
    }

    if (this.envDefaults.url) {
      return {
        enabled: true,
        url: this.envDefaults.url,
        token: this.envDefaults.token,
        headers: { ...this.envDefaults.headers },
        timeoutMs: this.envDefaults.timeoutMs,
        dedupeWindowMs: this.envDefaults.dedupeWindowMs,
        source: 'env',
      };
    }

    return {
      enabled: false,
      url: null,
      token: null,
      headers: {},
      timeoutMs: this.envDefaults.timeoutMs,
      dedupeWindowMs: this.envDefaults.dedupeWindowMs,
      source: 'none',
    };
  }

  private toEnvConfigDTO(): HumanWebhookConfigDTO {
    const maskedUrl = maskWebhookUrl(this.envDefaults.url);
    return {
      scope: 'global',
      project_id: null,
      enabled: Boolean(this.envDefaults.url),
      url: maskedUrl,
      has_url: Boolean(this.envDefaults.url),
      url_masked: maskedUrl,
      has_token: Boolean(this.envDefaults.token),
      token_preview: maskTokenPreview(this.envDefaults.token),
      header_names: Object.keys(this.envDefaults.headers).sort(),
      timeout_ms: this.envDefaults.timeoutMs,
      dedupe_window_ms: this.envDefaults.dedupeWindowMs,
      source: this.envDefaults.url ? 'env' : 'none',
      updated_by_role: null,
      updated_by_name: null,
      updated_at: null,
    };
  }

  getGlobalConfig(actor: AuthActor): {
    override: HumanWebhookConfigDTO | null;
    env_default: HumanWebhookConfigDTO;
    effective: HumanWebhookConfigDTO;
  } {
    assertRole(actor, WEBHOOK_MANAGE_ROLES, 'Only admin or orchestrator can inspect webhook config');
    const row = this.db
      .prepare('SELECT * FROM webhook_configs WHERE scope_key = ?')
      .get(GLOBAL_SCOPE_KEY) as Row | undefined;
    const override = row ? toConfigDTO(row, 'global', 'global_db') : null;
    const envDefault = this.toEnvConfigDTO();
    return {
      override,
      env_default: envDefault,
      effective: override ?? envDefault,
    };
  }

  upsertGlobalConfig(input: unknown, actor: AuthActor): HumanWebhookConfigDTO {
    assertRole(actor, WEBHOOK_MANAGE_ROLES, 'Only admin or orchestrator can update global webhook config');
    return this.upsertConfig(GLOBAL_SCOPE_KEY, null, 'global', 'global_db', input, actor);
  }

  deleteGlobalConfig(actor: AuthActor): { deleted: boolean; effective: HumanWebhookConfigDTO } {
    assertRole(actor, WEBHOOK_MANAGE_ROLES, 'Only admin or orchestrator can delete global webhook config');
    const res = this.db
      .prepare('DELETE FROM webhook_configs WHERE scope_key = ?')
      .run(GLOBAL_SCOPE_KEY);
    return {
      deleted: Number(res.changes) > 0,
      effective: this.toEnvConfigDTO(),
    };
  }

  getProjectConfig(
    projectId: string,
    actor: AuthActor,
  ): {
    project_id: string;
    override: HumanWebhookConfigDTO | null;
    effective: HumanWebhookConfigDTO;
  } {
    assertRole(actor, WEBHOOK_MANAGE_ROLES, 'Only admin or orchestrator can inspect project webhook config');
    assertProjectAccess(actor, projectId);
    this.requireProject(projectId);

    const projectRow = this.db
      .prepare('SELECT * FROM webhook_configs WHERE scope_key = ?')
      .get(projectId) as Row | undefined;
    const override = projectRow ? toConfigDTO(projectRow, 'project', 'project_db') : null;

    if (override) {
      return { project_id: projectId, override, effective: override };
    }
    const globalRow = this.db
      .prepare('SELECT * FROM webhook_configs WHERE scope_key = ?')
      .get(GLOBAL_SCOPE_KEY) as Row | undefined;
    const effective = globalRow
      ? toConfigDTO(globalRow, 'global', 'global_db')
      : this.toEnvConfigDTO();

    return { project_id: projectId, override: null, effective };
  }

  upsertProjectConfig(projectId: string, input: unknown, actor: AuthActor): HumanWebhookConfigDTO {
    assertRole(actor, WEBHOOK_MANAGE_ROLES, 'Only admin or orchestrator can update project webhook config');
    assertProjectAccess(actor, projectId);
    this.requireProject(projectId);
    return this.upsertConfig(projectId, projectId, 'project', 'project_db', input, actor);
  }

  deleteProjectConfig(
    projectId: string,
    actor: AuthActor,
  ): { deleted: boolean; effective: HumanWebhookConfigDTO } {
    assertRole(actor, WEBHOOK_MANAGE_ROLES, 'Only admin or orchestrator can delete project webhook config');
    assertProjectAccess(actor, projectId);
    this.requireProject(projectId);
    const res = this.db
      .prepare('DELETE FROM webhook_configs WHERE scope_key = ?')
      .run(projectId);
    const globalRow = this.db
      .prepare('SELECT * FROM webhook_configs WHERE scope_key = ?')
      .get(GLOBAL_SCOPE_KEY) as Row | undefined;
    return {
      deleted: Number(res.changes) > 0,
      effective: globalRow
        ? toConfigDTO(globalRow, 'global', 'global_db')
        : this.toEnvConfigDTO(),
    };
  }

  listDeliveries(
    query: {
      project_id?: string;
      execution_id?: string;
      status?: string;
      limit?: number;
    },
    actor: AuthActor,
  ): { items: HumanWebhookDeliveryDTO[] } {
    assertRole(actor, WEBHOOK_MANAGE_ROLES, 'Only admin or orchestrator can inspect webhook deliveries');
    if (query.project_id) {
      assertProjectAccess(actor, query.project_id);
    }

    const where: string[] = [];
    const params: Array<string | number> = [];
    if (query.project_id) {
      where.push('project_id = ?');
      params.push(query.project_id);
    }
    if (query.execution_id) {
      where.push('execution_id = ?');
      params.push(query.execution_id);
    }
    if (query.status) {
      where.push('status = ?');
      params.push(query.status);
    }
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const sql = `SELECT * FROM webhook_deliveries ${
      where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
    } ORDER BY created_at DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(...params, limit) as Row[];
    const items = rows
      .filter((r) => {
        if (r.project_id === null || r.project_id === undefined) {
          return actor.role === 'admin' || actor.project_ids.includes('*');
        }
        return hasProjectAccess(actor, String(r.project_id));
      })
      .map(toDeliveryDTO);
    return { items };
  }

  /**
   * APM-39: Controlled one-click connectivity test ping for a project's effective webhook
   * (project_db > global_db > env). Uses ONLY persisted/env configuration (never arbitrary user URL).
   */
  async testProjectWebhook(
    projectId: string,
    actor: AuthActor,
  ): Promise<WebhookTestPingResultDTO> {
    assertRole(actor, WEBHOOK_MANAGE_ROLES, 'Only admin or orchestrator can test webhook config');
    assertProjectAccess(actor, projectId);
    const projectName = this.requireProject(projectId);
    const target = this.resolveEffectiveTarget(projectId);
    return this.executeTestPing('project', projectId, projectName, target, actor);
  }

  /**
   * APM-39: Controlled one-click connectivity test ping for the global effective webhook
   * (global_db > env). Uses ONLY persisted/env configuration (never arbitrary user URL).
   */
  async testGlobalWebhook(actor: AuthActor): Promise<WebhookTestPingResultDTO> {
    assertRole(actor, WEBHOOK_MANAGE_ROLES, 'Only admin or orchestrator can test webhook config');
    const target = this.resolveGlobalEffectiveTarget();
    return this.executeTestPing('global', null, undefined, target, actor);
  }

  private async executeTestPing(
    scope: 'global' | 'project',
    projectId: string | null,
    projectName: string | undefined,
    target: ResolvedWebhookTarget,
    actor: AuthActor,
  ): Promise<WebhookTestPingResultDTO> {
    const deliveryId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    const triggeredAt = nowIso();
    const eventKey = `test_ping:${scope}:${projectId ?? 'global'}:${eventId}`;

    const payload: WebhookTestPingPayload = {
      event_type: 'webhook.test_ping',
      event_id: eventId,
      event_key: eventKey,
      scope,
      project_id: projectId,
      ...(projectName ? { project_name: projectName } : {}),
      test: true,
      config_source: target.source,
      triggered_at: triggeredAt,
      actor_role: actor.role,
      actor_name: actor.name,
      message:
        scope === 'project'
          ? `AgentPM webhook connectivity test ping for project ${projectId}`
          : 'AgentPM global webhook connectivity test ping',
    };

    const sanitizedTarget = maskWebhookUrl(target.url);

    if (!target.enabled || !target.url) {
      const completedAt = nowIso();
      const errorMessage =
        target.source === 'none'
          ? 'Webhook URL is not configured'
          : 'Webhook is currently disabled or URL is empty';
      this.recordTestPingDeliveryRow({
        id: deliveryId,
        payload,
        targetUrl: sanitizedTarget,
        configSource: target.source,
        status: 'not_configured',
        httpStatus: null,
        durationMs: 0,
        errorMessage,
        dispatchedAt: null,
        completedAt,
        createdAt: completedAt,
      });
      return {
        delivery_id: deliveryId,
        event_id: eventId,
        event_type: 'webhook.test_ping',
        scope,
        project_id: projectId,
        status: 'not_configured',
        http_status: null,
        duration_ms: 0,
        source: target.source,
        target_url: sanitizedTarget,
        response_preview: null,
        error_message: errorMessage,
        triggered_at: triggeredAt,
        completed_at: completedAt,
      };
    }

    const effectiveTimeoutMs = clampTimeoutMs(target.timeoutMs);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'agent-pm-webhook/1.0',
      'X-AgentPM-Event': 'webhook.test_ping',
      'X-AgentPM-Event-Id': eventId,
      'X-AgentPM-Event-Key': eventKey,
      'X-AgentPM-Scope': scope,
      ...(projectId ? { 'X-AgentPM-Project-Id': projectId } : {}),
      'X-AgentPM-Delivery-Id': deliveryId,
      'X-AgentPM-Test-Ping': 'true',
      ...target.headers,
    };
    const hasAuthHeader = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
    if (target.token && !hasAuthHeader) {
      headers.Authorization = `Bearer ${target.token}`;
    }

    const secretsToRedact = [target.url, target.token, ...Object.values(target.headers)];
    const startMs = Date.now();
    let httpStatus: number | null = null;
    let responsePreview: string | null = null;
    let errorMessage: string | null = null;
    let finalStatus: HumanWebhookDeliveryStatus = 'failed';

    try {
      const res = await fetch(target.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(effectiveTimeoutMs),
      });
      httpStatus = res.status;
      const rawBody = (await res.text().catch(() => '')).trim();
      const safeBody = rawBody ? sanitizeTextForDisplay(rawBody, secretsToRedact, 200) : null;
      if (res.ok) {
        finalStatus = 'delivered';
        responsePreview = safeBody || `HTTP ${res.status} OK`;
      } else {
        responsePreview = safeBody;
        errorMessage = sanitizeErrorMessage(
          `Webhook responded with HTTP ${res.status}${safeBody ? `: ${safeBody}` : ''}`,
          secretsToRedact,
        );
      }
    } catch (err) {
      errorMessage = sanitizeErrorMessage(err, secretsToRedact);
    }

    const durationMs = Math.max(0, Date.now() - startMs);
    const completedAt = nowIso();

    this.recordTestPingDeliveryRow({
      id: deliveryId,
      payload,
      targetUrl: sanitizedTarget,
      configSource: target.source,
      status: finalStatus,
      httpStatus,
      durationMs,
      errorMessage,
      dispatchedAt: triggeredAt,
      completedAt,
      createdAt: completedAt,
    });

    return {
      delivery_id: deliveryId,
      event_id: eventId,
      event_type: 'webhook.test_ping',
      scope,
      project_id: projectId,
      status: finalStatus,
      http_status: httpStatus,
      duration_ms: durationMs,
      source: target.source,
      target_url: sanitizedTarget,
      response_preview: responsePreview,
      error_message: errorMessage,
      triggered_at: triggeredAt,
      completed_at: completedAt,
    };
  }

  private recordTestPingDeliveryRow(args: {
    id: string;
    payload: WebhookTestPingPayload;
    targetUrl: string | null;
    configSource: HumanWebhookConfigSource;
    status: HumanWebhookDeliveryStatus;
    httpStatus: number | null;
    durationMs: number | null;
    errorMessage: string | null;
    dispatchedAt: string | null;
    completedAt: string | null;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO webhook_deliveries
          (id, event_id, event_key, event_type, project_id, test_task_id, test_run_id,
           execution_id, case_key, human_stage, target_url, config_source, status,
           http_status, duration_ms, error_message, payload_json, triggered_at,
           dispatched_at, completed_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        args.id,
        args.payload.event_id,
        args.payload.event_key,
        args.payload.event_type,
        args.payload.project_id,
        args.payload.scope === 'project'
          ? `test-ping:${args.payload.project_id}`
          : 'test-ping:global',
        args.id,
        'webhook.test_ping',
        args.payload.scope,
        args.targetUrl,
        args.configSource,
        args.status,
        args.httpStatus,
        args.durationMs,
        args.errorMessage,
        JSON.stringify(args.payload),
        args.payload.triggered_at,
        args.dispatchedAt,
        args.completedAt,
        args.createdAt,
      );
  }

  /**
   * Synchronously enqueue and asynchronously POST a human execution webhook event.
   * NEVER throws — failures/timeouts/unreachable targets are recorded in DB & logs
   * without affecting the core state transition or HTTP/MCP response.
   */
  dispatchHumanEvent(payload: HumanExecutionWebhookPayload): WebhookDispatchEnqueueResult {
    const deliveryId = crypto.randomUUID();
    const now = nowIso();
    const nowMs = Date.parse(now);
    const eventKey = payload.event_key;

    try {
      const target = this.resolveEffectiveTarget(payload.project_id);

      if (!target.enabled || !target.url) {
        this.recordDeliveryRow({
          id: deliveryId,
          payload,
          targetUrl: null,
          configSource: target.source,
          status: 'not_configured',
          httpStatus: null,
          durationMs: 0,
          errorMessage: null,
          dispatchedAt: null,
          completedAt: now,
          createdAt: now,
        });
        this.updateExecutionWebhookSnapshot(payload.execution_id, {
          status: 'not_configured',
          eventType: payload.event_type,
          eventId: payload.event_id,
          dispatchedAt: null,
          httpStatus: null,
          lastError: null,
        });
        return {
          delivery_id: deliveryId,
          event_id: payload.event_id,
          event_key: eventKey,
          status: 'not_configured',
          dispatched_at: null,
          config_source: target.source,
        };
      }

      // Idempotent short-window deduplication (in-memory + DB fallback across restarts)
      if (this.isDuplicateWithinWindow(eventKey, target.dedupeWindowMs, nowMs)) {
        const sanitizedTarget = sanitizeUrlForLog(target.url);
        this.recordDeliveryRow({
          id: deliveryId,
          payload,
          targetUrl: sanitizedTarget,
          configSource: target.source,
          status: 'deduped',
          httpStatus: null,
          durationMs: 0,
          errorMessage: `Deduplicated within ${target.dedupeWindowMs}ms window`,
          dispatchedAt: null,
          completedAt: now,
          createdAt: now,
        });
        return {
          delivery_id: deliveryId,
          event_id: payload.event_id,
          event_key: eventKey,
          status: 'deduped',
          dispatched_at: null,
          config_source: target.source,
        };
      }

      if (target.dedupeWindowMs > 0) {
        this.markDedupeKey(eventKey, nowMs, target.dedupeWindowMs);
      }

      const sanitizedTarget = sanitizeUrlForLog(target.url);
      this.recordDeliveryRow({
        id: deliveryId,
        payload,
        targetUrl: sanitizedTarget,
        configSource: target.source,
        status: 'pending',
        httpStatus: null,
        durationMs: null,
        errorMessage: null,
        dispatchedAt: now,
        completedAt: null,
        createdAt: now,
      });
      this.updateExecutionWebhookSnapshot(payload.execution_id, {
        status: 'pending',
        eventType: payload.event_type,
        eventId: payload.event_id,
        dispatchedAt: now,
        httpStatus: null,
        lastError: null,
      });

      const task = this.sendAsync(deliveryId, payload, target, sanitizedTarget).finally(() => {
        this.inflight.delete(task);
      });
      this.inflight.add(task);

      return {
        delivery_id: deliveryId,
        event_id: payload.event_id,
        event_key: eventKey,
        status: 'pending',
        dispatched_at: now,
        config_source: target.source,
      };
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      console.warn(`[agent-pm] Human webhook enqueue error (${payload.event_type}): ${msg}`);
      return {
        delivery_id: deliveryId,
        event_id: payload.event_id,
        event_key: eventKey,
        status: 'failed',
        dispatched_at: null,
        config_source: 'none',
      };
    }
  }

  /** Wait for all currently in-flight webhook deliveries (for graceful shutdown or tests). */
  async flush(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.allSettled(Array.from(this.inflight));
    }
  }

  /**
   * APM-33: Reuse APM-32 webhook configuration, dedupe window, and delivery logging
   * to wake up external orchestrators / alert channels on workflow pipeline stalls,
   * retryable failures, circuit-breaks, or manual recovery triggers.
   * NEVER throws — failures/timeouts are recorded asynchronously without blocking state transitions.
   */
  dispatchPipelineEvent(payload: WorkflowPipelineWebhookPayload): WebhookDispatchEnqueueResult {
    const deliveryId = crypto.randomUUID();
    const now = nowIso();
    const nowMs = Date.parse(now);
    const eventKey = payload.event_key;

    try {
      const target = this.resolveEffectiveTarget(payload.project_id);

      if (!target.enabled || !target.url) {
        this.recordPipelineDeliveryRow({
          id: deliveryId,
          payload,
          targetUrl: null,
          configSource: target.source,
          status: 'not_configured',
          httpStatus: null,
          durationMs: 0,
          errorMessage: null,
          dispatchedAt: null,
          completedAt: now,
          createdAt: now,
        });
        return {
          delivery_id: deliveryId,
          event_id: payload.event_id,
          event_key: eventKey,
          status: 'not_configured',
          dispatched_at: null,
          config_source: target.source,
        };
      }

      if (this.isDuplicateWithinWindow(eventKey, target.dedupeWindowMs, nowMs)) {
        const sanitizedTarget = sanitizeUrlForLog(target.url);
        this.recordPipelineDeliveryRow({
          id: deliveryId,
          payload,
          targetUrl: sanitizedTarget,
          configSource: target.source,
          status: 'deduped',
          httpStatus: null,
          durationMs: 0,
          errorMessage: `Deduplicated within ${target.dedupeWindowMs}ms window`,
          dispatchedAt: null,
          completedAt: now,
          createdAt: now,
        });
        return {
          delivery_id: deliveryId,
          event_id: payload.event_id,
          event_key: eventKey,
          status: 'deduped',
          dispatched_at: null,
          config_source: target.source,
        };
      }

      if (target.dedupeWindowMs > 0) {
        this.markDedupeKey(eventKey, nowMs, target.dedupeWindowMs);
      }

      const sanitizedTarget = sanitizeUrlForLog(target.url);
      this.recordPipelineDeliveryRow({
        id: deliveryId,
        payload,
        targetUrl: sanitizedTarget,
        configSource: target.source,
        status: 'pending',
        httpStatus: null,
        durationMs: null,
        errorMessage: null,
        dispatchedAt: now,
        completedAt: null,
        createdAt: now,
      });

      const task = this.sendPipelineAsync(deliveryId, payload, target, sanitizedTarget).finally(
        () => {
          this.inflight.delete(task);
        },
      );
      this.inflight.add(task);

      return {
        delivery_id: deliveryId,
        event_id: payload.event_id,
        event_key: eventKey,
        status: 'pending',
        dispatched_at: now,
        config_source: target.source,
      };
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      console.warn(`[agent-pm] Pipeline webhook enqueue error (${payload.event_type}): ${msg}`);
      return {
        delivery_id: deliveryId,
        event_id: payload.event_id,
        event_key: eventKey,
        status: 'failed',
        dispatched_at: null,
        config_source: 'none',
      };
    }
  }

  private async sendPipelineAsync(
    deliveryId: string,
    payload: WorkflowPipelineWebhookPayload,
    target: ResolvedWebhookTarget,
    sanitizedTarget: string | null,
  ): Promise<void> {
    const startMs = Date.now();
    const targetUrl = target.url!;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'agent-pm-webhook/1.0',
      'X-AgentPM-Event': payload.event_type,
      'X-AgentPM-Event-Id': payload.event_id,
      'X-AgentPM-Event-Key': payload.event_key,
      'X-AgentPM-Project-Id': payload.project_id,
      'X-AgentPM-Pipeline-Key': payload.pipeline_key,
      'X-AgentPM-Delivery-Id': deliveryId,
      ...target.headers,
    };
    const hasAuthHeader = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
    if (target.token && !hasAuthHeader) {
      headers.Authorization = `Bearer ${target.token}`;
    }

    let httpStatus: number | null = null;
    let errorMessage: string | null = null;
    let finalStatus: HumanWebhookDeliveryStatus = 'failed';

    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(target.timeoutMs),
      });
      httpStatus = res.status;
      if (res.ok) {
        finalStatus = 'delivered';
      } else {
        const bodyPreview = (await res.text().catch(() => '')).trim().slice(0, 200);
        errorMessage = sanitizeErrorMessage(
          `Webhook responded with HTTP ${res.status}${bodyPreview ? `: ${bodyPreview}` : ''}`,
        );
      }
    } catch (err) {
      errorMessage = sanitizeErrorMessage(err);
    }

    const durationMs = Math.max(0, Date.now() - startMs);
    const completedAt = nowIso();
    if (this.closed) return;

    try {
      this.db
        .prepare(
          `UPDATE webhook_deliveries
           SET status = ?,
               http_status = ?,
               duration_ms = ?,
               error_message = ?,
               completed_at = ?
           WHERE id = ?`,
        )
        .run(finalStatus, httpStatus, durationMs, errorMessage, completedAt, deliveryId);

      this.db
        .prepare(
          `INSERT INTO workflow_pipeline_events
            (pipeline_id, project_id, step_key, event_type, actor_role, actor_name, payload_json, created_at)
           VALUES (?, ?, ?, ?, 'orchestrator', 'pipeline-webhook-dispatcher', ?, ?)`,
        )
        .run(
          payload.pipeline_id,
          payload.project_id,
          payload.target_step_key ?? payload.step_key,
          finalStatus === 'delivered' ? 'pipeline_webhook_delivered' : 'pipeline_webhook_failed',
          JSON.stringify({
            delivery_id: deliveryId,
            event_id: payload.event_id,
            event_type: payload.event_type,
            target_url: sanitizedTarget,
            config_source: target.source,
            http_status: httpStatus,
            duration_ms: durationMs,
            error_message: errorMessage,
          }),
          completedAt,
        );
    } catch {
      // Ignore safely if database closed during shutdown/test teardown.
    }
  }

  private recordPipelineDeliveryRow(args: {
    id: string;
    payload: WorkflowPipelineWebhookPayload;
    targetUrl: string | null;
    configSource: HumanWebhookConfigSource;
    status: HumanWebhookDeliveryStatus;
    httpStatus: number | null;
    durationMs: number | null;
    errorMessage: string | null;
    dispatchedAt: string | null;
    completedAt: string | null;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO webhook_deliveries
          (id, event_id, event_key, event_type, project_id, test_task_id, test_run_id,
           execution_id, case_key, human_stage, target_url, config_source, status,
           http_status, duration_ms, error_message, payload_json, triggered_at,
           dispatched_at, completed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        args.id,
        args.payload.event_id,
        args.payload.event_key,
        args.payload.event_type,
        args.payload.project_id,
        args.payload.pipeline_key,
        args.payload.pipeline_id,
        args.payload.pipeline_key,
        args.payload.target_step_key ?? args.payload.step_key ?? 'pipeline',
        args.payload.recovery_action,
        args.targetUrl,
        args.configSource,
        args.status,
        args.httpStatus,
        args.durationMs,
        args.errorMessage,
        JSON.stringify(args.payload),
        args.payload.triggered_at,
        args.dispatchedAt,
        args.completedAt,
        args.createdAt,
      );
  }

  close(): void {
    this.closed = true;
    this.dedupeCache.clear();
  }

  private async sendAsync(
    deliveryId: string,
    payload: HumanExecutionWebhookPayload,
    target: ResolvedWebhookTarget,
    sanitizedTarget: string | null,
  ): Promise<void> {
    const startMs = Date.now();
    const targetUrl = target.url!;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'agent-pm-webhook/1.0',
      'X-AgentPM-Event': payload.event_type,
      'X-AgentPM-Event-Id': payload.event_id,
      'X-AgentPM-Event-Key': payload.event_key,
      'X-AgentPM-Project-Id': payload.project_id,
      'X-AgentPM-Delivery-Id': deliveryId,
      ...target.headers,
    };
    const hasAuthHeader = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
    if (target.token && !hasAuthHeader) {
      headers.Authorization = `Bearer ${target.token}`;
    }

    let httpStatus: number | null = null;
    let errorMessage: string | null = null;
    let finalStatus: HumanWebhookDeliveryStatus = 'failed';

    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(target.timeoutMs),
      });
      httpStatus = res.status;
      if (res.ok) {
        finalStatus = 'delivered';
      } else {
        const bodyPreview = (await res.text().catch(() => '')).trim().slice(0, 200);
        errorMessage = sanitizeErrorMessage(
          `Webhook responded with HTTP ${res.status}${bodyPreview ? `: ${bodyPreview}` : ''}`,
        );
      }
    } catch (err) {
      errorMessage = sanitizeErrorMessage(err);
    }

    const durationMs = Math.max(0, Date.now() - startMs);
    const completedAt = nowIso();

    if (this.closed) return;

    try {
      this.db
        .prepare(
          `UPDATE webhook_deliveries
           SET status = ?,
               http_status = ?,
               duration_ms = ?,
               error_message = ?,
               completed_at = ?
           WHERE id = ?`,
        )
        .run(finalStatus, httpStatus, durationMs, errorMessage, completedAt, deliveryId);

      // Guard by webhook_event_id so a slow older response never overwrites a newer dispatch.
      this.db
        .prepare(
          `UPDATE test_executions
           SET webhook_status = ?,
               webhook_last_http_status = ?,
               webhook_last_error = ?
           WHERE id = ? AND webhook_event_id = ?`,
        )
        .run(finalStatus, httpStatus, errorMessage, payload.execution_id, payload.event_id);

      this.db
        .prepare(
          `INSERT INTO events
            (project_id, task_id, task_key, run_id, actor_role, actor_name, actor_user_id, event_type, payload_json, created_at)
           VALUES (?, NULL, NULL, NULL, 'orchestrator', 'human-webhook-dispatcher', NULL, ?, ?, ?)`,
        )
        .run(
          payload.project_id,
          finalStatus === 'delivered'
            ? 'test_execution_human_webhook_delivered'
            : 'test_execution_human_webhook_failed',
          JSON.stringify({
            delivery_id: deliveryId,
            event_id: payload.event_id,
            event_type: payload.event_type,
            test_task_id: payload.test_task_id,
            execution_id: payload.execution_id,
            case_key: payload.case_key,
            human_stage: payload.human_stage,
            target_url: sanitizedTarget,
            config_source: target.source,
            http_status: httpStatus,
            duration_ms: durationMs,
            error_message: errorMessage,
          }),
          completedAt,
        );

      if (finalStatus === 'failed') {
        console.warn(
          `[agent-pm] Human webhook delivery failed (${payload.event_type}, exec=${payload.execution_id}, url=${sanitizedTarget ?? 'unknown'}): ${errorMessage}`,
        );
      }
    } catch {
      // Database may have been closed during shutdown/test teardown; ignore safely.
    }
  }

  private isDuplicateWithinWindow(
    eventKey: string,
    dedupeWindowMs: number,
    nowMs: number,
  ): boolean {
    if (dedupeWindowMs <= 0) return false;

    // Prune stale in-memory keys opportunistically
    if (this.dedupeCache.size > 512) {
      for (const [k, exp] of this.dedupeCache.entries()) {
        if (exp <= nowMs) this.dedupeCache.delete(k);
      }
    }

    const memExpiry = this.dedupeCache.get(eventKey);
    if (memExpiry !== undefined && memExpiry > nowMs) {
      return true;
    }

    // Also check persistent recent deliveries (covers process restart within window)
    const cutoffIso = new Date(nowMs - dedupeWindowMs).toISOString();
    const recent = this.db
      .prepare(
        `SELECT id FROM webhook_deliveries
         WHERE event_key = ?
           AND status IN ('pending', 'delivered')
           AND created_at >= ?
         LIMIT 1`,
      )
      .get(eventKey, cutoffIso) as { id: string } | undefined;
    if (recent) {
      this.dedupeCache.set(eventKey, nowMs + dedupeWindowMs);
      return true;
    }
    return false;
  }

  private markDedupeKey(eventKey: string, nowMs: number, dedupeWindowMs: number): void {
    this.dedupeCache.set(eventKey, nowMs + dedupeWindowMs);
  }

  private recordDeliveryRow(args: {
    id: string;
    payload: HumanExecutionWebhookPayload;
    targetUrl: string | null;
    configSource: HumanWebhookConfigSource;
    status: HumanWebhookDeliveryStatus;
    httpStatus: number | null;
    durationMs: number | null;
    errorMessage: string | null;
    dispatchedAt: string | null;
    completedAt: string | null;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO webhook_deliveries
          (id, event_id, event_key, event_type, project_id, test_task_id, test_run_id,
           execution_id, case_key, human_stage, target_url, config_source, status,
           http_status, duration_ms, error_message, payload_json, triggered_at,
           dispatched_at, completed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        args.id,
        args.payload.event_id,
        args.payload.event_key,
        args.payload.event_type,
        args.payload.project_id,
        args.payload.test_task_id,
        args.payload.test_run_id,
        args.payload.execution_id,
        args.payload.case_key,
        args.payload.human_stage,
        args.targetUrl,
        args.configSource,
        args.status,
        args.httpStatus,
        args.durationMs,
        args.errorMessage,
        JSON.stringify(args.payload),
        args.payload.triggered_at,
        args.dispatchedAt,
        args.completedAt,
        args.createdAt,
      );
  }

  private updateExecutionWebhookSnapshot(
    executionId: string,
    snap: {
      status: HumanWebhookDeliveryStatus;
      eventType: HumanExecutionWebhookEventType;
      eventId: string;
      dispatchedAt: string | null;
      httpStatus: number | null;
      lastError: string | null;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE test_executions
         SET webhook_status = ?,
             webhook_event_type = ?,
             webhook_event_id = ?,
             webhook_dispatched_at = ?,
             webhook_last_http_status = ?,
             webhook_last_error = ?
         WHERE id = ?`,
      )
      .run(
        snap.status,
        snap.eventType,
        snap.eventId,
        snap.dispatchedAt,
        snap.httpStatus,
        snap.lastError,
        executionId,
      );
  }

  private requireProject(projectId: string): string {
    const row = this.db
      .prepare('SELECT id, name FROM projects WHERE id = ?')
      .get(projectId) as { id: string; name?: string } | undefined;
    if (!row) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project "${projectId}" not found`);
    }
    return row.name ? String(row.name) : projectId;
  }

  private upsertConfig(
    scopeKey: string,
    projectId: string | null,
    scope: 'global' | 'project',
    source: HumanWebhookConfigSource,
    input: unknown,
    actor: AuthActor,
  ): HumanWebhookConfigDTO {
    const parsed = UpsertHumanWebhookConfigSchema.safeParse(input);
    if (!parsed.success) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
        parsed.error.issues,
      );
    }
    const data = parsed.data;

    const now = nowIso();
    const row = withImmediateTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT * FROM webhook_configs WHERE scope_key = ?')
        .get(scopeKey) as Row | undefined;

      const existingUrl =
        existing && typeof existing.url === 'string' && existing.url.trim().length > 0
          ? existing.url.trim()
          : '';
      let nextUrl = existingUrl;
      if (data.clear_url) {
        nextUrl = '';
      } else if (typeof data.url === 'string' && data.url.trim().length > 0) {
        nextUrl = data.url.trim();
      }

      if (data.enabled && !nextUrl) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          'url is required when webhook config is enabled',
        );
      }

      let nextToken: string | null =
        existing && existing.token !== null && existing.token !== undefined
          ? String(existing.token)
          : null;
      if (data.clear_token) {
        nextToken = null;
      } else if (data.token !== undefined) {
        nextToken = data.token.trim() || null;
      }

      let nextHeaders: Record<string, string> = existing
        ? parseHeadersMap(existing.headers_json)
        : {};
      if (data.clear_headers) {
        nextHeaders = {};
      } else if (data.headers !== undefined) {
        nextHeaders = { ...data.headers };
      }

      const nextTimeout = clampTimeoutMs(
        data.timeout_ms ??
          (existing ? Number(existing.timeout_ms) : this.envDefaults.timeoutMs),
      );
      const nextDedupe = clampDedupeWindowMs(
        data.dedupe_window_ms ??
          (existing ? Number(existing.dedupe_window_ms) : this.envDefaults.dedupeWindowMs),
      );

      this.db
        .prepare(
          `INSERT INTO webhook_configs
            (scope_key, project_id, enabled, url, token, headers_json, timeout_ms, dedupe_window_ms,
             updated_by_role, updated_by_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope_key) DO UPDATE SET
             enabled = excluded.enabled,
             url = excluded.url,
             token = excluded.token,
             headers_json = excluded.headers_json,
             timeout_ms = excluded.timeout_ms,
             dedupe_window_ms = excluded.dedupe_window_ms,
             updated_by_role = excluded.updated_by_role,
             updated_by_name = excluded.updated_by_name,
             updated_at = excluded.updated_at`,
        )
        .run(
          scopeKey,
          projectId,
          boolToInt(data.enabled),
          nextUrl,
          nextToken,
          JSON.stringify(nextHeaders),
          nextTimeout,
          nextDedupe,
          actor.role,
          actor.name,
          existing ? String(existing.created_at) : now,
          now,
        );

      return this.db
        .prepare('SELECT * FROM webhook_configs WHERE scope_key = ?')
        .get(scopeKey) as Row;
    });

    return toConfigDTO(row, scope, source);
  }
}
