import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import {
  escapeFts5TrigramPhrase,
  escapeLikePattern,
  parseHybridSearchTokens,
} from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';

interface TestEnv {
  tmpDir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  cleanup: () => void;
}

function setupEnv(prefix = 'agent-pm-apm25-'): TestEnv {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const instance = createApp({
    dataDir: tmpDir,
    adminPassword: 'test-admin-password',
    silentBootstrap: true,
    webDistDir: path.join(tmpDir, 'no-web-dist'),
  });

  const tokenFile = fs.readFileSync(path.join(tmpDir, 'bootstrap-tokens.txt'), 'utf8');
  const extract = (label: string): string => {
    const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(match, `Could not find ${label} token in bootstrap-tokens.txt`);
    return match[1];
  };

  return {
    tmpDir,
    instance,
    adminToken: extract('ADMIN'),
    orchestratorToken: extract('ORCHESTRATOR'),
    workerToken: extract('WORKER'),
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

async function reqRaw(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    body?: unknown;
  } = {},
): Promise<{ status: number; text: string; data: any; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.cookie) headers['Cookie'] = options.cookie;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await instance.app.request(`http://localhost${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, text, data, headers: res.headers };
}

async function mcpCall(
  instance: AppInstance,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ status: number; rpc: any; parsed: any; isError: boolean }> {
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
  const text = await res.text();
  const rpc = JSON.parse(text);
  let parsed: any = null;
  if (rpc?.result?.content?.[0]?.text) {
    try {
      parsed = JSON.parse(rpc.result.content[0].text);
    } catch {
      parsed = rpc.result.content[0].text;
    }
  }
  return {
    status: res.status,
    rpc,
    parsed,
    isError: Boolean(rpc?.error || rpc?.result?.isError),
  };
}

describe('APM-25: AI-First Project Knowledge Base Backend', () => {
  describe('Pure Helpers: Hybrid Tokenization & Escaping', () => {
    it('splits >=3 Unicode code-point tokens for FTS5 and 1-2 code-point tokens for LIKE', () => {
      const parsed = parseHybridSearchTokens('黑框 UNINST-154 UI 红线 el.off 渲染管道');
      assert.deepEqual(parsed.ftsTokens, ['UNINST-154', 'el.off', '渲染管道']);
      assert.deepEqual(parsed.shortTokens, ['黑框', 'UI', '红线']);
      assert.equal(escapeFts5TrigramPhrase('UNINST-154'), '"UNINST-154"');
      assert.equal(escapeFts5TrigramPhrase('a"b:c'), '"a""b:c"');
      assert.equal(escapeLikePattern('100%_test\\path'), '100\\%\\_test\\\\path');
    });
  });

  describe('AC-1: Legacy DB 100% Additive Lossless Migration & FTS5 Startup Backfill', () => {
    it('migrates a pre-APM-25 database without data loss, backfills metadata/revisions, and populates FTS5', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm25-legacy-'));
      const dbPath = path.join(tmpDir, 'agent-pm.sqlite');

      // Seed a legacy pre-APM-25 database schema manually (no kind/status/one_liner/FTS5/proposals)
      const legacyDb = new DatabaseSync(dbPath);
      const now = '2026-10-01T00:00:00.000Z';
      legacyDb.exec(`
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
          next_task_seq INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE project_contexts (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          slug TEXT NOT NULL,
          title TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'other',
          summary TEXT NOT NULL,
          content TEXT NOT NULL,
          tags_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(project_id, slug),
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );
      `);
      legacyDb
        .prepare(
          `INSERT INTO projects (id, key_prefix, name, description, redlines_json, created_at, updated_at)
           VALUES ('legacy-proj', 'LG', 'Legacy Project', 'Pre-APM-25 DB', '["Never touch prod :3200"]', ?, ?)`,
        )
        .run(now, now);

      const longSummary =
        '这是一个超过140字符的遗留摘要，用于验证旧库迁移到 APM-25 时能够无损保留原始 summary 字段，并自动生成不超过 140 字符的单行 one_liner，用于 snapshot 轻量索引。'.repeat(
          2,
        );
      legacyDb
        .prepare(
          `INSERT INTO project_contexts (id, project_id, slug, title, category, summary, content, tags_json, created_at, updated_at)
           VALUES
             ('ctx-1', 'legacy-proj', 'core-redlines', '项目铁律红线', 'redlines', ?, '严格禁止在生产端口 3200 上跑测试，遇到黑框问题必须核查 UNINST-154。', '["redline","safety"]', ?, ?),
             ('ctx-2', 'legacy-proj', 'repo-topology', '仓库拓扑地图', 'architecture', '服务端与客户端模块分布', 'Server uses node:sqlite WAL and Hono.', '["arch"]', ?, ?),
             ('ctx-3', 'legacy-proj', 'qa-guide', '测试执行手册', 'testing', '隔离端口实测步骤', 'Run isolated port 3295 with temp DATA_DIR.', '["qa"]', ?, ?)`,
        )
        .run(longSummary, now, now, now, now, now, now);
      legacyDb.close();

      // Open via createApp -> triggers openDatabase + runAdditiveMigrations
      const instance = createApp({
        dataDir: tmpDir,
        adminPassword: 'test-admin-password',
        silentBootstrap: true,
        webDistDir: path.join(tmpDir, 'no-web-dist'),
      });
      try {
        const tokenFile = fs.readFileSync(path.join(tmpDir, 'bootstrap-tokens.txt'), 'utf8');
        const orchMatch = /^ORCHESTRATOR \([^)]+\): (apm_[a-f0-9]+)$/m.exec(tokenFile);
        assert.ok(orchMatch);
        const orchToken = orchMatch[1];

        // Verify all 3 legacy rows survived with backfilled kind/status/priority/one_liner/version/verified_at
        const listRes = await reqRaw(instance, '/api/projects/legacy-proj/contexts', {
          token: orchToken,
        });
        assert.equal(listRes.status, 200);
        assert.equal(listRes.data.contexts.length, 3);

        const bySlug = new Map<string, any>(
          listRes.data.contexts.map((c: any) => [c.slug, c]),
        );
        const redline = bySlug.get('core-redlines');
        assert.equal(redline.kind, 'redline');
        assert.equal(redline.status, 'active');
        assert.equal(redline.priority, 0);
        assert.equal(redline.version, 1);
        assert.equal(redline.verified_at, now);
        assert.equal(redline.summary, longSummary);
        assert.ok(Array.from(redline.one_liner).length <= 140);

        const topo = bySlug.get('repo-topology');
        assert.equal(topo.kind, 'topology');
        assert.equal(topo.priority, 1);

        const qa = bySlug.get('qa-guide');
        assert.equal(qa.kind, 'playbook');
        assert.equal(qa.priority, 2);

        // Verify FTS5 startup backfill immediately serves hybrid queries on migrated legacy data
        const ftsHit = await reqRaw(
          instance,
          `/api/projects/legacy-proj/contexts?query=${encodeURIComponent('黑框 UNINST-154')}&include_content=false`,
          { token: orchToken },
        );
        assert.equal(ftsHit.status, 200);
        assert.equal(ftsHit.data.contexts.length, 1);
        assert.equal(ftsHit.data.contexts[0].slug, 'core-redlines');
        assert.equal('content' in ftsHit.data.contexts[0], false);
        assert.ok(ftsHit.data.contexts[0].snippet.includes('UNINST-154'));

        // Verify initial revision v1 was captured during migration backfill
        const revRes = await reqRaw(
          instance,
          '/api/projects/legacy-proj/knowledge/core-redlines/revisions',
          { token: orchToken },
        );
        assert.equal(revRes.status, 200);
        assert.equal(revRes.data.revisions.length, 1);
        assert.equal(revRes.data.revisions[0].version, 1);
        assert.equal(revRes.data.revisions[0].change_type, 'migration_backfill');

        // Verify no read-path hit_count column exists or mutates updated_at on reads
        const cols = instance.db
          .prepare('PRAGMA table_info(project_contexts)')
          .all() as Array<{ name: string }>;
        assert.equal(
          cols.some((c) => c.name === 'hit_count'),
          false,
          'project_contexts must not have read-path hit_count lock-contention column',
        );
        const afterReadRow = instance.db
          .prepare("SELECT updated_at FROM project_contexts WHERE slug = 'core-redlines'")
          .get() as { updated_at: string };
        assert.equal(afterReadRow.updated_at, now);
      } finally {
        instance.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('AC-2, AC-3, AC-4: FTS5 Hybrid Search, Proposals, RBAC, Quotas, Knowledge Pack & Snapshot Guard', () => {
    let env: TestEnv;
    let workerAToken: string;
    let workerBToken: string;
    let memberCookie: string;

    before(async () => {
      env = setupEnv('agent-pm-apm25-main-');

      // Create main project with redlines
      const projRes = await reqRaw(env.instance, '/api/projects', {
        method: 'POST',
        token: env.adminToken,
        body: {
          id: 'kb-proj',
          key_prefix: 'KB',
          name: 'Knowledge Base Test Project',
          max_concurrency: 3,
          redlines: [
            '绝对禁止触碰线上 :3200 服务与生产 SQLite',
            'Never commit .env or API secrets to git',
            'Never commit .env or API secrets to git', // intentional duplicate to verify L0 dedupe
          ],
        },
      });
      assert.equal(projRes.status, 201);

      // Create two distinct worker tokens to test worker isolation & DUPLICATE_PENDING_PROPOSAL
      const tokA = await reqRaw(env.instance, '/api/tokens', {
        method: 'POST',
        token: env.adminToken,
        body: { name: 'worker-alpha', role: 'worker', project_ids: ['kb-proj'] },
      });
      assert.equal(tokA.status, 201);
      workerAToken = tokA.data.token;

      const tokB = await reqRaw(env.instance, '/api/tokens', {
        method: 'POST',
        token: env.adminToken,
        body: { name: 'worker-beta', role: 'worker', project_ids: ['kb-proj'] },
      });
      assert.equal(tokB.status, 201);
      workerBToken = tokB.data.token;

      // Create a read-only member user and log in
      const userRes = await reqRaw(env.instance, '/api/users', {
        method: 'POST',
        token: env.adminToken,
        body: {
          username: 'kbmember',
          display_name: 'KB Member',
          role: 'member',
          project_ids: ['kb-proj'],
          password: 'member-password-123',
        },
      });
      assert.equal(userRes.status, 201);
      const loginRes = await reqRaw(env.instance, '/api/auth/login', {
        method: 'POST',
        body: { username: 'kbmember', password: 'member-password-123' },
      });
      assert.equal(loginRes.status, 200);
      const setCookieHeader = loginRes.headers.get('set-cookie') ?? '';
      memberCookie = setCookieHeader.split(';')[0];
      assert.ok(memberCookie.startsWith('apm_session='));
    });

    after(() => {
      env.cleanup();
    });

    it('AC-2: hybrid FTS5 trigram + 1-2 char CJK/EN short terms + special chars + atomic FTS5 sync', async () => {
      // Seed active and deprecated knowledge blocks
      const blocks = [
        {
          slug: 'uninst-154-blackbox',
          title: 'UNINST-154 黑框与 el.off 渲染避坑',
          category: 'other',
          kind: 'pitfall',
          priority: 1,
          summary: '修复窗口切换出现黑框及 el.off 回调未解绑问题',
          one_liner: '窗口切换黑框排查：检查 el.off 与 foo:bar 事件解绑顺序',
          content:
            '当窗口从后台恢复时，若未先调用 el.off("resize") 再重建 foo:bar 渲染通道，会触发 UNINST-154 黑框问题。UI 层必须等待首帧就绪。注意 100%_raw 百分号字面量。',
          tags: ['uninstaller', 'ui', 'rendering'],
          applies_to: { repos: ['desktop-client'], modules: ['renderer/window'] },
          source_task_keys: ['KB-1'],
        },
        {
          slug: 'kb-redlines-core',
          title: '生产隔离红线',
          category: 'redlines',
          kind: 'redline',
          priority: 0,
          summary: '严格禁止修改或访问生产端口 3200',
          one_liner: '红线：绝对禁止触碰线上 :3200 服务与生产 SQLite',
          content:
            '红线规则：绝对禁止触碰线上 :3200 服务与生产 SQLite。所有本地测试必须在独立端口 3295 进行。',
          tags: ['redline', 'isolation'],
          applies_to: { repos: ['agent-pm'], modules: ['server/db'] },
        },
        {
          slug: 'server-topology',
          title: '服务端模块拓扑',
          category: 'architecture',
          kind: 'topology',
          priority: 1,
          summary: 'Hono REST + MCP Streamable HTTP + node:sqlite WAL 架构',
          one_liner: 'packages/server 使用 Hono + node:sqlite WAL 与 MCP 49 工具',
          content:
            'packages/server/src/app.ts 暴露 REST，mcp.ts 暴露 Streamable HTTP，db.ts 维护 WAL 与独立 FTS5。body 中顺带提一句 uninst-154 背景。',
          tags: ['server', 'architecture'],
          applies_to: { repos: ['agent-pm'], modules: ['packages/server'] },
        },
        {
          slug: 'legacy-deprecated-guide',
          title: '已废弃旧黑框方案',
          category: 'other',
          kind: 'playbook',
          status: 'deprecated',
          priority: 3,
          summary: '旧版黑框兜底方案已废弃',
          one_liner: '已废弃：旧版黑框定时器方案',
          content: '旧版 UNINST-154 黑框定时器兜底方案已被新方案替代。',
          tags: ['deprecated'],
          superseded_by: 'uninst-154-blackbox',
        },
      ];

      for (const b of blocks) {
        const res = await reqRaw(env.instance, `/api/projects/kb-proj/contexts/${b.slug}`, {
          method: 'PUT',
          token: env.orchestratorToken,
          body: b,
        });
        assert.equal(res.status, 200, `Failed upserting ${b.slug}: ${res.text}`);
      }

      // 1. Special chars FTS5 trigram queries: UNINST-154, el.off, foo:bar, adversarial operators
      for (const specialQ of ['UNINST-154', 'el.off', 'foo:bar', '"resize"']) {
        const res = await mcpCall(env.instance, workerAToken, 'get_project_context', {
          project_id: 'kb-proj',
          query: specialQ,
          include_content: false,
        });
        assert.equal(res.isError, false, `Query ${specialQ} failed: ${JSON.stringify(res.parsed)}`);
        assert.ok(res.parsed.blocks.length >= 1, `Expected hit for ${specialQ}`);
        assert.equal(res.parsed.blocks[0].slug, 'uninst-154-blackbox');
        assert.equal('content' in res.parsed.blocks[0], false);
        assert.ok(typeof res.parsed.blocks[0].snippet === 'string' && res.parsed.blocks[0].snippet.length > 0);
        assert.ok(res.parsed.blocks[0].content_chars > 0);
      }

      // Adversarial FTS5 syntax characters must never throw SQL/FTS errors
      const advRes = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: 'NOT OR NEAR/5 * ^ (foo:bar) "unbalanced',
        include_content: false,
      });
      assert.equal(advRes.isError, false);
      assert.deepEqual(advRes.parsed.blocks, []);

      // 2. 1-2 char CJK & English short terms ("黑框", "红线", "UI") via parameterized LIKE ESCAPE '\'
      const blackBoxRes = await reqRaw(
        env.instance,
        `/api/projects/kb-proj/contexts?query=${encodeURIComponent('黑框')}&include_content=false`,
        { token: workerAToken },
      );
      assert.equal(blackBoxRes.status, 200);
      // Only active entry returned by default (deprecated excluded)
      assert.deepEqual(
        blackBoxRes.data.contexts.map((c: any) => c.slug),
        ['uninst-154-blackbox'],
      );

      const redlineShortRes = await reqRaw(
        env.instance,
        `/api/projects/kb-proj/contexts?query=${encodeURIComponent('红线')}`,
        { token: workerAToken },
      );
      assert.equal(redlineShortRes.status, 200);
      assert.deepEqual(
        redlineShortRes.data.contexts.map((c: any) => c.slug),
        ['kb-redlines-core'],
      );
      // Default include_content=true preserves full content
      assert.ok(redlineShortRes.data.contexts[0].content.includes('3295'));

      const uiShortRes = await reqRaw(
        env.instance,
        `/api/projects/kb-proj/contexts?query=${encodeURIComponent('UI')}&include_content=false`,
        { token: workerAToken },
      );
      assert.equal(uiShortRes.status, 200);
      assert.deepEqual(
        uiShortRes.data.contexts.map((c: any) => c.slug),
        ['uninst-154-blackbox'],
      );

      // LIKE wildcard literal escaping: "%" must NOT match entries that don't literally contain "%"
      const percentRes = await reqRaw(
        env.instance,
        `/api/projects/kb-proj/contexts?query=${encodeURIComponent('%')}&include_content=false`,
        { token: workerAToken },
      );
      assert.equal(percentRes.status, 200);
      assert.deepEqual(
        percentRes.data.contexts.map((c: any) => c.slug),
        ['uninst-154-blackbox'],
      );

      // 3. Mixed per-token query ("黑框 UNINST-154") combines short LIKE + FTS5 trigram
      const mixedRes = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: '黑框 UNINST-154',
        include_content: false,
      });
      assert.equal(mixedRes.isError, false);
      assert.deepEqual(
        mixedRes.parsed.blocks.map((b: any) => b.slug),
        ['uninst-154-blackbox'],
      );

      // 4. bm25 column weighting: title/slug hit ("uninst-154-blackbox") ranks above body-only hit ("server-topology")
      const rankRes = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: 'UNINST-154',
        include_content: false,
      });
      assert.equal(rankRes.isError, false);
      assert.equal(rankRes.parsed.blocks.length, 2);
      assert.equal(rankRes.parsed.blocks[0].slug, 'uninst-154-blackbox');
      assert.equal(rankRes.parsed.blocks[1].slug, 'server-topology');

      // 5. Status, kind, repos, modules filters
      const depOnly = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: '黑框',
        status: 'deprecated',
        include_content: false,
      });
      assert.equal(depOnly.isError, false);
      assert.deepEqual(
        depOnly.parsed.blocks.map((b: any) => b.slug),
        ['legacy-deprecated-guide'],
      );

      const repoFiltered = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        repos: ['desktop-client'],
        modules: ['renderer/window'],
        kind: 'pitfall',
      });
      assert.equal(repoFiltered.isError, false);
      assert.deepEqual(
        repoFiltered.parsed.blocks.map((b: any) => b.slug),
        ['uninst-154-blackbox'],
      );

      // 6. Atomic FTS5 sync on upsert, deleteContextBlock, and deleteProject
      const ftsActiveCount = env.instance.db
        .prepare("SELECT COUNT(*) AS cnt FROM project_contexts_fts WHERE project_id = 'kb-proj'")
        .get() as { cnt: number };
      assert.equal(ftsActiveCount.cnt, 3, 'Deprecated entry must not be indexed in FTS5');

      // Temp entry upsert -> update -> delete verifies FTS5 stays 100% in sync
      await reqRaw(env.instance, '/api/projects/kb-proj/contexts/temp-fts-sync', {
        method: 'PUT',
        token: env.orchestratorToken,
        body: {
          title: 'Temp Sync Alpha',
          summary: 'alpha phrase',
          content: 'UniqueTokenAlpha999',
          tags: ['temp'],
        },
      });
      const hitAlpha = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: 'UniqueTokenAlpha999',
      });
      assert.equal(hitAlpha.parsed.blocks.length, 1);

      await reqRaw(env.instance, '/api/projects/kb-proj/contexts/temp-fts-sync', {
        method: 'PUT',
        token: env.orchestratorToken,
        body: {
          title: 'Temp Sync Beta',
          summary: 'beta phrase',
          content: 'UniqueTokenBeta888',
          tags: ['temp'],
        },
      });
      const oldAlpha = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: 'UniqueTokenAlpha999',
      });
      assert.equal(oldAlpha.parsed.blocks.length, 0);
      const hitBeta = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: 'UniqueTokenBeta888',
      });
      assert.equal(hitBeta.parsed.blocks.length, 1);

      const delCtx = await reqRaw(env.instance, '/api/projects/kb-proj/contexts/temp-fts-sync', {
        method: 'DELETE',
        token: env.orchestratorToken,
      });
      assert.equal(delCtx.status, 200);
      const afterDel = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: 'UniqueTokenBeta888',
      });
      assert.equal(afterDel.parsed.blocks.length, 0);

      // deleteProject must also clear project_contexts_fts atomically
      const tempProj = await reqRaw(env.instance, '/api/projects', {
        method: 'POST',
        token: env.adminToken,
        body: { id: 'temp-del-proj', key_prefix: 'TD', name: 'Temp Delete Proj' },
      });
      assert.equal(tempProj.status, 201);
      await reqRaw(env.instance, '/api/projects/temp-del-proj/contexts/doc1', {
        method: 'PUT',
        token: env.adminToken,
        body: { title: 'Doc1', summary: 'Doc1', content: 'DeleteProjectFtsCheck777' },
      });
      const beforeDelProj = env.instance.db
        .prepare("SELECT COUNT(*) AS cnt FROM project_contexts_fts WHERE project_id = 'temp-del-proj'")
        .get() as { cnt: number };
      assert.equal(beforeDelProj.cnt, 1);
      const delProjRes = await reqRaw(env.instance, '/api/projects/temp-del-proj', {
        method: 'DELETE',
        token: env.adminToken,
      });
      assert.equal(delProjRes.status, 200);
      const afterDelProj = env.instance.db
        .prepare("SELECT COUNT(*) AS cnt FROM project_contexts_fts WHERE project_id = 'temp-del-proj'")
        .get() as { cnt: number };
      assert.equal(afterDelProj.cnt, 0);
    });

    it('AC-4: independent knowledge_proposals lifecycle, worker isolation, 409/403/422 guards, APM-20 redaction & revisions', async () => {
      // 1. Member is read-only: 403 on propose, upsert, delete, list proposals
      const memberPropose = await reqRaw(env.instance, '/api/projects/kb-proj/knowledge/proposals', {
        method: 'POST',
        cookie: memberCookie,
        body: {
          action: 'create',
          target_slug: 'member-blocked',
          title: 'Member attempt',
          content: 'Should fail',
          rationale: 'Testing RBAC',
        },
      });
      assert.equal(memberPropose.status, 403);

      const memberListProps = await reqRaw(env.instance, '/api/projects/kb-proj/knowledge/proposals', {
        cookie: memberCookie,
      });
      assert.equal(memberListProps.status, 403);

      // Member CAN read contexts, knowledge pack, and revisions
      const memberReadCtx = await reqRaw(env.instance, '/api/projects/kb-proj/contexts', {
        cookie: memberCookie,
      });
      assert.equal(memberReadCtx.status, 200);
      const memberReadRev = await reqRaw(
        env.instance,
        '/api/projects/kb-proj/knowledge/server-topology/revisions',
        { cookie: memberCookie },
      );
      assert.equal(memberReadRev.status, 200);

      // 2. APM-20 assertNoSecrets (422) on proposal fields & upsertContextBlock
      const secretProp = await mcpCall(env.instance, workerAToken, 'propose_knowledge_entry', {
        project_id: 'kb-proj',
        action: 'create',
        target_slug: 'secret-leak-test',
        title: 'Leaked Key',
        one_liner: 'Do not leak sk-proj-1234567890abcdefghijklmno',
        content: 'Normal content',
        rationale: 'Testing secret gate',
      });
      assert.equal(secretProp.isError, true);
      assert.equal(secretProp.parsed.status, 422);
      assert.equal(secretProp.parsed.error, 'SECRET_LEAK_DETECTED');

      const secretUpsert = await reqRaw(env.instance, '/api/projects/kb-proj/contexts/secret-ctx', {
        method: 'PUT',
        token: env.orchestratorToken,
        body: {
          title: 'Secret ctx',
          summary: 'Clean summary',
          one_liner: 'Has ghp_1234567890abcdefghijklmnopqrstuv',
          content: 'Clean content',
        },
      });
      assert.equal(secretUpsert.status, 422);
      assert.equal(secretUpsert.data.error, 'SECRET_LEAK_DETECTED');

      // 3. Worker A proposes UPDATE to existing active slug (proves independent table avoids UNIQUE(project_id, slug) conflict!)
      // Includes soft sensitive patterns to verify APM-20 redactBody runs on new knowledge fields
      const bareSha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
      const propA = await mcpCall(env.instance, workerAToken, 'propose_knowledge_entry', {
        project_id: 'kb-proj',
        action: 'update',
        target_slug: 'uninst-154-blackbox',
        title: 'UNINST-154 黑框与 el.off 渲染避坑 v2',
        kind: 'pitfall',
        one_liner: '新增首帧同步检查，路径 /Users/alice/dev/app',
        content: `更新方案: api_key=tempdemo123, 排查路径 /Users/alice/dev/app 与提交 ${bareSha}，保留反引号内 \`${bareSha}\`。`,
        rationale: '在本地 /Users/alice/work 复现后补充首帧检查步骤',
        source_task_keys: ['KB-9'],
      });
      assert.equal(propA.isError, false, JSON.stringify(propA.parsed));
      const proposalId = propA.parsed.id as string;
      assert.equal(propA.parsed.status, 'pending');
      assert.equal(propA.parsed.overwritten, false);
      // Verify APM-20 redactBody sanitized KV, host paths, and bare SHA (keeping backticked SHA)
      assert.ok(propA.parsed.content.includes('api_key=[redacted]'));
      assert.ok(propA.parsed.content.includes('[redacted-path]'));
      assert.ok(propA.parsed.content.includes('[redacted-sha]'));
      assert.ok(propA.parsed.content.includes(`\`${bareSha}\``));
      assert.ok(!propA.parsed.one_liner.includes('/Users/alice'));
      assert.ok(propA.parsed.redaction_reasons.includes('sensitive_kv_redacted'));
      assert.ok(propA.parsed.redaction_reasons.includes('host_path_redacted'));
      assert.ok(propA.parsed.redaction_reasons.includes('bare_sha_redacted'));

      // Pending proposal MUST NOT leak into active get_project_context or get_task_knowledge_pack
      const ctxDuringPending = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        slugs: ['uninst-154-blackbox'],
      });
      assert.equal(ctxDuringPending.parsed.blocks[0].title, 'UNINST-154 黑框与 el.off 渲染避坑');
      assert.equal(ctxDuringPending.parsed.blocks[0].version, 1);

      const packDuringPending = await mcpCall(env.instance, workerAToken, 'get_task_knowledge_pack', {
        project_id: 'kb-proj',
        query: '黑框 避坑 v2',
      });
      assert.equal(packDuringPending.isError, false);
      const packAllEntries = [
        ...packDuringPending.parsed.l0_redlines.entries,
        ...packDuringPending.parsed.l1_topology,
        ...packDuringPending.parsed.l2_relevant,
      ];
      assert.ok(
        packAllEntries.every((e: any) => !e.title.includes('v2')),
        'Pending proposal must never leak into get_task_knowledge_pack',
      );
      assert.ok(
        packAllEntries.every((e: any) => e.slug !== 'legacy-deprecated-guide'),
        'Deprecated entry must never appear in get_task_knowledge_pack',
      );

      // 4. Worker isolation: Worker B cannot see Worker A's pending proposal
      const listByA = await reqRaw(env.instance, '/api/projects/kb-proj/knowledge/proposals', {
        token: workerAToken,
      });
      assert.equal(listByA.status, 200);
      assert.equal(listByA.data.proposals.length, 1);

      const listByB = await reqRaw(env.instance, '/api/projects/kb-proj/knowledge/proposals', {
        token: workerBToken,
      });
      assert.equal(listByB.status, 200);
      assert.equal(listByB.data.proposals.length, 0);

      const detailByB = await reqRaw(
        env.instance,
        `/api/projects/kb-proj/knowledge/proposals/${proposalId}`,
        { token: workerBToken },
      );
      assert.equal(detailByB.status, 403);

      // 5. Same proposer idempotent overwrite vs different proposer 409 DUPLICATE_PENDING_PROPOSAL
      const overwriteByA = await reqRaw(env.instance, '/api/projects/kb-proj/knowledge/proposals', {
        method: 'POST',
        token: workerAToken,
        body: {
          action: 'update',
          target_slug: 'uninst-154-blackbox',
          title: 'UNINST-154 黑框与 el.off 渲染避坑 v2-revised',
          content: '修订后的黑框避坑内容：先调用 el.off 再重建渲染通道，并检查首帧。',
          rationale: '补充修订',
        },
      });
      assert.equal(overwriteByA.status, 200);
      assert.equal(overwriteByA.data.id, proposalId);
      assert.equal(overwriteByA.data.overwritten, true);
      assert.equal(overwriteByA.data.title, 'UNINST-154 黑框与 el.off 渲染避坑 v2-revised');

      const conflictByB = await reqRaw(env.instance, '/api/projects/kb-proj/knowledge/proposals', {
        method: 'POST',
        token: workerBToken,
        body: {
          action: 'update',
          target_slug: 'uninst-154-blackbox',
          title: 'Worker B overwrite attempt',
          content: 'Different content from worker B',
          rationale: 'Conflict test',
        },
      });
      assert.equal(conflictByB.status, 409);
      assert.equal(conflictByB.data.error, 'DUPLICATE_PENDING_PROPOSAL');
      assert.ok(!String(conflictByB.data.message).includes('worker-alpha'));

      // 6. Identical active content_sha256 -> 409 NO_EFFECTIVE_CHANGE
      const activeServerTopo = await reqRaw(
        env.instance,
        '/api/projects/kb-proj/contexts?slugs=server-topology',
        { token: workerAToken },
      );
      const noChangeRes = await reqRaw(env.instance, '/api/projects/kb-proj/knowledge/proposals', {
        method: 'POST',
        token: workerAToken,
        body: {
          action: 'update',
          target_slug: 'server-topology',
          content: activeServerTopo.data.contexts[0].content,
          rationale: 'No-op update should be rejected',
        },
      });
      assert.equal(noChangeRes.status, 409);
      assert.equal(noChangeRes.data.error, 'NO_EFFECTIVE_CHANGE');

      // Deprecate on already-deprecated entry -> 409 NO_EFFECTIVE_CHANGE
      const alreadyDep = await reqRaw(env.instance, '/api/projects/kb-proj/knowledge/proposals', {
        method: 'POST',
        token: workerAToken,
        body: {
          action: 'deprecate',
          target_slug: 'legacy-deprecated-guide',
          rationale: 'Already deprecated',
        },
      });
      assert.equal(alreadyDep.status, 409);
      assert.equal(alreadyDep.data.error, 'NO_EFFECTIVE_CHANGE');

      // 7. Worker cannot review (403); orchestrator CAN approve atomically
      const workerReview = await mcpCall(env.instance, workerAToken, 'review_knowledge_candidate', {
        proposal_id: proposalId,
        decision: 'approve',
      });
      assert.equal(workerReview.isError, true);
      assert.equal(workerReview.parsed.status, 403);

      const approveRes = await mcpCall(
        env.instance,
        env.orchestratorToken,
        'review_knowledge_candidate',
        {
          proposal_id: proposalId,
          decision: 'approve',
          review_note: 'Verified and approved by orchestrator',
        },
      );
      assert.equal(approveRes.isError, false, JSON.stringify(approveRes.parsed));
      assert.equal(approveRes.parsed.proposal.status, 'approved');
      assert.equal(approveRes.parsed.proposal.applied_version, 2);
      assert.equal(approveRes.parsed.applied_context.version, 2);
      assert.equal(approveRes.parsed.applied_context.title, 'UNINST-154 黑框与 el.off 渲染避坑 v2-revised');

      // Verify FTS5 & revisions updated atomically on approval
      const searchApproved = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: '修订后的黑框避坑内容',
        include_content: false,
      });
      assert.equal(searchApproved.parsed.blocks.length, 1);
      assert.equal(searchApproved.parsed.blocks[0].version, 2);

      // 8. Test create proposal -> reject (requires review_note) -> re-propose -> approve -> deprecate proposal -> approve
      const createProp = await mcpCall(env.instance, workerBToken, 'propose_knowledge_entry', {
        project_id: 'kb-proj',
        action: 'create',
        target_slug: 'new-glossary-term',
        title: '术语：双轨脱敏',
        kind: 'glossary',
        priority: 3,
        one_liner: '硬阻断 assertNoSecrets 与软净化 redactBody 组合防线',
        content: '双轨脱敏确保密钥 422 阻断且宿主路径自动清洗。',
        rationale: '沉淀核心术语',
      });
      assert.equal(createProp.isError, false);

      // Reject without review_note -> 400
      const badReject = await mcpCall(
        env.instance,
        env.orchestratorToken,
        'review_knowledge_candidate',
        {
          proposal_id: createProp.parsed.id,
          decision: 'reject',
        },
      );
      assert.equal(badReject.isError, true);

      const goodReject = await mcpCall(
        env.instance,
        env.orchestratorToken,
        'review_knowledge_candidate',
        {
          proposal_id: createProp.parsed.id,
          decision: 'reject',
          review_note: 'Need more concrete examples',
        },
      );
      assert.equal(goodReject.isError, false);
      assert.equal(goodReject.parsed.proposal.status, 'rejected');
      assert.equal(goodReject.parsed.applied_context, null);

      // Re-propose same slug after rejection -> succeeds & approve -> creates active entry
      const createProp2 = await mcpCall(env.instance, workerBToken, 'propose_knowledge_entry', {
        project_id: 'kb-proj',
        action: 'create',
        target_slug: 'new-glossary-term',
        title: '术语：双轨脱敏',
        kind: 'glossary',
        priority: 3,
        one_liner: '硬阻断 assertNoSecrets 与软净化 redactBody 组合防线',
        content: '双轨脱敏详细说明：422 硬阻断密钥 + redactBody 自动清洗路径与裸 SHA。',
        rationale: '补充了详细示例',
      });
      assert.equal(createProp2.isError, false);
      const approveCreate = await mcpCall(
        env.instance,
        env.adminToken,
        'review_knowledge_candidate',
        {
          proposal_id: createProp2.parsed.id,
          decision: 'approve',
        },
      );
      assert.equal(approveCreate.isError, false);
      assert.equal(approveCreate.parsed.applied_context.version, 1);

      // Propose deprecate -> approve -> removes from FTS5 and creates revision v2
      const depProp = await mcpCall(env.instance, workerAToken, 'propose_knowledge_entry', {
        project_id: 'kb-proj',
        action: 'deprecate',
        target_slug: 'new-glossary-term',
        superseded_by: 'kb-redlines-core',
        rationale: 'Merged into core redlines',
      });
      assert.equal(depProp.isError, false);
      const approveDep = await mcpCall(
        env.instance,
        env.orchestratorToken,
        'review_knowledge_candidate',
        {
          proposal_id: depProp.parsed.id,
          decision: 'approve',
          review_note: 'Confirmed merge',
        },
      );
      assert.equal(approveDep.isError, false);
      assert.equal(approveDep.parsed.applied_context.status, 'deprecated');
      assert.equal(approveDep.parsed.applied_context.version, 2);

      // Deprecated entry must no longer appear in active FTS5 search
      const ftsAfterDep = await mcpCall(env.instance, workerAToken, 'get_project_context', {
        project_id: 'kb-proj',
        query: '双轨脱敏',
      });
      assert.equal(ftsAfterDep.parsed.blocks.length, 0);

      // Revisions REST endpoint shows v2 (deprecate) and v1 (proposal_approved)
      const revList = await reqRaw(
        env.instance,
        '/api/projects/kb-proj/knowledge/new-glossary-term/revisions',
        { token: workerAToken },
      );
      assert.equal(revList.status, 200);
      assert.deepEqual(
        revList.data.revisions.map((r: any) => ({ version: r.version, status: r.status })),
        [
          { version: 2, status: 'deprecated' },
          { version: 1, status: 'active' },
        ],
      );
    });

    it('AC-4: enforces per-run (<=5) and per-project pending (<=50) anti-spam quotas', async () => {
      const qProj = await reqRaw(env.instance, '/api/projects', {
        method: 'POST',
        token: env.adminToken,
        body: { id: 'quota-proj', key_prefix: 'QP', name: 'Quota Test Project' },
      });
      assert.equal(qProj.status, 201);

      const taskRes = await reqRaw(env.instance, '/api/projects/quota-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: 'Run quota task', status: 'ready' },
      });
      const claimRes = await reqRaw(env.instance, `/api/tasks/${taskRes.data.key}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { host: 'mac-test', agent_name: 'quota-worker', conversation_id: 'conv-q-1' },
      });
      assert.equal(claimRes.status, 201);
      const runId = claimRes.data.run.id as string;

      // 5 proposals from same run succeed
      for (let i = 1; i <= 5; i++) {
        const res = await reqRaw(env.instance, '/api/projects/quota-proj/knowledge/proposals', {
          method: 'POST',
          token: env.workerToken,
          body: {
            action: 'create',
            target_slug: `run-prop-${i}`,
            title: `Run Prop ${i}`,
            content: `Content for run prop ${i}`,
            rationale: 'Run quota check',
            source_run_id: runId,
          },
        });
        assert.equal(res.status, 201, `Proposal ${i} failed: ${res.text}`);
      }

      // 6th new proposal from same run rejected with 409 RUN_PROPOSAL_LIMIT_EXCEEDED
      const sixthRun = await reqRaw(env.instance, '/api/projects/quota-proj/knowledge/proposals', {
        method: 'POST',
        token: env.workerToken,
        body: {
          action: 'create',
          target_slug: 'run-prop-6',
          title: 'Run Prop 6',
          content: 'Should exceed run limit',
          rationale: 'Run quota check',
          source_run_id: runId,
        },
      });
      assert.equal(sixthRun.status, 409);
      assert.equal(sixthRun.data.error, 'RUN_PROPOSAL_LIMIT_EXCEEDED');

      // Overwriting an existing pending slug from the same proposer still succeeds
      const overwriteExisting = await reqRaw(
        env.instance,
        '/api/projects/quota-proj/knowledge/proposals',
        {
          method: 'POST',
          token: env.workerToken,
          body: {
            action: 'create',
            target_slug: 'run-prop-1',
            title: 'Run Prop 1 Revised',
            content: 'Revised content for run prop 1',
            rationale: 'Overwrite does not consume quota',
            source_run_id: runId,
          },
        },
      );
      assert.equal(overwriteExisting.status, 200);
      assert.equal(overwriteExisting.data.overwritten, true);

      // Fill project pending queue up to 50 total (already have 5)
      for (let i = 6; i <= 50; i++) {
        const res = await reqRaw(env.instance, '/api/projects/quota-proj/knowledge/proposals', {
          method: 'POST',
          token: env.orchestratorToken,
          body: {
            action: 'create',
            target_slug: `proj-prop-${i}`,
            title: `Proj Prop ${i}`,
            content: `Content ${i}`,
            rationale: 'Project pending quota test',
          },
        });
        assert.equal(res.status, 201, `Project proposal ${i} failed: ${res.text}`);
      }

      // 51st pending proposal rejected with 409 PROJECT_PROPOSAL_LIMIT_EXCEEDED
      const fiftyFirst = await reqRaw(env.instance, '/api/projects/quota-proj/knowledge/proposals', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          action: 'create',
          target_slug: 'proj-prop-51',
          title: 'Proj Prop 51',
          content: 'Exceeds 50 pending cap',
          rationale: 'Project pending quota test',
        },
      });
      assert.equal(fiftyFirst.status, 409);
      assert.equal(fiftyFirst.data.error, 'PROJECT_PROPOSAL_LIMIT_EXCEEDED');
    });

    it('AC-3: get_task_knowledge_pack layered budget (L0/L1/L2+rollover/L3), L0 redline dedupe, EN+CJK matching, empty target_repos fallback & truncation metadata', async () => {
      // Create a task with target_repos=['desktop-client'] and Chinese/English symptoms
      const t1 = await reqRaw(env.instance, '/api/projects/kb-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: '修复窗口黑框与渲染通道异常',
          description: '在 desktop-client 切换窗口后出现黑框，需要核查 el.off 与首帧同步。',
          target_repos: ['desktop-client'],
          status: 'ready',
        },
      });
      assert.equal(t1.status, 201);

      // 1. Default max_chars=8000 with rollover & L0 redline dedupe
      const packDefault = await mcpCall(env.instance, workerAToken, 'get_task_knowledge_pack', {
        task_key: t1.data.key,
      });
      assert.equal(packDefault.isError, false, JSON.stringify(packDefault.parsed));
      const p = packDefault.parsed;
      assert.equal(p.max_chars, 8000);
      assert.equal(p.fallback_mode, 'repo_targeted');
      assert.ok(p.budget.total_used <= p.budget.max_chars);
      assert.equal(p.budget.l0.allocated, 1600);
      assert.equal(p.budget.l1.allocated, 2400);
      assert.equal(p.budget.l2.base_allocated, 2800);
      assert.equal(p.budget.l3.allocated, 1200);
      assert.ok(p.budget.l2.rollover > 0, 'Unused L0/L1 budget should roll over into L2');
      // One project redline duplicated itself and another is covered by kb-redlines-core -> deduped >= 2
      assert.ok(p.l0_redlines.deduplicated_project_redlines_count >= 2);
      assert.equal(p.l0_redlines.project_redlines.length, 1);
      assert.ok(p.l0_redlines.project_redlines[0].includes('Never commit .env'));
      assert.equal(p.l0_redlines.entries[0].slug, 'kb-redlines-core');
      assert.ok(Array.isArray(p.omitted_slugs));
      assert.equal(typeof p.omitted_count, 'number');
      assert.ok(typeof p.truncation_summary === 'string' && p.truncation_summary.length > 0);

      // 2. Empty target_repos fallback mode
      const tNoRepo = await reqRaw(env.instance, '/api/projects/kb-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: '服务端架构梳理',
          description: '查看 Hono REST 与 node:sqlite 拓扑结构',
          target_repos: [],
          status: 'ready',
        },
      });
      const packFallback = await reqRaw(
        env.instance,
        `/api/tasks/${tNoRepo.data.key}/knowledge-pack`,
        { token: workerAToken },
      );
      assert.equal(packFallback.status, 200);
      assert.equal(packFallback.data.fallback_mode, 'global_relevance_fallback');
      assert.ok(packFallback.data.l1_topology.some((e: any) => e.slug === 'server-topology'));

      // 3. Clamp max_chars (<1000 -> 1000, >16000 -> 16000) & verify tight budget produces L3 index + omitted_slugs + truncation_summary
      const bigProj = await reqRaw(env.instance, '/api/projects', {
        method: 'POST',
        token: env.adminToken,
        body: { id: 'pack-budget-proj', key_prefix: 'PB', name: 'Pack Budget Project' },
      });
      assert.equal(bigProj.status, 201);
      for (let i = 1; i <= 18; i++) {
        await reqRaw(env.instance, `/api/projects/pack-budget-proj/contexts/entry-${i}`, {
          method: 'PUT',
          token: env.orchestratorToken,
          body: {
            title: `Knowledge Entry ${i}`,
            kind: i <= 2 ? 'redline' : i <= 6 ? 'topology' : 'pitfall',
            priority: i % 4,
            summary: `Summary for knowledge entry ${i} covering subsystem-${i}`,
            one_liner: `Entry ${i}: concise single line note for module-${i}`,
            content: `Detailed guide for entry ${i}. `.repeat(60),
            tags: [`tag-${i}`],
          },
        });
      }

      const clampedLow = await mcpCall(env.instance, env.workerToken, 'get_task_knowledge_pack', {
        project_id: 'pack-budget-proj',
        query: 'subsystem-7 module-7',
        max_chars: 300, // should clamp to 1000
      });
      assert.equal(clampedLow.isError, false);
      assert.equal(clampedLow.parsed.max_chars, 1000);
      assert.ok(clampedLow.parsed.budget.total_used <= 1000);
      assert.ok(clampedLow.parsed.l3_index.length > 0, 'L3 index should list overflow cards');
      assert.ok(clampedLow.parsed.omitted_count > 0, 'Tight 1000-char budget must report omitted_count > 0');
      assert.equal(clampedLow.parsed.omitted_slugs.length, clampedLow.parsed.omitted_count);
      assert.ok(clampedLow.parsed.truncation_summary.includes('Omitted'));

      const clampedHigh = await mcpCall(env.instance, env.workerToken, 'get_task_knowledge_pack', {
        project_id: 'pack-budget-proj',
        max_chars: 99999, // should clamp to 16000
      });
      assert.equal(clampedHigh.isError, false);
      assert.equal(clampedHigh.parsed.max_chars, 16000);
      assert.ok(clampedHigh.parsed.budget.total_used <= 16000);
    });

    it('AC-4: get_project_snapshot summary mode preserves APM-18 <= 15 KB ceiling with 35+ contexts, caps context_index <= 20, reuses one_liner <= 140 & reports pending_knowledge_proposals_count', async () => {
      const snapProj = await reqRaw(env.instance, '/api/projects', {
        method: 'POST',
        token: env.adminToken,
        body: { id: 'snap-kb-proj', key_prefix: 'SK', name: 'Snapshot KB Conservation Project' },
      });
      assert.equal(snapProj.status, 201);

      // Seed 35 active contexts with verbose 400-char summaries and 4KB contents + 5 deprecated contexts
      const longSummary = '冗长的知识块说明，用于测试快照不会把完整 summary 倾倒进 context_index。'.repeat(10);
      for (let i = 1; i <= 35; i++) {
        await reqRaw(env.instance, `/api/projects/snap-kb-proj/contexts/active-doc-${i}`, {
          method: 'PUT',
          token: env.orchestratorToken,
          body: {
            title: `Active Doc ${i}`,
            kind: i <= 3 ? 'redline' : 'playbook',
            priority: i <= 3 ? 0 : 2,
            summary: longSummary,
            one_liner: `精简一句话摘要 #${i}（用于快照轻量索引）`,
            content: `# Active Doc ${i}\n${'Detailed documentation paragraph.\n'.repeat(120)}`,
            tags: ['kb'],
          },
        });
      }
      for (let i = 1; i <= 5; i++) {
        await reqRaw(env.instance, `/api/projects/snap-kb-proj/contexts/dep-doc-${i}`, {
          method: 'PUT',
          token: env.orchestratorToken,
          body: {
            title: `Deprecated Doc ${i}`,
            status: 'deprecated',
            summary: 'Deprecated summary',
            content: 'Deprecated body',
          },
        });
      }

      // Seed 4 pending knowledge proposals
      for (let i = 1; i <= 4; i++) {
        const pr = await reqRaw(env.instance, '/api/projects/snap-kb-proj/knowledge/proposals', {
          method: 'POST',
          token: env.workerToken,
          body: {
            action: 'create',
            target_slug: `pending-kb-${i}`,
            title: `Pending KB ${i}`,
            content: `Pending draft content ${i}`,
            rationale: 'Snapshot count test',
          },
        });
        assert.equal(pr.status, 201);
      }

      // Seed 150 completed tasks (awaiting_device_test)
      const now = new Date().toISOString();
      const insTask = env.instance.db.prepare(
        `INSERT INTO tasks (
          id, key, project_id, seq, title, description, type, priority, status,
          auto_dispatch, human_verification, acceptance_criteria_json,
          required_capabilities_json, target_repos_json, blocked_by_json, related_to_json,
          created_by_name, reporter_name, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (let i = 1; i <= 150; i++) {
        insTask.run(
          `90000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          `SK-${i}`,
          'snap-kb-proj',
          i,
          `Completed task ${i}`,
          'Long synthetic description. '.repeat(120),
          'feature',
          2,
          'done',
          1,
          'pending',
          '[]',
          '[]',
          '[]',
          '[]',
          '[]',
          'orchestrator',
          'qa',
          now,
          now,
          now,
        );
      }

      const snapRest = await reqRaw(env.instance, '/api/projects/snap-kb-proj/snapshot', {
        token: env.orchestratorToken,
      });
      assert.equal(snapRest.status, 200);
      const byteLength = Buffer.byteLength(snapRest.text, 'utf8');
      assert.ok(
        byteLength <= 15 * 1024,
        `Snapshot summary mode must stay <= 15 KB (15360 B), got ${byteLength} B`,
      );

      assert.equal(snapRest.data.pending_knowledge_proposals_count, 4);
      assert.equal(snapRest.data.context_index.length, 20);
      for (const item of snapRest.data.context_index) {
        assert.ok(!item.slug.startsWith('dep-doc-'), 'Deprecated blocks must not appear in context_index');
        assert.ok(
          Array.from(item.summary).length <= 140,
          `context_index.summary must be <= 140 chars, got ${item.summary.length}`,
        );
        assert.equal(
          'one_liner' in item,
          false,
          'context_index must reuse summary without duplicating one_liner field',
        );
      }

      // MCP snapshot matches REST guarantees
      const snapMcp = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
        project_id: 'snap-kb-proj',
      });
      assert.equal(snapMcp.isError, false);
      assert.equal(snapMcp.parsed.pending_knowledge_proposals_count, 4);
      assert.equal(snapMcp.parsed.context_index.length, 20);
      assert.ok(Buffer.byteLength(JSON.stringify(snapMcp.parsed), 'utf8') <= 15 * 1024);
    });
  });
});
