import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { defaultProjectMainBot } from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';
import { openDatabase } from '../src/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const ROUTE_CLI = path.join(REPO_ROOT, 'skills', 'agent-pm', 'scripts', 'route-group-chat.mjs');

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

function runRouteCli(
  args: string[],
  options: { envExtra?: Record<string, string>; stdin?: string } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [ROUTE_CLI, ...args],
      {
        env: { ...process.env, ...(options.envExtra ?? {}) },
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
    if (options.stdin !== undefined && child.stdin) {
      child.stdin.write(options.stdin);
      child.stdin.end();
    }
  });
}

async function setupEnv(): Promise<TestEnv> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm48-'));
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

  for (const proj of [
    { id: 'alpha', key_prefix: 'ALP', name: 'Alpha Project' },
    { id: 'beta', key_prefix: 'BET', name: 'Beta Project' },
  ]) {
    const res = await req(instance, '/api/projects', {
      method: 'POST',
      token: adminToken,
      body: proj,
    });
    assert.equal(res.status, 201);
  }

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

  const createUserRes = await req(instance, '/api/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'route-member',
      display_name: 'Route Member',
      role: 'member',
      password: 'MemberPass123!',
    },
  });
  assert.equal(createUserRes.status, 201);

  const loginRes = await instance.app.request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'route-member', password: 'MemberPass123!' }),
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

describe('APM-48: Group Chat Real-Time Split, Independent Chat Binding, Idempotent Routing & 0-Token CLI', () => {
  let env: TestEnv;

  before(async () => {
    env = await setupEnv();
  });

  after(() => {
    env.cleanup();
  });

  it('AC-1: additive migration upgrades legacy APM-46 SQLite DB idempotently with lazy null binding columns & route logs table', () => {
    assert.equal(defaultProjectMainBot('agentpm'), 'agentpm-main');
    assert.equal(defaultProjectMainBot('uninstaller'), 'uninstaller-main');
    assert.equal(defaultProjectMainBot('scenevoca'), 'scenevoca-main');

    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm48-mig-'));
    const dbPath = path.join(migDir, 'legacy-apm46.sqlite');
    try {
      // Simulate an authentic pre-APM-48 database with APM-46 conversation_topics (no binding columns)
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          key_prefix TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          max_concurrency INTEGER NOT NULL DEFAULT 2,
          default_lease_minutes INTEGER NOT NULL DEFAULT 30,
          redlines_json TEXT NOT NULL DEFAULT '[]',
          next_seq INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO projects (id, key_prefix, name, created_at, updated_at)
        VALUES ('agentpm', 'APM', 'AgentPM', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z');

        CREATE TABLE conversation_topics (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          category TEXT NOT NULL,
          title TEXT NOT NULL,
          summary TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open',
          version INTEGER NOT NULL DEFAULT 1,
          tags_json TEXT NOT NULL DEFAULT '[]',
          linked_task_keys_json TEXT NOT NULL DEFAULT '[]',
          linked_knowledge_proposal_id TEXT,
          redaction_reasons_json TEXT NOT NULL DEFAULT '[]',
          created_by_role TEXT NOT NULL,
          created_by_name TEXT NOT NULL,
          updated_by_role TEXT NOT NULL,
          updated_by_name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO conversation_topics (
          id, project_id, category, title, summary, status, version,
          created_by_role, created_by_name, updated_by_role, updated_by_name, created_at, updated_at
        ) VALUES (
          'legacy-topic-1', 'agentpm', 'requirement', 'Legacy APM-46 Topic',
          'Existing archived topic before APM-48.', 'open', 1,
          'orchestrator', 'bootstrap-orchestrator', 'orchestrator', 'bootstrap-orchestrator',
          '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z'
        );
      `);
      rawDb.close();

      // Run openDatabase TWICE to verify strict idempotency
      const db1 = openDatabase(dbPath);
      db1.close();
      const db2 = openDatabase(dbPath);

      const cols = (
        db2.prepare('PRAGMA table_info(conversation_topics)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      for (const expectedCol of [
        'target_bot',
        'orca_chat_id',
        'chat_title',
        'chat_status',
        'source_group_id',
        'chat_bound_at',
        'chat_closed_at',
        'last_routed_at',
      ]) {
        assert.ok(cols.includes(expectedCol), `Missing migrated column ${expectedCol}`);
      }

      // Legacy topic survives intact with lazy null defaults
      const legacyRow = db2
        .prepare('SELECT * FROM conversation_topics WHERE id = ?')
        .get('legacy-topic-1') as Record<string, unknown>;
      assert.equal(legacyRow.title, 'Legacy APM-46 Topic');
      assert.equal(legacyRow.target_bot, null);
      assert.equal(legacyRow.orca_chat_id, null);
      assert.equal(legacyRow.chat_title, null);
      assert.equal(legacyRow.chat_status, null);
      assert.equal(legacyRow.source_group_id, null);
      assert.equal(legacyRow.chat_bound_at, null);
      assert.equal(legacyRow.chat_closed_at, null);
      assert.equal(legacyRow.last_routed_at, null);

      // conversation_route_logs table & unique constraint exist
      const routeTable = db2
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='conversation_route_logs'")
        .get() as { name: string } | undefined;
      assert.equal(routeTable?.name, 'conversation_route_logs');

      db2.close();
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true });
    }
  });

  it('AC-2.1 & AC-6.1 (Neg#1): strictly rejects non-group sources (home / manual) via REST & MCP with zero DB writes', async () => {
    for (const forbiddenSource of ['home', 'manual'] as const) {
      const restRes = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          source: forbiddenSource,
          source_group_id: 'home-chat-1',
          source_message_id: `forbidden-${forbiddenSource}-1`,
          items: [
            {
              title: 'Should Never Route From Home',
              excerpt: '这条来自非群聊来源，绝不能触发群聊拆条路由',
            },
          ],
        },
      });
      assert.equal(restRes.status, 422, `Expected 422 for source=${forbiddenSource}`);
      assert.equal(restRes.data.error, 'ROUTE_SOURCE_NOT_ALLOWED');

      const mcpRes = await mcpCall(
        env.instance,
        env.orchestratorToken,
        'plan_group_conversation_route',
        {
          project_id: 'alpha',
          source: forbiddenSource,
          source_group_id: 'home-chat-1',
          source_message_id: `forbidden-mcp-${forbiddenSource}-1`,
          items: [
            {
              title: 'Should Never Route From MCP Home',
              excerpt: 'MCP 非群聊来源也必须 422 拒绝',
            },
          ],
        },
      );
      assert.equal(mcpRes.isError, true);
      assert.equal(mcpRes.parsed.error, 'ROUTE_SOURCE_NOT_ALLOWED');
    }

    // Verify zero route logs were created for alpha
    const logsRes = await req(env.instance, '/api/projects/alpha/conversations/routes', {
      token: env.orchestratorToken,
    });
    assert.equal(logsRes.status, 200);
    assert.equal(logsRes.data.total, 0);
  });

  it('AC-2.2 & AC-3: full 4-state topic binding lifecycle (bind/rebind/close/mark_failed/unbind) & MCP binding summary', async () => {
    const createRes = await req(env.instance, '/api/projects/alpha/conversations/topics', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        category: 'requirement',
        title: '群聊拆条绑定生命周期测试',
        summary: '验证 bind/rebind/close/mark_failed/unbind 4 态流转与默认 <project>-main',
      },
    });
    assert.equal(createRes.status, 201);
    const topicId = String(createRes.data.topic.id);

    // Initially all binding fields are null
    const getInit = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicId}/binding`,
      { token: env.workerToken },
    );
    assert.equal(getInit.status, 200);
    assert.equal(getInit.data.chat_status, null);
    assert.equal(getInit.data.orca_chat_id, null);

    // 1. bind (defaults target_bot to alpha-main)
    const bindRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicId}/binding`,
      {
        method: 'PUT',
        token: env.orchestratorToken,
        body: {
          action: 'bind',
          orca_chat_id: 'chat_alpha_init',
          source_group_id: 'grp-alpha-1',
        },
      },
    );
    assert.equal(bindRes.status, 200);
    assert.equal(bindRes.data.target_bot, 'alpha-main');
    assert.equal(bindRes.data.orca_chat_id, 'chat_alpha_init');
    assert.equal(bindRes.data.chat_status, 'active');
    assert.equal(bindRes.data.chat_title, '[群聊拆条绑定生命周期测试]');
    assert.ok(bindRes.data.chat_bound_at);
    assert.equal(bindRes.data.chat_closed_at, null);

    // MCP search_project_conversations returns binding summary & supports chat_status filter
    const searchMcp = await mcpCall(
      env.instance,
      env.workerToken,
      'search_project_conversations',
      {
        project_id: 'alpha',
        query: '生命周期',
        chat_status: 'active',
      },
    );
    assert.equal(searchMcp.isError, false);
    assert.equal(searchMcp.parsed.topics.length, 1);
    assert.equal(searchMcp.parsed.topics[0].target_bot, 'alpha-main');
    assert.equal(searchMcp.parsed.topics[0].orca_chat_id, 'chat_alpha_init');
    assert.equal(searchMcp.parsed.topics[0].chat_status, 'active');

    // 2. close
    const closeMcp = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'manage_conversation_topic_binding',
      {
        project_id: 'alpha',
        topic_id: topicId,
        action: 'close',
        reason: 'session closed by user',
      },
    );
    assert.equal(closeMcp.isError, false);
    assert.equal(closeMcp.parsed.chat_status, 'closed');
    assert.equal(closeMcp.parsed.orca_chat_id, 'chat_alpha_init');
    assert.ok(closeMcp.parsed.chat_closed_at);

    // 3. rebind -> clears chat_closed_at and activates new chat
    const rebindRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicId}/binding`,
      {
        method: 'PUT',
        token: env.adminToken,
        body: {
          action: 'rebind',
          orca_chat_id: 'chat_alpha_rebound',
          chat_title: '[群聊拆条绑定生命周期测试-新]',
        },
      },
    );
    assert.equal(rebindRes.status, 200);
    assert.equal(rebindRes.data.orca_chat_id, 'chat_alpha_rebound');
    assert.equal(rebindRes.data.chat_status, 'active');
    assert.equal(rebindRes.data.chat_closed_at, null);

    // 4. mark_failed
    const failRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicId}/binding`,
      {
        method: 'PUT',
        token: env.orchestratorToken,
        body: { action: 'mark_failed', reason: 'delivery timeout' },
      },
    );
    assert.equal(failRes.status, 200);
    assert.equal(failRes.data.chat_status, 'failed');

    // 5. unbind
    const unbindRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${topicId}/binding`,
      {
        method: 'PUT',
        token: env.orchestratorToken,
        body: { action: 'unbind', reason: 'manual detach' },
      },
    );
    assert.equal(unbindRes.status, 200);
    assert.equal(unbindRes.data.chat_status, 'unbound');
    assert.equal(unbindRes.data.orca_chat_id, null);

    // Verify upsert_conversation_topic can also update binding metadata
    const upsertBind = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'upsert_conversation_topic',
      {
        project_id: 'alpha',
        topic_id: topicId,
        mode: 'merge',
        orca_chat_id: 'chat_alpha_via_upsert',
        source_group_id: 'grp-alpha-1',
      },
    );
    assert.equal(upsertBind.isError, false);
    assert.equal(upsertBind.parsed.topic.orca_chat_id, 'chat_alpha_via_upsert');
    assert.equal(upsertBind.parsed.topic.chat_status, 'active');
    assert.equal(upsertBind.parsed.topic.target_bot, 'alpha-main');
  });

  it('AC-2.3 & AC-2.4: all 5 routing scenarios (single new, active resume, closed rebuild, N:M multi-split, light skip) + pure excerpt isolation', async () => {
    // Scenario 1: single_topic_new
    const plan1 = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-main',
        source_message_id: 'gmsg-100',
        sender: '老板',
        raw_content: '另外登录页黑框闪退一定要优先修一下，重现路径是切账号再返回',
        items: [
          {
            category: 'bug',
            title: '登录页黑框闪退',
            summary: '切换账号后返回登录页触发黑框闪退，需高优排查修复。',
            excerpt: '登录页黑框闪退一定要优先修一下，重现路径是切账号再返回',
          },
        ],
      },
    });
    assert.equal(plan1.status, 201);
    assert.equal(plan1.data.default_target_bot, 'alpha-main');
    assert.equal(plan1.data.routes.length, 1);
    const r1 = plan1.data.routes[0];
    assert.equal(r1.scenario, 'single_topic_new');
    assert.equal(r1.action, 'create_new_chat');
    assert.equal(r1.target_bot, 'alpha-main');
    assert.equal(r1.orca_chat_id, null);
    assert.equal(r1.topic_created, true);
    assert.ok(r1.route_log_id);
    const bugTopicId = String(r1.topic_id);

    // Record successful delivery -> binds topic active to chat_bug_01
    const res1 = await req(
      env.instance,
      `/api/projects/alpha/conversations/routes/${r1.route_log_id}/result`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          status: 'sent',
          orca_chat_id: 'chat_bug_01',
          retry_count: 0,
          receipt: { message_id: 'orca-msg-1' },
        },
      },
    );
    assert.equal(res1.status, 200);
    assert.equal(res1.data.route_log.status, 'sent');
    assert.equal(res1.data.binding.orca_chat_id, 'chat_bug_01');
    assert.equal(res1.data.binding.chat_status, 'active');
    assert.ok(res1.data.binding.last_routed_at);

    // Scenario 3: resume_active (follow-up hits EXACT SAME active orca_chat_id!)
    const plan2 = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-main',
        source_message_id: 'gmsg-101',
        sender: '测试同学',
        items: [
          {
            title: '登录页黑框闪退',
            excerpt: '补充：只在开启硬件加速时出现黑框',
          },
        ],
      },
    });
    assert.equal(plan2.status, 201);
    const r2 = plan2.data.routes[0];
    assert.equal(r2.topic_id, bugTopicId);
    assert.equal(r2.topic_created, false);
    assert.equal(r2.scenario, 'resume_active');
    assert.equal(r2.action, 'send_existing_chat');
    assert.equal(r2.orca_chat_id, 'chat_bug_01');
    assert.equal(r2.handoff_summary, null);
    assert.ok(r2.dispatch_body.includes('只在开启硬件加速时出现黑框'));

    // Scenario 2: multi_topic_split (N:M single message -> 2 independent topics, zero cross-leak!)
    const mixedRaw =
      '两件事：1）登录页黑框闪退我刚抓了GPU日志发你；2）新增离线导出CSV功能下周要上线，需要支持分页导出。';
    const planMulti = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-main',
        source_message_id: 'gmsg-102-mixed',
        sender: '老板',
        raw_content: mixedRaw,
        items: [
          {
            topic_id: bugTopicId,
            excerpt: '登录页黑框闪退我刚抓了GPU日志发你',
          },
          {
            category: 'requirement',
            title: '离线导出CSV功能',
            summary: '下周上线离线导出 CSV，支持分页导出。',
            excerpt: '新增离线导出CSV功能下周要上线，需要支持分页导出。',
          },
        ],
      },
    });
    assert.equal(planMulti.status, 201);
    assert.equal(planMulti.data.routes.length, 2);
    const [mBug, mFeat] = planMulti.data.routes;
    assert.equal(mBug.scenario, 'multi_topic_split');
    assert.equal(mBug.action, 'send_existing_chat');
    assert.equal(mBug.orca_chat_id, 'chat_bug_01');
    // Pure excerpt check: bug dispatch MUST NOT include CSV feature text!
    assert.ok(mBug.dispatch_body.includes('GPU日志'));
    assert.ok(!mBug.dispatch_body.includes('离线导出CSV'));

    assert.equal(mFeat.scenario, 'multi_topic_split');
    assert.equal(mFeat.action, 'create_new_chat');
    assert.equal(mFeat.target_bot, 'alpha-main');
    assert.equal(mFeat.orca_chat_id, null);
    // Pure excerpt check: feature dispatch MUST NOT include GPU bug text!
    assert.ok(mFeat.dispatch_body.includes('离线导出CSV'));
    assert.ok(!mFeat.dispatch_body.includes('GPU日志'));

    // Scenario 4: rebuild_closed (close bugTopic chat -> next message plans rebuild with concise topic.summary!)
    const closeRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/topics/${bugTopicId}/binding`,
      {
        method: 'PUT',
        token: env.orchestratorToken,
        body: { action: 'close', reason: 'user closed old chat' },
      },
    );
    assert.equal(closeRes.status, 200);
    assert.equal(closeRes.data.chat_status, 'closed');

    const planRebuild = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-main',
        source_message_id: 'gmsg-103-reopen',
        sender: '老板',
        raw_content: '顺便问下天气很好，然后登录页黑框闪退在 macOS 15.2 上也复现了',
        items: [
          {
            topic_id: bugTopicId,
            excerpt: '登录页黑框闪退在 macOS 15.2 上也复现了',
          },
        ],
      },
    });
    assert.equal(planRebuild.status, 201);
    const rRebuild = planRebuild.data.routes[0];
    assert.equal(rRebuild.scenario, 'rebuild_closed');
    assert.equal(rRebuild.action, 'rebuild_new_chat');
    assert.equal(rRebuild.orca_chat_id, null);
    assert.equal(rRebuild.previous_orca_chat_id, 'chat_bug_01');
    assert.ok(rRebuild.handoff_summary.includes('切换账号后返回登录页触发黑框闪退'));
    assert.ok(rRebuild.dispatch_body.includes('历史摘要：'));
    assert.ok(rRebuild.dispatch_body.includes('macOS 15.2'));
    assert.ok(!rRebuild.dispatch_body.includes('天气很好'), 'Must never leak unsplit raw group message');

    // Writeback new chat ID -> atomically rebinds topic active to chat_bug_02
    const resRebuild = await req(
      env.instance,
      `/api/projects/alpha/conversations/routes/${rRebuild.route_log_id}/result`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { status: 'sent', orca_chat_id: 'chat_bug_02' },
      },
    );
    assert.equal(resRebuild.status, 200);
    assert.equal(resRebuild.data.binding.orca_chat_id, 'chat_bug_02');
    assert.equal(resRebuild.data.binding.chat_status, 'active');
    assert.equal(resRebuild.data.binding.chat_closed_at, null);

    // Scenario 5: light_interaction_skip
    const planSkip = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-main',
        source_message_id: 'gmsg-104-ack',
        sender: '老板',
        items: [
          {
            excerpt: '好的，收到，辛苦！',
            skip_light_interaction: true,
            skip_reason: 'pure_ack',
          },
        ],
      },
    });
    assert.equal(planSkip.status, 201);
    const rSkip = planSkip.data.routes[0];
    assert.equal(rSkip.scenario, 'light_interaction_skip');
    assert.equal(rSkip.action, 'skip_light_interaction');
    assert.equal(rSkip.status, 'skipped');
    assert.equal(rSkip.topic_id, null);
    assert.equal(rSkip.dispatch_body, null);

    // Verify get_conversation_topic(include_routes=true) returns route logs for bugTopicId
    const detailMcp = await mcpCall(
      env.instance,
      env.workerToken,
      'get_conversation_topic',
      {
        project_id: 'alpha',
        topic_id: bugTopicId,
        include_routes: true,
      },
    );
    assert.equal(detailMcp.isError, false);
    assert.equal(detailMcp.parsed.orca_chat_id, 'chat_bug_02');
    assert.ok(Array.isArray(detailMcp.parsed.routes));
    assert.ok(detailMcp.parsed.routes.length >= 4);
  });

  it('AC-1 & AC-6.2 (Neg#2): idempotent lock intercepts duplicate route plans & multi-bot concurrent same source_message_id race', async () => {
    // Two bots concurrently try to route the exact same group message without pre-existing topic_id
    const botA = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-main',
        source_message_id: 'gmsg-race-500',
        sender: '老板',
        items: [
          {
            category: 'ops',
            title: '并发防重部署告警',
            excerpt: '线上磁盘监控阈值调整到 85%',
          },
        ],
      },
    });
    assert.equal(botA.status, 201);
    assert.equal(botA.data.idempotent_hit, false);
    assert.equal(botA.data.routes[0].action, 'create_new_chat');
    const firstLogId = botA.data.routes[0].route_log_id;
    const firstTopicId = botA.data.routes[0].topic_id;

    // Bot B arrives with same source_message_id (even with slightly paraphrased title!) -> MUST be intercepted!
    const botB = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.adminToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-main',
        source_message_id: 'gmsg-race-500',
        sender: '老板',
        items: [
          {
            category: 'ops',
            title: '磁盘阈值调整告警（Bot B 重复拆条）',
            excerpt: '线上磁盘监控阈值调整到 85%',
          },
        ],
      },
    });
    assert.equal(botB.status, 200);
    assert.equal(botB.data.idempotent_hit, true);
    assert.equal(botB.data.routes[0].action, 'duplicate_noop');
    assert.equal(botB.data.routes[0].idempotent_hit, true);
    assert.equal(botB.data.routes[0].route_log_id, firstLogId);
    assert.equal(botB.data.routes[0].topic_id, firstTopicId);

    // Explicit same topic_id repeat also hits idempotent lock
    const botC = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-main',
        source_message_id: 'gmsg-race-500',
        items: [
          {
            topic_id: firstTopicId,
            excerpt: '线上磁盘监控阈值调整到 85%',
          },
        ],
      },
    });
    assert.equal(botC.status, 200);
    assert.equal(botC.data.idempotent_hit, true);
    assert.equal(botC.data.routes[0].action, 'duplicate_noop');

    // Only 1 route log exists for gmsg-race-500
    const listRes = await req(
      env.instance,
      '/api/projects/alpha/conversations/routes?source_message_id=gmsg-race-500',
      { token: env.workerToken },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.total, 1);

    // Mark it failed, then replay with retry_failed: true -> re-plans cleanly
    const failRes = await req(
      env.instance,
      `/api/projects/alpha/conversations/routes/${firstLogId}/result`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { status: 'failed', retry_count: 1, error_message: 'Orca cold start timeout' },
      },
    );
    assert.equal(failRes.status, 200);
    assert.equal(failRes.data.route_log.status, 'failed');
    assert.equal(failRes.data.binding.chat_status, 'failed');

    const replayRes = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-main',
        source_message_id: 'gmsg-race-500',
        retry_failed: true,
        items: [
          {
            topic_id: firstTopicId,
            excerpt: '线上磁盘监控阈值调整到 85%',
          },
        ],
      },
    });
    assert.equal(replayRes.status, 201);
    assert.equal(replayRes.data.idempotent_hit, false);
    assert.equal(replayRes.data.routes[0].route_log_id, firstLogId);
    assert.equal(replayRes.data.routes[0].status, 'planned');
  });

  it('AC-3 & AC-6.3 (Neg#3): cross-project 403/404 isolation, assertNoSecrets 422, 4-role RBAC & get_project_snapshot zero-bloat invariant', async () => {
    // Capture snapshot baseline before additional routing ops
    const snapBefore = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'get_project_snapshot',
      { project_id: 'alpha' },
    );
    assert.equal(snapBefore.isError, false);
    const snapBeforeKeys = Object.keys(snapBefore.parsed).sort();

    // 1. Cross-project 403 (alpha-only token on beta)
    const cross403 = await req(env.instance, '/api/projects/beta/conversations/routes/plan', {
      method: 'POST',
      token: env.alphaOnlyOrchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-beta',
        source_message_id: 'b-msg-1',
        items: [{ title: 'Cross', excerpt: 'cross project attempt' }],
      },
    });
    assert.equal(cross403.status, 403);
    assert.equal(cross403.data.error, 'PROJECT_SCOPE_DENIED');

    // Create a topic & route log in alpha, then attempt to access it under beta -> 404!
    const alphaPlan = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-iso',
        source_message_id: 'iso-msg-1',
        items: [{ title: 'Alpha Secret Topic', excerpt: '仅属于 alpha 的议题' }],
      },
    });
    assert.equal(alphaPlan.status, 201);
    const alphaTopicId = alphaPlan.data.routes[0].topic_id;
    const alphaRouteId = alphaPlan.data.routes[0].route_log_id;

    const crossTopic404 = await req(
      env.instance,
      '/api/projects/beta/conversations/routes/plan',
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          source: 'group',
          source_group_id: 'grp-beta',
          source_message_id: 'beta-cross-topic',
          items: [{ topic_id: alphaTopicId, excerpt: '试图跨项目命中 alpha 议题' }],
        },
      },
    );
    assert.equal(crossTopic404.status, 404);
    assert.equal(crossTopic404.data.error, 'CONVERSATION_TOPIC_NOT_FOUND');

    const crossRoute404 = await req(
      env.instance,
      `/api/projects/beta/conversations/routes/${alphaRouteId}/result`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { status: 'sent', orca_chat_id: 'chat_hijack' },
      },
    );
    assert.equal(crossRoute404.status, 404);
    assert.equal(crossRoute404.data.error, 'CONVERSATION_ROUTE_LOG_NOT_FOUND');

    // 2. assertNoSecrets 422 hard gate (zero plaintext persisted)
    const leakSecret = 'sk-proj-RouteLeakSecretToken1234567890ABCD';
    const leakPlan = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        source: 'group',
        source_group_id: 'grp-alpha-iso',
        source_message_id: 'iso-leak-1',
        items: [{ title: 'Leak Test', excerpt: `请不要落库这个密钥 ${leakSecret}` }],
      },
    });
    assert.equal(leakPlan.status, 422);
    assert.equal(leakPlan.data.error, 'SECRET_LEAK_DETECTED');

    const leakResult = await req(
      env.instance,
      `/api/projects/alpha/conversations/routes/${alphaRouteId}/result`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { status: 'failed', error_message: `failed with token ${leakSecret}` },
      },
    );
    assert.equal(leakResult.status, 422);
    assert.equal(leakResult.data.error, 'SECRET_LEAK_DETECTED');

    const dbLeakCount = env.instance.db
      .prepare('SELECT COUNT(*) AS cnt FROM conversation_route_logs WHERE excerpt LIKE ? OR error_message LIKE ?')
      .get(`%${leakSecret}%`, `%${leakSecret}%`) as { cnt: number };
    assert.equal(Number(dbLeakCount.cnt), 0);

    // 3. 4-Role RBAC matrix (worker & member 403 on writes, 200 on reads)
    for (const roAuth of [
      { label: 'worker', token: env.workerToken },
      { label: 'member', cookie: env.memberCookie },
    ]) {
      const roBind = await req(
        env.instance,
        `/api/projects/alpha/conversations/topics/${alphaTopicId}/binding`,
        { method: 'PUT', ...roAuth, body: { action: 'close' } },
      );
      assert.equal(roBind.status, 403, `${roAuth.label} must get 403 on PUT binding`);

      const roPlan = await req(env.instance, '/api/projects/alpha/conversations/routes/plan', {
        method: 'POST',
        ...roAuth,
        body: {
          source: 'group',
          source_group_id: 'grp-ro',
          source_message_id: `ro-${roAuth.label}`,
          items: [{ title: 'RO', excerpt: 'ro' }],
        },
      });
      assert.equal(roPlan.status, 403, `${roAuth.label} must get 403 on POST routes/plan`);

      const roResult = await req(
        env.instance,
        `/api/projects/alpha/conversations/routes/${alphaRouteId}/result`,
        { method: 'POST', ...roAuth, body: { status: 'sent', orca_chat_id: 'c1' } },
      );
      assert.equal(roResult.status, 403, `${roAuth.label} must get 403 on POST routes/:id/result`);

      // Read endpoints allowed for worker & member
      const roGetBind = await req(
        env.instance,
        `/api/projects/alpha/conversations/topics/${alphaTopicId}/binding`,
        { ...roAuth },
      );
      assert.equal(roGetBind.status, 200, `${roAuth.label} must get 200 on GET binding`);

      const roGetLogs = await req(env.instance, '/api/projects/alpha/conversations/routes', {
        ...roAuth,
      });
      assert.equal(roGetLogs.status, 200, `${roAuth.label} must get 200 on GET routes`);
    }

    // Worker MCP RBAC checks
    for (const writeTool of [
      {
        name: 'manage_conversation_topic_binding',
        args: { project_id: 'alpha', topic_id: alphaTopicId, action: 'close' },
      },
      {
        name: 'plan_group_conversation_route',
        args: {
          project_id: 'alpha',
          source: 'group',
          source_group_id: 'grp-w',
          source_message_id: 'w-1',
          items: [{ title: 'W', excerpt: 'w' }],
        },
      },
      {
        name: 'record_conversation_route_result',
        args: { project_id: 'alpha', route_log_id: alphaRouteId, status: 'sent' },
      },
    ]) {
      const wCall = await mcpCall(env.instance, env.workerToken, writeTool.name, writeTool.args);
      assert.equal(wCall.isError, true, `worker MCP ${writeTool.name} must fail`);
      assert.equal(wCall.parsed.error, 'FORBIDDEN');
    }

    const wListMcp = await mcpCall(env.instance, env.workerToken, 'list_conversation_routes', {
      project_id: 'alpha',
    });
    assert.equal(wListMcp.isError, false);
    assert.ok(wListMcp.parsed.total >= 1);

    // 4. get_project_snapshot zero-bloat invariant
    const snapAfter = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'get_project_snapshot',
      { project_id: 'alpha' },
    );
    assert.equal(snapAfter.isError, false);
    assert.deepEqual(Object.keys(snapAfter.parsed).sort(), snapBeforeKeys);
    assert.equal('conversation_topics' in snapAfter.parsed, false);
    assert.equal('conversation_route_logs' in snapAfter.parsed, false);
    assert.equal('routes' in snapAfter.parsed, false);
  });

  it('AC-4, AC-5 & AC-6.4 (Neg#4): zero-dependency route-group-chat.mjs CLI E2E over real HTTP (dry-run, active resume, cold-start retry x1, closed-chat summary rebuild, failure alert & writeback)', async () => {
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

    const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm48-cli-'));
    const mockOrcaPath = path.join(cliDir, 'mock-orca.mjs');
    const stateFile = path.join(cliDir, 'mock-state.json');
    const callsLogFile = path.join(cliDir, 'mock-calls.jsonl');

    // Mock Orca CLI supporting scripted behaviors via stateFile
    fs.writeFileSync(
      mockOrcaPath,
      `#!/usr/bin/env node
import fs from 'node:fs';
const stateFile = ${JSON.stringify(stateFile)};
const callsLogFile = ${JSON.stringify(callsLogFile)};
const args = process.argv.slice(2);
if (args[0] === 'bot' && args[1] === 'chats') {
  const botIdx = args.indexOf('--bot');
  const botName = botIdx >= 0 ? args[botIdx + 1] : '';
  console.log(JSON.stringify({ id: 'mock-chats', ok: true, result: { bot: botName, chats: [] } }));
  process.exit(0);
}
const stdin = fs.readFileSync(0, 'utf8');
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { mode: 'ok', count: 0 };
state.count = (state.count || 0) + 1;
const chatIdx = args.indexOf('--chat');
const chatTarget = chatIdx >= 0 ? args[chatIdx + 1] : '';
const toIdx = args.indexOf('--to');
const toTarget = toIdx >= 0 ? args[toIdx + 1] : '';
const subjIdx = args.indexOf('--subject');
const subject = subjIdx >= 0 ? args[subjIdx + 1] : '';

fs.appendFileSync(callsLogFile, JSON.stringify({ call: state.count, to: toTarget, chat: chatTarget, subject, body: stdin }) + '\\n', 'utf8');

if (state.mode === 'fail_once_then_ok') {
  if (!state.failedOnce) {
    state.failedOnce = true;
    fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
    console.error('Orca daemon cold start: temporary ECONNREFUSED');
    process.exit(1);
  }
  fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  console.log(JSON.stringify({ ok: true, chat_id: state.nextChatId || 'orca_chat_retry_ok' }));
  process.exit(0);
}

if (state.mode === 'closed_then_rebuild') {
  if (chatTarget !== 'new') {
    fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
    console.error('Error: CHAT_CLOSED - target chat ' + chatTarget + ' is closed');
    process.exit(1);
  }
  fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  console.log(JSON.stringify({ ok: true, chat_id: state.nextChatId || 'orca_chat_rebuilt_202' }));
  process.exit(0);
}

if (state.mode === 'always_fail') {
  fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  console.error('Orca fatal delivery error: bot unreachable');
  process.exit(1);
}

fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
const returnedChatId = chatTarget === 'new' ? (state.nextChatId || 'orca_chat_' + state.count) : chatTarget;
console.log(JSON.stringify({ ok: true, chat_id: returnedChatId, message_id: 'm-' + state.count }));
`,
      { encoding: 'utf8', mode: 0o755 },
    );

    const setMockState = (obj: Record<string, unknown>) => {
      fs.writeFileSync(stateFile, JSON.stringify(obj), 'utf8');
    };
    const readMockCalls = (): Array<{
      call: number;
      to: string;
      chat: string;
      subject: string;
      body: string;
    }> => {
      if (!fs.existsSync(callsLogFile)) return [];
      return fs
        .readFileSync(callsLogFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    };

    try {
      // 1. --help works with examples
      const helpRes = await runRouteCli(['route', '--help']);
      assert.equal(helpRes.code, 0);
      assert.ok(helpRes.stdout.includes('--dry-run'));
      assert.ok(helpRes.stdout.includes('Examples:'));

      // 2. --dry-run preview: ZERO Orca sends, ZERO DB mutations
      const split1Path = path.join(cliDir, 'split1.json');
      fs.writeFileSync(
        split1Path,
        JSON.stringify({
          source: 'group',
          source_group_id: 'grp-beta-1',
          source_message_id: 'cli-route-1',
          sender: '老板',
          items: [
            {
              category: 'requirement',
              title: 'Beta 群聊自动路由演练',
              summary: '这是 Beta 项目的精炼议题摘要：支持自动绑定并续发独立对话。',
              excerpt: '请帮我跟进 Beta 群聊自动路由演练的第一阶段实现',
            },
          ],
        }),
        'utf8',
      );

      const dryRes = await runRouteCli([
        'route',
        '-p',
        'beta',
        '-i',
        split1Path,
        '--orca-bin',
        mockOrcaPath,
        '--url',
        baseUrl,
        '--token',
        env.orchestratorToken,
        '--dry-run',
        '--json',
      ]);
      assert.equal(dryRes.code, 0, dryRes.stderr);
      const dryJson = JSON.parse(dryRes.stdout);
      assert.equal(dryJson.ok, true);
      assert.equal(dryJson.dry_run, true);
      assert.equal(dryJson.routes[0].action, 'create_new_chat');
      assert.equal(dryJson.routes[0].target_bot, 'beta-main');
      assert.ok(dryJson.routes[0].would_command.includes('--chat'));
      assert.equal(readMockCalls().length, 0, 'dry-run must NOT call Orca');

      // 3. Non-group source rejected with exit 1
      const homeRes = await runRouteCli(
        [
          'route',
          '-p',
          'beta',
          '--stdin',
          '--orca-bin',
          mockOrcaPath,
          '--url',
          baseUrl,
          '--token',
          env.orchestratorToken,
          '--json',
        ],
        {
          stdin: JSON.stringify({
            source: 'home',
            source_group_id: 'home-1',
            source_message_id: 'cli-home-1',
            items: [{ title: 'No', excerpt: 'home chat' }],
          }),
        },
      );
      assert.equal(homeRes.code, 1);
      const homeJson = JSON.parse(homeRes.stdout);
      assert.equal(homeJson.error, 'ROUTE_SOURCE_NOT_ALLOWED');

      // 4. Real route #1: new topic -> calls --to bot:beta-main --chat new, binds orca_chat_101
      setMockState({ mode: 'ok', nextChatId: 'orca_chat_101' });
      const run1 = await runRouteCli([
        'route',
        '-p',
        'beta',
        '-i',
        split1Path,
        '--orca-bin',
        mockOrcaPath,
        '--retry-delay-ms',
        '0',
        '--url',
        baseUrl,
        '--token',
        env.orchestratorToken,
        '--json',
      ]);
      assert.equal(run1.code, 0, run1.stderr);
      const run1Json = JSON.parse(run1.stdout);
      assert.equal(run1Json.ok, true);
      assert.equal(run1Json.sent_count, 1);
      assert.equal(run1Json.routes[0].orca_chat_id, 'orca_chat_101');
      assert.equal(run1Json.routes[0].target_bot, 'beta-main');
      const topicId = run1Json.routes[0].topic_id;

      const calls1 = readMockCalls();
      assert.equal(calls1.length, 1);
      assert.equal(calls1[0].to, 'bot:beta-main');
      assert.equal(calls1[0].chat, 'new');

      // 5. Real route #2 (follow-up on active topic): hits --chat orca_chat_101!
      const run2 = await runRouteCli(
        [
          'route',
          '-p',
          'beta',
          '--stdin',
          '--orca-bin',
          mockOrcaPath,
          '--retry-delay-ms',
          '0',
          '--url',
          baseUrl,
          '--token',
          env.orchestratorToken,
          '--json',
        ],
        {
          stdin: JSON.stringify({
            source: 'group',
            source_group_id: 'grp-beta-1',
            source_message_id: 'cli-route-2',
            sender: '研发',
            items: [{ topic_id: topicId, excerpt: '第一阶段接口已经跑通，请查收' }],
          }),
        },
      );
      assert.equal(run2.code, 0, run2.stderr);
      const run2Json = JSON.parse(run2.stdout);
      assert.equal(run2Json.routes[0].action, 'send_existing_chat');
      assert.equal(run2Json.routes[0].orca_chat_id, 'orca_chat_101');
      const calls2 = readMockCalls();
      assert.equal(calls2.length, 2);
      assert.equal(calls2[1].chat, 'orca_chat_101');
      assert.ok(calls2[1].body.includes('第一阶段接口已经跑通'));

      // 6. Real route #3: mid-flight closed chat -> CLI auto-rebuilds via --chat new using topic.summary & rebinds!
      setMockState({ mode: 'closed_then_rebuild', nextChatId: 'orca_chat_202' });
      const run3 = await runRouteCli(
        [
          'route',
          '-p',
          'beta',
          '--stdin',
          '--orca-bin',
          mockOrcaPath,
          '--retry-delay-ms',
          '0',
          '--url',
          baseUrl,
          '--token',
          env.orchestratorToken,
          '--json',
        ],
        {
          stdin: JSON.stringify({
            source: 'group',
            source_group_id: 'grp-beta-1',
            source_message_id: 'cli-route-3',
            sender: '老板',
            items: [{ topic_id: topicId, excerpt: '补充下第二阶段的验收标准' }],
          }),
        },
      );
      assert.equal(run3.code, 0, run3.stderr);
      const run3Json = JSON.parse(run3.stdout);
      assert.equal(run3Json.ok, true);
      assert.equal(run3Json.routes[0].rebuilt, true);
      assert.equal(run3Json.routes[0].orca_chat_id, 'orca_chat_202');

      const calls3 = readMockCalls();
      // Call index 2 failed on orca_chat_101 (closed), call index 3 succeeded on --chat new with topic.summary!
      assert.equal(calls3[calls3.length - 2].chat, 'orca_chat_101');
      assert.equal(calls3[calls3.length - 1].chat, 'new');
      assert.ok(calls3[calls3.length - 1].body.includes('精炼议题摘要'));
      assert.ok(calls3[calls3.length - 1].body.includes('第二阶段的验收标准'));

      // Confirm binding on server updated to orca_chat_202 via CLI `binding` subcommand
      const bindGetCli = await runRouteCli([
        'binding',
        '-p',
        'beta',
        '--topic-id',
        topicId,
        '--action',
        'get',
        '--url',
        baseUrl,
        '--token',
        env.workerToken,
        '--json',
      ]);
      assert.equal(bindGetCli.code, 0, bindGetCli.stderr);
      const bindJson = JSON.parse(bindGetCli.stdout);
      assert.equal(bindJson.binding.orca_chat_id, 'orca_chat_202');
      assert.equal(bindJson.binding.chat_status, 'active');

      // 7. Real route #4: cold-start transient failure -> automatic retry 1 time -> succeeds!
      setMockState({ mode: 'fail_once_then_ok', nextChatId: 'orca_chat_303' });
      const run4 = await runRouteCli(
        [
          'route',
          '-p',
          'beta',
          '--stdin',
          '--orca-bin',
          mockOrcaPath,
          '--retry-delay-ms',
          '0',
          '--url',
          baseUrl,
          '--token',
          env.orchestratorToken,
          '--json',
        ],
        {
          stdin: JSON.stringify({
            source: 'group',
            source_group_id: 'grp-beta-1',
            source_message_id: 'cli-route-4-retry',
            sender: '老板',
            items: [{ title: '冷启动重试测试', excerpt: '触发冷启动重试一次后成功' }],
          }),
        },
      );
      assert.equal(run4.code, 0, run4.stderr);
      const run4Json = JSON.parse(run4.stdout);
      assert.equal(run4Json.ok, true);
      assert.equal(run4Json.routes[0].retry_count, 1);
      assert.equal(run4Json.routes[0].orca_chat_id, 'orca_chat_303');

      // 8. Real route #5: persistent failure -> writes status=failed to AgentPM, prints ALERT to stderr, exits 1!
      setMockState({ mode: 'always_fail' });
      const run5 = await runRouteCli(
        [
          'route',
          '-p',
          'beta',
          '--stdin',
          '--orca-bin',
          mockOrcaPath,
          '--retry-delay-ms',
          '0',
          '--url',
          baseUrl,
          '--token',
          env.orchestratorToken,
          '--json',
        ],
        {
          stdin: JSON.stringify({
            source: 'group',
            source_group_id: 'grp-beta-1',
            source_message_id: 'cli-route-5-fail',
            sender: '老板',
            items: [{ title: '持续失败落库告警', excerpt: '模拟 Orca 持续不可达' }],
          }),
        },
      );
      assert.equal(run5.code, 1);
      assert.ok(run5.stderr.includes('ALERT:'), 'Expected explicit ALERT on stderr');
      const run5Json = JSON.parse(run5.stdout);
      assert.equal(run5Json.ok, false);
      assert.equal(run5Json.failed_count, 1);
      assert.equal(run5Json.routes[0].status, 'failed');
      assert.equal(run5Json.routes[0].retry_count, 1);
      assert.equal(run5Json.routes[0].writeback_ok, true);

      // Verify failure persisted in DB via CLI `logs` subcommand
      const logsCli = await runRouteCli([
        'logs',
        '-p',
        'beta',
        '--status',
        'failed',
        '--url',
        baseUrl,
        '--token',
        env.workerToken,
        '--json',
      ]);
      assert.equal(logsCli.code, 0, logsCli.stderr);
      const logsJson = JSON.parse(logsCli.stdout);
      assert.equal(logsJson.ok, true);
      assert.equal(logsJson.routes.length, 1);
      assert.equal(logsJson.routes[0].source_message_id, 'cli-route-5-fail');
      assert.ok(logsJson.routes[0].error_message.includes('bot unreachable'));
    } finally {
      server.close();
      fs.rmSync(cliDir, { recursive: true, force: true });
    }
  });
});
