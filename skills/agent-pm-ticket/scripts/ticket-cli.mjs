#!/usr/bin/env node
/**
 * Zero-dependency cross-agent CLI helper for agent-pm ticket operations.
 * Works identically across Hermes, Antigravity, Claude Code, Codex, and shell agents.
 *
 * Requires Node.js >= 20 (native fetch). Prints structured JSON to stdout.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_URL = 'http://127.0.0.1:3200';
const VALID_TYPES = new Set(['feature', 'improvement', 'bug', 'chore']);
const VALID_CREATE_STATUSES = new Set(['draft', 'ready', 'blocked']);
const VALID_FEEDBACK_ACTIONS = new Set(['verified', 'reopen', 'file_bug']);
const VALID_REVIEW_STATUSES = new Set([
  'pending_review',
  'in_review',
  'approved',
  'rejected',
  'already_resolved',
  'duplicate',
]);
const VALID_SORTS = new Set(['asc', 'desc']);
const VALID_RERUN_MODES = new Set(['full', 'from_failed']);
const VALID_SCOPES = new Set(['full', 'delta_plus_smoke']);
const VALID_DETAIL_LEVELS = new Set(['summary', 'full']);
const VALID_TEST_RUN_STATUSES = new Set([
  'queued',
  'running',
  'blocked',
  'canceled',
  'passed',
  'passed_with_warnings',
]);
const VALID_ANDON_ACTIONS = new Set(['status', 'raise', 'clear']);
const VALID_ANDON_SCOPES = new Set(['global', 'project']);
const VALID_REPRO_ACTIONS = new Set(['attempt', 'gate']);
const VALID_REPRO_GATE_STATES = new Set([
  'pending',
  'reproducing',
  'repro_confirmed',
  'could_not_reproduce',
  'blocked',
  'verify_existing_fix',
  'owned_externally',
]);
const VALID_COMPENSATE_ROLLBACK_STATUSES = new Set(['pending_review', 'in_review']);
const VALID_MEASUREMENTS_ACTIONS = new Set(['get', 'check', 'record', 'audit-gate']);
const VALID_KNOWLEDGE_KINDS = new Set([
  'redline',
  'topology',
  'pitfall',
  'decision',
  'playbook',
  'glossary',
]);
const VALID_KNOWLEDGE_CATEGORIES = new Set([
  'architecture',
  'requirements',
  'repo_map',
  'testing',
  'redlines',
  'other',
]);
const VALID_KNOWLEDGE_STATUSES = new Set(['active', 'deprecated', 'all']);
const VALID_KNOWLEDGE_PROPOSAL_ACTIONS = new Set(['create', 'update', 'deprecate']);
const VALID_KNOWLEDGE_PROPOSAL_STATUSES = new Set([
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'all',
]);
const VALID_KNOWLEDGE_DECISIONS = new Set(['approve', 'reject']);
const VALID_PACK_FORMATS = new Set(['json', 'pretty', 'text']);
const KNOWLEDGE_SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const SUBCOMMAND_VERBS = new Set(['andon', 'repro', 'measurements']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function printJson(data, code = 0) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  process.exit(code);
}

function fail(error, message, extra = {}, code = 1) {
  printJson({ ok: false, error, message, ...extra }, code);
}

function parseArgs(argv) {
  const command = argv[0];
  let subcommand = null;
  let startIdx = 1;
  if (
    command &&
    SUBCOMMAND_VERBS.has(command) &&
    argv.length > 1 &&
    !argv[1].startsWith('-')
  ) {
    subcommand = argv[1];
    startIdx = 2;
  }

  const flags = {};
  const multi = new Set([
    'ac',
    'cap',
    'repo',
    'blocked-by',
    'related-to',
    'linked-task',
    'commit',
    'artifact-id',
    'keyword',
    'step',
    'evidence',
    'task-key',
    'slug',
    'tag',
    'module',
    'source-task-key',
  ]);
  const boolFlags = new Set([
    'json-stdin',
    'json',
    'help',
    'all-projects',
    'dry-run',
    'yes',
    'force',
    'pretty',
  ]);
  const optionalBoolFlags = new Set([
    'prune',
    'allow-duplicate-test-ticket',
    'include-awaiting-device-test',
    'include-closed',
    'auto-apply-duplicate',
    'reproduced',
    'require-repro-gate',
    'execute',
    'include-content',
  ]);

  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      fail(
        'INVALID_ARGUMENT',
        `Unexpected positional argument: ${arg}`,
        { example: `node ticket-cli.mjs ${command || '<command>'} --help` },
        2,
      );
    }
    const eqIdx = arg.indexOf('=');
    let key;
    let value;
    if (eqIdx !== -1) {
      key = arg.slice(2, eqIdx);
      value = arg.slice(eqIdx + 1);
    } else {
      key = arg.slice(2);
      if (boolFlags.has(key)) {
        value = true;
      } else if (optionalBoolFlags.has(key)) {
        if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
          value = 'true';
        } else {
          value = argv[++i];
        }
      } else {
        if (i + 1 >= argv.length) {
          fail(
            'MISSING_VALUE',
            `Flag --${key} requires a value`,
            { example: `node ticket-cli.mjs ${command || '<command>'} --help` },
            2,
          );
        }
        value = argv[++i];
      }
    }

    if (multi.has(key)) {
      if (!Array.isArray(flags[key])) flags[key] = [];
      flags[key].push(String(value));
    } else {
      flags[key] = value;
    }
  }

  return { command, subcommand, flags };
}

function readJsonFileSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    fail(
      'INVALID_CONFIG',
      `Failed to parse config file: ${filePath}`,
      { detail: err instanceof Error ? err.message : String(err) },
      2,
    );
  }
}

function loadConfig(flags, { requireToken = true } = {}) {
  const candidates = [];
  if (flags.config) {
    candidates.push(path.resolve(String(flags.config)));
  } else {
    candidates.push(path.join(os.homedir(), '.agent-pm', 'ticket.json'));
    candidates.push(path.resolve(process.cwd(), '.local', 'agent-pm.json'));
  }

  let fileCfg = {};
  let loadedFrom = null;
  for (const p of candidates) {
    const parsed = readJsonFileSafe(p);
    if (parsed) {
      fileCfg = parsed;
      loadedFrom = p;
      break;
    }
  }

  const url = String(flags.url || process.env.AGENT_PM_URL || fileCfg.url || DEFAULT_URL).replace(
    /\/+$/,
    '',
  );
  const token = String(process.env.AGENT_PM_TOKEN || fileCfg.token || '').trim();
  const defaultProject = String(
    process.env.AGENT_PM_DEFAULT_PROJECT ||
      fileCfg.default_project ||
      fileCfg.project_id ||
      '',
  ).trim();

  if (requireToken && !token) {
    fail(
      'MISSING_TOKEN',
      'Missing agent-pm API token.',
      {
        hint: 'Set AGENT_PM_TOKEN or create ~/.agent-pm/ticket.json with {"url":"http://<host>:3200","token":"<TOKEN>","default_project":"scenevoca"} (chmod 600).',
      },
      2,
    );
  }

  return { url, token, defaultProject, loadedFrom };
}

async function apiRequest(cfg, apiPath, { method = 'GET', body, auth = true } = {}) {
  const headers = { Accept: 'application/json' };
  if (auth && cfg.token) {
    headers.Authorization = `Bearer ${cfg.token}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res;
  try {
    res = await fetch(`${cfg.url}${apiPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    fail(
      'NETWORK_ERROR',
      `Cannot reach agent-pm server at ${cfg.url}`,
      { detail: err instanceof Error ? err.message : String(err) },
      3,
    );
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (!res.ok) {
    const errObj = data && typeof data === 'object' ? data : {};
    const extra = { status: res.status };
    if (errObj.details !== undefined) extra.details = errObj.details;
    if (res.status === 401) {
      extra.hint = 'Check AGENT_PM_TOKEN or ~/.agent-pm/ticket.json token validity.';
    } else if (res.status === 403) {
      extra.hint =
        'Insufficient token role or project_ids scope. Use orchestrator/admin within allowed project_ids for tickets & submission triage, or admin for real-device feedback.';
    } else if (res.status === 422) {
      extra.hint = 'Payload rejected by validation or secret scanner. Remove any keys/passwords/tokens.';
    }
    fail(
      String(errObj.error || `HTTP_${res.status}`),
      String(errObj.message || `Request failed with HTTP ${res.status}`),
      extra,
      1,
    );
  }

  return data;
}

async function resolveProjectId(cfg, explicitProject) {
  const chosen = String(explicitProject || cfg.defaultProject || '').trim();
  if (chosen) return chosen;

  const data = await apiRequest(cfg, '/api/projects');
  const projects = Array.isArray(data?.projects) ? data.projects : [];
  if (projects.length === 1) {
    return String(projects[0].id);
  }
  if (projects.length === 0) {
    fail('NO_PROJECTS', 'No accessible projects found in agent-pm.', {}, 1);
  }
  fail(
    'PROJECT_REQUIRED',
    'Multiple projects exist; pass --project <id> or set default_project.',
    {
      available_projects: projects.map((p) => ({
        id: p.id,
        key_prefix: p.key_prefix,
        name: p.name,
      })),
    },
    2,
  );
}

function parseBoolFlag(val, fallback) {
  if (val === undefined) return fallback;
  const s = String(val).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  fail('INVALID_BOOLEAN', `Expected true/false, got "${val}"`, {}, 2);
}

function parsePriorityFlag(val, fallback = undefined) {
  if (val === undefined) return fallback;
  const s = String(val).trim().toUpperCase();
  const mapped = s.startsWith('P') ? Number(s.slice(1)) : Number(s);
  if (!Number.isInteger(mapped) || mapped < 0 || mapped > 3) {
    fail('INVALID_PRIORITY', `Priority must be 0..3 (or P0..P3), got "${val}"`, {}, 2);
  }
  return mapped;
}

function readStdinText() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(chunks.join('')));
    process.stdin.on('error', reject);
  });
}

function summarizeTask(t) {
  if (!t) return null;
  return {
    key: t.key,
    title: t.title,
    type: t.type,
    priority: t.priority,
    priority_label: `P${t.priority}`,
    status: t.status,
    auto_dispatch: t.auto_dispatch,
    human_verification: t.human_verification,
    required_capabilities: t.required_capabilities,
    target_repos: t.target_repos,
    active_run_id: t.active_run_id,
    retry_count: t.retry_count,
    blocked_by: t.blocked_by,
    blocked_reason: t.blocked_reason,
    source_submission_id: t.source_submission_id ?? null,
    source_test_run_id: t.source_test_run_id ?? null,
    source_test_execution_id: t.source_test_execution_id ?? null,
    source_test_case_key: t.source_test_case_key ?? null,
    reporter_name: t.reporter_name ?? t.created_by_name ?? null,
    updated_at: t.updated_at,
  };
}

function summarizeSubmission(s) {
  if (!s) return null;
  return {
    id: s.id,
    project_id: s.project_id,
    title: s.title,
    category: s.category,
    status: s.status,
    submitted_by_name: s.submitted_by_name,
    submitted_by_deleted: Boolean(s.submitted_by_deleted),
    reviewed_by_role: s.reviewed_by_role ?? null,
    reviewed_by_name: s.reviewed_by_name ?? null,
    reviewed_at: s.reviewed_at ?? null,
    review_note: s.review_note ?? null,
    linked_task_keys: Array.isArray(s.linked_task_keys) ? s.linked_task_keys : [],
    duplicate_of_task_key: s.duplicate_of_task_key ?? null,
    duplicate_of_submission_id: s.duplicate_of_submission_id ?? null,
    source_coordinates: s.source_coordinates ?? null,
    triage_category: s.triage_category ?? null,
    triage_receipt_tag: s.triage_receipt_tag ?? null,
    dedupe_classification: s.dedupe_classification ?? null,
    recurrence_count: s.recurrence_count ?? 1,
    require_repro_gate: Boolean(s.require_repro_gate),
    repro_gate: s.repro_gate ?? 'pending',
    repro_attempts_count: Array.isArray(s.repro_attempts) ? s.repro_attempts.length : 0,
    redaction_reasons: Array.isArray(s.redaction_reasons) ? s.redaction_reasons : [],
    attachments_count: Array.isArray(s.attachments) ? s.attachments.length : 0,
    attachments: Array.isArray(s.attachments)
      ? s.attachments.map((a) => ({
          id: a.id,
          filename: a.filename,
          mime_type: a.mime_type,
          size_bytes: a.size_bytes,
          sha256: a.sha256,
          download_url: a.download_url,
        }))
      : [],
    created_at: s.created_at,
    updated_at: s.updated_at,
  };
}

function parseNonNegIntFlag(val, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (val === undefined) return undefined;
  const n = Number(val);
  if (!Number.isInteger(n) || n < min || n > max) {
    fail(
      'INVALID_INTEGER',
      `Flag --${name} must be an integer between ${min} and ${max}, got "${val}"`,
      {},
      2,
    );
  }
  return n;
}

function lastFlagValue(val) {
  if (Array.isArray(val)) {
    return val.length > 0 ? String(val[val.length - 1]) : undefined;
  }
  return val === undefined ? undefined : String(val);
}

function renderProgressBar(used, allocated, width = 20) {
  const safeUsed = Math.max(0, Number(used) || 0);
  const safeAlloc = Math.max(0, Number(allocated) || 0);
  const ratio = safeAlloc > 0 ? Math.min(1, safeUsed / safeAlloc) : safeUsed > 0 ? 1 : 0;
  const filled = Math.round(ratio * width);
  const pct = safeAlloc > 0 ? Math.round((safeUsed / safeAlloc) * 100) : 0;
  return {
    bar: `[${'#'.repeat(filled)}${'-'.repeat(Math.max(0, width - filled))}]`,
    percent: pct,
    used: safeUsed,
    allocated: safeAlloc,
  };
}

function formatKnowledgePackVisualization(pack) {
  const budget = pack.budget || {};
  const maxChars = Number(pack.max_chars || budget.max_chars || 8000);
  const totalUsed = Number(pack.total_chars ?? budget.total_used ?? 0);

  const totalBar = renderProgressBar(totalUsed, maxChars, 24);
  const l0Bar = renderProgressBar(budget.l0?.used ?? 0, budget.l0?.allocated ?? 0, 18);
  const l1Bar = renderProgressBar(budget.l1?.used ?? 0, budget.l1?.allocated ?? 0, 18);
  const l2Alloc = budget.l2?.effective_allocated ?? budget.l2?.base_allocated ?? 0;
  const l2Bar = renderProgressBar(budget.l2?.used ?? 0, l2Alloc, 18);
  const l3Bar = renderProgressBar(budget.l3?.used ?? 0, budget.l3?.allocated ?? 0, 18);

  const l0Entries = Array.isArray(pack.l0_redlines?.entries) ? pack.l0_redlines.entries : [];
  const projectRedlines = Array.isArray(pack.l0_redlines?.project_redlines)
    ? pack.l0_redlines.project_redlines
    : [];
  const dedupRedlines = Number(pack.l0_redlines?.deduplicated_project_redlines_count ?? 0);
  const l1Entries = Array.isArray(pack.l1_topology) ? pack.l1_topology : [];
  const l2Entries = Array.isArray(pack.l2_relevant) ? pack.l2_relevant : [];
  const l3Cards = Array.isArray(pack.l3_index) ? pack.l3_index : [];
  const truncatedSlugs = Array.isArray(pack.truncated_slugs) ? pack.truncated_slugs : [];
  const omittedSlugs = Array.isArray(pack.omitted_slugs) ? pack.omitted_slugs : [];
  const omittedCount = Number(pack.omitted_count ?? omittedSlugs.length);

  const summaryLine = `Knowledge Pack [${pack.project_id}${pack.task_key ? ` / ${pack.task_key}` : ''}] ${totalBar.bar} ${totalUsed}/${maxChars} chars (${totalBar.percent}%) | mode=${pack.fallback_mode || 'unknown'} | truncated=${truncatedSlugs.length} | omitted=${omittedCount}`;

  const lines = [
    summaryLine,
    `Matched Repos: ${Array.isArray(pack.matched_repos) && pack.matched_repos.length > 0 ? pack.matched_repos.join(', ') : '(none -> global relevance fallback)'}`,
    '',
    'Layer Budget Breakdown:',
    `  L0 Redlines : ${l0Bar.bar} ${String(l0Bar.used).padStart(5)} / ${String(l0Bar.allocated).padEnd(5)} chars (${String(l0Bar.percent).padStart(3)}%) | entries=${l0Entries.length}, project_redlines=${projectRedlines.length} (deduped=${dedupRedlines})`,
    `  L1 Topology : ${l1Bar.bar} ${String(l1Bar.used).padStart(5)} / ${String(l1Bar.allocated).padEnd(5)} chars (${String(l1Bar.percent).padStart(3)}%) | entries=${l1Entries.length}`,
    `  L2 Relevant : ${l2Bar.bar} ${String(l2Bar.used).padStart(5)} / ${String(l2Bar.allocated).padEnd(5)} chars (${String(l2Bar.percent).padStart(3)}%) | entries=${l2Entries.length} (base=${budget.l2?.base_allocated ?? 0} + rollover=${budget.l2?.rollover ?? 0})`,
    `  L3 Index    : ${l3Bar.bar} ${String(l3Bar.used).padStart(5)} / ${String(l3Bar.allocated).padEnd(5)} chars (${String(l3Bar.percent).padStart(3)}%) | cards=${l3Cards.length}`,
  ];

  const appendEntryList = (heading, items) => {
    if (!items.length) return;
    lines.push('', heading);
    for (const item of items) {
      const truncBadge = item.truncated ? ' [TRUNCATED]' : '';
      const scoreBadge =
        typeof item.relevance_score === 'number' && item.relevance_score > 0
          ? ` score=${item.relevance_score}`
          : '';
      lines.push(
        `  - ${item.slug} (${item.kind}, P${item.priority}, ${item.content_chars}c${scoreBadge})${truncBadge}: ${item.one_liner || item.title}`,
      );
    }
  };

  appendEntryList('L0 Redlines Entries:', l0Entries);
  appendEntryList('L1 Topology Entries:', l1Entries);
  appendEntryList('L2 Relevant Entries:', l2Entries);
  if (l3Cards.length > 0) {
    lines.push('', 'L3 Index-Only Cards (Hop-2 expandable):');
    for (const card of l3Cards) {
      lines.push(
        `  - ${card.slug} (${card.kind}, P${card.priority}, full=${card.content_chars}c): ${card.one_liner || card.title}`,
      );
    }
  }

  lines.push(
    '',
    'Truncation & Omission Summary:',
    `  Summary   : ${pack.truncation_summary || 'No truncation or omission.'}`,
    `  Truncated : ${truncatedSlugs.length > 0 ? truncatedSlugs.join(', ') : '(none)'}`,
    `  Omitted   : ${omittedCount > 0 ? `${omittedCount} (${omittedSlugs.join(', ')})` : '0'}`,
  );

  const expandableSlugs = [...new Set([...truncatedSlugs, ...omittedSlugs, ...l3Cards.map((c) => c.slug)])];
  if (expandableSlugs.length > 0) {
    const sample = expandableSlugs.slice(0, 2).map((s) => `--slug ${s}`).join(' ');
    lines.push(
      '',
      `Hop-2 Expand Hint: node ticket-cli.mjs knowledge-search --project ${pack.project_id} ${sample} --include-content true --json`,
    );
  }

  return {
    summary_line: summaryLine,
    budget_bars: {
      total: totalBar,
      l0: l0Bar,
      l1: l1Bar,
      l2: {
        ...l2Bar,
        base_allocated: budget.l2?.base_allocated ?? 0,
        rollover: budget.l2?.rollover ?? 0,
      },
      l3: l3Bar,
    },
    layers: {
      l0_slugs: l0Entries.map((e) => e.slug),
      l1_slugs: l1Entries.map((e) => e.slug),
      l2_slugs: l2Entries.map((e) => e.slug),
      l3_slugs: l3Cards.map((e) => e.slug),
    },
    truncation_report: {
      truncated_count: truncatedSlugs.length,
      truncated_slugs: truncatedSlugs,
      omitted_count: omittedCount,
      omitted_slugs: omittedSlugs,
      truncation_summary: pack.truncation_summary || '',
    },
    rendered_text: `${lines.join('\n')}\n`,
  };
}

function printUsage() {
  process.stdout.write(`agent-pm ticket-cli.mjs (zero-dependency cross-agent CLI)

Usage:
  node ticket-cli.mjs health [--url URL] [--config FILE]
  node ticket-cli.mjs projects [--url URL] [--config FILE]
  node ticket-cli.mjs status [--project ID] [--detail-level summary|full] [--include-awaiting-device-test [true|false]]
  node ticket-cli.mjs list [--project ID] [--status S] [--human-verification V] [--type T] [--reporter STR] [--search Q]
  node ticket-cli.mjs get --key TASK_KEY
  node ticket-cli.mjs create [--project ID] --title STR [--desc STR] [--type feature|improvement|bug|chore]
                             [--priority 0..3|P0..P3] [--status ready|draft|blocked] [--auto-dispatch true|false]
                             [--ac STR]... [--cap STR]... [--repo STR]... [--blocked-by KEY]... [--related-to KEY]...
                             [--source-submission-id ID] [--reporter-name STR]
                             [--source-test-run-id ID_OR_TR_KEY] [--source-test-execution-id EXEC_UUID]
                             [--source-test-case-key CASE_KEY] [--allow-duplicate-test-ticket [true|false]]
                             [--json-stdin]
  node ticket-cli.mjs feedback --key TASK_KEY --action verified|reopen|file_bug
                               [--note STR] [--feedback STR] [--title STR] [--priority 0..3|P0..P3]
                               [--cap STR]... [--repo STR]...
  node ticket-cli.mjs submissions [--project ID | --all-projects] [--status S|all] [--submitted-by STR]
                                  [--search Q] [--sort asc|desc] [--limit 1..200] [--offset N]
  node ticket-cli.mjs submission-get --id SUBMISSION_ID
  node ticket-cli.mjs submission-attachment --id ATTACHMENT_ID [--out FILE]
  node ticket-cli.mjs submission-review --id SUBMISSION_ID
                                        --status pending_review|in_review|approved|rejected|already_resolved|duplicate
                                        [--note STR] [--linked-task KEY]... [--duplicate-of-task KEY]
                                        [--duplicate-of-submission ID] [--reviewer-name STR] [--json-stdin]
  node ticket-cli.mjs test-suites [--project ID]
  node ticket-cli.mjs test-suite-get --suite SUITE_ID_OR_KEY [--project ID]
  node ticket-cli.mjs test-suite-preview --suite SUITE_ID_OR_KEY [--project ID]
                                         [--variant VARIANT_KEY] [--scope full|delta_plus_smoke] [--out JSON_FILE]
  node ticket-cli.mjs test-suite-import [--project ID] (--file JSON_FILE | --json-stdin) [--prune [true|false]]
  node ticket-cli.mjs test-suite-export [--project ID] [--suite SUITE_ID_OR_KEY] [--out JSON_FILE]
  node ticket-cli.mjs test-runs [--project ID] [--suite SUITE_ID_OR_KEY]
                                [--status queued|running|blocked|canceled|passed|passed_with_warnings] [--limit 1..200]
  node ticket-cli.mjs test-run-create [--project ID] --suite SUITE_ID_OR_KEY --version VER
                                      [--build-number STR] [--channel STR] [--installer-url URL] [--sha256 HEX64]
                                      [--commit SHA]... [--round N] [--parent-run-id ID_OR_TR_KEY]
                                      [--rerun-mode full|from_failed] [--variant VARIANT_KEY]
                                      [--scope full|delta_plus_smoke] [--spec-ref STR] [--note STR]
                                      [--idempotency-key STR] [--force-new [true|false]] [--allow-concurrent [true|false]]
                                      [--json-stdin]
  node ticket-cli.mjs test-run-status --test-task-id TR_KEY_OR_UUID [--out JSON_FILE]
  node ticket-cli.mjs test-run-rerun --parent-run-id TR_KEY_OR_UUID [--project ID] [--rerun-mode full|from_failed]
                                     [--round N] [--variant VARIANT_KEY] [--scope full|delta_plus_smoke]
                                     [--spec-ref STR] [--version VER] [--build-number STR] [--channel STR]
                                     [--installer-url URL] [--sha256 HEX64] [--commit SHA]... [--note STR]
                                     [--idempotency-key STR] [--force-new [true|false]] [--allow-concurrent [true|false]]
                                     [--json-stdin]
  node ticket-cli.mjs test-run-lineage (--test-task-id TR_KEY_OR_UUID | [--project ID] [--root-run-id ID_OR_TR_KEY] [--version VER] [--suite SUITE_ID_OR_KEY])
                                       [--out JSON_FILE]
  node ticket-cli.mjs test-run-delete --test-task-id TR_KEY_OR_UUID --confirm TR_KEY_OR_UUID (admin only)
  node ticket-cli.mjs test-link-task --execution-id EXEC_UUID --key TASK_KEY [--note STR]
  node ticket-cli.mjs test-execution-pause --execution-id EXEC_UUID --instruction STR
                                           [--checkpoint-key KEY] [--artifact-id ID]... [--json-stdin]
  node ticket-cli.mjs test-execution-resume --execution-id EXEC_UUID [--note STR]
                                            [--manual-results-file JSON_FILE | --json-stdin]
  node ticket-cli.mjs andon <status|raise|clear> [--scope global|project] [--project ID]
                                                 [--reason STR] [--source-run-id RUN_ID] [--note STR] [--dry-run] [--json]
  node ticket-cli.mjs dedupe-check --id SUBMISSION_ID [--error-signature STR] [--module-area STR]
                                   [--trigger-path STR] [--keyword STR]... [--time-window-hours N]
                                   [--include-closed true|false] [--max-candidates N] [--auto-apply-duplicate true|false]
                                   [--json-stdin] [--json]
  node ticket-cli.mjs repro <attempt|gate> --id SUBMISSION_ID [--env STR] [--step STR]... [--expected STR]
                                           [--observed STR] [--divergence STR] [--cross-check STR] [--evidence STR]...
                                           [--reproduced true|false] [--state STATE] [--require-repro-gate true|false]
                                           [--candidate-fix-ref STR] [--external-owner STR] [--file JSON_FILE] [--json-stdin] [--json]
  node ticket-cli.mjs compensate --id SUBMISSION_ID --reason STR [--channel-error STR] [--task-key KEY]...
                                 [--rollback-status pending_review|in_review] [--dry-run] [--json-stdin] [--json]
  node ticket-cli.mjs measurements <get|check|record|audit-gate> --run-id RUN_ID [--cwd DIR]
                                                                 [--file JSON_FILE] [--json-stdin] [--json]
  node ticket-cli.mjs knowledge-search [--project ID] [--query STR] [--kind KIND] [--category CAT]
                                       [--status active|deprecated|all] [--slug SLUG]... [--tag TAG]...
                                       [--repo REPO]... [--module MOD]... [--include-content [true|false]]
                                       [--limit 1..200] [--json]
  node ticket-cli.mjs knowledge-pack (--task TASK_KEY | [--project ID]) [--query STR] [--repo REPO]...
                                     [--module MOD]... [--max-chars N] [--pretty | --format json|pretty|text]
                                     [--out JSON_FILE] [--json]
  node ticket-cli.mjs knowledge-propose [--project ID] --action create|update|deprecate --slug SLUG --rationale STR
                                        [--title STR] [--content STR | --content-file FILE] [--kind KIND]
                                        [--category CAT] [--priority 0..3|P0..P3] [--one-liner STR] [--summary STR]
                                        [--tag TAG]... [--repo REPO]... [--module MOD]... [--cap CAP]...
                                        [--source-task-key KEY]... [--source-run-id RUN_ID] [--superseded-by SLUG]
                                        [--file JSON_FILE | --json-stdin] [--dry-run] [--json]
  node ticket-cli.mjs knowledge-proposals [--project ID] [--id PROPOSAL_ID] [--status pending|approved|rejected|withdrawn|all]
                                          [--slug SLUG] [--limit 1..200] [--offset N] [--json]
  node ticket-cli.mjs knowledge-review --id PROPOSAL_ID --decision approve|reject [--project ID] [--note STR]
                                       [--title STR] [--content STR | --content-file FILE] [--kind KIND]
                                       [--category CAT] [--priority 0..3|P0..P3] [--one-liner STR] [--summary STR]
                                       [--tag TAG]... [--repo REPO]... [--module MOD]... [--cap CAP]...
                                       [--source-task-key KEY]... [--superseded-by SLUG]
                                       [--file JSON_FILE | --json-stdin] [--dry-run] [--json]

Run 'node ticket-cli.mjs <command> --help' for layered subcommand options and concrete examples.

Env / Config priority:
  AGENT_PM_URL / AGENT_PM_TOKEN / AGENT_PM_DEFAULT_PROJECT
  ~/.agent-pm/ticket.json -> ./.local/agent-pm.json
`);
}

const SUBCOMMAND_HELP = {
  andon: `Usage:
  node ticket-cli.mjs andon <status|raise|clear> [options]

Actions:
  status   Query global and optional project-level Andon stop-the-line state
  raise    Pull global or project-level Andon cord (halts new claims with 409 ANDON_ACTIVE)
  clear    Clear active global or project-level Andon cord (admin/orchestrator only; idempotent)

Options:
  --action <status|raise|clear>   Alternative to positional action
  --scope <global|project>        Target scope (defaults to project if --project given, else global)
  --project <ID>                  Target project ID (required when --scope project)
  --reason <STR>                  Required non-empty reason when raising Andon (truncated <=500 chars)
  --source-run-id <RUN_ID>        Optional originating run ID when raising Andon
  --note <STR>                    Optional clearance note when clearing Andon
  --dry-run                       Preview request payload without mutating server state
  --yes                           Explicit non-interactive confirmation flag
  --json                          Emit machine-readable JSON output (default)

Examples:
  node ticket-cli.mjs andon status --project agentpm --json
  node ticket-cli.mjs andon raise --scope project --project agentpm --reason "Staging DB migration regression" --json
  node ticket-cli.mjs andon raise --scope global --reason "CI build mirror outage" --dry-run --json
  node ticket-cli.mjs andon clear --scope project --project agentpm --note "Hotfix verified" --yes --json
`,
  'dedupe-check': `Usage:
  node ticket-cli.mjs dedupe-check --id <SUBMISSION_ID> [options]

Description:
  Run 4-tier multi-dimensional duplicate check on a submission (confident_duplicate |
  possibly_related | weak_resemblance | no_match). Admin/orchestrator only.

Options:
  --id <SUBMISSION_ID>                  Target submission UUID (required)
  --error-signature <STR>               Override/supplement error or crash signature
  --module-area <STR>                   Override/supplement module or component area
  --trigger-path <STR>                  Override/supplement route or trigger path
  --keyword <STR>                       Symptom keyword (repeatable)
  --time-window-hours <N>               Lookback window in hours (1..8760, default 720)
  --include-closed <true|false>         Include closed/done tasks (default true)
  --max-candidates <N>                  Max returned candidates (1..50, default 10)
  --auto-apply-duplicate <true|false>   Auto-increment recurrence & link on confident_duplicate (default true)
  --json-stdin                          Read JSON body from stdin (flags override stdin fields)
  --json                                Emit machine-readable JSON output (default)

Examples:
  node ticket-cli.mjs dedupe-check --id sub-123 --json
  node ticket-cli.mjs dedupe-check --id sub-123 --error-signature "ERR_SURFACE_LOST" --module-area "player/renderer" --keyword "black-screen" --json
  node ticket-cli.mjs dedupe-check --id sub-123 --time-window-hours 168 --auto-apply-duplicate false --json
`,
  repro: `Usage:
  node ticket-cli.mjs repro <attempt|gate> --id <SUBMISSION_ID> [options]

Actions:
  attempt  Record an independent reproduction attempt (upgrades gate to repro_confirmed at >=2 independent runs)
  gate     Update submission repro_gate state, require_repro_gate, candidate_fix_ref, or external_owner

Options (attempt):
  --id <SUBMISSION_ID>            Target submission UUID (required)
  --env <STR>                     Reproduction environment (required)
  --step <STR>                    Ordered reproduction step (repeatable, >=1 required)
  --expected <STR>                Expected behavior (required)
  --observed <STR>                Actual observed behavior (required)
  --divergence <STR>              Exact divergence point (required)
  --cross-check <STR>             Independent state cross-check (required)
  --evidence <STR>                Evidence artifact ID/filename/URL (repeatable, >=1 required)
  --reproduced <true|false>       Whether bug reproduced (required)
  --run-label <STR>               Optional label (e.g. "repro-run-1")
  --session-id <STR>              Independent session identifier (prevents duplicate-session reuse)
  --recorded-by <STR>             Recorder display name
  --file <JSON_FILE>              Read attempt payload from JSON file
  --json-stdin                    Read attempt payload from stdin

Options (gate):
  --id <SUBMISSION_ID>            Target submission UUID (required)
  --state <STATE>                 pending|reproducing|repro_confirmed|could_not_reproduce|blocked|verify_existing_fix|owned_externally
  --require-repro-gate <bool>     Enable/disable mandatory double-repro gate
  --candidate-fix-ref <STR>       Candidate fix commit/PR ref (for verify_existing_fix)
  --external-owner <STR>          External owning team (for owned_externally)
  --note <STR>                    Optional audit note
  --file <JSON_FILE>              Read gate update payload from JSON file
  --json-stdin                    Read gate update payload from stdin
  --json                          Emit machine-readable JSON output (default)

Examples:
  node ticket-cli.mjs repro attempt --id sub-123 --env "macOS 15 / Chrome 131" --step "Open /tasks/APM-1" --step "Click preview" --expected "Modal opens" --observed "Blank screen" --divergence "After click" --cross-check "Console TypeError" --evidence "repro-1.png" --reproduced true --session-id "sess-a" --json
  node ticket-cli.mjs repro gate --id sub-123 --state verify_existing_fix --candidate-fix-ref "commit:abc1234" --note "Testing candidate fix" --json
  node ticket-cli.mjs repro gate --id sub-123 --require-repro-gate true --json
`,
  compensate: `Usage:
  node ticket-cli.mjs compensate --id <SUBMISSION_ID> --reason <STR> [options]

Description:
  Atomically cancel newly created linked fix Ticket(s), unlink them, and roll back submission
  status when downstream channel receipt posting fails. Admin/orchestrator only.

Options:
  --id <SUBMISSION_ID>                     Target submission UUID (required)
  --reason <STR>                           Mandatory rollback reason (required)
  --channel-error <STR>                    Optional downstream channel error detail
  --task-key <KEY>                         Specific linked task key to cancel (repeatable; defaults to all linked)
  --rollback-status <pending_review|in_review>  Restored submission status (default pending_review)
  --dry-run                                Preview compensation request without mutating state
  --json-stdin                             Read JSON payload from stdin
  --json                                   Emit machine-readable JSON output (default)

Examples:
  node ticket-cli.mjs compensate --id sub-123 --reason "Feishu receipt 502 timeout" --channel-error "HTTP 502" --json
  node ticket-cli.mjs compensate --id sub-123 --reason "Dry run check" --rollback-status in_review --dry-run --json
`,
  measurements: `Usage:
  node ticket-cli.mjs measurements <get|check|record|audit-gate> --run-id <RUN_ID> [options]

Actions:
  get         Read persisted measurement_checks[] and verification_gate for a run
  check       Trigger server-side sandboxed re-check (execute=true) of task.measurements_spec
  record      Record externally computed measurement_checks[] from --file or --json-stdin
  audit-gate  Inspect APM-20 five-tier verification_tier & measurement reconciliation audit gate

Options:
  --action <get|check|record|audit-gate>  Alternative to positional action
  --run-id <RUN_ID>                       Target agent run UUID (required)
  --cwd <DIR>                             Optional working directory for sandboxed check
  --file <JSON_FILE>                      JSON file containing checks array or { "checks": [...] }
  --json-stdin                            Read checks payload from stdin
  --json                                  Emit machine-readable JSON output (default)

Examples:
  node ticket-cli.mjs measurements get --run-id run-123 --json
  node ticket-cli.mjs measurements check --run-id run-123 --cwd /path/to/repo --json
  node ticket-cli.mjs measurements record --run-id run-123 --file ./checks.json --json
  node ticket-cli.mjs measurements audit-gate --run-id run-123 --json
`,
  'knowledge-search': `Usage:
  node ticket-cli.mjs knowledge-search [--project <ID>] [options]

Description:
  Hybrid FTS5 trigram (>=3 code points) + parameterized LIKE (1-2 CJK/short chars)
  search over project knowledge entries. Defaults to --include-content false (Hop-1
  lightweight cards + snippets); pass --include-content true for Hop-2 full Markdown.

Options:
  --project <ID>                  Target project ID (uses default_project if omitted)
  --query <STR>                   Hybrid EN/CJK search query (max 500 chars)
  --kind <KIND>                   Filter: redline|topology|pitfall|decision|playbook|glossary
  --category <CAT>                Filter: architecture|requirements|repo_map|testing|redlines|other
  --status <STATUS>               Filter: active|deprecated|all (default: active)
  --slug <SLUG>                   Exact slug filter (repeatable)
  --tag <TAG>                     Tag filter (repeatable)
  --repo <REPO>                   applies_to.repos filter (repeatable)
  --module <MOD>                  applies_to.modules filter (repeatable)
  --include-content [true|false]  Include full Markdown content (default: false for Hop-1 cards)
  --limit <1..200>                Max results to return
  --json                          Emit machine-readable JSON output (default)

Examples:
  node ticket-cli.mjs knowledge-search --project agentpm --query "隔离端口 3200" --json
  node ticket-cli.mjs knowledge-search --project agentpm --kind pitfall --repo agent-pm --json
  node ticket-cli.mjs knowledge-search --project agentpm --slug isolated-redlines --include-content true --json
`,
  'knowledge-pack': `Usage:
  node ticket-cli.mjs knowledge-pack --task <TASK_KEY> [options]
  node ticket-cli.mjs knowledge-pack --project <ID> [--query <STR>] [options]

Description:
  Debug & inspect the strictly budgeted 4-layer task knowledge pack (L0 20% redlines,
  L1 30% topology/repo core, L2 35%+rollover relevant, L3 15% index-only cards) with
  budget bar & truncation/omission visualization. Replaces heavy Web Pack Preview dialogs.

Options:
  --task <TASK_KEY>               Target task key (aliases: --task-key, --key)
  --project <ID>                  Target project ID (required if --task omitted)
  --query <STR>                   Optional extra relevance query
  --repo <REPO>                   Target repo filter (repeatable)
  --module <MOD>                  Target module filter (repeatable)
  --max-chars <N>                 Character budget (default 8000, server clamps 1000..16000)
  --pretty                        Print visual terminal budget bars & truncation summary
  --format <json|pretty|text>     Output format (default: json)
  --out <JSON_FILE>               Optionally save raw pack JSON to file
  --json                          Emit machine-readable JSON with embedded visualization (default)

Examples:
  node ticket-cli.mjs knowledge-pack --task APM-27 --max-chars 8000 --pretty
  node ticket-cli.mjs knowledge-pack --project agentpm --query "FTS5 搜索" --repo agent-pm --max-chars 4000 --json
  node ticket-cli.mjs knowledge-pack --task APM-27 --out /tmp/pack-apm27.json --json
`,
  'knowledge-propose': `Usage:
  node ticket-cli.mjs knowledge-propose --action <create|update|deprecate> --slug <SLUG> --rationale <STR> [options]

Description:
  Submit an isolated knowledge base proposal into knowledge_proposals (never mutates
  active project_contexts directly). Allowed for worker/orchestrator/admin; member 403.
  Enforces APM-20 secret scan (422), (project_id, target_slug) dedupe (409), and quotas.

Options:
  --project <ID>                  Target project ID (uses default_project if omitted)
  --action <ACTION>               Required: create | update | deprecate
  --slug <SLUG>                   Required target slug matching ^[a-z0-9][a-z0-9-_]{0,63}$ (alias: --target-slug)
  --rationale <STR>               Required rationale explaining why this change is needed
  --title <STR>                   Entry title (required when --action create)
  --content <STR>                 Markdown body (required for create/update)
  --content-file <FILE>           Read Markdown body from a local file
  --kind <KIND>                   redline|topology|pitfall|decision|playbook|glossary
  --category <CAT>                architecture|requirements|repo_map|testing|redlines|other
  --priority <0..3|P0..P3>        Priority 0 (highest) to 3
  --one-liner <STR>               Concise index one-liner (<=140 chars)
  --summary <STR>                 Summary (<=500 chars)
  --tag <TAG>                     Tag (repeatable)
  --repo <REPO>                   applies_to.repos entry (repeatable)
  --module <MOD>                  applies_to.modules entry (repeatable)
  --cap <CAP>                     applies_to.capabilities entry (repeatable)
  --source-task-key <KEY>         Originating task key (repeatable)
  --source-run-id <RUN_ID>        Originating agent run UUID (subject to <=5 proposals/run quota)
  --superseded-by <SLUG>          Replacement slug (useful with --action deprecate)
  --file <JSON_FILE>              Read base proposal JSON from file (flags override)
  --json-stdin                    Read base proposal JSON from stdin (flags override)
  --dry-run                       Preview request payload without mutating server state
  --json                          Emit machine-readable JSON output (default)

Examples:
  node ticket-cli.mjs knowledge-propose --project agentpm --action create --slug fts5-quoting --title "FTS5 Quoting" --kind pitfall --priority P1 --repo agent-pm --rationale "Prevent syntax errors on hyphens" --content "Wrap >=3 char terms in double quotes." --json
  node ticket-cli.mjs knowledge-propose --project agentpm --action deprecate --slug old-guide --superseded-by new-guide --rationale "Replaced by v2 guide" --dry-run --json
`,
  'knowledge-proposals': `Usage:
  node ticket-cli.mjs knowledge-proposals [--project <ID>] [options]

Description:
  List project knowledge proposals (or fetch one by --id). Admin/orchestrator see all;
  workers see only their own proposals; members receive 403.

Options:
  --project <ID>                  Target project ID (uses default_project if omitted)
  --id <PROPOSAL_ID>              Optional single proposal UUID to inspect in detail
  --status <STATUS>               Filter: pending|approved|rejected|withdrawn|all (default: pending)
  --slug <SLUG>                   Filter by target_slug (alias: --target-slug)
  --limit <1..200>                Page size (default 50)
  --offset <N>                    Pagination offset (default 0)
  --json                          Emit machine-readable JSON output (default)

Examples:
  node ticket-cli.mjs knowledge-proposals --project agentpm --status pending --json
  node ticket-cli.mjs knowledge-proposals --project agentpm --slug fts5-quoting --status all --json
  node ticket-cli.mjs knowledge-proposals --project agentpm --id <PROPOSAL_UUID> --json
`,
  'knowledge-review': `Usage:
  node ticket-cli.mjs knowledge-review --id <PROPOSAL_ID> --decision <approve|reject> [options]

Description:
  Approve or reject a pending knowledge proposal (admin/orchestrator ONLY; worker/member 403).
  On approve, atomically updates project_contexts, records a revision, and syncs FTS5.

Options:
  --id <PROPOSAL_ID>              Required proposal UUID (alias: --proposal-id)
  --project <ID>                  Optional project ID (uses project-scoped review endpoint when set)
  --decision <approve|reject>     Required review decision
  --note <STR>                    Review note (REQUIRED when --decision reject; alias: --review-note)
  --title <STR>                   Optional override on approve
  --content <STR>                 Optional Markdown override on approve
  --content-file <FILE>           Read Markdown override from file on approve
  --kind <KIND>                   Optional kind override on approve
  --category <CAT>                Optional category override on approve
  --priority <0..3|P0..P3>        Optional priority override on approve
  --one-liner <STR>               Optional one-liner override on approve
  --summary <STR>                 Optional summary override on approve
  --tag <TAG>                     Optional tags override on approve (repeatable)
  --repo <REPO>                   Optional applies_to.repos override on approve (repeatable)
  --module <MOD>                  Optional applies_to.modules override on approve (repeatable)
  --cap <CAP>                     Optional applies_to.capabilities override on approve (repeatable)
  --source-task-key <KEY>         Optional source_task_keys addition on approve (repeatable)
  --superseded-by <SLUG>          Optional superseded_by override on approve
  --file <JSON_FILE>              Read base review JSON from file (flags override)
  --json-stdin                    Read base review JSON from stdin (flags override)
  --dry-run                       Preview review payload without mutating server state
  --json                          Emit machine-readable JSON output (default)

Examples:
  node ticket-cli.mjs knowledge-review --project agentpm --id <PROPOSAL_UUID> --decision approve --note "Verified against APM-25" --json
  node ticket-cli.mjs knowledge-review --id <PROPOSAL_UUID> --decision reject --note "Duplicates existing redline entry" --json
`,
  'test-run-create': `Usage:
  node ticket-cli.mjs test-run-create [--project ID] --suite <SUITE_ID_OR_KEY> --version <VER> [options]

Description:
  Create a frozen Test Run (TR-<PREFIX>-<SEQ>) for a released build (admin/orchestrator ONLY).
  Atomically blocks concurrent duplicate runs on the same (project_id, suite_id, variant_key)
  with 409 ACTIVE_TEST_RUN_EXISTS (and 409 DUPLICATE_RERUN_CONFLICT when parent_run_id + same build)
  returning existing_run without burning next_test_run_seq. Canceled runs never block.
  On 409, reuse existing_run directly instead of creating a duplicate run and canceling it.

Options:
  --project <ID>                  Project ID (or default_project)
  --suite <SUITE_ID_OR_KEY>       Required suite UUID or suite_key (alias: --suite-id)
  --version <VER>                 Required build version
  --build-number <STR>            Optional build number
  --channel <STR>                 Optional release channel
  --installer-url <URL>           Optional installer URL
  --sha256 <HEX64>                Optional 64-char hex SHA-256 checksum
  --commit <SHA>                  Optional commit reference (repeatable)
  --round <N>                     Optional explicit round number
  --parent-run-id <ID_OR_TR_KEY>  Optional parent run UUID or TR-KEY
  --rerun-mode <full|from_failed> Optional rerun mode
  --variant <VARIANT_KEY>         Optional suite variant key (alias: --variant-key)
  --scope <full|delta_plus_smoke> Optional derived scope
  --spec-ref <STR>                Optional spec/commit reference
  --note <STR>                    Optional run note
  --idempotency-key <STR>         Optional project-unique idempotency key; concurrent/repeat calls
                                  return the same Test Run with deduplicated=true (no seq burned)
  --force-new [true|false]        Explicit escape hatch to bypass 409 concurrency/duplicate mutex (default false)
  --allow-concurrent [true|false] Alias of --force-new (default false)
  --json-stdin                    Read base JSON payload from stdin (flags override)

Examples:
  node ticket-cli.mjs test-run-create --project uninstaller --suite release-gate --version 2.5.0 --build-number 89 --variant channel-dev-primary --idempotency-key "uninst:release-gate:channel-dev-primary:build-89"
  node ticket-cli.mjs test-run-create --project uninstaller --suite release-gate --version 2.5.0 --build-number 89 --force-new true
`,
  'test-run-rerun': `Usage:
  node ticket-cli.mjs test-run-rerun --parent-run-id <TR_KEY_OR_UUID> [options]

Description:
  Start Round N+1 rerun inheriting suite_id, root_run_id, variant_key, spec_ref and scope (admin/orchestrator ONLY).
  Atomically rejects concurrent active runs (409 ACTIVE_TEST_RUN_EXISTS) and same-parent same-build
  non-canceled reruns (409 DUPLICATE_RERUN_CONFLICT, matching sha256 or build_number) with existing_run
  summary without consuming next_test_run_seq. Canceled runs never block.
  Always pass a deterministic --idempotency-key in cron/callback loops and reuse existing_run on 409.

Options:
  --parent-run-id <TR_KEY_OR_UUID> Required parent run UUID or TR-KEY (aliases: --test-task-id, --id)
  --project <ID>                   Optional project ID
  --rerun-mode <full|from_failed>  Rerun mode (default full)
  --round <N>                      Optional explicit round number
  --variant <VARIANT_KEY>          Optional variant override (alias: --variant-key)
  --scope <full|delta_plus_smoke>  Optional scope override
  --spec-ref <STR>                 Optional spec reference override
  --version <VER>                  Optional new build version
  --build-number <STR>             Optional new build number
  --channel <STR>                  Optional channel
  --installer-url <URL>            Optional installer URL
  --sha256 <HEX64>                 Optional 64-char hex SHA-256 checksum
  --commit <SHA>                   Optional commit reference (repeatable)
  --note <STR>                     Optional rerun note
  --idempotency-key <STR>          Optional project-unique idempotency key; replays return deduplicated=true
  --force-new [true|false]         Explicit escape hatch to bypass 409 concurrency/duplicate mutex (default false)
  --allow-concurrent [true|false]  Alias of --force-new (default false)
  --json-stdin                     Read base JSON payload from stdin (flags override)

Examples:
  node ticket-cli.mjs test-run-rerun --parent-run-id TR-UNINST-26 --version 2.5.0 --build-number 89 --idempotency-key "rerun:TR-UNINST-26:channel-dev-primary:build-89"
  node ticket-cli.mjs test-run-rerun --parent-run-id TR-UNINST-26 --rerun-mode from_failed --build-number 90 --force-new true
`,
};

function printSubcommandHelp(command) {
  if (command && SUBCOMMAND_HELP[command]) {
    process.stdout.write(SUBCOMMAND_HELP[command]);
    return;
  }
  printUsage();
}

function readJsonInputFromFileOrStdin(flags, rawStdin) {
  if (flags.file) {
    const filePath = path.resolve(String(flags.file));
    if (!fs.existsSync(filePath)) {
      fail('FILE_NOT_FOUND', `JSON file not found: ${filePath}`, {}, 2);
    }
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      fail(
        'INVALID_JSON_FILE',
        `Failed to parse JSON file: ${filePath}`,
        { detail: err instanceof Error ? err.message : String(err) },
        2,
      );
    }
  }
  if (rawStdin !== undefined) {
    const trimmed = rawStdin.trim();
    if (!trimmed) {
      fail('EMPTY_STDIN', 'Expected JSON payload on stdin with --json-stdin', {}, 2);
    }
    try {
      return JSON.parse(trimmed);
    } catch (err) {
      fail(
        'INVALID_STDIN_JSON',
        'Failed to parse JSON from stdin',
        { detail: err instanceof Error ? err.message : String(err) },
        2,
      );
    }
  }
  return {};
}

async function main() {
  const { command, subcommand, flags } = parseArgs(process.argv.slice(2));
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printUsage();
    process.exit(0);
  }
  if (flags.help) {
    printSubcommandHelp(command);
    process.exit(0);
  }

  if (command === 'health') {
    const cfg = loadConfig(flags, { requireToken: false });
    const data = await apiRequest(cfg, '/api/health', { auth: false });
    printJson({ ok: true, url: cfg.url, health: data });
  }

  const cfg = loadConfig(flags, { requireToken: true });

  if (command === 'projects') {
    const data = await apiRequest(cfg, '/api/projects');
    const projects = (data?.projects || []).map((p) => ({
      id: p.id,
      key_prefix: p.key_prefix,
      name: p.name,
      description: p.description,
      max_concurrency: p.max_concurrency,
      repos: Array.isArray(p.repos) ? p.repos.map((r) => r.name) : [],
      redlines_count: Array.isArray(p.redlines) ? p.redlines.length : 0,
    }));
    printJson({
      ok: true,
      url: cfg.url,
      default_project: cfg.defaultProject || null,
      projects,
    });
  }

  if (command === 'status') {
    const projectId = await resolveProjectId(cfg, flags.project);
    const params = new URLSearchParams();
    if (flags['detail-level'] !== undefined) {
      const detailLevel = String(flags['detail-level']).trim().toLowerCase();
      if (!VALID_DETAIL_LEVELS.has(detailLevel)) {
        fail(
          'INVALID_DETAIL_LEVEL',
          `--detail-level must be summary or full, got "${flags['detail-level']}"`,
          {},
          2,
        );
      }
      params.set('detail_level', detailLevel);
    }
    if (flags['include-awaiting-device-test'] !== undefined) {
      const includeAwaiting = parseBoolFlag(flags['include-awaiting-device-test'], false);
      params.set('include_awaiting_device_test', String(includeAwaiting));
    }
    const qs = params.toString() ? `?${params.toString()}` : '';
    const snap = await apiRequest(
      cfg,
      `/api/projects/${encodeURIComponent(projectId)}/snapshot${qs}`,
    );
    printJson({
      ok: true,
      url: cfg.url,
      project: {
        id: snap.project?.id,
        key_prefix: snap.project?.key_prefix,
        name: snap.project?.name,
      },
      generated_at: snap.generated_at,
      andon: snap.andon ?? null,
      capacity: snap.capacity,
      counts: snap.counts,
      pending_submissions_count: snap.pending_submissions_count ?? 0,
      pending_knowledge_proposals_count: snap.pending_knowledge_proposals_count ?? 0,
      active_runs: (snap.active_runs || []).map((r) => ({
        run_id: r.id,
        task_key: r.task_key,
        task_title: r.task_title ?? null,
        task_type: r.task_type ?? null,
        task_priority: r.task_priority ?? null,
        task_summary: r.task_summary ?? null,
        task_reporter_name: r.task_reporter_name ?? null,
        agent_name: r.agent_name,
        host: r.host,
        branch: r.branch,
        status: r.status,
        phase_note: r.phase_note,
        lease_remaining_seconds: r.lease_remaining_seconds,
      })),
      stale_runs: (snap.stale_runs || []).map((r) => ({
        run_id: r.id,
        task_key: r.task_key,
        task_title: r.task_title ?? null,
        task_type: r.task_type ?? null,
        task_priority: r.task_priority ?? null,
        task_summary: r.task_summary ?? null,
        task_reporter_name: r.task_reporter_name ?? null,
        agent_name: r.agent_name,
        host: r.host,
        status: r.status,
        lease_expires_at: r.lease_expires_at,
      })),
      queues: {
        dispatchable: (snap.queues?.dispatchable || []).slice(0, 10).map(summarizeTask),
        pending_audit: (snap.queues?.pending_audit || []).slice(0, 10).map((item) => ({
          task: summarizeTask(item.task),
          run_id: item.run?.id,
          submitted_at: item.run?.submitted_at,
        })),
        awaiting_device_test: (snap.queues?.awaiting_device_test || [])
          .slice(0, 10)
          .map(summarizeTask),
        blocked: (snap.queues?.blocked || []).slice(0, 10).map(summarizeTask),
        draft_count: (snap.queues?.draft || []).length,
      },
      active_test_runs: Array.isArray(snap.active_test_runs) ? snap.active_test_runs : [],
      blocked_test_runs: Array.isArray(snap.blocked_test_runs) ? snap.blocked_test_runs : [],
      unlinked_failed_executions: Array.isArray(snap.unlinked_failed_executions)
        ? snap.unlinked_failed_executions
        : [],
      waiting_human_executions: Array.isArray(snap.waiting_human_executions)
        ? snap.waiting_human_executions
        : [],
    });
  }

  if (command === 'list') {
    const projectId = await resolveProjectId(cfg, flags.project);
    const params = new URLSearchParams();
    if (flags.status) params.set('status', String(flags.status));
    if (flags['human-verification']) {
      params.set('human_verification', String(flags['human-verification']));
    }
    if (flags.type) params.set('type', String(flags.type));
    if (flags.reporter) params.set('reporter', String(flags.reporter));
    if (flags.search) params.set('search', String(flags.search));
    const qs = params.toString();
    const data = await apiRequest(
      cfg,
      `/api/projects/${encodeURIComponent(projectId)}/tasks${qs ? `?${qs}` : ''}`,
    );
    const tasks = (data?.tasks || []).map(summarizeTask);
    printJson({ ok: true, project_id: projectId, count: tasks.length, tasks });
  }

  if (command === 'get') {
    const key = String(flags.key || '').trim();
    if (!key) fail('MISSING_KEY', 'Pass --key <TASK_KEY>, e.g. --key SV-1', {}, 2);
    const detail = await apiRequest(cfg, `/api/tasks/${encodeURIComponent(key)}`);
    const runs = Array.isArray(detail.runs) ? detail.runs : [];
    const latest = runs.length > 0 ? runs[runs.length - 1] : null;
    const latestAudit =
      latest && Array.isArray(latest.audits) && latest.audits.length > 0
        ? latest.audits[latest.audits.length - 1]
        : null;

    printJson({
      ok: true,
      url: cfg.url,
      task: detail.task,
      blockers_resolved: detail.blockers_resolved,
      blocking_tasks: detail.blocking_tasks,
      related_tasks: detail.related_tasks,
      linked_test_executions: Array.isArray(detail.linked_test_executions)
        ? detail.linked_test_executions
        : [],
      latest_failure_handoff: detail.latest_failure_handoff ?? null,
      runs_count: runs.length,
      latest_run: latest
        ? {
            id: latest.run?.id,
            attempt: latest.run?.attempt,
            status: latest.run?.status,
            agent_name: latest.run?.agent_name,
            host: latest.run?.host,
            branch: latest.run?.branch,
            phase_note: latest.run?.phase_note,
            is_stale: latest.run?.is_stale,
            lease_remaining_seconds: latest.run?.lease_remaining_seconds,
            started_at: latest.run?.started_at,
            submitted_at: latest.run?.submitted_at,
            verification_tier:
              latest.report?.verification_tier ?? latest.run?.verification_tier ?? null,
            redaction_reasons: latest.report?.redaction_reasons ?? [],
            measurement_checks:
              latest.measurement_checks ?? latest.report?.measurement_checks ?? [],
            verification_gate: latest.verification_gate ?? null,
            failure_handoff: latest.failure_handoff ?? null,
            report_summary: latest.report?.report?.summary || null,
            implementation_diffs: latest.report?.report?.implementation_diffs || null,
            no_diff_confirmed: latest.report?.report?.no_diff_confirmed ?? null,
            device_test_checklist: latest.report?.report?.device_test_checklist || [],
            audit_verdict: latestAudit
              ? {
                  decision: latestAudit.verdict?.decision,
                  summary: latestAudit.verdict?.summary,
                  rationality: latestAudit.verdict?.rationality?.status,
                  completeness: latestAudit.verdict?.completeness?.status,
                  authenticity: latestAudit.verdict?.authenticity?.status,
                  created_at: latestAudit.created_at,
                }
              : null,
          }
        : null,
      recent_events: (detail.events || []).slice(-10),
    });
  }

  if (command === 'create') {
    let payload = {};
    if (flags['json-stdin']) {
      const raw = (await readStdinText()).trim();
      if (!raw) fail('EMPTY_STDIN', 'Expected JSON payload on stdin with --json-stdin', {}, 2);
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        fail(
          'INVALID_STDIN_JSON',
          'Failed to parse JSON from stdin',
          { detail: err instanceof Error ? err.message : String(err) },
          2,
        );
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        fail('INVALID_STDIN_JSON', 'Stdin JSON must be an object', {}, 2);
      }
    }

    const projectId = await resolveProjectId(cfg, flags.project || payload.project_id);
    delete payload.project_id;

    if (flags.title !== undefined) payload.title = String(flags.title);
    if (flags.desc !== undefined) payload.description = String(flags.desc);
    if (flags.type !== undefined) payload.type = String(flags.type);
    if (flags.priority !== undefined) payload.priority = parsePriorityFlag(flags.priority);
    if (flags.status !== undefined) payload.status = String(flags.status);
    if (flags['auto-dispatch'] !== undefined) {
      payload.auto_dispatch = parseBoolFlag(flags['auto-dispatch']);
    }
    if (Array.isArray(flags.ac)) {
      payload.acceptance_criteria = flags.ac.map((text, idx) => ({
        id: `AC-${idx + 1}`,
        text: String(text),
      }));
    }
    if (Array.isArray(flags.cap)) payload.required_capabilities = flags.cap;
    if (Array.isArray(flags.repo)) payload.target_repos = flags.repo;
    if (Array.isArray(flags['blocked-by'])) payload.blocked_by = flags['blocked-by'];
    if (Array.isArray(flags['related-to'])) payload.related_to = flags['related-to'];
    if (flags['source-submission-id'] !== undefined) {
      payload.source_submission_id = String(flags['source-submission-id']).trim();
    }
    if (flags['reporter-name'] !== undefined) {
      payload.reporter_name = String(flags['reporter-name']).trim();
    }
    if (flags['source-test-run-id'] !== undefined) {
      payload.source_test_run_id = String(flags['source-test-run-id']).trim();
    }
    if (flags['source-test-execution-id'] !== undefined) {
      payload.source_test_execution_id = String(flags['source-test-execution-id']).trim();
    }
    if (flags['source-test-case-key'] !== undefined) {
      payload.source_test_case_key = String(flags['source-test-case-key']).trim();
    }
    if (flags['allow-duplicate-test-ticket'] !== undefined) {
      payload.allow_duplicate_test_ticket = parseBoolFlag(flags['allow-duplicate-test-ticket']);
    }

    if (!payload.title || !String(payload.title).trim()) {
      fail('MISSING_TITLE', 'Task title is required (--title or JSON title).', {}, 2);
    }
    if (payload.type !== undefined && !VALID_TYPES.has(payload.type)) {
      fail('INVALID_TYPE', `Invalid type "${payload.type}". Use feature|improvement|bug|chore.`, {}, 2);
    }
    if (payload.status !== undefined && !VALID_CREATE_STATUSES.has(payload.status)) {
      fail(
        'INVALID_STATUS',
        `Invalid status "${payload.status}". Use ready|draft|blocked.`,
        {},
        2,
      );
    }

    // Default sensible status/auto_dispatch when omitted
    if (payload.status === undefined) payload.status = 'ready';
    if (payload.auto_dispatch === undefined) {
      payload.auto_dispatch = payload.status === 'ready';
    }

    const created = await apiRequest(cfg, `/api/projects/${encodeURIComponent(projectId)}/tasks`, {
      method: 'POST',
      body: payload,
    });
    printJson({
      ok: true,
      url: cfg.url,
      task: created,
    });
  }

  if (command === 'feedback') {
    const key = String(flags.key || '').trim();
    const action = String(flags.action || '').trim();
    if (!key) fail('MISSING_KEY', 'Pass --key <TASK_KEY>', {}, 2);
    if (!VALID_FEEDBACK_ACTIONS.has(action)) {
      fail(
        'INVALID_ACTION',
        'Pass --action verified|reopen|file_bug',
        {},
        2,
      );
    }

    let body;
    if (action === 'verified') {
      body = { action: 'verified' };
      if (flags.note !== undefined) body.note = String(flags.note);
    } else if (action === 'reopen') {
      const feedback = String(flags.feedback || flags.note || '').trim();
      if (!feedback) fail('MISSING_FEEDBACK', '--feedback is required for action=reopen', {}, 2);
      body = { action: 'reopen', feedback };
      if (flags.priority !== undefined) body.priority = parsePriorityFlag(flags.priority);
    } else {
      const title = String(flags.title || '').trim();
      const feedback = String(flags.feedback || flags.note || '').trim();
      if (!title) fail('MISSING_TITLE', '--title is required for action=file_bug', {}, 2);
      if (!feedback) fail('MISSING_FEEDBACK', '--feedback is required for action=file_bug', {}, 2);
      body = { action: 'file_bug', title, feedback };
      if (flags.priority !== undefined) body.priority = parsePriorityFlag(flags.priority);
      if (Array.isArray(flags.cap)) body.required_capabilities = flags.cap;
      if (Array.isArray(flags.repo)) body.target_repos = flags.repo;
    }

    const result = await apiRequest(cfg, `/api/tasks/${encodeURIComponent(key)}/feedback`, {
      method: 'POST',
      body,
    });
    printJson({ ok: true, url: cfg.url, ...result });
  }

  if (command === 'submissions') {
    const useAllProjects = Boolean(flags['all-projects']);
    const explicitProject = flags.project ? String(flags.project).trim() : '';
    const projectId = useAllProjects ? '' : explicitProject || cfg.defaultProject || '';

    const params = new URLSearchParams();
    if (flags.status !== undefined) params.set('status', String(flags.status));
    if (flags['submitted-by'] !== undefined) {
      params.set('submitted_by', String(flags['submitted-by']));
    }
    if (flags.search !== undefined) params.set('search', String(flags.search));
    if (flags.sort !== undefined) {
      const sort = String(flags.sort).trim().toLowerCase();
      if (!VALID_SORTS.has(sort)) {
        fail('INVALID_SORT', `Invalid sort "${flags.sort}". Use asc|desc.`, {}, 2);
      }
      params.set('sort', sort);
    }
    const limit = parseNonNegIntFlag(flags.limit, 'limit', { min: 1, max: 200 });
    if (limit !== undefined) params.set('limit', String(limit));
    const offset = parseNonNegIntFlag(flags.offset, 'offset', { min: 0 });
    if (offset !== undefined) params.set('offset', String(offset));

    const qs = params.toString();
    const apiPath = projectId
      ? `/api/projects/${encodeURIComponent(projectId)}/submissions${qs ? `?${qs}` : ''}`
      : `/api/submissions${qs ? `?${qs}` : ''}`;
    const data = await apiRequest(cfg, apiPath);
    const submissions = (data?.submissions || []).map(summarizeSubmission);
    printJson({
      ok: true,
      url: cfg.url,
      project_id: projectId || null,
      total: data?.total ?? submissions.length,
      limit: data?.limit ?? limit ?? 50,
      offset: data?.offset ?? offset ?? 0,
      count: submissions.length,
      submissions,
    });
  }

  if (command === 'submission-get') {
    const id = String(flags.id || '').trim();
    if (!id) fail('MISSING_ID', 'Pass --id <SUBMISSION_ID>', {}, 2);
    const submission = await apiRequest(cfg, `/api/submissions/${encodeURIComponent(id)}`);
    printJson({
      ok: true,
      url: cfg.url,
      submission,
    });
  }

  if (command === 'submission-attachment') {
    const id = String(flags.id || '').trim();
    if (!id) fail('MISSING_ID', 'Pass --id <ATTACHMENT_ID>', {}, 2);

    let res;
    try {
      res = await fetch(`${cfg.url}/api/submission-attachments/${encodeURIComponent(id)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      fail(
        'NETWORK_ERROR',
        `Cannot reach agent-pm server at ${cfg.url}`,
        { detail: err instanceof Error ? err.message : String(err) },
        3,
      );
    }

    if (!res.ok) {
      const text = await res.text();
      let errObj = {};
      try {
        errObj = text ? JSON.parse(text) : {};
      } catch {
        errObj = { message: text };
      }
      fail(
        String(errObj.error || `HTTP_${res.status}`),
        String(errObj.message || `Request failed with HTTP ${res.status}`),
        { status: res.status },
        1,
      );
    }

    const buf = Buffer.from(await res.arrayBuffer());
    const mimeType = res.headers.get('content-type') || 'application/octet-stream';
    const sha256 = res.headers.get('x-content-sha256') || null;
    const disp = res.headers.get('content-disposition') || '';
    const fnMatch = /filename="([^"]+)"/.exec(disp);
    const filename = fnMatch ? fnMatch[1] : `${id}.bin`;

    if (flags.out) {
      const outPath = path.resolve(String(flags.out));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, buf);
      printJson({
        ok: true,
        url: cfg.url,
        attachment_id: id,
        filename,
        mime_type: mimeType,
        size_bytes: buf.byteLength,
        sha256,
        saved_to: outPath,
      });
    }

    const isText =
      mimeType.startsWith('text/') ||
      mimeType.includes('application/json') ||
      mimeType.includes('application/xml') ||
      mimeType.includes('yaml');
    printJson({
      ok: true,
      url: cfg.url,
      attachment_id: id,
      filename,
      mime_type: mimeType,
      size_bytes: buf.byteLength,
      sha256,
      ...(isText ? { text: buf.toString('utf8') } : { content_base64: buf.toString('base64') }),
    });
  }

  if (command === 'submission-review') {
    let payload = {};
    if (flags['json-stdin']) {
      const raw = (await readStdinText()).trim();
      if (!raw) fail('EMPTY_STDIN', 'Expected JSON payload on stdin with --json-stdin', {}, 2);
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        fail(
          'INVALID_STDIN_JSON',
          'Failed to parse JSON from stdin',
          { detail: err instanceof Error ? err.message : String(err) },
          2,
        );
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        fail('INVALID_STDIN_JSON', 'Stdin JSON must be an object', {}, 2);
      }
    }

    const id = String(flags.id || payload.submission_id || '').trim();
    delete payload.submission_id;
    if (!id) fail('MISSING_ID', 'Pass --id <SUBMISSION_ID> (or submission_id in stdin JSON)', {}, 2);

    if (flags.status !== undefined) payload.status = String(flags.status).trim();
    if (flags.note !== undefined) payload.review_note = String(flags.note);
    if (Array.isArray(flags['linked-task'])) payload.linked_task_keys = flags['linked-task'];
    if (flags['duplicate-of-task'] !== undefined) {
      payload.duplicate_of_task_key = String(flags['duplicate-of-task']).trim();
    }
    if (flags['duplicate-of-submission'] !== undefined) {
      payload.duplicate_of_submission_id = String(flags['duplicate-of-submission']).trim();
    }
    if (flags['reviewer-name'] !== undefined) {
      payload.reviewer_name = String(flags['reviewer-name']).trim();
    }

    if (!payload.status || !VALID_REVIEW_STATUSES.has(payload.status)) {
      fail(
        'INVALID_STATUS',
        `Invalid status "${payload.status || ''}". Use pending_review|in_review|approved|rejected|already_resolved|duplicate.`,
        {},
        2,
      );
    }
    if (
      payload.status === 'rejected' &&
      (!payload.review_note || !String(payload.review_note).trim())
    ) {
      fail(
        'MISSING_REVIEW_NOTE',
        'review_note (--note) is required when status is "rejected".',
        {},
        2,
      );
    }

    const updated = await apiRequest(cfg, `/api/submissions/${encodeURIComponent(id)}/review`, {
      method: 'POST',
      body: payload,
    });
    printJson({
      ok: true,
      url: cfg.url,
      submission: updated,
    });
  }

  if (command === 'test-suites') {
    const projectId = await resolveProjectId(cfg, flags.project);
    const data = await apiRequest(
      cfg,
      `/api/projects/${encodeURIComponent(projectId)}/test-suites`,
    );
    const suites = Array.isArray(data?.suites) ? data.suites : [];
    printJson({
      ok: true,
      url: cfg.url,
      project_id: projectId,
      count: suites.length,
      suites,
    });
  }

  if (command === 'test-suite-get') {
    const suiteRef = String(flags.suite || flags['suite-id'] || flags.id || '').trim();
    if (!suiteRef) {
      fail('MISSING_SUITE', 'Pass --suite <SUITE_ID_OR_KEY>', {}, 2);
    }
    let targetSuiteId = suiteRef;
    if (!UUID_RE.test(suiteRef)) {
      const projectId = await resolveProjectId(cfg, flags.project);
      const listData = await apiRequest(
        cfg,
        `/api/projects/${encodeURIComponent(projectId)}/test-suites`,
      );
      const suites = Array.isArray(listData?.suites) ? listData.suites : [];
      const found = suites.find((s) => s.suite_key === suiteRef || s.id === suiteRef);
      if (!found) {
        fail(
          'TEST_SUITE_NOT_FOUND',
          `Test suite "${suiteRef}" not found in project "${projectId}"`,
          { status: 404 },
          1,
        );
      }
      targetSuiteId = String(found.id);
    }
    const suite = await apiRequest(cfg, `/api/test-suites/${encodeURIComponent(targetSuiteId)}`);
    printJson({
      ok: true,
      url: cfg.url,
      suite,
    });
  }

  if (command === 'test-suite-preview' || command === 'preview-derived') {
    const suiteRef = String(flags.suite || flags['suite-id'] || flags.id || '').trim();
    if (!suiteRef) {
      fail('MISSING_SUITE', 'Pass --suite <SUITE_ID_OR_KEY>', {}, 2);
    }
    let targetSuiteId = suiteRef;
    if (!UUID_RE.test(suiteRef)) {
      const projectId = await resolveProjectId(cfg, flags.project);
      const listData = await apiRequest(
        cfg,
        `/api/projects/${encodeURIComponent(projectId)}/test-suites`,
      );
      const suites = Array.isArray(listData?.suites) ? listData.suites : [];
      const found = suites.find((s) => s.suite_key === suiteRef || s.id === suiteRef);
      if (!found) {
        fail(
          'TEST_SUITE_NOT_FOUND',
          `Test suite "${suiteRef}" not found in project "${projectId}"`,
          { status: 404 },
          1,
        );
      }
      targetSuiteId = String(found.id);
    }

    const body = {};
    const variantRef = flags.variant ?? flags['variant-key'];
    if (variantRef !== undefined) body.variant_key = String(variantRef).trim();
    if (flags.scope !== undefined) {
      const sc = String(flags.scope).trim();
      if (!VALID_SCOPES.has(sc)) {
        fail('INVALID_SCOPE', `Invalid scope "${sc}". Use full|delta_plus_smoke.`, {}, 2);
      }
      body.scope = sc;
    }

    const preview = await apiRequest(
      cfg,
      `/api/test-suites/${encodeURIComponent(targetSuiteId)}/preview-derived`,
      {
        method: 'POST',
        body,
      },
    );

    let savedTo = null;
    if (flags.out) {
      const outPath = path.resolve(String(flags.out));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(preview, null, 2)}\n`, 'utf8');
      savedTo = outPath;
    }

    printJson({
      ok: true,
      url: cfg.url,
      ...(savedTo ? { saved_to: savedTo } : {}),
      ...preview,
    });
  }

  if (command === 'test-suite-import') {
    let rawText = '';
    if (flags.file) {
      const filePath = path.resolve(String(flags.file));
      if (!fs.existsSync(filePath)) {
        fail('FILE_NOT_FOUND', `Suite JSON file not found: ${filePath}`, {}, 2);
      }
      rawText = fs.readFileSync(filePath, 'utf8').trim();
    } else if (flags['json-stdin']) {
      rawText = (await readStdinText()).trim();
    } else {
      fail('MISSING_INPUT', 'Pass --file <JSON_FILE> or --json-stdin', {}, 2);
    }

    if (!rawText) {
      fail('EMPTY_INPUT', 'Suite import JSON payload cannot be empty', {}, 2);
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      fail(
        'INVALID_SUITES_JSON',
        'Failed to parse suite import JSON',
        { detail: err instanceof Error ? err.message : String(err) },
        2,
      );
    }

    let suites;
    if (Array.isArray(parsed)) {
      suites = parsed;
    } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.suites)) {
      suites = parsed.suites;
    } else if (parsed && typeof parsed === 'object' && typeof parsed.suite_key === 'string') {
      suites = [parsed];
    } else {
      fail(
        'INVALID_SUITES_JSON',
        'Expected { "suites": [...] }, an export bundle, an array of suites, or a single suite object',
        {},
        2,
      );
    }

    const explicitProject =
      flags.project ||
      cfg.defaultProject ||
      (!Array.isArray(parsed) && typeof parsed?.project_id === 'string'
        ? parsed.project_id
        : '');
    const projectId = await resolveProjectId(cfg, explicitProject);
    const prune =
      flags.prune !== undefined
        ? parseBoolFlag(flags.prune)
        : !Array.isArray(parsed) && typeof parsed?.prune === 'boolean'
          ? parsed.prune
          : false;

    const imported = await apiRequest(
      cfg,
      `/api/projects/${encodeURIComponent(projectId)}/test-suites/import`,
      {
        method: 'POST',
        body: { suites, prune },
      },
    );
    printJson({
      ok: true,
      url: cfg.url,
      ...imported,
    });
  }

  if (command === 'test-suite-export') {
    const suiteRef = flags.suite || flags['suite-id'] ? String(flags.suite || flags['suite-id']).trim() : '';
    let exported;
    if (suiteRef && UUID_RE.test(suiteRef) && !flags.project) {
      exported = await apiRequest(
        cfg,
        `/api/test-suites/${encodeURIComponent(suiteRef)}/export`,
      );
    } else {
      const projectId = await resolveProjectId(cfg, flags.project);
      const qs = suiteRef ? `?suite_id=${encodeURIComponent(suiteRef)}` : '';
      exported = await apiRequest(
        cfg,
        `/api/projects/${encodeURIComponent(projectId)}/test-suites/export${qs}`,
      );
    }

    let savedTo = null;
    if (flags.out) {
      const outPath = path.resolve(String(flags.out));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(exported, null, 2)}\n`, 'utf8');
      savedTo = outPath;
    }

    printJson({
      ok: true,
      url: cfg.url,
      ...(savedTo ? { saved_to: savedTo } : {}),
      ...exported,
    });
  }

  if (command === 'test-runs') {
    const projectId = await resolveProjectId(cfg, flags.project);
    const params = new URLSearchParams();
    const suiteRef = flags.suite || flags['suite-id'];
    if (suiteRef !== undefined) params.set('suite_id', String(suiteRef).trim());
    if (flags.status !== undefined) {
      const st = String(flags.status).trim();
      if (!VALID_TEST_RUN_STATUSES.has(st)) {
        fail(
          'INVALID_TEST_RUN_STATUS',
          `Invalid status "${st}". Use queued|running|blocked|canceled|passed|passed_with_warnings.`,
          {},
          2,
        );
      }
      params.set('status', st);
    }
    const limit = parseNonNegIntFlag(flags.limit, 'limit', { min: 1, max: 200 });
    if (limit !== undefined) params.set('limit', String(limit));
    const qs = params.toString();
    const data = await apiRequest(
      cfg,
      `/api/projects/${encodeURIComponent(projectId)}/test-runs${qs ? `?${qs}` : ''}`,
    );
    const runs = Array.isArray(data?.runs) ? data.runs : [];
    printJson({
      ok: true,
      url: cfg.url,
      project_id: projectId,
      count: runs.length,
      runs,
    });
  }

  if (command === 'test-run-create') {
    let payload = {};
    if (flags['json-stdin']) {
      const raw = (await readStdinText()).trim();
      if (!raw) fail('EMPTY_STDIN', 'Expected JSON payload on stdin with --json-stdin', {}, 2);
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        fail(
          'INVALID_STDIN_JSON',
          'Failed to parse JSON from stdin',
          { detail: err instanceof Error ? err.message : String(err) },
          2,
        );
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        fail('INVALID_STDIN_JSON', 'Stdin JSON must be an object', {}, 2);
      }
    }

    const projectId = await resolveProjectId(cfg, flags.project || payload.project_id);
    delete payload.project_id;

    const suiteRef = flags.suite ?? flags['suite-id'];
    if (suiteRef !== undefined) payload.suite_id = String(suiteRef).trim();

    const artifact =
      payload.artifact && typeof payload.artifact === 'object' && !Array.isArray(payload.artifact)
        ? { ...payload.artifact }
        : {};
    if (flags.version !== undefined) artifact.version = String(flags.version).trim();
    if (flags['build-number'] !== undefined) {
      artifact.build_number = String(flags['build-number']).trim();
    }
    if (flags.channel !== undefined) artifact.channel = String(flags.channel).trim();
    if (flags['installer-url'] !== undefined) {
      artifact.installer_url = String(flags['installer-url']).trim();
    }
    if (flags.sha256 !== undefined) artifact.sha256 = String(flags.sha256).trim();
    if (Array.isArray(flags.commit)) artifact.commits = flags.commit;
    payload.artifact = artifact;

    const round = parseNonNegIntFlag(flags.round, 'round', { min: 1, max: 10000 });
    if (round !== undefined) payload.round = round;
    if (flags['parent-run-id'] !== undefined) {
      payload.parent_run_id = String(flags['parent-run-id']).trim();
    }
    if (flags['rerun-mode'] !== undefined) {
      const rm = String(flags['rerun-mode']).trim();
      if (!VALID_RERUN_MODES.has(rm)) {
        fail('INVALID_RERUN_MODE', `Invalid rerun_mode "${rm}". Use full|from_failed.`, {}, 2);
      }
      payload.rerun_mode = rm;
    }
    const variantRef = flags.variant ?? flags['variant-key'];
    if (variantRef !== undefined) payload.variant_key = String(variantRef).trim();
    if (flags.scope !== undefined) {
      const sc = String(flags.scope).trim();
      if (!VALID_SCOPES.has(sc)) {
        fail('INVALID_SCOPE', `Invalid scope "${sc}". Use full|delta_plus_smoke.`, {}, 2);
      }
      payload.scope = sc;
    }
    if (flags['spec-ref'] !== undefined) {
      payload.spec_ref = String(flags['spec-ref']).trim();
    }
    if (flags.note !== undefined) payload.note = String(flags.note);
    if (flags['idempotency-key'] !== undefined) {
      const ik = String(flags['idempotency-key']).trim();
      if (!ik) fail('INVALID_IDEMPOTENCY_KEY', '--idempotency-key must be non-empty', {}, 2);
      payload.idempotency_key = ik;
    }
    if (flags['force-new'] !== undefined) {
      payload.force_new = parseBoolFlag(flags['force-new']);
    }
    if (flags['allow-concurrent'] !== undefined) {
      payload.allow_concurrent = parseBoolFlag(flags['allow-concurrent']);
    }

    if (!payload.suite_id || !String(payload.suite_id).trim()) {
      fail('MISSING_SUITE', 'Pass --suite <SUITE_ID_OR_KEY> (or suite_id in stdin JSON)', {}, 2);
    }
    if (!payload.artifact?.version || !String(payload.artifact.version).trim()) {
      fail('MISSING_VERSION', 'Pass --version <VERSION> (or artifact.version in stdin JSON)', {}, 2);
    }

    const created = await apiRequest(
      cfg,
      `/api/projects/${encodeURIComponent(projectId)}/test-runs`,
      {
        method: 'POST',
        body: payload,
      },
    );
    printJson({
      ok: true,
      url: cfg.url,
      ...created,
    });
  }

  if (command === 'test-run-status') {
    const testTaskId = String(flags['test-task-id'] || flags.id || '').trim();
    if (!testTaskId) {
      fail('MISSING_TEST_TASK_ID', 'Pass --test-task-id <TR-KEY_OR_UUID>', {}, 2);
    }
    const statusData = await apiRequest(
      cfg,
      `/api/test-runs/${encodeURIComponent(testTaskId)}/status`,
    );
    let savedTo = null;
    if (flags.out) {
      const outPath = path.resolve(String(flags.out));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(statusData, null, 2)}\n`, 'utf8');
      savedTo = outPath;
    }
    printJson({
      ok: true,
      url: cfg.url,
      ...(savedTo ? { saved_to: savedTo } : {}),
      ...statusData,
    });
  }

  if (command === 'test-run-rerun') {
    let payload = {};
    if (flags['json-stdin']) {
      const raw = (await readStdinText()).trim();
      if (!raw) fail('EMPTY_STDIN', 'Expected JSON payload on stdin with --json-stdin', {}, 2);
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        fail(
          'INVALID_STDIN_JSON',
          'Failed to parse JSON from stdin',
          { detail: err instanceof Error ? err.message : String(err) },
          2,
        );
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        fail('INVALID_STDIN_JSON', 'Stdin JSON must be an object', {}, 2);
      }
    }

    const parentRunId = String(
      flags['parent-run-id'] || flags['test-task-id'] || flags.id || payload.parent_run_id || '',
    ).trim();
    if (!parentRunId) {
      fail(
        'MISSING_PARENT_RUN_ID',
        'Pass --parent-run-id <TR-KEY_OR_UUID> (or --test-task-id)',
        {},
        2,
      );
    }
    delete payload.parent_run_id;

    const explicitProject = flags.project || payload.project_id;
    delete payload.project_id;

    if (flags['rerun-mode'] !== undefined) {
      const rm = String(flags['rerun-mode']).trim();
      if (!VALID_RERUN_MODES.has(rm)) {
        fail('INVALID_RERUN_MODE', `Invalid rerun_mode "${rm}". Use full|from_failed.`, {}, 2);
      }
      payload.rerun_mode = rm;
    }
    const round = parseNonNegIntFlag(flags.round, 'round', { min: 1, max: 10000 });
    if (round !== undefined) payload.round = round;
    const variantRef = flags.variant ?? flags['variant-key'];
    if (variantRef !== undefined) payload.variant_key = String(variantRef).trim();
    if (flags.scope !== undefined) {
      const sc = String(flags.scope).trim();
      if (!VALID_SCOPES.has(sc)) {
        fail('INVALID_SCOPE', `Invalid scope "${sc}". Use full|delta_plus_smoke.`, {}, 2);
      }
      payload.scope = sc;
    }
    if (flags['spec-ref'] !== undefined) {
      payload.spec_ref = String(flags['spec-ref']).trim();
    }
    if (flags.note !== undefined) payload.note = String(flags.note);
    if (flags['idempotency-key'] !== undefined) {
      const ik = String(flags['idempotency-key']).trim();
      if (!ik) fail('INVALID_IDEMPOTENCY_KEY', '--idempotency-key must be non-empty', {}, 2);
      payload.idempotency_key = ik;
    }
    if (flags['force-new'] !== undefined) {
      payload.force_new = parseBoolFlag(flags['force-new']);
    }
    if (flags['allow-concurrent'] !== undefined) {
      payload.allow_concurrent = parseBoolFlag(flags['allow-concurrent']);
    }
    if (flags.version !== undefined) payload.version = String(flags.version).trim();
    if (flags['build-number'] !== undefined) {
      payload.build_number = String(flags['build-number']).trim();
    }
    if (flags.channel !== undefined) payload.channel = String(flags.channel).trim();
    if (flags['installer-url'] !== undefined) {
      payload.installer_url = String(flags['installer-url']).trim();
    }
    if (flags.sha256 !== undefined) payload.sha256 = String(flags.sha256).trim();
    if (Array.isArray(flags.commit)) payload.commits = flags.commit;
    if (flags['idempotency-key'] !== undefined) {
      const ik = String(flags['idempotency-key']).trim();
      if (!ik) fail('INVALID_IDEMPOTENCY_KEY', '--idempotency-key must be non-empty', {}, 2);
      payload.idempotency_key = ik;
    }
    if (flags['force-new'] !== undefined) {
      payload.force_new = parseBoolFlag(flags['force-new']);
    }
    if (flags['allow-concurrent'] !== undefined) {
      payload.allow_concurrent = parseBoolFlag(flags['allow-concurrent']);
    }

    const apiPath = explicitProject
      ? `/api/projects/${encodeURIComponent(String(explicitProject).trim())}/test-runs/rerun`
      : `/api/test-runs/${encodeURIComponent(parentRunId)}/rerun`;
    const body = explicitProject ? { ...payload, parent_run_id: parentRunId } : payload;
    const rerunData = await apiRequest(cfg, apiPath, {
      method: 'POST',
      body,
    });
    printJson({
      ok: true,
      url: cfg.url,
      ...rerunData,
    });
  }

  if (command === 'test-run-lineage') {
    const testTaskId = String(flags['test-task-id'] || flags.id || '').trim();
    const rootRunId = String(flags['root-run-id'] || '').trim();
    const version = flags.version !== undefined ? String(flags.version).trim() : '';
    const suiteRef =
      flags.suite !== undefined || flags['suite-id'] !== undefined
        ? String(flags.suite ?? flags['suite-id']).trim()
        : '';

    let lineageData;
    if (testTaskId && !rootRunId && !version && !suiteRef && !flags.project) {
      lineageData = await apiRequest(
        cfg,
        `/api/test-runs/${encodeURIComponent(testTaskId)}/lineage`,
      );
    } else {
      const effectiveRoot = rootRunId || testTaskId;
      if (!effectiveRoot && !version) {
        fail(
          'MISSING_LINEAGE_QUERY',
          'Pass --test-task-id <TR-KEY_OR_UUID>, --root-run-id <ID_OR_TR_KEY>, or --version <VERSION>',
          {},
          2,
        );
      }
      const projectId = await resolveProjectId(cfg, flags.project);
      const params = new URLSearchParams();
      if (effectiveRoot) params.set('root_run_id', effectiveRoot);
      if (version) params.set('version', version);
      if (suiteRef) params.set('suite_id', suiteRef);
      lineageData = await apiRequest(
        cfg,
        `/api/projects/${encodeURIComponent(projectId)}/test-runs/lineage?${params.toString()}`,
      );
    }

    let savedTo = null;
    if (flags.out) {
      const outPath = path.resolve(String(flags.out));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(lineageData, null, 2)}\n`, 'utf8');
      savedTo = outPath;
    }

    printJson({
      ok: true,
      url: cfg.url,
      ...(savedTo ? { saved_to: savedTo } : {}),
      ...lineageData,
    });
  }

  if (command === 'test-run-delete') {
    const testTaskId = String(flags['test-task-id'] || flags.id || '').trim();
    const confirm = String(flags.confirm || '').trim();
    if (!testTaskId) {
      fail('MISSING_TEST_TASK_ID', '--test-task-id <TR_KEY_OR_UUID> is required', {}, 2);
    }
    if (!confirm || confirm.toUpperCase() !== testTaskId.toUpperCase()) {
      fail(
        'CONFIRM_REQUIRED',
        `Pass --confirm ${testTaskId} to confirm permanent deletion of test run ${testTaskId}`,
        { test_task_id: testTaskId },
        2,
      );
    }
    const deleted = await apiRequest(
      cfg,
      `/api/test-runs/${encodeURIComponent(testTaskId)}`,
      { method: 'DELETE' },
    );
    printJson({
      ok: true,
      url: cfg.url,
      ...deleted,
    });
  }

  if (command === 'test-link-task') {
    const executionId = String(flags['execution-id'] || flags.id || '').trim();
    const taskKey = String(flags.key || flags['task-key'] || '').trim();
    if (!executionId) {
      fail('MISSING_EXECUTION_ID', 'Pass --execution-id <EXECUTION_UUID>', {}, 2);
    }
    if (!taskKey) {
      fail('MISSING_KEY', 'Pass --key <TASK_KEY>', {}, 2);
    }
    const body = { task_key: taskKey };
    if (flags.note !== undefined) body.note = String(flags.note);
    const linked = await apiRequest(
      cfg,
      `/api/test-executions/${encodeURIComponent(executionId)}/link-task`,
      {
        method: 'POST',
        body,
      },
    );
    printJson({
      ok: true,
      url: cfg.url,
      ...linked,
    });
  }

  if (command === 'test-execution-pause') {
    let payload = {};
    if (flags['json-stdin']) {
      const raw = (await readStdinText()).trim();
      if (!raw) fail('EMPTY_STDIN', 'Expected JSON payload on stdin with --json-stdin', {}, 2);
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        fail(
          'INVALID_STDIN_JSON',
          'Failed to parse JSON from stdin',
          { detail: err instanceof Error ? err.message : String(err) },
          2,
        );
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        fail('INVALID_STDIN_JSON', 'Stdin JSON must be an object', {}, 2);
      }
    }

    const executionId = String(
      flags['execution-id'] || flags.id || payload.execution_id || '',
    ).trim();
    delete payload.execution_id;
    if (!executionId) {
      fail('MISSING_EXECUTION_ID', 'Pass --execution-id <EXECUTION_UUID>', {}, 2);
    }

    if (flags['checkpoint-key'] !== undefined) {
      payload.checkpoint_key = String(flags['checkpoint-key']).trim();
    }
    const instruction = flags.instruction ?? flags['instruction-for-human'];
    if (instruction !== undefined) {
      payload.instruction_for_human = String(instruction);
    }
    if (Array.isArray(flags['artifact-id'])) {
      payload.artifact_ids = flags['artifact-id'];
    }

    if (!payload.instruction_for_human || !String(payload.instruction_for_human).trim()) {
      fail(
        'MISSING_INSTRUCTION',
        'Pass --instruction <TEXT> (or instruction_for_human in stdin JSON)',
        {},
        2,
      );
    }

    const paused = await apiRequest(
      cfg,
      `/api/test-executions/${encodeURIComponent(executionId)}/pause-for-human`,
      {
        method: 'POST',
        body: payload,
      },
    );
    printJson({
      ok: true,
      url: cfg.url,
      ...paused,
    });
  }

  if (command === 'test-execution-resume') {
    let payload = {};
    if (flags['json-stdin']) {
      const raw = (await readStdinText()).trim();
      if (!raw) fail('EMPTY_STDIN', 'Expected JSON payload on stdin with --json-stdin', {}, 2);
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        fail(
          'INVALID_STDIN_JSON',
          'Failed to parse JSON from stdin',
          { detail: err instanceof Error ? err.message : String(err) },
          2,
        );
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        fail('INVALID_STDIN_JSON', 'Stdin JSON must be an object', {}, 2);
      }
    }

    const executionId = String(
      flags['execution-id'] || flags.id || payload.execution_id || '',
    ).trim();
    delete payload.execution_id;
    if (!executionId) {
      fail('MISSING_EXECUTION_ID', 'Pass --execution-id <EXECUTION_UUID>', {}, 2);
    }

    const noteVal = flags.note ?? flags['human-response-note'];
    if (noteVal !== undefined) {
      payload.human_response_note = String(noteVal);
    }

    if (flags['manual-results-file'] !== undefined) {
      const filePath = path.resolve(String(flags['manual-results-file']));
      if (!fs.existsSync(filePath)) {
        fail('FILE_NOT_FOUND', `Manual results file not found: ${filePath}`, {}, 2);
      }
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch (err) {
        fail(
          'INVALID_MANUAL_RESULTS_JSON',
          'Failed to parse manual checkpoint results JSON file',
          { detail: err instanceof Error ? err.message : String(err) },
          2,
        );
      }
      if (Array.isArray(parsed)) {
        payload.manual_checkpoint_results = parsed;
      } else if (
        parsed &&
        typeof parsed === 'object' &&
        Array.isArray(parsed.manual_checkpoint_results)
      ) {
        payload.manual_checkpoint_results = parsed.manual_checkpoint_results;
      } else {
        fail(
          'INVALID_MANUAL_RESULTS_JSON',
          'Expected JSON array or { "manual_checkpoint_results": [...] }',
          {},
          2,
        );
      }
    }

    const resumed = await apiRequest(
      cfg,
      `/api/test-executions/${encodeURIComponent(executionId)}/resume-from-human`,
      {
        method: 'POST',
        body: payload,
      },
    );
    printJson({
      ok: true,
      url: cfg.url,
      ...resumed,
    });
  }

  if (command === 'andon') {
    const action = String(subcommand || flags.action || 'status').trim().toLowerCase();
    if (!VALID_ANDON_ACTIONS.has(action)) {
      fail(
        'INVALID_ANDON_ACTION',
        `Invalid andon action "${action}". Use status|raise|clear.`,
        { example: 'node ticket-cli.mjs andon status --project agentpm --json' },
        2,
      );
    }

    const explicitScope = flags.scope !== undefined ? String(flags.scope).trim().toLowerCase() : null;
    if (explicitScope && !VALID_ANDON_SCOPES.has(explicitScope)) {
      fail(
        'INVALID_ANDON_SCOPE',
        `Invalid --scope "${flags.scope}". Use global|project.`,
        { example: 'node ticket-cli.mjs andon raise --scope project --project agentpm --reason "Regression" --json' },
        2,
      );
    }

    if (action === 'status') {
      const projectId =
        explicitScope === 'global'
          ? ''
          : String(flags.project || (explicitScope === 'project' ? cfg.defaultProject : '') || '').trim();
      const apiPath = projectId
        ? `/api/projects/${encodeURIComponent(projectId)}/andon`
        : '/api/andon';
      const andon = await apiRequest(cfg, apiPath);
      printJson({ ok: true, url: cfg.url, andon });
    }

    const resolvedScope =
      explicitScope || (flags.project ? 'project' : 'global');
    const projectId =
      resolvedScope === 'project'
        ? await resolveProjectId(cfg, flags.project)
        : null;

    if (action === 'raise') {
      const reason = String(flags.reason || '').trim();
      if (!reason) {
        fail(
          'MISSING_REASON',
          'Non-empty --reason is required for "andon raise".',
          {
            example:
              'node ticket-cli.mjs andon raise --scope project --project agentpm --reason "Staging regression" --json',
          },
          2,
        );
      }
      const body =
        resolvedScope === 'project'
          ? { scope: 'project', project_id: projectId, reason }
          : { scope: 'global', reason };
      if (flags['source-run-id']) {
        body.source_run_id = String(flags['source-run-id']).trim();
      }
      const apiPath =
        resolvedScope === 'project'
          ? `/api/projects/${encodeURIComponent(projectId)}/andon/raise`
          : '/api/andon/raise';
      if (flags['dry-run']) {
        printJson({
          ok: true,
          dry_run: true,
          method: 'POST',
          endpoint: `${cfg.url}${apiPath}`,
          payload: body,
        });
      }
      const andon = await apiRequest(cfg, apiPath, { method: 'POST', body });
      printJson({ ok: true, url: cfg.url, andon });
    }

    if (action === 'clear') {
      const body =
        resolvedScope === 'project'
          ? { scope: 'project', project_id: projectId }
          : { scope: 'global' };
      if (flags.note !== undefined) {
        body.note = String(flags.note);
      }
      const apiPath =
        resolvedScope === 'project'
          ? `/api/projects/${encodeURIComponent(projectId)}/andon/clear`
          : '/api/andon/clear';
      if (flags['dry-run']) {
        printJson({
          ok: true,
          dry_run: true,
          method: 'POST',
          endpoint: `${cfg.url}${apiPath}`,
          payload: body,
        });
      }
      const andon = await apiRequest(cfg, apiPath, { method: 'POST', body });
      printJson({ ok: true, url: cfg.url, andon });
    }
  }

  if (command === 'dedupe-check') {
    const rawStdin = flags['json-stdin'] ? await readStdinText() : undefined;
    const basePayload =
      flags['json-stdin'] || flags.file
        ? readJsonInputFromFileOrStdin(flags, rawStdin)
        : {};
    if (!basePayload || typeof basePayload !== 'object' || Array.isArray(basePayload)) {
      fail('INVALID_JSON', 'Input JSON must be an object', {}, 2);
    }
    const payload = { ...basePayload };
    const id = String(flags.id || payload.submission_id || '').trim();
    delete payload.submission_id;
    if (!id) {
      fail(
        'MISSING_ID',
        'Pass --id <SUBMISSION_ID> (or submission_id in stdin JSON).',
        { example: 'node ticket-cli.mjs dedupe-check --id <SUBMISSION_ID> --json' },
        2,
      );
    }

    if (flags['error-signature'] !== undefined) {
      payload.error_signature = String(flags['error-signature']);
    }
    if (flags['module-area'] !== undefined) {
      payload.module_area = String(flags['module-area']);
    }
    if (flags['trigger-path'] !== undefined) {
      payload.trigger_path = String(flags['trigger-path']);
    }
    if (Array.isArray(flags.keyword)) {
      payload.symptom_keywords = flags.keyword;
    }
    const windowHours = parseNonNegIntFlag(flags['time-window-hours'], 'time-window-hours', {
      min: 1,
      max: 24 * 365,
    });
    if (windowHours !== undefined) payload.time_window_hours = windowHours;
    if (flags['include-closed'] !== undefined) {
      payload.include_closed = parseBoolFlag(flags['include-closed']);
    }
    const maxCand = parseNonNegIntFlag(flags['max-candidates'], 'max-candidates', {
      min: 1,
      max: 50,
    });
    if (maxCand !== undefined) payload.max_candidates = maxCand;
    if (flags['auto-apply-duplicate'] !== undefined) {
      payload.auto_apply_duplicate = parseBoolFlag(flags['auto-apply-duplicate']);
    }

    const result = await apiRequest(
      cfg,
      `/api/submissions/${encodeURIComponent(id)}/dedupe-check`,
      { method: 'POST', body: payload },
    );
    printJson({ ok: true, url: cfg.url, ...result });
  }

  if (command === 'repro') {
    const action = String(subcommand || flags.action || '').trim().toLowerCase();
    if (!VALID_REPRO_ACTIONS.has(action)) {
      fail(
        'INVALID_REPRO_ACTION',
        `Invalid repro action "${action}". Use attempt|gate.`,
        {
          example:
            'node ticket-cli.mjs repro gate --id <SUBMISSION_ID> --require-repro-gate true --json',
        },
        2,
      );
    }

    const rawStdin = flags['json-stdin'] ? await readStdinText() : undefined;
    const basePayload =
      flags['json-stdin'] || flags.file
        ? readJsonInputFromFileOrStdin(flags, rawStdin)
        : {};
    if (!basePayload || typeof basePayload !== 'object' || Array.isArray(basePayload)) {
      fail('INVALID_JSON', 'Input JSON must be an object', {}, 2);
    }
    const payload = { ...basePayload };
    const id = String(flags.id || payload.submission_id || '').trim();
    delete payload.submission_id;
    if (!id) {
      fail(
        'MISSING_ID',
        'Pass --id <SUBMISSION_ID> (or submission_id in JSON input).',
        { example: `node ticket-cli.mjs repro ${action} --id <SUBMISSION_ID> --help` },
        2,
      );
    }

    if (action === 'attempt') {
      if (flags.env !== undefined) payload.environment = String(flags.env);
      if (flags.environment !== undefined) payload.environment = String(flags.environment);
      if (Array.isArray(flags.step)) payload.steps = flags.step;
      if (flags.expected !== undefined) payload.expected = String(flags.expected);
      if (flags.observed !== undefined) payload.observed = String(flags.observed);
      if (flags.divergence !== undefined) payload.divergence_point = String(flags.divergence);
      if (flags['divergence-point'] !== undefined) {
        payload.divergence_point = String(flags['divergence-point']);
      }
      if (flags['cross-check'] !== undefined) {
        payload.state_cross_check = String(flags['cross-check']);
      }
      if (flags['state-cross-check'] !== undefined) {
        payload.state_cross_check = String(flags['state-cross-check']);
      }
      if (Array.isArray(flags.evidence)) payload.evidence_refs = flags.evidence;
      if (flags.reproduced !== undefined) {
        payload.reproduced = parseBoolFlag(flags.reproduced);
      }
      if (flags['run-label'] !== undefined) payload.run_label = String(flags['run-label']);
      if (flags['session-id'] !== undefined) {
        payload.independent_session_id = String(flags['session-id']);
      }
      if (flags['recorded-by'] !== undefined) payload.recorded_by = String(flags['recorded-by']);

      const missing = [];
      if (!payload.environment) missing.push('--env');
      if (!Array.isArray(payload.steps) || payload.steps.length === 0) missing.push('--step');
      if (!payload.expected) missing.push('--expected');
      if (!payload.observed) missing.push('--observed');
      if (!payload.divergence_point) missing.push('--divergence');
      if (!payload.state_cross_check) missing.push('--cross-check');
      if (!Array.isArray(payload.evidence_refs) || payload.evidence_refs.length === 0) {
        missing.push('--evidence');
      }
      if (typeof payload.reproduced !== 'boolean') missing.push('--reproduced');
      if (missing.length > 0) {
        fail(
          'MISSING_REQUIRED_FLAGS',
          `Missing required flags for "repro attempt": ${missing.join(', ')}`,
          { example: 'node ticket-cli.mjs repro --help' },
          2,
        );
      }

      const submission = await apiRequest(
        cfg,
        `/api/submissions/${encodeURIComponent(id)}/repro-attempts`,
        { method: 'POST', body: payload },
      );
      printJson({ ok: true, url: cfg.url, submission });
    }

    if (action === 'gate') {
      const stateVal = flags.state ?? flags['repro-gate'];
      if (stateVal !== undefined) {
        const st = String(stateVal).trim();
        if (!VALID_REPRO_GATE_STATES.has(st)) {
          fail(
            'INVALID_REPRO_GATE_STATE',
            `Invalid repro gate state "${st}". Use pending|reproducing|repro_confirmed|could_not_reproduce|blocked|verify_existing_fix|owned_externally.`,
            { example: 'node ticket-cli.mjs repro gate --id <SUBMISSION_ID> --state reproducing --json' },
            2,
          );
        }
        payload.repro_gate = st;
      }
      if (flags['require-repro-gate'] !== undefined) {
        payload.require_repro_gate = parseBoolFlag(flags['require-repro-gate']);
      }
      if (flags['candidate-fix-ref'] !== undefined) {
        payload.candidate_fix_ref = String(flags['candidate-fix-ref']).trim();
      }
      if (flags['external-owner'] !== undefined) {
        payload.external_owner = String(flags['external-owner']).trim();
      }
      if (flags.note !== undefined) {
        payload.note = String(flags.note);
      }

      const submission = await apiRequest(
        cfg,
        `/api/submissions/${encodeURIComponent(id)}/repro-gate`,
        { method: 'POST', body: payload },
      );
      printJson({ ok: true, url: cfg.url, submission });
    }
  }

  if (command === 'compensate') {
    const rawStdin = flags['json-stdin'] ? await readStdinText() : undefined;
    const basePayload =
      flags['json-stdin'] || flags.file
        ? readJsonInputFromFileOrStdin(flags, rawStdin)
        : {};
    if (!basePayload || typeof basePayload !== 'object' || Array.isArray(basePayload)) {
      fail('INVALID_JSON', 'Input JSON must be an object', {}, 2);
    }
    const payload = { ...basePayload };
    const id = String(flags.id || payload.submission_id || '').trim();
    delete payload.submission_id;
    if (!id) {
      fail(
        'MISSING_ID',
        'Pass --id <SUBMISSION_ID> (or submission_id in stdin JSON).',
        {
          example:
            'node ticket-cli.mjs compensate --id <SUBMISSION_ID> --reason "Channel receipt 502" --json',
        },
        2,
      );
    }

    if (flags.reason !== undefined) payload.reason = String(flags.reason);
    if (flags['channel-error'] !== undefined) {
      payload.channel_error = String(flags['channel-error']);
    }
    if (Array.isArray(flags['task-key'])) {
      payload.task_keys = flags['task-key'];
    }
    if (flags['rollback-status'] !== undefined) {
      const rb = String(flags['rollback-status']).trim();
      if (!VALID_COMPENSATE_ROLLBACK_STATUSES.has(rb)) {
        fail(
          'INVALID_ROLLBACK_STATUS',
          `Invalid --rollback-status "${rb}". Use pending_review|in_review.`,
          {
            example:
              'node ticket-cli.mjs compensate --id <SUBMISSION_ID> --reason "Rollback" --rollback-status pending_review --json',
          },
          2,
        );
      }
      payload.rollback_status = rb;
    }

    if (!payload.reason || !String(payload.reason).trim()) {
      fail(
        'MISSING_REASON',
        'Non-empty --reason is required for "compensate".',
        {
          example:
            'node ticket-cli.mjs compensate --id <SUBMISSION_ID> --reason "Feishu receipt 502" --json',
        },
        2,
      );
    }

    const apiPath = `/api/submissions/${encodeURIComponent(id)}/compensate`;
    if (flags['dry-run']) {
      printJson({
        ok: true,
        dry_run: true,
        method: 'POST',
        endpoint: `${cfg.url}${apiPath}`,
        payload,
      });
    }

    const result = await apiRequest(cfg, apiPath, { method: 'POST', body: payload });
    printJson({ ok: true, url: cfg.url, ...result });
  }

  if (command === 'measurements') {
    const action = String(subcommand || flags.action || 'get').trim().toLowerCase();
    if (!VALID_MEASUREMENTS_ACTIONS.has(action)) {
      fail(
        'INVALID_MEASUREMENTS_ACTION',
        `Invalid measurements action "${action}". Use get|check|record|audit-gate.`,
        { example: 'node ticket-cli.mjs measurements get --run-id <RUN_ID> --json' },
        2,
      );
    }

    const runId = String(flags['run-id'] || flags.id || '').trim();
    if (!runId) {
      fail(
        'MISSING_RUN_ID',
        'Pass --run-id <RUN_ID>.',
        { example: `node ticket-cli.mjs measurements ${action} --run-id <RUN_ID> --json` },
        2,
      );
    }

    if (action === 'get') {
      const result = await apiRequest(
        cfg,
        `/api/runs/${encodeURIComponent(runId)}/measurement-checks`,
      );
      printJson({ ok: true, url: cfg.url, ...result });
    }

    if (action === 'audit-gate') {
      const result = await apiRequest(
        cfg,
        `/api/runs/${encodeURIComponent(runId)}/audit-gate`,
      );
      printJson({ ok: true, url: cfg.url, ...result });
    }

    if (action === 'check') {
      const body = { execute: true };
      if (flags.cwd !== undefined) body.cwd = String(flags.cwd);
      const result = await apiRequest(
        cfg,
        `/api/runs/${encodeURIComponent(runId)}/measurement-checks`,
        { method: 'POST', body },
      );
      printJson({ ok: true, url: cfg.url, ...result });
    }

    if (action === 'record') {
      const rawStdin = flags['json-stdin'] ? await readStdinText() : undefined;
      if (!flags.file && !flags['json-stdin']) {
        fail(
          'MISSING_INPUT',
          'Pass --file <JSON_FILE> or --json-stdin with checks array for "measurements record".',
          { example: 'node ticket-cli.mjs measurements record --run-id <RUN_ID> --file ./checks.json --json' },
          2,
        );
      }
      const parsed = readJsonInputFromFileOrStdin(flags, rawStdin);
      let checks;
      if (Array.isArray(parsed)) {
        checks = parsed;
      } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.checks)) {
        checks = parsed.checks;
      } else {
        fail(
          'INVALID_CHECKS_JSON',
          'Expected JSON array of checks or { "checks": [...] }.',
          { example: 'node ticket-cli.mjs measurements --help' },
          2,
        );
      }
      const result = await apiRequest(
        cfg,
        `/api/runs/${encodeURIComponent(runId)}/measurement-checks`,
        { method: 'POST', body: { checks } },
      );
      printJson({ ok: true, url: cfg.url, ...result });
    }
  }

  if (command === 'knowledge-search') {
    const projectId = await resolveProjectId(cfg, flags.project);
    const params = new URLSearchParams();

    if (flags.query !== undefined) {
      params.set('query', String(flags.query));
    }
    if (flags.kind !== undefined) {
      const kind = String(flags.kind).trim().toLowerCase();
      if (!VALID_KNOWLEDGE_KINDS.has(kind)) {
        fail(
          'INVALID_KNOWLEDGE_KIND',
          `Invalid --kind "${flags.kind}". Use redline|topology|pitfall|decision|playbook|glossary.`,
          { example: 'node ticket-cli.mjs knowledge-search --project agentpm --kind pitfall --json' },
          2,
        );
      }
      params.set('kind', kind);
    }
    if (flags.category !== undefined) {
      const cat = String(flags.category).trim().toLowerCase();
      if (!VALID_KNOWLEDGE_CATEGORIES.has(cat)) {
        fail(
          'INVALID_KNOWLEDGE_CATEGORY',
          `Invalid --category "${flags.category}". Use architecture|requirements|repo_map|testing|redlines|other.`,
          { example: 'node ticket-cli.mjs knowledge-search --project agentpm --category redlines --json' },
          2,
        );
      }
      params.set('category', cat);
    }
    if (flags.status !== undefined) {
      const st = String(flags.status).trim().toLowerCase();
      if (!VALID_KNOWLEDGE_STATUSES.has(st)) {
        fail(
          'INVALID_KNOWLEDGE_STATUS',
          `Invalid --status "${flags.status}". Use active|deprecated|all.`,
          { example: 'node ticket-cli.mjs knowledge-search --project agentpm --status active --json' },
          2,
        );
      }
      params.set('status', st);
    }
    if (Array.isArray(flags.slug) && flags.slug.length > 0) {
      params.set('slugs', flags.slug.join(','));
    }
    if (Array.isArray(flags.tag) && flags.tag.length > 0) {
      params.set('tags', flags.tag.join(','));
    }
    if (Array.isArray(flags.repo) && flags.repo.length > 0) {
      params.set('repos', flags.repo.join(','));
    }
    if (Array.isArray(flags.module) && flags.module.length > 0) {
      params.set('modules', flags.module.join(','));
    }
    // Default to Hop-1 lightweight cards (include_content=false) unless explicitly requested
    const includeContent =
      flags['include-content'] !== undefined
        ? parseBoolFlag(flags['include-content'], false)
        : false;
    params.set('include_content', String(includeContent));

    const limit = parseNonNegIntFlag(flags.limit, 'limit', { min: 1, max: 200 });
    if (limit !== undefined) {
      params.set('limit', String(limit));
    }

    const qs = params.toString();
    const data = await apiRequest(
      cfg,
      `/api/projects/${encodeURIComponent(projectId)}/contexts${qs ? `?${qs}` : ''}`,
    );
    const contexts = Array.isArray(data?.contexts) ? data.contexts : [];
    printJson({
      ok: true,
      url: cfg.url,
      project_id: projectId,
      include_content: includeContent,
      count: contexts.length,
      contexts,
    });
  }

  if (command === 'knowledge-pack') {
    const taskKey = String(flags.task || flags['task-key'] || flags.key || '').trim();
    const explicitProject = flags.project ? String(flags.project).trim() : '';
    let format = String(flags.format || (flags.pretty ? 'pretty' : 'json')).trim().toLowerCase();
    if (flags.json && !flags.pretty && flags.format === undefined) {
      format = 'json';
    }
    if (!VALID_PACK_FORMATS.has(format)) {
      fail(
        'INVALID_FORMAT',
        `Invalid --format "${flags.format}". Use json|pretty|text.`,
        { example: 'node ticket-cli.mjs knowledge-pack --task APM-27 --pretty' },
        2,
      );
    }

    const params = new URLSearchParams();
    if (flags.query !== undefined) {
      params.set('query', String(flags.query));
    }
    if (Array.isArray(flags.repo) && flags.repo.length > 0) {
      params.set('target_repos', flags.repo.join(','));
    }
    if (Array.isArray(flags.module) && flags.module.length > 0) {
      params.set('modules', flags.module.join(','));
    }
    if (flags['max-chars'] !== undefined) {
      const maxChars = parseNonNegIntFlag(flags['max-chars'], 'max-chars', {
        min: 1,
        max: 1_000_000,
      });
      params.set('max_chars', String(maxChars));
    }

    let apiPath;
    if (taskKey && !explicitProject) {
      const qs = params.toString();
      apiPath = `/api/tasks/${encodeURIComponent(taskKey)}/knowledge-pack${qs ? `?${qs}` : ''}`;
    } else {
      const projectId = await resolveProjectId(cfg, explicitProject);
      if (taskKey) {
        params.set('task_key', taskKey);
      }
      const qs = params.toString();
      apiPath = `/api/projects/${encodeURIComponent(projectId)}/knowledge/pack${qs ? `?${qs}` : ''}`;
    }

    const pack = await apiRequest(cfg, apiPath);
    const visualization = formatKnowledgePackVisualization(pack);

    if (flags.out) {
      const outPath = path.resolve(String(flags.out));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
    }

    if (format === 'pretty' || format === 'text') {
      process.stdout.write(visualization.rendered_text);
      process.exit(0);
    }

    printJson({
      ok: true,
      url: cfg.url,
      ...(flags.out ? { saved_to: path.resolve(String(flags.out)) } : {}),
      pack,
      visualization,
    });
  }

  if (command === 'knowledge-propose') {
    const rawStdin = flags['json-stdin'] ? await readStdinText() : undefined;
    const basePayload =
      flags['json-stdin'] || flags.file
        ? readJsonInputFromFileOrStdin(flags, rawStdin)
        : {};
    if (!basePayload || typeof basePayload !== 'object' || Array.isArray(basePayload)) {
      fail('INVALID_JSON', 'Input JSON must be an object', {}, 2);
    }
    const payload = { ...basePayload };
    const projectId = await resolveProjectId(cfg, flags.project || payload.project_id);
    delete payload.project_id;

    if (flags.action !== undefined) {
      payload.action = String(flags.action).trim().toLowerCase();
    }
    const slugVal = lastFlagValue(flags.slug) ?? (flags['target-slug'] !== undefined ? String(flags['target-slug']) : undefined);
    if (slugVal !== undefined) {
      payload.target_slug = slugVal.trim();
    }
    if (flags.rationale !== undefined) {
      payload.rationale = String(flags.rationale);
    }
    if (flags.title !== undefined) {
      payload.title = String(flags.title);
    }
    if (flags['content-file'] !== undefined) {
      const contentPath = path.resolve(String(flags['content-file']));
      if (!fs.existsSync(contentPath)) {
        fail('FILE_NOT_FOUND', `Content file not found: ${contentPath}`, {}, 2);
      }
      payload.content = fs.readFileSync(contentPath, 'utf8');
    }
    if (flags.content !== undefined) {
      payload.content = String(flags.content);
    }
    if (flags.kind !== undefined) {
      const kind = String(flags.kind).trim().toLowerCase();
      if (!VALID_KNOWLEDGE_KINDS.has(kind)) {
        fail(
          'INVALID_KNOWLEDGE_KIND',
          `Invalid --kind "${flags.kind}". Use redline|topology|pitfall|decision|playbook|glossary.`,
          { example: 'node ticket-cli.mjs knowledge-propose --help' },
          2,
        );
      }
      payload.kind = kind;
    }
    if (flags.category !== undefined) {
      const cat = String(flags.category).trim().toLowerCase();
      if (!VALID_KNOWLEDGE_CATEGORIES.has(cat)) {
        fail(
          'INVALID_KNOWLEDGE_CATEGORY',
          `Invalid --category "${flags.category}". Use architecture|requirements|repo_map|testing|redlines|other.`,
          { example: 'node ticket-cli.mjs knowledge-propose --help' },
          2,
        );
      }
      payload.category = cat;
    }
    if (flags.priority !== undefined) {
      payload.priority = parsePriorityFlag(flags.priority);
    }
    if (flags['one-liner'] !== undefined) {
      payload.one_liner = String(flags['one-liner']);
    }
    if (flags.summary !== undefined) {
      payload.summary = String(flags.summary);
    }
    if (Array.isArray(flags.tag) && flags.tag.length > 0) {
      payload.tags = flags.tag;
    }
    if (
      (Array.isArray(flags.repo) && flags.repo.length > 0) ||
      (Array.isArray(flags.module) && flags.module.length > 0) ||
      (Array.isArray(flags.cap) && flags.cap.length > 0)
    ) {
      const prevApplies =
        payload.applies_to && typeof payload.applies_to === 'object' ? payload.applies_to : {};
      payload.applies_to = {
        ...prevApplies,
        ...(Array.isArray(flags.repo) && flags.repo.length > 0 ? { repos: flags.repo } : {}),
        ...(Array.isArray(flags.module) && flags.module.length > 0 ? { modules: flags.module } : {}),
        ...(Array.isArray(flags.cap) && flags.cap.length > 0 ? { capabilities: flags.cap } : {}),
      };
    }
    if (Array.isArray(flags['source-task-key']) && flags['source-task-key'].length > 0) {
      payload.source_task_keys = flags['source-task-key'];
    }
    if (flags['source-run-id'] !== undefined) {
      payload.source_run_id = String(flags['source-run-id']).trim();
    }
    if (flags['superseded-by'] !== undefined) {
      const sup = String(flags['superseded-by']).trim();
      payload.superseded_by = sup === '' || sup.toLowerCase() === 'null' ? null : sup;
    }

    if (!payload.action || !VALID_KNOWLEDGE_PROPOSAL_ACTIONS.has(payload.action)) {
      fail(
        'INVALID_PROPOSAL_ACTION',
        `--action must be create|update|deprecate, got "${payload.action ?? ''}"`,
        { example: 'node ticket-cli.mjs knowledge-propose --help' },
        2,
      );
    }
    if (!payload.target_slug || !KNOWLEDGE_SLUG_RE.test(String(payload.target_slug))) {
      fail(
        'INVALID_SLUG',
        `--slug is required and must match ^[a-z0-9][a-z0-9-_]{0,63}$, got "${payload.target_slug ?? ''}"`,
        { example: 'node ticket-cli.mjs knowledge-propose --help' },
        2,
      );
    }
    if (!payload.rationale || !String(payload.rationale).trim()) {
      fail(
        'MISSING_RATIONALE',
        'Non-empty --rationale is required for "knowledge-propose".',
        { example: 'node ticket-cli.mjs knowledge-propose --help' },
        2,
      );
    }
    if (payload.action === 'create' && (!payload.title || !String(payload.title).trim())) {
      fail(
        'MISSING_TITLE',
        '--title is required when --action is "create".',
        { example: 'node ticket-cli.mjs knowledge-propose --help' },
        2,
      );
    }
    if (
      (payload.action === 'create' || payload.action === 'update') &&
      (!payload.content || !String(payload.content).trim())
    ) {
      fail(
        'MISSING_CONTENT',
        `--content (or --content-file) is required when --action is "${payload.action}".`,
        { example: 'node ticket-cli.mjs knowledge-propose --help' },
        2,
      );
    }

    const apiPath = `/api/projects/${encodeURIComponent(projectId)}/knowledge/proposals`;
    if (flags['dry-run']) {
      printJson({
        ok: true,
        dry_run: true,
        method: 'POST',
        endpoint: `${cfg.url}${apiPath}`,
        payload,
      });
    }

    const proposal = await apiRequest(cfg, apiPath, { method: 'POST', body: payload });
    printJson({
      ok: true,
      url: cfg.url,
      proposal,
    });
  }

  if (command === 'knowledge-proposals') {
    const projectId = await resolveProjectId(cfg, flags.project);
    const proposalId = String(flags.id || flags['proposal-id'] || '').trim();
    if (proposalId) {
      const proposal = await apiRequest(
        cfg,
        `/api/projects/${encodeURIComponent(projectId)}/knowledge/proposals/${encodeURIComponent(proposalId)}`,
      );
      printJson({
        ok: true,
        url: cfg.url,
        project_id: projectId,
        proposal,
      });
    }

    const params = new URLSearchParams();
    if (flags.status !== undefined) {
      const st = String(flags.status).trim().toLowerCase();
      if (!VALID_KNOWLEDGE_PROPOSAL_STATUSES.has(st)) {
        fail(
          'INVALID_PROPOSAL_STATUS',
          `Invalid --status "${flags.status}". Use pending|approved|rejected|withdrawn|all.`,
          { example: 'node ticket-cli.mjs knowledge-proposals --project agentpm --status pending --json' },
          2,
        );
      }
      params.set('status', st);
    }
    const slugVal = lastFlagValue(flags.slug) ?? (flags['target-slug'] !== undefined ? String(flags['target-slug']) : undefined);
    if (slugVal) {
      params.set('target_slug', slugVal.trim());
    }
    const limit = parseNonNegIntFlag(flags.limit, 'limit', { min: 1, max: 200 });
    if (limit !== undefined) params.set('limit', String(limit));
    const offset = parseNonNegIntFlag(flags.offset, 'offset', { min: 0 });
    if (offset !== undefined) params.set('offset', String(offset));

    const qs = params.toString();
    const data = await apiRequest(
      cfg,
      `/api/projects/${encodeURIComponent(projectId)}/knowledge/proposals${qs ? `?${qs}` : ''}`,
    );
    const proposals = Array.isArray(data?.proposals) ? data.proposals : [];
    printJson({
      ok: true,
      url: cfg.url,
      project_id: projectId,
      total: data?.total ?? proposals.length,
      limit: data?.limit ?? limit ?? 50,
      offset: data?.offset ?? offset ?? 0,
      proposals,
    });
  }

  if (command === 'knowledge-review') {
    const rawStdin = flags['json-stdin'] ? await readStdinText() : undefined;
    const basePayload =
      flags['json-stdin'] || flags.file
        ? readJsonInputFromFileOrStdin(flags, rawStdin)
        : {};
    if (!basePayload || typeof basePayload !== 'object' || Array.isArray(basePayload)) {
      fail('INVALID_JSON', 'Input JSON must be an object', {}, 2);
    }
    const payload = { ...basePayload };
    const proposalId = String(flags.id || flags['proposal-id'] || payload.proposal_id || '').trim();
    delete payload.proposal_id;
    const explicitProject = flags.project
      ? String(flags.project).trim()
      : payload.project_id
        ? String(payload.project_id).trim()
        : '';
    delete payload.project_id;

    if (!proposalId) {
      fail(
        'MISSING_PROPOSAL_ID',
        'Pass --id <PROPOSAL_ID> (or proposal_id in JSON input).',
        { example: 'node ticket-cli.mjs knowledge-review --id <PROPOSAL_ID> --decision approve --json' },
        2,
      );
    }

    if (flags.decision !== undefined) {
      payload.decision = String(flags.decision).trim().toLowerCase();
    }
    const noteVal = flags.note ?? flags['review-note'];
    if (noteVal !== undefined) {
      payload.review_note = String(noteVal);
    }
    if (flags.title !== undefined) payload.title = String(flags.title);
    if (flags['content-file'] !== undefined) {
      const contentPath = path.resolve(String(flags['content-file']));
      if (!fs.existsSync(contentPath)) {
        fail('FILE_NOT_FOUND', `Content file not found: ${contentPath}`, {}, 2);
      }
      payload.content = fs.readFileSync(contentPath, 'utf8');
    }
    if (flags.content !== undefined) payload.content = String(flags.content);
    if (flags.kind !== undefined) {
      const kind = String(flags.kind).trim().toLowerCase();
      if (!VALID_KNOWLEDGE_KINDS.has(kind)) {
        fail(
          'INVALID_KNOWLEDGE_KIND',
          `Invalid --kind "${flags.kind}". Use redline|topology|pitfall|decision|playbook|glossary.`,
          { example: 'node ticket-cli.mjs knowledge-review --help' },
          2,
        );
      }
      payload.kind = kind;
    }
    if (flags.category !== undefined) {
      const cat = String(flags.category).trim().toLowerCase();
      if (!VALID_KNOWLEDGE_CATEGORIES.has(cat)) {
        fail(
          'INVALID_KNOWLEDGE_CATEGORY',
          `Invalid --category "${flags.category}". Use architecture|requirements|repo_map|testing|redlines|other.`,
          { example: 'node ticket-cli.mjs knowledge-review --help' },
          2,
        );
      }
      payload.category = cat;
    }
    if (flags.priority !== undefined) {
      payload.priority = parsePriorityFlag(flags.priority);
    }
    if (flags['one-liner'] !== undefined) payload.one_liner = String(flags['one-liner']);
    if (flags.summary !== undefined) payload.summary = String(flags.summary);
    if (Array.isArray(flags.tag) && flags.tag.length > 0) payload.tags = flags.tag;
    if (
      (Array.isArray(flags.repo) && flags.repo.length > 0) ||
      (Array.isArray(flags.module) && flags.module.length > 0) ||
      (Array.isArray(flags.cap) && flags.cap.length > 0)
    ) {
      const prevApplies =
        payload.applies_to && typeof payload.applies_to === 'object' ? payload.applies_to : {};
      payload.applies_to = {
        ...prevApplies,
        ...(Array.isArray(flags.repo) && flags.repo.length > 0 ? { repos: flags.repo } : {}),
        ...(Array.isArray(flags.module) && flags.module.length > 0 ? { modules: flags.module } : {}),
        ...(Array.isArray(flags.cap) && flags.cap.length > 0 ? { capabilities: flags.cap } : {}),
      };
    }
    if (Array.isArray(flags['source-task-key']) && flags['source-task-key'].length > 0) {
      payload.source_task_keys = flags['source-task-key'];
    }
    if (flags['superseded-by'] !== undefined) {
      const sup = String(flags['superseded-by']).trim();
      payload.superseded_by = sup === '' || sup.toLowerCase() === 'null' ? null : sup;
    }

    if (!payload.decision || !VALID_KNOWLEDGE_DECISIONS.has(payload.decision)) {
      fail(
        'INVALID_DECISION',
        `--decision must be approve|reject, got "${payload.decision ?? ''}"`,
        { example: 'node ticket-cli.mjs knowledge-review --id <PROPOSAL_ID> --decision approve --json' },
        2,
      );
    }
    if (payload.decision === 'reject' && (!payload.review_note || !String(payload.review_note).trim())) {
      fail(
        'MISSING_REVIEW_NOTE',
        'Non-empty --note (review_note) is required when --decision is "reject".',
        { example: 'node ticket-cli.mjs knowledge-review --id <PROPOSAL_ID> --decision reject --note "Reason..." --json' },
        2,
      );
    }

    const apiPath = explicitProject
      ? `/api/projects/${encodeURIComponent(explicitProject)}/knowledge/proposals/${encodeURIComponent(proposalId)}/review`
      : `/api/knowledge/proposals/${encodeURIComponent(proposalId)}/review`;

    if (flags['dry-run']) {
      printJson({
        ok: true,
        dry_run: true,
        method: 'POST',
        endpoint: `${cfg.url}${apiPath}`,
        payload,
      });
    }

    const reviewed = await apiRequest(cfg, apiPath, { method: 'POST', body: payload });
    printJson({
      ok: true,
      url: cfg.url,
      ...reviewed,
    });
  }

  fail(
    'UNKNOWN_COMMAND',
    `Unknown command "${command}". Run with --help for usage.`,
    { example: 'node ticket-cli.mjs --help' },
    2,
  );
}

main().catch((err) => {
  fail('UNEXPECTED_ERROR', err instanceof Error ? err.message : String(err), {}, 1);
});
