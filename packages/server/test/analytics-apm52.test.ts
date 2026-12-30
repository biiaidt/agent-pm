import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  normalizeAnalyticsHostName,
  normalizeAnalyticsModelName,
  type AnalyticsOverviewDTO,
} from '@agent-pm/shared';
import { createApp } from '../src/app.js';
import {
  buildAnalyticsUrl,
  formatAnalyticsDuration,
  formatAnalyticsPercent,
  parseAnalyticsSearch,
} from '../../web/src/analyticsUrl.js';
import {
  getProductNavFromRoute,
  getVisibleProductSubItems,
  reconcileExpandedGroupsOnLeaf,
  resolveActiveNavLeaf,
  resolveParentGroupForLeaf,
  resolveParentGroupForRoute,
} from '../../web/src/navigation.js';
import {
  buildAnalyticsHref,
  buildProductSectionHref,
  isProtectedServerPath,
  parseAppRoute,
} from '../../web/src/routing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_TSX_PATH = path.resolve(__dirname, '../../web/src/App.tsx');
const ANALYTICS_VIEW_PATH = path.resolve(__dirname, '../../web/src/components/AnalyticsView.tsx');
const WEB_PKG_PATH = path.resolve(__dirname, '../../web/package.json');

interface TestEnv {
  tmpRoot: string;
  instance: ReturnType<typeof createApp>;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  cleanup: () => void;
}

function setupTestEnv(options?: { withWebDist?: boolean }): TestEnv {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apm52-analytics-test-'));
  const dataDir = path.join(tmpRoot, 'data');
  let webDistDir: string | undefined;
  if (options?.withWebDist) {
    webDistDir = path.join(tmpRoot, 'web-dist');
    fs.mkdirSync(path.join(webDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">APM52_ANALYTICS_SHELL</div></body></html>',
      'utf8',
    );
  }

  const instance = createApp({
    dataDir,
    dbPath: path.join(dataDir, 'test.sqlite'),
    artifactsDir: path.join(dataDir, 'artifacts'),
    ...(webDistDir ? { webDistDir } : {}),
    adminUsername: 'admin',
    adminPassword: 'test-only-local-fixture',
    silentBootstrap: true,
  });

  const tokenFile = fs.readFileSync(path.join(dataDir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(match, `Missing bootstrap token for ${label}`);
    return match[1];
  };

  return {
    tmpRoot,
    instance,
    adminToken: extract('ADMIN'),
    orchestratorToken: extract('ORCHESTRATOR'),
    workerToken: extract('WORKER'),
    cleanup: () => {
      instance.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
}

async function loginAs(
  app: ReturnType<typeof createApp>['app'],
  username: string,
  password: string,
): Promise<string> {
  const res = await app.request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${username}`);
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = /apm_session=([^;]+)/.exec(setCookie);
  assert.ok(match?.[1], 'Expected apm_session cookie');
  return `apm_session=${match[1]}`;
}

function insertProject(
  instance: ReturnType<typeof createApp>,
  id: string,
  keyPrefix: string,
  name: string,
  nowIso: string,
): void {
  instance.db
    .prepare(
      `INSERT INTO projects
        (id, key_prefix, name, description, repos_json, redlines_json, max_concurrency, default_lease_minutes, max_retries, next_task_seq, created_at, updated_at)
       VALUES (?, ?, ?, '', '[]', '[]', 2, 30, 2, 1, ?, ?)`,
    )
    .run(id, keyPrefix, name, nowIso, nowIso);
}

function insertTask(
  instance: ReturnType<typeof createApp>,
  params: {
    id: string;
    key: string;
    projectId: string;
    seq: number;
    title: string;
    type: 'feature' | 'improvement' | 'bug' | 'chore';
    status: string;
    retryCount?: number;
    createdAt: string;
    updatedAt: string;
  },
): void {
  instance.db
    .prepare(
      `INSERT INTO tasks
        (id, key, project_id, seq, title, description, type, priority, status, auto_dispatch, human_verification, retry_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '', ?, 1, ?, 1, 'none', ?, ?, ?)`,
    )
    .run(
      params.id,
      params.key,
      params.projectId,
      params.seq,
      params.title,
      params.type,
      params.status,
      params.retryCount ?? 0,
      params.createdAt,
      params.updatedAt,
    );
}

function insertRun(
  instance: ReturnType<typeof createApp>,
  params: {
    id: string;
    taskId: string;
    taskKey: string;
    projectId: string;
    attempt: number;
    host: string;
    model: string | null;
    status: string;
    startedAt: string;
    submittedAt: string | null;
  },
): void {
  instance.db
    .prepare(
      `INSERT INTO agent_runs
        (id, task_id, task_key, project_id, attempt, host, agent_name, conversation_id, model, status, lease_expires_at, last_heartbeat_at, started_at, submitted_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, 'worker-agent', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.id,
      params.taskId,
      params.taskKey,
      params.projectId,
      params.attempt,
      params.host,
      `conv-${params.id}`,
      params.model,
      params.status,
      params.startedAt,
      params.startedAt,
      params.startedAt,
      params.submittedAt,
      params.submittedAt,
    );
}

function insertAudit(
  instance: ReturnType<typeof createApp>,
  params: {
    id?: string;
    runId: string;
    taskId: string;
    decision: 'pass' | 'retry' | 'reject_fabrication' | 'block';
    summary: string;
    resultingStatus?: string;
    createdAt: string;
  },
): void {
  const verdict = {
    rationality: { status: params.decision === 'pass' ? 'pass' : 'fail', notes: 'test' },
    completeness: { status: params.decision === 'pass' ? 'pass' : 'fail', missing_items: [], notes: 'test' },
    authenticity: {
      status: params.decision === 'reject_fabrication' ? 'fabricated' : 'verified',
      transcript_checked: true,
      evidence_checked: true,
      notes: 'test',
    },
    decision: params.decision,
    summary: params.summary,
  };
  instance.db
    .prepare(
      `INSERT INTO audit_verdicts
        (id, run_id, task_id, verdict_json, verification_tier, resulting_task_status, created_by_role, created_at)
       VALUES (?, ?, ?, ?, 'unit-test-verified', ?, 'orchestrator', ?)`,
    )
    .run(
      params.id ?? crypto.randomUUID(),
      params.runId,
      params.taskId,
      JSON.stringify(verdict),
      params.resultingStatus ?? (params.decision === 'pass' ? 'done' : 'ready'),
      params.createdAt,
    );
}

describe('APM-52: Efficiency & Cost Analytics Dashboard (Read-only SQL API + /analytics Web UI)', () => {
  it('1. normalizes model aliases & host names cleanly and maps missing/empty values to unknown', () => {
    // Missing/empty/sentinels -> unknown
    for (const raw of [null, undefined, '', '   ', 'unknown', 'NULL', 'N/A', '-']) {
      assert.equal(normalizeAnalyticsModelName(raw), 'unknown');
      assert.equal(normalizeAnalyticsHostName(raw), 'unknown');
    }

    // Gemini 4 family alias normalization
    assert.equal(normalizeAnalyticsModelName('gemini-4-neon'), 'gemini-4-neon');
    assert.equal(normalizeAnalyticsModelName('Gemini Neon (High)'), 'gemini-4-neon');
    assert.equal(normalizeAnalyticsModelName('gemini-neon'), 'gemini-4-neon');
    assert.equal(normalizeAnalyticsModelName('gemini-4-neon-xhigh'), 'gemini-4-neon');
    assert.equal(normalizeAnalyticsModelName('google/Gemini Carbon (Medium)'), 'gemini-4-carbon');
    assert.equal(normalizeAnalyticsModelName('google/gemini-2.5-pro'), 'gemini-2.5-pro');

    // Claude & OpenAI alias normalization
    assert.equal(normalizeAnalyticsModelName('anthropic/claude-opus-4-6'), 'claude-opus-4.6');
    assert.equal(normalizeAnalyticsModelName('Claude Opus 4.6'), 'claude-opus-4.6');
    assert.equal(normalizeAnalyticsModelName('claude-sonnet-4-5-20250929'), 'claude-sonnet-4.5');
    assert.equal(normalizeAnalyticsModelName('openai/GPT-5.4'), 'gpt-5.4');
    assert.equal(normalizeAnalyticsModelName('gpt-5-3-codex'), 'gpt-5.3-codex');

    // Host normalization preserves non-empty hostnames
    assert.equal(normalizeAnalyticsHostName('  mac-mini-01  '), 'mac-mini-01');
  });

  it('2. empty database & empty time windows return zero-safe payload with zero NaN and zero 500', async () => {
    const env = setupTestEnv();
    try {
      for (const qs of [
        '',
        '?range=7d&scope=project',
        '?range=30d&scope=all_authorized&type=bug',
        '?range=all&scope=all_authorized',
      ]) {
        const res = await env.instance.app.request(
          `http://localhost/api/analytics/overview${qs}`,
          { headers: { Authorization: `Bearer ${env.adminToken}` } },
        );
        assert.equal(res.status, 200);
        const text = await res.text();
        assert.equal(text.includes('NaN'), false, `Found NaN in response for ${qs}`);
        assert.equal(text.includes('Infinity'), false, `Found Infinity in response for ${qs}`);
        const payload = JSON.parse(text) as AnalyticsOverviewDTO;
        assert.equal(payload.kpi.total_runs, 0);
        assert.equal(payload.kpi.first_pass_runs, 0);
        assert.equal(payload.kpi.first_attempt_audited_runs, 0);
        assert.equal(payload.kpi.first_pass_rate, null);
        assert.equal(payload.kpi.retry_tasks_count, 0);
        assert.equal(payload.kpi.circuit_broken_tasks_count, 0);
        assert.equal(payload.kpi.avg_run_duration_ms, null);
        assert.deepEqual(payload.models, []);
        assert.deepEqual(payload.hosts, []);
        assert.equal(payload.audit_distribution.total_audits, 0);
        assert.deepEqual(
          payload.audit_distribution.items.map((i) => [i.decision, i.count, i.share]),
          [
            ['pass', 0, 0],
            ['retry', 0, 0],
            ['reject_fabrication', 0, 0],
            ['block', 0, 0],
          ],
        );
        assert.deepEqual(payload.rework_leaderboard, []);
      }
    } finally {
      env.cleanup();
    }
  });

  it('3. computes strict first-pass rate (retried pass never counts), rework/circuit-breaker counts, durations, model/host grouping & time/type filters', async () => {
    const env = setupTestEnv();
    try {
      const nowMs = Date.now();
      const isoAgo = (daysAgo: number, extraMs = 0) =>
        new Date(nowMs - daysAgo * 24 * 3600 * 1000 + extraMs).toISOString();

      insertProject(env.instance, 'alpha', 'ALP', 'Alpha Project', isoAgo(60));
      insertProject(env.instance, 'beta', 'BET', 'Beta Project', isoAgo(60));

      // Task A (alpha, feature, 2d ago): attempt=1 -> pass (COUNTS as first-pass!)
      insertTask(env.instance, {
        id: 't-a',
        key: 'ALP-1',
        projectId: 'alpha',
        seq: 1,
        title: 'First-pass feature',
        type: 'feature',
        status: 'done',
        retryCount: 0,
        createdAt: isoAgo(3),
        updatedAt: isoAgo(2),
      });
      insertRun(env.instance, {
        id: 'r-a1',
        taskId: 't-a',
        taskKey: 'ALP-1',
        projectId: 'alpha',
        attempt: 1,
        host: 'mac-mini-01',
        model: 'Gemini Neon (High)',
        status: 'audit_passed',
        startedAt: isoAgo(2, 0),
        submittedAt: isoAgo(2, 120_000), // 120s
      });
      insertAudit(env.instance, {
        runId: 'r-a1',
        taskId: 't-a',
        decision: 'pass',
        summary: 'Clean pass on first attempt',
        createdAt: isoAgo(2, 180_000),
      });

      // Task B (alpha, bug, 2d ago): attempt=1 -> retry, attempt=2 -> pass (MUST NOT count as first-pass!)
      insertTask(env.instance, {
        id: 't-b',
        key: 'ALP-2',
        projectId: 'alpha',
        seq: 2,
        title: 'Retried bug then passed',
        type: 'bug',
        status: 'done',
        retryCount: 1,
        createdAt: isoAgo(3),
        updatedAt: isoAgo(2),
      });
      insertRun(env.instance, {
        id: 'r-b1',
        taskId: 't-b',
        taskKey: 'ALP-2',
        projectId: 'alpha',
        attempt: 1,
        host: 'mac-mini-01',
        model: 'gemini-4-neon', // alias merges with Gemini Neon (High)
        status: 'audit_retry',
        startedAt: isoAgo(2, 0),
        submittedAt: isoAgo(2, 60_000), // 60s
      });
      insertAudit(env.instance, {
        runId: 'r-b1',
        taskId: 't-b',
        decision: 'retry',
        summary: 'Missing mobile screenshot',
        createdAt: isoAgo(2, 70_000),
      });
      insertRun(env.instance, {
        id: 'r-b2',
        taskId: 't-b',
        taskKey: 'ALP-2',
        projectId: 'alpha',
        attempt: 2,
        host: 'win-builder-02',
        model: 'gemini-neon', // alias merges with gemini-4-neon
        status: 'audit_passed',
        startedAt: isoAgo(2, 200_000),
        submittedAt: isoAgo(2, 440_000), // 240s
      });
      insertAudit(env.instance, {
        runId: 'r-b2',
        taskId: 't-b',
        decision: 'pass',
        summary: 'Passed on retry attempt 2',
        createdAt: isoAgo(2, 450_000),
      });

      // Task C (alpha, bug, 1d ago): attempt=1 -> reject_fabrication, attempt=2 -> block (retry_count=2 -> circuit broken!)
      insertTask(env.instance, {
        id: 't-c',
        key: 'ALP-3',
        projectId: 'alpha',
        seq: 3,
        title: 'Circuit broken bug',
        type: 'bug',
        status: 'blocked',
        retryCount: 2,
        createdAt: isoAgo(2),
        updatedAt: isoAgo(1),
      });
      insertRun(env.instance, {
        id: 'r-c1',
        taskId: 't-c',
        taskKey: 'ALP-3',
        projectId: 'alpha',
        attempt: 1,
        host: '', // empty host -> unknown
        model: null, // null model -> unknown
        status: 'rejected_fabrication',
        startedAt: isoAgo(1, 0),
        submittedAt: isoAgo(1, 180_000), // 180s
      });
      insertAudit(env.instance, {
        runId: 'r-c1',
        taskId: 't-c',
        decision: 'reject_fabrication',
        summary: 'Claimed test pass without output',
        createdAt: isoAgo(1, 190_000),
      });
      insertRun(env.instance, {
        id: 'r-c2',
        taskId: 't-c',
        taskKey: 'ALP-3',
        projectId: 'alpha',
        attempt: 2,
        host: 'win-builder-02',
        model: 'anthropic/claude-opus-4-6',
        status: 'aborted',
        startedAt: isoAgo(1, 300_000),
        submittedAt: isoAgo(1, 200_000), // invalid negative duration -> must be ignored safely
      });
      insertAudit(env.instance, {
        runId: 'r-c2',
        taskId: 't-c',
        decision: 'block',
        summary: 'Circuit breaker triggered after max retries',
        resultingStatus: 'blocked',
        createdAt: isoAgo(1, 350_000),
      });

      // Task D (alpha, improvement, 1d ago): active run (in progress, not audited yet)
      insertTask(env.instance, {
        id: 't-d',
        key: 'ALP-4',
        projectId: 'alpha',
        seq: 4,
        title: 'Currently running improvement',
        type: 'improvement',
        status: 'in_progress',
        retryCount: 0,
        createdAt: isoAgo(1),
        updatedAt: isoAgo(1),
      });
      insertRun(env.instance, {
        id: 'r-d1',
        taskId: 't-d',
        taskKey: 'ALP-4',
        projectId: 'alpha',
        attempt: 1,
        host: 'mac-mini-01',
        model: 'Claude Opus 4.6', // alias merges with claude-opus-4.6
        status: 'coding',
        startedAt: isoAgo(1, 500_000),
        submittedAt: null,
      });

      // Task Old (alpha, chore, 45d ago): outside 7d & 30d window, only visible in range=all
      insertTask(env.instance, {
        id: 't-old',
        key: 'ALP-5',
        projectId: 'alpha',
        seq: 5,
        title: 'Legacy chore 45d ago',
        type: 'chore',
        status: 'done',
        retryCount: 1,
        createdAt: isoAgo(46),
        updatedAt: isoAgo(45),
      });
      insertRun(env.instance, {
        id: 'r-old1',
        taskId: 't-old',
        taskKey: 'ALP-5',
        projectId: 'alpha',
        attempt: 1,
        host: 'legacy-host',
        model: 'gpt-5-4',
        status: 'audit_passed',
        startedAt: isoAgo(45, 0),
        submittedAt: isoAgo(45, 300_000),
      });
      insertAudit(env.instance, {
        runId: 'r-old1',
        taskId: 't-old',
        decision: 'pass',
        summary: 'Old pass',
        createdAt: isoAgo(45, 310_000),
      });

      // Task Beta (beta, feature, 1d ago): separate project
      insertTask(env.instance, {
        id: 't-beta',
        key: 'BET-1',
        projectId: 'beta',
        seq: 1,
        title: 'Beta project feature',
        type: 'feature',
        status: 'done',
        retryCount: 0,
        createdAt: isoAgo(1),
        updatedAt: isoAgo(1),
      });
      insertRun(env.instance, {
        id: 'r-beta1',
        taskId: 't-beta',
        taskKey: 'BET-1',
        projectId: 'beta',
        attempt: 1,
        host: 'beta-host',
        model: 'gpt-5.4',
        status: 'audit_passed',
        startedAt: isoAgo(1, 0),
        submittedAt: isoAgo(1, 90_000),
      });
      insertAudit(env.instance, {
        runId: 'r-beta1',
        taskId: 't-beta',
        decision: 'pass',
        summary: 'Beta first pass',
        createdAt: isoAgo(1, 100_000),
      });

      // Query Alpha with default 30d window
      const resAlpha = await env.instance.app.request(
        'http://localhost/api/analytics/overview?range=30d&scope=project&project_id=alpha',
        { headers: { Authorization: `Bearer ${env.adminToken}` } },
      );
      assert.equal(resAlpha.status, 200);
      const alphaData = (await resAlpha.json()) as AnalyticsOverviewDTO;

      // KPI assertions:
      // 6 runs in 30d (r-a1, r-b1, r-b2, r-c1, r-c2, r-d1); r-old1 excluded
      assert.equal(alphaData.kpi.total_runs, 6);
      assert.equal(alphaData.kpi.active_runs_count, 1);
      // Audited attempt=1 runs: r-a1 (pass), r-b1 (retry), r-c1 (reject_fabrication) => 3
      // r-b2 is attempt=2 pass => MUST NOT count!
      assert.equal(alphaData.kpi.first_attempt_audited_runs, 3);
      assert.equal(alphaData.kpi.first_pass_runs, 1);
      assert.equal(alphaData.kpi.first_pass_rate, 0.3333);
      // Rework tasks in 30d: ALP-2 (retry=1), ALP-3 (retry=2); ALP-5 excluded by 30d window
      assert.equal(alphaData.kpi.retry_tasks_count, 2);
      assert.equal(alphaData.kpi.circuit_broken_tasks_count, 1);
      // Valid durations: 120s, 60s, 240s, 180s => avg = 600_000 / 4 = 150_000ms (negative r-c2 & null r-d1 excluded)
      assert.equal(alphaData.kpi.duration_sample_count, 4);
      assert.equal(alphaData.kpi.avg_run_duration_ms, 150_000);

      // Model comparison assertions (aliases merged & null -> unknown)
      const byModel = new Map(alphaData.models.map((m) => [m.model, m]));
      const neon = byModel.get('gemini-4-neon');
      assert.ok(neon, 'Expected merged gemini-4-neon row');
      assert.equal(neon.total_runs, 3);
      assert.equal(neon.first_attempt_audited_runs, 2); // r-a1, r-b1
      assert.equal(neon.first_pass_runs, 1); // only r-a1, NOT r-b2!
      assert.equal(neon.first_pass_rate, 0.5);
      assert.equal(neon.retry_count, 1);
      assert.equal(neon.audited_runs, 3);
      assert.equal(neon.retry_rate, 0.3333);
      assert.equal(neon.avg_duration_ms, 140_000); // (120 + 60 + 240) / 3 = 140s
      assert.deepEqual(
        [...neon.raw_aliases].sort(),
        ['Gemini Neon (High)', 'gemini-4-neon', 'gemini-neon'].sort(),
      );

      const opus = byModel.get('claude-opus-4.6');
      assert.ok(opus, 'Expected merged claude-opus-4.6 row');
      assert.equal(opus.total_runs, 2);
      assert.equal(opus.block_count, 1);
      assert.equal(opus.active_runs_count, 1);
      assert.equal(opus.first_pass_rate, null); // no audited attempt=1 for opus

      const unknownModel = byModel.get('unknown');
      assert.ok(unknownModel, 'Expected unknown model row for null model');
      assert.equal(unknownModel.total_runs, 1);
      assert.equal(unknownModel.reject_fabrication_count, 1);
      assert.equal(unknownModel.first_pass_rate, 0);

      // Host distribution assertions (empty host -> unknown)
      const byHost = new Map(alphaData.hosts.map((h) => [h.host, h]));
      assert.equal(byHost.get('mac-mini-01')?.total_runs, 3);
      assert.equal(byHost.get('mac-mini-01')?.active_runs_count, 1);
      assert.equal(byHost.get('win-builder-02')?.total_runs, 2);
      assert.equal(byHost.get('unknown')?.total_runs, 1);

      // Audit decision distribution assertions (all 4 enum values)
      assert.equal(alphaData.audit_distribution.total_audits, 5);
      const byDecision = new Map(
        alphaData.audit_distribution.items.map((d) => [d.decision, d.count]),
      );
      assert.equal(byDecision.get('pass'), 2); // r-a1, r-b2
      assert.equal(byDecision.get('retry'), 1); // r-b1
      assert.equal(byDecision.get('reject_fabrication'), 1); // r-c1
      assert.equal(byDecision.get('block'), 1); // r-c2

      // Rework leaderboard assertions (sorted by retry_count DESC)
      assert.equal(alphaData.rework_leaderboard.length, 2);
      assert.equal(alphaData.rework_leaderboard[0].task_key, 'ALP-3');
      assert.equal(alphaData.rework_leaderboard[0].retry_count, 2);
      assert.equal(alphaData.rework_leaderboard[0].is_circuit_broken, true);
      assert.equal(alphaData.rework_leaderboard[0].latest_audit_decision, 'block');
      assert.match(alphaData.rework_leaderboard[0].latest_audit_summary ?? '', /Circuit breaker/);
      assert.equal(alphaData.rework_leaderboard[1].task_key, 'ALP-2');
      assert.equal(alphaData.rework_leaderboard[1].retry_count, 1);
      assert.equal(alphaData.rework_leaderboard[1].is_circuit_broken, false);
      assert.equal(alphaData.rework_leaderboard[1].latest_audit_decision, 'pass');

      // Type filter: type=bug on alpha -> only ALP-2 (2 runs) & ALP-3 (2 runs) => 0% first-pass rate!
      const resBug = await env.instance.app.request(
        'http://localhost/api/analytics/overview?range=30d&scope=project&project_id=alpha&type=bug',
        { headers: { Authorization: `Bearer ${env.adminToken}` } },
      );
      assert.equal(resBug.status, 200);
      const bugData = (await resBug.json()) as AnalyticsOverviewDTO;
      assert.equal(bugData.kpi.total_runs, 4);
      assert.equal(bugData.kpi.first_attempt_audited_runs, 2);
      assert.equal(bugData.kpi.first_pass_runs, 0);
      assert.equal(bugData.kpi.first_pass_rate, 0); // retried pass on ALP-2 MUST yield 0%!

      // Range=all includes legacy 45d task ALP-5
      const resAll = await env.instance.app.request(
        'http://localhost/api/analytics/overview?range=all&scope=project&project_id=alpha',
        { headers: { Authorization: `Bearer ${env.adminToken}` } },
      );
      assert.equal(resAll.status, 200);
      const allData = (await resAll.json()) as AnalyticsOverviewDTO;
      assert.equal(allData.kpi.total_runs, 7);
      assert.equal(allData.kpi.retry_tasks_count, 3);
      assert.ok(allData.models.some((m) => m.model === 'gpt-5.4'));

      // Default scope (omitted) -> all_authorized across all authorized projects
      const resDefaultScope = await env.instance.app.request(
        'http://localhost/api/analytics/overview?range=all',
        { headers: { Authorization: `Bearer ${env.adminToken}` } },
      );
      assert.equal(resDefaultScope.status, 200);
      const defaultScopeData = (await resDefaultScope.json()) as AnalyticsOverviewDTO;
      assert.equal(defaultScopeData.filters.scope, 'all_authorized');
      assert.equal(defaultScopeData.filters.project_id, null);
      assert.equal(defaultScopeData.kpi.total_runs, 8);
      assert.equal(defaultScopeData.authorized_projects.length, 2);

      // Range=all + scope=all_authorized merges alpha + beta
      const resAllAuth = await env.instance.app.request(
        'http://localhost/api/analytics/overview?range=all&scope=all_authorized',
        { headers: { Authorization: `Bearer ${env.adminToken}` } },
      );
      assert.equal(resAllAuth.status, 200);
      const allAuthData = (await resAllAuth.json()) as AnalyticsOverviewDTO;
      assert.equal(allAuthData.kpi.total_runs, 8);
      assert.equal(allAuthData.authorized_projects.length, 2);
    } finally {
      env.cleanup();
    }
  });

  it('4. enforces strict 4-role RBAC (admin/orchestrator/member/worker), prevents member cross-project leaks & validates query params', async () => {
    const env = setupTestEnv();
    try {
      const now = new Date().toISOString();
      insertProject(env.instance, 'alpha', 'ALP', 'Alpha Project', now);
      insertProject(env.instance, 'beta', 'BET', 'Secret Beta Project', now);

      insertTask(env.instance, {
        id: 't-alpha',
        key: 'ALP-1',
        projectId: 'alpha',
        seq: 1,
        title: 'Alpha Task',
        type: 'feature',
        status: 'done',
        retryCount: 1,
        createdAt: now,
        updatedAt: now,
      });
      insertRun(env.instance, {
        id: 'r-alpha',
        taskId: 't-alpha',
        taskKey: 'ALP-1',
        projectId: 'alpha',
        attempt: 1,
        host: 'host-alpha',
        model: 'gemini-4-neon',
        status: 'audit_passed',
        startedAt: now,
        submittedAt: now,
      });

      insertTask(env.instance, {
        id: 't-beta',
        key: 'BET-1',
        projectId: 'beta',
        seq: 1,
        title: 'TOP SECRET BETA TASK',
        type: 'bug',
        status: 'blocked',
        retryCount: 2,
        createdAt: now,
        updatedAt: now,
      });
      insertRun(env.instance, {
        id: 'r-beta',
        taskId: 't-beta',
        taskKey: 'BET-1',
        projectId: 'beta',
        attempt: 1,
        host: 'secret-beta-host',
        model: 'secret-beta-model',
        status: 'audit_retry',
        startedAt: now,
        submittedAt: now,
      });

      // Create member restricted ONLY to alpha
      const createMemberRes = await env.instance.app.request('http://localhost/api/users', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          username: 'alpha_member',
          display_name: 'Alpha Member',
          role: 'member',
          project_ids: ['alpha'],
          password: 'member-password-123',
        }),
      });
      assert.equal(createMemberRes.status, 201);
      const memberCookie = await loginAs(env.instance.app, 'alpha_member', 'member-password-123');

      // 1) Unauthenticated -> 401
      const unauthRes = await env.instance.app.request('http://localhost/api/analytics/overview');
      assert.equal(unauthRes.status, 401);

      // 2) Worker -> 403 FORBIDDEN always
      for (const qs of [
        '',
        '?scope=project&project_id=alpha',
        '?scope=all_authorized&range=all',
      ]) {
        const workerRes = await env.instance.app.request(
          `http://localhost/api/analytics/overview${qs}`,
          { headers: { Authorization: `Bearer ${env.workerToken}` } },
        );
        assert.equal(workerRes.status, 403, `Expected 403 for worker on ${qs}`);
      }

      // 3) Orchestrator -> 200 across authorized projects
      const orchRes = await env.instance.app.request(
        'http://localhost/api/analytics/overview?scope=all_authorized',
        { headers: { Authorization: `Bearer ${env.orchestratorToken}` } },
      );
      assert.equal(orchRes.status, 200);
      const orchBody = (await orchRes.json()) as AnalyticsOverviewDTO;
      assert.equal(orchBody.kpi.total_runs, 2);

      // 4) Member accessing authorized project alpha -> 200
      const memberAlphaRes = await env.instance.app.request(
        'http://localhost/api/analytics/overview?scope=project&project_id=alpha',
        { headers: { Cookie: memberCookie } },
      );
      assert.equal(memberAlphaRes.status, 200);
      const memberAlphaBody = (await memberAlphaRes.json()) as AnalyticsOverviewDTO;
      assert.equal(memberAlphaBody.kpi.total_runs, 1);
      assert.deepEqual(
        memberAlphaBody.authorized_projects.map((p) => p.id),
        ['alpha'],
      );

      // 5) Member requesting unauthorized project beta -> 403 PROJECT_SCOPE_DENIED
      const memberBetaRes = await env.instance.app.request(
        'http://localhost/api/analytics/overview?scope=project&project_id=beta',
        { headers: { Cookie: memberCookie } },
      );
      assert.equal(memberBetaRes.status, 403);

      const memberBetaAllAuthRes = await env.instance.app.request(
        'http://localhost/api/analytics/overview?scope=all_authorized&project_id=beta',
        { headers: { Cookie: memberCookie } },
      );
      assert.equal(memberBetaAllAuthRes.status, 403);

      // 6) Member requesting default scope (omitted -> all_authorized) & explicit scope=all_authorized -> 200, ZERO leakage from beta!
      for (const qs of ['?range=all', '?scope=all_authorized&range=all']) {
        const memberAllRes = await env.instance.app.request(
          `http://localhost/api/analytics/overview${qs}`,
          { headers: { Cookie: memberCookie } },
        );
        assert.equal(memberAllRes.status, 200);
        const memberAllText = await memberAllRes.text();
        assert.equal(memberAllText.includes('BET-1'), false, `Leaked unauthorized task key for ${qs}`);
        assert.equal(memberAllText.includes('TOP SECRET BETA'), false, `Leaked unauthorized task title for ${qs}`);
        assert.equal(memberAllText.includes('secret-beta-host'), false, `Leaked unauthorized host for ${qs}`);
        assert.equal(memberAllText.includes('secret-beta-model'), false, `Leaked unauthorized model for ${qs}`);
        const memberAllBody = JSON.parse(memberAllText) as AnalyticsOverviewDTO;
        assert.equal(memberAllBody.filters.scope, 'all_authorized');
        assert.equal(memberAllBody.kpi.total_runs, 1);
        assert.deepEqual(
          memberAllBody.authorized_projects.map((p) => p.id),
          ['alpha'],
        );
      }

      // 7) Invalid query params -> 400 VALIDATION_ERROR
      for (const invalidQs of [
        '?range=90d',
        '?scope=global',
        '?type=epic',
      ]) {
        const badRes = await env.instance.app.request(
          `http://localhost/api/analytics/overview${invalidQs}`,
          { headers: { Authorization: `Bearer ${env.adminToken}` } },
        );
        assert.equal(badRes.status, 400, `Expected 400 for ${invalidQs}`);
      }
    } finally {
      env.cleanup();
    }
  });

  it('5. leaves get_project_snapshot payload completely untouched (zero analytics pollution)', async () => {
    const env = setupTestEnv();
    try {
      const now = new Date().toISOString();
      insertProject(env.instance, 'alpha', 'ALP', 'Alpha Project', now);

      const snapRes = await env.instance.app.request(
        'http://localhost/api/projects/alpha/snapshot',
        { headers: { Authorization: `Bearer ${env.adminToken}` } },
      );
      assert.equal(snapRes.status, 200);
      const snapshot = (await snapRes.json()) as Record<string, unknown>;
      for (const forbiddenKey of [
        'analytics',
        'kpi',
        'first_pass_rate',
        'models',
        'hosts',
        'audit_distribution',
        'rework_leaderboard',
      ]) {
        assert.equal(
          forbiddenKey in snapshot,
          false,
          `get_project_snapshot must NOT contain "${forbiddenKey}"`,
        );
      }
    } finally {
      env.cleanup();
    }
  });

  it('6. verifies /analytics routing, nav placement after submissions, URL sync, safe formatters, no-polling & no-chart-lib guards, and SPA fallback', async () => {
    // Route parsing & builders
    assert.deepEqual(parseAppRoute('/analytics'), { workbench: 'product', view: 'analytics' });
    assert.deepEqual(parseAppRoute('/analytics/'), { workbench: 'product', view: 'analytics' });
    assert.deepEqual(parseAppRoute('/analytics?range=7d&type=bug'), {
      workbench: 'product',
      view: 'analytics',
    });
    assert.equal(buildAnalyticsHref(), '/analytics');
    assert.equal(buildProductSectionHref('analytics'), '/analytics');
    assert.equal(isProtectedServerPath('/api/analytics/overview'), true);
    assert.equal(parseAppRoute('/api/analytics/overview'), null);

    // Navigation placement: strictly immediately after submissions inside Product Workbench
    for (const isAdmin of [true, false]) {
      const subItems = [...getVisibleProductSubItems(isAdmin)];
      assert.deepEqual(subItems, ['cockpit', 'device_test', 'submissions', 'analytics']);
      assert.equal(subItems.indexOf('analytics'), subItems.indexOf('submissions') + 1);
    }
    assert.equal(getProductNavFromRoute({ workbench: 'product', view: 'analytics' }), 'analytics');
    assert.equal(resolveParentGroupForLeaf('analytics'), 'product');
    assert.equal(resolveParentGroupForRoute({ workbench: 'product', view: 'analytics' }), 'product');
    assert.equal(
      resolveActiveNavLeaf({
        workbench: 'product',
        productNav: 'analytics',
        routeTaskKey: null,
        testHubSection: 'runs',
      }),
      'analytics',
    );
    // Navigating to /tasks/:key from analytics keeps analytics active leaf
    assert.equal(
      resolveActiveNavLeaf({
        workbench: 'product',
        productNav: 'analytics',
        routeTaskKey: 'APM-52',
        testHubSection: 'runs',
      }),
      'analytics',
    );
    // Deep-linking to /analytics auto-expands collapsed Product Workbench only
    assert.deepEqual(
      reconcileExpandedGroupsOnLeaf({ product: false, test_hub: false }, 'analytics'),
      { product: true, test_hub: false },
    );

    // URL query sync round-trip & F5 restore (default scope is all_authorized per AC-1)
    const parsedDefault = parseAnalyticsSearch('', 'agentpm');
    assert.deepEqual(parsedDefault, {
      range: '30d',
      scope: 'all_authorized',
      projectId: null,
      type: 'all',
    });
    const parsedCustom = parseAnalyticsSearch(
      '?range=7d&scope=all_authorized&type=bug',
      'agentpm',
    );
    assert.deepEqual(parsedCustom, {
      range: '7d',
      scope: 'all_authorized',
      projectId: null,
      type: 'bug',
    });
    assert.equal(
      buildAnalyticsUrl(parsedCustom),
      '/analytics?range=7d&scope=all_authorized&type=bug',
    );
    const parsedProject = parseAnalyticsSearch(
      '?range=all&scope=project&project_id=scenevoca&type=feature',
      'agentpm',
    );
    assert.equal(
      buildAnalyticsUrl(parsedProject),
      '/analytics?range=all&scope=project&project_id=scenevoca&type=feature',
    );
    // Invalid query params safely fall back to defaults
    assert.deepEqual(
      parseAnalyticsSearch('?range=999d&scope=invalid&type=bad', 'agentpm'),
      { range: '30d', scope: 'all_authorized', projectId: null, type: 'all' },
    );

    // Safe formatters never produce NaN
    assert.equal(formatAnalyticsPercent(null), '—');
    assert.equal(formatAnalyticsPercent(Number.NaN), '—');
    assert.equal(formatAnalyticsPercent(0), '0%');
    assert.equal(formatAnalyticsPercent(1), '100%');
    assert.equal(formatAnalyticsPercent(0.6667), '66.7%');
    assert.equal(formatAnalyticsDuration(null), '—');
    assert.equal(formatAnalyticsDuration(-10), '—');
    assert.equal(formatAnalyticsDuration(45_000), '45s');
    assert.equal(formatAnalyticsDuration(135_000), '2m 15s');
    assert.equal(formatAnalyticsDuration(3_720_000), '1h 2m');

    // Static guards: nav ordering, >= 44px mobile touch target, no setInterval polling, no heavy chart libs
    const appSource = fs.readFileSync(APP_TSX_PATH, 'utf8');
    const subIdx = appSource.indexOf('data-testid="nav-submissions-btn"');
    const anaIdx = appSource.indexOf('data-testid="nav-analytics-btn"');
    assert.ok(subIdx > 0 && anaIdx > subIdx, 'nav-analytics-btn must immediately follow nav-submissions-btn');

    const mSubIdx = appSource.indexOf('data-testid="mobile-subnav-submissions"');
    const mAnaIdx = appSource.indexOf('data-testid="mobile-subnav-analytics"');
    assert.ok(mSubIdx > 0 && mAnaIdx > mSubIdx, 'mobile-subnav-analytics must follow mobile-subnav-submissions');

    const analyticsSource = fs.readFileSync(ANALYTICS_VIEW_PATH, 'utf8');
    assert.equal(
      /\bsetInterval\s*\(/.test(analyticsSource),
      false,
      'AnalyticsView must NOT start any background polling interval',
    );

    const webPkg = fs.readFileSync(WEB_PKG_PATH, 'utf8');
    for (const heavyLib of ['echarts', 'chart.js', 'recharts', 'apexcharts', 'd3']) {
      assert.equal(
        webPkg.includes(`"${heavyLib}"`),
        false,
        `Heavy charting library "${heavyLib}" must not be added`,
      );
    }

    // SPA fallback serves index.html for /analytics while /api/analytics/overview stays API JSON
    const env = setupTestEnv({ withWebDist: true });
    try {
      const spaRes = await env.instance.app.request('http://localhost/analytics?range=7d');
      assert.equal(spaRes.status, 200);
      assert.match(spaRes.headers.get('content-type') ?? '', /text\/html/i);
      assert.match(await spaRes.text(), /APM52_ANALYTICS_SHELL/);
    } finally {
      env.cleanup();
    }
  });
});
