import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  VERIFICATION_TIERS,
  compareMeasurement,
  evaluateVerificationGate,
  isUiTask,
  parseMeasuredValue,
  parseMeasurementOutput,
  redactBody,
} from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';
import {
  MEASUREMENT_ENV_ALLOWLIST,
  buildMeasurementEnv,
  recheckMeasurements,
  runMeasurementCommand,
} from '../src/measurements.js';

interface TestEnv {
  tmpDir: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  cleanup: () => void;
}

function setupEnv(prefix = 'agent-pm-apm20-'): TestEnv {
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

async function reqJson(
  instance: AppInstance,
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
  } = {},
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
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
  return { status: res.status, data };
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

function baseReport(
  conversationId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    summary: 'Completed feature implementation and verified all required checks cleanly.',
    conversation_id: conversationId,
    requirement_matrix: [
      {
        criterion_id: 'AC-1',
        criterion_text: 'Core behavior verified',
        status: 'met',
        test_case: 'unit test suite',
        result: 'all passed',
        evidence_refs: [],
      },
    ],
    implementation_diffs: [],
    no_diff_confirmed: true,
    build_results: [{ repo: 'agent-pm', command: 'npm run build', exit_code: 0 }],
    test_results: [
      {
        level: 'L1_unit',
        name: 'unit suite',
        exit_code: 0,
        passed_count: 10,
        failed_count: 0,
        summary: 'All passed',
      },
    ],
    diff_summary: {
      repos: [
        {
          repo: 'agent-pm',
          files_changed: 2,
          insertions: 40,
          deletions: 5,
          changed_files: ['packages/server/src/service.ts'],
          touched_existing_tests: false,
        },
      ],
    },
    ...overrides,
  };
}

function basePassAudit(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    auditor_conversation_id: 'conv-auditor-apm20',
    auditor_evidence_summary: {
      tool_call_count: 4,
      image_read_count: 1,
      transcript_host: 'test-runner',
    },
    rationality: { status: 'pass', notes: 'Implementation matches design.' },
    completeness: { status: 'pass', missing_items: [], notes: 'All ACs verified.' },
    authenticity: {
      status: 'verified',
      transcript_checked: true,
      evidence_checked: true,
      notes: 'Verified transcript and command outputs.',
    },
    decision: 'pass',
    summary: 'Approved for device verification.',
    ...overrides,
  };
}

// =============================================================================
// AC-1: Redaction Engine Unit Tests
// =============================================================================
describe('APM-20 AC-1: redactBody unit tests', () => {
  it('redacts sensitive key-value assignments into key=[redacted] and is idempotent', () => {
    const raw = [
      'token=local_dev_tok_12345',
      'secret: "my-local-secret"',
      "password='p@ssword99'",
      'api_key=demo_key_789',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      'url=https://api.example.com/v1?api_key=query_secret_1&page=2',
    ].join('\n');

    const res = redactBody(raw);
    assert.equal(res.redacted, true);
    assert.ok(res.redaction_reasons.includes('sensitive_kv_redacted'));
    assert.match(res.text, /token=\[redacted\]/);
    assert.match(res.text, /secret=\[redacted\]/);
    assert.match(res.text, /password=\[redacted\]/);
    assert.match(res.text, /api_key=\[redacted\]/);
    assert.match(res.text, /Authorization=\[redacted\]/);
    assert.match(res.text, /\?api_key=\[redacted\]&page=2/);
    assert.ok(!res.text.includes('local_dev_tok_12345'));
    assert.ok(!res.text.includes('my-local-secret'));
    assert.ok(!res.text.includes('p@ssword99'));
    assert.ok(!res.text.includes('eyJhbGciOiJIUzI1NiJ9'));

    // Second pass must be idempotent with no reasons triggered
    const second = redactBody(res.text);
    assert.equal(second.text, res.text);
    assert.equal(second.redacted, false);
    assert.deepEqual(second.redaction_reasons, []);
  });

  it('redacts macOS /Users/, /workspace/, Windows C:\\Users\\, and .pnpm/ paths while keeping relative paths', () => {
    const raw = [
      'macOS path: /Users/alice/projects/agent-pm/packages/server/src/app.ts',
      'container path: /workspace/packages/shared/src/schemas.ts',
      'windows single: C:\\Users\\Administrator\\AppData\\Local\\app.log',
      'windows escaped: D:\\\\Users\\\\bob\\\\repo\\\\index.ts',
      'pnpm nested: node_modules/.pnpm/hono@4.7.0/node_modules/hono/dist/index.js',
      'pnpm bare: .pnpm/zod@3.24.2/lib/index.js',
      'repo relative: packages/server/src/service.ts',
    ].join('\n');

    const res = redactBody(raw);
    assert.equal(res.redacted, true);
    assert.deepEqual(res.redaction_reasons, ['host_path_redacted']);
    assert.ok(!res.text.includes('/Users/alice'));
    assert.ok(!res.text.includes('/workspace/packages'));
    assert.ok(!res.text.includes('C:\\Users\\Administrator'));
    assert.ok(!res.text.includes('D:\\\\Users\\\\bob'));
    assert.ok(!res.text.includes('.pnpm/'));
    // Relative repo path stays intact
    assert.ok(res.text.includes('repo relative: packages/server/src/service.ts'));
    const pathMarkerCount = (res.text.match(/\[redacted-path\]/g) ?? []).length;
    assert.equal(pathMarkerCount, 6);
  });

  it('redacts bare 40-char SHA outside backticks while exempting inline and fenced backtick SHAs', () => {
    const bareSha = '781bacead6ed820715e33522559569af67fd2336';
    const inlineSha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const fencedSha = 'fedcba9876543210fedcba9876543210fedcba98';
    const sha256 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const raw = [
      `Bare commit ${bareSha} leaked outside backticks.`,
      `Inline code \`${inlineSha}\` is exempt.`,
      '```text',
      `Fenced block ${fencedSha} is also exempt.`,
      '```',
      `Full sha256 ${sha256} and short sha 781bace stay untouched.`,
    ].join('\n');

    const res = redactBody(raw);
    assert.equal(res.redacted, true);
    assert.deepEqual(res.redaction_reasons, ['bare_sha_redacted']);
    assert.ok(!res.text.includes(bareSha));
    assert.ok(res.text.includes('Bare commit [redacted-sha] leaked outside backticks.'));
    assert.ok(res.text.includes(`\`${inlineSha}\``));
    assert.ok(res.text.includes(fencedSha));
    assert.ok(res.text.includes(sha256));
    assert.ok(res.text.includes('781bace'));

    // Backtick-only SHA produces zero redaction reasons
    const exemptOnly = redactBody(`Verified commit \`${inlineSha}\` cleanly.`);
    assert.equal(exemptOnly.redacted, false);
    assert.deepEqual(exemptOnly.redaction_reasons, []);
  });

  it('flags >= 5 module log prefix lines as log_flood_detected and body exceeding maxLength as body_too_long', () => {
    const fourLogLines = [
      '[agent-pm] boot 1',
      '[agent-pm] boot 2',
      '[agent-pm] boot 3',
      '[agent-pm] boot 4',
    ].join('\n');
    const res4 = redactBody(fourLogLines);
    assert.equal(res4.redacted, false);
    assert.deepEqual(res4.redaction_reasons, []);

    const fiveLogLines = [
      '[agent-pm] boot 1',
      '[vite] transform 2',
      '2026-12-25T10:00:00Z [worker] step 3',
      'INFO: connection established',
      'DEBUG [db]: migration ok',
    ].join('\n');
    const res5 = redactBody(fiveLogLines);
    assert.equal(res5.redacted, true);
    assert.ok(res5.redaction_reasons.includes('log_flood_detected'));

    // Acceptance criteria tags [AC-1]..[AC-5] must not falsely trigger log flood
    const acLines = [
      '[AC-1] Redaction engine works',
      '[AC-2] Measurements compare works',
      '[AC-3] Sandbox isolation works',
      '[AC-4] Verification tier gate works',
      '[AC-5] Tests pass cleanly',
    ].join('\n');
    const resAc = redactBody(acLines);
    assert.equal(resAc.redacted, false);
    assert.deepEqual(resAc.redaction_reasons, []);

    // Excessive length detection & truncation
    const longBody = 'x'.repeat(250);
    const resLong = redactBody(longBody, { maxLength: 100 });
    assert.equal(resLong.redacted, true);
    assert.ok(resLong.redaction_reasons.includes('body_too_long'));
    assert.ok(resLong.text.length <= 100);
    assert.ok(resLong.text.endsWith('...[redacted-truncated]'));
  });
});

// =============================================================================
// AC-2: Measurement Parser & Comparator Unit Tests
// =============================================================================
describe('APM-20 AC-2: parseMeasuredValue, parseMeasurementOutput & compareMeasurement', () => {
  it('parses unit-bearing numbers and non-numeric values accurately', () => {
    assert.deepEqual(parseMeasuredValue('2.41 MB'), {
      raw: '2.41 MB',
      numeric: 2.41,
      unit: 'MB',
      normalizedUnit: 'mb',
    });
    assert.deepEqual(parseMeasuredValue('84 passing'), {
      raw: '84 passing',
      numeric: 84,
      unit: 'passing',
      normalizedUnit: 'passing',
    });
    assert.deepEqual(parseMeasuredValue('1,250 ms'), {
      raw: '1,250 ms',
      numeric: 1250,
      unit: 'ms',
      normalizedUnit: 'ms',
    });
    assert.equal(parseMeasuredValue('v2.1.0-green'), null);
  });

  it('parses wc-l and regex command outputs properly', () => {
    assert.deepEqual(parseMeasurementOutput('  42 packages/server/src/app.ts\n', 'wc-l'), {
      ok: true,
      value: '42',
    });
    assert.deepEqual(parseMeasurementOutput('a.ts\nb.ts\nc.ts\n', 'wc-l', { unit: 'files' }), {
      ok: true,
      value: '3 files',
    });
    assert.deepEqual(
      parseMeasurementOutput('Summary: 84 passing, 0 failing\n', 'regex', {
        regexPattern: '(\\d+\\s+passing)',
      }),
      { ok: true, value: '84 passing' },
    );
    const failed = parseMeasurementOutput('no matching metrics here', 'regex', {
      regexPattern: 'bundle=(\\d+\\.\\d+ MB)',
    });
    assert.equal(failed.ok, false);
  });

  it('enforces tolerance boundaries, rejects unit mismatches, supports operators and exact strings', () => {
    // Exact boundary at 10% tolerance -> match
    const boundaryOk = compareMeasurement({
      claimed: '100 ms',
      measured: '110 ms',
      toleranceFraction: 0.1,
      op: '→',
    });
    assert.equal(boundaryOk.outcome, 'match');
    assert.equal(boundaryOk.drift_fraction, 0.1);

    // Slightly beyond 10% tolerance -> value-mismatch
    const boundaryFail = compareMeasurement({
      claimed: '100 ms',
      measured: '110.1 ms',
      toleranceFraction: 0.1,
      op: '→',
    });
    assert.equal(boundaryFail.outcome, 'value-mismatch');
    assert.equal(boundaryFail.drift_fraction, 0.101);

    // Floating-point boundary (2.41 MB + 10% = 2.651 MB) -> match
    const floatBoundary = compareMeasurement({
      claimed: '2.41 MB',
      measured: '2.651 MB',
      toleranceFraction: 0.1,
      op: '→',
    });
    assert.equal(floatBoundary.outcome, 'match');
    assert.equal(floatBoundary.drift_fraction, 0.1);

    // Unit mismatch interception (MB vs KB, MB vs unitless, passing vs failing)
    const mbVsKb = compareMeasurement({
      claimed: '2.41 MB',
      measured: '2.41 KB',
      toleranceFraction: 0.1,
    });
    assert.equal(mbVsKb.outcome, 'value-mismatch');
    assert.equal(mbVsKb.drift_fraction, null);
    assert.match(mbVsKb.detail, /unit mismatch/i);

    const unitVsBare = compareMeasurement({
      claimed: '2.41 MB',
      measured: '2.41',
      toleranceFraction: 0.1,
    });
    assert.equal(unitVsBare.outcome, 'value-mismatch');
    assert.equal(unitVsBare.drift_fraction, null);

    // Zero baseline edge case
    assert.equal(compareMeasurement({ claimed: '0', measured: '0' }).outcome, 'match');
    assert.equal(compareMeasurement({ claimed: '0', measured: '1' }).outcome, 'value-mismatch');

    // Inequality operators
    assert.equal(
      compareMeasurement({ claimed: '2.50 MB', measured: '2.41 MB', op: '<=' }).outcome,
      'match',
    );
    assert.equal(
      compareMeasurement({ claimed: '2.50 MB', measured: '2.60 MB', op: '<=' }).outcome,
      'value-mismatch',
    );
    assert.equal(
      compareMeasurement({ claimed: '80 passing', measured: '84 passing', op: '>=' }).outcome,
      'match',
    );
    assert.equal(
      compareMeasurement({ claimed: '80 passing', measured: '79 passing', op: '>=' }).outcome,
      'value-mismatch',
    );
    assert.equal(compareMeasurement({ claimed: '10 ms', measured: '9 ms', op: '<' }).outcome, 'match');
    assert.equal(compareMeasurement({ claimed: '10 ms', measured: '10 ms', op: '<' }).outcome, 'value-mismatch');
    assert.equal(compareMeasurement({ claimed: '10 ms', measured: '11 ms', op: '>' }).outcome, 'match');

    // Exact string comparison fallback
    assert.equal(
      compareMeasurement({ claimed: 'status-green', measured: 'status-green', op: '==' }).outcome,
      'match',
    );
    assert.equal(
      compareMeasurement({ claimed: 'status-green', measured: 'status-red', op: '==' }).outcome,
      'value-mismatch',
    );

    // Missing claim
    assert.equal(compareMeasurement({ claimed: '', measured: '10' }).outcome, 'claim-missing');
  });
});

// =============================================================================
// AC-3: Sandboxed Measurement Execution (Env Allowlist + Temp HOME Cleanup)
// =============================================================================
describe('APM-20 AC-3: buildMeasurementEnv & sandboxed temp HOME execution', () => {
  it('buildMeasurementEnv keeps only minimal allowlist + sandboxed HOME and strips host secrets', () => {
    const fakeHostEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin:/bin',
      LANG: 'en_US.UTF-8',
      TZ: 'UTC',
      TERM: 'xterm-256color',
      HOME: '/Users/real-host-user',
      AWS_SECRET_ACCESS_KEY: 'super-secret-aws',
      OPENAI_API_KEY: 'sk-should-never-leak-12345678901234567890',
      AGENT_PM_TOKEN: 'apm_deadbeefdeadbeefdeadbeefdeadbeef',
      GITHUB_TOKEN: 'ghp_123456789012345678901234567890123456',
      SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
      CUSTOM_PRIVATE_VAR: 'do-not-expose',
    };

    const env = buildMeasurementEnv('/tmp/apm-meas-home-test', fakeHostEnv);
    assert.equal(env.HOME, '/tmp/apm-meas-home-test');
    assert.equal(env.TMPDIR, '/tmp/apm-meas-home-test');
    assert.equal(env.PATH, '/usr/bin:/bin');
    assert.equal(env.LANG, 'en_US.UTF-8');
    assert.equal(env.TZ, 'UTC');
    assert.equal(env.TERM, 'xterm-256color');

    for (const forbidden of [
      'AWS_SECRET_ACCESS_KEY',
      'OPENAI_API_KEY',
      'AGENT_PM_TOKEN',
      'GITHUB_TOKEN',
      'SSH_AUTH_SOCK',
      'CUSTOM_PRIVATE_VAR',
    ]) {
      assert.equal(forbidden in env, false, `Forbidden host env var "${forbidden}" leaked into sandbox`);
    }

    const allowedKeys = new Set([
      ...MEASUREMENT_ENV_ALLOWLIST,
      'HOME',
      'TMPDIR',
      'XDG_CONFIG_HOME',
      'XDG_CACHE_HOME',
      'XDG_DATA_HOME',
    ]);
    for (const key of Object.keys(env)) {
      assert.ok(allowedKeys.has(key), `Unexpected env key "${key}" in measurement sandbox`);
    }
  });

  it('executes commands in isolated temp HOME, hides host secrets/dotfiles, and removes temp HOME after success & failure', async () => {
    const customEnv: NodeJS.ProcessEnv = {
      ...process.env,
      APM20_HOST_SECRET_CANARY: 'top-secret-canary-value',
    };

    // 1. Success path: verify isolated HOME and absent canary, and verify cleanup after return
    const okRes = await runMeasurementCommand(
      'printf "HOME=%s\\nCANARY=%s\\n" "$HOME" "${APM20_HOST_SECRET_CANARY:-MISSING}" && touch "$HOME/marker.txt"',
      { baseEnv: customEnv },
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.exit_code, 0);
    assert.ok(okRes.sandbox_home.startsWith(os.tmpdir()));
    assert.notEqual(okRes.sandbox_home, process.env.HOME);
    assert.ok(okRes.stdout.includes(`HOME=${okRes.sandbox_home}`));
    assert.ok(okRes.stdout.includes('CANARY=MISSING'));
    assert.ok(!okRes.stdout.includes('top-secret-canary-value'));
    assert.equal(
      fs.existsSync(okRes.sandbox_home),
      false,
      'Temp sandbox HOME directory must be deleted after successful execution',
    );

    // 2. Failure path: non-zero exit must STILL delete temp HOME directory
    const failRes = await runMeasurementCommand('touch "$HOME/crash.txt" && exit 42', {
      baseEnv: customEnv,
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.exit_code, 42);
    assert.equal(
      fs.existsSync(failRes.sandbox_home),
      false,
      'Temp sandbox HOME directory must be deleted even after failed execution',
    );
  });

  it('recheckMeasurements returns all 5 outcomes accurately in sandbox', async () => {
    const checks = await recheckMeasurements(
      [
        {
          name: 'bundle_size',
          command: 'printf "dist/app.js 2.45 MB\\n"',
          parser: 'regex',
          regex_pattern: '(\\d+\\.\\d+\\s+MB)',
          tolerance_fraction: 0.1,
        },
        {
          name: 'passing_tests',
          command: 'printf "a\\nb\\nc\\nd\\n"',
          parser: 'wc-l',
          unit: 'passing',
          tolerance_fraction: 0.1,
        },
        {
          name: 'missing_metric',
          command: 'printf "10\\n"',
          parser: 'wc-l',
          tolerance_fraction: 0.1,
        },
        {
          name: 'broken_cmd',
          command: 'echo "stderr path /Users/alice/secret.key" >&2 && exit 2',
          parser: 'wc-l',
          tolerance_fraction: 0.1,
        },
        {
          name: 'unparseable_metric',
          command: 'printf "nothing here\\n"',
          parser: 'regex',
          regex_pattern: 'score=(\\d+)',
          tolerance_fraction: 0.1,
        },
      ],
      [
        { name: 'bundle_size', before: '3.10 MB', op: '→', after: '2.41 MB' },
        { name: 'passing_tests', op: '==', after: '84 passing' },
        { name: 'broken_cmd', op: '==', after: '1' },
        { name: 'unparseable_metric', op: '==', after: '99' },
      ],
    );

    const byName = new Map(checks.map((c) => [c.name, c]));
    assert.equal(byName.get('bundle_size')?.outcome, 'match');
    assert.ok((byName.get('bundle_size')?.drift_fraction ?? 1) < 0.02);

    assert.equal(byName.get('passing_tests')?.outcome, 'value-mismatch');
    assert.equal(byName.get('passing_tests')?.measured, '4 passing');
    assert.ok((byName.get('passing_tests')?.drift_fraction ?? 0) > 0.9);

    assert.equal(byName.get('missing_metric')?.outcome, 'claim-missing');

    assert.equal(byName.get('broken_cmd')?.outcome, 'command-failed');
    assert.equal(byName.get('broken_cmd')?.exit_code, 2);
    assert.ok(!byName.get('broken_cmd')?.detail?.includes('/Users/alice'));
    assert.ok(byName.get('broken_cmd')?.detail?.includes('[redacted-path]'));

    assert.equal(byName.get('unparseable_metric')?.outcome, 'parse-failed');
  });
});

// =============================================================================
// AC-1 ~ AC-4 Full Control-Plane REST & MCP Integration Tests
// =============================================================================
describe('APM-20 Integration: Redaction, Measurements, Five-Tier Verification & Audit Gates', () => {
  let env: TestEnv;
  const projectId = 'apm20-int';

  before(async () => {
    env = setupEnv('agent-pm-apm20-int-');
    const proj = await reqJson(env.instance, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: {
        id: projectId,
        key_prefix: 'A20',
        name: 'APM-20 Integration Project',
        max_concurrency: 4,
      },
    });
    assert.equal(proj.status, 201);
  });

  after(() => {
    env.cleanup();
  });

  it('AC-1 integration: sanitizes Run summary, failure handoff, Submission public display & exports while keeping 422 SECRET_LEAK_DETECTED', async () => {
    const bareSha = '11223344556677889900aabbccddeeff00112233';
    const exemptSha = 'ffeeddccbbaa00998877665544332211ffeeddcc';

    // 1. 422 SECRET_LEAK_DETECTED hard gate remains active on submission & run report
    const leakSub = await reqJson(env.instance, `/api/projects/${projectId}/submissions`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Leaky issue',
        description: 'Key is ghp_1234567890abcdefghij1234567890abcd',
      },
    });
    assert.equal(leakSub.status, 422);
    assert.equal(leakSub.data.error, 'SECRET_LEAK_DETECTED');

    // 2. Submission public display & export sanitize soft secrets, host paths, bare SHAs & log floods
    const subCreate = await reqJson(env.instance, `/api/projects/${projectId}/submissions`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Bug at /Users/dev/app.ts',
        description: [
          'Found token=dev_local_999 at C:\\Users\\dev\\repo\\main.ts',
          `Bare commit ${bareSha} vs backtick \`${exemptSha}\``,
          '[app] line 1',
          '[app] line 2',
          '[app] line 3',
          '[app] line 4',
          '[app] line 5',
        ].join('\n'),
      },
    });
    assert.equal(subCreate.status, 201);
    assert.ok(subCreate.data.title.includes('[redacted-path]'));
    assert.ok(!subCreate.data.title.includes('/Users/dev'));
    assert.ok(subCreate.data.description.includes('token=[redacted]'));
    assert.ok(subCreate.data.description.includes('[redacted-path]'));
    assert.ok(subCreate.data.description.includes('[redacted-sha]'));
    assert.ok(subCreate.data.description.includes(`\`${exemptSha}\``));
    assert.ok(subCreate.data.redaction_reasons.includes('sensitive_kv_redacted'));
    assert.ok(subCreate.data.redaction_reasons.includes('host_path_redacted'));
    assert.ok(subCreate.data.redaction_reasons.includes('bare_sha_redacted'));
    assert.ok(subCreate.data.redaction_reasons.includes('log_flood_detected'));

    // Submission export path carries sanitized records and aggregated redaction_reasons
    const subExport = await reqJson(
      env.instance,
      `/api/projects/${projectId}/submissions/export`,
      { token: env.orchestratorToken },
    );
    assert.equal(subExport.status, 200);
    assert.equal(subExport.data.format, 'agent-pm.submissions/v1');
    assert.ok(subExport.data.redaction_reasons.includes('sensitive_kv_redacted'));
    assert.ok(!JSON.stringify(subExport.data).includes('dev_local_999'));
    assert.ok(!JSON.stringify(subExport.data).includes(bareSha));

    // 3. Failure handoff redaction on abortRun
    const tFail = await reqJson(env.instance, `/api/projects/${projectId}/tasks`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Task for handoff redaction' },
    });
    assert.equal(tFail.status, 201);
    const claimFail = await reqJson(env.instance, `/api/tasks/${tFail.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac-test', agent_name: 'w-fail', conversation_id: 'conv-fail-1' },
    });
    assert.equal(claimFail.status, 201);

    const abortRes = await reqJson(env.instance, `/api/runs/${claimFail.data.run.id}/abort`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        reason: `Crash in /Users/dev/project/.pnpm/pkg/index.js with password=localpass and sha ${bareSha}`,
      },
    });
    assert.equal(abortRes.status, 200);
    const fh = abortRes.data.failure_handoff;
    assert.ok(!fh.truncated_error.includes('/Users/dev'));
    assert.ok(!fh.truncated_error.includes('localpass'));
    assert.ok(!fh.truncated_error.includes(bareSha));
    assert.ok(fh.truncated_error.includes('[redacted-path]'));
    assert.ok(fh.truncated_error.includes('password=[redacted]'));
    assert.ok(fh.truncated_error.includes('[redacted-sha]'));
    assert.ok(fh.redaction_reasons.includes('sensitive_kv_redacted'));
    assert.ok(fh.redaction_reasons.includes('host_path_redacted'));
    assert.ok(fh.redaction_reasons.includes('bare_sha_redacted'));

    // 4. Run summary redaction + 422 secret hard gate + Run export path
    const tRun = await reqJson(env.instance, `/api/projects/${projectId}/tasks`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Task for run summary redaction' },
    });
    const claimRun = await reqJson(env.instance, `/api/tasks/${tRun.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac-test', agent_name: 'w-run', conversation_id: 'conv-run-1' },
    });
    const runId = claimRun.data.run.id;

    // Strong secret still rejected with 422
    const leakReport = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-run-1', {
        summary: 'Leaked sk-ant-1234567890abcdefghij1234567890 in report summary.',
      }),
    });
    assert.equal(leakReport.status, 422);
    assert.equal(leakReport.data.error, 'SECRET_LEAK_DETECTED');

    // Soft sensitive kv + host path + bare sha are auto-redacted with reasons
    const cleanReport = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-run-1', {
        summary: `Fixed /workspace/server/app.ts with Authorization: Bearer localjwt999, bare ${bareSha}, exempt \`${exemptSha}\`.`,
        verification_tier: 'unit-test-verified',
      }),
    });
    assert.equal(cleanReport.status, 200);
    assert.ok(cleanReport.data.report.report.summary.includes('[redacted-path]'));
    assert.ok(cleanReport.data.report.report.summary.includes('Authorization=[redacted]'));
    assert.ok(cleanReport.data.report.report.summary.includes('[redacted-sha]'));
    assert.ok(cleanReport.data.report.report.summary.includes(`\`${exemptSha}\``));
    assert.deepEqual(
      cleanReport.data.report.redaction_reasons.sort(),
      ['bare_sha_redacted', 'host_path_redacted', 'sensitive_kv_redacted'],
    );

    const runExport = await reqJson(env.instance, `/api/runs/${runId}/export`, {
      token: env.orchestratorToken,
    });
    assert.equal(runExport.status, 200);
    assert.equal(runExport.data.format, 'agent-pm.run-export/v1');
    assert.ok(runExport.data.redaction_reasons.includes('sensitive_kv_redacted'));
    assert.ok(!JSON.stringify(runExport.data).includes('localjwt999'));
  });

  it('AC-2 & AC-4 integration: measurements_spec + claims + sandboxed re-check + audit gate blocks value-mismatch & claim-missing', async () => {
    // Create task with measurements_spec via MCP
    const created = await mcpCall(env.instance, env.orchestratorToken, 'create_task', {
      project_id: projectId,
      title: 'Optimize bundle size and test coverage',
      measurements_spec: [
        {
          name: 'bundle_size',
          command: 'printf "dist/app.js 2.44 MB\\n"',
          parser: 'regex',
          regex_pattern: '(\\d+\\.\\d+\\s+MB)',
          tolerance_fraction: 0.1,
        },
        {
          name: 'unit_tests',
          command: 'printf "84 passing\\n"',
          parser: 'regex',
          regex_pattern: '(\\d+\\s+passing)',
          tolerance_fraction: 0.05,
        },
      ],
    });
    assert.equal(created.isError, false);
    const taskKey = created.parsed.key;
    assert.equal(created.parsed.measurements_spec.length, 2);

    // Attempt 1: Worker omits unit_tests claim and misreports bundle_size -> gate blocks pass
    const claim1 = await reqJson(env.instance, `/api/tasks/${taskKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac-test', agent_name: 'w-meas-1', conversation_id: 'conv-meas-1' },
    });
    const run1Id = claim1.data.run.id;

    const rep1 = await reqJson(env.instance, `/api/runs/${run1Id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-meas-1', {
        verification_tier: 'unit-test-verified',
        measurements_claims: [
          { name: 'bundle_size', before: '3.10 MB', op: '→', after: '1.20 MB' },
          // intentionally missing unit_tests
        ],
      }),
    });
    assert.equal(rep1.status, 200);

    // Worker is forbidden (403) from recording measurement checks
    const workerCheckAttempt = await mcpCall(
      env.instance,
      env.workerToken,
      'record_measurement_checks',
      { run_id: run1Id, execute: true },
    );
    assert.equal(workerCheckAttempt.isError, true);
    assert.equal(workerCheckAttempt.parsed.error, 'FORBIDDEN');

    // Orchestrator triggers server-side sandboxed re-check via MCP
    const check1 = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'record_measurement_checks',
      { run_id: run1Id, execute: true },
    );
    assert.equal(check1.isError, false);
    assert.equal(check1.parsed.summary.total, 2);
    assert.equal(check1.parsed.summary.matched, 0);
    assert.equal(check1.parsed.summary.failed, 2);
    assert.equal(check1.parsed.verification_gate.allowed_to_pass, false);

    // Attempting to audit pass must be rejected with 422 MEASUREMENT_GATE_FAILED
    const badAuditPass = await reqJson(env.instance, `/api/runs/${run1Id}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassAudit({ verification_tier: 'unit-test-verified' }),
    });
    assert.equal(badAuditPass.status, 422);
    assert.equal(badAuditPass.data.error, 'MEASUREMENT_GATE_FAILED');

    // Orchestrator issues retry instead -> succeeds
    const retryAudit = await reqJson(env.instance, `/api/runs/${run1Id}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        ...basePassAudit(),
        completeness: { status: 'fail', missing_items: ['unit_tests claim'], notes: 'Re-measure' },
        decision: 'retry',
        retry_instructions: 'Submit accurate bundle_size and unit_tests claims.',
        verification_tier: 'verifier-failed',
      },
    });
    assert.equal(retryAudit.status, 200);
    assert.equal(retryAudit.data.audit.verification_tier, 'verifier-failed');

    // Attempt 2: Worker submits accurate claims -> recheck matches -> audit pass succeeds
    const claim2 = await reqJson(env.instance, `/api/tasks/${taskKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac-test', agent_name: 'w-meas-2', conversation_id: 'conv-meas-2' },
    });
    const run2Id = claim2.data.run.id;

    const rep2 = await reqJson(env.instance, `/api/runs/${run2Id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-meas-2', {
        verification_tier: 'unit-test-verified',
        measurements_claims: [
          { name: 'bundle_size', before: '3.10 MB', op: '→', after: '2.41 MB' },
          { name: 'unit_tests', before: '72 passing', op: '→', after: '84 passing' },
        ],
      }),
    });
    assert.equal(rep2.status, 200);

    const check2 = await reqJson(env.instance, `/api/runs/${run2Id}/measurement-checks`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { execute: true },
    });
    assert.equal(check2.status, 200);
    assert.equal(check2.data.summary.matched, 2);
    assert.equal(check2.data.verification_gate.allowed_to_pass, true);

    const passAudit = await reqJson(env.instance, `/api/runs/${run2Id}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassAudit({ verification_tier: 'unit-test-verified' }),
    });
    assert.equal(passAudit.status, 200);
    assert.equal(passAudit.data.task.status, 'done');
    assert.equal(passAudit.data.audit.verification_tier, 'unit-test-verified');

    // Verify task detail surfaces measurement_checks and verification_tier
    const detail = await reqJson(env.instance, `/api/tasks/${taskKey}`, {
      token: env.orchestratorToken,
    });
    assert.equal(detail.status, 200);
    assert.equal(detail.data.runs[0].measurement_checks.length, 2);
    assert.equal(detail.data.runs[0].run.verification_tier, 'unit-test-verified');
  });

  it('AC-4 integration: five-tier verification_tier enum, UI task gate, anti-disguise & legacy compatibility', async () => {
    assert.deepEqual(VERIFICATION_TIERS, [
      'live-ui-verified',
      'unit-test-verified',
      'type-check-only',
      'verifier-blocked',
      'verifier-failed',
    ]);

    assert.equal(
      isUiTask({
        title: 'Backend redaction task mentioning UI in description only',
        required_capabilities: ['macos', 'node'],
        changed_files: ['packages/server/src/service.ts'],
      }),
      false,
    );
    assert.equal(
      isUiTask({
        title: 'Fix button alignment',
        required_capabilities: ['web'],
        changed_files: ['packages/web/src/App.tsx'],
      }),
      true,
    );

    // 1. UI task reporting type-check-only -> audit pass blocked with 422 VERIFICATION_GATE_FAILED
    const uiTask = await reqJson(env.instance, `/api/projects/${projectId}/tasks`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: '[web] Fix modal close button',
        required_capabilities: ['web'],
      },
    });
    const uiKey = uiTask.data.key;

    const cUi1 = await reqJson(env.instance, `/api/tasks/${uiKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac-ui', agent_name: 'w-ui-1', conversation_id: 'conv-ui-1' },
    });
    const rUi1 = cUi1.data.run.id;

    await reqJson(env.instance, `/api/runs/${rUi1}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-ui-1', {
        verification_tier: 'type-check-only',
        diff_summary: {
          repos: [
            {
              repo: 'agent-pm',
              files_changed: 1,
              insertions: 10,
              deletions: 2,
              changed_files: ['packages/web/src/App.tsx'],
              touched_existing_tests: false,
            },
          ],
        },
      }),
    });

    const gateInspect = await mcpCall(env.instance, env.orchestratorToken, 'get_run_audit_gate', {
      run_id: rUi1,
    });
    assert.equal(gateInspect.isError, false);
    assert.equal(gateInspect.parsed.verification_gate.is_ui_task, true);
    assert.equal(gateInspect.parsed.verification_gate.allowed_to_pass, false);

    const uiBlockedPass = await reqJson(env.instance, `/api/runs/${rUi1}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassAudit({ verification_tier: 'type-check-only' }),
    });
    assert.equal(uiBlockedPass.status, 422);
    assert.equal(uiBlockedPass.data.error, 'VERIFICATION_GATE_FAILED');

    // Retry and report verifier-blocked -> also blocked from passing, even if auditor tries to disguise it
    await reqJson(env.instance, `/api/runs/${rUi1}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        ...basePassAudit(),
        completeness: { status: 'fail', missing_items: ['live UI check'], notes: 'Need live UI' },
        decision: 'retry',
        retry_instructions: 'Verify live UI in browser.',
        verification_tier: 'type-check-only',
      },
    });

    const cUi2 = await reqJson(env.instance, `/api/tasks/${uiKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac-ui', agent_name: 'w-ui-2', conversation_id: 'conv-ui-2' },
    });
    const rUi2 = cUi2.data.run.id;

    await reqJson(env.instance, `/api/runs/${rUi2}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-ui-2', {
        verification_tier: 'verifier-blocked',
      }),
    });

    // Cannot pass as verifier-blocked
    const blockedAttempt = await reqJson(env.instance, `/api/runs/${rUi2}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassAudit({ verification_tier: 'verifier-blocked' }),
    });
    assert.equal(blockedAttempt.status, 422);
    assert.equal(blockedAttempt.data.error, 'VERIFICATION_GATE_FAILED');

    // Anti-disguise: auditor cannot override worker's verifier-blocked report to live-ui-verified
    const disguiseAttempt = await reqJson(env.instance, `/api/runs/${rUi2}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassAudit({ verification_tier: 'live-ui-verified' }),
    });
    assert.equal(disguiseAttempt.status, 422);
    assert.equal(disguiseAttempt.data.error, 'VERIFICATION_GATE_FAILED');

    // Retry and pass with live-ui-verified
    await reqJson(env.instance, `/api/runs/${rUi2}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        ...basePassAudit(),
        completeness: { status: 'fail', missing_items: ['env fixed'], notes: 'Env restored' },
        decision: 'retry',
        retry_instructions: 'Run live browser verification.',
        verification_tier: 'verifier-blocked',
      },
    });

    const cUi3 = await reqJson(env.instance, `/api/tasks/${uiKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac-ui', agent_name: 'w-ui-3', conversation_id: 'conv-ui-3' },
    });
    const rUi3 = cUi3.data.run.id;

    await reqJson(env.instance, `/api/runs/${rUi3}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-ui-3', {
        verification_tier: 'live-ui-verified',
      }),
    });

    const uiPass = await reqJson(env.instance, `/api/runs/${rUi3}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassAudit({ verification_tier: 'live-ui-verified' }),
    });
    assert.equal(uiPass.status, 200);
    assert.equal(uiPass.data.task.status, 'done');
    assert.equal(uiPass.data.audit.verification_tier, 'live-ui-verified');
    assert.equal(uiPass.data.verification_gate.allowed_to_pass, true);

    // 2. Disguised type-check-only with failing test_results is rejected directly by gate
    const disguisedGate = evaluateVerificationGate({
      decision: 'pass',
      task: { title: 'Backend task', required_capabilities: ['node'] },
      report: {
        verification_tier: 'type-check-only',
        test_results: [{ level: 'L1_unit', exit_code: 1, failed_count: 2 }],
      },
    });
    assert.equal(disguisedGate.allowed_to_pass, false);
    assert.ok(disguisedGate.blocking_reasons.some((r) => /disguised/i.test(r)));

    // 3. Legacy compatibility: omitting verification_tier on backend task still passes
    const legacyTask = await reqJson(env.instance, `/api/projects/${projectId}/tasks`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Legacy backend task without verification_tier' },
    });
    const cLeg = await reqJson(env.instance, `/api/tasks/${legacyTask.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { host: 'mac-leg', agent_name: 'w-leg', conversation_id: 'conv-leg' },
    });
    await reqJson(env.instance, `/api/runs/${cLeg.data.run.id}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-leg'),
    });
    const legAudit = await reqJson(env.instance, `/api/runs/${cLeg.data.run.id}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassAudit(),
    });
    assert.equal(legAudit.status, 200);
    assert.equal(legAudit.data.audit.verification_tier, null);
  });
});
