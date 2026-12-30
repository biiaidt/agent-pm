#!/usr/bin/env node
/**
 * Zero-dependency 0-Token project conversation archive & search CLI for AgentPM (APM-46).
 *
 * Talks directly to /api/projects/:id/conversations/* over HTTP/JSON (never MCP),
 * maintains a local `processed_cursor` for resumable incremental ingestion without
 * duplicate uploads, supports `--dry-run` preview, and emits compact text or `--json` output.
 *
 * Requires Node.js >= 20 (native fetch). Zero external dependencies.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_URL = 'http://127.0.0.1:3200';
const DEFAULT_CURSOR_FILE = path.join(os.homedir(), '.agent-pm', 'archive-chat-cursors.json');
const VALID_SOURCES = new Set(['group', 'home', 'manual']);
const VALID_CATEGORIES = new Set([
  'requirement',
  'bug',
  'decision',
  'question',
  'ops',
  'discussion',
]);
const VALID_STATUSES = new Set(['open', 'ticketed', 'resolved', 'parked']);
const MAX_RECENT_IDS = 500;
const MAX_BATCH_SIZE = 500;

function printHelp() {
  console.log(`Usage: node archive-chat.mjs <command> [args] [options]

Zero-dependency 0-Token project conversation archive & search CLI (HTTP/JSON).

Commands:
  ingest                 Batch-ingest JSON/JSONL messages with idempotency & processed_cursor
  search [query...]      Hybrid FTS5 trigram + CJK short-word search (summaries & snippets only)
  status                 Show project conversation archive counts & local processed_cursor state

Common Options:
  -p, --project <ID>     Target project_id (or env AGENT_PM_PROJECT_ID / .local/agent-pm.json)
  --url <URL>            Override AgentPM base URL (or env AGENT_PM_URL)
  --token <TOKEN>        Override Bearer token (or env AGENT_PM_TOKEN)
  --mcp-config <PATH>    Explicit MCP config path for auto credential resolution
  --cursor-file <PATH>   Local processed_cursor state file (default: ~/.agent-pm/archive-chat-cursors.json)
  --json                 Output compact machine-readable JSON
  -h, --help             Show this help

Ingest Options:
  -i, --input <PATH|->   Input JSON or JSONL file path, or "-" for stdin
  --source <SRC>         Default source when omitted in message: group | home | manual (default: manual)
  --thread <KEY>         Default thread_key when omitted in message
  --cursor-key <KEY>     Custom cursor slot key (default: <project>:<source>:<input>)
  --batch-size <N>       Messages per HTTP batch, 1..500 (default: 100)
  --dry-run              Preview cursor skip & messages to upload without writing server or cursor
  --reset-cursor         Ignore existing processed_cursor and process from beginning
  --no-cursor            Do not read or update processed_cursor

Search Options:
  --category <CAT>       requirement | bug | decision | question | ops | discussion
  --status <STATUS>      open | ticketed | resolved | parked
  --source <SRC>         group | home | manual
  --since <ISO>          Filter lower timestamp bound
  --until <ISO>          Filter upper timestamp bound
  --limit <N>            Max topic hits (default: 20)

Examples:
  node archive-chat.mjs ingest -p agentpm -i ./chat.jsonl --source group --dry-run
  node archive-chat.mjs ingest -p agentpm -i ./chat.jsonl --source group
  node archive-chat.mjs search -p agentpm "黑框" --category bug --json
  node archive-chat.mjs status -p agentpm`);
}

function expandHome(rawPath) {
  if (!rawPath) return '';
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/')) return path.join(os.homedir(), rawPath.slice(2));
  return path.resolve(rawPath);
}

function parseArgs(argv) {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    return { command: 'help', help: true };
  }

  const command = argv[0];
  const opts = {
    command,
    positionals: [],
    project: '',
    input: '',
    source: '',
    thread: '',
    category: '',
    status: '',
    since: '',
    until: '',
    limit: undefined,
    batchSize: 100,
    cursorFile: '',
    cursorKey: '',
    dryRun: false,
    resetCursor: false,
    noCursor: false,
    urlOverride: '',
    tokenOverride: '',
    mcpConfigPath: '',
    json: false,
    help: false,
  };

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--reset-cursor') {
      opts.resetCursor = true;
    } else if (arg === '--no-cursor') {
      opts.noCursor = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if ((arg === '-p' || arg === '--project') && argv[i + 1]) {
      opts.project = argv[++i];
    } else if ((arg === '-i' || arg === '--input') && argv[i + 1]) {
      opts.input = argv[++i];
    } else if (arg === '--source' && argv[i + 1]) {
      opts.source = argv[++i];
    } else if (arg === '--thread' && argv[i + 1]) {
      opts.thread = argv[++i];
    } else if (arg === '--category' && argv[i + 1]) {
      opts.category = argv[++i];
    } else if (arg === '--status' && argv[i + 1]) {
      opts.status = argv[++i];
    } else if (arg === '--since' && argv[i + 1]) {
      opts.since = argv[++i];
    } else if (arg === '--until' && argv[i + 1]) {
      opts.until = argv[++i];
    } else if (arg === '--limit' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 200) {
        console.error('[archive-chat] --limit must be an integer between 1 and 200.');
        process.exit(2);
      }
      opts.limit = n;
    } else if (arg === '--batch-size' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > MAX_BATCH_SIZE) {
        console.error(`[archive-chat] --batch-size must be an integer between 1 and ${MAX_BATCH_SIZE}.`);
        process.exit(2);
      }
      opts.batchSize = n;
    } else if (arg === '--cursor-file' && argv[i + 1]) {
      opts.cursorFile = argv[++i];
    } else if (arg === '--cursor-key' && argv[i + 1]) {
      opts.cursorKey = argv[++i];
    } else if (arg === '--url' && argv[i + 1]) {
      opts.urlOverride = argv[++i];
    } else if (arg === '--token' && argv[i + 1]) {
      opts.tokenOverride = argv[++i];
    } else if (arg === '--mcp-config' && argv[i + 1]) {
      opts.mcpConfigPath = argv[++i];
    } else if (arg.startsWith('-') && arg !== '-') {
      console.error(`[archive-chat] Unknown or incomplete option: ${arg}`);
      process.exit(2);
    } else {
      opts.positionals.push(arg);
    }
  }

  return opts;
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function stripMcpSuffix(rawUrl) {
  return String(rawUrl || '').trim().replace(/\/+$/, '').replace(/\/mcp$/i, '');
}

function extractBearer(authHeader) {
  const m = /^\s*Bearer\s+(\S+)\s*$/i.exec(String(authHeader || ''));
  return m ? m[1] : '';
}

/**
 * Resolves AgentPM URL, minimal-privilege Bearer token (prefers worker since ingest/search/status
 * all work with worker role), and optional default project_id. Never prints tokens.
 */
function resolveConfig(opts) {
  let defaultProject = opts.project || process.env.AGENT_PM_PROJECT_ID || '';
  const localProjectCfg = readJsonSafe(path.resolve(process.cwd(), '.local', 'agent-pm.json'));
  if (!defaultProject && localProjectCfg?.project_id) {
    defaultProject = String(localProjectCfg.project_id).trim();
  }

  // 1. Explicit CLI flag
  if (opts.tokenOverride) {
    return {
      baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || DEFAULT_URL),
      token: opts.tokenOverride.trim(),
      projectId: defaultProject,
      source: 'flag',
    };
  }

  // 2. Environment variables
  const envToken = String(
    process.env.AGENT_PM_TOKEN ||
      process.env.AGENT_PM_WORKER_TOKEN ||
      process.env.AGENT_PM_ORCHESTRATOR_TOKEN ||
      '',
  ).trim();
  if (envToken) {
    return {
      baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || DEFAULT_URL),
      token: envToken,
      projectId: defaultProject,
      source: 'env',
    };
  }

  // 3. Local JSON config files
  const localCandidates = [
    path.resolve(process.cwd(), '.local', 'agent-pm.json'),
    path.join(os.homedir(), '.agent-pm', 'worker.json'),
    path.join(os.homedir(), '.agent-pm', 'ticket.json'),
  ];
  for (const p of localCandidates) {
    const cfg = readJsonSafe(p);
    const tok = String(cfg?.worker_token || cfg?.token || '').trim();
    if (tok) {
      return {
        baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || cfg?.url || DEFAULT_URL),
        token: tok,
        projectId: defaultProject || String(cfg?.project_id || '').trim(),
        source: 'local_json',
      };
    }
  }

  // 4. Local MCP config JSON (prefer minimal-privilege agent-pm-worker)
  const mcpCandidates = opts.mcpConfigPath
    ? [expandHome(opts.mcpConfigPath)]
    : [
        path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'),
        path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json'),
        path.join(os.homedir(), '.gemini', 'mcp_config.json'),
      ];
  for (const p of mcpCandidates) {
    const cfg = readJsonSafe(p);
    if (!cfg?.mcpServers || typeof cfg.mcpServers !== 'object') continue;
    for (const serverName of ['agent-pm-worker', 'agent-pm-orchestrator']) {
      const entry = cfg.mcpServers[serverName];
      if (!entry || typeof entry !== 'object') continue;
      const rawUrl = entry.serverUrl || entry.url || '';
      const headers = entry.headers || {};
      const authVal = headers.Authorization || headers.authorization || '';
      const tok = extractBearer(authVal);
      if (tok) {
        return {
          baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || rawUrl || DEFAULT_URL),
          token: tok,
          projectId: defaultProject,
          source: `mcp:${serverName}`,
        };
      }
    }
  }

  return null;
}

function getCursorFilePath(opts) {
  return opts.cursorFile ? expandHome(opts.cursorFile) : DEFAULT_CURSOR_FILE;
}

function readCursorStore(cursorFilePath) {
  const parsed = readJsonSafe(cursorFilePath);
  if (parsed && parsed.cursors && typeof parsed.cursors === 'object') {
    return { version: 1, cursors: { ...parsed.cursors } };
  }
  return { version: 1, cursors: {} };
}

function writeCursorStore(cursorFilePath, store) {
  fs.mkdirSync(path.dirname(cursorFilePath), { recursive: true });
  fs.writeFileSync(cursorFilePath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
}

function loadRawInputText(inputPath) {
  if (!inputPath) {
    console.error('[archive-chat] ingest requires --input <PATH|->. See --help.');
    process.exit(2);
  }
  if (inputPath === '-') {
    return fs.readFileSync(0, 'utf8');
  }
  const abs = expandHome(inputPath);
  if (!fs.existsSync(abs)) {
    console.error(`[archive-chat] Input file not found: ${abs}`);
    process.exit(2);
  }
  return fs.readFileSync(abs, 'utf8');
}

function parseInputMessages(rawText, defaults) {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  let rawItems = [];
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        rawItems = parsed;
      } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.messages)) {
        rawItems = parsed.messages;
      } else if (parsed && typeof parsed === 'object') {
        rawItems = [parsed];
      }
    } catch {
      // Fallback to JSONL parsing
      rawItems = parseJsonLines(trimmed);
    }
  } else {
    rawItems = parseJsonLines(trimmed);
  }

  const normalized = [];
  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    if (!item || typeof item !== 'object') {
      console.error(`[archive-chat] Invalid message object at index ${i}.`);
      process.exit(2);
    }
    const externalMsgId = String(item.external_msg_id || item.id || '').trim();
    const sender = String(item.sender || item.author || item.from || '').trim();
    const content = String(item.content ?? item.text ?? '').trim();
    const source = String(item.source || defaults.source || 'manual').trim();
    const threadKey =
      item.thread_key !== undefined
        ? String(item.thread_key).trim()
        : defaults.thread || undefined;
    const sentAt = item.sent_at ? String(item.sent_at).trim() : undefined;

    if (!externalMsgId || !sender || !content) {
      console.error(
        `[archive-chat] Message at index ${i} missing required field(s) (external_msg_id, sender, content).`,
      );
      process.exit(2);
    }
    if (!VALID_SOURCES.has(source)) {
      console.error(`[archive-chat] Invalid source "${source}" at index ${i}. Expected group|home|manual.`);
      process.exit(2);
    }

    normalized.push({
      external_msg_id: externalMsgId,
      source,
      ...(threadKey !== undefined ? { thread_key: threadKey } : {}),
      sender,
      content,
      ...(sentAt ? { sent_at: sentAt } : {}),
      ...(item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata)
        ? { metadata: item.metadata }
        : {}),
    });
  }

  return normalized;
}

function parseJsonLines(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch (err) {
      console.error(
        `[archive-chat] Invalid JSONL at line ${idx + 1}: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exit(2);
    }
  }
  return out;
}

/**
 * Slices messages using local `processed_cursor`:
 * 1. If `processed_cursor` exists in the input stream, skip everything up to & including that item.
 * 2. Also skip any item whose `external_msg_id` is in `recent_ids` (handles rotated files).
 */
function applyProcessedCursor(messages, cursorEntry) {
  if (!cursorEntry) {
    return { pending: messages, cursorSkippedCount: 0, matchedCursor: false };
  }

  let startIndex = 0;
  let matchedCursor = false;
  if (cursorEntry.processed_cursor) {
    const idx = messages.findIndex((m) => m.external_msg_id === cursorEntry.processed_cursor);
    if (idx !== -1) {
      startIndex = idx + 1;
      matchedCursor = true;
    }
  }

  const recentSet = new Set(Array.isArray(cursorEntry.recent_ids) ? cursorEntry.recent_ids : []);
  const pending = [];
  let cursorSkippedCount = startIndex;

  for (let i = startIndex; i < messages.length; i++) {
    const m = messages[i];
    if (recentSet.has(m.external_msg_id)) {
      cursorSkippedCount += 1;
      continue;
    }
    pending.push(m);
  }

  return { pending, cursorSkippedCount, matchedCursor };
}

async function apiRequest(cfg, apiPath, { method = 'GET', body } = {}) {
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${cfg.token}`,
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res;
  try {
    res = await fetch(`${cfg.baseUrl}${apiPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: 'NETWORK_ERROR',
      message: `Cannot reach AgentPM at ${cfg.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      data: null,
    };
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 300) };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: String(data?.error || `HTTP_${res.status}`),
      message: String(data?.message || `HTTP ${res.status}`),
      data,
    };
  }

  return { ok: true, status: res.status, data };
}

function requireProjectAndCreds(opts, { allowDryRunWithoutCreds = false } = {}) {
  const cfg = resolveConfig(opts);
  if (!cfg) {
    if (allowDryRunWithoutCreds) {
      const projectId = opts.project || process.env.AGENT_PM_PROJECT_ID || '';
      if (!projectId) {
        console.error('[archive-chat] Missing --project <ID> (or AGENT_PM_PROJECT_ID).');
        process.exit(2);
      }
      return { baseUrl: DEFAULT_URL, token: '', projectId, source: 'dry-run' };
    }
    console.error(
      '[archive-chat] Missing AgentPM credentials (pass --token, set AGENT_PM_TOKEN, or configure .local/agent-pm.json / MCP config).',
    );
    process.exit(2);
  }
  if (!cfg.projectId) {
    console.error('[archive-chat] Missing --project <ID> (or AGENT_PM_PROJECT_ID / .local/agent-pm.json project_id).');
    process.exit(2);
  }
  return cfg;
}

async function cmdIngest(opts) {
  const cfg = requireProjectAndCreds(opts, { allowDryRunWithoutCreds: opts.dryRun });
  if (opts.source && !VALID_SOURCES.has(opts.source)) {
    console.error(`[archive-chat] Invalid --source "${opts.source}". Expected group|home|manual.`);
    process.exit(2);
  }

  const inputPath = opts.input || opts.positionals[0] || '';
  const rawText = loadRawInputText(inputPath);
  const messages = parseInputMessages(rawText, {
    source: opts.source || 'manual',
    thread: opts.thread || '',
  });

  const cursorFilePath = getCursorFilePath(opts);
  const inputLabel = inputPath === '-' ? 'stdin' : path.basename(expandHome(inputPath));
  const cursorKey =
    opts.cursorKey || `${cfg.projectId}:${opts.source || 'auto'}:${inputLabel}`;

  const cursorStore = opts.noCursor ? { version: 1, cursors: {} } : readCursorStore(cursorFilePath);
  const existingCursor =
    opts.noCursor || opts.resetCursor ? null : cursorStore.cursors[cursorKey] || null;

  const { pending, cursorSkippedCount, matchedCursor } = applyProcessedCursor(
    messages,
    existingCursor,
  );

  if (opts.dryRun) {
    const nextCursor =
      pending.length > 0
        ? pending[pending.length - 1].external_msg_id
        : existingCursor?.processed_cursor || null;
    const summary = {
      ok: true,
      dry_run: true,
      project_id: cfg.projectId,
      cursor_key: cursorKey,
      previous_cursor: existingCursor?.processed_cursor || null,
      matched_cursor: matchedCursor,
      total_input: messages.length,
      cursor_skipped: cursorSkippedCount,
      would_ingest: pending.length,
      next_processed_cursor: nextCursor,
      sample_external_ids: pending.slice(0, 10).map((m) => m.external_msg_id),
    };
    if (opts.json) {
      console.log(JSON.stringify(summary));
    } else {
      console.log(
        `[DRY-RUN] project=${cfg.projectId} total=${summary.total_input} cursor_skipped=${summary.cursor_skipped} would_ingest=${summary.would_ingest} next_cursor=${summary.next_processed_cursor ?? '-'}`,
      );
    }
    return;
  }

  let totalInserted = 0;
  let totalServerSkipped = 0;
  let batches = 0;
  let currentCursor = existingCursor?.processed_cursor || null;
  let recentIds = Array.isArray(existingCursor?.recent_ids) ? [...existingCursor.recent_ids] : [];
  let totalProcessedBefore = Number(existingCursor?.processed_count || 0);

  for (let offset = 0; offset < pending.length; offset += opts.batchSize) {
    const slice = pending.slice(offset, offset + opts.batchSize);
    batches += 1;
    const res = await apiRequest(
      cfg,
      `/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/messages`,
      {
        method: 'POST',
        body: { messages: slice },
      },
    );

    if (!res.ok) {
      const errOut = {
        ok: false,
        project_id: cfg.projectId,
        batch: batches,
        error: res.error,
        status: res.status,
        message: res.message,
        processed_cursor: currentCursor,
      };
      if (opts.json) {
        console.log(JSON.stringify(errOut));
      } else {
        console.error(`[archive-chat] Batch #${batches} failed (${res.error}): ${res.message}`);
      }
      process.exit(res.status === 0 ? 3 : 1);
    }

    totalInserted += Number(res.data?.inserted_count ?? 0);
    totalServerSkipped += Number(res.data?.skipped_count ?? 0);

    const lastMsg = slice[slice.length - 1];
    currentCursor = lastMsg.external_msg_id;
    for (const m of slice) {
      recentIds.push(m.external_msg_id);
    }
    if (recentIds.length > MAX_RECENT_IDS) {
      recentIds = recentIds.slice(recentIds.length - MAX_RECENT_IDS);
    }

    if (!opts.noCursor) {
      cursorStore.cursors[cursorKey] = {
        project_id: cfg.projectId,
        cursor_key: cursorKey,
        processed_cursor: currentCursor,
        last_sent_at: lastMsg.sent_at || new Date().toISOString(),
        processed_count: totalProcessedBefore + offset + slice.length,
        recent_ids: recentIds,
        updated_at: new Date().toISOString(),
      };
      writeCursorStore(cursorFilePath, cursorStore);
    }
  }

  const result = {
    ok: true,
    dry_run: false,
    project_id: cfg.projectId,
    cursor_key: cursorKey,
    total_input: messages.length,
    cursor_skipped: cursorSkippedCount,
    uploaded: pending.length,
    inserted_count: totalInserted,
    server_skipped_count: totalServerSkipped,
    batches,
    processed_cursor: currentCursor,
  };

  if (opts.json) {
    console.log(JSON.stringify(result));
  } else {
    console.log(
      `INGEST project=${result.project_id} input=${result.total_input} cursor_skipped=${result.cursor_skipped} inserted=${result.inserted_count} server_skipped=${result.server_skipped_count} cursor=${result.processed_cursor ?? '-'}`,
    );
  }
}

async function cmdSearch(opts) {
  const cfg = requireProjectAndCreds(opts);
  if (opts.category && !VALID_CATEGORIES.has(opts.category)) {
    console.error(`[archive-chat] Invalid --category "${opts.category}".`);
    process.exit(2);
  }
  if (opts.status && !VALID_STATUSES.has(opts.status)) {
    console.error(`[archive-chat] Invalid --status "${opts.status}".`);
    process.exit(2);
  }
  if (opts.source && !VALID_SOURCES.has(opts.source)) {
    console.error(`[archive-chat] Invalid --source "${opts.source}".`);
    process.exit(2);
  }

  const query = opts.positionals.join(' ').trim();
  const qs = new URLSearchParams();
  if (query) qs.set('q', query);
  if (opts.category) qs.set('category', opts.category);
  if (opts.status) qs.set('status', opts.status);
  if (opts.source) qs.set('source', opts.source);
  if (opts.since) qs.set('since', opts.since);
  if (opts.until) qs.set('until', opts.until);
  qs.set('limit', String(opts.limit ?? 20));

  const res = await apiRequest(
    cfg,
    `/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/search?${qs.toString()}`,
  );
  if (!res.ok) {
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: res.error, status: res.status, message: res.message }));
    } else {
      console.error(`[archive-chat] ${res.error}: ${res.message}`);
    }
    process.exit(res.status === 0 ? 3 : 1);
  }

  if (opts.json) {
    console.log(JSON.stringify({ ok: true, ...res.data }));
    return;
  }

  const topics = Array.isArray(res.data?.topics) ? res.data.topics : [];
  const hits = Array.isArray(res.data?.message_hits) ? res.data.message_hits : [];
  console.log(
    `SEARCH project=${cfg.projectId} query="${query}" topics=${topics.length}/${res.data?.total_topics ?? topics.length} msg_hits=${hits.length}`,
  );
  for (const t of topics) {
    const keys = Array.isArray(t.linked_task_keys) && t.linked_task_keys.length > 0
      ? ` [${t.linked_task_keys.join(',')}]`
      : '';
    console.log(
      `  [TOPIC] ${t.id.slice(0, 8)} (${t.category}/${t.status}/v${t.version}, msgs=${t.message_count})${keys} ${t.title}`,
    );
    const preview = t.snippet || t.summary_preview;
    if (preview) {
      console.log(`          ${preview}`);
    }
  }
  for (const m of hits.slice(0, 5)) {
    console.log(
      `  [MSG]   ${m.external_msg_id} (${m.source}/${m.sender} @ ${m.sent_at}) ${m.snippet}`,
    );
  }
}

async function cmdStatus(opts) {
  const cfg = requireProjectAndCreds(opts);
  const res = await apiRequest(
    cfg,
    `/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/status`,
  );
  if (!res.ok) {
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: res.error, status: res.status, message: res.message }));
    } else {
      console.error(`[archive-chat] ${res.error}: ${res.message}`);
    }
    process.exit(res.status === 0 ? 3 : 1);
  }

  const cursorFilePath = getCursorFilePath(opts);
  const store = readCursorStore(cursorFilePath);
  const projectCursors = Object.values(store.cursors).filter(
    (entry) => entry && entry.project_id === cfg.projectId,
  );

  if (opts.json) {
    console.log(
      JSON.stringify({
        ok: true,
        ...res.data,
        cursor_file: cursorFilePath,
        local_cursors: projectCursors.map((c) => ({
          cursor_key: c.cursor_key,
          processed_cursor: c.processed_cursor,
          processed_count: c.processed_count,
          updated_at: c.updated_at,
        })),
      }),
    );
    return;
  }

  const d = res.data;
  console.log(`PROJECT:  ${d.project_id}`);
  console.log(
    `MESSAGES: total=${d.total_messages} unlinked=${d.unlinked_messages} (group=${d.messages_by_source?.group ?? 0}, home=${d.messages_by_source?.home ?? 0}, manual=${d.messages_by_source?.manual ?? 0})`,
  );
  console.log(
    `TOPICS:   total=${d.total_topics} (open=${d.topics_by_status?.open ?? 0}, ticketed=${d.topics_by_status?.ticketed ?? 0}, resolved=${d.topics_by_status?.resolved ?? 0}, parked=${d.topics_by_status?.parked ?? 0})`,
  );
  console.log(
    `LATEST:   ${d.latest_external_msg_id ?? '-'} @ ${d.latest_message_sent_at ?? '-'}`,
  );
  if (projectCursors.length > 0) {
    console.log(`CURSORS (${cursorFilePath}):`);
    for (const c of projectCursors) {
      console.log(
        `  ${c.cursor_key} -> processed_cursor=${c.processed_cursor} (count=${c.processed_count})`,
      );
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.command === 'help') {
    printHelp();
    process.exit(0);
  }

  switch (opts.command) {
    case 'ingest':
      await cmdIngest(opts);
      break;
    case 'search':
      await cmdSearch(opts);
      break;
    case 'status':
      await cmdStatus(opts);
      break;
    default:
      console.error(`[archive-chat] Unknown command "${opts.command}". Expected ingest | search | status.`);
      process.exit(2);
  }
}

main().catch((err) => {
  console.error(`[archive-chat] Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
