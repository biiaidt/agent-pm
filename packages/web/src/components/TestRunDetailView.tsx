import { useState, useEffect, useCallback, useMemo, type FormEvent } from 'react';
import {
  ArrowLeft,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  XCircle,
  CheckCircle2,
  Clock,
  Loader2,
  Bot,
  Paperclip,
  ExternalLink,
  Download,
  Eye,
  FileText,
  Film,
  Image as ImageIcon,
  Link2,
  GitBranch,
  GitCommit,
  Copy,
  Check,
  X,
  ArrowRight,
  ArrowDown,
  Lock,
  Unlock,
  Layers,
} from 'lucide-react';
import type {
  LineageLinkedTaskDTO,
  ProjectDTO,
  TaskDTO,
  TestArtifactDTO,
  TestExecutionDTO,
  TestRunDTO,
  TestRunLineageResponse,
  TestRunStatusResponse,
  TestStageProgress,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import {
  copyToClipboard,
  formatBytes,
  formatDateTime,
  formatDurationBetween,
  formatRelativeTime,
  TEST_ARTIFACT_KIND_LABELS,
  TEST_EXECUTION_STATUS_META,
  TEST_FAILURE_POLICY_META,
  TEST_RERUN_MODE_META,
  TEST_RUN_STATUS_META,
  TEST_STAGE_MODE_META,
} from '../utils';
import {
  HumanVerificationBadge,
  PriorityBadge,
  TaskStatusBadge,
} from './Badges';
import { FormattedText } from './FormattedText';
import { ImageLightbox } from './ImageLightbox';

interface TestRunDetailViewProps {
  testTaskId: string;
  project: ProjectDTO;
  tasks: TaskDTO[];
  isAdmin: boolean;
  initialExecutionId?: string | null;
  onClearInitialExecution?: () => void;
  onBackToList: () => void;
  onSelectRun: (testTaskId: string) => void;
  onOpenRerun: (run: TestRunDTO) => void;
  onSelectTask: (taskKey: string) => void;
  onRunMutated: () => void;
}

function getExecutionStatusLabel(exec: TestExecutionDTO): string {
  if (exec.status === 'skipped') {
    if (exec.skip_reason === 'pipeline_blocked') return '被阻断未执行';
    if (exec.skip_reason?.startsWith('dependency_failed')) return '依赖失败跳过';
    return '已跳过';
  }
  return TEST_EXECUTION_STATUS_META[exec.status].label;
}

function NodeStatusIcon({ exec }: { exec: TestExecutionDTO }) {
  switch (exec.status) {
    case 'passed':
      return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
    case 'warning':
      return <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />;
    case 'failed':
      return <XCircle className="w-4 h-4 text-red-400 shrink-0" />;
    case 'running':
      return <Loader2 className="w-4 h-4 text-sky-400 animate-spin shrink-0" />;
    case 'skipped':
      return <Lock className="w-3.5 h-3.5 text-zinc-500 shrink-0" />;
    default:
      return <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
  }
}

export function TestRunDetailView({
  testTaskId,
  project,
  tasks,
  isAdmin,
  initialExecutionId,
  onClearInitialExecution,
  onBackToList,
  onSelectRun,
  onOpenRerun,
  onSelectTask,
  onRunMutated,
}: TestRunDetailViewProps) {
  const [statusData, setStatusData] = useState<TestRunStatusResponse | null>(null);
  const [lineageData, setLineageData] = useState<TestRunLineageResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<TestArtifactDTO | null>(null);
  const [expandedTextArtifacts, setExpandedTextArtifacts] = useState<Record<string, string>>({});
  const [loadingTextArtId, setLoadingTextArtId] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);
  const [copiedError, setCopiedError] = useState(false);

  // Admin manual link ticket state inside node drawer
  const [linkTaskKeyInput, setLinkTaskKeyInput] = useState('');
  const [linkingTask, setLinkingTask] = useState(false);
  const [linkBanner, setLinkBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Admin stale lease recover state
  const [recoveringExec, setRecoveringExec] = useState(false);

  const loadRunDetail = useCallback(
    async (targetTestTaskId: string, silent = false) => {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const [st, lin] = await Promise.all([
          api.testHub.runs.status(targetTestTaskId),
          api.testHub.runs.lineageByRun(targetTestTaskId).catch(() => null),
        ]);
        setStatusData(st);
        if (lin) setLineageData(lin);
      } catch (err) {
        if (!silent) {
          setError(err instanceof ApiError ? err.message : '加载发版测试详情失败');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    setSelectedExecutionId(null);
    setLinkBanner(null);
    setLinkTaskKeyInput('');
    void loadRunDetail(testTaskId, false);
  }, [testTaskId, loadRunDetail]);

  // Poll every 4s while queued or running
  useEffect(() => {
    const st = statusData?.run.status;
    if (st !== 'queued' && st !== 'running') return;
    const timer = window.setInterval(() => {
      void loadRunDetail(testTaskId, true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [statusData?.run.status, testTaskId, loadRunDetail]);

  // Focus execution node when deep-linked from TaskDetailPanel
  useEffect(() => {
    if (!initialExecutionId || !statusData) return;
    const exists = statusData.stages.some((s) =>
      s.executions.some((e) => e.id === initialExecutionId),
    );
    if (exists) {
      setSelectedExecutionId(initialExecutionId);
    }
    onClearInitialExecution?.();
  }, [initialExecutionId, statusData, onClearInitialExecution]);

  // Close drawer on Escape (unless ImageLightbox is open)
  useEffect(() => {
    if (!selectedExecutionId || previewImage) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setSelectedExecutionId(null);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedExecutionId, previewImage]);

  const tasksMap = useMemo(() => {
    const map = new Map<string, TaskDTO | LineageLinkedTaskDTO>();
    for (const t of tasks) map.set(t.key.toUpperCase(), t);
    for (const lt of lineageData?.linked_tasks ?? []) {
      if (!map.has(lt.key.toUpperCase())) {
        map.set(lt.key.toUpperCase(), lt);
      }
    }
    return map;
  }, [tasks, lineageData]);

  const artifactsByExecId = useMemo(() => {
    const map = new Map<string, TestArtifactDTO[]>();
    if (!statusData) return map;
    const byId = new Map<string, TestArtifactDTO>();
    for (const a of statusData.artifacts) {
      byId.set(a.id, a);
      if (a.execution_id) {
        const arr = map.get(a.execution_id) ?? [];
        arr.push(a);
        map.set(a.execution_id, arr);
      }
    }
    for (const st of statusData.stages) {
      for (const e of st.executions) {
        const arr = map.get(e.id) ?? [];
        const seen = new Set(arr.map((x) => x.id));
        for (const aid of e.artifact_ids) {
          const found = byId.get(aid);
          if (found && !seen.has(found.id)) {
            arr.push(found);
            seen.add(found.id);
          }
        }
        if (arr.length > 0) map.set(e.id, arr);
      }
    }
    return map;
  }, [statusData]);

  const selectedNodeBundle = useMemo((): {
    execution: TestExecutionDTO;
    stage: TestStageProgress;
  } | null => {
    if (!statusData || !selectedExecutionId) return null;
    for (const stage of statusData.stages) {
      const found = stage.executions.find((e) => e.id === selectedExecutionId);
      if (found) return { execution: found, stage };
    }
    return null;
  }, [statusData, selectedExecutionId]);

  async function handleToggleTextArtifact(art: TestArtifactDTO) {
    if (expandedTextArtifacts[art.id] !== undefined) {
      setExpandedTextArtifacts((prev) => {
        const next = { ...prev };
        delete next[art.id];
        return next;
      });
      return;
    }
    setLoadingTextArtId(art.id);
    try {
      const res = await fetch(art.download_url, { credentials: 'same-origin' });
      const txt = await res.text();
      setExpandedTextArtifacts((prev) => ({
        ...prev,
        [art.id]: txt.length > 20000 ? `${txt.slice(0, 20000)}\n... [内容过长已截断，请下载完整文件]` : txt,
      }));
    } catch {
      setExpandedTextArtifacts((prev) => ({
        ...prev,
        [art.id]: '[读取日志预览失败，请直接点击下载查看]',
      }));
    } finally {
      setLoadingTextArtId(null);
    }
  }

  async function handleLinkTaskSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedNodeBundle) return;
    const key = linkTaskKeyInput.trim().toUpperCase();
    if (!key) {
      setLinkBanner({ type: 'error', text: '请输入要关联的修复 Ticket 单号' });
      return;
    }
    setLinkingTask(true);
    setLinkBanner(null);
    try {
      const res = await api.testHub.executions.linkTask(selectedNodeBundle.execution.id, {
        task_key: key,
      });
      setLinkTaskKeyInput('');
      setLinkBanner({
        type: 'success',
        text: res.already_linked
          ? `修复单 ${res.task_key} 已处于关联状态`
          : `已成功双向关联修复单 ${res.task_key}`,
      });
      await loadRunDetail(testTaskId, true);
      onRunMutated();
    } catch (err) {
      setLinkBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : '关联修复单失败',
      });
    } finally {
      setLinkingTask(false);
    }
  }

  async function handleRecoverExecution(exec: TestExecutionDTO, action: 'requeue' | 'fail') {
    setRecoveringExec(true);
    setLinkBanner(null);
    try {
      await api.testHub.executions.recover(exec.id, {
        action,
        force: true,
        reason: 'Web 控制台管理员手动回收超时/卡死测试节点',
      });
      await loadRunDetail(testTaskId, true);
      onRunMutated();
    } catch (err) {
      setLinkBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : '回收执行锁失败',
      });
    } finally {
      setRecoveringExec(false);
    }
  }

  function focusNodeByExecutionId(executionId: string) {
    setSelectedExecutionId(executionId);
    setLinkBanner(null);
  }

  if (loading && !statusData) {
    return (
      <div className="py-20 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
        <span>正在加载发版测试流水线拓扑与谱系...</span>
      </div>
    );
  }

  if (error && !statusData) {
    return (
      <div className="space-y-3">
        <button
          type="button"
          onClick={onBackToList}
          className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-200 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          返回运行大盘
        </button>
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      </div>
    );
  }

  if (!statusData) return null;

  const { run, progress, stages } = statusData;
  const runMeta = TEST_RUN_STATUS_META[run.status];
  const rerunMeta = TEST_RERUN_MODE_META[run.rerun_mode];
  const warningsList =
    statusData.warnings.length > 0 ? statusData.warnings : statusData.warnings_summary;
  const lineageRounds = lineageData?.rounds ?? [];

  return (
    <div data-testid="test-run-detail-view" className="space-y-4 min-w-0">
      {/* Top Action & Breadcrumb Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          data-testid="testhub-back-to-runs-btn"
          onClick={onBackToList}
          className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] hover:bg-[#161c28] border border-[#232c3d] text-xs font-medium text-slate-200 transition cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5 text-sky-400" />
          返回测试运行大盘
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadRunDetail(testTaskId, false)}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] hover:bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-sky-400' : ''}`} />
            刷新
          </button>

          {isAdmin && (
            <button
              type="button"
              data-testid="run-detail-rerun-btn"
              onClick={() => onOpenRerun(run)}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-0 px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              发起重测 (Round {run.round + 1})
            </button>
          )}
        </div>
      </div>

      {/* 1. Run Overview & Release Qualification Card */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-4 min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3 min-w-0">
          <div className="space-y-2 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-base font-bold text-sky-400">
                {run.test_task_id}
              </span>
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-500/35 font-mono text-xs font-semibold text-indigo-200">
                Round {run.round}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${runMeta.bg} ${runMeta.text} ${runMeta.border}`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${runMeta.dot} ${
                    run.status === 'running' ? 'animate-pulse-soft' : ''
                  }`}
                />
                {runMeta.label}
              </span>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono border ${rerunMeta.bg} ${rerunMeta.text} ${rerunMeta.border}`}
              >
                {rerunMeta.shortLabel}
              </span>
            </div>

            <div className="text-sm font-semibold text-slate-100 break-words">
              {run.suite_name}{' '}
              <span className="font-mono text-xs font-normal text-slate-400">
                ({run.suite_key})
              </span>
            </div>

            {run.note && (
              <p className="text-xs text-slate-400 break-words">{run.note}</p>
            )}
          </div>

          {/* Release Qualification Badge */}
          <div className="shrink-0">
            {statusData.release_qualified ? (
              <div
                data-testid="release-qualified-badge"
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-400/50 text-emerald-200"
              >
                <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                <div>
                  <div className="text-xs font-bold tracking-wide">
                    Release Qualified · 允许发版放行
                  </div>
                  <div className="text-[10px] text-emerald-300/80">
                    {warningsList.length > 0
                      ? `核心无失败阻断（含 ${warningsList.length} 项非阻断告警可人工确认）`
                      : '全阶段全部用例 100% 验证通过'}
                  </div>
                </div>
              </div>
            ) : run.status === 'blocked' ? (
              <div
                data-testid="release-blocked-badge"
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-red-500/15 border border-red-500/45 text-red-200"
              >
                <ShieldAlert className="w-5 h-5 text-red-400 shrink-0" />
                <div>
                  <div className="text-xs font-bold tracking-wide">
                    Blocked · 流水线失败阻断禁发
                  </div>
                  <div className="text-[10px] text-red-300/85">
                    需修复阻断问题并发起新一轮重测通过后方可放行
                  </div>
                </div>
              </div>
            ) : (
              <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-sky-500/12 border border-sky-500/35 text-sky-200">
                <Loader2 className="w-4 h-4 text-sky-400 animate-spin shrink-0" />
                <div className="text-xs font-medium">正在执行流水线准入验证...</div>
              </div>
            )}
          </div>
        </div>

        {/* Build Artifact Metadata Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs">
          <div className="min-w-0">
            <div className="text-[10px] text-slate-500">正式包版本 / 构建号 / 渠道</div>
            <div className="font-mono font-semibold text-slate-100 mt-0.5 truncate">
              v{run.artifact.version}
              {run.artifact.build_number ? ` (#${run.artifact.build_number})` : ''}
              {run.artifact.channel ? ` · ${run.artifact.channel}` : ''}
            </div>
          </div>

          <div className="min-w-0">
            <div className="text-[10px] text-slate-500">安装包地址</div>
            {run.artifact.installer_url ? (
              <a
                href={run.artifact.installer_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-sky-300 hover:text-sky-200 mt-0.5 max-w-full truncate"
                title={run.artifact.installer_url}
              >
                <span className="truncate">{run.artifact.installer_url}</span>
                <ExternalLink className="w-3 h-3 shrink-0" />
              </a>
            ) : (
              <div className="text-slate-500 mt-0.5">—</div>
            )}
          </div>

          <div className="min-w-0">
            <div className="text-[10px] text-slate-500">SHA-256 摘要</div>
            {run.artifact.sha256 ? (
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyToClipboard(run.artifact.sha256!);
                  if (ok) {
                    setCopiedSha(true);
                    window.setTimeout(() => setCopiedSha(false), 1500);
                  }
                }}
                className="inline-flex items-center gap-1 font-mono text-slate-200 hover:text-sky-300 mt-0.5 cursor-pointer max-w-full"
                title={run.artifact.sha256}
              >
                <span className="truncate">
                  {run.artifact.sha256.slice(0, 12)}…{run.artifact.sha256.slice(-8)}
                </span>
                {copiedSha ? (
                  <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                ) : (
                  <Copy className="w-3 h-3 text-slate-400 shrink-0" />
                )}
              </button>
            ) : (
              <div className="text-slate-500 mt-0.5">—</div>
            )}
          </div>

          <div className="min-w-0">
            <div className="text-[10px] text-slate-500">发起者 & 更新时间</div>
            <div className="text-slate-300 mt-0.5 truncate">
              {run.created_by_name} · {formatRelativeTime(run.updated_at)}
            </div>
          </div>
        </div>

        {/* Commits if present */}
        {run.artifact.commits && run.artifact.commits.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="inline-flex items-center gap-1 text-slate-500 mr-1">
              <GitCommit className="w-3.5 h-3.5 text-sky-400" />
              关联提交:
            </span>
            {run.artifact.commits.map((c, idx) => {
              const label =
                typeof c === 'string'
                  ? c
                  : `${c.repo ? `${c.repo}:` : ''}${c.sha.slice(0, 8)}${c.message ? ` (${c.message})` : ''}`;
              return (
                <span
                  key={idx}
                  className="px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] font-mono text-slate-300 max-w-full truncate"
                >
                  {label}
                </span>
              );
            })}
          </div>
        )}

        {/* Progress Bar & Counts */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-slate-300 tabular-nums">
                总进度 {progress.finished}/{progress.total} ({progress.percent}%)
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-500/12 border border-emerald-500/30 font-mono text-[11px] text-emerald-300 tabular-nums">
                通过 {progress.counts.passed}
              </span>
              <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/40 font-mono text-[11px] text-amber-200 tabular-nums">
                告警 {progress.counts.warning}
              </span>
              <span className="px-2 py-0.5 rounded bg-red-500/15 border border-red-500/40 font-mono text-[11px] text-red-200 tabular-nums">
                失败 {progress.counts.failed}
              </span>
              <span className="px-2 py-0.5 rounded bg-zinc-500/15 border border-zinc-600/40 font-mono text-[11px] text-zinc-300 tabular-nums">
                阻断/跳过 {progress.counts.skipped}
              </span>
              {progress.counts.running > 0 && (
                <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-400/40 font-mono text-[11px] text-sky-200 tabular-nums">
                  运行中 {progress.counts.running}
                </span>
              )}
              {progress.counts.inherited > 0 && (
                <span className="px-2 py-0.5 rounded bg-violet-500/14 border border-violet-500/35 font-mono text-[11px] text-violet-300 tabular-nums">
                  断点继承 {progress.counts.inherited}
                </span>
              )}
            </div>
          </div>

          <div className="h-2 w-full rounded-full bg-[#0b0e14] border border-[#232c3d] overflow-hidden flex">
            {progress.total > 0 && (
              <>
                {progress.counts.passed > 0 && (
                  <div
                    style={{ width: `${(progress.counts.passed / progress.total) * 100}%` }}
                    className="bg-emerald-400 h-full"
                  />
                )}
                {progress.counts.warning > 0 && (
                  <div
                    style={{ width: `${(progress.counts.warning / progress.total) * 100}%` }}
                    className="bg-amber-400 h-full"
                  />
                )}
                {progress.counts.failed > 0 && (
                  <div
                    style={{ width: `${(progress.counts.failed / progress.total) * 100}%` }}
                    className="bg-red-500 h-full"
                  />
                )}
                {progress.counts.running > 0 && (
                  <div
                    style={{ width: `${(progress.counts.running / progress.total) * 100}%` }}
                    className="bg-sky-400 h-full animate-pulse"
                  />
                )}
                {progress.counts.skipped > 0 && (
                  <div
                    style={{ width: `${(progress.counts.skipped / progress.total) * 100}%` }}
                    className="bg-zinc-600 h-full"
                  />
                )}
              </>
            )}
          </div>
        </div>
      </section>

      {/* 2. Top Warning Highlight & Review Checklist (AC-3) */}
      {warningsList.length > 0 && (
        <section
          data-testid="testhub-warnings-banner"
          className="bg-amber-500/[0.09] border border-amber-400/50 rounded-xl p-4 space-y-3 min-w-0"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="text-xs sm:text-sm font-semibold text-amber-200">
                  告警复核清单（{warningsList.length} 项 Warning）
                </h3>
                <p className="text-[11px] text-amber-200/80 mt-0.5 leading-relaxed">
                  以下用例标记为非阻断告警（不阻断流水线自动放行），建议在正式发版前人工抽检确认；点击任意条目可直接定位对应节点详情与附件证据。
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {warningsList.map((w) => (
              <button
                key={w.execution_id}
                type="button"
                data-testid={`warning-locate-btn-${w.case_key}`}
                onClick={() => focusNodeByExecutionId(w.execution_id)}
                className="w-full min-h-[44px] p-3 rounded-xl bg-[#0b0e14]/85 hover:bg-[#11161f] border border-amber-400/35 text-left transition cursor-pointer flex items-start justify-between gap-2.5 min-w-0"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-xs font-semibold text-amber-300">
                      {w.case_key}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200 font-mono">
                      {w.stage_name ?? w.stage_key}
                    </span>
                    {w.inherited && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-200 font-mono">
                        继承自前轮
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-medium text-slate-100 break-words">
                    {w.title}
                  </div>
                  {w.summary && (
                    <div className="text-[11px] text-amber-100/80 line-clamp-2 break-words">
                      {w.summary}
                    </div>
                  )}
                </div>
                <span className="shrink-0 text-[11px] text-amber-300 font-medium inline-flex items-center gap-0.5 mt-0.5">
                  查看
                  <ArrowRight className="w-3.5 h-3.5" />
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Blocked Callout if Blocked */}
      {statusData.blocked && (
        <section
          data-testid="testhub-blocked-banner"
          className="bg-red-500/[0.08] border border-red-500/45 rounded-xl p-4 space-y-2.5 min-w-0"
        >
          <div className="flex items-start gap-2.5">
            <XCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-1">
              <h3 className="text-xs sm:text-sm font-semibold text-red-200">
                流水线已在阶段「{statusData.blocked.stage_name} ({statusData.blocked.stage_key})」触发阻断
              </h3>
              <p className="text-[11px] text-red-200/80 leading-relaxed">
                调度策略：{TEST_STAGE_MODE_META[statusData.blocked.mode].shortLabel} /{' '}
                {TEST_FAILURE_POLICY_META[statusData.blocked.failure_policy].label} · 已自动锁定并跳过后续{' '}
                <strong className="font-mono">{statusData.blocked.skipped_execution_count}</strong>{' '}
                条待执行用例。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pl-7">
            {statusData.failures.map((f) => (
              <div
                key={f.execution_id}
                className="inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-red-500/35 text-xs"
              >
                <button
                  type="button"
                  onClick={() => focusNodeByExecutionId(f.execution_id)}
                  className="font-mono font-semibold text-red-300 hover:underline cursor-pointer"
                >
                  {f.case_key}
                </button>
                {f.linked_task_keys.map((tk) => (
                  <a
                    key={tk}
                    href={buildTaskHref(tk)}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onSelectTask(tk);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 font-mono text-[11px] text-emerald-300 cursor-pointer"
                  >
                    <Link2 className="w-3 h-3" />
                    {tk}
                  </a>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 3. Multi-Round Fix & Rerun Lineage Timeline (AC-3) */}
      {lineageRounds.length > 0 && (
        <section
          data-testid="testhub-lineage-panel"
          className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 md:p-5 space-y-3.5 min-w-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <GitBranch className="w-4 h-4 text-violet-400 shrink-0" />
              <h3 className="text-xs sm:text-sm font-semibold text-slate-100 truncate">
                版本多轮修复与重测谱系 (R1 → 修复 Ticket → RN 放行时间线)
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="font-mono text-slate-400">
                共 {lineageRounds.length} 轮 · 关联修复单 {lineageData?.linked_tasks.length ?? 0} 个
              </span>
              {lineageData?.release_qualified && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-semibold">
                  <ShieldCheck className="w-3 h-3" />
                  最终达标放行
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-stretch lg:flex-wrap gap-2.5 min-w-0">
            {lineageRounds.map((rd, idx) => {
              const isCurrent =
                rd.run.test_task_id.toUpperCase() === run.test_task_id.toUpperCase();
              const rdMeta = TEST_RUN_STATUS_META[rd.run.status];
              const roundTasksMap = new Map<string, LineageLinkedTaskDTO>();
              for (const fe of rd.failed_executions) {
                for (const lt of fe.linked_tasks) {
                  roundTasksMap.set(lt.key.toUpperCase(), lt);
                }
              }
              const roundTasks = Array.from(roundTasksMap.values());

              return (
                <div
                  key={rd.run.id}
                  className="flex flex-col lg:flex-row lg:items-stretch gap-2.5 flex-1 min-w-0"
                >
                  {/* Round Card */}
                  <div
                    data-testid={`lineage-round-card-${rd.round}`}
                    className={`flex-1 min-w-0 lg:min-w-[230px] rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 transition ${
                      isCurrent
                        ? 'bg-[#161c28] border-sky-400/65 ring-1 ring-sky-400/20'
                        : 'bg-[#0b0e14] border-[#232c3d] hover:border-slate-600'
                    }`}
                  >
                    <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        data-testid={`lineage-round-btn-${rd.round}`}
                        onClick={() => onSelectRun(rd.run.test_task_id)}
                        className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 text-left cursor-pointer"
                      >
                        <span className="px-2 py-0.5 rounded bg-indigo-500/20 border border-indigo-500/40 font-mono text-xs font-bold text-indigo-200">
                          R{rd.round}
                        </span>
                        <span className="font-mono text-xs font-semibold text-sky-300 hover:underline">
                          {rd.run.test_task_id}
                        </span>
                      </button>

                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${rdMeta.bg} ${rdMeta.text} ${rdMeta.border}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${rdMeta.dot}`} />
                        {rdMeta.label}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-400">
                      <span>
                        v{rd.run.artifact.version}
                        {rd.run.artifact.build_number ? `#${rd.run.artifact.build_number}` : ''}
                      </span>
                      <span>·</span>
                      <span>{TEST_RERUN_MODE_META[rd.run.rerun_mode].shortLabel}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                      <span className="text-emerald-300">通过 {rd.progress.counts.passed}</span>
                      <span className="text-slate-600">/</span>
                      <span className="text-amber-300">告警 {rd.warning_count}</span>
                      <span className="text-slate-600">/</span>
                      <span className="text-red-300">失败 {rd.failed_count}</span>
                      {rd.release_qualified && (
                        <span className="ml-auto inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-sans font-semibold text-emerald-300">
                          <ShieldCheck className="w-3 h-3" />
                          Release Qualified
                        </span>
                      )}
                    </div>

                    {rd.failed_executions.length > 0 && (
                      <div className="pt-1.5 border-t border-[#232c3d] space-y-1.5">
                        <div className="text-[10px] text-red-300">
                          阻断用例：{rd.failed_executions.map((f) => f.case_key).join(', ')}
                        </div>
                        {roundTasks.length > 0 ? (
                          <div className="space-y-1">
                            <div className="text-[10px] text-slate-400">关联修复 Ticket：</div>
                            <div className="flex flex-wrap gap-1.5">
                              {roundTasks.map((lt) => (
                                <a
                                  key={lt.key}
                                  href={buildTaskHref(lt.key)}
                                  data-testid={`lineage-ticket-btn-${lt.key}`}
                                  onClick={(e) => {
                                    if (isPlainLeftClick(e)) {
                                      e.preventDefault();
                                      onSelectTask(lt.key);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 px-2 py-1 rounded-lg bg-[#11161f] hover:bg-[#1e2738] border border-emerald-500/35 text-[11px] cursor-pointer max-w-full"
                                >
                                  <Link2 className="w-3 h-3 text-emerald-400 shrink-0" />
                                  <span className="font-mono font-semibold text-emerald-300 shrink-0">
                                    {lt.key}
                                  </span>
                                  <TaskStatusBadge status={lt.status} />
                                </a>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <div className="text-[10px] text-amber-300/90">
                            尚未关联修复 Ticket
                          </div>
                        )}
                      </div>
                    )}

                    </div>

                    {!isCurrent && (
                      <button
                        type="button"
                        onClick={() => onSelectRun(rd.run.test_task_id)}
                        className="w-full min-h-[44px] md:min-h-0 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-[11px] text-sky-300 font-medium cursor-pointer"
                      >
                        切换到 Round {rd.round} 拓扑
                      </button>
                    )}
                  </div>

                  {/* Connector to next round */}
                  {idx < lineageRounds.length - 1 && (
                    <div className="flex items-center justify-center text-slate-500 shrink-0 py-0.5 lg:py-0">
                      <ArrowDown className="w-4 h-4 lg:hidden" />
                      <ArrowRight className="w-4 h-4 hidden lg:block" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 4. Pipeline Stage Topology Visualization (AC-3 & AC-4) */}
      <section
        data-testid="testhub-pipeline-topology"
        className="space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs sm:text-sm font-semibold text-slate-100 flex items-center gap-2">
            <Layers className="w-4 h-4 text-sky-400" />
            流水线阶段拓扑（点击任意节点查看执行摘要、日志截图与关联修复单）
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-emerald-400" /> 通过
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-amber-400" /> 告警高亮
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-red-400" /> 失败阻断
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-sky-400" /> 运行中
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-zinc-500" /> 被阻断/待跑
            </span>
          </div>
        </div>

        <div
          className={`grid grid-cols-1 gap-4 min-w-0 ${
            stages.length === 2
              ? 'lg:grid-cols-2'
              : stages.length >= 3
                ? 'lg:grid-cols-3'
                : ''
          }`}
        >
          {stages.map((stage, stageIdx) => {
            const modeMeta = TEST_STAGE_MODE_META[stage.mode];
            const policyMeta = TEST_FAILURE_POLICY_META[stage.failure_policy];
            const isCurrentStage = statusData.current_stage_key === stage.stage_key;

            return (
              <div
                key={stage.stage_key}
                data-testid={`topology-stage-${stage.stage_key}`}
                className={`bg-[#11161f] border rounded-xl p-3.5 sm:p-4 flex flex-col gap-3 min-w-0 ${
                  stage.status === 'failed' || stage.status === 'converging_to_block'
                    ? 'border-red-500/45'
                    : stage.status === 'passed_with_warnings'
                      ? 'border-amber-400/45'
                      : isCurrentStage
                        ? 'border-sky-400/50'
                        : 'border-[#232c3d]'
                }`}
              >
                {/* Stage Header */}
                <div className="space-y-2 pb-2.5 border-b border-[#232c3d] min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-6 h-6 rounded-lg bg-[#161c28] border border-[#2d394f] font-mono text-xs font-bold text-sky-300 flex items-center justify-center shrink-0">
                        {stageIdx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-semibold text-slate-100 truncate">
                          {stage.name}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500 truncate">
                          {stage.stage_key}
                        </div>
                      </div>
                    </div>

                    <span className="font-mono text-[11px] text-slate-400 shrink-0 tabular-nums">
                      {stage.counts.passed + stage.counts.warning}/{stage.counts.total}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${modeMeta.bg} ${modeMeta.text} ${modeMeta.border}`}
                    >
                      {modeMeta.shortLabel}
                    </span>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium border ${policyMeta.bg} ${policyMeta.text} ${policyMeta.border}`}
                    >
                      {policyMeta.shortLabel}
                    </span>
                    {stage.inherited && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono bg-violet-500/15 border border-violet-500/35 text-violet-200">
                        继承快照
                      </span>
                    )}
                  </div>
                </div>

                {/* Stage Topology Nodes */}
                {stage.mode === 'serial' ? (
                  <div className="space-y-2 min-w-0">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-indigo-300/80">
                      顺序串行流 (逐级解锁)
                    </div>
                    {stage.executions.map((exec, execIdx) => {
                      const stMeta = TEST_EXECUTION_STATUS_META[exec.status];
                      const execArts = artifactsByExecId.get(exec.id) ?? [];
                      const isSelected = selectedExecutionId === exec.id;
                      return (
                        <div key={exec.id} className="space-y-1.5 min-w-0">
                          <div
                            role="button"
                            tabIndex={0}
                            data-testid={`topology-node-${exec.case_key}`}
                            onClick={() => focusNodeByExecutionId(exec.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                focusNodeByExecutionId(exec.id);
                              }
                            }}
                            className={`w-full min-h-[52px] rounded-xl border p-3 text-left transition cursor-pointer space-y-2 min-w-0 ${
                              stMeta.cardBg
                            } ${stMeta.cardBorder} ${
                              isSelected ? 'ring-2 ring-sky-400' : ''
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/30 text-slate-400 shrink-0">
                                  #{execIdx + 1}
                                </span>
                                <NodeStatusIcon exec={exec} />
                                <span className="font-mono text-xs font-semibold text-slate-100 truncate">
                                  {exec.case_key}
                                </span>
                              </div>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border shrink-0 ${stMeta.bg} ${stMeta.text} ${stMeta.border}`}
                              >
                                {getExecutionStatusLabel(exec)}
                              </span>
                            </div>

                            <div className="text-xs text-slate-200 break-words leading-snug">
                              {exec.title}
                            </div>

                            {exec.summary && (
                              <div className="text-[11px] text-slate-300/85 line-clamp-2 break-words bg-black/25 px-2 py-1 rounded">
                                {exec.summary}
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] text-slate-400">
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <PriorityBadge priority={exec.snapshot.priority} />
                                {exec.inherited && (
                                  <span className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-200 font-mono">
                                    继承
                                  </span>
                                )}
                                {exec.agent_name && (
                                  <span className="font-mono truncate max-w-[140px]">
                                    {exec.agent_name}
                                    {exec.host ? `@${exec.host}` : ''}
                                  </span>
                                )}
                                {exec.claimed_at && (
                                  <span className="font-mono text-slate-500">
                                    {formatDurationBetween(exec.claimed_at, exec.finished_at)}
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {execArts.length > 0 && (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-sky-300 font-mono">
                                    <Paperclip className="w-2.5 h-2.5" />
                                    {execArts.length}
                                  </span>
                                )}
                                {exec.linked_task_keys.map((tk) => (
                                  <a
                                    key={tk}
                                    href={buildTaskHref(tk)}
                                    data-testid={`node-ticket-chip-${tk}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (isPlainLeftClick(e)) {
                                        e.preventDefault();
                                        onSelectTask(tk);
                                      }
                                    }}
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 font-mono font-semibold text-emerald-300 cursor-pointer"
                                  >
                                    <Link2 className="w-2.5 h-2.5" />
                                    {tk}
                                  </a>
                                ))}
                              </div>
                            </div>
                          </div>

                          {execIdx < stage.executions.length - 1 && (
                            <div className="flex justify-center text-indigo-400/50">
                              <ArrowDown className="w-3.5 h-3.5" />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-2 min-w-0">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-cyan-300/85 flex items-center justify-between">
                      <span>并发执行池 ({stage.executions.length} 路并行)</span>
                    </div>
                    <div className="pl-2.5 border-l-2 border-cyan-500/35 space-y-2 min-w-0">
                      {stage.executions.map((exec) => {
                        const stMeta = TEST_EXECUTION_STATUS_META[exec.status];
                        const execArts = artifactsByExecId.get(exec.id) ?? [];
                        const isSelected = selectedExecutionId === exec.id;
                        return (
                          <div
                            key={exec.id}
                            role="button"
                            tabIndex={0}
                            data-testid={`topology-node-${exec.case_key}`}
                            onClick={() => focusNodeByExecutionId(exec.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                focusNodeByExecutionId(exec.id);
                              }
                            }}
                            className={`w-full min-h-[52px] rounded-xl border p-3 text-left transition cursor-pointer space-y-2 min-w-0 ${
                              stMeta.cardBg
                            } ${stMeta.cardBorder} ${
                              isSelected ? 'ring-2 ring-sky-400' : ''
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <NodeStatusIcon exec={exec} />
                                <span className="font-mono text-xs font-semibold text-slate-100 truncate">
                                  {exec.case_key}
                                </span>
                              </div>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border shrink-0 ${stMeta.bg} ${stMeta.text} ${stMeta.border}`}
                              >
                                {getExecutionStatusLabel(exec)}
                              </span>
                            </div>

                            <div className="text-xs text-slate-200 break-words leading-snug">
                              {exec.title}
                            </div>

                            {exec.snapshot.depends_on.length > 0 && (
                              <div className="text-[10px] font-mono text-slate-400 truncate">
                                依赖: {exec.snapshot.depends_on.join(', ')}
                              </div>
                            )}

                            {exec.summary && (
                              <div className="text-[11px] text-slate-300/85 line-clamp-2 break-words bg-black/25 px-2 py-1 rounded">
                                {exec.summary}
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] text-slate-400">
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <PriorityBadge priority={exec.snapshot.priority} />
                                {exec.inherited && (
                                  <span className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-200 font-mono">
                                    继承
                                  </span>
                                )}
                                {exec.agent_name && (
                                  <span className="font-mono truncate max-w-[140px]">
                                    {exec.agent_name}
                                    {exec.host ? `@${exec.host}` : ''}
                                  </span>
                                )}
                                {exec.claimed_at && (
                                  <span className="font-mono text-slate-500">
                                    {formatDurationBetween(exec.claimed_at, exec.finished_at)}
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {execArts.length > 0 && (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-sky-300 font-mono">
                                    <Paperclip className="w-2.5 h-2.5" />
                                    {execArts.length}
                                  </span>
                                )}
                                {exec.linked_task_keys.map((tk) => (
                                  <a
                                    key={tk}
                                    href={buildTaskHref(tk)}
                                    data-testid={`node-ticket-chip-${tk}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (isPlainLeftClick(e)) {
                                        e.preventDefault();
                                        onSelectTask(tk);
                                      }
                                    }}
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 font-mono font-semibold text-emerald-300 cursor-pointer"
                                  >
                                    <Link2 className="w-2.5 h-2.5" />
                                    {tk}
                                  </a>
                                ))}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 5. Execution Node Detail Drawer (AC-3 & AC-4: z-40 so TaskDetailPanel z-50 opens cleanly above it!) */}
      {selectedNodeBundle && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/65 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelectedExecutionId(null);
          }}
        >
          <aside
            data-testid="testhub-node-drawer"
            className="w-full md:max-w-2xl h-[100dvh] bg-[#0b0e14] md:border-l border-[#232c3d] shadow-2xl flex flex-col overflow-hidden"
          >
            {(() => {
              const { execution: exec, stage } = selectedNodeBundle;
              const stMeta = TEST_EXECUTION_STATUS_META[exec.status];
              const nodeArtifacts = artifactsByExecId.get(exec.id) ?? [];

              return (
                <>
                  {/* Sticky Header */}
                  <header className="px-4 sm:px-5 py-3 bg-[#11161f] border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <NodeStatusIcon exec={exec} />
                      <span className="font-mono text-sm font-bold text-sky-300 truncate">
                        {exec.case_key}
                      </span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border ${stMeta.bg} ${stMeta.text} ${stMeta.border}`}
                      >
                        {getExecutionStatusLabel(exec)}
                      </span>
                      <PriorityBadge priority={exec.snapshot.priority} />
                    </div>

                    <button
                      type="button"
                      data-testid="testhub-node-drawer-close-btn"
                      onClick={() => setSelectedExecutionId(null)}
                      aria-label="关闭节点详情"
                      className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 md:p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer shrink-0"
                    >
                      <X className="w-5 h-5 md:w-4 md:h-4" />
                    </button>
                  </header>

                  {/* Scrollable Drawer Content */}
                  <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4 min-w-0">
                    <div>
                      <h2 className="text-base font-semibold text-slate-100 leading-snug break-words">
                        {exec.title}
                      </h2>
                      <p className="text-xs text-slate-400 mt-1">
                        所属阶段：<span className="text-slate-200">{stage.name}</span> (
                        <code className="font-mono text-sky-300">{stage.stage_key}</code> ·{' '}
                        {TEST_STAGE_MODE_META[stage.mode].shortLabel} ·{' '}
                        {TEST_FAILURE_POLICY_META[stage.failure_policy].shortLabel})
                      </p>
                    </div>

                    {/* Runtime Metadata Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3 rounded-xl bg-[#11161f] border border-[#232c3d] text-xs">
                      <div className="min-w-0">
                        <div className="text-[10px] text-slate-500">执行 Agent / 主机</div>
                        <div className="font-mono text-slate-200 mt-0.5 truncate flex items-center gap-1">
                          <Bot className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                          <span className="truncate">
                            {exec.agent_name
                              ? `${exec.agent_name}${exec.host ? `@${exec.host}` : ''}`
                              : '未领单'}
                          </span>
                        </div>
                      </div>

                      <div>
                        <div className="text-[10px] text-slate-500">执行耗时</div>
                        <div className="font-mono text-slate-200 mt-0.5">
                          {formatDurationBetween(exec.claimed_at, exec.finished_at)}
                        </div>
                      </div>

                      <div>
                        <div className="text-[10px] text-slate-500">尝试次数 / 租约</div>
                        <div className="font-mono text-slate-200 mt-0.5">
                          #{exec.attempt} · {exec.lease_minutes}m
                        </div>
                      </div>

                      <div>
                        <div className="text-[10px] text-slate-500">结果来源</div>
                        <div className="text-slate-200 mt-0.5 truncate">
                          {exec.inherited ? '继承前轮快照' : exec.finished_at ? formatDateTime(exec.finished_at) : '本轮'}
                        </div>
                      </div>
                    </div>

                    {/* Skip / Block Reason */}
                    {exec.skip_reason && (
                      <div className="p-3 rounded-xl bg-zinc-800/40 border border-zinc-700/70 text-xs text-zinc-300">
                        跳过/阻断原因：
                        <code className="ml-1.5 font-mono text-amber-300">{exec.skip_reason}</code>
                        {exec.skip_reason === 'pipeline_blocked' &&
                          '（因前序或同阶段节点触发失败阻断策略，本节点被自动锁定未派发）'}
                      </div>
                    )}

                    {/* Admin Stale Execution Recovery */}
                    {isAdmin && exec.status === 'running' && (
                      <div className="p-3 rounded-xl bg-[#11161f] border border-amber-500/35 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="text-slate-300">
                          {exec.is_stale
                            ? '该测试节点租约已超时，可强制回收重排或判败'
                            : `运行中${exec.phase_note ? ` · ${exec.phase_note}` : ''}`}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={recoveringExec}
                            onClick={() => void handleRecoverExecution(exec, 'requeue')}
                            className="min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-sky-300 cursor-pointer"
                          >
                            <Unlock className="w-3 h-3 inline mr-1" />
                            释放重排
                          </button>
                          <button
                            type="button"
                            disabled={recoveringExec}
                            onClick={() => void handleRecoverExecution(exec, 'fail')}
                            className="min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/35 text-red-300 cursor-pointer"
                          >
                            强制判败
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Execution Summary */}
                    {exec.summary && (
                      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-3.5 space-y-2">
                        <h3 className="text-xs font-semibold text-slate-300">执行结果摘要</h3>
                        <div className="text-xs text-slate-100 whitespace-pre-wrap leading-relaxed break-words">
                          {exec.summary}
                        </div>
                      </section>
                    )}

                    {/* Error Detail */}
                    {exec.error_detail && (
                      <section
                        data-testid="drawer-error-detail"
                        className="bg-red-500/[0.07] border border-red-500/40 rounded-xl p-3.5 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-semibold text-red-200 flex items-center gap-1.5">
                            <XCircle className="w-3.5 h-3.5 text-red-400" />
                            报错详情 (error_detail)
                          </h3>
                          <button
                            type="button"
                            onClick={async () => {
                              const ok = await copyToClipboard(exec.error_detail!);
                              if (ok) {
                                setCopiedError(true);
                                window.setTimeout(() => setCopiedError(false), 1500);
                              }
                            }}
                            className="inline-flex items-center gap-1 text-[11px] text-red-200 hover:text-white cursor-pointer"
                          >
                            {copiedError ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                已复制
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                复制报错
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="p-3 rounded-lg bg-[#0b0e14] border border-red-500/25 font-mono text-[11px] text-red-200 overflow-x-auto whitespace-pre-wrap break-words max-h-60">
                          {exec.error_detail}
                        </pre>
                      </section>
                    )}

                    {/* Bidirectional Linked Fix Tickets (AC-3) */}
                    <section
                      data-testid="drawer-linked-tickets-section"
                      className="bg-[#11161f] border border-[#232c3d] rounded-xl p-3.5 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                          <Link2 className="w-3.5 h-3.5 text-emerald-400" />
                          双向关联的修复 Ticket ({exec.linked_task_keys.length})
                        </h3>
                      </div>

                      {exec.linked_task_keys.length > 0 ? (
                        <div className="space-y-2">
                          {exec.linked_task_keys.map((tk) => {
                            const taskObj = tasksMap.get(tk.toUpperCase());
                            return (
                              <a
                                key={tk}
                                href={buildTaskHref(tk)}
                                data-testid={`drawer-ticket-link-${tk}`}
                                onClick={(e) => {
                                  if (isPlainLeftClick(e)) {
                                    e.preventDefault();
                                    onSelectTask(tk);
                                  }
                                }}
                                className="w-full min-h-[44px] p-3 rounded-xl bg-[#0b0e14] hover:bg-[#161c28] border border-emerald-500/35 flex items-center justify-between gap-2.5 text-left transition cursor-pointer"
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-xs font-bold text-emerald-300">
                                      {tk}
                                    </span>
                                    {taskObj && (
                                      <>
                                        <PriorityBadge priority={taskObj.priority} />
                                        <TaskStatusBadge status={taskObj.status} />
                                        <HumanVerificationBadge
                                          status={taskObj.human_verification}
                                        />
                                      </>
                                    )}
                                  </div>
                                  {taskObj && (
                                    <div className="text-xs text-slate-200 truncate">
                                      {taskObj.title}
                                    </div>
                                  )}
                                </div>
                                <span className="inline-flex items-center gap-1 text-xs text-sky-300 font-medium shrink-0">
                                  打开详情
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </span>
                              </a>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="text-xs text-slate-500">
                          当前节点暂未关联修复 Ticket
                        </div>
                      )}

                      {/* Admin inline link fix ticket form when failed */}
                      {isAdmin && exec.status === 'failed' && (
                        <form
                          onSubmit={handleLinkTaskSubmit}
                          className="pt-2.5 border-t border-[#232c3d] space-y-2"
                        >
                          <div className="text-[11px] text-slate-400">
                            关联已有修复单（支持多条并发失败绑定同一根因 Ticket）：
                          </div>
                          <div className="flex flex-col sm:flex-row gap-2">
                            <input
                              data-testid="drawer-link-ticket-input"
                              value={linkTaskKeyInput}
                              onChange={(e) => setLinkTaskKeyInput(e.target.value)}
                              placeholder={`输入单号，如 ${project.key_prefix}-1`}
                              className="flex-1 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                            />
                            <button
                              type="submit"
                              data-testid="drawer-link-ticket-btn"
                              disabled={linkingTask}
                              className="min-h-[44px] md:min-h-0 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
                            >
                              {linkingTask ? '关联中...' : '绑定修复单'}
                            </button>
                          </div>

                          {tasks.filter((t) => t.status !== 'canceled').length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[10px] text-slate-500">快捷选单:</span>
                              {tasks
                                .filter((t) => t.status !== 'canceled')
                                .slice(0, 6)
                                .map((t) => (
                                  <button
                                    key={t.key}
                                    type="button"
                                    onClick={() => setLinkTaskKeyInput(t.key)}
                                    className="px-2 py-0.5 rounded bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] font-mono text-[10px] text-sky-300 cursor-pointer"
                                  >
                                    {t.key}
                                  </button>
                                ))}
                            </div>
                          )}

                          {linkBanner && (
                            <div
                              className={`px-3 py-2 rounded-lg text-xs border ${
                                linkBanner.type === 'success'
                                  ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                                  : 'bg-red-500/12 border-red-500/35 text-red-200'
                              }`}
                            >
                              {linkBanner.text}
                            </div>
                          )}
                        </form>
                      )}
                    </section>

                    {/* Evidence Artifacts: Screenshot / Storyboard / Video / Log (AC-3) */}
                    <section
                      data-testid="drawer-artifacts-section"
                      className="bg-[#11161f] border border-[#232c3d] rounded-xl p-3.5 space-y-3"
                    >
                      <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <Paperclip className="w-3.5 h-3.5 text-sky-400" />
                        测试证据附件 ({nodeArtifacts.length})
                      </h3>

                      {nodeArtifacts.length === 0 ? (
                        <div className="text-xs text-slate-500">暂无上传截图、录屏或日志附件</div>
                      ) : (
                        <div className="space-y-2.5">
                          {nodeArtifacts.map((art) => {
                            const isImage =
                              art.mime_type.startsWith('image/') ||
                              art.kind === 'screenshot' ||
                              art.kind === 'storyboard';
                            const isVideo =
                              art.mime_type.startsWith('video/') || art.kind === 'video';
                            const isText = !isImage && !isVideo;
                            const textPreview = expandedTextArtifacts[art.id];

                            return (
                              <div
                                key={art.id}
                                data-testid={`drawer-artifact-${art.filename}`}
                                className="rounded-xl bg-[#0b0e14] border border-[#232c3d] p-3 space-y-2.5 min-w-0"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    {isImage ? (
                                      <ImageIcon className="w-4 h-4 text-sky-400 shrink-0" />
                                    ) : isVideo ? (
                                      <Film className="w-4 h-4 text-violet-400 shrink-0" />
                                    ) : (
                                      <FileText className="w-4 h-4 text-amber-400 shrink-0" />
                                    )}
                                    <div className="min-w-0">
                                      <div className="font-mono text-xs text-slate-100 truncate">
                                        {art.filename}
                                      </div>
                                      <div className="text-[10px] text-slate-500">
                                        {TEST_ARTIFACT_KIND_LABELS[art.kind]} ·{' '}
                                        {formatBytes(art.size_bytes)}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {isImage && (
                                      <button
                                        type="button"
                                        data-testid={`drawer-zoom-image-${art.filename}`}
                                        onClick={() => setPreviewImage(art)}
                                        className="inline-flex items-center gap-1 min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-sky-300 cursor-pointer"
                                      >
                                        <Eye className="w-3.5 h-3.5" />
                                        放大
                                      </button>
                                    )}
                                    {isText && (
                                      <button
                                        type="button"
                                        data-testid={`drawer-preview-log-${art.filename}`}
                                        onClick={() => void handleToggleTextArtifact(art)}
                                        className="inline-flex items-center gap-1 min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-sky-300 cursor-pointer"
                                      >
                                        <Eye className="w-3.5 h-3.5" />
                                        {loadingTextArtId === art.id
                                          ? '读取中...'
                                          : textPreview !== undefined
                                            ? '收起'
                                            : '预览'}
                                      </button>
                                    )}
                                    <a
                                      href={art.download_url}
                                      download={art.filename}
                                      className="inline-flex items-center gap-1 min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs text-slate-200"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                      下载
                                    </a>
                                  </div>
                                </div>

                                {isImage && (
                                  <button
                                    type="button"
                                    onClick={() => setPreviewImage(art)}
                                    className="block w-full rounded-lg overflow-hidden border border-[#232c3d] bg-black/50 cursor-zoom-in"
                                  >
                                    <img
                                      src={art.download_url}
                                      alt={art.filename}
                                      className="w-full max-h-56 object-contain mx-auto"
                                    />
                                  </button>
                                )}

                                {isVideo && (
                                  <video
                                    controls
                                    preload="metadata"
                                    src={art.download_url}
                                    className="w-full max-h-60 rounded-lg bg-black border border-[#232c3d]"
                                  />
                                )}

                                {isText && textPreview !== undefined && (
                                  <pre className="p-2.5 rounded-lg bg-[#11161f] border border-[#232c3d] font-mono text-[11px] text-slate-200 overflow-x-auto whitespace-pre-wrap break-words max-h-56">
                                    {textPreview}
                                  </pre>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    {/* Frozen Case Snapshot */}
                    <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-3.5 space-y-3">
                      <h3 className="text-xs font-semibold text-slate-300">
                        冻结用例定义快照
                      </h3>

                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {exec.snapshot.feature_tags.map((tag) => (
                          <span
                            key={tag}
                            className="px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] font-mono text-slate-300"
                          >
                            #{tag}
                          </span>
                        ))}
                        {exec.snapshot.required_capabilities.map((cap) => (
                          <span
                            key={cap}
                            className="px-2 py-0.5 rounded bg-sky-500/12 border border-sky-500/30 font-mono text-sky-300"
                          >
                            cap:{cap}
                          </span>
                        ))}
                        {exec.snapshot.depends_on.map((dep) => (
                          <span
                            key={dep}
                            className="px-2 py-0.5 rounded bg-violet-500/12 border border-violet-500/30 font-mono text-violet-300"
                          >
                            dep:{dep}
                          </span>
                        ))}
                      </div>

                      {exec.snapshot.instructions && (
                        <div className="space-y-1">
                          <div className="text-[11px] text-slate-400">执行指令：</div>
                          <div className="p-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-200">
                            <FormattedText text={exec.snapshot.instructions} />
                          </div>
                        </div>
                      )}

                      {(exec.snapshot.expected_criteria.passed ||
                        exec.snapshot.expected_criteria.warning ||
                        exec.snapshot.expected_criteria.failed) && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                          {exec.snapshot.expected_criteria.passed && (
                            <div className="p-2 rounded-lg bg-emerald-500/[0.07] border border-emerald-500/25">
                              <div className="font-semibold text-emerald-300">通过标准</div>
                              <div className="text-slate-300 mt-0.5 break-words">
                                {exec.snapshot.expected_criteria.passed}
                              </div>
                            </div>
                          )}
                          {exec.snapshot.expected_criteria.warning && (
                            <div className="p-2 rounded-lg bg-amber-500/[0.07] border border-amber-500/25">
                              <div className="font-semibold text-amber-300">告警标准</div>
                              <div className="text-slate-300 mt-0.5 break-words">
                                {exec.snapshot.expected_criteria.warning}
                              </div>
                            </div>
                          )}
                          {exec.snapshot.expected_criteria.failed && (
                            <div className="p-2 rounded-lg bg-red-500/[0.07] border border-red-500/25">
                              <div className="font-semibold text-red-300">失败标准</div>
                              <div className="text-slate-300 mt-0.5 break-words">
                                {exec.snapshot.expected_criteria.failed}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </section>
                  </div>

                  {/* Sticky Mobile-Safe Footer */}
                  <div className="shrink-0 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3 border-t border-[#232c3d] bg-[#11161f] flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedExecutionId(null)}
                      className="w-full md:w-auto min-h-[44px] md:min-h-0 px-4 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
                    >
                      关闭节点面板
                    </button>
                  </div>
                </>
              );
            })()}
          </aside>
        </div>
      )}

      {/* Fullscreen Image Lightbox (z-70) */}
      {previewImage && (
        <ImageLightbox
          src={previewImage.download_url}
          filename={previewImage.filename}
          sizeBytes={previewImage.size_bytes}
          showOpenInNewTab
          onClose={() => setPreviewImage(null)}
        />
      )}
    </div>
  );
}
