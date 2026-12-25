#!/usr/bin/env node
/**
 * Zero-dependency cross-platform (Windows/macOS/Linux) continual-learning engine CLI.
 *
 * Implements:
 * - 0-Token throttle state machine & mtime incremental index controller
 * - Controlled high-signal memory merger (<=12 plain bullets per section)
 * - APM-20 secret/redaction & strict project_id scope isolation guardrails
 * - --dry-run preview & agent-pm upsert_project_context proposal generator
 *
 * Requires Node.js >= 20 (zero external dependencies).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA_VERSION = 1;
const DEFAULT_MIN_TURNS = 10;
const DEFAULT_MIN_MINUTES = 120;
const DEFAULT_TRIAL_DURATION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TRIAL_MIN_TURNS = 3;
const DEFAULT_TRIAL_MIN_MINUTES = 15;
const MAX_LEARNED_ITEMS_PER_SECTION = 12;
const MAX_MEMORY_ITEM_LENGTH = 240;
const MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024; // 2 MB cap per scanned log/transcript

const NO_HIGH_SIGNAL_UPDATES_MESSAGE = 'No high-signal memory updates.';
const USER_PREFERENCES_HEADING = '## Learned User Preferences';
const WORKSPACE_FACTS_HEADING = '## Learned Workspace Facts';
const DEFAULT_ECOSYSTEM_PROJECTS = ['agentpm', 'scenevoca', 'uninstaller'];

const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const VALID_CONTEXT_CATEGORIES = new Set([
  'architecture',
  'requirements',
  'repo_map',
  'testing',
  'redlines',
  'other',
]);
const VALID_KNOWLEDGE_KINDS = new Set([
  'redline',
  'topology',
  'pitfall',
  'decision',
  'playbook',
  'glossary',
]);
const VALID_PROPOSAL_ACTIONS = new Set(['create', 'update']);
const DEFAULT_MAX_KNOWLEDGE_PROPOSALS = 5;
const KNOWLEDGE_ONE_LINER_MAX_CHARS = 140;
const SOURCE_EXTENSIONS = new Set(['.jsonl', '.json', '.md', '.txt', '.log']);
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.next', '.turbo', 'coverage']);

// --- Synchronized APM-20 Secret & Redaction Rules ---

const SECRET_RULES = [
  {
    name: 'private_key_header',
    pattern: /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----/,
  },
  {
    name: 'openai_or_anthropic_key',
    pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    name: 'github_token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  },
  {
    name: 'linear_api_key',
    pattern: /\blin_api_[A-Za-z0-9]{20,}\b/,
  },
  {
    name: 'alibaba_access_key',
    pattern: /\bLTAI[A-Za-z0-9]{12,26}\b/,
  },
  {
    name: 'aws_access_key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    name: 'database_password_uri',
    pattern: /\b(?:mysql|postgres|postgresql|mongodb|redis):\/\/[^:\s/]*:[^@\s/]+@[^\s/]+/i,
  },
  {
    name: 'agent_pm_token',
    pattern: /\bapm_[a-f0-9]{32,}\b/,
  },
];

const SENSITIVE_KV_PATTERN =
  /(^|[\s,({[;"'?&])(?:(")?([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|private[_-]?key)|authorization)(")?)\s*([:=])\s*(?:(?:Bearer|Basic|Token)\s+)?(\[redacted\]|"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;)\]}&]+)/gi;

const PRIVATE_HOST_PATH_PATTERNS = [
  /(?:file:\/\/)?\/Users\/[^\s"'`<>|)\]},;]+/gi,
  /(?:file:\/\/)?\/home\/[^\s"'`<>|)\]},;]+/gi,
  /(?:file:\/\/)?\/workspace(?:\/[^\s"'`<>|)\]},;]*)?/gi,
  /[A-Za-z]:[\\/]+Users[\\/]+[^\s"'`<>|)\]},;]+/gi,
  /(?:[A-Za-z]:\\[^\s"'`<>|)\]},;]*|[^\s"'`<>|)\]},;]*[\\/])?\.pnpm[\\/][^\s"'`<>|)\]},;]+/gi,
];

const BARE_SHA40_PATTERN = /\b[0-9a-fA-F]{40}\b/g;
const BACKTICK_SEGMENT_PATTERN = /(```[\s\S]*?```|`[^`\r\n]+`)/g;
const MODULE_LOG_LINE_PATTERN =
  /^(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s+)?(?:\[(?!AC-\d+\]|x\]| \])[A-Za-z0-9_.:/@-]{2,48}\]|(?:INFO|WARN|WARNING|ERROR|DEBUG|TRACE|LOG)(?:\s*\[[A-Za-z0-9_.:/@-]{1,48}\])?:)\s+\S/i;

const EPHEMERAL_INSTRUCTION_PATTERNS = [
  /\b(?:just\s+this\s+once|this\s+time\s+only|for\s+now\s+only|temporarily\s+only|today\s+only|one-?off\s+(?:test|run|fix|hack)|just\s+for\s+this\s+(?:session|turn|test|debug))\b/i,
  /(?:仅此一次|这一次先|本次临时|临时改一下|先临时|只在这一次|仅限今天|临时调试用)/,
  /^(?:todo|fixme|hack|xxx|debug)\s*[:：]/i,
  /(?:at\s+[A-Za-z0-9_.$<>]+\s+\([^)]+:\d+:\d+\)|Traceback \(most recent call last\))/i,
];

const CONFIDENCE_OR_META_PATTERNS = [
  /\[\s*(?:high|medium|low|certain|tentative)\s*(?:confidence)?\s*\]/gi,
  /\(\s*(?:confidence|conf)\s*[:=]\s*[^)]+\)/gi,
  /\b(?:confidence|certainty)\s*[:=]\s*(?:high|medium|low|\d+%?|0?\.\d+)\b/gi,
  /\[\s*(?:高|中|低)置信(?:度)?\s*\]/g,
  /（\s*置信度\s*[:：]\s*[^）]+）/g,
  /<!--[\s\S]*?-->/g,
];

const METADATA_ONLY_LINE_PATTERN =
  /^(?:source|evidence|updated|last\s+verified|verified\s+at|run\s+id|session\s+id|confidence|timestamp|metadata)\s*[:：]/i;

const GLOBAL_MODEL_OVERRIDE_PATTERNS = [
  /(?:所有项目|全部项目|跨项目|全局默认).{0,24}(?:模型|model|opus|sonnet|claude|gemini|neon|carbon|codex|路由|执行者)/i,
  /(?:all\s+projects|every\s+project|across\s+all\s+projects|global\s+default).{0,24}(?:model|opus|sonnet|claude|gemini|neon|carbon|codex|routing)/i,
];

const BUILTIN_PROJECT_ALIASES = [
  {
    id: 'agentpm',
    patterns: [/\bagentpm\b/i, /\bagent-pm\b/i, /\bAPM-\d+\b/, /AgentPM工作群/i],
  },
  {
    id: 'scenevoca',
    patterns: [/\bscenevoca\b/i, /\bscene-voca\b/i, /\bSV-\d+\b/, /SceneVoca任务组/i],
  },
  {
    id: 'uninstaller',
    patterns: [/\buninstaller\b/i, /\bUNINST-\d+\b/, /卸载任务群/, /卸载项目/],
  },
];

// --- Utility Functions ---

function scanForSecrets(input) {
  const strings = [];
  const visited = new Set();
  const collect = (value) => {
    if (typeof value === 'string') {
      strings.push(value);
      return;
    }
    if (value === null || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (Array.isArray(value)) {
      for (const item of value) collect(item);
      return;
    }
    for (const v of Object.values(value)) collect(v);
  };
  collect(input);

  const matched = new Set();
  for (const text of strings) {
    if (!text) continue;
    for (const rule of SECRET_RULES) {
      if (rule.pattern.test(text)) {
        matched.add(rule.name);
      }
    }
  }
  return Array.from(matched);
}

function redactBody(text, options = {}) {
  if (!text) {
    return { text: text ?? '', redacted: false, redaction_reasons: [] };
  }
  const maxLength = Math.max(32, Math.floor(options.maxLength ?? 12_000));
  const logFloodThreshold = Math.max(1, Math.floor(options.logFloodLineThreshold ?? 5));
  const shouldTruncate = options.truncate !== false;
  const reasons = new Set();
  let current = text;

  let kvChanged = false;
  current = current.replace(
    SENSITIVE_KV_PATTERN,
    (match, prefix, _q1, key, _q2, _sep, rawVal) => {
      const unquoted = String(rawVal).replace(/^["']|["']$/g, '').trim();
      if (unquoted === '[redacted]') return match;
      kvChanged = true;
      return `${prefix}${key}=[redacted]`;
    },
  );
  if (kvChanged) reasons.add('sensitive_kv_redacted');

  let pathChanged = false;
  for (const pattern of PRIVATE_HOST_PATH_PATTERNS) {
    pattern.lastIndex = 0;
    current = current.replace(pattern, () => {
      pathChanged = true;
      return '[redacted-path]';
    });
  }
  if (pathChanged) reasons.add('host_path_redacted');

  let shaChanged = false;
  const parts = current.split(BACKTICK_SEGMENT_PATTERN);
  current = parts
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment;
      return segment.replace(BARE_SHA40_PATTERN, () => {
        shaChanged = true;
        return '[redacted-sha]';
      });
    })
    .join('');
  if (shaChanged) reasons.add('bare_sha_redacted');

  const lines = current.replace(/\r\n?/g, '\n').split('\n');
  let logLines = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && MODULE_LOG_LINE_PATTERN.test(trimmed)) {
      logLines += 1;
      if (logLines >= logFloodThreshold) {
        reasons.add('log_flood_detected');
        break;
      }
    }
  }

  if (current.length > maxLength) {
    reasons.add('body_too_long');
    if (shouldTruncate) {
      const suffix = '\n...[redacted-truncated]';
      const cut = Math.max(1, maxLength - suffix.length);
      current = `${current.slice(0, cut).trimEnd()}${suffix}`;
    }
  }

  const list = Array.from(reasons);
  return { text: current, redacted: list.length > 0, redaction_reasons: list };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeSourceKey(rawPath) {
  return rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');
}

function atomicWriteFileSync(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`,
  );
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8' });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.writeFileSync(filePath, content, { encoding: 'utf8' });
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }
}

function createInitialState(projectId, nowMs) {
  return {
    version: SCHEMA_VERSION,
    projectId,
    lastRunAtMs: 0,
    turnsSinceLastRun: 0,
    lastTranscriptMtimeMs: 0,
    lastProcessedId: null,
    trialMode: {
      enabled: false,
      startedAtMs: null,
      expiresAtMs: null,
      minTurns: DEFAULT_TRIAL_MIN_TURNS,
      minMinutes: DEFAULT_TRIAL_MIN_MINUTES,
    },
    updatedAt: new Date(nowMs).toISOString(),
  };
}

function createInitialIndex(projectId, nowMs) {
  return {
    version: SCHEMA_VERSION,
    projectId,
    updatedAt: new Date(nowMs).toISOString(),
    sources: {},
  };
}

function loadJsonFileOrDefault(filePath, expectedProjectId, createDefault, label) {
  if (!fs.existsSync(filePath)) {
    return { data: createDefault(), existed: false };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.error(`[continual-learning] Warning: corrupt ${label} JSON; reinitializing.`);
    return { data: createDefault(), existed: false };
  }
  if (parsed && typeof parsed.projectId === 'string' && parsed.projectId !== expectedProjectId) {
    throw new CliError(
      'PROJECT_SCOPE_MISMATCH',
      `${label} belongs to project "${parsed.projectId}", refusing to run for project "${expectedProjectId}".`,
      `Use a project-specific path (e.g. --state-file .local/${expectedProjectId}-state.json) or pass --project ${parsed.projectId}.`,
      2,
    );
  }
  return {
    data: {
      ...createDefault(),
      ...parsed,
      projectId: expectedProjectId,
    },
    existed: true,
  };
}

class CliError extends Error {
  constructor(code, message, hint = '', exitCode = 2) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.exitCode = exitCode;
  }
}

// --- Incremental Source Discovery & Index Diff ---

function discoverSources(sourceInputs, cwd) {
  const discovered = [];
  const seenKeys = new Set();

  const addFile = (absFile, rootLabel) => {
    let stat;
    try {
      stat = fs.statSync(absFile);
    } catch {
      return;
    }
    if (!stat.isFile()) return;
    const ext = path.extname(absFile).toLowerCase();
    if (!SOURCE_EXTENSIONS.has(ext)) return;

    const relToCwd = path.relative(cwd, absFile);
    const key =
      relToCwd && !relToCwd.startsWith('..') && !path.isAbsolute(relToCwd)
        ? normalizeSourceKey(relToCwd)
        : normalizeSourceKey(rootLabel);

    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    discovered.push({
      key,
      absPath: absFile,
      mtimeMs: Math.floor(stat.mtimeMs),
      size: stat.size,
      id: path.basename(absFile, ext),
    });
  };

  const walkDir = (dirPath, rootBase) => {
    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walkDir(path.join(dirPath, entry.name), rootBase);
      } else if (entry.isFile()) {
        const absFile = path.join(dirPath, entry.name);
        const rel = path.relative(rootBase, absFile);
        addFile(absFile, path.join(path.basename(rootBase), rel));
      }
    }
  };

  for (const input of sourceInputs) {
    const abs = path.isAbsolute(input) ? input : path.resolve(cwd, input);
    if (!fs.existsSync(abs)) {
      continue;
    }
    const stat = fs.statSync(abs);
    if (stat.isFile()) {
      addFile(abs, path.basename(abs));
    } else if (stat.isDirectory()) {
      walkDir(abs, abs);
    }
  }

  discovered.sort((a, b) => a.key.localeCompare(b.key));
  return discovered;
}

function diffIncrementalIndex(index, discovered, options = {}) {
  const pruneMissing = options.pruneMissing !== false;
  const discoveredByKey = new Map();
  for (const item of discovered) {
    discoveredByKey.set(item.key, item);
  }

  const changedSources = [];
  const unchangedKeys = [];
  let latestMtimeMs = 0;
  let latestChangedMtimeMs = 0;

  for (const source of discovered) {
    if (source.mtimeMs > latestMtimeMs) latestMtimeMs = source.mtimeMs;
    const existing = index.sources[source.key];
    if (!existing) {
      changedSources.push({ ...source, changeReason: 'new' });
      if (source.mtimeMs > latestChangedMtimeMs) latestChangedMtimeMs = source.mtimeMs;
    } else if (source.mtimeMs > existing.mtimeMs) {
      changedSources.push({ ...source, changeReason: 'mtime_advanced' });
      if (source.mtimeMs > latestChangedMtimeMs) latestChangedMtimeMs = source.mtimeMs;
    } else if (source.size !== existing.size) {
      changedSources.push({ ...source, changeReason: 'size_changed' });
      if (source.mtimeMs > latestChangedMtimeMs) latestChangedMtimeMs = source.mtimeMs;
    } else {
      unchangedKeys.push(source.key);
    }
  }

  const prunedKeys = [];
  if (pruneMissing) {
    for (const key of Object.keys(index.sources)) {
      if (!discoveredByKey.has(key)) {
        prunedKeys.push(key);
      }
    }
  }

  return {
    changedSources,
    unchangedKeys,
    prunedKeys,
    latestMtimeMs,
    latestChangedMtimeMs,
  };
}

function applyIndexUpdates(index, discovered, nowMs, pruneMissing = true) {
  const diff = diffIncrementalIndex(index, discovered, { pruneMissing });
  const nowIso = new Date(nowMs).toISOString();
  const nextSources = {};

  for (const [key, entry] of Object.entries(index.sources)) {
    if (!diff.prunedKeys.includes(key)) {
      nextSources[key] = entry;
    }
  }

  for (const source of diff.changedSources) {
    let contentHash;
    if (source.absPath && fs.existsSync(source.absPath) && source.size <= MAX_SOURCE_FILE_BYTES) {
      try {
        const buf = fs.readFileSync(source.absPath);
        contentHash = `sha256:${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}`;
      } catch {
        // ignore hash errors
      }
    }
    nextSources[source.key] = {
      id: source.id ?? null,
      mtimeMs: source.mtimeMs,
      size: source.size,
      lastProcessedAt: nowIso,
      ...(contentHash ? { contentHash } : {}),
    };
  }

  return {
    nextIndex: {
      version: SCHEMA_VERSION,
      projectId: index.projectId,
      updatedAt: nowIso,
      sources: nextSources,
    },
    diff,
  };
}

// --- 0-Token Throttle Gate ---

function evaluateThrottleGate({
  state,
  nowMs,
  changedSourcesCount,
  latestSourceMtimeMs,
  currentSessionId = null,
  recordTurn = false,
  loopActive = false,
  force = false,
  minTurns = DEFAULT_MIN_TURNS,
  minMinutes = DEFAULT_MIN_MINUTES,
}) {
  const trialMode = {
    enabled: Boolean(state.trialMode?.enabled),
    startedAtMs: state.trialMode?.startedAtMs ?? null,
    expiresAtMs: state.trialMode?.expiresAtMs ?? null,
    minTurns: state.trialMode?.minTurns ?? DEFAULT_TRIAL_MIN_TURNS,
    minMinutes: state.trialMode?.minMinutes ?? DEFAULT_TRIAL_MIN_MINUTES,
  };

  let trialActive = false;
  let trialExpiredFallback = false;
  if (trialMode.enabled) {
    if (trialMode.expiresAtMs !== null && nowMs >= trialMode.expiresAtMs) {
      trialMode.enabled = false;
      trialExpiredFallback = true;
    } else {
      trialActive = true;
    }
  }

  const effectiveMinTurns = trialActive ? trialMode.minTurns : minTurns;
  const effectiveMinMinutes = trialActive ? trialMode.minMinutes : minMinutes;

  const nextTurns = recordTurn && !loopActive ? state.turnsSinceLastRun + 1 : state.turnsSinceLastRun;
  const nextState = {
    ...state,
    turnsSinceLastRun: nextTurns,
    trialMode,
    updatedAt: new Date(nowMs).toISOString(),
  };

  const elapsedMinutes =
    state.lastRunAtMs > 0 ? Math.max(0, (nowMs - state.lastRunAtMs) / 60_000) : null;
  const remainingTurns = Math.max(0, effectiveMinTurns - nextTurns);
  const remainingMinutes =
    elapsedMinutes === null ? 0 : Math.max(0, Math.ceil(effectiveMinMinutes - elapsedMinutes));

  const base = {
    tokensUsed: 0,
    effectiveMinTurns,
    effectiveMinMinutes,
    trialActive,
    trialExpiredFallback,
    turnsSinceLastRun: nextTurns,
    elapsedMinutes: elapsedMinutes === null ? null : Number(elapsedMinutes.toFixed(2)),
    remainingTurns,
    remainingMinutes,
    nextState,
  };

  if (loopActive) {
    return { ...base, shouldTrigger: false, reason: 'loop_active_skip' };
  }

  const hasMtimeAdvance =
    changedSourcesCount > 0 && latestSourceMtimeMs > state.lastTranscriptMtimeMs;

  if (force) {
    return { ...base, shouldTrigger: true, reason: 'forced' };
  }

  if (
    currentSessionId &&
    state.lastProcessedId &&
    currentSessionId === state.lastProcessedId &&
    !hasMtimeAdvance
  ) {
    return { ...base, shouldTrigger: false, reason: 'already_processed' };
  }

  if (!hasMtimeAdvance) {
    return { ...base, shouldTrigger: false, reason: 'no_mtime_advance' };
  }

  if (nextTurns < effectiveMinTurns) {
    return { ...base, shouldTrigger: false, reason: 'min_turns_not_met' };
  }

  if (elapsedMinutes !== null && elapsedMinutes < effectiveMinMinutes) {
    return { ...base, shouldTrigger: false, reason: 'min_minutes_not_met' };
  }

  return { ...base, shouldTrigger: true, reason: 'triggered', remainingTurns: 0, remainingMinutes: 0 };
}

// --- Memory Document Parsing, Validation, Extraction & Merging ---

function stripConfidenceAndMeta(raw) {
  let text = String(raw ?? '')
    .replace(/\r\n?/g, ' ')
    .replace(/^\s*[-*+•]\s+/, '')
    .replace(/^\s*\d+[.)]\s+/, '')
    .trim();
  for (const pattern of CONFIDENCE_OR_META_PATTERNS) {
    text = text.replace(pattern, '');
  }
  return text.replace(/\s{2,}/g, ' ').trim();
}

function buildSafePreview(raw) {
  const sanitized = redactBody(String(raw ?? '').replace(/\r\n?/g, ' ').trim(), { maxLength: 96 });
  if (scanForSecrets(sanitized.text).length > 0) {
    return '[redacted-secret-candidate]';
  }
  return sanitized.text.slice(0, 96);
}

function validateMemoryCandidate(rawText, { projectId, knownProjects = [] }) {
  const rawPreview = buildSafePreview(rawText);

  const secretHits = scanForSecrets(rawText);
  if (secretHits.length > 0) {
    return { ok: false, reason: `secret_detected:${secretHits[0]}`, rawPreview };
  }

  SENSITIVE_KV_PATTERN.lastIndex = 0;
  const kvMatch = SENSITIVE_KV_PATTERN.exec(rawText);
  if (kvMatch) {
    const val = String(kvMatch[6] ?? '').replace(/^["']|["']$/g, '').trim();
    if (val !== '[redacted]') {
      return { ok: false, reason: 'sensitive_kv_blocked', rawPreview };
    }
  }

  for (const pattern of PRIVATE_HOST_PATH_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(rawText)) {
      return { ok: false, reason: 'host_path_blocked', rawPreview };
    }
  }

  const redactionCheck = redactBody(rawText, { maxLength: MAX_MEMORY_ITEM_LENGTH * 2, truncate: false });
  if (redactionCheck.redaction_reasons.includes('sensitive_kv_redacted')) {
    return { ok: false, reason: 'sensitive_kv_blocked', rawPreview };
  }
  if (redactionCheck.redaction_reasons.includes('host_path_redacted')) {
    return { ok: false, reason: 'host_path_blocked', rawPreview };
  }
  if (redactionCheck.redaction_reasons.includes('log_flood_detected')) {
    return { ok: false, reason: 'log_flood_blocked', rawPreview };
  }

  const cleaned = stripConfidenceAndMeta(rawText);
  if (!cleaned || cleaned.length < 6) {
    return { ok: false, reason: 'too_short_or_empty', rawPreview };
  }
  if (cleaned.length > MAX_MEMORY_ITEM_LENGTH) {
    return { ok: false, reason: 'too_verbose', rawPreview };
  }
  if (METADATA_ONLY_LINE_PATTERN.test(cleaned)) {
    return { ok: false, reason: 'metadata_line_blocked', rawPreview };
  }

  for (const pattern of EPHEMERAL_INSTRUCTION_PATTERNS) {
    if (pattern.test(cleaned)) {
      return { ok: false, reason: 'ephemeral_instruction', rawPreview };
    }
  }

  for (const pattern of GLOBAL_MODEL_OVERRIDE_PATTERNS) {
    if (pattern.test(cleaned)) {
      return { ok: false, reason: 'cross_project_model_override', rawPreview };
    }
  }

  const normalizedProjectId = projectId.toLowerCase();
  const knownIds = new Set([
    ...DEFAULT_ECOSYSTEM_PROJECTS,
    ...knownProjects.map((p) => p.toLowerCase()),
  ]);

  for (const alias of BUILTIN_PROJECT_ALIASES) {
    if (alias.id === normalizedProjectId || !knownIds.has(alias.id)) continue;
    if (alias.patterns.some((p) => p.test(cleaned))) {
      return { ok: false, reason: `cross_project_contamination:${alias.id}`, rawPreview };
    }
  }

  for (const otherProject of knownIds) {
    if (otherProject === normalizedProjectId) continue;
    if (BUILTIN_PROJECT_ALIASES.some((a) => a.id === otherProject)) continue;
    if (new RegExp(`\\b${escapeRegExp(otherProject)}\\b`, 'i').test(cleaned)) {
      return { ok: false, reason: `cross_project_contamination:${otherProject}`, rawPreview };
    }
  }

  return { ok: true, text: cleaned };
}

function normalizeForComparison(text) {
  return text
    .toLowerCase()
    .replace(/[`'"*_~()[\]{}.,;:!?，。；：！？（）【】、/\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTokens(text) {
  const tokens = new Set();
  const lower = text.toLowerCase();
  for (const w of lower.match(/[a-z0-9_.:/-]{2,}/g) ?? []) {
    tokens.add(w);
  }
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

function computeTokenSimilarity(a, b) {
  const setA = extractTokens(a);
  const setB = extractTokens(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function extractTopicPrefix(text) {
  const match = /^([^:：]{2,48})[:：]\s+\S/.exec(text.trim());
  return match ? normalizeForComparison(match[1]) : null;
}

function parseMemoryDocument(markdown) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const sections = {
    learned_user_preferences: [],
    learned_workspace_facts: [],
  };
  const keptBefore = [];
  const keptAfter = [];
  let currentSection = null;
  let seenManagedSection = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === USER_PREFERENCES_HEADING) {
      currentSection = 'learned_user_preferences';
      seenManagedSection = true;
      continue;
    }
    if (trimmed === WORKSPACE_FACTS_HEADING) {
      currentSection = 'learned_workspace_facts';
      seenManagedSection = true;
      continue;
    }
    if (/^##\s+/.test(trimmed)) {
      currentSection = null;
    }
    if (currentSection) {
      const m = /^\s*[-*+]\s+(.+)$/.exec(line);
      if (m) {
        const cleaned = stripConfidenceAndMeta(m[1]);
        if (cleaned) sections[currentSection].push(cleaned);
      }
      continue;
    }
    if (!seenManagedSection) keptBefore.push(line);
    else keptAfter.push(line);
  }

  return {
    sections,
    preamble: keptBefore.join('\n').trimEnd(),
    trailing: keptAfter.join('\n').trim(),
    hasManagedSections: seenManagedSection,
  };
}

function renderMemoryDocument(sections, { preamble = '', trailing = '', projectId, maxItemsPerSection = MAX_LEARNED_ITEMS_PER_SECTION } = {}) {
  const cap = Math.max(1, Math.min(MAX_LEARNED_ITEMS_PER_SECTION, maxItemsPerSection));
  const prefs = sections.learned_user_preferences.slice(0, cap);
  const facts = sections.learned_workspace_facts.slice(0, cap);

  const prefBlock = [
    USER_PREFERENCES_HEADING,
    ...prefs.map((item) => `- ${item}`),
  ].join('\n');

  const factBlock = [
    WORKSPACE_FACTS_HEADING,
    ...facts.map((item) => `- ${item}`),
  ].join('\n');

  const parts = [];
  const cleanPreamble = preamble.trimEnd();
  if (cleanPreamble) {
    parts.push(cleanPreamble);
  } else {
    parts.push(projectId ? `# PROJECT_MEMORY (${projectId})` : '# PROJECT_MEMORY');
  }
  parts.push(prefBlock);
  parts.push(factBlock);

  const cleanTrailing = trailing.trim();
  if (cleanTrailing) parts.push(cleanTrailing);

  return `${parts.join('\n\n')}\n`;
}

function mergeMemoryUpdates(existingMarkdown, candidates, { projectId, knownProjects = [], maxItemsPerSection = MAX_LEARNED_ITEMS_PER_SECTION }) {
  const cap = Math.max(1, Math.min(MAX_LEARNED_ITEMS_PER_SECTION, maxItemsPerSection));
  const parsed = parseMemoryDocument(existingMarkdown);
  const nextSections = {
    learned_user_preferences: [...parsed.sections.learned_user_preferences],
    learned_workspace_facts: [...parsed.sections.learned_workspace_facts],
  };

  const added = [];
  const updated = [];
  const deduplicated = [];
  const evicted = [];
  const rejected = [];

  for (const sectionKey of ['learned_user_preferences', 'learned_workspace_facts']) {
    while (nextSections[sectionKey].length > cap) {
      const removed = nextSections[sectionKey].shift();
      if (removed) evicted.push({ section: sectionKey, text: removed });
    }
  }

  for (const candidate of candidates) {
    const validation = validateMemoryCandidate(candidate.text, { projectId, knownProjects });
    if (!validation.ok) {
      rejected.push({
        section: candidate.section,
        rawPreview: validation.rawPreview,
        reason: validation.reason,
      });
      continue;
    }

    const text = validation.text;
    const list = nextSections[candidate.section];
    const normCandidate = normalizeForComparison(text);
    const candidatePrefix = candidate.updateKey
      ? normalizeForComparison(candidate.updateKey)
      : extractTopicPrefix(text);

    let matchedIdx = -1;
    let bestSimilarity = 0;
    let matchedByTopic = false;

    for (let i = 0; i < list.length; i += 1) {
      const existing = list[i];
      const normExisting = normalizeForComparison(existing);
      if (normExisting === normCandidate) {
        matchedIdx = i;
        bestSimilarity = 1;
        break;
      }

      const existingPrefix = extractTopicPrefix(existing);
      if (candidatePrefix && existingPrefix && candidatePrefix === existingPrefix) {
        matchedIdx = i;
        bestSimilarity = Math.max(bestSimilarity, computeTokenSimilarity(existing, text));
        matchedByTopic = true;
        break;
      }

      const sim = computeTokenSimilarity(existing, text);
      if (sim > bestSimilarity) {
        bestSimilarity = sim;
        if (sim >= 0.72) matchedIdx = i;
      }
    }

    if (matchedIdx !== -1) {
      const existing = list[matchedIdx];
      if ((bestSimilarity >= 0.88 && !matchedByTopic) || normalizeForComparison(existing) === normCandidate) {
        deduplicated.push({ section: candidate.section, text, matchedExisting: existing });
        continue;
      }
      list[matchedIdx] = text;
      updated.push({ section: candidate.section, previous: existing, next: text });
      continue;
    }

    if (list.length >= cap) {
      const removed = list.shift();
      if (removed) evicted.push({ section: candidate.section, text: removed });
    }
    list.push(text);
    added.push({ section: candidate.section, text });
  }

  const changed = added.length > 0 || updated.length > 0 || evicted.length > 0;
  const renderedDocument = changed
    ? renderMemoryDocument(nextSections, {
        preamble: parsed.preamble,
        trailing: parsed.trailing,
        projectId,
        maxItemsPerSection: cap,
      })
    : existingMarkdown;

  return {
    changed,
    message: changed
      ? `Updated memory (${added.length} added, ${updated.length} updated, ${deduplicated.length} deduplicated, ${rejected.length} rejected).`
      : NO_HIGH_SIGNAL_UPDATES_MESSAGE,
    sections: nextSections,
    added,
    updated,
    deduplicated,
    evicted,
    rejected,
    renderedDocument,
  };
}

function normalizeCandidatesPayload(payload, expectedProjectId) {
  if (!payload || typeof payload !== 'object') {
    throw new CliError('INVALID_CANDIDATES', 'Candidates payload must be a JSON object.', '', 2);
  }
  if (payload.project_id && payload.project_id !== expectedProjectId) {
    throw new CliError(
      'PROJECT_SCOPE_MISMATCH',
      `Candidates payload project_id "${payload.project_id}" does not match --project "${expectedProjectId}".`,
      `Verify the target project or pass --project ${payload.project_id}.`,
      2,
    );
  }

  const out = [];
  const pushList = (list, section) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (typeof entry === 'string') {
        out.push({ section, text: entry });
      } else if (entry && typeof entry === 'object' && typeof entry.text === 'string') {
        out.push({
          section,
          text: entry.text,
          ...(typeof entry.updateKey === 'string' ? { updateKey: entry.updateKey } : {}),
        });
      }
    }
  };

  pushList(payload.learned_user_preferences, 'learned_user_preferences');
  pushList(payload.learned_workspace_facts, 'learned_workspace_facts');
  pushList(payload.preferences, 'learned_user_preferences');
  pushList(payload.facts, 'learned_workspace_facts');

  if (Array.isArray(payload.candidates)) {
    for (const item of payload.candidates) {
      if (
        item &&
        typeof item === 'object' &&
        (item.section === 'learned_user_preferences' || item.section === 'learned_workspace_facts') &&
        typeof item.text === 'string'
      ) {
        out.push({
          section: item.section,
          text: item.text,
          ...(typeof item.updateKey === 'string' ? { updateKey: item.updateKey } : {}),
        });
      }
    }
  }
  return out;
}

function extractCandidatesFromText(content, sourceProjectId) {
  const extracted = [];
  const parsedDoc = parseMemoryDocument(content);
  for (const item of parsedDoc.sections.learned_user_preferences) {
    extracted.push({ section: 'learned_user_preferences', text: item });
  }
  for (const item of parsedDoc.sections.learned_workspace_facts) {
    extracted.push({ section: 'learned_workspace_facts', text: item });
  }

  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const prefMatch =
      /^(?:[-*+]\s+)?(?:USER_PREFERENCE|LEARNED_USER_PREFERENCE|PREFERENCE|用户偏好|偏好)\s*[:：]\s*(.+)$/i.exec(
        trimmed,
      );
    if (prefMatch) {
      extracted.push({ section: 'learned_user_preferences', text: prefMatch[1].trim() });
      continue;
    }

    const factMatch =
      /^(?:[-*+]\s+)?(?:WORKSPACE_FACT|LEARNED_WORKSPACE_FACT|FACT|工作区事实|仓库事实)\s*[:：]\s*(.+)$/i.exec(
        trimmed,
      );
    if (factMatch) {
      extracted.push({ section: 'learned_workspace_facts', text: factMatch[1].trim() });
      continue;
    }
  }
  return { extracted, sourceProjectId };
}

function extractCandidatesFromSources(changedSources, expectedProjectId) {
  const candidates = [];
  for (const source of changedSources) {
    if (!source.absPath || !fs.existsSync(source.absPath)) continue;
    if (source.size > MAX_SOURCE_FILE_BYTES) continue;

    let raw;
    try {
      raw = fs.readFileSync(source.absPath, 'utf8');
    } catch {
      continue;
    }

    const ext = path.extname(source.absPath).toLowerCase();
    if (ext === '.json') {
      try {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object') {
          if (obj.project_id && obj.project_id !== expectedProjectId) {
            continue;
          }
          candidates.push(...normalizeCandidatesPayload(obj, expectedProjectId));
        }
      } catch {
        // Fallback to plain text scan
        candidates.push(...extractCandidatesFromText(raw, expectedProjectId).extracted);
      }
      continue;
    }

    if (ext === '.jsonl') {
      const lines = raw.replace(/\r\n?/g, '\n').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed);
          if (obj && typeof obj === 'object') {
            if (obj.project_id && obj.project_id !== expectedProjectId) {
              continue;
            }
            if (
              obj.learned_user_preferences ||
              obj.learned_workspace_facts ||
              obj.preferences ||
              obj.facts ||
              obj.candidates
            ) {
              candidates.push(...normalizeCandidatesPayload(obj, expectedProjectId));
            }
            if (typeof obj.text === 'string') {
              candidates.push(...extractCandidatesFromText(obj.text, expectedProjectId).extracted);
            }
            if (typeof obj.content === 'string') {
              candidates.push(...extractCandidatesFromText(obj.content, expectedProjectId).extracted);
            }
            if (typeof obj.summary === 'string') {
              candidates.push(...extractCandidatesFromText(obj.summary, expectedProjectId).extracted);
            }
          }
        } catch {
          candidates.push(...extractCandidatesFromText(trimmed, expectedProjectId).extracted);
        }
      }
      continue;
    }

    candidates.push(...extractCandidatesFromText(raw, expectedProjectId).extracted);
  }
  return candidates;
}

function sanitizeRepoSlug(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^@[^/]+\//, '')
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  if (!cleaned) return '';
  const safeStart = /^[a-z0-9]/.test(cleaned) ? cleaned : `r-${cleaned}`;
  return safeStart.slice(0, 38).replace(/[-_]+$/g, '') || 'repo';
}

function buildRepoScopedMemorySlug(repoSlug) {
  const safeRepo = sanitizeRepoSlug(repoSlug);
  if (!safeRepo) return 'continual-learning-memory';
  return `continual-learning-memory-${safeRepo}`.slice(0, 64).replace(/[-_]+$/g, '');
}

function resolveRepoIdentity({ explicitRepo, targetFile, projectId }) {
  if (explicitRepo && String(explicitRepo).trim()) {
    const repoName = String(explicitRepo).trim();
    return {
      repoName,
      repoSlug: sanitizeRepoSlug(repoName) || sanitizeRepoSlug(projectId) || 'repo',
      explicit: true,
    };
  }
  const targetDir = targetFile ? path.dirname(path.resolve(targetFile)) : '';
  if (targetDir) {
    const pkgPath = path.join(targetDir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg && typeof pkg.name === 'string' && pkg.name.trim()) {
          const rawName = pkg.name.trim().replace(/^@[^/]+\//, '');
          const slug = sanitizeRepoSlug(rawName);
          if (slug) {
            return { repoName: rawName, repoSlug: slug, explicit: false };
          }
        }
      } catch {
        // ignore invalid package.json
      }
    }
    if (fs.existsSync(path.join(targetDir, '.git'))) {
      const base = path.basename(targetDir);
      const slug = sanitizeRepoSlug(base);
      if (slug && !/^(?:tmp|temp|var|folders|apm\d+-)/.test(slug)) {
        return { repoName: base, repoSlug: slug, explicit: false };
      }
    }
  }
  const fallback = String(projectId || 'repo').trim();
  return {
    repoName: fallback,
    repoSlug: sanitizeRepoSlug(fallback) || 'repo',
    explicit: false,
  };
}

function deriveKnowledgeOneLiner(raw, fallback = '') {
  const src = String(raw || fallback || '').replace(/\s+/g, ' ').trim();
  if (!src) return '';
  const chars = Array.from(src);
  if (chars.length <= KNOWLEDGE_ONE_LINER_MAX_CHARS) return src;
  return `${chars.slice(0, KNOWLEDGE_ONE_LINER_MAX_CHARS - 1).join('').trimEnd()}…`;
}

function inferAtomicKnowledgeKind(text) {
  if (
    /\b(?:never|avoid|do\s+not|don't|pitfall|bug|crash|error|broken|regression|corrupt|leak|fail|forbid|prohibit)\b/i.test(
      text,
    ) ||
    /(?:踩坑|避坑|严禁|禁止|不要|切忌|报错|崩溃|故障|泄漏|污染|死锁|冲突)/.test(text)
  ) {
    return 'pitfall';
  }
  return 'playbook';
}

function inferAtomicKnowledgeCategory(text, kind) {
  if (/\b(?:test|vitest|pytest|smoke|e2e|assert|coverage)\b/i.test(text) || /(?:单测|测试|回归|冒烟)/.test(text)) {
    return 'testing';
  }
  if (/\b(?:build|compile|monorepo|workspace|dependency|architecture|sqlite|fts5)\b/i.test(text) || /(?:架构|编译|构建|依赖顺序)/.test(text)) {
    return 'architecture';
  }
  return kind === 'pitfall' ? 'other' : 'other';
}

function buildAtomicProposalSlug(repoSlug, text) {
  const hash = crypto.createHash('sha256').update(`${repoSlug}\n${text.toLowerCase().trim()}`).digest('hex').slice(0, 8);
  const topicMatch = /^([A-Za-z0-9][A-Za-z0-9 _/-]{1,30}):\s+/.exec(text.trim());
  const rawTopic = topicMatch ? topicMatch[1] : text.slice(0, 28);
  const topicPart = rawTopic
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);
  const shortRepo = sanitizeRepoSlug(repoSlug).slice(0, 18) || 'repo';
  const slug = topicPart ? `cl-${shortRepo}-${topicPart}-${hash}` : `cl-${shortRepo}-${hash}`;
  return slug.slice(0, 64).replace(/[-_]+$/g, '');
}

function dedupeTagList(tags) {
  const seen = new Set();
  const out = [];
  for (const raw of tags || []) {
    const t = String(raw || '').trim().slice(0, 40);
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

function buildProjectContextCandidate({ projectId, sections, slug, repo, title, category, tags }) {
  if (!PROJECT_ID_RE.test(projectId)) {
    throw new CliError('INVALID_PROJECT_ID', `Invalid project id "${projectId}".`, '', 2);
  }
  const explicitRepo = repo && String(repo).trim() ? String(repo).trim() : null;
  const resolvedSlug =
    slug || (explicitRepo ? buildRepoScopedMemorySlug(explicitRepo) : 'continual-learning-memory');
  if (!SLUG_RE.test(resolvedSlug)) {
    throw new CliError('INVALID_SLUG', `Invalid context slug "${resolvedSlug}".`, '', 2);
  }
  const resolvedCategory = category || 'other';
  if (!VALID_CONTEXT_CATEGORIES.has(resolvedCategory)) {
    throw new CliError(
      'INVALID_CATEGORY',
      `Invalid category "${resolvedCategory}". Expected one of: ${Array.from(VALID_CONTEXT_CATEGORIES).join(', ')}.`,
      '',
      2,
    );
  }

  const contentRaw = renderMemoryDocument(sections, { projectId });
  const secretHits = scanForSecrets(contentRaw);
  if (secretHits.length > 0) {
    throw new CliError(
      'SECRET_LEAK_DETECTED',
      `Refusing to emit project context candidate: secret detected (${secretHits.join(', ')}).`,
      'Remove secret-bearing lines from the memory document before generating a context block.',
      2,
    );
  }

  const redacted = redactBody(contentRaw, { maxLength: 190_000 });
  const prefCount = sections.learned_user_preferences.length;
  const factCount = sections.learned_workspace_facts.length;
  const defaultTags = explicitRepo
    ? dedupeTagList(['continual-learning', 'memory', projectId, sanitizeRepoSlug(explicitRepo)])
    : ['continual-learning', 'memory', projectId];

  const payload = {
    project_id: projectId,
    slug: resolvedSlug,
    title:
      title ||
      (explicitRepo
        ? `Long-Term Memory (${projectId} / ${explicitRepo})`
        : `Long-Term Memory (${projectId})`),
    category: resolvedCategory,
    summary: `Auto-maintained high-signal memory for ${explicitRepo ? `${projectId}/${explicitRepo}` : projectId}: ${prefCount} preferences, ${factCount} workspace facts (capped at <=${MAX_LEARNED_ITEMS_PER_SECTION} per section).`,
    content: redacted.text,
    tags: tags && tags.length > 0 ? dedupeTagList(tags) : defaultTags,
  };
  if (explicitRepo) {
    payload.applies_to = { repos: [explicitRepo], modules: [], capabilities: [] };
  }
  return payload;
}

function buildRepoKnowledgeProposal({
  projectId,
  sections,
  mergeResult,
  repoIdentity,
  slug,
  title,
  kind,
  category,
  action,
  tags,
  sourceRunId,
  sourceTaskKeys,
}) {
  if (!PROJECT_ID_RE.test(projectId)) {
    throw new CliError('INVALID_PROJECT_ID', `Invalid project id "${projectId}".`, '', 2);
  }
  const resolvedAction = action || 'create';
  if (!VALID_PROPOSAL_ACTIONS.has(resolvedAction)) {
    throw new CliError(
      'INVALID_PROPOSAL_ACTION',
      `Invalid --proposal-action "${resolvedAction}". Expected create or update.`,
      '',
      2,
    );
  }
  const resolvedSlug = slug || buildRepoScopedMemorySlug(repoIdentity.repoSlug);
  if (!SLUG_RE.test(resolvedSlug)) {
    throw new CliError('INVALID_SLUG', `Invalid knowledge proposal slug "${resolvedSlug}".`, '', 2);
  }
  const resolvedKind = kind || 'playbook';
  if (!VALID_KNOWLEDGE_KINDS.has(resolvedKind)) {
    throw new CliError(
      'INVALID_KNOWLEDGE_KIND',
      `Invalid knowledge kind "${resolvedKind}". Expected one of: ${Array.from(VALID_KNOWLEDGE_KINDS).join(', ')}.`,
      '',
      2,
    );
  }
  const resolvedCategory = category || 'other';
  if (!VALID_CONTEXT_CATEGORIES.has(resolvedCategory)) {
    throw new CliError(
      'INVALID_CATEGORY',
      `Invalid category "${resolvedCategory}". Expected one of: ${Array.from(VALID_CONTEXT_CATEGORIES).join(', ')}.`,
      '',
      2,
    );
  }

  const contentRaw = renderMemoryDocument(sections, { projectId });
  const secretHits = scanForSecrets(contentRaw);
  if (secretHits.length > 0) {
    throw new CliError(
      'SECRET_LEAK_DETECTED',
      `Refusing to emit knowledge proposal: secret detected (${secretHits.join(', ')}).`,
      'Remove secret-bearing lines from the memory document before proposing to AgentPM.',
      2,
    );
  }

  const redacted = redactBody(contentRaw, { maxLength: 190_000 });
  const prefCount = sections.learned_user_preferences.length;
  const factCount = sections.learned_workspace_facts.length;
  const addedCount = mergeResult ? mergeResult.added.length : 0;
  const updatedCount = mergeResult ? mergeResult.updated.length : 0;
  const resolvedTitle = title || `Repo Memory (${repoIdentity.repoName})`;
  const summary = `Repo-isolated long-term memory for ${repoIdentity.repoName} (${projectId}): ${prefCount} preferences, ${factCount} workspace facts (one-way bridge; <=${MAX_LEARNED_ITEMS_PER_SECTION} per section).`;
  const rationale = mergeResult
    ? `One-way bridge from ${repoIdentity.repoName} PROJECT_MEMORY.md after net changes (+${addedCount} added, ~${updatedCount} updated).`
    : `One-way repo-isolated memory proposal exported from ${repoIdentity.repoName} PROJECT_MEMORY.md.`;

  const proposal = {
    project_id: projectId,
    action: resolvedAction,
    target_slug: resolvedSlug,
    title: resolvedTitle.slice(0, 160),
    kind: resolvedKind,
    category: resolvedCategory,
    priority: 2,
    one_liner: deriveKnowledgeOneLiner(summary, resolvedTitle),
    summary: summary.slice(0, 500),
    content: redacted.text,
    tags:
      tags && tags.length > 0
        ? dedupeTagList(tags)
        : dedupeTagList(['continual-learning', 'memory', projectId, repoIdentity.repoSlug]),
    applies_to: {
      repos: [repoIdentity.repoName],
      modules: [],
      capabilities: [],
    },
    rationale: rationale.slice(0, 2000),
  };

  if (Array.isArray(sourceTaskKeys) && sourceTaskKeys.length > 0) {
    proposal.source_task_keys = dedupeTagList(sourceTaskKeys.map((k) => String(k).toUpperCase()));
  }
  if (sourceRunId) {
    proposal.source_run_id = String(sourceRunId).trim();
  }
  return proposal;
}

function buildAtomicKnowledgeProposals({
  projectId,
  mergeResult,
  repoIdentity,
  action,
  maxProposals = DEFAULT_MAX_KNOWLEDGE_PROPOSALS,
  tags,
  sourceRunId,
  sourceTaskKeys,
}) {
  if (!mergeResult || !mergeResult.changed) {
    return { proposals: [], cappedCount: 0 };
  }
  const resolvedAction = action || 'create';
  if (!VALID_PROPOSAL_ACTIONS.has(resolvedAction)) {
    throw new CliError(
      'INVALID_PROPOSAL_ACTION',
      `Invalid --proposal-action "${resolvedAction}". Expected create or update.`,
      '',
      2,
    );
  }

  const netChanges = [
    ...mergeResult.added.map((entry) => ({
      changeType: 'added',
      section: entry.section,
      text: entry.text,
      previous: null,
    })),
    ...mergeResult.updated.map((entry) => ({
      changeType: 'updated',
      section: entry.section,
      text: entry.next,
      previous: entry.previous,
    })),
  ];

  const cap = Math.max(1, Math.min(20, Number(maxProposals) || DEFAULT_MAX_KNOWLEDGE_PROPOSALS));
  const selected = netChanges.slice(0, cap);
  const cappedCount = Math.max(0, netChanges.length - selected.length);
  const seenSlugs = new Set();
  const proposals = [];

  for (const item of selected) {
    const secretHits = scanForSecrets(item.text);
    if (secretHits.length > 0) {
      throw new CliError(
        'SECRET_LEAK_DETECTED',
        `Refusing to emit atomic knowledge proposal: secret detected (${secretHits.join(', ')}).`,
        'Sanitize candidate text before emitting proposals.',
        2,
      );
    }

    const kind = inferAtomicKnowledgeKind(item.text);
    const category = inferAtomicKnowledgeCategory(item.text, kind);
    let slug = buildAtomicProposalSlug(repoIdentity.repoSlug, item.text);
    let suffix = 2;
    while (seenSlugs.has(slug)) {
      slug = `${slug.slice(0, 60)}-${suffix++}`;
    }
    seenSlugs.add(slug);

    const sectionLabel =
      item.section === 'learned_user_preferences'
        ? 'Learned User Preferences'
        : 'Learned Workspace Facts';
    const sectionTag =
      item.section === 'learned_user_preferences' ? 'user-preference' : 'workspace-fact';

    const topicPrefix = /^([^:：]{2,48})[:：]\s+(.+)$/.exec(item.text.trim());
    const baseTitle = topicPrefix
      ? `${topicPrefix[1].trim()} (${repoIdentity.repoName})`
      : `${deriveKnowledgeOneLiner(item.text, 'Learned Rule').slice(0, 80)} (${repoIdentity.repoName})`;
    const contentLines = [
      `# ${baseTitle}`,
      '',
      `- Repo: \`${repoIdentity.repoName}\``,
      `- Source Section: ${sectionLabel}`,
      `- Change Type: ${item.changeType}`,
      '',
      item.text,
    ];
    if (item.previous) {
      contentLines.push('', `> Previous wording: ${item.previous}`);
    }
    const redactedContent = redactBody(contentLines.join('\n'), { maxLength: 190_000 });
    const redactedText = redactBody(item.text, { maxLength: 500 }).text;

    const proposal = {
      project_id: projectId,
      action: resolvedAction,
      target_slug: slug,
      title: baseTitle.slice(0, 160),
      kind,
      category,
      priority: 2,
      one_liner: deriveKnowledgeOneLiner(redactedText, baseTitle),
      summary: `${sectionLabel} (${repoIdentity.repoName}): ${redactedText}`.slice(0, 500),
      content: redactedContent.text,
      tags: dedupeTagList([
        'continual-learning',
        'l2-atomic',
        repoIdentity.repoSlug,
        sectionTag,
        ...(tags || []),
      ]),
      applies_to: {
        repos: [repoIdentity.repoName],
        modules: [],
        capabilities: [],
      },
      rationale: `Net-${item.changeType} atomic L2 learning from ${repoIdentity.repoName} PROJECT_MEMORY.md (${sectionLabel}); one-way bridge without writing back to Git memory.`,
    };

    if (Array.isArray(sourceTaskKeys) && sourceTaskKeys.length > 0) {
      proposal.source_task_keys = dedupeTagList(sourceTaskKeys.map((k) => String(k).toUpperCase()));
    }
    if (sourceRunId) {
      proposal.source_run_id = String(sourceRunId).trim();
    }
    proposals.push(proposal);
  }

  return { proposals, cappedCount };
}

// --- Help Texts (Layered, cli-for-agents compliant) ---

function printTopHelp() {
  console.log(`Usage: node continual-learning.mjs <command> [options]

Zero-dependency cross-platform continual-learning memory engine (0-Token throttle,
mtime incremental index, controlled <=12-item merger, APM-20 redaction & project isolation).

Commands:
  gate                Evaluate 0-Token throttle & mtime index gate (alias: stop-hook)
  maintain            Run incremental maintenance cycle (gate -> extract/merge -> update state/index)
  merge               Merge structured candidates into PROJECT_MEMORY.md / AGENTS.md
  trial               Manage 24h trial window (trial enable | status | disable)
  status              Inspect state, index counts, trial window & target memory counts (read-only)
  context-candidate   Emit agent-pm upsert_project_context JSON proposal from target memory doc

Run "<command> --help" for command-specific flags and examples.

Examples:
  node continual-learning.mjs gate --project agentpm --source ./logs --record-turn --json
  node continual-learning.mjs maintain --project agentpm --source ./logs --target PROJECT_MEMORY.md --dry-run --json
  node continual-learning.mjs merge --project agentpm --target PROJECT_MEMORY.md --candidates-file ./candidates.json --dry-run
  node continual-learning.mjs trial enable --project agentpm --hours 24 --json
  node continual-learning.mjs status --project agentpm --target PROJECT_MEMORY.md --json`);
}

function printSubcommandHelp(cmd) {
  const helps = {
    gate: `Usage: node continual-learning.mjs gate --project <id> [options]
       node continual-learning.mjs stop-hook --project <id> [options]

Evaluate 0-Token throttle thresholds (min_turns >= 10, min_minutes >= 120, mtime advance)
and incremental mtime index diff without invoking any LLM.

Options:
  --project <id>          Required project_id (e.g. agentpm, scenevoca, uninstaller)
  --source <path>         Transcript/run log file or directory (repeatable)
  --state-file <path>     State JSON path (default: .local/continual-learning-state.json)
  --index-file <path>     Index JSON path (default: .local/continual-learning-index.json)
  --session-id <id>       Current session/run ID (guards against re-processing lastProcessedId)
  --record-turn           Increment turnsSinceLastRun by 1 before checking gate
  --loop-active           Skip turn increment and trigger (stop-hook recursion guard)
  --min-turns <N>         Normal mode minimum turns (default: 10)
  --min-minutes <N>       Normal mode minimum cooldown minutes (default: 120)
  --now-ms <epochMs>      Override clock in ms (for deterministic testing)
  --dry-run               Evaluate without mutating state/index files
  --force                 Bypass throttle thresholds (still scans mtime diff)
  --json                  Emit machine-readable JSON on stdout

Examples:
  node continual-learning.mjs gate --project agentpm --source ./transcripts --record-turn --json
  node continual-learning.mjs stop-hook --project agentpm --source ./transcripts --session-id conv-1 --record-turn`,

    maintain: `Usage: node continual-learning.mjs maintain --project <id> [options]

Run full incremental memory maintenance:
  1) Evaluate 0-Token throttle & mtime index (exits fast with 0 tokens if below threshold)
  2) Load candidates (--candidates-file / --json-stdin) or extract signals from changed sources
  3) Apply APM-20 secret/path/ephemeral & project_id scope guardrails
  4) Merge into <=12 bullets per section (in-place update, semantic dedupe)
  5) Touch target doc ONLY on net-new changes; otherwise print "No high-signal memory updates."

Options:
  --project <id>                Required project_id
  --source <path>               Transcript/run log file or directory (repeatable)
  --target <path>               Target memory doc (default: PROJECT_MEMORY.md; also supports AGENTS.md)
  --state-file <path>           State JSON path (default: .local/continual-learning-state.json)
  --index-file <path>           Index JSON path (default: .local/continual-learning-index.json)
  --candidates-file <path>      Optional JSON file with learned_user_preferences / learned_workspace_facts
  --json-stdin                  Read candidates JSON from stdin
  --session-id <id>             Current session/run ID written to lastProcessedId on completion
  --record-turn                 Increment turnsSinceLastRun before evaluating gate
  --min-turns <N>               Normal minimum turns (default: 10)
  --min-minutes <N>             Normal minimum cooldown minutes (default: 120)
  --known-projects <csv>        Comma-separated project IDs for cross-project isolation
  --now-ms <epochMs>            Override clock in ms
  --dry-run                     Preview changes without modifying target, state, or index files
  --force                       Bypass throttle gate (useful for manual bootstrap/verification)
  --repo <name>                 Repo name for isolated slug continual-learning-memory-<repo> & applies_to.repos
  --emit-context-candidate      When changed===true, emit contextCandidate & repo-isolated knowledgeProposal
  --emit-knowledge-proposals    When changed===true, emit atomic L2 propose_knowledge_entry payloads (net changes only)
  --knowledge-proposals-out <p> Optional path to write atomic knowledge proposals JSON (only when changed===true)
  --max-proposals <N>           Cap atomic L2 proposals per emission (default: 5, aligned with <=5/run quota)
  --proposal-action <a|u>       Proposal action: create|update (default: create)
  --source-run-id <RUN_ID>      Optional originating run ID attached to emitted knowledge proposals
  --source-task-key <KEY>       Optional originating task key attached to proposals (repeatable)
  --context-slug <slug>         Override context/proposal slug (default: continual-learning-memory-<repo>)
  --context-category <cat>      Category for context/proposal (default: other)
  --context-candidate-out <p>   Optional path to write context candidate JSON (only when changed===true)
  --json                        Emit machine-readable JSON on stdout

Examples:
  node continual-learning.mjs maintain --project agentpm --repo agent-pm --source /tmp/runs --target PROJECT_MEMORY.md --dry-run --json
  node continual-learning.mjs maintain --project agentpm --repo agent-pm --source /tmp/runs --target PROJECT_MEMORY.md --force --emit-knowledge-proposals --json`,

    merge: `Usage: node continual-learning.mjs merge --project <id> [options]

Apply controlled memory merge protocol directly to PROJECT_MEMORY.md or AGENTS.md.
Maintains only "## Learned User Preferences" and "## Learned Workspace Facts" (<=12 bullets each).
Strictly one-way: never writes AgentPM KB entries back into Git PROJECT_MEMORY.md.

Options:
  --project <id>                Required project_id
  --repo <name>                 Repo name for isolated slug continual-learning-memory-<repo> & applies_to.repos
  --target <path>               Target memory doc (default: PROJECT_MEMORY.md)
  --candidates-file <path>      JSON file with candidates
  --json-stdin                  Read candidates JSON from stdin
  --known-projects <csv>        Comma-separated project IDs for cross-project isolation
  --dry-run                     Preview without touching target file
  --emit-context-candidate      When changed===true, emit contextCandidate & repo-isolated knowledgeProposal
  --emit-knowledge-proposals    When changed===true, emit atomic L2 propose_knowledge_entry payloads (net changes only)
  --knowledge-proposals-out <p> Optional path to write atomic knowledge proposals JSON (only when changed===true)
  --max-proposals <N>           Cap atomic L2 proposals per emission (default: 5)
  --proposal-action <a|u>       Proposal action: create|update (default: create)
  --source-run-id <RUN_ID>      Optional originating run ID attached to emitted knowledge proposals
  --source-task-key <KEY>       Optional originating task key attached to proposals (repeatable)
  --context-slug <slug>         Override context/proposal slug (default: continual-learning-memory-<repo>)
  --context-category <cat>      Category for context/proposal (default: other)
  --json                        Emit machine-readable JSON on stdout

Examples:
  node continual-learning.mjs merge --project agentpm --repo agent-pm --target PROJECT_MEMORY.md --candidates-file ./updates.json --emit-knowledge-proposals --dry-run --json
  cat ./updates.json | node continual-learning.mjs merge --project agentpm --repo agent-pm --target AGENTS.md --json-stdin`,

    trial: `Usage: node continual-learning.mjs trial <enable|status|disable> --project <id> [options]

Manage the 24h Trial window (lower thresholds with automatic expiration fallback to 10 turns / 120 min).

Options:
  --project <id>          Required project_id
  --state-file <path>     State JSON path (default: .local/continual-learning-state.json)
  --hours <N>             Trial window duration in hours for "enable" (default: 24)
  --trial-min-turns <N>   Trial minimum turns (default: 3)
  --trial-min-minutes <N> Trial minimum minutes (default: 15)
  --now-ms <epochMs>      Override clock in ms
  --dry-run               Preview without mutating state file
  --json                  Emit machine-readable JSON on stdout

Examples:
  node continual-learning.mjs trial enable --project agentpm --hours 24 --json
  node continual-learning.mjs trial status --project agentpm --json
  node continual-learning.mjs trial disable --project agentpm --json`,

    status: `Usage: node continual-learning.mjs status --project <id> [options]

Read-only 0-Token inspection of local state, incremental index, trial window, and target memory counts.

Options:
  --project <id>          Required project_id
  --target <path>         Target memory doc (default: PROJECT_MEMORY.md)
  --state-file <path>     State JSON path (default: .local/continual-learning-state.json)
  --index-file <path>     Index JSON path (default: .local/continual-learning-index.json)
  --now-ms <epochMs>      Override clock in ms
  --json                  Emit machine-readable JSON on stdout

Examples:
  node continual-learning.mjs status --project agentpm --target PROJECT_MEMORY.md --json`,

    'context-candidate': `Usage: node continual-learning.mjs context-candidate --project <id> [options]

Generate an APM-20 secret-checked agent-pm context or propose_knowledge_entry JSON payload
from target memory doc (one-way bridge; never writes back to Git PROJECT_MEMORY.md).

Options:
  --project <id>          Required project_id
  --repo <name>           Repo name for isolated slug continual-learning-memory-<repo> & applies_to.repos
  --format <fmt>          Output payload format: upsert|proposal (default: upsert; proposal aligns with propose_knowledge_entry)
  --proposal-action <a>   Action when --format proposal: create|update (default: create)
  --source-run-id <id>    Optional source_run_id when --format proposal
  --source-task-key <k>   Optional source_task_keys entry when --format proposal (repeatable)
  --target <path>         Target memory doc (default: PROJECT_MEMORY.md)
  --context-slug <slug>   Slug override (default: continual-learning-memory-<repo> when --repo or --format proposal)
  --context-title <title> Optional title override
  --context-category <c>  Category: architecture|requirements|repo_map|testing|redlines|other (default: other)
  --out <path>            Optional file path to write JSON payload
  --json                  Emit machine-readable JSON on stdout (default)

Examples:
  node continual-learning.mjs context-candidate --project agentpm --repo agent-pm --format proposal --target PROJECT_MEMORY.md --json
  node continual-learning.mjs context-candidate --project agentpm --repo agent-pm --target PROJECT_MEMORY.md --json`,
  };
  console.log(helps[cmd] || '');
}

// --- CLI Argument Parsing ---

function parseArgs(argv) {
  const command = argv[0];
  let subcommand = null;
  let startIdx = 1;
  if (command === 'trial' && argv[1] && !argv[1].startsWith('-')) {
    subcommand = argv[1];
    startIdx = 2;
  }

  const boolFlags = new Set([
    'help',
    'json',
    'dry-run',
    'force',
    'record-turn',
    'loop-active',
    'json-stdin',
    'candidates-stdin',
    'emit-context-candidate',
    'emit-knowledge-proposals',
    'no-prune',
  ]);
  const multiFlags = new Set(['source', 'tag', 'source-task-key']);
  const flags = { source: [], tag: [], 'source-task-key': [] };

  for (let i = startIdx; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new CliError(
        'UNEXPECTED_ARGUMENT',
        `Unexpected positional argument: "${arg}".`,
        `Use explicit flags. Run: node continual-learning.mjs ${command || ''} --help`,
        2,
      );
    }
    const rawKey = arg.slice(2);
    const eqIdx = rawKey.indexOf('=');
    const key = eqIdx >= 0 ? rawKey.slice(0, eqIdx) : rawKey;
    const inlineVal = eqIdx >= 0 ? rawKey.slice(eqIdx + 1) : undefined;

    if (boolFlags.has(key)) {
      flags[key] = inlineVal === undefined ? true : inlineVal !== 'false';
      continue;
    }

    const val = inlineVal !== undefined ? inlineVal : argv[++i];
    if (val === undefined) {
      throw new CliError(
        'MISSING_FLAG_VALUE',
        `Flag --${key} requires a value.`,
        `Run: node continual-learning.mjs ${command || ''} --help`,
        2,
      );
    }
    if (multiFlags.has(key)) {
      flags[key].push(val);
    } else {
      flags[key] = val;
    }
  }

  return { command, subcommand, flags };
}

function parseIntFlag(flags, name, defaultVal, min = 0) {
  if (flags[name] === undefined) return defaultVal;
  const parsed = Number.parseInt(String(flags[name]), 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new CliError(
      'INVALID_NUMBER',
      `Invalid value for --${name}: "${flags[name]}" (must be integer >= ${min}).`,
      '',
      2,
    );
  }
  return parsed;
}

function requireProjectId(flags, command) {
  const projectId = flags.project;
  if (!projectId || !PROJECT_ID_RE.test(projectId)) {
    throw new CliError(
      'INVALID_PROJECT_ID',
      projectId
        ? `Invalid --project "${projectId}". Must match ^[a-z0-9][a-z0-9-]{1,48}$.`
        : 'Missing required flag --project <project_id>.',
      `Example: node continual-learning.mjs ${command} --project agentpm --json`,
      2,
    );
  }
  return projectId;
}

function resolvePaths(flags, cwd) {
  const resolveOpt = (val, fallbackRel) => {
    const raw = val || fallbackRel;
    return path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
  };
  return {
    stateFile: resolveOpt(flags['state-file'], path.join('.local', 'continual-learning-state.json')),
    indexFile: resolveOpt(flags['index-file'], path.join('.local', 'continual-learning-index.json')),
    targetFile: resolveOpt(flags.target, 'PROJECT_MEMORY.md'),
  };
}

function readCandidatesFromInput(flags, cwd, projectId) {
  if (flags['candidates-file']) {
    const filePath = path.isAbsolute(flags['candidates-file'])
      ? flags['candidates-file']
      : path.resolve(cwd, flags['candidates-file']);
    if (!fs.existsSync(filePath)) {
      throw new CliError('FILE_NOT_FOUND', `Candidates file not found: ${flags['candidates-file']}`, '', 2);
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      throw new CliError('INVALID_JSON', `Failed to parse candidates file JSON: ${err.message}`, '', 2);
    }
    return normalizeCandidatesPayload(parsed, projectId);
  }
  if (flags['json-stdin'] || flags['candidates-stdin']) {
    const raw = fs.readFileSync(0, 'utf8').trim();
    if (!raw) {
      throw new CliError('EMPTY_STDIN', 'Expected JSON candidates payload on stdin, got empty input.', '', 2);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new CliError('INVALID_JSON', `Failed to parse stdin JSON: ${err.message}`, '', 2);
    }
    return normalizeCandidatesPayload(parsed, projectId);
  }
  return null;
}

function parseKnownProjects(flags) {
  if (!flags['known-projects']) return DEFAULT_ECOSYSTEM_PROJECTS;
  return String(flags['known-projects'])
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function emitOutput(payload, asJson, plainText) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(`${plainText}\n`);
  }
}

// --- Command Handlers ---

function runGateCommand(flags, cwd) {
  const projectId = requireProjectId(flags, 'gate');
  const nowMs = parseIntFlag(flags, 'now-ms', Date.now(), 0);
  const minTurns = parseIntFlag(flags, 'min-turns', DEFAULT_MIN_TURNS, 1);
  const minMinutes = parseIntFlag(flags, 'min-minutes', DEFAULT_MIN_MINUTES, 0);
  const dryRun = Boolean(flags['dry-run']);
  const pruneMissing = !flags['no-prune'];
  const { stateFile, indexFile } = resolvePaths(flags, cwd);

  const { data: state } = loadJsonFileOrDefault(
    stateFile,
    projectId,
    () => createInitialState(projectId, nowMs),
    'state',
  );
  const { data: index } = loadJsonFileOrDefault(
    indexFile,
    projectId,
    () => createInitialIndex(projectId, nowMs),
    'index',
  );

  const discovered = discoverSources(flags.source, cwd);
  const diff = diffIncrementalIndex(index, discovered, { pruneMissing });

  const gate = evaluateThrottleGate({
    state,
    nowMs,
    changedSourcesCount: diff.changedSources.length,
    latestSourceMtimeMs: diff.latestChangedMtimeMs,
    currentSessionId: flags['session-id'] || null,
    recordTurn: Boolean(flags['record-turn']),
    loopActive: Boolean(flags['loop-active']),
    force: Boolean(flags.force),
    minTurns,
    minMinutes,
  });

  if (!dryRun) {
    atomicWriteFileSync(stateFile, `${JSON.stringify(gate.nextState, null, 2)}\n`);
    if (diff.prunedKeys.length > 0) {
      const prunedSources = {};
      for (const [k, v] of Object.entries(index.sources)) {
        if (!diff.prunedKeys.includes(k)) prunedSources[k] = v;
      }
      const nextIndex = {
        ...index,
        updatedAt: new Date(nowMs).toISOString(),
        sources: prunedSources,
      };
      atomicWriteFileSync(indexFile, `${JSON.stringify(nextIndex, null, 2)}\n`);
    }
  }

  const result = {
    ok: true,
    command: 'gate',
    projectId,
    dryRun,
    shouldTrigger: gate.shouldTrigger,
    reason: gate.reason,
    tokensUsed: gate.tokensUsed,
    trialActive: gate.trialActive,
    trialExpiredFallback: gate.trialExpiredFallback,
    effectiveMinTurns: gate.effectiveMinTurns,
    effectiveMinMinutes: gate.effectiveMinMinutes,
    turnsSinceLastRun: gate.turnsSinceLastRun,
    elapsedMinutes: gate.elapsedMinutes,
    remainingTurns: gate.remainingTurns,
    remainingMinutes: gate.remainingMinutes,
    discoveredSourcesCount: discovered.length,
    changedSourcesCount: diff.changedSources.length,
    changedSources: diff.changedSources.map((s) => ({
      key: s.key,
      mtimeMs: s.mtimeMs,
      size: s.size,
      changeReason: s.changeReason,
    })),
    prunedIndexKeys: diff.prunedKeys,
  };

  const plain = gate.shouldTrigger
    ? `TRIGGER (${gate.reason}) project=${projectId} changed_sources=${diff.changedSources.length} turns=${gate.turnsSinceLastRun}/${gate.effectiveMinTurns}`
    : `SKIP_0_TOKEN (${gate.reason}) project=${projectId} turns=${gate.turnsSinceLastRun}/${gate.effectiveMinTurns} remaining_min=${gate.remainingMinutes} changed_sources=${diff.changedSources.length}`;

  emitOutput(result, Boolean(flags.json), plain);
}

function runMaintainCommand(flags, cwd) {
  const projectId = requireProjectId(flags, 'maintain');
  const nowMs = parseIntFlag(flags, 'now-ms', Date.now(), 0);
  const minTurns = parseIntFlag(flags, 'min-turns', DEFAULT_MIN_TURNS, 1);
  const minMinutes = parseIntFlag(flags, 'min-minutes', DEFAULT_MIN_MINUTES, 0);
  const dryRun = Boolean(flags['dry-run']);
  const pruneMissing = !flags['no-prune'];
  const knownProjects = parseKnownProjects(flags);
  const { stateFile, indexFile, targetFile } = resolvePaths(flags, cwd);

  const { data: state } = loadJsonFileOrDefault(
    stateFile,
    projectId,
    () => createInitialState(projectId, nowMs),
    'state',
  );
  const { data: index } = loadJsonFileOrDefault(
    indexFile,
    projectId,
    () => createInitialIndex(projectId, nowMs),
    'index',
  );

  const explicitCandidates = readCandidatesFromInput(flags, cwd, projectId);
  const discovered = discoverSources(flags.source, cwd);
  const indexUpdate = applyIndexUpdates(index, discovered, nowMs, pruneMissing);
  const diff = indexUpdate.diff;

  const gate = evaluateThrottleGate({
    state,
    nowMs,
    changedSourcesCount: explicitCandidates !== null ? Math.max(1, diff.changedSources.length) : diff.changedSources.length,
    latestSourceMtimeMs:
      explicitCandidates !== null
        ? Math.max(diff.latestChangedMtimeMs, state.lastTranscriptMtimeMs + 1)
        : diff.latestChangedMtimeMs,
    currentSessionId: flags['session-id'] || null,
    recordTurn: Boolean(flags['record-turn']),
    loopActive: Boolean(flags['loop-active']),
    force: Boolean(flags.force),
    minTurns,
    minMinutes,
  });

  if (!gate.shouldTrigger) {
    if (!dryRun) {
      atomicWriteFileSync(stateFile, `${JSON.stringify(gate.nextState, null, 2)}\n`);
      if (diff.prunedKeys.length > 0) {
        const prunedSources = {};
        for (const [k, v] of Object.entries(index.sources)) {
          if (!diff.prunedKeys.includes(k)) prunedSources[k] = v;
        }
        atomicWriteFileSync(
          indexFile,
          `${JSON.stringify({ ...index, updatedAt: new Date(nowMs).toISOString(), sources: prunedSources }, null, 2)}\n`,
        );
      }
    }
    const skippedPayload = {
      ok: true,
      command: 'maintain',
      projectId,
      dryRun,
      triggered: false,
      changed: false,
      targetModified: false,
      tokensUsed: 0,
      reason: gate.reason,
      trialActive: gate.trialActive,
      trialExpiredFallback: gate.trialExpiredFallback,
      turnsSinceLastRun: gate.turnsSinceLastRun,
      effectiveMinTurns: gate.effectiveMinTurns,
      effectiveMinMinutes: gate.effectiveMinMinutes,
      remainingTurns: gate.remainingTurns,
      remainingMinutes: gate.remainingMinutes,
      changedSourcesCount: diff.changedSources.length,
      prunedIndexKeys: diff.prunedKeys,
      message: `Skipped (0-Token gate: ${gate.reason}).`,
    };
    emitOutput(skippedPayload, Boolean(flags.json), skippedPayload.message);
    return;
  }

  const candidates =
    explicitCandidates !== null
      ? explicitCandidates
      : extractCandidatesFromSources(diff.changedSources, projectId);

  const targetExists = fs.existsSync(targetFile);
  const existingMarkdown = targetExists ? fs.readFileSync(targetFile, 'utf8') : '';

  const mergeResult = mergeMemoryUpdates(existingMarkdown, candidates, {
    projectId,
    knownProjects,
  });

  const latestProcessedId =
    flags['session-id'] ||
    (diff.changedSources.length > 0
      ? diff.changedSources[diff.changedSources.length - 1].id || diff.changedSources[diff.changedSources.length - 1].key
      : state.lastProcessedId);

  const completedState = {
    ...gate.nextState,
    lastRunAtMs: nowMs,
    turnsSinceLastRun: 0,
    lastTranscriptMtimeMs: Math.max(
      gate.nextState.lastTranscriptMtimeMs,
      diff.latestMtimeMs,
    ),
    lastProcessedId: latestProcessedId ?? null,
    updatedAt: new Date(nowMs).toISOString(),
  };

  let targetModified = false;
  if (!dryRun) {
    if (mergeResult.changed) {
      atomicWriteFileSync(targetFile, mergeResult.renderedDocument);
      targetModified = true;
    }
    atomicWriteFileSync(stateFile, `${JSON.stringify(completedState, null, 2)}\n`);
    atomicWriteFileSync(indexFile, `${JSON.stringify(indexUpdate.nextIndex, null, 2)}\n`);
  }

  const repoIdentity = resolveRepoIdentity({
    explicitRepo: flags.repo,
    targetFile,
    projectId,
  });

  let contextCandidate = null;
  let knowledgeProposal = null;
  let bridgeSkippedReason = null;
  if (flags['emit-context-candidate']) {
    if (mergeResult.changed) {
      contextCandidate = buildProjectContextCandidate({
        projectId,
        sections: mergeResult.sections,
        slug: flags['context-slug'],
        repo: flags.repo,
        title: flags['context-title'],
        category: flags['context-category'],
        tags: flags.tag,
      });
      knowledgeProposal = buildRepoKnowledgeProposal({
        projectId,
        sections: mergeResult.sections,
        mergeResult,
        repoIdentity,
        slug: flags['context-slug'],
        title: flags['context-title'],
        kind: flags['proposal-kind'],
        category: flags['context-category'],
        action: flags['proposal-action'],
        tags: flags.tag,
        sourceRunId: flags['source-run-id'],
        sourceTaskKeys: flags['source-task-key'],
      });
      if (flags['context-candidate-out'] && !dryRun) {
        const outPath = path.isAbsolute(flags['context-candidate-out'])
          ? flags['context-candidate-out']
          : path.resolve(cwd, flags['context-candidate-out']);
        atomicWriteFileSync(outPath, `${JSON.stringify(contextCandidate, null, 2)}\n`);
      }
    } else {
      bridgeSkippedReason = 'no_effective_change';
    }
  }

  let knowledgeProposals = null;
  let knowledgeProposalsCapped = 0;
  let knowledgeProposalsSkippedReason = null;
  if (flags['emit-knowledge-proposals']) {
    if (mergeResult.changed) {
      const maxProposals = parseIntFlag(
        flags,
        'max-proposals',
        DEFAULT_MAX_KNOWLEDGE_PROPOSALS,
        1,
      );
      const built = buildAtomicKnowledgeProposals({
        projectId,
        mergeResult,
        repoIdentity,
        action: flags['proposal-action'],
        maxProposals,
        tags: flags.tag,
        sourceRunId: flags['source-run-id'],
        sourceTaskKeys: flags['source-task-key'],
      });
      knowledgeProposals = built.proposals;
      knowledgeProposalsCapped = built.cappedCount;
      if (flags['knowledge-proposals-out'] && !dryRun && knowledgeProposals.length > 0) {
        const outPath = path.isAbsolute(flags['knowledge-proposals-out'])
          ? flags['knowledge-proposals-out']
          : path.resolve(cwd, flags['knowledge-proposals-out']);
        atomicWriteFileSync(outPath, `${JSON.stringify(knowledgeProposals, null, 2)}\n`);
      }
    } else {
      knowledgeProposals = [];
      knowledgeProposalsSkippedReason = 'no_effective_change';
    }
  }

  const output = {
    ok: true,
    command: 'maintain',
    projectId,
    repo: repoIdentity.repoName,
    dryRun,
    triggered: true,
    gateReason: gate.reason,
    trialActive: gate.trialActive,
    trialExpiredFallback: gate.trialExpiredFallback,
    changed: mergeResult.changed,
    targetModified,
    indexUpdated: !dryRun,
    message: mergeResult.message,
    counts: {
      discoveredSources: discovered.length,
      changedSources: diff.changedSources.length,
      prunedIndexEntries: diff.prunedKeys.length,
      candidatesEvaluated: candidates.length,
      added: mergeResult.added.length,
      updated: mergeResult.updated.length,
      deduplicated: mergeResult.deduplicated.length,
      evicted: mergeResult.evicted.length,
      rejected: mergeResult.rejected.length,
      learnedUserPreferences: mergeResult.sections.learned_user_preferences.length,
      learnedWorkspaceFacts: mergeResult.sections.learned_workspace_facts.length,
    },
    added: mergeResult.added,
    updated: mergeResult.updated,
    deduplicated: mergeResult.deduplicated,
    evicted: mergeResult.evicted,
    rejected: mergeResult.rejected,
    ...(dryRun ? { previewDocument: mergeResult.renderedDocument } : {}),
    ...(contextCandidate ? { contextCandidate } : {}),
    ...(knowledgeProposal ? { knowledgeProposal } : {}),
    ...(bridgeSkippedReason ? { bridgeSkippedReason } : {}),
    ...(knowledgeProposals !== null
      ? {
          knowledgeProposals,
          knowledgeProposalsCount: knowledgeProposals.length,
          knowledgeProposalsCapped,
          ...(knowledgeProposalsSkippedReason ? { knowledgeProposalsSkippedReason } : {}),
        }
      : {}),
  };

  emitOutput(output, Boolean(flags.json), mergeResult.message);
}

function runMergeCommand(flags, cwd) {
  const projectId = requireProjectId(flags, 'merge');
  const dryRun = Boolean(flags['dry-run']);
  const knownProjects = parseKnownProjects(flags);
  const { targetFile } = resolvePaths(flags, cwd);

  const candidates = readCandidatesFromInput(flags, cwd, projectId);
  if (candidates === null) {
    throw new CliError(
      'MISSING_CANDIDATES',
      'Missing candidates input. Pass --candidates-file <path> or --json-stdin.',
      `Example: node continual-learning.mjs merge --project ${projectId} --target PROJECT_MEMORY.md --candidates-file ./candidates.json --dry-run`,
      2,
    );
  }

  const existingMarkdown = fs.existsSync(targetFile) ? fs.readFileSync(targetFile, 'utf8') : '';
  const mergeResult = mergeMemoryUpdates(existingMarkdown, candidates, {
    projectId,
    knownProjects,
  });

  let targetModified = false;
  if (!dryRun && mergeResult.changed) {
    atomicWriteFileSync(targetFile, mergeResult.renderedDocument);
    targetModified = true;
  }

  const repoIdentity = resolveRepoIdentity({
    explicitRepo: flags.repo,
    targetFile,
    projectId,
  });

  let contextCandidate = null;
  let knowledgeProposal = null;
  let bridgeSkippedReason = null;
  if (flags['emit-context-candidate']) {
    if (mergeResult.changed) {
      contextCandidate = buildProjectContextCandidate({
        projectId,
        sections: mergeResult.sections,
        slug: flags['context-slug'],
        repo: flags.repo,
        title: flags['context-title'],
        category: flags['context-category'],
        tags: flags.tag,
      });
      knowledgeProposal = buildRepoKnowledgeProposal({
        projectId,
        sections: mergeResult.sections,
        mergeResult,
        repoIdentity,
        slug: flags['context-slug'],
        title: flags['context-title'],
        kind: flags['proposal-kind'],
        category: flags['context-category'],
        action: flags['proposal-action'],
        tags: flags.tag,
        sourceRunId: flags['source-run-id'],
        sourceTaskKeys: flags['source-task-key'],
      });
      if (flags['context-candidate-out'] && !dryRun) {
        const outPath = path.isAbsolute(flags['context-candidate-out'])
          ? flags['context-candidate-out']
          : path.resolve(cwd, flags['context-candidate-out']);
        atomicWriteFileSync(outPath, `${JSON.stringify(contextCandidate, null, 2)}\n`);
      }
    } else {
      bridgeSkippedReason = 'no_effective_change';
    }
  }

  let knowledgeProposals = null;
  let knowledgeProposalsCapped = 0;
  let knowledgeProposalsSkippedReason = null;
  if (flags['emit-knowledge-proposals']) {
    if (mergeResult.changed) {
      const maxProposals = parseIntFlag(
        flags,
        'max-proposals',
        DEFAULT_MAX_KNOWLEDGE_PROPOSALS,
        1,
      );
      const built = buildAtomicKnowledgeProposals({
        projectId,
        mergeResult,
        repoIdentity,
        action: flags['proposal-action'],
        maxProposals,
        tags: flags.tag,
        sourceRunId: flags['source-run-id'],
        sourceTaskKeys: flags['source-task-key'],
      });
      knowledgeProposals = built.proposals;
      knowledgeProposalsCapped = built.cappedCount;
      if (flags['knowledge-proposals-out'] && !dryRun && knowledgeProposals.length > 0) {
        const outPath = path.isAbsolute(flags['knowledge-proposals-out'])
          ? flags['knowledge-proposals-out']
          : path.resolve(cwd, flags['knowledge-proposals-out']);
        atomicWriteFileSync(outPath, `${JSON.stringify(knowledgeProposals, null, 2)}\n`);
      }
    } else {
      knowledgeProposals = [];
      knowledgeProposalsSkippedReason = 'no_effective_change';
    }
  }

  const output = {
    ok: true,
    command: 'merge',
    projectId,
    repo: repoIdentity.repoName,
    dryRun,
    changed: mergeResult.changed,
    targetModified,
    message: mergeResult.message,
    counts: {
      added: mergeResult.added.length,
      updated: mergeResult.updated.length,
      deduplicated: mergeResult.deduplicated.length,
      evicted: mergeResult.evicted.length,
      rejected: mergeResult.rejected.length,
      learnedUserPreferences: mergeResult.sections.learned_user_preferences.length,
      learnedWorkspaceFacts: mergeResult.sections.learned_workspace_facts.length,
    },
    added: mergeResult.added,
    updated: mergeResult.updated,
    deduplicated: mergeResult.deduplicated,
    evicted: mergeResult.evicted,
    rejected: mergeResult.rejected,
    ...(dryRun ? { previewDocument: mergeResult.renderedDocument } : {}),
    ...(contextCandidate ? { contextCandidate } : {}),
    ...(knowledgeProposal ? { knowledgeProposal } : {}),
    ...(bridgeSkippedReason ? { bridgeSkippedReason } : {}),
    ...(knowledgeProposals !== null
      ? {
          knowledgeProposals,
          knowledgeProposalsCount: knowledgeProposals.length,
          knowledgeProposalsCapped,
          ...(knowledgeProposalsSkippedReason ? { knowledgeProposalsSkippedReason } : {}),
        }
      : {}),
  };

  emitOutput(output, Boolean(flags.json), mergeResult.message);
}

function runTrialCommand(subcommand, flags, cwd) {
  const action = subcommand || 'status';
  if (!['enable', 'status', 'disable'].includes(action)) {
    throw new CliError(
      'INVALID_SUBCOMMAND',
      `Unknown trial action "${action}". Expected: enable, status, disable.`,
      'Example: node continual-learning.mjs trial enable --project agentpm --hours 24 --json',
      2,
    );
  }

  const projectId = requireProjectId(flags, `trial ${action}`);
  const nowMs = parseIntFlag(flags, 'now-ms', Date.now(), 0);
  const dryRun = Boolean(flags['dry-run']);
  const { stateFile } = resolvePaths(flags, cwd);

  const { data: state } = loadJsonFileOrDefault(
    stateFile,
    projectId,
    () => createInitialState(projectId, nowMs),
    'state',
  );

  let nextState = state;
  let trialExpiredFallback = false;

  if (action === 'enable') {
    const hours = parseIntFlag(flags, 'hours', 24, 1);
    const trialMinTurns = parseIntFlag(flags, 'trial-min-turns', DEFAULT_TRIAL_MIN_TURNS, 1);
    const trialMinMinutes = parseIntFlag(flags, 'trial-min-minutes', DEFAULT_TRIAL_MIN_MINUTES, 0);
    nextState = {
      ...state,
      trialMode: {
        enabled: true,
        startedAtMs: nowMs,
        expiresAtMs: nowMs + hours * 60 * 60 * 1000,
        minTurns: trialMinTurns,
        minMinutes: trialMinMinutes,
      },
      updatedAt: new Date(nowMs).toISOString(),
    };
    if (!dryRun) {
      atomicWriteFileSync(stateFile, `${JSON.stringify(nextState, null, 2)}\n`);
    }
  } else if (action === 'disable') {
    nextState = {
      ...state,
      trialMode: {
        ...state.trialMode,
        enabled: false,
        expiresAtMs: null,
      },
      updatedAt: new Date(nowMs).toISOString(),
    };
    if (!dryRun) {
      atomicWriteFileSync(stateFile, `${JSON.stringify(nextState, null, 2)}\n`);
    }
  } else if (state.trialMode.enabled && state.trialMode.expiresAtMs !== null && nowMs >= state.trialMode.expiresAtMs) {
    trialExpiredFallback = true;
    nextState = {
      ...state,
      trialMode: {
        ...state.trialMode,
        enabled: false,
      },
      updatedAt: new Date(nowMs).toISOString(),
    };
    if (!dryRun) {
      atomicWriteFileSync(stateFile, `${JSON.stringify(nextState, null, 2)}\n`);
    }
  }

  const remainingMs =
    nextState.trialMode.enabled && nextState.trialMode.expiresAtMs !== null
      ? Math.max(0, nextState.trialMode.expiresAtMs - nowMs)
      : 0;

  const payload = {
    ok: true,
    command: `trial:${action}`,
    projectId,
    dryRun,
    trialActive: Boolean(nextState.trialMode.enabled),
    trialExpiredFallback,
    remainingMs,
    trialMode: nextState.trialMode,
  };

  const plain = nextState.trialMode.enabled
    ? `TRIAL_ACTIVE project=${projectId} min_turns=${nextState.trialMode.minTurns} min_minutes=${nextState.trialMode.minMinutes} remaining_min=${Math.ceil(remainingMs / 60_000)}`
    : `TRIAL_INACTIVE project=${projectId}${trialExpiredFallback ? ' (expired_fallback_to_normal)' : ''}`;

  emitOutput(payload, Boolean(flags.json), plain);
}

function runStatusCommand(flags, cwd) {
  const projectId = requireProjectId(flags, 'status');
  const nowMs = parseIntFlag(flags, 'now-ms', Date.now(), 0);
  const { stateFile, indexFile, targetFile } = resolvePaths(flags, cwd);

  const { data: state, existed: stateExists } = loadJsonFileOrDefault(
    stateFile,
    projectId,
    () => createInitialState(projectId, nowMs),
    'state',
  );
  const { data: index, existed: indexExists } = loadJsonFileOrDefault(
    indexFile,
    projectId,
    () => createInitialIndex(projectId, nowMs),
    'index',
  );

  const targetExists = fs.existsSync(targetFile);
  const parsedDoc = targetExists
    ? parseMemoryDocument(fs.readFileSync(targetFile, 'utf8'))
    : { sections: { learned_user_preferences: [], learned_workspace_facts: [] }, hasManagedSections: false };

  const trialExpired =
    Boolean(state.trialMode.enabled) &&
    state.trialMode.expiresAtMs !== null &&
    nowMs >= state.trialMode.expiresAtMs;

  const payload = {
    ok: true,
    command: 'status',
    projectId,
    tokensUsed: 0,
    stateExists,
    indexExists,
    targetExists,
    state: {
      lastRunAtMs: state.lastRunAtMs,
      turnsSinceLastRun: state.turnsSinceLastRun,
      lastTranscriptMtimeMs: state.lastTranscriptMtimeMs,
      lastProcessedId: state.lastProcessedId,
      trialActive: Boolean(state.trialMode.enabled) && !trialExpired,
      trialExpiredPendingFallback: trialExpired,
      trialMode: state.trialMode,
    },
    index: {
      trackedSourcesCount: Object.keys(index.sources || {}).length,
      updatedAt: index.updatedAt ?? null,
    },
    memory: {
      hasManagedSections: parsedDoc.hasManagedSections,
      learnedUserPreferencesCount: parsedDoc.sections.learned_user_preferences.length,
      learnedWorkspaceFactsCount: parsedDoc.sections.learned_workspace_facts.length,
      maxPerSection: MAX_LEARNED_ITEMS_PER_SECTION,
    },
  };

  const plain = `project=${projectId} turns=${state.turnsSinceLastRun} indexed=${Object.keys(index.sources || {}).length} prefs=${parsedDoc.sections.learned_user_preferences.length}/${MAX_LEARNED_ITEMS_PER_SECTION} facts=${parsedDoc.sections.learned_workspace_facts.length}/${MAX_LEARNED_ITEMS_PER_SECTION}`;
  emitOutput(payload, Boolean(flags.json), plain);
}

function runContextCandidateCommand(flags, cwd) {
  const projectId = requireProjectId(flags, 'context-candidate');
  const { targetFile } = resolvePaths(flags, cwd);
  if (!fs.existsSync(targetFile)) {
    throw new CliError(
      'FILE_NOT_FOUND',
      `Target memory document not found: ${flags.target || 'PROJECT_MEMORY.md'}`,
      `Run maintain or merge first, or specify --target <path>.`,
      2,
    );
  }
  const format = String(flags.format || 'upsert').trim().toLowerCase();
  if (format !== 'upsert' && format !== 'proposal') {
    throw new CliError(
      'INVALID_FORMAT',
      `Invalid --format "${flags.format}". Expected upsert or proposal.`,
      'Example: node continual-learning.mjs context-candidate --project agentpm --repo agent-pm --format proposal --json',
      2,
    );
  }
  const parsedDoc = parseMemoryDocument(fs.readFileSync(targetFile, 'utf8'));
  const repoIdentity = resolveRepoIdentity({
    explicitRepo: flags.repo,
    targetFile,
    projectId,
  });

  if (format === 'proposal') {
    const proposal = buildRepoKnowledgeProposal({
      projectId,
      sections: parsedDoc.sections,
      mergeResult: null,
      repoIdentity,
      slug: flags['context-slug'],
      title: flags['context-title'],
      kind: flags['proposal-kind'],
      category: flags['context-category'],
      action: flags['proposal-action'],
      tags: flags.tag,
      sourceRunId: flags['source-run-id'],
      sourceTaskKeys: flags['source-task-key'],
    });
    if (flags.out) {
      const outPath = path.isAbsolute(flags.out) ? flags.out : path.resolve(cwd, flags.out);
      atomicWriteFileSync(outPath, `${JSON.stringify(proposal, null, 2)}\n`);
    }
    process.stdout.write(
      `${JSON.stringify({ ok: true, command: 'context-candidate', format: 'proposal', repo: repoIdentity.repoName, proposal }, null, 2)}\n`,
    );
    return;
  }

  const candidate = buildProjectContextCandidate({
    projectId,
    sections: parsedDoc.sections,
    slug: flags['context-slug'],
    repo: flags.repo,
    title: flags['context-title'],
    category: flags['context-category'],
    tags: flags.tag,
  });

  if (flags.out) {
    const outPath = path.isAbsolute(flags.out) ? flags.out : path.resolve(cwd, flags.out);
    atomicWriteFileSync(outPath, `${JSON.stringify(candidate, null, 2)}\n`);
  }

  process.stdout.write(
    `${JSON.stringify({ ok: true, command: 'context-candidate', format: 'upsert', repo: repoIdentity.repoName, candidate }, null, 2)}\n`,
  );
}

// --- Entrypoint ---

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help') {
    printTopHelp();
    process.exit(0);
  }

  try {
    const { command, subcommand, flags } = parseArgs(argv);
    const normalizedCmd = command === 'stop-hook' ? 'gate' : command;
    const validCommands = new Set(['gate', 'maintain', 'merge', 'trial', 'status', 'context-candidate']);

    if (!validCommands.has(normalizedCmd)) {
      throw new CliError(
        'UNKNOWN_COMMAND',
        `Unknown command "${command}".`,
        'Valid commands: gate, stop-hook, maintain, merge, trial, status, context-candidate. Run --help for details.',
        2,
      );
    }

    if (flags.help) {
      printSubcommandHelp(normalizedCmd);
      process.exit(0);
    }

    const cwd = process.cwd();
    switch (normalizedCmd) {
      case 'gate':
        runGateCommand(flags, cwd);
        break;
      case 'maintain':
        runMaintainCommand(flags, cwd);
        break;
      case 'merge':
        runMergeCommand(flags, cwd);
        break;
      case 'trial':
        runTrialCommand(subcommand, flags, cwd);
        break;
      case 'status':
        runStatusCommand(flags, cwd);
        break;
      case 'context-candidate':
        runContextCandidateCommand(flags, cwd);
        break;
    }
  } catch (err) {
    if (err instanceof CliError) {
      if (process.argv.includes('--json')) {
        process.stdout.write(
          `${JSON.stringify({ ok: false, error: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) }, null, 2)}\n`,
        );
      } else {
        console.error(`Error [${err.code}]: ${err.message}`);
        if (err.hint) console.error(`  ${err.hint}`);
      }
      process.exit(err.exitCode);
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error [UNEXPECTED]: ${message}`);
    process.exit(1);
  }
}

main();
