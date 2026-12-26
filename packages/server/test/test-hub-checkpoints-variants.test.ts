import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createApp, type AppInstance } from '../src/app.js';

interface Env {
  dir: string;
  inst: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  memberCookie: string;
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    try {
      cleanups.pop()?.();
    } catch {
      // ignore cleanup error
    }
  }
});

async function setupEnv(): Promise<Env> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm13-'));
  const inst = createApp({ dataDir: dir, silentBootstrap: true });
  cleanups.push(() => {
    inst.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const tokenTxt = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (role: string) => {
    const m = tokenTxt.match(new RegExp(`^${role} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm'));
    assert.ok(m, `missing ${role} token`);
    return m[1];
  };
  const adminToken = extract('ADMIN');
  const orchestratorToken = extract('ORCHESTRATOR');
  const workerToken = extract('WORKER');

  // Create project alpha
  const projRes = await req(inst, '/api/projects', {
    method: 'POST',
    token: adminToken,
    body: {
      id: 'alpha',
      key_prefix: 'AL',
      name: 'Alpha Desktop',
      default_lease_minutes: 30,
    },
  });
  assert.equal(projRes.status, 201);

  // Create a project-scoped member user and obtain session cookie
  const memberRes = await req(inst, '/api/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'qa_member',
      display_name: 'QA Member',
      role: 'member',
      project_ids: ['alpha'],
      password: 'member-pass-123',
    },
  });
  assert.equal(memberRes.status, 201);

  const loginRes = await inst.app.fetch(
    new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'qa_member', password: 'member-pass-123' }),
    }),
  );
  assert.equal(loginRes.status, 200);
  const setCookieHeader = loginRes.headers.get('set-cookie') ?? '';
  const cookieMatch = setCookieHeader.match(/apm_session=[^;]+/);
  assert.ok(cookieMatch, 'missing session cookie for member');

  return {
    dir,
    inst,
    adminToken,
    orchestratorToken,
    workerToken,
    memberCookie: cookieMatch[0],
  };
}

async function req(
  inst: AppInstance,
  urlPath: string,
  options: { method?: string; token?: string; cookie?: string; body?: unknown } = {},
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await inst.app.fetch(
    new Request(`http://localhost${urlPath}`, {
      method: options.method ?? 'GET',
      headers,
      body,
    }),
  );
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

async function mcpCall(
  inst: AppInstance,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: any }> {
  const res = await inst.app.fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Math.floor(Math.random() * 100000),
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      }),
    }),
  );
  assert.equal(res.status, 200);
  const json = (await res.json()) as any;
  const text = json.result?.content?.[0]?.text ?? '{}';
  return { isError: Boolean(json.result?.isError), data: JSON.parse(text) };
}

function buildMultiChannelSuite(suiteKey = 'win-release') {
  return {
    suite_key: suiteKey,
    name: 'Windows Release Spec Suite',
    description: 'Base + multi-channel variants with atomic checkpoints',
    default_rerun_mode: 'full',
    enabled: true,
    variants: [
      {
        variant_key: 'default',
        name: 'Official Default',
        description: 'Official clean channel baseline',
        test_scope_default: 'full',
        params: {
          pid: '0000',
          promo_enabled: false,
          malware_popup_enabled: false,
          tier: 1,
          brand_title: 'Official App',
        },
        overrides: [],
      },
      {
        variant_key: 'promo-base',
        name: 'Promo Channel Base',
        description: 'Shared promo behavior',
        extends: 'default',
        test_scope_default: 'delta_plus_smoke',
        params: {
          promo_enabled: true,
          malware_popup_enabled: true,
          tier: 2,
          brand_title: 'Promo App',
        },
        overrides: [
          {
            op: 'override',
            case_key: 'install-core',
            checkpoint_key: 'cp-shortcut',
            expected: 'Desktop shortcut created with promo badge for {{params.brand_title}}',
          },
          {
            op: 'disable',
            case_key: 'deep-settings',
            checkpoint_key: 'cp-official-only',
            reason: 'Official-only enterprise policy is disabled on promo channels',
          },
          {
            op: 'add',
            case_key: 'install-core',
            checkpoint: {
              checkpoint_key: 'cp-promo-banner',
              title: 'Promo banner shown on first launch',
              precondition: 'Fresh install with promo={{params.promo_enabled}}',
              action: 'Launch app after install',
              expected: 'Promo banner rendered for {{params.brand_title}} (PID={{params.pid}})',
              verify_type: 'popup',
              execution_mode: 'automated',
              required: true,
              evidence_required: true,
              smoke: false,
            },
          },
        ],
      },
      {
        variant_key: 'ch-1008',
        name: 'Channel 1008',
        description: 'Specific partner channel inheriting promo-base',
        extends: 'promo-base',
        test_scope_default: 'delta_plus_smoke',
        params: {
          pid: '1008',
        },
        overrides: [
          {
            op: 'disable',
            case_key: 'legacy-non-smoke',
            reason: 'Channel 1008 ships without legacy migration wizard',
          },
          {
            op: 'add',
            stage_key: 'stage-features',
            case: {
              case_key: 'ch1008-partner-tag',
              title: 'Verify Channel 1008 partner tag',
              priority: 1,
              checkpoints: [
                {
                  checkpoint_key: 'cp-partner-file',
                  title: 'Partner marker file exists',
                  precondition: 'App installed',
                  action: 'Read partner.ini',
                  expected: 'partner.ini contains channel_pid={{params.pid}}',
                  verify_type: 'file',
                  execution_mode: 'automated',
                  required: true,
                  evidence_required: false,
                  smoke: false,
                },
              ],
            },
          },
        ],
      },
    ],
    stages: [
      {
        stage_key: 'stage-install',
        name: 'Install Stage',
        stage_order: 10,
        mode: 'serial',
        failure_policy: 'block_immediately',
        smoke: false,
        cases: [
          {
            case_key: 'install-core',
            title: 'Core Installation',
            priority: 0,
            checkpoints: [
              {
                checkpoint_key: 'cp-reg-pid',
                title: 'Registry PID matches channel',
                precondition: 'Installer finished for {{params.brand_title}}',
                action: 'reg query HKCU\\Software\\Alpha /v PID',
                expected: 'REG_SZ PID == {{params.pid}}',
                verify_type: 'registry',
                execution_mode: 'automated',
                required: true,
                evidence_required: false,
                smoke: true,
              },
              {
                checkpoint_key: 'cp-shortcut',
                title: 'Desktop shortcut created',
                precondition: 'Installer finished',
                action: 'Check Desktop\\Alpha.lnk',
                expected: 'Standard desktop shortcut exists',
                verify_type: 'file',
                execution_mode: 'automated',
                required: true,
                evidence_required: false,
                smoke: false,
              },
              {
                checkpoint_key: 'cp-malware-popup',
                title: 'Promo security popup appears when enabled',
                precondition: 'First launch',
                action: 'Observe popup window',
                expected: 'Popup appears for PID {{params.pid}} (tier {{params.tier}})',
                when: 'params.malware_popup_enabled == true && params.tier >= 2',
                verify_type: 'popup',
                execution_mode: 'automated',
                required: true,
                evidence_required: false,
                smoke: false,
              },
            ],
          },
        ],
      },
      {
        stage_key: 'stage-features',
        name: 'Feature Verification Stage',
        stage_order: 20,
        mode: 'parallel',
        failure_policy: 'finish_stage_then_block',
        smoke: false,
        cases: [
          {
            case_key: 'deep-settings',
            title: 'Deep Settings',
            priority: 1,
            checkpoints: [
              {
                checkpoint_key: 'cp-official-only',
                title: 'Official enterprise lock',
                precondition: 'Settings opened',
                action: 'Check enterprise lock toggle',
                expected: 'Enterprise lock visible',
                verify_type: 'ui_state',
                execution_mode: 'automated',
                required: true,
                evidence_required: false,
                smoke: false,
              },
              {
                checkpoint_key: 'cp-static-theme',
                title: 'Theme toggle works (unchanged across variants)',
                precondition: 'Settings opened',
                action: 'Switch dark/light theme',
                expected: 'Theme updates cleanly without crash',
                verify_type: 'ui_state',
                execution_mode: 'automated',
                required: true,
                evidence_required: false,
                smoke: false,
              },
            ],
          },
          {
            case_key: 'payment-flow',
            title: 'WeChat QR Payment Flow',
            priority: 1,
            checkpoints: [
              {
                checkpoint_key: 'cp-qr-render',
                title: 'QR code renders on screen',
                precondition: 'Checkout dialog opened',
                action: 'Inspect QR canvas',
                expected: 'Valid QR image rendered for {{params.brand_title}}',
                verify_type: 'ui_state',
                execution_mode: 'automated',
                required: true,
                evidence_required: true,
                smoke: true,
              },
              {
                checkpoint_key: 'cp-wechat-scan',
                title: 'Boss real-device WeChat scan & pay',
                precondition: 'QR code visible on screen',
                action: 'Wait for human to scan QR with real phone',
                expected: 'Order switches to paid state after real-device scan',
                verify_type: 'manual',
                execution_mode: 'manual_signoff',
                required: true,
                evidence_required: false,
                smoke: true,
              },
            ],
          },
        ],
      },
      {
        stage_key: 'stage-cold-legacy',
        name: 'Cold Non-Smoke Stage (Should Be Pruned in delta_plus_smoke)',
        stage_order: 30,
        mode: 'parallel',
        failure_policy: 'finish_stage_then_block',
        smoke: false,
        cases: [
          {
            case_key: 'cold-help-about',
            title: 'About dialog copyright year',
            priority: 3,
            checkpoints: [
              {
                checkpoint_key: 'cp-copyright',
                title: 'Copyright text matches',
                precondition: 'Open About dialog',
                action: 'Read footer',
                expected: 'Displays Copyright 2026',
                verify_type: 'ui_state',
                execution_mode: 'automated',
                required: true,
                evidence_required: false,
                smoke: false,
              },
            ],
          },
          {
            case_key: 'legacy-non-smoke',
            title: 'Legacy migration wizard',
            priority: 3,
            checkpoints: [
              {
                checkpoint_key: 'cp-legacy-wiz',
                title: 'Legacy wizard opens',
                precondition: 'Legacy config exists',
                action: 'Launch migration',
                expected: 'Wizard completes',
                verify_type: 'ui_state',
                execution_mode: 'automated',
                required: true,
                evidence_required: false,
                smoke: false,
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('APM-13: Checkpoints, Variants, Derive Engine, 422 Anti-Skip Gate & Human Pause', () => {
  it('Migration & Legacy Backwards Compatibility: upgrades pre-APM-13 DB in place with zero data loss', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm13-mig-'));
    const dbPath = path.join(dir, 'agent-pm.sqlite');

    // Create a minimal pre-APM-13 schema & seed a legacy suite/case/run/execution
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, key_prefix TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', repos_json TEXT NOT NULL DEFAULT '[]',
        redlines_json TEXT NOT NULL DEFAULT '[]', max_concurrency INTEGER NOT NULL DEFAULT 1,
        default_lease_minutes INTEGER NOT NULL DEFAULT 30, max_retries INTEGER NOT NULL DEFAULT 2,
        next_task_seq INTEGER NOT NULL DEFAULT 1, next_test_run_seq INTEGER NOT NULL DEFAULT 2,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE test_suites (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, suite_key TEXT NOT NULL, name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', default_rerun_mode TEXT NOT NULL DEFAULT 'full',
        enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(project_id, suite_key)
      );
      CREATE TABLE test_stages (
        id TEXT PRIMARY KEY, suite_id TEXT NOT NULL, project_id TEXT NOT NULL, stage_key TEXT NOT NULL,
        name TEXT NOT NULL, stage_order INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL,
        failure_policy TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(suite_id, stage_key)
      );
      CREATE TABLE test_cases (
        id TEXT PRIMARY KEY, stage_id TEXT NOT NULL, suite_id TEXT NOT NULL, project_id TEXT NOT NULL,
        case_key TEXT NOT NULL, title TEXT NOT NULL, feature_tags_json TEXT NOT NULL DEFAULT '[]',
        priority INTEGER NOT NULL DEFAULT 2, enabled INTEGER NOT NULL DEFAULT 1, case_order INTEGER NOT NULL DEFAULT 0,
        depends_on_json TEXT NOT NULL DEFAULT '[]', required_capabilities_json TEXT NOT NULL DEFAULT '[]',
        instructions TEXT NOT NULL DEFAULT '', expected_criteria_json TEXT NOT NULL DEFAULT '{}',
        lease_minutes INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(suite_id, case_key)
      );
      CREATE TABLE test_runs (
        id TEXT PRIMARY KEY, test_task_id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL,
        suite_id TEXT NOT NULL, suite_key TEXT NOT NULL, suite_name TEXT NOT NULL,
        seq INTEGER NOT NULL, round INTEGER NOT NULL DEFAULT 1, root_run_id TEXT, parent_run_id TEXT,
        rerun_mode TEXT NOT NULL DEFAULT 'full', status TEXT NOT NULL DEFAULT 'queued',
        release_qualified INTEGER NOT NULL DEFAULT 0, warnings_summary_json TEXT NOT NULL DEFAULT '[]',
        artifact_json TEXT NOT NULL DEFAULT '{}', snapshot_json TEXT NOT NULL DEFAULT '{}',
        note TEXT, blocked_reason TEXT, blocked_detail_json TEXT,
        created_by_role TEXT NOT NULL, created_by_name TEXT NOT NULL, created_by_user_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, completed_at TEXT,
        UNIQUE(project_id, seq)
      );
      CREATE TABLE test_run_stages (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, project_id TEXT NOT NULL, stage_key TEXT NOT NULL,
        name TEXT NOT NULL, stage_order INTEGER NOT NULL, mode TEXT NOT NULL,
        failure_policy TEXT NOT NULL, inherited INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
        UNIQUE(run_id, stage_key)
      );
      CREATE TABLE test_executions (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, project_id TEXT NOT NULL, stage_key TEXT NOT NULL,
        stage_order INTEGER NOT NULL, case_key TEXT NOT NULL, case_order INTEGER NOT NULL, title TEXT NOT NULL,
        snapshot_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'pending',
        inherited INTEGER NOT NULL DEFAULT 0, inherited_from_execution_id TEXT,
        attempt INTEGER NOT NULL DEFAULT 0, agent_name TEXT, host TEXT, phase_note TEXT,
        lease_minutes INTEGER NOT NULL DEFAULT 30, lease_expires_at TEXT, last_heartbeat_at TEXT,
        claimed_at TEXT, finished_at TEXT, result TEXT, summary TEXT, error_detail TEXT,
        metrics_json TEXT, artifact_ids_json TEXT NOT NULL DEFAULT '[]',
        linked_task_keys_json TEXT NOT NULL DEFAULT '[]', skip_reason TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(run_id, case_key)
      );
    `);
    const ts = '2026-12-20T00:00:00.000Z';
    rawDb
      .prepare(`INSERT INTO projects (id, key_prefix, name, created_at, updated_at) VALUES ('legacy', 'LG', 'Legacy', ?, ?)`)
      .run(ts, ts);
    rawDb
      .prepare(`INSERT INTO test_suites (id, project_id, suite_key, name, created_at, updated_at) VALUES ('s1', 'legacy', 'smoke', 'Legacy Smoke', ?, ?)`)
      .run(ts, ts);
    rawDb
      .prepare(`INSERT INTO test_stages (id, suite_id, project_id, stage_key, name, stage_order, mode, failure_policy, created_at, updated_at) VALUES ('st1', 's1', 'legacy', 's1', 'Stage 1', 10, 'serial', 'block_immediately', ?, ?)`)
      .run(ts, ts);
    rawDb
      .prepare(`INSERT INTO test_cases (id, stage_id, suite_id, project_id, case_key, title, instructions, created_at, updated_at) VALUES ('c1', 'st1', 's1', 'legacy', 'legacy-case', 'Legacy Case', 'Run smoke test', ?, ?)`)
      .run(ts, ts);
    rawDb.close();

    const inst = createApp({ dataDir: dir, silentBootstrap: true });
    cleanups.push(() => {
      inst.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const tokenTxt = fs.readFileSync(path.join(dir, 'bootstrap-tokens.txt'), 'utf8');
    const orch = tokenTxt.match(/^ORCHESTRATOR \([^)]+\): (apm_[a-f0-9]+)$/m)![1];
    const worker = tokenTxt.match(/^WORKER \([^)]+\): (apm_[a-f0-9]+)$/m)![1];

    // Legacy suite retains data and defaults variants=[], smoke=false, checkpoints=[]
    const suiteRes = await req(inst, '/api/test-suites/s1', { token: orch });
    assert.equal(suiteRes.status, 200);
    assert.deepEqual(suiteRes.data.variants, []);
    assert.equal(suiteRes.data.stages[0].smoke, false);
    assert.deepEqual(suiteRes.data.stages[0].cases[0].checkpoints, []);

    // Creating a run & reporting without checkpoint_results stays 100% backwards-compatible
    const runRes = await req(inst, '/api/projects/legacy/test-runs', {
      method: 'POST',
      token: orch,
      body: { suite_id: 's1', artifact: { version: '1.0.0' } },
    });
    assert.equal(runRes.status, 201);
    assert.equal(runRes.data.run.variant_key, null);
    assert.equal(runRes.data.run.scope, 'full');

    const claim = await req(inst, `/api/test-runs/${runRes.data.run.test_task_id}/claim`, {
      method: 'POST',
      token: worker,
      body: { agent_name: 'w1', host: 'mac' },
    });
    assert.equal(claim.status, 200);
    assert.equal(claim.data.status, 'assigned');
    assert.deepEqual(claim.data.execution.snapshot.checkpoints, []);

    const report = await req(inst, `/api/test-executions/${claim.data.execution.id}/report`, {
      method: 'POST',
      token: worker,
      body: { result: 'passed', summary: 'Legacy smoke passed cleanly' },
    });
    assert.equal(report.status, 200);
    assert.equal(report.data.run.status, 'passed');
    assert.equal(report.data.run.release_qualified, true);
  });

  it('AC-1: Checkpoints & Variants CRUD, JSON import/export round-trip, and 422 validation (cycles, missing parent, duplicate keys, unsafe when)', async () => {
    const env = await setupEnv();

    // 1. Cycle detection: self-cycle and multi-hop cycle rejected with 422
    const selfCycle = await req(env.inst, '/api/projects/alpha/test-suites', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_key: 'bad-self-cycle',
        name: 'Bad Self Cycle',
        variants: [{ variant_key: 'v1', name: 'V1', extends: 'v1' }],
      },
    });
    assert.equal(selfCycle.status, 422);
    assert.equal(selfCycle.data.error, 'VARIANT_INHERITANCE_CYCLE');

    const multiCycle = await req(env.inst, '/api/projects/alpha/test-suites', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_key: 'bad-cycle',
        name: 'Bad Multi Cycle',
        variants: [
          { variant_key: 'a', name: 'A', extends: 'c' },
          { variant_key: 'b', name: 'B', extends: 'a' },
          { variant_key: 'c', name: 'C', extends: 'b' },
        ],
      },
    });
    assert.equal(multiCycle.status, 422);
    assert.equal(multiCycle.data.error, 'VARIANT_INHERITANCE_CYCLE');

    // 2. Missing parent variant rejected with 422
    const missingParent = await req(env.inst, '/api/projects/alpha/test-suites', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_key: 'bad-parent',
        name: 'Bad Parent',
        variants: [{ variant_key: 'child', name: 'Child', extends: 'ghost-parent' }],
      },
    });
    assert.equal(missingParent.status, 422);
    assert.equal(missingParent.data.error, 'VARIANT_PARENT_NOT_FOUND');

    // 3. Create valid suite + stage + case with checkpoints, and test duplicate checkpoint_key & unsafe when
    const suite = await req(env.inst, '/api/projects/alpha/test-suites', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_key: 'crud-suite',
        name: 'CRUD Suite',
        variants: [{ variant_key: 'default', name: 'Default', params: { flag: true } }],
      },
    });
    assert.equal(suite.status, 201);
    assert.equal(suite.data.variants.length, 1);

    const stage = await req(env.inst, `/api/test-suites/${suite.data.id}/stages`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { stage_key: 'st-smoke', name: 'Smoke Stage', mode: 'serial', smoke: true },
    });
    assert.equal(stage.status, 201);
    assert.equal(stage.data.smoke, true);

    const dupCp = await req(env.inst, `/api/test-stages/${stage.data.id}/cases`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        case_key: 'dup-case',
        title: 'Dup Case',
        checkpoints: [
          { checkpoint_key: 'cp1', title: 'First', expected: 'Expect A' },
          { checkpoint_key: 'cp1', title: 'Second', expected: 'Expect B' },
        ],
      },
    });
    assert.equal(dupCp.status, 422);
    assert.equal(dupCp.data.error, 'DUPLICATE_CHECKPOINT_KEY');

    const unsafeWhen = await req(env.inst, `/api/test-stages/${stage.data.id}/cases`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        case_key: 'unsafe-when',
        title: 'Unsafe When',
        checkpoints: [
          {
            checkpoint_key: 'cp1',
            title: 'Unsafe',
            expected: 'Never evaluated with eval',
            when: 'process.exit(1)',
          },
        ],
      },
    });
    assert.equal(unsafeWhen.status, 422);
    assert.equal(unsafeWhen.data.error, 'INVALID_WHEN_EXPRESSION');

    const protoWhen = await req(env.inst, `/api/test-stages/${stage.data.id}/cases`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        case_key: 'proto-when',
        title: 'Proto When',
        checkpoints: [
          {
            checkpoint_key: 'cp1',
            title: 'Proto',
            expected: 'Blocked',
            when: 'params.__proto__ == true',
          },
        ],
      },
    });
    assert.equal(protoWhen.status, 422);
    assert.equal(protoWhen.data.error, 'INVALID_WHEN_EXPRESSION');

    // 4. Full suite import & export round-trip preserves variants, smoke, and checkpoints identically
    const fullSpec = buildMultiChannelSuite();
    const imp1 = await req(env.inst, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suites: [fullSpec] },
    });
    assert.equal(imp1.status, 200);
    const exp1 = await req(
      env.inst,
      `/api/projects/alpha/test-suites/export?suite_id=${imp1.data.suites[0].suite_id}`,
      { token: env.orchestratorToken },
    );
    assert.equal(exp1.status, 200);
    assert.equal(exp1.data.suites[0].variants.length, 3);
    assert.equal(exp1.data.suites[0].stages[0].cases[0].checkpoints.length, 3);

    const imp2 = await req(env.inst, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suites: exp1.data.suites },
    });
    assert.equal(imp2.status, 200);
    const exp2 = await req(
      env.inst,
      `/api/projects/alpha/test-suites/export?suite_id=${imp1.data.suites[0].suite_id}`,
      { token: env.orchestratorToken },
    );
    assert.deepEqual(exp2.data.suites, exp1.data.suites);
  });

  it('AC-2: Multi-level Derive & Freeze engine (preview_derived_suite, delta_plus_smoke stage pruning, UNRESOLVED_TEMPLATE_PARAM 422, create/rerun inheritance)', async () => {
    const env = await setupEnv();
    const imp = await req(env.inst, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suites: [buildMultiChannelSuite()] },
    });
    assert.equal(imp.status, 200);
    const suiteId = imp.data.suites[0].suite_id;

    // Worker is forbidden from preview_derived_suite (403); member & orchestrator allowed
    const workerPreview = await req(
      env.inst,
      `/api/test-suites/${suiteId}/preview-derived?variant_key=ch-1008`,
      { token: env.workerToken },
    );
    assert.equal(workerPreview.status, 403);

    const memberPreview = await req(
      env.inst,
      `/api/test-suites/${suiteId}/preview-derived?variant_key=default&scope=full`,
      { cookie: env.memberCookie },
    );
    assert.equal(memberPreview.status, 200);
    assert.deepEqual(memberPreview.data.inheritance_chain, ['default']);
    // On `default`, malware_popup_enabled=false so cp-malware-popup is not_applicable_by_variant
    const defaultInstallCase = memberPreview.data.stages[0].cases[0];
    const defaultMalwareCp = defaultInstallCase.checkpoints.find(
      (c: any) => c.checkpoint_key === 'cp-malware-popup',
    );
    assert.equal(defaultMalwareCp.applicable, false);
    assert.equal(defaultMalwareCp.derivation_source, 'not_applicable_by_variant');
    assert.match(defaultMalwareCp.skip_reason, /when condition/);
    // Zero unrendered {{params.*}} in any checkpoint
    assert.equal(
      JSON.stringify(memberPreview.data.stages).includes('{{params.'),
      false,
    );

    // Preview ch-1008 in `full` scope via POST
    const fullCh1008 = await req(env.inst, `/api/test-suites/${suiteId}/preview-derived`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { variant_key: 'ch-1008', scope: 'full' },
    });
    assert.equal(fullCh1008.status, 200);
    assert.deepEqual(fullCh1008.data.inheritance_chain, ['default', 'promo-base', 'ch-1008']);
    assert.equal(fullCh1008.data.effective_params.pid, '1008');
    assert.equal(fullCh1008.data.effective_params.promo_enabled, true);
    assert.equal(fullCh1008.data.effective_params.brand_title, 'Promo App');

    const chInstall = fullCh1008.data.stages[0].cases[0];
    const cpRegPid = chInstall.checkpoints.find((c: any) => c.checkpoint_key === 'cp-reg-pid');
    assert.equal(cpRegPid.expected, 'REG_SZ PID == 1008');
    const cpShortcut = chInstall.checkpoints.find((c: any) => c.checkpoint_key === 'cp-shortcut');
    assert.equal(cpShortcut.derivation_source, 'overridden');
    assert.equal(cpShortcut.expected, 'Desktop shortcut created with promo badge for Promo App');
    const cpMalware = chInstall.checkpoints.find((c: any) => c.checkpoint_key === 'cp-malware-popup');
    assert.equal(cpMalware.applicable, true);
    assert.equal(cpMalware.expected, 'Popup appears for PID 1008 (tier 2)');
    const cpPromoBanner = chInstall.checkpoints.find((c: any) => c.checkpoint_key === 'cp-promo-banner');
    assert.equal(cpPromoBanner.derivation_source, 'added');
    assert.equal(cpPromoBanner.expected, 'Promo banner rendered for Promo App (PID=1008)');

    // Check case-level disable and checkpoint-level disable
    const featStageFull = fullCh1008.data.stages.find((s: any) => s.stage_key === 'stage-features');
    const deepSettings = featStageFull.cases.find((c: any) => c.case_key === 'deep-settings');
    const officialOnlyCp = deepSettings.checkpoints.find((c: any) => c.checkpoint_key === 'cp-official-only');
    assert.equal(officialOnlyCp.applicable, false);
    assert.equal(officialOnlyCp.derivation_source, 'not_applicable_by_variant');
    assert.match(officialOnlyCp.skip_reason, /Official-only/);
    // Variant-added case exists
    assert.ok(featStageFull.cases.some((c: any) => c.case_key === 'ch1008-partner-tag' && c.derivation_source === 'added'));

    // Preview ch-1008 in `delta_plus_smoke` via MCP!
    const mcpDelta = await mcpCall(env.inst, env.orchestratorToken, 'preview_derived_suite', {
      suite_id: suiteId,
      variant_key: 'ch-1008',
      scope: 'delta_plus_smoke',
    });
    assert.equal(mcpDelta.isError, false);
    assert.equal(mcpDelta.data.scope, 'delta_plus_smoke');
    // stage-cold-legacy has 0 smoke/delta/override checkpoints -> PRUNED!
    assert.deepEqual(mcpDelta.data.pruned_stage_keys, ['stage-cold-legacy']);
    assert.deepEqual(
      mcpDelta.data.stages.map((s: any) => s.stage_key),
      ['stage-install', 'stage-features'],
    );
    // deep-settings had only cp-static-theme applicable (non-smoke, no changed param, no override) -> pruned!
    const featStageDelta = mcpDelta.data.stages.find((s: any) => s.stage_key === 'stage-features');
    assert.equal(
      featStageDelta.cases.some((c: any) => c.case_key === 'deep-settings'),
      false,
    );
    // payment-flow (smoke) + ch1008-partner-tag (added + uses changed param pid) survive!
    assert.deepEqual(
      featStageDelta.cases.map((c: any) => c.case_key).sort(),
      ['ch1008-partner-tag', 'payment-flow'],
    );

    // Undefined {{params.missing}} on an applicable checkpoint -> 422 UNRESOLVED_TEMPLATE_PARAM
    const badTemplateSuite = await req(env.inst, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suites: [
          {
            suite_key: 'missing-param-suite',
            name: 'Missing Param Suite',
            variants: [{ variant_key: 'default', name: 'Default', params: { pid: '0000' } }],
            stages: [
              {
                stage_key: 'st1',
                name: 'S1',
                mode: 'serial',
                cases: [
                  {
                    case_key: 'c1',
                    title: 'Case 1',
                    checkpoints: [
                      {
                        checkpoint_key: 'cp-bad',
                        title: 'Needs missing param',
                        expected: 'Value must equal {{params.nonexistent_var}}',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    assert.equal(badTemplateSuite.status, 200);
    const badPreview = await req(
      env.inst,
      `/api/test-suites/${badTemplateSuite.data.suites[0].suite_id}/preview-derived`,
      { token: env.orchestratorToken },
    );
    assert.equal(badPreview.status, 422);
    assert.equal(badPreview.data.error, 'UNRESOLVED_TEMPLATE_PARAM');
    assert.deepEqual(badPreview.data.details.missing_params, ['nonexistent_var']);

    // create_test_run freezes concrete checkpoints & rerun_test_run inherits variant_key/spec_ref/scope
    const run1 = await req(env.inst, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: suiteId,
        variant_key: 'ch-1008',
        spec_ref: 'git:28677637',
        // scope omitted -> defaults to ch-1008's test_scope_default = 'delta_plus_smoke'
        artifact: { version: '2.5.0', build_number: '5001', channel: 'ch-1008' },
      },
    });
    assert.equal(run1.status, 201);
    assert.equal(run1.data.run.variant_key, 'ch-1008');
    assert.equal(run1.data.run.spec_ref, 'git:28677637');
    assert.equal(run1.data.run.scope, 'delta_plus_smoke');
    assert.equal(run1.data.stages.length, 2); // cold stage pruned

    const claimed = await req(env.inst, `/api/test-runs/${run1.data.run.test_task_id}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'win-bot', host: 'win-vm-1' },
    });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.data.status, 'assigned');
    assert.equal(claimed.data.execution.case_key, 'install-core');
    assert.equal(claimed.data.execution.snapshot.checkpoints.length, 4);
    assert.equal(
      JSON.stringify(claimed.data.execution.snapshot.checkpoints).includes('{{params.'),
      false,
    );

    // rerun_test_run inherits variant_key, spec_ref, scope unless overridden
    const rerun = await req(env.inst, `/api/test-runs/${run1.data.run.test_task_id}/rerun`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { build_number: '5002', force_new: true },
    });
    assert.equal(rerun.status, 201);
    assert.equal(rerun.data.run.variant_key, 'ch-1008');
    assert.equal(rerun.data.run.spec_ref, 'git:28677637');
    assert.equal(rerun.data.run.scope, 'delta_plus_smoke');
  });

  it('AC-3: Server-side 422 Anti-Skip Hard Gate (all 5 error codes + manual_signoff + secret scan)', async () => {
    const env = await setupEnv();
    const imp = await req(env.inst, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suites: [buildMultiChannelSuite()] },
    });
    const suiteId = imp.data.suites[0].suite_id;

    // Run `default` in `full` scope (so cp-malware-popup is not_applicable_by_variant!)
    const runRes = await req(env.inst, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: suiteId,
        variant_key: 'promo-base',
        spec_ref: 'release/v2.5',
        scope: 'delta_plus_smoke',
        artifact: { version: '2.5.1' },
      },
    });
    assert.equal(runRes.status, 201);
    const tt = runRes.data.run.test_task_id;

    const claim = await req(env.inst, `/api/test-runs/${tt}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'win-bot', host: 'win11' },
    });
    assert.equal(claim.status, 200);
    const execId = claim.data.execution.id;

    // Upload a valid screenshot artifact for cp-promo-banner (evidence_required=true)
    const artRes = await req(env.inst, `/api/test-executions/${execId}/artifacts`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        filename: 'promo-banner.png',
        mime_type: 'image/png',
        kind: 'screenshot',
        content_base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
      },
    });
    assert.equal(artRes.status, 201);
    const validArtId = artRes.data.artifact.id;

    // 1. CHECKPOINT_COVERAGE_INCOMPLETE: missing required automated checkpoints
    const missRes = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Tried skipping checkpoints',
        checkpoint_results: [
          {
            checkpoint_key: 'cp-reg-pid',
            status: 'passed',
            observed: 'HKCU\\Software\\Alpha PID=0000 verified',
          },
        ],
      },
    });
    assert.equal(missRes.status, 422);
    assert.equal(missRes.data.error, 'CHECKPOINT_COVERAGE_INCOMPLETE');
    assert.ok(missRes.data.details.missing_checkpoint_keys.includes('cp-shortcut'));

    // 2. CHECKPOINT_INVALID_KEY: unknown key & duplicate key
    const unknownKeyRes = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Unknown key test',
        checkpoint_results: [
          { checkpoint_key: 'cp-ghost', status: 'passed', observed: 'Made up checkpoint result' },
        ],
      },
    });
    assert.equal(unknownKeyRes.status, 422);
    assert.equal(unknownKeyRes.data.error, 'CHECKPOINT_INVALID_KEY');

    const dupKeyRes = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Dup key test',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: 'PID=0000 first check' },
          { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: 'PID=0000 second check' },
        ],
      },
    });
    assert.equal(dupKeyRes.status, 422);
    assert.equal(dupKeyRes.data.error, 'CHECKPOINT_INVALID_KEY');

    // 3. CHECKPOINT_OBSERVED_INSUFFICIENT: perfunctory placeholders & too-short observed
    for (const badObs of ['', 'ok', 'ok.', 'PASS', 'passed', '通过', '已验证', '正常', '没问题', '无异常', 'lgtm', 'abc']) {
      const obsRes = await req(env.inst, `/api/test-executions/${execId}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: {
          result: 'passed',
          summary: 'Perfunctory observed test',
          checkpoint_results: [
            { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: badObs },
            { checkpoint_key: 'cp-shortcut', status: 'passed', observed: 'Shortcut Alpha.lnk verified on Desktop' },
            { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Security popup HWND=0x1234 appeared' },
            { checkpoint_key: 'cp-promo-banner', status: 'passed', observed: 'Banner visible 800x200', artifact_ids: [validArtId] },
          ],
        },
      });
      assert.equal(obsRes.status, 422, `expected 422 for observed="${badObs}"`);
      assert.equal(obsRes.data.error, 'CHECKPOINT_OBSERVED_INSUFFICIENT');
    }

    // 4. CHECKPOINT_EVIDENCE_REQUIRED: missing artifact_ids or invalid artifact_id on evidence_required=true
    const noEvidenceRes = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Missing evidence test',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: 'HKCU PID=0000 verified' },
          { checkpoint_key: 'cp-shortcut', status: 'passed', observed: 'Desktop Alpha.lnk verified' },
          { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Popup rendered at (100,100)' },
          { checkpoint_key: 'cp-promo-banner', status: 'passed', observed: 'Promo banner shown on launch', artifact_ids: [] },
        ],
      },
    });
    assert.equal(noEvidenceRes.status, 422);
    assert.equal(noEvidenceRes.data.error, 'CHECKPOINT_EVIDENCE_REQUIRED');

    const badArtRes = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Fake artifact id test',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: 'HKCU PID=0000 verified' },
          { checkpoint_key: 'cp-shortcut', status: 'passed', observed: 'Desktop Alpha.lnk verified' },
          { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Popup rendered at (100,100)' },
          { checkpoint_key: 'cp-promo-banner', status: 'passed', observed: 'Promo banner shown on launch', artifact_ids: ['non-existent-art'] },
        ],
      },
    });
    assert.equal(badArtRes.status, 422);
    assert.equal(badArtRes.data.error, 'CHECKPOINT_EVIDENCE_REQUIRED');

    // 5. CHECKPOINT_VERDICT_MISMATCH: required failed/skipped cannot report passed/warning; warning cannot report passed
    const failMismatch = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Hiding failure',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'failed', observed: 'HKCU PID was 9999 instead of 0000' },
          { checkpoint_key: 'cp-shortcut', status: 'passed', observed: 'Desktop Alpha.lnk verified' },
          { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Popup rendered at (100,100)' },
          { checkpoint_key: 'cp-promo-banner', status: 'passed', observed: 'Banner visible 800x200', artifact_ids: [validArtId] },
        ],
      },
    });
    assert.equal(failMismatch.status, 422);
    assert.equal(failMismatch.data.error, 'CHECKPOINT_VERDICT_MISMATCH');

    const skipReqMismatch = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'warning',
        summary: 'Skipped required checkpoint as warning',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'skipped', observed: 'Skipped due to UAC', skip_reason: 'UAC prompt' },
          { checkpoint_key: 'cp-shortcut', status: 'passed', observed: 'Desktop Alpha.lnk verified' },
          { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Popup rendered at (100,100)' },
          { checkpoint_key: 'cp-promo-banner', status: 'passed', observed: 'Banner visible 800x200', artifact_ids: [validArtId] },
        ],
      },
    });
    assert.equal(skipReqMismatch.status, 422);
    assert.equal(skipReqMismatch.data.error, 'CHECKPOINT_VERDICT_MISMATCH');

    const warnMismatch = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Hiding warning as pure passed',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: 'HKCU PID=0000 verified' },
          { checkpoint_key: 'cp-shortcut', status: 'warning', observed: 'Shortcut exists but icon took 4s to refresh' },
          { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Popup rendered at (100,100)' },
          { checkpoint_key: 'cp-promo-banner', status: 'passed', observed: 'Banner visible 800x200', artifact_ids: [validArtId] },
        ],
      },
    });
    assert.equal(warnMismatch.status, 422);
    assert.equal(warnMismatch.data.error, 'CHECKPOINT_VERDICT_MISMATCH');

    // 6. Secret scan in checkpoint observed -> 422 SECRET_DETECTED
    const secretRes = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'warning',
        summary: 'Secret leak check',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: `Leaked token ${env.workerToken}` },
          { checkpoint_key: 'cp-shortcut', status: 'warning', observed: 'Icon delayed 4s' },
          { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Popup rendered at (100,100)' },
          { checkpoint_key: 'cp-promo-banner', status: 'passed', observed: 'Banner visible 800x200', artifact_ids: [validArtId] },
        ],
      },
    });
    assert.equal(secretRes.status, 422);
    assert.equal(secretRes.data.error, 'SECRET_LEAK_DETECTED');

    // 7. Valid report with warning succeeds and populates checkpoint_stats & warning_checkpoints
    const okWarnRes = await req(env.inst, `/api/test-executions/${execId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'warning',
        summary: 'Install passed with shortcut refresh delay warning',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: 'HKCU\\Software\\Alpha PID=0000 verified' },
          { checkpoint_key: 'cp-shortcut', status: 'warning', observed: 'Shortcut Alpha.lnk created but icon refresh took 4.2s' },
          { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Promo security popup HWND=0x2200 appeared' },
          { checkpoint_key: 'cp-promo-banner', status: 'passed', observed: 'Promo banner 800x200 visible on launch', artifact_ids: [validArtId] },
        ],
      },
    });
    assert.equal(okWarnRes.status, 200);
    assert.equal(okWarnRes.data.execution.checkpoint_stats.passed, 3);
    assert.equal(okWarnRes.data.execution.checkpoint_stats.warning, 1);
    assert.equal(okWarnRes.data.execution.warning_checkpoints.length, 1);
    assert.equal(okWarnRes.data.execution.warning_checkpoints[0].checkpoint_key, 'cp-shortcut');

    // 8. Also verify reporting on a `not_applicable_by_variant` checkpoint is rejected with 422 CHECKPOINT_INVALID_KEY
    const defaultRun = await req(env.inst, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: suiteId,
        variant_key: 'default',
        scope: 'full',
        artifact: { version: '2.5.1' },
      },
    });
    const defClaim = await req(env.inst, `/api/test-runs/${defaultRun.data.run.test_task_id}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'win-bot', host: 'win11' },
    });
    const naReport = await req(env.inst, `/api/test-executions/${defClaim.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Tried reporting on not_applicable_by_variant checkpoint',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: 'HKCU PID=0000 verified' },
          { checkpoint_key: 'cp-shortcut', status: 'passed', observed: 'Standard shortcut verified' },
          { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Should not be reportable on default' },
        ],
      },
    });
    assert.equal(naReport.status, 422);
    assert.equal(naReport.data.error, 'CHECKPOINT_INVALID_KEY');
    assert.deepEqual(naReport.data.details.not_applicable_keys, ['cp-malware-popup']);
  });

  it('AC-4 & AC-5: Human pause (waiting_for_human), lease freeze, stale-recovery skip, parallel sibling non-blocking, resume 600s buffer, and snapshot/status views', async () => {
    const env = await setupEnv();
    const imp = await req(env.inst, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suites: [buildMultiChannelSuite()] },
    });
    const suiteId = imp.data.suites[0].suite_id;

    // Create ch-1008 delta_plus_smoke run:
    // Stage 1 (serial): install-core
    // Stage 2 (parallel): payment-flow (has cp-qr-render + manual_signoff cp-wechat-scan) AND ch1008-partner-tag
    const runRes = await req(env.inst, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: suiteId,
        variant_key: 'ch-1008',
        spec_ref: 'tag:v2.6.0-rc1',
        scope: 'delta_plus_smoke',
        artifact: { version: '2.6.0', build_number: '6001', channel: 'ch-1008' },
      },
    });
    assert.equal(runRes.status, 201);
    const tt = runRes.data.run.test_task_id;

    // Complete Stage 1 (install-core) first
    const c1 = await req(env.inst, `/api/test-runs/${tt}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'win-bot-1', host: 'win-1' },
    });
    assert.equal(c1.data.execution.case_key, 'install-core');
    const s1Art = await req(env.inst, `/api/test-executions/${c1.data.execution.id}/artifacts`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        filename: 'banner.png',
        mime_type: 'image/png',
        kind: 'screenshot',
        content_base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
      },
    });
    const r1 = await req(env.inst, `/api/test-executions/${c1.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Stage 1 ch-1008 install checks all passed',
        checkpoint_results: [
          { checkpoint_key: 'cp-reg-pid', status: 'passed', observed: 'HKCU\\Software\\Alpha PID=1008 confirmed' },
          { checkpoint_key: 'cp-shortcut', status: 'passed', observed: 'Promo App shortcut verified on Desktop' },
          { checkpoint_key: 'cp-malware-popup', status: 'passed', observed: 'Popup shown for PID 1008 tier 2' },
          { checkpoint_key: 'cp-promo-banner', status: 'passed', observed: 'Promo banner shown for PID 1008', artifact_ids: [s1Art.data.artifact.id] },
        ],
      },
    });
    assert.equal(r1.status, 200);

    // Stage 2 (parallel): claim payment-flow with short 2-minute lease (120s) to test >=600s minimum buffer on resume!
    const cPay = await req(env.inst, `/api/test-runs/${tt}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'win-bot-1', host: 'win-1', lease_minutes: 2 },
    });
    assert.equal(cPay.status, 200);
    assert.equal(cPay.data.status, 'assigned');
    assert.equal(cPay.data.execution.case_key, 'payment-flow');
    const payExecId = cPay.data.execution.id;

    // Upload QR screenshot
    const qrArt = await req(env.inst, `/api/test-executions/${payExecId}/artifacts`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        filename: 'wechat-qr.png',
        mime_type: 'image/png',
        kind: 'screenshot',
        content_base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
      },
    });
    assert.equal(qrArt.status, 201);
    const qrArtId = qrArt.data.artifact.id;

    // Pause payment-flow for human via MCP tool
    const pauseRes = await mcpCall(env.inst, env.workerToken, 'pause_test_execution_for_human', {
      execution_id: payExecId,
      checkpoint_key: 'cp-wechat-scan',
      instruction_for_human: '请使用真机微信扫描附件二维码完成 0.01 元支付测试',
      artifact_ids: [qrArtId],
    });
    assert.equal(pauseRes.isError, false);
    assert.equal(pauseRes.data.execution.status, 'waiting_for_human');
    assert.equal(pauseRes.data.execution.lease_expires_at, null);
    assert.ok(pauseRes.data.execution.paused_at);
    assert.ok(pauseRes.data.execution.remaining_lease_seconds > 0 && pauseRes.data.execution.remaining_lease_seconds <= 120);
    assert.equal(pauseRes.data.execution.waiting_checkpoint_key, 'cp-wechat-scan');
    assert.deepEqual(pauseRes.data.execution.waiting_artifact_ids, [qrArtId]);

    // Verify waiting_human_executions[] in BOTH get_test_run_status AND get_project_snapshot!
    const statusWhilePaused = await req(env.inst, `/api/test-runs/${tt}/status`, {
      token: env.orchestratorToken,
    });
    assert.equal(statusWhilePaused.status, 200);
    assert.equal(statusWhilePaused.data.waiting_human_executions.length, 1);
    assert.equal(statusWhilePaused.data.waiting_human_executions[0].execution_id, payExecId);
    assert.equal(statusWhilePaused.data.waiting_human_executions[0].checkpoint_key, 'cp-wechat-scan');
    assert.equal(statusWhilePaused.data.waiting_human_executions[0].variant_key, 'ch-1008');
    assert.equal(statusWhilePaused.data.waiting_human_executions[0].spec_ref, 'tag:v2.6.0-rc1');
    assert.equal(statusWhilePaused.data.stale_executions.length, 0);

    const snapWhilePaused = await req(env.inst, '/api/projects/alpha/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapWhilePaused.status, 200);
    assert.equal(snapWhilePaused.data.waiting_human_executions.length, 1);
    assert.equal(snapWhilePaused.data.waiting_human_executions[0].case_key, 'payment-flow');
    assert.equal(snapWhilePaused.data.waiting_human_executions[0].stage_name, 'Feature Verification Stage');
    assert.equal(snapWhilePaused.data.active_test_runs[0].waiting_human_count, 1);
    assert.equal(snapWhilePaused.data.active_test_runs[0].variant_key, 'ch-1008');

    // Parallel sibling `ch1008-partner-tag` CAN still be claimed & completed concurrently while payment-flow waits!
    const cSibling = await req(env.inst, `/api/test-runs/${tt}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'win-bot-2', host: 'win-2' },
    });
    assert.equal(cSibling.status, 200);
    assert.equal(cSibling.data.status, 'assigned');
    assert.equal(cSibling.data.execution.case_key, 'ch1008-partner-tag');

    // Report sibling as failed with failed checkpoint so we also verify failed_checkpoints in snapshot!
    const sibReport = await req(env.inst, `/api/test-executions/${cSibling.data.execution.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'failed',
        summary: 'partner.ini contained wrong channel_pid',
        checkpoint_results: [
          {
            checkpoint_key: 'cp-partner-file',
            status: 'failed',
            observed: 'partner.ini had channel_pid=0000 instead of 1008',
          },
        ],
      },
    });
    assert.equal(sibReport.status, 200);
    // Stage is parallel finish_stage_then_block -> run does NOT block yet while payment-flow is waiting_for_human!
    assert.equal(sibReport.data.run.status, 'running');

    // Even after forcing old timestamps & running sweeper + run-wide force recover, waiting_for_human is STRICTLY SKIPPED!
    env.inst.db
      .prepare(`UPDATE test_executions SET paused_at = '2020-01-01T00:00:00.000Z', claimed_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`)
      .run(payExecId);
    const swept = env.inst.testHub.sweepExpiredExecutions();
    assert.deepEqual(swept, []);

    const recoverRunWide = await req(env.inst, `/api/test-runs/${tt}/recover-stale`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { action: 'fail', force: true, reason: 'Testing waiting_for_human skip' },
    });
    assert.equal(recoverRunWide.status, 200);
    assert.deepEqual(recoverRunWide.data.recovered, []);

    const recoverDirect = await req(env.inst, `/api/test-executions/${payExecId}/recover`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { action: 'fail', force: true, reason: 'Direct recover attempt' },
    });
    assert.equal(recoverDirect.status, 409);
    assert.equal(recoverDirect.data.error, 'EXECUTION_WAITING_FOR_HUMAN');

    // RBAC on resume: worker -> 403, member -> 403!
    const workerResume = await req(env.inst, `/api/test-executions/${payExecId}/resume-from-human`, {
      method: 'POST',
      token: env.workerToken,
      body: { human_response_note: 'Worker trying to self-resume' },
    });
    assert.equal(workerResume.status, 403);

    const memberResume = await req(env.inst, `/api/test-executions/${payExecId}/resume-from-human`, {
      method: 'POST',
      cookie: env.memberCookie,
      body: { human_response_note: 'Member trying to resume' },
    });
    assert.equal(memberResume.status, 403);

    // Orchestrator resumes via MCP with manual_checkpoint_results for cp-wechat-scan!
    const beforeResumeMs = Date.now();
    const resumeRes = await mcpCall(
      env.inst,
      env.orchestratorToken,
      'resume_test_execution_from_human',
      {
        execution_id: payExecId,
        human_response_note: '老板已使用真机微信扫码支付 0.01 元成功，订单号 WX20261224001',
        manual_checkpoint_results: [
          {
            checkpoint_key: 'cp-wechat-scan',
            status: 'passed',
            observed: 'Real-device WeChat payment succeeded, order WX20261224001 status=PAID',
          },
        ],
      },
    );
    assert.equal(resumeRes.isError, false);
    assert.equal(resumeRes.data.execution.status, 'running');
    assert.equal(resumeRes.data.execution.human_resumed, true);
    assert.ok(resumeRes.data.restored_lease_seconds >= 600);
    const restoredLeaseMs = Date.parse(resumeRes.data.execution.lease_expires_at);
    assert.ok(
      restoredLeaseMs >= beforeResumeMs + 595_000,
      'restored lease must grant at least 600s buffer',
    );

    // Worker polls GET /api/test-executions/:executionId and sees resumed state + manual results
    const polled = await req(env.inst, `/api/test-executions/${payExecId}`, {
      token: env.workerToken,
    });
    assert.equal(polled.status, 200);
    assert.equal(polled.data.execution.status, 'running');
    assert.equal(polled.data.execution.human_resumed, true);
    assert.match(polled.data.execution.human_response_note, /WX20261224001/);
    assert.equal(polled.data.execution.manual_checkpoint_results.length, 1);

    // Worker reports ONLY the automated checkpoint cp-qr-render; stored manual_checkpoint_results auto-merges!
    const payReport = await req(env.inst, `/api/test-executions/${payExecId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'QR rendered and boss real-device payment confirmed',
        checkpoint_results: [
          {
            checkpoint_key: 'cp-qr-render',
            status: 'passed',
            observed: 'QR canvas 256x256 rendered with valid wxpay:// URI',
            artifact_ids: [qrArtId],
          },
        ],
      },
    });
    assert.equal(payReport.status, 200);
    assert.equal(payReport.data.execution.checkpoint_results.length, 2);
    assert.equal(payReport.data.execution.checkpoint_stats.passed, 2);
    assert.equal(payReport.data.execution.checkpoint_stats.pending_manual_signoff, 0);
    // Now stage 2 converged with 1 failed sibling -> run transitions to blocked!
    assert.equal(payReport.data.run.status, 'blocked');

    // Verify final get_test_run_status & get_project_snapshot AC-5 read views
    const finalStatus = await req(env.inst, `/api/test-runs/${tt}/status`, {
      token: env.orchestratorToken,
    });
    assert.equal(finalStatus.status, 200);
    assert.equal(finalStatus.data.waiting_human_executions.length, 0);
    assert.equal(finalStatus.data.checkpoint_stats.total, 7);
    assert.equal(finalStatus.data.checkpoint_stats.applicable, 7);
    assert.equal(finalStatus.data.checkpoint_stats.passed, 6);
    assert.equal(finalStatus.data.checkpoint_stats.failed, 1);
    assert.equal(finalStatus.data.failed_checkpoints.length, 1);
    assert.equal(finalStatus.data.failed_checkpoints[0].checkpoint_key, 'cp-partner-file');

    const finalSnap = await req(env.inst, '/api/projects/alpha/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(finalSnap.status, 200);
    assert.equal(finalSnap.data.waiting_human_executions.length, 0);
    assert.equal(finalSnap.data.blocked_test_runs.length, 1);
    assert.equal(finalSnap.data.blocked_test_runs[0].variant_key, 'ch-1008');
    assert.equal(finalSnap.data.blocked_test_runs[0].spec_ref, 'tag:v2.6.0-rc1');
    assert.equal(finalSnap.data.blocked_test_runs[0].scope, 'delta_plus_smoke');
    assert.equal(finalSnap.data.blocked_test_runs[0].failed_checkpoints.length, 1);
    assert.equal(finalSnap.data.unlinked_failed_executions.length, 1);
    assert.equal(finalSnap.data.unlinked_failed_executions[0].variant_key, 'ch-1008');
    assert.equal(finalSnap.data.unlinked_failed_executions[0].spec_ref, 'tag:v2.6.0-rc1');
    assert.equal(finalSnap.data.unlinked_failed_executions[0].scope, 'delta_plus_smoke');
    assert.equal(finalSnap.data.unlinked_failed_executions[0].failed_checkpoints.length, 1);
    assert.equal(finalSnap.data.unlinked_failed_executions[0].failed_checkpoints[0].checkpoint_key, 'cp-partner-file');
  });

  it('AC-3/4 extra: manual_signoff does not deadlock automated worker (pending_manual_signoff counted) & serial stage pauses on waiting_for_human', async () => {
    const env = await setupEnv();
    const imp = await req(env.inst, '/api/projects/alpha/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suites: [
          {
            suite_key: 'serial-human-suite',
            name: 'Serial Human Pause Suite',
            stages: [
              {
                stage_key: 'st-serial',
                name: 'Serial Stage',
                mode: 'serial',
                cases: [
                  {
                    case_key: 'step-1',
                    title: 'Step 1 with manual signoff',
                    checkpoints: [
                      {
                        checkpoint_key: 'cp-auto',
                        title: 'Automated check',
                        expected: 'Exit code 0',
                        execution_mode: 'automated',
                        required: true,
                      },
                      {
                        checkpoint_key: 'cp-manual',
                        title: 'Manual signoff check',
                        expected: 'Boss confirms visually',
                        execution_mode: 'manual_signoff',
                        required: true,
                      },
                    ],
                  },
                  {
                    case_key: 'step-2',
                    title: 'Step 2 waits on step 1',
                    checkpoints: [],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    assert.equal(imp.status, 200);
    const runRes = await req(env.inst, '/api/projects/alpha/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { suite_id: imp.data.suites[0].suite_id, artifact: { version: '3.0.0' } },
    });
    const tt = runRes.data.run.test_task_id;

    // Claim step-1 with 30-min lease (1800s > 600s) and pause
    const c1 = await req(env.inst, `/api/test-runs/${tt}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'w1', host: 'mac', lease_minutes: 30 },
    });
    const exec1 = c1.data.execution.id;

    const pause = await req(env.inst, `/api/test-executions/${exec1}/pause-for-human`, {
      method: 'POST',
      token: env.workerToken,
      body: { instruction_for_human: 'Check serial step 1 screen' },
    });
    assert.equal(pause.status, 200);

    // Next serial claim must return wait_dependencies (reason: waiting_for_human)
    const c2Wait = await req(env.inst, `/api/test-runs/${tt}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'w2', host: 'mac' },
    });
    assert.equal(c2Wait.status, 200);
    assert.equal(c2Wait.data.status, 'wait_dependencies');
    assert.equal(c2Wait.data.reason, 'waiting_for_human');

    // Resume without manual_checkpoint_results -> preserves >600s remaining lease (~1800s)
    const resume = await req(env.inst, `/api/test-executions/${exec1}/resume-from-human`, {
      method: 'POST',
      token: env.adminToken,
      body: { human_response_note: 'Continue without manual signoff yet' },
    });
    assert.equal(resume.status, 200);
    assert.ok(resume.data.restored_lease_seconds >= 1790);

    // Worker submits only cp-auto (omitting cp-manual) -> succeeds without deadlock, pending_manual_signoff = 1!
    const rep1 = await req(env.inst, `/api/test-executions/${exec1}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        result: 'passed',
        summary: 'Automated step passed; manual signoff pending',
        checkpoint_results: [
          { checkpoint_key: 'cp-auto', status: 'passed', observed: 'CLI exited with status code 0' },
        ],
      },
    });
    assert.equal(rep1.status, 200);
    assert.equal(rep1.data.execution.checkpoint_stats.passed, 1);
    assert.equal(rep1.data.execution.checkpoint_stats.pending_manual_signoff, 1);

    // Now step-2 unlocks!
    const c2 = await req(env.inst, `/api/test-runs/${tt}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'w2', host: 'mac' },
    });
    assert.equal(c2.data.status, 'assigned');
    assert.equal(c2.data.execution.case_key, 'step-2');
  });
});
