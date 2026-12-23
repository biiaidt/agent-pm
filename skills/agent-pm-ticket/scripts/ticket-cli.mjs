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

function printJson(data, code = 0) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  process.exit(code);
}

function fail(error, message, extra = {}, code = 1) {
  printJson({ ok: false, error, message, ...extra }, code);
}

function parseArgs(argv) {
  const command = argv[0];
  const flags = {};
  const multi = new Set(['ac', 'cap', 'repo', 'blocked-by', 'related-to', 'linked-task']);
  const boolFlags = new Set(['json-stdin', 'help', 'all-projects']);

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      fail('INVALID_ARGUMENT', `Unexpected positional argument: ${arg}`, {}, 2);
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
      } else {
        if (i + 1 >= argv.length) {
          fail('MISSING_VALUE', `Flag --${key} requires a value`, {}, 2);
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

  return { command, flags };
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

function printUsage() {
  process.stdout.write(`agent-pm ticket-cli.mjs (zero-dependency cross-agent CLI)

Usage:
  node ticket-cli.mjs health [--url URL] [--config FILE]
  node ticket-cli.mjs projects [--url URL] [--config FILE]
  node ticket-cli.mjs status [--project ID]
  node ticket-cli.mjs list [--project ID] [--status S] [--human-verification V] [--type T] [--reporter STR] [--search Q]
  node ticket-cli.mjs get --key TASK_KEY
  node ticket-cli.mjs create [--project ID] --title STR [--desc STR] [--type feature|improvement|bug|chore]
                             [--priority 0..3|P0..P3] [--status ready|draft|blocked] [--auto-dispatch true|false]
                             [--ac STR]... [--cap STR]... [--repo STR]... [--blocked-by KEY]... [--related-to KEY]...
                             [--source-submission-id ID] [--reporter-name STR] [--json-stdin]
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

Env / Config priority:
  AGENT_PM_URL / AGENT_PM_TOKEN / AGENT_PM_DEFAULT_PROJECT
  ~/.agent-pm/ticket.json -> ./.local/agent-pm.json
`);
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (!command || command === 'help' || command === '--help' || command === '-h' || flags.help) {
    printUsage();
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
    const snap = await apiRequest(cfg, `/api/projects/${encodeURIComponent(projectId)}/snapshot`);
    printJson({
      ok: true,
      url: cfg.url,
      project: {
        id: snap.project?.id,
        key_prefix: snap.project?.key_prefix,
        name: snap.project?.name,
      },
      generated_at: snap.generated_at,
      capacity: snap.capacity,
      counts: snap.counts,
      pending_submissions_count: snap.pending_submissions_count ?? 0,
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

  fail('UNKNOWN_COMMAND', `Unknown command "${command}". Run with --help for usage.`, {}, 2);
}

main().catch((err) => {
  fail('UNEXPECTED_ERROR', err instanceof Error ? err.message : String(err), {}, 1);
});
