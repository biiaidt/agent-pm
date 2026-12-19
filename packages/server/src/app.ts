import fs from 'node:fs';
import path from 'node:path';
import {
  ArtifactKindSchema,
  LoginSchema,
  type ArtifactKind,
} from '@agent-pm/shared';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  authenticateBearer,
  loadOrCreateSessionSecret,
  signSessionCookie,
  verifyAdminPassword,
  verifySessionCookie,
  type AuthActor,
} from './auth.js';
import { loadConfig, type ServerConfig } from './config.js';
import { bootstrapDefaultTokens, openDatabase, type Db } from './db.js';
import { HttpError, isHttpError } from './errors.js';
import { handleMcpRequest } from './mcp.js';
import { AgentPmService, MAX_ARTIFACT_BYTES } from './service.js';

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

export interface CreateAppOptions extends Partial<ServerConfig> {
  silentBootstrap?: boolean;
}

export interface AppInstance {
  app: Hono<{ Variables: Variables }>;
  config: ServerConfig;
  db: Db;
  service: AgentPmService;
  sessionSecret: Buffer;
  close: () => void;
}

export function createApp(options: CreateAppOptions = {}): AppInstance {
  const { silentBootstrap = false, ...configOverrides } = options;
  const config = loadConfig(configOverrides);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.artifactsDir, { recursive: true });

  const db = openDatabase(config.dbPath);
  const sessionSecret = loadOrCreateSessionSecret(config.dataDir);
  bootstrapDefaultTokens(db, config.dataDir, { silent: silentBootstrap });
  const service = new AgentPmService(db, config.artifactsDir);

  const app = new Hono<{ Variables: Variables }>();

  app.onError((err, c) => {
    if (isHttpError(err)) {
      return c.json(
        {
          error: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
        err.status as 400 | 401 | 403 | 404 | 409 | 413 | 422 | 500,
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
      return verifySessionCookie(cookieVal, sessionSecret);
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
      throw new HttpError(400, 'VALIDATION_ERROR', 'Password is required', {
        issues: parsed.error.issues,
      });
    }
    if (!verifyAdminPassword(parsed.data.password, config.adminPassword)) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid admin password');
    }
    const cookieValue = signSessionCookie(sessionSecret, SESSION_TTL_MS);
    setCookie(c, SESSION_COOKIE_NAME, cookieValue, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.cookieSecure,
      path: '/',
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });
    return c.json({
      ok: true,
      role: 'admin',
      name: 'web-admin',
      project_ids: ['*'],
    });
  });

  app.post('/api/auth/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (c) => {
    const actor = c.get('actor');
    return c.json({
      authenticated: true,
      kind: actor.kind,
      token_id: actor.token_id,
      role: actor.role,
      name: actor.name,
      project_ids: actor.project_ids,
    });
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

  app.get('/api/projects/:id/snapshot', requireAuth, (c) => {
    const capabilities = splitCsv(c.req.query('capabilities'));
    const host = c.req.query('host') || undefined;
    const snapshot = service.getProjectSnapshot(
      requireParam(c, 'id'),
      { capabilities, host },
      c.get('actor'),
    );
    return c.json(snapshot);
  });

  // --- Contexts ---
  app.get('/api/projects/:id/contexts', requireAuth, (c) => {
    const slugs = splitCsv(c.req.query('slugs'));
    const tags = splitCsv(c.req.query('tags'));
    const category = c.req.query('category') || undefined;
    const contexts = service.getContextBlocks(
      requireParam(c, 'id'),
      { slugs, tags, category },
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

  // --- Tasks ---
  app.get('/api/projects/:id/tasks', requireAuth, (c) => {
    const tasks = service.listTasks(
      requireParam(c, 'id'),
      {
        status: c.req.query('status') || undefined,
        human_verification: c.req.query('human_verification') || undefined,
        type: c.req.query('type') || undefined,
        search: c.req.query('search') || undefined,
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

  app.post('/api/runs/:runId/report', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.submitRunReport(requireParam(c, 'runId'), body, c.get('actor')));
  });

  app.post('/api/runs/:runId/audit', requireAuth, async (c) => {
    const body = await readJsonBody(c);
    return c.json(service.submitAuditVerdict(requireParam(c, 'runId'), body, c.get('actor')));
  });

  app.post('/api/runs/:runId/artifacts', requireAuth, async (c) => {
    const runId = requireParam(c, 'runId');
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > MAX_ARTIFACT_BYTES + 1024 * 1024) {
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
      const kindParsed = ArtifactKindSchema.safeParse(body.kind ?? 'other');
      if (!kindParsed.success) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid artifact kind');
      }
      const buffer = Buffer.from(body.content_base64, 'base64');
      const mimeType =
        typeof body.mime_type === 'string' && body.mime_type.trim()
          ? body.mime_type.trim()
          : 'application/octet-stream';
      const artifact = service.saveArtifact(
        runId,
        {
          filename: body.filename.trim(),
          mime_type: mimeType,
          kind: kindParsed.data as ArtifactKind,
          buffer,
        },
        c.get('actor'),
      );
      return c.json({ artifact }, 201);
    }

    throw new HttpError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Upload artifact using multipart/form-data or application/json (content_base64)',
    );
  });

  app.get('/api/artifacts/:id', requireAuth, (c) => {
    const { meta, buffer } = service.readArtifactBuffer(requireParam(c, 'id'), c.get('actor'));
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': meta.mime_type,
        'Content-Length': String(buffer.byteLength),
        'Content-Disposition': `inline; filename="${meta.filename.replace(/"/g, '_')}"`,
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

  // --- MCP (Bearer token required) ---
  app.all('/mcp', async (c) => {
    const actor = authenticateBearer(db, c.req.header('authorization'));
    if (!actor) {
      return c.json(
        { error: 'UNAUTHORIZED', message: 'Valid Bearer API token required for /mcp' },
        401,
      );
    }
    return handleMcpRequest(c.req.raw, service, actor);
  });

  // Unknown API routes return 404 JSON rather than SPA index.html
  app.all('/api/*', (c) => {
    return c.json({ error: 'NOT_FOUND', message: `No API route for ${c.req.method} ${c.req.path}` }, 404);
  });

  // --- Static Web UI + SPA fallback ---
  app.get('*', (c) => {
    const distRoot = path.resolve(config.webDistDir);
    if (!fs.existsSync(distRoot)) {
      return c.json({ error: 'NOT_FOUND', message: 'Web UI build not found' }, 404);
    }

    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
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
    sessionSecret,
    close: () => {
      db.close();
    },
  };
}
