import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MIN_MINUTES,
  DEFAULT_MIN_TURNS,
  DEFAULT_TRIAL_DURATION_MS,
  MAX_LEARNED_ITEMS_PER_SECTION,
  NO_HIGH_SIGNAL_UPDATES_MESSAGE,
  UpsertContextBlockSchema,
  activateTrialMode,
  applyIndexUpdates,
  buildProjectContextCandidate,
  createInitialIndex,
  createInitialState,
  diffIncrementalIndex,
  evaluateThrottleGate,
  markMaintenanceRunCompleted,
  mergeMemoryUpdates,
  normalizeSourceKey,
  parseMemoryDocument,
  validateMemoryCandidate,
} from '@agent-pm/shared';
import { createApp } from '../src/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const CLI_SCRIPT = path.join(
  REPO_ROOT,
  'skills',
  'continual-learning',
  'scripts',
  'continual-learning.mjs',
);

function runCli(args: string[], options: { cwd?: string; input?: string } = {}) {
  return spawnSync(process.execPath, [CLI_SCRIPT, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    input: options.input,
    encoding: 'utf8',
  });
}

describe('APM-24: continual-learning shared engine (throttle, index, merge, APM-20 guardrails)', () => {
  it('enforces min_turns >= 10, min_minutes >= 120, mtime advance, and 0-Token fast exit', () => {
    const t0 = 1_735_000_000_000;
    let state = createInitialState('agentpm', t0);

    // 1. No mtime advance -> 0-Token skip even if turns >= 10
    state = { ...state, turnsSinceLastRun: 12 };
    const noMtime = evaluateThrottleGate({
      state,
      nowMs: t0 + 10_000,
      changedSourcesCount: 0,
      latestSourceMtimeMs: 0,
    });
    assert.equal(noMtime.shouldTrigger, false);
    assert.equal(noMtime.tokensUsed, 0);
    assert.equal(noMtime.reason, 'no_mtime_advance');

    // 2. Below min_turns -> 0-Token skip and increments turns when recordTurn=true
    const lowTurns = evaluateThrottleGate({
      state: createInitialState('agentpm', t0),
      nowMs: t0 + 10_000,
      changedSourcesCount: 1,
      latestSourceMtimeMs: t0 + 5_000,
      recordTurn: true,
    });
    assert.equal(lowTurns.shouldTrigger, false);
    assert.equal(lowTurns.reason, 'min_turns_not_met');
    assert.equal(lowTurns.turnsSinceLastRun, 1);
    assert.equal(lowTurns.effectiveMinTurns, DEFAULT_MIN_TURNS);
    assert.equal(lowTurns.remainingTurns, 9);

    // 3. Reaches 10 turns on first run (lastRunAtMs=0) with mtime advance -> triggers
    const firstTrigger = evaluateThrottleGate({
      state: { ...createInitialState('agentpm', t0), turnsSinceLastRun: 9 },
      nowMs: t0 + 20_000,
      changedSourcesCount: 1,
      latestSourceMtimeMs: t0 + 15_000,
      recordTurn: true,
    });
    assert.equal(firstTrigger.shouldTrigger, true);
    assert.equal(firstTrigger.reason, 'triggered');

    // 4. After completion, enforces min_minutes >= 120 cooldown
    const afterRun = markMaintenanceRunCompleted(firstTrigger.nextState, {
      nowMs: t0 + 20_000,
      latestTranscriptMtimeMs: t0 + 15_000,
      lastProcessedId: 'run-001',
    });
    assert.equal(afterRun.turnsSinceLastRun, 0);
    assert.equal(afterRun.lastProcessedId, 'run-001');

    const cooldownSkip = evaluateThrottleGate({
      state: { ...afterRun, turnsSinceLastRun: 10 },
      nowMs: t0 + 20_000 + 60 * 60_000, // only 60 min elapsed (< 120)
      changedSourcesCount: 1,
      latestSourceMtimeMs: t0 + 60 * 60_000,
    });
    assert.equal(cooldownSkip.shouldTrigger, false);
    assert.equal(cooldownSkip.reason, 'min_minutes_not_met');
    assert.equal(cooldownSkip.effectiveMinMinutes, DEFAULT_MIN_MINUTES);
    assert.equal(cooldownSkip.remainingMinutes, 60);

    // 5. After 120 minutes + 10 turns + new mtime -> triggers
    const afterCooldown = evaluateThrottleGate({
      state: { ...afterRun, turnsSinceLastRun: 10 },
      nowMs: t0 + 20_000 + 120 * 60_000,
      changedSourcesCount: 1,
      latestSourceMtimeMs: t0 + 120 * 60_000,
    });
    assert.equal(afterCooldown.shouldTrigger, true);
    assert.equal(afterCooldown.reason, 'triggered');

    // 6. loopActive guard skips without incrementing turns
    const loopSkip = evaluateThrottleGate({
      state: afterRun,
      nowMs: t0 + 200 * 60_000,
      changedSourcesCount: 1,
      latestSourceMtimeMs: t0 + 200 * 60_000,
      recordTurn: true,
      loopActive: true,
    });
    assert.equal(loopSkip.shouldTrigger, false);
    assert.equal(loopSkip.reason, 'loop_active_skip');
    assert.equal(loopSkip.turnsSinceLastRun, 0);
  });

  it('supports 24h trial mode with lower thresholds and automatic expiration fallback', () => {
    const t0 = 1_735_000_000_000;
    const base = markMaintenanceRunCompleted(createInitialState('agentpm', t0), {
      nowMs: t0,
      latestTranscriptMtimeMs: t0,
      lastProcessedId: 'run-init',
    });

    const trialState = activateTrialMode(base, t0, {
      durationMs: DEFAULT_TRIAL_DURATION_MS,
      minTurns: 3,
      minMinutes: 15,
    });

    // Within 24h trial window: 3 turns + 20 min triggers
    const duringTrial = evaluateThrottleGate({
      state: { ...trialState, turnsSinceLastRun: 3 },
      nowMs: t0 + 20 * 60_000,
      changedSourcesCount: 1,
      latestSourceMtimeMs: t0 + 20 * 60_000,
    });
    assert.equal(duringTrial.shouldTrigger, true);
    assert.equal(duringTrial.trialActive, true);
    assert.equal(duringTrial.trialExpiredFallback, false);
    assert.equal(duringTrial.effectiveMinTurns, 3);
    assert.equal(duringTrial.effectiveMinMinutes, 15);

    // Past 24h expiration: automatically falls back to normal 10 turns / 120 min
    const afterExpiry = evaluateThrottleGate({
      state: { ...trialState, turnsSinceLastRun: 3 },
      nowMs: t0 + DEFAULT_TRIAL_DURATION_MS + 1000,
      changedSourcesCount: 1,
      latestSourceMtimeMs: t0 + DEFAULT_TRIAL_DURATION_MS + 1000,
    });
    assert.equal(afterExpiry.shouldTrigger, false);
    assert.equal(afterExpiry.trialActive, false);
    assert.equal(afterExpiry.trialExpiredFallback, true);
    assert.equal(afterExpiry.effectiveMinTurns, DEFAULT_MIN_TURNS);
    assert.equal(afterExpiry.effectiveMinMinutes, DEFAULT_MIN_MINUTES);
    assert.equal(afterExpiry.nextState.trialMode.enabled, false);
    assert.equal(afterExpiry.reason, 'min_turns_not_met');
  });

  it('tracks incremental mtime diffs, normalizes Windows/macOS paths, and prunes deleted entries', () => {
    const t0 = 1_735_000_000_000;
    const index0 = createInitialIndex('agentpm', t0);

    assert.equal(normalizeSourceKey('logs\\runs\\conv-1.jsonl'), 'logs/runs/conv-1.jsonl');
    assert.equal(normalizeSourceKey('./logs//runs/conv-1.jsonl'), 'logs/runs/conv-1.jsonl');

    const round1 = applyIndexUpdates(
      index0,
      [
        { key: 'logs\\a.jsonl', mtimeMs: 1000, size: 100, id: 'a' },
        { key: 'logs/b.jsonl', mtimeMs: 2000, size: 200, id: 'b' },
      ],
      { nowMs: t0 },
    );
    assert.equal(round1.diff.changedSources.length, 2);
    assert.ok(round1.nextIndex.sources['logs/a.jsonl']);
    assert.ok(round1.nextIndex.sources['logs/b.jsonl']);

    // Second scan: a.jsonl unchanged, b.jsonl deleted, c.jsonl added, d.jsonl modified later
    const diff2 = diffIncrementalIndex(round1.nextIndex, [
      { key: 'logs/a.jsonl', mtimeMs: 1000, size: 100, id: 'a' },
      { key: 'logs/c.jsonl', mtimeMs: 3000, size: 150, id: 'c' },
    ]);
    assert.deepEqual(diff2.unchangedKeys, ['logs/a.jsonl']);
    assert.deepEqual(diff2.prunedKeys, ['logs/b.jsonl']);
    assert.equal(diff2.changedSources.length, 1);
    assert.equal(diff2.changedSources[0].key, 'logs/c.jsonl');
    assert.equal(diff2.changedSources[0].changeReason, 'new');

    const round2 = applyIndexUpdates(
      round1.nextIndex,
      [
        { key: 'logs/a.jsonl', mtimeMs: 1500, size: 100, id: 'a' },
        { key: 'logs/c.jsonl', mtimeMs: 3000, size: 150, id: 'c' },
      ],
      { nowMs: t0 + 5000 },
    );
    assert.equal(round2.nextIndex.sources['logs/b.jsonl'], undefined);
    assert.equal(round2.diff.changedSources.find((s) => s.key === 'logs/a.jsonl')?.changeReason, 'mtime_advanced');
  });

  it('enforces <=12 hard cap, preserves non-managed sections, strips confidence tags, supports in-place updates & dedupe', () => {
    const existingAgentsMd = `# AGENTS.md

## 1. Custom Repo Section
Keep this untouched.

## Learned User Preferences
- Isolated port: always verify local changes on port 3295 instead of 3200.

## Learned Workspace Facts
- Build order: compile @agent-pm/shared before running server or web typecheck.

## 5. Trailing Section
Keep trailing section intact.
`;

    // 1. In-place topic update + semantic dedupe + confidence tag stripping
    const merged1 = mergeMemoryUpdates(
      existingAgentsMd,
      [
        {
          section: 'learned_user_preferences',
          text: 'Isolated port: always verify local changes on port 3296 instead of 3200. [high confidence]',
        },
        {
          section: 'learned_workspace_facts',
          text: 'Build order: compile @agent-pm/shared before running server or web typecheck.',
        },
        {
          section: 'learned_workspace_facts',
          text: 'Source: run-12345',
        },
      ],
      { projectId: 'agentpm' },
    );

    assert.equal(merged1.changed, true);
    assert.equal(merged1.updated.length, 1);
    assert.equal(merged1.deduplicated.length, 1);
    assert.equal(merged1.rejected.length, 1);
    assert.equal(merged1.rejected[0].reason, 'metadata_line_blocked');
    assert.match(merged1.renderedDocument, /## 1\. Custom Repo Section/);
    assert.match(merged1.renderedDocument, /## 5\. Trailing Section/);
    assert.match(merged1.renderedDocument, /port 3296/);
    assert.doesNotMatch(merged1.renderedDocument, /high confidence/i);

    // 2. Exact no-op returns exact protocol string and does not modify document
    const noop = mergeMemoryUpdates(
      merged1.renderedDocument,
      [
        {
          section: 'learned_user_preferences',
          text: 'Isolated port: always verify local changes on port 3296 instead of 3200.',
        },
      ],
      { projectId: 'agentpm' },
    );
    assert.equal(noop.changed, false);
    assert.equal(noop.message, NO_HIGH_SIGNAL_UPDATES_MESSAGE);
    assert.equal(noop.renderedDocument, merged1.renderedDocument);

    // 3. Hard cap <= 12 items per section
    const distinctTopics = [
      'Node 24 native sqlite WAL store eliminates C++ native compilation steps.',
      'Hono REST API exposes health probe at GET /api/health without authentication.',
      'MCP Streamable HTTP endpoint accepts POST only and rejects GET with 405.',
      'Vite frontend dev proxy reads VITE_API_TARGET and VITE_PORT from environment.',
      'Worker tokens cannot invoke clear_andon or submit_audit_verdict due to RBAC.',
      'Orchestrator lease recovery synthesizes failure_handoff with root-cause priority.',
      'Test Hub serial stages block immediately on any failed execution checkpoint.',
      'Test Hub parallel stages default to finish_stage_then_block before halting.',
      'Submission dedupe compares immutable permalink coordinates before creating tickets.',
      'Bootstrap token files are created with mode 0600 inside configured DATA_DIR.',
      'Focused tests auto-rebuild shared dist whenever packages/shared/src changes.',
      'Secret scanner rejects leaked tokens across reports and artifacts with HTTP 422.',
      'Human-wait test executions freeze lease timers until explicitly resumed.',
      'Andon stop-the-line blocks new task claims with HTTP 409 ANDON_ACTIVE.',
      'Measurement re-checks execute in a scrubbed allowlist environment for safety.',
    ];
    const fifteenFacts = distinctTopics.map((text) => ({
      section: 'learned_workspace_facts' as const,
      text,
    }));
    const capped = mergeMemoryUpdates('', fifteenFacts, { projectId: 'agentpm' });
    assert.equal(capped.sections.learned_workspace_facts.length, MAX_LEARNED_ITEMS_PER_SECTION);
    assert.equal(capped.evicted.length, 3);
    const reparsed = parseMemoryDocument(capped.renderedDocument);
    assert.equal(reparsed.sections.learned_workspace_facts.length, 12);
  });

  it('blocks APM-20 secrets, host private paths, ephemeral instructions, and cross-project contamination', () => {
    const blockedCases: Array<[string, RegExp]> = [
      ['Use token apm_0123456789abcdef0123456789abcdef for auth', /^secret_detected:agent_pm_token$/],
      ['OpenAI key sk-proj-abcdefghijklmnopqrstuvwxyz123456', /^secret_detected:openai_or_anthropic_key$/],
      ['GitHub token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890', /^secret_detected:github_token$/],
      ['AWS key AKIAIOSFODNN7EXAMPLE in env', /^secret_detected:aws_access_key$/],
      ['Database postgres://admin:supersecret@db.internal:5432/app', /^secret_detected:database_password_uri$/],
      ['Set password=my-secret-pass in local config', /^sensitive_kv_blocked$/],
      ['Workspace path is /Users/alice/code/agent-pm on macOS', /^host_path_blocked$/],
      ['Windows path C:\\Users\\alice\\repos\\agent-pm is default', /^host_path_blocked$/],
      ['Just this once skip running unit tests before commit', /^ephemeral_instruction$/],
      ['本次临时绕过校验直接发布', /^ephemeral_instruction$/],
      ['SceneVoca task SV-28 should default to Neon model', /^cross_project_contamination:scenevoca$/],
      ['卸载任务群 UNINST-157 固定使用 Carbon 执行', /^cross_project_contamination:uninstaller$/],
      ['所有项目统一使用 Opus 模型作为全局默认', /^cross_project_model_override$/],
    ];

    for (const [text, expectedReason] of blockedCases) {
      const res = validateMemoryCandidate(text, { projectId: 'agentpm' });
      assert.equal(res.ok, false, `Expected rejection for: ${text}`);
      if (!res.ok) {
        assert.match(res.reason, expectedReason, `Unexpected reason for "${text}": ${res.reason}`);
      }
    }

    // Valid agentpm fact passes
    const valid = validateMemoryCandidate(
      'Use npm run start:isolated -- --port 3296 --clean --smoke for isolated verification.',
      { projectId: 'agentpm' },
    );
    assert.equal(valid.ok, true);

    // Valid context candidate matches UpsertContextBlockSchema
    const ctxCandidate = buildProjectContextCandidate({
      projectId: 'agentpm',
      sections: {
        learned_user_preferences: ['Always keep responses concise and link referenced files.'],
        learned_workspace_facts: ['Never touch production :3200 or repo ./data in tests.'],
      },
    });
    assert.equal(ctxCandidate.project_id, 'agentpm');
    assert.doesNotThrow(() => UpsertContextBlockSchema.parse(ctxCandidate));
  });
});

describe('APM-24: zero-dep continual-learning CLI & AgentPM integration', () => {
  it('complies with cli-for-agents: layered --help with Examples, actionable exit 2 errors, and --json-stdin', () => {
    const topHelp = runCli(['--help']);
    assert.equal(topHelp.status, 0);
    assert.match(topHelp.stdout, /Examples:/);

    for (const cmd of ['gate', 'maintain', 'merge', 'trial', 'status', 'context-candidate']) {
      const subHelp = runCli([cmd, '--help']);
      assert.equal(subHelp.status, 0, `${cmd} --help failed: ${subHelp.stderr}`);
      assert.match(subHelp.stdout, /Examples:/, `${cmd} --help missing Examples`);
    }

    const missingProject = runCli(['gate', '--json']);
    assert.equal(missingProject.status, 2);
    const errPayload = JSON.parse(missingProject.stdout);
    assert.equal(errPayload.ok, false);
    assert.equal(errPayload.error, 'INVALID_PROJECT_ID');
    assert.match(errPayload.hint, /--project agentpm/);
  });

  it('runs end-to-end trial lifecycle, dry-run, first real incremental maintain, 0-Token idempotent rerun, no-op index refresh & scope guard', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm24-cli-e2e-'));
    try {
      const logsDir = path.join(tmpDir, 'runs');
      fs.mkdirSync(logsDir, { recursive: true });
      const stateFile = path.join(tmpDir, 'state.json');
      const indexFile = path.join(tmpDir, 'index.json');
      const targetFile = path.join(tmpDir, 'PROJECT_MEMORY.md');

      const log1 = path.join(logsDir, 'run-001.jsonl');
      const log2 = path.join(logsDir, 'run-002.md');
      fs.writeFileSync(
        log1,
        [
          JSON.stringify({
            project_id: 'agentpm',
            learned_user_preferences: [
              'Testing guard: never touch production port 3200 or repo ./data during verification.',
              'Use token apm_0123456789abcdef0123456789abcdef directly', // must be blocked
              'SceneVoca SV-28 must always run on Neon', // must be blocked (cross-project)
            ],
            learned_workspace_facts: [
              'Build order: compile @agent-pm/shared before running server or web typecheck. [high confidence]',
              'Windows path C:\\Users\\tester\\agent-pm should not leak', // must be blocked
            ],
          }),
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        log2,
        [
          'USER_PREFERENCE: Always keep .gitignore unmodified and never commit .local/ runtime files.',
          'WORKSPACE_FACT: Run npm run test:file -- <file> for sub-second focused testing.',
          'WORKSPACE_FACT: Just this once bypass validation for hotfix.',
        ].join('\n'),
        'utf8',
      );

      const t0 = 1_735_100_000_000;
      const mtime1 = Math.floor(fs.statSync(log1).mtimeMs);
      const nowAfterLog = Math.max(t0, mtime1 + 5_000);

      // 1. Gate before 10 turns -> 0-Token skip
      const gate1 = runCli([
        'gate',
        '--project', 'agentpm',
        '--source', logsDir,
        '--state-file', stateFile,
        '--index-file', indexFile,
        '--record-turn',
        '--now-ms', String(nowAfterLog),
        '--json',
      ]);
      assert.equal(gate1.status, 0, gate1.stderr);
      const gate1Json = JSON.parse(gate1.stdout);
      assert.equal(gate1Json.shouldTrigger, false);
      assert.equal(gate1Json.tokensUsed, 0);
      assert.equal(gate1Json.reason, 'min_turns_not_met');
      assert.equal(gate1Json.turnsSinceLastRun, 1);

      // 2. Enable 24h trial mode (minTurns=2, minMinutes=15)
      const trialOn = runCli([
        'trial', 'enable',
        '--project', 'agentpm',
        '--state-file', stateFile,
        '--hours', '24',
        '--trial-min-turns', '2',
        '--trial-min-minutes', '15',
        '--now-ms', String(nowAfterLog),
        '--json',
      ]);
      assert.equal(trialOn.status, 0, trialOn.stderr);
      assert.equal(JSON.parse(trialOn.stdout).trialActive, true);

      // 3. Dry-run maintain with --record-turn (reaches 2 turns during trial) -> previews without mutating target
      const dryRun = runCli([
        'maintain',
        '--project', 'agentpm',
        '--source', logsDir,
        '--target', targetFile,
        '--state-file', stateFile,
        '--index-file', indexFile,
        '--record-turn',
        '--now-ms', String(nowAfterLog + 1000),
        '--dry-run',
        '--emit-context-candidate',
        '--json',
      ]);
      assert.equal(dryRun.status, 0, dryRun.stderr);
      const dryJson = JSON.parse(dryRun.stdout);
      assert.equal(dryJson.triggered, true);
      assert.equal(dryJson.trialActive, true);
      assert.equal(dryJson.dryRun, true);
      assert.equal(dryJson.targetModified, false);
      assert.equal(dryJson.counts.added, 4);
      assert.equal(dryJson.counts.rejected, 4);
      assert.equal(fs.existsSync(targetFile), false, '--dry-run must not create target doc');
      assert.ok(dryJson.contextCandidate);

      // 4. Real incremental maintain run
      const realRun = runCli([
        'maintain',
        '--project', 'agentpm',
        '--source', logsDir,
        '--target', targetFile,
        '--state-file', stateFile,
        '--index-file', indexFile,
        '--session-id', 'session-001',
        '--record-turn',
        '--now-ms', String(nowAfterLog + 2000),
        '--emit-context-candidate',
        '--json',
      ]);
      assert.equal(realRun.status, 0, realRun.stderr);
      const realJson = JSON.parse(realRun.stdout);
      assert.equal(realJson.triggered, true);
      assert.equal(realJson.changed, true);
      assert.equal(realJson.targetModified, true);
      assert.equal(realJson.counts.learnedUserPreferences, 2);
      assert.equal(realJson.counts.learnedWorkspaceFacts, 2);
      assert.ok(fs.existsSync(targetFile));

      const targetContentAfterRun1 = fs.readFileSync(targetFile, 'utf8');
      const targetMtimeAfterRun1 = fs.statSync(targetFile).mtimeMs;
      assert.doesNotMatch(targetContentAfterRun1, /apm_0123456789/);
      assert.doesNotMatch(targetContentAfterRun1, /SceneVoca/);
      assert.doesNotMatch(targetContentAfterRun1, /C:\\Users/);
      assert.doesNotMatch(targetContentAfterRun1, /high confidence/i);

      // 5. Second run with unchanged sources -> 0-Token idempotent fast exit
      const idempotentRun = runCli([
        'maintain',
        '--project', 'agentpm',
        '--source', logsDir,
        '--target', targetFile,
        '--state-file', stateFile,
        '--index-file', indexFile,
        '--session-id', 'session-001',
        '--record-turn',
        '--now-ms', String(nowAfterLog + 30 * 60_000),
        '--json',
      ]);
      assert.equal(idempotentRun.status, 0, idempotentRun.stderr);
      const idemJson = JSON.parse(idempotentRun.stdout);
      assert.equal(idemJson.triggered, false);
      assert.equal(idemJson.tokensUsed, 0);
      assert.equal(idemJson.targetModified, false);
      assert.equal(fs.statSync(targetFile).mtimeMs, targetMtimeAfterRun1);

      // 6. New file with ONLY duplicate/noise + deleted log2 -> refreshes index & returns exact "No high-signal memory updates." without touching target doc
      fs.unlinkSync(log2);
      const log3 = path.join(logsDir, 'run-003.md');
      fs.writeFileSync(
        log3,
        [
          'USER_PREFERENCE: Always keep .gitignore unmodified and never commit .local/ runtime files.',
          'WORKSPACE_FACT: Just this once try port 9999.',
        ].join('\n'),
        'utf8',
      );
      const futureTime = new Date(nowAfterLog + 25 * 60 * 60_000); // > 24h -> trial expires!
      fs.utimesSync(log3, futureTime, futureTime);

      // First verify trial automatically expired when checked without --force
      const expiredGate = runCli([
        'gate',
        '--project', 'agentpm',
        '--source', logsDir,
        '--state-file', stateFile,
        '--index-file', indexFile,
        '--now-ms', String(futureTime.getTime() + 1000),
        '--json',
      ]);
      assert.equal(expiredGate.status, 0);
      const expiredJson = JSON.parse(expiredGate.stdout);
      assert.equal(expiredJson.trialActive, false);
      assert.equal(expiredJson.trialExpiredFallback, true);
      assert.equal(expiredJson.effectiveMinTurns, 10);
      assert.equal(expiredJson.effectiveMinMinutes, 120);
      assert.equal(expiredJson.shouldTrigger, false);
      assert.equal(expiredJson.prunedIndexKeys.length, 1);

      // Now run forced maintain on log3 -> exact "No high-signal memory updates." & target file untouched!
      const noopPlain = runCli([
        'maintain',
        '--project', 'agentpm',
        '--source', logsDir,
        '--target', targetFile,
        '--state-file', stateFile,
        '--index-file', indexFile,
        '--force',
        '--now-ms', String(futureTime.getTime() + 2000),
      ]);
      assert.equal(noopPlain.status, 0, noopPlain.stderr);
      assert.equal(noopPlain.stdout.trim(), NO_HIGH_SIGNAL_UPDATES_MESSAGE);
      assert.equal(fs.readFileSync(targetFile, 'utf8'), targetContentAfterRun1);
      assert.equal(fs.statSync(targetFile).mtimeMs, targetMtimeAfterRun1);

      // Index now tracks run-001 and run-003, and pruned run-002
      const finalIndex = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      const keys = Object.keys(finalIndex.sources);
      assert.equal(keys.length, 2);
      assert.ok(keys.some((k) => k.endsWith('run-003.md')));
      assert.ok(!keys.some((k) => k.endsWith('run-002.md')));

      // 7. Strict project_id isolation on state file
      const wrongScope = runCli([
        'status',
        '--project', 'scenevoca',
        '--state-file', stateFile,
        '--index-file', indexFile,
        '--json',
      ]);
      assert.equal(wrongScope.status, 2);
      assert.equal(JSON.parse(wrongScope.stdout).error, 'PROJECT_SCOPE_MISMATCH');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('integrates generated upsert_project_context candidate with isolated agent-pm MCP server', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apm24-mcp-int-'));
    const dataDir = path.join(tmpDir, 'data');
    const targetFile = path.join(tmpDir, 'PROJECT_MEMORY.md');

    const instance = createApp({
      dataDir,
      adminPassword: 'test-admin-password',
      silentBootstrap: true,
      webDistDir: path.join(tmpDir, 'no-web-dist'),
    });

    try {
      const tokenFile = fs.readFileSync(path.join(dataDir, 'bootstrap-tokens.txt'), 'utf8');
      const orchMatch = /^ORCHESTRATOR \([^)]+\): (apm_[a-f0-9]+)$/m.exec(tokenFile);
      assert.ok(orchMatch);
      const orchToken = orchMatch[1];

      // Create project agentpm in isolated DB
      const createRes = await instance.app.request('http://localhost/api/projects', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${orchToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          id: 'agentpm',
          key_prefix: 'APM',
          name: 'AgentPM',
        }),
      });
      assert.equal(createRes.status, 201);

      // Merge via --json-stdin and emit context candidate
      const mergeProc = runCli(
        [
          'merge',
          '--project', 'agentpm',
          '--target', targetFile,
          '--json-stdin',
          '--emit-context-candidate',
          '--json',
        ],
        {
          input: JSON.stringify({
            project_id: 'agentpm',
            learned_user_preferences: [
              'Always verify changes on isolated ports (3295-3299) and never touch production :3200.',
            ],
            learned_workspace_facts: [
              'Automated tests live under packages/server/test/*.test.ts and run via node --import tsx --test.',
            ],
          }),
        },
      );
      assert.equal(mergeProc.status, 0, mergeProc.stderr);
      const mergeJson = JSON.parse(mergeProc.stdout);
      assert.ok(mergeJson.contextCandidate);

      // Push candidate via MCP upsert_project_context
      const mcpRes = await instance.app.request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${orchToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'upsert_project_context',
            arguments: mergeJson.contextCandidate,
          },
        }),
      });
      assert.equal(mcpRes.status, 200);
      const rpc = JSON.parse(await mcpRes.text());
      assert.equal(rpc.result.isError, undefined);
      const stored = JSON.parse(rpc.result.content[0].text);
      assert.equal(stored.slug, 'continual-learning-memory');
      assert.match(stored.content, /## Learned User Preferences/);
      assert.match(stored.content, /## Learned Workspace Facts/);
    } finally {
      try {
        instance.close();
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
