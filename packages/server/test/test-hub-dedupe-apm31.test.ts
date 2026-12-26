import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import type { TestRunDTO } from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';
import {
  extractTestRunConflict,
  filterTestHubRuns,
  getTestRunReasonBanner,
} from '../../web/src/testRunConflict.ts';

const execFileAsync = promisify(execFile);
const TICKET_CLI = path.resolve(
  import.meta.dirname,
  '../../../skills/agent-pm-ticket/scripts/ticket-cli.mjs',
);

interface TestEnv {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
}

function readBootstrapTokens(dataDir: string): {
  admin: string;
  orchestrator: string;
  worker: string;
} {
  const txt = fs.readFileSync(path.join(dataDir, 'bootstrap-tokens.txt'), 'utf8');
  const get = (role: string) => {
    const m = new RegExp(`^${role}\\s+\\([^)]+\\):\\s+(apm_[a-f0-9]+)$`, 'm').exec(txt);
    assert.ok(m, `missing ${role} bootstrap token`);
    return m[1];
  };
  return { admin: get('ADMIN'), orchestrator: get('ORCHESTRATOR'), worker: get('WORKER') };
}

async function req(
  app: AppInstance['app'],
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await app.request(urlPath, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function mcpCall(
  app: AppInstance['app'],
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await app.request('/mcp', {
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
  const body = (await res.json()) as Record<string, any>;
  const parsed = JSON.parse(body.result.content[0].text) as Record<string, any>;
  return { isError: body.result.isError === true, data: parsed };
}

function sampleSuite(suiteKey = 'release-gate') {
  return {
    suite_key: suiteKey,
    name: `Suite ${suiteKey}`,
    description: 'APM-31 atomic concurrency dedupe suite',
    default_rerun_mode: 'full',
    enabled: true,
    variants: [
      {
        variant_key: 'channel-dev-primary',
        name: 'Dev Primary Channel',
        description: 'Primary dev channel variant',
        test_scope_default: 'full',
        params: { channel: 'dev-primary' },
        overrides: [],
      },
      {
        variant_key: 'channel-beta-secondary',
        name: 'Beta Secondary Channel',
        description: 'Secondary beta channel variant',
        test_scope_default: 'full',
        params: { channel: 'beta-secondary' },
        overrides: [],
      },
    ],
    stages: [
      {
        stage_key: 'smoke',
        name: 'Smoke Stage',
        stage_order: 1,
        mode: 'serial',
        failure_policy: 'block_immediately',
        cases: [
          { case_key: 'c1', title: 'Install and launch', case_order: 1 },
        ],
      },
    ],
  };
}

async function setupEnv(): Promise<TestEnv> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm31-'));
  const instance = createApp({ dataDir: dir, silentBootstrap: true });
  const tokens = readBootstrapTokens(dir);

  for (const [id, keyPrefix, name] of [
    ['uninstaller', 'UNINST', 'Uninstaller'],
    ['secondproj', 'SEC', 'Second Project'],
  ] as const) {
    const pRes = await req(instance.app, '/api/projects', {
      method: 'POST',
      token: tokens.admin,
      body: { id, key_prefix: keyPrefix, name },
    });
    assert.equal(pRes.status, 201);
    const sRes = await req(instance.app, `/api/projects/${id}/test-suites/import`, {
      method: 'POST',
      token: tokens.orchestrator,
      body: { suites: [sampleSuite('release-gate'), sampleSuite('nightly-extra')] },
    });
    assert.equal(sRes.status, 200);
  }

  return {
    dir,
    instance,
    adminToken: tokens.admin,
    orchestratorToken: tokens.orchestrator,
    workerToken: tokens.worker,
  };
}

function getNextTestRunSeq(env: TestEnv, projectId: string): number {
  const row = env.instance.db
    .prepare('SELECT next_test_run_seq FROM projects WHERE id = ?')
    .get(projectId) as { next_test_run_seq: number };
  return Number(row.next_test_run_seq);
}

async function finishRunAs(
  env: TestEnv,
  testTaskId: string,
  outcome: 'passed' | 'failed',
): Promise<void> {
  const cl = await req(env.instance.app, `/api/test-runs/${testTaskId}/claim`, {
    method: 'POST',
    token: env.workerToken,
    body: { agent_name: 'runner-1', host: 'mac-box' },
  });
  assert.equal(cl.status, 200);
  assert.equal(cl.data.status, 'assigned');
  const rep = await req(env.instance.app, `/api/test-executions/${cl.data.execution.id}/report`, {
    method: 'POST',
    token: env.workerToken,
    body: {
      result: outcome,
      summary: outcome === 'passed' ? 'All checks passed' : 'Intentional block failure',
    },
  });
  assert.equal(rep.status, 200);
}

describe('APM-31: Test Hub atomic concurrency dedupe, idempotency, UI helpers & CLI', () => {
  let env: TestEnv;

  before(async () => {
    env = await setupEnv();
  });

  after(() => {
    env.instance.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  });

  it('AC-1: blocks active duplicate create_test_run (REST + MCP) with 409 ACTIVE_TEST_RUN_EXISTS, full existing_run, and zero seq burn; allows other variants/suites & post-cancel', async () => {
    const sha89 = 'a'.repeat(64);
    const seqBefore = getNextTestRunSeq(env, 'uninstaller');

    // 1. Create active run on (uninstaller, release-gate, channel-dev-primary)
    const first = await req(env.instance.app, '/api/projects/uninstaller/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-gate',
        variant_key: 'channel-dev-primary',
        artifact: { version: '2.5.0', build_number: '89', sha256: sha89 },
      },
    });
    assert.equal(first.status, 201);
    const firstKey = first.data.run.test_task_id as string;
    const firstId = first.data.run.id as string;
    assert.equal(firstKey, `TR-UNINST-${seqBefore}`);
    assert.equal(getNextTestRunSeq(env, 'uninstaller'), seqBefore + 1);

    // 2. Duplicate create via REST while queued -> 409 ACTIVE_TEST_RUN_EXISTS, no seq jump
    const dupRest = await req(env.instance.app, '/api/projects/uninstaller/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-gate',
        variant_key: 'channel-dev-primary',
        artifact: { version: '2.5.0', build_number: '89', sha256: sha89 },
      },
    });
    assert.equal(dupRest.status, 409);
    assert.equal(dupRest.data.code, 'ACTIVE_TEST_RUN_EXISTS');
    assert.equal(dupRest.data.error, 'ACTIVE_TEST_RUN_EXISTS');
    assert.equal(dupRest.data.existing_run.id, firstId);
    assert.equal(dupRest.data.existing_run.key, firstKey);
    assert.equal(dupRest.data.existing_run.test_task_id, firstKey);
    assert.equal(dupRest.data.existing_run.status, 'queued');
    assert.equal(dupRest.data.existing_run.variant_key, 'channel-dev-primary');
    assert.equal(dupRest.data.existing_run.round_no, 1);
    assert.ok(dupRest.data.existing_run.created_at);
    assert.equal(dupRest.data.details.existing_run.id, firstId);
    assert.equal(getNextTestRunSeq(env, 'uninstaller'), seqBefore + 1);

    // 3. Duplicate create via MCP while running -> 409 ACTIVE_TEST_RUN_EXISTS, no seq jump
    const cl = await req(env.instance.app, `/api/test-runs/${firstKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'w1', host: 'h1' },
    });
    assert.equal(cl.status, 200);
    const dupMcp = await mcpCall(env.instance.app, env.orchestratorToken, 'create_test_run', {
      project_id: 'uninstaller',
      suite_id: 'release-gate',
      variant_key: 'channel-dev-primary',
      artifact: { version: '2.5.0', build_number: '90' },
    });
    assert.equal(dupMcp.isError, true);
    assert.equal(dupMcp.data.status, 409);
    assert.equal(dupMcp.data.code, 'ACTIVE_TEST_RUN_EXISTS');
    assert.equal(dupMcp.data.existing_run.id, firstId);
    assert.equal(dupMcp.data.existing_run.status, 'running');
    assert.equal(getNextTestRunSeq(env, 'uninstaller'), seqBefore + 1);

    // 4. Different variant_key on the same suite IS allowed
    const otherVariant = await req(env.instance.app, '/api/projects/uninstaller/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-gate',
        variant_key: 'channel-beta-secondary',
        artifact: { version: '2.5.0', build_number: '89', sha256: sha89 },
      },
    });
    assert.equal(otherVariant.status, 201);
    assert.equal(otherVariant.data.run.seq, seqBefore + 1);

    // 5. Cancel both active runs -> canceled runs must NOT block creating a fresh run!
    const cancelFirst = await req(env.instance.app, `/api/test-runs/${firstKey}/cancel`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { reason: '主动取消历史测试单' },
    });
    assert.equal(cancelFirst.status, 200);
    assert.equal(cancelFirst.data.run.status, 'canceled');
    await req(env.instance.app, `/api/test-runs/${otherVariant.data.run.test_task_id}/cancel`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { reason: 'cleanup' },
    });

    const afterCancel = await req(env.instance.app, '/api/projects/uninstaller/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-gate',
        variant_key: 'channel-dev-primary',
        artifact: { version: '2.5.0', build_number: '89', sha256: sha89 },
      },
    });
    assert.equal(afterCancel.status, 201);
    assert.equal(afterCancel.data.run.seq, seqBefore + 2);

    // Block this run so it can serve as parent for AC-1 duplicate-rerun checks
    await finishRunAs(env, afterCancel.data.run.test_task_id, 'failed');
  });

  it('AC-1: blocks duplicate rerun for same parent + variant + artifact fingerprint (sha256 or build_number) with 409 DUPLICATE_RERUN_CONFLICT; canceled child does not block', async () => {
    const parentRes = await req(env.instance.app, '/api/projects/uninstaller/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'nightly-extra',
        variant_key: 'channel-dev-primary',
        artifact: { version: '3.0.0', build_number: '100', sha256: '1'.repeat(64) },
      },
    });
    assert.equal(parentRes.status, 201);
    const parentKey = parentRes.data.run.test_task_id as string;
    await finishRunAs(env, parentKey, 'failed');

    // Child rerun #1 with sha256
    const child1 = await req(env.instance.app, `/api/test-runs/${parentKey}/rerun`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        version: '3.0.0',
        build_number: '101',
        sha256: '2'.repeat(64),
      },
    });
    assert.equal(child1.status, 201);
    const child1Key = child1.data.run.test_task_id as string;
    await finishRunAs(env, child1Key, 'passed');

    const seqBeforeConflict = getNextTestRunSeq(env, 'uninstaller');

    // Same parent + same variant + same sha256 (even though child1 is terminal passed!) -> 409 DUPLICATE_RERUN_CONFLICT
    const dupSha = await mcpCall(env.instance.app, env.orchestratorToken, 'rerun_test_run', {
      parent_run_id: parentKey,
      version: '3.0.0',
      build_number: '999', // different build_number, SAME sha256
      sha256: '2'.repeat(64).toUpperCase(), // case-insensitive sha256 check
    });
    assert.equal(dupSha.isError, true);
    assert.equal(dupSha.data.status, 409);
    assert.equal(dupSha.data.code, 'DUPLICATE_RERUN_CONFLICT');
    assert.equal(dupSha.data.existing_run.test_task_id, child1Key);
    assert.equal(getNextTestRunSeq(env, 'uninstaller'), seqBeforeConflict);

    // Child rerun #2 with NO sha256, build_number='102' -> allowed because sha256/build differs
    const child2 = await req(env.instance.app, `/api/test-runs/${parentKey}/rerun`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        artifact: { version: '3.0.0', build_number: '102' },
      },
    });
    assert.equal(child2.status, 201);
    const child2Key = child2.data.run.test_task_id as string;
    await finishRunAs(env, child2Key, 'failed');

    const seqBeforeBuildConflict = getNextTestRunSeq(env, 'uninstaller');
    // Same parent + same variant + same build_number='102' (no sha256) -> 409 DUPLICATE_RERUN_CONFLICT
    const dupBuild = await req(env.instance.app, `/api/test-runs/${parentKey}/rerun`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        artifact: { version: '3.0.0', build_number: '102' },
      },
    });
    assert.equal(dupBuild.status, 409);
    assert.equal(dupBuild.data.code, 'DUPLICATE_RERUN_CONFLICT');
    assert.equal(dupBuild.data.existing_run.test_task_id, child2Key);
    assert.equal(getNextTestRunSeq(env, 'uninstaller'), seqBeforeBuildConflict);

    // Child rerun #3 with build_number='103', then canceled -> re-issuing build_number='103' succeeds!
    const child3 = await req(env.instance.app, `/api/test-runs/${parentKey}/rerun`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { artifact: { version: '3.0.0', build_number: '103' } },
    });
    assert.equal(child3.status, 201);
    await req(env.instance.app, `/api/test-runs/${child3.data.run.test_task_id}/cancel`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { reason: 'canceled before testing' },
    });

    const child3Retry = await req(env.instance.app, `/api/test-runs/${parentKey}/rerun`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { artifact: { version: '3.0.0', build_number: '103' } },
    });
    assert.equal(child3Retry.status, 201);
    await finishRunAs(env, child3Retry.data.run.test_task_id, 'passed');
  });

  it('AC-2: supports idempotency_key (project-scoped, deduplicated=true, no seq burn) and force_new / allow_concurrent escape hatches', async () => {
    const seqBefore = getNextTestRunSeq(env, 'uninstaller');
    const idemKey = 'idem-create-release-gate-v4-b1';

    const first = await req(env.instance.app, '/api/projects/uninstaller/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-gate',
        variant_key: 'channel-dev-primary',
        idempotency_key: idemKey,
        artifact: { version: '4.0.0', build_number: '401', sha256: '4'.repeat(64) },
      },
    });
    assert.equal(first.status, 201);
    assert.equal(first.data.deduplicated, undefined);
    assert.equal(first.data.run.idempotency_key, idemKey);
    assert.equal(getNextTestRunSeq(env, 'uninstaller'), seqBefore + 1);

    // Replay via REST returns 200 with deduplicated=true and identical run id
    const replayRest = await req(env.instance.app, '/api/projects/uninstaller/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-gate',
        variant_key: 'channel-dev-primary',
        idempotency_key: idemKey,
        artifact: { version: '4.0.0', build_number: '401', sha256: '4'.repeat(64) },
      },
    });
    assert.equal(replayRest.status, 200);
    assert.equal(replayRest.data.deduplicated, true);
    assert.equal(replayRest.data.run.id, first.data.run.id);
    assert.equal(replayRest.data.run.test_task_id, first.data.run.test_task_id);
    assert.equal(getNextTestRunSeq(env, 'uninstaller'), seqBefore + 1);

    // Replay via MCP returns deduplicated=true as well
    const replayMcp = await mcpCall(env.instance.app, env.orchestratorToken, 'create_test_run', {
      project_id: 'uninstaller',
      suite_id: 'release-gate',
      variant_key: 'channel-dev-primary',
      idempotency_key: idemKey,
      artifact: { version: '4.0.0', build_number: '401' },
    });
    assert.equal(replayMcp.isError, false);
    assert.equal(replayMcp.data.deduplicated, true);
    assert.equal(replayMcp.data.run.id, first.data.run.id);

    // Same idempotency_key in a DIFFERENT project is isolated and creates its own run
    const otherProj = await req(env.instance.app, '/api/projects/secondproj/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-gate',
        idempotency_key: idemKey,
        artifact: { version: '4.0.0', build_number: '401' },
      },
    });
    assert.equal(otherProj.status, 201);
    assert.notEqual(otherProj.data.run.id, first.data.run.id);

    // Escape hatch: force_new=true allows concurrent active run on same suite+variant
    const forced = await req(env.instance.app, '/api/projects/uninstaller/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'release-gate',
        variant_key: 'channel-dev-primary',
        force_new: true,
        artifact: { version: '4.0.0', build_number: '402' },
      },
    });
    assert.equal(forced.status, 201);
    assert.notEqual(forced.data.run.id, first.data.run.id);

    // Escape hatch: allow_concurrent=true also works (via MCP)
    const allowed = await mcpCall(env.instance.app, env.orchestratorToken, 'create_test_run', {
      project_id: 'uninstaller',
      suite_id: 'release-gate',
      variant_key: 'channel-dev-primary',
      allow_concurrent: true,
      artifact: { version: '4.0.0', build_number: '403' },
    });
    assert.equal(allowed.isError, false);
    assert.notEqual(allowed.data.run.id, forced.data.run.id);

    // Clean up active runs
    for (const k of [
      first.data.run.test_task_id,
      forced.data.run.test_task_id,
      allowed.data.run.test_task_id,
    ]) {
      await req(env.instance.app, `/api/test-runs/${k}/cancel`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { reason: 'cleanup' },
      });
    }
  });

  it('AC-5: real HTTP Promise.all concurrency race stress test (>= 8 concurrent requests) for create_test_run, rerun_test_run, idempotency_key, and CLI flags', async () => {
    const server = serve({ fetch: env.instance.app.fetch, hostname: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const headers = {
        Authorization: `Bearer ${env.orchestratorToken}`,
        'Content-Type': 'application/json',
      };

      // --- 1. Concurrent create_test_run (8 simultaneous requests, default mode) ---
      const seqBeforeCreate = getNextTestRunSeq(env, 'uninstaller');
      const createBurst = await Promise.all(
        Array.from({ length: 8 }, (_, idx) =>
          fetch(`${baseUrl}/api/projects/uninstaller/test-runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              suite_id: 'release-gate',
              variant_key: 'channel-dev-primary',
              artifact: { version: '5.0.0', build_number: '501', sha256: '5'.repeat(64) },
              note: `burst-${idx}`,
            }),
          }).then(async (r) => ({ status: r.status, body: (await r.json()) as any })),
        ),
      );
      const create201 = createBurst.filter((x) => x.status === 201);
      const create409 = createBurst.filter((x) => x.status === 409);
      assert.equal(create201.length, 1, 'strictly 1 run created in 8x concurrent burst');
      assert.equal(create409.length, 7, 'remaining 7 must return 409');
      const winnerKey = create201[0].body.run.test_task_id as string;
      for (const c of create409) {
        assert.equal(c.body.code, 'ACTIVE_TEST_RUN_EXISTS');
        assert.equal(c.body.existing_run.test_task_id, winnerKey);
      }
      assert.equal(
        getNextTestRunSeq(env, 'uninstaller'),
        seqBeforeCreate + 1,
        'next_test_run_seq must increment by strictly 1 with zero jump',
      );

      // Block winner so we can stress test rerun_test_run
      await finishRunAs(env, winnerKey, 'failed');

      // --- 2. Concurrent rerun_test_run (8 simultaneous requests, default mode) ---
      const seqBeforeRerun = getNextTestRunSeq(env, 'uninstaller');
      const rerunBurst = await Promise.all(
        Array.from({ length: 8 }, (_, idx) =>
          fetch(`${baseUrl}/api/test-runs/${encodeURIComponent(winnerKey)}/rerun`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              version: '5.0.0',
              build_number: '502',
              sha256: '6'.repeat(64),
              note: `rerun-burst-${idx}`,
            }),
          }).then(async (r) => ({ status: r.status, body: (await r.json()) as any })),
        ),
      );
      const rerun201 = rerunBurst.filter((x) => x.status === 201);
      const rerun409 = rerunBurst.filter((x) => x.status === 409);
      assert.equal(rerun201.length, 1, 'strictly 1 rerun created in 8x concurrent burst');
      assert.equal(rerun409.length, 7, 'remaining 7 reruns must return 409');
      const rerunWinnerKey = rerun201[0].body.run.test_task_id as string;
      for (const c of rerun409) {
        assert.equal(c.body.code, 'DUPLICATE_RERUN_CONFLICT');
        assert.equal(c.body.existing_run.test_task_id, rerunWinnerKey);
      }
      assert.equal(getNextTestRunSeq(env, 'uninstaller'), seqBeforeRerun + 1);

      // Cancel rerunWinnerKey so we can test concurrent idempotency_key burst on same parent+build
      await req(env.instance.app, `/api/test-runs/${rerunWinnerKey}/cancel`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { reason: 'reset for idempotency burst' },
      });

      // --- 3. Concurrent rerun_test_run WITH idempotency_key (8 simultaneous requests) ---
      const seqBeforeIdem = getNextTestRunSeq(env, 'uninstaller');
      const idemKey = `rerun:${winnerKey}:channel-dev-primary:build-502`;
      const idemBurst = await Promise.all(
        Array.from({ length: 8 }, () =>
          fetch(`${baseUrl}/api/test-runs/${encodeURIComponent(winnerKey)}/rerun`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              version: '5.0.0',
              build_number: '502',
              sha256: '6'.repeat(64),
              idempotency_key: idemKey,
            }),
          }).then(async (r) => ({ status: r.status, body: (await r.json()) as any })),
        ),
      );
      const idemIds = new Set(idemBurst.map((x) => x.body.run?.id));
      assert.equal(idemIds.size, 1, 'all 8 idempotent requests must return the exact same run');
      assert.equal(idemBurst.filter((x) => x.status === 201).length, 1);
      const deduped = idemBurst.filter((x) => x.body.deduplicated === true);
      assert.equal(deduped.length, 7, '7 replays must carry deduplicated=true');
      assert.equal(getNextTestRunSeq(env, 'uninstaller'), seqBeforeIdem + 1);

      // --- 4. AC-4 CLI test: ticket-cli.mjs help & --idempotency-key / --force-new ---
      const cliEnv = {
        ...process.env,
        AGENT_PM_URL: baseUrl,
        AGENT_PM_TOKEN: env.orchestratorToken,
      };
      const helpCreate = await execFileAsync(process.execPath, [TICKET_CLI, 'test-run-create', '--help'], {
        env: cliEnv,
      });
      assert.match(helpCreate.stdout, /--idempotency-key/);
      assert.match(helpCreate.stdout, /--force-new/);
      assert.match(helpCreate.stdout, /ACTIVE_TEST_RUN_EXISTS/);

      const helpRerun = await execFileAsync(process.execPath, [TICKET_CLI, 'test-run-rerun', '--help'], {
        env: cliEnv,
      });
      assert.match(helpRerun.stdout, /--idempotency-key/);
      assert.match(helpRerun.stdout, /DUPLICATE_RERUN_CONFLICT/);

      // Replaying the same idempotency_key via CLI returns deduplicated=true and same run id
      const cliReplay = await execFileAsync(
        process.execPath,
        [
          TICKET_CLI,
          'test-run-rerun',
          '--parent-run-id',
          winnerKey,
          '--version',
          '5.0.0',
          '--build-number',
          '502',
          '--sha256',
          '6'.repeat(64),
          '--idempotency-key',
          idemKey,
        ],
        { env: cliEnv },
      );
      const cliJson = JSON.parse(cliReplay.stdout);
      assert.equal(cliJson.ok, true);
      assert.equal(cliJson.deduplicated, true);
      assert.equal(cliJson.run.id, Array.from(idemIds)[0]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('AC-3: Web pure helpers distinguish canceled vs blocked reasons, toggle hidden canceled runs, and extract 409 conflicts', () => {
    // 1. Reason banner semantics
    assert.deepEqual(
      getTestRunReasonBanner({ status: 'canceled', blocked_reason: '重复单主动取消' }),
      { kind: 'canceled', label: '取消原因', reason: '重复单主动取消' },
    );
    assert.deepEqual(
      getTestRunReasonBanner({ status: 'blocked', blocked_reason: '阶段 smoke 失败阻断' }),
      { kind: 'blocked', label: '阻断摘要', reason: '阶段 smoke 失败阻断' },
    );
    assert.equal(
      getTestRunReasonBanner({ status: 'passed', blocked_reason: 'stale text' }),
      null,
    );
    assert.equal(
      getTestRunReasonBanner({ status: 'canceled', blocked_reason: '   ' }),
      null,
    );

    // 2. Hide/Show canceled toggle filter
    const mkRun = (id: string, status: TestRunDTO['status']): TestRunDTO =>
      ({
        id,
        test_task_id: id,
        project_id: 'uninstaller',
        suite_id: 's1',
        suite_key: 'release-gate',
        suite_name: 'Release Gate',
        seq: 1,
        round: 1,
        root_run_id: id,
        root_test_task_id: id,
        parent_run_id: null,
        parent_test_task_id: null,
        rerun_mode: 'full',
        variant_key: null,
        spec_ref: null,
        scope: 'full',
        status,
        release_qualified: status === 'passed',
        warnings_summary: [],
        artifact: { version: '1.0.0', commits: [] },
        note: null,
        blocked_reason: null,
        blocked_detail: null,
        created_by_role: 'admin',
        created_by_name: 'admin',
        created_at: '2026-12-26T00:00:00.000Z',
        updated_at: '2026-12-26T00:00:00.000Z',
        started_at: null,
        completed_at: null,
      }) as TestRunDTO;

    const runs = [mkRun('TR-1', 'running'), mkRun('TR-2', 'blocked'), mkRun('TR-3', 'canceled')];
    assert.equal(
      filterTestHubRuns(runs, { statusFilter: 'all', suiteFilter: 'all', hideCanceled: false, search: '' }).length,
      3,
    );
    const hidden = filterTestHubRuns(runs, {
      statusFilter: 'all',
      suiteFilter: 'all',
      hideCanceled: true,
      search: '',
    });
    assert.deepEqual(
      hidden.map((r) => r.test_task_id),
      ['TR-1', 'TR-2'],
    );
    // Explicitly filtering status=canceled overrides hideCanceled
    const onlyCanceled = filterTestHubRuns(runs, {
      statusFilter: 'canceled',
      suiteFilter: 'all',
      hideCanceled: true,
      search: '',
    });
    assert.deepEqual(
      onlyCanceled.map((r) => r.test_task_id),
      ['TR-3'],
    );

    // 3. 409 Conflict extraction for modal card
    const extracted = extractTestRunConflict({
      status: 409,
      code: 'ACTIVE_TEST_RUN_EXISTS',
      message: 'Active test run TR-UNINST-27 already exists',
      details: {
        conflict_type: 'active_run',
        existing_run: {
          id: 'run-27',
          key: 'TR-UNINST-27',
          test_task_id: 'TR-UNINST-27',
          status: 'running',
          variant_key: 'channel-dev-primary',
          round: 15,
          round_no: 15,
          artifact: { version: '2.5.0', build_number: '89', commits: [] },
          created_at: '2026-12-26T02:00:00.000Z',
        },
      },
    });
    assert.ok(extracted);
    assert.equal(extracted.code, 'ACTIVE_TEST_RUN_EXISTS');
    assert.equal(extracted.existingRun.test_task_id, 'TR-UNINST-27');
    assert.equal(extracted.existingRun.round_no, 15);
    assert.equal(extracted.existingRun.variant_key, 'channel-dev-primary');

    assert.equal(
      extractTestRunConflict({ status: 400, code: 'VALIDATION_ERROR', message: 'bad' }),
      null,
    );
  });
});
