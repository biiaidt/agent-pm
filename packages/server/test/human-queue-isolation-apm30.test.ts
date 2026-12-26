import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { WaitingHumanExecutionDTO } from '@agent-pm/shared';
import { createApp } from '../src/app.js';
import {
  filterHumanQueueItemsForProject,
  isAbortError,
  reconcileHumanQueueForProject,
} from '../../web/src/humanQueueState.js';

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm30-test-'));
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

async function loginAsCookie(
  app: ReturnType<typeof createApp>['app'],
  username: string,
  password: string,
): Promise<string> {
  const res = await app.request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = /apm_session=([^;]+)/.exec(setCookie);
  assert.ok(match?.[1], 'expected apm_session cookie on login');
  return `apm_session=${match[1]}`;
}

async function seedProjectWithHumanTasks(
  env: ReturnType<typeof createTestEnv>,
  opts: {
    projectId: string;
    keyPrefix: string;
    name: string;
    cases: Array<{
      caseKey: string;
      title: string;
      humanStage: 'awaiting_start' | 'awaiting_action';
      actionType: 'login' | 'payment' | 'auth_challenge';
    }>;
    cancelToRevoke?: boolean;
  },
) {
  const adminHeaders = {
    Authorization: `Bearer ${env.adminToken}`,
    'Content-Type': 'application/json',
  };

  const projRes = await env.app.request('http://localhost/api/projects', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      id: opts.projectId,
      key_prefix: opts.keyPrefix,
      name: opts.name,
    }),
  });
  assert.equal(projRes.status, 201);

  if (opts.cases.length === 0) {
    return { testTaskId: null as string | null, executionIds: [] as string[] };
  }

  const importRes = await env.app.request(
    `http://localhost/api/projects/${opts.projectId}/test-suites/import`,
    {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        suites: [
          {
            suite_key: `suite-${opts.projectId}`,
            name: `${opts.name} Release Suite`,
            stages: [
              {
                stage_key: 'human-stage',
                name: '人工配合阶段',
                stage_order: 1,
                mode: 'parallel',
                failure_policy: 'finish_stage_then_block',
                cases: opts.cases.map((c, idx) => ({
                  case_key: c.caseKey,
                  title: c.title,
                  case_order: idx + 1,
                  instructions: `Run ${c.title}`,
                  checkpoints: [
                    {
                      checkpoint_key: `cp-${c.caseKey}`,
                      title: `${c.title} 检查点`,
                      execution_mode: 'manual_signoff',
                      required: true,
                      expected: '人工操作确认通过',
                    },
                  ],
                })),
              },
            ],
          },
        ],
      }),
    },
  );
  assert.equal(importRes.status, 200);

  const runRes = await env.app.request(
    `http://localhost/api/projects/${opts.projectId}/test-runs`,
    {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        suite_id: `suite-${opts.projectId}`,
        artifact: { version: '1.0.0' },
      }),
    },
  );
  assert.equal(runRes.status, 201);
  const runBody = (await runRes.json()) as { run: { test_task_id: string } };
  const testTaskId = runBody.run.test_task_id;

  const executionIds: string[] = [];
  for (const c of opts.cases) {
    const claimed = await mcpCall(env.app, env.workerToken, 'claim_next_test_case', {
      test_task_id: testTaskId,
      agent_name: `runner-${opts.projectId}`,
      host: 'mac',
    });
    assert.equal(claimed.isError, false);
    const execId = (claimed.data.execution as { id: string }).id;
    executionIds.push(execId);

    const paused = await mcpCall(env.app, env.workerToken, 'pause_test_execution_for_human', {
      execution_id: execId,
      checkpoint_key: `cp-${c.caseKey}`,
      human_stage: c.humanStage,
      human_action_type: c.actionType,
      operation_guide: `请完成 ${c.title} 操作`,
      instruction_for_human: `请在 ${opts.name} 执行 ${c.title}`,
    });
    assert.equal(paused.isError, false);
  }

  if (opts.cancelToRevoke) {
    const cancelRes = await env.app.request(
      `http://localhost/api/test-runs/${encodeURIComponent(testTaskId)}/cancel`,
      {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ reason: 'Revoke test run for APM-30 isolation verification' }),
      },
    );
    assert.equal(cancelRes.status, 200);
  }

  return { testTaskId, executionIds };
}

describe('APM-30: Human Queue Cross-Project Isolation, RBAC Filtering & Frontend Reconciliation', () => {
  it('AC-4: GET /api/test-hub/human-queue with project_id strictly isolates items and counts (zero cross-project bleed)', async () => {
    const env = createTestEnv();
    try {
      const adminHeaders = { Authorization: `Bearer ${env.adminToken}` };

      await seedProjectWithHumanTasks(env, {
        projectId: 'scenevoca',
        keyPrefix: 'SV',
        name: 'SceneVoca',
        cases: [
          { caseKey: 'sv-login', title: 'SceneVoca 微信扫码登录', humanStage: 'awaiting_start', actionType: 'login' },
          { caseKey: 'sv-pay', title: 'SceneVoca 会员支付', humanStage: 'awaiting_action', actionType: 'payment' },
        ],
      });
      await seedProjectWithHumanTasks(env, {
        projectId: 'uninstaller',
        keyPrefix: 'UNI',
        name: 'Uninstaller',
        cases: [],
      });

      // Target project with 0 waiting tasks MUST return total=0, all counts=0, items=[]
      const uniRes = await env.app.request(
        'http://localhost/api/test-hub/human-queue?project_id=uninstaller',
        { headers: adminHeaders },
      );
      assert.equal(uniRes.status, 200);
      const uniData = (await uniRes.json()) as {
        counts: Record<string, number>;
        items: WaitingHumanExecutionDTO[];
      };
      assert.equal(uniData.counts.total, 0);
      assert.equal(uniData.counts.awaiting_start, 0);
      assert.equal(uniData.counts.starting, 0);
      assert.equal(uniData.counts.awaiting_action, 0);
      assert.equal(uniData.counts.refresh_requested, 0);
      assert.equal(uniData.counts.revoked, 0);
      assert.deepEqual(uniData.items, []);

      // Target project with 2 waiting tasks returns ONLY its own items & counts
      const svRes = await env.app.request(
        'http://localhost/api/test-hub/human-queue?project_id=scenevoca',
        { headers: adminHeaders },
      );
      assert.equal(svRes.status, 200);
      const svData = (await svRes.json()) as {
        counts: Record<string, number>;
        items: WaitingHumanExecutionDTO[];
      };
      assert.equal(svData.counts.total, 2);
      assert.equal(svData.counts.awaiting_start, 1);
      assert.equal(svData.counts.awaiting_action, 1);
      assert.equal(svData.items.length, 2);
      assert.ok(svData.items.every((item) => item.project_id === 'scenevoca'));
    } finally {
      env.cleanup();
    }
  });

  it('AC-4: Bearer token restricted to project_ids=[projA] cannot read, list, start, refresh, or resume projB human tasks', async () => {
    const env = createTestEnv();
    try {
      const adminHeaders = {
        Authorization: `Bearer ${env.adminToken}`,
        'Content-Type': 'application/json',
      };

      const projA = await seedProjectWithHumanTasks(env, {
        projectId: 'proja',
        keyPrefix: 'PA',
        name: 'Project Alpha',
        cases: [
          { caseKey: 'alpha-login', title: 'Alpha 登录', humanStage: 'awaiting_start', actionType: 'login' },
        ],
      });
      const projB = await seedProjectWithHumanTasks(env, {
        projectId: 'projb',
        keyPrefix: 'PB',
        name: 'Project Beta',
        cases: [
          { caseKey: 'beta-start', title: 'Beta 待开始', humanStage: 'awaiting_start', actionType: 'login' },
          { caseKey: 'beta-action', title: 'Beta 待操作', humanStage: 'awaiting_action', actionType: 'payment' },
        ],
      });
      // Also create a revoked run on projB to ensure include_revoked never leaks across project scope
      await seedProjectWithHumanTasks(env, {
        projectId: 'projc',
        keyPrefix: 'PC',
        name: 'Project Gamma Revoked',
        cases: [
          { caseKey: 'gamma-revoked', title: 'Gamma 已吊销', humanStage: 'awaiting_start', actionType: 'auth_challenge' },
        ],
        cancelToRevoke: true,
      });

      // Create an orchestrator token scoped strictly to ['proja']
      const tokRes = await env.app.request('http://localhost/api/tokens', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          name: 'proja-only-orch',
          role: 'orchestrator',
          project_ids: ['proja'],
        }),
      });
      assert.equal(tokRes.status, 201);
      const scopedToken = ((await tokRes.json()) as { token: string }).token;
      const scopedHeaders = {
        Authorization: `Bearer ${scopedToken}`,
        'Content-Type': 'application/json',
      };

      // 1. Explicit unauthorized project_id => 403 PROJECT_SCOPE_DENIED
      const forbiddenRes = await env.app.request(
        'http://localhost/api/test-hub/human-queue?project_id=projb',
        { headers: scopedHeaders },
      );
      assert.equal(forbiddenRes.status, 403);
      const forbiddenBody = (await forbiddenRes.json()) as { error: string };
      assert.equal(forbiddenBody.error, 'PROJECT_SCOPE_DENIED');

      // 2. Omitted project_id => strictly filtered to authorized project_ids (proja only; no projb active, no projc revoked)
      const omittedRes = await env.app.request(
        'http://localhost/api/test-hub/human-queue?include_revoked=true',
        { headers: scopedHeaders },
      );
      assert.equal(omittedRes.status, 200);
      const omittedData = (await omittedRes.json()) as {
        counts: { total: number; awaiting_start: number; awaiting_action: number; revoked: number };
        items: WaitingHumanExecutionDTO[];
      };
      assert.equal(omittedData.counts.total, 1);
      assert.equal(omittedData.counts.awaiting_start, 1);
      assert.equal(omittedData.counts.awaiting_action, 0);
      assert.equal(omittedData.counts.revoked, 0);
      assert.equal(omittedData.items.length, 1);
      assert.equal(omittedData.items[0].project_id, 'proja');
      assert.equal(omittedData.items[0].case_key, 'alpha-login');

      // 3. MCP get_human_test_queue enforces identical scope isolation
      const mcpForbidden = await mcpCall(env.app, scopedToken, 'get_human_test_queue', {
        project_id: 'projb',
      });
      assert.equal(mcpForbidden.isError, true);

      const mcpFiltered = await mcpCall(env.app, scopedToken, 'get_human_test_queue', {
        include_revoked: true,
      });
      assert.equal(mcpFiltered.isError, false);
      const mcpItems = mcpFiltered.data.items as WaitingHumanExecutionDTO[];
      assert.equal(mcpItems.length, 1);
      assert.equal(mcpItems[0].project_id, 'proja');

      // 4. Batch start targeting unauthorized projB execution => 403
      const startForbidden = await env.app.request(
        'http://localhost/api/test-executions/human/start',
        {
          method: 'POST',
          headers: scopedHeaders,
          body: JSON.stringify({ execution_ids: [projB.executionIds[0]] }),
        },
      );
      assert.equal(startForbidden.status, 403);

      // 5. Mixed batch start [authorized projA, unauthorized projB] => 403 AND atomic rollback (projA stays awaiting_start)
      const mixedStart = await env.app.request(
        'http://localhost/api/test-executions/human/start',
        {
          method: 'POST',
          headers: scopedHeaders,
          body: JSON.stringify({
            execution_ids: [projA.executionIds[0], projB.executionIds[0]],
          }),
        },
      );
      assert.equal(mixedStart.status, 403);

      const checkAlphaAfterMixed = await env.app.request(
        'http://localhost/api/test-hub/human-queue?project_id=proja',
        { headers: scopedHeaders },
      );
      assert.equal(checkAlphaAfterMixed.status, 200);
      const alphaQueue = (await checkAlphaAfterMixed.json()) as {
        items: WaitingHumanExecutionDTO[];
      };
      assert.equal(alphaQueue.items[0].human_stage, 'awaiting_start');

      // 6. Refresh on unauthorized projB execution => 403
      const refreshForbidden = await env.app.request(
        `http://localhost/api/test-executions/${projB.executionIds[1]}/human/refresh`,
        {
          method: 'POST',
          headers: scopedHeaders,
          body: JSON.stringify({ note: 'unauthorized refresh attempt' }),
        },
      );
      assert.equal(refreshForbidden.status, 403);

      // 7. Resume on unauthorized projB execution => 403
      const resumeForbidden = await env.app.request(
        `http://localhost/api/test-executions/${projB.executionIds[1]}/resume-from-human`,
        {
          method: 'POST',
          headers: scopedHeaders,
          body: JSON.stringify({ outcome: 'passed', operation_notes: 'unauthorized resume attempt' }),
        },
      );
      assert.equal(resumeForbidden.status, 403);
    } finally {
      env.cleanup();
    }
  });

  it('AC-4: Cookie-authenticated Web users with restricted project_ids are strictly isolated on human-queue and human actions', async () => {
    const env = createTestEnv();
    try {
      const adminHeaders = {
        Authorization: `Bearer ${env.adminToken}`,
        'Content-Type': 'application/json',
      };

      await seedProjectWithHumanTasks(env, {
        projectId: 'alphaweb',
        keyPrefix: 'AW',
        name: 'Alpha Web',
        cases: [
          { caseKey: 'aw-step', title: 'Alpha Web 登录', humanStage: 'awaiting_start', actionType: 'login' },
        ],
      });
      const beta = await seedProjectWithHumanTasks(env, {
        projectId: 'betaweb',
        keyPrefix: 'BW',
        name: 'Beta Web',
        cases: [
          { caseKey: 'bw-step', title: 'Beta Web 支付', humanStage: 'awaiting_action', actionType: 'payment' },
        ],
      });

      // Create restricted admin user scoped ONLY to ['alphaweb']
      const createUserRes = await env.app.request('http://localhost/api/users', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          username: 'alpha_admin',
          display_name: 'Alpha Admin',
          role: 'admin',
          password: 'AlphaUserPass123!',
          project_ids: ['alphaweb'],
        }),
      });
      assert.equal(createUserRes.status, 201);

      const cookie = await loginAsCookie(env.app, 'alpha_admin', 'AlphaUserPass123!');
      const cookieHeaders = {
        Cookie: cookie,
        'Content-Type': 'application/json',
      };

      // Requesting unauthorized project_id returns 403
      const deniedRes = await env.app.request(
        'http://localhost/api/test-hub/human-queue?project_id=betaweb',
        { headers: cookieHeaders },
      );
      assert.equal(deniedRes.status, 403);

      // Requesting without project_id returns ONLY alphaweb
      const scopedRes = await env.app.request(
        'http://localhost/api/test-hub/human-queue',
        { headers: cookieHeaders },
      );
      assert.equal(scopedRes.status, 200);
      const scopedBody = (await scopedRes.json()) as {
        counts: { total: number; awaiting_start: number; awaiting_action: number };
        items: WaitingHumanExecutionDTO[];
      };
      assert.equal(scopedBody.counts.total, 1);
      assert.equal(scopedBody.counts.awaiting_start, 1);
      assert.equal(scopedBody.counts.awaiting_action, 0);
      assert.equal(scopedBody.items.length, 1);
      assert.equal(scopedBody.items[0].project_id, 'alphaweb');

      // Restricted admin cookie user cannot refresh or resume betaweb execution
      const betaRefresh = await env.app.request(
        `http://localhost/api/test-executions/${beta.executionIds[0]}/human/refresh`,
        { method: 'POST', headers: cookieHeaders, body: JSON.stringify({}) },
      );
      assert.equal(betaRefresh.status, 403);

      const betaResume = await env.app.request(
        `http://localhost/api/test-executions/${beta.executionIds[0]}/resume-from-human`,
        {
          method: 'POST',
          headers: cookieHeaders,
          body: JSON.stringify({ outcome: 'passed' }),
        },
      );
      assert.equal(betaResume.status, 403);
    } finally {
      env.cleanup();
    }
  });

  it('AC-1/AC-2: frontend humanQueueState defensively filters foreign items and reconciles stage counts', () => {
    const mkItem = (
      projectId: string,
      executionId: string,
      stage: WaitingHumanExecutionDTO['human_stage'],
    ): WaitingHumanExecutionDTO => ({
      project_id: projectId,
      project_name: projectId,
      test_task_id: `TR-${projectId.toUpperCase()}-1`,
      test_run_id: `run-${projectId}`,
      execution_id: executionId,
      case_key: `case-${executionId}`,
      case_title: `Title ${executionId}`,
      stage_key: 'stage-1',
      stage_name: 'Stage 1',
      checkpoint_key: null,
      human_stage: stage,
      human_action_type: 'login',
      operation_guide: null,
      instruction_for_human: 'test',
      waiting_artifact_ids: [],
      artifact_ids: [],
      artifact_urls: [],
      human_refresh_count: 0,
      paused_at: null,
      human_started_at: null,
      human_outcome: null,
      human_revoked_at: null,
      human_revoked_reason: null,
      remaining_lease_seconds: 600,
      variant_key: null,
      spec_ref: null,
    });

    const mixedItems = [
      mkItem('scenevoca', 'exec-sv-1', 'awaiting_start'),
      mkItem('scenevoca', 'exec-sv-2', 'awaiting_action'),
      mkItem('uninstaller', 'exec-uni-1', 'starting'),
    ];

    // Filtering for uninstaller keeps ONLY uninstaller
    const uniOnly = filterHumanQueueItemsForProject(mixedItems, 'uninstaller');
    assert.equal(uniOnly.length, 1);
    assert.equal(uniOnly[0].execution_id, 'exec-uni-1');

    // Reconciling a leaked mixed payload drops foreign items AND recomputes counts strictly for target project
    const reconciledUni = reconcileHumanQueueForProject(
      {
        counts: {
          total: 3,
          awaiting_start: 1,
          starting: 1,
          awaiting_action: 1,
          refresh_requested: 0,
          revoked: 0,
        },
        items: mixedItems,
      },
      'uninstaller',
    );
    assert.equal(reconciledUni.hadForeignItems, true);
    assert.equal(reconciledUni.items.length, 1);
    assert.deepEqual(reconciledUni.counts, {
      total: 1,
      awaiting_start: 0,
      starting: 1,
      awaiting_action: 0,
      refresh_requested: 0,
      revoked: 0,
    });

    // Reconciling when target project has zero items in a leaked payload resets counts to 0
    const reconciledEmpty = reconcileHumanQueueForProject(
      {
        counts: {
          total: 2,
          awaiting_start: 1,
          starting: 0,
          awaiting_action: 1,
          refresh_requested: 0,
          revoked: 0,
        },
        items: mixedItems.slice(0, 2),
      },
      'uninstaller',
    );
    assert.equal(reconciledEmpty.hadForeignItems, true);
    assert.deepEqual(reconciledEmpty.items, []);
    assert.equal(reconciledEmpty.counts.total, 0);

    // Clean single-project payload preserves server-side full counts (e.g. when viewing a single stage tab)
    const cleanRevokedPayload = reconcileHumanQueueForProject(
      {
        counts: {
          total: 2,
          awaiting_start: 1,
          starting: 0,
          awaiting_action: 1,
          refresh_requested: 0,
          revoked: 1,
        },
        items: [mkItem('scenevoca', 'exec-sv-rev', 'revoked')],
      },
      'scenevoca',
    );
    assert.equal(cleanRevokedPayload.hadForeignItems, false);
    assert.equal(cleanRevokedPayload.counts.total, 2);
    assert.equal(cleanRevokedPayload.counts.revoked, 1);

    assert.equal(isAbortError(new DOMException('aborted', 'AbortError')), true);
    assert.equal(isAbortError(new Error('other')), false);
  });
});
