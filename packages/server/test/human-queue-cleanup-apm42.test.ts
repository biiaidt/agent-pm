import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm42-cleanup-test-'));
  const instance = createApp({
    dataDir: dir,
    dbPath: path.join(dir, 'test.sqlite'),
    artifactsDir: path.join(dir, 'artifacts'),
    adminUsername: 'admin',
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
  return {
    app: instance.app,
    db: instance.db,
    adminToken: extract('ADMIN'),
    orchestratorToken: extract('ORCHESTRATOR'),
    workerToken: extract('WORKER'),
    cleanup: () => {
      instance.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function reqJson(
  app: ReturnType<typeof createApp>['app'],
  urlPath: string,
  opts: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await app.request(`http://localhost${urlPath}`, {
    method: opts.method ?? 'GET',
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
      id: Date.now() + Math.floor(Math.random() * 1000),
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  assert.equal(res.status, 200);
  const rpc = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  return {
    isError: Boolean(rpc.result.isError),
    data: JSON.parse(rpc.result.content[0].text) as Record<string, any>,
  };
}

async function createProject(
  env: ReturnType<typeof createTestEnv>,
  id: string,
  keyPrefix: string,
  name: string,
) {
  const res = await reqJson(env.app, '/api/projects', {
    method: 'POST',
    token: env.adminToken,
    body: { id, key_prefix: keyPrefix, name },
  });
  assert.equal(res.status, 201);
}

async function createSuiteAndRunWithHumanCases(
  env: ReturnType<typeof createTestEnv>,
  opts: {
    projectId: string;
    suiteKey: string;
    stageMode?: 'serial' | 'parallel';
    cases: Array<{
      caseKey: string;
      title: string;
      pauseForHuman?: {
        stage: 'awaiting_start' | 'starting' | 'awaiting_action' | 'refresh_requested';
        actionType: 'login' | 'payment' | 'auth_challenge';
      };
    }>;
  },
) {
  const imp = await reqJson(
    env.app,
    `/api/projects/${encodeURIComponent(opts.projectId)}/test-suites/import`,
    {
      method: 'POST',
      token: env.adminToken,
      body: {
        suites: [
          {
            suite_key: opts.suiteKey,
            name: `Suite ${opts.suiteKey}`,
            stages: [
              {
                stage_key: 'stage-main',
                name: '主验证阶段',
                stage_order: 1,
                mode: opts.stageMode ?? 'parallel',
                failure_policy:
                  (opts.stageMode ?? 'parallel') === 'serial'
                    ? 'block_immediately'
                    : 'finish_stage_then_block',
                cases: opts.cases.map((c, idx) => ({
                  case_key: c.caseKey,
                  title: c.title,
                  case_order: idx + 1,
                  instructions: `Run ${c.caseKey}`,
                  checkpoints: [],
                })),
              },
            ],
          },
        ],
      },
    },
  );
  assert.equal(imp.status, 200);
  const suiteId = String(imp.data.suites[0].suite_id);

  const runRes = await reqJson(
    env.app,
    `/api/projects/${encodeURIComponent(opts.projectId)}/test-runs`,
    {
      method: 'POST',
      token: env.adminToken,
      body: {
        suite_id: suiteId,
        artifact: { version: '1.0.0', build_number: String(Date.now()), commits: [] },
        force_new: true,
      },
    },
  );
  assert.equal(runRes.status, 201);
  const testTaskId = String(runRes.data.run.test_task_id);
  const runId = String(runRes.data.run.id);
  const pipelineId = runRes.data.run.pipeline_id ? String(runRes.data.run.pipeline_id) : null;

  const execByCaseKey: Record<string, string> = {};
  for (const c of opts.cases) {
    if (!c.pauseForHuman) continue;
    const claimed = await reqJson(
      env.app,
      `/api/test-runs/${encodeURIComponent(testTaskId)}/claim`,
      {
        method: 'POST',
        token: env.workerToken,
        body: { agent_name: 'qa-worker', host: 'mac-local' },
      },
    );
    assert.equal(claimed.status, 200);
    assert.equal(claimed.data.status, 'assigned');
    const execId = String(claimed.data.execution.id);
    const assignedKey = String(claimed.data.execution.case_key);
    execByCaseKey[assignedKey] = execId;

    const targetSpec = opts.cases.find((item) => item.caseKey === assignedKey)?.pauseForHuman;
    assert.ok(targetSpec, `Expected pause spec for ${assignedKey}`);

    const initialStage =
      targetSpec.stage === 'awaiting_start' || targetSpec.stage === 'starting'
        ? 'awaiting_start'
        : 'awaiting_action';
    const paused = await reqJson(
      env.app,
      `/api/test-executions/${encodeURIComponent(execId)}/pause-for-human`,
      {
        method: 'POST',
        token: env.workerToken,
        body: {
          instruction_for_human: `请完成 ${assignedKey} 外部授权配合`,
          operation_guide: '扫码登录授权后点击确认',
          human_stage: initialStage,
          human_action_type: targetSpec.actionType,
        },
      },
    );
    assert.equal(paused.status, 200);

    if (targetSpec.stage === 'starting') {
      const started = await reqJson(env.app, '/api/test-executions/human/start', {
        method: 'POST',
        token: env.adminToken,
        body: { execution_ids: [execId] },
      });
      assert.equal(started.status, 200);
    } else if (targetSpec.stage === 'refresh_requested') {
      const refreshed = await reqJson(
        env.app,
        `/api/test-executions/${encodeURIComponent(execId)}/human/refresh`,
        {
          method: 'POST',
          token: env.adminToken,
          body: { note: '二维码已过期，请求重刷' },
        },
      );
      assert.equal(refreshed.status, 200);
    }
  }

  // Record any unpaused executions too
  const stRes = await reqJson(env.app, `/api/test-runs/${encodeURIComponent(testTaskId)}`, {
    token: env.adminToken,
  });
  for (const stage of stRes.data.stages) {
    for (const ex of stage.executions) {
      execByCaseKey[String(ex.case_key)] = String(ex.id);
    }
  }

  return { suiteId, runId, testTaskId, pipelineId, execByCaseKey };
}

describe('APM-42: Human Queue single/batch cleanup API, idempotency, WP-* sync & RBAC', () => {
  it('single cleanup (cancel_run default) atomically revokes active task, cancels run, syncs WP-* pipeline, and is idempotent', async () => {
    const env = createTestEnv();
    try {
      await createProject(env, 'proj-alpha', 'ALP', 'Alpha');
      const seeded = await createSuiteAndRunWithHumanCases(env, {
        projectId: 'proj-alpha',
        suiteKey: 'suite-a',
        cases: [
          {
            caseKey: 'TC-LOGIN-STUCK',
            title: '微信扫码登录长时间挂起',
            pauseForHuman: { stage: 'starting', actionType: 'login' },
          },
        ],
      });
      const execId = seeded.execByCaseKey['TC-LOGIN-STUCK'];
      assert.ok(seeded.pipelineId, 'Test Run should auto-link a WP-* pipeline');

      // Verify WP-* pipeline is waiting_external before cleanup
      const pipeBefore = await reqJson(
        env.app,
        `/api/pipelines/${encodeURIComponent(seeded.pipelineId)}`,
        { token: env.adminToken },
      );
      assert.equal(pipeBefore.status, 200);
      assert.equal(pipeBefore.data.pipeline.status, 'waiting_external');

      // Single-item cleanup via POST /:executionId/cleanup
      const cleaned = await reqJson(
        env.app,
        `/api/test-hub/human-queue/${encodeURIComponent(execId)}/cleanup`,
        {
          method: 'POST',
          token: env.adminToken,
          body: {
            project_id: 'proj-alpha',
            mode: 'cancel_run',
            reason: '任务僵死在 starting 超过 1 小时，手动清理',
          },
        },
      );
      assert.equal(cleaned.status, 200);
      assert.equal(cleaned.data.status, 'succeeded');
      assert.equal(cleaned.data.action, 'revoked_and_run_canceled');
      assert.equal(cleaned.data.idempotent, false);
      assert.equal(cleaned.data.previous_human_stage, 'starting');
      assert.equal(cleaned.data.current_human_stage, 'revoked');
      assert.equal(cleaned.data.run_status, 'canceled');
      assert.equal(cleaned.data.run_canceled, true);
      assert.equal(cleaned.data.pipeline_status, 'canceled');
      assert.equal(cleaned.data.counts.total, 0);
      assert.equal(cleaned.data.counts.revoked, 0);

      // Verify execution audit columns & revoked state in DB/API
      const execAfter = await reqJson(
        env.app,
        `/api/test-executions/${encodeURIComponent(execId)}`,
        { token: env.adminToken },
      );
      assert.equal(execAfter.status, 200);
      assert.equal(execAfter.data.execution.status, 'skipped');
      assert.equal(execAfter.data.execution.human_stage, 'revoked');
      assert.ok(execAfter.data.execution.human_revoked_at);
      assert.ok(execAfter.data.execution.human_queue_dismissed_at);
      assert.equal(
        execAfter.data.execution.human_queue_dismissed_reason,
        '任务僵死在 starting 超过 1 小时，手动清理',
      );

      // Verify WP-* pipeline is canceled with no stale waiting_external / recovery_hint
      const pipeAfter = await reqJson(
        env.app,
        `/api/pipelines/${encodeURIComponent(seeded.pipelineId)}`,
        { token: env.adminToken },
      );
      assert.equal(pipeAfter.status, 200);
      assert.equal(pipeAfter.data.pipeline.status, 'canceled');
      assert.equal(pipeAfter.data.pipeline.recovery_hint, null);
      assert.equal(pipeAfter.data.pipeline.needs_human_attention, false);
      assert.equal(
        pipeAfter.data.steps.some((s: any) => s.status === 'waiting_external'),
        false,
      );

      // Verify human queue is completely clean (active + revoked)
      const qAfter = await reqJson(
        env.app,
        '/api/test-hub/human-queue?project_id=proj-alpha&include_revoked=true',
        { token: env.adminToken },
      );
      assert.equal(qAfter.status, 200);
      assert.equal(qAfter.data.counts.total, 0);
      assert.equal(qAfter.data.counts.revoked, 0);
      assert.equal(qAfter.data.items.length, 0);

      // Repeat cleanup via DELETE alias -> idempotent 200 (never 500)
      const repeat = await reqJson(
        env.app,
        `/api/test-hub/human-queue/${encodeURIComponent(execId)}?project_id=proj-alpha`,
        { method: 'DELETE', token: env.adminToken },
      );
      assert.equal(repeat.status, 200);
      assert.equal(repeat.data.status, 'skipped');
      assert.equal(repeat.data.action, 'already_cleaned');
      assert.equal(repeat.data.idempotent, true);
    } finally {
      env.cleanup();
    }
  });

  it('skip_execution keeps Test Run running when other cases remain and clears WP-* waiting_external', async () => {
    const env = createTestEnv();
    try {
      await createProject(env, 'proj-skip', 'SKP', 'SkipRun');
      const seeded = await createSuiteAndRunWithHumanCases(env, {
        projectId: 'proj-skip',
        suiteKey: 'suite-skip',
        stageMode: 'parallel',
        cases: [
          {
            caseKey: 'TC-HUMAN-1',
            title: '扫码支付配合',
            pauseForHuman: { stage: 'awaiting_action', actionType: 'payment' },
          },
          {
            caseKey: 'TC-AUTO-2',
            title: '其余自动化校验用例',
          },
        ],
      });
      const humanExecId = seeded.execByCaseKey['TC-HUMAN-1'];

      // Move WP-* to waiting_external explicitly via human_paused (only happens when stage has no pending;
      // here TC-AUTO-2 is still pending, so let's also test single-human exhaustion below).
      const cleaned = await reqJson(
        env.app,
        `/api/test-hub/human-queue/${encodeURIComponent(humanExecId)}/cleanup`,
        {
          method: 'POST',
          token: env.adminToken,
          body: {
            project_id: 'proj-skip',
            mode: 'skip_execution',
            reason: '跳过该人工项，继续执行剩余自动化用例',
          },
        },
      );
      assert.equal(cleaned.status, 200);
      assert.equal(cleaned.data.status, 'succeeded');
      assert.equal(cleaned.data.action, 'revoked_and_execution_skipped');
      assert.equal(cleaned.data.run_canceled, false);
      assert.equal(cleaned.data.run_status, 'running');

      // Remaining pending case TC-AUTO-2 can still be claimed!
      const claimNext = await reqJson(
        env.app,
        `/api/test-runs/${encodeURIComponent(seeded.testTaskId)}/claim`,
        {
          method: 'POST',
          token: env.workerToken,
          body: { agent_name: 'qa-worker', host: 'mac-local' },
        },
      );
      assert.equal(claimNext.status, 200);
      assert.equal(claimNext.data.status, 'assigned');
      assert.equal(claimNext.data.execution.case_key, 'TC-AUTO-2');

      // Serial stage: TC-S1 paused -> WP-* enters waiting_external; skip_execution clears waiting_external -> running
      const serialSeeded = await createSuiteAndRunWithHumanCases(env, {
        projectId: 'proj-skip',
        suiteKey: 'suite-skip-serial',
        stageMode: 'serial',
        cases: [
          {
            caseKey: 'TC-S1-HUMAN',
            title: '串行首项人工配合',
            pauseForHuman: { stage: 'awaiting_action', actionType: 'login' },
          },
          {
            caseKey: 'TC-S2-AUTO',
            title: '串行后续自动校验',
          },
        ],
      });
      assert.ok(serialSeeded.pipelineId);
      const pipeSerialBefore = await reqJson(
        env.app,
        `/api/pipelines/${encodeURIComponent(serialSeeded.pipelineId)}`,
        { token: env.adminToken },
      );
      assert.equal(pipeSerialBefore.data.pipeline.status, 'waiting_external');

      const serialCleaned = await reqJson(
        env.app,
        `/api/test-hub/human-queue/${encodeURIComponent(serialSeeded.execByCaseKey['TC-S1-HUMAN'])}/cleanup`,
        {
          method: 'POST',
          token: env.adminToken,
          body: {
            project_id: 'proj-skip',
            mode: 'skip_execution',
            reason: '跳过串行人工项并解锁后续自动用例',
          },
        },
      );
      assert.equal(serialCleaned.status, 200);
      assert.equal(serialCleaned.data.run_canceled, false);
      assert.equal(serialCleaned.data.run_status, 'running');
      assert.equal(serialCleaned.data.pipeline_status, 'running');

      const pipeSerialAfter = await reqJson(
        env.app,
        `/api/pipelines/${encodeURIComponent(serialSeeded.pipelineId)}`,
        { token: env.adminToken },
      );
      assert.equal(pipeSerialAfter.data.pipeline.status, 'running');
      assert.equal(pipeSerialAfter.data.pipeline.recovery_hint, null);
      assert.equal(
        pipeSerialAfter.data.steps.some((s: any) => s.status === 'waiting_external'),
        false,
      );
    } finally {
      env.cleanup();
    }
  });

  it('skip_execution auto-converges Test Run to canceled (no orphan running / no false release_qualified) when no tasks remain', async () => {
    const env = createTestEnv();
    try {
      await createProject(env, 'proj-tail', 'TAIL', 'TailRun');
      const seeded = await createSuiteAndRunWithHumanCases(env, {
        projectId: 'proj-tail',
        suiteKey: 'suite-tail',
        stageMode: 'serial',
        cases: [
          {
            caseKey: 'TC-LAST-HUMAN',
            title: '唯一尾部人工扫码登录',
            pauseForHuman: { stage: 'refresh_requested', actionType: 'auth_challenge' },
          },
        ],
      });
      const execId = seeded.execByCaseKey['TC-LAST-HUMAN'];
      assert.ok(seeded.pipelineId);

      const cleaned = await reqJson(
        env.app,
        `/api/test-hub/human-queue/${encodeURIComponent(execId)}/cleanup`,
        {
          method: 'POST',
          token: env.adminToken,
          body: {
            mode: 'skip_execution',
            reason: '清理尾部挂起项',
          },
        },
      );
      assert.equal(cleaned.status, 200);
      assert.equal(cleaned.data.action, 'revoked_and_execution_skipped');
      assert.equal(cleaned.data.run_canceled, true);
      assert.equal(cleaned.data.run_status, 'canceled');
      assert.equal(cleaned.data.pipeline_status, 'canceled');

      const runStatus = await reqJson(
        env.app,
        `/api/test-runs/${encodeURIComponent(seeded.testTaskId)}`,
        { token: env.adminToken },
      );
      assert.equal(runStatus.data.run.status, 'canceled');
      assert.equal(runStatus.data.run.release_qualified, false);
    } finally {
      env.cleanup();
    }
  });

  it('cleans up historical revoked residue items & supports mixed batch cleanup via REST and MCP', async () => {
    const env = createTestEnv();
    try {
      await createProject(env, 'proj-batch', 'BCH', 'BatchProj');

      // Run 1: canceled via cancel_test_run -> leaves revoked residue in human queue
      const run1 = await createSuiteAndRunWithHumanCases(env, {
        projectId: 'proj-batch',
        suiteKey: 'suite-r1',
        cases: [
          {
            caseKey: 'TC-REVOKED-1',
            title: '历史已吊销残留任务',
            pauseForHuman: { stage: 'awaiting_start', actionType: 'login' },
          },
        ],
      });
      const cancelRes = await reqJson(
        env.app,
        `/api/test-runs/${encodeURIComponent(run1.testTaskId)}/cancel`,
        {
          method: 'POST',
          token: env.adminToken,
          body: { reason: '旧轮次手工取消' },
        },
      );
      assert.equal(cancelRes.status, 200);

      // Verify revoked residue is visible before cleanup
      const qBefore = await reqJson(
        env.app,
        '/api/test-hub/human-queue?project_id=proj-batch&include_revoked=true',
        { token: env.adminToken },
      );
      assert.equal(qBefore.data.counts.revoked, 1);

      // Run 2: has TWO active waiting human items in the SAME run
      const run2 = await createSuiteAndRunWithHumanCases(env, {
        projectId: 'proj-batch',
        suiteKey: 'suite-r2',
        stageMode: 'parallel',
        cases: [
          {
            caseKey: 'TC-ACTIVE-A',
            title: '挂起项 A (awaiting_start)',
            pauseForHuman: { stage: 'awaiting_start', actionType: 'login' },
          },
          {
            caseKey: 'TC-ACTIVE-B',
            title: '挂起项 B (awaiting_action)',
            pauseForHuman: { stage: 'awaiting_action', actionType: 'payment' },
          },
        ],
      });

      const revokedExecId = run1.execByCaseKey['TC-REVOKED-1'];
      const activeA = run2.execByCaseKey['TC-ACTIVE-A'];
      const activeB = run2.execByCaseKey['TC-ACTIVE-B'];

      // Batch cleanup via REST: revoked + 2 same-run actives + 1 missing ID
      const batchRes = await reqJson(env.app, '/api/test-hub/human-queue/cleanup', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          project_id: 'proj-batch',
          execution_ids: [revokedExecId, activeA, activeB, 'missing-exec-id'],
          mode: 'cancel_run',
          reason: '批量清理历史残留与挂起任务',
        },
      });
      assert.equal(batchRes.status, 200);
      assert.equal(batchRes.data.requested_count, 4);
      assert.equal(batchRes.data.succeeded_count, 3);
      assert.equal(batchRes.data.skipped_count, 0);
      assert.equal(batchRes.data.failed_count, 1);
      assert.equal(batchRes.data.revoked_count, 2);
      assert.equal(batchRes.data.dismissed_count, 3);
      assert.deepEqual(batchRes.data.canceled_test_task_ids, [run2.testTaskId]);
      assert.equal(batchRes.data.counts.total, 0);
      assert.equal(batchRes.data.counts.revoked, 0);

      // Replay the exact same 3 valid IDs via MCP `cleanup_human_test_queue` -> 100% idempotent!
      const mcpReplay = await mcpCall(
        env.app,
        env.orchestratorToken,
        'cleanup_human_test_queue',
        {
          project_id: 'proj-batch',
          execution_ids: [revokedExecId, activeA, activeB],
          mode: 'cancel_run',
        },
      );
      assert.equal(mcpReplay.isError, false);
      assert.equal(mcpReplay.data.succeeded_count, 0);
      assert.equal(mcpReplay.data.skipped_count, 3);
      assert.equal(mcpReplay.data.failed_count, 0);
      for (const r of mcpReplay.data.results) {
        assert.equal(r.action, 'already_cleaned');
        assert.equal(r.idempotent, true);
      }
    } finally {
      env.cleanup();
    }
  });

  it('enforces RBAC (403), cross-project isolation (403), 404/400 validation & 422 secret scanning', async () => {
    const env = createTestEnv();
    try {
      await createProject(env, 'proj-one', 'ONE', 'Project One');
      await createProject(env, 'proj-two', 'TWO', 'Project Two');

      const runOne = await createSuiteAndRunWithHumanCases(env, {
        projectId: 'proj-one',
        suiteKey: 'suite-one',
        cases: [
          {
            caseKey: 'TC-ONE-HUMAN',
            title: '项目一人工任务',
            pauseForHuman: { stage: 'awaiting_start', actionType: 'login' },
          },
          {
            caseKey: 'TC-ONE-AUTO',
            title: '项目一纯自动用例',
          },
        ],
      });
      const runTwo = await createSuiteAndRunWithHumanCases(env, {
        projectId: 'proj-two',
        suiteKey: 'suite-two',
        cases: [
          {
            caseKey: 'TC-TWO-HUMAN',
            title: '项目二人工任务',
            pauseForHuman: { stage: 'awaiting_start', actionType: 'payment' },
          },
        ],
      });

      const oneHumanId = runOne.execByCaseKey['TC-ONE-HUMAN'];
      const oneAutoId = runOne.execByCaseKey['TC-ONE-AUTO'];
      const twoHumanId = runTwo.execByCaseKey['TC-TWO-HUMAN'];

      // 1. Worker cannot clean up -> 403
      const workerDeny = await reqJson(env.app, '/api/test-hub/human-queue/cleanup', {
        method: 'POST',
        token: env.workerToken,
        body: { execution_ids: [oneHumanId] },
      });
      assert.equal(workerDeny.status, 403);

      // 2. Member cannot clean up -> 403
      const memberCreate = await reqJson(env.app, '/api/users', {
        method: 'POST',
        token: env.adminToken,
        body: {
          username: 'qa_member',
          display_name: 'QA Member',
          role: 'member',
          project_ids: ['proj-one'],
          password: 'member-password-1234',
        },
      });
      assert.equal(memberCreate.status, 201);
      const loginRes = await env.app.request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'qa_member', password: 'member-password-1234' }),
      });
      assert.equal(loginRes.status, 200);
      const cookie = /apm_session=([^;]+)/.exec(loginRes.headers.get('set-cookie') ?? '')?.[0] ?? '';
      assert.ok(cookie);
      const memberDeny = await reqJson(
        env.app,
        `/api/test-hub/human-queue/${encodeURIComponent(oneHumanId)}/cleanup`,
        { method: 'POST', cookie, body: {} },
      );
      assert.equal(memberDeny.status, 403);

      // 3. Project-scoped orchestrator token for proj-one cannot clean proj-two -> 403
      const scopedTokRes = await reqJson(env.app, '/api/tokens', {
        method: 'POST',
        token: env.adminToken,
        body: {
          name: 'proj-one-only-orch',
          role: 'orchestrator',
          project_ids: ['proj-one'],
        },
      });
      assert.equal(scopedTokRes.status, 201);
      const scopedToken = String(scopedTokRes.data.token);
      const crossTokenDeny = await reqJson(env.app, '/api/test-hub/human-queue/cleanup', {
        method: 'POST',
        token: scopedToken,
        body: { execution_ids: [twoHumanId] },
      });
      assert.equal(crossTokenDeny.status, 403);

      // 4. Explicit project_id mismatch -> 403 PROJECT_SCOPE_MISMATCH
      const mismatchDeny = await reqJson(env.app, '/api/test-hub/human-queue/cleanup', {
        method: 'POST',
        token: env.adminToken,
        body: { project_id: 'proj-one', execution_ids: [twoHumanId] },
      });
      assert.equal(mismatchDeny.status, 403);
      assert.equal(mismatchDeny.data.error, 'PROJECT_SCOPE_MISMATCH');

      // 5. Missing execution on single-item endpoint -> 404
      const missingRes = await reqJson(
        env.app,
        '/api/test-hub/human-queue/nonexistent-exec-id/cleanup',
        { method: 'POST', token: env.adminToken, body: {} },
      );
      assert.equal(missingRes.status, 404);

      // 6. Non-human execution on single-item endpoint -> 400 NOT_A_HUMAN_QUEUE_ITEM
      const nonHumanRes = await reqJson(
        env.app,
        `/api/test-hub/human-queue/${encodeURIComponent(oneAutoId)}/cleanup`,
        { method: 'POST', token: env.adminToken, body: {} },
      );
      assert.equal(nonHumanRes.status, 400);
      assert.equal(nonHumanRes.data.error, 'NOT_A_HUMAN_QUEUE_ITEM');

      // 7. Invalid schema (empty execution_ids / bad mode) -> 400
      const emptyIds = await reqJson(env.app, '/api/test-hub/human-queue/cleanup', {
        method: 'POST',
        token: env.adminToken,
        body: { execution_ids: [] },
      });
      assert.equal(emptyIds.status, 400);

      const badMode = await reqJson(env.app, '/api/test-hub/human-queue/cleanup', {
        method: 'POST',
        token: env.adminToken,
        body: { execution_ids: [oneHumanId], mode: 'nuke_everything' },
      });
      assert.equal(badMode.status, 400);

      // 8. Secret leaked in reason -> 422
      const secretLeak = await reqJson(
        env.app,
        `/api/test-hub/human-queue/${encodeURIComponent(oneHumanId)}/cleanup`,
        {
          method: 'POST',
          token: env.adminToken,
          body: { reason: `leaked ${env.adminToken}` },
        },
      );
      assert.equal(secretLeak.status, 422);

      // Ensure proj-two's item is completely untouched after all rejected attempts
      const qTwo = await reqJson(env.app, '/api/test-hub/human-queue?project_id=proj-two', {
        token: env.adminToken,
      });
      assert.equal(qTwo.data.counts.total, 1);
    } finally {
      env.cleanup();
    }
  });
});
