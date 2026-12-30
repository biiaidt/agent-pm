import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { extractConversationAutoLabels } from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';
import { openDatabase } from '../src/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const ARCHIVE_CLI = path.join(REPO_ROOT, 'skills', 'agent-pm', 'scripts', 'archive-chat.mjs');

interface TestEnv {
  tmpDir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  alphaOnlyOrchestratorToken: string;
  memberCookie: string;
  cleanup: () => void;
}

async function req(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
  } = {},
): Promise<{ status: number; data: any; text: string }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await instance.app.request(`http://localhost${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, text };
}

async function mcpCall(
  instance: AppInstance,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; parsed: any }> {
  const res = await instance.app.request('http://localhost/mcp', {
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
  const body = (await res.json()) as any;
  const text = body?.result?.content?.[0]?.text ?? '{}';
  return {
    isError: Boolean(body?.result?.isError),
    parsed: JSON.parse(text),
  };
}

function runCli(
  args: string[],
  envExtra: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [ARCHIVE_CLI, ...args],
      {
        env: { ...process.env, ...envExtra },
        timeout: 20_000,
      },
      (err, stdout, stderr) => {
        const code =
          err && typeof (err as NodeJS.ErrnoException & { code?: number }).code === 'number'
            ? Number((err as NodeJS.ErrnoException & { code?: number }).code)
            : err
              ? 1
              : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

async function setupEnv(): Promise<TestEnv> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm46-'));
  const instance = createApp({
    dataDir: tmpDir,
    adminPassword: 'test-admin-password',
    silentBootstrap: true,
    webDistDir: path.join(tmpDir, 'no-web-dist'),
  });

  const tokenFile = fs.readFileSync(path.join(tmpDir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(match, `Missing ${label} token`);
    return match[1];
  };

  const adminToken = extract('ADMIN');
  const orchestratorToken = extract('ORCHESTRATOR');
  const workerToken = extract('WORKER');

  // Create two isolated projects: alpha & beta
  const pAlpha = await req(instance, '/api/projects', {
    method: 'POST',
    token: adminToken,
    body: { id: 'alpha', key_prefix: 'ALP', name: 'Alpha Project' },
  });
  assert.equal(pAlpha.status, 201);

  const pBeta = await req(instance, '/api/projects', {
    method: 'POST',
    token: adminToken,
    body: { id: 'beta', key_prefix: 'BET', name: 'Beta Project' },
  });
  assert.equal(pBeta.status, 201);

  // Create an alpha-scoped orchestrator token for cross-project 403 checks
  const alphaTokRes = await req(instance, '/api/tokens', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'alpha-only-orch',
      role: 'orchestrator',
      project_ids: ['alpha'],
    },
  });
  assert.equal(alphaTokRes.status, 201);
  const alphaOnlyOrchestratorToken = String(alphaTokRes.data.token);

  // Create member user and session cookie
  const createUserRes = await req(instance, '/api/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'conv-member',
      display_name: 'Conv Member',
      role: 'member',
      password: 'MemberPass123!',
    },
  });
  assert.equal(createUserRes.status, 201);

  const loginRes = await instance.app.request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'conv-member', password: 'MemberPass123!' }),
  });
  assert.equal(loginRes.status, 200);
  const setCookieHeader = loginRes.headers.get('set-cookie') ?? '';
  const cookieMatch = /apm_session=([^;]+)/.exec(setCookieHeader);
  assert.ok(cookieMatch, 'Expected apm_session cookie');

  return {
    tmpDir,
    instance,
    adminToken,
    orchestratorToken,
    workerToken,
    alphaOnlyOrchestratorToken,
    memberCookie: `apm_session=${cookieMatch[1]}`,
    cleanup: () => {
      try {
        instance.close();
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

describe('APM-46: Project Conversation Archive, N:M Cross-Topic Splitting, Two-Hop MCP & 0-Token CLI', () => {
  let env: TestEnv;

  before(async () => {
    env = await setupEnv();
  });

  after(() => {
    env.cleanup();
  });

  it('AC-1: additive migration creates all 4 tables + 2 FTS5 tables cleanly without damaging existing data', () => {
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm46-mig-'));
    const dbPath = path.join(migDir, 'legacy.sqlite');
    try {
      // First open creates schema; seed a project row, then drop APM-46 tables to simulate a pre-APM-46 legacy DB
      const db1 = openDatabase(dbPath);
      const now = new Date().toISOString();
      db1
        .prepare(
          `INSERT INTO projects (id, key_prefix, name, description, created_at, updated_at)
           VALUES ('legacy-proj', 'LEG', 'Legacy Project', '', ?, ?)`,
        )
        .run(now, now);
      db1.exec(`
        DROP TABLE IF EXISTS conversation_topics_fts;
        DROP TABLE IF EXISTS conversation_messages_fts;
        DROP TABLE IF EXISTS conversation_topic_revisions;
        DROP TABLE IF EXISTS conversation_topic_messages;
        DROP TABLE IF EXISTS conversation_topics;
        DROP TABLE IF EXISTS conversation_messages;
      `);
      db1.close();

      // Re-open with openDatabase -> additive migration must recreate all 4 tables + 2 FTS5 tables
      const db2 = openDatabase(dbPath);
      const tables = (
        db2
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all() as Array<{ name: string }>
      ).map((r) => r.name);

      for (const expected of [
        'conversation_messages',
        'conversation_topics',
        'conversation_topic_messages',
        'conversation_topic_revisions',
        'conversation_topics_fts',
        'conversation_messages_fts',
      ]) {
        assert.ok(tables.includes(expected), `Expected table ${expected} after additive migration`);
      }

      // Existing legacy project row preserved intact
      const legacyRow = db2
        .prepare("SELECT id, key_prefix FROM projects WHERE id = 'legacy-proj'")
        .get() as { id: string; key_prefix: string } | undefined;
      assert.equal(legacyRow?.id, 'legacy-proj');
      assert.equal(legacyRow?.key_prefix, 'LEG');
      db2.close();
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true });
    }
  });

  it('AC-2.1: idempotent batch ingest by (project_id, external_msg_id) & 0-Token rule auto-labeling', async () => {
    // Pure unit check on auto-labeler
    const labels = extractConversationAutoLabels(
      '顺便排查 APM-46 和 UNINST-12 的闪退报错，另外新增加一个导出需求，编码保持 UTF-8',
    );
    assert.deepEqual(labels.task_keys, ['APM-46', 'UNINST-12']);
    assert.ok(labels.categories.includes('bug'));
    assert.ok(labels.categories.includes('requirement'));

    const batchPayload = {
      messages: [
        {
          external_msg_id: 'msg-001',
          source: 'group',
          thread_key: 'room-alpha',
          sender: '老板',
          content: '今天先盘一下群里的新需求，后面有两件事一起聊',
          sent_at: '2026-12-30T01:00:00.000Z',
        },
        {
          external_msg_id: 'msg-002',
          source: 'group',
          thread_key: 'room-alpha',
          sender: '老板',
          content: '需求一：支持一键导出CSV报表；另外有个紧急BUG：iOS 登录页出现黑框闪退，单号 ALP-99',
          sent_at: '2026-12-30T01:01:00.000Z',
        },
        {
          external_msg_id: 'msg-003',
          source: 'group',
          thread_key: 'room-alpha',
          sender: '后端同学',
          content: '收到，黑框问题我们和前端核对下渲染层级，明天上线前完成部署验证',
          sent_at: '2026-12-30T01:02:00.000Z',
        },
        {
          external_msg_id: 'msg-004',
          source: 'home',
          thread_key: 'home-dm',
          sender: '架构师',
          content: '拍板决定：所有项目对话必须按 project_id 严格隔离，严禁进入全局快照，红线不可突破',
          sent_at: '2026-12-30T01:03:00.000Z',
        },
      ],
    };

    // Worker is allowed to batch-ingest messages
    const first = await req(env.instance, '/api/projects/alpha/conversations/messages', {
      method: 'POST',
      token: env.workerToken,
      body: batchPayload,
    });
    assert.equal(first.status, 201);
    assert.equal(first.data.inserted_count, 4);
    assert.equal(first.data.skipped_count, 0);
    assert.equal(first.data.messages.length, 4);

    const compoundMsg = first.data.messages.find((m: any) => m.external_msg_id === 'msg-002');
    assert.ok(compoundMsg);
    assert.deepEqual(compoundMsg.auto_labels.task_keys, ['ALP-99']);
    assert.ok(compoundMsg.auto_labels.categories.includes('bug'));
    assert.ok(compoundMsg.auto_labels.categories.includes('requirement'));

    // Re-ingest same batch -> 100% idempotent skip
    const second = await req(env.instance, '/api/projects/alpha/conversations/messages', {
      method: 'POST',
      token: env.workerToken,
      body: batchPayload,
    });
    assert.equal(second.status, 200);
    assert.equal(second.data.inserted_count, 0);
    assert.equal(second.data.skipped_count, 4);
    assert.deepEqual(second.data.skipped_external_ids, ['msg-001', 'msg-002', 'msg-003', 'msg-004']);

    // Same external_msg_id in beta project is completely independent
    const betaIngest = await req(env.instance, '/api/projects/beta/conversations/messages', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        messages: [
          {
            external_msg_id: 'msg-002',
            source: 'manual',
            sender: 'BetaUser',
            content: 'Beta 专属测试议题内容：支付网关超时告警排查',
            sent_at: '2026-12-30T01:05:00.000Z',
          },
        ],
      },
    });
    assert.equal(betaIngest.status, 201);
    assert.equal(betaIngest.data.inserted_count, 1);
  });

  it('AC-2 & AC-5 Neg#1: N:M cross-message linking with independent excerpts/offsets, hybrid search, incremental merge, context window, status, convert-ticket, promote-knowledge & delete protection', async () => {
    // Capture msg-002 content to verify offsets
    const msgsRes = await req(env.instance, '/api/projects/alpha/conversations/messages', {
      token: env.orchestratorToken,
    });
    assert.equal(msgsRes.status, 200);
    const msg2 = msgsRes.data.messages.find((m: any) => m.external_msg_id === 'msg-002');
    assert.ok(msg2);
    const excerptReq = '需求一：支持一键导出CSV报表';
    const excerptBug = '紧急BUG：iOS 登录页出现黑框闪退，单号 ALP-99';
    const reqStart = msg2.content.indexOf(excerptReq);
    const bugStart = msg2.content.indexOf(excerptBug);
    assert.ok(reqStart >= 0 && bugStart > reqStart);

    // 1. Create Topic A (requirement) linked to msg-002 with excerpt A & offsets
    const topicARes = await req(env.instance, '/api/projects/alpha/conversations/topics', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        category: 'requirement',
        title: '支持一键导出CSV报表',
        summary: '用户需要在管理后台支持一键导出CSV报表数据。',
        tags: ['csv', 'export'],
        message_links: [
          {
            message_id: msg2.id,
            excerpt: excerptReq,
            start_offset: reqStart,
            end_offset: reqStart + excerptReq.length,
          },
        ],
      },
    });
    assert.equal(topicARes.status, 201);
    assert.equal(topicARes.data.created, true);
    const topicAId = topicARes.data.topic.id;
    assert.equal(topicARes.data.topic.version, 1);
    assert.equal(topicARes.data.topic.messages.length, 1);
    assert.equal(topicARes.data.topic.messages[0].excerpt, excerptReq);
    assert.equal(topicARes.data.topic.messages[0].start_offset, reqStart);
    assert.equal(topicARes.data.topic.messages[0].end_offset, reqStart + excerptReq.length);

    // 2. Create Topic B (bug) linked to the EXACT SAME msg-002 (N:M!) with independent excerpt B & offsets
    const topicBRes = await req(env.instance, '/api/projects/alpha/conversations/topics', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        category: 'bug',
        title: 'iOS 登录页黑框闪退',
        summary: 'iOS 客户端进入登录页偶发黑框并闪退。',
        tags: ['ios', 'login'],
        message_links: [
          {
            message_id: 'msg-002', // also verifies resolving by external_msg_id!
            excerpt: excerptBug,
            start_offset: bugStart,
            end_offset: bugStart + excerptBug.length,
          },
        ],
      },
    });
    assert.equal(topicBRes.status, 201);
    const topicBId = topicBRes.data.topic.id;
    assert.equal(topicBRes.data.topic.messages[0].message_id, msg2.id);
    assert.equal(topicBRes.data.topic.messages[0].excerpt, excerptBug);
    assert.equal(topicBRes.data.topic.messages[0].start_offset, bugStart);

    // Confirm N:M on message side: msg-002 belongs to BOTH Topic A and Topic B
    const msgsAfterNm = await req(env.instance, '/api/projects/alpha/conversations/messages', {
      token: env.workerToken,
    });
    const msg2After = msgsAfterNm.data.messages.find((m: any) => m.id === msg2.id);
    assert.equal(msg2After.topic_ids.length, 2);
    assert.ok(msg2After.topic_ids.includes(topicAId));
    assert.ok(msg2After.topic_ids.includes(topicBId));

    // 3. Topic List (summary without raw messages)
    const listRes = await req(env.instance, '/api/projects/alpha/conversations/topics', {
      token: env.workerToken,
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.total, 2);
    for (const item of listRes.data.topics) {
      assert.equal(item.messages, undefined, 'Topic list must NOT include raw messages');
      assert.equal(item.content, undefined, 'Topic list must NOT include raw message content');
      assert.ok(typeof item.summary_preview === 'string' && item.summary_preview.length > 0);
      assert.equal(item.message_count, 1);
    }

    // 4. Hybrid Search: FTS5 trigram (>=3 chars) + Chinese short-word LIKE (1..2 chars)
    const searchShortZh = await req(
      env.instance,
      `/api/projects/alpha/conversations/search?q=${encodeURIComponent('黑框')}`,
      { token: env.workerToken },
    );
    assert.equal(searchShortZh.status, 200);
    assert.ok(searchShortZh.data.topics.some((t: any) => t.id === topicBId));
    assert.equal(searchShortZh.data.topics[0].messages, undefined);
    assert.ok(searchShortZh.data.message_hits.length >= 1);
    assert.equal(searchShortZh.data.message_hits[0].content, undefined, 'Search hits must not dump full raw content');

    const searchTrigram = await req(
      env.instance,
      `/api/projects/alpha/conversations/search?q=${encodeURIComponent('导出CSV')}&category=requirement`,
      { token: env.workerToken },
    );
    assert.equal(searchTrigram.status, 200);
    assert.equal(searchTrigram.data.topics.length, 1);
    assert.equal(searchTrigram.data.topics[0].id, topicAId);

    const searchMixed = await req(
      env.instance,
      `/api/projects/alpha/conversations/search?q=${encodeURIComponent('登录页 黑框')}&source=group`,
      { token: env.workerToken },
    );
    assert.equal(searchMixed.status, 200);
    assert.equal(searchMixed.data.topics.length, 1);
    assert.equal(searchMixed.data.topics[0].id, topicBId);

    // 5. Incremental append/merge on Topic B -> bumps version & appends revision timeline
    const mergeRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicBId}/merge`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          mode: 'append',
          summary: '后端同学确认与渲染层级有关，将在上线前完成验证。',
          tags: ['rendering'],
          message_links: [
            {
              message_id: 'msg-003',
              excerpt: '黑框问题我们和前端核对下渲染层级',
            },
          ],
          change_summary: '合并后端排查结论',
        },
      },
    );
    assert.equal(mergeRes.status, 200);
    assert.equal(mergeRes.data.created, false);
    assert.equal(mergeRes.data.topic.version, 2);
    assert.ok(mergeRes.data.topic.summary.includes('iOS 客户端进入登录页偶发黑框并闪退'));
    assert.ok(mergeRes.data.topic.summary.includes('后端同学确认与渲染层级有关'));
    assert.equal(mergeRes.data.topic.messages.length, 2);
    assert.equal(mergeRes.data.topic.revisions.length, 2);
    assert.equal(mergeRes.data.topic.revisions[0].version, 2);
    assert.equal(mergeRes.data.topic.revisions[0].action, 'append');
    assert.equal(mergeRes.data.topic.revisions[1].version, 1);
    assert.equal(mergeRes.data.topic.revisions[1].action, 'create');

    // 6. Topic Detail with Context Window (before: msg-001, target: msg-002, after: msg-003; excludes home msg-004)
    const detailCtx = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicBId}?context_message_id=msg-002&context_window=2`,
      { token: env.workerToken },
    );
    assert.equal(detailCtx.status, 200);
    assert.ok(detailCtx.data.context_window);
    assert.deepEqual(
      detailCtx.data.context_window.before.map((m: any) => m.external_msg_id),
      ['msg-001'],
    );
    assert.equal(detailCtx.data.context_window.target.external_msg_id, 'msg-002');
    assert.deepEqual(
      detailCtx.data.context_window.after.map((m: any) => m.external_msg_id),
      ['msg-003'],
    );

    // 7. Status Transition (valid 4-state enum + invalid 400)
    const badStatus = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicAId}/status`,
      {
        method: 'PATCH',
        token: env.orchestratorToken,
        body: { status: 'archived_invalid' },
      },
    );
    assert.equal(badStatus.status, 400);

    const parkRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicAId}/status`,
      {
        method: 'PATCH',
        token: env.orchestratorToken,
        body: { status: 'parked', change_summary: '排期下个迭代' },
      },
    );
    assert.equal(parkRes.status, 200);
    assert.equal(parkRes.data.status, 'parked');
    assert.equal(parkRes.data.version, 2);

    // 8. One-Click Convert to Ticket (pre-filled, writes linked_task_keys, status=ticketed, blocks duplicate & blocks delete!)
    const convRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicBId}/convert-ticket`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { priority: 1 },
      },
    );
    assert.equal(convRes.status, 201);
    assert.ok(convRes.data.task.key.startsWith('ALP-'));
    assert.equal(convRes.data.task.type, 'bug');
    assert.equal(convRes.data.task_url, `/tasks/${convRes.data.task.key}`);
    assert.ok(convRes.data.task.description.includes(excerptBug));
    assert.equal(convRes.data.topic.status, 'ticketed');
    assert.deepEqual(convRes.data.topic.linked_task_keys, [convRes.data.task.key]);
    assert.deepEqual(convRes.data.topic.linked_task_urls, [`/tasks/${convRes.data.task.key}`]);

    // Duplicate convert-ticket without force_new -> 409 TOPIC_ALREADY_TICKETED
    const dupConv = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicBId}/convert-ticket`,
      { method: 'POST', token: env.orchestratorToken, body: {} },
    );
    assert.equal(dupConv.status, 409);
    assert.equal(dupConv.data.error, 'TOPIC_ALREADY_TICKETED');

    // Deleting a ticketed topic MUST be refused even for admin!
    const delProtected = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicBId}`,
      { method: 'DELETE', token: env.adminToken },
    );
    assert.equal(delProtected.status, 409);
    assert.equal(delProtected.data.error, 'TOPIC_TICKETED_PROTECTED');

    // Even if status is changed to resolved, non-empty linked_task_keys STILL protects against deletion!
    await req(env.instance, `/api/projects/alpha/conversations/topics/${topicBId}/status`, {
      method: 'PATCH',
      token: env.adminToken,
      body: { status: 'resolved' },
    });
    const delStillProtected = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicBId}`,
      { method: 'DELETE', token: env.adminToken },
    );
    assert.equal(delStillProtected.status, 409);
    assert.equal(delStillProtected.data.error, 'TOPIC_TICKETED_PROTECTED');

    // 9. One-Click Promote to Project Knowledge Base Candidate (knowledge_proposals)
    const decisionTopicRes = await req(env.instance, '/api/projects/alpha/conversations/topics', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        category: 'decision',
        title: '项目对话隔离红线',
        summary: '所有项目对话必须按 project_id 严格隔离，严禁进入全局快照。',
        message_links: [
          { message_id: 'msg-004', excerpt: '所有项目对话必须按 project_id 严格隔离' },
        ],
      },
    });
    assert.equal(decisionTopicRes.status, 201);
    const decisionTopicId = decisionTopicRes.data.topic.id;

    const promoteRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${decisionTopicId}/promote-knowledge`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { target_slug: 'conv-isolation-redline', kind: 'redline' },
      },
    );
    assert.equal(promoteRes.status, 201);
    assert.equal(promoteRes.data.proposal.target_slug, 'conv-isolation-redline');
    assert.equal(promoteRes.data.proposal.status, 'pending');
    assert.equal(
      promoteRes.data.topic.linked_knowledge_proposal_id,
      promoteRes.data.proposal.id,
    );

    // Verify proposal actually landed in knowledge_proposals
    const propsList = await req(env.instance, '/api/projects/alpha/knowledge/proposals', {
      token: env.orchestratorToken,
    });
    assert.equal(propsList.status, 200);
    assert.ok(propsList.data.proposals.some((p: any) => p.id === promoteRes.data.proposal.id));

    // Un-ticketed topic can be deleted cleanly by admin/orchestrator
    const delUnTicketed = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicAId}`,
      { method: 'DELETE', token: env.adminToken },
    );
    assert.equal(delUnTicketed.status, 200);
    assert.equal(delUnTicketed.data.deleted, true);
  });

  it('AC-3 & AC-5 Neg#2: strict cross-project isolation (403/404) & get_project_snapshot zero-bloat invariant', async () => {
    // Capture get_project_snapshot BEFORE adding more conversation data to beta
    const snapBeforeRest = await req(env.instance, '/api/projects/beta/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapBeforeRest.status, 200);
    const snapBeforeMcp = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'get_project_snapshot',
      { project_id: 'beta' },
    );
    assert.equal(snapBeforeMcp.isError, false);

    // Create a topic in beta
    const betaTopicRes = await req(env.instance, '/api/projects/beta/conversations/topics', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        category: 'ops',
        title: 'Beta 支付网关超时排查',
        summary: 'Beta 专属告警排查记录，绝对不可泄露到 Alpha 或快照。',
        message_links: [{ message_id: 'msg-002', excerpt: '支付网关超时告警排查' }],
      },
    });
    assert.equal(betaTopicRes.status, 201);
    const betaTopicId = betaTopicRes.data.topic.id;

    // 1. Project-scoped token (alpha-only) accessing beta -> 403 PROJECT_SCOPE_DENIED
    for (const p of [
      '/api/projects/beta/conversations/search?q=Beta',
      '/api/projects/beta/conversations/topics',
      `/api/projects/beta/conversations/topics/${betaTopicId}`,
      '/api/projects/beta/conversations/status',
    ]) {
      const r = await req(env.instance, p, { token: env.alphaOnlyOrchestratorToken });
      assert.equal(r.status, 403, `Expected 403 for alpha-only token on ${p}`);
      assert.equal(r.data.error, 'PROJECT_SCOPE_DENIED');
    }

    // 2. Admin querying alpha URL with beta's topicId -> 404 (no cross-project leakage!)
    const crossGet = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${betaTopicId}`,
      { token: env.adminToken },
    );
    assert.equal(crossGet.status, 404);

    // 3. Searching alpha for Beta's keyword returns 0 hits
    const alphaSearchBeta = await req(
      env.instance,
      `/api/projects/alpha/conversations/search?q=${encodeURIComponent('支付网关')}`,
      { token: env.adminToken },
    );
    assert.equal(alphaSearchBeta.status, 200);
    assert.equal(alphaSearchBeta.data.topics.length, 0);
    assert.equal(alphaSearchBeta.data.message_hits.length, 0);

    // 4. Linking a beta message UUID into an alpha topic -> 404
    const betaMsgs = await req(env.instance, '/api/projects/beta/conversations/messages', {
      token: env.adminToken,
    });
    const betaMsgUuid = betaMsgs.data.messages[0].id;
    const crossLink = await req(env.instance, '/api/projects/alpha/conversations/topics', {
      method: 'POST',
      token: env.adminToken,
      body: {
        category: 'discussion',
        title: '跨项目越权挂载测试',
        summary: '尝试把 beta 消息挂到 alpha 议题',
        message_links: [{ message_id: betaMsgUuid, excerpt: '越权摘录' }],
      },
    });
    assert.equal(crossLink.status, 404);

    // 5. get_project_snapshot payload MUST remain 100% unchanged (zero conversation keys/content)
    const snapAfterRest = await req(env.instance, '/api/projects/beta/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapAfterRest.status, 200);
    const snapAfterMcp = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'get_project_snapshot',
      { project_id: 'beta' },
    );
    assert.equal(snapAfterMcp.isError, false);

    // Ignore generated_at timestamps if any, compare keys and serialized content
    assert.deepEqual(Object.keys(snapAfterRest.data).sort(), Object.keys(snapBeforeRest.data).sort());
    assert.deepEqual(Object.keys(snapAfterMcp.parsed).sort(), Object.keys(snapBeforeMcp.parsed).sort());
    assert.ok(!JSON.stringify(snapAfterRest.data).includes('支付网关'));
    assert.ok(!JSON.stringify(snapAfterMcp.parsed).includes('支付网关'));
    assert.equal((snapAfterRest.data as any).conversations, undefined);
    assert.equal((snapAfterRest.data as any).conversation_topics, undefined);
  });

  it('AC-3 & AC-5 Neg#3: assertNoSecrets 422 hard gate + Bearer/password zero-plaintext SQLite guarantee', async () => {
    const skSecret = 'sk-proj-TestLeakSecretKey1234567890ABCDEF';
    const apmSecret = 'apm_0123456789abcdef0123456789abcdef0123456789abcdef';
    const dbUriSecret = 'postgres://admin:UltraSecretPass99@db.internal:5432/prod';

    // 1. High-risk secret patterns blocked with 422 SECRET_LEAK_DETECTED across ingest & topic upsert
    for (const [idx, secret] of [skSecret, apmSecret, dbUriSecret].entries()) {
      const leakIngest = await req(env.instance, '/api/projects/alpha/conversations/messages', {
        method: 'POST',
        token: env.workerToken,
        body: {
          messages: [
            {
              external_msg_id: `secret-msg-${idx}`,
              source: 'group',
              sender: 'User',
              content: `调试时不小心贴了密钥 ${secret}`,
            },
          ],
        },
      });
      assert.equal(leakIngest.status, 422);
      assert.equal(leakIngest.data.error, 'SECRET_LEAK_DETECTED');

      const leakTopic = await req(env.instance, '/api/projects/alpha/conversations/topics', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          category: 'ops',
          title: '泄露测试',
          summary: `不要落库 ${secret}`,
        },
      });
      assert.equal(leakTopic.status, 422);
      assert.equal(leakTopic.data.error, 'SECRET_LEAK_DETECTED');
    }

    // 2. Bearer tokens & password=... are strictly redacted BEFORE DB write & FTS indexing
    const rawBearer = 'eyJhbGciOiJIUzI1NiJ9.SuperSecretBearerPayload123';
    const rawStandaloneBearer = 'StandaloneSecretToken987654321';
    const rawPassword = 'MyPlainDatabasePassword888';

    const redactedIngest = await req(env.instance, '/api/projects/alpha/conversations/messages', {
      method: 'POST',
      token: env.workerToken,
      body: {
        messages: [
          {
            external_msg_id: 'redacted-msg-1',
            source: 'manual',
            sender: 'Ops',
            content: `curl -H "Authorization: Bearer ${rawBearer}" 或 Bearer ${rawStandaloneBearer} 且 password=${rawPassword}`,
          },
        ],
      },
    });
    assert.equal(redactedIngest.status, 201);
    const savedMsg = redactedIngest.data.messages[0];
    assert.ok(savedMsg.redaction_reasons.includes('sensitive_kv_redacted'));
    assert.ok(!savedMsg.content.includes(rawBearer));
    assert.ok(!savedMsg.content.includes(rawStandaloneBearer));
    assert.ok(!savedMsg.content.includes(rawPassword));

    // Direct raw SQLite verification across all conversation tables & FTS tables -> ZERO plaintext secrets!
    const allTables = [
      'SELECT content AS txt FROM conversation_messages',
      'SELECT summary AS txt FROM conversation_topics',
      'SELECT excerpt AS txt FROM conversation_topic_messages',
      'SELECT summary AS txt FROM conversation_topic_revisions',
      'SELECT content AS txt FROM conversation_messages_fts',
      'SELECT summary AS txt FROM conversation_topics_fts',
    ];
    const forbiddenPlaintexts = [
      skSecret,
      apmSecret,
      'UltraSecretPass99',
      rawBearer,
      rawStandaloneBearer,
      rawPassword,
    ];
    for (const sql of allTables) {
      const rows = env.instance.db.prepare(sql).all() as Array<{ txt: string }>;
      const joined = rows.map((r) => String(r.txt ?? '')).join('\n');
      for (const secret of forbiddenPlaintexts) {
        assert.ok(
          !joined.includes(secret),
          `Plaintext secret "${secret}" MUST NOT exist in query "${sql}"`,
        );
      }
    }
  });

  it('AC-3: full 4-role RBAC matrix (admin, orchestrator, worker, member) across REST & 3 MCP tools', async () => {
    // Seed a topic as admin so we have a valid target ID
    const seedRes = await req(env.instance, '/api/projects/alpha/conversations/topics', {
      method: 'POST',
      token: env.adminToken,
      body: {
        category: 'question',
        title: 'RBAC 测试议题',
        summary: '验证四角色权限边界。',
      },
    });
    assert.equal(seedRes.status, 201);
    const topicId = seedRes.data.topic.id;

    // --- WORKER ---
    // Allowed: ingest + read-only search/list/detail/status
    const wIngest = await req(env.instance, '/api/projects/alpha/conversations/messages', {
      method: 'POST',
      token: env.workerToken,
      body: {
        messages: [
          {
            external_msg_id: 'rbac-worker-msg',
            source: 'manual',
            sender: 'Worker',
            content: 'Worker 幂等追加测试消息',
          },
        ],
      },
    });
    assert.equal(wIngest.status, 201);

    assert.equal(
      (await req(env.instance, '/api/projects/alpha/conversations/search?q=RBAC', { token: env.workerToken })).status,
      200,
    );
    assert.equal(
      (await req(env.instance, `/api/projects/alpha/conversations/topics/${topicId}`, { token: env.workerToken })).status,
      200,
    );

    // Forbidden (403) for worker: create/merge/update/status/delete/convert-ticket/promote-knowledge
    const workerForbiddenCalls: Array<{ method: string; path: string; body?: unknown }> = [
      {
        method: 'POST',
        path: '/api/projects/alpha/conversations/topics',
        body: { category: 'discussion', title: 'Forbidden', summary: 'Nope' },
      },
      {
        method: 'PATCH',
        path: `/api/projects/alpha/conversations/topics/${topicId}`,
        body: { summary: 'Nope' },
      },
      {
        method: 'POST',
        path: `/api/projects/alpha/conversations/topics/${topicId}/merge`,
        body: { summary: 'Nope' },
      },
      {
        method: 'PATCH',
        path: `/api/projects/alpha/conversations/topics/${topicId}/status`,
        body: { status: 'resolved' },
      },
      {
        method: 'DELETE',
        path: `/api/projects/alpha/conversations/topics/${topicId}`,
      },
      {
        method: 'POST',
        path: `/api/projects/alpha/conversations/topics/${topicId}/convert-ticket`,
        body: {},
      },
      {
        method: 'POST',
        path: `/api/projects/alpha/conversations/topics/${topicId}/promote-knowledge`,
        body: {},
      },
    ];
    for (const call of workerForbiddenCalls) {
      const r = await req(env.instance, call.path, {
        method: call.method,
        token: env.workerToken,
        body: call.body,
      });
      assert.equal(r.status, 403, `Worker must get 403 on ${call.method} ${call.path}`);
    }

    // --- MEMBER ---
    // Allowed: read-only GETs
    assert.equal(
      (await req(env.instance, '/api/projects/alpha/conversations/status', { cookie: env.memberCookie })).status,
      200,
    );
    assert.equal(
      (await req(env.instance, '/api/projects/alpha/conversations/topics', { cookie: env.memberCookie })).status,
      200,
    );
    assert.equal(
      (await req(env.instance, '/api/projects/alpha/conversations/search?q=RBAC', { cookie: env.memberCookie })).status,
      200,
    );
    assert.equal(
      (await req(env.instance, `/api/projects/alpha/conversations/topics/${topicId}`, { cookie: env.memberCookie })).status,
      200,
    );

    // Forbidden (403) for member: ingest AND all topic mutations
    const mIngest = await req(env.instance, '/api/projects/alpha/conversations/messages', {
      method: 'POST',
      cookie: env.memberCookie,
      body: {
        messages: [
          {
            external_msg_id: 'rbac-member-msg',
            source: 'manual',
            sender: 'Member',
            content: 'Member 不允许写入',
          },
        ],
      },
    });
    assert.equal(mIngest.status, 403);

    for (const call of workerForbiddenCalls) {
      const r = await req(env.instance, call.path, {
        method: call.method,
        cookie: env.memberCookie,
        body: call.body,
      });
      assert.equal(r.status, 403, `Member must get 403 on ${call.method} ${call.path}`);
    }

    // --- MCP TOOLS (3) ---
    // 1. search_project_conversations (Hop 1, worker & orchestrator allowed)
    const mcpSearchW = await mcpCall(
      env.instance,
      env.workerToken,
      'search_project_conversations',
      { project_id: 'alpha', query: '黑框' },
    );
    assert.equal(mcpSearchW.isError, false);
    assert.ok(mcpSearchW.parsed.topics.length >= 1);
    assert.equal(mcpSearchW.parsed.topics[0].messages, undefined);

    // 2. get_conversation_topic (Hop 2, worker & orchestrator allowed)
    const mcpGetW = await mcpCall(env.instance, env.workerToken, 'get_conversation_topic', {
      project_id: 'alpha',
      topic_id: topicId,
    });
    assert.equal(mcpGetW.isError, false);
    assert.equal(mcpGetW.parsed.id, topicId);
    assert.ok(Array.isArray(mcpGetW.parsed.revisions));

    // 3. upsert_conversation_topic: worker -> 403 FORBIDDEN, orchestrator -> succeeds & merges
    const mcpUpsertW = await mcpCall(env.instance, env.workerToken, 'upsert_conversation_topic', {
      project_id: 'alpha',
      topic_id: topicId,
      mode: 'append',
      summary: 'Worker 试图篡改议题',
    });
    assert.equal(mcpUpsertW.isError, true);
    assert.equal(mcpUpsertW.parsed.status, 403);
    assert.equal(mcpUpsertW.parsed.error, 'FORBIDDEN');

    const mcpUpsertO = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'upsert_conversation_topic',
      {
        project_id: 'alpha',
        topic_id: topicId,
        mode: 'merge',
        summary: 'Orchestrator 通过 MCP 增量合并了新结论。',
        message_links: [{ message_id: 'rbac-worker-msg', excerpt: 'Worker 幂等追加测试消息' }],
      },
    );
    assert.equal(mcpUpsertO.isError, false);
    assert.equal(mcpUpsertO.parsed.created, false);
    assert.equal(mcpUpsertO.parsed.topic.version, 2);
    assert.equal(mcpUpsertO.parsed.topic.messages.length, 1);
  });

  it('AC-4: zero-dependency archive-chat.mjs CLI (--help, --dry-run, ingest with processed_cursor, secret failure safety, search, status)', async () => {
    // Start real HTTP listener on ephemeral port 0
    const server = serve({
      fetch: env.instance.app.fetch,
      hostname: '127.0.0.1',
      port: 0,
    });
    await new Promise<void>((resolve) => {
      server.once('listening', () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm46-cli-'));
    const jsonlPath = path.join(cliDir, 'group-chat.jsonl');
    const cursorFile = path.join(cliDir, 'cursors.json');

    try {
      // 1. --help
      const helpRes = await runCli(['--help']);
      assert.equal(helpRes.code, 0);
      assert.ok(helpRes.stdout.includes('ingest'));
      assert.ok(helpRes.stdout.includes('processed_cursor'));

      // Prepare initial 3 messages
      const initialLines = [
        JSON.stringify({
          external_msg_id: 'cli-msg-1',
          sender: 'Alice',
          content: '第一条：登录页黑框闪退怎么复现？',
          sent_at: '2026-12-30T02:00:00.000Z',
        }),
        JSON.stringify({
          external_msg_id: 'cli-msg-2',
          sender: 'Bob',
          content: '第二条：点击切换账号后再返回就触发黑框',
          sent_at: '2026-12-30T02:01:00.000Z',
        }),
        JSON.stringify({
          external_msg_id: 'cli-msg-3',
          sender: 'Alice',
          content: '第三条：收到，稍后整理到议题里',
          sent_at: '2026-12-30T02:02:00.000Z',
        }),
      ];
      fs.writeFileSync(jsonlPath, `${initialLines.join('\n')}\n`, 'utf8');

      // 2. --dry-run (no server write, no cursor file written)
      const dryRes = await runCli([
        'ingest',
        '-p',
        'beta',
        '-i',
        jsonlPath,
        '--source',
        'group',
        '--cursor-file',
        cursorFile,
        '--url',
        baseUrl,
        '--token',
        env.workerToken,
        '--dry-run',
        '--json',
      ]);
      assert.equal(dryRes.code, 0, dryRes.stderr);
      const dryJson = JSON.parse(dryRes.stdout);
      assert.equal(dryJson.dry_run, true);
      assert.equal(dryJson.would_ingest, 3);
      assert.equal(dryJson.next_processed_cursor, 'cli-msg-3');
      assert.equal(fs.existsSync(cursorFile), false, '--dry-run must not write cursor file');

      // 3. Real ingest #1 -> inserts 3 messages and writes processed_cursor=cli-msg-3
      const ing1 = await runCli([
        'ingest',
        '-p',
        'beta',
        '-i',
        jsonlPath,
        '--source',
        'group',
        '--cursor-file',
        cursorFile,
        '--url',
        baseUrl,
        '--token',
        env.workerToken,
        '--json',
      ]);
      assert.equal(ing1.code, 0, ing1.stderr);
      const ing1Json = JSON.parse(ing1.stdout);
      assert.equal(ing1Json.inserted_count, 3);
      assert.equal(ing1Json.cursor_skipped, 0);
      assert.equal(ing1Json.processed_cursor, 'cli-msg-3');
      assert.equal(fs.existsSync(cursorFile), true);

      // 4. Append 2 new messages & re-run ingest -> skips first 3 via processed_cursor, uploads only 2!
      const appendedLines = [
        ...initialLines,
        JSON.stringify({
          external_msg_id: 'cli-msg-4',
          sender: 'Carol',
          content: '第四条：新增导出功能需求已确认',
          sent_at: '2026-12-30T02:03:00.000Z',
        }),
        JSON.stringify({
          external_msg_id: 'cli-msg-5',
          sender: 'Dave',
          content: '第五条：好的，我来跟进测试验证',
          sent_at: '2026-12-30T02:04:00.000Z',
        }),
      ];
      fs.writeFileSync(jsonlPath, `${appendedLines.join('\n')}\n`, 'utf8');

      const ing2 = await runCli([
        'ingest',
        '-p',
        'beta',
        '-i',
        jsonlPath,
        '--source',
        'group',
        '--cursor-file',
        cursorFile,
        '--url',
        baseUrl,
        '--token',
        env.workerToken,
        '--json',
      ]);
      assert.equal(ing2.code, 0, ing2.stderr);
      const ing2Json = JSON.parse(ing2.stdout);
      assert.equal(ing2Json.total_input, 5);
      assert.equal(ing2Json.cursor_skipped, 3);
      assert.equal(ing2Json.uploaded, 2);
      assert.equal(ing2Json.inserted_count, 2);
      assert.equal(ing2Json.processed_cursor, 'cli-msg-5');

      // 5. Re-run with no new messages -> 0 uploaded
      const ing3 = await runCli([
        'ingest',
        '-p',
        'beta',
        '-i',
        jsonlPath,
        '--source',
        'group',
        '--cursor-file',
        cursorFile,
        '--url',
        baseUrl,
        '--token',
        env.workerToken,
        '--json',
      ]);
      assert.equal(ing3.code, 0, ing3.stderr);
      const ing3Json = JSON.parse(ing3.stdout);
      assert.equal(ing3Json.cursor_skipped, 5);
      assert.equal(ing3Json.uploaded, 0);

      // 6. Secret-bearing message fails with exit 1 & does NOT advance cursor!
      const badJsonlPath = path.join(cliDir, 'secret-chat.jsonl');
      fs.writeFileSync(
        badJsonlPath,
        `${JSON.stringify({
          external_msg_id: 'cli-secret-1',
          sender: 'Leak',
          content: '测试密钥 sk-proj-CliSecretLeak1234567890ABCDEF',
        })}\n`,
        'utf8',
      );
      const badIng = await runCli([
        'ingest',
        '-p',
        'beta',
        '-i',
        badJsonlPath,
        '--source',
        'group',
        '--cursor-file',
        cursorFile,
        '--url',
        baseUrl,
        '--token',
        env.workerToken,
        '--json',
      ]);
      assert.equal(badIng.code, 1);
      const badJson = JSON.parse(badIng.stdout);
      assert.equal(badJson.error, 'SECRET_LEAK_DETECTED');
      assert.equal(badJson.processed_cursor, null);

      // 7. CLI search (Chinese short word)
      const searchRes = await runCli([
        'search',
        '-p',
        'beta',
        '黑框',
        '--url',
        baseUrl,
        '--token',
        env.workerToken,
        '--json',
      ]);
      assert.equal(searchRes.code, 0, searchRes.stderr);
      const searchJson = JSON.parse(searchRes.stdout);
      assert.equal(searchJson.ok, true);
      assert.ok(searchJson.message_hits.length >= 2);

      // 8. CLI status (shows server counts + local processed_cursor)
      const statusRes = await runCli([
        'status',
        '-p',
        'beta',
        '--cursor-file',
        cursorFile,
        '--url',
        baseUrl,
        '--token',
        env.workerToken,
        '--json',
      ]);
      assert.equal(statusRes.code, 0, statusRes.stderr);
      const statusJson = JSON.parse(statusRes.stdout);
      assert.equal(statusJson.ok, true);
      assert.equal(statusJson.project_id, 'beta');
      assert.ok(statusJson.total_messages >= 6);
      assert.equal(statusJson.local_cursors.length, 1);
      assert.equal(statusJson.local_cursors[0].processed_cursor, 'cli-msg-5');
    } finally {
      server.close();
      fs.rmSync(cliDir, { recursive: true, force: true });
    }
  });
});
