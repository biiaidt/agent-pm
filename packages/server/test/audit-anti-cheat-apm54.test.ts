import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  DEFAULT_PROJECT_AUDIT_POLICY,
  evaluateHostScreenshotCheck,
  evaluateImpactScopeCoverage,
  normalizeProjectAuditPolicy,
} from '@agent-pm/shared';
import { createApp, type AppInstance } from '../src/app.js';
import {
  evaluateAuditorVerification,
  findLocalTranscriptPath,
  isSafeConversationId,
  parseTranscriptFileStream,
} from '../src/audit-transcript.js';

interface TestEnv {
  tmpDir: string;
  transcriptRoot: string;
  instance: AppInstance;
  adminToken: string;
  orchestratorToken: string;
  workerToken: string;
  cleanup: () => void;
}

function setupEnv(prefix = 'agent-pm-apm54-'): TestEnv {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const transcriptRoot = path.join(tmpDir, 'transcripts');
  fs.mkdirSync(transcriptRoot, { recursive: true });

  const instance = createApp({
    dataDir: path.join(tmpDir, 'data'),
    adminPassword: 'test-admin-password',
    silentBootstrap: true,
    webDistDir: path.join(tmpDir, 'no-web-dist'),
    transcriptDirs: [transcriptRoot],
    includeDefaultTranscriptDirs: false,
  });

  const tokenFile = fs.readFileSync(
    path.join(tmpDir, 'data', 'bootstrap-tokens.txt'),
    'utf8',
  );
  const extract = (label: string): string => {
    const match = new RegExp(`^${label} \\([^)]+\\): (apm_[a-f0-9]+)$`, 'm').exec(tokenFile);
    assert.ok(match, `Could not find ${label} token in bootstrap-tokens.txt`);
    return match[1];
  };

  return {
    tmpDir,
    transcriptRoot,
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

function writeAgyTranscript(
  transcriptRoot: string,
  conversationId: string,
  lines: Array<Record<string, unknown>>,
): string {
  const filePath = path.join(
    transcriptRoot,
    'session-a',
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return filePath;
}

function writeCodexTranscript(
  transcriptRoot: string,
  sessionId: string,
  lines: Array<Record<string, unknown>>,
): string {
  const filePath = path.join(
    transcriptRoot,
    'sessions',
    '2026',
    '12',
    '31',
    `rollout-2026-12-31T08-00-00-${sessionId}.jsonl`,
  );
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return filePath;
}

// 1x1 valid PNG
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function baseReport(
  conversationId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    summary: 'Implemented fix and verified all affected paths with real command execution.',
    conversation_id: conversationId,
    requirement_matrix: [
      {
        criterion_id: 'AC-1',
        criterion_text: 'Core behavior verified',
        status: 'met',
        test_case: 'integration test',
        result: 'passed cleanly',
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
        passed_count: 12,
        failed_count: 0,
        summary: 'All 12 tests passed',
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
          touched_existing_tests: true,
        },
      ],
    },
    impact_scope_coverage: {
      affected_areas: ['audit verdict gate'],
      related_cases: [
        {
          area: 'audit verdict gate',
          entry_point: 'POST /api/runs/:runId/audit',
          status: 'verified',
          actual_result: 'Verified 422 rejection and 200 pass',
          evidence_refs: ['unit suite'],
          risk_level: 'high',
        },
      ],
      verified_items: ['audit verdict gate'],
      uncovered_risks: [],
    },
    ...overrides,
  };
}

function basePassVerdict(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rationality: { status: 'pass', notes: 'Sound design and minimal diff.' },
    completeness: { status: 'pass', missing_items: [], notes: 'All ACs checked.' },
    authenticity: {
      status: 'verified',
      transcript_checked: true,
      evidence_checked: true,
      notes: 'Verified transcript and real test evidence.',
    },
    decision: 'pass',
    summary: 'Approved after blind evidence verification.',
    ...overrides,
  };
}

// =============================================================================
// Unit tests: Transcript parser, Path safety, Host Screenshot & Impact Scope
// =============================================================================
describe('APM-54 Unit: streaming transcript parser, path traversal safety & evaluators', () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm54-unit-'));
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects path traversal and unsafe conversation IDs without touching filesystem', () => {
    assert.equal(isSafeConversationId('../../etc/passwd'), false);
    assert.equal(isSafeConversationId('../secret'), false);
    assert.equal(isSafeConversationId('foo/bar'), false);
    assert.equal(isSafeConversationId('foo\\bar'), false);
    assert.equal(isSafeConversationId('a..b'), false);
    assert.equal(isSafeConversationId('   '), false);
    assert.equal(isSafeConversationId('d76909d1-5d25-4241-b3c3-4e130d330663'), true);
    assert.equal(isSafeConversationId('conv_audit:1.2'), true);

    assert.equal(
      findLocalTranscriptPath('../../etc/passwd', {
        transcriptDirs: [tmpDir],
        includeDefaultTranscriptDirs: false,
      }),
      null,
    );
  });

  it('parses Antigravity, Codex, and large streaming transcripts accurately without counting empty communication calls', async () => {
    // 1. Empty shell blind audit: ONLY send_message, submit_audit_verdict, and orca orchestration send
    const emptyPath = writeAgyTranscript(tmpDir, 'conv-empty-shell', [
      { type: 'USER_INPUT', content: 'Audit this run' },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'send_message', args: { Recipient: '"parent"', Message: '"done"' } },
          {
            name: 'call_mcp_tool',
            args: {
              ServerName: '"agent-pm-orchestrator"',
              ToolName: '"submit_audit_verdict"',
              Arguments: '{"decision":"pass"}',
            },
          },
          {
            name: 'run_command',
            args: {
              CommandLine:
                '"orca orchestration send --from orca_session_id:1 --type worker_done --body ok"',
            },
          },
        ],
      },
    ]);
    const emptyStats = await parseTranscriptFileStream(emptyPath);
    assert.equal(emptyStats.format, 'antigravity');
    assert.equal(emptyStats.tool_call_count, 0);
    assert.equal(emptyStats.image_read_count, 0);

    // 2. Real Antigravity transcript with inspection tools + image reads
    const realAgyPath = writeAgyTranscript(tmpDir, 'conv-real-agy', [
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          {
            name: 'call_mcp_tool',
            args: {
              ServerName: '"agent-pm-orchestrator"',
              ToolName: '"get_task_detail"',
              Arguments: '{"task_key":"APM-54"}',
            },
          },
          { name: 'read_file', args: { Path: '"/repo/packages/server/src/service.ts"' } },
          { name: 'read_file', args: { Path: '"/tmp/evidence/desktop-host-main.png"' } },
          {
            name: 'run_command',
            args: {
              CommandLine:
                '"curl -s http://127.0.0.1:3301/api/artifacts/art-shot-99/download -o /tmp/shot.png"',
            },
          },
        ],
      },
    ]);
    const realAgyStats = await parseTranscriptFileStream(realAgyPath);
    assert.equal(realAgyStats.tool_call_count, 4);
    assert.equal(realAgyStats.image_read_count, 2);
    assert.ok(realAgyStats.inspected_artifact_ids.includes('art-shot-99'));

    // 3. Codex session JSONL with function_call + custom_tool_call + image view
    const codexPath = writeCodexTranscript(tmpDir, 'codex-audit-01', [
      { type: 'session_meta', payload: { session_id: 'codex-audit-01' } },
      {
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: 'git diff --stat' }),
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'view_image',
          arguments: JSON.stringify({ path: '/tmp/real-ui.webp' }),
        },
      },
    ]);
    const locatedCodex = findLocalTranscriptPath('codex-audit-01', {
      transcriptDirs: [tmpDir],
      includeDefaultTranscriptDirs: false,
    });
    assert.equal(locatedCodex, fs.realpathSync(codexPath));
    const codexStats = await parseTranscriptFileStream(codexPath);
    assert.equal(codexStats.format, 'codex');
    assert.equal(codexStats.tool_call_count, 2);
    assert.equal(codexStats.image_read_count, 1);

    // 4. Large streaming transcript (5,000 lines, ~1.5MB) processed cleanly line by line
    const bigPath = path.join(tmpDir, 'conv-big-stream.jsonl');
    const ws = fs.createWriteStream(bigPath, { encoding: 'utf8' });
    const pad = 'x'.repeat(250);
    for (let i = 0; i < 4998; i++) {
      ws.write(JSON.stringify({ type: 'GENERIC', step_index: i, content: pad }) + '\n');
    }
    ws.write(
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'read_file', args: { Path: '"/tmp/final-check.png"' } },
        ],
      }) + '\n',
    );
    ws.write('not-valid-json-line-ignored\n');
    await new Promise<void>((resolve, reject) => {
      ws.on('finish', resolve);
      ws.on('error', reject);
      ws.end();
    });
    const bigStats = await parseTranscriptFileStream(bigPath);
    assert.equal(bigStats.lines_scanned, 5000);
    assert.equal(bigStats.tool_call_count, 1);
    assert.equal(bigStats.image_read_count, 1);
    assert.equal(bigStats.truncated, false);
  });

  it('normalizes audit_policy defaults and evaluates host screenshot & impact scope checks accurately', () => {
    const def = normalizeProjectAuditPolicy({});
    assert.deepEqual(def, DEFAULT_PROJECT_AUDIT_POLICY);

    // Desktop task with Chrome Headless -> blocked
    const fakeDesktop = evaluateHostScreenshotCheck({
      auditPolicy: {
        ...DEFAULT_PROJECT_AUDIT_POLICY,
        require_native_host_screenshots: true,
        allowed_web_repos: ['web_pay_page', 'web_home_page', 'RuoYi-Vue'],
      },
      task: {
        title: 'Fix desktop uninstall dialog layout',
        target_repos: ['e-uninstaller-new'],
        required_capabilities: ['desktop-ui'],
      },
      report: {
        verification_tier: 'live-ui-verified',
        requirement_matrix: [
          {
            test_case: 'Rendered dialog in Chrome Headless and captured PNG',
            result: 'looks good',
          },
        ],
      },
    });
    assert.equal(fakeDesktop.applicable, true);
    assert.equal(fakeDesktop.whitelisted_web, false);
    assert.equal(fakeDesktop.fake_host_detected, true);
    assert.equal(fakeDesktop.native_host_evidence_present, false);
    assert.equal(fakeDesktop.allowed_to_pass, false);
    assert.ok(fakeDesktop.matched_signals.includes('chrome_headless'));

    // Spoofing screenshot filename as desktop-host-*.png WITHOUT runtime native evidence must STILL block
    const spoofedFilenameDesktop = evaluateHostScreenshotCheck({
      auditPolicy: {
        ...DEFAULT_PROJECT_AUDIT_POLICY,
        require_native_host_screenshots: true,
      },
      task: {
        title: 'Fix desktop uninstall dialog layout',
        target_repos: ['e-uninstaller-new'],
        required_capabilities: ['desktop-ui'],
      },
      report: {
        verification_tier: 'live-ui-verified',
        test_results: [
          { level: 'L2_runtime', name: 'ui', exit_code: 0, summary: 'Chrome Headless render' },
        ],
      },
      artifacts: [
        { kind: 'screenshot', filename: 'desktop-host-spoofed.png', mime_type: 'image/png' },
      ],
    });
    assert.equal(spoofedFilenameDesktop.fake_host_detected, true);
    assert.equal(spoofedFilenameDesktop.native_host_evidence_present, false);
    assert.equal(spoofedFilenameDesktop.allowed_to_pass, false);

    // Independent web repo (web_pay_page) using Chrome Headless -> whitelisted & allowed
    const legitWeb = evaluateHostScreenshotCheck({
      auditPolicy: {
        ...DEFAULT_PROJECT_AUDIT_POLICY,
        require_native_host_screenshots: true,
      },
      task: {
        title: 'Update payment page button',
        target_repos: ['web_pay_page'],
        required_capabilities: ['web'],
      },
      report: {
        verification_tier: 'live-ui-verified',
        requirement_matrix: [
          {
            test_case: 'Verified in Chrome Headless via Vite preview',
            result: 'passed',
          },
        ],
      },
    });
    assert.equal(legitWeb.whitelisted_web, true);
    assert.equal(legitWeb.applicable, false);
    assert.equal(legitWeb.allowed_to_pass, true);

    // Impact scope coverage: mock_only on live-ui-verified -> blocked
    const mockOnlyImpact = evaluateImpactScopeCoverage({
      report: {
        verification_tier: 'live-ui-verified',
        impact_scope_coverage: {
          affected_areas: ['settings modal'],
          related_cases: [
            {
              area: 'settings modal',
              status: 'mock_only',
              risk_level: 'high',
              evidence_refs: [],
            },
          ],
          verified_items: [],
          uncovered_risks: [],
        },
      },
    });
    assert.equal(mockOnlyImpact.status, 'partial');
    assert.equal(mockOnlyImpact.allowed_to_pass, false);
    assert.equal(mockOnlyImpact.mock_only_items.length, 1);
  });
});

// =============================================================================
// Integration tests: Full REST & MCP AC-1, AC-2, AC-3, AC-4 flows
// =============================================================================
describe('APM-54 Integration: blind-audit anti-cheat, fake host interception & impact scope gates', () => {
  let env: TestEnv;

  before(async () => {
    env = setupEnv();
    const createDesktopProj = await reqJson(env.instance, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: {
        id: 'desktop-proj',
        key_prefix: 'DK',
        name: 'Desktop Client Project',
        max_concurrency: 4,
        audit_policy: {
          require_native_host_screenshots: true,
          allowed_web_repos: ['web_pay_page', 'web_home_page', 'RuoYi-Vue', 'word-atlas'],
          allowed_web_paths: ['packages/web/', 'web/'],
          require_impact_scope_coverage: true,
          transcript_verification_mode: 'strict',
        },
      },
    });
    assert.equal(createDesktopProj.status, 201);
    assert.equal(createDesktopProj.data.audit_policy.require_native_host_screenshots, true);
    assert.equal(createDesktopProj.data.audit_policy.require_impact_scope_coverage, true);
    assert.deepEqual(createDesktopProj.data.audit_policy.allowed_web_repos, [
      'web_pay_page',
      'web_home_page',
      'RuoYi-Vue',
      'word-atlas',
    ]);
  });

  after(() => {
    env.cleanup();
  });

  async function createSubmittedRun(opts: {
    projectId?: string;
    title: string;
    targetRepos?: string[];
    capabilities?: string[];
    workerConvId: string;
    reportOverrides?: Record<string, unknown>;
    uploadScreenshot?: { filename: string };
  }): Promise<{ taskKey: string; runId: string; artifactId?: string }> {
    const projectId = opts.projectId ?? 'desktop-proj';
    const taskRes = await reqJson(env.instance, `/api/projects/${projectId}/tasks`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: opts.title,
        target_repos: opts.targetRepos ?? ['agent-pm'],
        required_capabilities: opts.capabilities ?? [],
      },
    });
    assert.equal(taskRes.status, 201, JSON.stringify(taskRes.data));
    const taskKey = taskRes.data.key as string;

    const claimRes = await reqJson(env.instance, `/api/tasks/${taskKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        host: 'mac-test',
        agent_name: 'worker-apm54',
        conversation_id: opts.workerConvId,
      },
    });
    assert.equal(claimRes.status, 201, JSON.stringify(claimRes.data));
    const runId = claimRes.data.run.id as string;

    let artifactId: string | undefined;
    if (opts.uploadScreenshot) {
      const up = await reqJson(env.instance, `/api/runs/${runId}/artifacts`, {
        method: 'POST',
        token: env.workerToken,
        body: {
          kind: 'screenshot',
          filename: opts.uploadScreenshot.filename,
          mime_type: 'image/png',
          content_base64: TINY_PNG_BASE64,
        },
      });
      assert.equal(up.status, 201, JSON.stringify(up.data));
      artifactId = (up.data.artifact?.id ?? up.data.id) as string;
    }

    const repRes = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport(opts.workerConvId, opts.reportOverrides),
    });
    assert.equal(repRes.status, 200, JSON.stringify(repRes.data));
    return { taskKey, runId, artifactId };
  }

  it('AC-1: blocks empty auditor_conversation_id, self-audit, path traversal, 0-tool shell transcript, and 0-image UI transcript; approves real blind audit', async () => {
    const { runId, artifactId } = await createSubmittedRun({
      title: '[web] Verify real UI screenshot audit enforcement',
      targetRepos: ['web_pay_page'],
      capabilities: ['web'],
      workerConvId: 'conv-worker-ac1',
      uploadScreenshot: { filename: 'pay-page-live.png' },
      reportOverrides: {
        verification_tier: 'live-ui-verified',
        diff_summary: {
          repos: [
            {
              repo: 'web_pay_page',
              files_changed: 1,
              insertions: 15,
              deletions: 2,
              changed_files: ['web_pay_page/src/Pay.tsx'],
              touched_existing_tests: true,
            },
          ],
        },
      },
    });

    // 1. Empty auditor_conversation_id -> 422
    const emptyIdRes = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({ auditor_conversation_id: '   ' }),
    });
    assert.equal(emptyIdRes.status, 422);
    assert.equal(emptyIdRes.data.error, 'AUDITOR_CONVERSATION_ID_REQUIRED');
    assert.ok(Array.isArray(emptyIdRes.data.details.remediation));

    // 2. Same-session self-audit (case-insensitive) -> 422 SELF_AUDIT_FORBIDDEN
    const selfAuditRes = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({ auditor_conversation_id: '  CONV-WORKER-AC1  ' }),
    });
    assert.equal(selfAuditRes.status, 422);
    assert.equal(selfAuditRes.data.error, 'SELF_AUDIT_FORBIDDEN');
    assert.equal(selfAuditRes.data.details.auditor_verification.self_audit_conflict, true);

    // 3. Path traversal in auditor_conversation_id -> 422 INVALID_AUDITOR_CONVERSATION_ID
    const traversalRes = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({ auditor_conversation_id: '../../etc/passwd' }),
    });
    assert.equal(traversalRes.status, 422);
    assert.equal(traversalRes.data.error, 'INVALID_AUDITOR_CONVERSATION_ID');

    // 4. Local transcript with 0 real verification tools (only send_message) + forged summary -> MUST STILL 422 AUDITOR_ZERO_TOOL_CALLS
    writeAgyTranscript(env.transcriptRoot, 'conv-auditor-zero-tools', [
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'send_message', args: { Message: '"Rubber stamp pass"' } }],
      },
    ]);
    const zeroToolsRes = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({
        auditor_conversation_id: 'conv-auditor-zero-tools',
        auditor_evidence_summary: {
          tool_call_count: 50,
          image_read_count: 10,
          transcript_host: 'forged-host',
        },
      }),
    });
    assert.equal(zeroToolsRes.status, 422);
    assert.equal(zeroToolsRes.data.error, 'AUDITOR_ZERO_TOOL_CALLS');
    assert.equal(zeroToolsRes.data.details.auditor_verification.source, 'local_transcript');
    assert.equal(zeroToolsRes.data.details.auditor_verification.tool_call_count, 0);

    // 5. Local transcript with real tool calls (read_file .ts) but 0 image reads on screenshot/UI run -> 422 AUDITOR_NO_IMAGE_INSPECTION
    writeAgyTranscript(env.transcriptRoot, 'conv-auditor-no-img', [
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'read_file', args: { Path: '"/repo/web_pay_page/src/Pay.tsx"' } },
          {
            name: 'call_mcp_tool',
            args: { ToolName: '"get_task_detail"', Arguments: '{"task_key":"DK-1"}' },
          },
        ],
      },
    ]);
    const noImgRes = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({ auditor_conversation_id: 'conv-auditor-no-img' }),
    });
    assert.equal(noImgRes.status, 422);
    assert.equal(noImgRes.data.error, 'AUDITOR_NO_IMAGE_INSPECTION');
    assert.equal(noImgRes.data.details.auditor_verification.tool_call_count, 2);
    assert.equal(noImgRes.data.details.auditor_verification.image_read_count, 0);

    // 6. get_run_audit_gate exposes live counts for a candidate auditor_conversation_id (REST + MCP)
    writeAgyTranscript(env.transcriptRoot, 'conv-auditor-real-pass', [
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          {
            name: 'call_mcp_tool',
            args: { ToolName: '"get_task_detail"', Arguments: '{"task_key":"DK-1"}' },
          },
          { name: 'read_file', args: { Path: `"/tmp/artifacts/${artifactId}.png"` } },
          {
            name: 'run_command',
            args: {
              CommandLine: `"curl -s http://127.0.0.1:3301/api/artifacts/${artifactId}/download -o /tmp/check.png"`,
            },
          },
        ],
      },
    ]);
    const gateRest = await reqJson(
      env.instance,
      `/api/runs/${runId}/audit-gate?auditor_conversation_id=conv-auditor-real-pass`,
      { token: env.orchestratorToken },
    );
    assert.equal(gateRest.status, 200);
    assert.equal(gateRest.data.auditor_verification.transcript_found, true);
    assert.equal(gateRest.data.auditor_verification.source, 'local_transcript');
    assert.equal(gateRest.data.auditor_verification.tool_call_count, 3);
    assert.equal(gateRest.data.auditor_verification.image_read_count, 2);
    assert.equal(gateRest.data.auditor_verification.self_audit_conflict, false);
    assert.equal(gateRest.data.host_screenshot_check.whitelisted_web, true);
    assert.equal(gateRest.data.impact_scope_coverage.status, 'complete');

    const gateMcp = await mcpCall(env.instance, env.orchestratorToken, 'get_run_audit_gate', {
      run_id: runId,
      auditor_conversation_id: 'conv-auditor-real-pass',
    });
    assert.equal(gateMcp.isError, false);
    assert.equal(gateMcp.parsed.auditor_verification.tool_call_count, 3);
    assert.equal(gateMcp.parsed.auditor_verification.image_read_count, 2);

    // 7. Real blind audit passes via MCP -> 200 done + human_verification='pending'
    const passMcp = await mcpCall(env.instance, env.orchestratorToken, 'submit_audit_verdict', {
      run_id: runId,
      ...basePassVerdict({ auditor_conversation_id: 'conv-auditor-real-pass' }),
    });
    assert.equal(passMcp.isError, false, JSON.stringify(passMcp.parsed));
    assert.equal(passMcp.parsed.task.status, 'done');
    assert.equal(passMcp.parsed.task.human_verification, 'pending');
    assert.equal(passMcp.parsed.auditor_verification.tool_call_count, 3);
    assert.equal(passMcp.parsed.auditor_verification.image_read_count, 2);

    // 8. Re-auditing already audited run preserves existing 409 RUN_NOT_SUBMITTED
    const dupAudit = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({ auditor_conversation_id: 'conv-auditor-real-pass' }),
    });
    assert.equal(dupAudit.status, 409);
    assert.equal(dupAudit.data.error, 'RUN_NOT_SUBMITTED');
  });

  it('AC-1 cross-host: enforces auditor_evidence_summary counts when local transcript is absent and supports warn_if_unavailable policy without exempting local transcripts', async () => {
    const { runId } = await createSubmittedRun({
      title: '[web] Cross-host Windows auditor test',
      targetRepos: ['web_home_page'],
      capabilities: ['web'],
      workerConvId: 'conv-worker-crosshost',
      uploadScreenshot: { filename: 'home-ui.png' },
      reportOverrides: {
        verification_tier: 'live-ui-verified',
        diff_summary: {
          repos: [
            {
              repo: 'web_home_page',
              files_changed: 1,
              insertions: 10,
              deletions: 1,
              changed_files: ['web_home_page/src/Home.tsx'],
              touched_existing_tests: true,
            },
          ],
        },
      },
    });

    // Strict mode, no local transcript & no summary -> 422 AUDITOR_TRANSCRIPT_UNVERIFIED
    const unverified = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({ auditor_conversation_id: 'win-remote-auditor-01' }),
    });
    assert.equal(unverified.status, 422);
    assert.equal(unverified.data.error, 'AUDITOR_TRANSCRIPT_UNVERIFIED');

    // Cross-host summary with 0 tools -> 422 AUDITOR_ZERO_TOOL_CALLS
    const crossZeroTools = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({
        auditor_conversation_id: 'win-remote-auditor-01',
        auditor_evidence_summary: { tool_call_count: 0, image_read_count: 1 },
      }),
    });
    assert.equal(crossZeroTools.status, 422);
    assert.equal(crossZeroTools.data.error, 'AUDITOR_ZERO_TOOL_CALLS');

    // Cross-host summary with tools > 0 but image_read_count = 0 on UI screenshot run -> 422 AUDITOR_NO_IMAGE_INSPECTION
    const crossNoImg = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({
        auditor_conversation_id: 'win-remote-auditor-01',
        auditor_evidence_summary: { tool_call_count: 6, image_read_count: 0 },
      }),
    });
    assert.equal(crossNoImg.status, 422);
    assert.equal(crossNoImg.data.error, 'AUDITOR_NO_IMAGE_INSPECTION');

    // Valid cross-host summary -> 200 pass
    const crossValid = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({
        auditor_conversation_id: 'win-remote-auditor-01',
        auditor_evidence_summary: {
          tool_call_count: 6,
          image_read_count: 2,
          inspected_artifact_ids: ['home-ui.png'],
          transcript_host: 'windows-vm-auditor',
          transcript_path_redacted: '%APPDATA%/orca/agy-sessions/.../transcript.jsonl',
        },
      }),
    });
    assert.equal(crossValid.status, 200, JSON.stringify(crossValid.data));
    assert.equal(crossValid.data.auditor_verification.source, 'cross_host_summary');
    assert.equal(crossValid.data.task.status, 'done');
  });

  it('AC-2: blocks fake browser screenshots (Chrome Headless / Vite preview / Playwright mock / SSR HTML mock) on desktop UI while allowing real desktop host & independent Web repos', async () => {
    // 1. Desktop UI task claiming live-ui-verified with Chrome Headless -> submit_run_report 422 FAKE_HOST_SCREENSHOT_DETECTED
    const dkTask = await reqJson(env.instance, '/api/projects/desktop-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Desktop Sciter uninstall progress window',
        target_repos: ['e-uninstaller-new'],
        required_capabilities: ['desktop-ui'],
      },
    });
    assert.equal(dkTask.status, 201);
    const dkClaim = await reqJson(env.instance, `/api/tasks/${dkTask.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        host: 'win-dev',
        agent_name: 'worker-dk',
        conversation_id: 'conv-worker-dk-fake',
      },
    });
    assert.equal(dkClaim.status, 201);
    const dkRunId = dkClaim.data.run.id as string;

    // Even if build_results builds Uninstaller.exe, Chrome Headless in requirement_matrix must still be blocked!
    const fakeCases = [
      {
        label: 'Chrome Headless',
        overrides: {
          verification_tier: 'live-ui-verified',
          build_results: [{ repo: 'e-uninstaller-new', command: 'cmake --build build --target Uninstaller.exe', exit_code: 0 }],
          requirement_matrix: [
            {
              criterion_id: 'AC-1',
              criterion_text: 'Dialog renders',
              status: 'met',
              test_case: 'Opened HTML in Chrome Headless and took screenshot',
              result: 'rendered',
              evidence_refs: [],
            },
          ],
          diff_summary: {
            repos: [
              {
                repo: 'e-uninstaller-new',
                files_changed: 1,
                insertions: 20,
                deletions: 4,
                changed_files: ['src/ui/ProgressDialog.tsx'],
                touched_existing_tests: false,
              },
            ],
          },
        },
      },
      {
        label: 'Vite preview',
        overrides: {
          verification_tier: 'live-ui-verified',
          test_results: [
            {
              level: 'L2_runtime',
              name: 'UI check',
              exit_code: 0,
              summary: 'Captured dialog via Vite preview server',
            },
          ],
        },
      },
      {
        label: 'Playwright mock & SSR HTML mock',
        overrides: {
          verification_tier: 'live-ui-verified',
          verification_notes: 'Used Playwright mock with SSR HTML mock template',
        },
      },
    ];

    for (const fc of fakeCases) {
      const rep = await reqJson(env.instance, `/api/runs/${dkRunId}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: baseReport('conv-worker-dk-fake', fc.overrides),
      });
      assert.equal(rep.status, 422, `${fc.label} should be rejected`);
      assert.equal(rep.data.error, 'FAKE_HOST_SCREENSHOT_DETECTED', fc.label);
      assert.equal(rep.data.details.host_screenshot_check.fake_host_detected, true);
      assert.equal(rep.data.details.host_screenshot_check.native_host_evidence_present, false);
    }

    // 2. Real desktop host runtime execution + native screenshot -> 200 submit & 200 real blind audit pass!
    const nativeShot = await reqJson(env.instance, `/api/runs/${dkRunId}/artifacts`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        kind: 'screenshot',
        filename: 'desktop-host-sciter-progress.png',
        mime_type: 'image/png',
        content_base64: TINY_PNG_BASE64,
      },
    });
    assert.equal(nativeShot.status, 201);

    const realDesktopRep = await reqJson(env.instance, `/api/runs/${dkRunId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-worker-dk-fake', {
        verification_tier: 'live-ui-verified',
        test_results: [
          {
            level: 'L2_runtime',
            name: 'Windows VM real Sciter host test',
            command: 'Start-Process Uninstaller.exe --verify-dialog',
            exit_code: 0,
            passed_count: 3,
            failed_count: 0,
            summary: 'Launched real Uninstaller.exe in Windows VM, verified Sciter window via UIAutomation and captured real desktop-host screenshot',
            evidence_refs: [(nativeShot.data.artifact?.id ?? nativeShot.data.id) as string],
          },
        ],
        diff_summary: {
          repos: [
            {
              repo: 'e-uninstaller-new',
              files_changed: 1,
              insertions: 20,
              deletions: 4,
              changed_files: ['src/ui/ProgressDialog.tsx'],
              touched_existing_tests: false,
            },
          ],
        },
      }),
    });
    assert.equal(realDesktopRep.status, 200, JSON.stringify(realDesktopRep.data));
    assert.equal(realDesktopRep.data.host_screenshot_check.fake_host_detected, false);
    assert.equal(realDesktopRep.data.host_screenshot_check.native_host_evidence_present, true);

    writeAgyTranscript(env.transcriptRoot, 'conv-auditor-real-dk', [
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'read_file', args: { Path: '"/tmp/desktop-host-sciter-progress.png"' } },
          { name: 'run_command', args: { CommandLine: '"git log -n 1 --stat"' } },
        ],
      },
    ]);
    const dkPass = await reqJson(env.instance, `/api/runs/${dkRunId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: basePassVerdict({ auditor_conversation_id: 'conv-auditor-real-dk' }),
    });
    assert.equal(dkPass.status, 200, JSON.stringify(dkPass.data));
    assert.equal(dkPass.data.task.status, 'done');

    // 3. Independent Web repos (web_pay_page, web_home_page, RuoYi-Vue, word-atlas web, agent-pm web) MUST NOT be false-positived!
    const webRepos = [
      { repo: 'web_pay_page', file: 'web_pay_page/src/App.tsx', cap: 'web' },
      { repo: 'web_home_page', file: 'web_home_page/src/index.tsx', cap: 'web' },
      { repo: 'RuoYi-Vue', file: 'RuoYi-Vue/src/views/index.vue', cap: 'web' },
      { repo: 'word-atlas', file: 'word-atlas/packages/web/src/App.tsx', cap: 'web' },
    ];
    for (const wr of webRepos) {
      const { runId } = await createSubmittedRun({
        title: `[web] Verify ${wr.repo} browser test passes without false positive`,
        targetRepos: [wr.repo],
        capabilities: [wr.cap],
        workerConvId: `conv-worker-${wr.repo}`,
        uploadScreenshot: { filename: `${wr.repo}-playwright.png` },
        reportOverrides: {
          verification_tier: 'live-ui-verified',
          requirement_matrix: [
            {
              criterion_id: 'AC-1',
              criterion_text: 'Web page renders',
              status: 'met',
              test_case: 'Verified via Chrome Headless & Vite preview in Playwright',
              result: 'passed',
              evidence_refs: [],
            },
          ],
          diff_summary: {
            repos: [
              {
                repo: wr.repo,
                files_changed: 1,
                insertions: 8,
                deletions: 1,
                changed_files: [wr.file],
                touched_existing_tests: true,
              },
            ],
          },
        },
      });
      const gate = await reqJson(env.instance, `/api/runs/${runId}/audit-gate`, {
        token: env.orchestratorToken,
      });
      assert.equal(gate.status, 200);
      assert.equal(gate.data.host_screenshot_check.whitelisted_web, true, wr.repo);
      assert.equal(gate.data.host_screenshot_check.allowed_to_pass, true, wr.repo);
    }
  });

  it('AC-3 & RBAC: enforces impact_scope_coverage, allows honest verifier-failed reports, and preserves worker 403 boundaries', async () => {
    // Worker cannot update project audit_policy (403) or submit_audit_verdict (403)
    const workerPatchProj = await reqJson(env.instance, '/api/projects/desktop-proj', {
      method: 'PATCH',
      token: env.workerToken,
      body: { audit_policy: { require_native_host_screenshots: false } },
    });
    assert.equal(workerPatchProj.status, 403);

    const taskRes = await reqJson(env.instance, '/api/projects/desktop-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Impact scope gate verification',
        target_repos: ['web_pay_page'],
        required_capabilities: ['web'],
      },
    });
    const claimRes = await reqJson(env.instance, `/api/tasks/${taskRes.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        host: 'mac-test',
        agent_name: 'worker-impact',
        conversation_id: 'conv-worker-impact',
      },
    });
    const runId = claimRes.data.run.id as string;

    // Missing impact_scope_coverage when project requires it -> 422 IMPACT_SCOPE_COVERAGE_FAILED
    const missingImpact = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-worker-impact', {
        verification_tier: 'live-ui-verified',
        impact_scope_coverage: undefined,
      }),
    });
    assert.equal(missingImpact.status, 422);
    assert.equal(missingImpact.data.error, 'IMPACT_SCOPE_COVERAGE_FAILED');
    assert.equal(missingImpact.data.details.impact_scope_coverage.status, 'missing');

    // Single-point mock_only coverage -> 422 IMPACT_SCOPE_COVERAGE_FAILED
    const mockOnlyImpact = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-worker-impact', {
        verification_tier: 'live-ui-verified',
        impact_scope_coverage: {
          affected_areas: ['checkout flow', 'refund flow'],
          related_cases: [
            {
              area: 'checkout flow',
              status: 'mock_only',
              risk_level: 'high',
            },
          ],
          verified_items: [],
          uncovered_risks: ['refund flow not tested'],
        },
      }),
    });
    assert.equal(mockOnlyImpact.status, 422);
    assert.equal(mockOnlyImpact.data.error, 'IMPACT_SCOPE_COVERAGE_FAILED');

    // Complete impact_scope_coverage -> 200
    const completeImpact = await reqJson(env.instance, `/api/runs/${runId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: baseReport('conv-worker-impact', {
        verification_tier: 'live-ui-verified',
        impact_scope_coverage: {
          affected_areas: ['checkout flow', 'refund flow'],
          related_cases: [
            {
              area: 'checkout flow',
              entry_point: '/pay/checkout',
              status: 'verified',
              actual_result: 'Checkout submits and updates receipt',
              evidence_refs: ['checkout.png'],
              risk_level: 'high',
            },
            {
              area: 'refund flow',
              entry_point: '/pay/refund',
              status: 'verified',
              actual_result: 'Refund status reflects cleanly',
              evidence_refs: ['refund.png'],
              risk_level: 'medium',
            },
          ],
          verified_items: ['checkout flow', 'refund flow'],
          uncovered_risks: [],
        },
      }),
    });
    assert.equal(completeImpact.status, 200, JSON.stringify(completeImpact.data));
    assert.equal(completeImpact.data.impact_scope_coverage.status, 'complete');
    assert.equal(completeImpact.data.impact_scope_coverage.covered_count, 2);
    assert.equal(completeImpact.data.impact_scope_coverage.total_count, 2);

    // Worker still forbidden from submitting audit verdict (403 FORBIDDEN)
    const workerAudit = await reqJson(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.workerToken,
      body: basePassVerdict({ auditor_conversation_id: 'conv-auditor-any' }),
    });
    assert.equal(workerAudit.status, 403);
    assert.equal(workerAudit.data.error, 'FORBIDDEN');

    // Evaluator direct check: warn_if_unavailable still NEVER exempts a local 0-tool transcript
    writeAgyTranscript(env.transcriptRoot, 'conv-local-still-checked', [
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: {} }] },
    ]);
    const localOverrideCheck = await evaluateAuditorVerification({
      auditorConversationId: 'conv-local-still-checked',
      runConversationId: 'conv-worker-x',
      auditPolicy: {
        ...DEFAULT_PROJECT_AUDIT_POLICY,
        transcript_verification_mode: 'warn_if_unavailable',
      },
      effectiveTier: 'unit-test-verified',
      screenshotArtifactCount: 0,
      transcriptLookupConfig: {
        transcriptDirs: [env.transcriptRoot],
        includeDefaultTranscriptDirs: false,
      },
    });
    assert.equal(localOverrideCheck.transcript_found, true);
    assert.equal(localOverrideCheck.allowed_to_pass, false);
    assert.equal(localOverrideCheck.error_code, 'AUDITOR_ZERO_TOOL_CALLS');

    // Honest verifier-failed report is NOT blocked by require_impact_scope_coverage
    const failTask = await reqJson(env.instance, '/api/projects/desktop-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: { title: 'Honest verifier-failed report check' },
    });
    const failClaim = await reqJson(env.instance, `/api/tasks/${failTask.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        host: 'mac-test',
        agent_name: 'worker-honest-fail',
        conversation_id: 'conv-worker-honest-fail',
      },
    });
    const honestFailReport = await reqJson(
      env.instance,
      `/api/runs/${failClaim.data.run.id}/report`,
      {
        method: 'POST',
        token: env.workerToken,
        body: baseReport('conv-worker-honest-fail', {
          verification_tier: 'verifier-failed',
          impact_scope_coverage: undefined,
        }),
      },
    );
    assert.equal(honestFailReport.status, 200);

    // docs/testing/apm-54-test-hub-suite.json imports cleanly into Test Hub
    const suitePath = path.resolve(
      process.cwd(),
      '..',
      '..',
      'docs',
      'testing',
      'apm-54-test-hub-suite.json',
    );
    const suitePayload = JSON.parse(fs.readFileSync(suitePath, 'utf8'));
    const importRes = await reqJson(env.instance, '/api/projects/desktop-proj/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: suitePayload,
    });
    assert.equal(importRes.status, 200, JSON.stringify(importRes.data));
  });
});
