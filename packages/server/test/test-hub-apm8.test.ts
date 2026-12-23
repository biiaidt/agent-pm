import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp, type AppInstance } from '../src/app.js';

interface Env {
  dir: string;
  instance: AppInstance;
  adminPassword: string;
  workerToken: string;
}

function makeEnv(): Env {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm8-'));
  const adminPassword = 'AdminWebLogin#2026';
  const instance = createApp({
    dataDir: dir,
    adminUsername: 'admin',
    adminPassword,
    silentBootstrap: true,
    webDistDir: path.join(dir, 'no-web-dist'),
  });
  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const m = /^WORKER \([^)]+\): (apm_[a-f0-9]+)$/m.exec(tokenFile);
  assert.ok(m, 'missing WORKER token');
  return {
    dir,
    instance,
    adminPassword,
    workerToken: m[1],
  };
}

async function req(
  env: Env,
  urlPath: string,
  options: { method?: string; token?: string; cookie?: string; body?: unknown } = {},
): Promise<{ status: number; data: Record<string, any>; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await env.instance.app.request(urlPath, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let data: Record<string, any> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, any>;
    } catch {
      data = { raw: text };
    }
  }
  return { status: res.status, data, headers: res.headers };
}

async function loginCookie(env: Env, username: string, password: string): Promise<string> {
  const res = await req(env, '/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  assert.equal(res.status, 200, `login failed for ${username}: ${JSON.stringify(res.data)}`);
  const setCookie = res.headers.get('set-cookie') ?? '';
  assert.ok(setCookie.includes('apm_session='), 'expected apm_session cookie');
  return setCookie.split(';')[0];
}

describe('APM-8 Web Console Test Hub: Web Session Cookie RBAC & Run Execution Counts', () => {
  let env: Env;
  let adminCookie: string;
  let alphaMemberCookie: string;

  before(async () => {
    env = makeEnv();
    adminCookie = await loginCookie(env, 'admin', env.adminPassword);

    // Create two projects via admin Web Session Cookie
    assert.equal(
      (
        await req(env, '/api/projects', {
          method: 'POST',
          cookie: adminCookie,
          body: { id: 'alpha', name: 'Alpha Desktop', key_prefix: 'ALP' },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await req(env, '/api/projects', {
          method: 'POST',
          cookie: adminCookie,
          body: { id: 'beta', name: 'Beta Private', key_prefix: 'BET' },
        })
      ).status,
      201,
    );

    // Create alpha-scoped member user
    const createdMember = await req(env, '/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        username: 'alpha-viewer',
        display_name: 'Alpha QA Viewer',
        role: 'member',
        project_ids: ['alpha'],
        password: 'MemberWebLogin#2026',
      },
    });
    assert.equal(createdMember.status, 201);
    alphaMemberCookie = await loginCookie(env, 'alpha-viewer', 'MemberWebLogin#2026');
  });

  after(() => {
    env.instance.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  });

  it('1. admin Web Session Cookie supports full Test Hub CRUD/import/export/run/rerun/link-task & aggregates run counts', async () => {
    // Unauthenticated requests are rejected with 401
    assert.equal((await req(env, '/api/projects/alpha/test-suites')).status, 401);
    assert.equal((await req(env, '/api/projects/alpha/test-runs')).status, 401);

    // Admin cookie imports a multi-stage suite into alpha and beta
    const sampleSuite = {
      suite_key: 'desktop-release',
      name: 'Desktop Release Pipeline',
      description: 'Serial bootstrap + parallel matrix',
      default_rerun_mode: 'full',
      enabled: true,
      stages: [
        {
          stage_key: 'bootstrap',
          name: 'Bootstrap Serial',
          mode: 'serial',
          failure_policy: 'block_immediately',
          cases: [
            {
              case_key: 'pkg-install',
              title: 'Install package cleanly',
              priority: 0,
              feature_tags: ['installer'],
              required_capabilities: ['macos'],
              instructions: 'Install dmg silently',
              expected_criteria: { passed: 'Exit 0', warning: 'Slow mount', failed: 'Non-zero' },
            },
          ],
        },
        {
          stage_key: 'matrix',
          name: 'Core Matrix Parallel',
          mode: 'parallel',
          failure_policy: 'finish_stage_then_block',
          cases: [
            { case_key: 'login-sync', title: 'Account login & sync', priority: 1 },
            { case_key: 'export-doc', title: 'Document export', priority: 2 },
          ],
        },
      ],
    };

    const impAlpha = await req(env, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      cookie: adminCookie,
      body: { suites: [sampleSuite], prune: false },
    });
    assert.equal(impAlpha.status, 200);
    const suiteId = impAlpha.data.suites[0].suite_id as string;

    const impBeta = await req(env, '/api/projects/beta/test-suites/import', {
      method: 'POST',
      cookie: adminCookie,
      body: { suites: [sampleSuite], prune: false },
    });
    assert.equal(impBeta.status, 200);

    // Admin cookie creates an extra case, updates it, and exports JSON
    const suiteDetail = await req(env, `/api/test-suites/${suiteId}`, { cookie: adminCookie });
    assert.equal(suiteDetail.status, 200);
    const matrixStageId = suiteDetail.data.stages[1].id as string;

    const addedCase = await req(env, `/api/test-stages/${matrixStageId}/cases`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        case_key: 'theme-switch',
        title: 'Dark/light theme switch',
        priority: 2,
        feature_tags: ['ui'],
      },
    });
    assert.equal(addedCase.status, 201);

    const updatedCase = await req(env, `/api/test-cases/${addedCase.data.id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { title: 'Dark/light theme switch verified', lease_minutes: 25 },
    });
    assert.equal(updatedCase.status, 200);
    assert.equal(updatedCase.data.lease_minutes, 25);

    const exported = await req(env, `/api/test-suites/${suiteId}/export`, { cookie: adminCookie });
    assert.equal(exported.status, 200);
    assert.equal(exported.data.suites[0].stages[1].cases.length, 3);

    // Worker role cannot call exportSuiteById even on non-existent id (403 before 404)
    assert.equal(
      (await req(env, '/api/test-suites/non-existent-id/export', { token: env.workerToken })).status,
      403,
    );

    // Admin cookie launches Round 1 Test Run
    const r1 = await req(env, '/api/projects/alpha/test-runs', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        suite_id: suiteId,
        artifact: {
          version: '4.0.0',
          build_number: '4001',
          channel: 'rc',
          installer_url: 'https://downloads.example.com/app-4.0.0.dmg',
          sha256: 'a'.repeat(64),
          commits: ['abc1234'],
        },
      },
    });
    assert.equal(r1.status, 201);
    const r1TT = r1.data.run.test_task_id as string;
    assert.equal(r1.data.run.counts.total, 4);
    assert.equal(r1.data.run.counts.pending, 4);

    // Worker executes serial stage with warning, then parallel stage with 1 fail + 2 pass
    const c1 = await req(env, `/api/test-runs/${r1TT}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'mac-tester-1', host: 'mac-mini', capabilities: ['macos'] },
    });
    assert.equal(c1.status, 200);
    await req(env, `/api/test-executions/${c1.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'warning', summary: 'Mount took 4.2s (> 3s soft threshold)' },
    });

    const p1 = await req(env, `/api/test-runs/${r1TT}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'mac-tester-1', host: 'mac-mini' },
    });
    const p2 = await req(env, `/api/test-runs/${r1TT}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'mac-tester-2', host: 'mac-mini' },
    });
    const p3 = await req(env, `/api/test-runs/${r1TT}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'mac-tester-3', host: 'mac-mini' },
    });

    const pngBuf = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const upArt = await req(env, `/api/test-executions/${p1.data.execution.id}/artifacts`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        filename: 'sync-error.png',
        mime_type: 'image/png',
        kind: 'screenshot',
        content_base64: pngBuf.toString('base64'),
      },
    });
    assert.equal(upArt.status, 201);

    await req(env, `/api/test-executions/${p1.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'failed',
        summary: 'Sync token refresh returned 500',
        error_detail: 'Error: HTTP 500 at /sync/token',
        artifact_ids: [upArt.data.artifact.id],
      },
    });
    await req(env, `/api/test-executions/${p2.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'passed', summary: 'Exported PDF cleanly' },
    });
    await req(env, `/api/test-executions/${p3.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'passed', summary: 'Theme toggled smoothly' },
    });

    // Verify listTestRuns returns accurate aggregated counts on blocked run (including warning count!)
    const runsList = await req(env, '/api/projects/alpha/test-runs', { cookie: adminCookie });
    assert.equal(runsList.status, 200);
    assert.equal(runsList.data.runs.length, 1);
    const listedR1 = runsList.data.runs[0];
    assert.equal(listedR1.status, 'blocked');
    assert.deepEqual(listedR1.counts, {
      total: 4,
      pending: 0,
      running: 0,
      passed: 2,
      warning: 1,
      failed: 1,
      skipped: 0,
      inherited: 0,
    });

    // Admin cookie creates a fix ticket and links it via Web Session
    const fixTask = await req(env, '/api/projects/alpha/tasks', {
      method: 'POST',
      cookie: adminCookie,
      body: { title: 'Fix sync token refresh 500', type: 'bug', priority: 0 },
    });
    assert.equal(fixTask.status, 201);
    const linkRes = await req(env, `/api/test-executions/${p1.data.execution.id}/link-task`, {
      method: 'POST',
      cookie: adminCookie,
      body: { task_key: fixTask.data.key },
    });
    assert.equal(linkRes.status, 200);

    // Admin cookie starts Round 2 rerun with from_failed
    const r2 = await req(env, `/api/test-runs/${r1TT}/rerun`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        rerun_mode: 'from_failed',
        build_number: '4002',
        sha256: 'b'.repeat(64),
      },
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.data.run.round, 2);
    assert.equal(r2.data.run.counts.inherited, 1);
  });

  it('2. member Web Session Cookie has read-only access in authorized project and receives 403 on all mutations & unauthorized projects', async () => {
    const alphaSuites = await req(env, '/api/projects/alpha/test-suites', {
      cookie: alphaMemberCookie,
    });
    assert.equal(alphaSuites.status, 200);
    const suiteId = alphaSuites.data.suites[0].id as string;

    const alphaSuiteDetail = await req(env, `/api/test-suites/${suiteId}`, {
      cookie: alphaMemberCookie,
    });
    assert.equal(alphaSuiteDetail.status, 200);
    const stageId = alphaSuiteDetail.data.stages[0].id as string;
    const caseId = alphaSuiteDetail.data.stages[0].cases[0].id as string;

    const alphaRuns = await req(env, '/api/projects/alpha/test-runs', {
      cookie: alphaMemberCookie,
    });
    assert.equal(alphaRuns.status, 200);
    assert.equal(alphaRuns.data.runs.length, 2);
    const r1TT = alphaRuns.data.runs.find((r: any) => r.round === 1).test_task_id as string;

    const r1Status = await req(env, `/api/test-runs/${r1TT}`, { cookie: alphaMemberCookie });
    assert.equal(r1Status.status, 200);
    const failedExecId = r1Status.data.failures[0].execution_id as string;
    const artifactId = r1Status.data.artifacts[0].id as string;

    const r1Lineage = await req(env, `/api/test-runs/${r1TT}/lineage`, {
      cookie: alphaMemberCookie,
    });
    assert.equal(r1Lineage.status, 200);
    assert.equal(r1Lineage.data.rounds.length, 2);

    const artRes = await env.instance.app.request(`/api/test-artifacts/${artifactId}`, {
      headers: { Cookie: alphaMemberCookie },
    });
    assert.equal(artRes.status, 200);

    // Cross-project beta read attempts -> 403 PROJECT_SCOPE_DENIED
    const betaSuitesAdmin = await req(env, '/api/projects/beta/test-suites', {
      cookie: adminCookie,
    });
    const betaSuiteId = betaSuitesAdmin.data.suites[0].id as string;
    for (const url of [
      '/api/projects/beta/test-suites',
      `/api/test-suites/${betaSuiteId}`,
      `/api/test-suites/${betaSuiteId}/export`,
      '/api/projects/beta/test-suites/export',
      '/api/projects/beta/test-runs',
      '/api/projects/beta/test-runs/lineage?version=4.0.0',
    ]) {
      const res = await req(env, url, { cookie: alphaMemberCookie });
      assert.equal(res.status, 403, `Expected 403 on cross-project GET ${url}, got ${res.status}`);
    }

    // Every write/mutation endpoint in authorized project alpha -> 403 FORBIDDEN for member
    const writeAttempts: Array<[string, string, unknown]> = [
      ['POST', '/api/projects/alpha/test-suites', { suite_key: 'm-suite', name: 'Member Suite' }],
      [
        'POST',
        '/api/projects/alpha/test-suites/import',
        { suites: [{ suite_key: 'm-imp', name: 'Member Import', stages: [] }] },
      ],
      ['PATCH', `/api/test-suites/${suiteId}`, { name: 'Tampered' }],
      ['DELETE', `/api/test-suites/${suiteId}`, undefined],
      [
        'POST',
        `/api/test-suites/${suiteId}/stages`,
        { stage_key: 'm-stage', name: 'M Stage', mode: 'serial' },
      ],
      ['PATCH', `/api/test-stages/${stageId}`, { name: 'Tampered Stage' }],
      ['DELETE', `/api/test-stages/${stageId}`, undefined],
      ['POST', `/api/test-stages/${stageId}/cases`, { case_key: 'm-case', title: 'M Case' }],
      ['PATCH', `/api/test-cases/${caseId}`, { title: 'Tampered Case' }],
      ['DELETE', `/api/test-cases/${caseId}`, undefined],
      [
        'POST',
        '/api/projects/alpha/test-runs',
        { suite_id: suiteId, artifact: { version: '9.9.9' } },
      ],
      ['POST', '/api/projects/alpha/test-runs/rerun', { parent_run_id: r1TT }],
      ['POST', `/api/test-runs/${r1TT}/rerun`, {}],
      ['POST', `/api/test-runs/${r1TT}/claim`, { agent_name: 'm', host: 'h' }],
      ['POST', `/api/test-runs/${r1TT}/recover-stale`, { reason: 'try' }],
      ['POST', `/api/test-executions/${failedExecId}/heartbeat`, {}],
      [
        'POST',
        `/api/test-executions/${failedExecId}/report`,
        { result: 'passed', summary: 'override' },
      ],
      ['POST', `/api/test-executions/${failedExecId}/recover`, { reason: 'try' }],
      ['POST', `/api/test-executions/${failedExecId}/link-task`, { task_key: 'ALP-1' }],
      [
        'POST',
        `/api/test-executions/${failedExecId}/artifacts`,
        { filename: 'x.log', content_base64: 'aGk=' },
      ],
    ];

    for (const [method, url, body] of writeAttempts) {
      const res = await req(env, url, { method, cookie: alphaMemberCookie, body });
      assert.equal(
        res.status,
        403,
        `Expected 403 for member ${method} ${url}, got ${res.status} (${JSON.stringify(res.data)})`,
      );
    }
  });
});
