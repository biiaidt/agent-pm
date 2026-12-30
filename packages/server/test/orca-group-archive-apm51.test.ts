import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp, type AppInstance } from '../src/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const ARCHIVE_CLI = path.join(REPO_ROOT, 'skills', 'agent-pm', 'scripts', 'orca-group-archive.mjs');
const SKILL_MD = path.join(REPO_ROOT, 'skills', 'agent-pm', 'SKILL.md');
const PILOT_DOC = path.join(REPO_ROOT, 'docs', 'testing', 'apm-51-group-archive-pilot.md');
const PS1_TEMPLATE = path.join(REPO_ROOT, 'scripts', 'templates', 'agentpm-group-archive.ps1');

const SEAT_MAIN = 'bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db';
const SEAT_COPILOT = 'bot-group-member-d80bb8fe-c930-4130-b0e8-59aeb901c536';
const HOME_CHAT_ID = '1584763b-82b0-4c4a-976c-477b33355c31';

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runArchiveCli(
  args: string[],
  envExtra: Record<string, string> = {},
): Promise<CliResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [ARCHIVE_CLI, ...args],
      {
        env: {
          ...process.env,
          AGENT_PM_TOKEN: '',
          AGENT_PM_WORKER_TOKEN: '',
          AGENT_PM_ORCHESTRATOR_TOKEN: '',
          AGENT_PM_URL: '',
          ...envExtra,
        },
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

function writeMockOrcaScript(tmpDir: string, fixturePath: string, logPath: string): string {
  const scriptPath = path.join(tmpDir, 'mock-orca.mjs');
  const source = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + '\\n', 'utf8');
if (args[0] !== 'agent' || args[1] !== 'read') {
  console.error(JSON.stringify({ ok: false, error: 'UNEXPECTED_SUBCOMMAND', args }));
  process.exit(1);
}
const seatId = args[2];
const fixtures = JSON.parse(fs.readFileSync(${JSON.stringify(fixturePath)}, 'utf8'));
const payload = fixtures[seatId];
if (!payload) {
  console.error(JSON.stringify({ ok: false, error: 'SEAT_NOT_FOUND', seatId }));
  process.exit(1);
}
console.log(JSON.stringify(payload));
`;
  fs.writeFileSync(scriptPath, source, 'utf8');
  return scriptPath;
}

async function reqJson(
  baseUrl: string,
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

describe('APM-51: 0-Token Orca group incremental archive CLI', () => {
  let tmpDir: string;
  let instance: AppInstance;
  let server: ReturnType<typeof serve>;
  let baseUrl: string;
  let adminToken: string;
  let workerToken: string;
  let fixturePath: string;
  let orcaCallLogPath: string;
  let mockOrcaBin: string;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm51-'));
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
    workerToken = extract('WORKER');

    server = serve({ fetch: instance.app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((resolve) => {
      if (server.listening) return resolve();
      server.once('listening', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Ensure agentpm project exists on the isolated test server
    const projRes = await reqJson(baseUrl, '/api/projects', {
      method: 'POST',
      token: adminToken,
      body: { id: 'agentpm', key_prefix: 'APM', name: 'AgentPM' },
    });
    assert.ok(projRes.status === 201 || projRes.status === 409);

    fixturePath = path.join(tmpDir, 'orca-fixtures.json');
    orcaCallLogPath = path.join(tmpDir, 'orca-calls.jsonl');
    mockOrcaBin = writeMockOrcaScript(tmpDir, fixturePath, orcaCallLogPath);
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    instance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('AC-1/AC-2: prints layered --help with examples and rejects missing required flags', async () => {
    const helpRes = await runArchiveCli(['--help']);
    assert.equal(helpRes.code, 0);
    assert.match(helpRes.stdout, /--project/);
    assert.match(helpRes.stdout, /--group-id/);
    assert.match(helpRes.stdout, /Examples:/);

    const noArgsRes = await runArchiveCli([]);
    assert.equal(noArgsRes.code, 2);

    const missingGroupRes = await runArchiveCli(['-p', 'agentpm', '--json']);
    assert.equal(missingGroupRes.code, 2);
    const missingGroupJson = JSON.parse(missingGroupRes.stdout);
    assert.equal(missingGroupJson.ok, false);
    assert.equal(missingGroupJson.error, 'MISSING_GROUP_ID');

    const missingProjRes = await runArchiveCli(['--group-id', SEAT_MAIN, '--json']);
    assert.equal(missingProjRes.code, 2);
    const missingProjJson = JSON.parse(missingProjRes.stdout);
    assert.equal(missingProjJson.ok, false);
    assert.equal(missingProjJson.error, 'MISSING_PROJECT');
  });

  it('AC-2/AC-4: strictly rejects Home Chat, Worker, poller, and non-group session IDs with GROUP_ID_NOT_ALLOWED', async () => {
    const forbiddenIds = [
      HOME_CHAT_ID,
      'orca_session_id:e97f24ae-f33a-434a-b5c2-5a78e64d8f7b',
      'cron-agentpm-poller',
      'bot:agentpm-main',
      'worker-session-123',
      'bot-group-member----',
    ];

    for (const badId of forbiddenIds) {
      const res = await runArchiveCli([
        '-p',
        'agentpm',
        '--group-id',
        badId,
        '--dry-run',
        '--json',
      ]);
      assert.equal(res.code, 2, `Expected exit code 2 for ${badId}`);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.error, 'GROUP_ID_NOT_ALLOWED');
      assert.equal(parsed.rejected_group_id, badId);
    }

    // Defense-in-depth: Orca returns a Home Chat orcaSessionId despite whitelisted CLI flag
    const spoofedSeat = 'bot-group-member-11111111-2222-3333-4444-555555555555';
    fs.writeFileSync(
      fixturePath,
      JSON.stringify({
        [spoofedSeat]: {
          ok: true,
          result: {
            orcaSessionId: HOME_CHAT_ID,
            kind: 'chat',
            agent: 'antigravity',
            source: 'chat',
            entries: [{ kind: 'message', role: 'user', text: 'Should never be ingested' }],
          },
        },
      }),
      'utf8',
    );
    const spoofRes = await runArchiveCli([
      '-p',
      'agentpm',
      '--group-id',
      spoofedSeat,
      '--orca-bin',
      mockOrcaBin,
      '--dry-run',
      '--json',
    ]);
    assert.equal(spoofRes.code, 2);
    const spoofJson = JSON.parse(spoofRes.stdout);
    assert.equal(spoofJson.error, 'GROUP_ID_NOT_ALLOWED');
  });

  it('AC-1/AC-2/AC-4: parses real orca format, strips wrappers/footnotes, deduplicates across dual seats, respects --dry-run, and persists incremental cursor', async () => {
    const cursorFile = path.join(tmpDir, 'cursor-dual-seat.json');
    const sharedBossMsgMain = [
      'You are responding in the shared group "AgentPM工作群".',
      'Room history below (oldest first):',
      '- 老板: 之前讨论过 APM-50',
      '',
      'Latest message from 老板:',
      '1+2 一起做，先把 0-Token 群消息增量采集脚本和单测落盘。',
      '',
      '[Agent mail from peer:peerconv_abc — 1 unread]',
    ].join('\n');

    // Second seat sees the EXACT same boss message with slightly different room history & no Agent mail footnote
    const sharedBossMsgCopilot = [
      'You are responding in the shared group "AgentPM工作群".',
      'Room history below:',
      '- agentpm-main: 已收到',
      '',
      'Latest message from 老板: 1+2 一起做，先把 0-Token 群消息增量采集脚本和单测落盘。',
    ].join('\n');

    const fixtures: Record<string, unknown> = {
      [SEAT_MAIN]: {
        ok: true,
        result: {
          orcaSessionId: SEAT_MAIN,
          kind: 'chat',
          agent: 'antigravity',
          source: 'chat',
          entries: [
            { kind: 'message', role: 'user', text: sharedBossMsgMain },
            { kind: 'tool', name: 'execute', state: 'completed' },
            { kind: 'message', role: 'assistant', text: '收到，立刻安排 APM-51 实现。' },
            { kind: 'message', role: 'user', text: '收到' },
            { kind: 'message', role: 'user', text: '收到' }, // Consecutive identical short reply must NOT collide!
            { kind: 'message', role: 'user', text: '[Agent mail: internal heartbeat only]' }, // Stripped -> empty
          ],
          limited: true,
          state: 'done',
        },
      },
      [SEAT_COPILOT]: {
        ok: true,
        result: {
          orcaSessionId: SEAT_COPILOT,
          kind: 'chat',
          agent: 'antigravity',
          source: 'chat',
          entries: [
            { kind: 'message', role: 'user', text: sharedBossMsgCopilot }, // Cross-seat duplicate of boss message!
            { kind: 'tool', name: 'read_file', state: 'completed' },
            { kind: 'message', role: 'assistant', text: 'Copilot 确认不抢发，保持方案 B 后台协作。' },
            { kind: 'message', role: 'user', text: '[老板]: 记得仅在 AgentPM工作群 试点，别碰卸载群。' },
          ],
          limited: false,
          state: 'done',
        },
      },
    };
    fs.writeFileSync(fixturePath, JSON.stringify(fixtures), 'utf8');
    fs.writeFileSync(orcaCallLogPath, '', 'utf8');

    // Step 1: --dry-run (with --limit 250 to verify clamp to 100) must NOT write to server or create cursor
    const dryRes = await runArchiveCli([
      '-p',
      'agentpm',
      '--group-id',
      SEAT_MAIN,
      '--group-id',
      SEAT_COPILOT,
      '--group-label',
      'AgentPM工作群',
      '--limit',
      '250',
      '--cursor-file',
      cursorFile,
      '--orca-bin',
      mockOrcaBin,
      '--url',
      baseUrl,
      '--token',
      workerToken,
      '--dry-run',
      '--json',
    ]);
    assert.equal(dryRes.code, 0, dryRes.stderr);
    const dryJson = JSON.parse(dryRes.stdout);
    assert.equal(dryJson.ok, true);
    assert.equal(dryJson.dry_run, true);
    assert.equal(dryJson.fetched, 10);
    assert.equal(dryJson.skipped_non_message, 2);
    assert.equal(dryJson.skipped_empty, 1);
    assert.equal(dryJson.deduped_in_batch, 1); // Boss message seen by both seats deduplicated!
    assert.equal(dryJson.skipped_seen, 0);
    assert.equal(dryJson.would_ingest, 6); // 1 shared boss + 1 main reply + 2x "收到" + 1 copilot reply + 1 copilot-only boss msg
    assert.equal(dryJson.ingested, 0);
    assert.equal(fs.existsSync(cursorFile), false, '--dry-run must NOT create cursor file');

    // Verify --limit was hard-clamped to 100 in actual `orca agent read` args
    const loggedCalls = fs
      .readFileSync(orcaCallLogPath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as string[]);
    assert.equal(loggedCalls.length, 2);
    assert.equal(loggedCalls[0][4], '100');

    // Verify server still has 0 messages after dry-run
    const beforeList = await reqJson(
      baseUrl,
      '/api/projects/agentpm/conversations/messages?source=group',
      { token: workerToken },
    );
    assert.equal(beforeList.status, 200);
    assert.equal(beforeList.data.total, 0);

    // Step 2: Real Run #1 -> ingests exactly 6 messages with ZERO cross-seat duplication
    const run1Res = await runArchiveCli([
      '-p',
      'agentpm',
      '--group-id',
      `${SEAT_MAIN},${SEAT_COPILOT}`,
      '--group-label',
      'AgentPM工作群',
      '--cursor-file',
      cursorFile,
      '--orca-bin',
      mockOrcaBin,
      '--url',
      baseUrl,
      '--token',
      workerToken,
      '--json',
    ]);
    assert.equal(run1Res.code, 0, run1Res.stderr);
    const run1Json = JSON.parse(run1Res.stdout);
    assert.equal(run1Json.ok, true);
    assert.equal(run1Json.dry_run, false);
    assert.equal(run1Json.fetched, 10);
    assert.equal(run1Json.skipped_non_message, 2);
    assert.equal(run1Json.skipped_empty, 1);
    assert.equal(run1Json.deduped_in_batch, 1);
    assert.equal(run1Json.ingested, 6);
    assert.equal(run1Json.added, 6);
    assert.equal(run1Json.server_deduplicated, 0);
    assert.equal(run1Json.rejected_422, 0);
    assert.equal(run1Json.failed, 0);
    assert.equal(fs.existsSync(cursorFile), true);

    const afterRun1 = await reqJson(
      baseUrl,
      '/api/projects/agentpm/conversations/messages?source=group&limit=50',
      { token: workerToken },
    );
    assert.equal(afterRun1.status, 200);
    assert.equal(afterRun1.data.total, 6);
    const contents = (afterRun1.data.messages as Array<{ content: string; sender: string; thread_key: string }>).map(
      (m) => m.content,
    );
    assert.equal(
      contents.filter((c) => c === '1+2 一起做，先把 0-Token 群消息增量采集脚本和单测落盘。').length,
      1,
      'Shared boss message must appear exactly once across dual seats',
    );
    assert.equal(
      contents.filter((c) => c === '收到').length,
      2,
      'Two consecutive "收到" replies must both be preserved via occurrence index',
    );
    assert.ok(
      contents.every((c) => !c.includes('You are responding in the shared group') && !c.includes('[Agent mail')),
      'Wrapper boilerplate and Agent mail footnotes should be stripped cleanly',
    );
    const sharedRow = (afterRun1.data.messages as Array<{ content: string; sender: string; thread_key: string }>).find(
      (m) => m.content.includes('1+2 一起做'),
    );
    assert.equal(sharedRow?.sender, '老板');
    assert.equal(sharedRow?.thread_key, 'AgentPM工作群');

    // Step 3: Repeat Run #2 with same entries -> cursor skips all, zero duplicates
    const run2Res = await runArchiveCli([
      '-p',
      'agentpm',
      '--group-id',
      `${SEAT_MAIN},${SEAT_COPILOT}`,
      '--group-label',
      'AgentPM工作群',
      '--cursor-file',
      cursorFile,
      '--orca-bin',
      mockOrcaBin,
      '--url',
      baseUrl,
      '--token',
      workerToken,
      '--json',
    ]);
    assert.equal(run2Res.code, 0, run2Res.stderr);
    const run2Json = JSON.parse(run2Res.stdout);
    assert.equal(run2Json.ok, true);
    assert.equal(run2Json.skipped_seen, 7); // 6 unique + 1 cross-seat occurrence already in seen_hashes
    assert.equal(run2Json.ingested, 0);
    assert.equal(run2Json.added, 0);

    // Step 4: Append 1 brand-new message -> incremental Run #3 ingests ONLY the 1 new message
    (fixtures[SEAT_MAIN] as any).result.entries.push({
      kind: 'message',
      role: 'user',
      text: '[老板]: 增量补发第 7 条测试消息',
    });
    fs.writeFileSync(fixturePath, JSON.stringify(fixtures), 'utf8');

    const run3Res = await runArchiveCli([
      '-p',
      'agentpm',
      '--group-id',
      `${SEAT_MAIN},${SEAT_COPILOT}`,
      '--group-label',
      'AgentPM工作群',
      '--cursor-file',
      cursorFile,
      '--orca-bin',
      mockOrcaBin,
      '--url',
      baseUrl,
      '--token',
      workerToken,
      '--json',
    ]);
    assert.equal(run3Res.code, 0, run3Res.stderr);
    const run3Json = JSON.parse(run3Res.stdout);
    assert.equal(run3Json.ok, true);
    assert.equal(run3Json.ingested, 1);
    assert.equal(run3Json.skipped_seen, 7);

    // Step 5: Delete cursor file and rerun -> server-side external_msg_id idempotency keeps total at 7
    fs.unlinkSync(cursorFile);
    const run4Res = await runArchiveCli([
      '-p',
      'agentpm',
      '--group-id',
      `${SEAT_MAIN},${SEAT_COPILOT}`,
      '--group-label',
      'AgentPM工作群',
      '--cursor-file',
      cursorFile,
      '--orca-bin',
      mockOrcaBin,
      '--url',
      baseUrl,
      '--token',
      workerToken,
      '--json',
    ]);
    assert.equal(run4Res.code, 0, run4Res.stderr);
    const run4Json = JSON.parse(run4Res.stdout);
    assert.equal(run4Json.ok, true);
    assert.equal(run4Json.ingested, 0);
    assert.equal(run4Json.server_deduplicated, 7);

    const finalList = await reqJson(
      baseUrl,
      '/api/projects/agentpm/conversations/messages?source=group&limit=50',
      { token: workerToken },
    );
    assert.equal(finalList.data.total, 7);
  });

  it('AC-2: redacts sensitive credentials locally before upload and stores [REDACTED] without raw secrets', async () => {
    const cursorFile = path.join(tmpDir, 'cursor-redact.json');
    const secretSeat = 'bot-group-member-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const rawApm = 'apm_0123456789abcdef0123456789abcdef0123';
    const rawSk = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    const rawGhp = 'ghp_1234567890abcdefghijklmnopqrstuvwx';
    const rawBearer = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig';

    fs.writeFileSync(
      fixturePath,
      JSON.stringify({
        [secretSeat]: {
          ok: true,
          result: {
            orcaSessionId: secretSeat,
            kind: 'chat',
            agent: 'antigravity',
            source: 'chat',
            entries: [
              {
                kind: 'message',
                role: 'user',
                text: `测试脱敏：${rawApm} / ${rawSk} / ${rawGhp} / Authorization: Bearer ${rawBearer} / password=mySecret999，api_key=abc_key_999，SECRET=top_secret_val`,
              },
              {
                kind: 'message',
                role: 'assistant',
                text: '普通正常回复不含密钥',
              },
            ],
          },
        },
      }),
      'utf8',
    );

    const res = await runArchiveCli([
      '-p',
      'agentpm',
      '--group-id',
      secretSeat,
      '--group-label',
      'RedactionTestGroup',
      '--cursor-file',
      cursorFile,
      '--orca-bin',
      mockOrcaBin,
      '--url',
      baseUrl,
      '--token',
      workerToken,
      '--json',
    ]);
    assert.equal(res.code, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.redacted, 1);
    assert.equal(out.ingested, 2);
    assert.equal(out.rejected_422, 0);
    assert.equal(out.failed, 0);

    const listRes = await reqJson(
      baseUrl,
      `/api/projects/agentpm/conversations/messages?source=group&thread_key=${encodeURIComponent('RedactionTestGroup')}`,
      { token: workerToken },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.total, 2);
    const redactedMsg = (listRes.data.messages as Array<{ content: string }>).find((m) =>
      m.content.includes('测试脱敏'),
    );
    assert.ok(redactedMsg);
    assert.ok(redactedMsg.content.includes('[REDACTED]'));
    for (const leaked of [rawApm, rawSk, rawGhp, rawBearer, 'mySecret999', 'abc_key_999', 'top_secret_val']) {
      assert.equal(
        redactedMsg.content.includes(leaked),
        false,
        `Raw secret "${leaked}" must NEVER reach AgentPM storage`,
      );
    }
  });

  it('AC-2: isolates server HTTP 422 responses per message without blocking normal messages in the same batch', async () => {
    const cursorFile = path.join(tmpDir, 'cursor-422.json');
    const seat422 = 'bot-group-member-42200000-1111-2222-3333-444444444444';
    const ingestedContents: string[] = [];

    // Controlled HTTP server returning 422 whenever any message in payload contains "TRIGGER_422_POISON"
    const mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const msgs = Array.isArray(body?.messages) ? body.messages : [];
        const hasPoison = msgs.some((m: { content?: string }) =>
          String(m.content || '').includes('TRIGGER_422_POISON'),
        );
        if (hasPoison) {
          res.writeHead(422, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: 'SECRET_LEAK_DETECTED',
              message: 'Simulated server 422 secret gate',
            }),
          );
          return;
        }
        for (const m of msgs) {
          ingestedContents.push(String(m.content));
        }
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            project_id: 'agentpm',
            inserted_count: msgs.length,
            skipped_count: 0,
            messages: [],
            skipped_external_ids: [],
          }),
        );
      });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const mockPort = (mockServer.address() as AddressInfo).port;
    const mockUrl = `http://127.0.0.1:${mockPort}`;

    try {
      fs.writeFileSync(
        fixturePath,
        JSON.stringify({
          [seat422]: {
            ok: true,
            result: {
              orcaSessionId: seat422,
              kind: 'chat',
              agent: 'antigravity',
              source: 'chat',
              entries: [
                { kind: 'message', role: 'user', text: '正常消息 A（批次首条）' },
                { kind: 'message', role: 'user', text: '包含服务端自定义规则 TRIGGER_422_POISON 的消息' },
                { kind: 'message', role: 'user', text: '正常消息 B（批次末条，不可被阻断）' },
              ],
            },
          },
        }),
        'utf8',
      );

      const res = await runArchiveCli([
        '-p',
        'agentpm',
        '--group-id',
        seat422,
        '--group-label',
        'Isolation422Group',
        '--cursor-file',
        cursorFile,
        '--orca-bin',
        mockOrcaBin,
        '--url',
        mockUrl,
        '--token',
        'test-token-placeholder',
        '--json',
      ]);

      assert.equal(res.code, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.equal(out.ok, true);
      assert.equal(out.fetched, 3);
      assert.equal(out.ingested, 2);
      assert.equal(out.rejected_422, 1);
      assert.equal(out.failed, 0);
      assert.deepEqual(ingestedContents, [
        '正常消息 A（批次首条）',
        '正常消息 B（批次末条，不可被阻断）',
      ]);

      // Repeat run skips all 3 (including isolated 422 message) without error loops
      const res2 = await runArchiveCli([
        '-p',
        'agentpm',
        '--group-id',
        seat422,
        '--group-label',
        'Isolation422Group',
        '--cursor-file',
        cursorFile,
        '--orca-bin',
        mockOrcaBin,
        '--url',
        mockUrl,
        '--token',
        'test-token-placeholder',
        '--json',
      ]);
      assert.equal(res2.code, 0);
      const out2 = JSON.parse(res2.stdout);
      assert.equal(out2.skipped_seen, 3);
      assert.equal(out2.ingested, 0);
      assert.equal(out2.rejected_422, 0);
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  it('AC-1: quietly returns added=0 when entries are empty', async () => {
    const cursorFile = path.join(tmpDir, 'cursor-empty.json');
    const emptySeat = 'bot-group-member-00000000-0000-0000-0000-000000000001';
    fs.writeFileSync(
      fixturePath,
      JSON.stringify({
        [emptySeat]: {
          ok: true,
          result: {
            orcaSessionId: emptySeat,
            kind: 'chat',
            agent: 'antigravity',
            source: 'chat',
            entries: [],
            limited: false,
            state: 'done',
          },
        },
      }),
      'utf8',
    );

    const res = await runArchiveCli([
      '-p',
      'agentpm',
      '--group-id',
      emptySeat,
      '--cursor-file',
      cursorFile,
      '--orca-bin',
      mockOrcaBin,
      '--url',
      baseUrl,
      '--token',
      workerToken,
      '--json',
    ]);
    assert.equal(res.code, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.fetched, 0);
    assert.equal(out.ingested, 0);
    assert.equal(out.added, 0);
  });

  it('AC-3: keeps skills/agent-pm/SKILL.md thin and ships Windows pilot guide + PS1 wrapper scoped to AgentPM工作群 only', () => {
    const skillLines = fs.readFileSync(SKILL_MD, 'utf8').split(/\r?\n/).length;
    assert.ok(skillLines <= 200, `SKILL.md must stay <= 200 lines, got ${skillLines}`);
    assert.match(fs.readFileSync(SKILL_MD, 'utf8'), /orca-group-archive\.mjs/);

    assert.equal(fs.existsSync(PILOT_DOC), true);
    const pilotContent = fs.readFileSync(PILOT_DOC, 'utf8');
    assert.match(pilotContent, new RegExp(SEAT_MAIN));
    assert.match(pilotContent, new RegExp(SEAT_COPILOT));
    assert.match(pilotContent, /AgentPM工作群/);
    assert.match(pilotContent, /严禁/);

    assert.equal(fs.existsSync(PS1_TEMPLATE), true);
    const ps1Content = fs.readFileSync(PS1_TEMPLATE, 'utf8');
    assert.match(ps1Content, new RegExp(SEAT_MAIN));
    assert.match(ps1Content, new RegExp(SEAT_COPILOT));
    assert.match(ps1Content, /orca-group-archive\.mjs/);
  });
});
