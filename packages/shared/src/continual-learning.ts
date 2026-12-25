import { z } from 'zod';
import { redactBody } from './redaction.js';
import { ProjectIdSchema, type UpsertContextBlockInput, UpsertContextBlockSchema } from './schemas.js';
import { scanForSecrets } from './secrets.js';

export const CONTINUAL_LEARNING_SCHEMA_VERSION = 1;
export const DEFAULT_MIN_TURNS = 10;
export const DEFAULT_MIN_MINUTES = 120;
export const DEFAULT_TRIAL_DURATION_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TRIAL_MIN_TURNS = 3;
export const DEFAULT_TRIAL_MIN_MINUTES = 15;
export const MAX_LEARNED_ITEMS_PER_SECTION = 12;
export const MAX_MEMORY_ITEM_LENGTH = 240;

export const NO_HIGH_SIGNAL_UPDATES_MESSAGE = 'No high-signal memory updates.';
export const USER_PREFERENCES_HEADING = '## Learned User Preferences';
export const WORKSPACE_FACTS_HEADING = '## Learned Workspace Facts';

export const DEFAULT_ECOSYSTEM_PROJECTS = ['agentpm', 'scenevoca', 'uninstaller'] as const;

export const TrialModeStateSchema = z.object({
  enabled: z.boolean().default(false),
  startedAtMs: z.number().int().nonnegative().nullable().default(null),
  expiresAtMs: z.number().int().nonnegative().nullable().default(null),
  minTurns: z.number().int().min(1).max(1000).default(DEFAULT_TRIAL_MIN_TURNS),
  minMinutes: z.number().int().min(0).max(10080).default(DEFAULT_TRIAL_MIN_MINUTES),
});
export type TrialModeState = z.infer<typeof TrialModeStateSchema>;

export const ContinualLearningStateSchema = z.object({
  version: z.literal(CONTINUAL_LEARNING_SCHEMA_VERSION).default(CONTINUAL_LEARNING_SCHEMA_VERSION),
  projectId: ProjectIdSchema,
  lastRunAtMs: z.number().int().nonnegative().default(0),
  turnsSinceLastRun: z.number().int().nonnegative().default(0),
  lastTranscriptMtimeMs: z.number().int().nonnegative().default(0),
  lastProcessedId: z.string().min(1).max(200).nullable().default(null),
  trialMode: TrialModeStateSchema.default({
    enabled: false,
    startedAtMs: null,
    expiresAtMs: null,
    minTurns: DEFAULT_TRIAL_MIN_TURNS,
    minMinutes: DEFAULT_TRIAL_MIN_MINUTES,
  }),
  updatedAt: z.string().datetime().optional(),
});
export type ContinualLearningState = z.infer<typeof ContinualLearningStateSchema>;

export const ContinualLearningIndexEntrySchema = z.object({
  id: z.string().min(1).max(200).nullable().default(null),
  mtimeMs: z.number().nonnegative(),
  size: z.number().int().nonnegative().default(0),
  lastProcessedAt: z.string().datetime(),
  contentHash: z.string().max(128).optional(),
});
export type ContinualLearningIndexEntry = z.infer<typeof ContinualLearningIndexEntrySchema>;

export const ContinualLearningIndexSchema = z.object({
  version: z.literal(CONTINUAL_LEARNING_SCHEMA_VERSION).default(CONTINUAL_LEARNING_SCHEMA_VERSION),
  projectId: ProjectIdSchema,
  updatedAt: z.string().datetime().optional(),
  sources: z.record(z.string(), ContinualLearningIndexEntrySchema).default({}),
});
export type ContinualLearningIndex = z.infer<typeof ContinualLearningIndexSchema>;

export type MemorySectionKey = 'learned_user_preferences' | 'learned_workspace_facts';

export interface MemoryCandidateItem {
  section: MemorySectionKey;
  text: string;
  updateKey?: string;
}

export interface RejectedMemoryCandidate {
  section: MemorySectionKey;
  rawPreview: string;
  reason: string;
}

export interface DiscoveredSource {
  key: string;
  mtimeMs: number;
  size: number;
  id?: string | null;
}

export interface IndexDiffResult {
  changedSources: Array<DiscoveredSource & { changeReason: 'new' | 'mtime_advanced' | 'size_changed' }>;
  unchangedKeys: string[];
  prunedKeys: string[];
  latestMtimeMs: number;
  latestChangedMtimeMs: number;
}

export interface ThrottleEvaluationInput {
  state: ContinualLearningState;
  nowMs: number;
  changedSourcesCount: number;
  latestSourceMtimeMs: number;
  currentSessionId?: string | null;
  recordTurn?: boolean;
  loopActive?: boolean;
  force?: boolean;
  minTurns?: number;
  minMinutes?: number;
}

export interface ThrottleEvaluationResult {
  shouldTrigger: boolean;
  tokensUsed: 0;
  reason:
    | 'triggered'
    | 'forced'
    | 'loop_active_skip'
    | 'already_processed'
    | 'no_mtime_advance'
    | 'min_turns_not_met'
    | 'min_minutes_not_met';
  effectiveMinTurns: number;
  effectiveMinMinutes: number;
  trialActive: boolean;
  trialExpiredFallback: boolean;
  turnsSinceLastRun: number;
  elapsedMinutes: number | null;
  remainingTurns: number;
  remainingMinutes: number;
  nextState: ContinualLearningState;
}

export interface MemorySections {
  learned_user_preferences: string[];
  learned_workspace_facts: string[];
}

export interface MemoryMergeOptions {
  projectId: string;
  knownProjects?: readonly string[];
  maxItemsPerSection?: number;
}

export interface MemoryMergeResult {
  changed: boolean;
  message: string;
  sections: MemorySections;
  added: Array<{ section: MemorySectionKey; text: string }>;
  updated: Array<{ section: MemorySectionKey; previous: string; next: string }>;
  deduplicated: Array<{ section: MemorySectionKey; text: string; matchedExisting: string }>;
  evicted: Array<{ section: MemorySectionKey; text: string }>;
  rejected: RejectedMemoryCandidate[];
  renderedDocument: string;
}

// --- Pattern Guards ---

const SENSITIVE_KV_INLINE_PATTERN =
  /(^|[\s,({[;"'?&])(?:(")?([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|private[_-]?key)|authorization)(")?)\s*([:=])\s*(?:(?:Bearer|Basic|Token)\s+)?([^\s,;)\]}&]+)/i;

const PRIVATE_HOST_PATH_PATTERNS: RegExp[] = [
  /(?:file:\/\/)?\/Users\/[^\s"'`<>|)\]},;]+/i,
  /(?:file:\/\/)?\/home\/[^\s"'`<>|)\]},;]+/i,
  /(?:file:\/\/)?\/workspace(?:\/[^\s"'`<>|)\]},;]*)?/i,
  /[A-Za-z]:[\\/]+Users[\\/]+[^\s"'`<>|)\]},;]+/i,
  /(?:[A-Za-z]:\\[^\s"'`<>|)\]},;]*|[^\s"'`<>|)\]},;]*[\\/])?\.pnpm[\\/][^\s"'`<>|)\]},;]+/i,
];

const EPHEMERAL_INSTRUCTION_PATTERNS: RegExp[] = [
  /\b(?:just\s+this\s+once|this\s+time\s+only|for\s+now\s+only|temporarily\s+only|today\s+only|one-?off\s+(?:test|run|fix|hack)|just\s+for\s+this\s+(?:session|turn|test|debug))\b/i,
  /(?:仅此一次|这一次先|本次临时|临时改一下|先临时|只在这一次|仅限今天|临时调试用)/,
  /^(?:todo|fixme|hack|xxx|debug)\s*[:：]/i,
  /(?:at\s+[A-Za-z0-9_.$<>]+\s+\([^)]+:\d+:\d+\)|Traceback \(most recent call last\))/i,
];

const CONFIDENCE_OR_META_PATTERNS: RegExp[] = [
  /\[\s*(?:high|medium|low|certain|tentative)\s*(?:confidence)?\s*\]/gi,
  /\(\s*(?:confidence|conf)\s*[:=]\s*[^)]+\)/gi,
  /\b(?:confidence|certainty)\s*[:=]\s*(?:high|medium|low|\d+%?|0?\.\d+)\b/gi,
  /\[\s*(?:高|中|低)置信(?:度)?\s*\]/g,
  /（\s*置信度\s*[:：]\s*[^）]+）/g,
  /<!--[\s\S]*?-->/g,
];

const METADATA_ONLY_LINE_PATTERN =
  /^(?:source|evidence|updated|last\s+verified|verified\s+at|run\s+id|session\s+id|confidence|timestamp|metadata)\s*[:：]/i;

const GLOBAL_MODEL_OVERRIDE_PATTERNS: RegExp[] = [
  /(?:所有项目|全部项目|跨项目|全局默认).{0,24}(?:模型|model|opus|sonnet|claude|gemini|neon|carbon|codex|路由|执行者)/i,
  /(?:all\s+projects|every\s+project|across\s+all\s+projects|global\s+default).{0,24}(?:model|opus|sonnet|claude|gemini|neon|carbon|codex|routing)/i,
];

interface ProjectAliasSpec {
  id: string;
  patterns: RegExp[];
}

const BUILTIN_PROJECT_ALIASES: ProjectAliasSpec[] = [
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

// --- Helpers ---

export function normalizeSourceKey(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/');
}

export function createInitialState(projectId: string, nowMs = Date.now()): ContinualLearningState {
  ProjectIdSchema.parse(projectId);
  return {
    version: CONTINUAL_LEARNING_SCHEMA_VERSION,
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

export function createInitialIndex(projectId: string, nowMs = Date.now()): ContinualLearningIndex {
  ProjectIdSchema.parse(projectId);
  return {
    version: CONTINUAL_LEARNING_SCHEMA_VERSION,
    projectId,
    updatedAt: new Date(nowMs).toISOString(),
    sources: {},
  };
}

export function activateTrialMode(
  state: ContinualLearningState,
  nowMs: number,
  options: {
    durationMs?: number;
    minTurns?: number;
    minMinutes?: number;
  } = {},
): ContinualLearningState {
  const durationMs = Math.max(60_000, Math.floor(options.durationMs ?? DEFAULT_TRIAL_DURATION_MS));
  const minTurns = Math.max(1, Math.floor(options.minTurns ?? DEFAULT_TRIAL_MIN_TURNS));
  const minMinutes = Math.max(0, Math.floor(options.minMinutes ?? DEFAULT_TRIAL_MIN_MINUTES));
  return {
    ...state,
    trialMode: {
      enabled: true,
      startedAtMs: nowMs,
      expiresAtMs: nowMs + durationMs,
      minTurns,
      minMinutes,
    },
    updatedAt: new Date(nowMs).toISOString(),
  };
}

export function disableTrialMode(
  state: ContinualLearningState,
  nowMs: number,
): ContinualLearningState {
  return {
    ...state,
    trialMode: {
      ...state.trialMode,
      enabled: false,
      expiresAtMs: null,
    },
    updatedAt: new Date(nowMs).toISOString(),
  };
}

export function diffIncrementalIndex(
  index: ContinualLearningIndex,
  discovered: readonly DiscoveredSource[],
  options: { pruneMissing?: boolean } = {},
): IndexDiffResult {
  const pruneMissing = options.pruneMissing !== false;
  const discoveredByKey = new Map<string, DiscoveredSource>();
  for (const item of discovered) {
    const key = normalizeSourceKey(item.key);
    discoveredByKey.set(key, { ...item, key });
  }

  const changedSources: IndexDiffResult['changedSources'] = [];
  const unchangedKeys: string[] = [];
  let latestMtimeMs = 0;
  let latestChangedMtimeMs = 0;

  for (const [key, source] of Array.from(discoveredByKey.entries()).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (source.mtimeMs > latestMtimeMs) {
      latestMtimeMs = source.mtimeMs;
    }
    const existing = index.sources[key];
    if (!existing) {
      changedSources.push({ ...source, changeReason: 'new' });
      if (source.mtimeMs > latestChangedMtimeMs) {
        latestChangedMtimeMs = source.mtimeMs;
      }
      continue;
    }
    if (source.mtimeMs > existing.mtimeMs) {
      changedSources.push({ ...source, changeReason: 'mtime_advanced' });
      if (source.mtimeMs > latestChangedMtimeMs) {
        latestChangedMtimeMs = source.mtimeMs;
      }
      continue;
    }
    if (source.size !== existing.size) {
      changedSources.push({ ...source, changeReason: 'size_changed' });
      if (source.mtimeMs > latestChangedMtimeMs) {
        latestChangedMtimeMs = source.mtimeMs;
      }
      continue;
    }
    unchangedKeys.push(key);
  }

  const prunedKeys: string[] = [];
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

export function applyIndexUpdates(
  index: ContinualLearningIndex,
  discovered: readonly DiscoveredSource[],
  options: {
    nowMs: number;
    pruneMissing?: boolean;
    contentHashes?: Record<string, string>;
  },
): { nextIndex: ContinualLearningIndex; diff: IndexDiffResult } {
  const diff = diffIncrementalIndex(index, discovered, { pruneMissing: options.pruneMissing });
  const nowIso = new Date(options.nowMs).toISOString();
  const nextSources: Record<string, ContinualLearningIndexEntry> = {};

  for (const [key, entry] of Object.entries(index.sources)) {
    if (!diff.prunedKeys.includes(key)) {
      nextSources[key] = entry;
    }
  }

  for (const source of diff.changedSources) {
    nextSources[source.key] = {
      id: source.id ?? null,
      mtimeMs: source.mtimeMs,
      size: source.size,
      lastProcessedAt: nowIso,
      ...(options.contentHashes?.[source.key]
        ? { contentHash: options.contentHashes[source.key] }
        : {}),
    };
  }

  return {
    nextIndex: {
      version: CONTINUAL_LEARNING_SCHEMA_VERSION,
      projectId: index.projectId,
      updatedAt: nowIso,
      sources: nextSources,
    },
    diff,
  };
}

export function evaluateThrottleGate(input: ThrottleEvaluationInput): ThrottleEvaluationResult {
  const nowMs = Math.floor(input.nowMs);
  const normalMinTurns = Math.max(1, Math.floor(input.minTurns ?? DEFAULT_MIN_TURNS));
  const normalMinMinutes = Math.max(0, Math.floor(input.minMinutes ?? DEFAULT_MIN_MINUTES));

  let trialMode: TrialModeState = { ...input.state.trialMode };
  let trialActive = false;
  let trialExpiredFallback = false;

  if (trialMode.enabled) {
    if (trialMode.expiresAtMs !== null && nowMs >= trialMode.expiresAtMs) {
      trialMode = {
        ...trialMode,
        enabled: false,
      };
      trialExpiredFallback = true;
    } else {
      trialActive = true;
    }
  }

  const effectiveMinTurns = trialActive ? trialMode.minTurns : normalMinTurns;
  const effectiveMinMinutes = trialActive ? trialMode.minMinutes : normalMinMinutes;

  const nextTurns =
    input.recordTurn && !input.loopActive
      ? input.state.turnsSinceLastRun + 1
      : input.state.turnsSinceLastRun;

  const baseNextState: ContinualLearningState = {
    ...input.state,
    turnsSinceLastRun: nextTurns,
    trialMode,
    updatedAt: new Date(nowMs).toISOString(),
  };

  const elapsedMinutes =
    input.state.lastRunAtMs > 0 ? Math.max(0, (nowMs - input.state.lastRunAtMs) / 60_000) : null;
  const remainingTurns = Math.max(0, effectiveMinTurns - nextTurns);
  const remainingMinutes =
    elapsedMinutes === null
      ? 0
      : Math.max(0, Math.ceil(effectiveMinMinutes - elapsedMinutes));

  if (input.loopActive) {
    return {
      shouldTrigger: false,
      tokensUsed: 0,
      reason: 'loop_active_skip',
      effectiveMinTurns,
      effectiveMinMinutes,
      trialActive,
      trialExpiredFallback,
      turnsSinceLastRun: nextTurns,
      elapsedMinutes,
      remainingTurns,
      remainingMinutes,
      nextState: baseNextState,
    };
  }

  const hasMtimeAdvance =
    input.changedSourcesCount > 0 &&
    input.latestSourceMtimeMs > input.state.lastTranscriptMtimeMs;

  if (input.force) {
    return {
      shouldTrigger: true,
      tokensUsed: 0,
      reason: 'forced',
      effectiveMinTurns,
      effectiveMinMinutes,
      trialActive,
      trialExpiredFallback,
      turnsSinceLastRun: nextTurns,
      elapsedMinutes,
      remainingTurns,
      remainingMinutes,
      nextState: baseNextState,
    };
  }

  if (
    input.currentSessionId &&
    input.state.lastProcessedId &&
    input.currentSessionId === input.state.lastProcessedId &&
    !hasMtimeAdvance
  ) {
    return {
      shouldTrigger: false,
      tokensUsed: 0,
      reason: 'already_processed',
      effectiveMinTurns,
      effectiveMinMinutes,
      trialActive,
      trialExpiredFallback,
      turnsSinceLastRun: nextTurns,
      elapsedMinutes,
      remainingTurns,
      remainingMinutes,
      nextState: baseNextState,
    };
  }

  if (!hasMtimeAdvance) {
    return {
      shouldTrigger: false,
      tokensUsed: 0,
      reason: 'no_mtime_advance',
      effectiveMinTurns,
      effectiveMinMinutes,
      trialActive,
      trialExpiredFallback,
      turnsSinceLastRun: nextTurns,
      elapsedMinutes,
      remainingTurns,
      remainingMinutes,
      nextState: baseNextState,
    };
  }

  if (nextTurns < effectiveMinTurns) {
    return {
      shouldTrigger: false,
      tokensUsed: 0,
      reason: 'min_turns_not_met',
      effectiveMinTurns,
      effectiveMinMinutes,
      trialActive,
      trialExpiredFallback,
      turnsSinceLastRun: nextTurns,
      elapsedMinutes,
      remainingTurns,
      remainingMinutes,
      nextState: baseNextState,
    };
  }

  if (elapsedMinutes !== null && elapsedMinutes < effectiveMinMinutes) {
    return {
      shouldTrigger: false,
      tokensUsed: 0,
      reason: 'min_minutes_not_met',
      effectiveMinTurns,
      effectiveMinMinutes,
      trialActive,
      trialExpiredFallback,
      turnsSinceLastRun: nextTurns,
      elapsedMinutes,
      remainingTurns,
      remainingMinutes,
      nextState: baseNextState,
    };
  }

  return {
    shouldTrigger: true,
    tokensUsed: 0,
    reason: 'triggered',
    effectiveMinTurns,
    effectiveMinMinutes,
    trialActive,
    trialExpiredFallback,
    turnsSinceLastRun: nextTurns,
    elapsedMinutes,
    remainingTurns: 0,
    remainingMinutes: 0,
    nextState: baseNextState,
  };
}

export function markMaintenanceRunCompleted(
  state: ContinualLearningState,
  options: {
    nowMs: number;
    latestTranscriptMtimeMs: number;
    lastProcessedId?: string | null;
  },
): ContinualLearningState {
  return {
    ...state,
    lastRunAtMs: Math.floor(options.nowMs),
    turnsSinceLastRun: 0,
    lastTranscriptMtimeMs: Math.max(
      state.lastTranscriptMtimeMs,
      Math.floor(options.latestTranscriptMtimeMs),
    ),
    lastProcessedId:
      options.lastProcessedId !== undefined ? options.lastProcessedId : state.lastProcessedId,
    updatedAt: new Date(options.nowMs).toISOString(),
  };
}

// --- Memory Document Parsing, Guardrails & Merging ---

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripConfidenceAndMeta(raw: string): string {
  let text = raw
    .replace(/\r\n?/g, ' ')
    .replace(/^\s*[-*+•]\s+/, '')
    .replace(/^\s*\d+[.)]\s+/, '')
    .trim();

  for (const pattern of CONFIDENCE_OR_META_PATTERNS) {
    text = text.replace(pattern, '');
  }

  text = text.replace(/\s{2,}/g, ' ').trim();
  return text;
}

function buildSafePreview(raw: string): string {
  const sanitized = redactBody(raw.replace(/\r\n?/g, ' ').trim(), { maxLength: 96 });
  if (scanForSecrets(sanitized.text).length > 0) {
    return '[redacted-secret-candidate]';
  }
  return sanitized.text.slice(0, 96);
}

export function validateMemoryCandidate(
  rawText: string,
  options: {
    projectId: string;
    knownProjects?: readonly string[];
  },
): { ok: true; text: string } | { ok: false; reason: string; rawPreview: string } {
  const rawPreview = buildSafePreview(rawText);

  // 1. APM-20 secret scan (hard block before any stripping)
  const secretHits = scanForSecrets(rawText);
  if (secretHits.length > 0) {
    return { ok: false, reason: `secret_detected:${secretHits[0]}`, rawPreview };
  }

  if (SENSITIVE_KV_INLINE_PATTERN.test(rawText)) {
    const match = SENSITIVE_KV_INLINE_PATTERN.exec(rawText);
    const val = (match?.[6] ?? '').replace(/^["']|["']$/g, '').trim();
    if (val !== '[redacted]') {
      return { ok: false, reason: 'sensitive_kv_blocked', rawPreview };
    }
  }

  // 2. Host private path block (APM-20 alignment)
  for (const pattern of PRIVATE_HOST_PATH_PATTERNS) {
    if (pattern.test(rawText)) {
      return { ok: false, reason: 'host_path_blocked', rawPreview };
    }
  }

  // 3. APM-20 redactBody check for bare 40-char SHA or log flood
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

  // 4. Clean formatting (strip confidence tags / markdown bullet markers)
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

  // 5. Ephemeral / one-off instruction filter
  for (const pattern of EPHEMERAL_INSTRUCTION_PATTERNS) {
    if (pattern.test(cleaned)) {
      return { ok: false, reason: 'ephemeral_instruction', rawPreview };
    }
  }

  // 6. Strict project_id scope isolation (block foreign project references & global model overrides)
  for (const pattern of GLOBAL_MODEL_OVERRIDE_PATTERNS) {
    if (pattern.test(cleaned)) {
      return { ok: false, reason: 'cross_project_model_override', rawPreview };
    }
  }

  const normalizedProjectId = options.projectId.toLowerCase();
  const knownIds = new Set<string>([
    ...DEFAULT_ECOSYSTEM_PROJECTS,
    ...(options.knownProjects ?? []).map((p) => p.toLowerCase()),
  ]);

  for (const alias of BUILTIN_PROJECT_ALIASES) {
    if (alias.id === normalizedProjectId) continue;
    if (!knownIds.has(alias.id)) continue;
    if (alias.patterns.some((p) => p.test(cleaned))) {
      return {
        ok: false,
        reason: `cross_project_contamination:${alias.id}`,
        rawPreview,
      };
    }
  }

  for (const otherProject of knownIds) {
    if (otherProject === normalizedProjectId) continue;
    if (BUILTIN_PROJECT_ALIASES.some((a) => a.id === otherProject)) continue;
    const customPattern = new RegExp(`\\b${escapeRegExp(otherProject)}\\b`, 'i');
    if (customPattern.test(cleaned)) {
      return {
        ok: false,
        reason: `cross_project_contamination:${otherProject}`,
        rawPreview,
      };
    }
  }

  return { ok: true, text: cleaned };
}

function normalizeForComparison(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`'"*_~()[\]{}.,;:!?，。；：！？（）【】、/\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const lower = text.toLowerCase();

  // Latin/alphanumeric words
  const words = lower.match(/[a-z0-9_.:/-]{2,}/g) ?? [];
  for (const w of words) {
    tokens.add(w);
  }

  // CJK characters & bigrams for Chinese semantic similarity
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }

  return tokens;
}

function computeTokenSimilarity(a: string, b: string): number {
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

function extractTopicPrefix(text: string): string | null {
  const match = /^([^:：]{2,48})[:：]\s+\S/.exec(text.trim());
  if (!match) return null;
  return normalizeForComparison(match[1]);
}

export function parseMemoryDocument(markdown: string): {
  sections: MemorySections;
  preamble: string;
  trailing: string;
  hasManagedSections: boolean;
} {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  const sections: MemorySections = {
    learned_user_preferences: [],
    learned_workspace_facts: [],
  };

  const keptBefore: string[] = [];
  const keptAfter: string[] = [];
  let currentSection: MemorySectionKey | null = null;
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
      const bulletMatch = /^\s*[-*+]\s+(.+)$/.exec(line);
      if (bulletMatch) {
        const cleaned = stripConfidenceAndMeta(bulletMatch[1]);
        if (cleaned) {
          sections[currentSection].push(cleaned);
        }
      }
      continue;
    }

    if (!seenManagedSection) {
      keptBefore.push(line);
    } else {
      keptAfter.push(line);
    }
  }

  return {
    sections,
    preamble: keptBefore.join('\n').trimEnd(),
    trailing: keptAfter.join('\n').trim(),
    hasManagedSections: seenManagedSection,
  };
}

export function renderMemoryDocument(
  sections: MemorySections,
  options: {
    preamble?: string;
    trailing?: string;
    projectId?: string;
    maxItemsPerSection?: number;
  } = {},
): string {
  const cap = Math.max(1, Math.min(MAX_LEARNED_ITEMS_PER_SECTION, options.maxItemsPerSection ?? MAX_LEARNED_ITEMS_PER_SECTION));
  const prefs = sections.learned_user_preferences.slice(0, cap);
  const facts = sections.learned_workspace_facts.slice(0, cap);

  const prefBlock = [
    USER_PREFERENCES_HEADING,
    ...(prefs.length > 0 ? prefs.map((item) => `- ${item}`) : []),
  ].join('\n');

  const factBlock = [
    WORKSPACE_FACTS_HEADING,
    ...(facts.length > 0 ? facts.map((item) => `- ${item}`) : []),
  ].join('\n');

  const parts: string[] = [];
  const preamble = options.preamble?.trimEnd() ?? '';
  if (preamble) {
    parts.push(preamble);
  } else {
    const title = options.projectId
      ? `# PROJECT_MEMORY (${options.projectId})`
      : '# PROJECT_MEMORY';
    parts.push(title);
  }

  parts.push(prefBlock);
  parts.push(factBlock);

  const trailing = options.trailing?.trim() ?? '';
  if (trailing) {
    parts.push(trailing);
  }

  return `${parts.join('\n\n')}\n`;
}

export function mergeMemoryUpdates(
  existingMarkdown: string,
  candidates: readonly MemoryCandidateItem[],
  options: MemoryMergeOptions,
): MemoryMergeResult {
  const cap = Math.max(
    1,
    Math.min(MAX_LEARNED_ITEMS_PER_SECTION, options.maxItemsPerSection ?? MAX_LEARNED_ITEMS_PER_SECTION),
  );
  const parsed = parseMemoryDocument(existingMarkdown);

  // Enforce cap on pre-existing entries if already bloated
  const nextSections: MemorySections = {
    learned_user_preferences: [...parsed.sections.learned_user_preferences],
    learned_workspace_facts: [...parsed.sections.learned_workspace_facts],
  };

  const added: MemoryMergeResult['added'] = [];
  const updated: MemoryMergeResult['updated'] = [];
  const deduplicated: MemoryMergeResult['deduplicated'] = [];
  const evicted: MemoryMergeResult['evicted'] = [];
  const rejected: RejectedMemoryCandidate[] = [];

  for (const sectionKey of ['learned_user_preferences', 'learned_workspace_facts'] as const) {
    while (nextSections[sectionKey].length > cap) {
      const removed = nextSections[sectionKey].shift();
      if (removed) {
        evicted.push({ section: sectionKey, text: removed });
      }
    }
  }

  for (const candidate of candidates) {
    const validation = validateMemoryCandidate(candidate.text, {
      projectId: options.projectId,
      knownProjects: options.knownProjects,
    });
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

    // 1. Exact or semantic duplicate check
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
        if (sim >= 0.72) {
          matchedIdx = i;
        }
      }
    }

    if (matchedIdx !== -1) {
      const existing = list[matchedIdx];
      // Exact duplicate or nearly identical wording without meaningful refinement -> dedupe
      if (bestSimilarity >= 0.88 && !matchedByTopic) {
        deduplicated.push({
          section: candidate.section,
          text,
          matchedExisting: existing,
        });
        continue;
      }
      if (normalizeForComparison(existing) === normCandidate) {
        deduplicated.push({
          section: candidate.section,
          text,
          matchedExisting: existing,
        });
        continue;
      }
      // In-place update on same topic or refined wording
      list[matchedIdx] = text;
      updated.push({
        section: candidate.section,
        previous: existing,
        next: text,
      });
      continue;
    }

    // 2. Append net-new item while enforcing <= 12 hard cap
    if (list.length >= cap) {
      const removed = list.shift();
      if (removed) {
        evicted.push({ section: candidate.section, text: removed });
      }
    }
    list.push(text);
    added.push({ section: candidate.section, text });
  }

  const changed = added.length > 0 || updated.length > 0 || evicted.length > 0;
  const renderedDocument = changed
    ? renderMemoryDocument(nextSections, {
        preamble: parsed.preamble,
        trailing: parsed.trailing,
        projectId: options.projectId,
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

export interface ProjectContextCandidatePayload {
  project_id: string;
  slug: string;
  title: string;
  category: UpsertContextBlockInput['category'];
  summary: string;
  content: string;
  tags: string[];
}

export function buildProjectContextCandidate(options: {
  projectId: string;
  sections: MemorySections;
  slug?: string;
  title?: string;
  category?: UpsertContextBlockInput['category'];
  tags?: string[];
}): ProjectContextCandidatePayload {
  const projectId = ProjectIdSchema.parse(options.projectId);
  const contentRaw = renderMemoryDocument(options.sections, { projectId });
  const secretHits = scanForSecrets(contentRaw);
  if (secretHits.length > 0) {
    throw new Error(`Refusing to emit project context candidate: secret detected (${secretHits.join(', ')})`);
  }

  const redacted = redactBody(contentRaw, { maxLength: 190_000 });
  const prefCount = options.sections.learned_user_preferences.length;
  const factCount = options.sections.learned_workspace_facts.length;
  const parsedBlock = UpsertContextBlockSchema.parse({
    slug: options.slug ?? 'continual-learning-memory',
    title: options.title ?? `Long-Term Memory (${projectId})`,
    category: options.category ?? 'other',
    summary: `Auto-maintained high-signal memory for ${projectId}: ${prefCount} preferences, ${factCount} workspace facts (capped at <=${MAX_LEARNED_ITEMS_PER_SECTION} per section).`,
    content: redacted.text,
    tags: options.tags ?? ['continual-learning', 'memory', projectId],
  });

  return {
    project_id: projectId,
    ...parsedBlock,
  };
}
