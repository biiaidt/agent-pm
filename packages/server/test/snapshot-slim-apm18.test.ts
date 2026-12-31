import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pm-apm18-'));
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
    body?: unknown;
  } = {},
): Promise<{ status: number; text: string; data: any }> {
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
  return { status: res.status, text, data };
}

async function mcpCall(
  instance: AppInstance,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ status: number; rpc: any; parsed: any }> {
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
  return { status: res.status, rpc, parsed };
}

function makeSanitizedLongDescription(idx: number, repeat = 45): string {
  const paragraph =
    `## Sanitized Context Section ${idx}\n` +
    `This synthetic record verifies snapshot payload slimming without real user data. ` +
    `Module pipeline-worker-${idx} processes telemetry batching, retry backoff, and cache eviction.\n`;
  return paragraph.repeat(repeat);
}

function makeSanitizedCriteria(idx: number, count = 4): Array<{ id: string; text: string }> {
  return Array.from({ length: count }, (_, i) => ({
    id: `AC-${i + 1}`,
    text: `Synthetic acceptance criterion #${i + 1} for item ${idx}: verify deterministic schema validation, status transitions, and zero regression across consumers.`,
  }));
}

describe('APM-18: slim get_project_snapshot (detail_level & include_awaiting_device_test)', () => {
  let env: TestEnv;

  before(() => {
    env = setupEnv();
  });

  after(() => {
    env.cleanup();
  });

  it('AC-1 & AC-2: default summary omits description/AC & excludes awaiting_device_test while keeping counts, pending_audit run keys, active/stale runs & Test Hub intact', async () => {
    const projRes = await reqRaw(env.instance, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: {
        id: 'slim-proj',
        key_prefix: 'SL',
        name: 'Slim Snapshot Test Project',
        max_concurrency: 3,
      },
    });
    assert.equal(projRes.status, 201);

    // Context block
    await reqRaw(env.instance, '/api/projects/slim-proj/contexts/arch', {
      method: 'PUT',
      token: env.orchestratorToken,
      body: {
        title: 'Architecture Guide',
        category: 'architecture',
        summary: 'Core control plane overview',
        content: '# Architecture\nDetailed sanitized content.',
        tags: ['core'],
      },
    });

    // Pending submission
    await reqRaw(env.instance, '/api/projects/slim-proj/submissions', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Synthetic inbox issue',
        category: 'bug',
        description: 'Sanitized submission description',
      },
    });

    // 1. Dispatchable task (ready)
    const tDispatch = await reqRaw(env.instance, '/api/projects/slim-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Ready dispatchable task',
        description: makeSanitizedLongDescription(1, 20),
        type: 'feature',
        priority: 1,
        status: 'ready',
        auto_dispatch: true,
        acceptance_criteria: makeSanitizedCriteria(1),
        required_capabilities: ['macos', 'web'],
        target_repos: ['agent-pm'],
      },
    });
    assert.equal(tDispatch.status, 201);

    // 2. Blocked task
    const tBlocked = await reqRaw(env.instance, '/api/projects/slim-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Blocked task',
        description: makeSanitizedLongDescription(2, 20),
        type: 'bug',
        priority: 0,
        status: 'blocked',
        acceptance_criteria: makeSanitizedCriteria(2),
        related_to: [tDispatch.data.key],
      },
    });
    assert.equal(tBlocked.status, 201);
    await reqRaw(env.instance, `/api/tasks/${tBlocked.data.key}`, {
      method: 'PATCH',
      token: env.orchestratorToken,
      body: { blocked_reason: 'Waiting for upstream fixture' },
    });

    // 3. Draft task
    const tDraft = await reqRaw(env.instance, '/api/projects/slim-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Draft task',
        description: makeSanitizedLongDescription(3, 20),
        type: 'chore',
        priority: 3,
        status: 'draft',
        acceptance_criteria: makeSanitizedCriteria(3),
      },
    });
    assert.equal(tDraft.status, 201);

    // 4. Pending audit task (claimed -> report submitted -> in_audit)
    const tAudit = await reqRaw(env.instance, '/api/projects/slim-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Task awaiting audit',
        description: makeSanitizedLongDescription(4, 20),
        type: 'improvement',
        priority: 0,
        status: 'ready',
        acceptance_criteria: makeSanitizedCriteria(4),
      },
    });
    const auditClaim = await reqRaw(env.instance, `/api/tasks/${tAudit.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        host: 'mac-ci-01',
        agent_name: 'worker-audit',
        conversation_id: 'conv-audit-001',
        branch: 'feat/audit-check',
        workspace_path: '/workspace/sanitized-audit',
        model: 'gemini-4-neon',
      },
    });
    assert.equal(auditClaim.status, 201);
    const auditRunId = auditClaim.data.run.id as string;

    const auditReport = await reqRaw(env.instance, `/api/runs/${auditRunId}/report`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        summary: 'Implemented and verified synthetic audit task cleanly.',
        conversation_id: 'conv-audit-001',
        requirement_matrix: [
          {
            criterion_id: 'AC-1',
            criterion_text: 'Synthetic check',
            status: 'met',
            test_case: 'unit test',
            result: 'passed',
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
            passed_count: 1,
            failed_count: 0,
            summary: 'All passed',
          },
        ],
        diff_summary: {
          repos: [
            {
              repo: 'agent-pm',
              files_changed: 1,
              insertions: 10,
              deletions: 2,
              changed_files: ['packages/server/src/service.ts'],
              touched_existing_tests: false,
            },
          ],
        },
      },
    });
    assert.equal(auditReport.status, 200);

    // 5. Two awaiting_device_test tasks (done + human_verification='pending')
    const awaitingKeys: string[] = [];
    for (let i = 0; i < 2; i++) {
      const tDone = await reqRaw(env.instance, '/api/projects/slim-proj/tasks', {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          title: `Completed device test task #${i + 1}`,
          description: makeSanitizedLongDescription(10 + i, 25),
          type: 'feature',
          priority: 1,
          status: 'ready',
          acceptance_criteria: makeSanitizedCriteria(10 + i),
        },
      });
      const claim = await reqRaw(env.instance, `/api/tasks/${tDone.data.key}/claim`, {
        method: 'POST',
        token: env.workerToken,
        body: {
          host: 'mac-ci-01',
          agent_name: `worker-done-${i}`,
          conversation_id: `conv-done-${i}`,
        },
      });
      await reqRaw(env.instance, `/api/runs/${claim.data.run.id}/report`, {
        method: 'POST',
        token: env.workerToken,
        body: {
          summary: 'Completed synthetic task and verified unit tests.',
          conversation_id: `conv-done-${i}`,
          requirement_matrix: [
            {
              criterion_id: 'AC-1',
              criterion_text: 'Synthetic check',
              status: 'met',
              test_case: 'unit test',
              result: 'passed',
            },
          ],
          implementation_diffs: [],
          no_diff_confirmed: true,
          build_results: [{ repo: 'agent-pm', command: 'npm run build', exit_code: 0 }],
          test_results: [{ level: 'L1_unit', name: 'unit', summary: 'passed' }],
          diff_summary: { repos: [] },
        },
      });
      const verdict = await reqRaw(env.instance, `/api/runs/${claim.data.run.id}/audit`, {
        method: 'POST',
        token: env.orchestratorToken,
        body: {
          auditor_conversation_id: `conv-auditor-apm18-${i}`,
          auditor_evidence_summary: {
            tool_call_count: 2,
            image_read_count: 0,
            transcript_host: 'test-runner',
          },
          rationality: { status: 'pass', notes: 'OK' },
          completeness: { status: 'pass', missing_items: [], notes: 'OK' },
          authenticity: {
            status: 'verified',
            transcript_checked: true,
            evidence_checked: true,
            notes: 'Verified',
          },
          decision: 'pass',
          summary: 'Passed to device test',
        },
      });
      assert.equal(verdict.status, 200);
      awaitingKeys.push(tDone.data.key as string);
    }

    // 6. Active run (in_progress)
    const tActive = await reqRaw(env.instance, '/api/projects/slim-proj/tasks', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        title: 'Active running task',
        description: 'Short active description for preview verification',
        status: 'ready',
      },
    });
    const activeClaim = await reqRaw(env.instance, `/api/tasks/${tActive.data.key}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: {
        host: 'mac-ci-02',
        agent_name: 'worker-active',
        conversation_id: 'conv-active-1',
      },
    });
    assert.equal(activeClaim.status, 201);

    // 7. Test Hub suite & run with waiting_for_human to verify Test Hub snapshot sections remain intact
    const importRes = await reqRaw(env.instance, '/api/projects/slim-proj/test-suites/import', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suites: [
          {
            suite_key: 'smoke-suite',
            name: 'Smoke Suite',
            stages: [
              {
                stage_key: 's1',
                name: 'Stage 1',
                mode: 'serial',
                cases: [
                  {
                    case_key: 'c1',
                    title: 'Case 1',
                    instructions: 'Run smoke check',
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    assert.equal(importRes.status, 200);
    const runRes = await reqRaw(env.instance, '/api/projects/slim-proj/test-runs', {
      method: 'POST',
      token: env.orchestratorToken,
      body: {
        suite_id: 'smoke-suite',
        artifact: { version: '1.0.0-test' },
      },
    });
    assert.equal(runRes.status, 201);
    const trKey = runRes.data.run.test_task_id as string;
    const claimCase = await reqRaw(env.instance, `/api/test-runs/${trKey}/claim`, {
      method: 'POST',
      token: env.workerToken,
      body: { agent_name: 'runner-1', host: 'mac-ci-01' },
    });
    assert.equal(claimCase.status, 200);
    assert.equal(claimCase.data.status, 'assigned');
    const execId = claimCase.data.execution.id as string;
    const pauseRes = await reqRaw(
      env.instance,
      `/api/test-executions/${execId}/pause-for-human`,
      {
        method: 'POST',
        token: env.workerToken,
        body: { instruction_for_human: 'Confirm synthetic popup dialog' },
      },
    );
    assert.equal(pauseRes.status, 200);

    // === Verify DEFAULT REST snapshot ===
    const defaultRest = await reqRaw(env.instance, '/api/projects/slim-proj/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(defaultRest.status, 200);
    const snap = defaultRest.data;

    // AC-1: awaiting_device_test queue is empty by default, counts stays exact
    assert.deepEqual(snap.queues.awaiting_device_test, []);
    assert.equal(snap.counts.awaiting_device_test, 2);
    assert.equal(snap.counts.done, 2);
    assert.equal(snap.counts.ready, 1);
    assert.equal(snap.counts.in_progress, 1);
    assert.equal(snap.counts.in_audit, 1);
    assert.equal(snap.counts.blocked, 1);
    assert.equal(snap.counts.draft, 1);

    // Structural integrity of non-queue snapshot fields
    assert.equal(snap.capacity.active_count, 1);
    assert.equal(snap.capacity.max_concurrency, 3);
    assert.equal(snap.capacity.available_slots, 2);
    assert.equal(snap.active_runs.length, 1);
    assert.equal(snap.active_runs[0].task_title, 'Active running task');
    assert.ok(Array.isArray(snap.stale_runs));
    assert.equal(snap.pending_submissions_count, 1);
    assert.equal(snap.context_index.length, 1);
    assert.equal(snap.context_index[0].slug, 'arch');
    assert.equal(snap.active_test_runs.length, 1);
    assert.equal(snap.active_test_runs[0].test_task_id, trKey);
    assert.equal(snap.waiting_human_executions.length, 1);
    assert.equal(snap.waiting_human_executions[0].execution_id, execId);
    assert.ok(Array.isArray(snap.blocked_test_runs));
    assert.ok(Array.isArray(snap.unlinked_failed_executions));

    // AC-2: Summary queues strip description, acceptance_criteria, human_feedback_note
    const assertSummaryTaskShape = (item: Record<string, any>) => {
      for (const field of [
        'id',
        'key',
        'title',
        'type',
        'priority',
        'status',
        'auto_dispatch',
        'blocked_by',
        'related_to',
        'retry_count',
        'max_retries',
        'active_run_id',
        'target_repos',
        'required_capabilities',
        'human_verification',
        'updated_at',
        'created_at',
      ]) {
        assert.ok(field in item, `Expected summary field "${field}" on task ${item.key}`);
      }
      assert.equal('description' in item, false, `description must be omitted in summary mode`);
      assert.equal(
        'acceptance_criteria' in item,
        false,
        `acceptance_criteria must be omitted in summary mode`,
      );
      assert.equal(
        'human_feedback_note' in item,
        false,
        `human_feedback_note must be omitted in summary mode`,
      );
    };

    assert.equal(snap.queues.dispatchable.length, 1);
    assertSummaryTaskShape(snap.queues.dispatchable[0]);
    assert.equal(snap.queues.blocked.length, 1);
    assertSummaryTaskShape(snap.queues.blocked[0]);
    assert.equal(snap.queues.blocked[0].blocked_reason, 'Waiting for upstream fixture');
    assert.equal(snap.queues.draft.length, 1);
    assertSummaryTaskShape(snap.queues.draft[0]);

    // pending_audit keeps summary task + key run fields
    assert.equal(snap.queues.pending_audit.length, 1);
    const pa = snap.queues.pending_audit[0];
    assertSummaryTaskShape(pa.task);
    assert.equal(pa.run.id, auditRunId);
    assert.equal(pa.run.attempt, 1);
    assert.equal(pa.run.agent_name, 'worker-audit');
    assert.equal(pa.run.status, 'submitted');
    assert.ok(typeof pa.run.submitted_at === 'string' && pa.run.submitted_at.length > 0);
    assert.equal(pa.run.host, 'mac-ci-01');
    assert.equal(pa.run.conversation_id, 'conv-audit-001');
    assert.equal('workspace_path' in pa.run, false);
    assert.equal('task_summary' in pa.run, false);

    // === Verify DEFAULT MCP get_project_snapshot matches REST defaults ===
    const defaultMcp = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
      project_id: 'slim-proj',
    });
    assert.equal(defaultMcp.status, 200);
    assert.ok(!defaultMcp.rpc.result?.isError);
    assert.deepEqual(defaultMcp.parsed.queues.awaiting_device_test, []);
    assert.equal(defaultMcp.parsed.counts.awaiting_device_test, 2);
    assertSummaryTaskShape(defaultMcp.parsed.queues.dispatchable[0]);
    assertSummaryTaskShape(defaultMcp.parsed.queues.pending_audit[0].task);
    assert.equal(defaultMcp.parsed.queues.pending_audit[0].run.id, auditRunId);

    // === Verify include_awaiting_device_test=true (summary mode) via REST & MCP ===
    const incRest = await reqRaw(
      env.instance,
      '/api/projects/slim-proj/snapshot?include_awaiting_device_test=true',
      { token: env.orchestratorToken },
    );
    assert.equal(incRest.status, 200);
    assert.deepEqual(
      incRest.data.queues.awaiting_device_test.map((t: { key: string }) => t.key),
      awaitingKeys,
    );
    for (const item of incRest.data.queues.awaiting_device_test) {
      assertSummaryTaskShape(item);
    }

    // Numeric boolean '1' / '0' support
    const incOneRest = await reqRaw(
      env.instance,
      '/api/projects/slim-proj/snapshot?include_awaiting_device_test=1',
      { token: env.orchestratorToken },
    );
    assert.equal(incOneRest.status, 200);
    assert.equal(incOneRest.data.queues.awaiting_device_test.length, 2);

    const incZeroRest = await reqRaw(
      env.instance,
      '/api/projects/slim-proj/snapshot?include_awaiting_device_test=0',
      { token: env.orchestratorToken },
    );
    assert.equal(incZeroRest.status, 200);
    assert.deepEqual(incZeroRest.data.queues.awaiting_device_test, []);

    const incMcp = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
      project_id: 'slim-proj',
      include_awaiting_device_test: true,
    });
    assert.equal(incMcp.status, 200);
    assert.ok(!incMcp.rpc.result?.isError);
    assert.equal(incMcp.parsed.queues.awaiting_device_test.length, 2);
    assertSummaryTaskShape(incMcp.parsed.queues.awaiting_device_test[0]);

    // === Verify detail_level=full (without include_awaiting_device_test) ===
    const fullOnlyRest = await reqRaw(
      env.instance,
      '/api/projects/slim-proj/snapshot?detail_level=full',
      { token: env.orchestratorToken },
    );
    assert.equal(fullOnlyRest.status, 200);
    assert.deepEqual(fullOnlyRest.data.queues.awaiting_device_test, []);
    assert.ok(
      typeof fullOnlyRest.data.queues.dispatchable[0].description === 'string' &&
        fullOnlyRest.data.queues.dispatchable[0].description.length > 500,
    );
    assert.equal(fullOnlyRest.data.queues.dispatchable[0].acceptance_criteria.length, 4);
    assert.equal(
      fullOnlyRest.data.queues.pending_audit[0].run.workspace_path,
      '/workspace/sanitized-audit',
    );
    assert.ok(typeof fullOnlyRest.data.queues.pending_audit[0].run.task_summary === 'string');

    // === Verify detail_level=full + include_awaiting_device_test=true (full legacy compat) ===
    const fullBothRest = await reqRaw(
      env.instance,
      '/api/projects/slim-proj/snapshot?detail_level=full&include_awaiting_device_test=true',
      { token: env.orchestratorToken },
    );
    assert.equal(fullBothRest.status, 200);
    assert.equal(fullBothRest.data.queues.awaiting_device_test.length, 2);
    assert.ok(fullBothRest.data.queues.awaiting_device_test[0].description.length > 500);
    assert.equal(fullBothRest.data.queues.awaiting_device_test[0].acceptance_criteria.length, 4);

    const fullBothMcp = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
      project_id: 'slim-proj',
      detail_level: 'full',
      include_awaiting_device_test: true,
    });
    assert.equal(fullBothMcp.status, 200);
    assert.ok(!fullBothMcp.rpc.result?.isError);
    assert.equal(fullBothMcp.parsed.queues.awaiting_device_test.length, 2);
    assert.ok(fullBothMcp.parsed.queues.awaiting_device_test[0].description.length > 500);
    assert.equal(fullBothMcp.parsed.queues.awaiting_device_test[0].acceptance_criteria.length, 4);
  });

  it('AC-3: rejects invalid detail_level and include_awaiting_device_test parameters on REST & MCP', async () => {
    for (const badQuery of [
      'detail_level=verbose',
      'detail_level=minimal',
      'include_awaiting_device_test=maybe',
      'include_awaiting_device_test=2',
      'include_awaiting_device_test=yes',
    ]) {
      const res = await reqRaw(env.instance, `/api/projects/slim-proj/snapshot?${badQuery}`, {
        token: env.orchestratorToken,
      });
      assert.equal(res.status, 400, `Expected 400 for ?${badQuery}, got ${res.status}`);
      assert.equal(res.data.error, 'VALIDATION_ERROR');
    }

    // MCP schema rejects invalid enum / non-boolean
    const badMcpDetail = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'get_project_snapshot',
      {
        project_id: 'slim-proj',
        detail_level: 'verbose',
      },
    );
    assert.ok(
      badMcpDetail.rpc.error || badMcpDetail.rpc.result?.isError,
      'Expected MCP error for invalid detail_level',
    );

    const badMcpBool = await mcpCall(
      env.instance,
      env.orchestratorToken,
      'get_project_snapshot',
      {
        project_id: 'slim-proj',
        include_awaiting_device_test: 'true',
      },
    );
    assert.ok(
      badMcpBool.rpc.error || badMcpBool.rpc.result?.isError,
      'Expected MCP error for non-boolean include_awaiting_device_test',
    );
  });

  it('AC-3: large sanitized dataset (>=150 long completed tasks + >=10 active/pending/audit tasks) stays <= 15 KB by default with >98% compression vs full', async () => {
    const projRes = await reqRaw(env.instance, '/api/projects', {
      method: 'POST',
      token: env.adminToken,
      body: {
        id: 'scale-proj',
        key_prefix: 'SC',
        name: 'Scale Benchmark Project',
        max_concurrency: 2,
      },
    });
    assert.equal(projRes.status, 201);

    // Seed 3 context blocks
    for (let c = 1; c <= 3; c++) {
      await reqRaw(env.instance, `/api/projects/scale-proj/contexts/doc-${c}`, {
        method: 'PUT',
        token: env.orchestratorToken,
        body: {
          title: `Context Doc ${c}`,
          category: 'architecture',
          summary: `Sanitized summary for context block ${c}`,
          content: `# Doc ${c}\n`.repeat(20),
          tags: ['scale'],
        },
      });
    }

    const now = new Date().toISOString();
    const insertTaskStmt = env.instance.db.prepare(
      `INSERT INTO tasks (
        id, key, project_id, seq, title, description, type, priority, status,
        auto_dispatch, human_verification, acceptance_criteria_json,
        required_capabilities_json, target_repos_json, blocked_by_json, related_to_json,
        active_run_id, retry_count, max_retries, blocked_reason,
        created_by_name, reporter_name, created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    let seq = 1;
    // 155 completed awaiting_device_test tasks with ~5.5 KB description + 5 ACs each
    for (let i = 1; i <= 155; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const key = `SC-${seq}`;
      insertTaskStmt.run(
        id,
        key,
        'scale-proj',
        seq,
        `Completed sanitized task ${i}: verify release regression & telemetry`,
        makeSanitizedLongDescription(i, 32),
        i % 3 === 0 ? 'bug' : 'improvement',
        i % 4,
        'done',
        1,
        'pending',
        JSON.stringify(makeSanitizedCriteria(i, 5)),
        JSON.stringify(['macos']),
        JSON.stringify(['agent-pm']),
        '[]',
        '[]',
        null,
        0,
        2,
        null,
        'bootstrap-orchestrator',
        'qa-bot',
        now,
        now,
        now,
      );
      seq += 1;
    }

    // 12 non-completed tasks: 4 dispatchable, 2 pending_audit, 3 blocked, 3 draft
    for (let i = 1; i <= 4; i++) {
      const id = `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const key = `SC-${seq}`;
      insertTaskStmt.run(
        id,
        key,
        'scale-proj',
        seq,
        `Dispatchable task ${i}`,
        makeSanitizedLongDescription(200 + i, 28),
        'feature',
        1,
        'ready',
        1,
        'none',
        JSON.stringify(makeSanitizedCriteria(200 + i, 4)),
        JSON.stringify(['macos']),
        JSON.stringify(['agent-pm']),
        '[]',
        '[]',
        null,
        0,
        2,
        null,
        'bootstrap-orchestrator',
        'pm-bot',
        now,
        now,
        null,
      );
      seq += 1;
    }

    const insertRunStmt = env.instance.db.prepare(
      `INSERT INTO agent_runs (
        id, task_id, task_key, project_id, attempt, host, agent_name,
        conversation_id, branch, workspace_path, model, status, phase_note,
        lease_expires_at, last_heartbeat_at, started_at, submitted_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (let i = 1; i <= 2; i++) {
      const taskId = `20000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const runId = `30000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const key = `SC-${seq}`;
      insertTaskStmt.run(
        taskId,
        key,
        'scale-proj',
        seq,
        `Pending audit task ${i}`,
        makeSanitizedLongDescription(300 + i, 28),
        'improvement',
        0,
        'in_audit',
        1,
        'none',
        JSON.stringify(makeSanitizedCriteria(300 + i, 4)),
        JSON.stringify(['macos']),
        JSON.stringify(['agent-pm']),
        '[]',
        '[]',
        runId,
        0,
        2,
        null,
        'bootstrap-orchestrator',
        'pm-bot',
        now,
        now,
        null,
      );
      insertRunStmt.run(
        runId,
        taskId,
        key,
        'scale-proj',
        1,
        'mac-ci-01',
        `worker-audit-${i}`,
        `conv-scale-audit-${i}`,
        `feat/sc-${seq}`,
        '/workspace/sanitized-scale',
        'gemini-4-neon',
        'submitted',
        'Submitted report',
        now,
        now,
        now,
        now,
        null,
      );
      seq += 1;
    }

    for (let i = 1; i <= 3; i++) {
      const id = `40000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const key = `SC-${seq}`;
      insertTaskStmt.run(
        id,
        key,
        'scale-proj',
        seq,
        `Blocked task ${i}`,
        makeSanitizedLongDescription(400 + i, 28),
        'bug',
        1,
        'blocked',
        1,
        'none',
        JSON.stringify(makeSanitizedCriteria(400 + i, 4)),
        '[]',
        JSON.stringify(['agent-pm']),
        '[]',
        '[]',
        null,
        1,
        2,
        'Waiting on external dependency',
        'bootstrap-orchestrator',
        'pm-bot',
        now,
        now,
        null,
      );
      seq += 1;
    }

    for (let i = 1; i <= 3; i++) {
      const id = `50000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const key = `SC-${seq}`;
      insertTaskStmt.run(
        id,
        key,
        'scale-proj',
        seq,
        `Draft task ${i}`,
        makeSanitizedLongDescription(500 + i, 28),
        'chore',
        3,
        'draft',
        0,
        'none',
        JSON.stringify(makeSanitizedCriteria(500 + i, 4)),
        '[]',
        '[]',
        '[]',
        '[]',
        null,
        0,
        2,
        null,
        'bootstrap-orchestrator',
        'pm-bot',
        now,
        now,
        null,
      );
      seq += 1;
    }

    env.instance.db
      .prepare('UPDATE projects SET next_task_seq = ? WHERE id = ?')
      .run(seq, 'scale-proj');

    // Measure default REST snapshot vs full REST snapshot
    const defaultRes = await reqRaw(env.instance, '/api/projects/scale-proj/snapshot', {
      token: env.orchestratorToken,
    });
    assert.equal(defaultRes.status, 200);
    const defaultBytes = Buffer.byteLength(defaultRes.text, 'utf8');

    const fullRes = await reqRaw(
      env.instance,
      '/api/projects/scale-proj/snapshot?detail_level=full&include_awaiting_device_test=true',
      { token: env.orchestratorToken },
    );
    assert.equal(fullRes.status, 200);
    const fullBytes = Buffer.byteLength(fullRes.text, 'utf8');

    const reductionRatio = 1 - defaultBytes / fullBytes;

    // Exact queue & count assertions
    assert.equal(defaultRes.data.counts.awaiting_device_test, 155);
    assert.equal(defaultRes.data.counts.done, 155);
    assert.equal(defaultRes.data.queues.awaiting_device_test.length, 0);
    assert.equal(defaultRes.data.queues.dispatchable.length, 4);
    assert.equal(defaultRes.data.queues.pending_audit.length, 2);
    assert.equal(defaultRes.data.queues.blocked.length, 3);
    assert.equal(defaultRes.data.queues.draft.length, 3);
    assert.equal(fullRes.data.queues.awaiting_device_test.length, 155);

    // Payload size ceiling (AC-3: <= 15 KB & > 98% compression vs full)
    assert.ok(
      defaultBytes <= 15 * 1024,
      `Expected default snapshot <= 15360 bytes, got ${defaultBytes} bytes`,
    );
    assert.ok(
      fullBytes > 900 * 1024,
      `Expected full snapshot > 900 KB for realistic benchmark, got ${fullBytes} bytes`,
    );
    assert.ok(
      reductionRatio > 0.98,
      `Expected >98% compression ratio, got ${(reductionRatio * 100).toFixed(2)}% (${defaultBytes}B vs ${fullBytes}B)`,
    );

    // Also confirm MCP default snapshot is slimmed vs MCP full
    const mcpDefault = await mcpCall(env.instance, env.orchestratorToken, 'get_project_snapshot', {
      project_id: 'scale-proj',
    });
    assert.equal(mcpDefault.status, 200);
    assert.ok(!mcpDefault.rpc.result?.isError);
    const mcpDefaultCompactBytes = Buffer.byteLength(JSON.stringify(mcpDefault.parsed), 'utf8');
    assert.ok(
      mcpDefaultCompactBytes <= 15 * 1024,
      `Expected MCP default snapshot JSON <= 15360 bytes, got ${mcpDefaultCompactBytes} bytes`,
    );
  });
});
