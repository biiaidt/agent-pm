import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { createApp, type AppInstance } from '../src/app.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_PATH = path.resolve(__dirname, '../../../skills/agent-pm-ticket/scripts/ticket-cli.mjs');

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  json: Record<string, any> | null;
}

async function runCli(
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
  stdinText?: string,
): Promise<CliResult> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.AGENT_PM_URL;
  delete env.AGENT_PM_TOKEN;
  delete env.AGENT_PM_DEFAULT_PROJECT;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }

  try {
    const child = execFileAsync(process.execPath, [CLI_PATH, ...args], {
      env,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (stdinText !== undefined && child.child.stdin) {
      child.child.stdin.write(stdinText);
      child.child.stdin.end();
    }
    const { stdout, stderr } = await child;
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(stdout) as Record<string, any>;
    } catch {
      json = null;
    }
    return { exitCode: 0, stdout, stderr, json };
  } catch (err: any) {
    const stdout = String(err.stdout ?? '');
    const stderr = String(err.stderr ?? '');
    let json: Record<string, any> | null = null;
    try {
      json = JSON.parse(stdout) as Record<string, any>;
    } catch {
      json = null;
    }
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout,
      stderr,
      json,
    };
  }
}

describe('APM-4: ticket-cli.mjs problem inbox & triage subcommands', () => {
  let tmpDir: string;
  let instance: AppInstance;
  let server: ReturnType<typeof serve>;
  let baseUrl: string;
  let adminToken: string;
  let orchestratorToken: string;
  let workerToken: string;
  let alphaScopedToken: string;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm4-cli-'));
    instance = createApp({
      dataDir: tmpDir,
      adminPassword: 'AdminPass#APM4!',
      silentBootstrap: true,
      webDistDir: path.join(tmpDir, 'no-web-dist'),
    });

    const tokenFile = fs.readFileSync(path.join(tmpDir, 'bootstrap-tokens.txt'), 'utf8');
    const extract = (label: string): string => {
      const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
      assert.ok(match, `Missing bootstrap token for ${label}`);
      return match[1];
    };
    adminToken = extract('ADMIN');
    orchestratorToken = extract('ORCHESTRATOR');
    workerToken = extract('WORKER');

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

    // Seed two projects and a scoped orchestrator token for proj-alpha only
    const postJson = async (p: string, token: string, body: unknown) => {
      const res = await fetch(`${baseUrl}${p}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      assert.ok(res.ok, `POST ${p} failed with ${res.status}`);
      return (await res.json()) as Record<string, any>;
    };

    await postJson('/api/projects', adminToken, {
      id: 'proj-alpha',
      key_prefix: 'AL',
      name: 'Alpha Project',
    });
    await postJson('/api/projects', adminToken, {
      id: 'proj-beta',
      key_prefix: 'BE',
      name: 'Beta Project',
    });

    const tokRes = await postJson('/api/tokens', adminToken, {
      name: 'alpha-triage-cli',
      role: 'orchestrator',
      project_ids: ['proj-alpha'],
    });
    alphaScopedToken = String(tokRes.token);
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    try {
      instance.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('prints updated usage help including submission triage subcommands', async () => {
    const res = await runCli(['--help']);
    assert.equal(res.exitCode, 0);
    assert.ok(res.stdout.includes('submissions'));
    assert.ok(res.stdout.includes('submission-get'));
    assert.ok(res.stdout.includes('submission-attachment'));
    assert.ok(res.stdout.includes('submission-review'));
    assert.ok(res.stdout.includes('--source-submission-id'));
    assert.ok(res.stdout.includes('--reporter-name'));
  });

  it('executes full CLI triage flow, attachment download, scope 403 & rejected note guard', async () => {
    // Seed a member and create submissions in Alpha & Beta with an attachment
    const createUser = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        username: 'tester1',
        display_name: '测试提交人',
        role: 'member',
        password: 'TesterPass#123',
      }),
    });
    assert.equal(createUser.status, 201);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'tester1', password: 'TesterPass#123' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0];

    const subA1 = (await (
      await fetch(`${baseUrl}/api/projects/proj-alpha/submissions`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '播放页切后台黑屏',
          category: 'bug',
          description: '切后台 5 秒返回后黑屏',
        }),
      })
    ).json()) as Record<string, any>;
    const subA2 = (await (
      await fetch(`${baseUrl}/api/projects/proj-alpha/submissions`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '描述模糊的问题',
          category: 'question',
          description: '不好用',
        }),
      })
    ).json()) as Record<string, any>;
    const subBeta = (await (
      await fetch(`${baseUrl}/api/projects/proj-beta/submissions`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Beta 保密问题',
          category: 'feature',
          description: '仅 Beta 可见',
        }),
      })
    ).json()) as Record<string, any>;

    const logText = '[ERROR] Audio surface lost after resume\n';
    const attRes = (await (
      await fetch(`${baseUrl}/api/submissions/${subA1.id}/attachments`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'resume.log',
          mime_type: 'text/plain',
          content_base64: Buffer.from(logText, 'utf8').toString('base64'),
        }),
      })
    ).json()) as Record<string, any>;
    const attId = String(attRes.attachment.id);

    const alphaEnv = {
      AGENT_PM_URL: baseUrl,
      AGENT_PM_TOKEN: alphaScopedToken,
    };

    // 1. status reports pending_submissions_count = 2
    const statusRes = await runCli(['status', '--project', 'proj-alpha'], alphaEnv);
    assert.equal(statusRes.exitCode, 0);
    assert.equal(statusRes.json?.ok, true);
    assert.equal(statusRes.json?.pending_submissions_count, 2);

    // 2. submissions scoped list (all-projects filters to proj-alpha only)
    const listAllRes = await runCli(['submissions', '--all-projects'], alphaEnv);
    assert.equal(listAllRes.exitCode, 0);
    assert.equal(listAllRes.json?.total, 2);
    assert.ok(listAllRes.json?.submissions.every((s: any) => s.project_id === 'proj-alpha'));

    // 3. Cross-project 403 enforcement via CLI
    const betaListRes = await runCli(['submissions', '--project', 'proj-beta'], alphaEnv);
    assert.equal(betaListRes.exitCode, 1);
    assert.equal(betaListRes.json?.status, 403);
    assert.equal(betaListRes.json?.error, 'PROJECT_SCOPE_DENIED');

    const betaGetRes = await runCli(['submission-get', '--id', subBeta.id], alphaEnv);
    assert.equal(betaGetRes.exitCode, 1);
    assert.equal(betaGetRes.json?.status, 403);

    // 4. Worker token denied 403 on submissions
    const workerListRes = await runCli(['submissions', '--project', 'proj-alpha'], {
      AGENT_PM_URL: baseUrl,
      AGENT_PM_TOKEN: workerToken,
    });
    assert.equal(workerListRes.exitCode, 1);
    assert.equal(workerListRes.json?.status, 403);

    // 5. submission-get & submission-attachment
    const detailRes = await runCli(['submission-get', '--id', subA1.id], alphaEnv);
    assert.equal(detailRes.exitCode, 0);
    assert.equal(detailRes.json?.submission?.id, subA1.id);
    assert.equal(detailRes.json?.submission?.attachments?.length, 1);

    const attInlineRes = await runCli(['submission-attachment', '--id', attId], alphaEnv);
    assert.equal(attInlineRes.exitCode, 0);
    assert.equal(attInlineRes.json?.text, logText);

    const savedPath = path.join(tmpDir, 'downloaded-resume.log');
    const attOutRes = await runCli(
      ['submission-attachment', '--id', attId, '--out', savedPath],
      alphaEnv,
    );
    assert.equal(attOutRes.exitCode, 0);
    assert.equal(fs.readFileSync(savedPath, 'utf8'), logText);

    // 6. submission-review -> in_review, create --source-submission-id, review -> approved
    const lockRes = await runCli(
      [
        'submission-review',
        '--id',
        subA1.id,
        '--status',
        'in_review',
        '--reviewer-name',
        'cli-triage-bot',
      ],
      alphaEnv,
    );
    assert.equal(lockRes.exitCode, 0);
    assert.equal(lockRes.json?.submission?.status, 'in_review');

    const createRes = await runCli(
      [
        'create',
        '--project',
        'proj-alpha',
        '--type',
        'bug',
        '--priority',
        'P1',
        '--title',
        '修复播放页切后台黑屏',
        '--ac',
        '切后台 5 秒返回后正常渲染',
        '--source-submission-id',
        subA1.id,
      ],
      alphaEnv,
    );
    assert.equal(createRes.exitCode, 0);
    assert.equal(createRes.json?.task?.key, 'AL-1');
    assert.equal(createRes.json?.task?.source_submission_id, subA1.id);
    assert.equal(createRes.json?.task?.reporter_name, '测试提交人');

    const approveRes = await runCli(
      [
        'submission-review',
        '--id',
        subA1.id,
        '--status',
        'approved',
        '--linked-task',
        'AL-1',
        '--note',
        '已拆解入库 AL-1',
        '--reviewer-name',
        'cli-triage-bot',
      ],
      alphaEnv,
    );
    assert.equal(approveRes.exitCode, 0);
    assert.equal(approveRes.json?.submission?.status, 'approved');
    assert.deepEqual(approveRes.json?.submission?.linked_task_keys, ['AL-1']);

    // 7. rejected without --note fails cleanly with exitCode 2; with --note succeeds
    const badReject = await runCli(
      ['submission-review', '--id', subA2.id, '--status', 'rejected'],
      alphaEnv,
    );
    assert.equal(badReject.exitCode, 2);
    assert.equal(badReject.json?.error, 'MISSING_REVIEW_NOTE');

    const okReject = await runCli(
      [
        'submission-review',
        '--id',
        subA2.id,
        '--status',
        'rejected',
        '--note',
        '请补充复现步骤与截图后重新提交',
      ],
      alphaEnv,
    );
    assert.equal(okReject.exitCode, 0);
    assert.equal(okReject.json?.submission?.status, 'rejected');

    // 8. list --reporter filters inherited reporter
    const byReporter = await runCli(
      ['list', '--project', 'proj-alpha', '--reporter', '测试提交人'],
      { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: orchestratorToken },
    );
    assert.equal(byReporter.exitCode, 0);
    assert.equal(byReporter.json?.count, 1);
    assert.equal(byReporter.json?.tasks?.[0]?.key, 'AL-1');
  });
});
