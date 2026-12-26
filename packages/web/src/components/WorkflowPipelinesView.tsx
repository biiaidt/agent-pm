import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  ExternalLink,
  FlaskConical,
  GitBranch,
  GitCommitHorizontal,
  History,
  Loader2,
  Package,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Workflow,
  XCircle,
} from 'lucide-react';
import type {
  ProjectDTO,
  WorkflowAttentionReason,
  WorkflowPipelineCountsDTO,
  WorkflowPipelineDTO,
  WorkflowPipelineDetailResponse,
  WorkflowPipelineStatus,
  WorkflowRecoveryAction,
  WorkflowStepStatus,
} from '@agent-pm/shared';
import { ApiError, api } from '../api';

interface WorkflowPipelinesViewProps {
  project: ProjectDTO;
  isAdmin: boolean;
  pipelineCounts?: WorkflowPipelineCountsDTO | null;
  onSelectTask: (taskKey: string) => void;
  onSelectTestRun: (testTaskId: string) => void;
  onDataMutated?: () => void;
}

type PipelineFilter = 'all' | 'active' | 'attention' | 'terminal';

const PIPELINE_STATUS_META: Record<
  WorkflowPipelineStatus,
  { label: string; badgeClass: string; dotClass: string }
> = {
  pending: {
    label: '待启动',
    badgeClass: 'bg-slate-500/15 text-slate-300 border-slate-500/35',
    dotClass: 'bg-slate-400',
  },
  running: {
    label: '推进中',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
    dotClass: 'bg-sky-400 animate-pulse',
  },
  waiting_external: {
    label: '等待外部回执',
    badgeClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/40',
    dotClass: 'bg-indigo-400 animate-pulse',
  },
  stalled: {
    label: '断档告警',
    badgeClass: 'bg-amber-500/20 text-amber-200 border-amber-400/50',
    dotClass: 'bg-amber-400 animate-pulse',
  },
  failed: {
    label: '执行失败',
    badgeClass: 'bg-red-500/20 text-red-200 border-red-400/50',
    dotClass: 'bg-red-400',
  },
  completed: {
    label: '已完成',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    dotClass: 'bg-emerald-400',
  },
  canceled: {
    label: '已取消',
    badgeClass: 'bg-zinc-500/15 text-zinc-400 border-zinc-600/40',
    dotClass: 'bg-zinc-500',
  },
};

const ATTENTION_REASON_LABEL: Record<WorkflowAttentionReason, string> = {
  upstream_completed_next_untriggered: '上游阶段已完结，下游阶段尚未触发（衔接断档）',
  step_heartbeat_timeout: '当前阶段超过心跳阈值无推进（超时断档）',
  step_failed_retryable: '阶段执行失败，未达重试上限（可自动/一键重试）',
  retry_limit_exceeded: '重试次数已达上限或不可重试，已自动熔断（需人工关注）',
  pipeline_stalled: '流水线处于断档挂起状态',
};

const RECOVERY_ACTION_LABEL: Record<WorkflowRecoveryAction, string> = {
  none: '无需恢复',
  trigger_next_step: '触发下一阶段',
  resume_stalled_step: '接管并恢复断档阶段',
  retry_failed_step: '重试失败阶段',
  escalate_human: '人工介入 / 重置熔断',
};

const EVENT_TYPE_LABEL: Record<string, string> = {
  pipeline_created: '创建流水线',
  test_run_linked: '自动挂接 Test Run',
  test_run_rerun_linked: '重测复用并升级流水线',
  pipeline_linked_tasks_updated: '同步关联修复单',
  step_started: '启动阶段',
  step_waiting_external: '等待外部产物/人工配合',
  step_heartbeat: '心跳与回执更新',
  step_completed: '阶段完成',
  step_failed: '阶段失败',
  pipeline_stalled_detected: '服务端检测到断档',
  pipeline_recovery_claimed: '触发恢复 / 认领重试',
  pipeline_circuit_broken: '超限自动熔断',
  pipeline_completed: '流水线完结',
  pipeline_canceled: '流水线取消',
  pipeline_webhook_delivered: 'Webhook 唤醒送达',
  pipeline_webhook_failed: 'Webhook 唤醒失败',
};

function formatDurationSeconds(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `${m}m ${remS}s`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}h ${remM}m`;
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 5) return '刚刚';
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function StepStatusIcon({ status }: { status: WorkflowStepStatus }) {
  switch (status) {
    case 'completed':
      return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
    case 'running':
      return <Activity className="w-4 h-4 text-sky-400 shrink-0 animate-pulse" />;
    case 'waiting_external':
      return <Clock className="w-4 h-4 text-indigo-400 shrink-0" />;
    case 'stalled':
      return <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />;
    case 'failed':
      return <XCircle className="w-4 h-4 text-red-400 shrink-0" />;
    case 'canceled':
      return <Ban className="w-4 h-4 text-zinc-500 shrink-0" />;
    case 'pending':
    default:
      return <Play className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
  }
}

export function WorkflowPipelinesView({
  project,
  isAdmin,
  pipelineCounts,
  onSelectTask,
  onSelectTestRun,
  onDataMutated,
}: WorkflowPipelinesViewProps) {
  const [pipelines, setPipelines] = useState<WorkflowPipelineDTO[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkflowPipelineDetailResponse | null>(null);
  const [filter, setFilter] = useState<PipelineFilter>('all');
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [mutating, setMutating] = useState<'recover' | 'cancel' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [recoverNote, setRecoverNote] = useState('');

  const projectIdRef = useRef(project.id);
  projectIdRef.current = project.id;

  const loadList = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingList(true);
      try {
        const res = await api.pipelines.list(project.id, { limit: 100 });
        if (projectIdRef.current !== project.id) return;
        setPipelines(res.pipelines);
        setErrorMsg(null);
        setSelectedId((prev) => {
          if (prev && res.pipelines.some((p) => p.id === prev)) return prev;
          return res.pipelines[0]?.id ?? null;
        });
      } catch (err) {
        if (projectIdRef.current !== project.id) return;
        setErrorMsg(err instanceof ApiError ? err.message : '加载流程记忆池失败');
      } finally {
        if (!silent) setLoadingList(false);
      }
    },
    [project.id],
  );

  const loadDetail = useCallback(async (pipelineId: string, silent = false) => {
    if (!silent) setLoadingDetail(true);
    try {
      const res = await api.pipelines.get(pipelineId);
      setDetail(res);
    } catch (err) {
      if (!silent) {
        setErrorMsg(err instanceof ApiError ? err.message : '加载流水线详情失败');
      }
    } finally {
      if (!silent) setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    setPipelines([]);
    setSelectedId(null);
    setDetail(null);
    setFeedbackBanner(null);
    setCancelConfirmOpen(false);
    void loadList(false);
  }, [project.id, loadList]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    setCancelConfirmOpen(false);
    void loadDetail(selectedId, false);
  }, [selectedId, loadDetail]);

  // Background 5s refresh
  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadList(true);
      if (selectedId) {
        void loadDetail(selectedId, true);
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [loadList, loadDetail, selectedId]);

  const computedCounts = useMemo(() => {
    if (pipelineCounts && pipelines.length === 0) return pipelineCounts;
    const c = {
      active: 0,
      stalled: 0,
      actionable: 0,
      needs_human_attention: 0,
      completed: 0,
      canceled: 0,
    };
    for (const p of pipelines) {
      if (p.status === 'completed') c.completed += 1;
      else if (p.status === 'canceled') c.canceled += 1;
      else {
        c.active += 1;
        if (p.is_stalled) c.stalled += 1;
        if (p.is_actionable) c.actionable += 1;
        if (p.needs_human_attention) c.needs_human_attention += 1;
      }
    }
    return c;
  }, [pipelines, pipelineCounts]);

  const filteredPipelines = useMemo(() => {
    return pipelines.filter((p) => {
      if (filter === 'active') return p.status !== 'completed' && p.status !== 'canceled';
      if (filter === 'attention') return p.is_actionable || p.is_stalled || p.needs_human_attention;
      if (filter === 'terminal') return p.status === 'completed' || p.status === 'canceled';
      return true;
    });
  }, [pipelines, filter]);

  async function handleRecover(pipeline: WorkflowPipelineDTO) {
    setMutating('recover');
    setFeedbackBanner(null);
    try {
      const updated = await api.pipelines.recover(pipeline.id, {
        step_key: pipeline.target_step_key ?? pipeline.current_step_key ?? undefined,
        next_step_status: 'running',
        reset_retries: pipeline.needs_human_attention,
        note:
          recoverNote.trim() ||
          (pipeline.needs_human_attention
            ? 'Web 控制台人工重置熔断并恢复执行'
            : 'Web 控制台一键触发断点恢复/重试'),
        notify_webhook: true,
      });
      setDetail(updated);
      setRecoverNote('');
      setPipelines((prev) =>
        prev.map((item) => (item.id === updated.pipeline.id ? updated.pipeline : item)),
      );
      setFeedbackBanner({
        kind: 'success',
        text: `已成功触发恢复：${updated.pipeline.pipeline_key} 当前阶段 ${updated.pipeline.current_step_key ?? '—'} 已进入推进状态。`,
      });
      onDataMutated?.();
    } catch (err) {
      setFeedbackBanner({
        kind: 'error',
        text: err instanceof ApiError ? err.message : '触发恢复失败',
      });
    } finally {
      setMutating(null);
    }
  }

  async function handleCancel(pipeline: WorkflowPipelineDTO) {
    setMutating('cancel');
    setFeedbackBanner(null);
    try {
      const updated = await api.pipelines.cancel(pipeline.id, {
        reason: cancelReason.trim() || 'Web 控制台人工取消流水线',
      });
      setDetail(updated);
      setCancelConfirmOpen(false);
      setCancelReason('');
      setPipelines((prev) =>
        prev.map((item) => (item.id === updated.pipeline.id ? updated.pipeline : item)),
      );
      setFeedbackBanner({
        kind: 'success',
        text: `已取消流水线 ${updated.pipeline.pipeline_key}。`,
      });
      onDataMutated?.();
    } catch (err) {
      setFeedbackBanner({
        kind: 'error',
        text: err instanceof ApiError ? err.message : '取消流水线失败',
      });
    } finally {
      setMutating(null);
    }
  }

  const activeDetail = detail && detail.pipeline.id === selectedId ? detail : null;
  const activePipeline = activeDetail?.pipeline ?? null;
  const isTerminal =
    activePipeline?.status === 'completed' || activePipeline?.status === 'canceled';

  return (
    <div data-testid="workflow-pipelines-view" className="space-y-4">
      {/* Header & KPI Cards */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Workflow className="w-5 h-5 text-cyan-400" />
            <h2 className="text-base font-semibold text-slate-100">
              流程记忆池 · 跨阶段流水线状态
            </h2>
            <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/35">
              {project.id}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            持久化记录合流 → 出包 → 验签 → Test Hub 回归 → 人工签收 → 发布等异步长链路，自动检测断档与超限熔断并支持一键断点恢复。
          </p>
        </div>

        <button
          type="button"
          data-testid="pipelines-refresh-btn"
          onClick={() => {
            void loadList(false);
            if (selectedId) void loadDetail(selectedId, false);
          }}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin text-sky-400' : ''}`} />
          刷新状态
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div
          data-testid="kpi-active-pipelines"
          className="p-3.5 rounded-xl bg-[#11161f] border border-[#232c3d]"
        >
          <div className="text-[11px] text-slate-400">活跃流水线</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono text-sky-300 tabular-nums">
              {computedCounts.active}
            </span>
            <span className="text-[10px] text-slate-500">运行中 / 等待回执</span>
          </div>
        </div>

        <div
          data-testid="kpi-stalled-pipelines"
          className={`p-3.5 rounded-xl border ${
            computedCounts.stalled > 0
              ? 'bg-amber-500/[0.08] border-amber-400/45'
              : 'bg-[#11161f] border-[#232c3d]'
          }`}
        >
          <div className="text-[11px] text-slate-400">断档告警</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span
              className={`text-2xl font-bold font-mono tabular-nums ${
                computedCounts.stalled > 0 ? 'text-amber-300' : 'text-slate-300'
              }`}
            >
              {computedCounts.stalled}
            </span>
            <span className="text-[10px] text-amber-300/80">超时 / 下游未触发</span>
          </div>
        </div>

        <div
          data-testid="kpi-actionable-pipelines"
          className={`p-3.5 rounded-xl border ${
            computedCounts.needs_human_attention > 0
              ? 'bg-red-500/[0.09] border-red-400/50'
              : computedCounts.actionable > 0
                ? 'bg-amber-500/[0.06] border-amber-400/35'
                : 'bg-[#11161f] border-[#232c3d]'
          }`}
        >
          <div className="text-[11px] text-slate-400">待恢复 / 熔断</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span
              className={`text-2xl font-bold font-mono tabular-nums ${
                computedCounts.needs_human_attention > 0
                  ? 'text-red-300'
                  : computedCounts.actionable > 0
                    ? 'text-amber-300'
                    : 'text-slate-300'
              }`}
            >
              {computedCounts.actionable}
            </span>
            <span className="text-[10px] text-slate-400">
              {computedCounts.needs_human_attention > 0
                ? `含 ${computedCounts.needs_human_attention} 项熔断需人工`
                : '可自动/一键恢复'}
            </span>
          </div>
        </div>

        <div
          data-testid="kpi-completed-pipelines"
          className="p-3.5 rounded-xl bg-[#11161f] border border-[#232c3d]"
        >
          <div className="text-[11px] text-slate-400">已完结</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono text-emerald-300 tabular-nums">
              {computedCounts.completed}
            </span>
            <span className="text-[10px] text-slate-500">已取消 {computedCounts.canceled}</span>
          </div>
        </div>
      </div>

      {/* Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            { key: 'all', label: `全部 (${pipelines.length})` },
            { key: 'active', label: `活跃推进 (${computedCounts.active})` },
            { key: 'attention', label: `断档与待恢复 (${computedCounts.actionable})` },
            {
              key: 'terminal',
              label: `已完结 (${computedCounts.completed + computedCounts.canceled})`,
            },
          ] as Array<{ key: PipelineFilter; label: string }>
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            data-testid={`pipelines-filter-${tab.key}`}
            onClick={() => setFilter(tab.key)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
              filter === tab.key
                ? 'bg-sky-500/20 text-sky-100 border-sky-400/50'
                : 'bg-[#11161f] text-slate-400 border-[#232c3d] hover:text-slate-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/40 text-xs text-red-200">
          {errorMsg}
        </div>
      )}

      {feedbackBanner && (
        <div
          data-testid="pipeline-feedback-banner"
          className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            feedbackBanner.kind === 'success'
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
              : 'bg-red-500/15 border-red-500/40 text-red-200'
          }`}
        >
          <span>{feedbackBanner.text}</span>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="text-[11px] opacity-80 hover:opacity-100 cursor-pointer"
          >
            关闭
          </button>
        </div>
      )}

      {/* Main Split View */}
      {loadingList && pipelines.length === 0 ? (
        <div className="py-16 flex items-center justify-center text-slate-400 text-xs gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
          正在加载流程记忆池...
        </div>
      ) : filteredPipelines.length === 0 ? (
        <div
          data-testid="pipelines-empty-state"
          className="py-16 rounded-2xl bg-[#11161f] border border-[#232c3d] text-center px-4"
        >
          <Workflow className="w-8 h-8 text-slate-600 mx-auto mb-3" />
          <div className="text-sm font-medium text-slate-200">当前筛选条件下暂无流水线记录</div>
          <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
            发起 Test Hub 测试单（`create_test_run` / `rerun_test_run`）或通过 MCP（`create_workflow_pipeline`）创建跨阶段长流程时，状态机进度、心跳与断档告警会自动持久化并在此呈现。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left: Pipeline List */}
          <div className="lg:col-span-5 space-y-2.5" data-testid="pipeline-list">
            {filteredPipelines.map((p) => {
              const meta = PIPELINE_STATUS_META[p.status];
              const isSelected = p.id === selectedId;
              const pct =
                p.steps_total > 0 ? Math.round((p.steps_completed / p.steps_total) * 100) : 0;
              return (
                <button
                  key={p.id}
                  type="button"
                  data-testid={`pipeline-card-${p.pipeline_key}`}
                  onClick={() => setSelectedId(p.id)}
                  className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer space-y-2.5 ${
                    isSelected
                      ? 'bg-[#161c28] border-sky-400/60 ring-1 ring-sky-400/25'
                      : p.needs_human_attention
                        ? 'bg-[#11161f] border-red-500/40 hover:border-red-400/70'
                        : p.is_stalled
                          ? 'bg-[#11161f] border-amber-500/40 hover:border-amber-400/70'
                          : 'bg-[#11161f] border-[#232c3d] hover:border-[#34415b]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-xs font-bold text-cyan-300">
                          {p.pipeline_key}
                        </span>
                        <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-400">
                          {p.pipeline_type}
                        </span>
                        {p.external_refs.build_number && (
                          <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-violet-500/15 border border-violet-500/35 text-violet-200">
                            Build #{p.external_refs.build_number}
                          </span>
                        )}
                        {p.external_refs.test_task_id && (
                          <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/15 border border-indigo-500/35 text-indigo-200">
                            {p.external_refs.test_task_id}
                          </span>
                        )}
                        {p.external_refs.variant_key && (
                          <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-teal-500/15 border border-teal-500/35 text-teal-200">
                            {p.external_refs.variant_key}
                          </span>
                        )}
                      </div>
                      <div className="text-sm font-semibold text-slate-100 mt-1 line-clamp-2">
                        {p.name}
                      </div>
                    </div>

                    <span
                      data-testid={`pipeline-status-${p.pipeline_key}`}
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${meta.badgeClass}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
                      {meta.label}
                    </span>
                  </div>

                  {/* Progress bar */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="truncate">
                        当前阶段：
                        <span className="text-slate-200 font-medium">
                          {p.current_step_title ?? p.current_step_key ?? '全部完成'}
                        </span>
                      </span>
                      <span className="font-mono text-[10px] text-slate-300 tabular-nums shrink-0 ml-2">
                        {p.steps_completed}/{p.steps_total} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[#0b0e14] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          p.status === 'completed'
                            ? 'bg-emerald-400'
                            : p.needs_human_attention || p.status === 'failed'
                              ? 'bg-red-400'
                              : p.is_stalled
                                ? 'bg-amber-400'
                                : 'bg-sky-400'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>

                  {/* Compact alert line if actionable */}
                  {p.is_actionable && (
                    <div
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] flex items-center gap-1.5 ${
                        p.needs_human_attention
                          ? 'bg-red-500/15 text-red-200 border border-red-500/35'
                          : 'bg-amber-500/15 text-amber-200 border border-amber-500/35'
                      }`}
                    >
                      {p.needs_human_attention ? (
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-red-300" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-300" />
                      )}
                      <span className="truncate">
                        {p.attention_reason
                          ? ATTENTION_REASON_LABEL[p.attention_reason]
                          : RECOVERY_ACTION_LABEL[p.recovery_action]}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                    <span>心跳：{formatRelativeTime(p.heartbeat_at)}</span>
                    <span>
                      重试 {p.retry_count}/{p.max_retries}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Pipeline Detail Panel */}
          <div className="lg:col-span-7">
            {loadingDetail && !activePipeline ? (
              <div className="p-12 rounded-2xl bg-[#11161f] border border-[#232c3d] flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                正在加载流水线详情...
              </div>
            ) : !activeDetail || !activePipeline ? (
              <div className="p-12 rounded-2xl bg-[#11161f] border border-[#232c3d] text-center text-xs text-slate-400">
                请从左侧选择一条流水线查看详情。
              </div>
            ) : (
              <div
                data-testid="pipeline-detail-panel"
                className="rounded-2xl bg-[#11161f] border border-[#232c3d] overflow-hidden"
              >
                {/* Detail Header */}
                <div className="p-4 sm:p-5 border-b border-[#232c3d] space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300">
                          {activePipeline.pipeline_key}
                        </span>
                        <span
                          data-testid="detail-pipeline-status"
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                            PIPELINE_STATUS_META[activePipeline.status].badgeClass
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              PIPELINE_STATUS_META[activePipeline.status].dotClass
                            }`}
                          />
                          {PIPELINE_STATUS_META[activePipeline.status].label}
                        </span>
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-400">
                          重试 {activePipeline.retry_count}/{activePipeline.max_retries}
                        </span>
                        {activePipeline.idempotency_key && (
                          <span
                            className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-500 truncate max-w-[260px]"
                            title={`idempotency_key: ${activePipeline.idempotency_key}`}
                          >
                            key: {activePipeline.idempotency_key}
                          </span>
                        )}
                      </div>
                      <h3 className="text-base font-semibold text-slate-100">
                        {activePipeline.name}
                      </h3>
                    </div>

                    {/* Admin Controls */}
                    {isAdmin && !isTerminal && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          data-testid="pipeline-recover-btn"
                          disabled={mutating !== null}
                          onClick={() => void handleRecover(activePipeline)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                            activePipeline.needs_human_attention
                              ? 'bg-amber-400 hover:bg-amber-300 text-slate-950'
                              : 'bg-sky-500 hover:bg-sky-400 text-slate-950'
                          }`}
                        >
                          {mutating === 'recover' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3.5 h-3.5" />
                          )}
                          {activePipeline.needs_human_attention
                            ? '重置熔断并恢复'
                            : '触发恢复 / 重试'}
                        </button>

                        <button
                          type="button"
                          data-testid="pipeline-cancel-toggle-btn"
                          disabled={mutating !== null}
                          onClick={() => setCancelConfirmOpen((v) => !v)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-xs font-medium text-red-200 cursor-pointer disabled:opacity-50"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          取消
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Cancel confirmation drawer */}
                  {isAdmin && cancelConfirmOpen && !isTerminal && (
                    <div
                      data-testid="pipeline-cancel-confirm"
                      className="p-3 rounded-xl bg-red-500/10 border border-red-500/35 flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
                    >
                      <input
                        type="text"
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                        placeholder="输入取消原因（可选）"
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-red-500/35 text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          data-testid="pipeline-cancel-confirm-btn"
                          disabled={mutating !== null}
                          onClick={() => void handleCancel(activePipeline)}
                          className="px-3 py-1.5 rounded-lg bg-red-500 hover:bg-red-400 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {mutating === 'cancel' ? '取消中...' : '确认取消流水线'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setCancelConfirmOpen(false)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#161c28] text-slate-300 text-xs cursor-pointer"
                        >
                          返回
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Recovery / Stall Alert Callout */}
                  {activePipeline.is_actionable && (
                    <div
                      data-testid="pipeline-actionable-alert"
                      className={`p-3.5 rounded-xl border space-y-2 ${
                        activePipeline.needs_human_attention
                          ? 'bg-red-500/12 border-red-500/45'
                          : 'bg-amber-500/12 border-amber-400/45'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 text-xs font-semibold">
                          {activePipeline.needs_human_attention ? (
                            <ShieldAlert className="w-4 h-4 text-red-300 shrink-0" />
                          ) : (
                            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
                          )}
                          <span
                            className={
                              activePipeline.needs_human_attention
                                ? 'text-red-200'
                                : 'text-amber-200'
                            }
                          >
                            {activePipeline.attention_reason
                              ? ATTENTION_REASON_LABEL[activePipeline.attention_reason]
                              : '检测到待恢复状态'}
                          </span>
                        </div>
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#0b0e14]/80 border border-white/10 text-slate-200">
                          建议动作：{RECOVERY_ACTION_LABEL[activePipeline.recovery_action]}
                          {activePipeline.target_step_key
                            ? ` → ${activePipeline.target_step_key}`
                            : ''}
                        </span>
                      </div>

                      {activePipeline.recovery_hint && (
                        <p className="text-xs text-slate-200 leading-relaxed">
                          {activePipeline.recovery_hint}
                        </p>
                      )}

                      {activePipeline.last_error && (
                        <div className="p-2 rounded-lg bg-[#0b0e14]/75 border border-red-500/25 font-mono text-[11px] text-red-200 break-words">
                          最近错误：{activePipeline.last_error}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300 font-mono">
                        <span>心跳阈值：{formatDurationSeconds(activePipeline.stall_timeout_seconds)}</span>
                        {activePipeline.stalled_for_seconds !== null && (
                          <span className="text-amber-300">
                            已断档：{formatDurationSeconds(activePipeline.stalled_for_seconds)}
                          </span>
                        )}
                      </div>

                      {isAdmin && !isTerminal && (
                        <div className="pt-1 flex items-center gap-2">
                          <input
                            type="text"
                            value={recoverNote}
                            onChange={(e) => setRecoverNote(e.target.value)}
                            placeholder="附加恢复备注（可选，写入审计事件流）"
                            className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#0b0e14]/80 border border-white/15 text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* External Metadata & Cross Links */}
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-slate-300 font-mono">
                      <Clock className="w-3 h-3 text-slate-400" />
                      心跳 {formatRelativeTime(activePipeline.heartbeat_at)}（超时{' '}
                      {formatDurationSeconds(activePipeline.stall_timeout_seconds)}）
                    </span>

                    {activePipeline.external_refs.build_number && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-violet-500/12 border border-violet-500/30 text-violet-200 font-mono">
                        <Package className="w-3 h-3" />
                        Build #{activePipeline.external_refs.build_number}
                        {activePipeline.external_refs.version
                          ? ` (${activePipeline.external_refs.version})`
                          : ''}
                      </span>
                    )}

                    {activePipeline.external_refs.variant_key && (
                      <span
                        data-testid="detail-pipeline-variant"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-teal-500/12 border border-teal-500/30 text-teal-200 font-mono"
                      >
                        variant: {activePipeline.external_refs.variant_key}
                      </span>
                    )}

                    {activePipeline.external_refs.branch && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-slate-300 font-mono">
                        <GitBranch className="w-3 h-3 text-sky-400" />
                        {activePipeline.external_refs.branch}
                      </span>
                    )}

                    {activePipeline.external_refs.commit && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-slate-300 font-mono">
                        <GitCommitHorizontal className="w-3 h-3 text-emerald-400" />
                        {activePipeline.external_refs.commit.slice(0, 10)}
                      </span>
                    )}

                    {(activePipeline.external_refs.test_task_id ||
                      activePipeline.external_refs.test_run_id) && (
                      <button
                        type="button"
                        onClick={() =>
                          onSelectTestRun(
                            activePipeline.external_refs.test_task_id ??
                              activePipeline.external_refs.test_run_id!,
                          )
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 border border-violet-400/40 text-violet-200 font-mono cursor-pointer"
                      >
                        <FlaskConical className="w-3 h-3" />
                        {activePipeline.external_refs.test_task_id ??
                          activePipeline.external_refs.test_run_id}
                        <ExternalLink className="w-3 h-3 opacity-75" />
                      </button>
                    )}

                    {activePipeline.linked_task_keys.map((taskKey) => (
                      <button
                        key={taskKey}
                        type="button"
                        onClick={() => onSelectTask(taskKey)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 text-sky-200 font-mono cursor-pointer"
                      >
                        {taskKey}
                        <ExternalLink className="w-3 h-3 opacity-75" />
                      </button>
                    ))}
                  </div>
                </div>

                {/* Ordered Stages / Steps */}
                <div className="p-4 sm:p-5 border-b border-[#232c3d] space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      阶段状态机（{activePipeline.steps_completed}/{activePipeline.steps_total}）
                    </h4>
                    {activePipeline.claimed_by_name && (
                      <span className="text-[11px] font-mono text-slate-400">
                        最近恢复接管：{activePipeline.claimed_by_name}
                      </span>
                    )}
                  </div>

                  <div className="space-y-2" data-testid="pipeline-steps-list">
                    {activeDetail.steps.map((step) => {
                      const stepMeta = PIPELINE_STATUS_META[step.status];
                      const isTarget = activePipeline.target_step_key === step.step_key;
                      return (
                        <div
                          key={step.id}
                          data-testid={`pipeline-step-${step.step_key}`}
                          className={`p-3 rounded-xl border ${
                            step.status === 'stalled' || (isTarget && activePipeline.is_stalled)
                              ? 'bg-amber-500/[0.07] border-amber-400/45'
                              : step.status === 'failed'
                                ? 'bg-red-500/[0.08] border-red-500/45'
                                : step.status === 'running' || step.status === 'waiting_external'
                                  ? 'bg-sky-500/[0.06] border-sky-500/35'
                                  : 'bg-[#0b0e14]/70 border-[#232c3d]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2.5 min-w-0">
                              <div className="mt-0.5">
                                <StepStatusIcon status={step.status} />
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-mono text-[10px] text-slate-500">
                                    #{step.step_order}
                                  </span>
                                  <span className="text-xs font-semibold text-slate-100">
                                    {step.title}
                                  </span>
                                  <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-[#161c28] text-slate-400">
                                    {step.step_key}
                                  </span>
                                  <span className="font-mono text-[10px] text-slate-500">
                                    [{step.stage_type}]
                                  </span>
                                </div>
                                {step.result_summary && (
                                  <p className="text-[11px] text-emerald-200/90 mt-1">
                                    {step.result_summary}
                                  </p>
                                )}
                                {step.last_error && (
                                  <p className="text-[11px] text-red-300 mt-1 font-mono">
                                    错误：{step.last_error}
                                  </p>
                                )}
                                {step.recovery_hint && step.status !== 'completed' && (
                                  <p className="text-[11px] text-amber-200/90 mt-1">
                                    恢复指引：{step.recovery_hint}
                                  </p>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-col items-end gap-1 shrink-0">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${stepMeta.badgeClass}`}
                              >
                                {stepMeta.label}
                              </span>
                              <span className="font-mono text-[10px] text-slate-500">
                                {step.completed_at
                                  ? `完成于 ${formatRelativeTime(step.completed_at)}`
                                  : step.heartbeat_at
                                    ? `心跳 ${formatRelativeTime(step.heartbeat_at)}`
                                    : '未开始'}
                              </span>
                              {step.retry_count > 0 && (
                                <span className="font-mono text-[10px] text-amber-300">
                                  重试 {step.retry_count}/{step.max_retries}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Audit Event History */}
                <div className="p-4 sm:p-5 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    <History className="w-3.5 h-3.5 text-slate-400" />
                    历史事件流（最近 {activeDetail.events.length} 条）
                  </div>
                  {activeDetail.events.length === 0 ? (
                    <div className="text-xs text-slate-500">暂无事件记录</div>
                  ) : (
                    <div
                      data-testid="pipeline-events-list"
                      className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1"
                    >
                      {activeDetail.events.map((ev) => (
                        <div
                          key={ev.id}
                          className="px-3 py-2 rounded-lg bg-[#0b0e14]/80 border border-[#1d2536] flex items-start justify-between gap-3 text-[11px]"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold text-slate-200">
                                {EVENT_TYPE_LABEL[ev.event_type] ?? ev.event_type}
                              </span>
                              {ev.step_key && (
                                <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-[#161c28] text-cyan-300">
                                  {ev.step_key}
                                </span>
                              )}
                              <span className="font-mono text-[10px] text-slate-500">
                                {ev.actor_role}:{ev.actor_name}
                              </span>
                            </div>
                            {ev.payload &&
                              typeof ev.payload === 'object' &&
                              Object.keys(ev.payload).length > 0 && (
                                <div className="font-mono text-[10px] text-slate-400 truncate max-w-[520px]">
                                  {Object.entries(ev.payload)
                                    .filter(([, v]) => v !== null && v !== undefined && v !== '')
                                    .slice(0, 4)
                                    .map(([k, v]) =>
                                      `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`,
                                    )
                                    .join(' · ')}
                                </div>
                              )}
                          </div>
                          <span className="font-mono text-[10px] text-slate-500 shrink-0">
                            {formatRelativeTime(ev.created_at)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
