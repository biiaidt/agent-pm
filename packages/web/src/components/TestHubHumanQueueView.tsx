import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Ban,
  CheckCircle2,
  CheckSquare,
  FlaskConical,
  FolderKanban,
  Hand,
  Loader2,
  PauseCircle,
  Play,
  RefreshCw,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  CleanupHumanQueueResponse,
  HumanQueueCounts,
  ProjectDTO,
  TestArtifactDTO,
  TestExecutionDTO,
  TestRunStatusResponse,
  WaitingHumanExecutionDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  EMPTY_HUMAN_QUEUE_COUNTS,
  filterHumanQueueItemsForProject,
  isAbortError,
  reconcileHumanQueueForProject,
} from '../humanQueueState';
import {
  getLightboxItemKey,
  resolvePinnedLightboxIndex,
  type PinnedLightboxState,
} from '../lightboxState';
import { ImageLightbox, type LightboxImageItem } from './ImageLightbox';
import {
  HumanQueueCleanupModal,
  type HumanQueueCleanupTrigger,
} from './HumanQueueCleanupModal';
import { HumanTaskCard } from './WaitingHumanBanner';

type StageFilter = 'active' | 'awaiting_start' | 'starting' | 'awaiting_action' | 'revoked';

interface TestHubHumanQueueViewProps {
  project: ProjectDTO;
  waitingExecutions: WaitingHumanExecutionDTO[];
  isAdmin: boolean;
  onOpenRun: (testTaskId: string, executionId?: string) => void;
  onGoToRuns: () => void;
  onResumed: () => Promise<void> | void;
  onCountsSynced?: (projectId: string, counts: HumanQueueCounts) => void;
}

export function TestHubHumanQueueView({
  project,
  waitingExecutions: _snapshotWaiting,
  isAdmin,
  onOpenRun,
  onGoToRuns,
  onResumed,
  onCountsSynced,
}: TestHubHumanQueueViewProps) {
  const [stageFilter, setStageFilter] = useState<StageFilter>('active');
  const [countsState, setCountsState] = useState<{
    projectId: string;
    counts: HumanQueueCounts;
  }>({ projectId: project.id, counts: EMPTY_HUMAN_QUEUE_COUNTS });
  const [queueItemsState, setQueueItemsState] = useState<{
    projectId: string;
    items: WaitingHumanExecutionDTO[];
  }>({ projectId: project.id, items: [] });
  const [lingeringRevokedState, setLingeringRevokedState] = useState<{
    projectId: string;
    items: WaitingHumanExecutionDTO[];
  }>({ projectId: project.id, items: [] });
  const [selectionState, setSelectionState] = useState<{
    projectId: string;
    ids: string[];
  }>({ projectId: project.id, ids: [] });
  const [loadingQueue, setLoadingQueue] = useState(true);
  const [batchStarting, setBatchStarting] = useState(false);

  const [runStatusByTaskId, setRunStatusByTaskId] = useState<
    Record<string, TestRunStatusResponse>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [cleanupSummary, setCleanupSummary] = useState<CleanupHumanQueueResponse | null>(null);
  const [cleanupModalState, setCleanupModalState] = useState<{
    sessionKey: string;
    triggerSource: HumanQueueCleanupTrigger;
    items: WaitingHumanExecutionDTO[];
  } | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [lightboxState, setLightboxState] =
    useState<PinnedLightboxState<LightboxImageItem> | null>(null);

  // Track active project & in-flight requests to prevent stale responses from overwriting
  // the view during fast project switches or concurrent background polling (APM-30 AC-2).
  const activeProjectIdRef = useRef(project.id);
  activeProjectIdRef.current = project.id;
  const fetchAbortRef = useRef<AbortController | null>(null);
  const fetchSeqRef = useRef(0);
  const onCountsSyncedRef = useRef(onCountsSynced);
  onCountsSyncedRef.current = onCountsSynced;

  // Track which execution IDs were previously visible as active on this screen so
  // AC-6 can immediately render a "已过期 / 已吊销" disabled card if a test run is terminated mid-view.
  const prevActiveIdsRef = useRef<Set<string>>(new Set());
  const userCompletedIdsRef = useRef<Set<string>>(new Set());
  const dismissedRevokedIdsRef = useRef<Set<string>>(new Set());

  const counts =
    countsState.projectId === project.id ? countsState.counts : EMPTY_HUMAN_QUEUE_COUNTS;
  const queueItems = useMemo(
    () =>
      queueItemsState.projectId === project.id
        ? filterHumanQueueItemsForProject(queueItemsState.items, project.id)
        : [],
    [queueItemsState, project.id],
  );
  const lingeringRevokedItems = useMemo(
    () =>
      lingeringRevokedState.projectId === project.id
        ? filterHumanQueueItemsForProject(lingeringRevokedState.items, project.id)
        : [],
    [lingeringRevokedState, project.id],
  );
  const selectedIds = useMemo(
    () => (selectionState.projectId === project.id ? selectionState.ids : []),
    [selectionState, project.id],
  );

  const fetchQueue = useCallback(
    async (silent = false) => {
      const targetProjectId = project.id;
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      const seq = ++fetchSeqRef.current;

      const isStale = () =>
        controller.signal.aborted ||
        fetchSeqRef.current !== seq ||
        activeProjectIdRef.current !== targetProjectId;

      if (!silent) setLoadingQueue(true);
      try {
        const wantRevokedTab = stageFilter === 'revoked';
        const res = await api.testHub.humanQueue(
          {
            project_id: targetProjectId,
            ...(wantRevokedTab ? { human_stage: 'revoked', include_revoked: true } : {}),
          },
          { signal: controller.signal },
        );
        if (isStale()) return;

        const reconciled = reconcileHumanQueueForProject(res, targetProjectId);
        setCountsState({ projectId: targetProjectId, counts: reconciled.counts });
        setQueueItemsState({ projectId: targetProjectId, items: reconciled.items });
        onCountsSyncedRef.current?.(targetProjectId, reconciled.counts);

        // AC-6 real-time revocation detection for lingering cards on active view
        if (!wantRevokedTab) {
          const currentActiveIds = new Set(reconciled.items.map((i) => i.execution_id));
          const vanishedIds: string[] = [];
          for (const prevId of prevActiveIdsRef.current) {
            if (
              !currentActiveIds.has(prevId) &&
              !userCompletedIdsRef.current.has(prevId) &&
              !dismissedRevokedIdsRef.current.has(prevId)
            ) {
              vanishedIds.push(prevId);
            }
          }
          if (vanishedIds.length > 0) {
            try {
              const revokedRes = await api.testHub.humanQueue(
                {
                  project_id: targetProjectId,
                  human_stage: 'revoked',
                  include_revoked: true,
                },
                { signal: controller.signal },
              );
              if (isStale()) return;
              const scopedRevoked = filterHumanQueueItemsForProject(
                revokedRes.items,
                targetProjectId,
              );
              const newlyRevoked = scopedRevoked.filter(
                (item) =>
                  vanishedIds.includes(item.execution_id) &&
                  !dismissedRevokedIdsRef.current.has(item.execution_id),
              );
              if (newlyRevoked.length > 0) {
                setLingeringRevokedState((prev) => {
                  const base = prev.projectId === targetProjectId ? prev.items : [];
                  const byId = new Map(base.map((i) => [i.execution_id, i]));
                  for (const nr of newlyRevoked) byId.set(nr.execution_id, nr);
                  return { projectId: targetProjectId, items: Array.from(byId.values()) };
                });
              }
            } catch (secondaryErr) {
              if (isAbortError(secondaryErr) || isStale()) return;
              // ignore secondary fetch failure
            }
          }
          if (isStale()) return;
          prevActiveIdsRef.current = currentActiveIds;
        }

        // Load parent run details (for checkpoint metadata & artifact dimensions)
        const taskIds = Array.from(new Set(reconciled.items.map((i) => i.test_task_id)));
        if (taskIds.length > 0) {
          const results = await Promise.all(
            taskIds.map(async (ttId) => {
              try {
                const status = await api.testHub.runs.status(ttId, {
                  signal: controller.signal,
                });
                if (status.run.project_id !== targetProjectId) return null;
                return [ttId, status] as const;
              } catch {
                return null;
              }
            }),
          );
          if (isStale()) return;
          setRunStatusByTaskId((prev) => {
            const next: Record<string, TestRunStatusResponse> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (v.run.project_id === targetProjectId) next[k] = v;
            }
            for (const entry of results) {
              if (entry) next[entry[0]] = entry[1];
            }
            return next;
          });
        }

        if (!isStale()) {
          setError(null);
        }
      } catch (err) {
        if (isAbortError(err) || isStale()) return;
        if (!silent) {
          setError(err instanceof ApiError ? err.message : '加载待人工配合队列失败');
        }
      } finally {
        if (!silent && !isStale()) setLoadingQueue(false);
      }
    },
    [stageFilter, project.id],
  );

  // Immediately reset all project-scoped state & abort any in-flight request when project changes
  useEffect(() => {
    fetchAbortRef.current?.abort();
    fetchSeqRef.current += 1;
    prevActiveIdsRef.current = new Set();
    userCompletedIdsRef.current = new Set();
    dismissedRevokedIdsRef.current = new Set();
    setCountsState({ projectId: project.id, counts: EMPTY_HUMAN_QUEUE_COUNTS });
    setQueueItemsState({ projectId: project.id, items: [] });
    setLingeringRevokedState({ projectId: project.id, items: [] });
    setSelectionState({ projectId: project.id, ids: [] });
    setRunStatusByTaskId({});
    setError(null);
    setToast(null);
    setCleanupSummary(null);
    setCleanupModalState(null);
    setLightboxState(null);
    setLoadingQueue(true);
  }, [project.id]);

  // Initial load & reload on filter/project change; abort on cleanup
  useEffect(() => {
    void fetchQueue(false);
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [fetchQueue]);

  // Live 2s polling when any item is starting/refreshing, or 4s gentle polling otherwise
  // (ensures starting->awaiting_action transitions AND AC-6 test-run revocations surface immediately)
  const hasFastPollingStage = useMemo(
    () =>
      queueItems.some(
        (i) => i.human_stage === 'starting' || i.human_stage === 'refresh_requested',
      ),
    [queueItems],
  );

  useEffect(() => {
    const intervalMs = hasFastPollingStage ? 2000 : 4000;
    const id = window.setInterval(() => {
      void fetchQueue(true);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [hasFastPollingStage, fetchQueue]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const visibleItems = useMemo(() => {
    if (stageFilter === 'revoked') {
      return queueItems.filter((i) => i.human_stage === 'revoked');
    }
    if (stageFilter === 'active') {
      return queueItems.filter((i) => i.human_stage !== 'revoked');
    }
    if (stageFilter === 'awaiting_action') {
      return queueItems.filter(
        (i) => i.human_stage === 'awaiting_action' || i.human_stage === 'refresh_requested',
      );
    }
    return queueItems.filter((i) => i.human_stage === stageFilter);
  }, [queueItems, stageFilter]);

  const visibleItemIds = useMemo(
    () => visibleItems.map((i) => i.execution_id),
    [visibleItems],
  );

  const awaitingStartVisibleIds = useMemo(
    () =>
      visibleItems
        .filter((i) => i.human_stage === 'awaiting_start')
        .map((i) => i.execution_id),
    [visibleItems],
  );

  const selectedAwaitingStartIds = useMemo(() => {
    const awaitingSet = new Set(awaitingStartVisibleIds);
    return selectedIds.filter((id) => awaitingSet.has(id));
  }, [selectedIds, awaitingStartVisibleIds]);

  const selectedVisibleItems = useMemo(() => {
    const selectedSet = new Set(selectedIds);
    return visibleItems.filter((item) => selectedSet.has(item.execution_id));
  }, [visibleItems, selectedIds]);

  // Prune selections when items leave the current visible list
  useEffect(() => {
    const allowed = new Set(visibleItemIds);
    setSelectionState((prev) => {
      if (prev.projectId !== project.id) {
        return { projectId: project.id, ids: [] };
      }
      const next = prev.ids.filter((id) => allowed.has(id));
      return next.length === prev.ids.length ? prev : { projectId: project.id, ids: next };
    });
  }, [visibleItemIds, project.id]);

  const { executionsById, artifactsById } = useMemo(() => {
    const execMap = new Map<string, TestExecutionDTO>();
    const artMap = new Map<string, TestArtifactDTO>();
    for (const st of Object.values(runStatusByTaskId)) {
      if (st.run.project_id !== project.id) continue;
      for (const stage of st.stages) {
        for (const ex of stage.executions) {
          execMap.set(ex.id, ex);
        }
      }
      for (const art of st.artifacts) {
        artMap.set(art.id, art);
      }
    }
    return { executionsById: execMap, artifactsById: artMap };
  }, [runStatusByTaskId, project.id]);

  function toggleSelect(executionId: string) {
    setSelectionState((prev) => {
      const base = prev.projectId === project.id ? prev.ids : [];
      const next = base.includes(executionId)
        ? base.filter((id) => id !== executionId)
        : [...base, executionId];
      return { projectId: project.id, ids: next };
    });
  }

  function toggleSelectAll() {
    if (selectedIds.length === visibleItemIds.length && visibleItemIds.length > 0) {
      setSelectionState({ projectId: project.id, ids: [] });
    } else {
      setSelectionState({ projectId: project.id, ids: [...visibleItemIds] });
    }
  }

  function openCleanupModal(
    itemsToClean: WaitingHumanExecutionDTO[],
    triggerSource: HumanQueueCleanupTrigger,
  ) {
    if (itemsToClean.length === 0) return;
    setCleanupModalState({
      sessionKey: `${project.id}:${triggerSource}:${Date.now()}:${itemsToClean
        .map((i) => i.execution_id)
        .join(',')}`,
      triggerSource,
      items: itemsToClean.map((i) => ({ ...i })),
    });
  }

  async function handleCleanupCompleted(res: CleanupHumanQueueResponse) {
    const targetProjectId = project.id;
    setCleanupModalState(null);
    if (activeProjectIdRef.current !== targetProjectId) return;

    const cleanedIds = new Set<string>();
    for (const item of res.results) {
      if (item.status === 'succeeded' || item.status === 'skipped') {
        cleanedIds.add(item.execution_id);
        for (const coId of item.co_revoked_execution_ids) {
          cleanedIds.add(coId);
        }
      }
    }
    for (const id of cleanedIds) {
      userCompletedIdsRef.current.add(id);
      dismissedRevokedIdsRef.current.add(id);
    }
    setLingeringRevokedState((prev) => ({
      projectId: targetProjectId,
      items:
        prev.projectId === targetProjectId
          ? prev.items.filter((i) => !cleanedIds.has(i.execution_id))
          : [],
    }));
    setSelectionState({ projectId: targetProjectId, ids: [] });
    setCleanupSummary(res);
    setError(null);

    if (res.counts) {
      setCountsState({ projectId: targetProjectId, counts: res.counts });
      onCountsSyncedRef.current?.(targetProjectId, res.counts);
    }

    await fetchQueue(true);
    await onResumed();
  }

  async function handleBatchStart() {
    if (selectedAwaitingStartIds.length === 0) return;
    const targetProjectId = project.id;
    const targetIds = [...selectedAwaitingStartIds];
    setBatchStarting(true);
    setError(null);
    try {
      const res = await api.testHub.executions.startHuman({ execution_ids: targetIds });
      if (activeProjectIdRef.current !== targetProjectId) return;
      setSelectionState({ projectId: targetProjectId, ids: [] });
      const anyWebhookTriggered = (res.items ?? []).some(
        (i) =>
          i.webhook_status === 'pending' ||
          i.webhook_status === 'delivered' ||
          i.webhook_status === 'deduped',
      );
      setToast(
        anyWebhookTriggered
          ? `已批量开始 ${res.started_count} 项任务，已触发执行器唤醒（Webhook 秒级推送，每 2 秒自动轮询更新）`
          : `已批量开始 ${res.started_count} 项任务，已切入巡检兜底等待执行器接单（每 2 秒自动轮询更新）`,
      );
      await fetchQueue(true);
      await onResumed();
    } catch (err) {
      if (activeProjectIdRef.current !== targetProjectId) return;
      setError(err instanceof ApiError ? err.message : '批量开始任务失败');
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setBatchStarting(false);
      }
    }
  }

  async function handleManualRefresh() {
    await fetchQueue(false);
    await onResumed();
  }

  const readyOrRefreshingCount = counts.awaiting_action + counts.refresh_requested;

  return (
    <div
      data-testid="testhub-human-queue-view"
      data-project-id={project.id}
      className="space-y-4 min-w-0"
    >
      {/* Section Header + Current Project Isolation Badge */}
      <section className="bg-[#11161f] border border-amber-500/35 rounded-xl p-4 space-y-3.5 min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 min-w-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-400/45 flex items-center justify-center shrink-0">
              <Hand className="w-5 h-5 text-amber-300" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold text-slate-100">
                  待人工配合队列
                </h2>
                <span
                  data-testid="human-queue-count-badge"
                  className={`font-mono text-xs font-bold px-2 py-0.5 rounded-full border tabular-nums ${
                    counts.total > 0
                      ? 'bg-amber-400/20 border-amber-400/55 text-amber-200'
                      : 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                  }`}
                >
                  {counts.total} 项活跃待处理
                </span>
                {hasFastPollingStage && (
                  <span
                    data-testid="human-queue-live-polling-badge"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/18 border border-sky-400/45 text-[11px] font-medium text-sky-200"
                  >
                    <Loader2 className="w-3 h-3 animate-spin" />
                    2s 实时轮询中
                  </span>
                )}
              </div>
              <p
                data-testid="human-queue-policy-desc"
                className="text-xs text-slate-300 mt-1 leading-relaxed"
              >
                仅承接由测试主导发起的外部授权/支付配合动作（如扫码登录、扫码支付、短信/风控校验）。您只需按操作要点完成配合操作，后续结果均由测试执行器自动采集日志与真值校验；无法自动化的测试项不会进入本队列，而是直接标记 Warning 跳过并在测试报告「测后自验提醒」中汇总。
              </p>
              <div className="flex flex-wrap items-center gap-1.5 mt-2">
                <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-400/35 text-[11px] font-medium text-indigo-200">
                  允许类型：扫码登录授权 / 扫码真实支付 / 外部授权校验
                </span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/12 border border-emerald-400/35 text-[11px] font-medium text-emerald-200">
                  测试主导发起 · 自动采日志与真值校验
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Strict Current Project Scope Badge */}
            <span
              data-testid="human-queue-project-scope"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-400/12 border border-amber-400/40 text-xs font-semibold text-amber-200 whitespace-nowrap"
            >
              <FolderKanban className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              <span>
                当前项目：{project.name} ({project.key_prefix})
              </span>
            </span>

            <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-violet-500/15 border border-violet-400/35 text-[11px] font-medium text-violet-200">
              <PauseCircle className="w-3.5 h-3.5 text-violet-300 shrink-0" />
              租约已冻结
            </span>

            <button
              type="button"
              data-testid="human-queue-refresh-btn"
              onClick={() => void handleManualRefresh()}
              className="min-h-[44px] md:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingQueue ? 'animate-spin text-sky-400' : 'text-slate-400'}`}
              />
              刷新队列
            </button>
          </div>
        </div>

        {/* Stage Classification Tabs with Live Badges */}
        <div
          data-testid="human-queue-stage-tabs"
          className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#232c3d]"
        >
          {(
            [
              {
                id: 'active' as const,
                label: '全部活跃',
                count: counts.total,
                activeCls: 'bg-amber-400/20 border-amber-400/60 text-amber-100',
              },
              {
                id: 'awaiting_start' as const,
                label: '待开始',
                count: counts.awaiting_start,
                activeCls: 'bg-amber-500/20 border-amber-400/60 text-amber-100',
              },
              {
                id: 'starting' as const,
                label: '发起中',
                count: counts.starting,
                activeCls: 'bg-sky-500/20 border-sky-400/60 text-sky-100',
              },
              {
                id: 'awaiting_action' as const,
                label: '待操作',
                count: readyOrRefreshingCount,
                activeCls: 'bg-emerald-500/20 border-emerald-400/60 text-emerald-100',
              },
              {
                id: 'revoked' as const,
                label: '已吊销 / 过期',
                count: counts.revoked,
                activeCls: 'bg-rose-500/20 border-rose-400/60 text-rose-100',
              },
            ] as const
          ).map((tab) => {
            const active = stageFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`human-stage-tab-${tab.id}`}
                aria-pressed={active}
                onClick={() => setStageFilter(tab.id)}
                className={`min-h-[40px] md:min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap ${
                  active
                    ? tab.activeCls
                    : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  data-testid={`human-stage-count-${tab.id}`}
                  className="font-mono text-[11px] px-1.5 py-0.2 rounded-full bg-black/35 tabular-nums"
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Batch Operations Bar (Batch Start + Batch Cleanup Selected / Filter) */}
      {isAdmin && visibleItems.length > 0 && (
        <section
          data-testid="human-queue-batch-bar"
          className={`px-4 py-3 rounded-xl border flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 min-w-0 ${
            stageFilter === 'revoked'
              ? 'bg-rose-950/20 border-rose-500/40'
              : 'bg-gradient-to-r from-amber-500/15 via-sky-500/10 to-violet-500/12 border-amber-400/50'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <button
              type="button"
              data-testid="human-queue-select-all-btn"
              onClick={toggleSelectAll}
              className="min-h-[44px] md:min-h-[34px] inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#0b0e14]/80 border border-[#232c3d] text-xs font-semibold text-slate-100 hover:border-sky-400/50 cursor-pointer whitespace-nowrap"
            >
              {selectedIds.length === visibleItemIds.length && visibleItemIds.length > 0 ? (
                <CheckSquare className="w-4 h-4 text-sky-400 shrink-0" />
              ) : (
                <Square className="w-4 h-4 text-slate-400 shrink-0" />
              )}
              <span>全选当前列表 ({visibleItems.length})</span>
            </button>
            <span className="text-xs text-slate-200 leading-relaxed">
              已勾选{' '}
              <strong
                data-testid="human-queue-selected-count"
                className="font-mono text-sky-300 tabular-nums"
              >
                {selectedIds.length}
              </strong>{' '}
              项
              {stageFilter !== 'revoked' && awaitingStartVisibleIds.length > 0 && (
                <span className="text-slate-400 ml-1">
                  （其中待开始 {selectedAwaitingStartIds.length} 项）
                </span>
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {stageFilter !== 'revoked' && awaitingStartVisibleIds.length > 0 && (
              <button
                type="button"
                data-testid="human-queue-batch-start-btn"
                disabled={selectedAwaitingStartIds.length === 0 || batchStarting}
                onClick={() => void handleBatchStart()}
                className="min-h-[44px] md:min-h-[36px] px-4 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-45 text-slate-950 font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-md shadow-amber-500/20 whitespace-nowrap"
              >
                {batchStarting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>批量发起中...</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>开始选中任务（{selectedAwaitingStartIds.length} 项）</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              data-testid="human-queue-batch-cleanup-selected-btn"
              disabled={selectedVisibleItems.length === 0}
              onClick={() => openCleanupModal(selectedVisibleItems, 'batch_selected')}
              className="min-h-[44px] md:min-h-[36px] px-3.5 py-1.5 rounded-xl bg-rose-600/85 hover:bg-rose-500 disabled:opacity-40 text-white font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>批量清理选中（{selectedVisibleItems.length} 项）</span>
            </button>

            <button
              type="button"
              data-testid="human-queue-batch-cleanup-all-btn"
              onClick={() => openCleanupModal(visibleItems, 'batch_filter')}
              className="min-h-[44px] md:min-h-[36px] px-3.5 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/45 text-rose-200 hover:text-rose-100 font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>
                {stageFilter === 'revoked'
                  ? `一键清理已吊销（${visibleItems.length} 项）`
                  : `一键清理当前筛选（${visibleItems.length} 项）`}
              </span>
            </button>
          </div>
        </section>
      )}

      {/* Structured Cleanup Result Feedback Banner (AC-3) */}
      {cleanupSummary && (
        <div
          data-testid="human-queue-cleanup-result"
          className={`px-4 py-3 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 ${
            cleanupSummary.failed_count > 0
              ? 'bg-amber-500/12 border-amber-400/45 text-amber-100'
              : 'bg-emerald-500/12 border-emerald-500/40 text-emerald-100'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            <CheckCircle2
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                cleanupSummary.failed_count > 0 ? 'text-amber-300' : 'text-emerald-400'
              }`}
            />
            <div className="min-w-0 space-y-1">
              <div className="font-semibold break-words">
                清理完成：成功{' '}
                <span data-testid="cleanup-result-succeeded" className="font-mono tabular-nums">
                  {cleanupSummary.succeeded_count}
                </span>{' '}
                项 · 跳过（已清理幂等）{' '}
                <span data-testid="cleanup-result-skipped" className="font-mono tabular-nums">
                  {cleanupSummary.skipped_count}
                </span>{' '}
                项 · 失败{' '}
                <span data-testid="cleanup-result-failed" className="font-mono tabular-nums">
                  {cleanupSummary.failed_count}
                </span>{' '}
                项
              </div>
              {cleanupSummary.canceled_test_task_ids.length > 0 && (
                <div className="text-[11px] opacity-90 font-mono break-words">
                  已同步终止测试单：{cleanupSummary.canceled_test_task_ids.join(', ')}
                </div>
              )}
              {cleanupSummary.failed_count > 0 && (
                <div className="text-[11px] text-rose-200 break-words">
                  失败明细：
                  {cleanupSummary.results
                    .filter((r) => r.status === 'failed')
                    .map((r) => `${r.case_key ?? r.execution_id} (${r.error_message ?? r.error_code})`)
                    .join('；')}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            data-testid="human-queue-cleanup-result-close"
            onClick={() => setCleanupSummary(null)}
            className="text-[11px] px-2 py-1 rounded-md bg-black/25 hover:bg-black/40 cursor-pointer shrink-0 self-end sm:self-center"
          >
            关闭
          </button>
        </div>
      )}

      {toast && (
        <div
          data-testid="human-queue-resume-toast"
          className="px-4 py-2.5 rounded-xl bg-emerald-500/12 border border-emerald-500/40 text-xs text-emerald-200 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="break-words">{toast}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-emerald-300 hover:text-white text-[11px] cursor-pointer shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="px-4 py-2.5 rounded-xl bg-red-500/10 border border-red-500/35 text-xs text-red-200 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {/* AC-6: Lingering Revoked Cards Notice (shown immediately if a task on screen was revoked mid-session) */}
      {stageFilter !== 'revoked' && lingeringRevokedItems.length > 0 && (
        <section
          data-testid="human-queue-lingering-revoked-section"
          className="space-y-2.5 p-3.5 rounded-xl bg-rose-950/25 border border-rose-500/50"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-rose-200">
              <Ban className="w-4 h-4 text-rose-400 shrink-0" />
              <span>
                以下 {lingeringRevokedItems.length} 项任务因所属测试单终止已自动过期吊销（已从活跃队列撤下）
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                for (const item of lingeringRevokedItems) {
                  dismissedRevokedIdsRef.current.add(item.execution_id);
                }
                setLingeringRevokedState({ projectId: project.id, items: [] });
              }}
              className="text-[11px] text-rose-200 hover:text-white cursor-pointer shrink-0"
            >
              全部忽略
            </button>
          </div>
          <div className="space-y-3">
            {lingeringRevokedItems.map((item) => (
              <HumanTaskCard
                key={`lingering-${item.execution_id}`}
                item={item}
                exec={executionsById.get(item.execution_id) ?? null}
                artifactsById={artifactsById}
                isAdmin={isAdmin}
                showRunContext
                onOpenImageGallery={() => {}}
                onInspectExecution={(ttId, execId) => onOpenRun(ttId, execId)}
                onOpenRun={(ttId) => onOpenRun(ttId)}
                onActionCompleted={() => {}}
                onDismissRevoked={(execId) => {
                  dismissedRevokedIdsRef.current.add(execId);
                  setLingeringRevokedState((prev) => ({
                    projectId: project.id,
                    items:
                      prev.projectId === project.id
                        ? prev.items.filter((i) => i.execution_id !== execId)
                        : [],
                  }));
                }}
                nowTick={nowTick}
              />
            ))}
          </div>
        </section>
      )}

      {/* Main Queue List */}
      {loadingQueue && queueItems.length === 0 ? (
        <div className="py-12 px-4 bg-[#11161f] border border-[#232c3d] rounded-xl flex items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
          正在加载当前项目待人工配合队列...
        </div>
      ) : visibleItems.length === 0 ? (
        <div
          data-testid="human-queue-empty"
          className="py-16 px-4 bg-[#11161f] border border-[#232c3d] rounded-xl flex flex-col items-center justify-center text-center space-y-3"
        >
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/12 border border-emerald-500/35 flex items-center justify-center">
            <CheckCircle2 className="w-6 h-6 text-emerald-400" />
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-100">
              {stageFilter === 'revoked'
                ? `项目「${project.name}」暂无已吊销 / 过期的人工任务记录`
                : `项目「${project.name}」当前筛选下暂无待人工配合任务`}
            </div>
            <p className="text-xs text-slate-400 mt-1 max-w-lg leading-relaxed">
              仅当项目「{project.name}」的测试执行器在受控环境主动发起外部授权/支付配合（如扫码登录、扫码支付、验证码校验）时，才会以独立任务形态汇总至此；您完成配合后，后续结果将由测试执行器自动采集日志与真值校验。无法自动化的测试项会直接标记 Warning 跳过并汇总在测试报告的「测后自验提醒」中。
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToRuns}
            className="min-h-[44px] md:min-h-[36px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-violet-400/40 text-xs font-semibold text-violet-200 cursor-pointer"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            <span>前往发版测试大盘</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <div data-testid="human-queue-cards" className="space-y-3.5 min-w-0">
          {visibleItems.map((item) => (
            <HumanTaskCard
              key={item.execution_id}
              item={item}
              exec={executionsById.get(item.execution_id) ?? null}
              artifactsById={artifactsById}
              isAdmin={isAdmin}
              showRunContext
              selectable={isAdmin}
              selected={selectedIds.includes(item.execution_id)}
              onToggleSelect={toggleSelect}
              onRequestCleanup={(targetItem) => openCleanupModal([targetItem], 'single')}
              onOpenImageGallery={(galleryItems, activeIndex) => {
                if (galleryItems.length === 0) return;
                const safeIdx =
                  ((activeIndex % galleryItems.length) + galleryItems.length) %
                  galleryItems.length;
                setLightboxState({
                  items: galleryItems,
                  activeKey: getLightboxItemKey(galleryItems[safeIdx]),
                });
              }}
              onInspectExecution={(ttId, execId) => onOpenRun(ttId, execId)}
              onOpenRun={(ttId) => onOpenRun(ttId)}
              onActionCompleted={async (msg, resumedExecId) => {
                if (activeProjectIdRef.current !== project.id) return;
                if (resumedExecId) {
                  userCompletedIdsRef.current.add(resumedExecId);
                }
                setToast(msg);
                await fetchQueue(true);
                await onResumed();
              }}
              nowTick={nowTick}
            />
          ))}
        </div>
      )}

      {cleanupModalState && (
        <HumanQueueCleanupModal
          open
          sessionKey={cleanupModalState.sessionKey}
          project={project}
          triggerSource={cleanupModalState.triggerSource}
          items={cleanupModalState.items}
          onClose={() => setCleanupModalState(null)}
          onCompleted={handleCleanupCompleted}
        />
      )}

      {lightboxState && lightboxState.items.length > 0 && (() => {
        const resolvedIdx =
          resolvePinnedLightboxIndex(lightboxState.items, lightboxState.activeKey) ?? 0;
        return (
          <ImageLightbox
            items={lightboxState.items}
            activeIndex={resolvedIdx}
            onIndexChange={(idx) =>
              setLightboxState((prev) => {
                if (!prev) return null;
                const target = prev.items[idx];
                return target
                  ? { ...prev, activeKey: getLightboxItemKey(target) }
                  : prev;
              })
            }
            onClose={() => setLightboxState(null)}
          />
        );
      })()}
    </div>
  );
}
