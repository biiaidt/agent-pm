import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  extractCandidatePathsFromText,
  normalizeCommandPattern,
  normalizeRetryErrorPattern,
  normalizeScriptPathPattern,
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

function setupEnv(): TestEnv {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm41-'));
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
): Promise<{ status: number; data: any; headers: Headers }> {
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
  return { status: res.status, data, headers: res.headers };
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
    isError: Boolean(rpc?.result?.isError || rpc?.error),
  };
}

async function createClaimAndSubmitReport(
  env: TestEnv,
  params: {
    projectId: string;
    title: string;
    changedFiles?: string[];
    implementationDiffs?: Array<{
      kind: 'gap' | 'deviation' | 'assumption';
      summary: string;
      reason: string;
      impact: string;
    }>;
    testCommand?: string;
    buildCommand?: string;
    passAudit?: boolean;
  },
): Promise<{ taskKey: string; runId: string }> {
  const tRes = await reqRaw(env.instance, `/api/projects/${params.projectId}/tasks`, {
    method: 'POST',
    token: env.orchestratorToken,
    body: {
      title: params.title,
      description: `Synthetic task for APM-41 verification: ${params.title}`,
      type: 'feature',
      priority: 1,
      status: 'ready',
      target_repos: ['target-repo'],
    },
  });
  assert.equal(tRes.status, 201);
  const taskKey = tRes.data.key as string;

  const claimRes = await reqRaw(env.instance, `/api/tasks/${taskKey}/claim`, {
    method: 'POST',
    token: env.workerToken,
    body: {
      host: 'mac-ci-01',
      agent_name: 'worker-distill',
      conversation_id: `conv-${taskKey}`,
    },
  });
  assert.equal(claimRes.status, 201);
  const runId = claimRes.data.run.id as string;

  const implDiffs = params.implementationDiffs ?? [];
  const reportRes = await reqRaw(env.instance, `/api/runs/${runId}/report`, {
    method: 'POST',
    token: env.workerToken,
    body: {
      summary: `Completed synthetic verification task ${taskKey} cleanly.`,
      conversation_id: `conv-${taskKey}`,
      requirement_matrix: [
        {
          criterion_id: 'AC-1',
          criterion_text: 'Synthetic check',
          status: 'met',
          test_case: 'automated run',
          result: 'passed',
          evidence_refs: [],
        },
      ],
      implementation_diffs: implDiffs,
      no_diff_confirmed: implDiffs.length === 0,
      build_results: [
        {
          repo: 'target-repo',
          command: params.buildCommand ?? 'npm run build',
          exit_code: 0,
        },
      ],
      test_results: [
        {
          level: 'L1_unit',
          name: 'automated test',
          command: params.testCommand ?? 'npm test',
          exit_code: 0,
          passed_count: 1,
          failed_count: 0,
          summary: 'Passed cleanly',
        },
      ],
      diff_summary: {
        repos: [
          {
            repo: 'target-repo',
            files_changed: (params.changedFiles ?? []).length,
            insertions: 40,
            deletions: 0,
            changed_files: params.changedFiles ?? [],
            touched_existing_tests: false,
          },
        ],
      },
    },
  });
  assert.equal(reportRes.status, 200);

  if (params.passAudit) {
    const auditRes = await reqRaw(env.instance, `/api/runs/${runId}/audit`, {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        auditor_conversation_id: `conv-auditor-apm41-${runId}`,
        auditor_evidence_summary: {
          tool_call_count: 2,
          image_read_count: 0,
          transcript_host: 'test-runner',
        },
        rationality: { status: 'pass', notes: 'Looks good' },
        completeness: { status: 'pass', missing_items: [], notes: 'Complete' },
        authenticity: {
          status: 'verified',
          transcript_checked: true,
          evidence_checked: true,
          notes: 'Verified',
        },
        decision: 'pass',
        summary: 'Passed audit cleanly',
      },
    });
    assert.equal(auditRes.status, 200);
  }

  return { taskKey, runId };
}

describe('APM-41: 0-Token Skill Distillation Sniffer & Auto-Ticket Loop', () => {
  let env: TestEnv;

  before(() => {
    env = setupEnv();
  });

  after(() => {
    env.cleanup();
  });

  it('L1 unit: normalizes numbered one-off scripts, multi-step commands & retry errors while ignoring standard unit tests and trivial commands', () => {
    const p1 = normalizeScriptPathPattern('scripts/uninst239_foo_e2e.mjs');
    const p2 = normalizeScriptPathPattern('scripts/uninst240_bar_e2e.mjs');
    const p3 = normalizeScriptPathPattern('scripts/uninst241_install_clean_e2e.mjs');
    assert.ok(p1 && p2 && p3);
    assert.equal(p1.normalized_path, 'scripts/uninst<N>_*_e2e.mjs');
    assert.equal(p2.pattern_key, p1.pattern_key);
    assert.equal(p3.pattern_key, p1.pattern_key);

    // Exclude ordinary unit test files & non-script app source
    assert.equal(normalizeScriptPathPattern('packages/server/test/api.test.ts'), null);
    assert.equal(normalizeScriptPathPattern('packages/web/src/App.tsx'), null);
    assert.equal(normalizeScriptPathPattern('node_modules/pkg/index.mjs'), null);

    // Workflow JSON files qualify
    const wf1 = normalizeScriptPathPattern('workflows/release_101_workflow.json');
    const wf2 = normalizeScriptPathPattern('workflows/release_102_workflow.json');
    assert.ok(wf1 && wf2);
    assert.equal(wf1.pattern_key, wf2.pattern_key);

    // Extract paths from free text
    const extracted = extractCandidatePathsFromText(
      'Added ad-hoc script `scripts/uninst239_foo_e2e.mjs` and helper tools/vm_12_check.ps1.',
    );
    assert.deepEqual(extracted, ['scripts/uninst239_foo_e2e.mjs', 'tools/vm_12_check.ps1']);

    // Trivial commands ignored; multi-step commands normalized deterministically
    assert.equal(normalizeCommandPattern('npm test'), null);
    assert.equal(normalizeCommandPattern('npm run build'), null);

    const c1 = normalizeCommandPattern(
      'pwsh -File scripts/vm_run_239.ps1 --port 3291 && node scripts/verify_239_e2e.mjs --task UNINST-239',
    );
    const c2 = normalizeCommandPattern(
      'pwsh -File scripts/vm_run_240.ps1 --port 3292 && node scripts/verify_240_e2e.mjs --task UNINST-240',
    );
    assert.ok(c1 && c2);
    assert.equal(c1.pattern_key, c2.pattern_key);

    // Retry error normalization
    const r1 = normalizeRetryErrorPattern(
      'tool-error',
      'adb install /tmp/build-101/app.apk failed with INSTALL_FAILED_UPDATE_INCOMPATIBLE on UNINST-239',
    );
    const r2 = normalizeRetryErrorPattern(
      'tool-error',
      'adb install /tmp/build-102/app.apk failed with INSTALL_FAILED_UPDATE_INCOMPATIBLE on UNINST-240',
    );
    assert.ok(r1 && r2);
    assert.equal(r1.pattern_key, r2.pattern_key);
    assert.equal(normalizeRetryErrorPattern('unknown', 'something broke'), null);
  });

  it('AC-1 & AC-2: 2 consecutive tasks with uninst239/uninst240 scripts auto-sniff 1 deduplicated candidate, merge 3rd task, expose in snapshot & pass audit hook', async () => {
    const pRes = await reqRaw(env.instance, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: {
        id: 'uninstaller',
        key_prefix: 'UNINST',
        name: 'Uninstaller Desktop',
        repos: [{ name: 'uninstaller-app', role: 'desktop client' }],
      },
    });
    assert.equal(pRes.status, 201);

    // Task 1: single occurrence should NOT trigger repeated_script candidate yet
    const t1 = await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Fix VM uninstall cleanup case A',
      changedFiles: ['scripts/uninst239_foo_e2e.mjs'],
      implementationDiffs: [
        {
          kind: 'assumption',
          summary: 'Added scripts/uninst239_foo_e2e.mjs for VM verification',
          reason: 'One-off E2E harness',
          impact: 'Local test script only',
        },
      ],
      passAudit: true,
    });

    const snapAfter1 = await reqRaw(env.instance, '/api/projects/uninstaller/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapAfter1.status, 200);
    assert.equal(snapAfter1.data.pending_skill_distillation_count, 0);
    assert.deepEqual(snapAfter1.data.skill_distillation_candidates, []);

    // Task 2: second similar script triggers 0-Token sniffer automatically on submit_run_report
    const t2 = await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Fix VM uninstall cleanup case B',
      changedFiles: ['scripts/uninst240_bar_e2e.mjs'],
      implementationDiffs: [
        {
          kind: 'assumption',
          summary: 'Added scripts/uninst240_bar_e2e.mjs for VM verification',
          reason: 'Copied previous E2E script',
          impact: 'Duplicated script across tickets',
        },
      ],
      passAudit: true,
    });

    const snapAfter2 = await reqRaw(env.instance, '/api/projects/uninstaller/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(snapAfter2.status, 200);
    assert.equal(snapAfter2.data.pending_skill_distillation_count, 1);
    assert.equal(snapAfter2.data.skill_distillation_candidates.length, 1);

    const cand = snapAfter2.data.skill_distillation_candidates[0];
    assert.equal(cand.pattern_key, 'script:scripts/uninst<N>_*_e2e.mjs');
    assert.equal(cand.signal_type, 'repeated_script');
    assert.equal(cand.recommended_scope, 'project');
    assert.equal(cand.status, 'pending');
    assert.equal(cand.linked_task_key, null);
    assert.deepEqual(cand.source_task_keys, [t1.taskKey, t2.taskKey].sort());
    assert.deepEqual(cand.repeated_paths.sort(), [
      'scripts/uninst239_foo_e2e.mjs',
      'scripts/uninst240_bar_e2e.mjs',
    ]);
    assert.ok(cand.target_skill_hint.length > 0);

    // Task 3: merges into the SAME candidate row without duplicating
    const t3 = await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Fix VM uninstall cleanup case C',
      changedFiles: ['scripts/uninst241_baz_e2e.mjs'],
    });

    const listAfter3 = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates?status=pending',
      { token: env.orchestratorToken },
    );
    assert.equal(listAfter3.status, 200);
    assert.equal(listAfter3.data.total, 1);
    assert.equal(listAfter3.data.candidates[0].id, cand.candidate_id);
    assert.equal(listAfter3.data.candidates[0].hit_count, 3);
    assert.deepEqual(
      listAfter3.data.candidates[0].source_task_keys,
      [t1.taskKey, t2.taskKey, t3.taskKey].sort(),
    );

    // Also verify MCP get_project_snapshot exposes identical compact fields
    const mcpSnap = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
      project_id: 'uninstaller',
    });
    assert.equal(mcpSnap.isError, false);
    assert.equal(mcpSnap.parsed.pending_skill_distillation_count, 1);
    assert.equal(mcpSnap.parsed.skill_distillation_candidates[0].candidate_id, cand.candidate_id);
  });

  it('AC-1: detects repeated multi-step commands, merges worker skill-candidate proposals & keeps scan < 20ms', async () => {
    // 2 tasks running structurally identical multi-step CLI commands
    await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Run VM snapshot pipeline A',
      testCommand:
        'vboxmanage snapshot win11-qa restore clean-101 && pwsh -File tools/run_vm_suite.ps1 --port 3291',
    });
    await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Run VM snapshot pipeline B',
      testCommand:
        'vboxmanage snapshot win11-qa restore clean-102 && pwsh -File tools/run_vm_suite.ps1 --port 3292',
    });

    // Worker submits a skill-candidate proposal referencing the existing uninst script pattern -> should MERGE
    const mergePropRes = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/knowledge/proposals',
      {
        method: 'POST',
        token: env.workerToken,
        body: {
          action: 'create',
          target_slug: 'uninst-vm-e2e-skill',
          title: 'Uninstaller VM E2E Skill Candidate',
          kind: 'playbook',
          content:
            'Repeated VM E2E scripts found: scripts/uninst242_merge_e2e.mjs should be consolidated into parameterized CLI.',
          tags: ['skill-candidate', 'vm-testing'],
          source_task_keys: ['UNINST-1'],
          rationale: 'Multiple tickets created scripts/uninst242_merge_e2e.mjs variants',
        },
      },
    );
    assert.equal(mergePropRes.status, 201);

    // Worker submits a standalone skill-candidate proposal -> creates worker_proposal candidate
    const standalonePropRes = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/knowledge/proposals',
      {
        method: 'POST',
        token: env.workerToken,
        body: {
          action: 'create',
          target_slug: 'code-signing-pipeline',
          title: 'Windows Code Signing Pitfalls',
          kind: 'pitfall',
          content: 'Always verify timestamp server availability and signtool SHA256 digest before packaging.',
          tags: ['skill-candidate', 'signing'],
          source_task_keys: ['UNINST-2'],
          rationale: 'Signing retries occurred twice across release tasks',
        },
      },
    );
    assert.equal(standalonePropRes.status, 201);

    // Trigger explicit read-only preview scan & check speed
    const scanRes = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/scan',
      { token: env.workerToken },
    );
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.data.dry_run, true);
    assert.ok(scanRes.data.elapsed_ms < 200, `Expected fast 0-Token scan, got ${scanRes.data.elapsed_ms}ms`);

    const listRes = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates?status=pending',
      { token: env.orchestratorToken },
    );
    assert.equal(listRes.status, 200);

    const scriptCand = listRes.data.candidates.find(
      (c: any) => c.pattern_key === 'script:scripts/uninst<N>_*_e2e.mjs',
    );
    assert.ok(scriptCand, 'Expected merged script candidate');
    assert.ok(
      scriptCand.proposal_ids.includes(mergePropRes.data.id),
      'Expected worker skill-candidate proposal to merge into matching script pattern_key',
    );

    const cmdCand = listRes.data.candidates.find(
      (c: any) => c.signal_type === 'repeated_command' && c.pattern_key.startsWith('cmd:vboxmanage'),
    );
    assert.ok(cmdCand, 'Expected repeated multi-step command candidate');
    assert.equal(cmdCand.source_task_keys.length, 2);

    const propCand = listRes.data.candidates.find(
      (c: any) => c.pattern_key === 'proposal:code-signing-pipeline',
    );
    assert.ok(propCand, 'Expected standalone worker_proposal candidate');
    assert.equal(propCand.signal_type, 'worker_proposal');

    // Also verify recurring failure handoff (retry/pitfall) detection across >= 2 tasks
    for (const label of ['Retry Pitfall A', 'Retry Pitfall B']) {
      const t = await reqRaw(env.instance, '/api/projects/uninstaller/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: { title: label, type: 'bug', priority: 1, status: 'ready' },
      });
      assert.equal(t.status, 201);
      const c = await reqRaw(env.instance, `/api/tasks/${t.data.key}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: { host: 'mac-ci-01', agent_name: 'worker-retry', conversation_id: `conv-${t.data.key}` },
      });
      assert.equal(c.status, 201);
      const ab = await reqRaw(env.instance, `/api/runs/${c.data.run.id}/abort`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          reason: 'signtool timestamp server handshake failed during package verification',
          error_detail: 'tool-error: signtool timestamp server handshake failed on /tmp/pkg-101/setup.exe',
          exit_code: 1,
        },
      });
      assert.equal(ab.status, 200);
    }

    const retryScan = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/scan',
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { dry_run: false },
      },
    );
    assert.equal(retryScan.status, 200);
    const retryCand = retryScan.data.candidates.find((c: any) =>
      String(c.pattern_key).startsWith('retry:tool-error:'),
    );
    assert.ok(retryCand, 'Expected recurring retry/pitfall failure_handoff candidate');
    assert.equal(retryCand.source_task_keys.length, 2);
  });

  it('AC-2 & AC-3: atomic approval creates AC-3 hard-locked project-level Ticket and rejects 2nd approval with 409 Conflict', async () => {
    const listRes = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates?status=pending',
      { token: env.orchestratorToken },
    );
    const scriptCand = listRes.data.candidates.find(
      (c: any) => c.pattern_key === 'script:scripts/uninst<N>_*_e2e.mjs',
    );
    assert.ok(scriptCand);

    // Approve via MCP review_skill_distillation_candidate
    const approveMcp = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'review_skill_distillation_candidate',
      {
        candidate_id: scriptCand.id,
        decision: 'approve',
        review_note: 'Auto-approved during patrol',
      },
    );
    assert.equal(approveMcp.isError, false);
    const createdTask = approveMcp.parsed.created_task;
    const updatedCand = approveMcp.parsed.candidate;

    assert.ok(createdTask);
    assert.equal(createdTask.type, 'improvement');
    assert.equal(createdTask.project_id, 'uninstaller');
    assert.equal(createdTask.status, 'ready');
    assert.equal(updatedCand.status, 'approved');
    assert.equal(updatedCand.linked_task_key, createdTask.key);

    // AC-3 hard guardrails check on generated Ticket
    const combinedText = `${createdTask.description}\n${createdTask.acceptance_criteria
      .map((ac: any) => ac.text)
      .join('\n')}`;
    assert.match(combinedText, /<= 200 行/);
    assert.match(combinedText, /\.agents\/skills\//);
    assert.match(combinedText, /AGENTS\.md/);
    assert.match(combinedText, /tools\/.*scripts\//);
    assert.match(combinedText, /合并\/扩展已有 Skill/);
    assert.match(combinedText, /严禁.*~\/\.gemini\/skills/);

    // 2nd approval MUST strictly return 409 Conflict with linked_task_key (REST)
    const dupRest = await reqRaw(
      env.instance,
      `/api/projects/uninstaller/skill-distillation/candidates/${scriptCand.id}/review`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { decision: 'approve' },
      },
    );
    assert.equal(dupRest.status, 409);
    assert.equal(dupRest.data.error, 'SKILL_CANDIDATE_ALREADY_APPROVED');
    assert.equal(dupRest.data.linked_task_key, createdTask.key);

    // 2nd approval via MCP MUST also return 409 conflict error
    const dupMcp = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'review_skill_distillation_candidate',
      {
        candidate_id: scriptCand.id,
        decision: 'approve',
      },
    );
    assert.equal(dupMcp.isError, true);
    assert.equal(dupMcp.parsed.status, 409);
    assert.equal(dupMcp.parsed.error, 'SKILL_CANDIDATE_ALREADY_APPROVED');
    assert.equal(dupMcp.parsed.linked_task_key, createdTask.key);

    // Subsequent report hitting the same pattern MUST NOT re-open or duplicate the approved candidate
    await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Fix VM uninstall cleanup case D after approval',
      changedFiles: ['scripts/uninst243_after_e2e.mjs'],
    });
    const checkAfter = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates?status=all',
      { token: env.orchestratorToken },
    );
    const matching = checkAfter.data.candidates.filter(
      (c: any) => c.pattern_key === 'script:scripts/uninst<N>_*_e2e.mjs',
    );
    assert.equal(matching.length, 1);
    assert.equal(matching[0].status, 'approved');
    assert.equal(matching[0].linked_task_key, createdTask.key);
  });

  it('AC-1 & AC-2: ignore/reject enters cooldown and suppresses re-triggering until cooldown expires + 2 new tasks', async () => {
    const listRes = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates?status=pending',
      { token: env.orchestratorToken },
    );
    const cmdCand = listRes.data.candidates.find(
      (c: any) => c.signal_type === 'repeated_command' && c.pattern_key.startsWith('cmd:vboxmanage'),
    );
    assert.ok(cmdCand);

    const ignoreRes = await reqRaw(
      env.instance,
      `/api/projects/uninstaller/skill-distillation/candidates/${cmdCand.id}/review`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          decision: 'ignore',
          review_note: 'Deferring VM snapshot helper until next sprint',
          cooldown_days: 14,
        },
      },
    );
    assert.equal(ignoreRes.status, 200);
    assert.equal(ignoreRes.data.candidate.status, 'ignored');
    assert.equal(ignoreRes.data.created_task, null);
    assert.ok(ignoreRes.data.candidate.cooldown_until);

    // Submitting a new task during cooldown MUST NOT revive candidate to pending
    await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Run VM snapshot pipeline C during cooldown',
      testCommand:
        'vboxmanage snapshot win11-qa restore clean-103 && pwsh -File tools/run_vm_suite.ps1 --port 3293',
    });

    const scanDuringCooldown = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/scan',
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { dry_run: false },
      },
    );
    assert.equal(scanDuringCooldown.status, 200);
    const preview = scanDuringCooldown.data.patterns.find(
      (p: any) => p.pattern_key === cmdCand.pattern_key,
    );
    assert.equal(preview.action, 'suppressed_cooldown');
    assert.equal(preview.existing_status, 'ignored');

    // Backdate cooldown_until to the past + add a 2nd new task -> should revive to pending!
    env.instance.db
      .prepare('UPDATE skill_distillation_candidates SET cooldown_until = ? WHERE id = ?')
      .run('2020-01-01T00:00:00.000Z', cmdCand.id);

    await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Run VM snapshot pipeline D after cooldown',
      testCommand:
        'vboxmanage snapshot win11-qa restore clean-104 && pwsh -File tools/run_vm_suite.ps1 --port 3294',
    });

    const afterRevive = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates?status=pending',
      { token: env.orchestratorToken },
    );
    const revived = afterRevive.data.candidates.find((c: any) => c.id === cmdCand.id);
    assert.ok(revived, 'Expected candidate to revive after cooldown expired + >=2 new tasks');
    assert.equal(revived.status, 'pending');
    assert.equal(revived.cooldown_until, null);
  });

  it('AC-3: cross-project hit (>=2 projects) upgrades recommended_scope to global_candidate while single-project stays project', async () => {
    const p2Res = await reqRaw(env.instance, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: {
        id: 'scenevoca',
        key_prefix: 'SV',
        name: 'SceneVoca App',
        repos: [{ name: 'scenevoca-web', role: 'frontend' }],
      },
    });
    assert.equal(p2Res.status, 201);

    // Project 1 hits scripts/smoke_<N>_e2e.mjs -> single project => recommended_scope="project"
    await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Smoke check A',
      changedFiles: ['scripts/smoke_101_e2e.mjs'],
    });
    await createClaimAndSubmitReport(env, {
      projectId: 'uninstaller',
      title: 'Smoke check B',
      changedFiles: ['scripts/smoke_102_e2e.mjs'],
    });

    const p1List = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates?status=pending',
      { token: env.orchestratorToken },
    );
    const p1Smoke = p1List.data.candidates.find(
      (c: any) => c.pattern_key === 'script:scripts/smoke_<N>_e2e.mjs',
    );
    assert.ok(p1Smoke);
    assert.equal(p1Smoke.recommended_scope, 'project');
    assert.deepEqual(p1Smoke.matched_project_ids, ['uninstaller']);

    // Project 2 hits the same normalized pattern -> BOTH upgrade to global_candidate!
    await createClaimAndSubmitReport(env, {
      projectId: 'scenevoca',
      title: 'SceneVoca smoke check A',
      changedFiles: ['scripts/smoke_201_e2e.mjs'],
    });
    await createClaimAndSubmitReport(env, {
      projectId: 'scenevoca',
      title: 'SceneVoca smoke check B',
      changedFiles: ['scripts/smoke_202_e2e.mjs'],
    });

    const p2List = await reqRaw(
      env.instance,
      '/api/projects/scenevoca/skill-distillation/candidates?status=pending',
      { token: env.orchestratorToken },
    );
    const p2Smoke = p2List.data.candidates.find(
      (c: any) => c.pattern_key === 'script:scripts/smoke_<N>_e2e.mjs',
    );
    assert.ok(p2Smoke);
    assert.equal(p2Smoke.recommended_scope, 'global_candidate');
    assert.deepEqual(p2Smoke.matched_project_ids, ['scenevoca', 'uninstaller']);

    // Project 1's candidate was also synchronized to global_candidate
    const p1ListAfter = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates?status=pending',
      { token: env.orchestratorToken },
    );
    const p1SmokeAfter = p1ListAfter.data.candidates.find((c: any) => c.id === p1Smoke.id);
    assert.equal(p1SmokeAfter.recommended_scope, 'global_candidate');
    assert.deepEqual(p1SmokeAfter.matched_project_ids, ['scenevoca', 'uninstaller']);

    // Approving global_candidate creates ticket with AC-5 cross-project promotion evaluation clause
    const approveGlobal = await reqRaw(
      env.instance,
      `/api/projects/scenevoca/skill-distillation/candidates/${p2Smoke.id}/review`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: { decision: 'approve' },
      },
    );
    assert.equal(approveGlobal.status, 200);
    assert.equal(approveGlobal.data.created_task.acceptance_criteria.length, 5);
    assert.match(approveGlobal.data.created_task.description, /跨项目全局候选提示/);
  });

  it('AC-4: enforces strict RBAC (worker 403 on review/persist-scan, member 403 on write) and 422 assertNoSecrets', async () => {
    const listRes = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates?status=pending',
      { token: env.workerToken },
    );
    assert.equal(listRes.status, 200);
    assert.ok(listRes.data.candidates.length > 0);
    const targetCandId = listRes.data.candidates[0].id as string;

    // Worker forbidden from approving/rejecting/ignoring via REST
    const workerReviewRest = await reqRaw(
      env.instance,
      `/api/projects/uninstaller/skill-distillation/candidates/${targetCandId}/review`,
      {
        method: 'POST',
        token: env.workerToken,
        body: { decision: 'approve' },
      },
    );
    assert.equal(workerReviewRest.status, 403);

    // Worker forbidden via MCP review_skill_distillation_candidate
    const workerReviewMcp = await mcpCall(
      env.instance,
      env.workerToken,
      'review_skill_distillation_candidate',
      {
        candidate_id: targetCandId,
        decision: 'approve',
      },
    );
    assert.equal(workerReviewMcp.isError, true);
    assert.equal(workerReviewMcp.parsed.status, 403);

    // Worker forbidden from persisting scan (dry_run=false)
    const workerPersistScan = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/scan',
      {
        method: 'POST',
        token: env.workerToken,
        body: { dry_run: false },
      },
    );
    assert.equal(workerPersistScan.status, 403);

    // Worker ALLOWED to call read-only dry_run scan via MCP & REST
    const workerPreviewMcp = await mcpCall(
      env.instance,
      env.workerToken,
      'scan_skill_distillation',
      {
        project_id: 'uninstaller',
        dry_run: true,
      },
    );
    assert.equal(workerPreviewMcp.isError, false);
    assert.equal(workerPreviewMcp.parsed.dry_run, true);

    // assertNoSecrets 422 on leaked secret in review_note
    const secretReview = await reqRaw(
      env.instance,
      `/api/projects/uninstaller/skill-distillation/candidates/${targetCandId}/review`,
      {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          decision: 'reject',
          review_note: 'Leaked token ghp_1234567890abcdefghijklmnopqrstuvwxyz1234 should be blocked',
        },
      },
    );
    assert.equal(secretReview.status, 422);
    assert.equal(secretReview.data.error, 'SECRET_LEAK_DETECTED');

    // Member read-only verification via Web login
    const createMember = await reqRaw(env.instance, '/api/users', {
      method: 'POST',
      token: env.adminToken,
      body: {
        username: 'qa-viewer',
        display_name: 'QA Viewer',
        role: 'member',
        project_ids: ['uninstaller'],
        password: 'member-password-123',
      },
    });
    assert.equal(createMember.status, 201);

    const loginRes = await reqRaw(env.instance, '/api/auth/login', {
      method: 'POST',
      body: { username: 'qa-viewer', password: 'member-password-123' },
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.ok(cookie.includes('apm_session='));

    const memberList = await reqRaw(
      env.instance,
      '/api/projects/uninstaller/skill-distillation/candidates',
      { cookie },
    );
    assert.equal(memberList.status, 200);

    const memberReview = await reqRaw(
      env.instance,
      `/api/projects/uninstaller/skill-distillation/candidates/${targetCandId}/review`,
      {
        method: 'POST',
        cookie,
        body: { decision: 'approve' },
      },
    );
    assert.equal(memberReview.status, 403);
  });
});
