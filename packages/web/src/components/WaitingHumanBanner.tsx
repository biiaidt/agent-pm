import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  Hand,
  Image as ImageIcon,
  PauseCircle,
  Play,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import type {
  FrozenTestCheckpoint,
  TestArtifactDTO,
  TestCheckpointResultInput,
  TestCheckpointResultStatus,
  TestExecutionDTO,
  WaitingHumanExecutionDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { formatDurationBetween, formatLeaseSeconds } from '../utils';
import { FormattedText } from './FormattedText';
import type { LightboxImageItem } from './ImageLightbox';

interface WaitingHumanBannerProps {
  waitingExecutions: WaitingHumanExecutionDTO[];
  executionsById: Map<string, TestExecutionDTO>;
  artifactsById: Map<string, TestArtifactDTO>;
  isAdmin: boolean;
  onOpenImageGallery: (items: LightboxImageItem[], activeIndex: number) => void;
  onInspectExecution: (executionId: string) => void;
  onResumed: (message: string) => Promise<void>;
}

interface ManualSignoffDraft {
  status: TestCheckpointResultStatus | '';
  observed: string;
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
  const [notesByExecId, setNotesByExecId] = useState<Record<string, string>>({});
  const [signoffByExecId, setSignoffByExecId] = useState<
    Record<string, Record<string, ManualSignoffDraft>>
  >({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [errorByExecId, setErrorByExecId] = useState<Record<string, string>>({});

  // Tick every 5s so paused duration stays live without excess re-renders
  useEffect(() => {
    if (waitingExecutions.length === 0) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [waitingExecutions.length]);

  const enrichedItems = useMemo(() => {
    return waitingExecutions.map((item) => {
      const exec = executionsById.get(item.execution_id) ?? null;
      const manualCheckpoints: FrozenTestCheckpoint[] = (
        exec?.snapshot.checkpoints ?? []
      ).filter((cp) => cp.applicable && cp.execution_mode === 'manual_signoff');

      // Resolve image artifacts for inline QR/screenshot display
      const imageItems: LightboxImageItem[] = [];
      const seenSrc = new Set<string>();
      for (const artId of item.artifact_ids) {
        const art = artifactsById.get(artId);
        if (art) {
          const isImage =
            art.mime_type.startsWith('image/') ||
            art.kind === 'screenshot' ||
            art.kind === 'storyboard';
          if (isImage && !seenSrc.has(art.download_url)) {
            seenSrc.add(art.download_url);
            imageItems.push({
              id: art.id,
              src: art.download_url,
              filename: art.filename,
              kindLabel: '人工配合截图 / 二维码',
              sizeBytes: art.size_bytes,
            });
          }
        }
      }
      // Fallback to artifact_urls if metadata wasn't in artifactsById
      if (imageItems.length === 0 && item.artifact_urls.length > 0) {
        item.artifact_urls.forEach((url, idx) => {
          if (!seenSrc.has(url)) {
            seenSrc.add(url);
            imageItems.push({
              id: item.artifact_ids[idx],
              src: url,
              filename: `human-step-${idx + 1}.png`,
              kindLabel: '人工配合截图 / 二维码',
            });
          }
        });
      }

      return { item, exec, manualCheckpoints, imageItems };
    });
  }, [waitingExecutions, executionsById, artifactsById]);

  if (waitingExecutions.length === 0) return null;

  function updateManualDraft(
    execId: string,
    cpKey: string,
    patch: Partial<ManualSignoffDraft>,
  ) {
    setSignoffByExecId((prev) => {
      const curExec = prev[execId] ?? {};
      const curCp = curExec[cpKey] ?? { status: '', observed: '' };
      return {
        ...prev,
        [execId]: {
          ...curExec,
          [cpKey]: { ...curCp, ...patch },
        },
      };
    });
  }

  async function handleResume(
    item: WaitingHumanExecutionDTO,
    manualCheckpoints: FrozenTestCheckpoint[],
  ) {
    setSubmittingId(item.execution_id);
    setErrorByExecId((prev) => {
      const next = { ...prev };
      delete next[item.execution_id];
      return next;
    });

    const note = (notesByExecId[item.execution_id] ?? '').trim();
    const cpDrafts = signoffByExecId[item.execution_id] ?? {};
    const manualResults: TestCheckpointResultInput[] = [];

    for (const cp of manualCheckpoints) {
      const draft = cpDrafts[cp.checkpoint_key];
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
        ...(note ? { human_response_note: note } : {}),
        ...(manualResults.length > 0 ? { manual_checkpoint_results: manualResults } : {}),
      });
      await onResumed(
        `已恢复用例「${item.case_key}」继续执行（租约倒计时已恢复：${formatLeaseSeconds(res.restored_lease_seconds)}）`,
      );
    } catch (err) {
      setErrorByExecId((prev) => ({
        ...prev,
        [item.execution_id]:
          err instanceof ApiError ? err.message : '恢复执行失败，请稍后重试',
      }));
    } finally {
      setSubmittingId(null);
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
              待老板人工配合 · 倒计时已暂停 ({waitingExecutions.length})
            </h3>
            <p className="text-xs text-amber-100/80 mt-0.5 leading-relaxed">
              流水线遇到需要真机配合的操作（如扫码登录、支付确认或视觉签核），已自动冻结租约倒计时等待处理。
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

      {/* Individual Waiting Execution Cards */}
      <div className="space-y-3.5 min-w-0">
        {enrichedItems.map(({ item, manualCheckpoints, imageItems }) => {
          const pausedDuration = item.paused_at
            ? formatDurationBetween(item.paused_at, new Date(nowTick).toISOString())
            : '-';
          const isBusy = submittingId === item.execution_id;
          const cardError = errorByExecId[item.execution_id];
          const cpDrafts = signoffByExecId[item.execution_id] ?? {};

          return (
            <div
              key={item.execution_id}
              data-testid={`waiting-human-card-${item.case_key}`}
              className="rounded-xl bg-[#0b0e14]/92 border border-amber-400/45 p-3.5 sm:p-4 space-y-3.5 min-w-0"
            >
              {/* Target Case / Checkpoint & Timer Metadata */}
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-2.5 border-b border-[#232c3d]">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-amber-300">
                      {item.case_key}
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-slate-100 break-words">
                      {item.case_title}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-400">
                    <span className="px-1.5 py-0.5 rounded bg-[#161c28] text-slate-300">
                      阶段: {item.stage_name}
                    </span>
                    {item.checkpoint_key && (
                      <span className="px-1.5 py-0.5 rounded bg-fuchsia-500/18 border border-fuchsia-400/45 text-fuchsia-200">
                        目标检查点: {item.checkpoint_key}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => onInspectExecution(item.execution_id)}
                      className="text-sky-300 hover:underline cursor-pointer"
                    >
                      查看完整检查点表
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono shrink-0">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 tabular-nums">
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    已挂起 {pausedDuration}
                  </span>
                  {item.remaining_lease_seconds !== null && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-500/15 border border-violet-400/40 text-violet-200 tabular-nums">
                      冻结剩余 {formatLeaseSeconds(item.remaining_lease_seconds)}
                    </span>
                  )}
                </div>
              </div>

              {/* Instruction + QR/Screenshot Thumbnail Layout */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 min-w-0">
                <div
                  className={`${
                    imageItems.length > 0 ? 'lg:col-span-7' : 'lg:col-span-12'
                  } space-y-2 min-w-0`}
                >
                  <div className="text-[11px] font-semibold text-amber-200 uppercase tracking-wider">
                    人工配合操作指引 (instruction_for_human)
                  </div>
                  <div
                    data-testid={`waiting-human-instruction-${item.case_key}`}
                    className="p-3 rounded-xl bg-[#11161f] border border-[#232c3d] text-xs sm:text-sm text-slate-100 leading-relaxed break-words"
                  >
                    <FormattedText
                      text={
                        item.instruction_for_human ||
                        '请在对应设备上完成人工配合操作后，点击下方「我已处理，继续执行」恢复流水线。'
                      }
                    />
                  </div>
                </div>

                {/* Inline QR / Screenshot Thumbnails */}
                {imageItems.length > 0 && (
                  <div className="lg:col-span-5 space-y-2 min-w-0">
                    <div className="text-[11px] font-semibold text-sky-300 flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                      <span>附带截图 / 二维码 ({imageItems.length} 张 · 点击全屏扫码)</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
                      {imageItems.map((img, idx) => (
                        <button
                          key={img.id ?? `${img.filename}-${idx}`}
                          type="button"
                          data-testid={`waiting-human-qr-thumb-${idx}`}
                          onClick={() => onOpenImageGallery(imageItems, idx)}
                          className="group relative w-full rounded-xl overflow-hidden border border-sky-400/45 bg-black/75 hover:border-sky-300 cursor-zoom-in text-left min-h-[44px]"
                        >
                          <img
                            src={img.src}
                            alt={img.filename}
                            className="w-full max-h-52 object-contain mx-auto p-2"
                          />
                          <div className="px-3 py-2 bg-[#11161f]/95 border-t border-[#232c3d] flex items-center justify-between gap-2 min-h-[44px]">
                            <span className="font-mono text-[11px] text-slate-200 truncate">
                              {img.filename}
                            </span>
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 shrink-0 whitespace-nowrap">
                              <Eye className="w-3.5 h-3.5" />
                              放大扫码
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Admin Action Form vs Member Read-Only Notice */}
              {isAdmin ? (
                <div className="pt-3 border-t border-[#232c3d] space-y-3 min-w-0">
                  {/* Optional Manual Signoff Checkpoints Form */}
                  {manualCheckpoints.length > 0 && (
                    <div
                      data-testid={`waiting-human-signoff-form-${item.case_key}`}
                      className="p-3 rounded-xl bg-fuchsia-500/[0.08] border border-fuchsia-400/40 space-y-2.5 min-w-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-semibold text-fuchsia-200 flex items-center gap-1.5">
                          <UserCheck className="w-4 h-4 text-fuchsia-300 shrink-0" />
                          <span>
                            真机人工签核项 ({manualCheckpoints.length} 项 · manual_signoff)
                          </span>
                        </div>
                        <span className="text-[10px] text-fuchsia-200/75">
                          勾选状态与观测说明将随恢复请求一并记入核验报告
                        </span>
                      </div>

                      <div className="space-y-2.5">
                        {manualCheckpoints.map((cp) => {
                          const draft = cpDrafts[cp.checkpoint_key] ?? {
                            status: '',
                            observed: '',
                          };
                          return (
                            <div
                              key={cp.checkpoint_key}
                              data-testid={`manual-signoff-item-${cp.checkpoint_key}`}
                              className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2 min-w-0"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <div className="text-xs font-semibold text-slate-100 break-words">
                                  <span className="font-mono text-fuchsia-300 mr-1.5">
                                    {cp.checkpoint_key}
                                  </span>
                                  {cp.title}
                                </div>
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
                                        updateManualDraft(item.execution_id, cp.checkpoint_key, {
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
                                  updateManualDraft(item.execution_id, cp.checkpoint_key, {
                                    observed: e.target.value,
                                  })
                                }
                                placeholder="填写实测观察说明（如：微信扫码后 1.2s 进入主界面，UI 无错位）"
                                className="w-full min-h-[44px] md:min-h-[36px] px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-fuchsia-400/70"
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Human Response Note + Primary Resume CTA */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 min-w-0">
                    <input
                      data-testid={`human-resume-note-${item.case_key}`}
                      value={notesByExecId[item.execution_id] ?? ''}
                      onChange={(e) =>
                        setNotesByExecId((prev) => ({
                          ...prev,
                          [item.execution_id]: e.target.value,
                        }))
                      }
                      placeholder="可选备注（如：已完成手机微信扫码授权，请继续后续验证）..."
                      className="flex-1 min-w-0 min-h-[48px] md:min-h-[44px] px-3.5 py-2 rounded-xl bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-400/70"
                    />

                    <button
                      type="button"
                      data-testid={`human-resume-submit-btn-${item.case_key}`}
                      disabled={isBusy}
                      onClick={() => void handleResume(item, manualCheckpoints)}
                      className="min-h-[48px] px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer shrink-0 shadow-md shadow-amber-500/20 whitespace-nowrap"
                    >
                      {isBusy ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 animate-pulse" />
                          <span>正在恢复流水线...</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-4 h-4 fill-current" />
                          <span>我已处理，继续执行</span>
                        </>
                      )}
                    </button>
                  </div>

                  {cardError && (
                    <div
                      role="alert"
                      className="px-3 py-2 rounded-lg bg-red-500/12 border border-red-500/40 text-xs text-red-200 flex items-center gap-2"
                    >
                      <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                      <span className="break-words">{cardError}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  data-testid={`waiting-human-readonly-${item.case_key}`}
                  className="pt-2.5 border-t border-[#232c3d] flex items-center gap-2 text-xs text-slate-400"
                >
                  <ShieldCheck className="w-4 h-4 text-slate-500 shrink-0" />
                  <span>
                    当前为普通成员只读视图，仅管理员可执行「我已处理，继续执行」及真机人工签核操作。
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
