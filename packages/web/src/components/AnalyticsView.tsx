import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Filter,
  Loader2,
  RefreshCw,
  Server,
  ShieldAlert,
} from 'lucide-react';
import type {
  AnalyticsAuditDecision,
  AnalyticsOverviewDTO,
  AnalyticsRange,
  AnalyticsScope,
  AnalyticsTypeFilter,
  ProjectDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  buildAnalyticsUrl,
  formatAnalyticsDuration,
  formatAnalyticsPercent,
  parseAnalyticsSearch,
  type AnalyticsFilterState,
} from '../analyticsUrl';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import { formatRelativeTime } from '../utils';
import { TaskStatusBadge, TaskTypeBadge } from './Badges';

interface AnalyticsViewProps {
  activeProject: ProjectDTO | null;
  projects: ProjectDTO[];
  locationSearch: string;
  onSyncUrl: (nextUrl: string) => void;
  onSelectTask: (taskKey: string) => void;
  onSelectProject?: (projectId: string) => void;
}

const RANGE_OPTIONS: Array<{ value: AnalyticsRange; label: string }> = [
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部时间' },
];

const SCOPE_OPTIONS: Array<{ value: AnalyticsScope; label: string }> = [
  { value: 'all_authorized', label: '全部授权项目' },
  { value: 'project', label: '当前项目' },
];

const TYPE_OPTIONS: Array<{ value: AnalyticsTypeFilter; label: string }> = [
  { value: 'all', label: '全部类型' },
  { value: 'feature', label: '需求' },
  { value: 'improvement', label: '优化' },
  { value: 'bug', label: '缺陷' },
  { value: 'chore', label: '杂项' },
];

const AUDIT_DECISION_META: Record<
  AnalyticsAuditDecision,
  {
    label: string;
    bar: string;
    text: string;
    bg: string;
    border: string;
  }
> = {
  pass: {
    label: '通过 pass',
    bar: 'bg-emerald-500',
    text: 'text-emerald-300',
    bg: 'bg-emerald-500/12',
    border: 'border-emerald-500/30',
  },
  retry: {
    label: '打回 retry',
    bar: 'bg-amber-500',
    text: 'text-amber-300',
    bg: 'bg-amber-500/12',
    border: 'border-amber-500/35',
  },
  reject_fabrication: {
    label: '造假驳回 reject_fabrication',
    bar: 'bg-rose-500',
    text: 'text-rose-300',
    bg: 'bg-rose-500/12',
    border: 'border-rose-500/35',
  },
  block: {
    label: '阻塞 block',
    bar: 'bg-red-500',
    text: 'text-red-300',
    bg: 'bg-red-500/12',
    border: 'border-red-500/35',
  },
};

function AuditDecisionPill({ decision }: { decision: AnalyticsAuditDecision | null }) {
  if (!decision) {
    return <span className="text-[11px] text-slate-500">—</span>;
  }
  const meta = AUDIT_DECISION_META[decision];
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      {meta.label}
    </span>
  );
}

export function AnalyticsView({
  activeProject,
  projects,
  locationSearch,
  onSyncUrl,
  onSelectTask,
  onSelectProject,
}: AnalyticsViewProps) {
  const fallbackProjectId = activeProject?.id ?? projects[0]?.id ?? null;

  const [filters, setFilters] = useState<AnalyticsFilterState>(() =>
    parseAnalyticsSearch(locationSearch, fallbackProjectId),
  );
  const [data, setData] = useState<AnalyticsOverviewDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const reqSeqRef = useRef(0);
  const lastExternalSearchRef = useRef(locationSearch);

  // Re-sync filter state when browser navigation (popstate / deep link) updates URL search
  useEffect(() => {
    if (locationSearch === lastExternalSearchRef.current) return;
    lastExternalSearchRef.current = locationSearch;
    const parsed = parseAnalyticsSearch(locationSearch, fallbackProjectId);
    setFilters((prev) => {
      if (
        prev.range === parsed.range &&
        prev.scope === parsed.scope &&
        prev.projectId === parsed.projectId &&
        prev.type === parsed.type
      ) {
        return prev;
      }
      return parsed;
    });
  }, [locationSearch, fallbackProjectId]);

  // Fill in default project_id once project list loads if scope === 'project' and none was in URL
  useEffect(() => {
    if (filters.scope === 'project' && !filters.projectId && fallbackProjectId) {
      const next: AnalyticsFilterState = { ...filters, projectId: fallbackProjectId };
      setFilters(next);
      const nextUrl = buildAnalyticsUrl(next);
      lastExternalSearchRef.current = nextUrl.includes('?')
        ? `?${nextUrl.split('?')[1]}`
        : '';
      onSyncUrl(nextUrl);
    }
  }, [filters, fallbackProjectId, onSyncUrl]);

  // Keep project filter aligned when user switches sidebar project while in single-project scope
  const prevActiveProjectIdRef = useRef<string | null>(activeProject?.id ?? null);
  useEffect(() => {
    const nextActiveId = activeProject?.id ?? null;
    if (prevActiveProjectIdRef.current === nextActiveId) return;
    prevActiveProjectIdRef.current = nextActiveId;
    if (filters.scope === 'project' && nextActiveId && filters.projectId !== nextActiveId) {
      const next: AnalyticsFilterState = { ...filters, projectId: nextActiveId };
      setFilters(next);
      const nextUrl = buildAnalyticsUrl(next);
      lastExternalSearchRef.current = nextUrl.includes('?')
        ? `?${nextUrl.split('?')[1]}`
        : '';
      onSyncUrl(nextUrl);
    }
  }, [activeProject?.id, filters, onSyncUrl]);

  const updateFilters = useCallback(
    (patch: Partial<AnalyticsFilterState>) => {
      setFilters((prev) => {
        const nextScope = patch.scope ?? prev.scope;
        let nextProjectId =
          patch.projectId !== undefined ? patch.projectId : prev.projectId;
        if (nextScope === 'all_authorized') {
          nextProjectId = null;
        } else if (!nextProjectId) {
          nextProjectId = fallbackProjectId;
        }
        const next: AnalyticsFilterState = {
          range: patch.range ?? prev.range,
          scope: nextScope,
          projectId: nextProjectId,
          type: patch.type ?? prev.type,
        };
        const nextUrl = buildAnalyticsUrl(next);
        lastExternalSearchRef.current = nextUrl.includes('?')
          ? `?${nextUrl.split('?')[1]}`
          : '';
        onSyncUrl(nextUrl);
        return next;
      });
    },
    [fallbackProjectId, onSyncUrl],
  );

  // Strict on-demand fetch: triggered ONLY on initial load, filter change, or manual refresh button.
  // ZERO 5s background polling inside /analytics (AC-3 / AC-5).
  const fetchOverview = useCallback(
    async (isManual = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++reqSeqRef.current;

      if (isManual) {
        setRefreshing(true);
      } else {
        setLoading((prev) => (data === null ? true : prev));
        setRefreshing(true);
      }
      setError(null);

      try {
        const res = await api.analytics.overview(
          {
            range: filters.range,
            scope: filters.scope,
            project_id:
              filters.scope === 'project' && filters.projectId
                ? filters.projectId
                : undefined,
            type: filters.type,
          },
          { signal: controller.signal },
        );
        if (controller.signal.aborted || reqSeqRef.current !== seq) return;
        setData(res);
      } catch (err) {
        if (controller.signal.aborted || reqSeqRef.current !== seq) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setError(
          err instanceof ApiError ? err.message : '加载效能复盘数据失败，请稍后重试',
        );
      } finally {
        if (!controller.signal.aborted && reqSeqRef.current === seq) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filters.range, filters.scope, filters.projectId, filters.type],
  );

  useEffect(() => {
    void fetchOverview(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchOverview]);

  const authorizedProjects =
    data?.authorized_projects && data.authorized_projects.length > 0
      ? data.authorized_projects
      : projects.map((p) => ({ id: p.id, key_prefix: p.key_prefix, name: p.name }));

  const kpi = data?.kpi;
  const models = data?.models ?? [];
  const hosts = data?.hosts ?? [];
  const auditDistribution = data?.audit_distribution;
  const reworkRows = data?.rework_leaderboard ?? [];

  const firstPassBarPct =
    kpi && kpi.first_pass_rate !== null && Number.isFinite(kpi.first_pass_rate)
      ? Math.max(0, Math.min(100, Math.round(kpi.first_pass_rate * 100)))
      : 0;

  const isEmptyWindow =
    !loading &&
    !error &&
    data !== null &&
    data.kpi.total_runs === 0 &&
    data.rework_leaderboard.length === 0;

  const currentProjectMeta =
    filters.scope === 'project'
      ? authorizedProjects.find((p) => p.id === (filters.projectId ?? data?.filters.project_id)) ?? null
      : null;

  return (
    <div data-testid="analytics-view" className="space-y-5 min-w-0">
      {/* Header + Filter Controls (URL-synced, manual refresh only) */}
      <section
        data-testid="analytics-toolbar"
        className="bg-[#11161f] border border-[#232c3d] rounded-xl p-3.5 sm:p-4 space-y-3.5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-sky-400 shrink-0" />
              <h2 className="text-sm font-semibold text-slate-100">
                效能与成本复盘
              </h2>
              <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-[11px] text-slate-400 font-mono">
                只读聚合
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {filters.scope === 'all_authorized'
                ? `覆盖全部已授权项目（${authorizedProjects.length} 个）`
                : currentProjectMeta
                  ? `当前项目：${currentProjectMeta.name} (${currentProjectMeta.key_prefix})`
                  : '基于既有任务、Run 与审计记录实时聚合，零额外 Token 开销'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {data?.generated_at && (
              <span
                data-testid="analytics-updated-at"
                className="hidden sm:inline font-mono text-[11px] text-slate-500"
              >
                更新于 {formatRelativeTime(data.generated_at)}
              </span>
            )}
            <button
              type="button"
              data-testid="analytics-refresh-btn"
              onClick={() => void fetchOverview(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#232c3d] text-xs font-medium text-slate-200 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-sky-400 ${refreshing ? 'animate-spin' : ''}`}
              />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {/* Filter rows */}
        <div className="flex flex-wrap items-center gap-2.5 pt-2.5 border-t border-[#232c3d]/80">
          {/* Range selector */}
          <div
            data-testid="analytics-range-filter"
            role="group"
            aria-label="时间窗筛选"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#0b0e14] border border-[#232c3d]"
          >
            {RANGE_OPTIONS.map((opt) => {
              const active = filters.range === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`analytics-range-${opt.value}`}
                  aria-pressed={active}
                  onClick={() => updateFilters({ range: opt.value })}
                  className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                    active
                      ? 'bg-sky-500/20 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Scope selector */}
          <div
            data-testid="analytics-scope-filter"
            role="group"
            aria-label="项目范围筛选"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#0b0e14] border border-[#232c3d]"
          >
            {SCOPE_OPTIONS.map((opt) => {
              const active = filters.scope === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`analytics-scope-${opt.value}`}
                  aria-pressed={active}
                  onClick={() => updateFilters({ scope: opt.value })}
                  className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                    active
                      ? 'bg-sky-500/20 text-sky-100 border border-sky-400/50'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Project selector when scope === 'project' */}
          {filters.scope === 'project' && authorizedProjects.length > 0 && (
            <select
              data-testid="analytics-project-select"
              aria-label="筛选项目"
              value={filters.projectId ?? authorizedProjects[0]?.id ?? ''}
              onChange={(e) => {
                const nextPid = e.target.value;
                updateFilters({ scope: 'project', projectId: nextPid });
                onSelectProject?.(nextPid);
              }}
              className="min-h-[34px] max-w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-medium text-slate-200 focus:outline-none focus:border-sky-500/70"
            >
              {authorizedProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.key_prefix})
                </option>
              ))}
            </select>
          )}

          {/* Task type filter pills */}
          <div
            data-testid="analytics-type-filter"
            className="flex flex-wrap items-center gap-1.5"
          >
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 mr-0.5">
              <Filter className="w-3 h-3" />
              类型
            </span>
            {TYPE_OPTIONS.map((opt) => {
              const active = filters.type === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`analytics-type-${opt.value}`}
                  aria-pressed={active}
                  onClick={() => updateFilters({ type: opt.value })}
                  className={`min-h-[30px] px-2.5 py-1 rounded-lg text-xs font-medium border cursor-pointer transition ${
                    active
                      ? 'bg-sky-500/18 text-sky-100 border-sky-400/50'
                      : 'bg-[#0b0e14] text-slate-400 hover:text-slate-200 border-[#232c3d]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Error banner */}
      {error && (
        <div
          data-testid="analytics-error"
          className="bg-red-500/10 border border-red-500/35 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-red-200"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{error}</span>
          </span>
          <button
            type="button"
            onClick={() => void fetchOverview(true)}
            className="px-2.5 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-100 font-medium cursor-pointer shrink-0"
          >
            重试
          </button>
        </div>
      )}

      {/* Initial loading state */}
      {loading && data === null ? (
        <div className="py-20 flex items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
          <span>正在聚合效能复盘数据...</span>
        </div>
      ) : (
        <>
          {/* 4 KPI Cards (reusing CockpitView dark card & progress bar design) */}
          <section
            data-testid="analytics-kpi-grid"
            className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3"
          >
            {/* 1. Total Runs */}
            <div
              data-testid="kpi-total-runs"
              className="min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl p-3 sm:p-4 flex flex-col justify-between"
            >
              <div className="flex items-center justify-between text-xs text-slate-400 gap-1">
                <span className="flex items-center gap-1.5 truncate">
                  <Activity className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span className="truncate">总 Run 数</span>
                </span>
              </div>
              <div className="mt-2 sm:mt-2.5 font-mono text-xl sm:text-2xl font-semibold text-slate-100 tabular-nums">
                {kpi?.total_runs ?? 0}
              </div>
              <p className="mt-1 text-[11px] text-slate-500 truncate">
                活跃中 {kpi?.active_runs_count ?? 0} · 首轮已审{' '}
                {kpi?.first_attempt_audited_runs ?? 0}
              </p>
            </div>

            {/* 2. First-Pass Audit Rate */}
            <div
              data-testid="kpi-first-pass-rate"
              className="min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl p-3 sm:p-4 flex flex-col justify-between"
            >
              <div className="flex items-center justify-between text-xs text-slate-400 gap-1">
                <span className="flex items-center gap-1.5 truncate">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">一次过审率</span>
                </span>
                <span className="hidden sm:inline font-mono text-[10px] text-slate-500 shrink-0">
                  attempt=1 pass
                </span>
              </div>
              <div className="mt-2 sm:mt-2.5 flex items-baseline justify-between gap-2">
                <span className="font-mono text-xl sm:text-2xl font-semibold text-emerald-300 tabular-nums">
                  {formatAnalyticsPercent(kpi?.first_pass_rate)}
                </span>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                  {kpi?.first_pass_runs ?? 0} / {kpi?.first_attempt_audited_runs ?? 0}
                </span>
              </div>
              <div className="mt-2 h-1.5 rounded-full bg-[#161c28] overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-300 rounded-full"
                  style={{ width: `${firstPassBarPct}%` }}
                />
              </div>
            </div>

            {/* 3. Rework / Circuit-Broken Tasks */}
            <div
              data-testid="kpi-rework-tasks"
              className={`min-w-0 border rounded-xl p-3 sm:p-4 flex flex-col justify-between ${
                (kpi?.circuit_broken_tasks_count ?? 0) > 0
                  ? 'bg-red-500/8 border-red-500/30'
                  : (kpi?.retry_tasks_count ?? 0) > 0
                    ? 'bg-amber-500/8 border-amber-500/35'
                    : 'bg-[#11161f] border-[#232c3d]'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-slate-400 gap-1">
                <span className="flex items-center gap-1.5 truncate">
                  <AlertTriangle
                    className={`w-3.5 h-3.5 shrink-0 ${
                      (kpi?.circuit_broken_tasks_count ?? 0) > 0
                        ? 'text-red-400'
                        : (kpi?.retry_tasks_count ?? 0) > 0
                          ? 'text-amber-400'
                          : 'text-slate-500'
                    }`}
                  />
                  <span className="truncate">打回 / 熔断单数</span>
                </span>
              </div>
              <div className="mt-2 sm:mt-2.5 flex items-baseline gap-2 flex-wrap">
                <span
                  className={`font-mono text-xl sm:text-2xl font-semibold tabular-nums ${
                    (kpi?.retry_tasks_count ?? 0) > 0
                      ? 'text-amber-300'
                      : 'text-slate-200'
                  }`}
                >
                  {kpi?.retry_tasks_count ?? 0}
                </span>
                <span
                  data-testid="kpi-circuit-broken-count"
                  className={`font-mono text-xs font-medium tabular-nums ${
                    (kpi?.circuit_broken_tasks_count ?? 0) > 0
                      ? 'text-red-300'
                      : 'text-slate-500'
                  }`}
                >
                  / 熔断 {kpi?.circuit_broken_tasks_count ?? 0}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-500 truncate">
                打回 retry≥1 · 熔断 retry≥2
              </p>
            </div>

            {/* 4. Average Run Duration */}
            <div
              data-testid="kpi-avg-duration"
              className="min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl p-3 sm:p-4 flex flex-col justify-between"
            >
              <div className="flex items-center justify-between text-xs text-slate-400 gap-1">
                <span className="flex items-center gap-1.5 truncate">
                  <Clock className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                  <span className="truncate">平均单次耗时</span>
                </span>
              </div>
              <div className="mt-2 sm:mt-2.5 font-mono text-xl sm:text-2xl font-semibold text-slate-100 tabular-nums">
                {formatAnalyticsDuration(kpi?.avg_run_duration_ms)}
              </div>
              <p className="mt-1 text-[11px] text-slate-500 truncate">
                认领到提交 · 样本 {kpi?.duration_sample_count ?? 0} 次
              </p>
            </div>
          </section>

          {/* Friendly empty-window notice (zero NaN, zero 500) */}
          {isEmptyWindow && (
            <section
              data-testid="analytics-empty-state"
              className="bg-[#11161f] border border-[#232c3d] rounded-xl px-4 py-8 flex flex-col items-center justify-center text-center"
            >
              <div className="w-11 h-11 rounded-full bg-[#161c28] border border-[#232c3d] flex items-center justify-center mb-3">
                <BarChart3 className="w-5 h-5 text-slate-500" />
              </div>
              <p className="text-sm font-medium text-slate-200">
                当前筛选条件下暂无 Run 与审计数据
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-md">
                可尝试切换时间窗为「近 30 天」或「全部时间」，或将范围切换为「全部授权项目」查看历史复盘记录。
              </p>
            </section>
          )}

          {/* Model Efficiency Comparison Table */}
          <section
            data-testid="analytics-models-section"
            className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#232c3d]">
              <div className="flex items-center gap-2 min-w-0">
                <Cpu className="w-4 h-4 text-sky-400 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-100 truncate">
                  模型效能对比
                </h3>
                <span className="font-mono text-[11px] px-2 py-0.5 rounded-full bg-[#161c28] border border-[#232c3d] text-slate-400 tabular-nums">
                  {models.length}
                </span>
              </div>
              <span className="hidden sm:inline text-[11px] text-slate-500">
                已归一化别名 · 缺失归入 unknown
              </span>
            </div>

            {models.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                暂无模型运行样本
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[640px]">
                  <thead>
                    <tr className="border-b border-[#232c3d] bg-[#0e131b] text-[11px] font-semibold text-slate-400">
                      <th className="py-2.5 px-4">模型</th>
                      <th className="py-2.5 px-3 text-right">Run 数</th>
                      <th className="py-2.5 px-3">一次过审率</th>
                      <th className="py-2.5 px-3 text-right">平均耗时</th>
                      <th className="py-2.5 px-3 text-right">打回率 retry</th>
                      <th className="py-2.5 px-3 text-right">造假 / 阻塞</th>
                      <th className="py-2.5 px-4 text-right">当前活跃</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#232c3d]/70 text-xs">
                    {models.map((row) => {
                      const passBar =
                        row.first_pass_rate !== null
                          ? Math.max(0, Math.min(100, Math.round(row.first_pass_rate * 100)))
                          : 0;
                      const mergedAliases = row.raw_aliases.filter(
                        (a) => a.toLowerCase() !== row.model.toLowerCase(),
                      );
                      return (
                        <tr
                          key={row.model}
                          data-testid={`analytics-model-row-${row.model}`}
                          className="hover:bg-[#161c28]/60 transition-colors"
                        >
                          <td className="py-2.5 px-4">
                            <div className="font-mono font-medium text-slate-100">
                              {row.model}
                            </div>
                            {mergedAliases.length > 0 && (
                              <div
                                className="text-[10px] text-slate-500 truncate max-w-[240px] mt-0.5"
                                title={`归并别名: ${row.raw_aliases.join(', ')}`}
                              >
                                归并: {mergedAliases.join(', ')}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-slate-200 tabular-nums">
                            {row.total_runs}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2 min-w-[120px]">
                              <span className="font-mono text-emerald-300 tabular-nums w-11">
                                {formatAnalyticsPercent(row.first_pass_rate)}
                              </span>
                              <div className="flex-1 h-1.5 rounded-full bg-[#161c28] overflow-hidden">
                                <div
                                  className="h-full bg-emerald-500 rounded-full"
                                  style={{ width: `${passBar}%` }}
                                />
                              </div>
                            </div>
                            <div className="font-mono text-[10px] text-slate-500 tabular-nums mt-0.5">
                              {row.first_pass_runs}/{row.first_attempt_audited_runs} 首轮
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-slate-300 tabular-nums">
                            {formatAnalyticsDuration(row.avg_duration_ms)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            <span
                              className={
                                row.retry_count > 0 ? 'text-amber-300' : 'text-slate-400'
                              }
                            >
                              {formatAnalyticsPercent(row.retry_rate)}
                            </span>
                            <div className="text-[10px] text-slate-500">
                              {row.retry_count}/{row.audited_runs}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            <span
                              className={
                                row.reject_fabrication_count > 0
                                  ? 'text-rose-300 font-semibold'
                                  : 'text-slate-500'
                              }
                            >
                              {row.reject_fabrication_count}
                            </span>
                            <span className="text-slate-600 mx-1">/</span>
                            <span
                              className={
                                row.block_count > 0
                                  ? 'text-red-300 font-semibold'
                                  : 'text-slate-500'
                              }
                            >
                              {row.block_count}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                            {row.active_runs_count > 0 ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse-soft" />
                                {row.active_runs_count}
                              </span>
                            ) : (
                              <span className="text-slate-500">0</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Host Throughput & Audit Decision Distribution (2-column grid, pure CSS bars) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Host Throughput */}
            <section
              data-testid="analytics-hosts-section"
              className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#232c3d]">
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-sky-400 shrink-0" />
                  <h3 className="text-sm font-semibold text-slate-100">
                    主机吞吐分布
                  </h3>
                </div>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {hosts.length} 台主机
                </span>
              </div>

              <div className="p-4">
                {hosts.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500">
                    暂无主机吞吐记录
                  </div>
                ) : (
                  <div className="space-y-3">
                    {hosts.map((h) => {
                      const barWidth = Math.max(
                        0,
                        Math.min(100, Math.round(h.share * 100)),
                      );
                      return (
                        <div
                          key={h.host}
                          data-testid={`analytics-host-row-${h.host}`}
                          className="space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono text-slate-200 truncate">
                              {h.host}
                            </span>
                            <div className="flex items-center gap-2.5 shrink-0 font-mono text-[11px] tabular-nums">
                              {h.active_runs_count > 0 && (
                                <span className="text-emerald-300">
                                  活跃 {h.active_runs_count}
                                </span>
                              )}
                              <span className="text-slate-400">
                                均耗 {formatAnalyticsDuration(h.avg_duration_ms)}
                              </span>
                              <span className="text-slate-200 font-semibold">
                                {h.total_runs} 次
                              </span>
                              <span className="text-slate-400 w-11 text-right">
                                {formatAnalyticsPercent(h.share)}
                              </span>
                            </div>
                          </div>
                          <div className="h-1.5 rounded-full bg-[#161c28] overflow-hidden">
                            <div
                              className="h-full bg-sky-500 rounded-full transition-all duration-300"
                              style={{ width: `${barWidth}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>

            {/* Audit Decision Distribution */}
            <section
              data-testid="analytics-audits-section"
              className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#232c3d]">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-indigo-400 shrink-0" />
                  <h3 className="text-sm font-semibold text-slate-100">
                    审计结论分布
                  </h3>
                </div>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  共 {auditDistribution?.total_audits ?? 0} 次审计
                </span>
              </div>

              <div className="p-4 space-y-3">
                {(auditDistribution?.items ?? []).map((item) => {
                  const meta = AUDIT_DECISION_META[item.decision];
                  const barWidth = Math.max(
                    0,
                    Math.min(100, Math.round(item.share * 100)),
                  );
                  return (
                    <div
                      key={item.decision}
                      data-testid={`analytics-audit-row-${item.decision}`}
                      className="space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${meta.bg} ${meta.text} ${meta.border}`}
                        >
                          {meta.label}
                        </span>
                        <div className="flex items-center gap-2.5 font-mono text-[11px] tabular-nums shrink-0">
                          <span className="text-slate-200 font-semibold">
                            {item.count} 次
                          </span>
                          <span className="text-slate-400 w-11 text-right">
                            {formatAnalyticsPercent(item.share)}
                          </span>
                        </div>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#161c28] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${meta.bar}`}
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          {/* High-Frequency Rework & Circuit-Breaker Leaderboard */}
          <section
            data-testid="analytics-rework-section"
            className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#232c3d]">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-100 truncate">
                  高频返工与熔断排行
                </h3>
                <span className="font-mono text-[11px] px-2 py-0.5 rounded-full bg-[#161c28] border border-[#232c3d] text-slate-400 tabular-nums">
                  {reworkRows.length}
                </span>
              </div>
              <span className="hidden sm:inline text-[11px] text-slate-500">
                点击单号直跳任务详情核查证据与审计结论
              </span>
            </div>

            {reworkRows.length === 0 ? (
              <div
                data-testid="analytics-rework-empty"
                className="px-4 py-8 text-center text-xs text-slate-500"
              >
                当前筛选条件下暂无打回或熔断任务
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[720px]">
                  <thead>
                    <tr className="border-b border-[#232c3d] bg-[#0e131b] text-[11px] font-semibold text-slate-400">
                      <th className="py-2.5 px-4">单号</th>
                      <th className="py-2.5 px-3">标题</th>
                      <th className="py-2.5 px-3">类型</th>
                      <th className="py-2.5 px-3">项目</th>
                      <th className="py-2.5 px-3 text-right">重试次数</th>
                      <th className="py-2.5 px-4">最新审计结论摘要</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#232c3d]/70 text-xs">
                    {reworkRows.map((row) => (
                      <tr
                        key={row.task_id}
                        data-testid={`analytics-rework-row-${row.task_key}`}
                        className="hover:bg-[#161c28]/60 transition-colors"
                      >
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <a
                            href={buildTaskHref(row.task_key)}
                            data-testid={`analytics-rework-link-${row.task_key}`}
                            onClick={(e) => {
                              if (isPlainLeftClick(e)) {
                                e.preventDefault();
                                onSelectTask(row.task_key);
                              }
                            }}
                            className="inline-flex items-center gap-1 font-mono font-semibold text-sky-400 hover:text-sky-300 hover:underline"
                          >
                            <span>{row.task_key}</span>
                            <ExternalLink className="w-3 h-3 opacity-70" />
                          </a>
                        </td>
                        <td className="py-2.5 px-3 max-w-[280px]">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="text-slate-200 truncate"
                              title={row.title}
                            >
                              {row.title}
                            </span>
                            <TaskStatusBadge status={row.status} />
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <TaskTypeBadge type={row.type} />
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="text-slate-300">{row.project_name}</span>
                          <span className="ml-1.5 font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-400">
                            {row.project_key_prefix}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap font-mono tabular-nums">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                              row.is_circuit_broken
                                ? 'bg-red-500/15 text-red-300 border-red-500/35'
                                : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                            }`}
                          >
                            {row.retry_count} / {row.max_retries}
                            {row.is_circuit_broken && (
                              <span className="text-[10px]">熔断</span>
                            )}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 max-w-[320px]">
                          <div className="flex items-center gap-2 flex-wrap">
                            <AuditDecisionPill decision={row.latest_audit_decision} />
                            {row.latest_audit_summary ? (
                              <span
                                className="text-slate-400 truncate max-w-[240px]"
                                title={row.latest_audit_summary}
                              >
                                {row.latest_audit_summary}
                              </span>
                            ) : (
                              <span className="text-slate-600">无摘要</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
