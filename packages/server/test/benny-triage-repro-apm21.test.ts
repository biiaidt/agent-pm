import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  countConfirmedIndependentReproAttempts,
  evaluateDedupeCandidate,
  evaluateReproAttemptIndependence,
  extractTriageSignals,
  formatTriageReceiptTag,
  normalizePermalink,
  type ReproAttemptDTO,
} from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';
import { openDatabase } from '../src/db.js';

interface TestEnv {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  adminPassword: string;
}

function makeTempEnv(): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm21-test-'));
  const adminPassword = 'AdminPass#APM21!';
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
  try {
    env.instance.close();
  } catch {
    // ignore
  }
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

async function loginAs(instance: AppInstance, username: string, password: string) {
  const res = await reqJson(instance, '/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  assert.equal(res.status, 200, `Login failed for ${username}: ${JSON.stringify(res.data)}`);
  const setCookie = res.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0];
  return { ...res.data, cookie };
}

async function mcpCall(
  instance: AppInstance,
  token: string,
  toolName: string,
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
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }),
  });
  assert.equal(res.status, 200);
  const rpc = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  return {
    isError: Boolean(rpc.result.isError),
    data: JSON.parse(rpc.result.content[0].text) as Record<string, any>,
  };
}

describe('APM-21 Shared Unit Tests: Permalink, Signal Extraction, 4-Tier Dedupe & Repro Independence', () => {
  it('normalizes permalinks and formats standard triage receipt tags', () => {
    assert.equal(
      normalizePermalink('HTTPS://Slack.Example.COM/archives/C123/p1700001/'),
      'https://slack.example.com/archives/C123/p1700001',
    );
    assert.equal(normalizePermalink('  feishu://msg/om_123  '), 'feishu://msg/om_123');

    assert.equal(
      formatTriageReceiptTag({ triage_category: 'bug', linked_task_keys: ['BN-42'] }),
      '[triage:bug] task=BN-42',
    );
    assert.equal(
      formatTriageReceiptTag({
        triage_category: 'performance',
        duplicate_of_task_key: 'bn-9',
      }),
      '[triage:performance] task=BN-9 duplicate=true',
    );
    assert.equal(
      formatTriageReceiptTag({
        triage_category: 'bug',
        repro_gate: 'verify_existing_fix',
      }),
      '[triage:bug] gate=verify_existing_fix',
    );
    assert.equal(
      formatTriageReceiptTag({
        triage_category: 'reroute',
        status: 'rejected',
      }),
      '[triage:reroute] status=rejected',
    );
  });

  it('scores candidates across all 4 tiers and enforces time-window and zero-overlap no_match', () => {
    const now = '2026-12-25T10:00:00.000Z';
    const srcSignals = extractTriageSignals({
      title: 'Audio playback freezes with ERR_AUDIO_BUFFER_UNDERRUN on resume',
      description: 'module: packages/player/audio-engine\ntrigger: POST /api/playback/resume',
      error_signature: 'ERR_AUDIO_BUFFER_UNDERRUN',
      module_area: 'packages/player/audio-engine',
      trigger_path: 'POST /api/playback/resume',
      symptom_keywords: ['audio', 'freeze', 'resume', 'underrun'],
    });

    const dup = evaluateDedupeCandidate(
      {
        title: 'Audio playback freezes with ERR_AUDIO_BUFFER_UNDERRUN on resume',
        description: 'Same crash after backgrounding',
        signals: srcSignals,
        created_at: now,
      },
      {
        target_type: 'task',
        target_id: 't1',
        target_key: 'BN-1',
        title: 'Fix ERR_AUDIO_BUFFER_UNDERRUN audio freeze on resume',
        description:
          'module: packages/player/audio-engine\ntrigger: POST /api/playback/resume\nAudio underrun freeze',
        status: 'ready',
        created_at: '2026-12-25T08:00:00.000Z',
      },
      72,
    );
    assert.ok(dup);
    assert.equal(dup.classification, 'confident_duplicate');
    assert.ok(dup.score >= 0.78);

    const related = evaluateDedupeCandidate(
      {
        title: 'Audio playback freezes with ERR_AUDIO_BUFFER_UNDERRUN on resume',
        description: 'Crash on resume',
        signals: srcSignals,
        created_at: now,
      },
      {
        target_type: 'task',
        target_id: 't2',
        target_key: 'BN-2',
        title: 'Investigate ERR_AUDIO_BUFFER_UNDERRUN in live stream',
        description: 'module: packages/streaming/ingest\ntrigger: GET /api/live/pull',
        status: 'ready',
        created_at: '2026-12-25T09:00:00.000Z',
      },
      72,
    );
    assert.ok(related);
    assert.equal(related.classification, 'possibly_related');

    const weak = evaluateDedupeCandidate(
      {
        title: 'Audio playback freezes with ERR_AUDIO_BUFFER_UNDERRUN on resume',
        description: 'Crash on resume',
        signals: srcSignals,
        created_at: now,
      },
      {
        target_type: 'task',
        target_id: 't3',
        target_key: 'BN-3',
        title: 'Refactor volume slider styling',
        description: 'module: packages/player/audio-engine\ntrigger: UI slider drag',
        status: 'ready',
        created_at: '2026-12-25T09:30:00.000Z',
      },
      72,
    );
    assert.ok(weak);
    assert.equal(weak.classification, 'weak_resemblance');

    const unrelated = evaluateDedupeCandidate(
      {
        title: 'Audio playback freezes with ERR_AUDIO_BUFFER_UNDERRUN on resume',
        description: 'Crash on resume',
        signals: srcSignals,
        created_at: now,
      },
      {
        target_type: 'task',
        target_id: 't4',
        target_key: 'BN-4',
        title: 'Update billing invoice PDF footer copyright year',
        description: 'module: packages/finance/invoices\ntrigger: monthly cron',
        status: 'ready',
        created_at: '2026-12-25T09:59:59.000Z',
      },
      72,
    );
    assert.ok(unrelated);
    assert.equal(unrelated.classification, 'no_match');
    assert.equal(unrelated.score, 0);

    // Outside time window -> excluded (null)
    const expired = evaluateDedupeCandidate(
      {
        title: 'Audio playback freezes with ERR_AUDIO_BUFFER_UNDERRUN on resume',
        description: 'Crash on resume',
        signals: srcSignals,
        created_at: now,
      },
      {
        target_type: 'task',
        target_id: 't5',
        target_key: 'BN-5',
        title: 'Fix ERR_AUDIO_BUFFER_UNDERRUN audio freeze on resume',
        description: 'module: packages/player/audio-engine\ntrigger: POST /api/playback/resume',
        status: 'ready',
        created_at: '2026-11-01T00:00:00.000Z',
      },
      72,
    );
    assert.equal(expired, null);
  });

  it('enforces independent repro attempt validation (blocks reused session or evidence)', () => {
    const attempt1: ReproAttemptDTO = {
      attempt_no: 1,
      run_label: 'clean-run-1',
      environment: 'macOS 15 / build 1.2.0',
      steps: ['Open player', 'Pause and resume'],
      expected: 'Playback resumes cleanly',
      observed: 'Renderer throws ERR_AUDIO_BUFFER_UNDERRUN',
      divergence_point: 'Step 2 resume callback',
      state_cross_check: 'Console log + audioContext.state === suspended',
      evidence_refs: ['art-repro-1.png'],
      reproduced: true,
      independent_session_id: 'sess-alpha',
      recorded_by: 'triage-bot',
      recorded_at: '2026-12-25T10:00:00.000Z',
    };

    const dupSession = evaluateReproAttemptIndependence([attempt1], {
      environment: 'macOS 15 / build 1.2.0',
      steps: ['Open player', 'Pause and resume'],
      expected: 'Resumes',
      observed: 'Throws error',
      divergence_point: 'Step 2',
      state_cross_check: 'Confirmed in logs',
      evidence_refs: ['art-repro-2.png'],
      reproduced: true,
      independent_session_id: 'sess-alpha',
    });
    assert.equal(dupSession.independent, false);

    const dupEvidence = evaluateReproAttemptIndependence([attempt1], {
      environment: 'macOS 15 / build 1.2.0',
      steps: ['Open player', 'Pause and resume'],
      expected: 'Resumes',
      observed: 'Throws error',
      divergence_point: 'Step 2',
      state_cross_check: 'Confirmed in logs',
      evidence_refs: ['art-repro-1.png'],
      reproduced: true,
      independent_session_id: 'sess-beta',
    });
    assert.equal(dupEvidence.independent, false);

    const validSecond: ReproAttemptDTO = {
      ...attempt1,
      attempt_no: 2,
      evidence_refs: ['art-repro-2.png'],
      independent_session_id: 'sess-beta',
    };
    assert.equal(countConfirmedIndependentReproAttempts([attempt1]), 1);
    assert.equal(countConfirmedIndependentReproAttempts([attempt1, validSecond]), 2);
  });
});

describe('APM-21 Integration Tests (AC-1 ~ AC-5): Benny Problem Inbox, Dedupe, Repro Gate & Atomic Compensation', () => {
  it('AC-1: immutable source_coordinates cannot be overwritten and identical permalink triggers idempotent replay', async () => {
    const env = makeTempEnv();
    try {
      const admin = await loginAs(env.instance, 'admin', env.adminPassword);
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'benny-1', key_prefix: 'B1', name: 'Benny One' },
      });
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'benny-2', key_prefix: 'B2', name: 'Benny Two' },
      });

      // Missing both thread_id and message_id -> 400
      const badCoords = await reqJson(env.instance, '/api/projects/benny-1/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Bad coords missing thread/message id',
          source_coordinates: {
            platform: 'feishu',
            channel_id: 'oc_chan_1',
            permalink: 'https://open.feishu.cn/messages/om_0001',
          },
        },
      });
      assert.equal(badCoords.status, 400);

      // Secret inside source_coordinates -> 422
      const secretCoords = await reqJson(env.instance, '/api/projects/benny-1/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Secret in coords',
          source_coordinates: {
            platform: 'slack',
            channel_id: 'C123',
            message_id: '1700.001',
            permalink: 'https://slack.com/msg?token=ghp_1234567890abcdefghij1234567890',
          },
        },
      });
      assert.equal(secretCoords.status, 422);
      assert.equal(secretCoords.data.error, 'SECRET_LEAK_DETECTED');

      // 1) Initial creation with source_coordinates -> 201
      const coords = {
        platform: 'feishu',
        channel_id: 'oc_ops_alerts',
        thread_id: 'omt_root_100',
        message_id: 'om_msg_100',
        permalink: 'https://feishu.example.com/threads/omt_root_100',
      };
      const first = await reqJson(env.instance, '/api/projects/benny-1/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: '首页加载白屏',
          category: 'bug',
          description: '原始报障内容',
          source_coordinates: coords,
        },
      });
      assert.equal(first.status, 201);
      assert.deepEqual(first.data.source_coordinates, coords);
      assert.deepEqual(first.data.source_links, [coords.permalink]);
      assert.equal(first.data.idempotent_replayed, undefined);
      const subId = first.data.id as string;

      // 2) Duplicate submission with same permalink (different case & trailing slash + forged reply coords) -> 200 idempotent replay!
      const replay = await reqJson(env.instance, '/api/projects/benny-1/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: '被后续回复篡改的标题',
          category: 'bug',
          description: '后续跟帖内容',
          source_coordinates: {
            platform: 'feishu',
            channel_id: 'oc_ops_alerts',
            thread_id: 'omt_reply_999',
            message_id: 'om_reply_999',
            permalink: 'HTTPS://FEISHU.EXAMPLE.COM/threads/omt_root_100/',
          },
        },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.headers.get('x-idempotent-replay'), 'true');
      assert.equal(replay.data.idempotent_replayed, true);
      assert.equal(replay.data.id, subId);
      assert.equal(replay.data.title, '首页加载白屏');
      assert.deepEqual(replay.data.source_coordinates, coords);

      // Verify only 1 submission exists in benny-1
      const listed = await reqJson(env.instance, '/api/projects/benny-1/submissions?status=all', {
        token: env.orchestratorToken,
      });
      assert.equal(listed.data.total, 1);

      // 3) Attempting to overwrite or clear source_coordinates via PATCH -> 409 IMMUTABLE_SOURCE_COORDINATES
      const patchOverwrite = await reqJson(env.instance, `/api/submissions/${subId}`, {
        method: 'PATCH',
        token: env.orchestratorToken,
        body: {
          title: '允许改标题但不能改坐标',
          source_coordinates: {
            platform: 'slack',
            channel_id: 'C999',
            message_id: 'm999',
            permalink: 'https://slack.example.com/other',
          },
        },
      });
      assert.equal(patchOverwrite.status, 409);
      assert.equal(patchOverwrite.data.error, 'IMMUTABLE_SOURCE_COORDINATES');

      const patchClear = await reqJson(env.instance, `/api/submissions/${subId}`, {
        method: 'PATCH',
        token: env.orchestratorToken,
        body: { source_coordinates: null },
      });
      assert.equal(patchClear.status, 409);
      assert.equal(patchClear.data.error, 'IMMUTABLE_SOURCE_COORDINATES');

      // 4) Attempting to overwrite source_coordinates via review -> 409 IMMUTABLE_SOURCE_COORDINATES
      const reviewOverwrite = await reqJson(env.instance, `/api/submissions/${subId}/review`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          status: 'in_review',
          source_coordinates: {
            platform: 'slack',
            channel_id: 'C999',
            message_id: 'm999',
            permalink: 'https://slack.example.com/hijack',
          },
        },
      });
      assert.equal(reviewOverwrite.status, 409);
      assert.equal(reviewOverwrite.data.error, 'IMMUTABLE_SOURCE_COORDINATES');

      // Normal title edit without source_coordinates succeeds and keeps source_coordinates frozen
      const okPatch = await reqJson(env.instance, `/api/submissions/${subId}`, {
        method: 'PATCH',
        token: env.orchestratorToken,
        body: { title: '首页加载白屏（已补充细节）' },
      });
      assert.equal(okPatch.status, 200);
      assert.equal(okPatch.data.title, '首页加载白屏（已补充细节）');
      assert.deepEqual(okPatch.data.source_coordinates, coords);

      // 5) Submission created without coordinates can set them once via PATCH, then becomes frozen
      const noCoordsSub = await reqJson(env.instance, '/api/projects/benny-1/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: '后补坐标测试' },
      });
      assert.equal(noCoordsSub.status, 201);
      assert.equal(noCoordsSub.data.source_coordinates, null);

      // Colliding permalink on PATCH -> 409 DUPLICATE_SOURCE_PERMALINK
      const patchCollision = await reqJson(
        env.instance,
        `/api/submissions/${noCoordsSub.data.id}`,
        {
          method: 'PATCH',
          token: env.orchestratorToken,
          body: { source_coordinates: coords },
        },
      );
      assert.equal(patchCollision.status, 409);
      assert.equal(patchCollision.data.error, 'DUPLICATE_SOURCE_PERMALINK');

      // Unique first-time write succeeds, then freezes
      const secondCoords = {
        platform: 'slack',
        channel_id: 'C_SUPPORT',
        message_id: '1700002.001',
        permalink: 'https://slack.example.com/archives/C_SUPPORT/p1700002001',
      };
      const patchFreeze = await reqJson(env.instance, `/api/submissions/${noCoordsSub.data.id}`, {
        method: 'PATCH',
        token: env.orchestratorToken,
        body: { source_coordinates: secondCoords },
      });
      assert.equal(patchFreeze.status, 200);
      assert.deepEqual(patchFreeze.data.source_coordinates, secondCoords);

      const secondOverwrite = await reqJson(
        env.instance,
        `/api/submissions/${noCoordsSub.data.id}`,
        {
          method: 'PATCH',
          token: env.orchestratorToken,
          body: { source_coordinates: { ...secondCoords, message_id: 'mutated' } },
        },
      );
      assert.equal(secondOverwrite.status, 409);
      assert.equal(secondOverwrite.data.error, 'IMMUTABLE_SOURCE_COORDINATES');

      // 6) Same permalink in a DIFFERENT project is isolated and creates its own submission
      const otherProjSub = await reqJson(env.instance, '/api/projects/benny-2/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: 'Cross-project same permalink', source_coordinates: coords },
      });
      assert.equal(otherProjSub.status, 201);
      assert.notEqual(otherProjSub.data.id, subId);
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-2: multi-dimensional 4-tier dedupe, triage_category, receipt tag, recurrence_count++ & confident_duplicate ticket block', async () => {
    const env = makeTempEnv();
    try {
      const admin = await loginAs(env.instance, 'admin', env.adminPassword);
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'dedupe-proj', key_prefix: 'DD', name: 'Dedupe Proj' },
      });

      // Seed canonical task DD-1
      const canonicalTask = await reqJson(env.instance, '/api/projects/dedupe-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Fix ERR_SURFACE_LOST black screen after background resume',
          description:
            'module: packages/player/renderer\ntrigger: POST /api/player/resume\nBlack screen when returning from background after 5s.',
          type: 'bug',
        },
      });
      assert.equal(canonicalTask.status, 201);
      assert.equal(canonicalTask.data.key, 'DD-1');
      assert.equal(canonicalTask.data.recurrence_count, 1);

      // 1) confident_duplicate submission
      const dupSub1 = await reqJson(env.instance, '/api/projects/dedupe-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Black screen with ERR_SURFACE_LOST after resume from background',
          description: 'Reproduced after 5s in background',
          source_coordinates: {
            platform: 'feishu',
            channel_id: 'oc_bug_1',
            message_id: 'om_dup_1',
            permalink: 'https://feishu.example.com/msg/om_dup_1',
          },
          error_signature: 'ERR_SURFACE_LOST',
          module_area: 'packages/player/renderer',
          trigger_path: 'POST /api/player/resume',
          symptom_keywords: ['black', 'screen', 'resume', 'background'],
        },
      });
      assert.equal(dupSub1.status, 201);

      const dedupe1 = await reqJson(
        env.instance,
        `/api/submissions/${dupSub1.data.id}/dedupe-check`,
        {
          method: 'POST',
          token: env.orchestratorToken,
          body: { time_window_hours: 72 },
        },
      );
      assert.equal(dedupe1.status, 200);
      assert.equal(dedupe1.data.classification, 'confident_duplicate');
      assert.equal(dedupe1.data.top_match.target_key, 'DD-1');
      assert.equal(dedupe1.data.recommended_action, 'append_recurrence_and_block_new_ticket');
      assert.equal(dedupe1.data.applied_duplicate_action.recurrence_count, 2);
      assert.equal(dedupe1.data.applied_duplicate_action.recurrence_incremented, true);
      assert.deepEqual(dedupe1.data.applied_duplicate_action.source_links, [
        'https://feishu.example.com/msg/om_dup_1',
      ]);

      // Verify DD-1 updated with recurrence_count=2 and source link
      const taskAfterDup1 = await reqJson(env.instance, '/api/tasks/DD-1', {
        token: env.orchestratorToken,
      });
      assert.equal(taskAfterDup1.data.task.recurrence_count, 2);
      assert.deepEqual(taskAfterDup1.data.task.source_links, [
        'https://feishu.example.com/msg/om_dup_1',
      ]);

      // Idempotent re-run of dedupe-check on same submission does NOT double-increment recurrence_count
      const dedupe1Repeat = await mcpCall(
        env.instance,
        env.orchestratorToken,
        'dedupe_check_submission',
        { submission_id: dupSub1.data.id, time_window_hours: 72 },
      );
      assert.equal(dedupe1Repeat.isError, false);
      assert.equal(dedupe1Repeat.data.applied_duplicate_action.recurrence_count, 2);
      assert.equal(dedupe1Repeat.data.applied_duplicate_action.recurrence_incremented, false);

      // Refuses creating duplicate ticket from confident_duplicate submission -> 409 CONFIDENT_DUPLICATE_BLOCKED
      const blockedCreate = await reqJson(env.instance, '/api/projects/dedupe-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Duplicate ticket attempt',
          type: 'bug',
          source_submission_id: dupSub1.data.id,
        },
      });
      assert.equal(blockedCreate.status, 409);
      assert.equal(blockedCreate.data.error, 'CONFIDENT_DUPLICATE_BLOCKED');

      // Refuses approving confident_duplicate submission -> 409 CONFIDENT_DUPLICATE_BLOCKED
      const blockedApprove = await reqJson(
        env.instance,
        `/api/submissions/${dupSub1.data.id}/review`,
        {
          method: 'POST',
          token: env.orchestratorToken,
          body: { status: 'approved', triage_category: 'bug' },
        },
      );
      assert.equal(blockedApprove.status, 409);
      assert.equal(blockedApprove.data.error, 'CONFIDENT_DUPLICATE_BLOCKED');

      // Second distinct duplicate submission increments DD-1 recurrence_count to 3 & appends second permalink
      const dupSub2 = await reqJson(env.instance, '/api/projects/dedupe-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'ERR_SURFACE_LOST black screen on resume again',
          source_coordinates: {
            platform: 'slack',
            channel_id: 'C_BUGS',
            message_id: '1700.222',
            permalink: 'https://slack.example.com/archives/C_BUGS/p1700222',
          },
          error_signature: 'ERR_SURFACE_LOST',
          module_area: 'packages/player/renderer',
          trigger_path: 'POST /api/player/resume',
        },
      });
      const dedupe2 = await reqJson(
        env.instance,
        `/api/submissions/${dupSub2.data.id}/dedupe-check`,
        { method: 'POST', token: env.orchestratorToken },
      );
      assert.equal(dedupe2.status, 200);
      assert.equal(dedupe2.data.classification, 'confident_duplicate');
      assert.equal(dedupe2.data.applied_duplicate_action.recurrence_count, 3);
      assert.deepEqual(dedupe2.data.applied_duplicate_action.source_links, [
        'https://feishu.example.com/msg/om_dup_1',
        'https://slack.example.com/archives/C_BUGS/p1700222',
      ]);

      // 2) possibly_related submission (same error_signature, different module/trigger)
      const relSub = await reqJson(env.instance, '/api/projects/dedupe-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'ERR_SURFACE_LOST during screen recording export',
          error_signature: 'ERR_SURFACE_LOST',
          module_area: 'packages/exporter/encoder',
          trigger_path: 'POST /api/export/mp4',
        },
      });
      const dedupeRel = await reqJson(
        env.instance,
        `/api/submissions/${relSub.data.id}/dedupe-check`,
        { method: 'POST', token: env.orchestratorToken },
      );
      assert.equal(dedupeRel.status, 200);
      assert.equal(dedupeRel.data.classification, 'possibly_related');
      assert.equal(dedupeRel.data.recommended_action, 'link_related_for_human_review');
      assert.equal(dedupeRel.data.applied_duplicate_action, null);
      // Verify DD-1 recurrence_count stayed at 3 and relSub stayed pending_review (no blind ticket)
      assert.equal(
        (await reqJson(env.instance, '/api/tasks/DD-1', { token: env.orchestratorToken })).data.task
          .recurrence_count,
        3,
      );
      assert.equal(
        (await reqJson(env.instance, `/api/submissions/${relSub.data.id}`, { token: env.orchestratorToken }))
          .data.status,
        'pending_review',
      );

      // 3) weak_resemblance submission (only shares module_area, different error/trigger/symptoms)
      const weakSub = await reqJson(env.instance, '/api/projects/dedupe-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Subtitle font color looks dim in dark mode',
          error_signature: 'ERR_SUBTITLE_STYLE_LOW_CONTRAST',
          module_area: 'packages/player/renderer',
          trigger_path: 'UI settings theme toggle',
          symptom_keywords: ['subtitle', 'font', 'contrast'],
        },
      });
      const dedupeWeak = await reqJson(
        env.instance,
        `/api/submissions/${weakSub.data.id}/dedupe-check`,
        { method: 'POST', token: env.orchestratorToken },
      );
      assert.equal(dedupeWeak.status, 200);
      assert.equal(dedupeWeak.data.classification, 'weak_resemblance');
      assert.equal(dedupeWeak.data.recommended_action, 'note_weak_link');

      // 4) no_match submission (completely unrelated)
      const noMatchSub = await reqJson(env.instance, '/api/projects/dedupe-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Monthly PDF billing receipt timezone mismatch',
          error_signature: 'ERR_INVOICE_TZ_OFFSET',
          module_area: 'packages/billing/pdf',
          trigger_path: 'GET /api/invoices/monthly',
          symptom_keywords: ['invoice', 'timezone', 'billing'],
        },
      });
      const dedupeNone = await reqJson(
        env.instance,
        `/api/submissions/${noMatchSub.data.id}/dedupe-check`,
        { method: 'POST', token: env.orchestratorToken },
      );
      assert.equal(dedupeNone.status, 200);
      assert.equal(dedupeNone.data.classification, 'no_match');
      assert.equal(dedupeNone.data.recommended_action, 'proceed_to_triage');

      // 5) triage_category (bug|performance|feature|question|reroute) & standard receipt tag
      const task2 = await reqJson(env.instance, '/api/projects/dedupe-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Fix invoice timezone offset',
          type: 'bug',
          source_submission_id: noMatchSub.data.id,
        },
      });
      assert.equal(task2.status, 201);

      const reviewedBug = await reqJson(
        env.instance,
        `/api/submissions/${noMatchSub.data.id}/review`,
        {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            status: 'approved',
            triage_category: 'bug',
            linked_task_keys: [task2.data.key],
            review_note: 'Triaged into DD-2',
          },
        },
      );
      assert.equal(reviewedBug.status, 200);
      assert.equal(reviewedBug.data.triage_category, 'bug');
      assert.equal(reviewedBug.data.triage_receipt_tag, `[triage:bug] task=${task2.data.key}`);

      // Test remaining triage_category values: performance, feature, question, reroute
      for (const cat of ['performance', 'feature', 'question', 'reroute'] as const) {
        const s = await reqJson(env.instance, '/api/projects/dedupe-proj/submissions', {
          method: 'POST',
          token: env.orchestratorToken,
          body: { title: `Triage category ${cat}` },
        });
        const r = await reqJson(env.instance, `/api/submissions/${s.data.id}/review`, {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            status: cat === 'reroute' ? 'rejected' : 'in_review',
            triage_category: cat,
            review_note: cat === 'reroute' ? 'Rerouted to infra team' : undefined,
          },
        });
        assert.equal(r.status, 200);
        assert.equal(r.data.triage_category, cat);
        assert.ok((r.data.triage_receipt_tag as string).startsWith(`[triage:${cat}]`));
      }

      // 6) Time-window exclusion test: backdate DD-1 by 10 days -> dedupe-check with time_window_hours=24 returns no_match against DD-1
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 3600_000).toISOString();
      env.instance.db
        .prepare("UPDATE tasks SET created_at = ? WHERE key = 'DD-1'")
        .run(tenDaysAgo);
      // Also backdate prior duplicate submissions so only time-window effect is tested
      env.instance.db
        .prepare('UPDATE submissions SET created_at = ? WHERE project_id = ?')
        .run(tenDaysAgo, 'dedupe-proj');

      const freshSub = await reqJson(env.instance, '/api/projects/dedupe-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Fresh ERR_SURFACE_LOST black screen on resume',
          error_signature: 'ERR_SURFACE_LOST',
          module_area: 'packages/player/renderer',
          trigger_path: 'POST /api/player/resume',
        },
      });
      const narrowWindow = await reqJson(
        env.instance,
        `/api/submissions/${freshSub.data.id}/dedupe-check`,
        {
          method: 'POST',
          token: env.orchestratorToken,
          body: { time_window_hours: 24 },
        },
      );
      assert.equal(narrowWindow.status, 200);
      assert.equal(narrowWindow.data.classification, 'no_match');
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-3: repro_gate double-repro gate, independence check, verify_existing_fix & owned_externally anti-poaching', async () => {
    const env = makeTempEnv();
    try {
      const admin = await loginAs(env.instance, 'admin', env.adminPassword);
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'repro-proj', key_prefix: 'RP', name: 'Repro Gate Proj' },
      });

      // --- Part 1: Double-repro gate (No confirmed repro = no authored fix) ---
      const gatedSub = await reqJson(env.instance, '/api/projects/repro-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'WebSocket reconnect drops queued messages',
          category: 'bug',
          require_repro_gate: true,
        },
      });
      assert.equal(gatedSub.status, 201);
      assert.equal(gatedSub.data.require_repro_gate, true);
      assert.equal(gatedSub.data.repro_gate, 'pending');
      const subId = gatedSub.data.id as string;

      // 0 attempts: creating ready/auto-dispatch fix task blocked with 409 REPRO_GATE_NOT_CONFIRMED
      const earlyTask = await reqJson(env.instance, '/api/projects/repro-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Fix WS reconnect drop',
          type: 'bug',
          source_submission_id: subId,
        },
      });
      assert.equal(earlyTask.status, 409);
      assert.equal(earlyTask.data.error, 'REPRO_GATE_NOT_CONFIRMED');
      assert.equal(earlyTask.data.details.confirmed_repro_count, 0);

      // Cannot force repro_confirmed with 0 attempts -> 422
      const forceConfirmed = await reqJson(env.instance, `/api/submissions/${subId}/repro-gate`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { repro_gate: 'repro_confirmed' },
      });
      assert.equal(forceConfirmed.status, 422);
      assert.equal(forceConfirmed.data.error, 'REPRO_CONFIRMATION_REQUIRES_TWO_ATTEMPTS');

      // Draft task (auto_dispatch=false) allowed, excluded from dispatchable, cannot be promoted to ready or claimed
      const draftTask = await reqJson(env.instance, '/api/projects/repro-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Draft WS fix waiting for 2x repro',
          type: 'bug',
          status: 'draft',
          auto_dispatch: false,
          source_submission_id: subId,
        },
      });
      assert.equal(draftTask.status, 201);
      const draftKey = draftTask.data.key as string;

      const promoteBlocked = await reqJson(env.instance, `/api/tasks/${draftKey}`, {
        method: 'PATCH',
        token: env.orchestratorToken,
        body: { status: 'ready', auto_dispatch: true },
      });
      assert.equal(promoteBlocked.status, 409);
      assert.equal(promoteBlocked.data.error, 'REPRO_GATE_NOT_CONFIRMED');

      // Attempt #1 (confirmed) -> transitions to 'reproducing', STILL blocked for dispatch!
      const attempt1 = await reqJson(env.instance, `/api/submissions/${subId}/repro-attempts`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          run_label: 'run-1-clean-browser',
          environment: 'macOS 15.2 / Chrome 131 / port 3293',
          steps: ['Connect WS', 'Disconnect network for 3s', 'Send 2 queued messages', 'Reconnect'],
          expected: 'Both queued messages delivered in order',
          observed: 'Message #2 silently dropped',
          divergence_point: 'Step 4 flushQueue() drops index 1 on reconnect race',
          state_cross_check: 'Server DB received 1/2 rows; client pendingQueue.length === 0',
          evidence_refs: ['repro-attempt-1.png', 'ws-run-1.log'],
          reproduced: true,
          independent_session_id: 'repro-sess-001',
        },
      });
      assert.equal(attempt1.status, 201);
      assert.equal(attempt1.data.repro_gate, 'reproducing');
      assert.equal(attempt1.data.repro_attempts.length, 1);

      // Still blocked after only 1 repro
      const afterOneTask = await reqJson(env.instance, '/api/projects/repro-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: 'Too early fix', type: 'bug', source_submission_id: subId },
      });
      assert.equal(afterOneTask.status, 409);
      assert.equal(afterOneTask.data.error, 'REPRO_GATE_NOT_CONFIRMED');
      assert.equal(afterOneTask.data.details.confirmed_repro_count, 1);

      // Duplicate session or reused evidence rejected with 422 REPRO_ATTEMPT_NOT_INDEPENDENT
      const nonIndSession = await reqJson(
        env.instance,
        `/api/submissions/${subId}/repro-attempts`,
        {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            environment: 'macOS 15.2 / Chrome 131',
            steps: ['Connect WS', 'Drop', 'Reconnect'],
            expected: '2 messages',
            observed: '1 message',
            divergence_point: 'Step 3',
            state_cross_check: 'DB check',
            evidence_refs: ['fresh-2.png'],
            reproduced: true,
            independent_session_id: 'repro-sess-001',
          },
        },
      );
      assert.equal(nonIndSession.status, 422);
      assert.equal(nonIndSession.data.error, 'REPRO_ATTEMPT_NOT_INDEPENDENT');

      const nonIndEvidence = await reqJson(
        env.instance,
        `/api/submissions/${subId}/repro-attempts`,
        {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            environment: 'macOS 15.2 / Chrome 131',
            steps: ['Connect WS', 'Drop', 'Reconnect'],
            expected: '2 messages',
            observed: '1 message',
            divergence_point: 'Step 3',
            state_cross_check: 'DB check',
            evidence_refs: ['ws-run-1.log', 'repro-attempt-1.png'],
            reproduced: true,
            independent_session_id: 'repro-sess-002',
          },
        },
      );
      assert.equal(nonIndEvidence.status, 422);
      assert.equal(nonIndEvidence.data.error, 'REPRO_ATTEMPT_NOT_INDEPENDENT');

      // Non-reproduced attempt does not unlock gate
      const failedAttempt = await mcpCall(
        env.instance,
        env.orchestratorToken,
        'record_submission_repro_attempt',
        {
          submission_id: subId,
          environment: 'macOS 15.2 / Safari 18',
          steps: ['Connect WS', 'Disconnect 1s'],
          expected: 'Drop msg',
          observed: 'Both delivered (short disconnect)',
          divergence_point: 'Did not trigger race',
          state_cross_check: 'DB has 2/2 rows',
          evidence_refs: ['safari-non-repro.png'],
          reproduced: false,
          independent_session_id: 'repro-sess-002-miss',
        },
      );
      assert.equal(failedAttempt.isError, false);
      assert.equal(failedAttempt.data.repro_gate, 'reproducing');

      // Independent Attempt #2 (confirmed) via MCP -> auto-upgrades to repro_confirmed!
      const attempt2 = await mcpCall(
        env.instance,
        env.orchestratorToken,
        'record_submission_repro_attempt',
        {
          submission_id: subId,
          run_label: 'run-2-cold-restart',
          environment: 'macOS 15.2 / Fresh profile / port 3293',
          steps: ['Cold start app', 'Connect WS', 'Simulate 3s drop', 'Send 2 queued msgs'],
          expected: 'Both queued messages delivered',
          observed: 'Message #2 dropped again identically',
          divergence_point: 'flushQueue() index 1 dropped after reconnect ack',
          state_cross_check: 'SQLite count === 1; HAR capture confirms frame #2 never emitted',
          evidence_refs: ['repro-attempt-2.png', 'ws-run-2.har'],
          reproduced: true,
          independent_session_id: 'repro-sess-003',
        },
      );
      assert.equal(attempt2.isError, false);
      assert.equal(attempt2.data.repro_gate, 'repro_confirmed');
      assert.equal(attempt2.data.repro_attempts.length, 3);

      // Now promoting draftTask to ready + auto_dispatch SUCCEEDS, appears in dispatchable, and claim_task SUCCEEDS!
      const promoted = await reqJson(env.instance, `/api/tasks/${draftKey}`, {
        method: 'PATCH',
        token: env.orchestratorToken,
        body: { status: 'ready', auto_dispatch: true },
      });
      assert.equal(promoted.status, 200);

      const snap = await reqJson(env.instance, '/api/projects/repro-proj/snapshot', {
        token: env.orchestratorToken,
      });
      assert.ok(
        snap.data.queues.dispatchable.some((t: { key: string }) => t.key === draftKey),
      );

      const claimed = await reqJson(env.instance, `/api/tasks/${draftKey}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: {
          host: 'mac-test',
          agent_name: 'worker-1',
          conversation_id: 'conv-repro-1',
        },
      });
      assert.equal(claimed.status, 201);

      // --- Part 2: verify_existing_fix blocks authoring duplicate patch ---
      const fixSub = await reqJson(env.instance, '/api/projects/repro-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Memory leak on chart tab switch',
          category: 'bug',
          candidate_fix_ref: 'PR#418 (commit 9f8e7d6)',
        },
      });
      assert.equal(fixSub.status, 201);
      assert.equal(fixSub.data.repro_gate, 'verify_existing_fix');
      assert.equal(fixSub.data.candidate_fix_ref, 'PR#418 (commit 9f8e7d6)');

      const dupPatchBlocked = await reqJson(env.instance, '/api/projects/repro-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Author duplicate memory leak patch',
          type: 'bug',
          source_submission_id: fixSub.data.id,
        },
      });
      assert.equal(dupPatchBlocked.status, 409);
      assert.equal(dupPatchBlocked.data.error, 'REPRO_GATE_VERIFY_EXISTING_FIX');

      // Baseline repro + verify_fix_result keeps gate in verify_existing_fix
      const baselineRepro = await reqJson(
        env.instance,
        `/api/submissions/${fixSub.data.id}/repro-attempts`,
        {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            environment: 'baseline commit before PR#418',
            steps: ['Switch chart tab 20x'],
            expected: 'Heap stays < 120MB',
            observed: 'Heap grows to 480MB',
            divergence_point: 'Chart unmount listener retained',
            state_cross_check: 'Chrome heap snapshot shows 20 detached ChartCanvas nodes',
            evidence_refs: ['baseline-heap.png'],
            reproduced: true,
            independent_session_id: 'verify-baseline-1',
          },
        },
      );
      assert.equal(baselineRepro.status, 201);
      assert.equal(baselineRepro.data.repro_gate, 'verify_existing_fix');

      const verifyRes = await mcpCall(
        env.instance,
        env.orchestratorToken,
        'update_submission_repro_gate',
        {
          submission_id: fixSub.data.id,
          verify_fix_result: {
            candidate_fix_ref: 'PR#418 (commit 9f8e7d6)',
            baseline_reproduced: true,
            fix_verified: true,
            evidence_refs: ['baseline-heap.png', 'patched-heap.png'],
            notes: 'Verified heap stays flat at 95MB with PR#418 applied',
          },
        },
      );
      assert.equal(verifyRes.isError, false);
      assert.equal(verifyRes.data.verify_fix_result.fix_verified, true);

      // --- Part 3: owned_externally prevents poaching (create_task, dispatchable & claim_task) ---
      const ownedSub = await reqJson(env.instance, '/api/projects/repro-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: 'Payment webhook signature mismatch' },
      });
      // Create a ready task BEFORE external owner claims it, then mark owned_externally -> dispatch & claim blocked!
      const preTask = await reqJson(env.instance, '/api/projects/repro-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Investigate payment webhook signature',
          type: 'bug',
          source_submission_id: ownedSub.data.id,
        },
      });
      assert.equal(preTask.status, 201);

      const markOwned = await reqJson(
        env.instance,
        `/api/submissions/${ownedSub.data.id}/repro-gate`,
        {
          method: 'POST',
          token: env.orchestratorToken,
          body: { external_owner: 'alice@payments (EXT-901)' },
        },
      );
      assert.equal(markOwned.status, 200);
      assert.equal(markOwned.data.repro_gate, 'owned_externally');
      assert.equal(markOwned.data.external_owner, 'alice@payments (EXT-901)');

      // New task creation blocked
      const poachCreate = await reqJson(env.instance, '/api/projects/repro-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: 'Poaching fix attempt',
          type: 'bug',
          source_submission_id: ownedSub.data.id,
        },
      });
      assert.equal(poachCreate.status, 409);
      assert.equal(poachCreate.data.error, 'REPRO_GATE_OWNED_EXTERNALLY');

      // Snapshot excludes preTask from dispatchable
      const snapOwned = await reqJson(env.instance, '/api/projects/repro-proj/snapshot', {
        token: env.orchestratorToken,
      });
      assert.ok(
        !snapOwned.data.queues.dispatchable.some(
          (t: { key: string }) => t.key === preTask.data.key,
        ),
      );

      // Claiming preTask blocked with 409 REPRO_GATE_OWNED_EXTERNALLY
      const poachClaim = await reqJson(env.instance, `/api/tasks/${preTask.data.key}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { host: 'mac', agent_name: 'poacher', conversation_id: 'conv-poach' },
      });
      assert.equal(poachClaim.status, 409);
      assert.equal(poachClaim.data.error, 'REPRO_GATE_OWNED_EXTERNALLY');

      // --- Part 4: could_not_reproduce & blocked states ---
      const cnrSub = await reqJson(env.instance, '/api/projects/repro-proj/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: 'Flaky crash', require_repro_gate: true },
      });
      const setCnr = await reqJson(env.instance, `/api/submissions/${cnrSub.data.id}/repro-gate`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { repro_gate: 'could_not_reproduce', note: '0/5 repro attempts succeeded' },
      });
      assert.equal(setCnr.status, 200);
      assert.equal(setCnr.data.repro_gate, 'could_not_reproduce');

      const setBlocked = await reqJson(
        env.instance,
        `/api/submissions/${cnrSub.data.id}/repro-gate`,
        {
          method: 'POST',
          token: env.orchestratorToken,
          body: { repro_gate: 'blocked', note: 'Need staging tenant account' },
        },
      );
      assert.equal(setBlocked.status, 200);
      assert.equal(setBlocked.data.repro_gate, 'blocked');
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-4: atomic compensation rollback (REST & MCP), transactional abort safety & strict RBAC/scope 403 matrix', async () => {
    const env = makeTempEnv();
    try {
      const admin = await loginAs(env.instance, 'admin', env.adminPassword);
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'comp-a', key_prefix: 'CA', name: 'Comp A' },
      });
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'comp-b', key_prefix: 'CB', name: 'Comp B' },
      });
      await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: admin.cookie,
        body: {
          username: 'member1',
          display_name: '普通成员',
          role: 'member',
          project_ids: ['comp-a'],
          password: 'MemberPass#123',
        },
      });
      const member = await loginAs(env.instance, 'member1', 'MemberPass#123');

      const scopedTok = await reqJson(env.instance, '/api/tokens', {
        method: 'POST',
        cookie: admin.cookie,
        body: { name: 'comp-a-orch', role: 'orchestrator', project_ids: ['comp-a'] },
      });
      assert.equal(scopedTok.status, 201);
      const compAToken = scopedTok.data.token as string;

      // 1) Create submission with immutable coordinates -> in_review -> create 2 tickets -> approved -> receipt fails -> compensate!
      const coords = {
        platform: 'feishu',
        channel_id: 'oc_release',
        thread_id: 'omt_comp_1',
        permalink: 'https://feishu.example.com/threads/omt_comp_1',
      };
      const sub = await reqJson(env.instance, '/api/projects/comp-a/submissions', {
        method: 'POST',
        token: compAToken,
        body: {
          title: '回执失败补偿测试',
          category: 'bug',
          source_coordinates: coords,
        },
      });
      assert.equal(sub.status, 201);
      const subId = sub.data.id as string;

      await reqJson(env.instance, `/api/submissions/${subId}/review`, {
        method: 'POST',
        token: compAToken,
        body: { status: 'in_review' },
      });

      const t1 = await reqJson(env.instance, '/api/projects/comp-a/tasks', {
        method: 'POST',
        token: compAToken,
        body: { title: 'Orphan candidate 1', type: 'bug', source_submission_id: subId },
      });
      const t2 = await reqJson(env.instance, '/api/projects/comp-a/tasks', {
        method: 'POST',
        token: compAToken,
        body: { title: 'Orphan candidate 2', type: 'bug', source_submission_id: subId },
      });
      assert.equal(t1.status, 201);
      assert.equal(t2.status, 201);

      const approved = await reqJson(env.instance, `/api/submissions/${subId}/review`, {
        method: 'POST',
        token: compAToken,
        body: {
          status: 'approved',
          triage_category: 'bug',
          linked_task_keys: [t1.data.key, t2.data.key],
          review_note: 'Approved before channel receipt',
        },
      });
      assert.equal(approved.status, 200);
      assert.equal(approved.data.triage_receipt_tag, `[triage:bug] task=${t1.data.key}`);

      // Execute atomic compensation via REST
      const compRes = await reqJson(env.instance, `/api/submissions/${subId}/compensate`, {
        method: 'POST',
        token: compAToken,
        body: {
          reason: 'Feishu reply API returned 503 after retries',
          channel_error: 'HTTP 503 Service Unavailable',
          rollback_status: 'pending_review',
        },
      });
      assert.equal(compRes.status, 200);
      assert.equal(compRes.data.compensated, true);
      assert.deepEqual(compRes.data.canceled_task_keys.sort(), [t1.data.key, t2.data.key].sort());
      assert.equal(compRes.data.restored_status, 'pending_review');
      assert.equal(compRes.data.submission.status, 'pending_review');
      assert.deepEqual(compRes.data.submission.linked_task_keys, []);
      assert.equal(compRes.data.submission.triage_receipt_tag, null);
      // Immutable source_coordinates preserved untouched!
      assert.deepEqual(compRes.data.submission.source_coordinates, coords);
      assert.equal(compRes.data.submission.compensation_history.length, 1);

      // Verify both tasks are canceled, unlinked, and out of dispatchable queue
      for (const k of [t1.data.key, t2.data.key]) {
        const td = await reqJson(env.instance, `/api/tasks/${k}`, { token: compAToken });
        assert.equal(td.data.task.status, 'canceled');
        assert.equal(td.data.task.auto_dispatch, false);
        assert.equal(td.data.task.source_submission_id, null);
        assert.ok(
          td.data.events.some(
            (e: { event_type: string }) => e.event_type === 'task_canceled_by_compensation',
          ),
        );
      }

      // 2) MCP compensate_submission + atomicity failure guard when one task is already in_progress
      const sub2 = await mcpCall(env.instance, compAToken, 'create_submission', {
        project_id: 'comp-a',
        title: 'MCP atomic compensation check',
      });
      assert.equal(sub2.isError, false);
      const sub2Id = sub2.data.id as string;

      const t3 = await reqJson(env.instance, '/api/projects/comp-a/tasks', {
        method: 'POST',
        token: compAToken,
        body: { title: 'Ready task', type: 'bug', source_submission_id: sub2Id },
      });
      const t4 = await reqJson(env.instance, '/api/projects/comp-a/tasks', {
        method: 'POST',
        token: compAToken,
        body: { title: 'Claimed task', type: 'bug', source_submission_id: sub2Id },
      });
      await reqJson(env.instance, `/api/submissions/${sub2Id}/review`, {
        method: 'POST',
        token: compAToken,
        body: { status: 'approved', linked_task_keys: [t3.data.key, t4.data.key] },
      });

      // Claim t4 so it is in_progress
      const claimT4 = await reqJson(env.instance, `/api/tasks/${t4.data.key}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { host: 'mac', agent_name: 'w1', conversation_id: 'c1' },
      });
      assert.equal(claimT4.status, 201);

      // Compensation across [t3, t4] MUST fail atomically (409) without canceling t3 or rolling back sub2!
      const atomicFail = await mcpCall(env.instance, compAToken, 'compensate_submission', {
        submission_id: sub2Id,
        reason: 'Channel timeout',
        task_keys: [t3.data.key, t4.data.key],
      });
      assert.equal(atomicFail.isError, true);
      assert.equal(atomicFail.data.status, 409);
      assert.equal(atomicFail.data.error, 'COMPENSATE_TASK_ALREADY_ACTIVE');

      assert.equal(
        (await reqJson(env.instance, `/api/tasks/${t3.data.key}`, { token: compAToken })).data.task
          .status,
        'ready',
      );
      assert.equal(
        (await reqJson(env.instance, `/api/submissions/${sub2Id}`, { token: compAToken })).data
          .status,
        'approved',
      );

      // Compensating only the unclaimed t3 via MCP succeeds cleanly
      const compT3Only = await mcpCall(env.instance, compAToken, 'compensate_submission', {
        submission_id: sub2Id,
        reason: 'Cancel unstarted orphan ticket only',
        task_keys: [t3.data.key],
      });
      assert.equal(compT3Only.isError, false);
      assert.equal(compT3Only.data.compensated, true);
      assert.deepEqual(compT3Only.data.canceled_task_keys, [t3.data.key]);

      // 3) Strict RBAC & Project Scope 403 Matrix (REST + MCP)
      const subB = await reqJson(env.instance, '/api/projects/comp-b/submissions', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: 'Comp B secret submission' },
      });
      assert.equal(subB.status, 201);
      const subBId = subB.data.id as string;

      // Worker -> 403 FORBIDDEN on all new REST & MCP endpoints
      for (const [url, body] of [
        [`/api/submissions/${subId}/dedupe-check`, {}],
        [
          `/api/submissions/${subId}/repro-attempts`,
          {
            environment: 'e',
            steps: ['s'],
            expected: 'x',
            observed: 'y',
            divergence_point: 'd',
            state_cross_check: 'c',
            evidence_refs: ['ev.png'],
            reproduced: true,
          },
        ],
        [`/api/submissions/${subId}/repro-gate`, { repro_gate: 'blocked' }],
        [`/api/submissions/${subId}/compensate`, { reason: 'fail' }],
      ] as const) {
        const wRes = await reqJson(env.instance, url, {
          method: 'POST',
          token: env.workerToken,
          body,
        });
        assert.equal(wRes.status, 403, `Expected worker 403 on ${url}, got ${wRes.status}`);
        assert.equal(wRes.data.error, 'FORBIDDEN');

        const mRes = await reqJson(env.instance, url, {
          method: 'POST',
          cookie: member.cookie,
          body,
        });
        assert.equal(mRes.status, 403, `Expected member 403 on ${url}, got ${mRes.status}`);
      }

      for (const [tool, args] of [
        ['create_submission', { project_id: 'comp-a', title: 'worker nope' }],
        ['dedupe_check_submission', { submission_id: subId }],
        [
          'record_submission_repro_attempt',
          {
            submission_id: subId,
            environment: 'e',
            steps: ['s'],
            expected: 'x',
            observed: 'y',
            divergence_point: 'd',
            state_cross_check: 'c',
            evidence_refs: ['ev.png'],
            reproduced: true,
          },
        ],
        ['update_submission_repro_gate', { submission_id: subId, repro_gate: 'blocked' }],
        ['compensate_submission', { submission_id: subId, reason: 'worker nope' }],
      ] as const) {
        const wMcp = await mcpCall(
          env.instance,
          env.workerToken,
          tool,
          args as Record<string, unknown>,
        );
        assert.equal(wMcp.isError, true, `Expected worker MCP 403 on ${tool}`);
        assert.equal(wMcp.data.status, 403);
        assert.equal(wMcp.data.error, 'FORBIDDEN');
      }

      // Cross-project scoped orchestrator (compAToken accessing comp-b) -> 403 PROJECT_SCOPE_DENIED
      const crossCompRest = await reqJson(env.instance, `/api/submissions/${subBId}/compensate`, {
        method: 'POST',
        token: compAToken,
        body: { reason: 'cross-project attempt' },
      });
      assert.equal(crossCompRest.status, 403);
      assert.equal(crossCompRest.data.error, 'PROJECT_SCOPE_DENIED');

      const crossCompMcp = await mcpCall(env.instance, compAToken, 'compensate_submission', {
        submission_id: subBId,
        reason: 'cross-project attempt',
      });
      assert.equal(crossCompMcp.isError, true);
      assert.equal(crossCompMcp.data.status, 403);
      assert.equal(crossCompMcp.data.error, 'PROJECT_SCOPE_DENIED');

      // Secret leak in compensate reason -> 422
      const secretComp = await reqJson(env.instance, `/api/submissions/${subId}/compensate`, {
        method: 'POST',
        token: compAToken,
        body: { reason: 'Failed with token sk-proj-abcdefghijklmnopqrstuvwxyz123456' },
      });
      assert.equal(secretComp.status, 422);
      assert.equal(secretComp.data.error, 'SECRET_LEAK_DETECTED');
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-5: additive migration upgrades a pre-APM-21 SQLite database in place with zero data loss', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm21-mig-'));
    const dbPath = path.join(dir, 'legacy.sqlite');
    try {
      // Seed a legacy pre-APM-21 database without any APM-21 columns on tasks or submissions
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          key_prefix TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          repos_json TEXT NOT NULL DEFAULT '[]',
          redlines_json TEXT NOT NULL DEFAULT '[]',
          max_concurrency INTEGER NOT NULL DEFAULT 1,
          default_lease_minutes INTEGER NOT NULL DEFAULT 30,
          max_retries INTEGER NOT NULL DEFAULT 2,
          next_task_seq INTEGER NOT NULL DEFAULT 2,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE tasks (
          id TEXT PRIMARY KEY,
          key TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          type TEXT NOT NULL DEFAULT 'feature',
          priority INTEGER NOT NULL DEFAULT 2,
          status TEXT NOT NULL DEFAULT 'ready',
          auto_dispatch INTEGER NOT NULL DEFAULT 1,
          human_verification TEXT NOT NULL DEFAULT 'none',
          human_feedback_note TEXT,
          acceptance_criteria_json TEXT NOT NULL DEFAULT '[]',
          required_capabilities_json TEXT NOT NULL DEFAULT '[]',
          target_repos_json TEXT NOT NULL DEFAULT '[]',
          blocked_by_json TEXT NOT NULL DEFAULT '[]',
          related_to_json TEXT NOT NULL DEFAULT '[]',
          active_run_id TEXT,
          retry_count INTEGER NOT NULL DEFAULT 0,
          max_retries INTEGER,
          blocked_reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT
        );
        CREATE TABLE submissions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          title TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'bug',
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending_review',
          submitted_by_user_id TEXT,
          submitted_by_name TEXT NOT NULL,
          reviewed_by_role TEXT,
          reviewed_by_name TEXT,
          reviewed_by_user_id TEXT,
          reviewed_at TEXT,
          review_note TEXT,
          linked_task_keys_json TEXT NOT NULL DEFAULT '[]',
          duplicate_of_task_key TEXT,
          duplicate_of_submission_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id TEXT NOT NULL,
          task_id TEXT,
          task_key TEXT,
          run_id TEXT,
          actor_role TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
      `);
      const now = '2026-12-01T00:00:00.000Z';
      legacy
        .prepare(
          'INSERT INTO projects (id, key_prefix, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run('leg', 'LG', 'Legacy', now, now);
      legacy
        .prepare(
          'INSERT INTO tasks (id, key, project_id, seq, title, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)',
        )
        .run('t-leg-1', 'LG-1', 'leg', 'Legacy task', now, now);
      legacy
        .prepare(
          'INSERT INTO submissions (id, project_id, title, submitted_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run('s-leg-1', 'leg', 'Legacy submission', 'old-user', now, now);
      legacy.close();

      // Open with APM-21 openDatabase -> additive migration runs idempotently
      const upgraded = openDatabase(dbPath);
      const subRow = upgraded
        .prepare('SELECT * FROM submissions WHERE id = ?')
        .get('s-leg-1') as Record<string, unknown>;
      assert.equal(subRow.title, 'Legacy submission');
      assert.equal(subRow.repro_gate, 'pending');
      assert.equal(Number(subRow.recurrence_count), 1);
      assert.equal(Number(subRow.require_repro_gate), 0);

      const taskRow = upgraded
        .prepare('SELECT * FROM tasks WHERE id = ?')
        .get('t-leg-1') as Record<string, unknown>;
      assert.equal(taskRow.title, 'Legacy task');
      assert.equal(Number(taskRow.recurrence_count), 1);
      assert.equal(taskRow.source_links_json, '[]');
      upgraded.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
