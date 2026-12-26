import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp, type AppInstance } from '../src/app.js';

interface TestEnv {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
}

function makeTempEnv(): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm35-testhub-pipeline-'));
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

  return {
    dir,
    instance,
    adminToken: extract('ADMIN'),
    orchestratorToken: extract('ORCHESTRATOR'),
    workerToken: extract('WORKER'),
  };
}

async function reqJson(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
  } = {},
): Promise<{ status: number; data: Record<string, any> }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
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
      id: Date.now() + Math.floor(Math.random() * 1000),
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

describe('APM-35: Automatic Test Hub <-> Workflow Pipeline Synchronization', () => {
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

    // Import reusable multi-stage suite in scenevoca & uninstaller
    const importPayload = {
      suites: [
        {
          suite_key: 'release-reg',
          name: 'Release Regression Suite',
          default_rerun_mode: 'from_failed',
          variants: [
            {
              variant_key: 'win11-x64',
              name: 'Windows 11 x64',
              params: { arch: 'x64' },
              overrides: [],
            },
          ],
          stages: [
            {
              stage_key: 'stage_auto',
              name: 'Automated Checks',
              mode: 'parallel',
              failure_policy: 'finish_stage_then_block',
              cases: [
                { case_key: 'auto_boot', title: 'App Boot Smoke', priority: 0 },
                { case_key: 'auto_api', title: 'Core API Check', priority: 1 },
              ],
            },
            {
              stage_key: 'stage_human',
              name: 'Human Verification',
              mode: 'serial',
              failure_policy: 'block_immediately',
              cases: [
                { case_key: 'human_login', title: 'QR Login Signoff', priority: 0 },
              ],
            },
          ],
        },
      ],
    };

    for (const proj of ['scenevoca', 'uninstaller', 'agentpm'] as const) {
      const imp = await reqJson(env.instance, `/api/projects/${proj}/test-suites/import`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: importPayload,
      });
      assert.equal(imp.status, 200);
    }
  });

  after(() => {
    env.instance.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  });

  it('AC-1 & AC-2: create_test_run auto-creates standard 3-step WP-* and syncs auto_stages -> human_signoff (waiting_for_human) -> completed', async () => {
    const createRes = await reqJson(env.instance, '/api/projects/scenevoca/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-reg',
        variant_key: 'win11-x64',
        idempotency_key: 'sv-v2.1.0-b42-win11',
        artifact: {
          version: '2.1.0',
          build_number: '42',
          channel: 'beta',
          commits: ['abc1234def'],
        },
      },
    });
    assert.equal(createRes.status, 201);
    const testTaskId = createRes.data.run.test_task_id;
    const pipelineId = createRes.data.run.pipeline_id;
    const pipelineKey = createRes.data.run.pipeline_key;
    assert.ok(pipelineId, 'run.pipeline_id should be populated automatically');
    assert.equal(pipelineKey, 'WP-SV-1');

    // Replay with same idempotency_key returns existing run and does NOT create duplicate WP-*
    const replayRes = await reqJson(env.instance, '/api/projects/scenevoca/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-reg',
        variant_key: 'win11-x64',
        idempotency_key: 'sv-v2.1.0-b42-win11',
        artifact: { version: '2.1.0', build_number: '42', channel: 'beta' },
      },
    });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.data.deduplicated, true);
    assert.equal(replayRes.data.run.pipeline_key, 'WP-SV-1');

    // Concurrent conflict (409 ACTIVE_TEST_RUN_EXISTS) rolls back cleanly and never creates orphan WP-*
    const conflictRes = await reqJson(env.instance, '/api/projects/scenevoca/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-reg',
        variant_key: 'win11-x64',
        artifact: { version: '2.1.0', build_number: '43' },
      },
    });
    assert.equal(conflictRes.status, 409);

    const listPipes = await reqJson(env.instance, '/api/projects/scenevoca/pipelines', {
      token: env.orchestratorToken,
    });
    assert.equal(listPipes.status, 200);
    assert.equal(listPipes.data.total, 1);

    // Inspect initial auto-created WP-SV-1 structure & external_refs
    const pDetail1 = await reqJson(env.instance, `/api/pipelines/${pipelineKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(pDetail1.status, 200);
    assert.equal(pDetail1.data.pipeline.status, 'running');
    assert.equal(pDetail1.data.pipeline.current_step_key, 'auto_stages');
    assert.equal(pDetail1.data.pipeline.idempotency_key, 'testhub:idem:sv-v2.1.0-b42-win11');
    assert.equal(pDetail1.data.pipeline.external_refs.test_task_id, testTaskId);
    assert.equal(pDetail1.data.pipeline.external_refs.build_number, '42');
    assert.equal(pDetail1.data.pipeline.external_refs.variant_key, 'win11-x64');
    assert.deepEqual(
      pDetail1.data.steps.map((s: any) => [s.step_key, s.status]),
      [
        ['auto_stages', 'running'],
        ['human_signoff', 'pending'],
        ['release_summary', 'pending'],
      ],
    );

    // Claim & pass both automated cases in stage_auto
    for (let i = 0; i < 2; i++) {
      const claim = await reqJson(env.instance, `/api/test-runs/${testTaskId}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { agent_name: 'auto-runner', host: 'mac-mini' },
      });
      assert.equal(claim.status, 200);
      assert.equal(claim.data.status, 'assigned');
      const execId = claim.data.execution.id;

      const rep = await reqJson(env.instance, `/api/test-executions/${execId}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: {
          result: i === 1 ? 'warning' : 'passed',
          summary: i === 1 ? 'Minor slow latency warning' : 'Auto case passed cleanly',
        },
      });
      assert.equal(rep.status, 200);
    }

    // Claim stage_human case and pause for human -> WP-SV-1 advances auto_stages=completed, human_signoff=waiting_external
    const claimHuman = await reqJson(env.instance, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'auto-runner', host: 'mac-mini' },
    });
    assert.equal(claimHuman.status, 200);
    assert.equal(claimHuman.data.execution.case_key, 'human_login');
    const humanExecId = claimHuman.data.execution.id;

    const pauseRes = await reqJson(
      env.instance,
      `/api/test-executions/${humanExecId}/pause-for-human`,
      {
        method: 'POST',
        token: env.workerToken,
        body: {
          instruction_for_human: 'Scan QR code on device to verify login',
          human_stage: 'awaiting_start',
          human_action_type: 'login',
        },
      },
    );
    assert.equal(pauseRes.status, 200);

    const pDetailHuman = await reqJson(env.instance, `/api/pipelines/${pipelineKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(pDetailHuman.data.pipeline.status, 'waiting_external');
    assert.equal(pDetailHuman.data.pipeline.current_step_key, 'human_signoff');
    assert.deepEqual(
      pDetailHuman.data.steps.map((s: any) => [s.step_key, s.status]),
      [
        ['auto_stages', 'completed'],
        ['human_signoff', 'waiting_external'],
        ['release_summary', 'pending'],
      ],
    );

    // Start human execution & resume from human -> human_signoff moves back to running
    const startHuman = await reqJson(env.instance, '/api/test-executions/human/start', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { execution_ids: [humanExecId] },
    });
    assert.equal(startHuman.status, 200);

    const resumeHuman = await reqJson(
      env.instance,
      `/api/test-executions/${humanExecId}/resume-from-human`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { outcome: 'passed', human_response_note: 'QR login confirmed on iPhone' },
      },
    );
    assert.equal(resumeHuman.status, 200);

    const pDetailResumed = await reqJson(env.instance, `/api/pipelines/${pipelineKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(pDetailResumed.data.pipeline.status, 'running');
    assert.equal(pDetailResumed.data.pipeline.current_step_key, 'human_signoff');

    // Worker reports final passed -> Test Run becomes passed_with_warnings -> WP-SV-1 completes all 3 steps!
    const finalRep = await reqJson(env.instance, `/api/test-executions/${humanExecId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'passed', summary: 'Human login signoff passed' },
    });
    assert.equal(finalRep.status, 200);
    assert.equal(finalRep.data.run.status, 'passed_with_warnings');

    const pDetailDone = await reqJson(env.instance, `/api/pipelines/${pipelineKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(pDetailDone.data.pipeline.status, 'completed');
    assert.equal(pDetailDone.data.pipeline.steps_completed, 3);
    assert.equal(pDetailDone.data.pipeline.steps_total, 3);
    assert.deepEqual(
      pDetailDone.data.steps.map((s: any) => [s.step_key, s.status]),
      [
        ['auto_stages', 'completed'],
        ['human_signoff', 'completed'],
        ['release_summary', 'completed'],
      ],
    );
    const summaryStep = pDetailDone.data.steps.find((s: any) => s.step_key === 'release_summary');
    assert.match(summaryStep.result_summary, /passed_with_warnings|警告/);
    assert.equal(pDetailDone.data.pipeline.external_refs.test_task_id, testTaskId);
    assert.equal(pDetailDone.data.pipeline.external_refs.build_number, '42');
    assert.equal(pDetailDone.data.pipeline.external_refs.variant_key, 'win11-x64');
  });

  it('AC-2 & AC-3: blocked -> linked_task_keys sync -> rerun_test_run reuses same WP-* (no duplicate dirty pipeline) -> passed', async () => {
    const webhook = await startMockWebhookServer();
    try {
      // Configure webhook for uninstaller to verify failed_retryable dispatch on block
      const cfgRes = await reqJson(env.instance, '/api/projects/uninstaller/webhook-config', {
        method: 'PUT',
        token: env.adminToken,
        body: { enabled: true, url: webhook.url, dedupe_window_ms: 0 },
      });
      assert.equal(cfgRes.status, 200);

      // R1 created via MCP
      const r1Mcp = await mcpCall(env.instance, env.orchestratorToken, 'create_test_run', {
        project_id: 'uninstaller',
        suite_id: 'release-reg',
        variant_key: 'win11-x64',
        artifact: { version: '3.0.0', build_number: '100', channel: 'rc' },
      });
      assert.equal(r1Mcp.isError, false);
      const r1TaskId = r1Mcp.payload.run.test_task_id;
      const wpKey = r1Mcp.payload.run.pipeline_key;
      assert.equal(wpKey, 'WP-UNINST-1');

      // Claim both parallel cases in stage_auto: first fails, second passes -> finish_stage_then_block blocks R1
      const c1 = await reqJson(env.instance, `/api/test-runs/${r1TaskId}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { agent_name: 'win-bot', host: 'win-1' },
      });
      const c2 = await reqJson(env.instance, `/api/test-runs/${r1TaskId}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { agent_name: 'win-bot', host: 'win-1' },
      });
      const exec1Id = c1.data.execution.id;
      const exec2Id = c2.data.execution.id;

      await reqJson(env.instance, `/api/test-executions/${exec1Id}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: {
          result: 'failed',
          summary: 'Boot crashed with exit code 139',
          error_detail: 'SIGSEGV during init',
        },
      });
      const rep2 = await reqJson(env.instance, `/api/test-executions/${exec2Id}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: { result: 'passed', summary: 'API check ok' },
      });
      assert.equal(rep2.data.run.status, 'blocked');

      // Verify WP-UNINST-1 synced to failed with retry_count=1
      const pBlocked = await reqJson(env.instance, `/api/pipelines/${wpKey}`, {
        token: env.orchestratorToken,
      });
      assert.equal(pBlocked.data.pipeline.status, 'failed');
      assert.equal(pBlocked.data.pipeline.retry_count, 1);
      assert.equal(pBlocked.data.pipeline.recovery_action, 'retry_failed_step');
      assert.equal(pBlocked.data.pipeline.needs_human_attention, false);
      assert.match(pBlocked.data.pipeline.last_error, /stage_auto/);

      // Wait briefly for async webhook delivery
      await new Promise((r) => setTimeout(r, 120));
      assert.ok(
        webhook.received.some(
          (w) =>
            w.body.event_type === 'workflow_pipeline.failed_retryable' &&
            w.body.pipeline_key === wpKey,
        ),
        'Expected workflow_pipeline.failed_retryable webhook on Test Run block',
      );

      // Create a fix task linked via source_test_execution_id AND manually link a second task
      const fixTask1 = await reqJson(env.instance, '/api/projects/uninstaller/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Fix boot SIGSEGV',
          type: 'bug',
          priority: 1,
          source_test_execution_id: exec1Id,
        },
      });
      assert.equal(fixTask1.status, 201);
      const fixKey1 = fixTask1.data.key ?? fixTask1.data.task?.key;
      assert.ok(fixKey1);

      const fixTask2 = await reqJson(env.instance, '/api/projects/uninstaller/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: 'Secondary init guard', type: 'bug', priority: 2 },
      });
      assert.equal(fixTask2.status, 201);
      const fixKey2 = fixTask2.data.key ?? fixTask2.data.task?.key;
      assert.ok(fixKey2);

      const linkRes = await reqJson(env.instance, `/api/test-executions/${exec1Id}/link-task`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { task_key: fixKey2, note: 'Linked secondary fix' },
      });
      assert.equal(linkRes.status, 200);

      const pLinked = await reqJson(env.instance, `/api/pipelines/${wpKey}`, {
        token: env.orchestratorToken,
      });
      assert.deepEqual(
        [...pLinked.data.pipeline.external_refs.linked_task_keys].sort(),
        [fixKey1, fixKey2].sort(),
      );
      assert.deepEqual(
        [...pLinked.data.pipeline.linked_task_keys].sort(),
        [fixKey1, fixKey2].sort(),
      );

      // R2 via MCP rerun_test_run (new build_number=101) -> MUST reuse WP-UNINST-1 and NOT create WP-UNINST-2
      const r2Mcp = await mcpCall(env.instance, env.orchestratorToken, 'rerun_test_run', {
        project_id: 'uninstaller',
        parent_run_id: r1TaskId,
        rerun_mode: 'from_failed',
        build_number: '101',
      });
      assert.equal(r2Mcp.isError, false);
      const r2TaskId = r2Mcp.payload.run.test_task_id;
      assert.equal(r2Mcp.payload.run.pipeline_key, wpKey);

      // Confirm project still has exactly 1 pipeline (zero duplicate dirty pipelines)
      const listAfterRerun = await reqJson(env.instance, '/api/projects/uninstaller/pipelines', {
        token: env.orchestratorToken,
      });
      assert.equal(listAfterRerun.data.total, 1);

      const pAfterR2 = await reqJson(env.instance, `/api/pipelines/${wpKey}`, {
        token: env.orchestratorToken,
      });
      assert.equal(pAfterR2.data.pipeline.status, 'running');
      assert.equal(pAfterR2.data.pipeline.current_step_key, 'auto_stages');
      assert.equal(pAfterR2.data.pipeline.external_refs.test_task_id, r2TaskId);
      assert.equal(pAfterR2.data.pipeline.external_refs.build_number, '101');
      assert.equal(pAfterR2.data.pipeline.external_refs.variant_key, 'win11-x64');
      assert.deepEqual(
        [...pAfterR2.data.pipeline.external_refs.linked_task_keys].sort(),
        [fixKey1, fixKey2].sort(),
      );

      // Complete all R2 executions (stage_auto 2 cases + stage_human 1 case) -> WP-UNINST-1 completes!
      for (let i = 0; i < 3; i++) {
        const cl = await reqJson(env.instance, `/api/test-runs/${r2TaskId}/claim`, {
          method: 'POST',
          token: env.workerToken,
          body: { agent_name: 'win-bot', host: 'win-1' },
        });
        assert.equal(cl.data.status, 'assigned');
        const rep = await reqJson(env.instance, `/api/test-executions/${cl.data.execution.id}/report`, {
          method: 'POST',
          token: env.workerToken,
          body: { result: 'passed', summary: `R2 case ${i + 1} passed` },
        });
        assert.equal(rep.status, 200);
      }

      const pDone = await reqJson(env.instance, `/api/pipelines/${wpKey}`, {
        token: env.orchestratorToken,
      });
      assert.equal(pDone.data.pipeline.status, 'completed');
      assert.equal(pDone.data.pipeline.steps_completed, 3);
      assert.equal(pDone.data.pipeline.external_refs.test_task_id, r2TaskId);
      assert.equal(pDone.data.pipeline.external_refs.build_number, '101');
      assert.equal(pDone.data.pipeline.external_refs.variant_key, 'win11-x64');
      assert.deepEqual(
        [...pDone.data.pipeline.external_refs.linked_task_keys].sort(),
        [fixKey1, fixKey2].sort(),
      );
    } finally {
      await webhook.close();
    }
  });

  it('AC-2 & AC-3: cancel_test_run atomically cancels WP-*, and rerun after cancel reopens same WP-* cleanly', async () => {
    const createRes = await reqJson(env.instance, '/api/projects/agentpm/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-reg',
        variant_key: 'win11-x64',
        artifact: { version: '1.0.0', build_number: '7' },
      },
    });
    assert.equal(createRes.status, 201);
    const runTaskId = createRes.data.run.test_task_id;
    const wpKey = createRes.data.run.pipeline_key;
    assert.equal(wpKey, 'WP-APM-1');

    const cancelRes = await reqJson(env.instance, `/api/test-runs/${runTaskId}/cancel`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { reason: 'Superseded by hotfix build #8' },
    });
    assert.equal(cancelRes.status, 200);

    const pCanceled = await reqJson(env.instance, `/api/pipelines/${wpKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(pCanceled.data.pipeline.status, 'canceled');
    assert.equal(pCanceled.data.pipeline.canceled_reason, 'Superseded by hotfix build #8');
    assert.ok(pCanceled.data.steps.every((s: any) => s.status === 'canceled'));

    // Rerunning the canceled run with build #8 reopens the same WP-APM-1 without creating a duplicate WP-*
    const rerunAfterCancel = await reqJson(env.instance, `/api/test-runs/${runTaskId}/rerun`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { rerun_mode: 'full', build_number: '8' },
    });
    assert.equal(rerunAfterCancel.status, 201);
    assert.equal(rerunAfterCancel.data.run.pipeline_key, wpKey);

    const pReopened = await reqJson(env.instance, `/api/pipelines/${wpKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(pReopened.data.pipeline.status, 'running');
    assert.equal(pReopened.data.pipeline.canceled_at, null);
    assert.equal(pReopened.data.pipeline.external_refs.build_number, '8');
    assert.deepEqual(
      pReopened.data.steps.map((s: any) => [s.step_key, s.status]),
      [
        ['auto_stages', 'running'],
        ['human_signoff', 'pending'],
        ['release_summary', 'pending'],
      ],
    );

    // Clean up by canceling the reopened run so agentpm has no lingering active run for next test
    await reqJson(
      env.instance,
      `/api/test-runs/${rerunAfterCancel.data.run.test_task_id}/cancel`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { reason: 'Test cleanup' },
      },
    );
  });

  it('AC-1 & AC-3: explicit pipeline_id attaches custom multi-step pipeline & preserves backwards compatibility of explicit pipeline APIs', async () => {
    // Explicitly create a custom 4-step release pipeline via existing REST API
    const customPipe = await reqJson(env.instance, '/api/projects/agentpm/pipelines', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        name: 'Custom Release v1.2 Pipeline',
        pipeline_type: 'release',
        idempotency_key: 'apm-custom-v1.2',
        steps: [
          { step_key: 'build', title: 'Build Artifact', stage_type: 'build' },
          { step_key: 'test_hub', title: 'Test Hub Gate', stage_type: 'test_hub' },
          { step_key: 'human_signoff', title: 'Release Signoff', stage_type: 'human_signoff' },
          { step_key: 'publish', title: 'Publish Production', stage_type: 'release' },
        ],
        external_refs: { build_number: '12', branch: 'main' },
      },
    });
    assert.equal(customPipe.status, 201);
    const customKey = customPipe.data.pipeline.pipeline_key;
    assert.equal(customKey, 'WP-APM-2');

    // Advance 'build' step via existing explicit advance API
    const advBuild = await reqJson(env.instance, `/api/pipelines/${customKey}/advance`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { step_key: 'build', action: 'complete', auto_start_next: true },
    });
    assert.equal(advBuild.status, 200);
    assert.equal(advBuild.data.pipeline.current_step_key, 'test_hub');

    // Reject cross-project explicit pipeline_id (400 PIPELINE_PROJECT_MISMATCH)
    const crossProj = await reqJson(env.instance, '/api/projects/scenevoca/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-reg',
        pipeline_id: customKey,
        artifact: { version: '1.2.0', build_number: '12' },
      },
    });
    assert.equal(crossProj.status, 400);
    assert.equal(crossProj.data.error, 'PIPELINE_PROJECT_MISMATCH');

    // Reject unknown explicit pipeline_id (404 PIPELINE_NOT_FOUND)
    const unknownPipe = await reqJson(env.instance, '/api/projects/agentpm/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-reg',
        pipeline_id: 'WP-APM-9999',
        artifact: { version: '1.2.0', build_number: '12' },
      },
    });
    assert.equal(unknownPipe.status, 404);
    assert.equal(unknownPipe.data.error, 'PIPELINE_NOT_FOUND');

    // Create Test Run explicitly attached to WP-APM-2
    const runRes = await reqJson(env.instance, '/api/projects/agentpm/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-reg',
        pipeline_id: customKey,
        variant_key: 'win11-x64',
        artifact: { version: '1.2.0', build_number: '12' },
      },
    });
    assert.equal(runRes.status, 201);
    assert.equal(runRes.data.run.pipeline_key, customKey);
    const runTaskId = runRes.data.run.test_task_id;

    // Pass all 3 cases
    for (let i = 0; i < 3; i++) {
      const cl = await reqJson(env.instance, `/api/test-runs/${runTaskId}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { agent_name: 'ci-bot', host: 'mac-1' },
      });
      await reqJson(env.instance, `/api/test-executions/${cl.data.execution.id}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: { result: 'passed', summary: 'ok' },
      });
    }

    // Custom pipeline completes test_hub, leaving human_signoff/publish for explicit orchestration
    const afterCustom = await reqJson(env.instance, `/api/pipelines/${customKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(afterCustom.data.pipeline.status, 'stalled');
    assert.equal(afterCustom.data.pipeline.recovery_action, 'trigger_next_step');
    assert.equal(afterCustom.data.pipeline.current_step_key, 'human_signoff');
    assert.equal(
      afterCustom.data.steps.find((s: any) => s.step_key === 'test_hub').status,
      'completed',
    );
    assert.equal(
      afterCustom.data.steps.find((s: any) => s.step_key === 'publish').status,
      'pending',
    );

    // Explicit recover_workflow_pipeline & advance_workflow_step continue working unchanged (AC-3)
    const rec = await reqJson(env.instance, `/api/pipelines/${customKey}/recover`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { step_key: 'human_signoff', next_step_status: 'running', notify_webhook: false },
    });
    assert.equal(rec.status, 200);
    assert.equal(rec.data.pipeline.status, 'running');

    await reqJson(env.instance, `/api/pipelines/${customKey}/advance`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { step_key: 'human_signoff', action: 'complete', auto_start_next: true },
    });
    const fin = await reqJson(env.instance, `/api/pipelines/${customKey}/advance`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { step_key: 'publish', action: 'complete' },
    });
    assert.equal(fin.status, 200);
    assert.equal(fin.data.pipeline.status, 'completed');

    // Verify get_project_snapshot reflects auto & custom pipelines cleanly
    const snap = await reqJson(env.instance, '/api/projects/scenevoca/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snap.status, 200);
    assert.equal(snap.data.pipeline_counts.completed, 1);
  });

  it('AC-2: parallel stage only transitions to human_signoff when remaining automated cases finish', async () => {
    const createRes = await reqJson(env.instance, '/api/projects/agentpm/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-reg',
        artifact: { version: '1.3.0', build_number: '13' },
      },
    });
    assert.equal(createRes.status, 201);
    const runTaskId = createRes.data.run.test_task_id;
    const wpKey = createRes.data.run.pipeline_key;

    // Claim both parallel cases in stage_auto
    const c1 = await reqJson(env.instance, `/api/test-runs/${runTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'bot-1', host: 'mac-1' },
    });
    const c2 = await reqJson(env.instance, `/api/test-runs/${runTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'bot-2', host: 'mac-2' },
    });

    // Case 1 pauses for human while Case 2 is still running -> auto_stages remains running
    await reqJson(env.instance, `/api/test-executions/${c1.data.execution.id}/pause-for-human`, {
      method: 'POST',
      token: env.workerToken,
      body: { instruction_for_human: 'Approve modal', human_stage: 'awaiting_action' },
    });
    const midPipe = await reqJson(env.instance, `/api/pipelines/${wpKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(midPipe.data.pipeline.status, 'running');
    assert.equal(midPipe.data.pipeline.current_step_key, 'auto_stages');

    // Once Case 2 reports passed, no running/pending automated cases remain in stage_auto -> auto-transitions to human_signoff waiting_external!
    await reqJson(env.instance, `/api/test-executions/${c2.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'passed', summary: 'Case 2 passed' },
    });
    const waitPipe = await reqJson(env.instance, `/api/pipelines/${wpKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(waitPipe.data.pipeline.status, 'waiting_external');
    assert.equal(waitPipe.data.pipeline.current_step_key, 'human_signoff');
    assert.deepEqual(
      waitPipe.data.steps.map((s: any) => [s.step_key, s.status]),
      [
        ['auto_stages', 'completed'],
        ['human_signoff', 'waiting_external'],
        ['release_summary', 'pending'],
      ],
    );

    // Clean up active run
    await reqJson(env.instance, `/api/test-runs/${runTaskId}/cancel`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { reason: 'cleanup' },
    });
  });

  it('AC-2: 3 consecutive blocked rounds trigger automatic circuit breaker (needs_human_attention=true) on the same WP-*', async () => {
    const webhook = await startMockWebhookServer();
    try {
      await reqJson(env.instance, '/api/projects/agentpm/webhook-config', {
        method: 'PUT',
        token: env.adminToken,
        body: { enabled: true, url: webhook.url, dedupe_window_ms: 0 },
      });

      // Round 1 -> blocked (retry 1/3)
      const r1 = await reqJson(env.instance, '/api/projects/agentpm/test-runs', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          suite_id: 'release-reg',
          artifact: { version: '1.4.0', build_number: '1401' },
        },
      });
      assert.equal(r1.status, 201);
      const wpKey = r1.data.run.pipeline_key;

      let prevTaskId = r1.data.run.test_task_id;
      for (let round = 1; round <= 3; round++) {
        if (round > 1) {
          const rn = await reqJson(env.instance, `/api/test-runs/${prevTaskId}/rerun`, {
            method: 'POST',
            token: env.orchestratorToken,
            body: { rerun_mode: 'full', build_number: `140${round}` },
          });
          assert.equal(rn.status, 201);
          assert.equal(rn.data.run.pipeline_key, wpKey);
          prevTaskId = rn.data.run.test_task_id;
        }
        const cl1 = await reqJson(env.instance, `/api/test-runs/${prevTaskId}/claim`, {
          method: 'POST',
          token: env.workerToken,
          body: { agent_name: 'bot', host: 'mac' },
        });
        const cl2 = await reqJson(env.instance, `/api/test-runs/${prevTaskId}/claim`, {
          method: 'POST',
          token: env.workerToken,
          body: { agent_name: 'bot', host: 'mac' },
        });
        await reqJson(env.instance, `/api/test-executions/${cl1.data.execution.id}/report`, {
          method: 'POST',
          token: env.workerToken,
          body: { result: 'failed', summary: `Round ${round} failure` },
        });
        await reqJson(env.instance, `/api/test-executions/${cl2.data.execution.id}/report`, {
          method: 'POST',
          token: env.workerToken,
          body: { result: 'passed', summary: 'ok' },
        });
      }

      const pFinal = await reqJson(env.instance, `/api/pipelines/${wpKey}`, {
        token: env.orchestratorToken,
      });
      assert.equal(pFinal.data.pipeline.status, 'failed');
      assert.equal(pFinal.data.pipeline.retry_count, 3);
      assert.equal(pFinal.data.pipeline.needs_human_attention, true);
      assert.equal(pFinal.data.pipeline.recovery_action, 'escalate_human');

      await new Promise((r) => setTimeout(r, 120));
      assert.ok(
        webhook.received.some(
          (w) =>
            w.body.event_type === 'workflow_pipeline.circuit_broken' &&
            w.body.pipeline_key === wpKey,
        ),
        'Expected workflow_pipeline.circuit_broken webhook after 3 blocked rounds',
      );
    } finally {
      await webhook.close();
    }
  });
});
