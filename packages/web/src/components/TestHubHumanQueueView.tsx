import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  GitBranch,
  Hand,
  Loader2,
  PauseCircle,
  RefreshCw,
  Tag,
} from 'lucide-react';
import type {
  ProjectDTO,
  TestArtifactDTO,
  TestExecutionDTO,
  TestRunStatusResponse,
  WaitingHumanExecutionDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  getLightboxItemKey,
  resolvePinnedLightboxIndex,
  type PinnedLightboxState,
} from '../lightboxState';
import { buildTestRunHref, isPlainLeftClick } from '../routing';
import { ImageLightbox, type LightboxImageItem } from './ImageLightbox';
import { WaitingHumanBanner } from './WaitingHumanBanner';

interface TestHubHumanQueueViewProps {
  project: ProjectDTO;
  waitingExecutions: WaitingHumanExecutionDTO[];
  isAdmin: boolean;
  onOpenRun: (testTaskId: string, executionId?: string) => void;
  onGoToRuns: () => void;
  onResumed: () => Promise<void> | void;
}

export function TestHubHumanQueueView({
  project,
  waitingExecutions,
  isAdmin,
  onOpenRun,
  onGoToRuns,
  onResumed,
}: TestHubHumanQueueViewProps) {
  const [runStatusByTaskId, setRunStatusByTaskId] = useState<
    Record<string, TestRunStatusResponse>
  >({});
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [lightboxState, setLightboxState] =
    useState<PinnedLightboxState<LightboxImageItem> | null>(null);

  const distinctTestTaskIds = useMemo(() => {
    const set = new Set<string>();
    for (const item of waitingExecutions) {
      if (item.test_task_id) set.add(item.test_task_id);
    }
    return Array.from(set);
  }, [waitingExecutions]);

  const distinctIdsKey = distinctTestTaskIds.join('|');

  const fetchRunDetails = useCallback(
    async (taskIds: string[], silent = false) => {
      if (taskIds.length === 0) {
        setRunStatusByTaskId({});
        return;
      }
      if (!silent) setLoadingDetails(true);
      try {
        const results = await Promise.all(
          taskIds.map(async (ttId) => {
            try {
              const status = await api.testHub.runs.status(ttId);
              return [ttId, status] as const;
            } catch {
              return null;
            }
          }),
        );
        const next: Record<string, TestRunStatusResponse> = {};
        for (const entry of results) {
          if (entry) next[entry[0]] = entry[1];
        }
        setRunStatusByTaskId(next);
        setError(null);
      } catch (err) {
        if (!silent) {
          setError(err instanceof ApiError ? err.message : '加载待人工配合详情失败');
        }
      } finally {
        if (!silent) setLoadingDetails(false);
      }
    },
    [],
  );

  // Reset when project changes
  useEffect(() => {
    setRunStatusByTaskId({});
    setLightboxState(null);
    setToast(null);
    setError(null);
  }, [project.id]);

  useEffect(() => {
    const ids = distinctIdsKey ? distinctIdsKey.split('|') : [];
    void fetchRunDetails(ids, false);
  }, [distinctIdsKey, fetchRunDetails]);

  const groupedByRun = useMemo(() => {
    const map = new Map<string, WaitingHumanExecutionDTO[]>();
    for (const item of waitingExecutions) {
      const arr = map.get(item.test_task_id) ?? [];
      arr.push(item);
      map.set(item.test_task_id, arr);
    }
    return Array.from(map.entries()).map(([testTaskId, items]) => {
      const status = runStatusByTaskId[testTaskId] ?? null;
      const executionsById = new Map<string, TestExecutionDTO>();
      const artifactsById = new Map<string, TestArtifactDTO>();
      if (status) {
        for (const stage of status.stages) {
          for (const exec of stage.executions) {
            executionsById.set(exec.id, exec);
          }
        }
        for (const art of status.artifacts) {
          artifactsById.set(art.id, art);
        }
      }
      return {
        testTaskId,
        items,
        status,
        executionsById,
        artifactsById,
      };
    });
  }, [waitingExecutions, runStatusByTaskId]);

  async function handleRefresh() {
    await onResumed();
    await fetchRunDetails(distinctTestTaskIds, false);
  }

  return (
    <div data-testid="testhub-human-queue-view" className="space-y-4 min-w-0">
      {/* Section Header */}
      <section className="bg-[#11161f] border border-amber-500/30 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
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
                  waitingExecutions.length > 0
                    ? 'bg-amber-400/20 border-amber-400/55 text-amber-200'
                    : 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300'
                }`}
              >
                {waitingExecutions.length} 项待处理
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              汇聚当前项目「{project.name}」全部等待真机扫码、支付确认或视觉签核的测试步骤，租约倒计时已自动冻结。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-violet-500/15 border border-violet-400/35 text-[11px] font-medium text-violet-200">
            <PauseCircle className="w-3.5 h-3.5 text-violet-300 shrink-0" />
            挂起期间不会超时
          </span>
          <button
            type="button"
            data-testid="human-queue-refresh-btn"
            onClick={() => void handleRefresh()}
            className="min-h-[44px] md:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingDetails ? 'animate-spin text-sky-400' : 'text-slate-400'}`}
            />
            刷新队列
          </button>
        </div>
      </section>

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

      {waitingExecutions.length === 0 ? (
        <div
          data-testid="human-queue-empty"
          className="py-16 px-4 bg-[#11161f] border border-[#232c3d] rounded-xl flex flex-col items-center justify-center text-center space-y-3"
        >
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/12 border border-emerald-500/35 flex items-center justify-center">
            <CheckCircle2 className="w-6 h-6 text-emerald-400" />
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-100">
              当前暂无待人工配合的测试步骤
            </div>
            <p className="text-xs text-slate-400 mt-1 max-w-md leading-relaxed">
              当发版测试流水线触发扫码登录、支付确认或人工真机签核时，会自动暂停计时并汇总到这里等待处理。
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
        <div data-testid="human-queue-groups" className="space-y-5 min-w-0">
          {loadingDetails && Object.keys(runStatusByTaskId).length === 0 && (
            <div className="px-4 py-2 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs text-slate-400 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
              正在加载对应测试运行的检查点与高清截图...
            </div>
          )}

          {groupedByRun.map(({ testTaskId, items, status, executionsById, artifactsById }) => {
            const run = status?.run ?? null;
            const runHref = buildTestRunHref(testTaskId);

            return (
              <div
                key={testTaskId}
                data-testid={`human-queue-run-group-${testTaskId}`}
                className="space-y-2.5 min-w-0"
              >
                {/* Parent Run Context Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#11161f] border border-[#232c3d]">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-mono text-xs font-bold text-violet-300">
                      {testTaskId}
                    </span>
                    {run && (
                      <>
                        <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/35 font-mono text-[10px] font-semibold text-indigo-200">
                          Round {run.round}
                        </span>
                        <span className="text-xs font-medium text-slate-200 truncate">
                          {run.suite_name}
                        </span>
                        <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-300">
                          v{run.artifact.version}
                          {run.artifact.build_number ? ` #${run.artifact.build_number}` : ''}
                        </span>
                      </>
                    )}
                    {items[0]?.variant_key && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-violet-500/15 border border-violet-400/40 font-mono text-[10px] text-violet-200">
                        <GitBranch className="w-3 h-3" />
                        {items[0].variant_key}
                      </span>
                    )}
                    {items[0]?.spec_ref && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] font-mono text-[10px] text-slate-400">
                        <Tag className="w-2.5 h-2.5" />
                        {items[0].spec_ref}
                      </span>
                    )}
                  </div>

                  <a
                    href={runHref}
                    data-testid={`human-queue-open-run-${testTaskId}`}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onOpenRun(testTaskId);
                      }
                    }}
                    className="min-h-[44px] md:min-h-[30px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#161c28] hover:bg-violet-500/15 border border-violet-400/40 text-xs font-medium text-violet-200 cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <span>查看所属测试运行</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>

                {/* Full WaitingHumanBanner with QR Lightbox, Manual Signoff & Resume CTA */}
                <WaitingHumanBanner
                  waitingExecutions={items}
                  executionsById={executionsById}
                  artifactsById={artifactsById}
                  isAdmin={isAdmin}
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
                  onInspectExecution={(execId) => onOpenRun(testTaskId, execId)}
                  onResumed={async (msg) => {
                    setToast(msg);
                    await onResumed();
                    await fetchRunDetails(distinctTestTaskIds, true);
                  }}
                />
              </div>
            );
          })}
        </div>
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
