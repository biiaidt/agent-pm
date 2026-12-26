#!/usr/bin/env node
/**
 * APM-33 AgentPM First-Station 0-Token Poller Watchdog (Self-Bootstrap CLI)
 *
 * Uses `scripts/poller-recovery-core.mjs` to:
 * - Poll `agent-pm` compact project snapshot (0 LLM tokens)
 * - Detect stalled/actionable workflow pipelines & pending task queues
 * - Dedupe via `poller-last-state.json` with TTL re-wake + exponential backoff circuit breaker
 * - Scan `orca orchestration worker-list --json` and release ONLY settled (`succeeded`/`failed`)
 *   `terminalState=reclaimable` sessions owned by `agentpm` (never harming running or sibling-project workers)
 */
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_BACKOFF_MULTIPLIER,
  DEFAULT_MAX_BACKOFF_SECONDS,
  DEFAULT_MAX_CONSECUTIVE_WAKEUPS,
  DEFAULT_TTL_SECONDS,
  runPollerCycle,
} from './poller-recovery-core.mjs';

function printHelp() {
  console.log(`Usage: node scripts/agentpm-poller-watchdog.mjs [options]

0-Token watchdog for AgentPM (and reusable reference for other projects).

Options:
  --url <URL>               AgentPM base URL (default: env AGENT_PM_URL or http://127.0.0.1:3200)
  --project <ID>            Project ID (default: agentpm)
  --token <TOKEN>           Bearer token (prefer env AGENT_PM_ORCHESTRATOR_TOKEN)
  --state-file <PATH>       Path to poller-last-state.json (default: <tmpdir>/agentpm-poller-last-state.json)
  --ttl-seconds <SEC>       Same-fingerprint TTL re-wake window (default: ${DEFAULT_TTL_SECONDS})
  --max-wakeups <N>         Max consecutive same-fingerprint wakeups before circuit break (default: ${DEFAULT_MAX_CONSECUTIVE_WAKEUPS})
  --max-backoff <SEC>       Max exponential backoff seconds (default: ${DEFAULT_MAX_BACKOFF_SECONDS})
  --task-prefixes <CSV>     Owned task key prefixes for worker reclaim (default: APM)
  --workspace-hints <CSV>   Owned workspace path substrings (default: agent-pm,agentpm)
  --reclaim-workers         Enable 0-Token Orca settled reclaimable worker-release scan
  --from-session <ID>       Optional Orca session ID passed via --from
  --dry-run                 Evaluate without persisting state or calling worker-release
  -h, --help                Show help
`);
}

function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.AGENT_PM_URL || 'http://127.0.0.1:3200',
    projectId: process.env.AGENT_PM_PROJECT_ID || 'agentpm',
    token: process.env.AGENT_PM_ORCHESTRATOR_TOKEN || process.env.AGENT_PM_TOKEN || '',
    stateFile: '',
    ttlSeconds: DEFAULT_TTL_SECONDS,
    maxConsecutiveWakeups: DEFAULT_MAX_CONSECUTIVE_WAKEUPS,
    maxBackoffSeconds: DEFAULT_MAX_BACKOFF_SECONDS,
    backoffMultiplier: DEFAULT_BACKOFF_MULTIPLIER,
    taskKeyPrefixes: ['APM'],
    workspaceSubstrings: ['agent-pm', 'agentpm'],
    projectAliases: ['agent-pm', 'agentpm'],
    enableWorkerReclaim: false,
    fromSession: process.env.ORCA_SESSION_ID || '',
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--reclaim-workers') opts.enableWorkerReclaim = true;
    else if (arg === '--url' && argv[i + 1]) opts.baseUrl = argv[++i];
    else if (arg === '--project' && argv[i + 1]) opts.projectId = argv[++i];
    else if (arg === '--token' && argv[i + 1]) opts.token = argv[++i];
    else if (arg === '--state-file' && argv[i + 1]) opts.stateFile = argv[++i];
    else if (arg === '--ttl-seconds' && argv[i + 1]) {
      opts.ttlSeconds = Number.parseInt(argv[++i], 10);
    } else if (arg === '--max-wakeups' && argv[i + 1]) {
      opts.maxConsecutiveWakeups = Number.parseInt(argv[++i], 10);
    } else if (arg === '--max-backoff' && argv[i + 1]) {
      opts.maxBackoffSeconds = Number.parseInt(argv[++i], 10);
    } else if (arg === '--task-prefixes' && argv[i + 1]) {
      opts.taskKeyPrefixes = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--workspace-hints' && argv[i + 1]) {
      opts.workspaceSubstrings = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--from-session' && argv[i + 1]) {
      opts.fromSession = argv[++i];
    } else {
      console.error(`[agentpm-poller-watchdog] Unknown or incomplete argument: ${arg}`);
      process.exit(2);
    }
  }

  if (!opts.stateFile) {
    opts.stateFile = path.join(os.tmpdir(), `${opts.projectId}-poller-last-state.json`);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}

if (!opts.token) {
  console.error(
    '[agentpm-poller-watchdog] Missing API token. Set AGENT_PM_ORCHESTRATOR_TOKEN or pass --token.',
  );
  process.exit(2);
}

try {
  const result = await runPollerCycle(opts);
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
} catch (err) {
  console.error(
    `[agentpm-poller-watchdog] Error: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}
