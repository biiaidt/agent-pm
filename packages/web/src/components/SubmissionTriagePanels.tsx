import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  GitCompare,
  History,
  Link2,
  Lock,
  Paperclip,
  RefreshCw,
  Repeat,
  RotateCcw,
  SearchCheck,
  ShieldCheck,
  Tag,
  XCircle,
} from 'lucide-react';
import {
  countConfirmedIndependentReproAttempts,
  REQUIRED_INDEPENDENT_REPRO_ATTEMPTS,
  type ReproGateState,
  type SubmissionAttachmentDTO,
  type SubmissionDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import {
  DEDUPE_ACTION_LABELS,
  formatDateTime,
  REPRO_GATE_META,
} from '../utils';
import {
  DedupeClassificationBadge,
  RedactionReasonsBadges,
  ReproGateBadge,
  TriageCategoryBadge,
} from './Badges';

const REPRO_GATE_STATES: ReproGateState[] = [
  'pending',
  'reproducing',
  'repro_confirmed',
  'could_not_reproduce',
  'blocked',
  'verify_existing_fix',
  'owned_externally',
];

function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

interface SubmissionTriagePanelsProps {
  submission: SubmissionDTO;
  isAdmin: boolean;
  onSelectTask: (taskKey: string) => void;
  onPreviewAttachment: (att: SubmissionAttachmentDTO) => void;
  onMutated: (bannerText: string) => Promise<void>;
}

export function SubmissionTriagePanels({
  submission,
  isAdmin,
  onSelectTask,
  onPreviewAttachment,
  onMutated,
}: SubmissionTriagePanelsProps) {
  // Dedupe action state
  const [runningDedupe, setRunningDedupe] = useState(false);
  const [dedupeError, setDedupeError] = useState<string | null>(null);

  // Repro gate quick update state
  const [updatingGate, setUpdatingGate] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);

  // Compensation rollback form state
  const [showCompensateForm, setShowCompensateForm] = useState(false);
  const [compReason, setCompReason] = useState('');
  const [compChannelError, setCompChannelError] = useState('');
  const [compRollbackStatus, setCompRollbackStatus] = useState<'pending_review' | 'in_review'>(
    'pending_review',
  );
  const [compensating, setCompensating] = useState(false);
  const [compError, setCompError] = useState<string | null>(null);

  const confirmedReproCount = countConfirmedIndependentReproAttempts(
    submission.repro_attempts,
  );
  const dedupeResult = submission.dedupe_result;
  const effectiveDedupeClass =
    submission.dedupe_classification ?? dedupeResult?.classification ?? null;
  const coords = submission.source_coordinates;
  const hasSignals = Boolean(
    submission.error_signature ||
      submission.module_area ||
      submission.trigger_path ||
      submission.symptom_keywords.length > 0,
  );

  async function handleRunDedupeCheck() {
    setRunningDedupe(true);
    setDedupeError(null);
    try {
      const res = await api.submissions.dedupeCheck(submission.id, {});
      await onMutated(`多维查重完成：分级 ${res.classification}（候选 ${res.candidates.length} 项）`);
    } catch (err) {
      setDedupeError(err instanceof ApiError ? err.message : '执行查重失败');
    } finally {
      setRunningDedupe(false);
    }
  }

  async function handleToggleRequireReproGate() {
    setUpdatingGate(true);
    setGateError(null);
    try {
      await api.submissions.updateReproGate(submission.id, {
        require_repro_gate: !submission.require_repro_gate,
      });
      await onMutated(
        !submission.require_repro_gate
          ? '已开启双次独立实证复现门禁 (require_repro_gate=true)'
          : '已关闭强制复现门禁',
      );
    } catch (err) {
      setGateError(err instanceof ApiError ? err.message : '更新复现门禁失败');
    } finally {
      setUpdatingGate(false);
    }
  }

  async function handleCompensateSubmit(e: FormEvent) {
    e.preventDefault();
    if (!compReason.trim()) {
      setCompError('请填写补偿回滚原因 (reason)');
      return;
    }
    setCompensating(true);
    setCompError(null);
    try {
      const res = await api.submissions.compensate(submission.id, {
        reason: compReason.trim(),
        channel_error: compChannelError.trim() || undefined,
        rollback_status: compRollbackStatus,
      });
      setShowCompensateForm(false);
      setCompReason('');
      setCompChannelError('');
      await onMutated(
        `原子补偿回滚完成：已取消 ${res.canceled_task_keys.length} 个关联单，状态恢复为 ${res.restored_status}`,
      );
    } catch (err) {
      setCompError(err instanceof ApiError ? err.message : '补偿回滚失败');
    } finally {
      setCompensating(false);
    }
  }

  function matchAttachment(ref: string): SubmissionAttachmentDTO | null {
    const norm = ref.trim().toLowerCase();
    for (const att of submission.attachments) {
      if (
        att.id.toLowerCase() === norm ||
        att.filename.toLowerCase() === norm ||
        att.download_url.toLowerCase() === norm
      ) {
        return att;
      }
    }
    return null;
  }

  return (
    <div className="space-y-4 min-w-0">
      {/* 1. Immutable Source Coordinates + Triage Category + Recurrence + Redaction */}
      <section
        data-testid="submission-source-coordinates-card"
        className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>不可变来源坐标与报障分拣元信息</span>
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            {submission.triage_category && (
              <TriageCategoryBadge category={submission.triage_category} />
            )}
            <span
              data-testid="submission-recurrence-badge"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-mono text-[11px] font-semibold border whitespace-nowrap ${
                submission.recurrence_count > 1
                  ? 'bg-orange-500/20 border-orange-400/55 text-orange-200'
                  : 'bg-[#0b0e14] border-[#232c3d] text-slate-300'
              }`}
            >
              <Repeat className="w-3 h-3 shrink-0" />
              <span>复发次数: {submission.recurrence_count}</span>
            </span>
          </div>
        </div>

        {coords ? (
          <div className="rounded-xl bg-[#0b0e14] border border-cyan-500/30 p-3 space-y-2 text-xs min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-200">
                <Lock className="w-2.5 h-2.5 shrink-0" />
                IMMUTABLE SOURCE_COORDINATES
              </span>
              <span className="font-mono text-[11px] text-slate-300">
                platform: <strong className="text-cyan-300">{coords.platform}</strong>
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px]">
              <div className="rounded-lg bg-[#11161f] border border-[#232c3d] px-2.5 py-1.5 min-w-0">
                <div className="text-[10px] text-slate-500">channel_id</div>
                <div className="text-slate-200 truncate" title={coords.channel_id}>
                  {coords.channel_id}
                </div>
              </div>
              {coords.thread_id && (
                <div className="rounded-lg bg-[#11161f] border border-[#232c3d] px-2.5 py-1.5 min-w-0">
                  <div className="text-[10px] text-slate-500">thread_id</div>
                  <div className="text-slate-200 truncate" title={coords.thread_id}>
                    {coords.thread_id}
                  </div>
                </div>
              )}
              {coords.message_id && (
                <div className="rounded-lg bg-[#11161f] border border-[#232c3d] px-2.5 py-1.5 min-w-0">
                  <div className="text-[10px] text-slate-500">message_id</div>
                  <div className="text-slate-200 truncate" title={coords.message_id}>
                    {coords.message_id}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-[11px] min-w-0">
              <Link2 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span className="text-slate-400 shrink-0">permalink:</span>
              {isSafeHttpUrl(coords.permalink) ? (
                <a
                  href={coords.permalink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-sky-300 hover:text-sky-200 underline truncate"
                >
                  {coords.permalink}
                </a>
              ) : (
                <span className="font-mono text-slate-300 break-all">
                  {coords.permalink}
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="text-[11px] text-slate-500">
            未绑定外部通道不可变来源坐标（Web 直接提报）
          </div>
        )}

        {submission.triage_receipt_tag && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
              <Tag className="w-3 h-3" />
              分拣回执标签:
            </span>
            <code
              data-testid="submission-receipt-tag"
              className="px-2 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] font-mono text-[11px] text-sky-300 break-all"
            >
              {submission.triage_receipt_tag}
            </code>
          </div>
        )}

        {submission.source_links.length > 0 && (
          <div className="space-y-1 text-xs min-w-0">
            <div className="text-[11px] text-slate-400">
              聚合来源链接 (source_links · {submission.source_links.length}):
            </div>
            <div className="flex flex-col gap-1">
              {submission.source_links.map((link, idx) => (
                <div
                  key={`${link}-${idx}`}
                  className="px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] font-mono text-[11px] text-slate-300 break-all"
                >
                  {isSafeHttpUrl(link) ? (
                    <a
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sky-300 hover:underline inline-flex items-center gap-1"
                    >
                      <span>{link}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  ) : (
                    link
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {hasSignals && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-[#232c3d]/70 text-[11px]">
            {submission.error_signature && (
              <div className="rounded-lg bg-[#0b0e14] border border-[#232c3d] p-2 min-w-0">
                <div className="text-[10px] text-slate-500">error_signature</div>
                <div className="font-mono text-rose-300 break-all mt-0.5">
                  {submission.error_signature}
                </div>
              </div>
            )}
            {submission.module_area && (
              <div className="rounded-lg bg-[#0b0e14] border border-[#232c3d] p-2 min-w-0">
                <div className="text-[10px] text-slate-500">module_area</div>
                <div className="font-mono text-slate-200 break-all mt-0.5">
                  {submission.module_area}
                </div>
              </div>
            )}
            {submission.trigger_path && (
              <div className="rounded-lg bg-[#0b0e14] border border-[#232c3d] p-2 min-w-0">
                <div className="text-[10px] text-slate-500">trigger_path</div>
                <div className="font-mono text-slate-200 break-all mt-0.5">
                  {submission.trigger_path}
                </div>
              </div>
            )}
            {submission.symptom_keywords.length > 0 && (
              <div className="rounded-lg bg-[#0b0e14] border border-[#232c3d] p-2 min-w-0">
                <div className="text-[10px] text-slate-500 mb-1">symptom_keywords</div>
                <div className="flex flex-wrap gap-1">
                  {submission.symptom_keywords.map((kw) => (
                    <span
                      key={kw}
                      className="px-1.5 py-0.2 rounded bg-[#161c28] border border-[#232c3d] font-mono text-[10px] text-slate-300"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {submission.redaction_reasons && submission.redaction_reasons.length > 0 && (
          <div className="pt-1 border-t border-[#232c3d]/70 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[11px] text-slate-400">自动脱敏审计标记:</span>
            <RedactionReasonsBadges reasons={submission.redaction_reasons} />
          </div>
        )}
      </section>

      {/* 2. Multi-Dimensional Dedupe Classification Card */}
      <section
        data-testid="submission-dedupe-card"
        className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <GitCompare className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>多维查重建议分级 (4-Tier Dedupe)</span>
            </h3>
            {effectiveDedupeClass && (
              <DedupeClassificationBadge classification={effectiveDedupeClass} />
            )}
          </div>

          {isAdmin && (
            <button
              type="button"
              disabled={runningDedupe}
              data-testid="submission-run-dedupe-btn"
              onClick={() => void handleRunDedupeCheck()}
              className="inline-flex items-center gap-1.5 min-h-[36px] md:min-h-[28px] px-2.5 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#2d394f] text-[11px] font-medium text-amber-300 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <SearchCheck className={`w-3.5 h-3.5 ${runningDedupe ? 'animate-spin' : ''}`} />
              <span>{runningDedupe ? '查重中...' : '执行多维查重'}</span>
            </button>
          )}
        </div>

        {dedupeError && (
          <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-lg px-3 py-2">
            {dedupeError}
          </div>
        )}

        {dedupeResult ? (
          <div className="space-y-2.5 text-xs min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] px-3 py-2">
              <span className="text-slate-200 break-words">
                建议动作：{DEDUPE_ACTION_LABELS[dedupeResult.recommended_action]}
              </span>
              <span className="font-mono text-[10px] text-slate-500 shrink-0">
                检测于 {formatDateTime(dedupeResult.checked_at)}
              </span>
            </div>

            {dedupeResult.applied_duplicate_action && (
              <div className="rounded-lg bg-red-500/12 border border-red-500/40 px-3 py-2 text-[11px] text-red-200 space-y-1">
                <div className="font-semibold">
                  已触发高置信去重防重保护：目标{' '}
                  {dedupeResult.applied_duplicate_action.target_key ??
                    dedupeResult.applied_duplicate_action.target_id.slice(0, 8)}{' '}
                  复发计数 → {dedupeResult.applied_duplicate_action.recurrence_count}
                </div>
                {dedupeResult.applied_duplicate_action.source_link_appended && (
                  <div className="font-mono text-[10px] break-all opacity-90">
                    已追加来源：{dedupeResult.applied_duplicate_action.source_link_appended}
                  </div>
                )}
              </div>
            )}

            {dedupeResult.candidates.length > 0 ? (
              <div className="space-y-2">
                {dedupeResult.candidates.slice(0, 5).map((cand, idx) => (
                  <div
                    key={`${cand.target_type}-${cand.target_id}-${idx}`}
                    data-testid={`dedupe-candidate-${idx}`}
                    className="rounded-xl bg-[#0b0e14] border border-[#232c3d] p-3 space-y-2 min-w-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <DedupeClassificationBadge
                          classification={cand.classification}
                          compact
                        />
                        <span className="font-mono text-[11px] font-bold text-amber-300 tabular-nums">
                          匹配度 {(cand.score * 100).toFixed(1)}%
                        </span>
                        {cand.target_key ? (
                          <a
                            href={buildTaskHref(cand.target_key)}
                            onClick={(e) => {
                              if (isPlainLeftClick(e)) {
                                e.preventDefault();
                                onSelectTask(cand.target_key!);
                              }
                            }}
                            className="font-mono text-xs font-semibold text-sky-300 hover:underline inline-flex items-center gap-1"
                          >
                            {cand.target_key}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="font-mono text-[11px] text-slate-400">
                            {cand.target_type} #{cand.target_id.slice(0, 8)}
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[10px] text-slate-500">
                        {cand.status}
                      </span>
                    </div>

                    <div className="text-slate-200 font-medium break-words">
                      {cand.title}
                    </div>

                    <div className="flex flex-wrap gap-1.5 font-mono text-[10px] text-slate-400">
                      <span className="px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d]">
                        err:{(cand.matched_dimensions.error_signature * 100).toFixed(0)}%
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d]">
                        mod:{(cand.matched_dimensions.module_area * 100).toFixed(0)}%
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d]">
                        trig:{(cand.matched_dimensions.trigger_path * 100).toFixed(0)}%
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d]">
                        sym:{(cand.matched_dimensions.symptom_keywords * 100).toFixed(0)}%
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d]">
                        time:{(cand.matched_dimensions.time_proximity * 100).toFixed(0)}%
                      </span>
                    </div>

                    {cand.reasons.length > 0 && (
                      <div className="text-[11px] text-slate-400 break-words">
                        命中依据：{cand.reasons.join(' · ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-slate-500">
                时间窗口内未检索到相似历史单据或报障记录。
              </p>
            )}
          </div>
        ) : (
          <p className="text-[11px] text-slate-500">
            尚未执行多维查重；点击右上角「执行多维查重」按错误签名、模块区域、触发路径与症状词自动分级。
          </p>
        )}
      </section>

      {/* 3. Benny Double-Repro Gate State Machine & Evidence Attempts */}
      <section
        data-testid="submission-repro-gate-card"
        className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <FlaskConical className="w-3.5 h-3.5 text-violet-400 shrink-0" />
              <span>双次实证复现门禁 (repro_gate)</span>
            </h3>
            <ReproGateBadge state={submission.repro_gate} />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span
              data-testid="repro-confirmed-counter"
              className={`font-mono text-[10px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${
                confirmedReproCount >= REQUIRED_INDEPENDENT_REPRO_ATTEMPTS
                  ? 'bg-emerald-500/18 border-emerald-400/55 text-emerald-200'
                  : 'bg-[#0b0e14] border-[#232c3d] text-slate-300'
              }`}
            >
              独立复现 {confirmedReproCount} / {REQUIRED_INDEPENDENT_REPRO_ATTEMPTS}
            </span>
            {isAdmin && (
              <button
                type="button"
                disabled={updatingGate}
                data-testid="toggle-require-repro-gate-btn"
                onClick={() => void handleToggleRequireReproGate()}
                className={`min-h-[32px] md:min-h-[26px] px-2 py-0.5 rounded-lg border text-[10px] font-medium cursor-pointer whitespace-nowrap ${
                  submission.require_repro_gate
                    ? 'bg-violet-500/18 border-violet-400/55 text-violet-200'
                    : 'bg-[#0b0e14] border-[#232c3d] text-slate-400'
                }`}
              >
                {updatingGate ? (
                  <RefreshCw className="w-3 h-3 animate-spin inline" />
                ) : submission.require_repro_gate ? (
                  '强制门禁: 开'
                ) : (
                  '强制门禁: 关'
                )}
              </button>
            )}
          </div>
        </div>

        {gateError && (
          <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-lg px-3 py-2">
            {gateError}
          </div>
        )}

        {/* 7-state Repro Gate State Machine Strip */}
        <div
          data-testid="repro-gate-state-machine"
          className="flex flex-wrap items-center gap-1.5"
        >
          {REPRO_GATE_STATES.map((st) => {
            const meta = REPRO_GATE_META[st];
            const active = submission.repro_gate === st;
            return (
              <span
                key={st}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono whitespace-nowrap ${
                  active
                    ? `${meta.bg} ${meta.text} ${meta.border} font-semibold ring-1 ring-current/30`
                    : 'bg-[#0b0e14] border-[#232c3d]/70 text-slate-500 opacity-65'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    active ? meta.dot : 'bg-slate-600'
                  }`}
                />
                {meta.shortLabel}
              </span>
            );
          })}
        </div>

        {(submission.candidate_fix_ref || submission.external_owner) && (
          <div className="flex flex-wrap gap-2 text-[11px]">
            {submission.candidate_fix_ref && (
              <span className="px-2.5 py-1 rounded-lg bg-violet-500/12 border border-violet-500/35 font-mono text-violet-200 break-all">
                candidate_fix_ref: {submission.candidate_fix_ref}
              </span>
            )}
            {submission.external_owner && (
              <span className="px-2.5 py-1 rounded-lg bg-cyan-500/12 border border-cyan-500/35 font-mono text-cyan-200 break-all">
                external_owner: {submission.external_owner}
              </span>
            )}
          </div>
        )}

        {submission.verify_fix_result && (
          <div className="rounded-xl bg-violet-500/10 border border-violet-500/35 p-3 text-xs space-y-1.5">
            <div className="font-semibold text-violet-200 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-violet-300" />
              <span>既有修复验证结果 (verify_fix_result)</span>
            </div>
            <div className="flex flex-wrap gap-2 font-mono text-[11px] text-slate-200">
              <span>ref: {submission.verify_fix_result.candidate_fix_ref}</span>
              <span>
                基线复现: {submission.verify_fix_result.baseline_reproduced ? '是' : '否'}
              </span>
              <span>
                修复已验证: {submission.verify_fix_result.fix_verified ? '通过' : '未通过'}
              </span>
            </div>
            {submission.verify_fix_result.notes && (
              <p className="text-[11px] text-slate-300 break-words">
                {submission.verify_fix_result.notes}
              </p>
            )}
          </div>
        )}

        {/* Repro Attempts List */}
        {submission.repro_attempts.length === 0 ? (
          <p className="text-[11px] text-slate-500">
            尚无独立复现记录（repro_attempts 为空；开启强制门禁时需至少 2 次独立会话且不同证据的确认复现方可转单）。
          </p>
        ) : (
          <div className="space-y-2.5">
            {submission.repro_attempts.map((attempt) => (
              <div
                key={attempt.attempt_no}
                data-testid={`repro-attempt-card-${attempt.attempt_no}`}
                className={`rounded-xl border p-3 space-y-2 text-xs min-w-0 ${
                  attempt.reproduced
                    ? 'bg-emerald-500/[0.06] border-emerald-500/35'
                    : 'bg-[#0b0e14] border-[#232c3d]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-bold text-slate-100">
                      Repro #{attempt.attempt_no}
                    </span>
                    {attempt.run_label && (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-300">
                        {attempt.run_label}
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        attempt.reproduced
                          ? 'bg-emerald-500/18 border-emerald-400/50 text-emerald-200'
                          : 'bg-amber-500/15 border-amber-400/45 text-amber-200'
                      }`}
                    >
                      {attempt.reproduced ? (
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                      ) : (
                        <XCircle className="w-3 h-3 shrink-0" />
                      )}
                      {attempt.reproduced ? '已稳定复现' : '未复现'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-400">
                    {attempt.independent_session_id && (
                      <span>sess: {attempt.independent_session_id}</span>
                    )}
                    <span>{attempt.recorded_by}</span>
                    <span>{formatDateTime(attempt.recorded_at)}</span>
                  </div>
                </div>

                <div className="text-[11px] text-slate-300 break-words">
                  <span className="text-slate-500">环境: </span>
                  <span className="font-mono">{attempt.environment}</span>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] text-slate-500">复现步骤 (steps):</div>
                  <ol className="list-decimal list-inside space-y-0.5 text-[11px] text-slate-200 break-words">
                    {attempt.steps.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ol>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg bg-[#0b0e14] border border-[#232c3d] p-2 min-w-0">
                    <div className="text-[10px] text-slate-500">期望行为 (expected)</div>
                    <div className="text-slate-200 break-words mt-0.5">
                      {attempt.expected}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0b0e14] border border-rose-500/30 p-2 min-w-0">
                    <div className="text-[10px] text-rose-300">实际观察 (observed)</div>
                    <div className="text-rose-100 break-words mt-0.5">
                      {attempt.observed}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg bg-[#0b0e14] border border-[#232c3d] p-2 min-w-0">
                    <div className="text-[10px] text-amber-300">
                      分歧点 (divergence_point)
                    </div>
                    <div className="text-slate-200 break-words mt-0.5">
                      {attempt.divergence_point}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0b0e14] border border-[#232c3d] p-2 min-w-0">
                    <div className="text-[10px] text-cyan-300">
                      状态交叉核对 (state_cross_check)
                    </div>
                    <div className="text-slate-200 break-words mt-0.5">
                      {attempt.state_cross_check}
                    </div>
                  </div>
                </div>

                {/* Repro Evidence Attachments / Refs */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[10px] text-slate-500 inline-flex items-center gap-1">
                    <Paperclip className="w-3 h-3" />
                    复现证据:
                  </span>
                  {attempt.evidence_refs.map((ref, idx) => {
                    const matchedAtt = matchAttachment(ref);
                    if (matchedAtt) {
                      const isImg = matchedAtt.mime_type.startsWith('image/');
                      return isImg ? (
                        <button
                          key={`${ref}-${idx}`}
                          type="button"
                          onClick={() => onPreviewAttachment(matchedAtt)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 font-mono text-[10px] text-emerald-200 cursor-pointer"
                        >
                          <Paperclip className="w-2.5 h-2.5" />
                          {matchedAtt.filename}
                        </button>
                      ) : (
                        <a
                          key={`${ref}-${idx}`}
                          href={matchedAtt.download_url}
                          download={matchedAtt.filename}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 font-mono text-[10px] text-sky-200"
                        >
                          <Paperclip className="w-2.5 h-2.5" />
                          {matchedAtt.filename}
                        </a>
                      );
                    }
                    if (isSafeHttpUrl(ref)) {
                      return (
                        <a
                          key={`${ref}-${idx}`}
                          href={ref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/12 border border-sky-500/35 font-mono text-[10px] text-sky-300 hover:underline break-all"
                        >
                          {ref}
                          <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                        </a>
                      );
                    }
                    return (
                      <span
                        key={`${ref}-${idx}`}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#161c28] border border-[#232c3d] font-mono text-[10px] text-slate-200 break-all"
                      >
                        {ref}
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 4. Atomic Compensation Rollback Entry & History */}
      <section
        data-testid="submission-compensation-card"
        className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <RotateCcw className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>原子补偿回滚 (Atomic Compensation)</span>
          </h3>

          {isAdmin && submission.status !== 'withdrawn' && (
            <button
              type="button"
              data-testid="submission-compensate-trigger-btn"
              onClick={() => {
                setShowCompensateForm((prev) => !prev);
                setCompError(null);
              }}
              className="inline-flex items-center gap-1.5 min-h-[36px] md:min-h-[28px] px-3 py-1 rounded-lg bg-rose-500/14 hover:bg-rose-500/24 border border-rose-500/45 text-[11px] font-semibold text-rose-200 cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3 shrink-0" />
              <span>{showCompensateForm ? '收起回滚表单' : '触发补偿回滚'}</span>
            </button>
          )}
        </div>

        <p className="text-[11px] text-slate-400 leading-relaxed">
          当下游客服/群回执发送失败时，可原子取消本问题已关联的新建 Ticket、解除关联并回退收件箱状态，避免留下幽灵孤儿单。
        </p>

        {isAdmin && showCompensateForm && (
          <form
            data-testid="submission-compensate-form"
            onSubmit={handleCompensateSubmit}
            className="rounded-xl bg-[#0b0e14] border border-rose-500/45 p-3.5 space-y-3"
          >
            <div className="flex items-start gap-2 text-xs text-rose-200">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-semibold">
                  高风险操作：将取消关联 Ticket ({submission.linked_task_keys.join(', ') || '无'}) 并回退收件箱状态
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor="comp-reason-input"
                className="block text-[11px] text-slate-400 mb-1"
              >
                补偿回滚原因 (reason) <span className="text-rose-400">*</span>
              </label>
              <input
                id="comp-reason-input"
                data-testid="comp-reason-input"
                value={compReason}
                onChange={(e) => setCompReason(e.target.value)}
                placeholder="如：飞书回执发送 502 超时，回滚刚创建的孤儿 Ticket"
                className="w-full min-h-[44px] md:min-h-[34px] px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-rose-500/70"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="comp-channel-error"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  通道错误详情 (channel_error，可选)
                </label>
                <input
                  id="comp-channel-error"
                  data-testid="comp-channel-error-input"
                  value={compChannelError}
                  onChange={(e) => setCompChannelError(e.target.value)}
                  placeholder="如：HTTP 502 Bad Gateway from feishu webhook"
                  className="w-full min-h-[44px] md:min-h-[34px] px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-rose-500/70"
                />
              </div>

              <div>
                <label
                  htmlFor="comp-rollback-status"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  回退目标状态 (rollback_status)
                </label>
                <select
                  id="comp-rollback-status"
                  value={compRollbackStatus}
                  onChange={(e) =>
                    setCompRollbackStatus(
                      e.target.value as 'pending_review' | 'in_review',
                    )
                  }
                  className="w-full min-h-[44px] md:min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs text-slate-100"
                >
                  <option value="pending_review">pending_review (待审核)</option>
                  <option value="in_review">in_review (审核中)</option>
                </select>
              </div>
            </div>

            {compError && (
              <div className="text-xs text-red-300 bg-red-500/12 border border-red-500/35 rounded-lg px-3 py-2">
                {compError}
              </div>
            )}

            <div className="flex flex-col sm:flex-row justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCompensateForm(false)}
                className="min-h-[44px] md:min-h-[34px] px-3.5 py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={compensating}
                data-testid="submission-compensate-confirm-btn"
                className="min-h-[44px] md:min-h-[34px] px-4 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-white font-bold text-xs cursor-pointer"
              >
                {compensating ? '回滚中...' : '确认原子补偿回滚'}
              </button>
            </div>
          </form>
        )}

        {submission.compensation_history.length > 0 && (
          <div className="space-y-2 pt-1">
            <div className="text-[11px] font-medium text-slate-400 flex items-center gap-1">
              <History className="w-3 h-3" />
              <span>历史补偿记录 ({submission.compensation_history.length})</span>
            </div>
            {submission.compensation_history.map((rec, idx) => (
              <div
                key={`${rec.compensated_at}-${idx}`}
                data-testid={`compensation-record-${idx}`}
                className="rounded-lg bg-[#0b0e14] border border-[#232c3d] p-2.5 text-[11px] space-y-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-slate-400">
                  <span>
                    {rec.from_status} → {rec.to_status} · by {rec.compensated_by}
                  </span>
                  <span>{formatDateTime(rec.compensated_at)}</span>
                </div>
                <div className="text-slate-200 break-words">原因：{rec.reason}</div>
                {rec.channel_error && (
                  <div className="font-mono text-[10px] text-rose-300 break-all">
                    channel_error: {rec.channel_error}
                  </div>
                )}
                {rec.canceled_task_keys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 text-[10px]">
                    <span className="text-slate-500">已取消单号:</span>
                    {rec.canceled_task_keys.map((k) => (
                      <span
                        key={k}
                        className="px-1.5 py-0.2 rounded bg-rose-500/15 border border-rose-500/35 font-mono text-rose-200"
                      >
                        {k}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
