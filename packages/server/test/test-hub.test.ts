import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { Worker } from 'node:worker_threads';
import { createApp, type AppInstance } from '../src/app.js';
import { openDatabase } from '../src/db.js';

// Fake credential-shaped strings are assembled at runtime so no secret-looking
// literal is committed to the repository.
const FAKE_ANTHROPIC = `sk-ant-${'a1B2c3D4'.repeat(4)}`;
const FAKE_GITHUB = `ghp_${'Z9y8X7w6'.repeat(4)}`;
const FAKE_AWS = `AKIA${'ABCDEFGH23456789'}`;
const FAKE_DB_URI = `postgres://svc:${'p4ss'}word@db.internal:5432/app`;

interface Env {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
}

function makeEnv(): Env {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-testhub-'));
  const instance = createApp({
    dataDir: dir,
    adminPassword: 'test-admin-pass-123',
    silentBootstrap: true,
    webDistDir: path.join(dir, 'no-web-dist'),
  });
  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const m = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(m, `missing ${label} token`);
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

async function mcp(env: Env, token: string, name: string, args: Record<string, unknown>) {
  const res = await env.instance.app.request('/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, any>;
  const parsed = JSON.parse(body.result.content[0].text) as Record<string, any>;
  return { isError: body.result.isError === true, data: parsed };
}

function releaseSuite(overrides: Record<string, unknown> = {}) {
  return {
    suite_key: 'release-smoke',
    name: 'Release smoke pipeline',
    description: 'Installer smoke + feature checks + uninstall',
    stages: [
      {
        stage_key: 'install',
        name: 'Install',
        mode: 'serial',
        cases: [
          {
            case_key: 'install-pkg',
            title: 'Silent install',
            feature_tags: ['installer'],
            required_capabilities: ['windows'],
            instructions: 'Run the installer with /S and wait for exit',
            expected_criteria: { passed: 'exit code 0', warning: 'install > 60s', failed: 'non-zero exit' },
            lease_minutes: 20,
          },
          { case_key: 'first-launch', title: 'First launch', instructions: 'Launch the app once' },
        ],
      },
      {
        stage_key: 'features',
        name: 'Feature checks',
        mode: 'parallel',
        cases: [
          { case_key: 'feat-a', title: 'Feature A' },
          { case_key: 'feat-b', title: 'Feature B' },
          { case_key: 'feat-c', title: 'Feature C' },
          { case_key: 'feat-d', title: 'Feature D (needs A)', depends_on: ['feat-a'] },
        ],
      },
      {
        stage_key: 'uninstall',
        name: 'Uninstall',
        mode: 'serial',
        cases: [{ case_key: 'uninstall-clean', title: 'Clean uninstall', depends_on: ['install-pkg'] }],
      },
    ],
    ...overrides,
  };
}

const ARTIFACT = {
  version: '2.4.0',
  build_number: '2400',
  channel: 'stable',
  installer_url: 'https://downloads.example.com/app-2.4.0.exe',
  sha256: 'a'.repeat(64),
  commits: ['abc1234', { repo: 'app', sha: 'def5678', message: 'fix crash' }],
};

async function setupProjects(env: Env) {
  for (const [id, key] of [
    ['alpha', 'AL'],
    ['beta', 'BE'],
  ]) {
    const r = await req(env, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: { id, key_prefix: key, name: `Project ${id}` },
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
}

async function scopedToken(env: Env, role: string, projectIds: string[]): Promise<string> {
  const r = await req(env, '/api/tokens', {
    method: 'POST',
    token: env.adminToken,
    body: { name: `${role}-${projectIds.join('-')}`, role, project_ids: projectIds },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.token as string;
}

async function importSuite(env: Env, projectId: string, suite: unknown, token = env.orchestratorToken) {
  const r = await req(env, `/api/projects/${projectId}/test-suites/import`, {
    method: 'POST',
    token,
    body: { suites: [suite] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}

async function createRun(env: Env, projectId: string, body: Record<string, unknown>, token = env.orchestratorToken) {
  const r = await req(env, `/api/projects/${projectId}/test-runs`, { method: 'POST', token, body });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}

async function claim(env: Env, token: string, tt: string, agent: string, extra: Record<string, unknown> = {}) {
  const r = await req(env, `/api/test-runs/${tt}/claim`, {
    method: 'POST',
    token,
    body: { agent_name: agent, host: `${agent}-host`, ...extra },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}

async function report(env: Env, token: string, execId: string, result: string, extra: Record<string, unknown> = {}) {
  const r = await req(env, `/api/test-executions/${execId}/report`, {
    method: 'POST',
    token,
    body: { result, summary: `${result} by test`, ...extra },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}

async function status(env: Env, tt: string, token = env.orchestratorToken) {
  const r = await req(env, `/api/test-runs/${tt}`, { token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}

function execByKey(st: Record<string, any>, key: string): Record<string, any> {
  for (const stage of st.stages) {
    for (const e of stage.executions) if (e.case_key === key) return e;
  }
  throw new Error(`execution ${key} not found`);
}

describe('APM-6 Test Hub', () => {
  let env: Env;
  let alphaWorker: string;
  let betaOrchestrator: string;

  before(async () => {
    env = makeEnv();
    await setupProjects(env);
    alphaWorker = await scopedToken(env, 'worker', ['alpha']);
    betaOrchestrator = await scopedToken(env, 'orchestrator', ['beta']);
  });

  after(() => {
    env.instance.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  });

  it('AC-1: additive migration upgrades a legacy DB in place without data loss (idempotent)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-legacy-'));
    const dbPath = path.join(dir, 'legacy.sqlite');
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`CREATE TABLE projects (
      id TEXT PRIMARY KEY, key_prefix TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', repos_json TEXT NOT NULL DEFAULT '[]',
      redlines_json TEXT NOT NULL DEFAULT '[]', max_concurrency INTEGER NOT NULL DEFAULT 1,
      default_lease_minutes INTEGER NOT NULL DEFAULT 30, max_retries INTEGER NOT NULL DEFAULT 2,
      next_task_seq INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`);
    legacy
      .prepare(`INSERT INTO projects (id, key_prefix, name, next_task_seq, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run('legacy', 'LG', 'Legacy', 42, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    legacy.close();

    const db = openDatabase(dbPath);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
      (r) => r.name,
    );
    for (const t of ['test_suites', 'test_stages', 'test_cases', 'test_runs', 'test_run_stages', 'test_executions', 'test_artifacts']) {
      assert.ok(tables.includes(t), `missing table ${t}`);
    }
    const row = db.prepare('SELECT * FROM projects WHERE id = ?').get('legacy') as Record<string, unknown>;
    assert.equal(row.name, 'Legacy');
    assert.equal(Number(row.next_task_seq), 42);
    assert.equal(Number(row.next_test_run_seq), 1);
    db.close();
    // Re-open: idempotent, no duplicate column errors, data intact.
    const db2 = openDatabase(dbPath);
    assert.equal(Number((db2.prepare('SELECT next_task_seq FROM projects').get() as any).next_task_seq), 42);
    db2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('AC-1: suite/stage/case CRUD, policy + dependency validation, idempotent JSON import/export', async () => {
    // CRUD
    const suite = await req(env, '/api/projects/alpha/test-suites', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suite_key: 'crud-suite', name: 'CRUD suite' },
    });
    assert.equal(suite.status, 201);
    assert.equal(suite.data.default_rerun_mode, 'full');
    const dup = await req(env, '/api/projects/alpha/test-suites', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suite_key: 'crud-suite', name: 'dup' },
    });
    assert.equal(dup.status, 409);

    const badPolicy = await req(env, `/api/test-suites/${suite.data.id}/stages`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { stage_key: 's1', name: 'S1', mode: 'serial', failure_policy: 'fail_fast' },
    });
    assert.equal(badPolicy.status, 400);
    assert.equal(badPolicy.data.error, 'INVALID_FAILURE_POLICY');

    const s1 = await req(env, `/api/test-suites/${suite.data.id}/stages`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { stage_key: 's1', name: 'S1', mode: 'serial' },
    });
    assert.equal(s1.status, 201);
    assert.equal(s1.data.failure_policy, 'block_immediately');
    const s2 = await req(env, `/api/test-suites/${suite.data.id}/stages`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { stage_key: 's2', name: 'S2', mode: 'parallel' },
    });
    assert.equal(s2.data.failure_policy, 'finish_stage_then_block');
    assert.ok(s2.data.stage_order > s1.data.stage_order);

    const c1 = await req(env, `/api/test-stages/${s1.data.id}/cases`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { case_key: 'c1', title: 'C1', required_capabilities: ['gpu'], instructions: 'do it' },
    });
    assert.equal(c1.status, 201);
    // forward-stage dependency rejected
    const fwd = await req(env, `/api/test-stages/${s1.data.id}/cases`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { case_key: 'c0', title: 'C0', depends_on: ['p1'] },
    });
    assert.equal(fwd.status, 400);
    const p1 = await req(env, `/api/test-stages/${s2.data.id}/cases`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { case_key: 'p1', title: 'P1', depends_on: ['c1'] },
    });
    assert.equal(p1.status, 201);
    const p2 = await req(env, `/api/test-stages/${s2.data.id}/cases`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { case_key: 'p2', title: 'P2', depends_on: ['p1'] },
    });
    assert.equal(p2.status, 201);
    // cycle p1 -> p2 -> p1 rejected
    const cycle = await req(env, `/api/test-cases/${p1.data.id}`, {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: { depends_on: ['p2'] },
    });
    assert.equal(cycle.status, 400);
    assert.equal(cycle.data.error, 'INVALID_DEPENDENCY');
    // unknown dependency rejected
    const unknown = await req(env, `/api/test-cases/${p2.data.id}`, {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: { depends_on: ['nope'] },
    });
    assert.equal(unknown.status, 400);
    const upd = await req(env, `/api/test-cases/${p2.data.id}`, {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: { title: 'P2 renamed', expected_criteria: { passed: 'ok' }, lease_minutes: 15 },
    });
    assert.equal(upd.status, 200);
    assert.equal(upd.data.title, 'P2 renamed');
    assert.equal(upd.data.lease_minutes, 15);
    const stUpd = await req(env, `/api/test-stages/${s2.data.id}`, {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: { failure_policy: 'fail_fast' },
    });
    assert.equal(stUpd.data.failure_policy, 'fail_fast');
    const detail = await req(env, `/api/test-suites/${suite.data.id}`, { token: env.orchestratorToken });
    assert.equal(detail.data.stages.length, 2);
    assert.deepEqual(
      detail.data.stages[1].cases.map((c: any) => c.case_key),
      ['p1', 'p2'],
    );
    assert.equal((await req(env, `/api/test-cases/${p2.data.id}`, { method: 'DELETE', token: env.orchestratorToken })).status, 200);
    assert.equal((await req(env, `/api/test-stages/${s2.data.id}`, { method: 'DELETE', token: env.orchestratorToken })).status, 200);
    assert.equal((await req(env, `/api/test-suites/${suite.data.id}`, { method: 'DELETE', token: env.orchestratorToken })).status, 200);
    assert.equal((await req(env, `/api/test-suites/${suite.data.id}`, { token: env.orchestratorToken })).status, 404);

    // Import twice → idempotent
    const first = await importSuite(env, 'alpha', releaseSuite());
    assert.equal(first.suites[0].created, true);
    assert.equal(first.suites[0].stages.created, 3);
    assert.equal(first.suites[0].cases.created, 7);
    const second = await importSuite(env, 'alpha', releaseSuite());
    assert.equal(second.suites[0].created, false);
    assert.equal(second.suites[0].stages.created, 0);
    assert.equal(second.suites[0].cases.created, 0);
    assert.equal(second.suites[0].cases.updated, 7);
    assert.equal(second.suites[0].suite_id, first.suites[0].suite_id);

    // Export round-trip is stable and re-importable
    const exp1 = await req(env, '/api/projects/alpha/test-suites/export', { token: env.orchestratorToken });
    assert.equal(exp1.status, 200);
    assert.equal(exp1.data.format, 'agent-pm.test-suites/v1');
    const exported = exp1.data.suites.find((s: any) => s.suite_key === 'release-smoke');
    assert.equal(exported.stages.length, 3);
    assert.deepEqual(exported.stages[1].cases[3].depends_on, ['feat-a']);
    assert.deepEqual(exported.stages[0].cases[0].required_capabilities, ['windows']);
    await importSuite(env, 'alpha', exported);
    const exp2 = await req(env, '/api/projects/alpha/test-suites/export', { token: env.orchestratorToken });
    assert.deepEqual(
      exp2.data.suites.find((s: any) => s.suite_key === 'release-smoke'),
      exported,
    );

    // prune removes stages/cases absent from payload
    const pruneSuite = releaseSuite({ suite_key: 'prune-me' });
    await importSuite(env, 'alpha', pruneSuite);
    const trimmed = { ...pruneSuite, stages: [pruneSuite.stages[0]] };
    const pr = await req(env, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suites: [trimmed], prune: true },
    });
    assert.equal(pr.status, 200);
    assert.equal(pr.data.suites[0].stages.pruned, 2);
    assert.equal(pr.data.suites[0].cases.pruned, 5);

    // invalid payload: duplicate key / forward dependency → 400 without partial writes
    const dupKey = await req(env, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suites: [
          {
            suite_key: 'bad',
            name: 'Bad',
            stages: [{ stage_key: 'x', name: 'X', mode: 'serial', cases: [{ case_key: 'a', title: 'A', depends_on: ['b'] }, { case_key: 'b', title: 'B' }] }],
          },
        ],
      },
    });
    assert.equal(dupKey.status, 400);
    const list = await req(env, '/api/projects/alpha/test-suites', { token: env.orchestratorToken });
    assert.ok(!list.data.suites.some((s: any) => s.suite_key === 'bad'), 'rolled back');
  });

  it('AC-2/3/4: full run → serial warning passes → parallel finish_stage_then_block → from_failed resume → passed_with_warnings; snapshot freeze & rounds', async () => {
    const run1 = await createRun(env, 'alpha', { suite_id: 'release-smoke', artifact: ARTIFACT });
    const tt1 = run1.run.test_task_id as string;
    assert.match(tt1, /^TR-AL-\d+$/);
    assert.equal(run1.run.status, 'queued');
    assert.equal(run1.run.rerun_mode, 'full');
    assert.equal(run1.run.round, 1);
    assert.equal(run1.run.artifact.sha256, 'a'.repeat(64));
    assert.equal(run1.progress.total, 7);
    assert.deepEqual(run1.stages.map((s: any) => [s.stage_key, s.mode, s.failure_policy]), [
      ['install', 'serial', 'block_immediately'],
      ['features', 'parallel', 'finish_stage_then_block'],
      ['uninstall', 'serial', 'block_immediately'],
    ]);

    // capability mismatch: first serial case needs windows
    const macAgent = await claim(env, alphaWorker, tt1, 'mac-agent', { capabilities: ['macos'] });
    assert.equal(macAgent.status, 'wait_dependencies');
    assert.equal(macAgent.reason, 'capability_mismatch');

    const a1 = await claim(env, alphaWorker, tt1, 'win-1', { capabilities: ['windows'] });
    assert.equal(a1.status, 'assigned');
    assert.equal(a1.execution.case_key, 'install-pkg');
    assert.equal(a1.execution.lease_minutes, 20);
    assert.equal(a1.execution.snapshot.instructions, 'Run the installer with /S and wait for exit');
    assert.equal(a1.artifact.version, '2.4.0');
    // serial: only one at a time
    const busy = await claim(env, alphaWorker, tt1, 'win-2', { capabilities: ['windows'] });
    assert.equal(busy.status, 'wait_dependencies');
    assert.equal(busy.reason, 'serial_in_progress');

    const hb = await req(env, `/api/test-executions/${a1.execution.id}/heartbeat`, {
      method: 'POST',
      token: alphaWorker,
      body: { phase_note: 'installer running', extend_minutes: 45 },
    });
    assert.equal(hb.status, 200);
    assert.equal(hb.data.execution.phase_note, 'installer running');
    assert.equal(hb.data.should_abort, false);
    assert.ok(Date.parse(hb.data.execution.lease_expires_at) > Date.now() + 40 * 60_000);

    // warning does not block
    const r1 = await report(env, alphaWorker, a1.execution.id, 'warning', {
      summary: 'Installed but took 75s',
      metrics: { install_seconds: 75 },
    });
    assert.equal(r1.run.status, 'running');
    assert.equal(r1.execution.status, 'warning');

    const a2 = await claim(env, alphaWorker, tt1, 'win-2');
    assert.equal(a2.execution.case_key, 'first-launch');
    await report(env, alphaWorker, a2.execution.id, 'passed');

    // parallel stage: concurrent agents get distinct cases; feat-d waits for feat-a
    const pa = await claim(env, alphaWorker, tt1, 'p-1');
    const pb = await claim(env, alphaWorker, tt1, 'p-2');
    const pc = await claim(env, alphaWorker, tt1, 'p-3');
    assert.deepEqual([pa, pb, pc].map((x) => x.execution.case_key), ['feat-a', 'feat-b', 'feat-c']);
    assert.equal(new Set([pa, pb, pc].map((x) => x.execution.id)).size, 3);
    const pd = await claim(env, alphaWorker, tt1, 'p-4');
    assert.equal(pd.status, 'wait_dependencies');
    assert.equal(pd.reason, 'depends_on_pending');

    // feat-a fails → finish_stage_then_block: run keeps running, feat-d skipped (dependency_failed)
    const fa = await report(env, alphaWorker, pa.execution.id, 'failed', {
      summary: 'Feature A crashed',
      error_detail: 'NullReferenceException at A.cs:42',
    });
    assert.equal(fa.run.status, 'running');
    let st = await status(env, tt1);
    assert.equal(st.pending_block.stage_key, 'features');
    assert.deepEqual(st.pending_block.failed_case_keys, ['feat-a']);
    assert.equal(st.stages[1].status, 'converging_to_block');
    assert.equal(execByKey(st, 'feat-d').status, 'skipped');
    assert.equal(execByKey(st, 'feat-d').skip_reason, 'dependency_failed:feat-a');
    const conv = await claim(env, alphaWorker, tt1, 'p-4');
    assert.equal(conv.status, 'wait_dependencies');
    assert.equal(conv.reason, 'stage_converging_to_block');

    await report(env, alphaWorker, pb.execution.id, 'passed');
    const fc = await report(env, alphaWorker, pc.execution.id, 'failed', { summary: 'Feature C wrong output' });
    assert.equal(fc.run.status, 'blocked');
    assert.deepEqual(
      fc.blocked.failed_cases.map((f: any) => f.case_key),
      ['feat-a', 'feat-c'],
    );
    assert.equal(fc.blocked.failure_policy, 'finish_stage_then_block');
    st = await status(env, tt1);
    assert.equal(st.run.status, 'blocked');
    assert.equal(st.blocked.stage_key, 'features');
    assert.equal(execByKey(st, 'uninstall-clean').status, 'skipped');
    assert.equal(execByKey(st, 'uninstall-clean').skip_reason, 'pipeline_blocked');
    assert.equal(st.warnings.length, 1);
    assert.equal(st.failures.length, 2);
    const blockedClaim = await claim(env, alphaWorker, tt1, 'late');
    assert.equal(blockedClaim.status, 'pipeline_blocked');
    assert.equal(blockedClaim.blocked.stage_key, 'features');

    // from_failed requires blocked parent; inherits install stage read-only
    const run2 = await createRun(env, 'alpha', {
      suite_id: 'release-smoke',
      artifact: { ...ARTIFACT, build_number: '2401' },
      parent_run_id: tt1,
      rerun_mode: 'from_failed',
    });
    const tt2 = run2.run.test_task_id as string;
    assert.notEqual(tt2, tt1);
    assert.equal(run2.run.round, 2);
    assert.equal(run2.run.parent_test_task_id, tt1);
    assert.equal(run2.stages[0].inherited, true);
    assert.equal(run2.stages[0].status, 'passed_with_warnings');
    assert.equal(execByKey(run2, 'install-pkg').inherited, true);
    assert.equal(execByKey(run2, 'install-pkg').status, 'warning');
    assert.equal(execByKey(run2, 'install-pkg').inherited_from_execution_id, a1.execution.id);
    assert.equal(execByKey(run2, 'feat-a').status, 'pending');
    assert.equal(execByKey(run2, 'uninstall-clean').status, 'pending');
    // inherited executions are read-only
    const roUpload = await req(env, `/api/test-executions/${execByKey(run2, 'install-pkg').id}/artifacts`, {
      method: 'POST',
      token: alphaWorker,
      body: { filename: 'x.log', content_base64: Buffer.from('hello').toString('base64') },
    });
    assert.equal(roUpload.status, 409);

    const order: string[] = [];
    for (let i = 0; i < 10; i++) {
      const c = await claim(env, alphaWorker, tt2, `r2-${i}`);
      if (c.status !== 'assigned') {
        assert.equal(c.status, 'run_completed');
        break;
      }
      order.push(c.execution.case_key);
      await report(env, alphaWorker, c.execution.id, 'passed');
    }
    assert.deepEqual(order, ['feat-a', 'feat-b', 'feat-c', 'feat-d', 'uninstall-clean']);
    const st2 = await status(env, tt2);
    assert.equal(st2.run.status, 'passed_with_warnings');
    assert.equal(st2.warnings.length, 1);
    assert.equal(st2.warnings[0].inherited, true);
    assert.equal(st2.progress.percent, 100);

    // from_failed on a non-blocked parent is refused
    const badResume = await req(env, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suite_id: 'release-smoke', artifact: ARTIFACT, parent_run_id: tt2, rerun_mode: 'from_failed' },
    });
    assert.equal(badResume.status, 409);
    assert.equal(badResume.data.error, 'PARENT_NOT_BLOCKED');
    const noParent = await req(env, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suite_id: 'release-smoke', artifact: ARTIFACT, rerun_mode: 'from_failed' },
    });
    assert.equal(noParent.status, 400);

    // default rerun_mode with parent = full (all pending); force_new overrides APM-31 duplicate-rerun mutex for this fixture
    const run3 = await createRun(env, 'alpha', { suite_id: 'release-smoke', artifact: ARTIFACT, parent_run_id: tt1, force_new: true });
    assert.equal(run3.run.rerun_mode, 'full');
    assert.equal(run3.progress.counts.pending, 7);
    assert.equal(run3.progress.counts.inherited, 0);

    // Snapshot freeze: template edits after creation do not change run3
    const suiteDetail = await req(env, '/api/projects/alpha/test-suites', { token: env.orchestratorToken });
    const suiteId = suiteDetail.data.suites.find((s: any) => s.suite_key === 'release-smoke').id;
    const modified = releaseSuite();
    (modified.stages[0].cases[1] as any).title = 'First launch (changed)';
    (modified.stages[1].cases[2] as any).enabled = false;
    modified.stages[1].cases.push({ case_key: 'feat-e', title: 'Feature E' } as any);
    await importSuite(env, 'alpha', modified);
    const st3 = await status(env, run3.run.test_task_id);
    assert.equal(st3.progress.total, 7);
    assert.equal(execByKey(st3, 'first-launch').title, 'First launch');
    assert.equal(execByKey(st3, 'feat-c').status, 'pending');
    const run4 = await createRun(env, 'alpha', { suite_id: suiteId, artifact: { ...ARTIFACT, version: '2.5.0' }, force_new: true });
    assert.equal(run4.progress.total, 7); // -feat-c +feat-e
    assert.equal(execByKey(run4, 'first-launch').title, 'First launch (changed)');
    assert.equal(run4.run.round, 1); // new version starts a new round sequence
    const run5 = await createRun(env, 'alpha', { suite_id: suiteId, artifact: { ...ARTIFACT, version: '2.5.0' }, force_new: true });
    assert.equal(run5.run.round, 2); // auto-increment per suite + version
    // Deleting the template keeps frozen runs readable
    assert.equal((await req(env, `/api/test-suites/${suiteId}`, { method: 'DELETE', token: env.orchestratorToken })).status, 200);
    assert.equal((await status(env, run4.run.test_task_id)).progress.total, 7);
    await importSuite(env, 'alpha', releaseSuite());

    // validation: bad sha256 → 400
    const badSha = await req(env, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suite_id: 'release-smoke', artifact: { ...ARTIFACT, sha256: 'xyz' } },
    });
    assert.equal(badSha.status, 400);
  });

  it('AC-4: serial failed blocks immediately and locks all later nodes; parallel fail_fast blocks at first failure', async () => {
    const r = await createRun(env, 'alpha', { suite_id: 'release-smoke', artifact: ARTIFACT });
    const tt = r.run.test_task_id;
    const c = await claim(env, alphaWorker, tt, 'w', { capabilities: ['windows'] });
    const rep = await report(env, alphaWorker, c.execution.id, 'failed', {
      summary: 'installer exit 1603',
      error_detail: 'MSI error 1603',
    });
    assert.equal(rep.run.status, 'blocked');
    assert.equal(rep.blocked.mode, 'serial');
    assert.equal(rep.blocked.failure_policy, 'block_immediately');
    assert.equal(rep.blocked.skipped_execution_count, 6);
    const st = await status(env, tt);
    assert.equal(st.blocked.failed_cases[0].error_detail, 'MSI error 1603');
    assert.ok(st.stages.slice(1).every((s: any) => s.status === 'skipped'));
    assert.equal(execByKey(st, 'first-launch').status, 'skipped');
    assert.equal((await claim(env, alphaWorker, tt, 'w2')).status, 'pipeline_blocked');

    // fail_fast parallel
    await importSuite(env, 'alpha', {
      suite_key: 'ff',
      name: 'Fail fast',
      stages: [
        {
          stage_key: 'par',
          name: 'Par',
          mode: 'parallel',
          failure_policy: 'fail_fast',
          cases: ['a', 'b', 'c', 'd'].map((k) => ({ case_key: k, title: k })),
        },
        { stage_key: 'after', name: 'After', mode: 'serial', cases: [{ case_key: 'z', title: 'z' }] },
      ],
    });
    const ff = await createRun(env, 'alpha', { suite_id: 'ff', artifact: ARTIFACT });
    const ftt = ff.run.test_task_id;
    const x1 = await claim(env, alphaWorker, ftt, 'f1');
    const x2 = await claim(env, alphaWorker, ftt, 'f2');
    const fr = await report(env, alphaWorker, x1.execution.id, 'failed', { summary: 'a failed' });
    assert.equal(fr.run.status, 'blocked');
    assert.equal(fr.blocked.failure_policy, 'fail_fast');
    const fst = await status(env, ftt);
    assert.equal(execByKey(fst, 'b').status, 'running'); // still allowed to report
    assert.equal(execByKey(fst, 'c').status, 'skipped');
    assert.equal(execByKey(fst, 'z').status, 'skipped');
    const hbAbort = await req(env, `/api/test-executions/${x2.execution.id}/heartbeat`, {
      method: 'POST',
      token: alphaWorker,
      body: {},
    });
    assert.equal(hbAbort.data.should_abort, true);
    const late = await report(env, alphaWorker, x2.execution.id, 'failed', { summary: 'b failed too' });
    assert.equal(late.run.status, 'blocked');
    assert.deepEqual(late.blocked.failed_cases.map((f: any) => f.case_key), ['a', 'b']);
    // reporting twice is refused
    const again = await req(env, `/api/test-executions/${x2.execution.id}/report`, {
      method: 'POST',
      token: alphaWorker,
      body: { result: 'passed', summary: 'again' },
    });
    assert.equal(again.status, 409);
  });

  it('AC-3: cross-connection concurrent claims never hand out the same execution', async () => {
    const cases = Array.from({ length: 12 }, (_, i) => ({ case_key: `conc-${i}`, title: `Concurrent ${i}` }));
    await importSuite(env, 'alpha', {
      suite_key: 'concurrency',
      name: 'Concurrency',
      stages: [{ stage_key: 'p', name: 'P', mode: 'parallel', cases }],
    });
    const run = await createRun(env, 'alpha', { suite_id: 'concurrency', artifact: ARTIFACT });
    const tt = run.run.test_task_id;
    const workerFile = new URL('./helpers/test-hub-claim-worker.ts', import.meta.url);
    // 8 threads x 2 claims = 16 racing claims for 12 executions: exactly 12 must be
    // assigned, each to exactly one thread, and the 4 losers must get a non-assigned status.
    const THREADS = 8;
    const barrier = new SharedArrayBuffer(4);
    const results = await Promise.all(
      Array.from({ length: THREADS }, (_, i) => i).map(
        (i) =>
          new Promise<{ agent: string; assigned: string[]; statuses: string[] }>((resolve, reject) => {
            const w = new Worker(workerFile, {
              workerData: {
                dataDir: env.dir,
                token: alphaWorker,
                testTaskId: tt,
                agent: `thread-${i}`,
                maxClaims: 2,
                barrier,
                threads: THREADS,
              },
            });
            w.once('message', resolve);
            w.once('error', reject);
          }),
      ),
    );
    const all = results.flatMap((r) => r.assigned);
    assert.equal(all.length, 12, JSON.stringify(results));
    assert.equal(new Set(all).size, 12, 'no execution assigned twice');
    const statuses = results.flatMap((r) => r.statuses);
    assert.equal(statuses.filter((s) => s === '200:assigned').length, 12);
    assert.equal(statuses.filter((s) => s === '200:wait_dependencies').length, 4, statuses.join(','));
    const st = await status(env, tt);
    assert.equal(st.progress.counts.running, 12);
    const agents = new Set(st.stages[0].executions.map((e: any) => e.agent_name));
    assert.ok(agents.size >= 6, 'claims spread across racing threads');
    // Every DB assignment matches what the winning thread was told.
    for (const r of results) {
      for (const id of r.assigned) {
        const e = st.stages[0].executions.find((x: any) => x.id === id);
        assert.equal(e.agent_name, r.agent);
      }
    }
  });

  it('AC-3: lease expiry recovery (lazy on claim, sweeper, explicit recover) and max-attempt failure', async () => {
    const run = await createRun(env, 'alpha', { suite_id: 'release-smoke', artifact: ARTIFACT });
    const tt = run.run.test_task_id;
    const c1 = await claim(env, alphaWorker, tt, 'crashy', { capabilities: ['windows'], lease_minutes: 1 });
    const execId = c1.execution.id;

    // explicit recover refused while lease valid; worker forbidden
    const notExpired = await req(env, `/api/test-executions/${execId}/recover`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { reason: 'try' },
    });
    assert.equal(notExpired.status, 409);
    assert.equal(notExpired.data.error, 'LEASE_NOT_EXPIRED');
    const workerRecover = await req(env, `/api/test-executions/${execId}/recover`, {
      method: 'POST',
      token: alphaWorker,
      body: { reason: 'try' },
    });
    assert.equal(workerRecover.status, 403);

    // expire the lease → status shows stale; next claim requeues and reassigns it
    env.instance.db
      .prepare('UPDATE test_executions SET lease_expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 5_000).toISOString(), execId);
    const st = await status(env, tt);
    assert.equal(st.stale_executions.length, 1);
    const c2 = await claim(env, alphaWorker, tt, 'rescuer', { capabilities: ['windows'] });
    assert.equal(c2.status, 'assigned');
    assert.equal(c2.execution.id, execId);
    assert.equal(c2.execution.attempt, 2);
    assert.equal(c2.execution.agent_name, 'rescuer');
    // the crashed agent can no longer heartbeat/report a reassigned execution... it is running again for rescuer,
    // so simulate by expiring again and sweeping via the server timer hook
    env.instance.db
      .prepare('UPDATE test_executions SET lease_expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 5_000).toISOString(), execId);
    const swept = env.instance.testHub.sweepExpiredExecutions();
    assert.deepEqual(swept, [execId]);
    const lateReport = await req(env, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: alphaWorker,
      body: { result: 'passed', summary: 'too late' },
    });
    assert.equal(lateReport.status, 409);
    assert.equal(lateReport.data.error, 'EXECUTION_NOT_RUNNING');
    const lateHb = await req(env, `/api/test-executions/${execId}/heartbeat`, { method: 'POST', token: alphaWorker, body: {} });
    assert.equal(lateHb.status, 409);

    // third claim then explicit force recover with action=fail → serial block
    const c3 = await claim(env, alphaWorker, tt, 'third', { capabilities: ['windows'] });
    assert.equal(c3.execution.attempt, 3);
    const forced = await req(env, `/api/test-runs/${tt}/recover-stale`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { reason: 'VM lost', force: true, action: 'fail' },
    });
    assert.equal(forced.status, 200);
    assert.equal(forced.data.recovered.length, 1);
    assert.equal(forced.data.recovered[0].status, 'failed');
    assert.equal(forced.data.run.status, 'blocked');

    // max attempts reached on expiry → recorded as failed (no infinite requeue)
    const run2 = await createRun(env, 'alpha', { suite_id: 'release-smoke', artifact: ARTIFACT });
    const d1 = await claim(env, alphaWorker, run2.run.test_task_id, 'x', { capabilities: ['windows'] });
    env.instance.db
      .prepare('UPDATE test_executions SET attempt = 3, lease_expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 1000).toISOString(), d1.execution.id);
    const after = await claim(env, alphaWorker, run2.run.test_task_id, 'y', { capabilities: ['windows'] });
    assert.equal(after.status, 'pipeline_blocked');
    const st2 = await status(env, run2.run.test_task_id);
    assert.equal(execByKey(st2, 'install-pkg').status, 'failed');
    assert.match(execByKey(st2, 'install-pkg').summary, /Recovered as failed/);
  });

  it('AC-4: evidence artifacts upload/link/download with type allowlist and secret scan', async () => {
    const run = await createRun(env, 'alpha', { suite_id: 'release-smoke', artifact: ARTIFACT });
    const tt = run.run.test_task_id;
    const c = await claim(env, alphaWorker, tt, 'shooter', { capabilities: ['windows'] });
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const up1 = await req(env, `/api/test-executions/${c.execution.id}/artifacts`, {
      method: 'POST',
      token: alphaWorker,
      body: { filename: 'step1.png', mime_type: 'image/png', kind: 'screenshot', content_base64: png.toString('base64') },
    });
    assert.equal(up1.status, 201, JSON.stringify(up1.data));
    const reportJson = Buffer.from(JSON.stringify({ ok: true, duration: 12 }));
    const up2 = await req(env, `/api/test-executions/${c.execution.id}/artifacts`, {
      method: 'POST',
      token: alphaWorker,
      body: { filename: 'report.json', kind: 'report_json', content_base64: reportJson.toString('base64') },
    });
    assert.equal(up2.status, 201);
    assert.equal(up2.data.artifact.mime_type, 'application/json');
    const exe = await req(env, `/api/test-executions/${c.execution.id}/artifacts`, {
      method: 'POST',
      token: alphaWorker,
      body: { filename: 'evil.exe', content_base64: Buffer.from('MZ').toString('base64') },
    });
    assert.equal(exe.status, 415);
    const leak = await req(env, `/api/test-executions/${c.execution.id}/artifacts`, {
      method: 'POST',
      token: alphaWorker,
      body: { filename: 'run.log', kind: 'log', content_base64: Buffer.from(`key=${FAKE_AWS}`).toString('base64') },
    });
    assert.equal(leak.status, 422);
    assert.equal(leak.data.error, 'SECRET_LEAK_DETECTED');

    // multipart upload works too
    const form = new FormData();
    form.append('file', new Blob([Buffer.from('frame')], { type: 'video/mp4' }), 'record.mp4');
    form.append('kind', 'video');
    const mp = await env.instance.app.request(`/api/test-executions/${c.execution.id}/artifacts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${alphaWorker}` },
      body: form,
    });
    assert.equal(mp.status, 201);
    const mpData = (await mp.json()) as any;

    const bogus = await req(env, `/api/test-executions/${c.execution.id}/report`, {
      method: 'POST',
      token: alphaWorker,
      body: { result: 'passed', summary: 'ok', artifact_ids: ['not-a-real-id'] },
    });
    assert.equal(bogus.status, 400);
    assert.equal(bogus.data.error, 'INVALID_ARTIFACT_IDS');
    const rep = await report(env, alphaWorker, c.execution.id, 'passed', {
      artifact_ids: [up1.data.artifact.id, up2.data.artifact.id, mpData.artifact.id],
    });
    assert.equal(rep.execution.artifact_ids.length, 3);
    const st = await status(env, tt);
    assert.equal(st.artifacts.length, 3);
    assert.ok(st.artifacts.every((a: any) => a.execution_id === c.execution.id));
    const dl = await env.instance.app.request(`/api/test-artifacts/${up1.data.artifact.id}`, {
      headers: { Authorization: `Bearer ${alphaWorker}` },
    });
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await dl.arrayBuffer()), png);
  });

  it('AC-5: role isolation (worker/member/orchestrator), project scope 403 and secret 422 via REST + MCP', async () => {
    // beta suite + run created by the beta-scoped orchestrator
    await importSuite(env, 'beta', releaseSuite(), betaOrchestrator);
    const betaRun = await createRun(env, 'beta', { suite_id: 'release-smoke', artifact: ARTIFACT }, betaOrchestrator);
    const betaTT = betaRun.run.test_task_id;
    assert.match(betaTT, /^TR-BE-1$/);
    // beta orchestrator cannot touch alpha
    for (const [method, url, body] of [
      ['GET', '/api/projects/alpha/test-suites', undefined],
      ['POST', '/api/projects/alpha/test-suites/import', { suites: [releaseSuite()] }],
      ['POST', '/api/projects/alpha/test-runs', { suite_id: 'release-smoke', artifact: ARTIFACT }],
    ] as const) {
      const r = await req(env, url, { method, token: betaOrchestrator, body });
      assert.equal(r.status, 403, `${method} ${url}`);
    }

    // worker (alpha-only) forbidden template/run-management actions
    const alphaRun = await createRun(env, 'alpha', { suite_id: 'release-smoke', artifact: ARTIFACT, force_new: true });
    const alphaTT = alphaRun.run.test_task_id;
    const forbidden: Array<[string, string, unknown]> = [
      ['GET', '/api/projects/alpha/test-suites', undefined],
      ['POST', '/api/projects/alpha/test-suites', { suite_key: 'w', name: 'w' }],
      ['POST', '/api/projects/alpha/test-suites/import', { suites: [releaseSuite()] }],
      ['GET', '/api/projects/alpha/test-suites/export', undefined],
      ['POST', '/api/projects/alpha/test-runs', { suite_id: 'release-smoke', artifact: ARTIFACT }],
      ['GET', '/api/projects/alpha/test-runs', undefined],
      ['POST', `/api/test-runs/${alphaTT}/recover-stale`, { reason: 'x' }],
    ];
    const suites = await req(env, '/api/projects/alpha/test-suites', { token: env.orchestratorToken });
    const suiteId = suites.data.suites.find((s: any) => s.suite_key === 'release-smoke').id;
    const detail = await req(env, `/api/test-suites/${suiteId}`, { token: env.orchestratorToken });
    forbidden.push(['PATCH', `/api/test-suites/${suiteId}`, { name: 'hacked' }]);
    forbidden.push(['DELETE', `/api/test-suites/${suiteId}`, undefined]);
    forbidden.push(['PATCH', `/api/test-stages/${detail.data.stages[0].id}`, { name: 'hacked' }]);
    forbidden.push(['PATCH', `/api/test-cases/${detail.data.stages[0].cases[0].id}`, { title: 'hacked' }]);
    forbidden.push(['GET', `/api/test-suites/${suiteId}`, undefined]);
    for (const [method, url, body] of forbidden) {
      const r = await req(env, url, { method, token: alphaWorker, body });
      assert.equal(r.status, 403, `worker ${method} ${url} → ${r.status}`);
    }
    // worker allowed: status / claim / heartbeat / report on own project
    assert.equal((await req(env, `/api/test-runs/${alphaTT}`, { token: alphaWorker })).status, 200);
    // worker cross-project → 403
    assert.equal((await req(env, `/api/test-runs/${betaTT}`, { token: alphaWorker })).status, 403);
    const crossClaim = await req(env, `/api/test-runs/${betaTT}/claim`, {
      method: 'POST',
      token: alphaWorker,
      body: { agent_name: 'x', host: 'y' },
    });
    assert.equal(crossClaim.status, 403);
    const betaExec = await claim(env, betaOrchestrator, betaTT, 'beta-agent', { capabilities: ['windows'] });
    for (const [url, body] of [
      [`/api/test-executions/${betaExec.execution.id}/report`, { result: 'passed', summary: 'x' }],
      [`/api/test-executions/${betaExec.execution.id}/heartbeat`, {}],
      [`/api/test-executions/${betaExec.execution.id}/artifacts`, { filename: 'a.log', content_base64: 'aGk=' }],
    ] as const) {
      const r = await req(env, url, { method: 'POST', token: alphaWorker, body });
      assert.equal(r.status, 403, url);
    }

    // member (cookie user) can read status but cannot claim
    const createdUser = await req(env, '/api/users', {
      method: 'POST',
      token: env.adminToken,
      body: { username: 'qa-member', display_name: 'QA Member', role: 'member', project_ids: ['alpha'], password: 'member-pass-1' },
    });
    assert.equal(createdUser.status, 201, JSON.stringify(createdUser.data));
    const login = await env.instance.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'qa-member', password: 'member-pass-1' }),
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    assert.equal((await req(env, `/api/test-runs/${alphaTT}`, { cookie })).status, 200);
    assert.equal((await req(env, '/api/projects/alpha/test-runs', { cookie })).status, 200);
    assert.equal(
      (await req(env, `/api/test-runs/${alphaTT}/claim`, { method: 'POST', cookie, body: { agent_name: 'm', host: 'h' } })).status,
      403,
    );
    assert.equal((await req(env, `/api/test-runs/${betaTT}`, { cookie })).status, 403);

    // secret scanning → 422
    const leakImport = await req(env, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suites: [releaseSuite({ suite_key: 'leaky', description: `token ${FAKE_ANTHROPIC}` })] },
    });
    assert.equal(leakImport.status, 422);
    const leakRun = await req(env, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suite_id: 'release-smoke', artifact: { ...ARTIFACT, installer_url: FAKE_DB_URI } },
    });
    assert.equal(leakRun.status, 422);
    const c = await claim(env, alphaWorker, alphaTT, 'leaker', { capabilities: ['windows'] });
    const leakReport = await req(env, `/api/test-executions/${c.execution.id}/report`, {
      method: 'POST',
      token: alphaWorker,
      body: { result: 'failed', summary: 'see log', error_detail: `auth header ${FAKE_GITHUB}` },
    });
    assert.equal(leakReport.status, 422);
    assert.equal(leakReport.data.error, 'SECRET_LEAK_DETECTED');
    // the execution stays running (nothing persisted)
    assert.equal(execByKey(await status(env, alphaTT), 'install-pkg').status, 'running');

    // MCP parity
    const mcpImport = await mcp(env, alphaWorker, 'import_test_suites', { project_id: 'alpha', suites: [releaseSuite()] });
    assert.equal(mcpImport.isError, true);
    assert.equal(mcpImport.data.error, 'FORBIDDEN');
    const mcpCreate = await mcp(env, alphaWorker, 'create_test_run', {
      project_id: 'alpha',
      suite_id: 'release-smoke',
      artifact: ARTIFACT,
    });
    assert.equal(mcpCreate.data.status, 403);
    const mcpCross = await mcp(env, alphaWorker, 'get_test_run_status', { test_task_id: betaTT });
    assert.equal(mcpCross.data.error, 'PROJECT_SCOPE_DENIED');
    const mcpReport = await mcp(env, alphaWorker, 'report_test_result', {
      execution_id: c.execution.id,
      result: 'warning',
      summary: 'flaky toast',
      metrics: { retries: 1 },
    });
    assert.equal(mcpReport.isError, false, JSON.stringify(mcpReport.data));
    assert.equal(mcpReport.data.execution.status, 'warning');
    const mcpClaim = await mcp(env, alphaWorker, 'claim_next_test_case', {
      test_task_id: alphaTT,
      agent_name: 'mcp-agent',
      host: 'vm-1',
    });
    assert.equal(mcpClaim.data.status, 'assigned');
    assert.equal(mcpClaim.data.execution.case_key, 'first-launch');
    const mcpHb = await mcp(env, alphaWorker, 'heartbeat_test_execution', {
      execution_id: mcpClaim.data.execution.id,
      phase_note: 'launching',
    });
    assert.equal(mcpHb.data.execution.phase_note, 'launching');
    const mcpUpload = await mcp(env, alphaWorker, 'upload_test_artifact', {
      execution_id: mcpClaim.data.execution.id,
      filename: 'launch.txt',
      kind: 'log',
      content_base64: Buffer.from('launched ok').toString('base64'),
    });
    assert.equal(mcpUpload.isError, false, JSON.stringify(mcpUpload.data));
    const mcpStatus = await mcp(env, alphaWorker, 'get_test_run_status', { test_task_id: alphaTT });
    assert.equal(mcpStatus.data.warnings.length, 1);
    const orchList = await mcp(env, env.orchestratorToken, 'list_test_runs', { project_id: 'alpha' });
    assert.ok(orchList.data.runs.length > 0);
    const orchExport = await mcp(env, env.orchestratorToken, 'export_test_suites', { project_id: 'alpha', suite_id: 'release-smoke' });
    assert.equal(orchExport.data.suites.length, 1);
    const workerRecover = await mcp(env, alphaWorker, 'recover_stale_test_execution', {
      test_task_id: alphaTT,
      reason: 'x',
    });
    assert.equal(workerRecover.data.error, 'FORBIDDEN');

    // Existing task/MCP surfaces remain untouched (backward compatibility smoke)
    const snap = await mcp(env, env.orchestratorToken, 'get_project_snapshot', { project_id: 'alpha' });
    assert.equal(snap.isError, false);
  });
});
