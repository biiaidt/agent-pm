import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  ANDON_REASON_MAX_LENGTH,
  buildSuggestedNextSteps,
  classifyFailureMode,
  truncateAndonReason,
} from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';
import { markStaleRuns } from '../src/service.js';

interface TestEnv {
  tmpDir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  cleanup: () => void;
}

function setupEnv(prefix = 'agent-pm-apm19-'): TestEnv {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const instance = createApp({
    dataDir: tmpDir,
    adminPassword: 'test-admin-password',
    silentBootstrap: true,
    webDistDir: path.join(tmpDir, 'no-web-dist'),
  });

  const tokenFile = fs.readFileSync(path.join(tmpDir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(match, `Could not find ${label} token in bootstrap-tokens.txt`);
    return match[1];
  };

  return {
    tmpDir,
    instance,
    adminToken: extract('ADMIN'),
    orchestratorToken: extract('ORCHESTRATOR'),
    workerToken: extract('WORKER'),
    cleanup: () => {
      try {
        instance.close();
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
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
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await instance.app.request(`http://localhost${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function mcpCall(
  instance: AppInstance,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ status: number; rpc: any; parsed: any; isError: boolean }> {
  const res = await instance.app.request('http://localhost/mcp', {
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
      params: { name: toolName, arguments: args },
    }),
  });
  const text = await res.text();
  const rpc = JSON.parse(text);
  let parsed: any = null;
  if (rpc?.result?.content?.[0]?.text) {
    try {
      parsed = JSON.parse(rpc.result.content[0].text);
    } catch {
      parsed = rpc.result.content[0].text;
    }
  }
  return {
    status: res.status,
    rpc,
    parsed,
    isError: Boolean(rpc?.error || rpc?.result?.isError),
  };
}

function validReport(conversationId: string) {
  return {
    summary: 'Completed implementation and verified all unit/integration tests cleanly.',
    conversation_id: conversationId,
    requirement_matrix: [
      {
        criterion_id: 'AC-1',
        criterion_text: 'Core behavior verified',
        status: 'met',
        test_case: 'unit test suite',
        result: 'all passed',
        evidence_refs: [],
      },
    ],
    implementation_diffs: [],
    no_diff_confirmed: true,
    build_results: [{ repo: 'agent-pm', command: 'npm run build', exit_code: 0 }],
    test_results: [
      {
        level: 'L1_unit',
        name: 'unit suite',
        exit_code: 0,
        passed_count: 5,
        failed_count: 0,
        summary: 'All passed',
      },
    ],
    diff_summary: {
      repos: [
        {
          repo: 'agent-pm',
          files_changed: 2,
          insertions: 40,
          deletions: 5,
          changed_files: ['packages/server/src/service.ts'],
          touched_existing_tests: false,
        },
      ],
    },
  };
}

describe('APM-19 AC-4: classifyFailureMode priority & differentiated suggested_next_steps', () => {
  it('classifies each individual failure mode accurately', () => {
    // oom variants
    assert.equal(classifyFailureMode({ errorText: 'FATAL ERROR: JavaScript heap out of memory' }), 'oom');
    assert.equal(classifyFailureMode({ errorText: 'Pod terminated with OOMKilled' }), 'oom');
    assert.equal(classifyFailureMode({ errorText: 'Worker process exited with exit code 137' }), 'oom');
    assert.equal(classifyFailureMode({ exitCode: 137, errorText: 'killed' }), 'oom');

    // cap-hit variants (70-80 min window and custom maxDurationMs)
    assert.equal(classifyFailureMode({ durationMs: 70 * 60_000 }), 'cap-hit');
    assert.equal(classifyFailureMode({ durationMs: 75 * 60_000 }), 'cap-hit');
    assert.equal(classifyFailureMode({ durationMs: 80 * 60_000 }), 'cap-hit');
    assert.equal(classifyFailureMode({ durationMs: 95 * 60_000 }), 'cap-hit');
    assert.equal(
      classifyFailureMode({ durationMs: 45 * 60_000, maxDurationMs: 40 * 60_000 }),
      'cap-hit',
    );
    assert.equal(classifyFailureMode({ durationMs: 69 * 60_000 }), 'unknown');

    // tool-error variants
    assert.equal(classifyFailureMode({ errorText: 'Anthropic API error: tool_use_failed' }), 'tool-error');
    assert.equal(classifyFailureMode({ errorText: 'MCP invocation returned tool-error' }), 'tool-error');

    // network-drop variants
    for (const msg of [
      'Network failure during upload',
      'read ECONNRESET',
      'connect ETIMEDOUT 10.0.0.1:443',
      'socket hang up',
      'getaddrinfo ENOTFOUND dns lookup error',
      'TypeError: fetch failed',
      'WebSocket disconnected unexpectedly',
    ]) {
      assert.equal(classifyFailureMode({ errorText: msg }), 'network-drop', `Expected network-drop for "${msg}"`);
    }

    // no-handoff & unknown
    assert.equal(
      classifyFailureMode({ errorText: 'Worker exited silently', noHandoff: true }),
      'no-handoff',
    );
    assert.equal(classifyFailureMode({ errorText: 'Unhandled parser assertion', noHandoff: false }), 'unknown');
    assert.equal(classifyFailureMode({}), 'unknown');
  });

  it('enforces strict priority: oom > cap-hit > tool-error > network-drop > no-handoff > unknown', () => {
    // All signals present -> oom wins
    assert.equal(
      classifyFailureMode({
        errorText: 'OOMKilled after tool_use_failed and ECONNRESET',
        durationMs: 75 * 60_000,
        noHandoff: true,
      }),
      'oom',
    );

    // Without oom -> cap-hit beats tool-error, network-drop, no-handoff
    assert.equal(
      classifyFailureMode({
        errorText: 'tool_use_failed and fetch failed ECONNRESET',
        durationMs: 75 * 60_000,
        noHandoff: true,
      }),
      'cap-hit',
    );

    // Without oom & cap-hit -> tool-error beats network-drop & no-handoff
    assert.equal(
      classifyFailureMode({
        errorText: 'tool_use_failed while socket disconnected',
        durationMs: 120_000,
        noHandoff: true,
      }),
      'tool-error',
    );

    // Without oom, cap-hit & tool-error -> network-drop beats no-handoff
    assert.equal(
      classifyFailureMode({
        errorText: 'fetch failed due to ETIMEDOUT',
        durationMs: 120_000,
        noHandoff: true,
      }),
      'network-drop',
    );

    // Without above -> no-handoff beats unknown
    assert.equal(
      classifyFailureMode({
        errorText: 'Run stopped cleanly without report',
        durationMs: 120_000,
        noHandoff: true,
      }),
      'no-handoff',
    );
  });

  it('produces differentiated suggested_next_steps per mode and escalates to blocked at max_retries', () => {
    const oomSteps = buildSuggestedNextSteps('oom', { retryCount: 0, maxRetries: 2 });
    assert.ok(oomSteps.some((s) => s.includes('缩范围拆单')));
    assert.ok(!oomSteps.some((s) => s.includes('转为 blocked')));

    const capSteps = buildSuggestedNextSteps('cap-hit', { retryCount: 1, maxRetries: 2 });
    assert.ok(capSteps.some((s) => s.includes('缩范围拆单')));
    assert.ok(!capSteps.some((s) => s.includes('转为 blocked')));

    const toolSteps = buildSuggestedNextSteps('tool-error', { retryCount: 0, maxRetries: 2 });
    assert.ok(toolSteps.some((s) => s.includes('换模型')));

    const netSteps = buildSuggestedNextSteps('network-drop', { retryCount: 0, maxRetries: 2 });
    assert.ok(netSteps.some((s) => s.includes('原样重试')));

    const noHandoffSteps = buildSuggestedNextSteps('no-handoff', {
      retryCount: 0,
      maxRetries: 2,
      missingSections: ['requirement_matrix', 'build_results'],
    });
    assert.ok(noHandoffSteps.some((s) => s.includes('requirement_matrix')));

    const maxedSteps = buildSuggestedNextSteps('network-drop', { retryCount: 2, maxRetries: 2 });
    assert.ok(maxedSteps[0].includes('blocked'));
    assert.ok(maxedSteps[0].includes('max_retries'));
    assert.ok(maxedSteps.some((s) => s.includes('原样重试')));
  });

  it('truncates Andon reason cleanly to <= 500 characters', () => {
    const longReason = 'A'.repeat(650);
    const truncated = truncateAndonReason(longReason);
    assert.ok(truncated.length <= ANDON_REASON_MAX_LENGTH);
    assert.equal(truncated.length, 500);
    assert.ok(truncated.endsWith('…'));
  });
});

describe('APM-19 AC-1 & AC-2: Andon persistence, RBAC, REST/MCP & claim gates', () => {
  let env: TestEnv;

  before(async () => {
    env = setupEnv('agent-pm-apm19-andon-');
    for (const proj of [
      { id: 'alpha', key_prefix: 'AL', name: 'Alpha Project', max_concurrency: 3 },
      { id: 'beta', key_prefix: 'BT', name: 'Beta Project', max_concurrency: 3 },
    ]) {
      const r = await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        token: env.adminToken,
        body: proj,
      });
      assert.equal(r.status, 201);
    }
  });

  after(() => {
    env.cleanup();
  });

  it('AC-1: validates non-empty reason, truncates >500 chars, records metadata, enforces worker 403 on clear_andon & persists across restart', async () => {
    // Initial status is inactive
    const initStatus = await reqJson(env.instance, '/api/andon?project_id=alpha', {
      token: env.workerToken,
    });
    assert.equal(initStatus.status, 200);
    assert.equal(initStatus.data.active, false);
    assert.equal(initStatus.data.global.active, false);
    assert.equal(initStatus.data.project.active, false);

    // Empty / whitespace reason rejected with 400
    const emptyRes = await reqJson(env.instance, '/api/projects/alpha/andon/raise', {
      method: 'POST',
      token: env.workerToken,
      body: { reason: '    ' },
    });
    assert.equal(emptyRes.status, 400);
    assert.equal(emptyRes.data.error, 'VALIDATION_ERROR');

    // Secret in reason rejected with 422
    const leakRes = await reqJson(env.instance, '/api/projects/alpha/andon/raise', {
      method: 'POST',
      token: env.workerToken,
      body: { reason: `Leaked key ghp_${'1234567890abcdefghij1234567890'}` },
    });
    assert.equal(leakRes.status, 422);
    assert.equal(leakRes.data.error, 'SECRET_LEAK_DETECTED');

    // Worker raises project Andon with >500-char reason + source_run_id
    const overlong = `CI pipeline broken across all builds: ${'X'.repeat(600)}`;
    const raiseProj = await reqJson(env.instance, '/api/projects/alpha/andon/raise', {
      method: 'POST',
      token: env.workerToken,
      body: { reason: overlong, source_run_id: 'run-source-001' },
    });
    assert.equal(raiseProj.status, 200);
    assert.equal(raiseProj.data.active, true);
    assert.equal(raiseProj.data.scope, 'project');
    assert.equal(raiseProj.data.project_id, 'alpha');
    assert.equal(raiseProj.data.raised_by, 'bootstrap-worker');
    assert.ok(typeof raiseProj.data.raised_at === 'string' && raiseProj.data.raised_at.length > 0);
    assert.equal(raiseProj.data.source_run_id, 'run-source-001');
    assert.equal(raiseProj.data.cleared_at, null);
    assert.equal(raiseProj.data.cleared_by, null);
    assert.ok(raiseProj.data.reason.length <= 500);
    assert.ok(raiseProj.data.reason.startsWith('CI pipeline broken'));

    // Worker cannot clear project Andon via REST (403 FORBIDDEN)
    const workerClearRest = await reqJson(env.instance, '/api/projects/alpha/andon/clear', {
      method: 'POST',
      token: env.workerToken,
      body: {},
    });
    assert.equal(workerClearRest.status, 403);
    assert.equal(workerClearRest.data.error, 'FORBIDDEN');

    // Worker cannot clear via MCP (403 FORBIDDEN)
    const workerClearMcp = await mcpCall(env.instance, env.workerToken, 'clear_andon', {
      scope: 'project',
      project_id: 'alpha',
    });
    assert.equal(workerClearMcp.isError, true);
    assert.equal(workerClearMcp.parsed.status, 403);
    assert.equal(workerClearMcp.parsed.error, 'FORBIDDEN');

    // Scoped token cannot touch another project or global Andon (403 PROJECT_SCOPE_DENIED)
    const scopedTokRes = await reqJson(env.instance, '/api/tokens', {
      method: 'POST',
      token: env.adminToken,
      body: { name: 'alpha-only-orch', role: 'orchestrator', project_ids: ['alpha'] },
    });
    assert.equal(scopedTokRes.status, 201);
    const alphaOnlyToken = scopedTokRes.data.token as string;

    const crossProj = await reqJson(env.instance, '/api/projects/beta/andon/raise', {
      method: 'POST',
      token: alphaOnlyToken,
      body: { reason: 'should be denied' },
    });
    assert.equal(crossProj.status, 403);
    assert.equal(crossProj.data.error, 'PROJECT_SCOPE_DENIED');

    const scopedGlobal = await reqJson(env.instance, '/api/andon/raise', {
      method: 'POST',
      token: alphaOnlyToken,
      body: { scope: 'global', reason: 'should be denied' },
    });
    assert.equal(scopedGlobal.status, 403);
    assert.equal(scopedGlobal.data.error, 'PROJECT_SCOPE_DENIED');

    // Verify persistence across DB reopen
    const reopened = createApp({
      dataDir: env.tmpDir,
      adminPassword: 'test-admin-password',
      silentBootstrap: true,
      webDistDir: path.join(env.tmpDir, 'no-web-dist'),
    });
    try {
      const persisted = await reqJson(reopened, '/api/andon?project_id=alpha', {
        token: env.orchestratorToken,
      });
      assert.equal(persisted.status, 200);
      assert.equal(persisted.data.active, true);
      assert.equal(persisted.data.scope, 'project');
      assert.equal(persisted.data.source_run_id, 'run-source-001');
      assert.equal(persisted.data.raised_by, 'bootstrap-worker');
    } finally {
      reopened.close();
    }

    // Orchestrator clears project Andon via MCP
    const clearMcp = await mcpCall(env.instance, env.orchestratorToken, 'clear_andon', {
      scope: 'project',
      project_id: 'alpha',
      note: 'CI pipeline restored',
    });
    assert.equal(clearMcp.isError, false);
    assert.equal(clearMcp.parsed.active, false);
    assert.equal(clearMcp.parsed.project.active, false);
    assert.equal(clearMcp.parsed.project.cleared_by, 'bootstrap-orchestrator');
    assert.ok(typeof clearMcp.parsed.project.cleared_at === 'string');

    // Global Andon raise & clear via MCP + REST
    const raiseGlobalMcp = await mcpCall(env.instance, env.orchestratorToken, 'raise_andon', {
      scope: 'global',
      reason: 'Upstream package registry outage',
    });
    assert.equal(raiseGlobalMcp.isError, false);
    assert.equal(raiseGlobalMcp.parsed.active, true);
    assert.equal(raiseGlobalMcp.parsed.scope, 'global');

    const statusMcp = await mcpCall(env.instance, env.workerToken, 'get_andon_status', {
      project_id: 'beta',
    });
    assert.equal(statusMcp.isError, false);
    assert.equal(statusMcp.parsed.active, true);
    assert.equal(statusMcp.parsed.scope, 'global');
    assert.equal(statusMcp.parsed.global.active, true);
    assert.equal(statusMcp.parsed.project.active, false);

    // Worker cannot clear global Andon via REST
    const workerClearGlobal = await reqJson(env.instance, '/api/andon/clear', {
      method: 'POST',
      token: env.workerToken,
    });
    assert.equal(workerClearGlobal.status, 403);
    assert.equal(workerClearGlobal.data.error, 'FORBIDDEN');

    // Admin clears global Andon via REST (empty body supported)
    const adminClearGlobal = await reqJson(env.instance, '/api/andon/clear', {
      method: 'POST',
      token: env.adminToken,
    });
    assert.equal(adminClearGlobal.status, 200);
    assert.equal(adminClearGlobal.data.active, false);
    assert.equal(adminClearGlobal.data.global.active, false);
    assert.equal(adminClearGlobal.data.global.cleared_by, 'bootstrap-admin');
  });

  it('AC-2: active project/global Andon blocks claim_task & claim_next_test_case with 409 ANDON_ACTIVE, allows running work to finish, and surfaces in get_project_snapshot', async () => {
    // Create tasks in alpha and beta
    const alRunning = await reqJson(env.instance, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Already running alpha task' },
    });
    const alQueued = await reqJson(env.instance, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Queued alpha task' },
    });
    const btQueued = await reqJson(env.instance, '/api/projects/beta/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Queued beta task' },
    });
    assert.equal(alRunning.status, 201);
    assert.equal(alQueued.status, 201);
    assert.equal(btQueued.status, 201);

    // Claim alRunning BEFORE Andon is raised
    const activeClaim = await reqJson(env.instance, `/api/tasks/${alRunning.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w-active', conversation_id: 'conv-active' },
    });
    assert.equal(activeClaim.status, 201);
    const activeRunId = activeClaim.data.run.id as string;

    // Setup Test Hub suite & run in alpha with 2 parallel cases; claim case 1 BEFORE Andon
    const imp = await reqJson(env.instance, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suites: [
          {
            suite_key: 'andon-suite',
            name: 'Andon Gate Suite',
            stages: [
              {
                stage_key: 's1',
                name: 'Parallel Stage',
                mode: 'parallel',
                cases: [
                  { case_key: 'c1', title: 'Case 1', instructions: 'Run c1' },
                  { case_key: 'c2', title: 'Case 2', instructions: 'Run c2' },
                ],
              },
            ],
          },
        ],
      },
    });
    assert.equal(imp.status, 200);

    const tr = await reqJson(env.instance, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suite_id: 'andon-suite', artifact: { version: '1.0.0' } },
    });
    assert.equal(tr.status, 201);
    const testTaskId = tr.data.run.test_task_id as string;

    const claimCase1 = await reqJson(env.instance, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'test-w1', host: 'mac' },
    });
    assert.equal(claimCase1.status, 200);
    assert.equal(claimCase1.data.status, 'assigned');
    const runningExecId = claimCase1.data.execution.id as string;

    // Raise project-level Andon on alpha
    const raiseRes = await reqJson(env.instance, '/api/projects/alpha/andon/raise', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { reason: 'Alpha baseline migration failure', source_run_id: activeRunId },
    });
    assert.equal(raiseRes.status, 200);
    const raisedAt = raiseRes.data.raised_at as string;

    // get_project_snapshot exposes compact top-level andon object (REST & MCP)
    const snapAlpha = await reqJson(env.instance, '/api/projects/alpha/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapAlpha.status, 200);
    assert.deepEqual(snapAlpha.data.andon, {
      active: true,
      scope: 'project',
      reason: 'Alpha baseline migration failure',
      raised_by: 'bootstrap-orchestrator',
      raised_at: raisedAt,
      source_run_id: activeRunId,
    });

    const snapBeta = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
      project_id: 'beta',
    });
    assert.equal(snapBeta.isError, false);
    assert.equal(snapBeta.parsed.andon.active, false);
    assert.equal(snapBeta.parsed.andon.scope, null);

    // claim_task on alpha rejected with 409 ANDON_ACTIVE (REST & MCP)
    const blockedClaimRest = await reqJson(env.instance, `/api/tasks/${alQueued.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w2', conversation_id: 'conv-2' },
    });
    assert.equal(blockedClaimRest.status, 409);
    assert.equal(blockedClaimRest.data.error, 'ANDON_ACTIVE');
    assert.equal(blockedClaimRest.data.details.reason, 'Alpha baseline migration failure');
    assert.equal(blockedClaimRest.data.details.raised_by, 'bootstrap-orchestrator');
    assert.equal(blockedClaimRest.data.details.raised_at, raisedAt);

    const blockedClaimMcp = await mcpCall(env.instance, env.workerToken, 'claim_task', {
      task_key: alQueued.data.key,
      host: 'mac',
      agent_name: 'w2',
      conversation_id: 'conv-2',
    });
    assert.equal(blockedClaimMcp.isError, true);
    assert.equal(blockedClaimMcp.parsed.status, 409);
    assert.equal(blockedClaimMcp.parsed.error, 'ANDON_ACTIVE');
    assert.equal(blockedClaimMcp.parsed.details.reason, 'Alpha baseline migration failure');
    assert.equal(blockedClaimMcp.parsed.details.raised_by, 'bootstrap-orchestrator');
    assert.equal(blockedClaimMcp.parsed.details.raised_at, raisedAt);

    // claim_next_test_case on alpha rejected with 409 ANDON_ACTIVE (REST & MCP)
    const blockedTestClaimRest = await reqJson(env.instance, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'test-w2', host: 'mac' },
    });
    assert.equal(blockedTestClaimRest.status, 409);
    assert.equal(blockedTestClaimRest.data.error, 'ANDON_ACTIVE');
    assert.equal(blockedTestClaimRest.data.details.reason, 'Alpha baseline migration failure');
    assert.equal(blockedTestClaimRest.data.details.raised_by, 'bootstrap-orchestrator');
    assert.equal(blockedTestClaimRest.data.details.raised_at, raisedAt);

    const blockedTestClaimMcp = await mcpCall(env.instance, env.workerToken, 'claim_next_test_case', {
      test_task_id: testTaskId,
      agent_name: 'test-w2',
      host: 'mac',
    });
    assert.equal(blockedTestClaimMcp.isError, true);
    assert.equal(blockedTestClaimMcp.parsed.status, 409);
    assert.equal(blockedTestClaimMcp.parsed.error, 'ANDON_ACTIVE');
    assert.equal(blockedTestClaimMcp.parsed.details.reason, 'Alpha baseline migration failure');

    // Already-running agent run CAN still heartbeat AND submit_run_report while Andon is active!
    const hbRes = await reqJson(env.instance, `/api/runs/${activeRunId}/heartbeat`, {
      method: 'POST',
      token: env.workerToken,
      body: { phase: 'testing', note: 'Finishing in-flight work cleanly during Andon' },
    });
    assert.equal(hbRes.status, 200);
    assert.equal(hbRes.data.run.status, 'testing');

    const submitRes = await reqJson(env.instance, `/api/runs/${activeRunId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: validReport('conv-active'),
    });
    assert.equal(submitRes.status, 200);
    assert.equal(submitRes.data.run.status, 'submitted');
    assert.equal(submitRes.data.task.status, 'in_audit');

    // Already-running test execution CAN still heartbeat and report while Andon is active!
    const testHb = await reqJson(env.instance, `/api/test-executions/${runningExecId}/heartbeat`, {
      method: 'POST',
      token: env.workerToken,
      body: { phase_note: 'Completing c1 during Andon' },
    });
    assert.equal(testHb.status, 200);

    const testRep = await reqJson(env.instance, `/api/test-executions/${runningExecId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'passed', summary: 'Case 1 passed cleanly' },
    });
    assert.equal(testRep.status, 200);
    assert.equal(testRep.data.execution.status, 'passed');

    // Project alpha Andon does NOT block beta
    const betaClaim = await reqJson(env.instance, `/api/tasks/${btQueued.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w-beta', conversation_id: 'conv-beta' },
    });
    assert.equal(betaClaim.status, 201);

    // Clear alpha project Andon, then raise GLOBAL Andon -> blocks BOTH alpha and beta!
    await reqJson(env.instance, '/api/projects/alpha/andon/clear', {
      method: 'POST',
      token: env.orchestratorToken,
    });
    const raiseGlobal = await reqJson(env.instance, '/api/andon/raise', {
      method: 'POST',
      token: env.adminToken,
      body: { scope: 'global', reason: 'Global auth outage' },
    });
    assert.equal(raiseGlobal.status, 200);

    const globalBlockTask = await reqJson(env.instance, `/api/tasks/${alQueued.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w3', conversation_id: 'conv-3' },
    });
    assert.equal(globalBlockTask.status, 409);
    assert.equal(globalBlockTask.data.error, 'ANDON_ACTIVE');
    assert.equal(globalBlockTask.data.details.scope, 'global');
    assert.equal(globalBlockTask.data.details.reason, 'Global auth outage');

    const globalBlockTest = await reqJson(env.instance, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'test-w3', host: 'mac' },
    });
    assert.equal(globalBlockTest.status, 409);
    assert.equal(globalBlockTest.data.error, 'ANDON_ACTIVE');
    assert.equal(globalBlockTest.data.details.scope, 'global');

    // Clear global Andon -> claims succeed again!
    await reqJson(env.instance, '/api/andon/clear', {
      method: 'POST',
      token: env.adminToken,
    });

    const resumedTaskClaim = await reqJson(env.instance, `/api/tasks/${alQueued.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w3', conversation_id: 'conv-3' },
    });
    assert.equal(resumedTaskClaim.status, 201);

    const resumedTestClaim = await reqJson(env.instance, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'test-w3', host: 'mac' },
    });
    assert.equal(resumedTestClaim.status, 200);
    assert.equal(resumedTestClaim.data.status, 'assigned');
    assert.equal(resumedTestClaim.data.execution.case_key, 'c2');
  });
});

describe('APM-19 AC-3: Synthetic Failure Handoff & Finished-No-Handoff engine', () => {
  let env: TestEnv;

  before(async () => {
    env = setupEnv('agent-pm-apm19-handoff-');
    const r = await reqJson(env.instance, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: {
        id: 'hf-proj',
        key_prefix: 'HF',
        name: 'Failure Handoff Project',
        max_concurrency: 5,
        max_retries: 2,
      },
    });
    assert.equal(r.status, 201);
  });

  after(() => {
    env.cleanup();
  });

  it('synthesizes & persists failure_handoff on markStaleRuns + recover_stale_run and surfaces in get_task_detail & get_project_snapshot', async () => {
    const tRes = await reqJson(env.instance, '/api/projects/hf-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Stale OOM task', max_retries: 2 },
    });
    assert.equal(tRes.status, 201);
    const taskKey = tRes.data.key as string;

    const claim = await reqJson(env.instance, `/api/tasks/${taskKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w-oom', conversation_id: 'conv-oom' },
    });
    assert.equal(claim.status, 201);
    const runId = claim.data.run.id as string;

    await reqJson(env.instance, `/api/runs/${runId}/heartbeat`, {
      method: 'POST',
      token: env.workerToken,
      body: { phase: 'building', note: 'Compiling large bundle' },
    });

    // Force lease into the past and run stale sweeper
    const pastIso = new Date(Date.now() - 120_000).toISOString();
    env.instance.db
      .prepare('UPDATE agent_runs SET lease_expires_at = ? WHERE id = ?')
      .run(pastIso, runId);

    const staled = markStaleRuns(env.instance.db);
    assert.ok(staled.includes(runId));

    // Snapshot stale_runs immediately surfaces synthetic stale_detected failure_handoff
    const snapStale = await reqJson(env.instance, '/api/projects/hf-proj/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapStale.status, 200);
    const staleEntry = snapStale.data.stale_runs.find((r: any) => r.id === runId);
    assert.ok(staleEntry, 'Expected run in snapshot.stale_runs');
    assert.ok(staleEntry.failure_handoff, 'Expected failure_handoff summary on stale run');
    assert.equal(staleEntry.failure_handoff.trigger, 'stale_detected');
    assert.equal(staleEntry.failure_handoff.failure_mode, 'no-handoff');
    assert.ok(staleEntry.failure_handoff.last_activity.includes('Compiling large bundle'));

    // Now orchestrator calls recover_stale_run via MCP with OOM error_detail and transitions task to blocked
    const recMcp = await mcpCall(env.instance, env.orchestratorToken, 'recover_stale_run', {
      run_id: runId,
      next_task_status: 'blocked',
      reason: 'Worker container died mid-build',
      error_detail: 'FATAL: process terminated by OOMKilled (exit code 137)',
      duration_ms: 420_000,
    });
    assert.equal(recMcp.isError, false);
    assert.equal(recMcp.parsed.task.status, 'blocked');
    assert.ok(recMcp.parsed.failure_handoff);
    assert.equal(recMcp.parsed.failure_handoff.trigger, 'recover_stale_run');
    assert.equal(recMcp.parsed.failure_handoff.failure_mode, 'oom');
    assert.equal(recMcp.parsed.failure_handoff.duration_ms, 420_000);
    assert.ok(recMcp.parsed.failure_handoff.truncated_error.includes('OOMKilled'));
    assert.ok(
      recMcp.parsed.failure_handoff.suggested_next_steps.some((s: string) =>
        s.includes('缩范围拆单'),
      ),
    );

    // get_task_detail exposes failure_handoff on the run bundle AND latest_failure_handoff at top level
    const detail = await reqJson(env.instance, `/api/tasks/${taskKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(detail.status, 200);
    assert.ok(detail.data.latest_failure_handoff);
    assert.equal(detail.data.latest_failure_handoff.failure_mode, 'oom');
    assert.equal(detail.data.runs[0].failure_handoff.id, detail.data.latest_failure_handoff.id);
    assert.equal(detail.data.runs[0].failure_handoff.trigger, 'recover_stale_run');

    // get_project_snapshot exposes latest_failure_handoff on queues.blocked summary
    const snapBlocked = await reqJson(env.instance, '/api/projects/hf-proj/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapBlocked.status, 200);
    const blockedItem = snapBlocked.data.queues.blocked.find((t: any) => t.key === taskKey);
    assert.ok(blockedItem, 'Expected blocked task in snapshot.queues.blocked');
    assert.ok(blockedItem.latest_failure_handoff);
    assert.equal(blockedItem.latest_failure_handoff.failure_mode, 'oom');
    assert.equal(blockedItem.latest_failure_handoff.duration_ms, 420_000);
  });

  it('synthesizes failure_handoff on abnormal termination without report (abort_run & updateTask) with cap-hit/tool-error/max_retries classification', async () => {
    // 1) abort_run with tool-error & retry_count == max_retries -> auto-recommends blocked
    const t1 = await reqJson(env.instance, '/api/projects/hf-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Tool error abort task', max_retries: 1 },
    });
    const key1 = t1.data.key as string;
    // Simulate retry_count = 1 (reached max_retries)
    env.instance.db.prepare('UPDATE tasks SET retry_count = 1 WHERE key = ?').run(key1);

    const c1 = await reqJson(env.instance, `/api/tasks/${key1}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w-tool', conversation_id: 'conv-tool' },
    });
    const run1Id = c1.data.run.id as string;

    const abortMcp = await mcpCall(env.instance, env.workerToken, 'abort_run', {
      run_id: run1Id,
      reason: 'Agent terminated abnormally after tool_use_failed',
      duration_ms: 90_000,
    });
    assert.equal(abortMcp.isError, false);
    assert.equal(abortMcp.parsed.run.status, 'aborted');
    assert.equal(abortMcp.parsed.task.status, 'blocked');
    assert.equal(abortMcp.parsed.failure_handoff.trigger, 'run_aborted');
    assert.equal(abortMcp.parsed.failure_handoff.failure_mode, 'tool-error');
    assert.ok(abortMcp.parsed.failure_handoff.suggested_next_steps[0].includes('blocked'));
    assert.ok(
      abortMcp.parsed.failure_handoff.suggested_next_steps.some((s: string) =>
        s.includes('换模型'),
      ),
    );

    // 2) abort_run with 75-minute duration -> cap-hit even if network error also present
    const t2 = await reqJson(env.instance, '/api/projects/hf-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Cap-hit abort task' },
    });
    const key2 = t2.data.key as string;
    const c2 = await reqJson(env.instance, `/api/tasks/${key2}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w-cap', conversation_id: 'conv-cap' },
    });
    const abortRest = await reqJson(env.instance, `/api/runs/${c2.data.run.id}/abort`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        reason: 'Socket disconnected after long run',
        duration_ms: 75 * 60_000,
        next_task_status: 'ready',
      },
    });
    assert.equal(abortRest.status, 200);
    assert.equal(abortRest.data.task.status, 'ready');
    assert.equal(abortRest.data.failure_handoff.failure_mode, 'cap-hit');
    assert.ok(
      abortRest.data.failure_handoff.suggested_next_steps.some((s: string) =>
        s.includes('缩范围拆单'),
      ),
    );

    // 3) Force-updating in_progress task to blocked without report aborts orphan run & creates failure_handoff
    const t3 = await reqJson(env.instance, '/api/projects/hf-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Force blocked mid-run task' },
    });
    const key3 = t3.data.key as string;
    const c3 = await reqJson(env.instance, `/api/tasks/${key3}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w-net', conversation_id: 'conv-net' },
    });
    assert.equal(c3.status, 201);

    const patchRes = await reqJson(env.instance, `/api/tasks/${key3}`, {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: {
        status: 'blocked',
        blocked_reason: 'Worker lost connection: ECONNRESET fetch failed',
      },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.active_run_id, null);

    const detail3 = await reqJson(env.instance, `/api/tasks/${key3}`, {
      token: env.orchestratorToken,
    });
    assert.equal(detail3.data.runs[0].run.status, 'aborted');
    assert.ok(detail3.data.latest_failure_handoff);
    assert.equal(detail3.data.latest_failure_handoff.trigger, 'run_aborted');
    assert.equal(detail3.data.latest_failure_handoff.failure_mode, 'network-drop');
    assert.ok(
      detail3.data.latest_failure_handoff.suggested_next_steps.some((s: string) =>
        s.includes('原样重试'),
      ),
    );
  });

  it('synthesizes & persists failure_handoff when submit_run_report lacks required structured sections (REST & MCP) and clears it once valid report succeeds', async () => {
    const tRes = await reqJson(env.instance, '/api/projects/hf-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Incomplete report handoff task' },
    });
    const taskKey = tRes.data.key as string;
    const cRes = await reqJson(env.instance, `/api/tasks/${taskKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w-no-handoff', conversation_id: 'conv-nh' },
    });
    const runId = cRes.data.run.id as string;

    // 1) Incomplete report via REST (missing requirement_matrix, build_results, test_results, diff_summary)
    const badRest = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { summary: 'Done.' },
    });
    assert.equal(badRest.status, 400);
    assert.equal(badRest.data.error, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(badRest.data.details.missing_sections));
    assert.ok(badRest.data.details.missing_sections.includes('requirement_matrix'));
    assert.ok(badRest.data.details.failure_handoff);
    assert.equal(badRest.data.details.failure_handoff.trigger, 'incomplete_report');
    assert.equal(badRest.data.details.failure_handoff.failure_mode, 'no-handoff');
    assert.ok(typeof badRest.data.details.failure_handoff.duration_ms === 'number');
    assert.ok(typeof badRest.data.details.failure_handoff.last_activity === 'string');
    assert.ok(Array.isArray(badRest.data.details.failure_handoff.suggested_next_steps));
    assert.ok(badRest.data.details.failure_handoff.suggested_next_steps.length > 0);

    // Persisted in get_task_detail
    const detailAfterRest = await reqJson(env.instance, `/api/tasks/${taskKey}`, {
      token: env.orchestratorToken,
    });
    assert.ok(detailAfterRest.data.latest_failure_handoff);
    assert.equal(detailAfterRest.data.latest_failure_handoff.trigger, 'incomplete_report');
    assert.equal(detailAfterRest.data.latest_failure_handoff.failure_mode, 'no-handoff');
    assert.ok(
      detailAfterRest.data.latest_failure_handoff.missing_sections.includes('build_results'),
    );

    // 2) Incomplete report via MCP (missing test_results & build_results)
    const badMcp = await mcpCall(env.instance, env.workerToken, 'submit_run_report', {
      run_id: runId,
      summary: 'Finished work without structured test or build sections.',
      conversation_id: 'conv-nh',
      requirement_matrix: [],
      implementation_diffs: [],
      no_diff_confirmed: true,
    });
    assert.equal(badMcp.isError, true);
    assert.equal(badMcp.parsed.status, 400);
    assert.equal(badMcp.parsed.error, 'VALIDATION_ERROR');
    assert.ok(badMcp.parsed.details.failure_handoff);
    assert.equal(badMcp.parsed.details.failure_handoff.trigger, 'incomplete_report');
    assert.equal(badMcp.parsed.details.failure_handoff.failure_mode, 'no-handoff');

    // 3) Submitting a complete valid report succeeds and clears the incomplete_report fallback
    const okRes = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: validReport('conv-nh'),
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.data.run.status, 'submitted');

    const detailAfterOk = await reqJson(env.instance, `/api/tasks/${taskKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(detailAfterOk.data.latest_failure_handoff, null);
    assert.equal(detailAfterOk.data.runs[0].failure_handoff, null);
    assert.ok(detailAfterOk.data.runs[0].report);
  });
});
