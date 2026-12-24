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

describe('APM-15: ticket-cli.mjs Base+Variant preview, variant/scope/spec-ref runs & human pause/resume', () => {
  let tmpDir: string;
  let instance: AppInstance;
  let server: ReturnType<typeof serve>;
  let baseUrl: string;
  let adminToken: string;
  let workerToken: string;
  let orchToken: string;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm15-cli-'));
    instance = createApp({
      dataDir: tmpDir,
      adminPassword: 'AdminPass#APM15!',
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
      id: 'proj-apm15',
      key_prefix: 'AP',
      name: 'APM15 CLI Project',
    });

    const tokRes = await postJson('/api/tokens', adminToken, {
      name: 'apm15-orch-cli',
      role: 'orchestrator',
      project_ids: ['proj-apm15'],
    });
    orchToken = String(tokRes.token);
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

  it('prints usage help containing APM-15 subcommands and variant/scope/spec-ref flags', async () => {
    const res = await runCli(['--help']);
    assert.equal(res.exitCode, 0);
    for (const expected of [
      'test-suite-preview',
      'test-execution-pause',
      'test-execution-resume',
      '--variant VARIANT_KEY',
      '--scope full|delta_plus_smoke',
      '--spec-ref STR',
      '--checkpoint-key KEY',
      '--artifact-id ID',
      '--manual-results-file JSON_FILE',
    ]) {
      assert.ok(res.stdout.includes(expected), `Expected --help to include ${expected}`);
    }
  });

  it('imports Base+Variant 3-level suite and previews full & delta_plus_smoke via CLI', async () => {
    const env = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: orchToken };
    const suitePayload = {
      suites: [
        {
          suite_key: 'channel-release-gate',
          name: 'Channel Release Gate (Base+Variant)',
          default_rerun_mode: 'full',
          variants: [
            {
              variant_key: 'default',
              name: 'Default Standard Build',
              test_scope_default: 'full',
              params: {
                channel_id: 'official',
                promo_banner: false,
                payment_mode: 'none',
                boot_limit_ms: 2000,
              },
              overrides: [],
            },
            {
              variant_key: 'promo-base',
              name: 'Promo Channel Base',
              extends: 'default',
              test_scope_default: 'delta_plus_smoke',
              params: {
                promo_banner: true,
                payment_mode: 'wechat_qr',
              },
              overrides: [],
            },
            {
              variant_key: 'ch-1008',
              name: 'Channel 1008 Promo Build',
              extends: 'promo-base',
              test_scope_default: 'delta_plus_smoke',
              params: {
                channel_id: '1008',
                boot_limit_ms: 2500,
              },
              overrides: [
                {
                  op: 'add',
                  case_key: 'install-boot',
                  checkpoint: {
                    checkpoint_key: 'cp-ch1008-tag',
                    title: 'Verify channel tag 1008 in config',
                    expected: 'channel_id == {{params.channel_id}}',
                    verify_type: 'file',
                    execution_mode: 'automated',
                    required: true,
                    evidence_required: false,
                    smoke: false,
                  },
                },
              ],
            },
          ],
          stages: [
            {
              stage_key: 'stage-smoke',
              name: 'Install & Boot Smoke',
              stage_order: 10,
              mode: 'serial',
              failure_policy: 'block_immediately',
              smoke: true,
              cases: [
                {
                  case_key: 'install-boot',
                  title: 'Install & cold boot',
                  priority: 0,
                  smoke: true,
                  checkpoints: [
                    {
                      checkpoint_key: 'cp-boot-speed',
                      title: 'Cold boot latency within budget',
                      expected: 'Cold boot <= {{params.boot_limit_ms}}ms',
                      verify_type: 'telemetry',
                      execution_mode: 'automated',
                      required: true,
                      evidence_required: false,
                      smoke: true,
                    },
                    {
                      checkpoint_key: 'cp-qr-pay',
                      title: 'Real-device QR payment confirmation',
                      expected: 'Payment succeeds via {{params.payment_mode}}',
                      when: 'params.payment_mode != "none"',
                      verify_type: 'manual',
                      execution_mode: 'manual_signoff',
                      required: true,
                      evidence_required: false,
                      smoke: false,
                    },
                  ],
                },
              ],
            },
            {
              stage_key: 'stage-legacy-unchanged',
              name: 'Unchanged Deep Regression',
              stage_order: 20,
              mode: 'parallel',
              failure_policy: 'finish_stage_then_block',
              smoke: false,
              cases: [
                {
                  case_key: 'deep-static-check',
                  title: 'Static unchanging regression check',
                  priority: 2,
                  smoke: false,
                  checkpoints: [
                    {
                      checkpoint_key: 'cp-static',
                      title: 'Static helper check',
                      expected: 'Static module exits 0',
                      verify_type: 'command',
                      execution_mode: 'automated',
                      required: true,
                      smoke: false,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const impRes = await runCli(
      ['test-suite-import', '--project', 'proj-apm15', '--json-stdin'],
      env,
      JSON.stringify(suitePayload),
    );
    assert.equal(impRes.exitCode, 0);
    assert.equal(impRes.json?.ok, true);

    // Preview full scope via test-suite-preview
    const fullPreviewOut = path.join(tmpDir, 'preview-full.json');
    const fullRes = await runCli(
      [
        'test-suite-preview',
        '--project',
        'proj-apm15',
        '--suite',
        'channel-release-gate',
        '--variant',
        'ch-1008',
        '--scope',
        'full',
        '--out',
        fullPreviewOut,
      ],
      env,
    );
    assert.equal(fullRes.exitCode, 0);
    assert.deepEqual(fullRes.json?.inheritance_chain, ['default', 'promo-base', 'ch-1008']);
    assert.equal(fullRes.json?.scope, 'full');
    assert.equal(fullRes.json?.summary?.included_stages, 2);
    assert.equal(fullRes.json?.summary?.pruned_stages, 0);
    assert.ok(fs.existsSync(fullPreviewOut));

    // Preview delta_plus_smoke scope via alias `preview-derived`
    const deltaRes = await runCli(
      [
        'preview-derived',
        '--project',
        'proj-apm15',
        '--suite',
        'channel-release-gate',
        '--variant',
        'ch-1008',
        '--scope',
        'delta_plus_smoke',
      ],
      env,
    );
    assert.equal(deltaRes.exitCode, 0);
    assert.equal(deltaRes.json?.scope, 'delta_plus_smoke');
    assert.deepEqual(deltaRes.json?.pruned_stage_keys, ['stage-legacy-unchanged']);
    assert.equal(deltaRes.json?.summary?.included_stages, 1);
    assert.equal(deltaRes.json?.summary?.pruned_stages, 1);

    // Local validation rejects invalid scope with exit 2
    const badScope = await runCli(
      [
        'test-suite-preview',
        '--project',
        'proj-apm15',
        '--suite',
        'channel-release-gate',
        '--scope',
        'bogus',
      ],
      env,
    );
    assert.equal(badScope.exitCode, 2);
    assert.equal(badScope.json?.error, 'INVALID_SCOPE');
  });

  it('supports variant/scope/spec-ref on test-run-create & rerun, human pause/resume CLI & status surfacing', async () => {
    const orchEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: orchToken };
    const workerEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: workerToken };

    // 1. Create Test Run with --variant, --scope, --spec-ref
    const createRes = await runCli(
      [
        'test-run-create',
        '--project',
        'proj-apm15',
        '--suite',
        'channel-release-gate',
        '--version',
        '3.0.0',
        '--build-number',
        '3001',
        '--variant',
        'ch-1008',
        '--scope',
        'delta_plus_smoke',
        '--spec-ref',
        'spec/ch-1008-v3.md',
        '--note',
        'Channel 1008 delta+smoke run',
      ],
      orchEnv,
    );
    assert.equal(createRes.exitCode, 0);
    assert.equal(createRes.json?.run?.test_task_id, 'TR-AP-1');
    assert.equal(createRes.json?.run?.variant_key, 'ch-1008');
    assert.equal(createRes.json?.run?.scope, 'delta_plus_smoke');
    assert.equal(createRes.json?.run?.spec_ref, 'spec/ch-1008-v3.md');

    // 2. Worker claims execution
    const claimResp = await fetch(`${baseUrl}/api/test-runs/TR-AP-1/claim`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${workerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ agent_name: 'mac-runner-1', host: 'mac-vm-1' }),
    });
    assert.equal(claimResp.status, 200);
    const claimJson = (await claimResp.json()) as Record<string, any>;
    assert.equal(claimJson.status, 'assigned');
    const execId = String(claimJson.execution.id);

    // Upload a QR screenshot artifact via REST so we can pass --artifact-id
    const artResp = await fetch(`${baseUrl}/api/test-executions/${execId}/artifacts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${workerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        filename: 'qr-pay.txt',
        mime_type: 'text/plain',
        kind: 'log',
        content_base64: Buffer.from('QR URL ready for owner scan\n', 'utf8').toString('base64'),
      }),
    });
    assert.equal(artResp.status, 201);
    const artJson = (await artResp.json()) as Record<string, any>;
    const artId = String(artJson.artifact.id);

    // 3. Worker pauses execution for human via CLI `test-execution-pause`
    const pauseRes = await runCli(
      [
        'test-execution-pause',
        '--execution-id',
        execId,
        '--checkpoint-key',
        'cp-qr-pay',
        '--instruction',
        'Please scan QR code on real phone and confirm payment order',
        '--artifact-id',
        artId,
      ],
      workerEnv,
    );
    assert.equal(pauseRes.exitCode, 0);
    assert.equal(pauseRes.json?.execution?.status, 'waiting_for_human');
    assert.equal(pauseRes.json?.execution?.lease_expires_at, null);
    assert.equal(pauseRes.json?.execution?.waiting_checkpoint_key, 'cp-qr-pay');

    // 4. `status` and `test-run-status` surface waiting_human_executions, variant_key, scope, checkpoint_stats
    const snapRes = await runCli(['status', '--project', 'proj-apm15'], orchEnv);
    assert.equal(snapRes.exitCode, 0);
    assert.equal(snapRes.json?.waiting_human_executions?.length, 1);
    assert.equal(snapRes.json?.waiting_human_executions?.[0]?.execution_id, execId);
    assert.equal(snapRes.json?.waiting_human_executions?.[0]?.checkpoint_key, 'cp-qr-pay');
    assert.equal(snapRes.json?.waiting_human_executions?.[0]?.variant_key, 'ch-1008');
    assert.equal(snapRes.json?.active_test_runs?.[0]?.variant_key, 'ch-1008');
    assert.equal(snapRes.json?.active_test_runs?.[0]?.scope, 'delta_plus_smoke');
    assert.ok(snapRes.json?.active_test_runs?.[0]?.checkpoint_stats);

    const runStatusRes = await runCli(['test-run-status', '--test-task-id', 'TR-AP-1'], workerEnv);
    assert.equal(runStatusRes.exitCode, 0);
    assert.equal(runStatusRes.json?.waiting_human_executions?.length, 1);
    assert.equal(runStatusRes.json?.run?.variant_key, 'ch-1008');
    assert.equal(runStatusRes.json?.run?.spec_ref, 'spec/ch-1008-v3.md');
    assert.ok(runStatusRes.json?.checkpoint_stats);

    // 5. Worker is FORBIDDEN from resuming via CLI (403)
    const workerResume = await runCli(
      ['test-execution-resume', '--execution-id', execId, '--note', 'unauthorized resume'],
      workerEnv,
    );
    assert.equal(workerResume.exitCode, 1);
    assert.equal(workerResume.json?.status, 403);
    assert.equal(workerResume.json?.error, 'FORBIDDEN');

    // 6. Orchestrator resumes with --note and --manual-results-file
    const manualFile = path.join(tmpDir, 'manual-results.json');
    fs.writeFileSync(
      manualFile,
      JSON.stringify([
        {
          checkpoint_key: 'cp-qr-pay',
          status: 'passed',
          observed: 'Owner scanned QR on iPhone 15 Pro and payment order #99102 succeeded',
          artifact_ids: [artId],
        },
      ]),
      'utf8',
    );
    const orchResume = await runCli(
      [
        'test-execution-resume',
        '--execution-id',
        execId,
        '--note',
        'Owner confirmed payment completed',
        '--manual-results-file',
        manualFile,
      ],
      orchEnv,
    );
    assert.equal(orchResume.exitCode, 0);
    assert.equal(orchResume.json?.execution?.status, 'running');
    assert.equal(orchResume.json?.execution?.human_resumed, true);
    assert.ok(orchResume.json?.restored_lease_seconds >= 600);
    assert.equal(orchResume.json?.execution?.manual_checkpoint_results?.length, 1);

    // 7. Worker reports automated checkpoints; stored manual_checkpoint_results auto-merge!
    const repResp = await fetch(`${baseUrl}/api/test-executions/${execId}/report`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${workerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        result: 'passed',
        summary: 'All automated and manual checkpoints verified for ch-1008',
        checkpoint_results: [
          {
            checkpoint_key: 'cp-boot-speed',
            status: 'passed',
            observed: 'Cold boot measured at 1840ms <= 2500ms budget',
          },
          {
            checkpoint_key: 'cp-ch1008-tag',
            status: 'passed',
            observed: 'Config channel_id verified as "1008" on disk',
          },
        ],
      }),
    });
    assert.equal(repResp.status, 200);
    const repJson = (await repResp.json()) as Record<string, any>;
    assert.equal(repJson.run.status, 'passed');
    assert.equal(repJson.execution.checkpoint_stats.passed, 3);

    // 8. Rerun via CLI overriding --scope full & --spec-ref
    const rerunRes = await runCli(
      [
        'test-run-rerun',
        '--parent-run-id',
        'TR-AP-1',
        '--rerun-mode',
        'full',
        '--scope',
        'full',
        '--spec-ref',
        'spec/ch-1008-v3-final.md',
        '--build-number',
        '3002',
      ],
      orchEnv,
    );
    assert.equal(rerunRes.exitCode, 0);
    assert.equal(rerunRes.json?.run?.test_task_id, 'TR-AP-2');
    assert.equal(rerunRes.json?.run?.variant_key, 'ch-1008');
    assert.equal(rerunRes.json?.run?.scope, 'full');
    assert.equal(rerunRes.json?.run?.spec_ref, 'spec/ch-1008-v3-final.md');
  });
});
