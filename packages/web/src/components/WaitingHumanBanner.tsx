import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Ban,
  BookOpen,
  CheckCircle2,
  CheckSquare,
  Clock,
  ExternalLink,
  Eye,
  Hand,
  Image as ImageIcon,
  Loader2,
  PauseCircle,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  UserCheck,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  FrozenTestCheckpoint,
  HumanOutcome,
  HumanStage,
  TestArtifactDTO,
  TestCheckpointResultInput,
  TestCheckpointResultStatus,
  TestExecutionDTO,
  WaitingHumanExecutionDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { buildTestRunHref, isPlainLeftClick } from '../routing';
import {
  formatElapsedClock,
  formatLeaseSeconds,
  HUMAN_ACTION_TYPE_META,
  HUMAN_STAGE_META,
  HUMAN_WEBHOOK_STATUS_META,
} from '../utils';
import { FormattedText } from './FormattedText';
import type { LightboxImageItem } from './ImageLightbox';

interface ManualSignoffDraft {
  status: TestCheckpointResultStatus | '';
  observed: string;
}

export interface HumanTaskCardProps {
  item: WaitingHumanExecutionDTO;
  exec?: TestExecutionDTO | null;
  artifactsById: Map<string, TestArtifactDTO>;
  isAdmin: boolean;
  showRunContext?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (executionId: string) => void;
  onOpenImageGallery: (items: LightboxImageItem[], activeIndex: number) => void;
  onInspectExecution: (testTaskId: string, executionId: string) => void;
  onOpenRun?: (testTaskId: string) => void;
  onActionCompleted: (message: string, resumedExecutionId?: string) => Promise<void> | void;
  onDismissRevoked?: (executionId: string) => void;
  nowTick: number;
}

export function HumanTaskCard({
  item,
  exec,
  artifactsById,
  isAdmin,
  showRunContext = false,
  selectable = false,
  selected = false,
  onToggleSelect,
  onOpenImageGallery,
  onInspectExecution,
  onOpenRun,
  onActionCompleted,
  onDismissRevoked,
  nowTick,
}: HumanTaskCardProps) {
  const [note, setNote] = useState('');
  const [signoffByCpKey, setSignoffByCpKey] = useState<Record<string, ManualSignoffDraft>>({});
  const [busyAction, setBusyAction] = useState<'start' | 'refresh' | 'passed' | 'failed' | null>(
    null,
  );
  const [cardError, setCardError] = useState<string | null>(null);

  const stage: HumanStage = item.human_stage ?? 'awaiting_action';
  const stageMeta = HUMAN_STAGE_META[stage];
  const actionTypeMeta = HUMAN_ACTION_TYPE_META[item.human_action_type ?? 'custom'];
  const isRevoked = stage === 'revoked';

  const manualCheckpoints: FrozenTestCheckpoint[] = useMemo(
    () =>
      (exec?.snapshot.checkpoints ?? []).filter(
        (cp) => cp.applicable && cp.execution_mode === 'manual_signoff',
      ),
    [exec],
  );

  const imageItems: LightboxImageItem[] = useMemo(() => {
    const list: LightboxImageItem[] = [];
    const seenSrc = new Set<string>();
    const ids = item.waiting_artifact_ids?.length > 0 ? item.waiting_artifact_ids : item.artifact_ids;
    for (const artId of ids) {
      const art = artifactsById.get(artId);
      if (art) {
        const isImage =
          art.mime_type.startsWith('image/') ||
          art.kind === 'screenshot' ||
          art.kind === 'storyboard';
        if (isImage && !seenSrc.has(art.download_url)) {
          seenSrc.add(art.download_url);
          list.push({
            id: art.id,
            src: art.download_url,
            filename: art.filename,
            kindLabel: '人工配合截图 / 二维码',
            sizeBytes: art.size_bytes,
          });
        }
      }
    }
    if (list.length === 0 && item.artifact_urls.length > 0) {
      item.artifact_urls.forEach((url, idx) => {
        if (!seenSrc.has(url)) {
          seenSrc.add(url);
          list.push({
            id: ids[idx],
            src: url,
            filename: `human-step-${idx + 1}.png`,
            kindLabel: '人工配合截图 / 二维码',
          });
        }
      });
    }
    return list;
  }, [item, artifactsById]);

  const pausedDuration = item.paused_at ? formatElapsedClock(item.paused_at, nowTick) : '00:00';
  const startingElapsed = formatElapsedClock(item.human_started_at ?? item.paused_at, nowTick);
  const refreshingElapsed = formatElapsedClock(
    item.human_refresh_requested_at ?? item.human_started_at ?? item.paused_at,
    nowTick,
  );
  const webhookStatus = item.webhook_status ?? 'not_configured';
  const webhookMeta = HUMAN_WEBHOOK_STATUS_META[webhookStatus];

  function updateManualDraft(cpKey: string, patch: Partial<ManualSignoffDraft>) {
    setSignoffByCpKey((prev) => {
      const cur = prev[cpKey] ?? { status: '', observed: '' };
      return { ...prev, [cpKey]: { ...cur, ...patch } };
    });
  }

  async function handleStartSingle() {
    if (isRevoked) return;
    setBusyAction('start');
    setCardError(null);
    try {
      const res = await api.testHub.executions.startHuman({ execution_ids: [item.execution_id] });
      const firstStatus = res.items?.[0]?.webhook_status;
      const wakeupHint =
        firstStatus === 'pending' || firstStatus === 'delivered' || firstStatus === 'deduped'
          ? '已触发执行器唤醒（Webhook 秒级推送），正在拉起最新画面...'
          : firstStatus === 'failed'
            ? 'Webhook 推送异常，已自动切入巡检兜底等待执行器接单...'
            : '未配置 Webhook，已切入巡检兜底等待执行器接单...';
      await onActionCompleted(`已开始任务「${item.case_key}」，${wakeupHint}`);
    } catch (err) {
      setCardError(err instanceof ApiError ? err.message : '开始任务失败，请刷新重试');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRefreshQr() {
    if (isRevoked) return;
    setBusyAction('refresh');
    setCardError(null);
    try {
      const res = await api.testHub.executions.refreshHuman(item.execution_id, {
        note: '用户请求刷新二维码 / 重新发起画面',
      });
      const ws = res.execution?.webhook_status;
      const wakeupHint =
        ws === 'pending' || ws === 'delivered' || ws === 'deduped'
          ? '已触发执行器唤醒刷新最新二维码/画面'
          : '已记录刷新请求并等待执行器接单';
      await onActionCompleted(
        `${wakeupHint}：「${item.case_key}」（第 ${res.human_refresh_count} 次刷新）`,
      );
    } catch (err) {
      setCardError(err instanceof ApiError ? err.message : '刷新请求失败，请稍后重试');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSubmitOutcome(outcome: HumanOutcome) {
    if (isRevoked) return;
    setBusyAction(outcome);
    setCardError(null);

    const trimmedNote = note.trim();
    const manualResults: TestCheckpointResultInput[] = [];
    for (const cp of manualCheckpoints) {
      const draft = signoffByCpKey[cp.checkpoint_key];
      if (draft && draft.status) {
        manualResults.push({
          checkpoint_key: cp.checkpoint_key,
          status: draft.status,
          observed:
            draft.observed.trim() ||
            (draft.status === 'passed'
              ? '人工真机核验通过'
              : draft.status === 'warning'
                ? '人工真机核验存在非阻断告警'
                : '人工真机核验不通过'),
          artifact_ids: [],
        });
      }
    }

    try {
      const res = await api.testHub.executions.resumeFromHuman(item.execution_id, {
        outcome,
        ...(trimmedNote
          ? { human_response_note: trimmedNote, operation_notes: trimmedNote }
          : {}),
        ...(manualResults.length > 0 ? { manual_checkpoint_results: manualResults } : {}),
      });
      const label = outcome === 'passed' ? '操作完成（通过）' : '操作失败';
      await onActionCompleted(
        `已回传「${item.case_key}」${label}，已自动结构化提交核验结果并恢复流水线（剩余租约：${formatLeaseSeconds(res.restored_lease_seconds)}）`,
        item.execution_id,
      );
    } catch (err) {
      setCardError(err instanceof ApiError ? err.message : '提交人工反馈失败，请稍后重试');
    } finally {
      setBusyAction(null);
    }
  }

  const runHref = buildTestRunHref(item.test_task_id);
  const canSelect = selectable && isAdmin && stage === 'awaiting_start';
  const checkpointKey = item.waiting_checkpoint_key ?? item.checkpoint_key;

  return (
    <div
      data-testid={`waiting-human-card-${item.case_key}`}
      data-human-stage={stage}
      data-execution-id={item.execution_id}
      className={`rounded-xl bg-[#0b0e14]/95 border p-3.5 sm:p-4 space-y-3.5 min-w-0 transition ${
        isRevoked
          ? 'border-rose-500/60 bg-rose-950/15 opacity-95'
          : selected
            ? 'border-sky-400 ring-2 ring-sky-400/35'
            : stage === 'starting' || stage === 'refresh_requested'
              ? 'border-sky-400/60'
              : stage === 'awaiting_action'
                ? 'border-emerald-400/55'
                : 'border-amber-400/45'
      }`}
    >
      {/* Card Header */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 pb-2.5 border-b border-[#232c3d]">
        <div className="flex items-start gap-2.5 min-w-0">
          {canSelect && (
            <button
              type="button"
              role="checkbox"
              aria-checked={selected}
              aria-label={`勾选开始任务 ${item.case_key}`}
              data-testid={`human-select-checkbox-${item.case_key}`}
              onClick={() => onToggleSelect?.(item.execution_id)}
              className={`min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] -mt-1 -ml-1 rounded-lg flex items-center justify-center cursor-pointer shrink-0 ${
                selected
                  ? 'text-sky-300 bg-sky-500/15'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-[#161c28]'
              }`}
            >
              {selected ? <CheckSquare className="w-5 h-5" /> : <Square className="w-5 h-5" />}
            </button>
          )}

          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              {showRunContext && item.project_name && (
                <span
                  data-testid={`human-card-project-${item.case_key}`}
                  className="px-2 py-0.5 rounded-md bg-violet-500/18 border border-violet-400/40 text-[11px] font-semibold text-violet-200"
                >
                  {item.project_name}
                </span>
              )}
              <span
                data-testid={`human-action-type-${item.case_key}`}
                className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${actionTypeMeta.bg} ${actionTypeMeta.text} ${actionTypeMeta.border}`}
              >
                {actionTypeMeta.label}
              </span>
              <span
                data-testid={`human-stage-badge-${item.case_key}`}
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-semibold ${stageMeta.bg} ${stageMeta.text} ${stageMeta.border}`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${stageMeta.dot} ${
                    stage === 'starting' || stage === 'refresh_requested'
                      ? 'animate-ping'
                      : ''
                  }`}
                />
                {stageMeta.label}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-xs font-bold text-amber-300">
                {item.case_key}
              </span>
              <span
                className={`text-sm font-semibold break-words ${
                  isRevoked ? 'text-slate-400 line-through' : 'text-slate-100'
                }`}
              >
                {item.title ?? item.case_title}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-400">
              {showRunContext && (
                <>
                  <a
                    href={runHref}
                    data-testid={`human-card-run-link-${item.case_key}`}
                    onClick={(e) => {
                      if (isPlainLeftClick(e) && onOpenRun) {
                        e.preventDefault();
                        onOpenRun(item.test_task_id);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#161c28] hover:bg-violet-500/15 border border-[#232c3d] text-violet-200"
                  >
                    <span>{item.test_task_id}</span>
                    {item.round ? <span>R{item.round}</span> : null}
                    {item.artifact_version ? <span>v{item.artifact_version}</span> : null}
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                  {item.suite_name && (
                    <span className="text-slate-400 font-sans truncate max-w-[200px]">
                      {item.suite_name}
                    </span>
                  )}
                </>
              )}
              <span className="px-1.5 py-0.5 rounded bg-[#161c28] text-slate-300">
                阶段: {item.stage_name}
              </span>
              {checkpointKey && (
                <span className="px-1.5 py-0.5 rounded bg-fuchsia-500/18 border border-fuchsia-400/45 text-fuchsia-200">
                  检查点: {checkpointKey}
                </span>
              )}
              <button
                type="button"
                onClick={() => onInspectExecution(item.test_task_id, item.execution_id)}
                className="text-sky-300 hover:underline cursor-pointer"
              >
                查看完整检查点表
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono shrink-0">
          {!isRevoked && (
            <>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 tabular-nums">
                <Clock className="w-3.5 h-3.5 shrink-0" />
                已等待 {pausedDuration}
              </span>
              {item.remaining_lease_seconds !== null && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-500/15 border border-violet-400/40 text-violet-200 tabular-nums">
                  冻结剩余 {formatLeaseSeconds(item.remaining_lease_seconds)}
                </span>
              )}
            </>
          )}
          {item.human_refresh_count > 0 && (
            <span
              data-testid={`human-refresh-count-${item.case_key}`}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/15 border border-cyan-400/40 text-cyan-200 tabular-nums"
            >
              <RefreshCw className="w-3 h-3" />
              已刷新 {item.human_refresh_count} 次
            </span>
          )}
        </div>
      </div>

      {/* AC-6 Revoked Banner */}
      {isRevoked && (
        <div
          data-testid={`human-revoked-banner-${item.case_key}`}
          role="alert"
          className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-400/60 space-y-1.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-rose-200">
              <Ban className="w-4 h-4 text-rose-400 shrink-0" />
              <span>该真人任务已过期 / 已吊销（请勿继续扫码或支付）</span>
            </div>
            {onDismissRevoked && (
              <button
                type="button"
                data-testid={`human-dismiss-revoked-${item.case_key}`}
                onClick={() => onDismissRevoked(item.execution_id)}
                className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/45 text-[11px] font-medium text-rose-100 cursor-pointer"
              >
                知道了，移除卡片
              </button>
            )}
          </div>
          <div className="text-xs text-rose-200/90 break-words">
            吊销原因：{item.human_revoked_reason || '所属测试单已终止，系统已自动吊销全部未完成真人任务'}
          </div>
          {item.human_revoked_at && (
            <div className="font-mono text-[11px] text-rose-300/75">
              吊销时间：{new Date(item.human_revoked_at).toLocaleString()}
            </div>
          )}
        </div>
      )}

      {/* Operation Guide (Always shown clearly before & during action) */}
      {item.operation_guide && (
        <div
          data-testid={`human-operation-guide-${item.case_key}`}
          className="p-3 rounded-xl bg-indigo-500/[0.09] border border-indigo-400/40 space-y-1.5 min-w-0"
        >
          <div className="text-[11px] font-bold text-indigo-200 flex items-center gap-1.5">
            <BookOpen className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
            <span>操作要点</span>
          </div>
          <div className="text-xs sm:text-sm text-slate-100 leading-relaxed break-words">
            <FormattedText text={item.operation_guide} />
          </div>
        </div>
      )}

      {/* Instruction + Media Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 min-w-0">
        <div
          className={`${
            imageItems.length > 0 && stage !== 'awaiting_start'
              ? 'lg:col-span-7'
              : 'lg:col-span-12'
          } space-y-2 min-w-0`}
        >
          <div className="text-[11px] font-semibold text-amber-200 uppercase tracking-wider">
            人工配合说明
          </div>
          <div
            data-testid={`waiting-human-instruction-${item.case_key}`}
            className="p-3 rounded-xl bg-[#11161f] border border-[#232c3d] text-xs sm:text-sm text-slate-100 leading-relaxed break-words"
          >
            <FormattedText
              text={
                item.instruction_for_human ||
                '请按照操作要点完成真机操作后，选择「操作完成（通过）」或「操作失败」。'
              }
            />
          </div>
        </div>

        {/* Inline QR / Screenshot Preview (shown once ready / refreshing / revoked if present) */}
        {imageItems.length > 0 && stage !== 'awaiting_start' && (
          <div className="lg:col-span-5 space-y-2 min-w-0">
            <div className="text-[11px] font-semibold text-sky-300 flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5 shrink-0" />
              <span>
                最新实操画面 / 二维码 ({imageItems.length} 张 · 点击全屏放大)
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
              {imageItems.map((img, idx) => (
                <button
                  key={img.id ?? `${img.filename}-${idx}`}
                  type="button"
                  disabled={isRevoked}
                  data-testid={`waiting-human-qr-thumb-${idx}`}
                  onClick={() => {
                    if (!isRevoked) onOpenImageGallery(imageItems, idx);
                  }}
                  className={`group relative w-full rounded-xl overflow-hidden border bg-black/75 text-left min-h-[44px] ${
                    isRevoked || stage === 'refresh_requested'
                      ? 'border-slate-700 opacity-50 cursor-not-allowed'
                      : 'border-sky-400/50 hover:border-sky-300 cursor-zoom-in'
                  }`}
                >
                  <img
                    src={img.src}
                    alt={img.filename}
                    className="w-full max-h-56 object-contain mx-auto p-2"
                  />
                  {stage === 'refresh_requested' && (
                    <div className="absolute inset-0 bg-slate-950/65 flex items-center justify-center">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-cyan-500/20 border border-cyan-400/55 text-xs font-semibold text-cyan-200">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        正在生成新图...
                      </span>
                    </div>
                  )}
                  <div className="px-3 py-2 bg-[#11161f]/95 border-t border-[#232c3d] flex items-center justify-between gap-2 min-h-[44px]">
                    <span className="font-mono text-[11px] text-slate-200 truncate">
                      {img.filename}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 shrink-0 whitespace-nowrap">
                      <Eye className="w-3.5 h-3.5" />
                      放大查看
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Stage-Driven Interactive Action Area */}
      {isRevoked ? (
        <div
          data-testid={`human-revoked-disabled-actions-${item.case_key}`}
          className="pt-3 border-t border-rose-500/30 flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            disabled
            className="min-h-[44px] md:min-h-[38px] px-3.5 py-2 rounded-xl bg-slate-800/70 border border-slate-700 text-slate-500 text-xs font-semibold cursor-not-allowed"
          >
            开始任务（已禁用）
          </button>
          <button
            type="button"
            disabled
            className="min-h-[44px] md:min-h-[38px] px-3.5 py-2 rounded-xl bg-slate-800/70 border border-slate-700 text-slate-500 text-xs font-semibold cursor-not-allowed"
          >
            刷新二维码（已禁用）
          </button>
          <button
            type="button"
            disabled
            className="min-h-[44px] md:min-h-[38px] px-3.5 py-2 rounded-xl bg-slate-800/70 border border-slate-700 text-slate-500 text-xs font-semibold cursor-not-allowed"
          >
            操作完成（已禁用）
          </button>
          <button
            type="button"
            disabled
            className="min-h-[44px] md:min-h-[38px] px-3.5 py-2 rounded-xl bg-slate-800/70 border border-slate-700 text-slate-500 text-xs font-semibold cursor-not-allowed"
          >
            操作失败（已禁用）
          </button>
        </div>
      ) : !isAdmin ? (
        <div
          data-testid={`waiting-human-readonly-${item.case_key}`}
          className="pt-2.5 border-t border-[#232c3d] flex items-center gap-2 text-xs text-slate-400"
        >
          <ShieldCheck className="w-4 h-4 text-slate-500 shrink-0" />
          <span>
            当前为普通成员只读视图，仅管理员可执行「开始任务」「刷新二维码」「操作完成 / 失败」等人工配合操作。
          </span>
        </div>
      ) : stage === 'awaiting_start' ? (
        <div className="pt-3 border-t border-[#232c3d] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="text-xs text-amber-200/85 leading-relaxed">
            两段式握手就绪：为避免短时效二维码提前过期，请确认您现在方便操作后再点击「开始任务」（也可勾选多项批量开始）。
          </p>
          <button
            type="button"
            data-testid={`human-start-single-btn-${item.case_key}`}
            disabled={busyAction !== null}
            onClick={() => void handleStartSingle()}
            className="min-h-[48px] px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer shrink-0 shadow-md shadow-amber-500/20 whitespace-nowrap"
          >
            {busyAction === 'start' ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>正在发起...</span>
              </>
            ) : (
              <>
                <Play className="w-4 h-4 fill-current" />
                <span>开始任务</span>
              </>
            )}
          </button>
        </div>
      ) : stage === 'starting' ? (
        <div
          data-testid={`human-starting-banner-${item.case_key}`}
          className="pt-3 border-t border-sky-500/30"
        >
          <div className="p-3.5 rounded-xl bg-sky-500/12 border border-sky-400/50 space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <Loader2 className="w-5 h-5 text-sky-300 animate-spin shrink-0 mt-0.5" />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs sm:text-sm font-bold text-sky-100">
                      {webhookMeta.headlinePrefix}，正在拉起测试环境…
                    </span>
                    <span
                      data-testid={`human-webhook-status-${item.case_key}`}
                      data-webhook-status={webhookStatus}
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-semibold ${webhookMeta.bg} ${webhookMeta.text} ${webhookMeta.border}`}
                    >
                      <Zap className="w-3 h-3 shrink-0" />
                      <span>
                        {webhookMeta.badgeLabel}
                        {webhookStatus === 'delivered' && item.webhook_last_http_status
                          ? ` (${item.webhook_last_http_status})`
                          : ''}
                      </span>
                    </span>
                  </div>
                  <p className="text-xs text-sky-200/85 leading-relaxed">
                    {webhookMeta.helperText}
                  </p>
                </div>
              </div>
              <span
                data-testid={`human-starting-elapsed-${item.case_key}`}
                className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold px-3 py-1.5 rounded-lg bg-sky-500/18 border border-sky-400/45 text-sky-100 shrink-0 self-start sm:self-center tabular-nums"
              >
                <Clock className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                <span>已等待 {startingElapsed}</span>
              </span>
            </div>
            {webhookStatus === 'failed' && item.webhook_last_error && (
              <div
                data-testid={`human-webhook-error-${item.case_key}`}
                className="px-2.5 py-1.5 rounded-lg bg-rose-500/12 border border-rose-400/40 text-[11px] font-mono text-rose-200 break-words"
              >
                推送异常详情：{item.webhook_last_error}
              </div>
            )}
          </div>
        </div>
      ) : stage === 'refresh_requested' ? (
        <div
          data-testid={`human-refreshing-banner-${item.case_key}`}
          className="pt-3 border-t border-cyan-500/30"
        >
          <div className="p-3.5 rounded-xl bg-cyan-500/12 border border-cyan-400/50 space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <Loader2 className="w-5 h-5 text-cyan-300 animate-spin shrink-0 mt-0.5" />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs sm:text-sm font-bold text-cyan-100">
                      {webhookMeta.headlinePrefix}，正在刷新最新二维码 / 实操画面（第{' '}
                      {Math.max(1, item.human_refresh_count)} 次刷新）…
                    </span>
                    <span
                      data-testid={`human-webhook-status-${item.case_key}`}
                      data-webhook-status={webhookStatus}
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-semibold ${webhookMeta.bg} ${webhookMeta.text} ${webhookMeta.border}`}
                    >
                      <Zap className="w-3 h-3 shrink-0" />
                      <span>
                        {webhookMeta.badgeLabel}
                        {webhookStatus === 'delivered' && item.webhook_last_http_status
                          ? ` (${item.webhook_last_http_status})`
                          : ''}
                      </span>
                    </span>
                  </div>
                  <p className="text-xs text-cyan-200/85 leading-relaxed">
                    {webhookMeta.helperText}
                  </p>
                </div>
              </div>
              <span
                data-testid={`human-refreshing-elapsed-${item.case_key}`}
                className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold px-3 py-1.5 rounded-lg bg-cyan-500/18 border border-cyan-400/45 text-cyan-100 shrink-0 self-start sm:self-center tabular-nums"
              >
                <Clock className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                <span>已等待 {refreshingElapsed}</span>
              </span>
            </div>
            {webhookStatus === 'failed' && item.webhook_last_error && (
              <div
                data-testid={`human-webhook-error-${item.case_key}`}
                className="px-2.5 py-1.5 rounded-lg bg-rose-500/12 border border-rose-400/40 text-[11px] font-mono text-rose-200 break-words"
              >
                推送异常详情：{item.webhook_last_error}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* stage === 'awaiting_action' */
        <div className="pt-3 border-t border-[#232c3d] space-y-3 min-w-0">
          {/* Refresh QR / Re-trigger bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#11161f] border border-[#232c3d]">
            <span className="text-xs text-slate-300">
              二维码过期或画面未更新？可原地通知 Worker 立即重刷最新画面：
            </span>
            <button
              type="button"
              data-testid={`human-refresh-qr-btn-${item.case_key}`}
              disabled={busyAction !== null}
              onClick={() => void handleRefreshQr()}
              className="min-h-[44px] md:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/50 text-xs font-semibold text-cyan-200 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${busyAction === 'refresh' ? 'animate-spin' : ''}`}
              />
              <span>刷新二维码 / 重新发起</span>
            </button>
          </div>

          {/* Optional Multi-Checkpoint Manual Signoff Form */}
          {manualCheckpoints.length > 0 && (
            <div
              data-testid={`waiting-human-signoff-form-${item.case_key}`}
              className="p-3 rounded-xl bg-fuchsia-500/[0.08] border border-fuchsia-400/40 space-y-2.5 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-fuchsia-200 flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4 text-fuchsia-300 shrink-0" />
                  <span>
                    真机人工签核项 ({manualCheckpoints.length} 项 · 点击下方完成/失败将自动结构化补齐)
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                {manualCheckpoints.map((cp) => {
                  const draft = signoffByCpKey[cp.checkpoint_key] ?? {
                    status: '',
                    observed: '',
                  };
                  return (
                    <div
                      key={cp.checkpoint_key}
                      data-testid={`manual-signoff-item-${cp.checkpoint_key}`}
                      className="p-2.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2 min-w-0"
                    >
                      <div className="text-xs font-semibold text-slate-100 break-words">
                        <span className="font-mono text-fuchsia-300 mr-1.5">
                          {cp.checkpoint_key}
                        </span>
                        {cp.title}
                      </div>
                      <div className="text-[11px] text-emerald-300/90 break-words">
                        期望值：{cp.expected}
                      </div>

                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'passed' as const, label: '通过', sub: 'passed' },
                            { id: 'warning' as const, label: '警告', sub: 'warning' },
                            { id: 'failed' as const, label: '失败', sub: 'failed' },
                          ] as const
                        ).map((opt) => {
                          const active = draft.status === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-testid={`signoff-status-${cp.checkpoint_key}-${opt.id}`}
                              aria-pressed={active}
                              onClick={() =>
                                updateManualDraft(cp.checkpoint_key, {
                                  status: active ? '' : opt.id,
                                })
                              }
                              className={`min-h-[44px] md:min-h-[34px] px-2 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1 ${
                                active
                                  ? opt.id === 'passed'
                                    ? 'bg-emerald-500/25 border-emerald-400 text-emerald-100'
                                    : opt.id === 'warning'
                                      ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                                      : 'bg-red-500/25 border-red-400 text-red-100'
                                  : 'bg-[#11161f] border-[#232c3d] text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              <span>{opt.label}</span>
                              <span className="hidden sm:inline font-mono text-[10px] opacity-85">
                                {opt.sub}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <input
                        data-testid={`signoff-observed-${cp.checkpoint_key}`}
                        value={draft.observed}
                        onChange={(e) =>
                          updateManualDraft(cp.checkpoint_key, {
                            observed: e.target.value,
                          })
                        }
                        placeholder="可选：单独覆盖该检查点的实测观察说明"
                        className="w-full min-h-[44px] md:min-h-[36px] px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-fuchsia-400/70"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Observation / Operation Notes + Structured Passed / Failed Buttons */}
          <div className="space-y-2.5 min-w-0">
            <label
              htmlFor={`human-note-${item.execution_id}`}
              className="block text-[11px] font-semibold text-slate-300"
            >
              操作观察与要点反馈（提交后将自动结构化回传至检查点，杜绝误判失败）
            </label>
            <textarea
              id={`human-note-${item.execution_id}`}
              rows={2}
              data-testid={`human-resume-note-${item.case_key}`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="填写实测观察或异常现象（例如：已用微信扫码登录成功，1.2 秒进入首页并显示账号昵称；或：支付弹窗提示商户签名异常）..."
              className="w-full min-h-[56px] px-3.5 py-2 rounded-xl bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-400/70 resize-y"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                data-testid={`human-outcome-passed-btn-${item.case_key}`}
                disabled={busyAction !== null}
                onClick={() => void handleSubmitOutcome('passed')}
                className="min-h-[48px] px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer shadow-md shadow-emerald-500/20 whitespace-nowrap"
              >
                {busyAction === 'passed' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在提交通过...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>操作完成（通过）</span>
                  </>
                )}
              </button>

              <button
                type="button"
                data-testid={`human-outcome-failed-btn-${item.case_key}`}
                disabled={busyAction !== null}
                onClick={() => void handleSubmitOutcome('failed')}
                className="min-h-[48px] px-5 py-2.5 rounded-xl bg-rose-500/18 hover:bg-rose-500/28 border border-rose-400/60 disabled:opacity-50 text-rose-100 font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
              >
                {busyAction === 'failed' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在提交失败...</span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-4 h-4 text-rose-300" />
                    <span>操作失败</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {cardError && (
        <div
          role="alert"
          data-testid={`human-card-error-${item.case_key}`}
          className="px-3 py-2 rounded-lg bg-red-500/12 border border-red-500/40 text-xs text-red-200 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span className="break-words">{cardError}</span>
        </div>
      )}
    </div>
  );
}

interface WaitingHumanBannerProps {
  waitingExecutions: WaitingHumanExecutionDTO[];
  executionsById: Map<string, TestExecutionDTO>;
  artifactsById: Map<string, TestArtifactDTO>;
  isAdmin: boolean;
  onOpenImageGallery: (items: LightboxImageItem[], activeIndex: number) => void;
  onInspectExecution: (executionId: string) => void;
  onResumed: (message: string) => Promise<void>;
}

export function WaitingHumanBanner({
  waitingExecutions,
  executionsById,
  artifactsById,
  isAdmin,
  onOpenImageGallery,
  onInspectExecution,
  onResumed,
}: WaitingHumanBannerProps) {
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchStarting, setBatchStarting] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  useEffect(() => {
    if (waitingExecutions.length === 0) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waitingExecutions.length]);

  const awaitingStartIds = useMemo(
    () =>
      waitingExecutions
        .filter((item) => item.human_stage === 'awaiting_start')
        .map((item) => item.execution_id),
    [waitingExecutions],
  );

  // Prune selection when items transition out of awaiting_start
  useEffect(() => {
    const allowed = new Set(awaitingStartIds);
    setSelectedIds((prev) => prev.filter((id) => allowed.has(id)));
  }, [awaitingStartIds]);

  if (waitingExecutions.length === 0) return null;

  async function handleBatchStart() {
    if (selectedIds.length === 0) return;
    setBatchStarting(true);
    setBatchError(null);
    try {
      const res = await api.testHub.executions.startHuman({ execution_ids: selectedIds });
      setSelectedIds([]);
      await onResumed(
        `已批量开始 ${res.started_count} 项人工配合任务，正在通知项目 Worker 实时生成画面...`,
      );
    } catch (err) {
      setBatchError(err instanceof ApiError ? err.message : '批量开始任务失败');
    } finally {
      setBatchStarting(false);
    }
  }

  return (
    <section
      data-testid="waiting-human-banner"
      aria-label="待老板人工配合置顶处理区"
      className="rounded-2xl border-2 border-amber-400/70 bg-gradient-to-br from-amber-500/[0.14] via-fuchsia-500/[0.10] to-violet-500/[0.12] p-4 sm:p-5 space-y-4 shadow-lg shadow-amber-950/20 min-w-0"
    >
      {/* Banner Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-amber-400/20 border border-amber-400/60 flex items-center justify-center shrink-0">
            <Hand className="w-5 h-5 text-amber-300" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-bold text-amber-100 leading-snug">
              待人工配合 · 两段式协同 ({waitingExecutions.length})
            </h3>
            <p className="text-xs text-amber-100/80 mt-0.5 leading-relaxed">
              先确认并点击「开始任务」拉起最新二维码/画面，完成后点击「操作完成（通过）」或「操作失败」结构化回传。
            </p>
          </div>
        </div>

        <div
          data-testid="waiting-human-paused-guarantee"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-violet-500/20 border border-violet-400/55 text-xs font-semibold text-violet-100 shrink-0 self-start sm:self-center"
        >
          <PauseCircle className="w-4 h-4 text-violet-300 shrink-0" />
          <span>已暂停步骤操作倒计时（不会超时）</span>
        </div>
      </div>

      {/* Inline Batch Start Bar when >= 2 awaiting_start tasks exist in this run */}
      {isAdmin && awaitingStartIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#0b0e14]/80 border border-amber-400/40">
          <button
            type="button"
            onClick={() =>
              setSelectedIds(
                selectedIds.length === awaitingStartIds.length ? [] : [...awaitingStartIds],
              )
            }
            className="min-h-[40px] md:min-h-[32px] inline-flex items-center gap-1.5 text-xs font-medium text-amber-200 hover:text-amber-100 cursor-pointer"
          >
            {selectedIds.length === awaitingStartIds.length ? (
              <CheckSquare className="w-4 h-4 text-sky-400" />
            ) : (
              <Square className="w-4 h-4 text-slate-400" />
            )}
            <span>全选待开始 ({awaitingStartIds.length})</span>
          </button>
          <button
            type="button"
            disabled={selectedIds.length === 0 || batchStarting}
            onClick={() => void handleBatchStart()}
            className="min-h-[40px] md:min-h-[34px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 disabled:opacity-45 text-slate-950 font-bold text-xs cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>
              {batchStarting
                ? '批量发起中...'
                : `开始选中任务（${selectedIds.length} 项）`}
            </span>
          </button>
        </div>
      )}

      {batchError && (
        <div
          role="alert"
          className="px-3 py-2 rounded-lg bg-red-500/12 border border-red-500/40 text-xs text-red-200 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{batchError}</span>
        </div>
      )}

      {/* Individual Waiting Execution Cards */}
      <div className="space-y-3.5 min-w-0">
        {waitingExecutions.map((item) => (
          <HumanTaskCard
            key={item.execution_id}
            item={item}
            exec={executionsById.get(item.execution_id) ?? null}
            artifactsById={artifactsById}
            isAdmin={isAdmin}
            selectable={awaitingStartIds.length > 0}
            selected={selectedIds.includes(item.execution_id)}
            onToggleSelect={(execId) =>
              setSelectedIds((prev) =>
                prev.includes(execId)
                  ? prev.filter((id) => id !== execId)
                  : [...prev, execId],
              )
            }
            onOpenImageGallery={onOpenImageGallery}
            onInspectExecution={(_ttId, execId) => onInspectExecution(execId)}
            onActionCompleted={(msg) => onResumed(msg)}
            nowTick={nowTick}
          />
        ))}
      </div>
    </section>
  );
}
