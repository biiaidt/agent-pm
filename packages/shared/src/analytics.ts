import { z } from 'zod';
import type { TaskStatus, TaskType } from './schemas.js';

export const AnalyticsRangeSchema = z.enum(['7d', '30d', 'all']);
export type AnalyticsRange = z.infer<typeof AnalyticsRangeSchema>;

export const AnalyticsScopeSchema = z.enum(['project', 'all_authorized']);
export type AnalyticsScope = z.infer<typeof AnalyticsScopeSchema>;

export const AnalyticsTypeFilterSchema = z.enum([
  'all',
  'feature',
  'improvement',
  'bug',
  'chore',
]);
export type AnalyticsTypeFilter = z.infer<typeof AnalyticsTypeFilterSchema>;

export const ANALYTICS_AUDIT_DECISIONS = [
  'pass',
  'retry',
  'reject_fabrication',
  'block',
] as const;

export const AnalyticsAuditDecisionSchema = z.enum(ANALYTICS_AUDIT_DECISIONS);
export type AnalyticsAuditDecision = z.infer<typeof AnalyticsAuditDecisionSchema>;

export const AnalyticsOverviewQuerySchema = z.object({
  range: AnalyticsRangeSchema.default('30d'),
  scope: AnalyticsScopeSchema.default('all_authorized'),
  project_id: z.string().trim().min(1).max(60).optional(),
  type: AnalyticsTypeFilterSchema.default('all'),
});
export type AnalyticsOverviewQuery = z.infer<typeof AnalyticsOverviewQuerySchema>;

const UNKNOWN_SENTINELS = new Set([
  '',
  'unknown',
  'null',
  'undefined',
  'none',
  'n/a',
  'na',
  '-',
]);

const MODEL_ALIAS_MAP: Record<string, string> = {
  // Gemini 4 family aliases (including display names & effort suffixes)
  'gemini-neon': 'gemini-4-neon',
  'gemini-4-neon': 'gemini-4-neon',
  'gemini-carbon': 'gemini-4-carbon',
  'gemini-4-carbon': 'gemini-4-carbon',
  'gemini-helium': 'gemini-4-helium',
  'gemini-4-helium': 'gemini-4-helium',
  'gemini-hydrogen': 'gemini-4-hydrogen',
  'gemini-4-hydrogen': 'gemini-4-hydrogen',
  'gemini-2-5-pro': 'gemini-2.5-pro',
  'gemini-2.5-pro': 'gemini-2.5-pro',
  'gemini-2-5-flash': 'gemini-2.5-flash',
  'gemini-2.5-flash': 'gemini-2.5-flash',
  'gemini-2-5-flash-lite': 'gemini-2.5-flash-lite',
  'gemini-2.5-flash-lite': 'gemini-2.5-flash-lite',
  // Claude family aliases
  'claude-opus-4-6': 'claude-opus-4.6',
  'claude-opus-4.6': 'claude-opus-4.6',
  'opus-4-6': 'claude-opus-4.6',
  'opus-4.6': 'claude-opus-4.6',
  'claude-opus-4-5': 'claude-opus-4.5',
  'claude-opus-4.5': 'claude-opus-4.5',
  'claude-sonnet-4-6': 'claude-sonnet-4.6',
  'claude-sonnet-4.6': 'claude-sonnet-4.6',
  'claude-sonnet-4-5': 'claude-sonnet-4.5',
  'claude-sonnet-4.5': 'claude-sonnet-4.5',
  'sonnet-4-5': 'claude-sonnet-4.5',
  'sonnet-4.5': 'claude-sonnet-4.5',
  'claude-sonnet-4': 'claude-sonnet-4',
  'claude-haiku-4-5': 'claude-haiku-4.5',
  'claude-haiku-4.5': 'claude-haiku-4.5',
  // OpenAI / Codex family aliases
  'gpt-5-4': 'gpt-5.4',
  'gpt-5.4': 'gpt-5.4',
  'gpt-5-3-codex': 'gpt-5.3-codex',
  'gpt-5.3-codex': 'gpt-5.3-codex',
  'gpt-5-2-codex': 'gpt-5.2-codex',
  'gpt-5.2-codex': 'gpt-5.2-codex',
  'gpt-5-codex': 'gpt-5-codex',
  'gpt-5': 'gpt-5',
};

/**
 * Normalizes model identifiers and human display aliases into canonical analytics keys.
 * Empty / missing / sentinel values always map to `'unknown'`.
 */
export function normalizeAnalyticsModelName(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return 'unknown';
  let value = raw.trim();
  if (!value) return 'unknown';

  // Strip known provider prefixes (e.g. "anthropic/claude-opus-4.6", "google/gemini-2.5-pro")
  value = value.replace(/^(?:anthropic|openai|google|vertex|openrouter|azure|bedrock)\//i, '');

  // Strip trailing parenthetical effort / mode annotations like " (High)", " (XHigh)", " (Thinking)"
  value = value.replace(/\s*\((?:low|medium|high|xhigh|max|fast|thinking|default)\)\s*$/i, '');

  // Normalize casing & separators
  value = value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  if (UNKNOWN_SENTINELS.has(value)) {
    return 'unknown';
  }

  // Strip trailing effort suffix on gemini / claude / gpt identifiers (e.g. gemini-4-neon-high)
  value = value.replace(/-(?:xhigh|high|medium|low)$/i, (match, _offset, full) => {
    // Only strip effort suffix when the base looks like a model name rather than a bare word
    return full.length > match.length + 2 ? '' : match;
  });

  // Direct alias lookup
  if (MODEL_ALIAS_MAP[value]) {
    return MODEL_ALIAS_MAP[value];
  }

  // Pattern normalization: claude-(opus|sonnet|haiku)-4-6 -> claude-$1-4.6 (ignoring date suffix like -20250514)
  const claudeDateStripped = value.replace(/-\d{8}$/, '');
  if (MODEL_ALIAS_MAP[claudeDateStripped]) {
    return MODEL_ALIAS_MAP[claudeDateStripped];
  }
  const claudeMinor = /^(claude-(?:opus|sonnet|haiku)-\d+)-(\d+)$/.exec(claudeDateStripped);
  if (claudeMinor) {
    return `${claudeMinor[1]}.${claudeMinor[2]}`;
  }

  // Pattern normalization: gemini-(neon|carbon|helium|hydrogen) -> gemini-4-$1
  const geminiShort = /^gemini-(neon|carbon|helium|hydrogen)$/.exec(value);
  if (geminiShort) {
    return `gemini-4-${geminiShort[1]}`;
  }

  // Pattern normalization: gpt-5-4(-codex)? -> gpt-5.4(-codex)?
  const gptMinor = /^gpt-(\d+)-(\d+)(-.+)?$/.exec(value);
  if (gptMinor) {
    return `gpt-${gptMinor[1]}.${gptMinor[2]}${gptMinor[3] ?? ''}`;
  }

  return UNKNOWN_SENTINELS.has(value) ? 'unknown' : value;
}

/**
 * Normalizes worker host identifiers for throughput aggregation.
 * Empty / missing / sentinel values map to `'unknown'`.
 */
export function normalizeAnalyticsHostName(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return 'unknown';
  const trimmed = raw.trim();
  if (!trimmed || UNKNOWN_SENTINELS.has(trimmed.toLowerCase())) {
    return 'unknown';
  }
  return trimmed;
}

export interface AnalyticsProjectRefDTO {
  id: string;
  key_prefix: string;
  name: string;
}

export interface AnalyticsKpiDTO {
  total_runs: number;
  first_pass_runs: number;
  first_attempt_audited_runs: number;
  /** Ratio in [0, 1], or null when there are zero audited first-attempt runs. Never NaN/Infinity. */
  first_pass_rate: number | null;
  /** Tasks with retry_count >= 1 in scope/window. */
  retry_tasks_count: number;
  /** Tasks with retry_count >= 2 in scope/window. */
  circuit_broken_tasks_count: number;
  /** Average milliseconds from run started_at to submitted_at across valid non-negative samples, or null. */
  avg_run_duration_ms: number | null;
  duration_sample_count: number;
  active_runs_count: number;
}

export interface AnalyticsModelRowDTO {
  model: string;
  raw_aliases: string[];
  total_runs: number;
  first_pass_runs: number;
  first_attempt_audited_runs: number;
  first_pass_rate: number | null;
  avg_duration_ms: number | null;
  duration_sample_count: number;
  audited_runs: number;
  retry_count: number;
  retry_rate: number | null;
  reject_fabrication_count: number;
  block_count: number;
  active_runs_count: number;
}

export interface AnalyticsHostRowDTO {
  host: string;
  total_runs: number;
  /** Ratio in [0, 1], 0 when total runs is 0. */
  share: number;
  active_runs_count: number;
  avg_duration_ms: number | null;
}

export interface AnalyticsAuditDecisionRowDTO {
  decision: AnalyticsAuditDecision;
  count: number;
  /** Ratio in [0, 1], 0 when total_audits is 0. */
  share: number;
}

export interface AnalyticsReworkTaskRowDTO {
  task_id: string;
  task_key: string;
  title: string;
  type: TaskType;
  status: TaskStatus;
  project_id: string;
  project_name: string;
  project_key_prefix: string;
  retry_count: number;
  max_retries: number;
  is_circuit_broken: boolean;
  latest_audit_decision: AnalyticsAuditDecision | null;
  latest_audit_summary: string | null;
  latest_audit_at: string | null;
  updated_at: string;
}

export interface AnalyticsOverviewDTO {
  generated_at: string;
  filters: {
    range: AnalyticsRange;
    scope: AnalyticsScope;
    project_id: string | null;
    type: AnalyticsTypeFilter;
  };
  window: {
    since: string | null;
    until: string;
  };
  authorized_projects: AnalyticsProjectRefDTO[];
  kpi: AnalyticsKpiDTO;
  models: AnalyticsModelRowDTO[];
  hosts: AnalyticsHostRowDTO[];
  audit_distribution: {
    total_audits: number;
    items: AnalyticsAuditDecisionRowDTO[];
  };
  rework_leaderboard: AnalyticsReworkTaskRowDTO[];
}
