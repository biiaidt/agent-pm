import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { createApp, type AppInstance } from '../src/app.js';
import { MAX_SUBMISSION_ATTACHMENT_BYTES } from '../src/service.js';

interface TestEnv {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  adminPassword: string;
}

function makeTempEnv(): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm2-test-'));
  const adminPassword = 'AdminPass#APM2!';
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

// Valid 1x1 transparent PNG
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

describe('APM-2 Problem Inbox (Submissions), 7-State Review Machine & AI Triage Loop', () => {
  it('AC-1: submission creation, server submitter binding, attachments (10MB / type / secret scan) & soft-delete continuity', async () => {
    const env = makeTempEnv();
    try {
      const admin = await loginAs(env.instance, 'admin', env.adminPassword);
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'inbox-a', key_prefix: 'IA', name: 'Inbox A' },
      });

      const createAlice = await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: admin.cookie,
        body: {
          username: 'alice',
          display_name: '张小艾',
          role: 'member',
          project_ids: ['inbox-a'],
          password: 'AlicePass#123',
        },
      });
      assert.equal(createAlice.status, 201);
      const aliceId = createAlice.data.user.id as string;
      const alice = await loginAs(env.instance, 'alice', 'AlicePass#123');

      // Member submits an issue; forged submitted_by_* fields are ignored by server
      const created = await reqJson(env.instance, '/api/projects/inbox-a/submissions', {
        method: 'POST',
        cookie: alice.cookie,
        body: {
          title: '播放页切换后台偶发黑屏',
          category: 'bug',
          description: '## 复现步骤\n1. 打开播放页\n2. 切换后台 5 秒后切回',
          submitted_by_name: '伪造提交人',
          submitted_by_user_id: 'forged-id',
        },
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.status, 'pending_review');
      assert.equal(created.data.submitted_by_user_id, aliceId);
      assert.equal(created.data.submitted_by_name, '张小艾');
      assert.equal(created.data.submitted_by_deleted, false);
      const subId = created.data.id as string;

      // Secret leak in submission text rejected with 422
      const secretSub = await reqJson(env.instance, '/api/projects/inbox-a/submissions', {
        method: 'POST',
        cookie: alice.cookie,
        body: {
          title: 'Secret leak attempt',
          description: 'Using key sk-proj-abcdefghijklmnopqrstuvwxyz123456',
        },
      });
      assert.equal(secretSub.status, 422);
      assert.equal(secretSub.data.error, 'SECRET_LEAK_DETECTED');

      // Upload valid PNG screenshot via multipart (with path traversal filename sanitized)
      const expectedPngSha = crypto.createHash('sha256').update(SAMPLE_PNG).digest('hex');
      const fd = new FormData();
      fd.append('file', new File([SAMPLE_PNG], '../../evil/screen shot.png', { type: 'image/png' }));
      const upPng = await env.instance.app.request(`/api/submissions/${subId}/attachments`, {
        method: 'POST',
        headers: { Cookie: alice.cookie },
        body: fd,
      });
      assert.equal(upPng.status, 201);
      const upPngData = (await upPng.json()) as { attachment: Record<string, any> };
      assert.equal(upPngData.attachment.filename, 'screen_shot.png');
      assert.equal(upPngData.attachment.mime_type, 'image/png');
      assert.equal(upPngData.attachment.sha256, expectedPngSha);

      // Download image attachment & verify inline + nosniff + exact bytes
      const dlPng = await env.instance.app.request(upPngData.attachment.download_url, {
        headers: { Cookie: alice.cookie },
      });
      assert.equal(dlPng.status, 200);
      assert.equal(dlPng.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(dlPng.headers.get('x-content-sha256'), expectedPngSha);
      assert.ok((dlPng.headers.get('content-disposition') ?? '').startsWith('inline;'));
      assert.deepEqual(Buffer.from(await dlPng.arrayBuffer()), SAMPLE_PNG);

      // Upload valid log attachment via JSON base64
      const logBuf = Buffer.from('[ERROR] Renderer surface lost after resume\n', 'utf8');
      const upLog = await reqJson(env.instance, `/api/submissions/${subId}/attachments`, {
        method: 'POST',
        cookie: alice.cookie,
        body: {
          filename: 'crash.log',
          mime_type: 'text/plain',
          content_base64: logBuf.toString('base64'),
        },
      });
      assert.equal(upLog.status, 201);
      assert.equal(upLog.data.attachment.filename, 'crash.log');

      // Log attachment containing a secret -> 422 SECRET_LEAK_DETECTED
      const leakyLog = Buffer.from('token=ghp_1234567890abcdefghij1234567890\n', 'utf8');
      const upLeaky = await reqJson(env.instance, `/api/submissions/${subId}/attachments`, {
        method: 'POST',
        cookie: alice.cookie,
        body: {
          filename: 'debug.log',
          mime_type: 'text/plain',
          content_base64: leakyLog.toString('base64'),
        },
      });
      assert.equal(upLeaky.status, 422);
      assert.equal(upLeaky.data.error, 'SECRET_LEAK_DETECTED');

      // Unsupported dangerous file type (.html / .svg) -> 415
      const upHtml = await reqJson(env.instance, `/api/submissions/${subId}/attachments`, {
        method: 'POST',
        cookie: alice.cookie,
        body: {
          filename: 'xss.html',
          mime_type: 'text/html',
          content_base64: Buffer.from('<script>alert(1)</script>').toString('base64'),
        },
      });
      assert.equal(upHtml.status, 415);
      assert.equal(upHtml.data.error, 'UNSUPPORTED_ATTACHMENT_TYPE');

      // Over 10MB attachment -> 413 ATTACHMENT_TOO_LARGE
      const hugeBuf = Buffer.alloc(MAX_SUBMISSION_ATTACHMENT_BYTES + 1, 0x41);
      const fdHuge = new FormData();
      fdHuge.append('file', new File([hugeBuf], 'huge.log', { type: 'text/plain' }));
      const upHuge = await env.instance.app.request(`/api/submissions/${subId}/attachments`, {
        method: 'POST',
        headers: { Cookie: alice.cookie },
        body: fdHuge,
      });
      assert.equal(upHuge.status, 413);

      // Soft-delete Alice -> historical submission preserves display name + deleted flag
      const delAlice = await reqJson(env.instance, `/api/users/${aliceId}`, {
        method: 'DELETE',
        cookie: admin.cookie,
      });
      assert.equal(delAlice.status, 200);

      const detailAfterDelete = await reqJson(env.instance, `/api/submissions/${subId}`, {
        cookie: admin.cookie,
      });
      assert.equal(detailAfterDelete.status, 200);
      assert.equal(detailAfterDelete.data.submitted_by_name, '张小艾');
      assert.equal(detailAfterDelete.data.submitted_by_deleted, true);
      assert.equal(detailAfterDelete.data.attachments.length, 2);
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-2: backward-compatible formal task creation + source_submission_id / reporter_name pass-through & reporter filtering', async () => {
    const env = makeTempEnv();
    try {
      const admin = await loginAs(env.instance, 'admin', env.adminPassword);
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'proj-t', key_prefix: 'PT', name: 'Proj T' },
      });
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'proj-other', key_prefix: 'PO', name: 'Proj Other' },
      });

      const createBob = await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: admin.cookie,
        body: {
          username: 'bob',
          display_name: '李小博',
          role: 'member',
          password: 'BobPass#123',
        },
      });
      const bobId = createBob.data.user.id as string;
      const bob = await loginAs(env.instance, 'bob', 'BobPass#123');

      // Bob submits a problem
      const sub = await reqJson(env.instance, '/api/projects/proj-t/submissions', {
        method: 'POST',
        cookie: bob.cookie,
        body: { title: '需要支持导出 CSV', category: 'feature', description: '方便财务对账' },
      });
      assert.equal(sub.status, 201);
      const subId = sub.data.id as string;

      // 1) Legacy createTask without new fields still works identically
      const tLegacy = await reqJson(env.instance, '/api/projects/proj-t/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: 'Legacy task without reporter' },
      });
      assert.equal(tLegacy.status, 201);
      assert.equal(tLegacy.data.key, 'PT-1');
      assert.equal(tLegacy.data.source_submission_id, null);
      assert.equal(tLegacy.data.reporter_name, 'bootstrap-orchestrator');

      // 2) Create task with source_submission_id via REST -> inherits Bob's identity!
      const tFromSub = await reqJson(env.instance, '/api/projects/proj-t/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: '后端实现 CSV 导出接口',
          type: 'feature',
          source_submission_id: subId,
        },
      });
      assert.equal(tFromSub.status, 201);
      assert.equal(tFromSub.data.key, 'PT-2');
      assert.equal(tFromSub.data.source_submission_id, subId);
      assert.equal(tFromSub.data.reporter_user_id, bobId);
      assert.equal(tFromSub.data.reporter_name, '李小博');
      assert.equal(tFromSub.data.reporter_deleted, false);

      // 3) Create task with explicit reporter_name via MCP create_task
      const mcpTask = await mcpCall(env.instance, env.orchestratorToken, 'create_task', {
        project_id: 'proj-t',
        title: '外部反馈需求',
        reporter_name: '王产品',
      });
      assert.equal(mcpTask.isError, false);
      assert.equal(mcpTask.data.key, 'PT-3');
      assert.equal(mcpTask.data.reporter_name, '王产品');
      assert.equal(mcpTask.data.source_submission_id, null);

      // 4) Cross-project source_submission_id rejected with 400
      const wrongProj = await reqJson(env.instance, '/api/projects/proj-other/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: 'Wrong project link', source_submission_id: subId },
      });
      assert.equal(wrongProj.status, 400);
      assert.equal(wrongProj.data.error, 'SUBMISSION_PROJECT_MISMATCH');

      // 5) Filter tasks by reporter name & reporter=me
      const byBobName = await reqJson(
        env.instance,
        `/api/projects/proj-t/tasks?reporter=${encodeURIComponent('李小博')}`,
        { cookie: admin.cookie },
      );
      assert.equal(byBobName.status, 200);
      assert.deepEqual(
        byBobName.data.tasks.map((t: { key: string }) => t.key),
        ['PT-2'],
      );

      const byMeBob = await reqJson(env.instance, '/api/projects/proj-t/tasks?reporter=me', {
        cookie: bob.cookie,
      });
      assert.equal(byMeBob.status, 200);
      assert.deepEqual(
        byMeBob.data.tasks.map((t: { key: string }) => t.key),
        ['PT-2'],
      );

      // 6) Soft-delete Bob -> task detail preserves reporter_name with reporter_deleted=true
      await reqJson(env.instance, `/api/users/${bobId}`, {
        method: 'DELETE',
        cookie: admin.cookie,
      });
      const detail = await reqJson(env.instance, '/api/tasks/PT-2', { cookie: admin.cookie });
      assert.equal(detail.status, 200);
      assert.equal(detail.data.task.reporter_name, '李小博');
      assert.equal(detail.data.task.reporter_deleted, true);
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-3: full 7-state review state machine, submitter edit/withdraw guards & concurrency lock', async () => {
    const env = makeTempEnv();
    try {
      const admin = await loginAs(env.instance, 'admin', env.adminPassword);
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'sm', key_prefix: 'SM', name: 'State Machine' },
      });

      await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: admin.cookie,
        body: { username: 'u1', display_name: '成员一', role: 'member', password: 'User1Pass#1' },
      });
      await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: admin.cookie,
        body: { username: 'u2', display_name: '成员二', role: 'member', password: 'User2Pass#1' },
      });
      const u1 = await loginAs(env.instance, 'u1', 'User1Pass#1');
      const u2 = await loginAs(env.instance, 'u2', 'User2Pass#1');

      const createSub = async (title: string) => {
        const res = await reqJson(env.instance, '/api/projects/sm/submissions', {
          method: 'POST',
          cookie: u1.cookie,
          body: { title, category: 'bug', description: 'desc' },
        });
        assert.equal(res.status, 201);
        return res.data.id as string;
      };

      // --- Submission 1: edit while pending_review -> withdraw -> cannot review ---
      const s1 = await createSub('草稿标题');
      // u2 cannot edit u1's submission
      assert.equal(
        (
          await reqJson(env.instance, `/api/submissions/${s1}`, {
            method: 'PATCH',
            cookie: u2.cookie,
            body: { title: '篡改' },
          })
        ).status,
        403,
      );
      // u1 edits while pending_review -> succeeds
      const edited = await reqJson(env.instance, `/api/submissions/${s1}`, {
        method: 'PATCH',
        cookie: u1.cookie,
        body: { title: '更新后的标题', category: 'improvement' },
      });
      assert.equal(edited.status, 200);
      assert.equal(edited.data.title, '更新后的标题');
      assert.equal(edited.data.category, 'improvement');

      // u1 withdraws -> withdrawn
      const withdrawn = await reqJson(env.instance, `/api/submissions/${s1}/withdraw`, {
        method: 'POST',
        cookie: u1.cookie,
      });
      assert.equal(withdrawn.status, 200);
      assert.equal(withdrawn.data.status, 'withdrawn');

      // Reviewing a withdrawn submission fails with 409
      const revWithdrawn = await reqJson(env.instance, `/api/submissions/${s1}/review`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { status: 'in_review' },
      });
      assert.equal(revWithdrawn.status, 409);
      assert.equal(revWithdrawn.data.error, 'SUBMISSION_WITHDRAWN');

      // --- Submission 2: in_review lock -> approved with multiple linked_task_keys ---
      const s2 = await createSub('大问题需要拆多单');
      const inRev = await reqJson(env.instance, `/api/submissions/${s2}/review`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { status: 'in_review', reviewer_name: 'triage-ai-1' },
      });
      assert.equal(inRev.status, 200);
      assert.equal(inRev.data.status, 'in_review');
      assert.equal(inRev.data.reviewed_by_name, 'triage-ai-1');

      // Second AI attempting to take in_review concurrently -> 409
      const dupLock = await reqJson(env.instance, `/api/submissions/${s2}/review`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { status: 'in_review', reviewer_name: 'triage-ai-2' },
      });
      assert.equal(dupLock.status, 409);
      assert.equal(dupLock.data.error, 'SUBMISSION_ALREADY_IN_REVIEW');

      // Submitter cannot edit or withdraw once in_review -> 409
      assert.equal(
        (
          await reqJson(env.instance, `/api/submissions/${s2}`, {
            method: 'PATCH',
            cookie: u1.cookie,
            body: { title: 'late edit' },
          })
        ).status,
        409,
      );
      assert.equal(
        (
          await reqJson(env.instance, `/api/submissions/${s2}/withdraw`, {
            method: 'POST',
            cookie: u1.cookie,
          })
        ).status,
        409,
      );

      // Create two formal tasks & approve with both keys
      const t1 = await reqJson(env.instance, '/api/projects/sm/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: '拆分子单 A', source_submission_id: s2 },
      });
      const t2 = await reqJson(env.instance, '/api/projects/sm/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: '拆分子单 B', source_submission_id: s2 },
      });
      const approved = await reqJson(env.instance, `/api/submissions/${s2}/review`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          status: 'approved',
          review_note: '已拆分为两个正式任务入库',
          linked_task_keys: [t1.data.key, t2.data.key],
          reviewer_name: 'triage-ai-1',
        },
      });
      assert.equal(approved.status, 200);
      assert.equal(approved.data.status, 'approved');
      assert.deepEqual(approved.data.linked_task_keys, ['SM-1', 'SM-2']);
      assert.ok(approved.data.reviewed_at);

      // --- Submission 3: rejected requires review_note & scans secrets ---
      const s3 = await createSub('描述不清的问题');
      const badRej = await reqJson(env.instance, `/api/submissions/${s3}/review`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { status: 'rejected', review_note: '   ' },
      });
      assert.equal(badRej.status, 400);

      const secretRej = await reqJson(env.instance, `/api/submissions/${s3}/review`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          status: 'rejected',
          review_note: 'leaked mysql://root:supersecret@db.internal:3306/app',
        },
      });
      assert.equal(secretRej.status, 422);

      const okRej = await reqJson(env.instance, `/api/submissions/${s3}/review`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: { status: 'rejected', review_note: '缺少复现步骤与报错截图，请补充后重新提交' },
      });
      assert.equal(okRej.status, 200);
      assert.equal(okRej.data.status, 'rejected');

      // --- Submission 4: already_resolved ---
      const s4 = await createSub('旧版本已修复的问题');
      const resolved = await reqJson(env.instance, `/api/submissions/${s4}/review`, {
        method: 'POST',
        cookie: admin.cookie,
        body: {
          status: 'already_resolved',
          review_note: '已在 SM-1 中修复',
          linked_task_keys: ['SM-1'],
        },
      });
      assert.equal(resolved.status, 200);
      assert.equal(resolved.data.status, 'already_resolved');
      assert.deepEqual(resolved.data.linked_task_keys, ['SM-1']);

      // --- Submission 5: duplicate ---
      const s5 = await createSub('重复提交的问题');
      const dup = await reqJson(env.instance, `/api/submissions/${s5}/review`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          status: 'duplicate',
          review_note: '与已有正式单 SM-1 重复',
          duplicate_of_task_key: 'sm-1',
          duplicate_of_submission_id: s2,
        },
      });
      assert.equal(dup.status, 200);
      assert.equal(dup.data.status, 'duplicate');
      assert.equal(dup.data.duplicate_of_task_key, 'SM-1');
      assert.equal(dup.data.duplicate_of_submission_id, s2);
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-4: REST + MCP query/detail/review, strict project_ids 403 isolation, worker/member 403 & snapshot pending_submissions_count', async () => {
    const env = makeTempEnv();
    try {
      const admin = await loginAs(env.instance, 'admin', env.adminPassword);
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'proj-alpha', key_prefix: 'AL', name: 'Alpha' },
      });
      await reqJson(env.instance, '/api/projects', {
        method: 'POST',
        cookie: admin.cookie,
        body: { id: 'proj-beta', key_prefix: 'BE', name: 'Beta' },
      });

      await reqJson(env.instance, '/api/users', {
        method: 'POST',
        cookie: admin.cookie,
        body: {
          username: 'reporter1',
          display_name: '提单员甲',
          role: 'member',
          password: 'Reporter1#123',
        },
      });
      const rep = await loginAs(env.instance, 'reporter1', 'Reporter1#123');

      // Create submissions in Alpha (2) and Beta (1), plus attachment on Beta
      const alphaSub1 = await reqJson(env.instance, '/api/projects/proj-alpha/submissions', {
        method: 'POST',
        cookie: rep.cookie,
        body: { title: 'Alpha Issue One', category: 'bug', description: 'alpha-kw-1' },
      });
      const alphaSub2 = await reqJson(env.instance, '/api/submissions', {
        method: 'POST',
        cookie: rep.cookie,
        body: {
          project_id: 'proj-alpha',
          title: 'Alpha Issue Two',
          category: 'question',
          description: 'alpha-kw-2',
        },
      });
      const betaSub = await reqJson(env.instance, '/api/projects/proj-beta/submissions', {
        method: 'POST',
        cookie: rep.cookie,
        body: { title: 'Beta Secret Issue', category: 'feature', description: 'beta-only' },
      });
      const betaAtt = await reqJson(
        env.instance,
        `/api/submissions/${betaSub.data.id}/attachments`,
        {
          method: 'POST',
          cookie: rep.cookie,
          body: {
            filename: 'beta.png',
            mime_type: 'image/png',
            content_base64: SAMPLE_PNG.toString('base64'),
          },
        },
      );
      assert.equal(betaAtt.status, 201);

      // Snapshot pending_submissions_count check
      const snapAlpha = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
        project_id: 'proj-alpha',
      });
      assert.equal(snapAlpha.isError, false);
      assert.equal(snapAlpha.data.pending_submissions_count, 2);

      // Create an orchestrator token scoped strictly to proj-alpha
      const scopedTokRes = await reqJson(env.instance, '/api/tokens', {
        method: 'POST',
        cookie: admin.cookie,
        body: {
          name: 'alpha-only-ai',
          role: 'orchestrator',
          project_ids: ['proj-alpha'],
        },
      });
      assert.equal(scopedTokRes.status, 201);
      const alphaToken = scopedTokRes.data.token as string;

      // 1) Scoped token lists submissions without project_id -> ONLY gets proj-alpha, never leaks proj-beta
      const unscopedList = await mcpCall(env.instance, alphaToken, 'list_submissions', {});
      assert.equal(unscopedList.isError, false);
      assert.equal(unscopedList.data.total, 2);
      assert.ok(
        unscopedList.data.submissions.every(
          (s: { project_id: string }) => s.project_id === 'proj-alpha',
        ),
      );

      // 2) Scoped token querying/viewing/reviewing/downloading proj-beta -> 403 PROJECT_SCOPE_DENIED
      const betaListRest = await reqJson(env.instance, '/api/projects/proj-beta/submissions', {
        token: alphaToken,
      });
      assert.equal(betaListRest.status, 403);
      assert.equal(betaListRest.data.error, 'PROJECT_SCOPE_DENIED');

      const betaListMcp = await mcpCall(env.instance, alphaToken, 'list_submissions', {
        project_id: 'proj-beta',
      });
      assert.equal(betaListMcp.isError, true);
      assert.equal(betaListMcp.data.status, 403);

      const betaDetailMcp = await mcpCall(env.instance, alphaToken, 'get_submission_detail', {
        submission_id: betaSub.data.id,
      });
      assert.equal(betaDetailMcp.isError, true);
      assert.equal(betaDetailMcp.data.status, 403);

      const betaReviewMcp = await mcpCall(env.instance, alphaToken, 'review_submission', {
        submission_id: betaSub.data.id,
        status: 'in_review',
      });
      assert.equal(betaReviewMcp.isError, true);
      assert.equal(betaReviewMcp.data.status, 403);

      const betaAttDl = await env.instance.app.request(betaAtt.data.attachment.download_url, {
        headers: { Authorization: `Bearer ${alphaToken}` },
      });
      assert.equal(betaAttDl.status, 403);

      // 3) Worker token denied (403) on REST & MCP submission list/detail/review/download
      assert.equal(
        (
          await reqJson(env.instance, '/api/projects/proj-alpha/submissions', {
            token: env.workerToken,
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await reqJson(env.instance, `/api/submissions/${alphaSub1.data.id}/review`, {
            method: 'POST',
            token: env.workerToken,
            body: { status: 'in_review' },
          })
        ).status,
        403,
      );
      const workerMcpList = await mcpCall(env.instance, env.workerToken, 'list_submissions', {
        project_id: 'proj-alpha',
      });
      assert.equal(workerMcpList.isError, true);
      assert.equal(workerMcpList.data.status, 403);
      const workerMcpReview = await mcpCall(env.instance, env.workerToken, 'review_submission', {
        submission_id: alphaSub1.data.id,
        status: 'in_review',
      });
      assert.equal(workerMcpReview.isError, true);
      assert.equal(workerMcpReview.data.status, 403);

      // 4) Member denied (403) on review endpoint
      assert.equal(
        (
          await reqJson(env.instance, `/api/submissions/${alphaSub1.data.id}/review`, {
            method: 'POST',
            cookie: rep.cookie,
            body: { status: 'approved', linked_task_keys: ['AL-1'] },
          })
        ).status,
        403,
      );

      // 5) Scoped token completes full AI triage flow on proj-alpha via MCP:
      //    get_submission_detail -> review(in_review) -> create_task(source_submission_id) -> review(approved)
      const detail = await mcpCall(env.instance, alphaToken, 'get_submission_detail', {
        submission_id: alphaSub1.data.id,
      });
      assert.equal(detail.isError, false);
      assert.equal(detail.data.title, 'Alpha Issue One');

      const lockRes = await mcpCall(env.instance, alphaToken, 'review_submission', {
        submission_id: alphaSub1.data.id,
        status: 'in_review',
      });
      assert.equal(lockRes.isError, false);
      assert.equal(lockRes.data.status, 'in_review');

      // Pending count dropped from 2 to 1!
      const snapAfterLock = await mcpCall(env.instance, alphaToken, 'get_project_snapshot', {
        project_id: 'proj-alpha',
      });
      assert.equal(snapAfterLock.data.pending_submissions_count, 1);

      const newTask = await mcpCall(env.instance, alphaToken, 'create_task', {
        project_id: 'proj-alpha',
        title: 'Formal ticket for Alpha Issue One',
        source_submission_id: alphaSub1.data.id,
      });
      assert.equal(newTask.isError, false);
      assert.equal(newTask.data.key, 'AL-1');
      assert.equal(newTask.data.reporter_name, '提单员甲');

      const approveRes = await mcpCall(env.instance, alphaToken, 'review_submission', {
        submission_id: alphaSub1.data.id,
        status: 'approved',
        review_note: '已建单 AL-1',
        linked_task_keys: ['AL-1'],
      });
      assert.equal(approveRes.isError, false);
      assert.equal(approveRes.data.status, 'approved');
      assert.deepEqual(approveRes.data.linked_task_keys, ['AL-1']);

      // Default list_submissions only returns pending_review (so only alphaSub2 remains)
      const pendingOnly = await mcpCall(env.instance, alphaToken, 'list_submissions', {
        project_id: 'proj-alpha',
      });
      assert.equal(pendingOnly.data.total, 1);
      assert.equal(pendingOnly.data.submissions[0].id, alphaSub2.data.id);

      // Pagination & search with status=all
      const allPaged = await mcpCall(env.instance, alphaToken, 'list_submissions', {
        project_id: 'proj-alpha',
        status: 'all',
        sort: 'asc',
        limit: 1,
        offset: 0,
      });
      assert.equal(allPaged.data.total, 2);
      assert.equal(allPaged.data.submissions.length, 1);
      assert.equal(allPaged.data.submissions[0].id, alphaSub1.data.id);

      const kwSearch = await mcpCall(env.instance, alphaToken, 'list_submissions', {
        project_id: 'proj-alpha',
        status: 'all',
        search: 'AL-1',
      });
      assert.equal(kwSearch.data.total, 1);
      assert.equal(kwSearch.data.submissions[0].id, alphaSub1.data.id);
    } finally {
      cleanupEnv(env);
    }
  });

  it('AC-5: additive SQLite migration on existing APM-1 DB without submission tables or reporter columns', async () => {
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm2-mig-'));
    try {
      const dbPath = path.join(legacyDir, 'agent-pm.sqlite');
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(`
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
          created_by_user_id TEXT,
          created_by_name TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT
        );
        INSERT INTO projects (id, key_prefix, name, created_at, updated_at)
          VALUES ('mig', 'MG', 'Migrated', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO tasks (id, key, project_id, seq, title, created_by_name, created_at, updated_at)
          VALUES ('t-1', 'MG-1', 'mig', 1, 'Pre-APM2 task', '老提交人', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `);
      rawDb.close();

      const app = createApp({
        dataDir: legacyDir,
        adminPassword: 'MigPassword#1',
        silentBootstrap: true,
        webDistDir: path.join(legacyDir, 'no-web-dist'),
      });
      try {
        const admin = await loginAs(app, 'admin', 'MigPassword#1');
        // Legacy task retains reporter_name fallback from created_by_name
        const taskRes = await reqJson(app, '/api/tasks/MG-1', { cookie: admin.cookie });
        assert.equal(taskRes.status, 200);
        assert.equal(taskRes.data.task.reporter_name, '老提交人');
        assert.equal(taskRes.data.task.source_submission_id, null);

        // New submission table & snapshot field work immediately
        const snap = await reqJson(app, '/api/projects/mig/snapshot', { cookie: admin.cookie });
        assert.equal(snap.status, 200);
        assert.equal(snap.data.pending_submissions_count, 0);

        const sub = await reqJson(app, '/api/projects/mig/submissions', {
          method: 'POST',
          cookie: admin.cookie,
          body: { title: 'Post-migration submission' },
        });
        assert.equal(sub.status, 201);
      } finally {
        app.close();
      }
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  });
});
