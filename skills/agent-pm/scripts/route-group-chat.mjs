#!/usr/bin/env node
/**
 * Zero-dependency 0-Token group-chat split & independent conversation routing CLI (APM-48).
 *
 * Talks directly to /api/projects/:id/conversations/* over HTTP/JSON (never MCP),
 * enforces source="group" whitelist, idempotently locks routes per
 * (project_id, source_group_id, source_message_id, topic_id), dispatches pure excerpts
 * to <project>-main via `orca orchestration send --chat <id|new>`, auto-retries once
 * on cold-start failure, auto-rebuilds closed chats using concise `topic.summary`,
 * and writes every delivery outcome (or failure reason) back to AgentPM.
 *
 * Requires Node.js >= 20 (native fetch). Zero external dependencies.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_URL = 'http://127.0.0.1:3200';
const VALID_BINDING_ACTIONS = new Set(['get', 'bind', 'rebind', 'unbind', 'close', 'mark_failed']);
const VALID_ORCA_TYPES = new Set(['handoff', 'question']);
const CLOSED_CHAT_ERROR_RE =
  /\b(chat|conversation|session)\b.{0,40}\b(closed|not found|deleted|archived|gone|invalid|unknown|missing)\b|\b(unknown|missing|closed)\s+(chat|conversation)\b|CHAT_CLOSED|CHAT_NOT_FOUND/i;

function printHelp(subcommand = '') {
  if (subcommand === 'route') {
    console.log(`Usage: node route-group-chat.mjs route [options]

Plan and execute group-chat split routing to <project>-main independent Orca chats.

Options:
  -p, --project <ID>      Target project_id (or env AGENT_PM_PROJECT_ID / .local/agent-pm.json)
  -i, --input <PATH|->    Split JSON file path, or "-" for stdin
  --stdin                 Read split JSON payload from stdin (alias for -i -)
  --payload <JSON>        Inline split JSON string
  --source <SRC>          Source override (MUST be "group"; home/manual are rejected)
  --group-id <ID>         Default source_group_id when omitted in payload
  --message-id <ID>       Default source_message_id when omitted in payload
  --sender <NAME>         Default sender when omitted in payload
  --target-bot <BOT>      Override default <project>-main target bot
  --orca-type <TYPE>      Orca send --type: handoff | question (default: handoff)
  --orca-bin <PATH>       Override orca binary or JS mock script (or env ORCA_BIN)
  --orca-from <HANDLE>    Optional --from handle forwarded to orca orchestration send
  --retry-delay-ms <N>    Delay before 1 automatic cold-start retry (default: 300)
  --timeout-ms <N>        Per-send Orca CLI timeout in ms (default: 30000)
  --retry-failed          Allow re-planning a previously failed route log
  --allow-additional      Allow adding another topic to an already routed message_id
  --dry-run               Preview routing plan without DB writes or Orca sends
  --url <URL>             Override AgentPM base URL (or env AGENT_PM_URL)
  --token <TOKEN>         Override Bearer token (or env AGENT_PM_TOKEN)
  --mcp-config <PATH>     Explicit MCP config path for auto credential resolution
  --json                  Emit compact machine-readable JSON on stdout
  -h, --help              Show this help

Examples:
  node route-group-chat.mjs route -p agentpm -i ./split.json --dry-run --json
  cat ./split.json | node route-group-chat.mjs route -p agentpm --stdin --json
  node route-group-chat.mjs route -p agentpm -i ./split.json --orca-bin ./mock-orca.mjs --json`);
    return;
  }

  if (subcommand === 'binding') {
    console.log(`Usage: node route-group-chat.mjs binding [options]

Inspect or manage a conversation topic independent Orca chat binding.

Options:
  -p, --project <ID>      Target project_id
  --topic-id <ID>         Target conversation topic ID (required)
  --action <ACT>          get | bind | rebind | unbind | close | mark_failed (default: get)
  --chat-id <ID>          Orca chat ID (required for bind/rebind)
  --target-bot <BOT>      Target bot name (defaults to <project>-main)
  --chat-title <TITLE>    Independent chat title
  --group-id <ID>         Source group ID
  --reason <TEXT>         Audit note / reason
  --url / --token / --mcp-config / --json / -h

Examples:
  node route-group-chat.mjs binding -p agentpm --topic-id <ID> --action get --json
  node route-group-chat.mjs binding -p agentpm --topic-id <ID> --action close --reason "archived" --json`);
    return;
  }

  if (subcommand === 'logs') {
    console.log(`Usage: node route-group-chat.mjs logs [options]

List paginated group-chat routing logs for a project.

Options:
  -p, --project <ID>      Target project_id
  --topic-id <ID>         Filter by topic_id
  --group-id <ID>         Filter by source_group_id
  --message-id <ID>       Filter by source_message_id
  --scenario <SCEN>       single_topic_new | multi_topic_split | resume_active | rebuild_closed | light_interaction_skip
  --status <STATUS>       planned | dispatched | sent | skipped | failed
  --target-bot <BOT>      Filter by target_bot
  --limit <N>             Page size, 1..200 (default: 50)
  --offset <N>            Offset (default: 0)
  --url / --token / --mcp-config / --json / -h

Examples:
  node route-group-chat.mjs logs -p agentpm --status failed --json
  node route-group-chat.mjs logs -p agentpm --topic-id <ID> --limit 20`);
    return;
  }

  console.log(`Usage: node route-group-chat.mjs <command> [options]

Zero-dependency 0-Token group-chat split & independent conversation routing CLI (APM-48).

Commands:
  route      Plan & dispatch group-chat split items to <project>-main via Orca
  binding    Inspect or update a topic independent Orca chat binding
  logs       Query paginated conversation route delivery logs

Run "node route-group-chat.mjs <command> --help" for subcommand options and examples.

Examples:
  node route-group-chat.mjs route -p agentpm -i ./split.json --dry-run --json
  node route-group-chat.mjs route -p agentpm -i ./split.json --json
  node route-group-chat.mjs binding -p agentpm --topic-id <ID> --action get --json
  node route-group-chat.mjs logs -p agentpm --limit 20 --json`);
}

function expandHome(rawPath) {
  if (!rawPath) return '';
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/')) return path.join(os.homedir(), rawPath.slice(2));
  return path.resolve(rawPath);
}

function parseIntFlag(flag, raw, min, max) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    console.error(`[route-group-chat] ${flag} must be an integer between ${min} and ${max}.`);
    process.exit(2);
  }
  return n;
}

function parseArgs(argv) {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    return { command: 'help', subHelp: argv[1] || '', help: true };
  }

  const command = argv[0];
  const opts = {
    command,
    project: '',
    input: '',
    payload: '',
    source: '',
    groupId: '',
    messageId: '',
    sender: '',
    targetBot: '',
    topicId: '',
    action: 'get',
    chatId: '',
    chatTitle: '',
    reason: '',
    scenario: '',
    status: '',
    limit: undefined,
    offset: undefined,
    orcaType: 'handoff',
    orcaBin: '',
    orcaFrom: '',
    retryDelayMs: 300,
    timeoutMs: 30_000,
    retryFailed: false,
    allowAdditional: false,
    dryRun: false,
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
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--stdin') {
      opts.input = '-';
    } else if (arg === '--retry-failed') {
      opts.retryFailed = true;
    } else if (arg === '--allow-additional') {
      opts.allowAdditional = true;
    } else if ((arg === '-p' || arg === '--project') && argv[i + 1]) {
      opts.project = argv[++i];
    } else if ((arg === '-i' || arg === '--input') && argv[i + 1]) {
      opts.input = argv[++i];
    } else if (arg === '--payload' && argv[i + 1]) {
      opts.payload = argv[++i];
    } else if (arg === '--source' && argv[i + 1]) {
      opts.source = argv[++i];
    } else if (arg === '--group-id' && argv[i + 1]) {
      opts.groupId = argv[++i];
    } else if (arg === '--message-id' && argv[i + 1]) {
      opts.messageId = argv[++i];
    } else if (arg === '--sender' && argv[i + 1]) {
      opts.sender = argv[++i];
    } else if (arg === '--target-bot' && argv[i + 1]) {
      opts.targetBot = argv[++i];
    } else if (arg === '--topic-id' && argv[i + 1]) {
      opts.topicId = argv[++i];
    } else if (arg === '--action' && argv[i + 1]) {
      opts.action = argv[++i];
    } else if (arg === '--chat-id' && argv[i + 1]) {
      opts.chatId = argv[++i];
    } else if (arg === '--chat-title' && argv[i + 1]) {
      opts.chatTitle = argv[++i];
    } else if (arg === '--reason' && argv[i + 1]) {
      opts.reason = argv[++i];
    } else if (arg === '--scenario' && argv[i + 1]) {
      opts.scenario = argv[++i];
    } else if (arg === '--status' && argv[i + 1]) {
      opts.status = argv[++i];
    } else if (arg === '--limit' && argv[i + 1]) {
      opts.limit = parseIntFlag('--limit', argv[++i], 1, 200);
    } else if (arg === '--offset' && argv[i + 1]) {
      opts.offset = parseIntFlag('--offset', argv[++i], 0, 1_000_000);
    } else if (arg === '--orca-type' && argv[i + 1]) {
      opts.orcaType = argv[++i];
    } else if (arg === '--orca-bin' && argv[i + 1]) {
      opts.orcaBin = argv[++i];
    } else if (arg === '--orca-from' && argv[i + 1]) {
      opts.orcaFrom = argv[++i];
    } else if (arg === '--retry-delay-ms' && argv[i + 1]) {
      opts.retryDelayMs = parseIntFlag('--retry-delay-ms', argv[++i], 0, 30_000);
    } else if (arg === '--timeout-ms' && argv[i + 1]) {
      opts.timeoutMs = parseIntFlag('--timeout-ms', argv[++i], 500, 120_000);
    } else if (arg === '--url' && argv[i + 1]) {
      opts.urlOverride = argv[++i];
    } else if (arg === '--token' && argv[i + 1]) {
      opts.tokenOverride = argv[++i];
    } else if (arg === '--mcp-config' && argv[i + 1]) {
      opts.mcpConfigPath = argv[++i];
    } else {
      console.error(
        `[route-group-chat] Unknown or incomplete argument: ${arg}\nRun "node route-group-chat.mjs ${command} --help" for usage.`,
      );
      process.exit(2);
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
 * Resolves AgentPM URL, Bearer token (preferring orchestrator/admin for route writes,
 * falling back to worker for read-only queries), and default project_id. Never prints tokens.
 */
function resolveConfig(opts, { preferReadOnly = false } = {}) {
  let defaultProject = opts.project || process.env.AGENT_PM_PROJECT_ID || '';
  const localProjectCfg = readJsonSafe(path.resolve(process.cwd(), '.local', 'agent-pm.json'));
  if (!defaultProject && localProjectCfg?.project_id) {
    defaultProject = String(localProjectCfg.project_id).trim();
  }

  if (opts.tokenOverride) {
    return {
      baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || DEFAULT_URL),
      token: opts.tokenOverride.trim(),
      projectId: defaultProject,
      source: 'flag',
    };
  }

  const envToken = String(
    preferReadOnly
      ? process.env.AGENT_PM_TOKEN ||
          process.env.AGENT_PM_WORKER_TOKEN ||
          process.env.AGENT_PM_ORCHESTRATOR_TOKEN ||
          ''
      : process.env.AGENT_PM_TOKEN ||
          process.env.AGENT_PM_ORCHESTRATOR_TOKEN ||
          process.env.AGENT_PM_ADMIN_TOKEN ||
          process.env.AGENT_PM_WORKER_TOKEN ||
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

  const localCandidates = [
    path.resolve(process.cwd(), '.local', 'agent-pm.json'),
    path.join(os.homedir(), '.agent-pm', 'orchestrator.json'),
    path.join(os.homedir(), '.agent-pm', 'worker.json'),
    path.join(os.homedir(), '.agent-pm', 'ticket.json'),
  ];
  for (const p of localCandidates) {
    const cfg = readJsonSafe(p);
    const tok = String(
      preferReadOnly
        ? cfg?.worker_token || cfg?.token || cfg?.orchestrator_token || ''
        : cfg?.orchestrator_token || cfg?.token || cfg?.worker_token || '',
    ).trim();
    if (tok) {
      return {
        baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || cfg?.url || DEFAULT_URL),
        token: tok,
        projectId: defaultProject || String(cfg?.project_id || '').trim(),
        source: 'local_json',
      };
    }
  }

  const mcpCandidates = opts.mcpConfigPath
    ? [expandHome(opts.mcpConfigPath)]
    : [
        path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'),
        path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json'),
        path.join(os.homedir(), '.gemini', 'mcp_config.json'),
      ];
  const serverOrder = preferReadOnly
    ? ['agent-pm-worker', 'agent-pm-orchestrator']
    : ['agent-pm-orchestrator', 'agent-pm-worker'];
  for (const p of mcpCandidates) {
    const cfg = readJsonSafe(p);
    if (!cfg?.mcpServers || typeof cfg.mcpServers !== 'object') continue;
    for (const serverName of serverOrder) {
      const entry = cfg.mcpServers[serverName];
      if (!entry || typeof entry !== 'object') continue;
      const rawUrl = entry.serverUrl || entry.url || '';
      const headers = entry.headers || {};
      const tok = extractBearer(headers.Authorization || headers.authorization || '');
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

function requireConfig(opts, options = {}) {
  const cfg = resolveConfig(opts, options);
  if (!cfg) {
    console.error(
      '[route-group-chat] Missing AgentPM credentials. Pass --token <TOKEN>, set AGENT_PM_TOKEN, or configure .local/agent-pm.json / MCP config.',
    );
    process.exit(2);
  }
  if (!cfg.projectId) {
    console.error(
      '[route-group-chat] Missing --project <ID> (or AGENT_PM_PROJECT_ID / .local/agent-pm.json project_id).\nExample: node route-group-chat.mjs route -p agentpm -i ./split.json --dry-run --json',
    );
    process.exit(2);
  }
  return cfg;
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

function loadRoutePayload(opts) {
  let rawText = '';
  if (opts.payload) {
    rawText = opts.payload;
  } else if (opts.input === '-') {
    rawText = fs.readFileSync(0, 'utf8');
  } else if (opts.input) {
    const abs = expandHome(opts.input);
    if (!fs.existsSync(abs)) {
      console.error(`[route-group-chat] Input file not found: ${abs}`);
      process.exit(2);
    }
    rawText = fs.readFileSync(abs, 'utf8');
  } else {
    console.error(
      '[route-group-chat] Missing split JSON input. Pass -i <PATH|->, --stdin, or --payload <JSON>.\nExample: node route-group-chat.mjs route -p agentpm -i ./split.json --dry-run --json',
    );
    process.exit(2);
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    console.error(
      `[route-group-chat] Invalid JSON payload: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(2);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error('[route-group-chat] Split payload must be a JSON object.');
    process.exit(2);
  }

  const source = String(opts.source || parsed.source || '').trim();
  if (!source) {
    console.error(
      '[route-group-chat] Missing required "source" (must be "group"). Pass --source group or include "source": "group" in payload.',
    );
    process.exit(2);
  }

  const sourceGroupId = String(opts.groupId || parsed.source_group_id || '').trim();
  const sourceMessageId = String(opts.messageId || parsed.source_message_id || '').trim();
  if (!sourceGroupId || !sourceMessageId) {
    console.error(
      '[route-group-chat] Missing required source_group_id or source_message_id (via payload or --group-id / --message-id).',
    );
    process.exit(2);
  }

  let items = Array.isArray(parsed.items) ? parsed.items : null;
  if (!items) {
    // Support single-item shorthand object
    if (parsed.excerpt) {
      items = [
        {
          ...(parsed.topic_id ? { topic_id: parsed.topic_id } : {}),
          ...(parsed.title ? { title: parsed.title } : {}),
          ...(parsed.category ? { category: parsed.category } : {}),
          ...(parsed.summary ? { summary: parsed.summary } : {}),
          ...(parsed.tags ? { tags: parsed.tags } : {}),
          excerpt: parsed.excerpt,
          ...(parsed.start_offset !== undefined ? { start_offset: parsed.start_offset } : {}),
          ...(parsed.end_offset !== undefined ? { end_offset: parsed.end_offset } : {}),
          ...(parsed.target_bot ? { target_bot: parsed.target_bot } : {}),
          ...(parsed.chat_title ? { chat_title: parsed.chat_title } : {}),
          ...(parsed.skip_light_interaction !== undefined
            ? { skip_light_interaction: parsed.skip_light_interaction }
            : {}),
          ...(parsed.skip_reason ? { skip_reason: parsed.skip_reason } : {}),
          ...(parsed.force_rebuild !== undefined ? { force_rebuild: parsed.force_rebuild } : {}),
        },
      ];
    } else {
      console.error('[route-group-chat] Payload must include a non-empty "items" array (or single-item "excerpt").');
      process.exit(2);
    }
  }

  const sender = opts.sender || parsed.sender || undefined;
  const targetBot = opts.targetBot || parsed.target_bot || undefined;

  return {
    source,
    source_group_id: sourceGroupId,
    source_message_id: sourceMessageId,
    ...(sender ? { sender } : {}),
    ...(parsed.raw_content ? { raw_content: parsed.raw_content } : {}),
    ...(parsed.sent_at ? { sent_at: parsed.sent_at } : {}),
    ...(targetBot ? { target_bot: targetBot } : {}),
    ...(opts.dryRun ? { dry_run: true } : {}),
    ...(opts.retryFailed || parsed.retry_failed ? { retry_failed: true } : {}),
    ...(opts.allowAdditional || parsed.allow_additional_topic
      ? { allow_additional_topic: true }
      : {}),
    items,
  };
}

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractChatIdFromOrcaOutput(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return { chatId: null, parsed: null };

  // Try full JSON parse first, then last JSON line (in case CLI prints logs before JSON)
  const candidates = [raw];
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1) {
    candidates.push(lines[lines.length - 1]);
  }

  for (const cand of candidates) {
    try {
      const obj = JSON.parse(cand);
      if (obj && typeof obj === 'object') {
        const direct =
          obj.chat_id ||
          obj.chatId ||
          obj.conversation_id ||
          obj.conversationId ||
          obj.chat?.id ||
          obj.chat?.chat_id ||
          obj.data?.chat_id ||
          obj.data?.chatId ||
          obj.data?.chat?.id ||
          obj.result?.chat_id ||
          obj.result?.chatId ||
          obj.result?.chat?.id ||
          obj.message?.chat_id ||
          obj.message?.chatId ||
          null;
        return {
          chatId: direct ? String(direct).trim() : null,
          parsed: obj,
        };
      }
    } catch {
      // keep trying
    }
  }

  const m = /(?:chat_id|chatId|chat)\s*[:=]\s*["']?([A-Za-z0-9_.:-]+)["']?/i.exec(raw);
  return { chatId: m ? m[1] : null, parsed: null };
}

function invokeOrcaSend({ orcaBin, orcaType, orcaFrom, targetBot, chatTarget, subject, body, timeoutMs }) {
  const args = [
    'orchestration',
    'send',
    '--to',
    `bot:${targetBot}`,
    '--type',
    orcaType,
    '--chat',
    chatTarget,
    '--subject',
    subject,
    '--body-file',
    '-',
    '--json',
  ];
  if (orcaFrom) {
    args.push('--from', orcaFrom);
  }

  const isJsScript = /\.(mjs|cjs|js)$/i.test(orcaBin);
  const cmd = isJsScript ? process.execPath : orcaBin;
  const finalArgs = isJsScript ? [orcaBin, ...args] : args;

  const proc = spawnSync(cmd, finalArgs, {
    input: body,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
  });

  if (proc.error) {
    return {
      ok: false,
      exitCode: -1,
      stdout: String(proc.stdout || ''),
      stderr: proc.error.message || String(proc.error),
      chatId: null,
      parsed: null,
    };
  }

  const stdout = String(proc.stdout || '');
  const stderr = String(proc.stderr || '');
  const exitCode = typeof proc.status === 'number' ? proc.status : 1;
  const { chatId, parsed } = extractChatIdFromOrcaOutput(stdout);

  return {
    ok: exitCode === 0,
    exitCode,
    stdout,
    stderr,
    chatId,
    parsed,
  };
}

function normalizeChatSubject(rawChatTitle, fallbackTopicTitle) {
  const candidate = String(rawChatTitle || '').trim();
  if (candidate) {
    // Avoid double brackets when server wrapped a bracket-tagged title (e.g. "[[APM-50] Foo]" -> "[APM-50] Foo")
    if (candidate.startsWith('[[') && candidate.endsWith(']')) {
      const inner = candidate.slice(1, -1).trim();
      if (inner.startsWith('[') && inner.includes(']')) {
        return inner;
      }
    }
    return candidate;
  }
  const fallback = String(fallbackTopicTitle || 'group-topic').trim() || 'group-topic';
  if (fallback.startsWith('[')) {
    return fallback;
  }
  return `[${fallback}]`;
}

function normalizeTitleForMatch(rawTitle) {
  let s = String(rawTitle || '').trim().replace(/\s+/g, ' ');
  if (s.startsWith('[') && s.endsWith(']') && s.length > 2) {
    const inner = s.slice(1, -1).trim();
    if (inner) s = inner;
  }
  return s.toLowerCase();
}

function parseBotChatsOutput(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return { ok: false, chats: [] };

  const candidates = [raw];
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1) {
    candidates.push(lines[lines.length - 1]);
  }

  for (const cand of candidates) {
    try {
      const obj = JSON.parse(cand);
      if (!obj || typeof obj !== 'object') continue;
      if (obj.ok === false) return { ok: false, chats: [] };
      const list = Array.isArray(obj.result?.chats)
        ? obj.result.chats
        : Array.isArray(obj.chats)
          ? obj.chats
          : Array.isArray(obj.data?.chats)
            ? obj.data.chats
            : null;
      if (!list) continue;
      const chats = list
        .map((c) => ({
          id: String(c?.id || c?.chat_id || c?.chatId || '').trim(),
          title: String(c?.title || c?.subject || '').trim(),
          lastActivityAt: Number(c?.lastActivityAt ?? c?.last_activity_at ?? 0) || 0,
          home: Boolean(c?.home),
          closed: Boolean(c?.closed),
        }))
        .filter((c) => Boolean(c.id));
      return { ok: true, chats };
    } catch {
      // keep trying
    }
  }
  return { ok: false, chats: [] };
}

function invokeOrcaBotChats({ orcaBin, targetBot, includeAll = false, timeoutMs }) {
  const args = ['bot', 'chats', '--bot', targetBot];
  if (includeAll) args.push('--all');
  args.push('--json');

  const isJsScript = /\.(mjs|cjs|js)$/i.test(orcaBin);
  const cmd = isJsScript ? process.execPath : orcaBin;
  const finalArgs = isJsScript ? [orcaBin, ...args] : args;

  const proc = spawnSync(cmd, finalArgs, {
    encoding: 'utf8',
    timeout: Math.min(timeoutMs, 15_000),
    windowsHide: true,
  });

  if (proc.error || proc.status !== 0) {
    return { ok: false, chats: [] };
  }
  return parseBotChatsOutput(String(proc.stdout || ''));
}

function pickCreatedChatId(chats, { subject, preExistingIds, snapshotKnown }) {
  const eligible = chats
    .filter((c) => !c.closed && !c.home && !c.id.startsWith('bot-group-member-'))
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt);

  if (eligible.length === 0) return { chatId: null, matchTier: null };

  const trimmedSubject = String(subject || '').trim();
  const normSubject = normalizeTitleForMatch(trimmedSubject);
  const fresh = snapshotKnown ? eligible.filter((c) => !preExistingIds.has(c.id)) : [];

  // 1. Exact title match among brand-new chats not present in pre-send snapshot
  const exactFresh = fresh.find((c) => c.title === trimmedSubject);
  if (exactFresh) return { chatId: exactFresh.id, matchTier: 'fresh_exact_title' };

  // 2. Normalized title match among brand-new chats
  const normFresh = fresh.find((c) => normalizeTitleForMatch(c.title) === normSubject);
  if (normFresh) return { chatId: normFresh.id, matchTier: 'fresh_normalized_title' };

  // 3. Prefix/truncation match among brand-new chats
  if (normSubject.length >= 8) {
    const prefixFresh = fresh.find((c) => {
      const nt = normalizeTitleForMatch(c.title);
      return nt.length >= 8 && (normSubject.startsWith(nt) || nt.startsWith(normSubject.slice(0, 32)));
    });
    if (prefixFresh) return { chatId: prefixFresh.id, matchTier: 'fresh_prefix_title' };
  }

  // 4. Unambiguous single brand-new chat created since pre-send snapshot
  if (snapshotKnown && fresh.length === 1) {
    return { chatId: fresh[0].id, matchTier: 'fresh_single_new' };
  }

  // 5. Fallback when pre-send snapshot was unavailable: exact or normalized title match sorted by latest activity
  if (!snapshotKnown) {
    const exactAny = eligible.find((c) => c.title === trimmedSubject);
    if (exactAny) return { chatId: exactAny.id, matchTier: 'fallback_exact_title' };
    const normAny = eligible.find((c) => normalizeTitleForMatch(c.title) === normSubject);
    if (normAny) return { chatId: normAny.id, matchTier: 'fallback_normalized_title' };
  }

  return { chatId: null, matchTier: null };
}

async function resolveCreatedChatIdViaBotChats({
  orcaBin,
  targetBot,
  subject,
  preExistingIds,
  snapshotKnown,
  timeoutMs,
  lookupDelayMs = 250,
  maxAttempts = 3,
}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) {
      await sleep(lookupDelayMs);
    }
    const res = invokeOrcaBotChats({
      orcaBin,
      targetBot,
      includeAll: false,
      timeoutMs,
    });
    if (!res.ok) continue;
    const picked = pickCreatedChatId(res.chats, {
      subject,
      preExistingIds,
      snapshotKnown,
    });
    if (picked.chatId) {
      return { chatId: picked.chatId, matchTier: picked.matchTier, attempts: attempt };
    }
  }
  return { chatId: null, matchTier: null, attempts: maxAttempts };
}

function isClosedChatError(res) {
  const combined = `${res.stderr || ''}\n${res.stdout || ''}`;
  return CLOSED_CHAT_ERROR_RE.test(combined);
}

function buildMidFlightRebuildBody(item, oldChatId) {
  const summary = String(item.topic_summary || item.handoff_summary || item.topic_title || '').trim();
  const excerpt = String(item.excerpt || '').trim();
  return `[议题续聊摘要重建｜原会话 ${oldChatId} 已关闭/失效]\n历史摘要：${summary}\n\n最新进展：\n${excerpt}`;
}

async function dispatchWithRetry(sendParams, retryDelayMs) {
  let attempt = 0;
  let lastRes = invokeOrcaSend(sendParams);
  if (lastRes.ok) {
    return { ok: true, res: lastRes, retryCount: 0 };
  }

  // Do not blindly retry if the error explicitly indicates a closed/missing chat (caller will rebuild)
  if (sendParams.chatTarget !== 'new' && isClosedChatError(lastRes)) {
    return { ok: false, res: lastRes, retryCount: 0, closedChatDetected: true };
  }

  // Built-in 1 automatic cold-start retry
  attempt = 1;
  await sleep(retryDelayMs);
  lastRes = invokeOrcaSend(sendParams);
  return {
    ok: lastRes.ok,
    res: lastRes,
    retryCount: attempt,
    closedChatDetected: sendParams.chatTarget !== 'new' && !lastRes.ok && isClosedChatError(lastRes),
  };
}

async function cmdRoute(opts) {
  if (!VALID_ORCA_TYPES.has(opts.orcaType)) {
    console.error(`[route-group-chat] Invalid --orca-type "${opts.orcaType}". Expected handoff | question.`);
    process.exit(2);
  }

  const cfg = requireConfig(opts);
  const payload = loadRoutePayload(opts);
  const orcaBin = opts.orcaBin || process.env.ORCA_BIN || 'orca';

  // 1. Call AgentPM idempotent route planner (strictly enforces source=group, RBAC, assertNoSecrets, project isolation)
  const planRes = await apiRequest(
    cfg,
    `/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/routes/plan`,
    {
      method: 'POST',
      body: payload,
    },
  );

  if (!planRes.ok) {
    const errOut = {
      ok: false,
      stage: 'plan',
      project_id: cfg.projectId,
      error: planRes.error,
      status: planRes.status,
      message: planRes.message,
    };
    if (opts.json) {
      console.log(JSON.stringify(errOut));
    } else {
      console.error(`[route-group-chat] Plan failed (${planRes.error}, HTTP ${planRes.status}): ${planRes.message}`);
    }
    process.exit(planRes.status === 0 ? 3 : 1);
  }

  const plan = planRes.data;

  // 2. Dry-run preview returns immediately with zero Orca sends and zero DB writes
  if (opts.dryRun) {
    const preview = {
      ok: true,
      dry_run: true,
      project_id: plan.project_id,
      source: plan.source,
      source_group_id: plan.source_group_id,
      source_message_id: plan.source_message_id,
      default_target_bot: plan.default_target_bot,
      idempotent_hit: plan.idempotent_hit,
      routes: plan.routes.map((r) => ({
        topic_id: r.topic_id,
        topic_title: r.topic_title,
        scenario: r.scenario,
        action: r.action,
        target_bot: r.target_bot,
        orca_chat_id: r.orca_chat_id,
        chat_title: r.chat_title,
        idempotent_hit: r.idempotent_hit,
        would_command:
          r.action === 'skip_light_interaction' || r.action === 'duplicate_noop'
            ? null
            : [
                orcaBin,
                'orchestration',
                'send',
                '--to',
                `bot:${r.target_bot}`,
                '--type',
                opts.orcaType,
                '--chat',
                r.action === 'send_existing_chat' && r.orca_chat_id ? r.orca_chat_id : 'new',
                '--subject',
                normalizeChatSubject(r.chat_title, r.topic_title || 'topic'),
                '--body-file',
                '-',
                '--json',
              ],
        dispatch_body: r.dispatch_body,
      })),
    };
    if (opts.json) {
      console.log(JSON.stringify(preview));
    } else {
      console.log(
        `[DRY-RUN] project=${preview.project_id} msg=${preview.source_message_id} items=${preview.routes.length} idempotent=${preview.idempotent_hit}`,
      );
      for (const r of preview.routes) {
        console.log(
          `  - action=${r.action} scenario=${r.scenario} bot=${r.target_bot} chat=${r.orca_chat_id || 'new'} title=${r.chat_title || '-'}`,
        );
      }
    }
    return;
  }

  // 3. Execute planned routes & write back every delivery outcome
  const outcomes = [];
  let failureCount = 0;

  for (const item of plan.routes) {
    if (item.action === 'skip_light_interaction' || item.action === 'duplicate_noop') {
      outcomes.push({
        route_log_id: item.route_log_id,
        topic_id: item.topic_id,
        scenario: item.scenario,
        action: item.action,
        idempotent_hit: item.idempotent_hit,
        status: item.status,
        target_bot: item.target_bot,
        orca_chat_id: item.orca_chat_id,
        dispatched: false,
        rebuilt: false,
        retry_count: 0,
      });
      continue;
    }

    const chatTitle = normalizeChatSubject(item.chat_title, item.topic_title || 'group-topic');
    const isExisting = item.action === 'send_existing_chat' && Boolean(item.orca_chat_id);
    const initialChatTarget = isExisting ? item.orca_chat_id : 'new';
    const lookupDelayMs = Math.min(Math.max(opts.retryDelayMs, 20), 250);

    // Snapshot existing chats before `send --chat new` so we can resolve the newly created chatId
    // when Orca returns only `{ ok: true, result: { messageId, next } }`.
    const initialPreSnap = !isExisting
      ? invokeOrcaBotChats({
          orcaBin,
          targetBot: item.target_bot,
          includeAll: true,
          timeoutMs: opts.timeoutMs,
        })
      : { ok: false, chats: [] };
    const initialPreIds = new Set(initialPreSnap.chats.map((c) => c.id));
    if (item.orca_chat_id) initialPreIds.add(item.orca_chat_id);

    let dispatchResult = await dispatchWithRetry(
      {
        orcaBin,
        orcaType: opts.orcaType,
        orcaFrom: opts.orcaFrom,
        targetBot: item.target_bot,
        chatTarget: initialChatTarget,
        subject: chatTitle,
        body: item.dispatch_body || item.excerpt,
        timeoutMs: opts.timeoutMs,
      },
      opts.retryDelayMs,
    );

    let totalRetries = dispatchResult.retryCount;
    let rebuiltMidFlight = false;
    let boundChatId = isExisting ? item.orca_chat_id : dispatchResult.res.chatId;
    let chatIdResolvedVia = boundChatId ? (isExisting ? 'existing_binding' : 'send_response') : null;

    if (dispatchResult.ok && !isExisting && !boundChatId) {
      const resolved = await resolveCreatedChatIdViaBotChats({
        orcaBin,
        targetBot: item.target_bot,
        subject: chatTitle,
        preExistingIds: initialPreIds,
        snapshotKnown: initialPreSnap.ok,
        timeoutMs: opts.timeoutMs,
        lookupDelayMs,
      });
      if (resolved.chatId) {
        boundChatId = resolved.chatId;
        chatIdResolvedVia = `bot_chats_lookup:${resolved.matchTier}`;
      }
    }

    // Self-heal mid-flight: if an active bound chat was closed on Orca's side, mark closed & rebuild with concise topic.summary
    if (!dispatchResult.ok && isExisting && dispatchResult.closedChatDetected) {
      rebuiltMidFlight = true;
      if (item.topic_id) {
        await apiRequest(
          cfg,
          `/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/topics/${encodeURIComponent(item.topic_id)}/binding`,
          {
            method: 'PUT',
            body: {
              action: 'close',
              reason: `Orca chat ${item.orca_chat_id} unavailable during delivery; rebuilding with concise topic.summary`,
            },
          },
        );
      }

      const rebuildPreSnap = invokeOrcaBotChats({
        orcaBin,
        targetBot: item.target_bot,
        includeAll: true,
        timeoutMs: opts.timeoutMs,
      });
      const rebuildPreIds = new Set(rebuildPreSnap.chats.map((c) => c.id));
      if (item.orca_chat_id) rebuildPreIds.add(item.orca_chat_id);

      const rebuildBody = buildMidFlightRebuildBody(item, item.orca_chat_id);
      const rebuildResult = await dispatchWithRetry(
        {
          orcaBin,
          orcaType: opts.orcaType,
          orcaFrom: opts.orcaFrom,
          targetBot: item.target_bot,
          chatTarget: 'new',
          subject: chatTitle,
          body: rebuildBody,
          timeoutMs: opts.timeoutMs,
        },
        opts.retryDelayMs,
      );
      totalRetries += 1 + rebuildResult.retryCount;
      dispatchResult = rebuildResult;
      boundChatId = rebuildResult.res.chatId;
      chatIdResolvedVia = boundChatId ? 'send_response' : null;

      if (rebuildResult.ok && !boundChatId) {
        const resolved = await resolveCreatedChatIdViaBotChats({
          orcaBin,
          targetBot: item.target_bot,
          subject: chatTitle,
          preExistingIds: rebuildPreIds,
          snapshotKnown: rebuildPreSnap.ok,
          timeoutMs: opts.timeoutMs,
          lookupDelayMs,
        });
        if (resolved.chatId) {
          boundChatId = resolved.chatId;
          chatIdResolvedVia = `bot_chats_lookup:${resolved.matchTier}`;
        }
      }
    }

    if (dispatchResult.ok) {
      const writeback = await apiRequest(
        cfg,
        `/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/routes/${encodeURIComponent(item.route_log_id)}/result`,
        {
          method: 'POST',
          body: {
            status: 'sent',
            ...(boundChatId ? { orca_chat_id: boundChatId } : {}),
            chat_title: chatTitle,
            target_bot: item.target_bot,
            retry_count: totalRetries,
            receipt: {
              dispatched_via: path.basename(orcaBin),
              rebuilt_mid_flight: rebuiltMidFlight,
              ...(chatIdResolvedVia ? { chat_id_resolved_via: chatIdResolvedVia } : {}),
              ...(rebuiltMidFlight && item.orca_chat_id
                ? { rebuilt_from_chat_id: item.orca_chat_id }
                : {}),
              ...(dispatchResult.res.parsed && typeof dispatchResult.res.parsed === 'object'
                ? { orca_response: dispatchResult.res.parsed }
                : {}),
            },
          },
        },
      );

      if (!writeback.ok) {
        failureCount += 1;
        console.error(
          `[route-group-chat] ALERT: Orca send succeeded (chat=${boundChatId || 'unknown'}) but AgentPM result writeback failed (${writeback.error}): ${writeback.message}`,
        );
      }

      outcomes.push({
        route_log_id: item.route_log_id,
        topic_id: item.topic_id,
        scenario: item.scenario,
        action: rebuiltMidFlight ? 'rebuild_new_chat' : item.action,
        idempotent_hit: false,
        status: writeback.ok ? 'sent' : 'writeback_failed',
        target_bot: item.target_bot,
        orca_chat_id: boundChatId || writeback.data?.binding?.orca_chat_id || null,
        dispatched: true,
        rebuilt: rebuiltMidFlight || item.action === 'rebuild_new_chat',
        retry_count: totalRetries,
      });
    } else {
      failureCount += 1;
      const errMsg =
        (dispatchResult.res.stderr || dispatchResult.res.stdout || `Orca exited ${dispatchResult.res.exitCode}`)
          .trim()
          .slice(0, 2000);

      const writeback = await apiRequest(
        cfg,
        `/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/routes/${encodeURIComponent(item.route_log_id)}/result`,
        {
          method: 'POST',
          body: {
            status: 'failed',
            target_bot: item.target_bot,
            retry_count: totalRetries,
            error_message: errMsg,
            mark_chat_closed: Boolean(dispatchResult.closedChatDetected),
            receipt: {
              dispatched_via: path.basename(orcaBin),
              exit_code: dispatchResult.res.exitCode,
              rebuilt_mid_flight: rebuiltMidFlight,
            },
          },
        },
      );

      console.error(
        `[route-group-chat] ALERT: Route delivery FAILED route_log_id=${item.route_log_id} topic_id=${item.topic_id || '-'} bot=${item.target_bot} retries=${totalRetries} writeback=${writeback.ok ? 'recorded' : writeback.error}: ${errMsg}`,
      );

      outcomes.push({
        route_log_id: item.route_log_id,
        topic_id: item.topic_id,
        scenario: item.scenario,
        action: item.action,
        idempotent_hit: false,
        status: 'failed',
        target_bot: item.target_bot,
        orca_chat_id: item.orca_chat_id,
        dispatched: false,
        rebuilt: rebuiltMidFlight,
        retry_count: totalRetries,
        error_message: errMsg,
        writeback_ok: writeback.ok,
      });
    }
  }

  const summary = {
    ok: failureCount === 0,
    dry_run: false,
    project_id: plan.project_id,
    source: plan.source,
    source_group_id: plan.source_group_id,
    source_message_id: plan.source_message_id,
    idempotent_hit: plan.idempotent_hit,
    total_routes: outcomes.length,
    sent_count: outcomes.filter((o) => o.status === 'sent').length,
    skipped_count: outcomes.filter((o) => o.action === 'skip_light_interaction').length,
    duplicate_count: outcomes.filter((o) => o.action === 'duplicate_noop').length,
    failed_count: failureCount,
    routes: outcomes,
  };

  if (opts.json) {
    console.log(JSON.stringify(summary));
  } else {
    console.log(
      `ROUTE project=${summary.project_id} msg=${summary.source_message_id} total=${summary.total_routes} sent=${summary.sent_count} skipped=${summary.skipped_count} dup=${summary.duplicate_count} failed=${summary.failed_count}`,
    );
    for (const o of outcomes) {
      console.log(
        `  - [${o.status}] action=${o.action} bot=${o.target_bot} chat=${o.orca_chat_id || '-'} retries=${o.retry_count}${o.rebuilt ? ' (rebuilt)' : ''}`,
      );
    }
  }

  if (failureCount > 0) {
    process.exit(1);
  }
}

async function cmdBinding(opts) {
  if (!VALID_BINDING_ACTIONS.has(opts.action)) {
    console.error(
      `[route-group-chat] Invalid --action "${opts.action}". Expected get | bind | rebind | unbind | close | mark_failed.`,
    );
    process.exit(2);
  }
  if (!opts.topicId) {
    console.error(
      '[route-group-chat] binding requires --topic-id <ID>.\nExample: node route-group-chat.mjs binding -p agentpm --topic-id <ID> --action get --json',
    );
    process.exit(2);
  }

  const isRead = opts.action === 'get';
  const cfg = requireConfig(opts, { preferReadOnly: isRead });
  const endpoint = `/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/topics/${encodeURIComponent(opts.topicId)}/binding`;

  const res = isRead
    ? await apiRequest(cfg, endpoint)
    : await apiRequest(cfg, endpoint, {
        method: 'PUT',
        body: {
          action: opts.action,
          ...(opts.chatId ? { orca_chat_id: opts.chatId } : {}),
          ...(opts.targetBot ? { target_bot: opts.targetBot } : {}),
          ...(opts.chatTitle ? { chat_title: opts.chatTitle } : {}),
          ...(opts.groupId ? { source_group_id: opts.groupId } : {}),
          ...(opts.reason ? { reason: opts.reason } : {}),
        },
      });

  if (!res.ok) {
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: res.error, status: res.status, message: res.message }));
    } else {
      console.error(`[route-group-chat] ${res.error}: ${res.message}`);
    }
    process.exit(res.status === 0 ? 3 : 1);
  }

  if (opts.json) {
    console.log(JSON.stringify({ ok: true, binding: res.data }));
  } else {
    const b = res.data;
    console.log(
      `BINDING topic=${b.topic_id} status=${b.chat_status ?? 'null'} bot=${b.target_bot ?? '-'} chat=${b.orca_chat_id ?? '-'} title=${b.chat_title ?? '-'}`,
    );
  }
}

async function cmdLogs(opts) {
  const cfg = requireConfig(opts, { preferReadOnly: true });
  const qs = new URLSearchParams();
  if (opts.topicId) qs.set('topic_id', opts.topicId);
  if (opts.groupId) qs.set('source_group_id', opts.groupId);
  if (opts.messageId) qs.set('source_message_id', opts.messageId);
  if (opts.scenario) qs.set('scenario', opts.scenario);
  if (opts.status) qs.set('status', opts.status);
  if (opts.targetBot) qs.set('target_bot', opts.targetBot);
  if (opts.limit !== undefined) qs.set('limit', String(opts.limit));
  if (opts.offset !== undefined) qs.set('offset', String(opts.offset));

  const query = qs.toString();
  const res = await apiRequest(
    cfg,
    `/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/routes${query ? `?${query}` : ''}`,
  );
  if (!res.ok) {
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: res.error, status: res.status, message: res.message }));
    } else {
      console.error(`[route-group-chat] ${res.error}: ${res.message}`);
    }
    process.exit(res.status === 0 ? 3 : 1);
  }

  if (opts.json) {
    console.log(JSON.stringify({ ok: true, ...res.data }));
    return;
  }

  const routes = Array.isArray(res.data?.routes) ? res.data.routes : [];
  console.log(`ROUTES project=${cfg.projectId} count=${routes.length}/${res.data?.total ?? routes.length}`);
  for (const r of routes) {
    console.log(
      `  [${r.status}] ${r.id.slice(0, 8)} scenario=${r.scenario} action=${r.action} msg=${r.source_message_id} bot=${r.target_bot} chat=${r.orca_chat_id ?? '-'} retries=${r.retry_count}`,
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.command === 'help') {
    printHelp(opts.command === 'help' ? opts.subHelp : opts.command);
    process.exit(0);
  }

  switch (opts.command) {
    case 'route':
      await cmdRoute(opts);
      break;
    case 'binding':
      await cmdBinding(opts);
      break;
    case 'logs':
      await cmdLogs(opts);
      break;
    default:
      console.error(
        `[route-group-chat] Unknown command "${opts.command}". Expected route | binding | logs.`,
      );
      process.exit(2);
  }
}

main().catch((err) => {
  console.error(
    `[route-group-chat] Unexpected error: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
