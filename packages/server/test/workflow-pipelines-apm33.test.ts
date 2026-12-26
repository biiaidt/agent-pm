import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp, type AppInstance } from '../src/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

// Import the 0-Token cross-project poller recovery core directly for AC-5 tests
const pollerCore = await import(path.join(REPO_ROOT, 'scripts', 'poller-recovery-core.mjs'));

interface TestEnv {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  memberToken: string;
}

function makeTempEnv(): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm33-pipelines-'));
  const instance = createApp({
    dataDir: dir,
    adminPassword: 'test-only-local-fixture',
    silentBootstrap: true,
    webDistDir: path.join(dir, 'no-web-dist'),
  });

  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const m = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(m, `Missing bootstrap token for ${label}`);
    return m[1];
  };

  const adminToken = extract('ADMIN');
  const orchestratorToken = extract('ORCHESTRATOR');
  const workerToken = extract('WORKER');

  // Create a member-role user via session cookie or API token? API tokens support admin/orchestrator/worker;
  // we'll test member role via cookie session in RBAC test as well.
  return {
    dir,
    instance,
    adminToken,
    orchestratorToken,
    workerToken,
    memberToken: '',
  };
}

async function reqJson(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
  } = {},
): Promise<{ status: number; data: Record<string, any> }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await instance.app.request(urlPath, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const text = await res.text();
  return {
    status: res.status,
    data: text ? (JSON.parse(text) as Record<string, any>) : {},
  };
}

async function mcpCall(
  instance: AppInstance,
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await instance.app.request('/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  assert.equal(res.status, 200);
  const rpc = (await res.json()) as Record<string, any>;
  const text = rpc.result?.content?.[0]?.text ?? '{}';
  return {
    isError: Boolean(rpc.result?.isError),
    payload: JSON.parse(text) as Record<string, any>,
  };
}

async function startMockWebhookServer() {
  const received: Array<{ headers: http.IncomingHttpHeaders; body: Record<string, any> }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      received.push({
        headers: req.headers,
        body: raw ? (JSON.parse(raw) as Record<string, any>) : {},
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return {
    url: `http://127.0.0.1:${addr.port}/hooks/pipeline`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const RELEASE_STEPS = [
  { step_key: 'merge', title: '合流主干', stage_type: 'merge' },
  { step_key: 'build', title: 'CI 出包', stage_type: 'build', stall_timeout_seconds: 60 },
  { step_key: 'verify_sign', title: '验签与校验', stage_type: 'verify' },
  { step_key: 'test_hub', title: 'Test Hub 整包回归', stage_type: 'test_hub' },
  { step_key: 'human_signoff', title: '人工签收', stage_type: 'human_signoff' },
  { step_key: 'release', title: '正式发布结单', stage_type: 'release' },
];

describe('APM-33: Workflow Pipelines & Cross-Project Recovery Control Plane', () => {
  let env: TestEnv;

  before(async () => {
    env = makeTempEnv();
    for (const [id, prefix] of [
      ['agentpm', 'APM'],
      ['uninstaller', 'UNINST'],
      ['scenevoca', 'SV'],
    ] as const) {
      const res = await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        token: env.adminToken,
        body: { id, key_prefix: prefix, name: `Project ${id}` },
      });
      assert.equal(res.status, 201);
    }
  });

  after(() => {
    env.instance.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  });

  it('1. multi-stage lifecycle, external metadata receipts, idempotency dedupe & 409 conflict', async () => {
    const create1 = await reqJson(env.instance, '/api/projects/uninstaller/pipelines', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        name: 'Uninstaller v2.4 Build #93 发版流水线',
        pipeline_type: 'release',
        idempotency_key: 'uninst-release-b93',
        steps: RELEASE_STEPS,
        external_refs: {
          branch: 'main',
          commit: '0b2ecc7',
          build_number: '93',
          linked_task_keys: ['UNINST-216'],
        },
        stall_timeout_seconds: 120,
        max_retries: 2,
      },
    });
    assert.equal(create1.status, 201);
    assert.equal(create1.data.deduplicated, false);
    assert.equal(create1.data.pipeline.pipeline_key, 'WP-UNINST-1');
    assert.equal(create1.data.pipeline.status, 'running');
    assert.equal(create1.data.pipeline.current_step_key, 'merge');
    assert.equal(create1.data.steps.length, 6);
    assert.equal(create1.data.steps[0].status, 'running');
    assert.deepEqual(create1.data.pipeline.linked_task_keys, ['UNINST-216']);

    // Idempotent replay (default on_duplicate='return_existing') -> HTTP 200, deduplicated=true, no new seq
    const createReplay = await reqJson(env.instance, '/api/projects/uninstaller/pipelines', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        name: 'Uninstaller v2.4 Build #93 发版流水线',
        idempotency_key: 'uninst-release-b93',
        steps: RELEASE_STEPS,
      },
    });
    assert.equal(createReplay.status, 200);
    assert.equal(createReplay.data.deduplicated, true);
    assert.equal(createReplay.data.pipeline.id, create1.data.pipeline.id);
    assert.equal(createReplay.data.pipeline.pipeline_key, 'WP-UNINST-1');

    // Explicit conflict mode -> HTTP 409 PIPELINE_IDEMPOTENCY_CONFLICT with existing_pipeline
    const createConflict = await reqJson(env.instance, '/api/projects/uninstaller/pipelines', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        name: 'Duplicate attempt',
        idempotency_key: 'uninst-release-b93',
        on_duplicate: 'conflict',
        steps: RELEASE_STEPS,
      },
    });
    assert.equal(createConflict.status, 409);
    assert.equal(createConflict.data.error, 'PIPELINE_IDEMPOTENCY_CONFLICT');
    assert.equal(createConflict.data.existing_pipeline.pipeline_key, 'WP-UNINST-1');

    // Advance merge -> complete & auto_start_next (build waiting_external)
    const adv1 = await reqJson(env.instance, '/api/pipelines/WP-UNINST-1/advance', {
      method: 'POST',
      token: env.workerToken,
      body: {
        step_key: 'merge',
        action: 'complete',
        auto_start_next: true,
        next_step_status: 'waiting_external',
        result_summary: 'Merged PR #93 cleanly into main.',
        external_refs: { commit: 'abc9301' },
      },
    });
    assert.equal(adv1.status, 200);
    assert.equal(adv1.data.pipeline.status, 'waiting_external');
    assert.equal(adv1.data.pipeline.current_step_key, 'build');
    assert.equal(adv1.data.pipeline.steps_completed, 1);

    // Heartbeat with build artifact receipt
    const hb = await reqJson(env.instance, '/api/pipelines/WP-UNINST-1/heartbeat', {
      method: 'POST',
      token: env.workerToken,
      body: {
        step_key: 'build',
        note: 'CI artifact uploaded, awaiting signature check',
        external_refs: {
          build_number: '93',
          version: '2.4.0',
          test_task_id: 'TR-UNINST-12',
          worker_dispatch_id: 'ctx_build_93',
        },
        linked_task_keys: ['UNINST-217'],
      },
    });
    assert.equal(hb.status, 200);
    assert.equal(hb.data.pipeline.external_refs.test_task_id, 'TR-UNINST-12');
    assert.deepEqual(hb.data.pipeline.linked_task_keys, ['UNINST-216', 'UNINST-217']);

    // Complete build WITHOUT auto_start_next -> authoritative upstream_completed_next_untriggered!
    const adv2 = await reqJson(env.instance, '/api/pipelines/WP-UNINST-1/advance', {
      method: 'POST',
      token: env.workerToken,
      body: {
        step_key: 'build',
        action: 'complete',
        auto_start_next: false,
        result_summary: 'Build #93 finished and uploaded.',
      },
    });
    assert.equal(adv2.status, 200);
    assert.equal(adv2.data.pipeline.status, 'stalled');
    assert.equal(adv2.data.pipeline.is_stalled, true);
    assert.equal(adv2.data.pipeline.is_actionable, true);
    assert.equal(adv2.data.pipeline.attention_reason, 'upstream_completed_next_untriggered');
    assert.equal(adv2.data.pipeline.recovery_action, 'trigger_next_step');
    assert.equal(adv2.data.pipeline.target_step_key, 'verify_sign');

    // Recover pipeline -> triggers verify_sign cleanly
    const rec = await reqJson(env.instance, '/api/pipelines/WP-UNINST-1/recover', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        note: 'Auto-recovered verify_sign after Build #93 completion',
        worker_dispatch_id: 'ctx_verify_93',
      },
    });
    assert.equal(rec.status, 200);
    assert.equal(rec.data.pipeline.status, 'running');
    assert.equal(rec.data.pipeline.is_stalled, false);
    assert.equal(rec.data.pipeline.is_actionable, false);
    assert.equal(rec.data.pipeline.current_step_key, 'verify_sign');
    assert.equal(rec.data.pipeline.claimed_dispatch_id, 'ctx_verify_93');

    // Complete remaining steps to reach completed terminal state
    for (const k of ['verify_sign', 'test_hub', 'human_signoff', 'release']) {
      const r = await reqJson(env.instance, '/api/pipelines/WP-UNINST-1/advance', {
        method: 'POST',
        token: env.workerToken,
        body: { step_key: k, action: 'complete', auto_start_next: true },
      });
      assert.equal(r.status, 200);
    }
    const finalDetail = await reqJson(env.instance, '/api/pipelines/WP-UNINST-1', {
      token: env.orchestratorToken,
    });
    assert.equal(finalDetail.data.pipeline.status, 'completed');
    assert.equal(finalDetail.data.pipeline.steps_completed, 6);
    assert.ok(finalDetail.data.pipeline.completed_at);

    // Further mutation on completed pipeline rejected with 409 PIPELINE_ALREADY_TERMINAL
    const postTerminal = await reqJson(env.instance, '/api/pipelines/WP-UNINST-1/cancel', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { reason: 'too late' },
    });
    assert.equal(postTerminal.status, 409);
    assert.equal(postTerminal.data.error, 'PIPELINE_ALREADY_TERMINAL');
  });

  it('2. heartbeat timeout stall detection, retry limit circuit breaker, APM-32 webhook wakeup & compact APM-18 snapshot', async () => {
    const webhookServer = await startMockWebhookServer();
    try {
      // Configure project webhook via APM-32 endpoint
      const cfgRes = await reqJson(env.instance, '/api/projects/agentpm/webhook-config', {
        method: 'PUT',
        token: env.adminToken,
        body: {
          enabled: true,
          url: webhookServer.url,
          token: 'test-webhook-secret-token',
          timeout_ms: 3000,
          dedupe_window_ms: 0,
        },
      });
      assert.equal(cfgRes.status, 200);

      // Create pipeline with short stall_timeout_seconds = 30 and max_retries = 2
      const created = await reqJson(env.instance, '/api/projects/agentpm/pipelines', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          name: 'AgentPM 发版自举验证流水线',
          idempotency_key: 'apm-self-check-1',
          steps: [
            { step_key: 'build', title: '构建与单测', stage_type: 'build', stall_timeout_seconds: 30 },
            { step_key: 'e2e', title: 'Playwright 验收', stage_type: 'test_hub', stall_timeout_seconds: 30 },
          ],
          external_refs: { build_number: '101', linked_task_keys: ['APM-33'] },
          stall_timeout_seconds: 30,
          max_retries: 2,
          recovery_hint: 'Check isolated server logs and resume build step.',
        },
      });
      assert.equal(created.status, 201);
      const pipeId = created.data.pipeline.id as string;
      const pipeKey = created.data.pipeline.pipeline_key as string;

      // Simulate heartbeat aged 120s in the past (exceeding stall_timeout_seconds=30)
      const oldIso = new Date(Date.now() - 120_000).toISOString();
      env.instance.db
        .prepare('UPDATE workflow_pipelines SET heartbeat_at = ?, updated_at = ? WHERE id = ?')
        .run(oldIso, oldIso, pipeId);
      env.instance.db
        .prepare('UPDATE workflow_steps SET heartbeat_at = ?, started_at = ?, updated_at = ? WHERE pipeline_id = ? AND step_key = ?')
        .run(oldIso, oldIso, oldIso, pipeId, 'build');

      // Snapshot must authoritatively detect stall, keep compact payload, and dispatch APM-32 webhook!
      const snapRes = await reqJson(env.instance, '/api/projects/agentpm/snapshot', {
        token: env.orchestratorToken,
      });
      assert.equal(snapRes.status, 200);
      assert.equal(snapRes.data.active_pipelines.length, 1);
      assert.equal(snapRes.data.stalled_pipelines.length, 1);
      assert.equal(snapRes.data.actionable_pipelines.length, 1);
      assert.equal(snapRes.data.pipeline_counts.stalled, 1);
      assert.equal(snapRes.data.pipeline_counts.actionable, 1);

      const snapPipe = snapRes.data.stalled_pipelines[0];
      assert.equal(snapPipe.pipeline_key, pipeKey);
      assert.equal(snapPipe.status, 'stalled');
      assert.equal(snapPipe.attention_reason, 'step_heartbeat_timeout');
      assert.equal(snapPipe.recovery_action, 'resume_stalled_step');
      assert.equal(snapPipe.target_step_key, 'build');
      assert.ok(snapPipe.stalled_for_seconds >= 80);
      // APM-18 strict compactness: snapshot pipeline entry has NO events / steps / large logs
      assert.equal('events' in snapPipe, false);
      assert.equal('steps' in snapPipe, false);
      assert.ok(JSON.stringify(snapPipe).length < 1000);

      await env.instance.webhookDispatcher.flush();
      assert.ok(
        webhookServer.received.some((r) => r.body.event_type === 'workflow_pipeline.stalled'),
        'Expected workflow_pipeline.stalled webhook delivery',
      );

      // Trigger first failure (retry_count -> 1 < max_retries 2 -> retryable!)
      const fail1 = await reqJson(env.instance, `/api/pipelines/${pipeKey}/fail`, {
        method: 'POST',
        token: env.workerToken,
        body: {
          step_key: 'build',
          error: 'Transient network timeout downloading artifact',
          retryable: true,
        },
      });
      assert.equal(fail1.status, 200);
      assert.equal(fail1.data.pipeline.status, 'failed');
      assert.equal(fail1.data.pipeline.retry_count, 1);
      assert.equal(fail1.data.pipeline.needs_human_attention, false);
      assert.equal(fail1.data.pipeline.attention_reason, 'step_failed_retryable');
      assert.equal(fail1.data.pipeline.recovery_action, 'retry_failed_step');

      // Recover retry #1 -> running
      const rec1 = await reqJson(env.instance, `/api/pipelines/${pipeKey}/recover`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { note: 'Retrying after transient timeout' },
      });
      assert.equal(rec1.status, 200);
      assert.equal(rec1.data.pipeline.status, 'running');

      // Trigger second failure (retry_count -> 2 >= max_retries 2 -> automatic circuit break!)
      const fail2 = await reqJson(env.instance, `/api/pipelines/${pipeKey}/fail`, {
        method: 'POST',
        token: env.workerToken,
        body: {
          step_key: 'build',
          error: 'Persistent code signing failure',
          retryable: true,
        },
      });
      assert.equal(fail2.status, 200);
      assert.equal(fail2.data.pipeline.retry_count, 2);
      assert.equal(fail2.data.pipeline.needs_human_attention, true);
      assert.equal(fail2.data.pipeline.attention_reason, 'retry_limit_exceeded');
      assert.equal(fail2.data.pipeline.recovery_action, 'escalate_human');

      await env.instance.webhookDispatcher.flush();
      assert.ok(
        webhookServer.received.some(
          (r) => r.body.event_type === 'workflow_pipeline.circuit_broken',
        ),
        'Expected workflow_pipeline.circuit_broken webhook delivery',
      );

      // Automated recover without reset_retries=true MUST be rejected with 409 PIPELINE_CIRCUIT_BROKEN
      const blockedRec = await reqJson(env.instance, `/api/pipelines/${pipeKey}/recover`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { note: 'Blind auto retry attempt' },
      });
      assert.equal(blockedRec.status, 409);
      assert.equal(blockedRec.data.error, 'PIPELINE_CIRCUIT_BROKEN');

      // Human/orchestrator explicit override with reset_retries=true succeeds!
      const overrideRec = await reqJson(env.instance, `/api/pipelines/${pipeKey}/recover`, {
        method: 'POST',
        token: env.adminToken,
        body: { reset_retries: true, note: 'Signing cert renewed; manual resume' },
      });
      assert.equal(overrideRec.status, 200);
      assert.equal(overrideRec.data.pipeline.status, 'running');
      assert.equal(overrideRec.data.pipeline.retry_count, 0);
      assert.equal(overrideRec.data.pipeline.needs_human_attention, false);

      await env.instance.webhookDispatcher.flush();
      assert.ok(
        webhookServer.received.some(
          (r) => r.body.event_type === 'workflow_pipeline.recovery_requested',
        ),
        'Expected workflow_pipeline.recovery_requested webhook delivery',
      );
    } finally {
      await webhookServer.close();
    }
  });

  it('3. RBAC isolation, 422 recursive secret leak rejection, redactBody scrubbing & MCP end-to-end', async () => {
    // Worker forbidden from creating pipeline (both REST & MCP)
    const workerCreateRest = await reqJson(env.instance, '/api/projects/scenevoca/pipelines', {
      method: 'POST',
      token: env.workerToken,
      body: { name: 'Forbidden', steps: [{ step_key: 's1', title: 'S1' }] },
    });
    assert.equal(workerCreateRest.status, 403);

    const workerCreateMcp = await mcpCall(env.instance, env.workerToken, 'create_workflow_pipeline', {
      project_id: 'scenevoca',
      name: 'Forbidden MCP',
      steps: [{ step_key: 's1', title: 'S1' }],
    });
    assert.equal(workerCreateMcp.isError, true);
    assert.equal(workerCreateMcp.payload.error, 'FORBIDDEN');

    // 422 recursive secret leak rejection (nested in external_refs.extra & recovery_hint)
    const secretLeak = await reqJson(env.instance, '/api/projects/scenevoca/pipelines', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        name: 'Leaked Secret Pipeline',
        steps: [{ step_key: 's1', title: 'S1' }],
        external_refs: {
          extra: {
            leaked: `Bearer ${env.orchestratorToken}`,
          },
        },
      },
    });
    assert.equal(secretLeak.status, 422);
    assert.equal(secretLeak.data.error, 'SECRET_LEAK_DETECTED');

    // Create via MCP with host path in recovery_hint -> succeeds with redactBody scrubbing!
    const createdMcp = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'create_workflow_pipeline',
      {
        project_id: 'scenevoca',
        name: 'SceneVoca MCP Pipeline',
        idempotency_key: 'sv-mcp-1',
        steps: [
          { step_key: 'build', title: '构建', stage_type: 'build' },
          { step_key: 'qa', title: '测试', stage_type: 'test_hub' },
        ],
        recovery_hint: 'Check log under /Users/alice/private/build.log',
      },
    );
    assert.equal(createdMcp.isError, false);
    const svKey = createdMcp.payload.pipeline.pipeline_key as string;
    assert.equal(svKey, 'WP-SV-1');
    assert.ok(createdMcp.payload.pipeline.recovery_hint.includes('[redacted-path]'));
    assert.ok(!createdMcp.payload.pipeline.recovery_hint.includes('/Users/alice'));
    assert.ok(createdMcp.payload.pipeline.redaction_reasons.includes('host_path_redacted'));

    // Worker can list, get, heartbeat, advance, fail via MCP; forbidden from recover & cancel
    const listMcp = await mcpCall(env.instance, env.workerToken, 'list_workflow_pipelines', {
      project_id: 'scenevoca',
    });
    assert.equal(listMcp.isError, false);
    assert.equal(listMcp.payload.total, 1);

    const hbMcp = await mcpCall(env.instance, env.workerToken, 'heartbeat_workflow_pipeline', {
      pipeline_id: svKey,
      note: 'Still building',
      external_refs: { build_number: '42' },
    });
    assert.equal(hbMcp.isError, false);

    const failMcp = await mcpCall(env.instance, env.workerToken, 'fail_workflow_step', {
      pipeline_id: svKey,
      error: 'Flaky gradle daemon',
      retryable: true,
    });
    assert.equal(failMcp.isError, false);
    assert.equal(failMcp.payload.pipeline.status, 'failed');

    const workerRecover = await mcpCall(env.instance, env.workerToken, 'recover_workflow_pipeline', {
      pipeline_id: svKey,
    });
    assert.equal(workerRecover.isError, true);
    assert.equal(workerRecover.payload.error, 'FORBIDDEN');

    const workerCancel = await mcpCall(env.instance, env.workerToken, 'cancel_workflow_pipeline', {
      pipeline_id: svKey,
    });
    assert.equal(workerCancel.isError, true);
    assert.equal(workerCancel.payload.error, 'FORBIDDEN');

    // Orchestrator recovers and cancels cleanly via MCP
    const orchRecover = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'recover_workflow_pipeline',
      { pipeline_id: svKey, note: 'Recovered via MCP' },
    );
    assert.equal(orchRecover.isError, false);
    assert.equal(orchRecover.payload.pipeline.status, 'running');

    const orchCancel = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'cancel_workflow_pipeline',
      { pipeline_id: svKey, reason: 'Superseded by newer build' },
    );
    assert.equal(orchCancel.isError, false);
    assert.equal(orchCancel.payload.pipeline.status, 'canceled');

    const getMcp = await mcpCall(env.instance, env.workerToken, 'get_workflow_pipeline', {
      pipeline_id: svKey,
    });
    assert.equal(getMcp.isError, false);
    assert.equal(getMcp.payload.pipeline.canceled_reason, 'Superseded by newer build');
  });

  it('4. AC-5 0-Token Poller Recovery Core: TTL re-wake, exponential backoff circuit breaker & safe reclaimable worker-release', async () => {
    const stateFile = path.join(env.dir, 'poller-last-state.json');

    const mockSnapshot = {
      project: { id: 'agentpm' },
      andon: { active: false },
      capacity: { active_count: 0, max_concurrency: 2, available_slots: 2 },
      queues: { dispatchable: [], pending_audit: [], awaiting_device_test: [], blocked: [], draft: [] },
      stale_runs: [],
      blocked_test_runs: [],
      unlinked_failed_executions: [],
      waiting_human_executions: [],
      pending_submissions_count: 0,
      pending_knowledge_proposals_count: 0,
      stalled_pipelines: [
        {
          id: 'pipe-1',
          pipeline_key: 'WP-APM-1',
          project_id: 'agentpm',
          name: 'AgentPM Release Pipeline',
          status: 'stalled',
          attention_reason: 'upstream_completed_next_untriggered',
          recovery_action: 'trigger_next_step',
          target_step_key: 'test_hub',
          recovery_hint: 'Trigger Test Hub regression now',
          retry_count: 0,
          max_retries: 3,
          needs_human_attention: false,
          stalled_for_seconds: 95,
          build_number: '108',
          test_run_id: null,
          linked_task_keys: ['APM-33'],
        },
      ],
      actionable_pipelines: [
        {
          id: 'pipe-1',
          pipeline_key: 'WP-APM-1',
          project_id: 'agentpm',
          name: 'AgentPM Release Pipeline',
          status: 'stalled',
          attention_reason: 'upstream_completed_next_untriggered',
          recovery_action: 'trigger_next_step',
          target_step_key: 'test_hub',
          recovery_hint: 'Trigger Test Hub regression now',
          retry_count: 0,
          max_retries: 3,
          needs_human_attention: false,
          stalled_for_seconds: 95,
          build_number: '108',
          test_run_id: null,
          linked_task_keys: ['APM-33'],
        },
      ],
    };

    // Mock `orca orchestration worker-list --json` covering all safety edge cases!
    const mockWorkers = [
      // 1. Owned by agentpm, settled=succeeded, anomalously lingering in working + reclaimable -> MUST RELEASE
      {
        id: 'orca_session_id:apm-zombie-1',
        status: 'working',
        outcome: 'succeeded',
        terminalState: 'reclaimable',
        taskKey: 'APM-32',
        workspacePath: '/Users/dev/orca/workspaces/agent-pm/mooneye',
      },
      // 2. Owned by agentpm, settled=failed, reclaimable -> MUST RELEASE
      {
        id: 'orca_session_id:apm-zombie-2',
        status: 'failed',
        outcome: 'failed',
        terminalState: 'reclaimable',
        projectId: 'agentpm',
      },
      // 3. Owned by agentpm, actively running (no settled outcome) even if terminalState looks odd -> NEVER RELEASE!
      {
        id: 'orca_session_id:apm-active-running',
        status: 'working',
        outcome: null,
        terminalState: 'reclaimable',
        taskKey: 'APM-33',
        workspacePath: '/Users/dev/orca/workspaces/agent-pm/mooneye',
      },
      // 4. Owned by agentpm, settled=succeeded, NOT reclaimable (still active/clean) -> NEVER RELEASE!
      {
        id: 'orca_session_id:apm-clean-done',
        status: 'succeeded',
        outcome: 'succeeded',
        terminalState: 'closed',
        taskKey: 'APM-31',
      },
      // 5. Owned by OTHER project (`uninstaller` / UNINST-216), settled + reclaimable -> NEVER TOUCH!
      {
        id: 'orca_session_id:uninst-zombie-other',
        status: 'working',
        outcome: 'succeeded',
        terminalState: 'reclaimable',
        taskKey: 'UNINST-216',
        workspacePath: '/Users/dev/orca/workspaces/uninstaller/fox',
      },
    ];

    const releasedIds: string[] = [];
    const mockExec = (args: string[]) => {
      if (args[1] === 'worker-list') {
        return JSON.stringify({ workers: mockWorkers });
      }
      if (args[1] === 'worker-release') {
        const idx = args.indexOf('--worker');
        releasedIds.push(args[idx + 1]);
        return JSON.stringify({ released: true });
      }
      throw new Error(`Unexpected orca command: ${args.join(' ')}`);
    };

    const t0 = Date.parse('2026-12-26T08:00:00.000Z');

    // Cycle 1 (t=0): First sight -> immediate wake + safe worker reclaim
    const c1 = await pollerCore.runPollerCycle({
      projectId: 'agentpm',
      snapshot: mockSnapshot,
      stateFile,
      nowMs: t0,
      ttlSeconds: 300,
      backoffMultiplier: 2,
      maxBackoffSeconds: 1800,
      maxConsecutiveWakeups: 3,
      taskKeyPrefixes: ['APM'],
      workspaceSubstrings: ['agent-pm', 'agentpm'],
      enableWorkerReclaim: true,
      execFn: mockExec,
    });
    assert.equal(c1.should_wake, true);
    assert.equal(c1.wake_reason, 'fingerprint_changed');
    assert.equal(c1.pipeline_actions.length, 1);
    assert.equal(c1.pipeline_actions[0].mode, 'auto_recover');
    assert.equal(c1.pipeline_actions[0].target_step_key, 'test_hub');
    assert.deepEqual(releasedIds, ['orca_session_id:apm-zombie-1', 'orca_session_id:apm-zombie-2']);
    assert.equal(c1.worker_cleanup.skipped_running.length, 1);
    assert.equal(c1.worker_cleanup.skipped_other_project.length, 1);
    assert.ok(fs.existsSync(stateFile));

    // Cycle 2 (t=+60s): Same fingerprint within 300s TTL -> deduped (0-Token quiet)
    const c2 = await pollerCore.runPollerCycle({
      projectId: 'agentpm',
      snapshot: mockSnapshot,
      stateFile,
      nowMs: t0 + 60_000,
      ttlSeconds: 300,
      backoffMultiplier: 2,
      maxBackoffSeconds: 1800,
      maxConsecutiveWakeups: 3,
      reclaimWorkers: false,
    });
    assert.equal(c2.should_wake, false);
    assert.equal(c2.wake_reason, 'deduped_within_ttl');
    assert.equal(c2.remaining_ttl_seconds, 240);

    // Cycle 3 (t=+305s): Same fingerprint after 300s TTL -> breaks permanent mute deadlock!
    const c3 = await pollerCore.runPollerCycle({
      projectId: 'agentpm',
      snapshot: mockSnapshot,
      stateFile,
      nowMs: t0 + 305_000,
      ttlSeconds: 300,
      backoffMultiplier: 2,
      maxBackoffSeconds: 1800,
      maxConsecutiveWakeups: 3,
      reclaimWorkers: false,
    });
    assert.equal(c3.should_wake, true);
    assert.equal(c3.wake_reason, 'ttl_expired_rewake');
    assert.equal(c3.state.consecutive_same_fingerprint_wakeups, 2);

    // Cycle 4 (t=+305s + 300s = +605s): Exponential backoff requires 600s for attempt #2 -> still muted!
    const c4 = await pollerCore.runPollerCycle({
      projectId: 'agentpm',
      snapshot: mockSnapshot,
      stateFile,
      nowMs: t0 + 605_000,
      ttlSeconds: 300,
      backoffMultiplier: 2,
      maxBackoffSeconds: 1800,
      maxConsecutiveWakeups: 3,
      reclaimWorkers: false,
    });
    assert.equal(c4.should_wake, false);
    assert.equal(c4.wake_reason, 'deduped_within_ttl');
    assert.equal(c4.remaining_ttl_seconds, 300);

    // Cycle 5 (t=+305s + 605s = +910s): Backoff elapsed -> wake #3 (reaches maxConsecutiveWakeups=3)
    const c5 = await pollerCore.runPollerCycle({
      projectId: 'agentpm',
      snapshot: mockSnapshot,
      stateFile,
      nowMs: t0 + 910_000,
      ttlSeconds: 300,
      backoffMultiplier: 2,
      maxBackoffSeconds: 1800,
      maxConsecutiveWakeups: 3,
      reclaimWorkers: false,
    });
    assert.equal(c5.should_wake, true);
    assert.equal(c5.wake_reason, 'ttl_expired_rewake');
    assert.equal(c5.state.consecutive_same_fingerprint_wakeups, 3);

    // Cycle 6: Exceeded maxConsecutiveWakeups -> circuit breaks cleanly & emits escalate_human=true once!
    const c6 = await pollerCore.runPollerCycle({
      projectId: 'agentpm',
      snapshot: mockSnapshot,
      stateFile,
      nowMs: t0 + 5_000_000,
      ttlSeconds: 300,
      backoffMultiplier: 2,
      maxBackoffSeconds: 1800,
      maxConsecutiveWakeups: 3,
      reclaimWorkers: false,
    });
    assert.equal(c6.should_wake, false);
    assert.equal(c6.wake_reason, 'circuit_broken');
    assert.equal(c6.escalate_human, true);
    assert.equal(c6.state.circuit_broken, true);

    // Verify AgentPM self-bootstrap CLI --help executes cleanly with exit code 0
    const cliHelp = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'agentpm-poller-watchdog.mjs'), '--help'],
      { encoding: 'utf8' },
    );
    assert.equal(cliHelp.status, 0);
    assert.match(cliHelp.stdout, /--reclaim-workers/);

    // Verify zero-dependency upload-artifacts.mjs --dry-run resolves worker MCP config without leaking token
    const fakeMcpPath = path.join(env.dir, 'mock-mcp-config.json');
    const fakeToken = 'apm_deadbeef1234567890abcdef1234567890abcdef123456';
    fs.writeFileSync(
      fakeMcpPath,
      JSON.stringify({
        mcpServers: {
          'agent-pm-worker': {
            serverUrl: 'http://127.0.0.1:3293/mcp',
            headers: { Authorization: `Bearer ${fakeToken}` },
          },
        },
      }),
      'utf8',
    );
    const fakeShot = path.join(env.dir, 'sample-proof.png');
    fs.writeFileSync(fakeShot, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const uploadDry = spawnSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'scripts', 'upload-artifacts.mjs'),
        '--run-id',
        'run-test-123',
        '--mcp-config',
        fakeMcpPath,
        '--dry-run',
        fakeShot,
      ],
      { encoding: 'utf8', env: { ...process.env, AGENT_PM_TOKEN: '', AGENT_PM_WORKER_TOKEN: '' } },
    );
    assert.equal(uploadDry.status, 0, uploadDry.stderr);
    assert.ok(!uploadDry.stdout.includes(fakeToken), 'Token must never be printed');
    assert.ok(!uploadDry.stderr.includes(fakeToken), 'Token must never be logged');
    const parsedDry = JSON.parse(uploadDry.stdout);
    assert.equal(parsedDry.ok, true);
    assert.equal(parsedDry.screenshot_count, 1);
    assert.equal(parsedDry.credential_source, 'mcp_worker_config');
    assert.equal(parsedDry.endpoint, 'http://127.0.0.1:3293/api/runs/run-test-123/artifacts');
  });
});
