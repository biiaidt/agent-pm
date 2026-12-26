import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm29-test-'));
  const instance = createApp({
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    artifactsDir: path.join(dir, 'artifacts'),
    adminUsername: 'admin',
    adminPassword: 'test-only-local-fixture',
    silentBootstrap: true,
  });
  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const adminToken = /ADMIN \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  const orchestratorToken = /ORCHESTRATOR \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  const workerToken = /WORKER \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
  assert.ok(adminToken && orchestratorToken && workerToken);
  return {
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

const TINY_PNG_BASE64 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
).toString('base64');

async function mcpCall(
  app: ReturnType<typeof createApp>['app'],
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await app.request('http://localhost/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  return {
    isError: Boolean(body.result.isError),
    data: JSON.parse(body.result.content[0].text) as Record<string, unknown>,
  };
}

describe('APM-29: Two-Phase Human Signoff Launch Protocol & Atomic Revocation (AC-1 ~ AC-6)', () => {
  it('AC-1: additive SQLite migration upgrades legacy test_executions cleanly and defaults legacy waiting_for_human to awaiting_action', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm29-migrate-'));
    const dataDir = path.join(tmpRoot, 'data');
    const dbPath = path.join(dataDir, 'legacy.sqlite');
    fs.mkdirSync(dataDir, { recursive: true });

    try {
      // Simulate pre-APM-29 SQLite database without the 8 new human_* / operation_guide columns
      const legacy = new DatabaseSync(dbPath);
      const now = new Date().toISOString();
      legacy.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          key_prefix TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          repos_json TEXT NOT NULL DEFAULT '[]',
          redlines_json TEXT NOT NULL DEFAULT '[]',
          max_concurrency INTEGER NOT NULL DEFAULT 1,
          default_lease_minutes INTEGER NOT NULL DEFAULT 30,
          max_retries INTEGER NOT NULL DEFAULT 2,
          next_task_seq INTEGER NOT NULL DEFAULT 1,
          next_test_run_seq INTEGER NOT NULL DEFAULT 2,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE test_runs (
          id TEXT PRIMARY KEY,
          test_task_id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL,
          suite_id TEXT NOT NULL,
          suite_key TEXT NOT NULL,
          suite_name TEXT NOT NULL,
          seq INTEGER NOT NULL,
          round INTEGER NOT NULL DEFAULT 1,
          root_run_id TEXT,
          parent_run_id TEXT,
          rerun_mode TEXT NOT NULL DEFAULT 'full',
          variant_key TEXT,
          spec_ref TEXT,
          scope TEXT NOT NULL DEFAULT 'full',
          status TEXT NOT NULL DEFAULT 'running',
          release_qualified INTEGER NOT NULL DEFAULT 0,
          warnings_summary_json TEXT NOT NULL DEFAULT '[]',
          artifact_json TEXT NOT NULL DEFAULT '{}',
          snapshot_json TEXT NOT NULL DEFAULT '{}',
          note TEXT,
          blocked_reason TEXT,
          blocked_detail_json TEXT,
          created_by_role TEXT NOT NULL,
          created_by_name TEXT NOT NULL,
          created_by_user_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          started_at TEXT,
          completed_at TEXT
        );
        CREATE TABLE test_run_stages (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          stage_key TEXT NOT NULL,
          name TEXT NOT NULL,
          stage_order INTEGER NOT NULL,
          mode TEXT NOT NULL,
          failure_policy TEXT NOT NULL,
          smoke INTEGER NOT NULL DEFAULT 0,
          inherited INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE test_executions (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          stage_key TEXT NOT NULL,
          stage_order INTEGER NOT NULL,
          case_key TEXT NOT NULL,
          case_order INTEGER NOT NULL,
          title TEXT NOT NULL,
          snapshot_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'pending',
          inherited INTEGER NOT NULL DEFAULT 0,
          inherited_from_execution_id TEXT,
          attempt INTEGER NOT NULL DEFAULT 1,
          agent_name TEXT,
          host TEXT,
          phase_note TEXT,
          lease_minutes INTEGER NOT NULL DEFAULT 30,
          lease_expires_at TEXT,
          last_heartbeat_at TEXT,
          claimed_at TEXT,
          finished_at TEXT,
          result TEXT,
          summary TEXT,
          error_detail TEXT,
          metrics_json TEXT,
          artifact_ids_json TEXT NOT NULL DEFAULT '[]',
          linked_task_keys_json TEXT NOT NULL DEFAULT '[]',
          skip_reason TEXT,
          checkpoint_results_json TEXT NOT NULL DEFAULT '[]',
          paused_at TEXT,
          resumed_at TEXT,
          remaining_lease_seconds INTEGER,
          waiting_checkpoint_key TEXT,
          instruction_for_human TEXT,
          waiting_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
          human_response_note TEXT,
          human_resumed INTEGER NOT NULL DEFAULT 0,
          manual_checkpoint_results_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      legacy
        .prepare(
          `INSERT INTO projects (id, key_prefix, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .run('legacyproj', 'LP', 'Legacy Project', now, now);
      legacy
        .prepare(
          `INSERT INTO test_runs (id, test_task_id, project_id, suite_id, suite_key, suite_name, seq, root_run_id, status, artifact_json, created_by_role, created_by_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'run-legacy-1',
          'TR-LP-1',
          'legacyproj',
          'suite-1',
          'smoke',
          'Legacy Suite',
          1,
          'run-legacy-1',
          'running',
          JSON.stringify({ version: '1.0.0', commits: [] }),
          'admin',
          'admin',
          now,
          now,
        );
      legacy
        .prepare(
          `INSERT INTO test_run_stages (id, run_id, project_id, stage_key, name, stage_order, mode, failure_policy, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('st-1', 'run-legacy-1', 'legacyproj', 's1', 'Manual Stage', 1, 'serial', 'block_immediately', now);
      legacy
        .prepare(
          `INSERT INTO test_executions (id, run_id, project_id, stage_key, stage_order, case_key, case_order, title, snapshot_json, status, paused_at, remaining_lease_seconds, instruction_for_human, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'exec-legacy-1',
          'run-legacy-1',
          'legacyproj',
          's1',
          1,
          'legacy-qr',
          1,
          'Legacy QR Step',
          JSON.stringify({ case_key: 'legacy-qr', title: 'Legacy QR Step', checkpoints: [] }),
          'waiting_for_human',
          now,
          900,
          'Scan legacy QR code',
          now,
          now,
        );
      legacy.close();

      // Open with APM-29 migrations (idempotent)
      const upgraded = openDatabase(dbPath);
      const cols = upgraded.prepare('PRAGMA table_info(test_executions)').all() as Array<{
        name: string;
      }>;
      const colNames = new Set(cols.map((c) => c.name));
      for (const expectedCol of [
        'human_stage',
        'operation_guide',
        'human_action_type',
        'human_refresh_count',
        'human_started_at',
        'human_outcome',
        'human_revoked_at',
        'human_revoked_reason',
      ]) {
        assert.ok(colNames.has(expectedCol), `Missing migrated column: ${expectedCol}`);
      }
      upgraded.close();

      // Verify runtime resolves legacy row with human_stage = 'awaiting_action' and can resume cleanly
      const appInst = createApp({
        dataDir,
        dbPath,
        artifactsDir: path.join(dataDir, 'artifacts'),
        silentBootstrap: true,
      });
      try {
        const tokenRow = appInst.db
          .prepare('SELECT id FROM api_tokens WHERE role = ? LIMIT 1')
          .get('admin') as { id: string } | undefined;
        assert.ok(tokenRow);
        const tokenFile = fs.readFileSync(path.join(dataDir, 'bootstrap-tokens.txt'), 'utf8');
        const adminToken = /ADMIN \([^)]+\): (\S+)/.exec(tokenFile)?.[1] ?? '';
        assert.ok(adminToken);

        const queueRes = await appInst.app.request('http://localhost/api/test-hub/human-queue', {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        assert.equal(queueRes.status, 200);
        const queueData = (await queueRes.json()) as {
          counts: { total: number; awaiting_action: number };
          items: Array<{ execution_id: string; human_stage: string; project_name: string }>;
        };
        assert.equal(queueData.counts.total, 1);
        assert.equal(queueData.counts.awaiting_action, 1);
        assert.equal(queueData.items[0].execution_id, 'exec-legacy-1');
        assert.equal(queueData.items[0].human_stage, 'awaiting_action');
        assert.equal(queueData.items[0].project_name, 'Legacy Project');

        // Legacy resume without outcome still works 100%
        const resumeRes = await appInst.app.request(
          'http://localhost/api/test-executions/exec-legacy-1/resume-from-human',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${adminToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ human_response_note: 'Legacy scan done' }),
          },
        );
        assert.equal(resumeRes.status, 200);
        const resumed = (await resumeRes.json()) as {
          execution: { status: string; human_resumed: boolean; human_stage: string | null };
        };
        assert.equal(resumed.execution.status, 'running');
        assert.equal(resumed.execution.human_resumed, true);
        assert.equal(resumed.execution.human_stage, null);
      } finally {
        appInst.close();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('AC-2 & AC-3: full 5-step two-phase protocol (batch start, worker ready push, QR refresh, structured passed/failed auto-fill, cross-project queue & RBAC)', async () => {
    const env = createTestEnv();
    try {
      const adminHeaders = {
        Authorization: `Bearer ${env.adminToken}`,
        'Content-Type': 'application/json',
      };
      const workerHeaders = {
        Authorization: `Bearer ${env.workerToken}`,
        'Content-Type': 'application/json',
      };

      // Create two projects to verify cross-project human queue
      await env.app.request('http://localhost/api/projects', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ id: 'projalpha', name: 'Alpha App', key_prefix: 'AL' }),
      });
      await env.app.request('http://localhost/api/projects', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ id: 'projbeta', name: 'Beta App', key_prefix: 'BT' }),
      });

      // Import suite in Alpha with two separate independent human tasks: wx-login & real-pay
      const impA = await env.app.request(
        'http://localhost/api/projects/projalpha/test-suites/import',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            suites: [
              {
                suite_key: 'release-gate',
                name: 'Alpha Release Gate',
                stages: [
                  {
                    stage_key: 'human-signoff',
                    name: '真人协同验收',
                    stage_order: 1,
                    mode: 'parallel',
                    failure_policy: 'finish_stage_then_block',
                    cases: [
                      {
                        case_key: 'wx-login',
                        title: '微信扫码登录验证',
                        case_order: 1,
                        checkpoints: [
                          {
                            checkpoint_key: 'cp-wx-login',
                            title: '微信扫码成功登录并展示昵称',
                            expected: '扫码后 3 秒内进入主界面',
                            execution_mode: 'manual_signoff',
                            required: true,
                            evidence_required: true,
                          },
                        ],
                      },
                      {
                        case_key: 'real-pay',
                        title: '真实支付链路验证',
                        case_order: 2,
                        checkpoints: [
                          {
                            checkpoint_key: 'cp-real-pay',
                            title: '完成 0.01 元真实支付并到账',
                            expected: '订单状态变为已支付',
                            execution_mode: 'manual_signoff',
                            required: true,
                            evidence_required: true,
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        },
      );
      assert.equal(impA.status, 200);

      // Import suite in Beta with one device_verify task
      const impB = await env.app.request(
        'http://localhost/api/projects/projbeta/test-suites/import',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            suites: [
              {
                suite_key: 'beta-smoke',
                name: 'Beta Smoke',
                stages: [
                  {
                    stage_key: 'device',
                    name: '真机确认',
                    stage_order: 1,
                    mode: 'serial',
                    failure_policy: 'block_immediately',
                    cases: [
                      {
                        case_key: 'device-push',
                        title: '真机弹窗通知确认',
                        case_order: 1,
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        },
      );
      assert.equal(impB.status, 200);

      // Create runs in both projects
      const runARes = await env.app.request(
        'http://localhost/api/projects/projalpha/test-runs',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ suite_id: 'release-gate', artifact: { version: '2.1.0' } }),
        },
      );
      assert.equal(runARes.status, 201);
      const runA = (await runARes.json()) as { run: { test_task_id: string } };

      const runBRes = await env.app.request(
        'http://localhost/api/projects/projbeta/test-runs',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ suite_id: 'beta-smoke', artifact: { version: '3.0.0' } }),
        },
      );
      assert.equal(runBRes.status, 201);
      const runB = (await runBRes.json()) as { run: { test_task_id: string } };

      // Workers claim all 3 executions
      const claim1 = (await (
        await env.app.request(`http://localhost/api/test-runs/${runA.run.test_task_id}/claim`, {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ agent_name: 'alpha-worker-1', host: 'win-vm' }),
        })
      ).json()) as { execution: { id: string; case_key: string } };
      const claim2 = (await (
        await env.app.request(`http://localhost/api/test-runs/${runA.run.test_task_id}/claim`, {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ agent_name: 'alpha-worker-2', host: 'win-vm' }),
        })
      ).json()) as { execution: { id: string; case_key: string } };
      const claimB = (await (
        await env.app.request(`http://localhost/api/test-runs/${runB.run.test_task_id}/claim`, {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ agent_name: 'beta-worker', host: 'mac-mini' }),
        })
      ).json()) as { execution: { id: string; case_key: string } };

      const loginExecId = claim1.execution.case_key === 'wx-login' ? claim1.execution.id : claim2.execution.id;
      const payExecId = claim1.execution.case_key === 'real-pay' ? claim1.execution.id : claim2.execution.id;
      const betaExecId = claimB.execution.id;

      // Workers pause all 3 in two-phase `awaiting_start` (no stale QR yet!)
      const pauseLogin = await mcpCall(env.app, env.workerToken, 'pause_test_execution_for_human', {
        execution_id: loginExecId,
        checkpoint_key: 'cp-wx-login',
        human_stage: 'awaiting_start',
        human_action_type: 'login',
        operation_guide: '1. 点击开始任务后等待最新微信二维码\n2. 使用测试微信号扫码授权\n3. 确认首页展示昵称后点击操作完成',
        instruction_for_human: '请在方便时点击开始任务，Worker 将实时拉起登录弹窗。',
      });
      assert.equal(pauseLogin.isError, false);
      assert.equal(
        (pauseLogin.data.execution as { human_stage: string }).human_stage,
        'awaiting_start',
      );

      const pausePay = await mcpCall(env.app, env.workerToken, 'pause_test_execution_for_human', {
        execution_id: payExecId,
        checkpoint_key: 'cp-real-pay',
        human_stage: 'awaiting_start',
        human_action_type: 'payment',
        operation_guide: '1. 点击开始任务生成 0.01 元收银台二维码\n2. 扫码支付并核对回调状态',
        instruction_for_human: '真实支付独立任务，请准备好手机后点击开始任务。',
      });
      assert.equal(pausePay.isError, false);

      // Beta uses legacy pause (no human_stage) -> defaults to awaiting_action!
      const pauseBeta = await mcpCall(env.app, env.workerToken, 'pause_test_execution_for_human', {
        execution_id: betaExecId,
        human_action_type: 'auth_challenge',
        operation_guide: '确认短信/推送二次授权校验码后点击操作完成，测试程序将自动采集登录态日志',
        instruction_for_human: '请在受控窗口输入收到的二次授权校验码',
      });
      assert.equal(pauseBeta.isError, false);
      assert.equal(
        (pauseBeta.data.execution as { human_stage: string }).human_stage,
        'awaiting_action',
      );

      // Guard: Cannot resume an `awaiting_start` task before starting it (409 INVALID_HUMAN_STAGE)
      const prematureResume = await env.app.request(
        `http://localhost/api/test-executions/${loginExecId}/resume-from-human`,
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ outcome: 'passed' }),
        },
      );
      assert.equal(prematureResume.status, 409);

      // AC-3: Cross-project GET /api/test-hub/human-queue returns all 3 tasks from both projects
      const globalQueueRes = await env.app.request('http://localhost/api/test-hub/human-queue', {
        headers: adminHeaders,
      });
      assert.equal(globalQueueRes.status, 200);
      const globalQueue = (await globalQueueRes.json()) as {
        counts: { total: number; awaiting_start: number; awaiting_action: number };
        items: Array<{
          project_id: string;
          project_name: string;
          case_key: string;
          title: string;
          human_stage: string;
          human_action_type: string;
          operation_guide: string;
          waiting_checkpoint_key: string | null;
        }>;
      };
      assert.equal(globalQueue.counts.total, 3);
      assert.equal(globalQueue.counts.awaiting_start, 2);
      assert.equal(globalQueue.counts.awaiting_action, 1);
      assert.equal(globalQueue.items.length, 3);
      assert.ok(globalQueue.items.some((i) => i.project_name === 'Alpha App' && i.case_key === 'wx-login' && i.human_action_type === 'login'));
      assert.ok(globalQueue.items.some((i) => i.project_name === 'Beta App' && i.case_key === 'device-push' && i.human_action_type === 'auth_challenge'));

      // Filter by project_id & human_stage
      const filteredRes = await env.app.request(
        'http://localhost/api/test-hub/human-queue?project_id=projalpha&human_stage=awaiting_start',
        { headers: adminHeaders },
      );
      assert.equal(filteredRes.status, 200);
      const filteredData = (await filteredRes.json()) as { items: Array<{ case_key: string }> };
      assert.equal(filteredData.items.length, 2);

      // Worker role cannot call start_human_test_executions (403)
      const workerStartDenied = await env.app.request(
        'http://localhost/api/test-executions/human/start',
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ execution_ids: [loginExecId] }),
        },
      );
      assert.equal(workerStartDenied.status, 403);

      // Step 3: Batch start BOTH Alpha tasks simultaneously via REST
      const batchStartRes = await env.app.request(
        'http://localhost/api/test-executions/human/start',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ execution_ids: [loginExecId, payExecId] }),
        },
      );
      assert.equal(batchStartRes.status, 200);
      const batchStart = (await batchStartRes.json()) as {
        started_count: number;
        executions: Array<{ id: string; human_stage: string; human_started_at: string }>;
      };
      assert.equal(batchStart.started_count, 2);
      for (const ex of batchStart.executions) {
        assert.equal(ex.human_stage, 'starting');
        assert.ok(ex.human_started_at);
      }

      // Step 4a: Worker uploads fresh QR #1 for wx-login and pushes awaiting_action
      const qr1Res = await env.app.request(
        `http://localhost/api/test-executions/${loginExecId}/artifacts`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({
            filename: 'wx-qr-v1.png',
            mime_type: 'image/png',
            kind: 'screenshot',
            content_base64: TINY_PNG_BASE64,
          }),
        },
      );
      assert.equal(qr1Res.status, 201);
      const qr1Id = ((await qr1Res.json()) as { artifact: { id: string } }).artifact.id;

      const readyLogin = await mcpCall(env.app, env.workerToken, 'pause_test_execution_for_human', {
        execution_id: loginExecId,
        human_stage: 'awaiting_action',
        instruction_for_human: '最新微信登录二维码已生成（v1），请扫码！',
        artifact_ids: [qr1Id],
      });
      assert.equal(readyLogin.isError, false);
      const readyLoginExec = readyLogin.data.execution as {
        human_stage: string;
        waiting_artifact_ids: string[];
        operation_guide: string;
      };
      assert.equal(readyLoginExec.human_stage, 'awaiting_action');
      assert.deepEqual(readyLoginExec.waiting_artifact_ids, [qr1Id]);
      assert.ok(readyLoginExec.operation_guide.includes('测试微信号'));

      // Step 4b: Human clicks Refresh QR -> refresh_requested & human_refresh_count = 1
      const refreshRes = await env.app.request(
        `http://localhost/api/test-executions/${loginExecId}/human/refresh`,
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ note: '二维码已超时请重刷' }),
        },
      );
      assert.equal(refreshRes.status, 200);
      const refreshed = (await refreshRes.json()) as {
        execution: { human_stage: string; human_refresh_count: number };
        human_refresh_count: number;
      };
      assert.equal(refreshed.execution.human_stage, 'refresh_requested');
      assert.equal(refreshed.human_refresh_count, 1);

      // Step 4c: Worker uploads fresh QR #2 and pushes back to awaiting_action (replaces qr1!)
      const qr2Res = await env.app.request(
        `http://localhost/api/test-executions/${loginExecId}/artifacts`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({
            filename: 'wx-qr-v2.png',
            mime_type: 'image/png',
            kind: 'screenshot',
            content_base64: TINY_PNG_BASE64,
          }),
        },
      );
      assert.equal(qr2Res.status, 201);
      const qr2Id = ((await qr2Res.json()) as { artifact: { id: string } }).artifact.id;

      const readyLogin2 = await mcpCall(env.app, env.workerToken, 'pause_test_execution_for_human', {
        execution_id: loginExecId,
        instruction_for_human: '最新微信登录二维码已刷新（v2），请扫码！',
        artifact_ids: [qr2Id],
      });
      assert.equal(readyLogin2.isError, false);
      const readyLogin2Exec = readyLogin2.data.execution as {
        human_stage: string;
        waiting_artifact_ids: string[];
        human_refresh_count: number;
      };
      assert.equal(readyLogin2Exec.human_stage, 'awaiting_action');
      assert.deepEqual(readyLogin2Exec.waiting_artifact_ids, [qr2Id]);
      assert.equal(readyLogin2Exec.human_refresh_count, 1);

      // Verify snapshot & run status carry all two-phase fields
      const snapRes = await env.app.request(
        'http://localhost/api/projects/projalpha/snapshot',
        { headers: adminHeaders },
      );
      assert.equal(snapRes.status, 200);
      const snap = (await snapRes.json()) as {
        waiting_human_executions: Array<{
          case_key: string;
          human_stage: string;
          human_refresh_count: number;
          waiting_artifact_ids: string[];
          operation_guide: string;
        }>;
      };
      const snapLogin = snap.waiting_human_executions.find((w) => w.case_key === 'wx-login');
      assert.ok(snapLogin);
      assert.equal(snapLogin.human_stage, 'awaiting_action');
      assert.equal(snapLogin.human_refresh_count, 1);
      assert.deepEqual(snapLogin.waiting_artifact_ids, [qr2Id]);
      assert.ok(snapLogin.operation_guide.includes('点击开始任务'));

      // Step 5a: Human clicks "操作完成（通过）" with perfunctory note "已完成" & NO manual_checkpoint_results
      // Server MUST auto-generate structured manual_checkpoint_results with concrete observed + qr2Id!
      const resumeLoginRes = await env.app.request(
        `http://localhost/api/test-executions/${loginExecId}/resume-from-human`,
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            outcome: 'passed',
            human_response_note: '已完成',
          }),
        },
      );
      assert.equal(resumeLoginRes.status, 200);
      const resumedLogin = (await resumeLoginRes.json()) as {
        execution: {
          status: string;
          human_outcome: string;
          human_resumed: boolean;
          manual_checkpoint_results: Array<{
            checkpoint_key: string;
            status: string;
            observed: string;
            artifact_ids: string[];
          }>;
        };
      };
      assert.equal(resumedLogin.execution.status, 'running');
      assert.equal(resumedLogin.execution.human_outcome, 'passed');
      assert.equal(resumedLogin.execution.human_resumed, true);
      assert.equal(resumedLogin.execution.manual_checkpoint_results.length, 1);
      assert.equal(resumedLogin.execution.manual_checkpoint_results[0].checkpoint_key, 'cp-wx-login');
      assert.equal(resumedLogin.execution.manual_checkpoint_results[0].status, 'passed');
      assert.ok(resumedLogin.execution.manual_checkpoint_results[0].observed.length >= 10);
      assert.deepEqual(resumedLogin.execution.manual_checkpoint_results[0].artifact_ids, [qr2Id]);

      // Worker can now report passed cleanly without any 422!
      const reportLoginRes = await env.app.request(
        `http://localhost/api/test-executions/${loginExecId}/report`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({
            result: 'passed',
            summary: '微信扫码登录后置真值校验通过',
            artifact_ids: [qr2Id],
          }),
        },
      );
      assert.equal(reportLoginRes.status, 200);

      // Step 5b: For real-pay, Worker pushes QR #3 -> Human reports outcome: "failed"
      const qr3Res = await env.app.request(
        `http://localhost/api/test-executions/${payExecId}/artifacts`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({
            filename: 'pay-qr-v1.png',
            mime_type: 'image/png',
            kind: 'screenshot',
            content_base64: TINY_PNG_BASE64,
          }),
        },
      );
      const qr3Id = ((await qr3Res.json()) as { artifact: { id: string } }).artifact.id;
      await mcpCall(env.app, env.workerToken, 'pause_test_execution_for_human', {
        execution_id: payExecId,
        human_stage: 'awaiting_action',
        instruction_for_human: '请扫码支付 0.01 元',
        artifact_ids: [qr3Id],
      });

      const resumePayMcp = await mcpCall(
        env.app,
        env.orchestratorToken,
        'resume_test_execution_from_human',
        {
          execution_id: payExecId,
          outcome: 'failed',
          operation_notes: '微信支付弹窗提示商户签名异常，无法拉起密码框',
        },
      );
      assert.equal(resumePayMcp.isError, false);
      const resumedPayExec = resumePayMcp.data.execution as {
        human_outcome: string;
        manual_checkpoint_results: Array<{ checkpoint_key: string; status: string; observed: string }>;
      };
      assert.equal(resumedPayExec.human_outcome, 'failed');
      assert.equal(resumedPayExec.manual_checkpoint_results[0].checkpoint_key, 'cp-real-pay');
      assert.equal(resumedPayExec.manual_checkpoint_results[0].status, 'failed');

      // Anti-skip 422 gate MUST reject Worker trying to report 'passed' when human reported 'failed'
      const badReport = await env.app.request(
        `http://localhost/api/test-executions/${payExecId}/report`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({
            result: 'passed',
            summary: 'Trying to override failed human outcome',
            artifact_ids: [qr3Id],
          }),
        },
      );
      assert.equal(badReport.status, 422);

      // Reporting 'failed' succeeds cleanly
      const failReport = await env.app.request(
        `http://localhost/api/test-executions/${payExecId}/report`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({
            result: 'failed',
            summary: '真实支付因商户签名异常失败',
            artifact_ids: [qr3Id],
          }),
        },
      );
      assert.equal(failReport.status, 200);
    } finally {
      env.cleanup();
    }
  });

  it('AC-6: terminating a test run (fail_fast block OR explicit cancel_test_run) atomically revokes ALL waiting human tasks and blocks late actions with 409', async () => {
    const env = createTestEnv();
    try {
      const adminHeaders = {
        Authorization: `Bearer ${env.adminToken}`,
        'Content-Type': 'application/json',
      };
      const workerHeaders = {
        Authorization: `Bearer ${env.workerToken}`,
        'Content-Type': 'application/json',
      };

      await env.app.request('http://localhost/api/projects', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ id: 'revokeproj', name: 'Revoke Test', key_prefix: 'RV' }),
      });

      await env.app.request(
        'http://localhost/api/projects/revokeproj/test-suites/import',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            suites: [
              {
                suite_key: 'failfast-suite',
                name: 'Fail Fast Revoke Suite',
                stages: [
                  {
                    stage_key: 'st-parallel',
                    name: 'Parallel Stage',
                    stage_order: 1,
                    mode: 'parallel',
                    failure_policy: 'fail_fast',
                    cases: [
                      { case_key: 'auto-fail', title: 'Automated Fail Case', case_order: 1 },
                      { case_key: 'human-await', title: 'Human Awaiting Start', case_order: 2 },
                      { case_key: 'human-ready', title: 'Human Ready QR', case_order: 3 },
                    ],
                  },
                ],
              },
            ],
          }),
        },
      );

      // --- Scenario A: fail_fast block atomically revokes all human tasks in the run ---
      const run1 = (await (
        await env.app.request('http://localhost/api/projects/revokeproj/test-runs', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ suite_id: 'failfast-suite', artifact: { version: '1.0.0' } }),
        })
      ).json()) as { run: { test_task_id: string } };

      const claimed1: Record<string, string> = {};
      for (let i = 0; i < 3; i++) {
        const c = (await (
          await env.app.request(`http://localhost/api/test-runs/${run1.run.test_task_id}/claim`, {
            method: 'POST',
            headers: workerHeaders,
            body: JSON.stringify({ agent_name: `w-${i}`, host: 'mac' }),
          })
        ).json()) as { execution: { id: string; case_key: string } };
        claimed1[c.execution.case_key] = c.execution.id;
      }

      // Pause human-await in awaiting_start, human-ready in awaiting_action
      await env.app.request(
        `http://localhost/api/test-executions/${claimed1['human-await']}/pause-for-human`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({
            human_stage: 'awaiting_start',
            human_action_type: 'login',
            instruction_for_human: 'Wait for start',
          }),
        },
      );
      await env.app.request(
        `http://localhost/api/test-executions/${claimed1['human-ready']}/pause-for-human`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({
            human_stage: 'awaiting_action',
            human_action_type: 'payment',
            instruction_for_human: 'Ready to pay',
          }),
        },
      );

      // Automated sibling fails -> fail_fast blocks run AND revokes BOTH human tasks in same tx!
      const failRes = await env.app.request(
        `http://localhost/api/test-executions/${claimed1['auto-fail']}/report`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ result: 'failed', summary: 'Fatal crash in automated case' }),
        },
      );
      assert.equal(failRes.status, 200);
      const failBody = (await failRes.json()) as { run: { status: string } };
      assert.equal(failBody.run.status, 'blocked');

      // Active human queue MUST now be empty!
      const qAfterBlock = (await (
        await env.app.request('http://localhost/api/test-hub/human-queue?project_id=revokeproj', {
          headers: adminHeaders,
        })
      ).json()) as {
        counts: { total: number; revoked: number };
        items: unknown[];
      };
      assert.equal(qAfterBlock.counts.total, 0);
      assert.equal(qAfterBlock.counts.revoked, 2);
      assert.equal(qAfterBlock.items.length, 0);

      // include_revoked=true MUST show both revoked tasks with reason & timestamp
      const qWithRevoked = (await (
        await env.app.request(
          'http://localhost/api/test-hub/human-queue?project_id=revokeproj&include_revoked=true',
          { headers: adminHeaders },
        )
      ).json()) as {
        items: Array<{
          execution_id: string;
          human_stage: string;
          human_revoked_at: string | null;
          human_revoked_reason: string | null;
        }>;
      };
      assert.equal(qWithRevoked.items.length, 2);
      for (const item of qWithRevoked.items) {
        assert.equal(item.human_stage, 'revoked');
        assert.ok(item.human_revoked_at);
        assert.equal(item.human_revoked_reason, 'test_run_terminated:blocked');
      }

      // Late start / refresh / resume / pause on revoked tasks ALL return 409 Conflict!
      const lateStart = await env.app.request('http://localhost/api/test-executions/human/start', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ execution_ids: [claimed1['human-await']] }),
      });
      assert.equal(lateStart.status, 409);

      const lateRefresh = await env.app.request(
        `http://localhost/api/test-executions/${claimed1['human-ready']}/human/refresh`,
        { method: 'POST', headers: adminHeaders, body: JSON.stringify({}) },
      );
      assert.equal(lateRefresh.status, 409);

      const lateResume = await env.app.request(
        `http://localhost/api/test-executions/${claimed1['human-ready']}/resume-from-human`,
        { method: 'POST', headers: adminHeaders, body: JSON.stringify({ outcome: 'passed' }) },
      );
      assert.equal(lateResume.status, 409);

      const latePause = await env.app.request(
        `http://localhost/api/test-executions/${claimed1['human-ready']}/pause-for-human`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ instruction_for_human: 'Trying to revive revoked task' }),
        },
      );
      assert.equal(latePause.status, 409);

      // --- Scenario B: Explicit cancel_test_run revokes awaiting_start + starting + awaiting_action ---
      const run2 = (await (
        await env.app.request('http://localhost/api/projects/revokeproj/test-runs', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ suite_id: 'failfast-suite', artifact: { version: '1.0.1' } }),
        })
      ).json()) as { run: { test_task_id: string } };

      const claimed2: Record<string, string> = {};
      for (let i = 0; i < 3; i++) {
        const c = (await (
          await env.app.request(`http://localhost/api/test-runs/${run2.run.test_task_id}/claim`, {
            method: 'POST',
            headers: workerHeaders,
            body: JSON.stringify({ agent_name: `w2-${i}`, host: 'mac' }),
          })
        ).json()) as { execution: { id: string; case_key: string } };
        claimed2[c.execution.case_key] = c.execution.id;
      }

      // Put 1 in awaiting_start, 1 in starting, 1 in awaiting_action
      await env.app.request(
        `http://localhost/api/test-executions/${claimed2['auto-fail']}/pause-for-human`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ human_stage: 'awaiting_start', instruction_for_human: 'Stage 1' }),
        },
      );
      await env.app.request(
        `http://localhost/api/test-executions/${claimed2['human-await']}/pause-for-human`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ human_stage: 'awaiting_start', instruction_for_human: 'Stage 2' }),
        },
      );
      await env.app.request('http://localhost/api/test-executions/human/start', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ execution_ids: [claimed2['human-await']] }),
      });
      await env.app.request(
        `http://localhost/api/test-executions/${claimed2['human-ready']}/pause-for-human`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ human_stage: 'awaiting_action', instruction_for_human: 'Stage 3' }),
        },
      );

      // Worker cannot cancel test run (403)
      const workerCancelDenied = await env.app.request(
        `http://localhost/api/test-runs/${run2.run.test_task_id}/cancel`,
        {
          method: 'POST',
          headers: workerHeaders,
          body: JSON.stringify({ reason: 'not allowed' }),
        },
      );
      assert.equal(workerCancelDenied.status, 403);

      // Cancel via MCP cancel_test_run -> revokes all 3 at once
      const cancelMcp = await mcpCall(env.app, env.orchestratorToken, 'cancel_test_run', {
        test_task_id: run2.run.test_task_id,
        reason: '发现新包需中止旧测试单',
      });
      assert.equal(cancelMcp.isError, false);
      assert.equal((cancelMcp.data.run as { status: string }).status, 'canceled');
      assert.equal((cancelMcp.data.revoked_human_execution_ids as string[]).length, 3);

      // Verify MCP get_human_test_queue defaults to 0 active & 5 total revoked
      const mcpQueue = await mcpCall(env.app, env.orchestratorToken, 'get_human_test_queue', {
        project_id: 'revokeproj',
      });
      assert.equal(mcpQueue.isError, false);
      assert.equal((mcpQueue.data.counts as { total: number }).total, 0);
      assert.equal((mcpQueue.data.counts as { revoked: number }).revoked, 5);
      assert.equal((mcpQueue.data.items as unknown[]).length, 0);

      // All 3 canceled executions reject late resume with 409
      for (const eid of Object.values(claimed2)) {
        const res = await env.app.request(
          `http://localhost/api/test-executions/${eid}/resume-from-human`,
          {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({ outcome: 'passed' }),
          },
        );
        assert.equal(res.status, 409);
      }
    } finally {
      env.cleanup();
    }
  });
});
