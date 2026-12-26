import { useState, useEffect, useCallback, useMemo, useRef, type FormEvent } from 'react';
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
  Package,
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
  Hand,
  PauseCircle,
  Tag,
  ListChecks,
  Trash2,
} from 'lucide-react';
import type {
  DeleteTestRunResponse,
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
import {
  classifyHumanArtifact,
  getHumanArtifactTypeLabel,
  toAttachmentDownloadUrl,
} from '../humanArtifacts';
import {
  getLightboxItemKey,
  resolvePinnedLightboxIndex,
  type PinnedLightboxState,
} from '../lightboxState';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import {
  copyToClipboard,
  formatBytes,
  formatDateTime,
  formatDurationBetween,
  formatLeaseSeconds,
  formatRelativeTime,
  TEST_ARTIFACT_KIND_LABELS,
  TEST_EXECUTION_STATUS_META,
  TEST_FAILURE_POLICY_META,
  TEST_RERUN_MODE_META,
  TEST_RUN_STATUS_META,
  TEST_STAGE_MODE_META,
  TEST_VARIANT_SCOPE_META,
} from '../utils';
import {
  HumanVerificationBadge,
  PriorityBadge,
  TaskStatusBadge,
} from './Badges';
import { FormattedText } from './FormattedText';
import { ImageLightbox, type LightboxImageItem } from './ImageLightbox';
import { ArtifactLogViewer, type ArtifactLogViewerItem } from './ArtifactLogViewer';
import { WaitingHumanBanner } from './WaitingHumanBanner';
import { ExecutionCheckpointsPanel } from './ExecutionCheckpointsPanel';
import { DeleteTestRunModal } from './TestRunModals';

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
  onProjectResolved?: (projectId: string) => void;
  onRunMutated: () => void;
  onRunDeleted?: (deleted: DeleteTestRunResponse) => void;
}

function getExecutionStatusLabel(exec: TestExecutionDTO): string {
  if (exec.human_stage === 'revoked') {
    return '已过期 / 已吊销';
  }
  if (exec.status === 'skipped') {
    if (exec.skip_reason === 'human_task_revoked_run_terminated') return '已吊销跳过';
    if (exec.skip_reason === 'run_canceled') return '测试终止跳过';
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
    case 'waiting_for_human':
      return <PauseCircle className="w-4 h-4 text-amber-300 shrink-0" />;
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
  onProjectResolved,
  onRunMutated,
  onRunDeleted,
}: TestRunDetailViewProps) {
  const [statusData, setStatusData] = useState<TestRunStatusResponse | null>(null);
  const [lineageData, setLineageData] = useState<TestRunLineageResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(null);
  const [highlightedCheckpointKey, setHighlightedCheckpointKey] = useState<string | null>(null);
  const [lightboxState, setLightboxState] =
    useState<PinnedLightboxState<LightboxImageItem> | null>(null);
  const [logViewerArtifactId, setLogViewerArtifactId] = useState<string | null>(null);
  const [resumeToast, setResumeToast] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);
  const [copiedError, setCopiedError] = useState(false);

  const onProjectResolvedRef = useRef(onProjectResolved);
  onProjectResolvedRef.current = onProjectResolved;
  const onClearInitialExecutionRef = useRef(onClearInitialExecution);
  onClearInitialExecutionRef.current = onClearInitialExecution;
  const loadSeqRef = useRef(0);

  // Admin manual link ticket state inside node drawer
  const [linkTaskKeyInput, setLinkTaskKeyInput] = useState('');
  const [linkingTask, setLinkingTask] = useState(false);
  const [linkBanner, setLinkBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Admin stale lease recover state
  const [recoveringExec, setRecoveringExec] = useState(false);

  // Admin delete confirmation modal state (kept open across 4s/5s background polling)
  const [showDeleteModal, setShowDeleteModal] = useState(false);

  const loadRunDetail = useCallback(async (targetTestTaskId: string, silent = false) => {
    const seq = ++loadSeqRef.current;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const [st, lin] = await Promise.all([
        api.testHub.runs.status(targetTestTaskId),
        api.testHub.runs.lineageByRun(targetTestTaskId).catch(() => null),
      ]);
      if (seq !== loadSeqRef.current) return;
      setStatusData(st);
      onProjectResolvedRef.current?.(st.run.project_id);
      if (lin) setLineageData(lin);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (!silent) {
        setError(err instanceof ApiError ? err.message : '加载发版测试详情失败');
      }
    } finally {
      if (seq === loadSeqRef.current && !silent) setLoading(false);
    }
  }, []);

  // Reset per-run view state ONLY when testTaskId genuinely changes
  useEffect(() => {
    setSelectedExecutionId(null);
    setHighlightedCheckpointKey(null);
    setLightboxState(null);
    setLogViewerArtifactId(null);
    setShowDeleteModal(false);
    setLinkBanner(null);
    setLinkTaskKeyInput('');
    void loadRunDetail(testTaskId, false);
  }, [testTaskId, loadRunDetail]);

  // Poll every 2s when a human task is starting/refreshing, or 4s while queued/running
  const hasFastHumanPolling = useMemo(
    () =>
      (statusData?.waiting_human_executions ?? []).some(
        (w) => w.human_stage === 'starting' || w.human_stage === 'refresh_requested',
      ),
    [statusData?.waiting_human_executions],
  );
  const [confirmCancelRun, setConfirmCancelRun] = useState(false);
  const [cancelingRun, setCancelingRun] = useState(false);

  useEffect(() => {
    const st = statusData?.run.status;
    if (st !== 'queued' && st !== 'running') return;
    const timer = window.setInterval(() => {
      void loadRunDetail(testTaskId, true);
    }, hasFastHumanPolling ? 2000 : 4000);
    return () => window.clearInterval(timer);
  }, [statusData?.run.status, hasFastHumanPolling, testTaskId, loadRunDetail]);

  // Focus execution node when deep-linked from TaskDetailPanel
  useEffect(() => {
    if (!initialExecutionId || !statusData) return;
    const exists = statusData.stages.some((s) =>
      s.executions.some((e) => e.id === initialExecutionId),
    );
    if (exists) {
      setSelectedExecutionId(initialExecutionId);
    }
    onClearInitialExecutionRef.current?.();
  }, [initialExecutionId, statusData]);

  // Close drawer on Escape (unless ImageLightbox or LogViewer modal is open)
  useEffect(() => {
    if (!selectedExecutionId || lightboxState) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (logViewerArtifactId) {
          setLogViewerArtifactId(null);
        } else {
          setSelectedExecutionId(null);
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedExecutionId, lightboxState, logViewerArtifactId]);

  const executionsById = useMemo(() => {
    const map = new Map<string, TestExecutionDTO>();
    for (const st of statusData?.stages ?? []) {
      for (const e of st.executions) map.set(e.id, e);
    }
    return map;
  }, [statusData]);

  const artifactsById = useMemo(() => {
    const map = new Map<string, TestArtifactDTO>();
    for (const a of statusData?.artifacts ?? []) map.set(a.id, a);
    return map;
  }, [statusData]);

  const logViewerItems = useMemo((): ArtifactLogViewerItem[] => {
    if (!statusData) return [];
    return statusData.artifacts
      .filter((a) => classifyHumanArtifact(a.filename, a.mime_type, a.kind) === 'text')
      .map((a) => ({
        id: a.id,
        filename: a.filename,
        kind: a.kind,
        size_bytes: a.size_bytes,
        url: a.download_url,
        attachment_url: toAttachmentDownloadUrl(a.download_url),
      }));
  }, [statusData]);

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

  const openImageGallery = useCallback((items: LightboxImageItem[], activeIndex: number) => {
    if (items.length === 0) return;
    const safeIdx = ((activeIndex % items.length) + items.length) % items.length;
    setLightboxState({
      items,
      activeKey: getLightboxItemKey(items[safeIdx]),
    });
  }, []);

  function openImageInLightbox(art: TestArtifactDTO, pool?: TestArtifactDTO[]) {
    const sourcePool = (pool && pool.length > 0 ? pool : statusData?.artifacts ?? []).filter(
      (a) => classifyHumanArtifact(a.filename, a.mime_type, a.kind) === 'image',
    );
    const items: LightboxImageItem[] =
      sourcePool.length > 0
        ? sourcePool.map((a) => ({
            id: a.id,
            src: a.download_url,
            downloadHref: toAttachmentDownloadUrl(a.download_url),
            filename: a.filename,
            kindLabel: TEST_ARTIFACT_KIND_LABELS[a.kind],
            sizeBytes: a.size_bytes,
          }))
        : [
            {
              id: art.id,
              src: art.download_url,
              downloadHref: toAttachmentDownloadUrl(art.download_url),
              filename: art.filename,
              kindLabel: TEST_ARTIFACT_KIND_LABELS[art.kind],
              sizeBytes: art.size_bytes,
            },
          ];
    const idx = Math.max(
      0,
      items.findIndex((i) => i.id === art.id),
    );
    openImageGallery(items, idx);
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

  function focusNodeByExecutionId(executionId: string, checkpointKey?: string | null) {
    setSelectedExecutionId(executionId);
    setHighlightedCheckpointKey(checkpointKey ?? null);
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
  const postTestSelfCheck = statusData.post_test_self_check;
  const selfCheckItems =
    postTestSelfCheck && postTestSelfCheck.items.length > 0
      ? postTestSelfCheck.items
      : warningsList.map((w) => ({
          item_type: 'execution' as const,
          execution_id: w.execution_id,
          stage_key: w.stage_key,
          stage_name: w.stage_name ?? w.stage_key,
          case_key: w.case_key,
          case_title: w.title,
          checkpoint_key: null,
          checkpoint_title: null,
          reason: w.skip_reason || w.summary || '自动化环境受限跳过，建议测后按需实机抽查',
          skip_reason: w.skip_reason ?? null,
          observed: null,
          summary: w.summary,
          variant_key: w.variant_key ?? run.variant_key,
          spec_ref: w.spec_ref ?? run.spec_ref,
          channel: w.channel ?? run.artifact.channel ?? null,
          feature_tags: w.feature_tags ?? [],
          inherited: w.inherited,
          artifact_urls: [],
        }));
  const selfCheckModules =
    postTestSelfCheck && postTestSelfCheck.modules.length > 0
      ? postTestSelfCheck.modules
      : Array.from(new Set(selfCheckItems.flatMap((item) => item.feature_tags)));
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

          {isAdmin && (run.status === 'queued' || run.status === 'running') && (
            confirmCancelRun ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="run-detail-confirm-cancel-btn"
                  disabled={cancelingRun}
                  onClick={async () => {
                    setCancelingRun(true);
                    try {
                      const res = await api.testHub.runs.cancel(run.test_task_id, {
                        reason: '管理员手动终止测试单',
                      });
                      setConfirmCancelRun(false);
                      setResumeToast(
                        `已终止测试单 ${run.test_task_id}，并自动吊销 ${res.revoked_human_execution_ids.length} 项待人工配合任务`,
                      );
                      await loadRunDetail(testTaskId, false);
                      onRunMutated();
                    } catch (err) {
                      setError(err instanceof ApiError ? err.message : '终止测试单失败');
                    } finally {
                      setCancelingRun(false);
                    }
                  }}
                  className="inline-flex items-center justify-center gap-1 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-white font-semibold text-xs cursor-pointer"
                >
                  {cancelingRun ? '终止中...' : '确认终止并吊销人工任务'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmCancelRun(false)}
                  className="min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="run-detail-cancel-btn"
                onClick={() => setConfirmCancelRun(true)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-rose-200 font-semibold text-xs transition cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" />
                终止测试单
              </button>
            )
          )}

          {isAdmin && (
            <>
              <button
                type="button"
                data-testid="run-detail-rerun-btn"
                onClick={() => onOpenRerun(run)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-0 px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                发起重测 (Round {run.round + 1})
              </button>

              <button
                type="button"
                data-testid="run-detail-delete-btn"
                onClick={() => setShowDeleteModal(true)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/40 text-red-300 font-medium text-xs transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除测试单
              </button>
            </>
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
              {run.variant_key && (
                <span
                  data-testid="run-detail-variant-badge"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-violet-500/18 border border-violet-400/50 font-mono text-[11px] font-semibold text-violet-200"
                >
                  <GitBranch className="w-3 h-3" />
                  渠道: {run.variant_key}
                </span>
              )}
              <span
                data-testid="run-detail-scope-badge"
                className={`inline-flex items-center px-2 py-0.5 rounded font-mono text-[11px] border ${TEST_VARIANT_SCOPE_META[run.scope ?? 'full'].bg} ${TEST_VARIANT_SCOPE_META[run.scope ?? 'full'].text} ${TEST_VARIANT_SCOPE_META[run.scope ?? 'full'].border}`}
              >
                范围: {TEST_VARIANT_SCOPE_META[run.scope ?? 'full'].shortLabel}
              </span>
              {run.spec_ref && (
                <span
                  data-testid="run-detail-specref-badge"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] font-mono text-[11px] text-slate-300"
                >
                  <Tag className="w-3 h-3 text-slate-400" />
                  {run.spec_ref}
                </span>
              )}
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
                    {selfCheckItems.length > 0
                      ? `核心无失败阻断（含 ${selfCheckItems.length} 项测后自验提醒 / Warning 跳过项，测后按需实机体验）`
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
            ) : run.status === 'canceled' ? (
              <div
                data-testid="release-canceled-badge"
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-zinc-500/12 border border-zinc-600/45 text-zinc-200"
              >
                <XCircle className="w-5 h-5 text-zinc-400 shrink-0" />
                <div>
                  <div className="text-xs font-bold tracking-wide text-zinc-200">
                    Canceled · 测试单已取消
                  </div>
                  <div className="text-[10px] text-zinc-400">
                    该轮次已主动终止，不阻塞同套件/变体重新发起测试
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
              {(progress.counts.waiting_for_human ?? 0) > 0 && (
                <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/55 font-mono text-[11px] font-semibold text-amber-200 tabular-nums">
                  待人工配合 {progress.counts.waiting_for_human}
                </span>
              )}
              {progress.counts.inherited > 0 && (
                <span className="px-2 py-0.5 rounded bg-violet-500/14 border border-violet-500/35 font-mono text-[11px] text-violet-300 tabular-nums">
                  断点继承 {progress.counts.inherited}
                </span>
              )}
              {statusData.checkpoint_stats && statusData.checkpoint_stats.total > 0 && (
                <span
                  data-testid="run-detail-checkpoint-stats"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] font-mono text-[11px] text-slate-300 tabular-nums"
                >
                  <ListChecks className="w-3 h-3 text-sky-400" />
                  检查点 {statusData.checkpoint_stats.passed}/{statusData.checkpoint_stats.applicable} 通过
                  {statusData.checkpoint_stats.failed > 0
                    ? ` · ${statusData.checkpoint_stats.failed} 失败`
                    : ''}
                  {statusData.checkpoint_stats.warning > 0
                    ? ` · ${statusData.checkpoint_stats.warning} 警告`
                    : ''}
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
                {(progress.counts.waiting_for_human ?? 0) > 0 && (
                  <div
                    style={{
                      width: `${((progress.counts.waiting_for_human ?? 0) / progress.total) * 100}%`,
                    }}
                    className="bg-fuchsia-400 h-full animate-pulse"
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

      {/* Post-Resume Success Toast */}
      {resumeToast && (
        <div
          data-testid="human-resume-success-toast"
          className="px-4 py-3 rounded-xl bg-emerald-500/15 border border-emerald-400/50 text-xs text-emerald-100 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="font-medium break-words">{resumeToast}</span>
          </div>
          <button
            type="button"
            onClick={() => setResumeToast(null)}
            className="text-emerald-200 hover:text-white text-[11px] cursor-pointer shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      {/* 1.5 Top-Pinned Human-In-The-Loop Banner (APM-14 AC-3) */}
      <WaitingHumanBanner
        waitingExecutions={statusData.waiting_human_executions ?? []}
        executionsById={executionsById}
        artifactsById={artifactsById}
        isAdmin={isAdmin}
        onOpenImageGallery={openImageGallery}
        onInspectExecution={(execId) => focusNodeByExecutionId(execId)}
        onResumed={async (msg) => {
          setResumeToast(msg);
          await loadRunDetail(testTaskId, false);
          onRunMutated();
        }}
      />

      {/* 2. Post-Test Self-Check Reminder (Warning Skipped Items) Summary (APM-38 AC-3) */}
      {(selfCheckItems.length > 0 || (statusData.warning_checkpoints?.length ?? 0) > 0) && (
        <section
          data-testid="testhub-post-test-self-check"
          aria-label="测后自验提醒（Warning 跳过项）"
          className="bg-amber-500/[0.09] border-2 border-amber-400/55 rounded-xl p-4 space-y-3.5 min-w-0 shadow-sm shadow-amber-950/20"
        >
          <div
            data-testid="testhub-warnings-banner"
            className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-xs sm:text-sm font-bold text-amber-100">
                    测后自验提醒（Warning 跳过项）
                  </h3>
                  <span
                    data-testid="post-test-self-check-count"
                    className="px-2 py-0.5 rounded-full bg-amber-400/20 border border-amber-400/55 font-mono text-[11px] font-bold text-amber-200 tabular-nums"
                  >
                    {selfCheckItems.length} 项跳过警告
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-[10px] font-semibold text-emerald-300">
                    不阻断流水线 · 测后按需自查
                  </span>
                </div>
                <p className="text-[11px] text-amber-200/85 mt-1 leading-relaxed">
                  以下用例或检查点因测试环境客观受限无法自动化完成，已按红线直接标记为 Warning 跳过（不阻断流水线放行，无需介入测试过程）。请在整轮测试结束后，按需基于真机真实体验自行抽查。
                </p>
              </div>
            </div>

            {/* Platform / Variant & Module Context Chips */}
            <div className="flex flex-wrap items-center gap-1.5 shrink-0 text-[11px]">
              {(postTestSelfCheck?.variant_key ?? run.variant_key) && (
                <span
                  data-testid="self-check-variant-chip"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/20 border border-violet-400/45 font-mono text-violet-200"
                >
                  <GitBranch className="w-3 h-3" />
                  变体: {postTestSelfCheck?.variant_key ?? run.variant_key}
                </span>
              )}
              {(postTestSelfCheck?.channel ?? run.artifact.channel) && (
                <span
                  data-testid="self-check-channel-chip"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-400/40 font-mono text-sky-200"
                >
                  平台/渠道: {postTestSelfCheck?.channel ?? run.artifact.channel}
                </span>
              )}
              {selfCheckModules.length > 0 && (
                <span
                  data-testid="self-check-modules-chip"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#0b0e14] border border-amber-400/35 text-amber-200"
                >
                  <Tag className="w-3 h-3 text-amber-300" />
                  关联模块: {selfCheckModules.join(' / ')}
                </span>
              )}
            </div>
          </div>

          <div
            data-testid="post-test-self-check-list"
            className="grid grid-cols-1 md:grid-cols-2 gap-2.5"
          >
            {selfCheckItems.map((item, idx) => (
              <button
                key={`${item.execution_id}-${item.checkpoint_key ?? 'exec'}-${idx}`}
                type="button"
                data-testid={
                  item.checkpoint_key
                    ? `self-check-item-${item.case_key}-${item.checkpoint_key}`
                    : `warning-locate-btn-${item.case_key}`
                }
                onClick={() => focusNodeByExecutionId(item.execution_id, item.checkpoint_key)}
                className="w-full min-h-[44px] p-3 rounded-xl bg-[#0b0e14]/90 hover:bg-[#11161f] border border-amber-400/40 text-left transition cursor-pointer flex items-start justify-between gap-2.5 min-w-0"
              >
                <div className="min-w-0 space-y-1.5 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-amber-300">
                      {item.case_key}
                      {item.checkpoint_key ? ` / ${item.checkpoint_key}` : ''}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200 font-mono">
                      {item.stage_name || item.stage_key}
                    </span>
                    {(item.variant_key || item.channel) && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/18 text-violet-200 font-mono">
                        {[item.variant_key, item.channel].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    {item.inherited && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-200 font-mono">
                        继承自前轮
                      </span>
                    )}
                  </div>

                  <div className="text-xs font-semibold text-slate-100 break-words">
                    {item.checkpoint_title
                      ? `${item.case_title} · ${item.checkpoint_title}`
                      : item.case_title}
                  </div>

                  <div
                    data-testid={`self-check-reason-${item.case_key}${item.checkpoint_key ? `-${item.checkpoint_key}` : ''}`}
                    className="text-[11px] text-amber-100/90 bg-amber-500/[0.08] border border-amber-400/25 rounded-lg px-2 py-1.5 leading-relaxed break-words"
                  >
                    <span className="font-semibold text-amber-300 mr-1">跳过/警告原因：</span>
                    {item.skip_reason || item.reason}
                  </div>

                  {item.feature_tags.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      {item.feature_tags.map((tag) => (
                        <span
                          key={tag}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-300 font-mono"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <span className="shrink-0 text-[11px] text-amber-300 font-medium inline-flex items-center gap-0.5 mt-0.5">
                  定位
                  <ArrowRight className="w-3.5 h-3.5" />
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Canceled Callout if Canceled (neutral gray, distinct from red Blocked banner) */}
      {run.status === 'canceled' && (
        <section
          data-testid="testhub-canceled-banner"
          className="bg-zinc-500/[0.08] border border-zinc-600/45 rounded-xl p-4 space-y-1.5 min-w-0"
        >
          <div className="flex items-start gap-2.5">
            <XCircle className="w-5 h-5 text-zinc-400 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-1">
              <h3 className="text-xs sm:text-sm font-semibold text-zinc-200">
                取消原因
              </h3>
              <p className="text-xs text-zinc-300 leading-relaxed break-words">
                {run.blocked_reason?.trim() || '该测试单已被管理员或调度器主动取消。'}
              </p>
              <p className="text-[11px] text-zinc-500">
                已取消测试单仅作历史留痕，不计入失败阻断，也不会拦截同套件/同变体的新测试单或重测。
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Blocked Callout if Blocked */}
      {run.status === 'blocked' && (statusData.blocked || run.blocked_reason) && (
        <section
          data-testid="testhub-blocked-banner"
          className="bg-red-500/[0.08] border border-red-500/45 rounded-xl p-4 space-y-2.5 min-w-0"
        >
          <div className="flex items-start gap-2.5">
            <XCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-1">
              <h3 className="text-xs sm:text-sm font-semibold text-red-200">
                {statusData.blocked
                  ? `阻断摘要：流水线已在阶段「${statusData.blocked.stage_name} (${statusData.blocked.stage_key})」触发阻断`
                  : '阻断摘要'}
              </h3>
              {run.blocked_reason && (
                <p
                  data-testid="testhub-blocked-reason-text"
                  className="text-xs text-red-200/90 leading-relaxed break-words"
                >
                  {run.blocked_reason}
                </p>
              )}
              {statusData.blocked && (
                <p className="text-[11px] text-red-200/80 leading-relaxed">
                  调度策略：{TEST_STAGE_MODE_META[statusData.blocked.mode].shortLabel} /{' '}
                  {TEST_FAILURE_POLICY_META[statusData.blocked.failure_policy].label} · 已自动锁定并跳过后续{' '}
                  <strong className="font-mono">{statusData.blocked.skipped_execution_count}</strong>{' '}
                  条待执行用例。
                </p>
              )}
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

          {(statusData.failed_checkpoints?.length ?? 0) > 0 && (
            <div className="pl-7 pt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-red-300 font-medium">失败检查点直达：</span>
              {statusData.failed_checkpoints.map((fc) => (
                <button
                  key={`${fc.execution_id}-${fc.checkpoint_key}`}
                  type="button"
                  onClick={() => focusNodeByExecutionId(fc.execution_id, fc.checkpoint_key)}
                  className="px-2 py-0.5 rounded bg-[#0b0e14] hover:bg-red-500/20 border border-red-500/45 font-mono text-red-200 cursor-pointer"
                >
                  {fc.case_key}/{fc.checkpoint_key}: {fc.checkpoint_title}
                </button>
              ))}
            </div>
          )}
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
              <span className="w-2 h-2 rounded-full bg-fuchsia-400" /> 等待人工配合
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

                            {exec.status === 'waiting_for_human' && (
                              <div
                                data-testid={`node-waiting-paused-chip-${exec.case_key}`}
                                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-amber-500/18 border border-amber-400/55 text-[11px] font-semibold text-amber-200"
                              >
                                <Hand className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  等待人工配合 · 倒计时已暂停
                                  {exec.remaining_lease_seconds !== null
                                    ? ` (${formatLeaseSeconds(exec.remaining_lease_seconds)})`
                                    : ''}
                                </span>
                              </div>
                            )}

                            {exec.checkpoint_stats && exec.checkpoint_stats.total > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                                <span className="px-1.5 py-0.5 rounded bg-black/30 text-sky-200">
                                  检查点 {exec.checkpoint_stats.passed}/{exec.checkpoint_stats.applicable}
                                </span>
                                {exec.checkpoint_stats.failed > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-200 font-semibold">
                                    失败 {exec.checkpoint_stats.failed}
                                  </span>
                                )}
                                {exec.checkpoint_stats.warning > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 font-semibold">
                                    警告 {exec.checkpoint_stats.warning}
                                  </span>
                                )}
                                {exec.checkpoint_stats.pending_manual_signoff > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-fuchsia-500/20 text-fuchsia-200">
                                    待签核 {exec.checkpoint_stats.pending_manual_signoff}
                                  </span>
                                )}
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

                            {exec.status === 'waiting_for_human' && (
                              <div
                                data-testid={`node-waiting-paused-chip-${exec.case_key}`}
                                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-amber-500/18 border border-amber-400/55 text-[11px] font-semibold text-amber-200"
                              >
                                <Hand className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  等待人工配合 · 倒计时已暂停
                                  {exec.remaining_lease_seconds !== null
                                    ? ` (${formatLeaseSeconds(exec.remaining_lease_seconds)})`
                                    : ''}
                                </span>
                              </div>
                            )}

                            {exec.checkpoint_stats && exec.checkpoint_stats.total > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                                <span className="px-1.5 py-0.5 rounded bg-black/30 text-sky-200">
                                  检查点 {exec.checkpoint_stats.passed}/{exec.checkpoint_stats.applicable}
                                </span>
                                {exec.checkpoint_stats.failed > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-200 font-semibold">
                                    失败 {exec.checkpoint_stats.failed}
                                  </span>
                                )}
                                {exec.checkpoint_stats.warning > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 font-semibold">
                                    警告 {exec.checkpoint_stats.warning}
                                  </span>
                                )}
                                {exec.checkpoint_stats.pending_manual_signoff > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-fuchsia-500/20 text-fuchsia-200">
                                    待签核 {exec.checkpoint_stats.pending_manual_signoff}
                                  </span>
                                )}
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
            className="w-full md:max-w-4xl lg:max-w-5xl h-[100dvh] bg-[#0b0e14] md:border-l border-[#232c3d] shadow-2xl flex flex-col overflow-hidden"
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

                    {/* Per-Checkpoint Expected vs Observed Verification Table (APM-14 AC-4) */}
                    <ExecutionCheckpointsPanel
                      execution={exec}
                      allRunArtifacts={statusData.artifacts}
                      highlightedCheckpointKey={highlightedCheckpointKey}
                      onOpenImageGallery={openImageGallery}
                      onOpenLogArtifact={(artifactId) => setLogViewerArtifactId(artifactId)}
                    />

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
                            const category = classifyHumanArtifact(
                              art.filename,
                              art.mime_type,
                              art.kind,
                            );
                            const isImage = category === 'image';
                            const isVideo =
                              art.mime_type.startsWith('video/') || art.kind === 'video';
                            const isText = category === 'text';
                            const typeLabel = getHumanArtifactTypeLabel(
                              art.filename,
                              art.mime_type,
                              category,
                            );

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
                                    ) : isText ? (
                                      <FileText className="w-4 h-4 text-cyan-400 shrink-0" />
                                    ) : (
                                      <Package className="w-4 h-4 text-amber-400 shrink-0" />
                                    )}
                                    <div className="min-w-0">
                                      <div className="font-mono text-xs text-slate-100 truncate">
                                        {art.filename}
                                      </div>
                                      <div className="text-[10px] text-slate-500">
                                        {typeLabel} · {TEST_ARTIFACT_KIND_LABELS[art.kind]} ·{' '}
                                        {formatBytes(art.size_bytes)}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {isImage && (
                                      <button
                                        type="button"
                                        data-testid={`drawer-zoom-image-${art.filename}`}
                                        onClick={() => openImageInLightbox(art, nodeArtifacts)}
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
                                        onClick={() => setLogViewerArtifactId(art.id)}
                                        className="inline-flex items-center gap-1 min-h-[44px] md:min-h-0 px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/45 text-xs text-cyan-200 cursor-pointer"
                                      >
                                        <Eye className="w-3.5 h-3.5" />
                                        分页查看
                                      </button>
                                    )}
                                    <a
                                      href={toAttachmentDownloadUrl(art.download_url)}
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
                                    onClick={() => openImageInLightbox(art, nodeArtifacts)}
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

      {/* APM-12 ArtifactLogViewer Modal Reuse (z-60) */}
      {logViewerArtifactId && logViewerItems.length > 0 && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="测试日志分页查看器"
          data-testid="testhub-log-viewer-modal"
          className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/80 backdrop-blur-xs md:p-5"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setLogViewerArtifactId(null);
          }}
        >
          <div className="w-full md:max-w-5xl h-[96dvh] md:h-auto md:max-h-[90dvh] bg-[#0b0e14] md:border border-[#232c3d] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 py-2.5 bg-[#11161f] border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                <FileText className="w-4 h-4 text-cyan-400" />
                <span>测试证据日志查看器 (APM-12 分页复用)</span>
              </div>
              <button
                type="button"
                data-testid="testhub-log-viewer-close-btn"
                onClick={() => setLogViewerArtifactId(null)}
                aria-label="关闭日志查看器"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
              >
                <X className="w-5 h-5 md:w-4 md:h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 sm:p-4">
              <ArtifactLogViewer
                artifacts={logViewerItems}
                selectedArtifactId={logViewerArtifactId}
                onSelectArtifact={(aid) => setLogViewerArtifactId(aid)}
                fetchContent={api.testHub.artifacts.content}
                kindLabels={TEST_ARTIFACT_KIND_LABELS}
              />
            </div>
          </div>
        </div>
      )}

      {/* Admin Delete Test Run Confirmation Modal (z-70) */}
      {isAdmin && (
        <DeleteTestRunModal
          open={showDeleteModal}
          run={run}
          executionCount={progress.total}
          artifactCount={statusData.artifacts.length}
          waitingHumanCount={
            progress.counts.waiting_for_human ?? statusData.waiting_human_executions.length
          }
          onClose={() => setShowDeleteModal(false)}
          onDeleted={(deleted) => {
            setShowDeleteModal(false);
            if (onRunDeleted) {
              onRunDeleted(deleted);
            } else {
              onRunMutated();
              onBackToList();
            }
          }}
        />
      )}

      {/* Fullscreen Multi-Image Lightbox (z-70) */}
      {lightboxState && lightboxState.items.length > 0 && (() => {
        const resolvedIdx =
          resolvePinnedLightboxIndex(lightboxState.items, lightboxState.activeKey) ?? 0;
        return (
          <ImageLightbox
            items={lightboxState.items}
            activeIndex={resolvedIdx}
            onIndexChange={(nextIdx) =>
              setLightboxState((prev) => {
                if (!prev) return null;
                const target = prev.items[nextIdx];
                return target
                  ? { ...prev, activeKey: getLightboxItemKey(target) }
                  : prev;
              })
            }
            showOpenInNewTab
            onClose={() => setLightboxState(null)}
          />
        );
      })()}
    </div>
  );
}
