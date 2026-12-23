import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Clock,
  Cpu,
  Eye,
  GitBranch,
  RefreshCw,
  Search,
  Server,
  Unlock,
  Zap,
  CheckCircle2,
  X,
} from 'lucide-react';
import type {
  AgentRunDTO,
  ProjectSnapshot,
  TaskDTO,
  TaskType,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  formatRelativeTime,
  formatRemainingSeconds,
  TASK_TYPE_META,
} from '../utils';
import {
  HumanVerificationBadge,
  PriorityBadge,
  RunStatusBadge,
  TaskStatusBadge,
  TaskTypeBadge,
} from './Badges';
import { ActiveRunPreviewPopover } from './ActiveRunPreviewPopover';

export type QueueTab =
  | 'all'
  | 'ready'
  | 'running'
  | 'awaiting_device_test'
  | 'blocked'
  | 'verified'
  | 'draft';

interface CockpitViewProps {
  snapshot: ProjectSnapshot | null;
  tasks: TaskDTO[];
  loading: boolean;
  isAdmin: boolean;
  currentUserId: string | null;
  activeTab: QueueTab;
  onTabChange: (tab: QueueTab) => void;
  onSelectTask: (key: string) => void;
  onRefresh: () => void;
  onTaskUpdated: (task: TaskDTO) => void;
  onOpenSubmitIssue: () => void;
  onOpenSubmissions: () => void;
}

export function CockpitView({
  snapshot,
  tasks,
  loading,
  isAdmin,
  currentUserId,
  activeTab,
  onTabChange,
  onSelectTask,
  onRefresh,
  onTaskUpdated,
  onOpenSubmitIssue,
  onOpenSubmissions,
}: CockpitViewProps) {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [reporterFilter, setReporterFilter] = useState<string>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [recoverTarget, setRecoverTarget] = useState<AgentRunDTO | null>(null);
  const [recoverReason, setRecoverReason] = useState('租约异常或 Agent 无响应，管理员强制释放锁');
  const [recoverNextStatus, setRecoverNextStatus] = useState<'ready' | 'blocked'>('ready');
  const [recovering, setRecovering] = useState(false);
  const [recoverError, setRecoverError] = useState<string | null>(null);
  const [previewRunId, setPreviewRunId] = useState<string | null>(null);
  const runCardRefs = useRef<Map<string, HTMLElement>>(new Map());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const activeRuns = snapshot?.active_runs ?? [];
  const staleRuns = snapshot?.stale_runs ?? [];
  const staleIds = useMemo(() => new Set(staleRuns.map((r) => r.id)), [staleRuns]);
  const combinedRuns = useMemo(() => {
    const map = new Map<string, AgentRunDTO>();
    for (const r of staleRuns) map.set(r.id, r);
    for (const r of activeRuns) {
      if (!map.has(r.id)) map.set(r.id, r);
    }
    return Array.from(map.values());
  }, [activeRuns, staleRuns]);

  const tasksByKey = useMemo(() => {
    const map = new Map<string, TaskDTO>();
    for (const t of tasks) {
      map.set(t.key.toUpperCase(), t);
    }
    return map;
  }, [tasks]);

  const previewRun = useMemo(
    () => (previewRunId ? combinedRuns.find((r) => r.id === previewRunId) ?? null : null),
    [previewRunId, combinedRuns],
  );

  // Auto-close preview if the run disappears (e.g. project switch or run completed)
  useEffect(() => {
    if (previewRunId && !previewRun) {
      setPreviewRunId(null);
    }
  }, [previewRunId, previewRun]);

  const handleToggleRunPreview = useCallback((runId: string) => {
    setPreviewRunId((prev) => (prev === runId ? null : runId));
  }, []);

  const handleClosePreview = useCallback(() => {
    setPreviewRunId(null);
  }, []);

  const tabCounts = useMemo(() => {
    const ready = tasks.filter((t) => t.status === 'ready').length;
    const running = tasks.filter(
      (t) => t.status === 'in_progress' || t.status === 'in_audit',
    ).length;
    const awaitingDevice = tasks.filter(
      (t) => t.status === 'done' && t.human_verification === 'pending',
    ).length;
    const blocked = tasks.filter((t) => t.status === 'blocked').length;
    const verified = tasks.filter(
      (t) => t.status === 'done' && t.human_verification === 'verified',
    ).length;
    const draft = tasks.filter((t) => t.status === 'draft').length;
    return {
      all: tasks.length,
      ready,
      running,
      awaiting_device_test: awaitingDevice,
      blocked,
      verified,
      draft,
    };
  }, [tasks]);

  const distinctReporters = useMemo(() => {
    const names = new Set<string>();
    for (const t of tasks) {
      const name = t.reporter_name ?? t.created_by_name;
      if (name && name.trim()) names.add(name.trim());
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks
      .filter((t) => {
        if (activeTab === 'ready' && t.status !== 'ready') return false;
        if (
          activeTab === 'running' &&
          t.status !== 'in_progress' &&
          t.status !== 'in_audit'
        )
          return false;
        if (
          activeTab === 'awaiting_device_test' &&
          !(t.status === 'done' && t.human_verification === 'pending')
        )
          return false;
        if (activeTab === 'blocked' && t.status !== 'blocked') return false;
        if (
          activeTab === 'verified' &&
          !(t.status === 'done' && t.human_verification === 'verified')
        )
          return false;
        if (activeTab === 'draft' && t.status !== 'draft') return false;

        if (typeFilter !== 'all' && t.type !== typeFilter) return false;
        if (reporterFilter === 'mine') {
          if (
            !currentUserId ||
            (t.reporter_user_id !== currentUserId && t.created_by_user_id !== currentUserId)
          ) {
            return false;
          }
        } else if (reporterFilter !== 'all') {
          const repName = t.reporter_name ?? t.created_by_name ?? '';
          if (repName !== reporterFilter) return false;
        }
        if (q) {
          const repName = t.reporter_name ?? t.created_by_name ?? '';
          const hay = `${t.key} ${t.title} ${t.description} ${repName} ${t.required_capabilities.join(' ')} ${t.target_repos.join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        return b.seq - a.seq;
      });
  }, [tasks, activeTab, typeFilter, reporterFilter, currentUserId, search]);

  async function handleToggleAutoDispatch(
    e: React.MouseEvent,
    task: TaskDTO,
  ) {
    e.stopPropagation();
    setTogglingKey(task.key);
    try {
      const updated = await api.tasks.update(task.key, {
        auto_dispatch: !task.auto_dispatch,
      });
      onTaskUpdated(updated);
    } catch {
      // keep previous state on error
    } finally {
      setTogglingKey(null);
    }
  }

  async function handleConfirmRecover() {
    if (!recoverTarget) return;
    if (!recoverReason.trim()) {
      setRecoverError('请填写释放原因');
      return;
    }
    setRecovering(true);
    setRecoverError(null);
    try {
      const res = await api.runs.recover(recoverTarget.id, {
        next_task_status: recoverNextStatus,
        reason: recoverReason.trim(),
      });
      onTaskUpdated(res.task);
      setRecoverTarget(null);
      onRefresh();
    } catch (err) {
      setRecoverError(err instanceof ApiError ? err.message : '强制释放锁失败');
    } finally {
      setRecovering(false);
    }
  }

  const tabs: Array<{ key: QueueTab; label: string; count: number; accent?: string }> = [
    { key: 'all', label: '全部', count: tabCounts.all },
    { key: 'ready', label: '待派发 Ready', count: tabCounts.ready },
    { key: 'running', label: '运行/审计中', count: tabCounts.running, accent: tabCounts.running > 0 ? 'text-emerald-300' : undefined },
    {
      key: 'awaiting_device_test',
      label: '待真机试测',
      count: tabCounts.awaiting_device_test,
      accent: tabCounts.awaiting_device_test > 0 ? 'text-amber-300' : undefined,
    },
    {
      key: 'blocked',
      label: '阻塞/熔断',
      count: tabCounts.blocked,
      accent: tabCounts.blocked > 0 ? 'text-red-300' : undefined,
    },
    { key: 'verified', label: '已验证 Verified', count: tabCounts.verified },
    { key: 'draft', label: '草稿 Draft', count: tabCounts.draft },
  ];

  const cap = snapshot?.capacity;
  const capPercent =
    cap && cap.max_concurrency > 0
      ? Math.min(100, Math.round((cap.active_count / cap.max_concurrency) * 100))
      : 0;

  return (
    <div className="space-y-5">
      {/* Top capacity strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-emerald-400" />
              并发槽位
            </span>
            <span className="hidden sm:inline font-mono text-[11px] text-slate-500">
              每 5s 自动刷新
            </span>
          </div>
          <div className="mt-2.5 flex items-end justify-between">
            <div className="font-mono text-2xl font-semibold text-slate-100 tabular-nums">
              {cap?.active_count ?? 0}
              <span className="text-sm text-slate-500 font-normal">
                {' '}/ {cap?.max_concurrency ?? 1}
              </span>
            </div>
            <span className="text-[11px] text-emerald-300">
              可用 {cap?.available_slots ?? 0}
            </span>
          </div>
          <div className="mt-2.5 h-1.5 rounded-full bg-[#161c28] overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-300 rounded-full"
              style={{ width: `${capPercent}%` }}
            />
          </div>
        </div>

        <button
          type="button"
          onClick={() => onTabChange('ready')}
          className="text-left bg-[#11161f] hover:bg-[#161c28] border border-[#232c3d] rounded-xl p-4 transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-sky-400" />
              待派发队列
            </span>
          </div>
          <div className="mt-2.5 font-mono text-2xl font-semibold text-sky-300 tabular-nums">
            {tabCounts.ready}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            可认领 {snapshot?.queues.dispatchable.length ?? 0} 项
          </p>
        </button>

        <button
          type="button"
          onClick={() => onTabChange('awaiting_device_test')}
          className={`text-left border rounded-xl p-4 transition cursor-pointer ${
            tabCounts.awaiting_device_test > 0
              ? 'bg-amber-500/8 hover:bg-amber-500/12 border-amber-500/35'
              : 'bg-[#11161f] hover:bg-[#161c28] border-[#232c3d]'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="flex items-center gap-1.5">
              <CheckCircle2
                className={`w-3.5 h-3.5 ${
                  tabCounts.awaiting_device_test > 0
                    ? 'text-amber-400'
                    : 'text-slate-500'
                }`}
              />
              待真机试测
            </span>
          </div>
          <div
            className={`mt-2.5 font-mono text-2xl font-semibold tabular-nums ${
              tabCounts.awaiting_device_test > 0
                ? 'text-amber-300'
                : 'text-slate-200'
            }`}
          >
            {tabCounts.awaiting_device_test}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            AI 审计已放行，待人工核验
          </p>
        </button>

        <button
          type="button"
          onClick={() => onTabChange('blocked')}
          className={`text-left border rounded-xl p-4 transition cursor-pointer ${
            tabCounts.blocked > 0 || staleRuns.length > 0
              ? 'bg-red-500/8 hover:bg-red-500/12 border-red-500/30'
              : 'bg-[#11161f] hover:bg-[#161c28] border-[#232c3d]'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="flex items-center gap-1.5">
              <AlertTriangle
                className={`w-3.5 h-3.5 ${
                  tabCounts.blocked > 0 || staleRuns.length > 0
                    ? 'text-red-400'
                    : 'text-slate-500'
                }`}
              />
              阻塞 / 超时租约
            </span>
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span
              className={`font-mono text-2xl font-semibold tabular-nums ${
                tabCounts.blocked > 0 ? 'text-red-300' : 'text-slate-200'
              }`}
            >
              {tabCounts.blocked}
            </span>
            {staleRuns.length > 0 && (
              <span className="text-xs font-medium text-amber-300">
                + {staleRuns.length} 超时
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            已验证通过 {tabCounts.verified} 项
          </p>
        </button>
      </div>

      {/* Active Agent Monitor */}
      <section
        data-testid="active-runs-section"
        className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap px-4 py-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 flex-wrap">
            <Activity className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-100">活跃 Agent 监控</h2>
            {combinedRuns.length > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono tabular-nums">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse-soft" />
                {combinedRuns.length}
              </span>
            )}
            {staleRuns.length > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-300 border border-amber-500/35">
                <AlertTriangle className="w-3 h-3" />
                {staleRuns.length} 租约超时
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-500">
            {combinedRuns.length > 0 && (
              <span className="hidden md:inline text-slate-500">
                点击任务卡片或序号快速预览
              </span>
            )}
            {snapshot && (
              <span className="hidden sm:inline font-mono">
                更新于 {formatRelativeTime(snapshot.generated_at)}
              </span>
            )}
            <button
              type="button"
              onClick={onRefresh}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] transition cursor-pointer"
              title="立即刷新"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="p-4">
          {combinedRuns.length === 0 ? (
            <div className="py-6 flex flex-col items-center justify-center text-center">
              <div className="w-10 h-10 rounded-full bg-[#161c28] border border-[#232c3d] flex items-center justify-center mb-2.5">
                <Bot className="w-5 h-5 text-slate-500" />
              </div>
              <p className="text-xs font-medium text-slate-300">当前无活跃 Agent 运行中</p>
              <p className="text-[11px] text-slate-500 mt-1">
                {tabCounts.ready > 0
                  ? `待派发队列中有 ${tabCounts.ready} 项任务，等待 Worker 通过 MCP 认领`
                  : (snapshot?.pending_submissions_count ?? 0) > 0
                    ? `问题收件箱中有 ${snapshot?.pending_submissions_count} 条待审核反馈，等待 AI 分拣入库`
                    : '点击右上角「提交问题」反馈需求或缺陷，由 AI 审核分拣后正式入库'}
              </p>
              {(snapshot?.pending_submissions_count ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={onOpenSubmissions}
                  className="mt-2.5 text-[11px] text-amber-300 hover:text-amber-200 underline cursor-pointer"
                >
                  前往问题收件箱查看 ({snapshot?.pending_submissions_count} 待审)
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {combinedRuns.map((run) => {
                const rem = formatRemainingSeconds(run.lease_expires_at, nowMs);
                const isStale = staleIds.has(run.id) || run.is_stale || rem.isExpired || run.status === 'stale';
                const isPreviewOpen = previewRunId === run.id;
                const matchedTask = tasksByKey.get(run.task_key.toUpperCase());
                const cardTaskTitle = run.task_title ?? matchedTask?.title;

                return (
                  <div
                    key={run.id}
                    ref={(el) => {
                      if (el) {
                        runCardRefs.current.set(run.id, el);
                      } else {
                        runCardRefs.current.delete(run.id);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                    aria-expanded={isPreviewOpen}
                    aria-haspopup="dialog"
                    data-run-preview-trigger={run.id}
                    data-testid={`active-run-card-${run.task_key}`}
                    onClick={() => handleToggleRunPreview(run.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleToggleRunPreview(run.id);
                      }
                    }}
                    className={`rounded-xl p-3.5 border transition cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 ${
                      isPreviewOpen
                        ? 'bg-[#1a2232] border-sky-400/70 ring-1 ring-sky-400/40'
                        : isStale
                          ? 'bg-amber-500/8 border-amber-500/40 hover:border-amber-400/65'
                          : 'bg-[#161c28] border-[#232c3d] hover:border-sky-500/45'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              isStale
                                ? 'bg-amber-400'
                                : 'bg-emerald-400 animate-pulse-soft'
                            }`}
                          />
                          <span className="text-xs font-semibold text-slate-100 truncate">
                            {run.agent_name}
                          </span>
                          <span className="text-[10px] font-mono text-slate-500">
                            #{run.attempt}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            data-run-preview-trigger={run.id}
                            data-testid={`active-run-key-${run.task_key}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleRunPreview(run.id);
                            }}
                            className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-sky-400 hover:text-sky-300 cursor-pointer shrink-0"
                            title="点击预览任务概要"
                          >
                            <span>{run.task_key}</span>
                            <Eye className="w-3 h-3 opacity-70" />
                          </button>
                          {cardTaskTitle && (
                            <span
                              className="text-[11px] text-slate-400 truncate"
                              title={cardTaskTitle}
                            >
                              {cardTaskTitle}
                            </span>
                          )}
                        </div>
                      </div>
                      <RunStatusBadge status={isStale ? 'stale' : run.status} />
                    </div>

                    <div className="space-y-1 text-[11px] text-slate-400 mb-3">
                      <div className="flex items-center gap-1.5 truncate">
                        <Server className="w-3 h-3 text-slate-500 shrink-0" />
                        <span className="font-mono truncate">{run.host}</span>
                        {run.model && (
                          <span className="text-slate-600 truncate">· {run.model}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 truncate">
                        <GitBranch className="w-3 h-3 text-slate-500 shrink-0" />
                        <span className="font-mono truncate">
                          {run.branch ?? '未上报分支'}
                        </span>
                      </div>
                      {run.phase_note && (
                        <p className="text-slate-300 bg-[#0b0e14]/70 border border-[#232c3d]/70 rounded-md px-2 py-1 mt-1.5 line-clamp-2">
                          {run.phase_note}
                        </p>
                      )}
                    </div>

                    <div className="pt-2.5 border-t border-[#232c3d] flex items-center justify-between gap-2">
                      <div
                        className={`inline-flex items-center gap-1 font-mono text-[11px] tabular-nums ${
                          isStale || rem.isWarning ? 'text-amber-300' : 'text-emerald-300'
                        }`}
                      >
                        <Clock className="w-3 h-3" />
                        <span>{rem.text}</span>
                      </div>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPreviewRunId(null);
                            setRecoverTarget(run);
                            setRecoverNextStatus('ready');
                            setRecoverReason('租约异常或 Agent 无响应，管理员强制释放锁');
                            setRecoverError(null);
                          }}
                          onKeyDown={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[#0b0e14] hover:bg-amber-500/20 text-slate-300 hover:text-amber-200 border border-[#232c3d] hover:border-amber-500/40 transition cursor-pointer"
                        >
                          <Unlock className="w-3 h-3" />
                          强制释放锁
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <ActiveRunPreviewPopover
        run={previewRun}
        anchorEl={previewRun ? (runCardRefs.current.get(previewRun.id) ?? null) : null}
        taskFromList={previewRun ? tasksByKey.get(previewRun.task_key.toUpperCase()) : undefined}
        isStale={
          previewRun
            ? staleIds.has(previewRun.id) ||
              Boolean(previewRun.is_stale) ||
              previewRun.status === 'stale' ||
              formatRemainingSeconds(previewRun.lease_expires_at, nowMs).isExpired
            : false
        }
        nowMs={nowMs}
        onClose={handleClosePreview}
        onOpenDetail={(key) => {
          setPreviewRunId(null);
          onSelectTask(key);
        }}
      />

      {/* Queue Tabs & Task Table */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden">
        {/* Tabs bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-[#232c3d] bg-[#0e131b]">
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {tabs.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => onTabChange(tab.key)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                    active
                      ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]/50 border border-transparent'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`font-mono text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ${
                      active
                        ? 'bg-[#0b0e14] text-slate-200'
                        : 'bg-[#161c28]/80 text-slate-400'
                    } ${tab.accent ?? ''}`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-48">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索 Key / 标题 / 提交人..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>
            <select
              aria-label="按类型筛选"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-300 focus:outline-none focus:border-sky-500/70"
            >
              <option value="all">全部类型</option>
              {(Object.keys(TASK_TYPE_META) as TaskType[]).map((t) => (
                <option key={t} value={t}>
                  {TASK_TYPE_META[t].label}
                </option>
              ))}
            </select>
            <select
              aria-label="按提交人筛选"
              data-testid="task-reporter-filter"
              value={reporterFilter}
              onChange={(e) => setReporterFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-300 focus:outline-none focus:border-sky-500/70"
            >
              <option value="all">全部提交人</option>
              {currentUserId && <option value="mine">我提交的</option>}
              {distinctReporters.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#232c3d] text-[11px] font-medium text-slate-400 bg-[#0b0e14]/40">
                <th className="py-2.5 px-4 w-14">优先</th>
                <th className="py-2.5 px-3 w-24">Key</th>
                <th className="py-2.5 px-3 w-16">类型</th>
                <th className="py-2.5 px-3 w-24">状态</th>
                <th className="py-2.5 px-3 min-w-[240px]">标题</th>
                <th className="py-2.5 px-3 w-32">提交人</th>
                <th className="py-2.5 px-3 w-40">能力 / 仓库</th>
                <th className="py-2.5 px-3 w-20 text-center">自动派发</th>
                <th className="py-2.5 px-3 w-16 text-center">重试</th>
                <th className="py-2.5 px-4 w-28">真机核验</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#232c3d]/70">
              {filteredTasks.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center">
                    <p className="text-xs text-slate-400">当前筛选条件下暂无任务</p>
                    {tasks.length === 0 && (
                      <button
                        type="button"
                        onClick={onOpenSubmitIssue}
                        className="mt-3 px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold transition cursor-pointer"
                      >
                        提交首个问题反馈
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                filteredTasks.map((task) => {
                  const needsTest =
                    task.status === 'done' && task.human_verification === 'pending';
                  const reporterName = task.reporter_name ?? task.created_by_name;
                  const reporterDeleted = task.reporter_deleted || task.created_by_deleted;
                  return (
                    <tr
                      key={task.key}
                      data-testid={`task-row-${task.key}`}
                      onClick={() => onSelectTask(task.key)}
                      className={`group transition cursor-pointer ${
                        needsTest
                          ? 'bg-amber-500/[0.04] hover:bg-amber-500/[0.09]'
                          : 'hover:bg-[#161c28]'
                      }`}
                    >
                      <td className="py-2.5 px-4">
                        <PriorityBadge priority={task.priority} />
                      </td>
                      <td className="py-2.5 px-3 font-mono text-xs font-semibold text-sky-400 group-hover:text-sky-300 whitespace-nowrap">
                        {task.key}
                      </td>
                      <td className="py-2.5 px-3">
                        <TaskTypeBadge type={task.type} />
                      </td>
                      <td className="py-2.5 px-3">
                        <TaskStatusBadge status={task.status} />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="text-xs font-medium text-slate-100 line-clamp-1">
                          {task.title}
                        </div>
                        {task.blocked_reason && task.status === 'blocked' && (
                          <div className="text-[11px] text-red-300/80 truncate mt-0.5">
                            阻塞: {task.blocked_reason}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {reporterName ? (
                          <div className="flex items-center gap-1 text-xs text-slate-300 whitespace-nowrap">
                            <span className="truncate max-w-[96px]" title={reporterName}>
                              {reporterName}
                            </span>
                            {reporterDeleted && (
                              <span className="px-1 py-0.2 rounded bg-zinc-500/20 border border-zinc-600/40 text-[9px] text-zinc-400 shrink-0">
                                已删除
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap gap-1 max-w-[180px]">
                          {task.required_capabilities.slice(0, 3).map((cap) => (
                            <span
                              key={cap}
                              className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[#0b0e14] border border-[#232c3d] text-slate-300"
                            >
                              {cap}
                            </span>
                          ))}
                          {task.target_repos.slice(0, 2).map((repo) => (
                            <span
                              key={repo}
                              className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-indigo-500/10 border border-indigo-500/25 text-indigo-300"
                            >
                              {repo}
                            </span>
                          ))}
                          {task.required_capabilities.length === 0 &&
                            task.target_repos.length === 0 && (
                              <span className="text-[11px] text-slate-600">—</span>
                            )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          disabled={!isAdmin || togglingKey === task.key}
                          onClick={(e) => {
                            if (!isAdmin) {
                              e.stopPropagation();
                              return;
                            }
                            void handleToggleAutoDispatch(e, task);
                          }}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition disabled:opacity-50 ${
                            isAdmin ? 'cursor-pointer' : 'cursor-not-allowed'
                          } ${
                            task.auto_dispatch
                              ? 'bg-emerald-500/30 border-emerald-500/60'
                              : 'bg-[#0b0e14] border-[#232c3d]'
                          }`}
                          title={
                            !isAdmin
                              ? '仅管理员可切换自动派发'
                              : task.auto_dispatch
                                ? '点击暂停自动派发'
                                : '点击开启自动派发'
                          }
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                              task.auto_dispatch
                                ? 'translate-x-4 bg-emerald-400'
                                : 'translate-x-0.5 bg-slate-500'
                            }`}
                          />
                        </button>
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono text-xs tabular-nums">
                        <span
                          className={
                            task.retry_count > 0 ? 'text-amber-300' : 'text-slate-500'
                          }
                        >
                          {task.retry_count}
                        </span>
                        <span className="text-slate-600">
                          /{task.max_retries ?? snapshot?.project.max_retries ?? 2}
                        </span>
                      </td>
                      <td className="py-2.5 px-4">
                        <HumanVerificationBadge status={task.human_verification} />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Force Recover Lock Modal */}
      {recoverTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-md bg-[#11161f] border border-[#232c3d] rounded-2xl shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#232c3d]">
              <div className="flex items-center gap-2 text-amber-300">
                <Unlock className="w-4 h-4" />
                <h3 className="text-sm font-semibold">强制释放租约锁</h3>
              </div>
              <button
                type="button"
                onClick={() => setRecoverTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="p-3 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-sky-400">
                    {recoverTarget.task_key}
                  </span>
                  <span className="text-slate-500 font-mono">
                    Attempt #{recoverTarget.attempt}
                  </span>
                </div>
                <div className="text-slate-300">
                  {recoverTarget.agent_name} @ {recoverTarget.host}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  释放后任务状态
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setRecoverNextStatus('ready')}
                    className={`py-2 px-3 rounded-lg border text-xs font-medium transition cursor-pointer ${
                      recoverNextStatus === 'ready'
                        ? 'bg-sky-500/15 border-sky-500/45 text-sky-200'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-400'
                    }`}
                  >
                    退回待派发 (ready)
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecoverNextStatus('blocked')}
                    className={`py-2 px-3 rounded-lg border text-xs font-medium transition cursor-pointer ${
                      recoverNextStatus === 'blocked'
                        ? 'bg-red-500/15 border-red-500/45 text-red-200'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-400'
                    }`}
                  >
                    标记为阻塞 (blocked)
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  操作原因
                </label>
                <textarea
                  rows={2}
                  value={recoverReason}
                  onChange={(e) => setRecoverReason(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-amber-500/70"
                />
              </div>

              {recoverError && (
                <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                  {recoverError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRecoverTarget(null)}
                  className="px-3.5 py-2 rounded-lg text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={recovering}
                  onClick={handleConfirmRecover}
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
                >
                  {recovering ? '释放中...' : '确认释放锁'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
