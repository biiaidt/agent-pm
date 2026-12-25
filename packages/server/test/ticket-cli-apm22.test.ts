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

describe('APM-22: ticket-cli.mjs andon, dedupe-check, repro, compensate & measurements subcommands', () => {
  let tmpDir: string;
  let instance: AppInstance;
  let server: ReturnType<typeof serve>;
  let baseUrl: string;
  let adminToken: string;
  let orchToken: string;
  let workerToken: string;

  async function postJson(p: string, token: string, body: unknown) {
    const res = await fetch(`${baseUrl}${p}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as Record<string, any>) : {};
    return { status: res.status, data };
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm22-cli-'));
    instance = createApp({
      dataDir: tmpDir,
      adminPassword: 'AdminPass#APM22!',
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

    const proj = await postJson('/api/projects', adminToken, {
      id: 'proj-apm22',
      key_prefix: 'UI',
      name: 'APM22 CLI & UI Project',
    });
    assert.equal(proj.status, 201);

    const tok = await postJson('/api/tokens', adminToken, {
      name: 'apm22-orch-cli',
      role: 'orchestrator',
      project_ids: ['proj-apm22'],
    });
    assert.equal(tok.status, 201);
    orchToken = String(tok.data.token);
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

  it('supports layered --help with concrete Examples for all 5 APM-22 subcommands', async () => {
    const topHelp = await runCli(['--help']);
    assert.equal(topHelp.exitCode, 0);
    for (const cmd of ['andon', 'dedupe-check', 'repro', 'compensate', 'measurements']) {
      assert.ok(topHelp.stdout.includes(cmd), `Top --help missing ${cmd}`);
      const subHelp = await runCli([cmd, '--help']);
      assert.equal(subHelp.exitCode, 0, `${cmd} --help should exit 0`);
      assert.ok(subHelp.stdout.includes('Examples:'), `${cmd} --help must include Examples:`);
      assert.ok(subHelp.stdout.includes('--json'), `${cmd} --help must document --json`);
    }
  });

  it('fast-fails with exit code 2 and actionable example on missing required flags', async () => {
    const env = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: orchToken };
    const missingReason = await runCli(['andon', 'raise', '--scope', 'project', '--project', 'proj-apm22'], env);
    assert.equal(missingReason.exitCode, 2);
    assert.equal(missingReason.json?.error, 'MISSING_REASON');
    assert.ok(missingReason.json?.example, 'Expected actionable example on error');

    const missingComp = await runCli(['compensate', '--id', 'sub-1'], env);
    assert.equal(missingComp.exitCode, 2);
    assert.equal(missingComp.json?.error, 'MISSING_REASON');

    const missingRun = await runCli(['measurements', 'get'], env);
    assert.equal(missingRun.exitCode, 2);
    assert.equal(missingRun.json?.error, 'MISSING_RUN_ID');
  });

  it('executes andon status / dry-run / raise / clear (idempotent) and enforces worker 403 on clear', async () => {
    const orchEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: orchToken };
    const workerEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: workerToken };

    // Dry-run does not mutate state
    const dryRun = await runCli(
      ['andon', 'raise', '--scope', 'project', '--project', 'proj-apm22', '--reason', 'Dry run test', '--dry-run', '--json'],
      orchEnv,
    );
    assert.equal(dryRun.exitCode, 0);
    assert.equal(dryRun.json?.dry_run, true);

    const statusBefore = await runCli(['andon', 'status', '--project', 'proj-apm22', '--json'], orchEnv);
    assert.equal(statusBefore.exitCode, 0);
    assert.equal(statusBefore.json?.andon?.active, false);

    // Raise project Andon
    const raised = await runCli(
      ['andon', 'raise', '--scope', 'project', '--project', 'proj-apm22', '--reason', 'CI regression detected', '--json'],
      orchEnv,
    );
    assert.equal(raised.exitCode, 0);
    assert.equal(raised.json?.andon?.active, true);
    assert.equal(raised.json?.andon?.scope, 'project');
    assert.equal(raised.json?.andon?.reason, 'CI regression detected');

    // Status command also surfaces active Andon
    const snap = await runCli(['status', '--project', 'proj-apm22', '--json'], orchEnv);
    assert.equal(snap.exitCode, 0);
    assert.equal(snap.json?.andon?.active, true);

    // Worker cannot clear Andon (403)
    const workerClear = await runCli(
      ['andon', 'clear', '--scope', 'project', '--project', 'proj-apm22', '--yes', '--json'],
      workerEnv,
    );
    assert.equal(workerClear.exitCode, 1);
    assert.equal(workerClear.json?.status, 403);

    // Orchestrator clears Andon (and repeated clear is idempotent)
    const cleared1 = await runCli(
      ['andon', 'clear', '--scope', 'project', '--project', 'proj-apm22', '--note', 'Fixed', '--yes', '--json'],
      orchEnv,
    );
    assert.equal(cleared1.exitCode, 0);
    assert.equal(cleared1.json?.andon?.active, false);

    const cleared2 = await runCli(
      ['andon', 'clear', '--scope', 'project', '--project', 'proj-apm22', '--yes', '--json'],
      orchEnv,
    );
    assert.equal(cleared2.exitCode, 0);
    assert.equal(cleared2.json?.andon?.active, false);
  });

  it('executes dedupe-check, repro attempt/gate, and atomic compensate end-to-end via CLI', async () => {
    const orchEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: orchToken };

    // Create a submission with immutable source_coordinates & require_repro_gate=true
    const subRes = await postJson('/api/projects/proj-apm22/submissions', orchToken, {
      title: 'Web renderer crash ERR_SURFACE_LOST on modal',
      category: 'bug',
      description: 'Crashes when opening preview modal with ERR_SURFACE_LOST in player/renderer',
      source_coordinates: {
        platform: 'feishu',
        channel_id: 'oc_test_1',
        thread_id: 'om_thread_1',
        permalink: 'https://feishu.example.invalid/msg/om_thread_1',
      },
      triage_category: 'bug',
      error_signature: 'ERR_SURFACE_LOST',
      module_area: 'player/renderer',
      require_repro_gate: true,
    });
    assert.equal(subRes.status, 201);
    const subId = String(subRes.data.id);

    // 1. dedupe-check via CLI -> no_match initially
    const dedupe1 = await runCli(['dedupe-check', '--id', subId, '--json'], orchEnv);
    assert.equal(dedupe1.exitCode, 0);
    assert.equal(dedupe1.json?.classification, 'no_match');

    // 2. Two independent repro attempts via CLI -> upgrades gate to repro_confirmed
    const repro1 = await runCli(
      [
        'repro', 'attempt',
        '--id', subId,
        '--env', 'macOS 15 / Chrome 131',
        '--step', 'Open modal',
        '--step', 'Click preview',
        '--expected', 'Preview loads',
        '--observed', 'ERR_SURFACE_LOST crash',
        '--divergence', 'Canvas init returns null',
        '--cross-check', 'Console logged ERR_SURFACE_LOST',
        '--evidence', 'repro-1.png',
        '--reproduced', 'true',
        '--session-id', 'sess-alpha',
        '--json',
      ],
      orchEnv,
    );
    assert.equal(repro1.exitCode, 0);
    assert.equal(repro1.json?.submission?.repro_gate, 'reproducing');

    const repro2 = await runCli(
      [
        'repro', 'attempt',
        '--id', subId,
        '--env', 'macOS 15 / Chrome 131 (clean profile)',
        '--step', 'Open modal',
        '--step', 'Click preview',
        '--expected', 'Preview loads',
        '--observed', 'ERR_SURFACE_LOST crash',
        '--divergence', 'Canvas init returns null',
        '--cross-check', 'WebGL context lost event fired',
        '--evidence', 'repro-2.png',
        '--reproduced', 'true',
        '--session-id', 'sess-beta',
        '--json',
      ],
      orchEnv,
    );
    assert.equal(repro2.exitCode, 0);
    assert.equal(repro2.json?.submission?.repro_gate, 'repro_confirmed');

    // 3. Create linked fix ticket and approve submission
    const taskRes = await postJson('/api/projects/proj-apm22/tasks', orchToken, {
      title: 'Fix ERR_SURFACE_LOST on preview modal',
      type: 'bug',
      priority: 1,
      source_submission_id: subId,
    });
    assert.equal(taskRes.status, 201);
    const taskKey = String(taskRes.data.key);

    const revRes = await postJson(`/api/submissions/${subId}/review`, orchToken, {
      status: 'approved',
      linked_task_keys: [taskKey],
      review_note: 'Confirmed double repro',
    });
    assert.equal(revRes.status, 200);

    // 4. Dry-run compensate does not mutate
    const compDry = await runCli(
      ['compensate', '--id', subId, '--reason', 'Dry run rollback', '--dry-run', '--json'],
      orchEnv,
    );
    assert.equal(compDry.exitCode, 0);
    assert.equal(compDry.json?.dry_run, true);

    // 5. Execute atomic compensate via CLI -> cancels linked ticket and rolls back submission
    const comp = await runCli(
      [
        'compensate',
        '--id', subId,
        '--reason', 'Feishu receipt webhook 502 timeout',
        '--channel-error', 'HTTP 502 Bad Gateway',
        '--rollback-status', 'pending_review',
        '--json',
      ],
      orchEnv,
    );
    assert.equal(comp.exitCode, 0);
    assert.equal(comp.json?.compensated, true);
    assert.deepEqual(comp.json?.canceled_task_keys, [taskKey]);
    assert.equal(comp.json?.restored_status, 'pending_review');

    // 6. repro gate update via CLI
    const gateRes = await runCli(
      [
        'repro', 'gate',
        '--id', subId,
        '--state', 'owned_externally',
        '--external-owner', 'gpu-driver-team',
        '--json',
      ],
      orchEnv,
    );
    assert.equal(gateRes.exitCode, 0);
    assert.equal(gateRes.json?.submission?.repro_gate, 'owned_externally');
    assert.equal(gateRes.json?.submission?.external_owner, 'gpu-driver-team');
  });

  it('executes measurements record, get, check & audit-gate via CLI and surfaces fields in get', async () => {
    const orchEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: orchToken };

    // Create task with measurements_spec
    const taskRes = await postJson('/api/projects/proj-apm22/tasks', orchToken, {
      title: 'Optimize bundle size and verify line count',
      type: 'improvement',
      priority: 1,
      measurements_spec: [
        {
          name: 'bundle_kb',
          command: 'echo "420 KB"',
          parser: 'regex',
          regex_pattern: '(\\d+\\s*KB)',
          tolerance_fraction: 0.1,
        },
      ],
    });
    assert.equal(taskRes.status, 201);
    const taskKey = String(taskRes.data.key);

    // Claim & submit report with measurements_claims + verification_tier
    const claimRes = await postJson(`/api/tasks/${taskKey}/claim`, workerToken, {
      host: 'macos',
      agent_name: 'cli-test-worker',
      conversation_id: 'conv-apm22-meas',
    });
    assert.equal(claimRes.status, 201);
    const runId = String(claimRes.data.run.id);

    const reportRes = await postJson(`/api/runs/${runId}/report`, workerToken, {
      summary: 'Completed bundle optimization and verified unit tests cleanly.',
      conversation_id: 'conv-apm22-meas',
      requirement_matrix: [
        {
          criterion_id: 'AC-1',
          criterion_text: 'Bundle stays under 450 KB',
          status: 'met',
          test_case: 'Measured bundle output',
          result: '420 KB',
          evidence_refs: [],
        },
      ],
      implementation_diffs: [],
      no_diff_confirmed: true,
      build_results: [{ repo: 'agent-pm', command: 'npm run build', exit_code: 0 }],
      test_results: [{ level: 'L1_unit', name: 'unit', exit_code: 0, passed_count: 1, failed_count: 0, summary: '1/1 passed' }],
      diff_summary: { repos: [] },
      measurements_claims: [{ name: 'bundle_kb', before: '500 KB', op: '→', after: '420 KB' }],
      verification_tier: 'unit-test-verified',
    });
    assert.equal(reportRes.status, 200);

    // 1. Trigger sandboxed check via CLI
    const checkRes = await runCli(['measurements', 'check', '--run-id', runId, '--json'], orchEnv);
    assert.equal(checkRes.exitCode, 0);
    assert.equal(checkRes.json?.measurement_checks?.[0]?.outcome, 'match');

    // 2. Read persisted checks via CLI
    const getMeas = await runCli(['measurements', 'get', '--run-id', runId, '--json'], orchEnv);
    assert.equal(getMeas.exitCode, 0);
    assert.equal(getMeas.json?.measurement_checks?.length, 1);

    // 3. Record custom check via --json-stdin
    const recRes = await runCli(
      ['measurements', 'record', '--run-id', runId, '--json-stdin', '--json'],
      orchEnv,
      JSON.stringify({
        checks: [
          {
            name: 'bundle_kb',
            outcome: 'value-mismatch',
            claimed_after: '420 KB',
            measured: '520 KB',
            tolerance_fraction: 0.1,
            drift_fraction: 0.2381,
            detail: 'Diverged beyond 10% tolerance',
          },
        ],
      }),
    );
    assert.equal(recRes.exitCode, 0);
    assert.equal(recRes.json?.verification_gate?.allowed_to_pass, false);

    // 4. Inspect audit-gate via CLI
    const gateRes = await runCli(['measurements', 'audit-gate', '--run-id', runId, '--json'], orchEnv);
    assert.equal(gateRes.exitCode, 0);
    assert.equal(gateRes.json?.verification_gate?.allowed_to_pass, false);
    assert.equal(gateRes.json?.verification_gate?.effective_tier, 'unit-test-verified');

    // 5. ticket-cli get surfaces verification_tier, measurement_checks & verification_gate
    const taskDetailCli = await runCli(['get', '--key', taskKey, '--json'], orchEnv);
    assert.equal(taskDetailCli.exitCode, 0);
    assert.equal(taskDetailCli.json?.latest_run?.verification_tier, 'unit-test-verified');
    assert.equal(taskDetailCli.json?.latest_run?.measurement_checks?.length, 1);
  });
});
