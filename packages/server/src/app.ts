import fs from 'node:fs';
import path from 'node:path';
import {
  ArtifactKindSchema,
  LoginSchema,
  SnapshotDetailLevelSchema,
  TestArtifactKindSchema,
  isSafeInlineImageArtifact,
  looksLikeSvgBytes,
  resolveArtifactMimeType,
  type ArtifactKind,
  type SnapshotDetailLevel,
  type TestArtifactKind,
  type UserRole,
} from '@agent-pm/shared';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  LoginRateLimiter,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  authenticateBearer,
  authenticateSession,
  bootstrapDefaultAdminUser,
  createSession,
  revokeSessionByRawToken,
  verifyPassword,
  verifyPasswordDummy,
  type AuthActor,
} from './auth.js';
import { AnalyticsService } from './analytics.js';
import { loadConfig, type ServerConfig } from './config.js';
import { ConversationsService } from './conversations.js';
import { bootstrapDefaultTokens, openDatabase, parseJson, type Db } from './db.js';
import { HttpError, isHttpError } from './errors.js';
import { GlobalSkillsService } from './global-skills.js';
import { HumanWebhookDispatcher } from './human-webhook.js';
import { handleMcpRequest } from './mcp.js';
import {
  AgentPmService,
  MAX_ARTIFACT_BYTES,
  MAX_SUBMISSION_ATTACHMENT_BYTES,
} from './service.js';
import { TestHubService } from './test-hub.js';
import { WorkflowPipelineService } from './workflow-pipeline.js';

type Variables = {
  actor: AuthActor;
};

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function splitCsv(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function requireParam(c: Context, name: string): string {
  const val = c.req.param(name);
  if (!val) {
    throw new HttpError(400, 'MISSING_PARAM', `Route parameter "${name}" is required`);
  }
  return val;
}

async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
}

function isSecureRequest(c: Context, config: ServerConfig): boolean {
  if (config.cookieSecure) return true;
  if (c.req.url.toLowerCase().startsWith('https://')) return true;
  if (config.trustProxy) {
    const xfp = c.req.header('x-forwarded-proto');
    if (xfp) {
      const firstProto = xfp.split(',')[0]?.trim().toLowerCase();
      if (firstProto === 'https') return true;
    }
    const forwarded = c.req.header('forwarded');
    if (forwarded && /\bproto=https\b/i.test(forwarded)) {
      return true;
    }
  }
  return false;
}

function extractClientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      const first = xff.split(',')[0]?.trim();
      if (first) return first;
    }
    const xRealIp = c.req.header('x-real-ip')?.trim();
    if (xRealIp) return xRealIp;
  }
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const remote = env?.incoming?.socket?.remoteAddress;
  if (remote) return remote;
  return 'unknown';
}

export interface CreateAppOptions extends Partial<ServerConfig> {
  silentBootstrap?: boolean;
}

export interface AppInstance {
  app: Hono<{ Variables: Variables }>;
  config: ServerConfig;
  db: Db;
  service: AgentPmService;
  testHub: TestHubService;
  workflowPipelines: WorkflowPipelineService;
  globalSkills: GlobalSkillsService;
  conversations: ConversationsService;
  analytics: AnalyticsService;
  webhookDispatcher: HumanWebhookDispatcher;
  loginRateLimiter: LoginRateLimiter;
  close: () => void;
}

export function createApp(options: CreateAppOptions = {}): AppInstance {
  const { silentBootstrap = false, ...configOverrides } = options;
  const config = loadConfig(configOverrides);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.artifactsDir, { recursive: true });

  const db = openDatabase(config.dbPath);
  bootstrapDefaultTokens(db, config.dataDir, { silent: silentBootstrap });
  bootstrapDefaultAdminUser(db, {
    username: config.adminUsername,
    displayName: config.adminDisplayName,
    password: config.adminPassword,
    silent: silentBootstrap,
  });

  const webhookDispatcher = new HumanWebhookDispatcher(db, config);
  const service = new AgentPmService(db, config.artifactsDir, webhookDispatcher, {
    transcriptDirs: config.transcriptDirs,
    agyDataDir: config.agyDataDir,
    codexHomeDir: config.codexHomeDir,
    includeDefaultTranscriptDirs: config.includeDefaultTranscriptDirs,
  });
  const testHub = new TestHubService(db, config.artifactsDir, webhookDispatcher);
  const workflowPipelines = new WorkflowPipelineService(db, webhookDispatcher);
  const globalSkills = new GlobalSkillsService(db);
  const conversations = new ConversationsService(db, service);
  const analytics = new AnalyticsService(db);
  const loginRateLimiter = new LoginRateLimiter({
    windowMs: config.loginRateLimitWindowMs,
    maxPerAccount: config.loginRateLimitMaxPerAccount,
    maxPerIp: config.loginRateLimitMaxPerIp,
  });

  const app = new Hono<{ Variables: Variables }>();

  app.onError((err, c) => {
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
        if ('current_version' in detailsObj && 'current_bundle_sha256' in detailsObj) {
          extra.code = err.code;
          extra.current_version = detailsObj.current_version;
          extra.current_bundle_sha256 = detailsObj.current_bundle_sha256;
        }
      }
      return c.json(
        {
          error: err.code,
          ...extra,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
        err.status as 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 500,
      );
    }
    console.error('[agent-pm] Unhandled error:', err);
    return c.json(
      {
        error: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
      500,
    );
  });

  const resolveActor = (c: Context<{ Variables: Variables }>): AuthActor | null => {
    const authHeader = c.req.header('authorization');
    if (authHeader) {
      return authenticateBearer(db, authHeader);
    }
    const cookieVal = getCookie(c, SESSION_COOKIE_NAME);
    if (cookieVal) {
      return authenticateSession(db, cookieVal);
    }
    return null;
  };

  const requireAuth = async (
    c: Context<{ Variables: Variables }>,
    next: () => Promise<void>,
  ) => {
    const actor = resolveActor(c);
    if (!actor) {
      return c.json({ error: 'UNAUTHORIZED', message: 'Authentication required' }, 401);
    }
    c.set('actor', actor);
    await next();
  };

  // --- Public health ---
  app.get('/api/health', (c) => {
    return c.json({
      status: 'ok',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
    });
  });

  // --- Auth ---
  app.post('/api/auth/login', async (c) => {
    const body = await readJsonBody(c);
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Username and password are required', {
        issues: parsed.error.issues,
      });
    }

    const username = (parsed.data.username ?? config.adminUsername).trim().toLowerCase();
    const clientIp = extractClientIp(c, config.trustProxy);

    const rateCheck = loginRateLimiter.check(clientIp, username);
    if (!rateCheck.allowed) {
      c.header('Retry-After', String(rateCheck.retryAfterSeconds));
      return c.json(
        {
          error: 'TOO_MANY_ATTEMPTS',
          message: '登录尝试过于频繁，请稍后再试',
          retry_after_seconds: rateCheck.retryAfterSeconds,
          dimension: rateCheck.dimension,
        },
        429,
      );
    }

    const userRow = db
      .prepare(
        `SELECT id, username, display_name, role, project_ids_json, password_hash, deleted_at
         FROM users
         WHERE LOWER(username) = LOWER(?)`,
      )
      .get(username) as
      | {
          id: string;
          username: string;
          display_name: string;
          role: UserRole;
          project_ids_json: string;
          password_hash: string;
          deleted_at: string | null;
        }
      | undefined;

    let valid = false;
    if (!userRow || userRow.deleted_at !== null) {
      verifyPasswordDummy(parsed.data.password);
    } else {
      valid = verifyPassword(parsed.data.password, userRow.password_hash);
    }

    if (!valid || !userRow || userRow.deleted_at !== null) {
      loginRateLimiter.recordFailure(clientIp, username);
      throw new HttpError(401, 'INVALID_CREDENTIALS', '用户名或密码错误');
    }

    loginRateLimiter.recordSuccess(username);

    const session = createSession(db, userRow.id, {
      ttlMs: SESSION_TTL_MS,
      ipAddress: clientIp,
      userAgent: c.req.header('user-agent') ?? null,
    });

    setCookie(c, SESSION_COOKIE_NAME, session.rawToken, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecureRequest(c, config),
      path: '/',
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });

    const rawProjectIds = parseJson<string[]>(userRow.project_ids_json, []);
    const effectiveProjectIds = rawProjectIds.length === 0 ? ['*'] : rawProjectIds;

    return c.json({
      ok: true,
      user_id: userRow.id,
      username: userRow.username,
      display_name: userRow.display_name,
      role: userRow.role,
      name: userRow.display_name,
      project_ids: effectiveProjectIds,
      user_project_ids: rawProjectIds,
    });
  });

  app.post('/api/auth/logout', (c) => {
    const cookieVal = getCookie(c, SESSION_COOKIE_NAME);
    if (cookieVal) {
      revokeSessionByRawToken(db, cookieVal);
    }
    deleteCookie(c, SESSION_COOKIE_NAME, {
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecureRequest(c, config),
    });
    return c.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (c) => {
    const actor = c.get('actor');
    return c.json({
      authenticated: true,
      kind: actor.kind,
      token_id: actor.token_id,
      user_id: actor.user_id,
      username: actor.username,
      display_name: actor.display_name,
      role: actor.role,
      name: actor.name,
      project_ids: actor.project_ids,
      user_project_ids: actor.user_project_ids,
    });
  });

  app.post('/api/auth/change-password', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const result = service.changeOwnPassword(body, c.get('actor'), {
      ipAddress: extractClientIp(c, config.trustProxy),
      userAgent: c.req.header('user-agent') ?? null,
    });

    setCookie(c, SESSION_COOKIE_NAME, result.new_session_token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecureRequest(c, config),
      path: '/',
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });

    return c.json({
      ok: true,
      revoked_sessions: result.revoked_sessions,
    });
  });

  // --- Users (admin only) ---
  app.get('/api/users', requireAuth, (c) => {
    return c.json({ users: service.listUsers(c.get('actor')) });
  });

  app.post('/api/users', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const created = service.createUser(body, c.get('actor'));
    return c.json(created, 201);
  });

  app.patch('/api/users/:id', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const user = service.updateUser(requireParam(c, 'id'), body, c.get('actor'));
    return c.json({ user });
  });

  app.post('/api/users/:id/reset-password', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    const result = service.resetUserPassword(requireParam(c, 'id'), body, c.get('actor'));
    return c.json(result);
  });

  app.delete('/api/users/:id', requireAuth, (c) => {
    const result = service.deleteUser(requireParam(c, 'id'), c.get('actor'));
    return c.json(result);
  });

  // --- Analytics (Read-only SQL aggregation, APM-52) ---
  app.get('/api/analytics/overview', requireAuth, (c) => {
    return c.json(
      analytics.getOverview(
        {
          range: c.req.query('range') ?? undefined,
          scope: c.req.query('scope') ?? undefined,
          project_id: c.req.query('project_id') ?? undefined,
          type: c.req.query('type') ?? undefined,
        },
        c.get('actor'),
      ),
    );
  });

  // --- Projects ---
  app.get('/api/projects', requireAuth, (c) => {
    return c.json({ projects: service.listProjects(c.get('actor')) });
  });

  app.post('/api/projects', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const project = service.createProject(body, c.get('actor'));
    return c.json(project, 201);
  });

  app.get('/api/projects/:id', requireAuth, (c) => {
    const project = service.getProject(requireParam(c, 'id'), c.get('actor'));
    return c.json(project);
  });

  app.patch('/api/projects/:id', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const project = service.updateProject(requireParam(c, 'id'), body, c.get('actor'));
    return c.json(project);
  });

  app.delete('/api/projects/:id', requireAuth, (c) => {
    return c.json(service.deleteProject(requireParam(c, 'id'), c.get('actor')));
  });

  // --- Andon (Stop-the-line) ---
  app.get('/api/andon', requireAuth, (c) => {
    const projectId = c.req.query('project_id') || undefined;
    return c.json(service.getAndonStatus(projectId, c.get('actor')));
  });

  app.post('/api/andon/raise', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.raiseAndon(body, c.get('actor')));
  });

  app.post('/api/andon/clear', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(service.clearAndon(body, c.get('actor')));
  });

  app.get('/api/projects/:id/andon', requireAuth, (c) => {
    return c.json(service.getAndonStatus(requireParam(c, 'id'), c.get('actor')));
  });

  app.post('/api/projects/:id/andon/raise', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const payload =
      body && typeof body === 'object' && !Array.isArray(body)
        ? { ...(body as Record<string, unknown>), scope: 'project', project_id: requireParam(c, 'id') }
        : body;
    return c.json(service.raiseAndon(payload, c.get('actor')));
  });

  app.post('/api/projects/:id/andon/clear', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    const payload =
      body && typeof body === 'object' && !Array.isArray(body)
        ? { ...(body as Record<string, unknown>), scope: 'project', project_id: requireParam(c, 'id') }
        : { scope: 'project', project_id: requireParam(c, 'id') };
    return c.json(service.clearAndon(payload, c.get('actor')));
  });

  app.get('/api/projects/:id/snapshot', requireAuth, (c) => {
    const capabilities = splitCsv(c.req.query('capabilities'));
    const host = c.req.query('host') || undefined;

    const detailLevelRaw = c.req.query('detail_level');
    let detail_level: SnapshotDetailLevel | undefined;
    if (detailLevelRaw !== undefined && detailLevelRaw !== '') {
      const parsed = SnapshotDetailLevelSchema.safeParse(detailLevelRaw.trim().toLowerCase());
      if (!parsed.success) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"detail_level" must be "summary" or "full"',
        );
      }
      detail_level = parsed.data;
    }

    const includeAwaitingRaw = c.req.query('include_awaiting_device_test');
    let include_awaiting_device_test: boolean | undefined;
    if (includeAwaitingRaw !== undefined && includeAwaitingRaw !== '') {
      const norm = includeAwaitingRaw.trim().toLowerCase();
      if (norm === 'true' || norm === '1') {
        include_awaiting_device_test = true;
      } else if (norm === 'false' || norm === '0') {
        include_awaiting_device_test = false;
      } else {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"include_awaiting_device_test" must be "true", "false", "1", or "0"',
        );
      }
    }

    const snapshot = service.getProjectSnapshot(
      requireParam(c, 'id'),
      { capabilities, host, detail_level, include_awaiting_device_test },
      c.get('actor'),
    );
    return c.json(snapshot);
  });

  // --- Contexts & Knowledge Base (APM-25) ---
  app.get('/api/projects/:id/contexts', requireAuth, (c) => {
    const slugs = splitCsv(c.req.query('slugs'));
    const tags = splitCsv(c.req.query('tags'));
    const category = (c.req.query('category') || undefined) as
      | 'architecture'
      | 'requirements'
      | 'repo_map'
      | 'testing'
      | 'redlines'
      | 'other'
      | undefined;
    const query = c.req.query('query') || undefined;
    const kind = (c.req.query('kind') || undefined) as
      | 'redline'
      | 'topology'
      | 'pitfall'
      | 'decision'
      | 'playbook'
      | 'glossary'
      | undefined;
    const status = (c.req.query('status') || undefined) as
      | 'active'
      | 'deprecated'
      | 'all'
      | undefined;
    const repos = splitCsv(c.req.query('repos'));
    const modules = splitCsv(c.req.query('modules'));

    const includeContentRaw = c.req.query('include_content');
    let include_content: boolean | undefined;
    if (includeContentRaw !== undefined && includeContentRaw !== '') {
      const norm = includeContentRaw.trim().toLowerCase();
      if (norm === 'true' || norm === '1') {
        include_content = true;
      } else if (norm === 'false' || norm === '0') {
        include_content = false;
      } else {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"include_content" must be "true", "false", "1", or "0"',
        );
      }
    }

    const limitRaw = c.req.query('limit');
    let limit: number | undefined;
    if (limitRaw !== undefined && limitRaw !== '') {
      const parsedLimit = Number.parseInt(limitRaw, 10);
      if (!Number.isFinite(parsedLimit)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"limit" must be an integer');
      }
      limit = parsedLimit;
    }

    const contexts = service.getContextBlocks(
      requireParam(c, 'id'),
      { slugs, tags, category, query, kind, status, repos, modules, include_content, limit },
      c.get('actor'),
    );
    return c.json({ contexts });
  });

  app.put('/api/projects/:id/contexts/:slug', requireAuth, async (c) => {
    const body = (await readJsonBody(c)) as Record<string, unknown>;
    const block = service.upsertContextBlock(
      requireParam(c, 'id'),
      { ...body, slug: requireParam(c, 'slug') },
      c.get('actor'),
    );
    return c.json(block);
  });

  app.delete('/api/projects/:id/contexts/:slug', requireAuth, (c) => {
    return c.json(
      service.deleteContextBlock(requireParam(c, 'id'), requireParam(c, 'slug'), c.get('actor')),
    );
  });

  app.get('/api/projects/:id/knowledge/pack', requireAuth, (c) => {
    const maxCharsRaw = c.req.query('max_chars');
    let max_chars: number | undefined;
    if (maxCharsRaw !== undefined && maxCharsRaw !== '') {
      const parsed = Number.parseInt(maxCharsRaw, 10);
      if (!Number.isFinite(parsed)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"max_chars" must be an integer');
      }
      max_chars = parsed;
    }
    const pack = service.getTaskKnowledgePack(
      {
        project_id: requireParam(c, 'id'),
        task_key: c.req.query('task_key') || undefined,
        query: c.req.query('query') || undefined,
        target_repos: splitCsv(c.req.query('target_repos')),
        modules: splitCsv(c.req.query('modules')),
        max_chars,
      },
      c.get('actor'),
    );
    return c.json(pack);
  });

  app.get('/api/tasks/:key/knowledge-pack', requireAuth, (c) => {
    const maxCharsRaw = c.req.query('max_chars');
    let max_chars: number | undefined;
    if (maxCharsRaw !== undefined && maxCharsRaw !== '') {
      const parsed = Number.parseInt(maxCharsRaw, 10);
      if (!Number.isFinite(parsed)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"max_chars" must be an integer');
      }
      max_chars = parsed;
    }
    const pack = service.getTaskKnowledgePack(
      {
        task_key: requireParam(c, 'key'),
        query: c.req.query('query') || undefined,
        target_repos: splitCsv(c.req.query('target_repos')),
        modules: splitCsv(c.req.query('modules')),
        max_chars,
      },
      c.get('actor'),
    );
    return c.json(pack);
  });

  app.get('/api/projects/:id/knowledge/proposals', requireAuth, (c) => {
    const limitRaw = c.req.query('limit');
    const offsetRaw = c.req.query('offset');
    return c.json(
      service.listKnowledgeProposals(
        requireParam(c, 'id'),
        {
          status: c.req.query('status') || undefined,
          target_slug: c.req.query('target_slug') || undefined,
          limit: limitRaw ? Number.parseInt(limitRaw, 10) || undefined : undefined,
          offset: offsetRaw ? Number.parseInt(offsetRaw, 10) || 0 : undefined,
        },
        c.get('actor'),
      ),
    );
  });

  app.post('/api/projects/:id/knowledge/proposals', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const proposal = service.proposeKnowledgeEntry(requireParam(c, 'id'), body, c.get('actor'));
    return c.json(proposal, proposal.overwritten ? 200 : 201);
  });

  app.get('/api/projects/:id/knowledge/proposals/:proposalId', requireAuth, (c) => {
    return c.json(
      service.getKnowledgeProposal(
        requireParam(c, 'id'),
        requireParam(c, 'proposalId'),
        c.get('actor'),
      ),
    );
  });

  app.post('/api/projects/:id/knowledge/proposals/:proposalId/review', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      service.reviewKnowledgeCandidate(
        requireParam(c, 'proposalId'),
        body,
        c.get('actor'),
        requireParam(c, 'id'),
      ),
    );
  });

  app.post('/api/projects/:id/knowledge/proposals/:proposalId/withdraw', requireAuth, (c) => {
    return c.json(
      service.withdrawKnowledgeProposal(
        requireParam(c, 'id'),
        requireParam(c, 'proposalId'),
        c.get('actor'),
      ),
    );
  });

  app.post('/api/knowledge/proposals/:proposalId/review', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      service.reviewKnowledgeCandidate(requireParam(c, 'proposalId'), body, c.get('actor')),
    );
  });

  app.get('/api/projects/:id/knowledge/:slug/revisions', requireAuth, (c) => {
    return c.json(
      service.listContextRevisions(
        requireParam(c, 'id'),
        requireParam(c, 'slug'),
        c.get('actor'),
      ),
    );
  });

  // --- Skill Distillation (APM-41) ---
  app.get('/api/projects/:id/skill-distillation/candidates', requireAuth, (c) => {
    const limitRaw = c.req.query('limit');
    const offsetRaw = c.req.query('offset');
    return c.json(
      service.listSkillDistillationCandidates(
        requireParam(c, 'id'),
        {
          status: c.req.query('status') || undefined,
          limit: limitRaw ? Number.parseInt(limitRaw, 10) || undefined : undefined,
          offset: offsetRaw ? Number.parseInt(offsetRaw, 10) || 0 : undefined,
        },
        c.get('actor'),
      ),
    );
  });

  app.get('/api/projects/:id/skill-distillation/scan', requireAuth, (c) => {
    const windowTasksRaw = c.req.query('window_tasks');
    const windowDaysRaw = c.req.query('window_days');
    const input: Record<string, unknown> = { dry_run: true };
    if (windowTasksRaw !== undefined && windowTasksRaw !== '') {
      const parsed = Number.parseInt(windowTasksRaw, 10);
      if (!Number.isFinite(parsed)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"window_tasks" must be an integer');
      }
      input.window_tasks = parsed;
    }
    if (windowDaysRaw !== undefined && windowDaysRaw !== '') {
      const parsed = Number.parseInt(windowDaysRaw, 10);
      if (!Number.isFinite(parsed)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"window_days" must be an integer');
      }
      input.window_days = parsed;
    }
    return c.json(service.scanSkillDistillation(requireParam(c, 'id'), input, c.get('actor')));
  });

  app.post('/api/projects/:id/skill-distillation/scan', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      service.scanSkillDistillation(requireParam(c, 'id'), body ?? {}, c.get('actor')),
    );
  });

  app.post(
    '/api/projects/:id/skill-distillation/candidates/:candidateId/review',
    requireAuth,
    async (c) => {
      const body = await readJsonBody(c);
      return c.json(
        service.reviewSkillDistillationCandidate(
          requireParam(c, 'candidateId'),
          body,
          c.get('actor'),
          requireParam(c, 'id'),
        ),
      );
    },
  );

  app.post('/api/skill-distillation/candidates/:candidateId/review', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      service.reviewSkillDistillationCandidate(
        requireParam(c, 'candidateId'),
        body,
        c.get('actor'),
      ),
    );
  });

  // --- Tasks ---
  app.get('/api/projects/:id/tasks', requireAuth, (c) => {
    const tasks = service.listTasks(
      requireParam(c, 'id'),
      {
        status: c.req.query('status') || undefined,
        human_verification: c.req.query('human_verification') || undefined,
        type: c.req.query('type') || undefined,
        search: c.req.query('search') || undefined,
        reporter: c.req.query('reporter') || undefined,
      },
      c.get('actor'),
    );
    return c.json({ tasks });
  });

  app.post('/api/projects/:id/tasks', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const task = service.createTask(requireParam(c, 'id'), body, c.get('actor'));
    return c.json(task, 201);
  });

  app.get('/api/tasks/:key', requireAuth, (c) => {
    return c.json(service.getTaskDetail(requireParam(c, 'key'), c.get('actor')));
  });

  app.patch('/api/tasks/:key', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const task = service.updateTask(requireParam(c, 'key'), body, c.get('actor'));
    return c.json(task);
  });

  app.delete('/api/tasks/:key', requireAuth, (c) => {
    return c.json(service.deleteTask(requireParam(c, 'key'), c.get('actor')));
  });

  app.post('/api/tasks/:key/claim', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const result = service.claimTask(requireParam(c, 'key'), body, c.get('actor'));
    return c.json(result, 201);
  });

  app.post('/api/tasks/:key/feedback', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.submitHumanFeedback(requireParam(c, 'key'), body, c.get('actor')));
  });

  // --- Submissions (Problem Inbox) ---
  const parseSubmissionListFilters = (c: Context, forcedProjectId?: string) => {
    const limitRaw = c.req.query('limit');
    const offsetRaw = c.req.query('offset');
    const sortRaw = c.req.query('sort');
    const mineRaw = c.req.query('mine');
    return {
      project_id: forcedProjectId ?? (c.req.query('project_id') || undefined),
      status: c.req.query('status') || undefined,
      submitted_by: c.req.query('submitted_by') || undefined,
      mine: mineRaw === 'true' || mineRaw === '1',
      search: c.req.query('search') || undefined,
      sort: (sortRaw === 'asc' || sortRaw === 'desc' ? sortRaw : undefined) as
        | 'asc'
        | 'desc'
        | undefined,
      limit: limitRaw ? Number.parseInt(limitRaw, 10) || undefined : undefined,
      offset: offsetRaw ? Number.parseInt(offsetRaw, 10) || 0 : undefined,
    };
  };

  app.get('/api/projects/:id/submissions/export', requireAuth, (c) => {
    return c.json(
      service.exportSubmissions(
        parseSubmissionListFilters(c, requireParam(c, 'id')),
        c.get('actor'),
      ),
    );
  });

  app.get('/api/projects/:id/submissions', requireAuth, (c) => {
    return c.json(
      service.listSubmissions(
        parseSubmissionListFilters(c, requireParam(c, 'id')),
        c.get('actor'),
      ),
    );
  });

  app.post('/api/projects/:id/submissions', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const created = service.createSubmission(requireParam(c, 'id'), body, c.get('actor'));
    if (created.idempotent_replayed) {
      c.header('X-Idempotent-Replay', 'true');
      return c.json(created, 200);
    }
    return c.json(created, 201);
  });

  app.get('/api/submissions/export', requireAuth, (c) => {
    return c.json(service.exportSubmissions(parseSubmissionListFilters(c), c.get('actor')));
  });

  app.get('/api/submissions', requireAuth, (c) => {
    return c.json(service.listSubmissions(parseSubmissionListFilters(c), c.get('actor')));
  });

  app.post('/api/submissions', requireAuth, async (c) => {
    const body = (await readJsonBody(c)) as Record<string, unknown>;
    const projectId = typeof body?.project_id === 'string' ? body.project_id.trim() : '';
    if (!projectId) {
      throw new HttpError(400, 'VALIDATION_ERROR', '"project_id" is required');
    }
    const created = service.createSubmission(projectId, body, c.get('actor'));
    if (created.idempotent_replayed) {
      c.header('X-Idempotent-Replay', 'true');
      return c.json(created, 200);
    }
    return c.json(created, 201);
  });

  app.get('/api/submissions/:id', requireAuth, (c) => {
    return c.json(service.getSubmission(requireParam(c, 'id'), c.get('actor')));
  });

  app.patch('/api/submissions/:id', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.updateSubmission(requireParam(c, 'id'), body, c.get('actor')));
  });

  app.post('/api/submissions/:id/withdraw', requireAuth, (c) => {
    return c.json(service.withdrawSubmission(requireParam(c, 'id'), c.get('actor')));
  });

  app.post('/api/submissions/:id/review', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.reviewSubmission(requireParam(c, 'id'), body, c.get('actor')));
  });

  app.post('/api/submissions/:id/dedupe-check', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(service.dedupeCheckSubmission(requireParam(c, 'id'), body, c.get('actor')));
  });

  app.post('/api/submissions/:id/repro-attempts', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      service.recordSubmissionReproAttempt(requireParam(c, 'id'), body, c.get('actor')),
      201,
    );
  });

  app.post('/api/submissions/:id/repro-gate', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.updateSubmissionReproGate(requireParam(c, 'id'), body, c.get('actor')));
  });

  app.post('/api/submissions/:id/compensate', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.compensateSubmission(requireParam(c, 'id'), body, c.get('actor')));
  });

  app.post('/api/submissions/:id/attachments', requireAuth, async (c) => {
    const submissionId = requireParam(c, 'id');
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > MAX_SUBMISSION_ATTACHMENT_BYTES + 1024 * 1024) {
        throw new HttpError(
          413,
          'ATTACHMENT_TOO_LARGE',
          'Request exceeds 10MB submission attachment limit',
        );
      }
    }

    if (contentType.includes('multipart/form-data')) {
      const formData = await c.req.formData();
      const fileEntry = formData.get('file');
      if (!fileEntry || typeof fileEntry === 'string') {
        throw new HttpError(400, 'MISSING_FILE', 'multipart form field "file" is required');
      }
      const filenameOverride = formData.get('filename');
      const filename =
        typeof filenameOverride === 'string' && filenameOverride.trim()
          ? filenameOverride.trim()
          : fileEntry.name || 'attachment.bin';
      const arrayBuf = await fileEntry.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      const attachment = service.saveSubmissionAttachment(
        submissionId,
        {
          filename,
          mime_type: fileEntry.type || 'application/octet-stream',
          buffer,
        },
        c.get('actor'),
      );
      return c.json({ attachment }, 201);
    }

    if (contentType.includes('application/json')) {
      const body = (await readJsonBody(c)) as {
        filename?: unknown;
        mime_type?: unknown;
        content_base64?: unknown;
      };
      if (typeof body.filename !== 'string' || !body.filename.trim()) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"filename" string is required');
      }
      if (typeof body.content_base64 !== 'string') {
        throw new HttpError(400, 'VALIDATION_ERROR', '"content_base64" string is required');
      }
      const buffer = Buffer.from(body.content_base64, 'base64');
      const mimeType =
        typeof body.mime_type === 'string' && body.mime_type.trim()
          ? body.mime_type.trim()
          : 'application/octet-stream';
      const attachment = service.saveSubmissionAttachment(
        submissionId,
        {
          filename: body.filename.trim(),
          mime_type: mimeType,
          buffer,
        },
        c.get('actor'),
      );
      return c.json({ attachment }, 201);
    }

    throw new HttpError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Upload attachment using multipart/form-data or application/json (content_base64)',
    );
  });

  app.delete('/api/submissions/:id/attachments/:attachmentId', requireAuth, (c) => {
    return c.json(
      service.deleteSubmissionAttachment(
        requireParam(c, 'id'),
        requireParam(c, 'attachmentId'),
        c.get('actor'),
      ),
    );
  });

  app.get('/api/submission-attachments/:id', requireAuth, (c) => {
    const { meta, buffer } = service.readSubmissionAttachmentBuffer(
      requireParam(c, 'id'),
      c.get('actor'),
    );
    const isImage = meta.mime_type.startsWith('image/');
    const disposition = isImage ? 'inline' : 'attachment';
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': meta.mime_type,
        'Content-Length': String(buffer.byteLength),
        'Content-Disposition': `${disposition}; filename="${meta.filename.replace(/"/g, '_')}"`,
        'X-Content-Type-Options': 'nosniff',
        'X-Content-SHA256': meta.sha256,
        'Cache-Control': 'private, max-age=3600',
      },
    });
  });

  // --- Runs ---
  app.post('/api/runs/:runId/heartbeat', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const run = service.heartbeatRun(requireParam(c, 'runId'), body, c.get('actor'));
    return c.json({ run });
  });

  app.post('/api/runs/:runId/recover', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.recoverStaleRun(requireParam(c, 'runId'), body, c.get('actor')));
  });

  app.post('/api/runs/:runId/abort', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.abortRun(requireParam(c, 'runId'), body, c.get('actor')));
  });

  app.post('/api/runs/:runId/report', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.submitRunReport(requireParam(c, 'runId'), body, c.get('actor')));
  });

  app.post('/api/runs/:runId/measurement-checks', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      await service.recordMeasurementChecks(requireParam(c, 'runId'), body, c.get('actor')),
    );
  });

  app.get('/api/runs/:runId/measurement-checks', requireAuth, (c) => {
    return c.json(service.getMeasurementChecks(requireParam(c, 'runId'), c.get('actor')));
  });

  app.get('/api/runs/:runId/audit-gate', requireAuth, async (c) => {
    const auditorConversationId = c.req.query('auditor_conversation_id');
    return c.json(
      await service.getRunAuditGate(requireParam(c, 'runId'), c.get('actor'), {
        ...(auditorConversationId !== undefined
          ? { auditor_conversation_id: auditorConversationId }
          : {}),
      }),
    );
  });

  app.get('/api/runs/:runId/export', requireAuth, (c) => {
    return c.json(service.exportRunReport(requireParam(c, 'runId'), c.get('actor')));
  });

  app.post('/api/runs/:runId/audit', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(await service.submitAuditVerdict(requireParam(c, 'runId'), body, c.get('actor')));
  });

  app.post('/api/runs/:runId/artifacts', requireAuth, async (c) => {
    const runId = requireParam(c, 'runId');
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > MAX_ARTIFACT_BYTES * 1.4 + 1024 * 1024) {
        throw new HttpError(413, 'ARTIFACT_TOO_LARGE', 'Request exceeds artifact upload limit');
      }
    }

    if (contentType.includes('multipart/form-data')) {
      const formData = await c.req.formData();
      const fileEntry = formData.get('file');
      if (!fileEntry || typeof fileEntry === 'string') {
        throw new HttpError(400, 'MISSING_FILE', 'multipart form field "file" is required');
      }
      const kindRaw = formData.get('kind');
      const kindParsed = ArtifactKindSchema.safeParse(
        typeof kindRaw === 'string' && kindRaw ? kindRaw : 'other',
      );
      if (!kindParsed.success) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid artifact kind');
      }
      const filenameOverride = formData.get('filename');
      const filename =
        typeof filenameOverride === 'string' && filenameOverride.trim()
          ? filenameOverride.trim()
          : fileEntry.name || 'artifact.bin';
      const arrayBuf = await fileEntry.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      const artifact = service.saveArtifact(
        runId,
        {
          filename,
          mime_type: fileEntry.type || 'application/octet-stream',
          kind: kindParsed.data,
          buffer,
        },
        c.get('actor'),
      );
      return c.json({ artifact }, 201);
    }

    if (contentType.includes('application/json')) {
      const body = await readJsonBody(c);
      const artifact = service.uploadRunArtifact(runId, body, c.get('actor'));
      return c.json({ artifact }, 201);
    }

    throw new HttpError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Upload artifact using multipart/form-data or application/json (content_text or content_base64)',
    );
  });

  app.get('/api/artifacts/:id/content', requireAuth, async (c) => {
    const artifactId = requireParam(c, 'id');
    const pageRaw = c.req.query('page');
    const pageSizeRaw = c.req.query('page_size');
    const tailRaw = c.req.query('tail');
    const qRaw = c.req.query('q');

    let page: number | undefined;
    if (pageRaw !== undefined && pageRaw !== '') {
      if (!/^\d+$/.test(pageRaw)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"page" must be a positive integer (>= 1)');
      }
      page = Number.parseInt(pageRaw, 10);
      if (!Number.isSafeInteger(page) || page < 1) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"page" must be a positive integer (>= 1)');
      }
    }

    let pageSize: number | undefined;
    if (pageSizeRaw !== undefined && pageSizeRaw !== '') {
      if (!/^\d+$/.test(pageSizeRaw)) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"page_size" must be a positive integer (>= 1)',
        );
       }
      pageSize = Number.parseInt(pageSizeRaw, 10);
      if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"page_size" must be a positive integer (>= 1)',
        );
      }
    }

    let tail = false;
    if (tailRaw !== undefined && tailRaw !== '') {
      const normTail = tailRaw.trim().toLowerCase();
      if (normTail === 'true' || normTail === '1') {
        tail = true;
      } else if (normTail === 'false' || normTail === '0') {
        tail = false;
      } else {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"tail" must be "true", "false", "1", or "0"',
        );
      }
    }

    if (qRaw !== undefined && qRaw.length > 500) {
      throw new HttpError(400, 'VALIDATION_ERROR', '"q" filter cannot exceed 500 characters');
    }

    const result = await service.readArtifactContent(
      artifactId,
      {
        page,
        page_size: pageSize,
        tail,
        q: qRaw,
      },
      c.get('actor'),
    );
    return c.json(result);
  });

  app.get('/api/artifacts/:id', requireAuth, (c) => {
    const { meta, buffer } = service.readArtifactBuffer(requireParam(c, 'id'), c.get('actor'));
    const downloadParam = (c.req.query('download') ?? '').trim().toLowerCase();
    const forceDownload = downloadParam === '1' || downloadParam === 'true';
    const isSvgPayload = meta.mime_type === 'image/svg+xml' || looksLikeSvgBytes(buffer);
    const effectiveMime = isSvgPayload
      ? 'image/svg+xml'
      : resolveArtifactMimeType(meta.filename, meta.mime_type);
    const isSafeInlineImage =
      !isSvgPayload && isSafeInlineImageArtifact(meta.filename, effectiveMime);
    const disposition = !forceDownload && isSafeInlineImage ? 'inline' : 'attachment';
    const contentTypeHeader =
      effectiveMime.startsWith('text/') || effectiveMime === 'application/json'
        ? `${effectiveMime}; charset=utf-8`
         : effectiveMime;
    const safeHeaderFilename = meta.filename.replace(/["\\\r\n]/g, '_');

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': contentTypeHeader,
        'Content-Length': String(buffer.byteLength),
        'Content-Disposition': `${disposition}; filename="${safeHeaderFilename}"`,
        'X-Content-Type-Options': 'nosniff',
        'X-Content-SHA256': meta.sha256,
        'Cache-Control': 'private, max-age=3600',
      },
    });
  });

  // --- Tokens ---
  app.get('/api/tokens', requireAuth, (c) => {
    return c.json({ tokens: service.listTokens(c.get('actor')) });
  });

  app.post('/api/tokens', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const created = service.createToken(body, c.get('actor'));
    return c.json({ token: created.raw_token, record: created.token }, 201);
  });

  app.post('/api/tokens/:id/revoke', requireAuth, (c) => {
    return c.json({ record: service.revokeToken(requireParam(c, 'id'), c.get('actor')) });
  });

  // --- Test Hub (APM-6) ---
  // Templates: suites / stages / cases (admin/orchestrator write; worker forbidden)
  app.get('/api/projects/:id/test-suites', requireAuth, (c) => {
    return c.json({ suites: testHub.listSuites(requireParam(c, 'id'), c.get('actor')) });
  });

  app.post('/api/projects/:id/test-suites', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.createSuite(requireParam(c, 'id'), body, c.get('actor')), 201);
  });

  app.post('/api/projects/:id/test-suites/import', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.importSuites(requireParam(c, 'id'), body, c.get('actor')));
  });

  app.get('/api/projects/:id/test-suites/export', requireAuth, (c) => {
    return c.json(
      testHub.exportSuites(
        requireParam(c, 'id'),
        { suite_id: c.req.query('suite_id') || undefined },
        c.get('actor'),
      ),
    );
  });

  app.get('/api/test-suites/:suiteId', requireAuth, (c) => {
    return c.json(testHub.getSuite(requireParam(c, 'suiteId'), c.get('actor')));
  });

  app.get('/api/test-suites/:suiteId/export', requireAuth, (c) => {
    return c.json(testHub.exportSuiteById(requireParam(c, 'suiteId'), c.get('actor')));
  });

  app.get('/api/test-suites/:suiteId/preview-derived', requireAuth, (c) => {
    return c.json(
      testHub.previewDerivedSuite(
        requireParam(c, 'suiteId'),
        {
          variant_key: c.req.query('variant_key') || undefined,
          scope: c.req.query('scope') || undefined,
        },
        c.get('actor'),
      ),
    );
  });

  app.post('/api/test-suites/:suiteId/preview-derived', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(testHub.previewDerivedSuite(requireParam(c, 'suiteId'), body, c.get('actor')));
  });

  app.patch('/api/test-suites/:suiteId', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.updateSuite(requireParam(c, 'suiteId'), body, c.get('actor')));
  });

  app.delete('/api/test-suites/:suiteId', requireAuth, (c) => {
    return c.json(testHub.deleteSuite(requireParam(c, 'suiteId'), c.get('actor')));
  });

  app.post('/api/test-suites/:suiteId/stages', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.createStage(requireParam(c, 'suiteId'), body, c.get('actor')), 201);
  });

  app.patch('/api/test-stages/:stageId', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.updateStage(requireParam(c, 'stageId'), body, c.get('actor')));
  });

  app.delete('/api/test-stages/:stageId', requireAuth, (c) => {
    return c.json(testHub.deleteStage(requireParam(c, 'stageId'), c.get('actor')));
  });

  app.post('/api/test-stages/:stageId/cases', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.createCase(requireParam(c, 'stageId'), body, c.get('actor')), 201);
  });

  app.patch('/api/test-cases/:caseId', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.updateCase(requireParam(c, 'caseId'), body, c.get('actor')));
  });

  app.delete('/api/test-cases/:caseId', requireAuth, (c) => {
    return c.json(testHub.deleteCase(requireParam(c, 'caseId'), c.get('actor')));
  });

  // Runs
  app.get('/api/projects/:id/test-runs/lineage', requireAuth, (c) => {
    return c.json(
      testHub.getTestRunLineage(
        requireParam(c, 'id'),
        {
          root_run_id: c.req.query('root_run_id') || undefined,
          version: c.req.query('version') || undefined,
          suite_id: c.req.query('suite_id') || undefined,
        },
        c.get('actor'),
      ),
    );
  });

  app.post('/api/projects/:id/test-runs/rerun', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const created = testHub.rerunTestRun(
      { projectId: requireParam(c, 'id') },
      body,
      c.get('actor'),
    );
    return c.json(created, created.deduplicated ? 200 : 201);
  });

  app.get('/api/projects/:id/test-runs', requireAuth, (c) => {
    const limitRaw = c.req.query('limit');
    return c.json({
      runs: testHub.listTestRuns(
        requireParam(c, 'id'),
        {
          suite_id: c.req.query('suite_id') || undefined,
          status: c.req.query('status') || undefined,
          limit: limitRaw ? Number.parseInt(limitRaw, 10) || undefined : undefined,
        },
        c.get('actor'),
      ),
    });
  });

  app.post('/api/projects/:id/test-runs', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const created = testHub.createTestRun(requireParam(c, 'id'), body, c.get('actor'));
    return c.json(created, created.deduplicated ? 200 : 201);
  });

  app.get('/api/test-runs/:testTaskId', requireAuth, (c) => {
    return c.json(testHub.getTestRunStatus(requireParam(c, 'testTaskId'), c.get('actor')));
  });

  app.delete('/api/test-runs/:testTaskId', requireAuth, (c) => {
    return c.json(testHub.deleteTestRun(requireParam(c, 'testTaskId'), c.get('actor')));
  });

  app.get('/api/test-runs/:testTaskId/status', requireAuth, (c) => {
    return c.json(testHub.getTestRunStatus(requireParam(c, 'testTaskId'), c.get('actor')));
  });

  app.get('/api/test-runs/:testTaskId/lineage', requireAuth, (c) => {
    return c.json(testHub.getTestRunLineageByRun(requireParam(c, 'testTaskId'), c.get('actor')));
  });

  app.post('/api/test-runs/:testTaskId/rerun', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    const created = testHub.rerunTestRun(
      { parentRunId: requireParam(c, 'testTaskId') },
      body,
      c.get('actor'),
    );
    return c.json(created, created.deduplicated ? 200 : 201);
  });

  app.post('/api/test-runs/:testTaskId/claim', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.claimNextTestCase(requireParam(c, 'testTaskId'), body, c.get('actor')));
  });

  app.post('/api/test-runs/:testTaskId/recover-stale', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      testHub.recoverStaleTestExecutions(
        { test_task_id: requireParam(c, 'testTaskId') },
        body,
        c.get('actor'),
      ),
    );
  });

  app.post('/api/test-runs/:testTaskId/cancel', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(testHub.cancelTestRun(requireParam(c, 'testTaskId'), body, c.get('actor')));
  });

  app.post('/api/test-runs/:testTaskId/abort', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(testHub.cancelTestRun(requireParam(c, 'testTaskId'), body, c.get('actor')));
  });

  // Cross-project global human queue (APM-29 AC-3 & AC-6)
  app.get('/api/test-hub/human-queue', requireAuth, (c) => {
    const includeRevokedRaw = c.req.query('include_revoked');
    let includeRevoked = false;
    if (includeRevokedRaw !== undefined && includeRevokedRaw !== '') {
      const norm = includeRevokedRaw.trim().toLowerCase();
      if (norm === 'true' || norm === '1') {
        includeRevoked = true;
      } else if (norm === 'false' || norm === '0') {
        includeRevoked = false;
      } else {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"include_revoked" must be "true", "false", "1", or "0"',
        );
      }
    }
    return c.json(
      testHub.getHumanQueue(
        {
          project_id: c.req.query('project_id') || undefined,
          human_stage: c.req.query('human_stage') || undefined,
          include_revoked: includeRevoked,
        },
        c.get('actor'),
      ),
    );
  });

  // APM-42: Safe & idempotent single/batch cleanup for《待人工配合》queue
  // (static `/cleanup` route registered before `/:executionId`)
  app.post('/api/test-hub/human-queue/cleanup', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.cleanupHumanQueue(body, c.get('actor')));
  });

  app.post('/api/test-hub/human-queue/:executionId/cleanup', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(
      testHub.cleanupHumanQueueItem(requireParam(c, 'executionId'), body, c.get('actor')),
    );
  });

  app.delete('/api/test-hub/human-queue/:executionId', requireAuth, async (c) => {
    let body: Record<string, unknown> = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      const parsed = await readJsonBody(c);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = { ...(parsed as Record<string, unknown>) };
      }
    }
    const qProjectId = c.req.query('project_id');
    const qMode = c.req.query('mode');
    const qReason = c.req.query('reason');
    const qDismiss = c.req.query('dismiss_from_queue');
    if (qProjectId && body.project_id === undefined) body.project_id = qProjectId;
    if (qMode && body.mode === undefined) body.mode = qMode;
    if (qReason && body.reason === undefined) body.reason = qReason;
    if (qDismiss !== undefined && qDismiss !== '' && body.dismiss_from_queue === undefined) {
      const norm = qDismiss.trim().toLowerCase();
      if (norm === 'true' || norm === '1') body.dismiss_from_queue = true;
      else if (norm === 'false' || norm === '0') body.dismiss_from_queue = false;
      else {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"dismiss_from_queue" must be "true", "false", "1", or "0"',
        );
      }
    }
    return c.json(
      testHub.cleanupHumanQueueItem(requireParam(c, 'executionId'), body, c.get('actor')),
    );
  });

  // APM-32: Human execution webhook configuration & delivery logs
  app.get('/api/webhooks/human-execution/config', requireAuth, (c) => {
    return c.json(webhookDispatcher.getGlobalConfig(c.get('actor')));
  });

  app.put('/api/webhooks/human-execution/config', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(webhookDispatcher.upsertGlobalConfig(body, c.get('actor')));
  });

  app.delete('/api/webhooks/human-execution/config', requireAuth, (c) => {
    return c.json(webhookDispatcher.deleteGlobalConfig(c.get('actor')));
  });

  app.post('/api/webhooks/human-execution/test', requireAuth, async (c) => {
    return c.json(await webhookDispatcher.testGlobalWebhook(c.get('actor')));
  });

  app.get('/api/webhooks/human-execution/deliveries', requireAuth, (c) => {
    const limitRaw = c.req.query('limit');
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
    return c.json(
      webhookDispatcher.listDeliveries(
        {
          project_id: c.req.query('project_id') || undefined,
          execution_id: c.req.query('execution_id') || undefined,
          status: c.req.query('status') || undefined,
          limit: Number.isFinite(limit) ? limit : undefined,
        },
        c.get('actor'),
      ),
    );
  });

  app.get('/api/projects/:id/webhook-config', requireAuth, (c) => {
    return c.json(webhookDispatcher.getProjectConfig(requireParam(c, 'id'), c.get('actor')));
  });

  app.put('/api/projects/:id/webhook-config', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      webhookDispatcher.upsertProjectConfig(requireParam(c, 'id'), body, c.get('actor')),
    );
  });

  app.delete('/api/projects/:id/webhook-config', requireAuth, (c) => {
    return c.json(webhookDispatcher.deleteProjectConfig(requireParam(c, 'id'), c.get('actor')));
  });

  app.post('/api/projects/:id/webhook-config/test', requireAuth, async (c) => {
    return c.json(
      await webhookDispatcher.testProjectWebhook(requireParam(c, 'id'), c.get('actor')),
    );
  });

  // Executions (static human batch-start route registered before :executionId)
  app.post('/api/test-executions/human/start', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.startHumanTestExecutions(body, c.get('actor')));
  });

  app.get('/api/test-executions/:executionId', requireAuth, (c) => {
    return c.json(testHub.getTestExecution(requireParam(c, 'executionId'), c.get('actor')));
  });

  app.post('/api/test-executions/:executionId/heartbeat', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      testHub.heartbeatTestExecution(requireParam(c, 'executionId'), body, c.get('actor')),
    );
  });

  app.post('/api/test-executions/:executionId/pause-for-human', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      testHub.pauseTestExecutionForHuman(requireParam(c, 'executionId'), body, c.get('actor')),
    );
  });

  app.post('/api/test-executions/:executionId/human/refresh', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(
      testHub.requestHumanExecutionRefresh(requireParam(c, 'executionId'), body, c.get('actor')),
    );
  });

  app.post('/api/test-executions/:executionId/resume-from-human', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(
      testHub.resumeTestExecutionFromHuman(requireParam(c, 'executionId'), body, c.get('actor')),
    );
  });

  app.post('/api/test-executions/:executionId/report', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(testHub.reportTestResult(requireParam(c, 'executionId'), body, c.get('actor')));
  });

  app.post('/api/test-executions/:executionId/recover', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      testHub.recoverStaleTestExecutions(
        { execution_id: requireParam(c, 'executionId') },
        body,
        c.get('actor'),
      ),
    );
  });

  app.post('/api/test-executions/:executionId/link-task', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      testHub.linkTestExecutionTask(requireParam(c, 'executionId'), body, c.get('actor')),
    );
  });

  app.post('/api/test-executions/:executionId/artifacts', requireAuth, async (c) => {
    const executionId = requireParam(c, 'executionId');
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > MAX_ARTIFACT_BYTES * 1.4 + 1024 * 1024) {
        throw new HttpError(413, 'ARTIFACT_TOO_LARGE', 'Request exceeds artifact upload limit');
      }
    }
    let filename: string;
    let mimeType: string;
    let kindRaw: unknown;
    let buffer: Buffer;
    if (contentType.includes('multipart/form-data')) {
      const formData = await c.req.formData();
      const fileEntry = formData.get('file');
      if (!fileEntry || typeof fileEntry === 'string') {
        throw new HttpError(400, 'MISSING_FILE', 'multipart form field "file" is required');
      }
      const filenameOverride = formData.get('filename');
      filename =
        typeof filenameOverride === 'string' && filenameOverride.trim()
          ? filenameOverride.trim()
          : fileEntry.name || 'artifact.bin';
      mimeType = fileEntry.type || 'application/octet-stream';
      const k = formData.get('kind');
      kindRaw = typeof k === 'string' && k ? k : 'other';
      buffer = Buffer.from(await fileEntry.arrayBuffer());
    } else if (contentType.includes('application/json')) {
      const body = (await readJsonBody(c)) as {
        filename?: unknown;
        mime_type?: unknown;
        kind?: unknown;
        content_base64?: unknown;
      };
      if (typeof body.filename !== 'string' || !body.filename.trim()) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"filename" string is required');
      }
      if (typeof body.content_base64 !== 'string') {
        throw new HttpError(400, 'VALIDATION_ERROR', '"content_base64" string is required');
      }
      filename = body.filename.trim();
      mimeType =
        typeof body.mime_type === 'string' && body.mime_type.trim()
          ? body.mime_type.trim()
          : 'application/octet-stream';
      kindRaw = body.kind ?? 'other';
      buffer = Buffer.from(body.content_base64, 'base64');
    } else {
      throw new HttpError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Upload test artifact using multipart/form-data or application/json (content_base64)',
      );
    }
    const kindParsed = TestArtifactKindSchema.safeParse(kindRaw);
    if (!kindParsed.success) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid test artifact kind');
    }
    const artifact = testHub.saveTestArtifact(
      executionId,
      { filename, mime_type: mimeType, kind: kindParsed.data as TestArtifactKind, buffer },
      c.get('actor'),
    );
    return c.json({ artifact }, 201);
  });

  app.get('/api/test-artifacts/:id/content', requireAuth, async (c) => {
    const artifactId = requireParam(c, 'id');
    const pageRaw = c.req.query('page');
    const pageSizeRaw = c.req.query('page_size');
    const tailRaw = c.req.query('tail');
    const qRaw = c.req.query('q');

    let page: number | undefined;
    if (pageRaw !== undefined && pageRaw !== '') {
      if (!/^\d+$/.test(pageRaw)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"page" must be a positive integer (>= 1)');
      }
      page = Number.parseInt(pageRaw, 10);
      if (!Number.isSafeInteger(page) || page < 1) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"page" must be a positive integer (>= 1)');
      }
    }

    let pageSize: number | undefined;
    if (pageSizeRaw !== undefined && pageSizeRaw !== '') {
      if (!/^\d+$/.test(pageSizeRaw)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"page_size" must be a positive integer (>= 1)');
      }
      pageSize = Number.parseInt(pageSizeRaw, 10);
      if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"page_size" must be a positive integer (>= 1)');
      }
    }

    let tail = false;
    if (tailRaw !== undefined && tailRaw !== '') {
      const normTail = tailRaw.trim().toLowerCase();
      if (normTail === 'true' || normTail === '1') tail = true;
      else if (normTail === 'false' || normTail === '0') tail = false;
      else {
        throw new HttpError(400, 'VALIDATION_ERROR', '"tail" must be "true", "false", "1", or "0"');
      }
    }

    if (qRaw !== undefined && qRaw.length > 500) {
      throw new HttpError(400, 'VALIDATION_ERROR', '"q" filter cannot exceed 500 characters');
    }

    const result = await testHub.readTestArtifactContent(
      artifactId,
      { page, page_size: pageSize, tail, q: qRaw },
      c.get('actor'),
    );
    return c.json(result);
  });

  app.get('/api/test-artifacts/:id', requireAuth, (c) => {
    const { meta, buffer } = testHub.readTestArtifact(requireParam(c, 'id'), c.get('actor'));
    const downloadParam = (c.req.query('download') ?? '').trim().toLowerCase();
    const forceDownload = downloadParam === '1' || downloadParam === 'true';
    const isSvgPayload = meta.mime_type === 'image/svg+xml' || looksLikeSvgBytes(buffer);
    const effectiveMime = isSvgPayload
      ? 'image/svg+xml'
      : resolveArtifactMimeType(meta.filename, meta.mime_type);
    const isSafeInlineImage =
      !isSvgPayload &&
      (isSafeInlineImageArtifact(meta.filename, effectiveMime) || effectiveMime === 'image/bmp');
    const isVideo = effectiveMime.startsWith('video/');
    const inline = !forceDownload && (isSafeInlineImage || isVideo);
    const contentTypeHeader =
      effectiveMime.startsWith('text/') || effectiveMime === 'application/json'
        ? `${effectiveMime}; charset=utf-8`
        : effectiveMime;
    const safeHeaderFilename = meta.filename.replace(/["\\\r\n]/g, '_');
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': contentTypeHeader,
        'Content-Length': String(buffer.byteLength),
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeHeaderFilename}"`,
        'X-Content-Type-Options': 'nosniff',
        'X-Content-SHA256': meta.sha256,
        'Cache-Control': 'private, max-age=3600',
      },
    });
  });

  // --- Workflow Pipelines & Recovery Memory Pool (APM-33) ---
  app.get('/api/projects/:id/pipelines', requireAuth, (c) => {
    const status = c.req.query('status') || undefined;
    const actionableRaw = c.req.query('actionable_only');
    let actionable_only: boolean | undefined;
    if (actionableRaw !== undefined && actionableRaw !== '') {
      const norm = actionableRaw.trim().toLowerCase();
      if (norm === 'true' || norm === '1') actionable_only = true;
      else if (norm === 'false' || norm === '0') actionable_only = false;
      else {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"actionable_only" must be "true", "false", "1", or "0"',
        );
      }
    }
    const includeTermRaw = c.req.query('include_terminal');
    let include_terminal: boolean | undefined;
    if (includeTermRaw !== undefined && includeTermRaw !== '') {
      const norm = includeTermRaw.trim().toLowerCase();
      if (norm === 'true' || norm === '1') include_terminal = true;
      else if (norm === 'false' || norm === '0') include_terminal = false;
      else {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          '"include_terminal" must be "true", "false", "1", or "0"',
        );
      }
    }
    const limitRaw = c.req.query('limit');
    let limit: number | undefined;
    if (limitRaw !== undefined && limitRaw !== '') {
      const parsed = Number.parseInt(limitRaw, 10);
      if (!Number.isFinite(parsed)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"limit" must be an integer');
      }
      limit = parsed;
    }
    const offsetRaw = c.req.query('offset');
    let offset: number | undefined;
    if (offsetRaw !== undefined && offsetRaw !== '') {
      const parsed = Number.parseInt(offsetRaw, 10);
      if (!Number.isFinite(parsed)) {
        throw new HttpError(400, 'VALIDATION_ERROR', '"offset" must be an integer');
      }
      offset = parsed;
    }

    return c.json(
      workflowPipelines.listPipelines(
        requireParam(c, 'id'),
        { status, actionable_only, include_terminal, limit, offset },
        c.get('actor'),
      ),
    );
  });

  app.post('/api/projects/:id/pipelines', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const result = workflowPipelines.createPipeline(
      requireParam(c, 'id'),
      body,
      c.get('actor'),
    );
    return c.json(result, result.deduplicated ? 200 : 201);
  });

  app.get('/api/pipelines/:pipelineId', requireAuth, (c) => {
    return c.json(
      workflowPipelines.getPipeline(requireParam(c, 'pipelineId'), c.get('actor')),
    );
  });

  app.post('/api/pipelines/:pipelineId/advance', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(
      workflowPipelines.advanceStep(requireParam(c, 'pipelineId'), body, c.get('actor')),
    );
  });

  app.post('/api/pipelines/:pipelineId/heartbeat', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(
      workflowPipelines.heartbeatPipeline(requireParam(c, 'pipelineId'), body, c.get('actor')),
    );
  });

  app.post('/api/pipelines/:pipelineId/fail', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      workflowPipelines.failStep(requireParam(c, 'pipelineId'), body, c.get('actor')),
    );
  });

  app.post('/api/pipelines/:pipelineId/recover', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(
      workflowPipelines.recoverPipeline(requireParam(c, 'pipelineId'), body, c.get('actor')),
    );
  });

  app.post('/api/pipelines/:pipelineId/cancel', requireAuth, async (c) => {
    let body: unknown = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      body = await readJsonBody(c);
    }
    return c.json(
      workflowPipelines.cancelPipeline(requireParam(c, 'pipelineId'), body, c.get('actor')),
    );
  });

  // --- Global Skills Center (APM-44, cross-project) ---
  // Registered before /:slug so bootstrap.mjs is never captured as a skill slug.
  // Contains zero secrets or private data; actual API pulls still require Bearer auth.
  app.get('/api/global-skills/bootstrap.mjs', (c) => {
    const script = globalSkills.renderBootstrapScript();
    return new Response(script, {
      status: 200,
      headers: {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  app.get('/api/global-skills', requireAuth, (c) => {
    const limitRaw = c.req.query('limit');
    const offsetRaw = c.req.query('offset');
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined;
    if (limit !== undefined && !Number.isInteger(limit)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'limit must be an integer');
    }
    if (offset !== undefined && !Number.isInteger(offset)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'offset must be an integer');
    }
    return c.json(
      globalSkills.listSkills(
        {
          q: c.req.query('q') ?? c.req.query('query') ?? undefined,
          tag: c.req.query('tag') ?? undefined,
          status: c.req.query('status') ?? undefined,
          limit,
          offset,
        },
        c.get('actor'),
      ),
    );
  });

  app.post('/api/global-skills', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const result = globalSkills.createSkill(body, c.get('actor'));
    return c.json(result, result.created ? 201 : 200);
  });

  app.get('/api/global-skills/:slug/versions', requireAuth, (c) => {
    return c.json(globalSkills.listVersions(requireParam(c, 'slug'), c.get('actor')));
  });

  app.get('/api/global-skills/:slug/versions/:version', requireAuth, (c) => {
    const versionNum = Number(requireParam(c, 'version'));
    const includeRaw = c.req.query('include_files');
    let includeFiles: boolean | undefined;
    if (includeRaw !== undefined) {
      if (includeRaw === 'true' || includeRaw === '1') includeFiles = true;
      else if (includeRaw === 'false' || includeRaw === '0') includeFiles = false;
      else throw new HttpError(400, 'VALIDATION_ERROR', 'include_files must be boolean');
    }
    const rawPaths = c.req.queries('file_paths') ?? [];
    const filePaths = rawPaths.flatMap((v) => v.split(',').map((s) => s.trim()).filter(Boolean));
    return c.json(
      globalSkills.getVersionDetail(
        requireParam(c, 'slug'),
        versionNum,
        {
          include_files: includeFiles,
          file_paths: filePaths.length > 0 ? filePaths : undefined,
        },
        c.get('actor'),
      ),
    );
  });

  app.get('/api/global-skills/:slug/diff', requireAuth, (c) => {
    const fromRaw = c.req.query('from');
    const toRaw = c.req.query('to');
    if (!fromRaw || !toRaw) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Both "from" and "to" version query params are required');
    }
    const fromVer = Number(fromRaw);
    const toVer = Number(toRaw);
    return c.json(globalSkills.diffVersions(requireParam(c, 'slug'), fromVer, toVer, c.get('actor')));
  });

  app.post('/api/global-skills/:slug/rollback', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(globalSkills.rollbackSkill(requireParam(c, 'slug'), body, c.get('actor')));
  });

  app.post('/api/global-skills/:slug/archive', requireAuth, async (c) => {
    let body: Record<string, unknown> = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      const parsed = await readJsonBody(c);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    }
    return c.json(
      globalSkills.setSkillStatus(
        requireParam(c, 'slug'),
        { status: 'archived', changelog: body.changelog },
        c.get('actor'),
      ),
    );
  });

  app.post('/api/global-skills/:slug/restore', requireAuth, async (c) => {
    let body: Record<string, unknown> = {};
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      const parsed = await readJsonBody(c);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    }
    return c.json(
      globalSkills.setSkillStatus(
        requireParam(c, 'slug'),
        { status: 'active', changelog: body.changelog },
        c.get('actor'),
      ),
    );
  });

  app.patch('/api/global-skills/:slug/status', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(globalSkills.setSkillStatus(requireParam(c, 'slug'), body, c.get('actor')));
  });

  app.get('/api/global-skills/:slug/download', requireAuth, (c) => {
    const verRaw = c.req.query('version');
    const ver = verRaw !== undefined ? Number(verRaw) : undefined;
    if (ver !== undefined && !Number.isInteger(ver)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'version must be an integer');
    }
    const zip = globalSkills.buildSkillZip(requireParam(c, 'slug'), ver, c.get('actor'));
    return new Response(new Uint8Array(zip.buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${zip.filename}"`,
        'Content-Length': String(zip.buffer.byteLength),
        'X-Global-Skill-Version': String(zip.version),
        'X-Global-Skill-Bundle-Sha256': zip.bundle_sha256,
        'Cache-Control': 'no-store',
      },
    });
  });

  app.get('/api/global-skills/:slug', requireAuth, (c) => {
    const verRaw = c.req.query('version');
    const ver = verRaw !== undefined ? Number(verRaw) : undefined;
    if (ver !== undefined && !Number.isInteger(ver)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'version must be an integer');
    }
    const includeRaw = c.req.query('include_files');
    let includeFiles: boolean | undefined;
    if (includeRaw !== undefined) {
      if (includeRaw === 'true' || includeRaw === '1') includeFiles = true;
      else if (includeRaw === 'false' || includeRaw === '0') includeFiles = false;
      else throw new HttpError(400, 'VALIDATION_ERROR', 'include_files must be boolean');
    }
    const rawPaths = c.req.queries('file_paths') ?? [];
    const filePaths = rawPaths.flatMap((v) => v.split(',').map((s) => s.trim()).filter(Boolean));
    return c.json(
      globalSkills.getSkill(
        requireParam(c, 'slug'),
        {
          version: ver,
          include_files: includeFiles,
          file_paths: filePaths.length > 0 ? filePaths : undefined,
        },
        c.get('actor'),
      ),
    );
  });

  app.put('/api/global-skills/:slug', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const result = globalSkills.upsertSkill(requireParam(c, 'slug'), body, c.get('actor'));
    return c.json(result, result.created ? 201 : 200);
  });

  app.delete('/api/global-skills/:slug', requireAuth, (c) => {
    return c.json(globalSkills.deleteSkill(requireParam(c, 'slug'), c.get('actor')));
  });

  // --- Project Conversation Archive & Auto-Classification (APM-46, project-scoped) ---

  app.post('/api/projects/:id/conversations/messages', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const result = conversations.ingestMessages(requireParam(c, 'id'), body, c.get('actor'));
    return c.json(result, result.inserted_count > 0 ? 201 : 200);
  });

  app.get('/api/projects/:id/conversations/messages', requireAuth, (c) => {
    const limitRaw = c.req.query('limit');
    const offsetRaw = c.req.query('offset');
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined;
    if (limit !== undefined && !Number.isInteger(limit)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'limit must be an integer');
    }
    if (offset !== undefined && !Number.isInteger(offset)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'offset must be an integer');
    }
    const unlinkedRaw = c.req.query('unlinked_only');
    let unlinkedOnly: boolean | undefined;
    if (unlinkedRaw !== undefined) {
      if (unlinkedRaw === 'true' || unlinkedRaw === '1') unlinkedOnly = true;
      else if (unlinkedRaw === 'false' || unlinkedRaw === '0') unlinkedOnly = false;
      else throw new HttpError(400, 'VALIDATION_ERROR', 'unlinked_only must be boolean');
    }
    return c.json(
      conversations.listMessages(
        requireParam(c, 'id'),
        {
          source: c.req.query('source') ?? undefined,
          thread_key: c.req.query('thread_key') ?? undefined,
          since: c.req.query('since') ?? undefined,
          until: c.req.query('until') ?? undefined,
          unlinked_only: unlinkedOnly,
          limit,
          offset,
        },
        c.get('actor'),
      ),
    );
  });

  app.get('/api/projects/:id/conversations/messages/:messageId/context', requireAuth, (c) => {
    const windowRaw = c.req.query('window');
    const windowSize = windowRaw !== undefined ? Number(windowRaw) : undefined;
    if (windowSize !== undefined && !Number.isInteger(windowSize)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'window must be an integer');
    }
    return c.json(
      conversations.getMessageContextWindow(
        requireParam(c, 'id'),
        requireParam(c, 'messageId'),
        windowSize,
        c.get('actor'),
      ),
    );
  });

  app.get('/api/projects/:id/conversations/status', requireAuth, (c) => {
    return c.json(conversations.getArchiveStatus(requireParam(c, 'id'), c.get('actor')));
  });

  app.get('/api/projects/:id/conversations/search', requireAuth, (c) => {
    const limitRaw = c.req.query('limit');
    const offsetRaw = c.req.query('offset');
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined;
    if (limit !== undefined && !Number.isInteger(limit)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'limit must be an integer');
    }
    if (offset !== undefined && !Number.isInteger(offset)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'offset must be an integer');
    }
    return c.json(
      conversations.searchConversations(
        requireParam(c, 'id'),
        {
          query: c.req.query('q') ?? c.req.query('query') ?? undefined,
          category: c.req.query('category') ?? undefined,
          status: c.req.query('status') ?? undefined,
          chat_status: c.req.query('chat_status') ?? undefined,
          source: c.req.query('source') ?? undefined,
          since: c.req.query('since') ?? undefined,
          until: c.req.query('until') ?? undefined,
          limit,
          offset,
        },
        c.get('actor'),
      ),
    );
  });

  app.get('/api/projects/:id/conversations/topics', requireAuth, (c) => {
    const limitRaw = c.req.query('limit');
    const offsetRaw = c.req.query('offset');
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined;
    if (limit !== undefined && !Number.isInteger(limit)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'limit must be an integer');
    }
    if (offset !== undefined && !Number.isInteger(offset)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'offset must be an integer');
    }
    return c.json(
      conversations.listTopics(
        requireParam(c, 'id'),
        {
          query: c.req.query('q') ?? c.req.query('query') ?? undefined,
          category: c.req.query('category') ?? undefined,
          status: c.req.query('status') ?? undefined,
          chat_status: c.req.query('chat_status') ?? undefined,
          source: c.req.query('source') ?? undefined,
          limit,
          offset,
        },
        c.get('actor'),
      ),
    );
  });

  app.post('/api/projects/:id/conversations/topics', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const result = conversations.upsertTopic(requireParam(c, 'id'), body, c.get('actor'));
    return c.json(result, result.created ? 201 : 200);
  });

  app.get('/api/projects/:id/conversations/topics/:topicId', requireAuth, (c) => {
    const incMsgRaw = c.req.query('include_messages');
    const incRevRaw = c.req.query('include_revisions');
    const incRoutesRaw = c.req.query('include_routes');
    const winRaw = c.req.query('context_window');
    let includeMessages: boolean | undefined;
    let includeRevisions: boolean | undefined;
    let includeRoutes: boolean | undefined;
    if (incMsgRaw !== undefined) {
      if (incMsgRaw === 'true' || incMsgRaw === '1') includeMessages = true;
      else if (incMsgRaw === 'false' || incMsgRaw === '0') includeMessages = false;
      else throw new HttpError(400, 'VALIDATION_ERROR', 'include_messages must be boolean');
    }
    if (incRevRaw !== undefined) {
      if (incRevRaw === 'true' || incRevRaw === '1') includeRevisions = true;
      else if (incRevRaw === 'false' || incRevRaw === '0') includeRevisions = false;
      else throw new HttpError(400, 'VALIDATION_ERROR', 'include_revisions must be boolean');
    }
    if (incRoutesRaw !== undefined) {
      if (incRoutesRaw === 'true' || incRoutesRaw === '1') includeRoutes = true;
      else if (incRoutesRaw === 'false' || incRoutesRaw === '0') includeRoutes = false;
      else throw new HttpError(400, 'VALIDATION_ERROR', 'include_routes must be boolean');
    }
    const contextWindow = winRaw !== undefined ? Number(winRaw) : undefined;
    if (contextWindow !== undefined && !Number.isInteger(contextWindow)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'context_window must be an integer');
    }
    return c.json(
      conversations.getTopicDetail(
        requireParam(c, 'id'),
        requireParam(c, 'topicId'),
        {
          include_messages: includeMessages,
          include_revisions: includeRevisions,
          include_routes: includeRoutes,
          context_message_id: c.req.query('context_message_id') ?? undefined,
          context_window: contextWindow,
        },
        c.get('actor'),
      ),
    );
  });

  app.patch('/api/projects/:id/conversations/topics/:topicId', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const payload =
      body && typeof body === 'object' && !Array.isArray(body)
        ? { ...(body as Record<string, unknown>), topic_id: requireParam(c, 'topicId') }
        : body;
    return c.json(conversations.upsertTopic(requireParam(c, 'id'), payload, c.get('actor')));
  });

  app.post('/api/projects/:id/conversations/topics/:topicId/merge', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const payload =
      body && typeof body === 'object' && !Array.isArray(body)
        ? {
            mode: 'merge',
            ...(body as Record<string, unknown>),
            topic_id: requireParam(c, 'topicId'),
          }
        : body;
    return c.json(conversations.upsertTopic(requireParam(c, 'id'), payload, c.get('actor')));
  });

  app.patch('/api/projects/:id/conversations/topics/:topicId/status', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      conversations.updateTopicStatus(
        requireParam(c, 'id'),
        requireParam(c, 'topicId'),
        body,
        c.get('actor'),
      ),
    );
  });

  app.delete('/api/projects/:id/conversations/topics/:topicId', requireAuth, (c) => {
    return c.json(
      conversations.deleteTopic(
        requireParam(c, 'id'),
        requireParam(c, 'topicId'),
        c.get('actor'),
      ),
    );
  });

  app.post(
    '/api/projects/:id/conversations/topics/:topicId/convert-ticket',
    requireAuth,
    async (c) => {
      let body: unknown = {};
      const contentType = (c.req.header('content-type') ?? '').toLowerCase();
      if (contentType.includes('application/json')) {
        body = await readJsonBody(c);
      }
      const result = conversations.convertTopicToTicket(
        requireParam(c, 'id'),
        requireParam(c, 'topicId'),
        body,
        c.get('actor'),
      );
      return c.json(result, 201);
    },
  );

  app.post(
    '/api/projects/:id/conversations/topics/:topicId/promote-knowledge',
    requireAuth,
    async (c) => {
      let body: unknown = {};
      const contentType = (c.req.header('content-type') ?? '').toLowerCase();
      if (contentType.includes('application/json')) {
        body = await readJsonBody(c);
      }
      const result = conversations.promoteTopicToKnowledge(
        requireParam(c, 'id'),
        requireParam(c, 'topicId'),
        body,
        c.get('actor'),
      );
      return c.json(result, 201);
    },
  );

  // --- Group Chat Real-Time Split & Independent Conversation Routing (APM-48, project-scoped) ---

  app.get('/api/projects/:id/conversations/topics/:topicId/binding', requireAuth, (c) => {
    return c.json(
      conversations.getTopicChatBinding(
        requireParam(c, 'id'),
        requireParam(c, 'topicId'),
        c.get('actor'),
      ),
    );
  });

  app.put('/api/projects/:id/conversations/topics/:topicId/binding', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      conversations.manageTopicChatBinding(
        requireParam(c, 'id'),
        requireParam(c, 'topicId'),
        body,
        c.get('actor'),
      ),
    );
  });

  app.post('/api/projects/:id/conversations/routes/plan', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const result = conversations.planGroupConversationRoute(
      requireParam(c, 'id'),
      body,
      c.get('actor'),
    );
    const hasCreated = !result.dry_run && !result.idempotent_hit && result.routes.some((r) => !r.idempotent_hit);
    return c.json(result, hasCreated ? 201 : 200);
  });

  app.post('/api/projects/:id/conversations/routes/:routeLogId/result', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(
      conversations.recordConversationRouteResult(
        requireParam(c, 'id'),
        requireParam(c, 'routeLogId'),
        body,
        c.get('actor'),
      ),
    );
  });

  app.get('/api/projects/:id/conversations/routes', requireAuth, (c) => {
    const limitRaw = c.req.query('limit');
    const offsetRaw = c.req.query('offset');
    const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
    const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined;
    if (limit !== undefined && !Number.isInteger(limit)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'limit must be an integer');
    }
    if (offset !== undefined && !Number.isInteger(offset)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'offset must be an integer');
    }
    return c.json(
      conversations.listConversationRoutes(
        requireParam(c, 'id'),
        {
          topic_id: c.req.query('topic_id') ?? undefined,
          source_group_id: c.req.query('source_group_id') ?? undefined,
          source_message_id: c.req.query('source_message_id') ?? undefined,
          scenario: c.req.query('scenario') ?? undefined,
          status: c.req.query('status') ?? undefined,
          target_bot: c.req.query('target_bot') ?? undefined,
          limit,
          offset,
        },
        c.get('actor'),
      ),
    );
  });

  // --- MCP (Bearer token required, 100% backward-compatible) ---
  app.all('/mcp', async (c) => {
    const actor = authenticateBearer(db, c.req.header('authorization'));
    if (!actor) {
      return c.json(
        { error: 'UNAUTHORIZED', message: 'Valid Bearer API token required for /mcp' },
        401,
      );
    }
    return handleMcpRequest(
      c.req.raw,
      service,
      actor,
      testHub,
      workflowPipelines,
      globalSkills,
      conversations,
    );
  });

  app.all('/mcp/*', (c) => {
    return c.json({ error: 'NOT_FOUND', message: `No MCP route for ${c.req.method} ${c.req.path}` }, 404);
  });

  // Unknown API routes return 404 JSON rather than SPA index.html
  app.all('/api', (c) => {
    return c.json({ error: 'NOT_FOUND', message: `No API route for ${c.req.method} ${c.req.path}` }, 404);
  });

  app.all('/api/*', (c) => {
    return c.json({ error: 'NOT_FOUND', message: `No API route for ${c.req.method} ${c.req.path}` }, 404);
  });

  // --- Static Web UI + SPA fallback ---
  // Serves index.html for all unified navigation SPA routes:
  // - Standalone top-level modules: /knowledge, /pipelines, /project-config
  // - Product Workbench: /, /workspace/*, /submissions, /device-test, /users, /tokens, /webhooks,
  //   /tasks/:key, /projects/:projectId/tasks/:key
  // - Test Hub: /test-hub, /test-hub/runs, /test-hub/runs/:testTaskId,
  //   /test-hub/human-queue, /test-hub/suites, /test-hub/suites/:suiteId
  app.get('*', (c) => {
    // Defense-in-depth: never fall back to HTML for /api* or /mcp* paths
    const reqPathRaw = c.req.path;
    if (
      reqPathRaw === '/api' ||
      reqPathRaw.startsWith('/api/') ||
      reqPathRaw === '/mcp' ||
      reqPathRaw.startsWith('/mcp/')
    ) {
      return c.json(
        { error: 'NOT_FOUND', message: `No route for ${c.req.method} ${reqPathRaw}` },
        404,
      );
    }

    const distRoot = path.resolve(config.webDistDir);
    if (!fs.existsSync(distRoot)) {
      return c.json({ error: 'NOT_FOUND', message: 'Web UI build not found' }, 404);
    }

    const reqPath = reqPathRaw === '/' ? '/index.html' : reqPathRaw;
    let decoded = reqPath;
    try {
      decoded = decodeURIComponent(reqPath);
    } catch {
      return c.text('Bad Request', 400);
    }
    const rel = decoded.replace(/^\/+/, '');
    const candidate = path.resolve(distRoot, rel);
    if (
      (candidate === distRoot || candidate.startsWith(`${distRoot}${path.sep}`)) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      const ext = path.extname(candidate).toLowerCase();
      const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
      const bytes = fs.readFileSync(candidate);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { 'Content-Type': mime },
      });
    }

    const indexPath = path.join(distRoot, 'index.html');
    if (fs.existsSync(indexPath)) {
      const html = fs.readFileSync(indexPath);
      return new Response(new Uint8Array(html), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    return c.json({ error: 'NOT_FOUND', message: 'Not found' }, 404);
  });

  return {
    app,
    config,
    db,
    service,
    testHub,
    workflowPipelines,
    globalSkills,
    conversations,
    analytics,
    webhookDispatcher,
    loginRateLimiter,
    close: () => {
      webhookDispatcher.close();
      db.close();
    },
  };
}
