import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { createApp, type AppInstance } from '../src/app.js';

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(import.meta.dirname, '../../../skills/agent-pm-ticket/scripts/ticket-cli.mjs');

interface Env {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  adminCookie: string;
  memberCookie: string;
  projectId: string;
  otherProjectId: string;
}

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

async function req(
  app: AppInstance['app'],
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
  const res = await app.request(urlPath, {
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

async function mcp(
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

function extractSessionCookie(headers: Headers): string {
  const setCookie = headers.get('set-cookie') ?? '';
  const match = /apm_session=[^;]+/.exec(setCookie);
  assert.ok(match, `expected apm_session cookie in "${setCookie}"`);
  return match[0];
}

function suitePayload(suiteKey = 'apm28-suite') {
  return {
    suites: [
      {
        suite_key: suiteKey,
        name: 'APM-28 Release Gate Suite',
        description: 'Suite for testing safe test run deletion',
        default_rerun_mode: 'full',
        enabled: true,
        variants: [
          {
            variant_key: 'channel-cn',
            name: '国内渠道',
            params: { region: 'cn' },
            overrides: [],
          },
        ],
        stages: [
          {
            stage_key: 'stage-install',
            name: '安装验证',
            stage_order: 10,
            mode: 'serial',
            failure_policy: 'block_immediately',
            cases: [
              {
                case_key: 'install-smoke',
                title: '安装包启动冒烟',
                instructions: 'Launch installer and verify startup',
                priority: 1,
              },
            ],
          },
          {
            stage_key: 'stage-core',
            name: '核心功能并行',
            stage_order: 20,
            mode: 'parallel',
            failure_policy: 'finish_stage_then_block',
            cases: [
              {
                case_key: 'core-login',
                title: '登录校验',
                instructions: 'Verify login flow',
                priority: 1,
              },
              {
                case_key: 'core-sync',
                title: '同步校验',
                instructions: 'Verify data sync',
                priority: 2,
              },
            ],
          },
        ],
      },
    ],
    prune: false,
  };
}

async function setupEnv(): Promise<Env> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm28-'));
  const instance = createApp({
    dataDir: dir,
    adminPassword: 'apm28-admin-pass-123!',
    silentBootstrap: true,
    webDistDir: path.join(dir, 'no-web-dist'),
  });
  const tokenFile = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const m = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(m, `missing ${label} token`);
    return m[1];
  };
  const adminToken = extract('ADMIN');
  const orchestratorToken = extract('ORCHESTRATOR');
  const workerToken = extract('WORKER');

  // Create two projects
  const p1 = await req(instance.app, '/api/projects', {
    method: 'POST',
    token: adminToken,
    body: { id: 'proj-del', key_prefix: 'DEL', name: 'Delete Test Project' },
  });
  assert.equal(p1.status, 201);

  const p2 = await req(instance.app, '/api/projects', {
    method: 'POST',
    token: adminToken,
    body: { id: 'proj-other', key_prefix: 'OTH', name: 'Other Scoped Project' },
  });
  assert.equal(p2.status, 201);

  // Import suites into both projects
  const imp1 = await req(instance.app, '/api/projects/proj-del/test-suites/import', {
    method: 'POST',
    token: adminToken,
    body: suitePayload('apm28-suite'),
  });
  assert.equal(imp1.status, 200);

  const imp2 = await req(instance.app, '/api/projects/proj-other/test-suites/import', {
    method: 'POST',
    token: adminToken,
    body: suitePayload('other-suite'),
  });
  assert.equal(imp2.status, 200);

  // Login admin cookie
  const adminLogin = await req(instance.app, '/api/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: 'apm28-admin-pass-123!' },
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = extractSessionCookie(adminLogin.headers);

  // Create member user and login
  const memberCreate = await req(instance.app, '/api/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'qa-member',
      display_name: 'QA Member',
      password: 'member-password-123!',
      role: 'member',
      project_ids: ['proj-del'],
    },
  });
  assert.equal(memberCreate.status, 201);

  const memberLogin = await req(instance.app, '/api/auth/login', {
    method: 'POST',
    body: { username: 'qa-member', password: 'member-password-123!' },
  });
  assert.equal(memberLogin.status, 200);
  const memberCookie = extractSessionCookie(memberLogin.headers);

  return {
    dir,
    instance,
    adminToken,
    orchestratorToken,
    workerToken,
    adminCookie,
    memberCookie,
    projectId: 'proj-del',
    otherProjectId: 'proj-other',
  };
}

describe('APM-28: Test Hub safe test run deletion (API, atomic cleanup, lineage, late workers & guards)', () => {
  let env: Env;

  before(async () => {
    env = await setupEnv();
  });

  after(() => {
    env.instance.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  });

  async function createRun(
    version: string,
    opts: { projectId?: string; suiteId?: string; variant_key?: string; note?: string } = {},
  ) {
    const pid = opts.projectId ?? env.projectId;
    const res = await req(env.instance.app, `/api/projects/${pid}/test-runs`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        suite_id: opts.suiteId ?? (pid === env.otherProjectId ? 'other-suite' : 'apm28-suite'),
        variant_key: opts.variant_key,
        artifact: { version, build_number: '101', channel: 'rc' },
        note: opts.note,
        force_new: true,
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    return res.data;
  }

  it('AC-1: enforces strict admin-only RBAC, project isolation, 404 on missing run, and records audit event', async () => {
    const created = await createRun('1.0.0', { variant_key: 'channel-cn' });
    const testTaskId = created.run.test_task_id as string;

    // Unauthenticated -> 401
    const unauth = await req(env.instance.app, `/api/test-runs/${testTaskId}`, {
      method: 'DELETE',
    });
    assert.equal(unauth.status, 401);

    // member cookie -> 403
    const memRes = await req(env.instance.app, `/api/test-runs/${testTaskId}`, {
      method: 'DELETE',
      cookie: env.memberCookie,
    });
    assert.equal(memRes.status, 403);

    // worker bearer -> 403
    const workerRes = await req(env.instance.app, `/api/test-runs/${testTaskId}`, {
      method: 'DELETE',
      token: env.workerToken,
    });
    assert.equal(workerRes.status, 403);

    // orchestrator bearer -> 403 (strictly admin only)
    const orchRes = await req(env.instance.app, `/api/test-runs/${testTaskId}`, {
      method: 'DELETE',
      token: env.orchestratorToken,
    });
    assert.equal(orchRes.status, 403);

    // Project-scoped admin token cannot delete run in another project -> 403
    const scopedTokRes = await req(env.instance.app, '/api/tokens', {
      method: 'POST',
      token: env.adminToken,
      body: { name: 'scoped-admin-other', role: 'admin', project_ids: [env.otherProjectId] },
    });
    assert.equal(scopedTokRes.status, 201);
    const scopedAdminToken = scopedTokRes.data.token as string;
    const crossProj = await req(env.instance.app, `/api/test-runs/${testTaskId}`, {
      method: 'DELETE',
      token: scopedAdminToken,
    });
    assert.equal(crossProj.status, 403);
    assert.equal(crossProj.data.error, 'PROJECT_SCOPE_DENIED');

    // Non-existent run as admin -> 404
    const missing = await req(env.instance.app, '/api/test-runs/TR-DEL-99999', {
      method: 'DELETE',
      token: env.adminToken,
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.data.error, 'TEST_RUN_NOT_FOUND');

    // Delete queued run using lowercase test_task_id with admin cookie -> 200
    const delRes = await req(env.instance.app, `/api/test-runs/${testTaskId.toLowerCase()}`, {
      method: 'DELETE',
      cookie: env.adminCookie,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deleted, true);
    assert.equal(delRes.data.test_task_id, testTaskId);
    assert.equal(delRes.data.previous_status, 'queued');
    assert.equal(delRes.data.deleted_executions_count, 3);

    // Deleting again returns 404
    const delAgain = await req(env.instance.app, `/api/test-runs/${testTaskId}`, {
      method: 'DELETE',
      token: env.adminToken,
    });
    assert.equal(delAgain.status, 404);

    // Audit event recorded with operator, deleted test_task_id, previous_status, timestamp
    const ev = env.instance.db
      .prepare(
        `SELECT * FROM events WHERE project_id = ? AND event_type = 'test_run_deleted' ORDER BY id DESC LIMIT 1`,
      )
      .get(env.projectId) as Record<string, unknown>;
    assert.ok(ev, 'expected test_run_deleted audit event');
    assert.equal(ev.actor_role, 'admin');
    assert.ok(ev.created_at);
    const payload = JSON.parse(String(ev.payload_json)) as Record<string, unknown>;
    assert.equal(payload.test_task_id, testTaskId);
    assert.equal(payload.previous_status, 'queued');
    assert.equal(payload.deleted_executions_count, 3);
  });

  it('AC-2: deletes running & waiting_for_human runs, removes physical artifacts (tolerating missing files), returns 404 to late worker calls, and clears snapshot queues', async () => {
    const created = await createRun('2.0.0', { variant_key: 'channel-cn' });
    const testTaskId = created.run.test_task_id as string;
    const runId = created.run.id as string;

    // Claim stage 1 and pass it
    const c1 = await req(env.instance.app, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'runner-1', host: 'mac-test' },
    });
    assert.equal(c1.status, 200);
    assert.equal(c1.data.status, 'assigned');
    const exec1Id = c1.data.execution.id as string;

    // Upload 2 physical artifacts (png + log)
    const art1 = await req(env.instance.app, `/api/test-executions/${exec1Id}/artifacts`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        filename: 'smoke.png',
        mime_type: 'image/png',
        kind: 'screenshot',
        content_base64: TINY_PNG_BASE64,
      },
    });
    assert.equal(art1.status, 201);
    const art1Id = art1.data.artifact.id as string;

    const art2 = await req(env.instance.app, `/api/test-executions/${exec1Id}/artifacts`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        filename: 'missing-on-disk.log',
        mime_type: 'text/plain',
        kind: 'log',
        content_base64: Buffer.from('hello smoke log\n', 'utf8').toString('base64'),
      },
    });
    assert.equal(art2.status, 201);
    const art2Id = art2.data.artifact.id as string;

    // Inspect physical paths on disk; manually delete art2 from disk to test tolerance
    const artRows = env.instance.db
      .prepare('SELECT id, storage_path FROM test_artifacts WHERE run_id = ?')
      .all(runId) as Array<{ id: string; storage_path: string }>;
    assert.equal(artRows.length, 2);
    const art1Disk = path.resolve(env.dir, 'artifacts', artRows.find((a) => a.id === art1Id)!.storage_path);
    const art2Disk = path.resolve(env.dir, 'artifacts', artRows.find((a) => a.id === art2Id)!.storage_path);
    assert.equal(fs.existsSync(art1Disk), true);
    assert.equal(fs.existsSync(art2Disk), true);
    fs.rmSync(art2Disk, { force: true });
    assert.equal(fs.existsSync(art2Disk), false);

    // Verify listTestRuns reports artifact_count === 2
    const listBefore = await req(env.instance.app, `/api/projects/${env.projectId}/test-runs`, {
      token: env.adminToken,
    });
    const listedRun = listBefore.data.runs.find((r: any) => r.id === runId);
    assert.equal(listedRun.artifact_count, 2);

    // Report stage 1 passed, then claim both parallel executions in stage 2:
    // one stays running, one pauses for human!
    const rep1 = await req(env.instance.app, `/api/test-executions/${exec1Id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'passed', summary: 'install smoke passed', artifact_ids: [art1Id, art2Id] },
    });
    assert.equal(rep1.status, 200);

    const c2 = await req(env.instance.app, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'runner-2', host: 'mac-test' },
    });
    const execRunningId = c2.data.execution.id as string;

    const c3 = await req(env.instance.app, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'runner-3', host: 'mac-test' },
    });
    const execHumanId = c3.data.execution.id as string;

    const pauseRes = await req(
      env.instance.app,
      `/api/test-executions/${execHumanId}/pause-for-human`,
      {
        method: 'POST',
        token: env.workerToken,
        body: { instruction_for_human: 'Please scan QR code for APM-28 test' },
      },
    );
    assert.equal(pauseRes.status, 200);

    // Snapshot before delete must include active run + waiting_human execution
    const snapBefore = await req(env.instance.app, `/api/projects/${env.projectId}/snapshot`, {
      token: env.adminToken,
    });
    assert.equal(snapBefore.status, 200);
    assert.ok(
      snapBefore.data.active_test_runs.some((r: any) => r.test_task_id === testTaskId),
      'expected active_test_runs to include running run',
    );
    assert.ok(
      snapBefore.data.waiting_human_executions.some((w: any) => w.test_task_id === testTaskId),
      'expected waiting_human_executions to include paused execution',
    );

    // Delete the active/waiting_for_human run
    const delRes = await req(env.instance.app, `/api/test-runs/${testTaskId}`, {
      method: 'DELETE',
      token: env.adminToken,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deleted, true);
    assert.equal(delRes.data.previous_status, 'running');
    assert.equal(delRes.data.deleted_executions_count, 3);
    assert.equal(delRes.data.deleted_artifacts_count, 2);
    assert.equal(delRes.data.deleted_files_count, 1);

    // Physical file cleaned up & DB rows gone
    assert.equal(fs.existsSync(art1Disk), false);
    const leftExecs = env.instance.db
      .prepare('SELECT COUNT(*) AS cnt FROM test_executions WHERE run_id = ?')
      .get(runId) as { cnt: number };
    assert.equal(leftExecs.cnt, 0);
    const leftStages = env.instance.db
      .prepare('SELECT COUNT(*) AS cnt FROM test_run_stages WHERE run_id = ?')
      .get(runId) as { cnt: number };
    assert.equal(leftStages.cnt, 0);
    const leftArts = env.instance.db
      .prepare('SELECT COUNT(*) AS cnt FROM test_artifacts WHERE run_id = ?')
      .get(runId) as { cnt: number };
    assert.equal(leftArts.cnt, 0);

    // Artifact download returns 404
    const dlArt = await req(env.instance.app, `/api/test-artifacts/${art1Id}`, {
      token: env.adminToken,
    });
    assert.equal(dlArt.status, 404);

    // Snapshot immediately cleared
    const snapAfter = await req(env.instance.app, `/api/projects/${env.projectId}/snapshot`, {
      token: env.adminToken,
    });
    assert.equal(snapAfter.status, 200);
    assert.equal(
      snapAfter.data.active_test_runs.some((r: any) => r.test_task_id === testTaskId),
      false,
    );
    assert.equal(
      snapAfter.data.waiting_human_executions.some((w: any) => w.test_task_id === testTaskId),
      false,
    );

    // Late in-flight worker requests return explicit 404 (never 500)
    const lateHb = await req(
      env.instance.app,
      `/api/test-executions/${execRunningId}/heartbeat`,
      {
        method: 'POST',
        token: env.workerToken,
        body: { phase_note: 'late heartbeat after delete' },
      },
    );
    assert.equal(lateHb.status, 404);
    assert.equal(lateHb.data.error, 'TEST_EXECUTION_NOT_FOUND');

    const lateReport = await req(
      env.instance.app,
      `/api/test-executions/${execRunningId}/report`,
      {
        method: 'POST',
        token: env.workerToken,
        body: { result: 'passed', summary: 'late report after delete' },
      },
    );
    assert.equal(lateReport.status, 404);
    assert.equal(lateReport.data.error, 'TEST_EXECUTION_NOT_FOUND');

    const latePause = await req(
      env.instance.app,
      `/api/test-executions/${execRunningId}/pause-for-human`,
      {
        method: 'POST',
        token: env.workerToken,
        body: { instruction_for_human: 'late pause' },
      },
    );
    assert.equal(latePause.status, 404);

    const lateClaim = await req(env.instance.app, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'runner-late', host: 'mac-test' },
    });
    assert.equal(lateClaim.status, 404);
    assert.equal(lateClaim.data.error, 'TEST_RUN_NOT_FOUND');

    // Late MCP heartbeat & report return clean 404 error (not 500)
    const mcpHb = await mcp(env.instance.app, env.workerToken, 'heartbeat_test_execution', {
      execution_id: execRunningId,
      phase_note: 'late mcp heartbeat',
    });
    assert.equal(mcpHb.isError, true);
    assert.equal(mcpHb.data.error, 'TEST_EXECUTION_NOT_FOUND');

    const mcpRep = await mcp(env.instance.app, env.workerToken, 'report_test_result', {
      execution_id: execRunningId,
      result: 'passed',
      summary: 'late mcp report',
    });
    assert.equal(mcpRep.isError, true);
    assert.equal(mcpRep.data.error, 'TEST_EXECUTION_NOT_FOUND');
  });

  it('AC-2: never deletes linked dev fix tasks and safely unbinds source_test_run_id / source_test_execution_id so task detail stays intact', async () => {
    const created = await createRun('3.0.0');
    const testTaskId = created.run.test_task_id as string;

    // Claim stage 1 and fail it so the run becomes blocked
    const c1 = await req(env.instance.app, `/api/test-runs/${testTaskId}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'runner-fix', host: 'mac-test' },
    });
    const failedExecId = c1.data.execution.id as string;
    const repFail = await req(env.instance.app, `/api/test-executions/${failedExecId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'failed', summary: 'installer crash on boot', error_detail: 'SIGABRT' },
    });
    assert.equal(repFail.status, 200);
    assert.equal(repFail.data.run.status, 'blocked');

    // Verify snapshot shows blocked_test_runs and unlinked_failed_executions before linking
    const snapBlocked = await req(env.instance.app, `/api/projects/${env.projectId}/snapshot`, {
      token: env.adminToken,
    });
    assert.ok(snapBlocked.data.blocked_test_runs.some((r: any) => r.test_task_id === testTaskId));
    assert.ok(
      snapBlocked.data.unlinked_failed_executions.some((u: any) => u.execution_id === failedExecId),
    );

    // Create fix ticket 1 referencing source_test_execution_id
    const fixTask1 = await req(env.instance.app, `/api/projects/${env.projectId}/tasks`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        title: 'Fix installer crash on boot',
        description: 'Must survive deletion of source test run',
        type: 'bug',
        priority: 0,
        source_test_execution_id: failedExecId,
      },
    });
    assert.equal(fixTask1.status, 201);
    const fixKey1 = fixTask1.data.key as string;

    // Create fix ticket 2 linked via source_test_run_id only
    const fixTask2 = await req(env.instance.app, `/api/projects/${env.projectId}/tasks`, {
      method: 'POST',
      token: env.adminToken,
      body: {
        title: 'Follow-up installer hardening',
        description: 'Linked by source_test_run_id only',
        type: 'improvement',
        priority: 2,
        source_test_run_id: testTaskId,
      },
    });
    assert.equal(fixTask2.status, 201);
    const fixKey2 = fixTask2.data.key as string;

    // Delete the blocked test run
    const delRes = await req(env.instance.app, `/api/test-runs/${testTaskId}`, {
      method: 'DELETE',
      token: env.adminToken,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.previous_status, 'blocked');
    assert.deepEqual([...delRes.data.unbound_task_keys].sort(), [fixKey1, fixKey2].sort());

    // Both dev fix tasks MUST still exist and be readable via GET /api/tasks/:key with clean null refs
    for (const key of [fixKey1, fixKey2]) {
      const detail = await req(env.instance.app, `/api/tasks/${key}`, {
        token: env.adminToken,
      });
      assert.equal(detail.status, 200);
      assert.equal(detail.data.task.key, key);
      assert.equal(detail.data.task.source_test_run_id, null);
      assert.equal(detail.data.task.source_test_execution_id, null);
      assert.equal(detail.data.task.source_test_case_key, null);
      assert.deepEqual(detail.data.linked_test_executions, []);
    }

    // Snapshot blocked_test_runs & unlinked_failed_executions cleared immediately
    const snapAfter = await req(env.instance.app, `/api/projects/${env.projectId}/snapshot`, {
      token: env.adminToken,
    });
    assert.equal(
      snapAfter.data.blocked_test_runs.some((r: any) => r.test_task_id === testTaskId),
      false,
    );
    assert.equal(
      snapAfter.data.unlinked_failed_executions.some((u: any) => u.test_task_id === testTaskId),
      false,
    );
  });

  it('AC-2: safely re-roots and re-parents R1->R2->R3 lineage when deleting parent/root, middle, or child runs', async () => {
    // --- Scenario A: R1 (blocked at stage 2) -> R2 (from_failed, blocked) -> R3 (full, passed_with_warnings), delete ROOT R1 ---
    const r1 = await createRun('4.0.0');
    const r1Key = r1.run.test_task_id as string;
    const r1Id = r1.run.id as string;

    // Pass stage 1, fail stage 2 in R1
    const r1c1 = await req(env.instance.app, `/api/test-runs/${r1Key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'w', host: 'h' },
    });
    await req(env.instance.app, `/api/test-executions/${r1c1.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'passed', summary: 'r1 stage1 ok' },
    });
    const r1c2 = await req(env.instance.app, `/api/test-runs/${r1Key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'w', host: 'h' },
    });
    const r1c3 = await req(env.instance.app, `/api/test-runs/${r1Key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'w', host: 'h' },
    });
    await req(env.instance.app, `/api/test-executions/${r1c2.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'failed', summary: 'r1 core login failed' },
    });
    await req(env.instance.app, `/api/test-executions/${r1c3.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: { result: 'passed', summary: 'r1 core sync ok' },
    });

    // Create R2 with from_failed inheriting stage 1 from R1
    const r2 = await req(env.instance.app, `/api/test-runs/${r1Key}/rerun`, {
      method: 'POST',
      token: env.adminToken,
      body: { rerun_mode: 'from_failed', version: '4.0.0', build_number: '102' },
    });
    assert.equal(r2.status, 201);
    const r2Key = r2.data.run.test_task_id as string;
    const r2Id = r2.data.run.id as string;

    // Create R3 from R2 and pass with warnings (R2 is intentionally left queued for lineage delete fixture)
    const r3 = await req(env.instance.app, `/api/test-runs/${r2Key}/rerun`, {
      method: 'POST',
      token: env.adminToken,
      body: { rerun_mode: 'full', version: '4.0.0', build_number: '103', force_new: true },
    });
    assert.equal(r3.status, 201);
    const r3Key = r3.data.run.test_task_id as string;
    const r3Id = r3.data.run.id as string;

    // Complete R3 with passed_with_warnings
    for (let i = 0; i < 3; i += 1) {
      const claim = await req(env.instance.app, `/api/test-runs/${r3Key}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { agent_name: 'w', host: 'h' },
      });
      assert.equal(claim.data.status, 'assigned');
      await req(env.instance.app, `/api/test-executions/${claim.data.execution.id}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: { result: i === 2 ? 'warning' : 'passed', summary: `r3 case ${i}` },
      });
    }

    // Delete ROOT R1
    const delR1 = await req(env.instance.app, `/api/test-runs/${r1Key}`, {
      method: 'DELETE',
      token: env.adminToken,
    });
    assert.equal(delR1.status, 200);
    assert.deepEqual(delR1.data.relinked_child_run_ids, [r2Id]);
    assert.equal(delR1.data.new_root_run_id, r2Id);

    // Check R2 and R3 lineage queries succeed without error
    const linByR2 = await req(env.instance.app, `/api/test-runs/${r2Key}/lineage`, {
      token: env.adminToken,
    });
    assert.equal(linByR2.status, 200);
    assert.equal(linByR2.data.root_run_id, r2Id);
    assert.equal(linByR2.data.root_test_task_id, r2Key);
    assert.deepEqual(
      linByR2.data.rounds.map((x: any) => x.run.test_task_id),
      [r2Key, r3Key],
    );
    assert.equal(linByR2.data.rounds[0].run.parent_run_id, null);
    assert.equal(linByR2.data.rounds[1].run.parent_run_id, r2Id);
    assert.equal(linByR2.data.release_qualified, true);

    const linByR3 = await req(env.instance.app, `/api/test-runs/${r3Key}/lineage`, {
      token: env.adminToken,
    });
    assert.equal(linByR3.status, 200);
    assert.equal(linByR3.data.root_run_id, r2Id);
    assert.equal(linByR3.data.rounds.length, 2);

    const linByVersion = await req(
      env.instance.app,
      `/api/projects/${env.projectId}/test-runs/lineage?version=4.0.0`,
      { token: env.adminToken },
    );
    assert.equal(linByVersion.status, 200);
    assert.equal(linByVersion.data.lineages.length, 1);
    assert.equal(linByVersion.data.lineages[0].rounds.length, 2);

    // Verify R2's inherited stage 1 execution had inherited_from_execution_id cleared safely
    const r2Status = await req(env.instance.app, `/api/test-runs/${r2Key}`, {
      token: env.adminToken,
    });
    const inheritedExec = r2Status.data.stages[0].executions[0];
    assert.equal(inheritedExec.inherited, true);
    assert.equal(inheritedExec.inherited_from_execution_id, null);
    assert.equal(inheritedExec.status, 'passed');

    // Now delete CHILD R3 (passed_with_warnings) -> R2 stays valid alone
    const delR3 = await req(env.instance.app, `/api/test-runs/${r3Key}`, {
      method: 'DELETE',
      token: env.adminToken,
    });
    assert.equal(delR3.status, 200);
    assert.equal(delR3.data.previous_status, 'passed_with_warnings');
    const linR2Only = await req(env.instance.app, `/api/test-runs/${r2Key}/lineage`, {
      token: env.adminToken,
    });
    assert.equal(linR2Only.status, 200);
    assert.deepEqual(
      linR2Only.data.rounds.map((x: any) => x.run.test_task_id),
      [r2Key],
    );

    // --- Scenario B: S1 -> S2 -> S3, delete MIDDLE S2 -> S3 re-parents to S1 ---
    const s1 = await createRun('5.0.0');
    const s1Key = s1.run.test_task_id as string;
    const s1Id = s1.run.id as string;
    const s2 = await req(env.instance.app, `/api/test-runs/${s1Key}/rerun`, {
      method: 'POST',
      token: env.adminToken,
      body: { rerun_mode: 'full', version: '5.0.0', build_number: '202', force_new: true },
    });
    const s2Key = s2.data.run.test_task_id as string;
    const s3 = await req(env.instance.app, `/api/test-runs/${s2Key}/rerun`, {
      method: 'POST',
      token: env.adminToken,
      body: { rerun_mode: 'full', version: '5.0.0', build_number: '203', force_new: true },
    });
    const s3Key = s3.data.run.test_task_id as string;
    const s3Id = s3.data.run.id as string;

    const delS2 = await req(env.instance.app, `/api/test-runs/${s2Key}`, {
      method: 'DELETE',
      token: env.adminToken,
    });
    assert.equal(delS2.status, 200);
    assert.deepEqual(delS2.data.relinked_child_run_ids, [s3Id]);
    assert.equal(delS2.data.new_root_run_id, null);

    const linS3 = await req(env.instance.app, `/api/test-runs/${s3Key}/lineage`, {
      token: env.adminToken,
    });
    assert.equal(linS3.status, 200);
    assert.equal(linS3.data.root_run_id, s1Id);
    assert.deepEqual(
      linS3.data.rounds.map((x: any) => x.run.test_task_id),
      [s1Key, s3Key],
    );
    assert.equal(linS3.data.rounds[1].run.parent_run_id, s1Id);
    assert.equal(linS3.data.rounds[1].run.parent_test_task_id, s1Key);

    // Silence unused var check
    assert.ok(r1Id && r3Id);
  });

  it('AC-3/APM-17 guard: DeleteTestRunModal resets only on [open, runId] and protects active runs', () => {
    const webSrcRoot = path.resolve(import.meta.dirname, '../../web/src');
    const modalsSrc = fs.readFileSync(
      path.join(webSrcRoot, 'components/TestRunModals.tsx'),
      'utf8',
    );
    const detailSrc = fs.readFileSync(
      path.join(webSrcRoot, 'components/TestRunDetailView.tsx'),
      'utf8',
    );
    const hubSrc = fs.readFileSync(
      path.join(webSrcRoot, 'components/TestHubView.tsx'),
      'utf8',
    );

    // DeleteTestRunModal effect depends on [open, runId], NOT [run]
    assert.match(modalsSrc, /useEffect\(\(\) => \{\s*if \(!open\) return;[\s\S]*?\}, \[open, runId\]\);/);
    // Delete buttons gated strictly on isAdmin
    assert.match(hubSrc, /isAdmin && \(\s*<button[\s\S]*?testhub-delete-run-btn-/);
    assert.match(detailSrc, /run-detail-delete-btn/);
    // Non-deletion of dev tickets notice present
    assert.ok(modalsSrc.includes('研发台已生成的关联修复 Ticket 不会被删除'));
  });

  it('AC-1/CLI: deletes passed run and validates ticket-cli.mjs test-run-delete confirmation & RBAC', async () => {
    const passedRun = await createRun('6.0.0');
    const passedKey = passedRun.run.test_task_id as string;
    for (let i = 0; i < 3; i += 1) {
      const claim = await req(env.instance.app, `/api/test-runs/${passedKey}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { agent_name: 'w-pass', host: 'h' },
      });
      assert.equal(claim.data.status, 'assigned');
      await req(env.instance.app, `/api/test-executions/${claim.data.execution.id}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: { result: 'passed', summary: `passed case ${i}` },
      });
    }
    const stCheck = await req(env.instance.app, `/api/test-runs/${passedKey}`, {
      token: env.adminToken,
    });
    assert.equal(stCheck.data.run.status, 'passed');

    const server = serve({ fetch: env.instance.app.fetch, hostname: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const runCli = async (args: string[], token: string) => {
        try {
          const out = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
            env: { ...process.env, AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: token },
          });
          return { code: 0, json: JSON.parse(out.stdout) as Record<string, any> };
        } catch (err: any) {
          return {
            code: Number(err.code ?? 1),
            json: JSON.parse(String(err.stdout || err.stderr || '{}')) as Record<string, any>,
          };
        }
      };

      // Missing --confirm -> exits with code 2 and CONFIRM_REQUIRED
      const noConfirm = await runCli(['test-run-delete', '--test-task-id', passedKey], env.adminToken);
      assert.equal(noConfirm.code, 2);
      assert.equal(noConfirm.json.error, 'CONFIRM_REQUIRED');

      // Orchestrator token -> 403
      const orchDel = await runCli(
        ['test-run-delete', '--test-task-id', passedKey, '--confirm', passedKey],
        env.orchestratorToken,
      );
      assert.notEqual(orchDel.code, 0);

      // Admin token with --confirm -> succeeds and deletes passed run
      const adminDel = await runCli(
        ['test-run-delete', '--test-task-id', passedKey, '--confirm', passedKey],
        env.adminToken,
      );
      assert.equal(adminDel.code, 0, JSON.stringify(adminDel));
      assert.equal(adminDel.json.deleted, true);
      assert.equal(adminDel.json.previous_status, 'passed');
      assert.equal(adminDel.json.test_task_id, passedKey);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
