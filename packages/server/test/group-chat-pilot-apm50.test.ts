import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp, type AppInstance } from '../src/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

const SKILL_PATH = path.join(REPO_ROOT, 'skills', 'group-chat-router', 'SKILL.md');
const PILOT_REF_PATH = path.join(
  REPO_ROOT,
  'skills',
  'group-chat-router',
  'references',
  'agentpm-pilot-and-rollout.md',
);
const E2E_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'test-group-chat-routing-e2e.mjs');
const TEST_PLAN_PATH = path.join(
  REPO_ROOT,
  'docs',
  'testing',
  'apm-50-group-chat-pilot-test-plan.md',
);
const TEST_HUB_SUITE_PATH = path.join(
  REPO_ROOT,
  'docs',
  'testing',
  'apm-50-test-hub-suite.json',
);

function execNode(
  scriptPath: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [scriptPath, ...args],
      { timeout: 30_000, env: { ...process.env } },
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

describe('APM-50 group-chat-router thin skill, pilot rollout & E2E gate', () => {
  let tmpDir: string;
  let instance: AppInstance;
  let server: ReturnType<typeof serve>;
  let baseUrl: string;
  let adminToken: string;
  let orchestratorToken: string;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm50-'));
    instance = createApp({
      dataDir: tmpDir,
      adminPassword: 'test-admin-password',
      silentBootstrap: true,
      webDistDir: path.join(tmpDir, 'no-web-dist'),
    });

    const tokenFile = fs.readFileSync(path.join(tmpDir, 'bootstrap-tokens.txt'), 'utf8');
    const extract = (label: string): string => {
      const m = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
      assert.ok(m, `Missing ${label} token`);
      return m[1];
    };
    adminToken = extract('ADMIN');
    orchestratorToken = extract('ORCHESTRATOR');

    // Create pilot project `agentpm`
    const createProj = await instance.app.request('http://localhost/api/projects', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: 'agentpm',
        key_prefix: 'APM',
        name: 'AgentPM Pilot',
      }),
    });
    assert.equal(createProj.status, 201);

    await new Promise<void>((resolve) => {
      server = serve(
        {
          fetch: instance.app.fetch,
          hostname: '127.0.0.1',
          port: 0,
        },
        (info) => {
          baseUrl = `http://127.0.0.1:${info.port}`;
          resolve();
        },
      );
    });
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    try {
      instance.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('AC-1: thin group-chat-router SKILL.md is strictly <= 200 lines and covers all required guards', () => {
    assert.ok(fs.existsSync(SKILL_PATH), 'skills/group-chat-router/SKILL.md must exist');
    const content = fs.readFileSync(SKILL_PATH, 'utf8');
    const lines = content.split(/\r?\n/);
    assert.ok(
      lines.length <= 200,
      `SKILL.md must be <= 200 lines (got ${lines.length} lines)`,
    );

    // Parameterization & whitelist/exclusion guards
    assert.match(content, /\{\{project_id\}\}/);
    assert.match(content, /\{\{source_group_id\}\}/);
    assert.match(content, /\{\{main_bot\}\}/);
    assert.match(content, /bot-group-member-\*/);
    assert.match(content, /Home Chat/);
    assert.match(content, /gemini-agent-watcher/);
    assert.match(content, /Worker/);
    assert.match(content, /skip_light_interaction/);
    assert.match(content, /N:M/);
    assert.match(content, /总管2号/);
    assert.match(content, /方案 B/);
    assert.match(content, /route-group-chat\.mjs/);
    assert.match(content, /duplicate_noop/);
    assert.match(content, /rebuild_closed/);
    assert.match(content, /resume_active/);
  });

  it('AC-2: pilot & 2-group rollout reference covers AgentPM工作群 SOUL.md patch and frozen rollout checklist', () => {
    assert.ok(fs.existsSync(PILOT_REF_PATH), 'agentpm-pilot-and-rollout.md must exist');
    const content = fs.readFileSync(PILOT_REF_PATH, 'utf8');
    assert.match(content, /AgentPM工作群/);
    assert.match(content, /agentpm-main/);
    assert.match(content, /SOUL\.md/);
    assert.match(content, /方案 B/);
    assert.match(content, /卸载任务群/);
    assert.match(content, /SceneVoca任务组/);
    assert.match(content, /冻结/);
    assert.match(content, /回滚/);
  });

  it('AC-4: Test Hub suite JSON payload is valid and imports cleanly into AgentPM', async () => {
    assert.ok(fs.existsSync(TEST_PLAN_PATH), 'apm-50-group-chat-pilot-test-plan.md must exist');
    assert.ok(fs.existsSync(TEST_HUB_SUITE_PATH), 'apm-50-test-hub-suite.json must exist');

    const payload = JSON.parse(fs.readFileSync(TEST_HUB_SUITE_PATH, 'utf8'));
    assert.equal(payload.schema_version, 'agent-pm.test-suites/v1');

    const res = await instance.app.request(
      'http://localhost/api/projects/agentpm/test-suites/import',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${orchestratorToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
    );
    const body = (await res.json()) as any;
    assert.equal(res.status, 200, `Test Hub import failed: ${JSON.stringify(body)}`);
    assert.equal(body.suites?.[0]?.suite_key, 'apm-50-group-chat-pilot');
  });

  it('AC-3/AC-4/AC-5: E2E script refuses port 3200 and passes all 12 routing/guard/retry/idempotency checks', async () => {
    const prodGuard = await execNode(E2E_SCRIPT_PATH, [
      '--url',
      'http://127.0.0.1:3200',
      '--token',
      'apm_dummy',
    ]);
    assert.notEqual(prodGuard.code, 0, 'E2E script must refuse port 3200');
    assert.match(prodGuard.stderr, /3200/);

    const e2e = await execNode(E2E_SCRIPT_PATH, [
      '--url',
      baseUrl,
      '--token',
      orchestratorToken,
      '--project',
      'agentpm',
      '--mode',
      'mock',
      '--json',
    ]);
    assert.equal(e2e.code, 0, `E2E script failed:\nSTDOUT: ${e2e.stdout}\nSTDERR: ${e2e.stderr}`);
    const parsed = JSON.parse(e2e.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.project_id, 'agentpm');
    assert.equal(parsed.target_bot, 'agentpm-main');
    assert.equal(parsed.total_checks, 12);
  });

  it('Regression: resolves orca_chat_id via polled `bot chats` when Orca send returns only {ok,result:{messageId,next}} and avoids [[double]] brackets', async () => {
    const routeCli = path.join(REPO_ROOT, 'skills', 'agent-pm', 'scripts', 'route-group-chat.mjs');
    const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm50-delayed-orca-'));
    const stateFile = path.join(mockDir, 'state.json');
    const mockBin = path.join(mockDir, 'mock-orca-delayed.mjs');

    try {
      fs.writeFileSync(
        stateFile,
        JSON.stringify({
          postSendPolls: 0,
          sentSubjects: [],
          pendingChat: null,
          chats: [
            { id: 'home-id', title: 'Home', lastActivityAt: 1000, home: true, closed: false },
            {
              id: 'bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db',
              title: 'AgentPM工作群',
              lastActivityAt: 2000,
              home: false,
              closed: false,
            },
            {
              id: 'old-same-title-id',
              title: '[APM-50 延时测试] 独立对话标题',
              lastActivityAt: 3000,
              home: false,
              closed: false,
            },
          ],
        }),
        'utf8',
      );

      fs.writeFileSync(
        mockBin,
        `#!/usr/bin/env node
import fs from 'node:fs';
const statePath = process.env.DELAYED_ORCA_STATE;
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const argv = process.argv.slice(2);
const getFlag = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : ''; };

if (argv[0] === 'bot' && argv[1] === 'chats') {
  const includeAll = argv.includes('--all');
  if (!includeAll && state.pendingChat) {
    state.postSendPolls += 1;
    // Simulate delayed appearance: only materialize the new chat on the 2nd post-send poll
    if (state.postSendPolls >= 2) {
      state.chats.push(state.pendingChat);
      state.pendingChat = null;
    }
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  }
  const chats = state.chats.filter((c) => includeAll || !c.closed);
  console.log(JSON.stringify({ id: 'poll-req', ok: true, result: { bot: getFlag('--bot'), chats } }));
  process.exit(0);
}

const subject = getFlag('--subject');
state.sentSubjects.push(subject);
state.pendingChat = {
  id: 'fresh-real-orca-chat-999',
  title: subject,
  lastActivityAt: 999999,
  home: false,
  closed: false,
};
fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
console.log(JSON.stringify({ ok: true, result: { messageId: 'msg_real_shape_001', next: 'Delivered.' } }));
`,
        { mode: 0o755 },
      );

      const res = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
        execFile(
          process.execPath,
          [
            routeCli,
            'route',
            '-p',
            'agentpm',
            '--url',
            baseUrl,
            '--token',
            orchestratorToken,
            '--source',
            'group',
            '--group-id',
            'bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db',
            '--message-id',
            `delayed-poll-${Date.now()}`,
            '--orca-bin',
            mockBin,
            '--retry-delay-ms',
            '15',
            '--json',
            '--payload',
            JSON.stringify({
              sender: '老板',
              items: [
                {
                  title: '[APM-50 延时测试] 独立对话标题',
                  category: 'discussion',
                  summary: '验证 Orca 无 chatId 返回时通过 bot chats 轮询解析新 ID',
                  excerpt: '测试延迟 1 次轮询后才出现的独立对话绑定回写',
                },
              ],
            }),
          ],
          { timeout: 20_000, env: { ...process.env, DELAYED_ORCA_STATE: stateFile } },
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

      assert.equal(res.code, 0, `route CLI failed: ${res.stderr}`);
      const out = JSON.parse(res.stdout);
      assert.equal(out.ok, true);
      assert.equal(out.sent_count, 1);
      assert.equal(
        out.routes[0].orca_chat_id,
        'fresh-real-orca-chat-999',
        'Must resolve fresh chatId (not old-same-title-id, home-id, or group seat)',
      );

      const finalState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      assert.equal(finalState.postSendPolls, 2, 'Should have polled twice until new chat appeared');
      assert.equal(
        finalState.sentSubjects[0],
        '[APM-50 延时测试] 独立对话标题',
        'Must NOT double-wrap bracketed title into [[...]]',
      );

      // Verify persisted binding in AgentPM DB matches resolved chat_id & clean chat_title
      const bindRes = await instance.app.request(
        `http://localhost/api/projects/agentpm/conversations/topics/${encodeURIComponent(out.routes[0].topic_id)}/binding`,
        {
          headers: { Authorization: `Bearer ${orchestratorToken}` },
        },
      );
      assert.equal(bindRes.status, 200);
      const binding = (await bindRes.json()) as any;
      assert.equal(binding.orca_chat_id, 'fresh-real-orca-chat-999');
      assert.equal(binding.chat_status, 'active');
      assert.equal(binding.chat_title, '[APM-50 延时测试] 独立对话标题');
    } finally {
      fs.rmSync(mockDir, { recursive: true, force: true });
    }
  });
});
