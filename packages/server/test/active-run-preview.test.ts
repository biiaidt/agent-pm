import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { summarizeTaskDescription } from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';

interface TestEnv {
  dir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
}

function makeTempEnv(): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm5-test-'));
  const instance = createApp({
    dataDir: dir,
    adminPassword: 'AdminPass#APM5!',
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
  };
}

async function reqJson(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; data: Record<string, any> }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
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
  const data = text ? (JSON.parse(text) as Record<string, any>) : {};
  return { status: res.status, data };
}

describe('APM-5: Active Runs lightweight preview metadata & summary helper', () => {
  let env: TestEnv;

  before(() => {
    env = makeTempEnv();
  });

  after(() => {
    try {
      env.instance.close();
    } catch {
      // ignore
    }
    fs.rmSync(env.dir, { recursive: true, force: true });
  });

  it('1. summarizeTaskDescription strips markdown noise while preserving identifiers', () => {
    const md = [
      '## 使用反馈背景',
      '当前在查看 `active_runs` 列表时，**仅靠序号**很难看懂任务解决的问题。',
      '',
      '- 支持弹出 [轻量预览](https://example.com) 卡片',
      '1. 保留 `phase_note` 与 _斜体强调_ 信息',
      '---',
      '```ts',
      'const x = active_runs.length;',
      '```',
    ].join('\n');

    const summary = summarizeTaskDescription(md);
    assert.ok(!summary.includes('##'));
    assert.ok(!summary.includes('**'));
    assert.ok(!summary.includes('```'));
    assert.ok(!summary.includes('https://example.com'));
    assert.ok(summary.includes('active_runs'));
    assert.ok(summary.includes('phase_note'));
    assert.ok(summary.includes('轻量预览'));
    assert.ok(summary.includes('斜体强调'));

    const longText = '这是一个非常长的任务描述说明。'.repeat(40);
    const truncated = summarizeTaskDescription(longText, 80);
    assert.ok(truncated.length <= 80);
    assert.ok(truncated.endsWith('…'));

    assert.equal(summarizeTaskDescription(''), '');
    assert.equal(summarizeTaskDescription('   \n\n  '), '');
    assert.equal(summarizeTaskDescription(null), '');
  });

  it('2. snapshot active_runs and stale_runs carry backwards-compatible lightweight task fields', async () => {
    const createProj = await reqJson(env.instance, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: {
        id: 'preview-proj',
        key_prefix: 'PRV',
        name: 'Preview Project',
        max_concurrency: 3,
      },
    });
    assert.equal(createProj.status, 201);

    // Task 1: bug P0 with markdown description & explicit reporter_name
    const t1 = await reqJson(env.instance, '/api/projects/preview-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: '修复音频播放中断后进度条卡死的问题',
        type: 'bug',
        priority: 0,
        reporter_name: '林测试',
        description:
          '## 问题描述\n当网络在弱网环境下短暂抖动时，**音频播放器**进入 `stalled` 状态且不再触发 `timeupdate`。\n\n- 影响 iOS 与 Web 端\n- 需要自动恢复重试机制',
      },
    });
    assert.equal(t1.status, 201);

    // Task 2: feature P1 with empty reporter_name (created via orchestrator token)
    const t2 = await reqJson(env.instance, '/api/projects/preview-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: '新增离线词单批量导出能力',
        type: 'feature',
        priority: 1,
        description: '支持用户在弱网或离线模式下将已学习词单导出为 Markdown 与 CSV 文件，方便二次复习。',
      },
    });
    assert.equal(t2.status, 201);

    // Task 3: improvement P2 that will become stale
    const t3 = await reqJson(env.instance, '/api/projects/preview-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: '优化长列表虚拟滚动帧率',
        type: 'improvement',
        priority: 2,
        reporter_name: '陈架构',
        description: '超过 500 条记录时减少 DOM 节点渲染开销。',
      },
    });
    assert.equal(t3.status, 201);

    // Claim all 3 tasks
    const c1 = await reqJson(env.instance, '/api/tasks/PRV-1/claim', {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac-mini', agent_name: 'worker-alpha', conversation_id: 'conv-1', branch: 'fix/prv-1' },
    });
    assert.equal(c1.status, 201);
    const run1Id = c1.data.run.id as string;

    await reqJson(env.instance, `/api/runs/${run1Id}/heartbeat`, {
      method: 'POST',
      token: env.workerToken,
      body: { phase: 'coding', note: '正在补充弱网重试单元测试' },
    });

    const c2 = await reqJson(env.instance, '/api/tasks/PRV-2/claim', {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'win-build', agent_name: 'worker-beta', conversation_id: 'conv-2', branch: 'feat/prv-2' },
    });
    assert.equal(c2.status, 201);
    const run2Id = c2.data.run.id as string;

    await reqJson(env.instance, `/api/runs/${run2Id}/heartbeat`, {
      method: 'POST',
      token: env.workerToken,
      body: { phase: 'testing', note: '运行导出集成测试中' },
    });

    const c3 = await reqJson(env.instance, '/api/tasks/PRV-3/claim', {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'linux-ci', agent_name: 'worker-gamma', conversation_id: 'conv-3' },
    });
    assert.equal(c3.status, 201);
    const run3Id = c3.data.run.id as string;

    // Expire run 3 to verify stale_runs also carry lightweight task fields
    const past = new Date(Date.now() - 120_000).toISOString();
    env.instance.db
      .prepare('UPDATE agent_runs SET lease_expires_at = ? WHERE id = ?')
      .run(past, run3Id);

    const snapRes = await reqJson(env.instance, '/api/projects/preview-proj/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapRes.status, 200);
    assert.equal(snapRes.data.active_runs.length, 2);
    assert.equal(snapRes.data.stale_runs.length, 1);

    const r1 = snapRes.data.active_runs.find((r: any) => r.task_key === 'PRV-1');
    const r2 = snapRes.data.active_runs.find((r: any) => r.task_key === 'PRV-2');
    const r3 = snapRes.data.stale_runs.find((r: any) => r.task_key === 'PRV-3');
    assert.ok(r1 && r2 && r3);

    // Check existing + new lightweight fields on active run 1
    assert.equal(r1.status, 'coding');
    assert.equal(r1.agent_name, 'worker-alpha');
    assert.equal(r1.host, 'mac-mini');
    assert.equal(r1.phase_note, '正在补充弱网重试单元测试');
    assert.equal(r1.task_title, '修复音频播放中断后进度条卡死的问题');
    assert.equal(r1.task_type, 'bug');
    assert.equal(r1.task_priority, 0);
    assert.equal(r1.task_reporter_name, '林测试');
    assert.ok(typeof r1.task_summary === 'string' && r1.task_summary.length > 0);
    assert.ok(!r1.task_summary.includes('##'));
    assert.ok(!r1.task_summary.includes('**'));
    assert.ok(r1.task_summary.includes('stalled'));

    // Check active run 2 (no explicit reporter_name -> falls back to created_by_name)
    assert.equal(r2.status, 'testing');
    assert.equal(r2.task_title, '新增离线词单批量导出能力');
    assert.equal(r2.task_type, 'feature');
    assert.equal(r2.task_priority, 1);
    assert.equal(r2.task_reporter_name, 'bootstrap-orchestrator');
    assert.ok(r2.task_summary.includes('离线模式'));

    // Check stale run 3
    assert.equal(r3.is_stale, true);
    assert.equal(r3.task_title, '优化长列表虚拟滚动帧率');
    assert.equal(r3.task_type, 'improvement');
    assert.equal(r3.task_priority, 2);
    assert.equal(r3.task_reporter_name, '陈架构');
    assert.ok(r3.task_summary.includes('500'));

    // Verify MCP get_project_snapshot preserves contract & includes lightweight fields
    const mcpRes = await env.instance.app.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.orchestratorToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_project_snapshot',
          arguments: { project_id: 'preview-proj' },
        },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpText = await mcpRes.text();
    const mcpPayload = mcpText.startsWith('event:')
      ? JSON.parse(
          mcpText
            .split('\n')
            .find((line) => line.startsWith('data:'))!
            .slice(5)
            .trim(),
        )
      : JSON.parse(mcpText);
    const mcpSnap = JSON.parse(mcpPayload.result.content[0].text);
    const mcpRun1 = mcpSnap.active_runs.find((r: any) => r.task_key === 'PRV-1');
    assert.ok(mcpRun1);
    assert.equal(mcpRun1.task_title, '修复音频播放中断后进度条卡死的问题');
    assert.equal(mcpRun1.task_priority, 0);
    assert.equal(mcpRun1.task_type, 'bug');
    assert.equal(mcpRun1.task_reporter_name, '林测试');
    assert.ok(mcpRun1.task_summary.includes('stalled'));
  });
});
