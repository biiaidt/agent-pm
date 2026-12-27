import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  FolderKanban,
  Loader2,
  SkipForward,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CleanupHumanQueueResponse,
  HumanQueueCleanupMode,
  HumanStage,
  ProjectDTO,
  WaitingHumanExecutionDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { HUMAN_STAGE_META } from '../utils';

export type HumanQueueCleanupTrigger = 'single' | 'batch_selected' | 'batch_filter';

export interface HumanQueueCleanupModalProps {
  open: boolean;
  sessionKey: string;
  project: ProjectDTO;
  triggerSource: HumanQueueCleanupTrigger;
  items: WaitingHumanExecutionDTO[];
  onClose: () => void;
  onCompleted: (response: CleanupHumanQueueResponse) => Promise<void> | void;
}

const DEFAULT_ACTIVE_REASON = 'Web 控制台手动清理挂起/过期人工任务';
const DEFAULT_REVOKED_REASON = 'Web 控制台清理已吊销历史残留记录';

export function HumanQueueCleanupModal({
  open,
  sessionKey,
  project,
  triggerSource,
  items,
  onClose,
  onCompleted,
}: HumanQueueCleanupModalProps) {
  const activeItems = useMemo(
    () => items.filter((item) => item.human_stage !== 'revoked'),
    [items],
  );
  const revokedItems = useMemo(
    () => items.filter((item) => item.human_stage === 'revoked'),
    [items],
  );
  const hasActiveItems = activeItems.length > 0;
  const isSingle = triggerSource === 'single' && items.length === 1;

  const [mode, setMode] = useState<HumanQueueCleanupMode>('cancel_run');
  const [reason, setReason] = useState<string>(() =>
    hasActiveItems ? DEFAULT_ACTIVE_REASON : DEFAULT_REVOKED_REASON,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset form state ONLY when opening or switching to a brand-new cleanup session.
  // Never depends on live queue polling arrays so 2s/4s/5s background polling cannot wipe input.
  useEffect(() => {
    if (!open) return;
    setMode('cancel_run');
    setReason(hasActiveItems ? DEFAULT_ACTIVE_REASON : DEFAULT_REVOKED_REASON);
    setSubmitting(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionKey]);

  const affectedRunIds = useMemo(
    () => Array.from(new Set(items.map((item) => item.test_task_id).filter(Boolean))),
    [items],
  );

  if (!open || items.length === 0) return null;

  const primaryItem = items[0];
  const primaryStage: HumanStage = primaryItem.human_stage ?? 'awaiting_action';
  const primaryStageMeta = HUMAN_STAGE_META[primaryStage];

  async function handleConfirm(e: FormEvent) {
    e.preventDefault();
    if (submitting || items.length === 0) return;

    setSubmitting(true);
    setError(null);
    const trimmedReason = reason.trim();
    const effectiveReason =
      trimmedReason || (hasActiveItems ? DEFAULT_ACTIVE_REASON : DEFAULT_REVOKED_REASON);

    try {
      let response: CleanupHumanQueueResponse;
      if (isSingle) {
        const res = await api.testHub.cleanupHumanQueueItem(primaryItem.execution_id, {
          project_id: project.id,
          mode,
          reason: effectiveReason,
          dismiss_from_queue: true,
        });
        response = {
          mode: res.mode,
          reason: res.reason ?? effectiveReason,
          cleaned_at: res.cleaned_at ?? new Date().toISOString(),
          requested_count: 1,
          succeeded_count: res.status === 'succeeded' ? 1 : 0,
          skipped_count: res.status === 'skipped' ? 1 : 0,
          failed_count: res.status === 'failed' ? 1 : 0,
          revoked_count:
            res.action === 'revoked_and_run_canceled' ||
            res.action === 'revoked_and_execution_skipped'
              ? 1
              : 0,
          dismissed_count: res.status === 'succeeded' ? 1 : 0,
          canceled_test_task_ids:
            res.run_canceled && res.test_task_id ? [res.test_task_id] : [],
          affected_run_ids: res.test_run_id ? [res.test_run_id] : [],
          results: [res],
          counts: res.counts,
        };
      } else {
        response = await api.testHub.cleanupHumanQueue({
          project_id: project.id,
          execution_ids: items.map((item) => item.execution_id),
          mode,
          reason: effectiveReason,
          dismiss_from_queue: true,
        });
      }
      await onCompleted(response);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '清理待人工配合任务失败，请稍后重试');
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="human-cleanup-modal-backdrop"
      className="fixed inset-0 z-[70] flex items-end md:items-center justify-center bg-black/75 backdrop-blur-xs md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="human-cleanup-modal-title"
        data-testid="human-cleanup-modal"
        className="w-full md:max-w-xl max-h-[92dvh] bg-[#11161f] text-slate-100 border-t md:border border-rose-500/40 rounded-t-2xl md:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 md:px-5 py-3.5 border-b border-[#232c3d] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-rose-500/15 border border-rose-400/45 flex items-center justify-center shrink-0">
              <Trash2 className="w-4 h-4 text-rose-400" />
            </div>
            <div className="min-w-0">
              <h3
                id="human-cleanup-modal-title"
                className="text-sm font-semibold text-slate-100 truncate"
              >
                {isSingle
                  ? hasActiveItems
                    ? '确认删除 / 清理挂起人工任务'
                    : '确认清理已吊销历史记录'
                  : `确认批量清理待人工配合任务（共 ${items.length} 项）`}
              </h3>
              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                {triggerSource === 'batch_filter'
                  ? '一键清理当前筛选结果下的全部展示项'
                  : triggerSource === 'batch_selected'
                    ? '批量清理已勾选的任务项'
                    : '单条任务安全清理（支持幂等防重）'}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="human-cleanup-close-btn"
            disabled={submitting}
            onClick={onClose}
            aria-label="关闭清理确认弹窗"
            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5 md:w-4 md:h-4" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-4 min-w-0">
            {/* Target Information Card */}
            {isSingle ? (
              <div
                data-testid="human-cleanup-single-summary"
                className="p-3.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2.5 text-xs min-w-0"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    data-testid="human-cleanup-target-project"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/18 border border-violet-400/40 text-[11px] font-semibold text-violet-200"
                  >
                    <FolderKanban className="w-3 h-3 shrink-0" />
                    <span>
                      {primaryItem.project_name ?? project.name} ({project.key_prefix})
                    </span>
                  </span>
                  <span
                    data-testid="human-cleanup-target-run"
                    className="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-400/40 font-mono text-[11px] font-bold text-sky-300"
                  >
                    {primaryItem.test_task_id}
                    {primaryItem.round ? ` · R${primaryItem.round}` : ''}
                  </span>
                  <span
                    data-testid="human-cleanup-target-stage"
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-semibold ${primaryStageMeta.bg} ${primaryStageMeta.text} ${primaryStageMeta.border}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${primaryStageMeta.dot}`} />
                    <span>{primaryStageMeta.label}</span>
                    <span className="font-mono text-[10px] opacity-80">({primaryStage})</span>
                  </span>
                </div>

                <div className="pt-1.5 border-t border-[#232c3d]/80 space-y-1 min-w-0">
                  <div className="text-[11px] text-slate-400">受影响用例</div>
                  <div
                    data-testid="human-cleanup-target-case"
                    className="text-xs sm:text-sm font-semibold text-slate-100 break-words"
                  >
                    <span className="font-mono text-amber-300 mr-1.5">
                      {primaryItem.case_key}
                    </span>
                    <span>{primaryItem.title ?? primaryItem.case_title}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono flex flex-wrap items-center gap-2">
                    <span>阶段：{primaryItem.stage_name}</span>
                    {primaryItem.suite_name && (
                      <span className="font-sans">套件：{primaryItem.suite_name}</span>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div
                data-testid="human-cleanup-batch-summary"
                className="p-3.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-3 text-xs min-w-0"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/18 border border-violet-400/40 text-[11px] font-semibold text-violet-200">
                    <FolderKanban className="w-3 h-3 shrink-0" />
                    <span>
                      {project.name} ({project.key_prefix})
                    </span>
                  </span>
                  <span
                    data-testid="human-cleanup-batch-total-count"
                    className="px-2 py-0.5 rounded-full bg-rose-500/18 border border-rose-400/45 font-mono text-[11px] font-bold text-rose-200 tabular-nums"
                  >
                    受影响总计 {items.length} 项
                  </span>
                  {activeItems.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/18 border border-amber-400/45 font-mono text-[11px] font-semibold text-amber-200 tabular-nums">
                      活跃挂起 {activeItems.length} 项
                    </span>
                  )}
                  {revokedItems.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-slate-700/60 border border-slate-500/50 font-mono text-[11px] text-slate-200 tabular-nums">
                      已吊销残留 {revokedItems.length} 项
                    </span>
                  )}
                </div>

                {affectedRunIds.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-slate-400">涉及测试单 ({affectedRunIds.length})：</span>
                    {affectedRunIds.map((ttId) => (
                      <span
                        key={ttId}
                        className="px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] font-mono text-sky-300"
                      >
                        {ttId}
                      </span>
                    ))}
                  </div>
                )}

                <div className="max-h-40 overflow-y-auto space-y-1.5 pt-2 border-t border-[#232c3d]/80 pr-1">
                  {items.map((item) => {
                    const st: HumanStage = item.human_stage ?? 'awaiting_action';
                    const meta = HUMAN_STAGE_META[st];
                    return (
                      <div
                        key={item.execution_id}
                        className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d]/90"
                      >
                        <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[11px] text-sky-300 shrink-0">
                            {item.test_task_id}
                          </span>
                          <span className="font-mono text-[11px] font-semibold text-amber-300 shrink-0">
                            {item.case_key}
                          </span>
                          <span className="text-[11px] text-slate-200 truncate max-w-[240px]">
                            {item.title ?? item.case_title}
                          </span>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-semibold shrink-0 ${meta.bg} ${meta.text} ${meta.border}`}
                        >
                          <span>{meta.label}</span>
                          <span className="font-mono opacity-80">({st})</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Cleanup Mode Selector (when at least 1 active hanging item is targeted) */}
            {hasActiveItems ? (
              <div className="space-y-2.5">
                <div className="text-[11px] font-semibold text-slate-300">
                  活跃挂起项清理方式与操作后果
                </div>
                <div className="grid grid-cols-1 gap-2.5">
                  <button
                    type="button"
                    data-testid="human-cleanup-mode-cancel-run"
                    aria-pressed={mode === 'cancel_run'}
                    disabled={submitting}
                    onClick={() => setMode('cancel_run')}
                    className={`min-h-[44px] p-3 rounded-xl text-left cursor-pointer transition ${
                      mode === 'cancel_run'
                        ? 'bg-rose-500/15 border-2 border-rose-400 text-rose-100'
                        : 'bg-[#0b0e14] border border-[#232c3d] text-slate-300 hover:bg-[#161c28]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold">
                        <Ban className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                        <span>终止整轮测试并吊销（推荐 · cancel_run）</span>
                      </span>
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                          mode === 'cancel_run'
                            ? 'bg-rose-500/25 border-rose-400/60 text-rose-100'
                            : 'bg-[#161c28] border-[#232c3d] text-slate-400'
                        }`}
                      >
                        {mode === 'cancel_run' ? '已选中 · 默认' : '默认'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300/90 mt-1.5 leading-relaxed">
                      原子吊销人工任务（<code className="font-mono">human_stage → revoked</code>），终止所属测试单（
                      <code className="font-mono">status → canceled</code>），同步取消关联{' '}
                      <code className="font-mono">WP-*</code> 流程记忆池，并从队列移除，彻底避免僵死残留。
                    </p>
                  </button>

                  <button
                    type="button"
                    data-testid="human-cleanup-mode-skip-execution"
                    aria-pressed={mode === 'skip_execution'}
                    disabled={submitting}
                    onClick={() => setMode('skip_execution')}
                    className={`min-h-[44px] p-3 rounded-xl text-left cursor-pointer transition ${
                      mode === 'skip_execution'
                        ? 'bg-amber-500/15 border-2 border-amber-400 text-amber-100'
                        : 'bg-[#0b0e14] border border-[#232c3d] text-slate-300 hover:bg-[#161c28]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold">
                        <SkipForward className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                        <span>仅清理 / 跳过当前人工项（skip_execution）</span>
                      </span>
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                          mode === 'skip_execution'
                            ? 'bg-amber-500/25 border-amber-400/60 text-amber-100'
                            : 'bg-[#161c28] border-[#232c3d] text-slate-400'
                        }`}
                      >
                        {mode === 'skip_execution' ? '已选中' : '保留同轮其余用例'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300/90 mt-1.5 leading-relaxed">
                      仅吊销并跳过选中人工项（<code className="font-mono">status → skipped</code>）；若所属测试单仍有其他待执行/运行中用例则继续运行，若已无其他剩余用例则自动收敛测试单为已取消并同步清理{' '}
                      <code className="font-mono">WP-*</code> 挂起态。
                    </p>
                  </button>
                </div>
              </div>
            ) : (
              <div
                data-testid="human-cleanup-revoked-notice"
                className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/40 text-xs text-amber-100 leading-relaxed flex items-start gap-2.5"
              >
                <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <p className="min-w-0 break-words">
                  所选 {revokedItems.length} 项均已处于「已吊销 / 过期」状态。确认清理后将从《待人工配合》列表中移除视图残留（保留数据库与事件审计轨迹），重复清理幂等安全。
                </p>
              </div>
            )}

            {/* Optional Reason Input */}
            <div className="space-y-1.5">
              <label
                htmlFor="human-cleanup-reason-input"
                className="block text-[11px] font-semibold text-slate-300"
              >
                清理原因（可选 · 将写入吊销与清理审计记录）
              </label>
              <textarea
                id="human-cleanup-reason-input"
                data-testid="human-cleanup-reason-input"
                rows={2}
                disabled={submitting}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="填写清理原因，例如：测试环境已失效或长时间挂起僵死，手动清理..."
                className="w-full min-h-[64px] px-3 py-2 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-rose-400/75 resize-y"
              />
            </div>

            {error && (
              <div
                role="alert"
                data-testid="human-cleanup-error"
                className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-red-500/12 border border-red-500/40 text-xs text-red-200"
              >
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span className="break-words min-w-0">{error}</span>
              </div>
            )}
          </div>

          {/* Sticky Mobile-Safe Footer */}
          <div className="shrink-0 px-4 md:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3.5 border-t border-[#232c3d] bg-[#0e131b] flex items-center justify-end gap-2.5">
            <button
              type="button"
              data-testid="human-cleanup-cancel-btn"
              disabled={submitting}
              onClick={onClose}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-[36px] px-4 py-2 rounded-lg text-xs font-medium text-slate-200 bg-[#161c28] border border-[#232c3d] hover:bg-[#1e2738] disabled:opacity-40 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="human-cleanup-confirm-btn"
              disabled={submitting}
              className="flex-1 md:flex-none min-h-[44px] md:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-semibold text-xs cursor-pointer whitespace-nowrap shadow-md shadow-rose-950/30"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>正在清理...</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {isSingle
                      ? hasActiveItems
                        ? '确认清理并吊销'
                        : '确认清理记录'
                      : `确认批量清理（${items.length} 项）`}
                  </span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
