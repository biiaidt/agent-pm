import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { createApp, type CreateAppOptions } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { formatElapsedClock } from '../../web/src/utils.js';

interface ReceivedWebhookRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
  receivedAt: number;
}

async function startMockWebhookServer(
  handler?: (
    req: http.IncomingMessage,
    body: Record<string, unknown>,
    res: http.ServerResponse,
  ) => void | Promise<void>,
) {
  const received: ReceivedWebhookRequest[] = [];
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
        receivedAt: Date.now(),
      });
      if (handler) {
        await handler(req, parsed, res);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = `http://127.0.0.1:${addr.port}/hooks/human`;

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm32-webhook-'));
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
  return { status: res.status, json };
}

async function seedProjectWithHumanExecutions(
  app: ReturnType<typeof createApp>['app'],
  adminToken: string,
  workerToken: string,
  projectId = 'scenevoca',
  keyPrefix = 'SV',
) {
  const projRes = await reqJson(app, 'POST', '/api/projects', adminToken, {
    id: projectId,
    key_prefix: keyPrefix,
    name: `Project ${projectId}`,
  });
  assert.equal(projRes.status, 201);

  const importRes = await reqJson(
    app,
    'POST',
    `/api/projects/${projectId}/test-suites/import`,
    adminToken,
    {
      suites: [
        {
          suite_key: 'human-suite',
          name: 'Human Signoff Suite',
          stages: [
            {
              stage_key: 'stage-human',
              name: 'Human Verification',
              mode: 'parallel',
              cases: [
                {
                  case_key: 'wx-login',
                  title: '微信扫码登录验收',
                  checkpoints: [
                    {
                      checkpoint_key: 'cp-login-qr',
                      title: '扫码完成登录',
                      expected: '扫码后进入首页',
                      execution_mode: 'manual_signoff',
                      required: true,
                    },
                  ],
                },
                {
                  case_key: 'wx-pay',
                  title: '真实支付核验',
                  checkpoints: [
                    {
                      checkpoint_key: 'cp-pay-qr',
                      title: '支付成功并到账',
                      expected: '会员权益生效',
                      execution_mode: 'manual_signoff',
                      required: true,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  );
  assert.equal(importRes.status, 200);

  const runRes = await reqJson(app, 'POST', `/api/projects/${projectId}/test-runs`, adminToken, {
    suite_id: 'human-suite',
    artifact: { version: '2.9.0-rc1', build_number: '901' },
  });
  assert.equal(runRes.status, 201);
  const run = runRes.json.run as { id: string; test_task_id: string };

  const claim1 = await reqJson(
    app,
    'POST',
    `/api/test-runs/${run.test_task_id}/claim`,
    workerToken,
    { agent_name: 'runner-1', host: 'win-vm' },
  );
  assert.equal(claim1.status, 200);
  const exec1Id = (claim1.json.execution as { id: string }).id;

  const claim2 = await reqJson(
    app,
    'POST',
    `/api/test-runs/${run.test_task_id}/claim`,
    workerToken,
    { agent_name: 'runner-2', host: 'win-vm' },
  );
  assert.equal(claim2.status, 200);
  const exec2Id = (claim2.json.execution as { id: string }).id;

  // Pause both in phase-1 awaiting_start
  const pause1 = await reqJson(
    app,
    'POST',
    `/api/test-executions/${exec1Id}/pause-for-human`,
    workerToken,
    {
      checkpoint_key: 'cp-login-qr',
      human_stage: 'awaiting_start',
      human_action_type: 'login',
      operation_guide: '点击开始任务后等待生成实时登录二维码',
      instruction_for_human: '使用测试微信扫码登录',
    },
  );
  assert.equal(pause1.status, 200);

  const pause2 = await reqJson(
    app,
    'POST',
    `/api/test-executions/${exec2Id}/pause-for-human`,
    workerToken,
    {
      checkpoint_key: 'cp-pay-qr',
      human_stage: 'awaiting_start',
      human_action_type: 'payment',
      operation_guide: '点击开始任务后等待生成实时支付二维码',
      instruction_for_human: '使用测试账号完成 0.01 元支付',
    },
  );
  assert.equal(pause2.status, 200);

  return { runId: run.id, testTaskId: run.test_task_id, exec1Id, exec2Id };
}

describe('APM-32: Human Execution Async Webhook Wakeup & Queue Observability', () => {
  it('AC-1/AC-4: asynchronously dispatches standard payloads on start (batch), refresh, and resume with full queue & snapshot observability', async () => {
    const mock = await startMockWebhookServer();
    const env = createTestEnv({
      humanWebhookUrl: mock.url,
      humanWebhookToken: 'wh-secret-token-987654',
      humanWebhookHeaders: { 'X-Webhook-Channel': 'chief-of-staff' },
      humanWebhookTimeoutMs: 4000,
      humanWebhookDedupeWindowMs: 5000,
    });

    try {
      const { runId, testTaskId, exec1Id, exec2Id } = await seedProjectWithHumanExecutions(
        env.app,
        env.adminToken,
        env.workerToken,
      );

      // 1. Batch start -> dispatches one webhook per started execution
      const startRes = await reqJson(
        env.app,
        'POST',
        '/api/test-executions/human/start',
        env.adminToken,
        { execution_ids: [exec1Id, exec2Id] },
      );
      assert.equal(startRes.status, 200);
      assert.equal(startRes.json.started_count, 2);
      const startedItems = startRes.json.items as Array<Record<string, unknown>>;
      assert.equal(startedItems[0]?.webhook_status, 'pending');
      assert.equal(startedItems[0]?.webhook_event_type, 'human_execution.started');
      assert.ok(startedItems[0]?.webhook_dispatched_at);

      await env.instance.webhookDispatcher.flush();
      assert.equal(mock.received.length, 2);

      const startedByExec = new Map(mock.received.map((r) => [String(r.body.execution_id), r]));
      const req1 = startedByExec.get(exec1Id);
      const req2 = startedByExec.get(exec2Id);
      assert.ok(req1 && req2);
      assert.equal(req1.headers.authorization, 'Bearer wh-secret-token-987654');
      assert.equal(req1.headers['x-webhook-channel'], 'chief-of-staff');
      assert.equal(req1.headers['x-agentpm-event'], 'human_execution.started');
      assert.equal(req1.headers['x-agentpm-project-id'], 'scenevoca');
      assert.equal(req1.body.event_type, 'human_execution.started');
      assert.ok(typeof req1.body.event_id === 'string' && req1.body.event_id.length > 10);
      assert.equal(req1.body.project_id, 'scenevoca');
      assert.equal(req1.body.test_task_id, testTaskId);
      assert.equal(req1.body.test_run_id, runId);
      assert.equal(req1.body.execution_id, exec1Id);
      assert.equal(req1.body.case_key, 'wx-login');
      assert.equal(req1.body.human_stage, 'starting');
      assert.equal(req1.body.human_action, 'login');
      assert.equal(req1.body.batch_size, 2);
      assert.ok(typeof req1.body.triggered_at === 'string' && req1.body.triggered_at.endsWith('Z'));

      // Check queue + snapshot observability after delivery completes (AC-4)
      const queueAfterStart = await reqJson(
        env.app,
        'GET',
        '/api/test-hub/human-queue?project_id=scenevoca',
        env.orchestratorToken,
      );
      assert.equal(queueAfterStart.status, 200);
      const qItems = queueAfterStart.json.items as Array<Record<string, unknown>>;
      const qExec1 = qItems.find((i) => i.execution_id === exec1Id);
      assert.ok(qExec1);
      assert.equal(qExec1.human_stage, 'starting');
      assert.ok(qExec1.human_started_at);
      assert.equal(qExec1.webhook_status, 'delivered');
      assert.equal(qExec1.webhook_last_http_status, 200);
      assert.equal(qExec1.webhook_last_error, null);

      const snapRes = await reqJson(
        env.app,
        'GET',
        '/api/projects/scenevoca/snapshot',
        env.orchestratorToken,
      );
      assert.equal(snapRes.status, 200);
      const snapWaiting = snapRes.json.waiting_human_executions as Array<Record<string, unknown>>;
      const snapExec1 = snapWaiting.find((w) => w.execution_id === exec1Id);
      assert.ok(snapExec1);
      assert.equal(snapExec1.human_stage, 'starting');
      assert.equal(snapExec1.webhook_status, 'delivered');
      assert.ok(snapExec1.webhook_dispatched_at);

      // 2. Worker delivers fresh screenshot -> awaiting_action, then human clicks refresh
      const readyRes = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec1Id}/pause-for-human`,
        env.workerToken,
        {
          checkpoint_key: 'cp-login-qr',
          human_stage: 'awaiting_action',
          instruction_for_human: '二维码已就绪，请扫码',
        },
      );
      assert.equal(readyRes.status, 200);

      const refreshRes = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec1Id}/human/refresh`,
        env.adminToken,
        { note: '二维码已过期，请重新生成' },
      );
      assert.equal(refreshRes.status, 200);
      assert.equal(refreshRes.json.human_refresh_count, 1);
      const refreshExec = refreshRes.json.execution as Record<string, unknown>;
      assert.equal(refreshExec.human_stage, 'refresh_requested');
      assert.ok(refreshExec.human_refresh_requested_at);
      assert.equal(refreshExec.webhook_status, 'pending');

      await env.instance.webhookDispatcher.flush();
      assert.equal(mock.received.length, 3);
      const refreshReq = mock.received[2]!;
      assert.equal(refreshReq.body.event_type, 'human_execution.refresh_requested');
      assert.equal(refreshReq.body.execution_id, exec1Id);
      assert.equal(refreshReq.body.human_stage, 'refresh_requested');
      assert.equal(refreshReq.body.refresh_count, 1);
      assert.equal(refreshReq.body.refresh_note, '二维码已过期，请重新生成');

      // Snapshot exposes human_refresh_requested_at & webhook_status for fallback precheck
      const snapAfterRefresh = await reqJson(
        env.app,
        'GET',
        '/api/projects/scenevoca/snapshot',
        env.orchestratorToken,
      );
      const snapRefreshItem = (
        snapAfterRefresh.json.waiting_human_executions as Array<Record<string, unknown>>
      ).find((w) => w.execution_id === exec1Id);
      assert.ok(snapRefreshItem);
      assert.equal(snapRefreshItem.human_stage, 'refresh_requested');
      assert.ok(snapRefreshItem.human_refresh_requested_at);
      assert.equal(snapRefreshItem.webhook_status, 'delivered');

      // 3. Human submits outcome -> resume_test_execution_from_human dispatches human_execution.resumed
      const resumeRes = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec1Id}/resume-from-human`,
        env.adminToken,
        {
          outcome: 'passed',
          human_response_note: '微信扫码登录成功，已进入主界面',
        },
      );
      assert.equal(resumeRes.status, 200);
      await env.instance.webhookDispatcher.flush();
      assert.equal(mock.received.length, 4);
      const resumeReq = mock.received[3]!;
      assert.equal(resumeReq.body.event_type, 'human_execution.resumed');
      assert.equal(resumeReq.body.execution_id, exec1Id);
      assert.equal(resumeReq.body.human_stage, 'resumed');
      assert.equal(resumeReq.body.human_outcome, 'passed');
      assert.equal(resumeReq.body.human_response_note, '微信扫码登录成功，已进入主界面');

      // Verify persistent webhook delivery audit log
      const deliveriesRes = await reqJson(
        env.app,
        'GET',
        `/api/webhooks/human-execution/deliveries?execution_id=${exec1Id}`,
        env.adminToken,
      );
      assert.equal(deliveriesRes.status, 200);
      const deliveries = deliveriesRes.json.items as Array<Record<string, unknown>>;
      assert.equal(deliveries.length, 3);
      assert.deepEqual(
        deliveries.map((d) => d.event_type).sort(),
        [
          'human_execution.refresh_requested',
          'human_execution.resumed',
          'human_execution.started',
        ],
      );
      assert.ok(deliveries.every((d) => d.status === 'delivered' && d.http_status === 200));
    } finally {
      env.cleanup();
      await mock.close();
    }
  });

  it('AC-2: enforces idempotent deduplication within dedupe window and prevents duplicate webhook storms', async () => {
    const mock = await startMockWebhookServer();
    const env = createTestEnv({
      humanWebhookUrl: mock.url,
      humanWebhookDedupeWindowMs: 10_000,
    });

    try {
      const { exec1Id } = await seedProjectWithHumanExecutions(
        env.app,
        env.adminToken,
        env.workerToken,
      );

      // First start dispatches webhook
      const start1 = await reqJson(
        env.app,
        'POST',
        '/api/test-executions/human/start',
        env.adminToken,
        { execution_ids: [exec1Id] },
      );
      assert.equal(start1.status, 200);
      await env.instance.webhookDispatcher.flush();
      assert.equal(mock.received.length, 1);

      // Re-pause back to awaiting_start and start again immediately within 10s dedupe window
      const rePause = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec1Id}/pause-for-human`,
        env.workerToken,
        {
          checkpoint_key: 'cp-login-qr',
          human_stage: 'awaiting_start',
          instruction_for_human: '重新待开始',
        },
      );
      assert.equal(rePause.status, 200);

      const start2 = await reqJson(
        env.app,
        'POST',
        '/api/test-executions/human/start',
        env.adminToken,
        { execution_ids: [exec1Id] },
      );
      assert.equal(start2.status, 200);
      await env.instance.webhookDispatcher.flush();

      // Still only 1 outbound HTTP POST hit the mock server!
      assert.equal(mock.received.length, 1);

      // Second attempt is recorded as deduped in delivery audit log
      const deliveriesRes = await reqJson(
        env.app,
        'GET',
        `/api/webhooks/human-execution/deliveries?execution_id=${exec1Id}`,
        env.adminToken,
      );
      assert.equal(deliveriesRes.status, 200);
      const statuses = (deliveriesRes.json.items as Array<{ status: string }>).map(
        (d) => d.status,
      );
      assert.ok(statuses.includes('delivered'));
      assert.ok(statuses.includes('deduped'));
    } finally {
      env.cleanup();
      await mock.close();
    }
  });

  it('AC-2: never blocks core APIs on webhook timeout, HTTP 500, or unreachable target and records failure diagnostics', async () => {
    let mode: 'timeout' | 'error500' = 'timeout';
    const pendingTimers: NodeJS.Timeout[] = [];
    const mock = await startMockWebhookServer((_req, _body, res) => {
      if (mode === 'timeout') {
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200);
            res.end('too late');
          }
        }, 2500);
        pendingTimers.push(timer);
        return;
      }
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('upstream gateway exploded');
    });

    const env = createTestEnv({
      humanWebhookUrl: mock.url,
      humanWebhookTimeoutMs: 250,
      humanWebhookDedupeWindowMs: 0,
    });

    try {
      const { exec1Id } = await seedProjectWithHumanExecutions(
        env.app,
        env.adminToken,
        env.workerToken,
      );

      // 1. Timeout scenario: start API must return fast (< 150ms) and commit DB state
      const t0 = Date.now();
      const startRes = await reqJson(
        env.app,
        'POST',
        '/api/test-executions/human/start',
        env.adminToken,
        { execution_ids: [exec1Id] },
      );
      const apiElapsedMs = Date.now() - t0;
      assert.equal(startRes.status, 200);
      assert.ok(apiElapsedMs < 200, `Expected non-blocking API (<200ms), got ${apiElapsedMs}ms`);

      await env.instance.webhookDispatcher.flush();
      const afterTimeout = await reqJson(
        env.app,
        'GET',
        `/api/test-executions/${exec1Id}`,
        env.adminToken,
      );
      assert.equal(afterTimeout.status, 200);
      const execAfterTimeout = afterTimeout.json.execution as Record<string, unknown>;
      assert.equal(execAfterTimeout.human_stage, 'starting');
      assert.equal(execAfterTimeout.webhook_status, 'failed');
      assert.match(String(execAfterTimeout.webhook_last_error ?? ''), /timed out|abort/i);

      // 2. HTTP 500 scenario on refresh
      mode = 'error500';
      await reqJson(env.app, 'POST', `/api/test-executions/${exec1Id}/pause-for-human`, env.workerToken, {
        checkpoint_key: 'cp-login-qr',
        human_stage: 'awaiting_action',
        instruction_for_human: 'ready for refresh',
      });
      const refreshRes = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec1Id}/human/refresh`,
        env.adminToken,
        { note: 'trigger 500' },
      );
      assert.equal(refreshRes.status, 200);
      await env.instance.webhookDispatcher.flush();

      const after500 = await reqJson(
        env.app,
        'GET',
        `/api/test-executions/${exec1Id}`,
        env.adminToken,
      );
      const execAfter500 = after500.json.execution as Record<string, unknown>;
      assert.equal(execAfter500.human_stage, 'refresh_requested');
      assert.equal(execAfter500.webhook_status, 'failed');
      assert.equal(execAfter500.webhook_last_http_status, 500);
      assert.match(String(execAfter500.webhook_last_error ?? ''), /500/);

      // 3. Unreachable port scenario on resume
      const putUnreachable = await reqJson(
        env.app,
        'PUT',
        '/api/webhooks/human-execution/config',
        env.adminToken,
        {
          enabled: true,
          url: 'http://127.0.0.1:1/unreachable',
          timeout_ms: 400,
        },
      );
      assert.equal(putUnreachable.status, 200);

      const resumeRes = await reqJson(
        env.app,
        'POST',
        `/api/test-executions/${exec1Id}/resume-from-human`,
        env.adminToken,
        { outcome: 'passed', human_response_note: '完成操作' },
      );
      assert.equal(resumeRes.status, 200);
      await env.instance.webhookDispatcher.flush();

      const afterResume = await reqJson(
        env.app,
        'GET',
        `/api/test-executions/${exec1Id}`,
        env.adminToken,
      );
      const execAfterResume = afterResume.json.execution as Record<string, unknown>;
      assert.equal(execAfterResume.status, 'running');
      assert.equal(execAfterResume.human_resumed, true);
      assert.equal(execAfterResume.webhook_status, 'failed');
      assert.ok(String(execAfterResume.webhook_last_error ?? '').length > 0);
    } finally {
      for (const t of pendingTimers) clearTimeout(t);
      env.cleanup();
      await mock.close();
    }
  });

  it('AC-2: supports env -> global DB -> project DB config precedence, masks secrets, and enforces RBAC', async () => {
    const envMock = await startMockWebhookServer();
    const globalMock = await startMockWebhookServer();
    const projectMock = await startMockWebhookServer();
    const env = createTestEnv({
      humanWebhookUrl: envMock.url,
      humanWebhookToken: 'env-super-secret-1111',
      humanWebhookHeaders: { 'X-Env-Key': 'env-secret-header' },
      humanWebhookDedupeWindowMs: 0,
    });

    try {
      const sv = await seedProjectWithHumanExecutions(
        env.app,
        env.adminToken,
        env.workerToken,
        'scenevoca',
        'SV',
      );
      const uni = await seedProjectWithHumanExecutions(
        env.app,
        env.adminToken,
        env.workerToken,
        'uninstaller',
        'UNI',
      );

      // Worker role is forbidden from reading/writing webhook config or deliveries
      const workerGet = await reqJson(
        env.app,
        'GET',
        '/api/webhooks/human-execution/config',
        env.workerToken,
      );
      assert.equal(workerGet.status, 403);
      const workerDeliv = await reqJson(
        env.app,
        'GET',
        '/api/webhooks/human-execution/deliveries',
        env.workerToken,
      );
      assert.equal(workerDeliv.status, 403);

      // Validation rejects invalid URL and timeout > 5000
      const badUrl = await reqJson(
        env.app,
        'PUT',
        '/api/webhooks/human-execution/config',
        env.adminToken,
        { enabled: true, url: 'javascript:alert(1)' },
      );
      assert.equal(badUrl.status, 400);
      const badTimeout = await reqJson(
        env.app,
        'PUT',
        '/api/webhooks/human-execution/config',
        env.adminToken,
        { enabled: true, url: globalMock.url, timeout_ms: 9000 },
      );
      assert.equal(badTimeout.status, 400);

      // Initial GET config masks env token and header values completely
      const initCfg = await reqJson(
        env.app,
        'GET',
        '/api/webhooks/human-execution/config',
        env.adminToken,
      );
      assert.equal(initCfg.status, 200);
      const cfgRaw = JSON.stringify(initCfg.json);
      assert.ok(!cfgRaw.includes('env-super-secret-1111'), 'plaintext token must never leak');
      assert.ok(!cfgRaw.includes('env-secret-header'), 'plaintext header value must never leak');
      const effInit = initCfg.json.effective as Record<string, unknown>;
      assert.equal(effInit.source, 'env');
      assert.equal(effInit.has_token, true);
      assert.equal(effInit.token_preview, '****1111');
      assert.deepEqual(effInit.header_names, ['X-Env-Key']);

      // Set global DB override + project DB override ONLY for scenevoca
      const setGlobal = await reqJson(
        env.app,
        'PUT',
        '/api/webhooks/human-execution/config',
        env.adminToken,
        {
          enabled: true,
          url: globalMock.url,
          token: 'global-secret-2222',
          headers: { 'X-Scope': 'global-val' },
          timeout_ms: 3000,
        },
      );
      assert.equal(setGlobal.status, 200);
      assert.equal(setGlobal.json.token_preview, '****2222');
      assert.ok(!JSON.stringify(setGlobal.json).includes('global-secret-2222'));

      const setProj = await reqJson(
        env.app,
        'PUT',
        '/api/projects/scenevoca/webhook-config',
        env.adminToken,
        {
          enabled: true,
          url: projectMock.url,
          token: 'proj-secret-3333',
          headers: { 'X-Scope': 'scenevoca-only' },
        },
      );
      assert.equal(setProj.status, 200);
      assert.equal(setProj.json.source, 'project_db');
      assert.equal(setProj.json.token_preview, '****3333');

      // Trigger start on scenevoca -> hits projectMock ONLY
      await reqJson(env.app, 'POST', '/api/test-executions/human/start', env.adminToken, {
        execution_ids: [sv.exec1Id],
      });
      // Trigger start on uninstaller -> hits globalMock ONLY (strict project isolation!)
      await reqJson(env.app, 'POST', '/api/test-executions/human/start', env.adminToken, {
        execution_ids: [uni.exec1Id],
      });
      await env.instance.webhookDispatcher.flush();

      assert.equal(projectMock.received.length, 1);
      assert.equal(projectMock.received[0]?.body.project_id, 'scenevoca');
      assert.equal(projectMock.received[0]?.headers.authorization, 'Bearer proj-secret-3333');

      assert.equal(globalMock.received.length, 1);
      assert.equal(globalMock.received[0]?.body.project_id, 'uninstaller');
      assert.equal(globalMock.received[0]?.headers.authorization, 'Bearer global-secret-2222');
      assert.equal(envMock.received.length, 0);

      // Delete both DB overrides -> reverts cleanly to envMock
      const delProj = await reqJson(
        env.app,
        'DELETE',
        '/api/projects/scenevoca/webhook-config',
        env.adminToken,
      );
      assert.equal(delProj.status, 200);
      assert.equal(delProj.json.deleted, true);

      const delGlobal = await reqJson(
        env.app,
        'DELETE',
        '/api/webhooks/human-execution/config',
        env.adminToken,
      );
      assert.equal(delGlobal.status, 200);
      assert.equal((delGlobal.json.effective as Record<string, unknown>).source, 'env');

      await reqJson(env.app, 'POST', '/api/test-executions/human/start', env.adminToken, {
        execution_ids: [sv.exec2Id],
      });
      await env.instance.webhookDispatcher.flush();
      assert.equal(envMock.received.length, 1);
      assert.equal(envMock.received[0]?.body.execution_id, sv.exec2Id);
    } finally {
      env.cleanup();
      await Promise.all([envMock.close(), globalMock.close(), projectMock.close()]);
    }
  });

  it('AC-1/AC-5: upgrades legacy DB additively, records not_configured cleanly, and formats elapsed clock MM:SS', async () => {
    // 1. Additive migration on legacy schema missing APM-32 columns
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm32-migrate-'));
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
        CREATE TABLE test_executions (
          id TEXT PRIMARY KEY, run_id TEXT NOT NULL, project_id TEXT NOT NULL,
          stage_key TEXT NOT NULL, stage_order INTEGER NOT NULL, case_key TEXT NOT NULL,
          case_order INTEGER NOT NULL, title TEXT NOT NULL, snapshot_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'pending', inherited INTEGER NOT NULL DEFAULT 0,
          inherited_from_execution_id TEXT, attempt INTEGER NOT NULL DEFAULT 0,
          agent_name TEXT, host TEXT, phase_note TEXT, lease_minutes INTEGER NOT NULL DEFAULT 30,
          lease_expires_at TEXT, last_heartbeat_at TEXT, claimed_at TEXT, finished_at TEXT,
          result TEXT, summary TEXT, error_detail TEXT, metrics_json TEXT,
          artifact_ids_json TEXT NOT NULL DEFAULT '[]', skip_reason TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
      `);
      rawDb.close();

      const upgraded = openDatabase(dbPath);
      const cols = (
        upgraded.prepare('PRAGMA table_info(test_executions)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      for (const col of [
        'human_refresh_requested_at',
        'webhook_status',
        'webhook_event_type',
        'webhook_event_id',
        'webhook_dispatched_at',
        'webhook_last_http_status',
        'webhook_last_error',
      ]) {
        assert.ok(cols.includes(col), `missing upgraded column ${col}`);
      }
      const tables = (
        upgraded
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all() as Array<{ name: string }>
      ).map((t) => t.name);
      assert.ok(tables.includes('webhook_configs'));
      assert.ok(tables.includes('webhook_deliveries'));
      upgraded.close();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    // 2. When no webhook is configured, start still succeeds and surfaces webhook_status='not_configured'
    const env = createTestEnv({ humanWebhookUrl: null });
    try {
      const { exec1Id } = await seedProjectWithHumanExecutions(
        env.app,
        env.adminToken,
        env.workerToken,
      );
      const startRes = await reqJson(
        env.app,
        'POST',
        '/api/test-executions/human/start',
        env.adminToken,
        { execution_ids: [exec1Id] },
      );
      assert.equal(startRes.status, 200);
      assert.equal(
        (startRes.json.items as Array<Record<string, unknown>>)[0]?.webhook_status,
        'not_configured',
      );
    } finally {
      env.cleanup();
    }

    // 3. Frontend live clock formatter unit checks
    const base = Date.parse('2026-12-26T06:00:00.000Z');
    assert.equal(formatElapsedClock(null, base), '00:00');
    assert.equal(formatElapsedClock('2026-12-26T06:00:05.000Z', base), '00:00'); // future clock skew clamped
    assert.equal(formatElapsedClock('2026-12-26T06:00:00.000Z', base + 12_400), '00:12');
    assert.equal(formatElapsedClock('2026-12-26T06:00:00.000Z', base + 65_000), '01:05');
    assert.equal(formatElapsedClock('2026-12-26T06:00:00.000Z', base + 3_723_000), '01:02:03');
  });
});
