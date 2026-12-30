#!/usr/bin/env node
/**
 * Zero-dependency 0-Token Orca group-chat incremental archive CLI for AgentPM (APM-51).
 *
 * Reads recent messages from whitelisted Orca shared-group seats (`bot-group-member-*`)
 * via `orca agent read <seat_id> --limit <n> --json`, filters out tool/system entries,
 * strips group wrapper boilerplate & trailing `[Agent mail...]` footnotes without dropping
 * real speech, applies deterministic local secret redaction, deduplicates across seats
 * and across runs via deterministic `external_msg_id` + bounded local cursor, and
 * idempotently ingests into `POST /api/projects/:projectId/conversations/messages`
 * with per-message HTTP 422 isolation.
 *
 * Requires Node.js >= 20 (native fetch). Zero external dependencies.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_URL = 'http://127.0.0.1:3200';
const DEFAULT_CURSOR_FILE = path.join(os.homedir(), '.agent-pm', 'orca-group-archive-cursors.json');
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const DEFAULT_BATCH_SIZE = 50;
const MAX_BATCH_SIZE = 100;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_SEEN_HASHES = 1000;
const MAX_CONTENT_LENGTH = 100_000;

/**
 * Strict whitelist for Orca shared-group seat IDs.
 * Rejects Home Chat UUIDs, Worker sessions, cron/poller sessions, and arbitrary strings.
 */
export const GROUP_SEAT_ID_RE = /^bot-group-member-[0-9a-f-]+$/i;

const NON_SENDER_TOKENS = new Set([
  'http',
  'https',
  'file',
  'ws',
  'wss',
  'mailto',
  'ftp',
  'info',
  'warn',
  'warning',
  'error',
  'debug',
  'trace',
  'log',
  'note',
  'todo',
  'fixme',
  'dry-run',
  'agent mail',
  'system',
]);

export function printHelp() {
  console.log(`Usage: node orca-group-archive.mjs -p <PROJECT_ID> --group-id <SEAT_ID[,SEAT_ID2]> [options]

Zero-dependency 0-Token Orca shared-group incremental archive CLI (HTTP/JSON, never MCP).

Required Options:
  -p, --project <ID>         Target project_id (required; e.g. agentpm)
  --group-id <ID[,ID2...]>   Orca group seat ID(s), repeatable or comma-separated
                             MUST match /^bot-group-member-[0-9a-f-]+$/i
                             (Home Chat, Worker, and poller session IDs are rejected)

Optional Options:
  --group-label <NAME>       Human-readable group label (e.g. "AgentPM工作群"); used for
                             thread_key, metadata, and cross-seat deduplication scope
  --url <URL>                AgentPM base URL (or env AGENT_PM_URL / local config)
  --token <TOKEN>            Bearer token (or env AGENT_PM_TOKEN / local config / MCP config)
  --mcp-config <PATH>        Explicit MCP config JSON path for auto credential resolution
  --limit <1..100>           Entries to read per seat (default: 50, clamped to 1..100)
  --cursor-file <PATH>       Local incremental cursor JSON file
                             (default: ~/.agent-pm/orca-group-archive-cursors.json)
  --orca-bin <PATH>          Orca CLI binary or mock JS script (default: env ORCA_BIN or "orca")
  --batch-size <1..100>      Messages per HTTP ingest batch (default: 50)
  --timeout-ms <N>           Timeout in ms per "orca agent read" call (default: 30000)
  --dry-run                  Read, filter, redact, and preview counts without server write or cursor update
  --json                     Emit compact single-line machine-readable JSON on stdout
  -h, --help                 Show this help

Examples:
  node orca-group-archive.mjs -p agentpm \\
    --group-id bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db \\
    --group-id bot-group-member-d80bb8fe-c930-4130-b0e8-59aeb901c536 \\
    --group-label "AgentPM工作群" --dry-run --json

  node orca-group-archive.mjs -p agentpm \\
    --group-id bot-group-member-e67b4b8b-4115-4ed9-b54b-ee166a9d89db,bot-group-member-d80bb8fe-c930-4130-b0e8-59aeb901c536 \\
    --group-label "AgentPM工作群" --limit 50 --cursor-file ~/.agent-pm/agentpm-group-cursor.json --json`);
}

function expandHome(rawPath) {
  if (!rawPath) return '';
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return path.resolve(rawPath);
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

export function isAllowedGroupSeatId(rawId) {
  const id = String(rawId || '').trim();
  if (!GROUP_SEAT_ID_RE.test(id)) return false;
  const suffix = id.slice('bot-group-member-'.length);
  return /[0-9a-f]/i.test(suffix);
}

function emitErrorAndExit(code, errorCode, message, { json = false, extra = {} } = {}) {
  if (json) {
    console.log(JSON.stringify({ ok: false, error: errorCode, message, ...extra }));
  } else {
    console.error(`[orca-group-archive] ${errorCode}: ${message}`);
  }
  process.exit(code);
}

export function parseArgs(argv) {
  const opts = {
    project: '',
    groupIds: [],
    groupLabel: '',
    urlOverride: '',
    tokenOverride: '',
    mcpConfigPath: '',
    limit: DEFAULT_LIMIT,
    cursorFile: '',
    orcaBin: '',
    batchSize: DEFAULT_BATCH_SIZE,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    dryRun: false,
    json: false,
    help: false,
    parseError: null,
  };

  if (argv.length === 0) {
    opts.parseError = {
      error: 'MISSING_REQUIRED_OPTIONS',
      message:
        'Missing required -p/--project and --group-id. Example: node orca-group-archive.mjs -p agentpm --group-id bot-group-member-<uuid> --dry-run',
    };
    return opts;
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help' || arg === 'help') {
      opts.help = true;
      return opts;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if ((arg === '-p' || arg === '--project') && i + 1 < argv.length) {
      opts.project = String(argv[++i]).trim();
    } else if (arg === '--group-id' && i + 1 < argv.length) {
      const raw = String(argv[++i]);
      const parts = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length === 0) {
        opts.parseError = {
          error: 'GROUP_ID_NOT_ALLOWED',
          message: 'Empty --group-id value. Provide a valid bot-group-member-<uuid> seat ID.',
        };
      } else {
        opts.groupIds.push(...parts);
      }
    } else if (arg === '--group-label' && i + 1 < argv.length) {
      opts.groupLabel = String(argv[++i]).trim();
    } else if (arg === '--url' && i + 1 < argv.length) {
      opts.urlOverride = String(argv[++i]).trim();
    } else if (arg === '--token' && i + 1 < argv.length) {
      opts.tokenOverride = String(argv[++i]).trim();
    } else if (arg === '--mcp-config' && i + 1 < argv.length) {
      opts.mcpConfigPath = String(argv[++i]).trim();
    } else if (arg === '--limit' && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) {
        opts.parseError = {
          error: 'INVALID_LIMIT',
          message: '--limit must be a positive integer (clamped to 1..100).',
        };
      } else {
        opts.limit = Math.min(MAX_LIMIT, Math.max(1, n));
      }
    } else if (arg === '--cursor-file' && i + 1 < argv.length) {
      opts.cursorFile = String(argv[++i]).trim();
    } else if (arg === '--orca-bin' && i + 1 < argv.length) {
      opts.orcaBin = String(argv[++i]).trim();
    } else if (arg === '--batch-size' && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) {
        opts.parseError = {
          error: 'INVALID_BATCH_SIZE',
          message: `--batch-size must be a positive integer (clamped to 1..${MAX_BATCH_SIZE}).`,
        };
      } else {
        opts.batchSize = Math.min(MAX_BATCH_SIZE, Math.max(1, n));
      }
    } else if (arg === '--timeout-ms' && i + 1 < argv.length) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1000 || n > 300_000) {
        opts.parseError = {
          error: 'INVALID_TIMEOUT',
          message: '--timeout-ms must be an integer between 1000 and 300000.',
        };
      } else {
        opts.timeoutMs = n;
      }
    } else {
      opts.parseError = {
        error: 'UNKNOWN_OPTION',
        message: `Unknown or incomplete option: ${arg}. Run with --help for usage.`,
      };
    }
  }

  // Deduplicate repeated identical seat IDs while preserving order
  opts.groupIds = Array.from(new Set(opts.groupIds));
  return opts;
}

/**
 * Resolves AgentPM URL and minimal-privilege Bearer token (prefers worker role).
 * Project ID is NEVER auto-guessed: must be explicitly supplied via -p/--project.
 */
function resolveConfig(opts) {
  const projectId = opts.project;

  // 1. Explicit CLI flag
  if (opts.tokenOverride) {
    return {
      baseUrl: stripMcpSuffix(opts.urlOverride || process.env.AGENT_PM_URL || DEFAULT_URL),
      token: opts.tokenOverride,
      projectId,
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
      projectId,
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
        projectId,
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
          projectId,
          source: `mcp:${serverName}`,
        };
      }
    }
  }

  return null;
}

/**
 * Strips trailing `[Agent mail...]` footnotes and standalone `[Agent mail...]` lines
 * without touching prose that happens to mention "Agent mail".
 */
function stripAgentMailFootnotes(text) {
  let out = String(text || '').replace(/\r\n?/g, '\n');

  // Remove trailing `[Agent mail...]` blocks (single or multi-line bracketed footnotes at end)
  let prev;
  do {
    prev = out;
    out = out.replace(/(?:^|\n)[ \t]*\[Agent mail[\s\S]*?\][ \t]*$/i, '');
  } while (out !== prev);

  // Remove leading standalone `[Agent mail...]` line if followed by newline
  out = out.replace(/^[ \t]*\[Agent mail[^\]]*\][ \t]*\n+/i, '');

  return out.trim();
}

function isLikelySenderName(candidate) {
  const s = String(candidate || '').trim();
  if (!s || s.length > 40) return false;
  if (/^(?:AC|APM|SV|UNINST|TR)-\d+$/i.test(s)) return false;
  if (/^\d{1,2}$/.test(s)) return false;
  if (NON_SENDER_TOKENS.has(s.toLowerCase())) return false;
  if (/[\/\\{}\[\]<>]/.test(s)) return false;
  return true;
}

/**
 * Lightly cleans Orca shared-group wrapper boilerplate & `[Agent mail...]` footnotes
 * while guaranteeing real speech is never dropped.
 */
export function cleanEntryText(rawText, role, fallbackSender = '') {
  const originalWithoutMail = stripAgentMailFootnotes(rawText);
  if (!originalWithoutMail) {
    return { content: '', sender: fallbackSender || (role === 'user' ? 'group-user' : 'assistant') };
  }

  let body = originalWithoutMail;
  let sender = fallbackSender || (role === 'user' ? 'group-user' : 'assistant');

  if (role === 'user') {
    const looksLikeGroupWrapper =
      /^You are responding in the shared group\b/i.test(body) ||
      /\bRoom history below\b/i.test(body);

    if (looksLikeGroupWrapper) {
      // 1. Prefer explicit latest/new/current/user message marker (newline or inline)
      const markerRe =
        /(?:^|\n)[ \t]*(?:(?:Latest|New|Current|Incoming|Triggered|Triggering|User)[ \t]+message(?:\s+from\s+([^\n:：]{1,48}))?|Message\s+from\s+([^\n:：]{1,48}))[ \t]*[:：][ \t]*(?:\n)?/gi;
      let lastMatch = null;
      let m;
      while ((m = markerRe.exec(body)) !== null) {
        lastMatch = m;
      }

      if (lastMatch) {
        const afterMarker = body.slice(lastMatch.index + lastMatch[0].length).trim();
        const capturedSender = lastMatch[1] || lastMatch[2];
        if (afterMarker) {
          body = afterMarker;
          if (capturedSender && isLikelySenderName(capturedSender)) {
            sender = capturedSender.trim();
          }
        }
      } else {
        // 2. Strip only known wrapper boilerplate header lines, keeping all real speech
        const lines = body.split('\n');
        const kept = [];
        for (const line of lines) {
          const trimmed = line.trim();
          if (/^You are responding in the shared group\b/i.test(trimmed)) continue;
          if (/^(?:Recent\s+)?Room history below\b/i.test(trimmed)) continue;
          if (/^Reply only when\b/i.test(trimmed)) continue;
          kept.push(line);
        }
        const joined = kept.join('\n').trim();
        if (joined) {
          body = joined;
        }
      }
    }

    // 3. Extract leading `[Sender]: text` or `[Sender] text`
    const bracketPrefix = /^\[([^\]\r\n]{1,40})\][ \t]*[:：]?[ \t]+([\s\S]+)$/.exec(body);
    if (bracketPrefix && isLikelySenderName(bracketPrefix[1])) {
      sender = bracketPrefix[1].trim();
      body = bracketPrefix[2].trim();
    } else if (looksLikeGroupWrapper) {
      // Inside a stripped group wrapper, also recognize single-line/leading `Sender: text`
      const colonPrefix = /^([^\s:：/\\{}\[\]"`']{1,32})[ \t]*[:：][ \t]+([\s\S]+)$/.exec(body);
      if (colonPrefix && isLikelySenderName(colonPrefix[1])) {
        sender = colonPrefix[1].trim();
        body = colonPrefix[2].trim();
      }
    }

    // Safety guarantee: never drop real speech if stripping collapsed content to empty
    if (!body) {
      body = originalWithoutMail;
    }
  }

  // Normalize line endings and trim trailing whitespace on each line
  body = body
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();

  if (body.length > MAX_CONTENT_LENGTH) {
    const suffix = '\n...[truncated]';
    body = `${body.slice(0, MAX_CONTENT_LENGTH - suffix.length).trimEnd()}${suffix}`;
  }

  return { content: body, sender: sender.slice(0, 160) };
}

/**
 * Deterministic local secret & credential redactor run BEFORE upload.
 * Covers all AgentPM `SECRET_RULES` plus Bearer tokens and sensitive key-value assignments.
 */
const LOCAL_REDACT_RULES = [
  {
    name: 'private_key_block',
    pattern:
      /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----[\s\S]*?-----END\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----/g,
    replace: () => '[REDACTED]',
  },
  {
    name: 'private_key_header',
    pattern: /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----/g,
    replace: () => '[REDACTED]',
  },
  {
    name: 'openai_or_anthropic_key',
    pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}\b/g,
    replace: () => '[REDACTED]',
  },
  {
    name: 'github_token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b|\bgithub_pat_[A-Za-z0-9_]{16,}\b/g,
    replace: () => '[REDACTED]',
  },
  {
    name: 'agent_pm_token',
    pattern: /\bapm_[a-f0-9]{16,}\b/gi,
    replace: () => '[REDACTED]',
  },
  {
    name: 'linear_api_key',
    pattern: /\blin_api_[A-Za-z0-9]{16,}\b/g,
    replace: () => '[REDACTED]',
  },
  {
    name: 'alibaba_access_key',
    pattern: /\bLTAI[A-Za-z0-9]{12,26}\b/g,
    replace: () => '[REDACTED]',
  },
  {
    name: 'aws_access_key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replace: () => '[REDACTED]',
  },
  {
    name: 'database_password_uri',
    pattern: /\b((?:mysql|postgres|postgresql|mongodb|redis):\/\/[^:\s/]*:)[^@\s/]+(@[^\s/]+)/gi,
    replace: (_m, p1, p2) => `${p1}[REDACTED]${p2}`,
  },
  {
    name: 'bearer_token',
    pattern: /\b(Bearer)\s+(?!\[REDACTED\]|\[redacted\])([A-Za-z0-9._~+/=-]{8,})/gi,
    replace: (_m, scheme) => `${scheme} [REDACTED]`,
  },
  {
    name: 'sensitive_kv',
    pattern:
      /(^|[\s,({[;"'?&，。；：（【])((?:[A-Za-z0-9_.-]*(?:password|passwd|api[_-]?key|secret|token)|authorization))[ \t]*([:=])[ \t]*(?:(?:Bearer|Basic|Token)[ \t]+)?(\[REDACTED\]|\[redacted\]|"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;)\]}&，。；）】]+)/gi,
    replace: (match, prefix, key, sep, rawVal) => {
      const unquoted = String(rawVal || '').replace(/^["']|["']$/g, '').trim();
      if (/^\[REDACTED\]$/i.test(unquoted)) return match;
      return `${prefix}${key}${sep}[REDACTED]`;
    },
  },
];

export function redactSensitiveText(text) {
  let current = String(text || '');
  const matchedRules = [];

  for (const rule of LOCAL_REDACT_RULES) {
    let hit = false;
    current = current.replace(rule.pattern, (...args) => {
      const next = rule.replace(...args);
      if (next !== args[0]) {
        hit = true;
      }
      return next;
    });
    if (hit) {
      matchedRules.push(rule.name);
    }
  }

  return {
    text: current,
    redacted: matchedRules.length > 0,
    matched_rules: matchedRules,
  };
}

export function normalizeTextForHash(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function deriveGroupScopeKey(projectId, groupLabel) {
  const label = String(groupLabel || '').trim();
  return label ? `${projectId}:${label}` : `${projectId}:default-group`;
}

/**
 * Computes deterministic `external_msg_id` (`orca-grp-<28-hex>`):
 * - For `role === "user"`: scoped by `(projectId, groupScope, "user", normalizedText, occurrence)`
 *   WITHOUT seatId, so multiple seats seeing the same boss/user message deduplicate stably.
 * - For `role === "assistant"`: scoped by `(projectId, groupScope, "assistant", seatId, normalizedText, occurrence)`
 *   so distinct bots replying in the same group do not collide while retries stay idempotent.
 */
export function computeExternalMsgId({
  projectId,
  groupScope,
  role,
  seatId,
  normalizedText,
  occurrence,
}) {
  const scopePart = role === 'user' ? 'user' : `assistant|${seatId}`;
  const material = `v1|${projectId}|${groupScope}|${scopePart}|${normalizedText}|#${occurrence}`;
  const digest = crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 28);
  return `orca-grp-${digest}`;
}

function parseOrcaJsonOutput(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return null;

  const candidates = [raw];
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > 1) {
    candidates.push(lines[lines.length - 1]);
  }
  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(raw.slice(firstBrace, lastBrace + 1));
  }

  for (const cand of candidates) {
    try {
      const obj = JSON.parse(cand);
      if (obj && typeof obj === 'object') return obj;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function invokeOrcaAgentRead({ orcaBin, seatId, limit, timeoutMs }) {
  const args = ['agent', 'read', seatId, '--limit', String(limit), '--json'];
  const isJsScript = /\.(mjs|cjs|js)$/i.test(orcaBin);
  const cmd = isJsScript ? process.execPath : orcaBin;
  const finalArgs = isJsScript ? [orcaBin, ...args] : args;

  let proc = spawnSync(cmd, finalArgs, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });

  // On Windows, `orca` may be installed as a `.cmd` shim requiring shell fallback
  if (
    proc.error &&
    process.platform === 'win32' &&
    !isJsScript &&
    (proc.error.code === 'ENOENT' || proc.error.code === 'EINVAL')
  ) {
    proc = spawnSync(cmd, finalArgs, {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      shell: true,
      maxBuffer: 16 * 1024 * 1024,
    });
  }

  if (proc.error) {
    return {
      ok: false,
      error: 'ORCA_EXEC_ERROR',
      message: `Failed to execute "${orcaBin}": ${proc.error.message}`,
      data: null,
    };
  }

  const parsed = parseOrcaJsonOutput(proc.stdout);
  if (proc.status !== 0) {
    const errMsg =
      parsed?.error ||
      parsed?.message ||
      String(proc.stderr || proc.stdout || '').trim().slice(0, 400) ||
      `exit code ${proc.status}`;
    return {
      ok: false,
      error: 'ORCA_CLI_ERROR',
      message: `orca agent read ${seatId} failed: ${errMsg}`,
      data: parsed,
    };
  }

  if (!parsed || parsed.ok !== true || !parsed.result || typeof parsed.result !== 'object') {
    return {
      ok: false,
      error: 'ORCA_INVALID_RESPONSE',
      message: `Unexpected JSON output from orca agent read ${seatId}`,
      data: parsed,
    };
  }

  return { ok: true, data: parsed.result };
}

function getCursorFilePath(opts) {
  return opts.cursorFile ? expandHome(opts.cursorFile) : DEFAULT_CURSOR_FILE;
}

function readCursorStore(cursorFilePath) {
  const parsed = readJsonSafe(cursorFilePath);
  if (parsed && parsed.groups && typeof parsed.groups === 'object') {
    return { version: 1, groups: { ...parsed.groups } };
  }
  return { version: 1, groups: {} };
}

function writeCursorStore(cursorFilePath, store) {
  fs.mkdirSync(path.dirname(cursorFilePath), { recursive: true });
  const payload = `${JSON.stringify(store, null, 2)}\n`;
  const tmpPath = `${cursorFilePath}.tmp.${process.pid}`;
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, cursorFilePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    fs.writeFileSync(cursorFilePath, payload, 'utf8');
  }
}

async function postMessages(cfg, messages) {
  let res;
  try {
    res = await fetch(
      `${cfg.baseUrl}/api/projects/${encodeURIComponent(cfg.projectId)}/conversations/messages`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.token}`,
        },
        body: JSON.stringify({ messages }),
        signal: AbortSignal.timeout(20_000),
      },
    );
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

export async function runArchive(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    printHelp();
    return 0;
  }

  if (opts.parseError) {
    emitErrorAndExit(2, opts.parseError.error, opts.parseError.message, { json: opts.json });
  }

  // Hard requirement: explicit -p/--project and --group-id (never guess project or group)
  if (!opts.project) {
    emitErrorAndExit(
      2,
      'MISSING_PROJECT',
      'Explicit -p/--project <ID> is required. Example: node orca-group-archive.mjs -p agentpm --group-id bot-group-member-<uuid>',
      { json: opts.json },
    );
  }

  if (opts.groupIds.length === 0) {
    emitErrorAndExit(
      2,
      'MISSING_GROUP_ID',
      'Explicit --group-id <bot-group-member-...> is required. Example: node orca-group-archive.mjs -p agentpm --group-id bot-group-member-<uuid>',
      { json: opts.json },
    );
  }

  // Strict whitelist validation: reject any Home Chat / Worker / poller / arbitrary ID
  for (const seatId of opts.groupIds) {
    if (!isAllowedGroupSeatId(seatId)) {
      emitErrorAndExit(
        2,
        'GROUP_ID_NOT_ALLOWED',
        `Rejected "${seatId}": --group-id must match /^bot-group-member-[0-9a-f-]+$/i (Home Chat, Worker, and poller sessions are strictly forbidden).`,
        { json: opts.json, extra: { rejected_group_id: seatId } },
      );
    }
  }

  const cfg = resolveConfig(opts);
  if (!cfg && !opts.dryRun) {
    emitErrorAndExit(
      2,
      'MISSING_CREDENTIALS',
      'Missing AgentPM credentials (pass --token, set AGENT_PM_TOKEN, or configure .local/agent-pm.json / MCP config).',
      { json: opts.json },
    );
  }

  const orcaBin = opts.orcaBin || process.env.ORCA_BIN || 'orca';
  const cursorFilePath = getCursorFilePath(opts);
  const groupScope = deriveGroupScopeKey(opts.project, opts.groupLabel);
  const threadKey = opts.groupLabel || opts.groupIds[0];

  const cursorStore = readCursorStore(cursorFilePath);
  const existingGroupCursor = cursorStore.groups[groupScope] || {
    project_id: opts.project,
    group_key: groupScope,
    group_label: opts.groupLabel || '',
    seen_hashes: [],
    seats: {},
    total_ingested: 0,
    updated_at: null,
  };

  const seenSet = new Set(
    Array.isArray(existingGroupCursor.seen_hashes) ? existingGroupCursor.seen_hashes : [],
  );
  const seenList = Array.isArray(existingGroupCursor.seen_hashes)
    ? [...existingGroupCursor.seen_hashes]
    : [];

  const stats = {
    fetched: 0,
    skipped_non_message: 0,
    skipped_empty: 0,
    skipped_seen: 0,
    deduped_in_batch: 0,
    redacted: 0,
    ingested: 0,
    server_deduplicated: 0,
    rejected_422: 0,
    failed: 0,
  };

  const candidates = [];
  const batchSeenIds = new Set();
  const seatMetaUpdates = {};
  const seatErrors = [];
  const runTimestamp = new Date().toISOString();

  for (const seatId of opts.groupIds) {
    const readRes = invokeOrcaAgentRead({
      orcaBin,
      seatId,
      limit: opts.limit,
      timeoutMs: opts.timeoutMs,
    });

    if (!readRes.ok) {
      seatErrors.push({ seat_id: seatId, error: readRes.error, message: readRes.message });
      if (!opts.json) {
        console.error(`[orca-group-archive] ${readRes.error}: ${readRes.message}`);
      }
      continue;
    }

    const result = readRes.data;

    // Defense-in-depth: validate returned session ID is also a whitelisted group seat
    if (result.orcaSessionId && !isAllowedGroupSeatId(result.orcaSessionId)) {
      emitErrorAndExit(
        2,
        'GROUP_ID_NOT_ALLOWED',
        `Orca returned non-group orcaSessionId "${result.orcaSessionId}" for seat "${seatId}". Aborting.`,
        { json: opts.json, extra: { rejected_group_id: result.orcaSessionId } },
      );
    }

    // Strict kind check: only collect when result.kind === "chat"
    if (result.kind !== 'chat') {
      seatErrors.push({
        seat_id: seatId,
        error: 'UNSUPPORTED_SESSION_KIND',
        message: `Skipping seat "${seatId}" because result.kind is "${String(result.kind)}" (expected "chat").`,
      });
      continue;
    }

    const entries = Array.isArray(result.entries) ? result.entries : [];
    const seatBotName = String(result.botName || result.bot || result.name || '').trim();
    const seatOccurrenceMap = new Map();
    let seatLastMsgId = existingGroupCursor.seats?.[seatId]?.last_external_msg_id || null;

    for (const entry of entries) {
      stats.fetched += 1;

      if (!entry || typeof entry !== 'object' || entry.kind !== 'message') {
        stats.skipped_non_message += 1;
        continue;
      }

      const role = String(entry.role || '').trim().toLowerCase();
      if (role !== 'user' && role !== 'assistant') {
        stats.skipped_non_message += 1;
        continue;
      }

      const explicitSender = String(entry.sender || entry.author || '').trim();
      const fallbackSender =
        explicitSender || (role === 'assistant' ? seatBotName || seatId : 'group-user');
      const cleaned = cleanEntryText(entry.text ?? entry.content ?? '', role, fallbackSender);

      if (!cleaned.content) {
        stats.skipped_empty += 1;
        continue;
      }

      // Deterministic local secret redaction before hashing & upload
      const redactedContent = redactSensitiveText(cleaned.content);
      const redactedSender = redactSensitiveText(cleaned.sender);
      const wasRedacted = redactedContent.redacted || redactedSender.redacted;
      const redactedRules = Array.from(
        new Set([...redactedContent.matched_rules, ...redactedSender.matched_rules]),
      );

      const normalizedForHash = normalizeTextForHash(redactedContent.text);
      if (!normalizedForHash) {
        stats.skipped_empty += 1;
        continue;
      }

      // Per-seat occurrence index prevents collapsing repeated short replies like "收到" in the same batch
      const occKey = `${role}|${normalizedForHash}`;
      const occ = (seatOccurrenceMap.get(occKey) || 0) + 1;
      seatOccurrenceMap.set(occKey, occ);

      const externalMsgId = computeExternalMsgId({
        projectId: opts.project,
        groupScope,
        role,
        seatId,
        normalizedText: normalizedForHash,
        occurrence: occ,
      });
      seatLastMsgId = externalMsgId;

      if (seenSet.has(externalMsgId)) {
        stats.skipped_seen += 1;
        continue;
      }

      if (batchSeenIds.has(externalMsgId)) {
        stats.deduped_in_batch += 1;
        continue;
      }
      batchSeenIds.add(externalMsgId);

      if (wasRedacted) {
        stats.redacted += 1;
      }

      const sentAt =
        typeof entry.sent_at === 'string' && entry.sent_at.trim()
          ? entry.sent_at.trim()
          : typeof entry.timestamp === 'string' && entry.timestamp.trim()
            ? entry.timestamp.trim()
            : undefined;

      candidates.push({
        external_msg_id: externalMsgId,
        source: 'group',
        thread_key: threadKey,
        sender: redactedSender.text || fallbackSender,
        content: redactedContent.text,
        ...(sentAt ? { sent_at: sentAt } : {}),
        metadata: {
          collector: 'orca-group-archive',
          source_group_id: seatId,
          ...(opts.groupLabel ? { group_label: opts.groupLabel } : {}),
          role,
          ...(result.agent ? { agent: String(result.agent) } : {}),
          ...(wasRedacted ? { local_redacted: true, local_redacted_rules: redactedRules } : {}),
        },
      });
    }

    seatMetaUpdates[seatId] = {
      last_fetched_at: runTimestamp,
      last_entry_count: entries.length,
      last_external_msg_id: seatLastMsgId,
    };
  }

  // If all requested seats failed to read from Orca, fail cleanly
  if (seatErrors.length === opts.groupIds.length && opts.groupIds.length > 0) {
    const out = {
      ok: false,
      dry_run: opts.dryRun,
      project_id: opts.project,
      group_label: opts.groupLabel || null,
      group_ids: opts.groupIds,
      ...stats,
      added: 0,
      seat_errors: seatErrors,
    };
    if (opts.json) {
      console.log(JSON.stringify(out));
    } else {
      console.error(`[orca-group-archive] Failed to read all seats (${seatErrors.length}).`);
    }
    return 1;
  }

  if (opts.dryRun) {
    const out = {
      ok: true,
      dry_run: true,
      project_id: opts.project,
      group_label: opts.groupLabel || null,
      group_ids: opts.groupIds,
      ...stats,
      added: 0,
      would_ingest: candidates.length,
      sample_external_ids: candidates.slice(0, 10).map((m) => m.external_msg_id),
      cursor_file: cursorFilePath,
      ...(seatErrors.length > 0 ? { seat_errors: seatErrors } : {}),
    };
    if (opts.json) {
      console.log(JSON.stringify(out));
    } else {
      console.log(
        `[DRY-RUN] project=${opts.project} group=${opts.groupLabel || opts.groupIds[0]} fetched=${stats.fetched} skipped_non_message=${stats.skipped_non_message} skipped_empty=${stats.skipped_empty} skipped_seen=${stats.skipped_seen} deduped_in_batch=${stats.deduped_in_batch} redacted=${stats.redacted} would_ingest=${candidates.length}`,
      );
    }
    return 0;
  }

  let networkErrorSeen = false;
  const markSeen = (externalMsgId) => {
    if (!seenSet.has(externalMsgId)) {
      seenSet.add(externalMsgId);
      seenList.push(externalMsgId);
    }
  };

  for (let offset = 0; offset < candidates.length; offset += opts.batchSize) {
    const slice = candidates.slice(offset, offset + opts.batchSize);
    const res = await postMessages(cfg, slice);

    if (res.ok) {
      stats.ingested += Number(res.data?.inserted_count ?? 0);
      stats.server_deduplicated += Number(res.data?.skipped_count ?? 0);
      for (const m of slice) {
        markSeen(m.external_msg_id);
      }
      continue;
    }

    if (res.status === 422) {
      if (slice.length === 1) {
        stats.rejected_422 += 1;
        markSeen(slice[0].external_msg_id);
        console.error(
          `[orca-group-archive] Isolated 422 (${res.error}) for external_msg_id=${slice[0].external_msg_id}; continuing.`,
        );
        continue;
      }

      // Per-message isolation fallback so one 422 poison message never blocks normal messages
      for (const singleMsg of slice) {
        const singleRes = await postMessages(cfg, [singleMsg]);
        if (singleRes.ok) {
          stats.ingested += Number(singleRes.data?.inserted_count ?? 0);
          stats.server_deduplicated += Number(singleRes.data?.skipped_count ?? 0);
          markSeen(singleMsg.external_msg_id);
        } else if (singleRes.status === 422) {
          stats.rejected_422 += 1;
          markSeen(singleMsg.external_msg_id);
          console.error(
            `[orca-group-archive] Isolated 422 (${singleRes.error}) for external_msg_id=${singleMsg.external_msg_id}; continuing.`,
          );
        } else {
          stats.failed += 1;
          if (singleRes.status === 0) networkErrorSeen = true;
          console.error(
            `[orca-group-archive] Failed single message ${singleMsg.external_msg_id} (${singleRes.error}): ${singleRes.message}`,
          );
        }
      }
      continue;
    }

    // Non-422 batch error (network, 401/403, 5xx)
    stats.failed += slice.length;
    if (res.status === 0) networkErrorSeen = true;
    console.error(
      `[orca-group-archive] Batch upload failed (${res.error}, status=${res.status}): ${res.message}`,
    );
  }

  // Persist bounded incremental cursor (never in dry-run)
  const boundedSeen =
    seenList.length > MAX_SEEN_HASHES
      ? seenList.slice(seenList.length - MAX_SEEN_HASHES)
      : seenList;

  cursorStore.groups[groupScope] = {
    project_id: opts.project,
    group_key: groupScope,
    group_label: opts.groupLabel || existingGroupCursor.group_label || '',
    seen_hashes: boundedSeen,
    seats: {
      ...(existingGroupCursor.seats || {}),
      ...seatMetaUpdates,
    },
    total_ingested: Number(existingGroupCursor.total_ingested || 0) + stats.ingested,
    updated_at: runTimestamp,
  };
  writeCursorStore(cursorFilePath, cursorStore);

  const ok = stats.failed === 0;
  const out = {
    ok,
    dry_run: false,
    project_id: opts.project,
    group_label: opts.groupLabel || null,
    group_ids: opts.groupIds,
    ...stats,
    added: stats.ingested,
    cursor_file: cursorFilePath,
    ...(seatErrors.length > 0 ? { seat_errors: seatErrors } : {}),
  };

  if (opts.json) {
    console.log(JSON.stringify(out));
  } else {
    console.log(
      `ARCHIVE project=${opts.project} group=${opts.groupLabel || opts.groupIds[0]} fetched=${stats.fetched} skipped_non_message=${stats.skipped_non_message} skipped_empty=${stats.skipped_empty} skipped_seen=${stats.skipped_seen} deduped_in_batch=${stats.deduped_in_batch} redacted=${stats.redacted} ingested=${stats.ingested} server_deduplicated=${stats.server_deduplicated} rejected_422=${stats.rejected_422} failed=${stats.failed}`,
    );
  }

  if (!ok) {
    return networkErrorSeen ? 3 : 1;
  }
  return 0;
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
})();

if (isDirectRun) {
  runArchive(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(
        `[orca-group-archive] Unexpected error: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exit(1);
    });
}
