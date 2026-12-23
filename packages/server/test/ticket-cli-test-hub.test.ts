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

describe('APM-9: ticket-cli.mjs Test Hub subcommands & auto-fix ticket linkage', () => {
  let tmpDir: string;
  let instance: AppInstance;
  let server: ReturnType<typeof serve>;
  let baseUrl: string;
  let adminToken: string;
  let workerToken: string;
  let scopedOrchToken: string;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm9-cli-'));
    instance = createApp({
      dataDir: tmpDir,
      adminPassword: 'AdminPass#APM9!',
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
      id: 'proj-testhub',
      key_prefix: 'TH',
      name: 'TestHub Project',
    });
    await postJson('/api/projects', adminToken, {
      id: 'proj-other',
      key_prefix: 'OT',
      name: 'Other Project',
    });

    const tokRes = await postJson('/api/tokens', adminToken, {
      name: 'testhub-orch-cli',
      role: 'orchestrator',
      project_ids: ['proj-testhub'],
    });
    scopedOrchToken = String(tokRes.token);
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

  it('prints updated usage help with all Test Hub subcommands and source-test-* flags', async () => {
    const res = await runCli(['--help']);
    assert.equal(res.exitCode, 0);
    for (const expected of [
      'test-suites',
      'test-suite-get',
      'test-suite-import',
      'test-suite-export',
      'test-runs',
      'test-run-create',
      'test-run-status',
      'test-run-rerun',
      'test-run-lineage',
      'test-link-task',
      '--source-test-run-id',
      '--source-test-execution-id',
      '--source-test-case-key',
      '--allow-duplicate-test-ticket',
    ]) {
      assert.ok(res.stdout.includes(expected), `Expected --help to include ${expected}`);
    }
  });

  it('supports suite import/export round-trip (with prune) and suite lookup by key or UUID', async () => {
    const env = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: scopedOrchToken };
    const suiteFile = path.join(tmpDir, 'release-suite.json');
    const suitePayload = {
      suites: [
        {
          suite_key: 'release-gate',
          name: 'Release Gate Pipeline',
          description: 'Serial install smoke + parallel regression',
          default_rerun_mode: 'full',
          stages: [
            {
              stage_key: 'install-smoke',
              name: 'Install & Startup Smoke',
              stage_order: 10,
              mode: 'serial',
              failure_policy: 'block_immediately',
              cases: [
                {
                  case_key: 'cold-boot',
                  title: 'Cold boot within 3s',
                  priority: 0,
                  required_capabilities: ['macos'],
                  instructions: 'Launch app from clean state and measure startup latency.',
                  expected_criteria: {
                    passed: 'Main window renders < 2000ms',
                    warning: 'Main window renders 2000-3500ms',
                    failed: 'Crash or > 3500ms',
                  },
                },
                {
                  case_key: 'extra-temp-case',
                  title: 'Temporary case to prune',
                  priority: 2,
                },
              ],
            },
            {
              stage_key: 'feature-matrix',
              name: 'Parallel Feature Matrix',
              stage_order: 20,
              mode: 'parallel',
              failure_policy: 'finish_stage_then_block',
              cases: [
                {
                  case_key: 'export-pdf',
                  title: 'Export PDF report',
                  priority: 1,
                },
                {
                  case_key: 'export-csv',
                  title: 'Export CSV report',
                  priority: 1,
                },
              ],
            },
          ],
        },
      ],
    };
    fs.writeFileSync(suiteFile, JSON.stringify(suitePayload, null, 2), 'utf8');

    const importRes = await runCli(
      ['test-suite-import', '--project', 'proj-testhub', '--file', suiteFile],
      env,
    );
    assert.equal(importRes.exitCode, 0);
    assert.equal(importRes.json?.ok, true);
    assert.equal(importRes.json?.suites?.[0]?.suite_key, 'release-gate');
    assert.equal(importRes.json?.suites?.[0]?.cases?.created, 4);
    const suiteId = String(importRes.json?.suites?.[0]?.suite_id);

    // Prune the temporary case via --json-stdin and bare --prune flag
    suitePayload.suites[0].stages[0].cases = [suitePayload.suites[0].stages[0].cases[0]];
    const pruneRes = await runCli(
      ['test-suite-import', '--project', 'proj-testhub', '--json-stdin', '--prune'],
      env,
      JSON.stringify(suitePayload),
    );
    assert.equal(pruneRes.exitCode, 0);
    assert.equal(pruneRes.json?.prune, true);
    assert.equal(pruneRes.json?.suites?.[0]?.cases?.pruned, 1);

    // List suites & get suite by key and by UUID
    const listRes = await runCli(['test-suites', '--project', 'proj-testhub'], env);
    assert.equal(listRes.exitCode, 0);
    assert.equal(listRes.json?.count, 1);
    assert.equal(listRes.json?.suites?.[0]?.case_count, 3);

    const getByKey = await runCli(
      ['test-suite-get', '--project', 'proj-testhub', '--suite', 'release-gate'],
      env,
    );
    assert.equal(getByKey.exitCode, 0);
    assert.equal(getByKey.json?.suite?.id, suiteId);
    assert.equal(getByKey.json?.suite?.stages?.length, 2);

    const getById = await runCli(['test-suite-get', '--suite', suiteId], env);
    assert.equal(getById.exitCode, 0);
    assert.equal(getById.json?.suite?.suite_key, 'release-gate');

    // Export to file and round-trip re-import into proj-other using admin token
    const exportedPath = path.join(tmpDir, 'exported-suite.json');
    const exportRes = await runCli(
      [
        'test-suite-export',
        '--project',
        'proj-testhub',
        '--suite',
        'release-gate',
        '--out',
        exportedPath,
      ],
      env,
    );
    assert.equal(exportRes.exitCode, 0);
    assert.equal(exportRes.json?.format, 'agent-pm.test-suites/v1');
    assert.ok(fs.existsSync(exportedPath));

    const roundTripRes = await runCli(
      ['test-suite-import', '--project', 'proj-other', '--file', exportedPath],
      { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: adminToken },
    );
    assert.equal(roundTripRes.exitCode, 0);
    assert.equal(roundTripRes.json?.project_id, 'proj-other');
    assert.equal(roundTripRes.json?.suites?.[0]?.cases?.created, 3);
  });

  it('drives multi-round test run, bidirectional fix-ticket linking, 409 dedup, from_failed rerun & lineage via CLI', async () => {
    const orchEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: scopedOrchToken };
    const workerEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: workerToken };

    // 1. Create Round 1 test run via CLI
    const createRunRes = await runCli(
      [
        'test-run-create',
        '--project',
        'proj-testhub',
        '--suite',
        'release-gate',
        '--version',
        '2.1.0',
        '--build-number',
        '2101',
        '--channel',
        'rc',
        '--commit',
        'a1b2c3d4',
        '--note',
        'RC1 automated test run',
      ],
      orchEnv,
    );
    assert.equal(createRunRes.exitCode, 0);
    assert.equal(createRunRes.json?.run?.test_task_id, 'TR-TH-1');
    assert.equal(createRunRes.json?.run?.round, 1);
    assert.equal(createRunRes.json?.run?.rerun_mode, 'full');

    // Helper for worker REST claim & report
    const workerPost = async (apiPath: string, body: unknown) => {
      const res = await fetch(`${baseUrl}${apiPath}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${workerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      assert.ok(res.ok, `Worker POST ${apiPath} failed with ${res.status}`);
      return (await res.json()) as Record<string, any>;
    };

    // Stage 1 serial case: report warning (must NOT block)
    const claim1 = await workerPost('/api/test-runs/TR-TH-1/claim', {
      agent_name: 'mac-runner-1',
      host: 'mac-vm-1',
      capabilities: ['macos'],
    });
    assert.equal(claim1.status, 'assigned');
    assert.equal(claim1.execution.case_key, 'cold-boot');

    await workerPost(`/api/test-executions/${claim1.execution.id}/report`, {
      result: 'warning',
      summary: 'Cold boot took 2450ms (within warning threshold)',
    });

    // Stage 2 parallel cases: both claimable concurrently; both fail under finish_stage_then_block
    const claim2a = await workerPost('/api/test-runs/TR-TH-1/claim', {
      agent_name: 'mac-runner-1',
      host: 'mac-vm-1',
      capabilities: ['macos'],
    });
    const claim2b = await workerPost('/api/test-runs/TR-TH-1/claim', {
      agent_name: 'mac-runner-2',
      host: 'mac-vm-2',
      capabilities: ['macos'],
    });
    assert.equal(claim2a.status, 'assigned');
    assert.equal(claim2b.status, 'assigned');
    assert.notEqual(claim2a.execution.id, claim2b.execution.id);

    // First failure puts stage in converging_to_block (run still running until second finishes)
    const rep2a = await workerPost(`/api/test-executions/${claim2a.execution.id}/report`, {
      result: 'failed',
      summary: 'Export font encoder crashed with NPE',
      error_detail: 'TypeError: Cannot read properties of null (reading "fontTable")',
    });
    assert.equal(rep2a.run.status, 'running');

    const rep2b = await workerPost(`/api/test-executions/${claim2b.execution.id}/report`, {
      result: 'failed',
      summary: 'CSV export failed due to shared exporter initialization error',
      error_detail: 'ExporterInitError: shared encoder unavailable',
    });
    assert.equal(rep2b.run.status, 'blocked');

    // 2. Worker can inspect test-run-status via CLI, and --out saves report JSON
    const reportOut = path.join(tmpDir, 'tr-th-1-status.json');
    const workerStatusRes = await runCli(
      ['test-run-status', '--test-task-id', 'TR-TH-1', '--out', reportOut],
      workerEnv,
    );
    assert.equal(workerStatusRes.exitCode, 0);
    assert.equal(workerStatusRes.json?.run?.status, 'blocked');
    assert.equal(workerStatusRes.json?.failures?.length, 2);
    assert.equal(workerStatusRes.json?.warnings_summary?.length, 1);
    assert.ok(fs.existsSync(reportOut));

    // 3. `status` CLI surfaces blocked_test_runs and 2 unlinked_failed_executions
    const projSnapRes = await runCli(['status', '--project', 'proj-testhub'], orchEnv);
    assert.equal(projSnapRes.exitCode, 0);
    assert.equal(projSnapRes.json?.blocked_test_runs?.length, 1);
    assert.equal(projSnapRes.json?.blocked_test_runs?.[0]?.test_task_id, 'TR-TH-1');
    assert.equal(projSnapRes.json?.unlinked_failed_executions?.length, 2);

    // 4. Create fix ticket for first failed execution via CLI + verify 409 dedup
    const createFixRes = await runCli(
      [
        'create',
        '--project',
        'proj-testhub',
        '--type',
        'bug',
        '--priority',
        'P0',
        '--title',
        'Fix shared exporter encoder initialization crash',
        '--ac',
        'Both PDF and CSV export succeed without encoder errors',
        '--source-test-execution-id',
        claim2a.execution.id,
      ],
      orchEnv,
    );
    assert.equal(createFixRes.exitCode, 0);
    assert.equal(createFixRes.json?.task?.key, 'TH-1');
    assert.equal(createFixRes.json?.task?.source_test_execution_id, claim2a.execution.id);

    const dupFixRes = await runCli(
      [
        'create',
        '--project',
        'proj-testhub',
        '--type',
        'bug',
        '--title',
        'Accidental duplicate fix ticket',
        '--source-test-execution-id',
        claim2a.execution.id,
      ],
      orchEnv,
    );
    assert.equal(dupFixRes.exitCode, 1);
    assert.equal(dupFixRes.json?.status, 409);
    assert.equal(dupFixRes.json?.error, 'DUPLICATE_TEST_FIX_TASK');

    // 5. Link second failed execution to the same root-cause fix ticket TH-1 via test-link-task
    const linkRes = await runCli(
      [
        'test-link-task',
        '--execution-id',
        claim2b.execution.id,
        '--key',
        'TH-1',
        '--note',
        'Same shared exporter root cause',
      ],
      orchEnv,
    );
    assert.equal(linkRes.exitCode, 0);
    assert.deepEqual(linkRes.json?.linked_task_keys, ['TH-1']);

    // Verify `get --key TH-1` shows both linked_test_executions and `status` now has 0 unlinked failures
    const taskDetailRes = await runCli(['get', '--key', 'TH-1'], orchEnv);
    assert.equal(taskDetailRes.exitCode, 0);
    assert.equal(taskDetailRes.json?.linked_test_executions?.length, 2);

    const projSnapAfterLink = await runCli(['status', '--project', 'proj-testhub'], orchEnv);
    assert.equal(projSnapAfterLink.exitCode, 0);
    assert.equal(projSnapAfterLink.json?.unlinked_failed_executions?.length, 0);

    // 6. Start Round 2 rerun in `from_failed` mode with new build metadata via CLI
    const rerunRes = await runCli(
      [
        'test-run-rerun',
        '--parent-run-id',
        'TR-TH-1',
        '--rerun-mode',
        'from_failed',
        '--version',
        '2.1.0',
        '--build-number',
        '2102',
        '--commit',
        'f5e6d7c8',
        '--note',
        'RC2 rerun from failed stage after TH-1 fix',
      ],
      orchEnv,
    );
    assert.equal(rerunRes.exitCode, 0);
    assert.equal(rerunRes.json?.run?.test_task_id, 'TR-TH-2');
    assert.equal(rerunRes.json?.run?.round, 2);
    assert.equal(rerunRes.json?.run?.rerun_mode, 'from_failed');
    assert.equal(rerunRes.json?.progress?.counts?.inherited, 1);

    // Execute only the 2 re-queued parallel cases in TR-TH-2
    for (let i = 0; i < 2; i++) {
      const c = await workerPost('/api/test-runs/TR-TH-2/claim', {
        agent_name: `mac-runner-${i + 1}`,
        host: `mac-vm-${i + 1}`,
        capabilities: ['macos'],
      });
      assert.equal(c.status, 'assigned');
      await workerPost(`/api/test-executions/${c.execution.id}/report`, {
        result: 'passed',
        summary: `${c.execution.case_key} passed on build 2102`,
      });
    }
    const doneClaim = await workerPost('/api/test-runs/TR-TH-2/claim', {
      agent_name: 'mac-runner-1',
      host: 'mac-vm-1',
      capabilities: ['macos'],
    });
    assert.equal(doneClaim.status, 'run_completed');
    assert.equal(doneClaim.run_status, 'passed_with_warnings');

    // 7. List runs & query lineage by test_task_id and by version
    const runsListRes = await runCli(
      ['test-runs', '--project', 'proj-testhub', '--status', 'passed_with_warnings'],
      orchEnv,
    );
    assert.equal(runsListRes.exitCode, 0);
    assert.equal(runsListRes.json?.count, 1);
    assert.equal(runsListRes.json?.runs?.[0]?.test_task_id, 'TR-TH-2');

    const lineageByRun = await runCli(['test-run-lineage', '--test-task-id', 'TR-TH-1'], orchEnv);
    assert.equal(lineageByRun.exitCode, 0);
    assert.equal(lineageByRun.json?.release_qualified, true);
    assert.equal(lineageByRun.json?.latest_status, 'passed_with_warnings');
    assert.equal(lineageByRun.json?.rounds?.length, 2);
    assert.equal(lineageByRun.json?.linked_tasks?.[0]?.key, 'TH-1');
    assert.equal(lineageByRun.json?.warnings_summary?.length, 1);
    assert.equal(lineageByRun.json?.warnings_summary?.[0]?.inherited, true);

    const lineageOut = path.join(tmpDir, 'lineage-2.1.0.json');
    const lineageByVer = await runCli(
      [
        'test-run-lineage',
        '--project',
        'proj-testhub',
        '--version',
        '2.1.0',
        '--out',
        lineageOut,
      ],
      orchEnv,
    );
    assert.equal(lineageByVer.exitCode, 0);
    assert.equal(lineageByVer.json?.release_qualified, true);
    assert.ok(fs.existsSync(lineageOut));
  });

  it('enforces RBAC (worker 403), project_ids scope (403), and local flag validation (exit 2)', async () => {
    const orchEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: scopedOrchToken };
    const workerEnv = { AGENT_PM_URL: baseUrl, AGENT_PM_TOKEN: workerToken };

    // Scoped orchestrator token denied on proj-other
    const crossProjRes = await runCli(['test-suites', '--project', 'proj-other'], orchEnv);
    assert.equal(crossProjRes.exitCode, 1);
    assert.equal(crossProjRes.json?.status, 403);
    assert.equal(crossProjRes.json?.error, 'PROJECT_SCOPE_DENIED');

    // Worker token denied on suite templates, test-runs list, and lineage
    for (const args of [
      ['test-suites', '--project', 'proj-testhub'],
      ['test-runs', '--project', 'proj-testhub'],
      ['test-run-lineage', '--test-task-id', 'TR-TH-1'],
    ]) {
      const denied = await runCli(args, workerEnv);
      assert.equal(denied.exitCode, 1);
      assert.equal(denied.json?.status, 403);
      assert.equal(denied.json?.error, 'FORBIDDEN');
    }

    // Local argument validation errors exit with code 2
    const badMode = await runCli(
      ['test-run-rerun', '--parent-run-id', 'TR-TH-1', '--rerun-mode', 'invalid_mode'],
      orchEnv,
    );
    assert.equal(badMode.exitCode, 2);
    assert.equal(badMode.json?.error, 'INVALID_RERUN_MODE');

    const missingLineage = await runCli(
      ['test-run-lineage', '--project', 'proj-testhub'],
      orchEnv,
    );
    assert.equal(missingLineage.exitCode, 2);
    assert.equal(missingLineage.json?.error, 'MISSING_LINEAGE_QUERY');
  });
});
