import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { maskWebhookUrl } from '@agent-pm/shared';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import {
  buildProductSectionHref,
  parseAppRoute,
} from '../../web/src/routing.js';
import {
  getProductNavFromRoute,
  reconcileExpandedGroupsOnLeaf,
  resolveActiveNavLeaf,
  resolveParentGroupForLeaf,
  resolveParentGroupForRoute,
} from '../../web/src/navigation.js';

interface ReceivedPing {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

async function startMockReceiver(
  pathname: string,
  handler?: (
    req: http.IncomingMessage,
    body: Record<string, unknown>,
    res: http.ServerResponse,
  ) => void | Promise<void>,
) {
  const received: ReceivedPing[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        parsed = { _raw: raw };
      }
      received.push({
        method: req.method ?? 'POST',
        url: req.url ?? '/',
        headers: req.headers,
        body: parsed,
      });
      if (handler) {
        await handler(req, parsed, res);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, received_event: parsed.event_type }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = `http://127.0.0.1:${addr.port}${pathname}`;

  return {
    url,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function createTestEnv(overrides: Partial<CreateAppOptions> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm39-webhook-ui-'));
  const instance = createApp({
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    artifactsDir: path.join(dir, 'artifacts'),
    adminUsername: 'admin',
    adminPassword: 'test-only-local-fixture',
    silentBootstrap: true,
    ...overrides,
  });
  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const adminToken = /ADMIN \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  const orchestratorToken = /ORCHESTRATOR \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  const workerToken = /WORKER \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  assert.ok(adminToken && orchestratorToken && workerToken);

  return {
    instance,
    app: instance.app,
    db: instance.db,
    adminToken,
    orchestratorToken,
    workerToken,
    cleanup: () => {
      instance.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function reqJson(
  app: ReturnType<typeof createApp>['app'],
  method: string,
  urlPath: string,
  token: string,
  body?: unknown,
) {
  const res = await app.request(`http://localhost${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { _raw: text };
  }
  return { status: res.status, json, rawText: text };
}

describe('APM-39: Webhook Settings UI, URL Masking, Partial Update & Controlled Test Ping', () => {
  it('AC-2: maskWebhookUrl masks Orca Copy URL secrets, credentials, middle tokens, and query strings', () => {
    assert.equal(maskWebhookUrl(null), null);
    assert.equal(maskWebhookUrl('   '), null);

    const orcaUrl =
      'https://hooks.orca.example.com/webhooks/wh_secret_9a8b7c6d5e4f3210?token=supersecret99#frag';
    const maskedOrca = maskWebhookUrl(orcaUrl);
    assert.equal(maskedOrca, 'https://hooks.orca.example.com/webhooks/****3210?...');
    assert.ok(!maskedOrca!.includes('wh_secret'));
    assert.ok(!maskedOrca!.includes('9a8b7c6d'));
    assert.ok(!maskedOrca!.includes('supersecret99'));
    assert.ok(!maskedOrca!.includes('frag'));

    const credUrl = 'https://alice:topsecretpass@api.orca.dev/api/v1/sec_ABCDEF123456/trigger';
    const maskedCred = maskWebhookUrl(credUrl);
    assert.equal(maskedCred, 'https://api.orca.dev/api/v1/****/****');
    assert.ok(!maskedCred!.includes('alice'));
    assert.ok(!maskedCred!.includes('topsecretpass'));
    assert.ok(!maskedCred!.includes('ABCDEF123456'));

    assert.equal(
      maskWebhookUrl('https://orca.example.com/tok_abcdef1234567890'),
      'https://orca.example.com/****7890',
    );
    assert.equal(maskWebhookUrl('https://orca.example.com/'), 'https://orca.example.com');
  });

  it('AC-2: saves masked URLs without plaintext echo, preserves stored URL/token when omitted, and enforces bounds', async () => {
    const projectMock = await startMockReceiver('/webhooks/orca_secret_proj_99887766');
    const env = createTestEnv();

    try {
      const createProj = await reqJson(env.app, 'POST', '/api/projects', env.adminToken, {
        id: 'agentpm',
        key_prefix: 'APM',
        name: 'Agent PM',
      });
      assert.equal(createProj.status, 201);

      // Validation boundaries
      const badTimeoutHigh = await reqJson(
        env.app,
        'PUT',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
        { enabled: true, url: projectMock.url, timeout_ms: 5001 },
      );
      assert.equal(badTimeoutHigh.status, 400);

      const badTimeoutLow = await reqJson(
        env.app,
        'PUT',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
        { enabled: true, url: projectMock.url, timeout_ms: 50 },
      );
      assert.equal(badTimeoutLow.status, 400);

      const badDedupeHigh = await reqJson(
        env.app,
        'PUT',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
        { enabled: true, url: projectMock.url, dedupe_window_ms: 60001 },
      );
      assert.equal(badDedupeHigh.status, 400);

      const badDedupeNeg = await reqJson(
        env.app,
        'PUT',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
        { enabled: true, url: projectMock.url, dedupe_window_ms: -1 },
      );
      assert.equal(badDedupeNeg.status, 400);

      const noUrlEnabled = await reqJson(
        env.app,
        'PUT',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
        { enabled: true, timeout_ms: 3000 },
      );
      assert.equal(noUrlEnabled.status, 400);

      // Save initial project config with secret URL + Bearer token + header
      const secretUrl = `${projectMock.url}?api_key=ultra_secret_query_val`;
      const saved = await reqJson(
        env.app,
        'PUT',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
        {
          enabled: true,
          url: secretUrl,
          token: 'bearer-secret-token-5544',
          headers: { 'X-Orca-Team': 'secret-header-val' },
          timeout_ms: 3500,
          dedupe_window_ms: 12000,
        },
      );
      assert.equal(saved.status, 200);
      assert.equal(saved.json.has_url, true);
      assert.equal(saved.json.has_token, true);
      assert.equal(saved.json.token_preview, '****5544');
      assert.deepEqual(saved.json.header_names, ['X-Orca-Team']);
      assert.ok(String(saved.json.url_masked).includes('****7766'));
      assert.equal(saved.json.url, saved.json.url_masked);
      assert.ok(!saved.rawText.includes('orca_secret_proj_99887766'));
      assert.ok(!saved.rawText.includes('ultra_secret_query_val'));
      assert.ok(!saved.rawText.includes('bearer-secret-token-5544'));
      assert.ok(!saved.rawText.includes('secret-header-val'));

      // GET also strictly masks everything
      const fetched = await reqJson(
        env.app,
        'GET',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
      );
      assert.equal(fetched.status, 200);
      assert.ok(!fetched.rawText.includes('orca_secret_proj_99887766'));
      assert.ok(!fetched.rawText.includes('ultra_secret_query_val'));
      assert.ok(!fetched.rawText.includes('bearer-secret-token-5544'));

      // Update timeout_ms & dedupe_window_ms leaving URL and token empty -> preserves stored URL/token!
      const updated = await reqJson(
        env.app,
        'PUT',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
        {
          enabled: true,
          url: '',
          timeout_ms: 2500,
          dedupe_window_ms: 3000,
        },
      );
      assert.equal(updated.status, 200);
      assert.equal(updated.json.has_url, true);
      assert.equal(updated.json.has_token, true);
      assert.equal(updated.json.timeout_ms, 2500);
      assert.equal(updated.json.dedupe_window_ms, 3000);
      assert.ok(String(updated.json.url_masked).includes('****7766'));

      // Verify preserved URL + token + header still actually work on test ping!
      const ping = await reqJson(
        env.app,
        'POST',
        '/api/projects/agentpm/webhook-config/test',
        env.adminToken,
        {},
      );
      assert.equal(ping.status, 200);
      assert.equal(ping.json.status, 'delivered');
      assert.equal(ping.json.http_status, 200);
      assert.equal(projectMock.received.length, 1);
      assert.equal(
        projectMock.received[0]?.headers.authorization,
        'Bearer bearer-secret-token-5544',
      );
      assert.equal(projectMock.received[0]?.headers['x-orca-team'], 'secret-header-val');
      assert.ok(projectMock.received[0]?.url.includes('api_key=ultra_secret_query_val'));

      // Clear token explicitly
      const clearedToken = await reqJson(
        env.app,
        'PUT',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
        {
          enabled: true,
          clear_token: true,
          clear_headers: true,
        },
      );
      assert.equal(clearedToken.status, 200);
      assert.equal(clearedToken.json.has_url, true);
      assert.equal(clearedToken.json.has_token, false);
      assert.equal(clearedToken.json.token_preview, null);
      assert.deepEqual(clearedToken.json.header_names, []);
    } finally {
      env.cleanup();
      await projectMock.close();
    }
  });

  it('AC-3/AC-4: controlled test-ping endpoints enforce RBAC, respect precedence, handle 200/500/timeout/not_configured, and log to webhook_deliveries', async () => {
    let mode: 'ok' | 'error500' | 'timeout' = 'ok';
    const pendingTimers: NodeJS.Timeout[] = [];
    const globalMock = await startMockReceiver('/hooks/global_secret_11223344', (_req, body, res) => {
      if (mode === 'timeout') {
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200);
            res.end('late');
          }
        }, 2500);
        pendingTimers.push(timer);
        return;
      }
      if (mode === 'error500') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('upstream error echoing bearer secret-tok-778899');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ping_event: body.event_type }));
    });
    const projectMock = await startMockReceiver('/hooks/project_secret_aabbccdd');
    const rogueMock = await startMockReceiver('/hooks/ssrf_attempt');

    const env = createTestEnv();
    try {
      await reqJson(env.app, 'POST', '/api/projects', env.adminToken, {
        id: 'agentpm',
        key_prefix: 'APM',
        name: 'Agent PM',
      });
      await reqJson(env.app, 'POST', '/api/projects', env.adminToken, {
        id: 'uninstaller',
        key_prefix: 'UNI',
        name: 'Uninstaller',
      });

      // RBAC: worker cannot call either test endpoint
      const workerGlobalTest = await reqJson(
        env.app,
        'POST',
        '/api/webhooks/human-execution/test',
        env.workerToken,
        {},
      );
      assert.equal(workerGlobalTest.status, 403);
      const workerProjTest = await reqJson(
        env.app,
        'POST',
        '/api/projects/agentpm/webhook-config/test',
        env.workerToken,
        {},
      );
      assert.equal(workerProjTest.status, 403);

      // Scoped orchestrator token cannot test unauthorized project
      const scopedTok = await reqJson(env.app, 'POST', '/api/tokens', env.adminToken, {
        name: 'agentpm-only-orch',
        role: 'orchestrator',
        project_ids: ['agentpm'],
      });
      assert.equal(scopedTok.status, 201);
      const scopedOrchToken = String(scopedTok.json.token);
      const crossProjTest = await reqJson(
        env.app,
        'POST',
        '/api/projects/uninstaller/webhook-config/test',
        scopedOrchToken,
        {},
      );
      assert.equal(crossProjTest.status, 403);

      // 1. Not configured test ping -> status='not_configured' and logged in deliveries
      const unconfPing = await reqJson(
        env.app,
        'POST',
        '/api/webhooks/human-execution/test',
        env.adminToken,
        { url: rogueMock.url }, // Must be ignored (no SSRF!)
      );
      assert.equal(unconfPing.status, 200);
      assert.equal(unconfPing.json.status, 'not_configured');
      assert.equal(unconfPing.json.source, 'none');
      assert.equal(rogueMock.received.length, 0);

      // 2. Configure global DB -> global & project without override both hit globalMock
      await reqJson(env.app, 'PUT', '/api/webhooks/human-execution/config', env.adminToken, {
        enabled: true,
        url: globalMock.url,
        token: 'secret-tok-778899',
        timeout_ms: 400,
      });

      const globalOk = await reqJson(
        env.app,
        'POST',
        '/api/webhooks/human-execution/test',
        env.adminToken,
        { url: rogueMock.url }, // Ignored!
      );
      assert.equal(globalOk.status, 200);
      assert.equal(globalOk.json.status, 'delivered');
      assert.equal(globalOk.json.http_status, 200);
      assert.equal(globalOk.json.source, 'global_db');
      assert.equal(globalOk.json.scope, 'global');
      assert.equal(globalOk.json.project_id, null);
      assert.ok(typeof globalOk.json.delivery_id === 'string');
      assert.ok(typeof globalOk.json.duration_ms === 'number');
      assert.ok(!globalOk.rawText.includes('global_secret_11223344'));
      assert.ok(!globalOk.rawText.includes('secret-tok-778899'));
      assert.equal(rogueMock.received.length, 0);
      assert.equal(globalMock.received.length, 1);
      assert.equal(globalMock.received[0]?.body.event_type, 'webhook.test_ping');
      assert.equal(globalMock.received[0]?.body.test, true);
      assert.equal(globalMock.received[0]?.body.scope, 'global');

      // Project without override inherits global_db
      const projInherited = await reqJson(
        env.app,
        'POST',
        '/api/projects/agentpm/webhook-config/test',
        scopedOrchToken,
        {},
      );
      assert.equal(projInherited.status, 200);
      assert.equal(projInherited.json.status, 'delivered');
      assert.equal(projInherited.json.source, 'global_db');
      assert.equal(projInherited.json.project_id, 'agentpm');
      assert.equal(globalMock.received.length, 2);
      assert.equal(globalMock.received[1]?.body.project_id, 'agentpm');

      // 3. Configure project override -> hits projectMock ONLY
      await reqJson(env.app, 'PUT', '/api/projects/agentpm/webhook-config', env.adminToken, {
        enabled: true,
        url: projectMock.url,
        timeout_ms: 1500,
      });
      const projOverridePing = await reqJson(
        env.app,
        'POST',
        '/api/projects/agentpm/webhook-config/test',
        env.adminToken,
        {},
      );
      assert.equal(projOverridePing.status, 200);
      assert.equal(projOverridePing.json.status, 'delivered');
      assert.equal(projOverridePing.json.source, 'project_db');
      assert.equal(projectMock.received.length, 1);
      assert.equal(projectMock.received[0]?.body.event_type, 'webhook.test_ping');
      assert.equal(projectMock.received[0]?.body.project_id, 'agentpm');

      // 4. Upstream HTTP 500 -> returns failed + redacts leaked secret token in error
      mode = 'error500';
      const global500 = await reqJson(
        env.app,
        'POST',
        '/api/webhooks/human-execution/test',
        env.adminToken,
        {},
      );
      assert.equal(global500.status, 200);
      assert.equal(global500.json.status, 'failed');
      assert.equal(global500.json.http_status, 500);
      assert.match(String(global500.json.error_message), /HTTP 500/);
      assert.ok(!global500.rawText.includes('secret-tok-778899'));

      // 5. Timeout scenario -> aborts within timeout_ms (~400ms) and records failed
      mode = 'timeout';
      const t0 = Date.now();
      const globalTimeout = await reqJson(
        env.app,
        'POST',
        '/api/webhooks/human-execution/test',
        env.adminToken,
        {},
      );
      const elapsed = Date.now() - t0;
      assert.equal(globalTimeout.status, 200);
      assert.equal(globalTimeout.json.status, 'failed');
      assert.equal(globalTimeout.json.http_status, null);
      assert.match(String(globalTimeout.json.error_message), /timed out|abort/i);
      assert.ok(elapsed < 2000, `Expected short timeout abort (<2000ms), got ${elapsed}ms`);

      // 6. Verify all test pings are recorded in webhook_deliveries with masked URLs
      const allDeliveries = await reqJson(
        env.app,
        'GET',
        '/api/webhooks/human-execution/deliveries?limit=50',
        env.adminToken,
      );
      assert.equal(allDeliveries.status, 200);
      const items = allDeliveries.json.items as Array<Record<string, unknown>>;
      assert.equal(items.length, 6);
      assert.ok(items.every((i) => i.event_type === 'webhook.test_ping'));
      assert.ok(!allDeliveries.rawText.includes('global_secret_11223344'));
      assert.ok(!allDeliveries.rawText.includes('project_secret_aabbccdd'));
      assert.ok(!allDeliveries.rawText.includes('secret-tok-778899'));

      // Filtered by project_id=agentpm returns only the 2 project pings
      const projDeliveries = await reqJson(
        env.app,
        'GET',
        '/api/webhooks/human-execution/deliveries?project_id=agentpm',
        env.adminToken,
      );
      assert.equal(projDeliveries.status, 200);
      assert.equal((projDeliveries.json.items as unknown[]).length, 2);

      // 7. DELETE project override -> reverts project effective source back to global_db
      const delProj = await reqJson(
        env.app,
        'DELETE',
        '/api/projects/agentpm/webhook-config',
        env.adminToken,
      );
      assert.equal(delProj.status, 200);
      assert.equal(delProj.json.deleted, true);
      assert.equal((delProj.json.effective as Record<string, unknown>).source, 'global_db');
    } finally {
      for (const t of pendingTimers) clearTimeout(t);
      env.cleanup();
      await Promise.all([globalMock.close(), projectMock.close(), rogueMock.close()]);
    }
  });

  it('AC-4: migrates legacy NOT NULL webhook_deliveries.project_id cleanly while preserving rows', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm39-mig-'));
    const dbPath = path.join(tmpRoot, 'legacy.sqlite');
    try {
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY, key_prefix TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '', repos_json TEXT NOT NULL DEFAULT '[]',
          redlines_json TEXT NOT NULL DEFAULT '[]', max_concurrency INTEGER NOT NULL DEFAULT 1,
          default_lease_minutes INTEGER NOT NULL DEFAULT 30, max_retries INTEGER NOT NULL DEFAULT 2,
          next_task_seq INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        INSERT INTO projects (id, key_prefix, name, created_at, updated_at)
        VALUES ('agentpm', 'APM', 'Agent PM', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
        CREATE TABLE webhook_deliveries (
          id TEXT PRIMARY KEY,
          event_id TEXT NOT NULL,
          event_key TEXT NOT NULL,
          event_type TEXT NOT NULL,
          project_id TEXT NOT NULL,
          test_task_id TEXT,
          test_run_id TEXT NOT NULL,
          execution_id TEXT NOT NULL,
          case_key TEXT NOT NULL,
          human_stage TEXT NOT NULL,
          target_url TEXT,
          config_source TEXT NOT NULL,
          status TEXT NOT NULL,
          http_status INTEGER,
          duration_ms INTEGER,
          error_message TEXT,
          payload_json TEXT NOT NULL DEFAULT '{}',
          triggered_at TEXT NOT NULL,
          dispatched_at TEXT,
          completed_at TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );
        INSERT INTO webhook_deliveries
          (id, event_id, event_key, event_type, project_id, test_task_id, test_run_id,
           execution_id, case_key, human_stage, target_url, config_source, status,
           http_status, duration_ms, error_message, payload_json, triggered_at,
           dispatched_at, completed_at, created_at)
        VALUES
          ('deliv-legacy-1', 'ev-1', 'ek-1', 'human_execution.started', 'agentpm', NULL, 'run-1',
           'exec-1', 'case-1', 'starting', 'https://hooks.example.com/hooks/****', 'project_db', 'delivered',
           200, 42, NULL, '{}', '2026-01-01T00:00:00.000Z',
           '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      `);
      rawDb.close();

      const migrated = openDatabase(dbPath);
      const cols = migrated
        .prepare('PRAGMA table_info(webhook_deliveries)')
        .all() as Array<{ name: string; notnull: number }>;
      const projCol = cols.find((c) => c.name === 'project_id');
      assert.ok(projCol);
      assert.equal(Number(projCol.notnull), 0);

      // Preserved legacy row
      const legacyRow = migrated
        .prepare('SELECT id, project_id FROM webhook_deliveries WHERE id = ?')
        .get('deliv-legacy-1') as { id: string; project_id: string } | undefined;
      assert.deepEqual({ ...legacyRow }, { id: 'deliv-legacy-1', project_id: 'agentpm' });

      // Allows inserting global delivery with project_id = NULL
      migrated
        .prepare(
          `INSERT INTO webhook_deliveries
            (id, event_id, event_key, event_type, project_id, test_task_id, test_run_id,
             execution_id, case_key, human_stage, target_url, config_source, status,
             http_status, duration_ms, error_message, payload_json, triggered_at,
             dispatched_at, completed_at, created_at)
           VALUES
            ('deliv-global-1', 'ev-2', 'ek-2', 'webhook.test_ping', NULL, NULL, 'test-ping:global',
             'deliv-global-1', 'webhook.test_ping', 'global', 'https://hooks.example.com/hooks/****', 'global_db', 'delivered',
             200, 15, NULL, '{}', '2026-01-01T00:01:00.000Z',
             '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:00.000Z')`,
        )
        .run();
      const globalRow = migrated
        .prepare('SELECT id, project_id FROM webhook_deliveries WHERE id = ?')
        .get('deliv-global-1') as { id: string; project_id: string | null } | undefined;
      assert.deepEqual({ ...globalRow }, { id: 'deliv-global-1', project_id: null });
      migrated.close();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('AC-1: SPA routing & navigation helpers support /webhooks without breaking collapsible group state', () => {
    assert.deepEqual(parseAppRoute('/webhooks'), { workbench: 'product', view: 'webhooks' });
    assert.deepEqual(parseAppRoute('/settings/webhooks'), {
      workbench: 'product',
      view: 'webhooks',
    });
    assert.equal(buildProductSectionHref('webhooks'), '/webhooks');
    assert.equal(getProductNavFromRoute({ workbench: 'product', view: 'webhooks' }), 'webhooks');

    const leaf = resolveActiveNavLeaf({
      workbench: 'product',
      productNav: 'webhooks',
      routeTaskKey: null,
      testHubSection: 'runs',
    });
    assert.equal(leaf, 'webhooks');
    assert.equal(resolveParentGroupForLeaf(leaf), null);
    assert.equal(resolveParentGroupForRoute({ workbench: 'product', view: 'webhooks' }), null);

    const collapsed = { product: false, test_hub: false };
    assert.equal(reconcileExpandedGroupsOnLeaf(collapsed, 'webhooks'), collapsed);
  });
});
