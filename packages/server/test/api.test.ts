import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp, type AppInstance } from '../src/app.js';
import { bootstrapDefaultTokens, type BootstrappedTokenRecord } from '../src/db.js';
import { seedSceneVoca } from '../src/seed-scenevoca.js';
import { markStaleRuns } from '../src/service.js';

interface TestEnv {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  adminPassword: string;
}

function makeTempEnv(overrides: { adminPassword?: string } = {}): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-test-'));
  const adminPassword = overrides.adminPassword ?? 'test-admin-pass-123';
  const instance = createApp({
    dataDir: dir,
    adminPassword,
    silentBootstrap: true,
    webDistDir: path.join(dir, 'no-web-dist'),
  });

  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(match, `Missing bootstrap token for ${label}`);
    return match[1];
  };

  return {
    dir,
    instance,
    adminToken: extract('ADMIN'),
    orchestratorToken: extract('ORCHESTRATOR'),
    workerToken: extract('WORKER'),
    adminPassword,
  };
}

function cleanupEnv(env: TestEnv): void {
  env.instance.close();
  fs.rmSync(env.dir, { recursive: true, force: true });
}

async function reqJson(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; headers: Headers; data: Record<string, any> }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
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
  let data: Record<string, any> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, any>;
    } catch {
      data = { raw: text };
    }
  }
  return { status: res.status, headers: res.headers, data };
}

function validReport(conversationId = 'conv-worker-001') {
  return {
    summary: 'Implemented feature cleanly with real unit and build verification.',
    conversation_id: conversationId,
    requirement_matrix: [
      {
        criterion_id: 'AC-1',
        criterion_text: 'Endpoint returns 200 OK',
        status: 'met',
        test_case: 'node --test api.test.ts',
        result: 'Passed with status 200',
        evidence_refs: ['test-log-1'],
      },
    ],
    implementation_diffs: [],
    no_diff_confirmed: true,
    build_results: [
      {
        repo: 'word-atlas',
        branch: 'feat/test',
        commit_sha: 'abc1234',
        command: 'npm run build',
        exit_code: 0,
        duration_ms: 1200,
      },
    ],
    test_results: [
      {
        level: 'L1_unit',
        name: 'unit suite',
        command: 'npm test',
        exit_code: 0,
        passed_count: 10,
        failed_count: 0,
        summary: 'All 10 tests passed',
        evidence_refs: [],
        manual_steps: [],
      },
    ],
    diff_summary: {
      repos: [
        {
          repo: 'word-atlas',
          files_changed: 2,
          insertions: 40,
          deletions: 5,
          changed_files: ['src/a.ts', 'src/b.ts'],
          touched_existing_tests: false,
        },
      ],
    },
    device_test_checklist: ['Open app and confirm layout renders properly'],
  };
}

function validPassAudit() {
  return {
    auditor_conversation_id: 'conv-auditor-001',
    auditor_evidence_summary: {
      tool_call_count: 3,
      image_read_count: 0,
      transcript_host: 'test-runner',
    },
    rationality: { status: 'pass', notes: 'Design is minimal and matches spec.' },
    completeness: { status: 'pass', missing_items: [], notes: 'All AC met.' },
    authenticity: {
      status: 'verified',
      transcript_checked: true,
      evidence_checked: true,
      notes: 'Verified transcript and command exit codes.',
    },
    decision: 'pass',
    summary: 'Approved for auto-pass to done.',
  };
}

async function createSampleProject(
  env: TestEnv,
  id = 'demo',
  keyPrefix = 'DM',
  extra: Record<string, unknown> = {},
) {
  const res = await reqJson(env.instance, '/api/projects', {
    method: 'POST',
    token: env.adminToken,
    body: {
      id,
      key_prefix: keyPrefix,
      name: `Project ${id}`,
      description: 'Test project',
      max_concurrency: 1,
      default_lease_minutes: 30,
      max_retries: 2,
      ...extra,
    },
  });
  assert.equal(res.status, 201);
  return res.data;
}

describe('agent-pm server API & MCP', () => {
  let env: TestEnv;

  before(() => {
    env = makeTempEnv();
  });

  after(() => {
    cleanupEnv(env);
  });

  it('1. auth matrix, session cookie, role enforcement, token scoping & revocation', async () => {
    // Public health
    const health = await reqJson(env.instance, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    // Bootstrap tokens written with hashed DB storage & 0600 mode
    const tokenRows = env.instance.db
      .prepare('SELECT name, token_hash FROM api_tokens')
      .all() as Array<{ name: string; token_hash: string }>;
    assert.equal(tokenRows.length, 3);
    for (const r of tokenRows) {
      assert.equal(r.token_hash.length, 64);
      assert.ok(!r.token_hash.startsWith('apm_'));
    }
    const mode = fs.statSync(path.join(env.dir, 'bootstrap-tokens.txt')).mode & 0o777;
    assert.equal(mode, 0o600);

    // Calling bootstrapDefaultTokens again is a no-op
    const extra: BootstrappedTokenRecord[] = bootstrapDefaultTokens(env.instance.db, env.dir, {
      silent: true,
    });
    assert.equal(extra.length, 0);

    // Unauthenticated rejected
    assert.equal((await reqJson(env.instance, '/api/projects')).status, 401);
    assert.equal((await reqJson(env.instance, '/api/auth/me')).status, 401);

    // Wrong password login rejected
    const badLogin = await reqJson(env.instance, '/api/auth/login', {
      method: 'POST',
      body: { password: 'wrong' },
    });
    assert.equal(badLogin.status, 401);

    // Valid cookie login
    const login = await reqJson(env.instance, '/api/auth/login', {
      method: 'POST',
      body: { password: env.adminPassword },
    });
    assert.equal(login.status, 200);
    const setCookieHeader = login.headers.get('set-cookie') ?? '';
    assert.ok(setCookieHeader.includes('apm_session='));
    assert.ok(setCookieHeader.toLowerCase().includes('httponly'));
    const cookiePair = setCookieHeader.split(';')[0];

    const meCookie = await reqJson(env.instance, '/api/auth/me', { cookie: cookiePair });
    assert.equal(meCookie.status, 200);
    assert.equal(meCookie.data.authenticated, true);
    assert.equal(meCookie.data.role, 'admin');
    assert.equal(meCookie.data.kind, 'cookie');

    // Create project & task as admin
    await createSampleProject(env, 'auth-proj', 'AP');
    const createdTask = await reqJson(env.instance, '/api/projects/auth-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Auth check task' },
    });
    assert.equal(createdTask.status, 201);
    const taskKey = createdTask.data.key as string;

    // Worker 403 matrix
    assert.equal(
      (await reqJson(env.instance, '/api/tokens', { token: env.workerToken })).status,
      403,
    );
    assert.equal(
      (
        await reqJson(env.instance, '/api/tokens', {
          method: 'POST',
          token: env.workerToken,
          body: { name: 'nope', role: 'admin', project_ids: ['*'] },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await reqJson(env.instance, '/api/projects/auth-proj', {
          method: 'DELETE',
          token: env.workerToken,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await reqJson(env.instance, `/api/tasks/${taskKey}`, {
          method: 'DELETE',
          token: env.workerToken,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await reqJson(env.instance, `/api/tasks/${taskKey}`, {
          method: 'PATCH',
          token: env.workerToken,
          body: { status: 'done' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await reqJson(env.instance, `/api/tasks/${taskKey}/feedback`, {
          method: 'POST',
          token: env.workerToken,
          body: { action: 'verified' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await reqJson(env.instance, `/api/runs/nonexistent/audit`, {
          method: 'POST',
          token: env.workerToken,
          body: validPassAudit(),
        })
      ).status,
      403,
    );

    // Scoped token only sees its project
    await createSampleProject(env, 'other-proj', 'OP');
    const scoped = await reqJson(env.instance, '/api/tokens', {
      method: 'POST',
      token: env.adminToken,
      body: { name: 'scoped-worker', role: 'worker', project_ids: ['auth-proj'] },
    });
    assert.equal(scoped.status, 201);
    const scopedRaw = scoped.data.token as string;
    const scopedId = scoped.data.record.id as string;

    const listRes = await reqJson(env.instance, '/api/projects', { token: scopedRaw });
    assert.equal(listRes.status, 200);
    assert.deepEqual(
      listRes.data.projects.map((p: { id: string }) => p.id),
      ['auth-proj'],
    );
    assert.equal(
      (await reqJson(env.instance, '/api/projects/other-proj', { token: scopedRaw })).status,
      403,
    );

    // Revoke token -> immediate 401
    const revoked = await reqJson(env.instance, `/api/tokens/${scopedId}/revoke`, {
      method: 'POST',
      token: env.adminToken,
    });
    assert.equal(revoked.status, 200);
    assert.ok(revoked.data.record.revoked_at);
    assert.equal((await reqJson(env.instance, '/api/projects', { token: scopedRaw })).status, 401);

    // Logout clears cookie
    const logout = await reqJson(env.instance, '/api/auth/logout', { method: 'POST' });
    assert.equal(logout.status, 200);
    assert.ok((logout.headers.get('set-cookie') ?? '').includes('Max-Age=0'));
  });

  it('2. context progressive disclosure & secret scanning', async () => {
    await createSampleProject(env, 'ctx-proj', 'CP');

    const put1 = await reqJson(env.instance, '/api/projects/ctx-proj/contexts/repo-map', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        title: 'Repo Map',
        category: 'repo_map',
        summary: 'Short repo summary',
        content: 'FULL SECRET-FREE REPO MAP BODY',
        tags: ['repos', 'core'],
      },
    });
    assert.equal(put1.status, 200);

    const put2 = await reqJson(env.instance, '/api/projects/ctx-proj/contexts/testing-guide', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        title: 'Testing Guide',
        category: 'testing',
        summary: 'How to run tests',
        content: 'FULL TESTING BODY',
        tags: ['ci'],
      },
    });
    assert.equal(put2.status, 200);

    // Snapshot exposes compact context_index without full content
    const snap = await reqJson(env.instance, '/api/projects/ctx-proj/snapshot', {
      token: env.workerToken,
    });
    assert.equal(snap.status, 200);
    assert.equal(snap.data.context_index.length, 2);
    for (const item of snap.data.context_index) {
      assert.equal(item.content, undefined);
      assert.ok(item.summary);
    }

    // Filter by slug / tag / category
    const bySlug = await reqJson(env.instance, '/api/projects/ctx-proj/contexts?slugs=repo-map', {
      token: env.workerToken,
    });
    assert.equal(bySlug.data.contexts.length, 1);
    assert.equal(bySlug.data.contexts[0].content, 'FULL SECRET-FREE REPO MAP BODY');

    const byTag = await reqJson(env.instance, '/api/projects/ctx-proj/contexts?tags=ci', {
      token: env.workerToken,
    });
    assert.equal(byTag.data.contexts.length, 1);
    assert.equal(byTag.data.contexts[0].slug, 'testing-guide');

    const byCat = await reqJson(env.instance, '/api/projects/ctx-proj/contexts?category=repo_map', {
      token: env.workerToken,
    });
    assert.equal(byCat.data.contexts.length, 1);

    // Secret leak refused with 422
    const leakToken = 'sk-' + 'proj-' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
    const leakRes = await reqJson(env.instance, '/api/projects/ctx-proj/contexts/bad', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        title: 'Bad',
        category: 'other',
        summary: 'Contains key',
        content: `TOKEN=${leakToken}`,
        tags: [],
      },
    });
    assert.equal(leakRes.status, 422);
    assert.equal(leakRes.data.error, 'SECRET_LEAK_DETECTED');
    assert.ok(!JSON.stringify(leakRes.data).includes(leakToken));
  });

  it('3. task CRUD, sequential keys, capability filtering & blocked_by gating', async () => {
    await createSampleProject(env, 'dep-proj', 'DP');

    const t1 = await reqJson(env.instance, '/api/projects/dep-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Blocker task', priority: 1, required_capabilities: ['macos'] },
    });
    assert.equal(t1.data.key, 'DP-1');

    const t2 = await reqJson(env.instance, '/api/projects/dep-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Dependent task',
        priority: 0,
        blocked_by: ['DP-1'],
        required_capabilities: ['windows'],
      },
    });
    assert.equal(t2.data.key, 'DP-2');

    // Snapshot excludes blocked DP-2 from dispatchable
    const snap = await reqJson(env.instance, '/api/projects/dep-proj/snapshot', {
      token: env.orchestratorToken,
    });
    assert.deepEqual(
      snap.data.queues.dispatchable.map((t: { key: string }) => t.key),
      ['DP-1'],
    );

    // Capability filter excludes DP-1 when asking for linux
    const linuxSnap = await reqJson(
      env.instance,
      '/api/projects/dep-proj/snapshot?capabilities=linux',
      { token: env.orchestratorToken },
    );
    assert.equal(linuxSnap.data.queues.dispatchable.length, 0);

    // Claiming DP-2 while DP-1 is not done fails 409
    const blockedClaim = await reqJson(env.instance, '/api/tasks/DP-2/claim', {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'win-1', agent_name: 'worker', conversation_id: 'c1' },
    });
    assert.equal(blockedClaim.status, 409);
    assert.equal(blockedClaim.data.error, 'BLOCKERS_UNRESOLVED');

    // Invalid state transition draft -> done fails 409
    const t3 = await reqJson(env.instance, '/api/projects/dep-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Draft task', status: 'draft' },
    });
    const invalidTrans = await reqJson(env.instance, `/api/tasks/${t3.data.key}`, {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: { status: 'done' },
    });
    assert.equal(invalidTrans.status, 409);

    // Mark DP-1 done via orchestrator -> DP-2 becomes dispatchable
    const patchDone = await reqJson(env.instance, '/api/tasks/DP-1', {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: { status: 'in_progress' },
    });
    assert.equal(patchDone.status, 200);
    await reqJson(env.instance, '/api/tasks/DP-1', {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: { status: 'in_audit' },
    });
    await reqJson(env.instance, '/api/tasks/DP-1', {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: { status: 'done' },
    });

    const snapAfter = await reqJson(
      env.instance,
      '/api/projects/dep-proj/snapshot?capabilities=windows',
      { token: env.orchestratorToken },
    );
    assert.deepEqual(
      snapAfter.data.queues.dispatchable.map((t: { key: string }) => t.key),
      ['DP-2'],
    );
  });

  it('4. atomic CAS claim & project concurrency cap', async () => {
    await createSampleProject(env, 'cas-proj', 'CS', { max_concurrency: 1 });
    await reqJson(env.instance, '/api/projects/cas-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Task 1' },
    });
    await reqJson(env.instance, '/api/projects/cas-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Task 2' },
    });

    const [c1, c2] = await Promise.all([
      reqJson(env.instance, '/api/tasks/CS-1/claim', {
        method: 'POST',
        token: env.workerToken,
        body: { host: 'mac', agent_name: 'w1', conversation_id: 'c-w1' },
      }),
      reqJson(env.instance, '/api/tasks/CS-1/claim', {
        method: 'POST',
        token: env.workerToken,
        body: { host: 'win', agent_name: 'w2', conversation_id: 'c-w2' },
      }),
    ]);

    const statuses = [c1.status, c2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    // Concurrency cap blocks CS-2 while CS-1 holds the slot
    const cTask2 = await reqJson(env.instance, '/api/tasks/CS-2/claim', {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'linux', agent_name: 'w3', conversation_id: 'c-w3' },
    });
    assert.equal(cTask2.status, 409);
    assert.equal(cTask2.data.error, 'CAPACITY_EXCEEDED');

    // Raising max_concurrency to 2 allows claiming CS-2
    await reqJson(env.instance, '/api/projects/cas-proj', {
      method: 'PATCH',
      token: env.adminToken,
      body: { max_concurrency: 2 },
    });
    const cTask2Ok = await reqJson(env.instance, '/api/tasks/CS-2/claim', {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'linux', agent_name: 'w3', conversation_id: 'c-w3' },
    });
    assert.equal(cTask2Ok.status, 201);
  });

  it('5. heartbeat, stale lease detection & recovery', async () => {
    await createSampleProject(env, 'lease-proj', 'LP');
    await reqJson(env.instance, '/api/projects/lease-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Lease task' },
    });

    const claim = await reqJson(env.instance, '/api/tasks/LP-1/claim', {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w1', conversation_id: 'c-lp', lease_minutes: 10 },
    });
    assert.equal(claim.status, 201);
    const runId = claim.data.run.id as string;

    const hb = await reqJson(env.instance, `/api/runs/${runId}/heartbeat`, {
      method: 'POST',
      token: env.workerToken,
      body: { phase: 'building', note: 'Running tsc', extend_minutes: 20 },
    });
    assert.equal(hb.status, 200);
    assert.equal(hb.data.run.status, 'building');
    assert.equal(hb.data.run.phase_note, 'Running tsc');
    assert.ok(Date.parse(hb.data.run.lease_expires_at) > Date.parse(claim.data.run.lease_expires_at));

    // Expire the lease directly in SQLite to simulate a hung worker
    const past = new Date(Date.now() - 60_000).toISOString();
    env.instance.db
      .prepare('UPDATE agent_runs SET lease_expires_at = ? WHERE id = ?')
      .run(past, runId);

    const snapBefore = await reqJson(env.instance, '/api/projects/lease-proj/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapBefore.data.active_runs.length, 0);
    assert.equal(snapBefore.data.stale_runs.length, 1);
    assert.equal(snapBefore.data.stale_runs[0].is_stale, true);

    // Sweeper marks run status='stale' while preserving active_run_id lock
    const swept = markStaleRuns(env.instance.db);
    assert.deepEqual(swept, [runId]);

    const taskDetail = await reqJson(env.instance, '/api/tasks/LP-1', {
      token: env.orchestratorToken,
    });
    assert.equal(taskDetail.data.task.active_run_id, runId);
    assert.equal(taskDetail.data.runs[0].run.status, 'stale');

    // Heartbeat on stale run fails 409
    const badHb = await reqJson(env.instance, `/api/runs/${runId}/heartbeat`, {
      method: 'POST',
      token: env.workerToken,
      body: { phase: 'coding' },
    });
    assert.equal(badHb.status, 409);

    // Worker cannot recover
    assert.equal(
      (
        await reqJson(env.instance, `/api/runs/${runId}/recover`, {
          method: 'POST',
          token: env.workerToken,
          body: { next_task_status: 'ready', reason: 'retry' },
        })
      ).status,
      403,
    );

    // Orchestrator recovers to ready
    const recovered = await reqJson(env.instance, `/api/runs/${runId}/recover`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { next_task_status: 'ready', reason: 'Worker stopped responding' },
    });
    assert.equal(recovered.status, 200);
    assert.equal(recovered.data.task.status, 'ready');
    assert.equal(recovered.data.task.active_run_id, null);
    assert.equal(recovered.data.task.auto_dispatch, true);
  });

  it('6. strict report Zod rejection & secret leak 422', async () => {
    await createSampleProject(env, 'rep-proj', 'RP');
    await reqJson(env.instance, '/api/projects/rep-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Report validation task' },
    });
    const claim = await reqJson(env.instance, '/api/tasks/RP-1/claim', {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w1', conversation_id: 'c-rp' },
    });
    const runId = claim.data.run.id as string;

    // Missing no_diff_confirmed when implementation_diffs is empty -> 400
    const bad1 = { ...validReport('c-rp'), no_diff_confirmed: false };
    assert.equal(
      (
        await reqJson(env.instance, `/api/runs/${runId}/report`, {
          method: 'POST',
          token: env.workerToken,
          body: bad1,
        })
      ).status,
      400,
    );

    // Empty build_results -> 400
    const bad2 = { ...validReport('c-rp'), build_results: [] };
    assert.equal(
      (
        await reqJson(env.instance, `/api/runs/${runId}/report`, {
          method: 'POST',
          token: env.workerToken,
          body: bad2,
        })
      ).status,
      400,
    );

    // Secret leak in report -> 422
    const leakedGh = 'ghp_' + '1234567890abcdefghij1234567890';
    const leak = { ...validReport('c-rp'), summary: `Finished with token ${leakedGh}` };
    const leakRes = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: leak,
    });
    assert.equal(leakRes.status, 422);
    assert.equal(leakRes.data.error, 'SECRET_LEAK_DETECTED');
    assert.ok(!JSON.stringify(leakRes.data).includes(leakedGh));

    // Valid report moves run to submitted and task to in_audit
    const ok = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: validReport('c-rp'),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.run.status, 'submitted');
    assert.equal(ok.data.task.status, 'in_audit');
  });

  it('7. audit consistency, retry escalation, fabrication breaker & auto-pass', async () => {
    await createSampleProject(env, 'aud-proj', 'AU', { max_retries: 1 });

    // Helper: create, claim, submit
    const createSubmittedRun = async (title: string) => {
      const t = await reqJson(env.instance, '/api/projects/aud-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title },
      });
      const key = t.data.key as string;
      const c = await reqJson(env.instance, `/api/tasks/${key}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { host: 'mac', agent_name: 'w', conversation_id: `conv-${key}` },
      });
      const runId = c.data.run.id as string;
      const r = await reqJson(env.instance, `/api/runs/${runId}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: validReport(`conv-${key}`),
      });
      assert.equal(r.status, 200);
      return { key, runId };
    };

    // Consistency rejections on AU-1
    const au1 = await createSubmittedRun('Audit retry + pass');
    assert.equal(
      (
        await reqJson(env.instance, `/api/runs/${au1.runId}/audit`, {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            ...validPassAudit(),
            authenticity: {
              status: 'suspicious',
              transcript_checked: false,
              evidence_checked: false,
              notes: 'Not checked',
            },
          },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await reqJson(env.instance, `/api/runs/${au1.runId}/audit`, {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            ...validPassAudit(),
            rationality: { status: 'fail', notes: 'Broken design' },
          },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await reqJson(env.instance, `/api/runs/${au1.runId}/audit`, {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            ...validPassAudit(),
            decision: 'retry',
            retry_instructions: '',
          },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await reqJson(env.instance, `/api/runs/${au1.runId}/audit`, {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            ...validPassAudit(),
            decision: 'reject_fabrication',
          },
        })
      ).status,
      400,
    );

    // Retry #1 (retry_count = 1 <= max_retries 1) -> ready + auto_dispatch=true
    const retry1 = await reqJson(env.instance, `/api/runs/${au1.runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        ...validPassAudit(),
        completeness: { status: 'warn', missing_items: ['edge test'], notes: 'Add edge test' },
        decision: 'retry',
        retry_instructions: 'Please add edge case test and re-run.',
        summary: 'Needs one more edge case test.',
      },
    });
    assert.equal(retry1.status, 200);
    assert.equal(retry1.data.run.status, 'audit_retry');
    assert.equal(retry1.data.task.status, 'ready');
    assert.equal(retry1.data.task.retry_count, 1);
    assert.equal(retry1.data.task.auto_dispatch, true);

    // Re-claim & resubmit AU-1, then retry #2 (2 > max_retries 1) -> blocked
    const c2 = await reqJson(env.instance, `/api/tasks/${au1.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w', conversation_id: 'conv-au1-2' },
    });
    const run2Id = c2.data.run.id as string;
    await reqJson(env.instance, `/api/runs/${run2Id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: validReport('conv-au1-2'),
    });
    const retry2 = await reqJson(env.instance, `/api/runs/${run2Id}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        ...validPassAudit(),
        decision: 'retry',
        retry_instructions: 'Still missing test.',
        summary: 'Second retry exceeds cap.',
      },
    });
    assert.equal(retry2.status, 200);
    assert.equal(retry2.data.task.status, 'blocked');
    assert.match(retry2.data.task.blocked_reason, /Max retries exceeded/);

    // Fabrication circuit breaker -> immediate blocked
    const au2 = await createSubmittedRun('Fabricated evidence');
    const fab = await reqJson(env.instance, `/api/runs/${au2.runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        rationality: { status: 'pass', notes: 'Code looked okay' },
        completeness: { status: 'pass', missing_items: [], notes: 'Claimed complete' },
        authenticity: {
          status: 'fabricated',
          transcript_checked: true,
          evidence_checked: true,
          notes: 'Claimed npm test passed but transcript never ran it.',
        },
        decision: 'reject_fabrication',
        summary: 'Fabricated test evidence.',
      },
    });
    assert.equal(fab.status, 200);
    assert.equal(fab.data.run.status, 'rejected_fabrication');
    assert.equal(fab.data.task.status, 'blocked');
    assert.match(fab.data.task.blocked_reason, /Circuit breaker/);

    // Full auto-pass -> done + human_verification='pending'
    const au3 = await createSubmittedRun('Good task');
    const pass = await reqJson(env.instance, `/api/runs/${au3.runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: validPassAudit(),
    });
    assert.equal(pass.status, 200);
    assert.equal(pass.data.run.status, 'audit_passed');
    assert.equal(pass.data.task.status, 'done');
    assert.equal(pass.data.task.human_verification, 'pending');
    assert.equal(pass.data.task.active_run_id, null);
    assert.ok(pass.data.task.completed_at);

    const snap = await reqJson(env.instance, '/api/projects/aud-proj/snapshot', {
      token: env.orchestratorToken,
    });
    assert.deepEqual(snap.data.queues.awaiting_device_test, []);
    assert.equal(snap.data.counts.awaiting_device_test, 1);

    const snapWithAwaiting = await reqJson(
      env.instance,
      '/api/projects/aud-proj/snapshot?include_awaiting_device_test=true',
      {
        token: env.orchestratorToken,
      },
    );
    assert.deepEqual(
      snapWithAwaiting.data.queues.awaiting_device_test.map((t: { key: string }) => t.key),
      [au3.key],
    );
  });

  it('8. human real-device feedback loop (verified / reopen / file_bug)', async () => {
    await createSampleProject(env, 'fb-proj', 'FB');
    const t = await reqJson(env.instance, '/api/projects/fb-proj/tasks', {
      method: 'POST',
      token: env.adminToken,
      body: { title: 'Device check task' },
    });
    const key = t.data.key as string;

    // Orchestrator forbidden from human feedback
    assert.equal(
      (
        await reqJson(env.instance, `/api/tasks/${key}/feedback`, {
          method: 'POST',
          token: env.orchestratorToken,
          body: { action: 'verified' },
        })
      ).status,
      403,
    );

    // Verify
    const ver = await reqJson(env.instance, `/api/tasks/${key}/feedback`, {
      method: 'POST',
      token: env.adminToken,
      body: { action: 'verified', note: 'Looks great on iPhone 16' },
    });
    assert.equal(ver.status, 200);
    assert.equal(ver.data.task.human_verification, 'verified');

    // Reopen
    const reop = await reqJson(env.instance, `/api/tasks/${key}/feedback`, {
      method: 'POST',
      token: env.adminToken,
      body: { action: 'reopen', feedback: 'Button clipped on narrow viewport', priority: 1 },
    });
    assert.equal(reop.status, 200);
    assert.equal(reop.data.task.status, 'ready');
    assert.equal(reop.data.task.auto_dispatch, true);
    assert.equal(reop.data.task.priority, 1);
    assert.equal(reop.data.task.human_verification, 'issue_reported');
    assert.match(reop.data.task.human_feedback_note, /Button clipped/);

    // File bug
    const bug = await reqJson(env.instance, `/api/tasks/${key}/feedback`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        action: 'file_bug',
        title: 'Audio crackles on resume',
        feedback: 'Reproduces after 30s backgrounding on Android.',
        priority: 0,
      },
    });
    assert.equal(bug.status, 200);
    assert.equal(bug.data.task.human_verification, 'issue_reported');
    assert.ok(bug.data.created_bug);
    assert.equal(bug.data.created_bug.type, 'bug');
    assert.equal(bug.data.created_bug.status, 'ready');
    assert.equal(bug.data.created_bug.auto_dispatch, true);
    assert.deepEqual(bug.data.created_bug.related_to, [key]);
  });

  it('9. artifact upload (multipart & base64 JSON), SHA-256 & download', async () => {
    await createSampleProject(env, 'art-proj', 'AR');
    await reqJson(env.instance, '/api/projects/art-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Artifact task' },
    });
    const claim = await reqJson(env.instance, '/api/tasks/AR-1/claim', {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac', agent_name: 'w', conversation_id: 'c-ar' },
    });
    const runId = claim.data.run.id as string;

    // Multipart upload with traversal attempt in filename
    const logBytes = Buffer.from('PASS api.test.ts (10/10)\n', 'utf8');
    const expectedSha1 = crypto.createHash('sha256').update(logBytes).digest('hex');
    const fd = new FormData();
    fd.append('kind', 'test_log');
    fd.append('file', new File([logBytes], '../../evil/../test.log', { type: 'text/plain' }));

    const up1 = await env.instance.app.request(`/api/runs/${runId}/artifacts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.workerToken}` },
      body: fd,
    });
    assert.equal(up1.status, 201);
    const up1Data = (await up1.json()) as { artifact: Record<string, any> };
    assert.equal(up1Data.artifact.filename, 'test.log');
    assert.equal(up1Data.artifact.sha256, expectedSha1);

    // Download & verify SHA-256 header + bytes
    const dl1 = await env.instance.app.request(up1Data.artifact.download_url, {
      headers: { Authorization: `Bearer ${env.orchestratorToken}` },
    });
    assert.equal(dl1.status, 200);
    assert.equal(dl1.headers.get('X-Content-SHA256'), expectedSha1);
    const dl1Buf = Buffer.from(await dl1.arrayBuffer());
    assert.deepEqual(dl1Buf, logBytes);

    // JSON base64 upload
    const imgBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const expectedSha2 = crypto.createHash('sha256').update(imgBytes).digest('hex');
    const up2 = await reqJson(env.instance, `/api/runs/${runId}/artifacts`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        filename: 'shot.png',
        mime_type: 'image/png',
        kind: 'screenshot',
        content_base64: imgBytes.toString('base64'),
      },
    });
    assert.equal(up2.status, 201);
    assert.equal(up2.data.artifact.sha256, expectedSha2);

    // Download requires auth
    const unauthDl = await env.instance.app.request(up2.data.artifact.download_url);
    assert.equal(unauthDl.status, 401);
  });

  it('10. Streamable HTTP /mcp JSON-RPC end-to-end & seed idempotency', async () => {
    // Seed SceneVoca idempotently
    const seed1 = seedSceneVoca(env.instance.service);
    assert.equal(seed1.project_created, true);
    assert.equal(seed1.contexts_upserted, 3);
    const seed2 = seedSceneVoca(env.instance.service);
    assert.equal(seed2.project_created, false);
    assert.equal(seed2.contexts_upserted, 3);

    // Unauthenticated /mcp rejected
    const unauthMcp = await reqJson(env.instance, '/mcp', {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    assert.equal(unauthMcp.status, 401);

    // Stateless POST-only /mcp returns 405 Allow: POST for GET (SSE probe) and DELETE
    const getMcp = await env.instance.app.request('/mcp', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${env.orchestratorToken}`,
        Accept: 'text/event-stream',
      },
    });
    assert.equal(getMcp.status, 405);
    assert.equal(getMcp.headers.get('allow'), 'POST');
    const getMcpBody = (await getMcp.json()) as Record<string, any>;
    assert.equal(getMcpBody.jsonrpc, '2.0');
    assert.equal(getMcpBody.error?.code, -32000);

    const deleteMcp = await env.instance.app.request('/mcp', {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${env.orchestratorToken}`,
      },
    });
    assert.equal(deleteMcp.status, 405);
    assert.equal(deleteMcp.headers.get('allow'), 'POST');
    const deleteMcpBody = (await deleteMcp.json()) as Record<string, any>;
    assert.equal(deleteMcpBody.jsonrpc, '2.0');
    assert.equal(deleteMcpBody.error?.code, -32000);

    const mcpCall = async (token: string, payload: Record<string, unknown>) => {
      const res = await env.instance.app.request('/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 200);
      return (await res.json()) as Record<string, any>;
    };

    // initialize
    const init = await mcpCall(env.orchestratorToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    });
    assert.equal(init.result.serverInfo.name, 'agent-pm');

    // tools/list -> verify all 74 tools (70 prior + 4 APM-48 group chat routing tools)
    const toolsList = await mcpCall(env.orchestratorToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });
    const names = (toolsList.result.tools as Array<{ name: string }>).map((t) => t.name).sort();
    assert.deepEqual(names, [
      'abort_run',
      'advance_workflow_step',
      'cancel_test_run',
      'cancel_workflow_pipeline',
      'claim_next_test_case',
      'claim_task',
      'cleanup_human_test_queue',
      'clear_andon',
      'compensate_submission',
      'create_submission',
      'create_task',
      'create_test_run',
      'create_workflow_pipeline',
      'dedupe_check_submission',
      'delete_test_suite',
      'export_test_suites',
      'fail_workflow_step',
      'get_andon_status',
      'get_conversation_topic',
      'get_global_skill',
      'get_human_test_queue',
      'get_project_context',
      'get_project_snapshot',
      'get_run_audit_gate',
      'get_submission_detail',
      'get_task_detail',
      'get_task_knowledge_pack',
      'get_test_run_lineage',
      'get_test_run_status',
      'get_test_suite',
      'get_workflow_pipeline',
      'heartbeat_run',
      'heartbeat_test_execution',
      'heartbeat_workflow_pipeline',
      'import_test_suites',
      'link_test_execution_task',
      'list_conversation_routes',
      'list_global_skills',
      'list_projects',
      'list_skill_distillation_candidates',
      'list_submissions',
      'list_test_runs',
      'list_test_suites',
      'list_workflow_pipelines',
      'manage_conversation_topic_binding',
      'pause_test_execution_for_human',
      'plan_group_conversation_route',
      'preview_derived_suite',
      'propose_knowledge_entry',
      'raise_andon',
      'record_conversation_route_result',
      'record_measurement_checks',
      'record_submission_repro_attempt',
      'recover_stale_run',
      'recover_stale_test_execution',
      'recover_workflow_pipeline',
      'report_test_result',
      'request_human_execution_refresh',
      'rerun_test_run',
      'resume_test_execution_from_human',
      'review_knowledge_candidate',
      'review_skill_distillation_candidate',
      'review_submission',
      'scan_skill_distillation',
      'search_project_conversations',
      'start_human_test_executions',
      'submit_audit_verdict',
      'submit_run_report',
      'update_submission_repro_gate',
      'update_task',
      'upload_run_artifact',
      'upload_test_artifact',
      'upsert_conversation_topic',
      'upsert_project_context',
    ]);

    // tools/call get_project_snapshot on seeded scenevoca
    const snapCall = await mcpCall(env.orchestratorToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'get_project_snapshot',
        arguments: { project_id: 'scenevoca' },
      },
    });
    assert.ok(!snapCall.result.isError);
    const snapParsed = JSON.parse(snapCall.result.content[0].text) as Record<string, any>;
    assert.equal(snapParsed.project.key_prefix, 'SV');
    assert.equal(snapParsed.context_index.length, 3);

    // tools/call create_task
    const createCall = await mcpCall(env.orchestratorToken, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'create_task',
        arguments: {
          project_id: 'scenevoca',
          title: 'MCP created task',
          priority: 1,
          target_repos: ['word-atlas'],
        },
      },
    });
    assert.ok(!createCall.result.isError);
    const taskParsed = JSON.parse(createCall.result.content[0].text) as Record<string, any>;
    assert.equal(taskParsed.key, 'SV-1');

    // Worker token denied on submit_audit_verdict via MCP
    const workerAudit = await mcpCall(env.workerToken, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'submit_audit_verdict',
        arguments: {
          run_id: 'fake-run',
          ...validPassAudit(),
        },
      },
    });
    assert.equal(workerAudit.result.isError, true);
    const errParsed = JSON.parse(workerAudit.result.content[0].text) as Record<string, any>;
    assert.equal(errParsed.error, 'FORBIDDEN');
  });
});
