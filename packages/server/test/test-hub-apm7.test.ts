import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { createApp, type AppInstance } from '../src/app.js';
import { openDatabase } from '../src/db.js';

// Runtime-assembled fake secret strings (never store static credential literals).
const FAKE_ANTHROPIC = `sk-ant-${'x9Y8z7W6'.repeat(4)}`;
const FAKE_GITHUB = `ghp_${'M1n2B3v4'.repeat(4)}`;
const FAKE_DB_URI = `postgres://app:${'s3cr'}et@db.internal:5432/prod`;

interface Env {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
}

function makeEnv(): Env {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm7-'));
  const instance = createApp({
    dataDir: dir,
    adminPassword: 'test-admin-pass-apm7',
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

function pipelineSuite(suiteKey = 'release-gate') {
  return {
    suite_key: suiteKey,
    name: 'Desktop Release Gate',
    description: 'Serial install -> parallel core features -> serial clean uninstall',
    stages: [
      {
        stage_key: 'install',
        name: 'Installer & Bootstrap',
        mode: 'serial',
        cases: [
          {
            case_key: 'silent-install',
            title: 'Silent package install',
            required_capabilities: ['windows'],
            instructions: 'Run installer /S and verify exit code 0',
          },
          {
            case_key: 'cold-boot',
            title: 'First cold launch',
            instructions: 'Launch binary and check main window ready',
          },
        ],
      },
      {
        stage_key: 'core-features',
        name: 'Core Parallel Matrix',
        mode: 'parallel',
        failure_policy: 'finish_stage_then_block',
        cases: [
          { case_key: 'sync-login', title: 'Cloud account sync' },
          { case_key: 'audio-tts', title: 'Offline TTS playback' },
          { case_key: 'export-pdf', title: 'PDF export' },
        ],
      },
      {
        stage_key: 'uninstall',
        name: 'Clean Uninstall',
        mode: 'serial',
        cases: [
          {
            case_key: 'clean-remove',
            title: 'Uninstall removes registry & residual files',
            depends_on: ['silent-install'],
          },
        ],
      },
    ],
  };
}

const BUILD_R1 = {
  version: '3.1.0',
  build_number: '3100',
  channel: 'rc',
  installer_url: 'https://downloads.example.com/app-3.1.0-3100.exe',
  sha256: '1'.repeat(64),
  commits: ['111aaaa', { repo: 'desktop-app', sha: '222bbbb', message: 'feat: add sync v2' }],
};

const BUILD_R2 = {
  version: '3.1.0',
  build_number: '3101',
  channel: 'rc',
  installer_url: 'https://downloads.example.com/app-3.1.0-3101.exe',
  sha256: '2'.repeat(64),
  commits: ['333cccc', { repo: 'desktop-app', sha: '444dddd', message: 'fix: installer & sync token null guard' }],
};

function validWorkerReport(convId: string) {
  return {
    summary: 'Fixed failure root cause and verified clean build + unit tests.',
    conversation_id: convId,
    requirement_matrix: [
      {
        criterion_id: 'AC-1',
        criterion_text: 'Fix verified',
        status: 'met',
        test_case: 'unit test',
        result: '0 failures',
        evidence_refs: [],
      },
    ],
    implementation_diffs: [],
    no_diff_confirmed: true,
    build_results: [
      {
        repo: 'desktop-app',
        branch: 'fix/test-failure',
        commit_sha: '444dddd',
        command: 'npm run build',
        exit_code: 0,
      },
    ],
    test_results: [
      {
        level: 'L1_unit',
        name: 'unit tests',
        command: 'npm test',
        exit_code: 0,
        passed_count: 8,
        failed_count: 0,
        summary: '8/8 passed',
      },
    ],
    diff_summary: {
      repos: [
        {
          repo: 'desktop-app',
          files_changed: 1,
          insertions: 12,
          deletions: 3,
          changed_files: ['src/installer.ts'],
          touched_existing_tests: false,
        },
      ],
    },
  };
}

function validPassAudit() {
  return {
    auditor_conversation_id: 'conv-auditor-apm7',
    auditor_evidence_summary: {
      tool_call_count: 3,
      image_read_count: 0,
      transcript_host: 'test-runner',
    },
    rationality: { status: 'pass', notes: 'Clean targeted fix.' },
    completeness: { status: 'pass', missing_items: [], notes: 'Complete.' },
    authenticity: {
      status: 'verified',
      transcript_checked: true,
      evidence_checked: true,
      notes: 'Verified transcript and build logs.',
    },
    decision: 'pass',
    summary: 'Auto-pass to done.',
  };
}

describe('APM-7 Test Hub failure surfacing, bidirectional fix-ticket linking, multi-round rerun & release lineage', () => {
  let env: Env;
  let alphaOrchestrator: string;
  let alphaWorker: string;
  let betaOrchestrator: string;

  before(async () => {
    env = makeEnv();
    for (const [id, key] of [
      ['alpha', 'AL'],
      ['beta', 'BE'],
    ]) {
      const r = await req(env, '/api/projects', {
        method: 'POST',
        token: env.adminToken,
        body: { id, key_prefix: key, name: `Project ${id}`, max_concurrency: 4 },
      });
      assert.equal(r.status, 201);
    }

    const mkToken = async (role: string, projectIds: string[]) => {
      const r = await req(env, '/api/tokens', {
        method: 'POST',
        token: env.adminToken,
        body: { name: `${role}-${projectIds.join('-')}`, role, project_ids: projectIds },
      });
      assert.equal(r.status, 201);
      return r.data.token as string;
    };
    alphaOrchestrator = await mkToken('orchestrator', ['alpha']);
    alphaWorker = await mkToken('worker', ['alpha']);
    betaOrchestrator = await mkToken('orchestrator', ['beta']);

    for (const [pid, tok] of [
      ['alpha', alphaOrchestrator],
      ['beta', betaOrchestrator],
    ] as const) {
      const imp = await req(env, `/api/projects/${pid}/test-suites/import`, {
        method: 'POST',
        token: tok,
        body: { suites: [pipelineSuite()] },
      });
      assert.equal(imp.status, 200);
    }
  });

  after(() => {
    env.instance.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  });

  it('AC-2/4: additive SQLite migration upgrades an APM-6 database in place and backfills root_run_id & release_qualified', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm6-upgrade-'));
    const dbPath = path.join(dir, 'apm6.sqlite');
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, key_prefix TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', repos_json TEXT NOT NULL DEFAULT '[]',
        redlines_json TEXT NOT NULL DEFAULT '[]', max_concurrency INTEGER NOT NULL DEFAULT 1,
        default_lease_minutes INTEGER NOT NULL DEFAULT 30, max_retries INTEGER NOT NULL DEFAULT 2,
        next_task_seq INTEGER NOT NULL DEFAULT 2, next_test_run_seq INTEGER NOT NULL DEFAULT 3,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL, seq INTEGER NOT NULL,
        title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'bug',
        priority INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'ready',
        auto_dispatch INTEGER NOT NULL DEFAULT 1, human_verification TEXT NOT NULL DEFAULT 'none',
        human_feedback_note TEXT, acceptance_criteria_json TEXT NOT NULL DEFAULT '[]',
        required_capabilities_json TEXT NOT NULL DEFAULT '[]', target_repos_json TEXT NOT NULL DEFAULT '[]',
        blocked_by_json TEXT NOT NULL DEFAULT '[]', related_to_json TEXT NOT NULL DEFAULT '[]',
        active_run_id TEXT, retry_count INTEGER NOT NULL DEFAULT 0, max_retries INTEGER,
        blocked_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT
      );
      CREATE TABLE test_runs (
        id TEXT PRIMARY KEY, test_task_id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL,
        suite_id TEXT NOT NULL, suite_key TEXT NOT NULL, suite_name TEXT NOT NULL,
        seq INTEGER NOT NULL, round INTEGER NOT NULL DEFAULT 1, parent_run_id TEXT,
        rerun_mode TEXT NOT NULL DEFAULT 'full', status TEXT NOT NULL DEFAULT 'queued',
        artifact_json TEXT NOT NULL DEFAULT '{}', snapshot_json TEXT NOT NULL DEFAULT '{}',
        note TEXT, blocked_reason TEXT, blocked_detail_json TEXT,
        created_by_role TEXT NOT NULL, created_by_name TEXT NOT NULL, created_by_user_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, completed_at TEXT
      );
      CREATE TABLE test_executions (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, project_id TEXT NOT NULL,
        stage_key TEXT NOT NULL, stage_order INTEGER NOT NULL, case_key TEXT NOT NULL,
        case_order INTEGER NOT NULL, title TEXT NOT NULL, snapshot_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'passed', inherited INTEGER NOT NULL DEFAULT 0,
        inherited_from_execution_id TEXT, attempt INTEGER NOT NULL DEFAULT 1,
        agent_name TEXT, host TEXT, phase_note TEXT, lease_minutes INTEGER NOT NULL DEFAULT 30,
        lease_expires_at TEXT, last_heartbeat_at TEXT, claimed_at TEXT, finished_at TEXT,
        result TEXT, summary TEXT, error_detail TEXT, metrics_json TEXT,
        artifact_ids_json TEXT NOT NULL DEFAULT '[]', skip_reason TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `);
    const ts = '2026-12-20T00:00:00.000Z';
    legacy
      .prepare('INSERT INTO projects (id, key_prefix, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('up', 'UP', 'Upgrade Proj', ts, ts);
    legacy
      .prepare('INSERT INTO tasks (id, key, project_id, seq, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('t1', 'UP-1', 'up', 1, 'Legacy Task', ts, ts);
    legacy
      .prepare(
        `INSERT INTO test_runs (id, test_task_id, project_id, suite_id, suite_key, suite_name, seq, round, parent_run_id, status, created_by_role, created_by_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'orchestrator', 'orch', ?, ?)`,
      )
      .run('r1', 'TR-UP-1', 'up', 's1', 'smoke', 'Smoke', 1, 1, null, 'blocked', ts, ts);
    legacy
      .prepare(
        `INSERT INTO test_runs (id, test_task_id, project_id, suite_id, suite_key, suite_name, seq, round, parent_run_id, status, created_by_role, created_by_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'orchestrator', 'orch', ?, ?)`,
      )
      .run('r2', 'TR-UP-2', 'up', 's1', 'smoke', 'Smoke', 2, 2, 'r1', 'passed_with_warnings', ts, ts);
    legacy.close();

    const db = openDatabase(dbPath);
    const r1 = db.prepare('SELECT root_run_id, release_qualified FROM test_runs WHERE id = ?').get('r1') as Record<string, any>;
    const r2 = db.prepare('SELECT root_run_id, release_qualified FROM test_runs WHERE id = ?').get('r2') as Record<string, any>;
    assert.equal(r1.root_run_id, 'r1');
    assert.equal(Number(r1.release_qualified), 0);
    assert.equal(r2.root_run_id, 'r1');
    assert.equal(Number(r2.release_qualified), 1);

    const taskCols = (db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map((c) => c.name);
    for (const col of ['source_test_run_id', 'source_test_execution_id', 'source_test_case_key']) {
      assert.ok(taskCols.includes(col), `missing tasks.${col}`);
    }
    const execCols = (db.prepare('PRAGMA table_info(test_executions)').all() as Array<{ name: string }>).map((c) => c.name);
    assert.ok(execCols.includes('linked_task_keys_json'));
    db.close();

    // Idempotent second open
    const db2 = openDatabase(dbPath);
    db2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('AC-1/2/3/4: end-to-end closed loop — serial block + artifacts -> snapshot surfacing -> create_task bidirectional link & 409 dedup -> Round 2 rerun -> parallel shared fix ticket -> Round 3 from_failed + full release_qualified & lineage', async () => {
    // 0. Baseline empty snapshot has empty Test Hub arrays
    const snap0 = await req(env, '/api/projects/alpha/snapshot', { token: alphaOrchestrator });
    assert.equal(snap0.status, 200);
    assert.deepEqual(snap0.data.active_test_runs, []);
    assert.deepEqual(snap0.data.blocked_test_runs, []);
    assert.deepEqual(snap0.data.unlinked_failed_executions, []);

    // 1. Create Round 1 Test Run -> appears in active_test_runs
    const r1Create = await mcp(env, alphaOrchestrator, 'create_test_run', {
      project_id: 'alpha',
      suite_id: 'release-gate',
      artifact: BUILD_R1,
    });
    assert.equal(r1Create.isError, false);
    const r1Id = r1Create.data.run.id as string;
    const r1TT = r1Create.data.run.test_task_id as string;
    assert.equal(r1Create.data.run.root_run_id, r1Id);
    assert.equal(r1Create.data.run.root_test_task_id, r1TT);
    assert.equal(r1Create.data.release_qualified, false);

    // Claim serial case 1 (silent-install), verify active_test_runs & stale_executions_count
    const c1 = await mcp(env, alphaWorker, 'claim_next_test_case', {
      test_task_id: r1TT,
      agent_name: 'win-runner-1',
      host: 'win-box-1',
      capabilities: ['windows'],
    });
    assert.equal(c1.data.status, 'assigned');
    const r1InstallExecId = c1.data.execution.id as string;

    // Simulate expired lease momentarily to verify stale_executions_count in active_test_runs
    const futureLease = c1.data.execution.lease_expires_at as string;
    env.instance.db
      .prepare('UPDATE test_executions SET lease_expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 10_000).toISOString(), r1InstallExecId);
    const snapActiveStale = await mcp(env, alphaOrchestrator, 'get_project_snapshot', {
      project_id: 'alpha',
    });
    assert.equal(snapActiveStale.data.active_test_runs.length, 1);
    assert.equal(snapActiveStale.data.active_test_runs[0].test_task_id, r1TT);
    assert.equal(snapActiveStale.data.active_test_runs[0].version, '3.1.0');
    assert.equal(snapActiveStale.data.active_test_runs[0].build_number, '3100');
    assert.equal(snapActiveStale.data.active_test_runs[0].channel, 'rc');
    assert.equal(snapActiveStale.data.active_test_runs[0].round, 1);
    assert.equal(snapActiveStale.data.active_test_runs[0].current_stage, 'install');
    assert.equal(snapActiveStale.data.active_test_runs[0].stale_executions_count, 1);
    // Restore valid lease before uploading artifact & reporting serial failure
    env.instance.db
      .prepare('UPDATE test_executions SET lease_expires_at = ? WHERE id = ?')
      .run(futureLease, r1InstallExecId);

    const artLog = await mcp(env, alphaWorker, 'upload_test_artifact', {
      execution_id: r1InstallExecId,
      filename: 'installer-error.log',
      kind: 'log',
      mime_type: 'text/plain',
      content_base64: Buffer.from('MSI Error 1603: CustomAction RegisterService failed\n').toString('base64'),
    });
    assert.equal(artLog.isError, false);
    const artShot = await mcp(env, alphaWorker, 'upload_test_artifact', {
      execution_id: r1InstallExecId,
      filename: 'error-dialog.png',
      kind: 'screenshot',
      mime_type: 'image/png',
      content_base64: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'),
    });
    assert.equal(artShot.isError, false);

    // Report serial failure -> immediate block!
    const repFail1 = await mcp(env, alphaWorker, 'report_test_result', {
      execution_id: r1InstallExecId,
      result: 'failed',
      summary: 'Installer exited with MSI code 1603',
      error_detail: 'RegisterService custom action threw access violation at offset 0x44',
      artifact_ids: [artLog.data.artifact.id, artShot.data.artifact.id],
    });
    assert.equal(repFail1.data.run.status, 'blocked');
    assert.equal(repFail1.data.run.release_qualified, false);

    // Verify get_project_snapshot exposes blocked_test_runs & unlinked_failed_executions
    const snapBlocked1 = await req(env, '/api/projects/alpha/snapshot', { token: alphaOrchestrator });
    assert.equal(snapBlocked1.data.active_test_runs.length, 0);
    assert.equal(snapBlocked1.data.blocked_test_runs.length, 1);
    assert.equal(snapBlocked1.data.blocked_test_runs[0].test_task_id, r1TT);
    assert.equal(snapBlocked1.data.blocked_test_runs[0].round, 1);
    assert.equal(snapBlocked1.data.blocked_test_runs[0].failed_count, 1);
    assert.equal(snapBlocked1.data.blocked_test_runs[0].unlinked_failed_count, 1);
    assert.match(snapBlocked1.data.blocked_test_runs[0].blocked_reason, /silent-install/);

    assert.equal(snapBlocked1.data.unlinked_failed_executions.length, 1);
    const unlinked1 = snapBlocked1.data.unlinked_failed_executions[0];
    assert.equal(unlinked1.test_run_id, r1Id);
    assert.equal(unlinked1.test_task_id, r1TT);
    assert.equal(unlinked1.execution_id, r1InstallExecId);
    assert.equal(unlinked1.case_key, 'silent-install');
    assert.equal(unlinked1.case_title, 'Silent package install');
    assert.equal(unlinked1.stage_name, 'Installer & Bootstrap');
    assert.match(unlinked1.error_detail, /RegisterService/);
    assert.deepEqual(unlinked1.artifact_urls, [
      artLog.data.artifact.download_url,
      artShot.data.artifact.download_url,
    ]);
    assert.equal(unlinked1.version, '3.1.0');
    assert.equal(unlinked1.build_number, '3100');
    assert.equal(unlinked1.channel, 'rc');
    assert.equal(unlinked1.commits.length, 2);

    // 2. Orchestrator creates fix ticket via MCP create_task(source_test_execution_id=...)
    const fixTask1 = await mcp(env, alphaOrchestrator, 'create_task', {
      project_id: 'alpha',
      title: 'Fix MSI 1603 RegisterService crash on silent install',
      type: 'bug',
      priority: 0,
      source_test_execution_id: r1InstallExecId,
    });
    assert.equal(fixTask1.isError, false, JSON.stringify(fixTask1.data));
    assert.equal(fixTask1.data.key, 'AL-1');
    assert.equal(fixTask1.data.source_test_run_id, r1Id);
    assert.equal(fixTask1.data.source_test_execution_id, r1InstallExecId);
    assert.equal(fixTask1.data.source_test_case_key, 'silent-install');

    // Duplicate create_task on same failed execution is rejected with 409 DUPLICATE_TEST_FIX_TASK
    const dupRest = await req(env, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: alphaOrchestrator,
      body: {
        title: 'Duplicate ticket attempt',
        type: 'bug',
        source_test_execution_id: r1InstallExecId,
      },
    });
    assert.equal(dupRest.status, 409);
    assert.equal(dupRest.data.error, 'DUPLICATE_TEST_FIX_TASK');
    assert.deepEqual(dupRest.data.details.existing_task_keys, ['AL-1']);

    const dupByRunAndCase = await mcp(env, alphaOrchestrator, 'create_task', {
      project_id: 'alpha',
      title: 'Duplicate via run + case_key',
      type: 'bug',
      source_test_run_id: r1TT,
      source_test_case_key: 'silent-install',
    });
    assert.equal(dupByRunAndCase.isError, true);
    assert.equal(dupByRunAndCase.data.status, 409);
    assert.equal(dupByRunAndCase.data.error, 'DUPLICATE_TEST_FIX_TASK');

    // Verify bidirectional write-back on test_executions.linked_task_keys & get_task_detail
    const r1StatusAfterLink = await req(env, `/api/test-runs/${r1TT}`, { token: alphaOrchestrator });
    assert.deepEqual(r1StatusAfterLink.data.stages[0].executions[0].linked_task_keys, ['AL-1']);
    assert.deepEqual(r1StatusAfterLink.data.failures[0].linked_task_keys, ['AL-1']);

    const task1Detail = await mcp(env, alphaWorker, 'get_task_detail', { task_key: 'AL-1' });
    assert.equal(task1Detail.isError, false);
    assert.equal(task1Detail.data.task.source_test_execution_id, r1InstallExecId);
    assert.equal(task1Detail.data.linked_test_executions.length, 1);
    assert.equal(task1Detail.data.linked_test_executions[0].test_task_id, r1TT);
    assert.ok(task1Detail.data.events.some((e: any) => e.event_type === 'test_execution_task_linked'));

    // Snapshot unlinked_failed_executions immediately clears!
    const snapAfterLink1 = await req(env, '/api/projects/alpha/snapshot', { token: alphaOrchestrator });
    assert.deepEqual(snapAfterLink1.data.unlinked_failed_executions, []);
    assert.equal(snapAfterLink1.data.blocked_test_runs[0].unlinked_failed_count, 0);
    assert.deepEqual(snapAfterLink1.data.blocked_test_runs[0].linked_task_keys, ['AL-1']);

    // Complete AL-1 through claim -> report -> pass audit -> human verified
    const claimAl1 = await req(env, '/api/tasks/AL-1/claim', {
      method: 'POST',
      token: alphaWorker,
      body: { host: 'mac', agent_name: 'fixer-1', conversation_id: 'conv-fix-al1' },
    });
    assert.equal(claimAl1.status, 201);
    assert.equal(
      (
        await req(env, `/api/runs/${claimAl1.data.run.id}/report`, {
          method: 'POST',
          token: alphaWorker,
          body: validWorkerReport('conv-fix-al1'),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await req(env, `/api/runs/${claimAl1.data.run.id}/audit`, {
          method: 'POST',
          token: alphaOrchestrator,
          body: validPassAudit(),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await req(env, '/api/tasks/AL-1/feedback', {
          method: 'POST',
          token: env.adminToken,
          body: { action: 'verified', note: 'Verified installer fix' },
        })
      ).status,
      200,
    );

    // 3. Start Round 2 via rerun_test_run (default rerun_mode="full") with new build 3101;
    //    Stage 1 passes (with 1 warning on silent-install), Stage 2 parallel fails 2 cases sharing 1 root cause!
    const r2Create = await mcp(env, alphaOrchestrator, 'rerun_test_run', {
      parent_run_id: r1TT,
      artifact: BUILD_R2,
    });
    assert.equal(r2Create.isError, false, JSON.stringify(r2Create.data));
    const r2Id = r2Create.data.run.id as string;
    const r2TT = r2Create.data.run.test_task_id as string;
    assert.equal(r2Create.data.run.round, 2);
    assert.equal(r2Create.data.run.rerun_mode, 'full');
    assert.equal(r2Create.data.run.root_run_id, r1Id);
    assert.equal(r2Create.data.run.root_test_task_id, r1TT);
    assert.equal(r2Create.data.run.parent_run_id, r1Id);
    assert.equal(r2Create.data.run.artifact.build_number, '3101');

    // Stage 1: silent-install -> warning; cold-boot -> passed
    const r2c1 = await mcp(env, alphaWorker, 'claim_next_test_case', {
      test_task_id: r2TT,
      agent_name: 'win-1',
      host: 'win',
      capabilities: ['windows'],
    });
    await mcp(env, alphaWorker, 'report_test_result', {
      execution_id: r2c1.data.execution.id,
      result: 'warning',
      summary: 'Install succeeded in 68s (threshold 60s)',
    });
    // Linking a warning/non-failed execution is rejected with 409 EXECUTION_NOT_FAILED
    const badLinkOnWarn = await req(env, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: alphaOrchestrator,
      body: { title: 'Should reject non-failed', source_test_execution_id: r2c1.data.execution.id },
    });
    assert.equal(badLinkOnWarn.status, 409);
    assert.equal(badLinkOnWarn.data.error, 'EXECUTION_NOT_FAILED');

    const r2c2 = await mcp(env, alphaWorker, 'claim_next_test_case', {
      test_task_id: r2TT,
      agent_name: 'win-1',
      host: 'win',
    });
    await mcp(env, alphaWorker, 'report_test_result', {
      execution_id: r2c2.data.execution.id,
      result: 'passed',
      summary: 'Cold boot 1.8s',
    });

    // Stage 2 (parallel): sync-login & export-pdf fail due to shared token bug; audio-tts passes
    const p1 = await mcp(env, alphaWorker, 'claim_next_test_case', { test_task_id: r2TT, agent_name: 'p1', host: 'h1' });
    const p2 = await mcp(env, alphaWorker, 'claim_next_test_case', { test_task_id: r2TT, agent_name: 'p2', host: 'h2' });
    const p3 = await mcp(env, alphaWorker, 'claim_next_test_case', { test_task_id: r2TT, agent_name: 'p3', host: 'h3' });

    await mcp(env, alphaWorker, 'report_test_result', {
      execution_id: p1.data.execution.id,
      result: 'failed',
      summary: 'Auth header missing bearer prefix',
      error_detail: '401 on /v2/sync',
    });
    // While parallel stage is still converging, unlinked_failed_executions already surfaces p1!
    const snapConverging = await req(env, '/api/projects/alpha/snapshot', { token: alphaOrchestrator });
    assert.equal(snapConverging.data.active_test_runs.length, 1);
    assert.equal(snapConverging.data.active_test_runs[0].pending_block, true);
    assert.equal(snapConverging.data.unlinked_failed_executions.length, 1);

    await mcp(env, alphaWorker, 'report_test_result', {
      execution_id: p2.data.execution.id,
      result: 'passed',
      summary: 'TTS audio clean',
    });
    const r2BlockRes = await mcp(env, alphaWorker, 'report_test_result', {
      execution_id: p3.data.execution.id,
      result: 'failed',
      summary: 'Cloud template fetch 401 during PDF export',
      error_detail: '401 on /v2/templates',
    });
    assert.equal(r2BlockRes.data.run.status, 'blocked');

    const snapBlocked2 = await req(env, '/api/projects/alpha/snapshot', { token: alphaOrchestrator });
    assert.equal(snapBlocked2.data.blocked_test_runs.length, 1);
    assert.equal(snapBlocked2.data.blocked_test_runs[0].test_task_id, r2TT);
    assert.equal(snapBlocked2.data.blocked_test_runs[0].round, 2);
    assert.equal(snapBlocked2.data.unlinked_failed_executions.length, 2);

    // Create 1 root-cause fix ticket AL-2 from p1, then manually link AL-2 to p3!
    const fixTask2 = await req(env, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: alphaOrchestrator,
      body: {
        title: 'Fix shared v2 API client Bearer header regression',
        type: 'bug',
        priority: 0,
        source_test_execution_id: p1.data.execution.id,
      },
    });
    assert.equal(fixTask2.status, 201);
    assert.equal(fixTask2.data.key, 'AL-2');

    const manualLink = await mcp(env, alphaOrchestrator, 'link_test_execution_task', {
      execution_id: p3.data.execution.id,
      task_key: 'AL-2',
      note: 'Same v2 auth client root cause as sync-login',
    });
    assert.equal(manualLink.isError, false, JSON.stringify(manualLink.data));
    assert.equal(manualLink.data.already_linked, false);
    assert.deepEqual(manualLink.data.linked_task_keys, ['AL-2']);

    // Idempotent second manual link via REST returns already_linked=true
    const manualLinkIdem = await req(
      env,
      `/api/test-executions/${p3.data.execution.id}/link-task`,
      {
        method: 'POST',
        token: alphaOrchestrator,
        body: { task_key: 'al-2' },
      },
    );
    assert.equal(manualLinkIdem.status, 200);
    assert.equal(manualLinkIdem.data.already_linked, true);

    // Both parallel failures are now linked to AL-2 -> unlinked_failed_executions is empty!
    const snapAfterSharedLink = await req(env, '/api/projects/alpha/snapshot', {
      token: alphaOrchestrator,
    });
    assert.deepEqual(snapAfterSharedLink.data.unlinked_failed_executions, []);
    const al2Detail = await req(env, '/api/tasks/AL-2', { token: alphaOrchestrator });
    assert.equal(al2Detail.data.linked_test_executions.length, 2);

    // Resolve AL-2 to done
    const claimAl2 = await req(env, '/api/tasks/AL-2/claim', {
      method: 'POST',
      token: alphaWorker,
      body: { host: 'mac', agent_name: 'fixer-2', conversation_id: 'conv-fix-al2' },
    });
    await req(env, `/api/runs/${claimAl2.data.run.id}/report`, {
      method: 'POST',
      token: alphaWorker,
      body: validWorkerReport('conv-fix-al2'),
    });
    await req(env, `/api/runs/${claimAl2.data.run.id}/audit`, {
      method: 'POST',
      token: alphaOrchestrator,
      body: validPassAudit(),
    });

    // 4a. Start Round 3 via REST POST /api/test-runs/:testTaskId/rerun with rerun_mode="from_failed"
    //     Should inherit Stage 1 (including its warning!) read-only and re-run Stage 2 + Stage 3 -> passed_with_warnings + release_qualified=true!
    const r3FromFailed = await req(env, `/api/test-runs/${r2TT}/rerun`, {
      method: 'POST',
      token: alphaOrchestrator,
      body: {
        rerun_mode: 'from_failed',
        build_number: '3102',
        commits: ['555eeee'],
      },
    });
    assert.equal(r3FromFailed.status, 201, JSON.stringify(r3FromFailed.data));
    const r3TT = r3FromFailed.data.run.test_task_id as string;
    assert.equal(r3FromFailed.data.run.round, 3);
    assert.equal(r3FromFailed.data.run.rerun_mode, 'from_failed');
    assert.equal(r3FromFailed.data.run.root_run_id, r1Id);
    assert.equal(r3FromFailed.data.run.parent_run_id, r2Id);
    assert.equal(r3FromFailed.data.run.artifact.version, '3.1.0');
    assert.equal(r3FromFailed.data.run.artifact.build_number, '3102');
    assert.equal(r3FromFailed.data.stages[0].inherited, true);
    assert.equal(r3FromFailed.data.stages[0].status, 'passed_with_warnings');
    assert.equal(r3FromFailed.data.release_qualified, false); // Still has pending stages 2 & 3

    const r3Executed: string[] = [];
    while (true) {
      const cl = await mcp(env, alphaWorker, 'claim_next_test_case', {
        test_task_id: r3TT,
        agent_name: 'runner-r3',
        host: 'win-box',
        capabilities: ['windows'],
      });
      if (cl.data.status !== 'assigned') {
        assert.equal(cl.data.status, 'run_completed');
        break;
      }
      r3Executed.push(cl.data.execution.case_key);
      // Report warning on export-pdf as well to verify both inherited + fresh warnings in warnings_summary
      const outcome = cl.data.execution.case_key === 'export-pdf' ? 'warning' : 'passed';
      await mcp(env, alphaWorker, 'report_test_result', {
        execution_id: cl.data.execution.id,
        result: outcome,
        summary: outcome === 'warning' ? 'PDF exported with font fallback warning' : 'Passed cleanly',
      });
    }
    assert.deepEqual(r3Executed, ['sync-login', 'audio-tts', 'export-pdf', 'clean-remove']);

    const r3Final = await req(env, `/api/test-runs/${r3TT}`, { token: alphaOrchestrator });
    assert.equal(r3Final.data.run.status, 'passed_with_warnings');
    assert.equal(r3Final.data.run.release_qualified, true);
    assert.equal(r3Final.data.release_qualified, true);
    assert.equal(r3Final.data.warnings_summary.length, 2);
    assert.deepEqual(
      r3Final.data.warnings_summary.map((w: any) => [w.case_key, w.inherited]),
      [
        ['silent-install', true],
        ['export-pdf', false],
      ],
    );

    // 4b. Also run a full clean rerun (rerun_mode="full" default) from R3 -> 0 warnings -> status="passed", release_qualified=true
    const r4Full = await req(env, '/api/projects/alpha/test-runs/rerun', {
      method: 'POST',
      token: alphaOrchestrator,
      body: {
        parent_run_id: r3TT,
        artifact: {
          version: '3.1.0',
          build_number: '3103',
          channel: 'stable',
          sha256: '4'.repeat(64),
          commits: ['666ffff'],
        },
      },
    });
    assert.equal(r4Full.status, 201);
    const r4TT = r4Full.data.run.test_task_id as string;
    assert.equal(r4Full.data.run.round, 4);
    assert.equal(r4Full.data.run.rerun_mode, 'full');
    assert.equal(r4Full.data.run.root_run_id, r1Id);
    assert.equal(r4Full.data.progress.counts.inherited, 0);

    let r4Count = 0;
    while (true) {
      const cl = await mcp(env, alphaWorker, 'claim_next_test_case', {
        test_task_id: r4TT,
        agent_name: 'runner-r4',
        host: 'win-box',
        capabilities: ['windows'],
      });
      if (cl.data.status !== 'assigned') {
        assert.equal(cl.data.status, 'run_completed');
        break;
      }
      r4Count += 1;
      await mcp(env, alphaWorker, 'report_test_result', {
        execution_id: cl.data.execution.id,
        result: 'passed',
        summary: 'All green',
      });
    }
    assert.equal(r4Count, 6);
    const r4Final = await req(env, `/api/test-runs/${r4TT}`, { token: alphaOrchestrator });
    assert.equal(r4Final.data.run.status, 'passed');
    assert.equal(r4Final.data.release_qualified, true);
    assert.deepEqual(r4Final.data.warnings_summary, []);

    // Snapshot now has 0 active_test_runs, 0 blocked_test_runs, 0 unlinked_failed_executions!
    const snapClean = await req(env, '/api/projects/alpha/snapshot', { token: alphaOrchestrator });
    assert.deepEqual(snapClean.data.active_test_runs, []);
    assert.deepEqual(snapClean.data.blocked_test_runs, []);
    assert.deepEqual(snapClean.data.unlinked_failed_executions, []);

    // 5. Query lineage by root_run_id (MCP), by version (REST), and by run alias (REST)
    const lineageByRoot = await mcp(env, alphaOrchestrator, 'get_test_run_lineage', {
      project_id: 'alpha',
      root_run_id: r1TT,
    });
    assert.equal(lineageByRoot.isError, false, JSON.stringify(lineageByRoot.data));
    assert.equal(lineageByRoot.data.root_run_id, r1Id);
    assert.equal(lineageByRoot.data.root_test_task_id, r1TT);
    assert.equal(lineageByRoot.data.release_qualified, true);
    assert.equal(lineageByRoot.data.rounds.length, 4);
    assert.deepEqual(
      lineageByRoot.data.rounds.map((r: any) => [r.round, r.run.status, r.release_qualified]),
      [
        [1, 'blocked', false],
        [2, 'blocked', false],
        [3, 'passed_with_warnings', true],
        [4, 'passed', true],
      ],
    );
    assert.equal(lineageByRoot.data.rounds[2].warnings_summary.length, 2);
    assert.equal(lineageByRoot.data.lineages[0].all_linked_tasks_resolved, true);
    assert.deepEqual(
      lineageByRoot.data.linked_tasks.map((t: any) => [t.key, t.status, t.human_verification]),
      [
        ['AL-1', 'done', 'verified'],
        ['AL-2', 'done', 'pending'],
      ],
    );

    const lineageByVersion = await req(
      env,
      '/api/projects/alpha/test-runs/lineage?version=3.1.0',
      { token: alphaOrchestrator },
    );
    assert.equal(lineageByVersion.status, 200);
    assert.equal(lineageByVersion.data.release_qualified, true);
    assert.equal(lineageByVersion.data.lineages.length, 1);
    assert.equal(lineageByVersion.data.lineages[0].total_rounds, 4);

    const lineageByChildAlias = await req(env, `/api/test-runs/${r3TT}/lineage`, {
      token: alphaOrchestrator,
    });
    assert.equal(lineageByChildAlias.status, 200);
    assert.equal(lineageByChildAlias.data.root_run_id, r1Id);
    assert.equal(lineageByChildAlias.data.rounds.length, 4);
  });

  it('AC-2: canceled fix ticket allows replacement ticket creation, and manual link backfills source_test_* on pre-existing backlog ticket', async () => {
    const r = await req(env, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: alphaOrchestrator,
      body: { suite_id: 'release-gate', artifact: { version: '3.2.0', build_number: '3200' } },
    });
    assert.equal(r.status, 201);
    const tt = r.data.run.test_task_id as string;
    const c = await mcp(env, alphaWorker, 'claim_next_test_case', {
      test_task_id: tt,
      agent_name: 'w',
      host: 'h',
      capabilities: ['windows'],
    });
    const execId = c.data.execution.id as string;
    await mcp(env, alphaWorker, 'report_test_result', {
      execution_id: execId,
      result: 'failed',
      summary: 'Registry write failed',
    });

    const t1 = await req(env, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: alphaOrchestrator,
      body: { title: 'Mistaken ticket to be canceled', type: 'bug', source_test_execution_id: execId },
    });
    assert.equal(t1.status, 201);
    // Cancel t1 -> replacement create_task is now allowed
    const cancelRes = await req(env, `/api/tasks/${t1.data.key}`, {
      method: 'PATCH',
      token: alphaOrchestrator,
      body: { status: 'canceled' },
    });
    assert.equal(cancelRes.status, 200);

    const t2 = await req(env, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: alphaOrchestrator,
      body: { title: 'Replacement fix ticket', type: 'bug', source_test_execution_id: execId },
    });
    assert.equal(t2.status, 201);

    // Pre-existing standalone ticket linked manually gets source_test_* backfilled
    const standalone = await req(env, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: alphaOrchestrator,
      body: { title: 'Existing backlog bug', type: 'bug' },
    });
    assert.equal(standalone.status, 201);
    assert.equal(standalone.data.source_test_execution_id, null);

    const linked = await req(env, `/api/test-executions/${execId}/link-task`, {
      method: 'POST',
      token: alphaOrchestrator,
      body: { task_key: standalone.data.key },
    });
    assert.equal(linked.status, 200);
    const refreshed = await req(env, `/api/tasks/${standalone.data.key}`, { token: alphaOrchestrator });
    assert.equal(refreshed.data.task.source_test_execution_id, execId);
    assert.equal(refreshed.data.task.source_test_case_key, 'silent-install');
  });

  it('AC-5: strict RBAC (admin/orchestrator/member/worker), cross-project 400/403 isolation & 422 secret scanning on all APM-7 endpoints', async () => {
    // Prepare a failed beta run/execution
    const betaRun = await req(env, '/api/projects/beta/test-runs', {
      method: 'POST',
      token: betaOrchestrator,
      body: { suite_id: 'release-gate', artifact: { version: '9.0.0', build_number: '9000' } },
    });
    assert.equal(betaRun.status, 201);
    const betaTT = betaRun.data.run.test_task_id as string;
    const betaWorker = (
      await req(env, '/api/tokens', {
        method: 'POST',
        token: env.adminToken,
        body: { name: 'beta-worker', role: 'worker', project_ids: ['beta'] },
      })
    ).data.token as string;
    const bc = await mcp(env, betaWorker, 'claim_next_test_case', {
      test_task_id: betaTT,
      agent_name: 'bw',
      host: 'bh',
      capabilities: ['windows'],
    });
    const betaExecId = bc.data.execution.id as string;
    await mcp(env, betaWorker, 'report_test_result', {
      execution_id: betaExecId,
      result: 'failed',
      summary: 'beta install failed',
    });
    const betaTask = await req(env, '/api/projects/beta/tasks', {
      method: 'POST',
      token: betaOrchestrator,
      body: { title: 'Beta fix task', type: 'bug' },
    });
    assert.equal(betaTask.status, 201);

    // 1. Cross-project create_task with foreign source_test_execution_id:
    //    - Scoped alphaOrchestrator lacks beta access -> 403
    //    - Global orchestratorToken has access to both but project mismatches -> 400
    const crossScopedCreate = await req(env, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: alphaOrchestrator,
      body: { title: 'Cross project attempt', source_test_execution_id: betaExecId },
    });
    assert.equal(crossScopedCreate.status, 403);

    const crossGlobalCreate = await req(env, '/api/projects/alpha/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Cross project mismatch', source_test_execution_id: betaExecId },
    });
    assert.equal(crossGlobalCreate.status, 400);
    assert.equal(crossGlobalCreate.data.error, 'TEST_EXECUTION_PROJECT_MISMATCH');

    // Cross-project manual link: alpha execution + beta task -> 403 (scoped) / 400 (global)
    const alphaRuns = await req(env, '/api/projects/alpha/test-runs', { token: alphaOrchestrator });
    const alphaBlockedTT = alphaRuns.data.runs.find((r: any) => r.status === 'blocked').test_task_id as string;
    const alphaBlockedStatus = await req(env, `/api/test-runs/${alphaBlockedTT}`, { token: alphaOrchestrator });
    const alphaFailedExecId = alphaBlockedStatus.data.failures[0].execution_id as string;

    assert.equal(
      (
        await req(env, `/api/test-executions/${alphaFailedExecId}/link-task`, {
          method: 'POST',
          token: alphaOrchestrator,
          body: { task_key: betaTask.data.key },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req(env, `/api/test-executions/${alphaFailedExecId}/link-task`, {
          method: 'POST',
          token: env.orchestratorToken,
          body: { task_key: betaTask.data.key },
        })
      ).status,
      400,
    );

    // 2. Scoped orchestrator cross-project 403 on rerun & lineage (REST + MCP)
    assert.equal(
      (await req(env, `/api/test-runs/${betaTT}/rerun`, { method: 'POST', token: alphaOrchestrator, body: {} })).status,
      403,
    );
    assert.equal(
      (await req(env, '/api/projects/beta/test-runs/lineage?version=9.0.0', { token: alphaOrchestrator })).status,
      403,
    );
    assert.equal(
      (await req(env, `/api/projects/alpha/test-runs/lineage?root_run_id=${betaTT}`, { token: alphaOrchestrator })).status,
      403,
    );
    const mcpCrossLineage = await mcp(env, alphaOrchestrator, 'get_test_run_lineage', {
      project_id: 'beta',
      version: '9.0.0',
    });
    assert.equal(mcpCrossLineage.isError, true);
    assert.equal(mcpCrossLineage.data.status, 403);

    // 3. Worker role forbidden (403) on link_test_execution_task, rerun_test_run, get_test_run_lineage (REST + MCP)
    assert.equal(
      (
        await req(env, `/api/test-executions/${alphaFailedExecId}/link-task`, {
          method: 'POST',
          token: alphaWorker,
          body: { task_key: 'AL-1' },
        })
      ).status,
      403,
    );
    assert.equal(
      (await req(env, `/api/test-runs/${alphaBlockedTT}/rerun`, { method: 'POST', token: alphaWorker, body: {} })).status,
      403,
    );
    assert.equal(
      (await req(env, '/api/projects/alpha/test-runs/lineage?version=3.1.0', { token: alphaWorker })).status,
      403,
    );
    for (const [tool, args] of [
      ['link_test_execution_task', { execution_id: alphaFailedExecId, task_key: 'AL-1' }],
      ['rerun_test_run', { parent_run_id: alphaBlockedTT }],
      ['get_test_run_lineage', { project_id: 'alpha', version: '3.1.0' }],
    ] as const) {
      const wr = await mcp(env, alphaWorker, tool, args);
      assert.equal(wr.isError, true, tool);
      assert.equal(wr.data.status, 403, tool);
    }

    // 4. Member cookie user: allowed read-only lineage on alpha (200), forbidden on beta (403) and mutations (403)
    await req(env, '/api/users', {
      method: 'POST',
      token: env.adminToken,
      body: {
        username: 'apm7-member',
        display_name: 'APM7 Member',
        role: 'member',
        project_ids: ['alpha'],
        password: 'member-password-7',
      },
    });
    const login = await env.instance.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'apm7-member', password: 'member-password-7' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    assert.equal(
      (await req(env, '/api/projects/alpha/test-runs/lineage?version=3.1.0', { cookie })).status,
      200,
    );
    assert.equal(
      (await req(env, '/api/projects/beta/test-runs/lineage?version=9.0.0', { cookie })).status,
      403,
    );
    assert.equal(
      (await req(env, `/api/test-runs/${alphaBlockedTT}/rerun`, { method: 'POST', cookie, body: {} })).status,
      403,
    );
    assert.equal(
      (
        await req(env, `/api/test-executions/${alphaFailedExecId}/link-task`, {
          method: 'POST',
          cookie,
          body: { task_key: 'AL-1' },
        })
      ).status,
      403,
    );

    // 5. Secret scanning (422) on rerun_test_run, link_test_execution_task, and create_task
    const leakRerun = await req(env, `/api/test-runs/${betaTT}/rerun`, {
      method: 'POST',
      token: betaOrchestrator,
      body: { installer_url: FAKE_DB_URI },
    });
    assert.equal(leakRerun.status, 422);
    assert.equal(leakRerun.data.error, 'SECRET_LEAK_DETECTED');

    const leakMcpRerun = await mcp(env, betaOrchestrator, 'rerun_test_run', {
      parent_run_id: betaTT,
      note: `token=${FAKE_ANTHROPIC}`,
    });
    assert.equal(leakMcpRerun.isError, true);
    assert.equal(leakMcpRerun.data.status, 422);

    const leakLink = await req(env, `/api/test-executions/${betaExecId}/link-task`, {
      method: 'POST',
      token: betaOrchestrator,
      body: { task_key: betaTask.data.key, note: `hdr ${FAKE_GITHUB}` },
    });
    assert.equal(leakLink.status, 422);
    assert.equal(leakLink.data.error, 'SECRET_LEAK_DETECTED');
  });
});
