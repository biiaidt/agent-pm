import type {
  AnalyticsRange,
  AnalyticsScope,
  AnalyticsTypeFilter,
} from '@agent-pm/shared';

export interface AnalyticsFilterState {
  range: AnalyticsRange;
  scope: AnalyticsScope;
  projectId: string | null;
  type: AnalyticsTypeFilter;
}

const VALID_RANGES = new Set<AnalyticsRange>(['7d', '30d', 'all']);
const VALID_SCOPES = new Set<AnalyticsScope>(['project', 'all_authorized']);
const VALID_TYPES = new Set<AnalyticsTypeFilter>([
  'all',
  'feature',
  'improvement',
  'bug',
  'chore',
]);

/**
 * Parses `/analytics` URL query params into normalized filter state, falling back safely
 * to defaults when parameters are absent or invalid.
 */
export function parseAnalyticsSearch(
  search: string,
  fallbackProjectId: string | null,
): AnalyticsFilterState {
  const sp = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);

  const rawRange = sp.get('range')?.trim() ?? '';
  const range: AnalyticsRange = VALID_RANGES.has(rawRange as AnalyticsRange)
    ? (rawRange as AnalyticsRange)
    : '30d';

  const rawScope = sp.get('scope')?.trim() ?? '';
  const scope: AnalyticsScope = VALID_SCOPES.has(rawScope as AnalyticsScope)
    ? (rawScope as AnalyticsScope)
    : 'all_authorized';

  const rawType = sp.get('type')?.trim() ?? '';
  const type: AnalyticsTypeFilter = VALID_TYPES.has(rawType as AnalyticsTypeFilter)
    ? (rawType as AnalyticsTypeFilter)
    : 'all';

  const rawProjectId = sp.get('project_id')?.trim() || null;
  const projectId = scope === 'project' ? (rawProjectId ?? fallbackProjectId) : null;

  return { range, scope, projectId, type };
}

/**
 * Serializes Analytics filter state into a canonical `/analytics?...` URL for History sync & F5 restore.
 */
export function buildAnalyticsUrl(filters: AnalyticsFilterState): string {
  const sp = new URLSearchParams();
  sp.set('range', filters.range);
  sp.set('scope', filters.scope);
  if (filters.scope === 'project' && filters.projectId) {
    sp.set('project_id', filters.projectId);
  }
  if (filters.type !== 'all') {
    sp.set('type', filters.type);
  }
  const qs = sp.toString();
  return qs ? `/analytics?${qs}` : '/analytics';
}

/**
 * Formats a ratio in [0, 1] as a safe percentage string; returns '—' when denominator is 0 / null.
 */
export function formatAnalyticsPercent(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) {
    return '—';
  }
  const pct = Math.max(0, Math.min(100, rate * 100));
  return `${pct.toFixed(pct === 0 || pct === 100 ? 0 : 1)}%`;
}

/**
 * Formats milliseconds into human-readable duration (e.g. '42s', '3m 18s', '1h 12m'); returns '—' when unavailable.
 */
export function formatAnalyticsDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}
