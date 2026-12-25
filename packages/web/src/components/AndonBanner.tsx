import { useState, useEffect, type FormEvent } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ShieldAlert,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import {
  ANDON_REASON_MAX_LENGTH,
  type AndonScope,
  type AndonStatusDTO,
  type ProjectDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { formatDateTime, formatRelativeTime } from '../utils';

interface AndonBannerProps {
  andon: AndonStatusDTO | null;
  project: ProjectDTO | null;
  isAdmin: boolean;
  workbench: 'product' | 'test_hub';
  onStatusChanged: (next: AndonStatusDTO) => void;
}

export function AndonBanner({
  andon,
  project,
  isAdmin,
  workbench,
  onStatusChanged,
}: AndonBannerProps) {
  // Raise modal state
  const [showRaiseModal, setShowRaiseModal] = useState(false);
  const [raiseScope, setRaiseScope] = useState<AndonScope>(project ? 'project' : 'global');
  const [raiseReason, setRaiseReason] = useState('');
  const [raising, setRaising] = useState(false);
  const [raiseError, setRaiseError] = useState<string | null>(null);

  // Two-step clear confirm state
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [clearScope, setClearScope] = useState<AndonScope>('project');
  const [clearNote, setClearNote] = useState('');
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const [toast, setToast] = useState<string | null>(null);

  const globalActive = Boolean(andon?.global?.active);
  const projectActive = Boolean(andon?.project?.active);
  const isActive = Boolean(andon?.active);

  useEffect(() => {
    if (!showRaiseModal) return;
    setRaiseScope(project ? 'project' : 'global');
    setRaiseError(null);
  }, [showRaiseModal, project]);

  useEffect(() => {
    if (!showClearConfirm) return;
    setClearScope(globalActive ? 'global' : 'project');
    setClearError(null);
  }, [showClearConfirm, globalActive]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // If Andon is inactive and user is not admin, keep workspace uncluttered
  if (!isActive && !isAdmin) {
    return null;
  }

  async function handleRaiseSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = raiseReason.trim();
    if (!trimmed) {
      setRaiseError('必须填写止损原因（reason 不能为空）');
      return;
    }
    if (raiseScope === 'project' && !project) {
      setRaiseError('当前未选中项目，请选择全局止损 (global)');
      return;
    }
    setRaising(true);
    setRaiseError(null);
    try {
      const next = await api.andon.raise(
        raiseScope === 'project' && project
          ? { scope: 'project', project_id: project.id, reason: trimmed }
          : { scope: 'global', reason: trimmed },
      );
      setShowRaiseModal(false);
      setRaiseReason('');
      setToast(
        raiseScope === 'global'
          ? '已拉响全局 Andon 止损绳，所有新领单已暂停'
          : `已拉响项目 ${project?.name ?? ''} Andon 止损绳`,
      );
      onStatusChanged(next);
    } catch (err) {
      setRaiseError(err instanceof ApiError ? err.message : '拉闸失败');
    } finally {
      setRaising(false);
    }
  }

  async function handleClearConfirm() {
    if (clearScope === 'project' && !project) {
      setClearError('缺少项目上下文，无法解除项目级止损');
      return;
    }
    setClearing(true);
    setClearError(null);
    try {
      const next = await api.andon.clear(
        clearScope === 'project' && project
          ? {
              scope: 'project',
              project_id: project.id,
              note: clearNote.trim() || undefined,
            }
          : {
              scope: 'global',
              note: clearNote.trim() || undefined,
            },
      );
      setShowClearConfirm(false);
      setClearNote('');
      setToast(
        clearScope === 'global'
          ? '已解除全局 Andon 止损绳，恢复新任务领单'
          : `已解除项目 ${project?.name ?? ''} Andon 止损绳`,
      );
      onStatusChanged(next);
    } catch (err) {
      setClearError(err instanceof ApiError ? err.message : '解除止损失败');
    } finally {
      setClearing(false);
    }
  }

  return (
    <div
      data-testid="andon-banner-wrapper"
      data-workbench={workbench}
      data-andon-active={isActive ? 'true' : 'false'}
      className="mb-4 space-y-2 min-w-0"
    >
      {toast && (
        <div
          data-testid="andon-toast"
          className="px-3.5 py-2 rounded-xl bg-emerald-500/12 border border-emerald-500/35 text-xs text-emerald-200 flex items-center justify-between gap-2"
        >
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
            <span className="break-words">{toast}</span>
          </span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer shrink-0"
            aria-label="关闭提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {isActive && andon ? (
        <section
          role="alert"
          data-testid="andon-banner"
          data-andon-scope={andon.scope ?? 'global'}
          className="rounded-2xl border border-red-500/65 bg-gradient-to-r from-red-950/75 via-red-900/35 to-[#161118] px-3.5 sm:px-4 py-3 sm:py-3.5 shadow-lg shadow-red-950/35 space-y-2.5 min-w-0"
        >
          <div className="flex flex-col md:flex-row md:items-start justify-between gap-3 min-w-0">
            <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
              <div className="w-9 h-9 rounded-xl bg-red-500/22 border border-red-400/60 flex items-center justify-center shrink-0 mt-0.5">
                <AlertOctagon className="w-5 h-5 text-red-300 animate-pulse-soft" />
              </div>

              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <span className="text-xs sm:text-sm font-bold text-red-100 tracking-wide">
                    ANDON 止损绳已拉响 · 新领单暂停
                  </span>
                  <span
                    data-testid="andon-scope-badge"
                    className="inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[10px] font-bold uppercase bg-red-500/30 border border-red-400/65 text-red-100 whitespace-nowrap"
                  >
                    {andon.scope === 'global'
                      ? 'scope: global (全局)'
                      : `scope: project (${andon.project_id ?? project?.id ?? '-'})`}
                  </span>
                  {globalActive && projectActive && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[10px] font-semibold bg-amber-500/20 border border-amber-400/50 text-amber-200 whitespace-nowrap">
                      同时存在全局 + 项目级止损
                    </span>
                  )}
                </div>

                <p
                  data-testid="andon-reason-text"
                  className="text-xs sm:text-sm font-medium text-red-50 leading-relaxed break-words"
                >
                  {andon.reason || '未填写原因'}
                </p>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-red-200/80">
                  <span
                    data-testid="andon-raised-by"
                    className="inline-flex items-center gap-1"
                  >
                    <User className="w-3 h-3 text-red-300 shrink-0" />
                    <span>拉闸人:</span>
                    <strong className="font-mono text-red-100">
                      {andon.raised_by || 'unknown'}
                    </strong>
                  </span>
                  <span
                    data-testid="andon-raised-at"
                    className="inline-flex items-center gap-1 font-mono"
                  >
                    <Clock className="w-3 h-3 text-red-300 shrink-0" />
                    <span>{formatDateTime(andon.raised_at)}</span>
                    <span className="opacity-75">({formatRelativeTime(andon.raised_at)})</span>
                  </span>
                  {andon.source_run_id && (
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-red-950/70 border border-red-500/40 text-red-200">
                      run: {andon.source_run_id.slice(0, 8)}
                    </span>
                  )}
                  <span className="text-[10px] text-red-200/70">
                    claim_task / claim_next_test_case 返回 409 ANDON_ACTIVE；在跑任务可正常收尾
                  </span>
                </div>
              </div>
            </div>

            {isAdmin && (
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="andon-raise-trigger-btn"
                  onClick={() => {
                    setShowClearConfirm(false);
                    setShowRaiseModal(true);
                  }}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-[34px] px-3 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-400/55 text-xs font-semibold text-red-100 cursor-pointer whitespace-nowrap"
                >
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                  <span>调整/加拉止损</span>
                </button>
                <button
                  type="button"
                  data-testid="andon-clear-trigger-btn"
                  onClick={() => setShowClearConfirm((prev) => !prev)}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-[34px] px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>解除止损绳</span>
                </button>
              </div>
            )}
          </div>

          {/* Two-step clear confirmation panel */}
          {isAdmin && showClearConfirm && (
            <div
              data-testid="andon-clear-confirm-panel"
              className="rounded-xl bg-[#0b0e14]/90 border border-amber-400/55 p-3 sm:p-3.5 space-y-3"
            >
              <div className="flex items-start gap-2 text-xs text-amber-100">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="font-semibold">
                    二次确认：解除 Andon 止损绳将立即恢复自动领单派发
                  </div>
                  <p className="text-[11px] text-amber-200/80 mt-0.5">
                    请确认引发停线的根因已定位或隔离，解除后 Worker 与 Test Runner 将恢复认领新任务。
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {globalActive && projectActive && project ? (
                  <div>
                    <label
                      htmlFor="andon-clear-scope"
                      className="block text-[11px] text-slate-400 mb-1"
                    >
                      选择要解除的止损范围
                    </label>
                    <select
                      id="andon-clear-scope"
                      value={clearScope}
                      onChange={(e) => setClearScope(e.target.value as AndonScope)}
                      className="w-full min-h-[44px] md:min-h-[36px] px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs text-slate-100"
                    >
                      <option value="global">全局止损 (global)</option>
                      <option value="project">当前项目 ({project.id})</option>
                    </select>
                  </div>
                ) : (
                  <div className="flex items-center text-[11px] font-mono text-slate-300 bg-[#11161f] border border-[#232c3d] rounded-lg px-3 py-2">
                    解除目标：{clearScope === 'global' ? 'global (全局)' : `project (${project?.id ?? andon.project_id})`}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="andon-clear-note"
                    className="block text-[11px] text-slate-400 mb-1"
                  >
                    解除备注（可选）
                  </label>
                  <input
                    id="andon-clear-note"
                    data-testid="andon-clear-note-input"
                    value={clearNote}
                    onChange={(e) => setClearNote(e.target.value)}
                    placeholder="如：问题已修复并验证通过，恢复派单"
                    className="w-full min-h-[44px] md:min-h-[36px] px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500/70"
                  />
                </div>
              </div>

              {clearError && (
                <div className="text-xs text-red-300 bg-red-500/12 border border-red-500/35 rounded-lg px-3 py-2">
                  {clearError}
                </div>
              )}

              <div className="flex flex-col sm:flex-row justify-end gap-2">
                <button
                  type="button"
                  data-testid="andon-clear-cancel-btn"
                  onClick={() => setShowClearConfirm(false)}
                  className="min-h-[44px] md:min-h-[34px] px-3.5 py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={clearing}
                  data-testid="andon-clear-confirm-btn"
                  onClick={() => void handleClearConfirm()}
                  className="min-h-[44px] md:min-h-[34px] px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs cursor-pointer"
                >
                  {clearing ? '解除中...' : '确认解除止损并恢复派单'}
                </button>
              </div>
            </div>
          )}
        </section>
      ) : (
        /* Admin compact Andon ready strip when inactive */
        <section
          data-testid="andon-control-bar"
          className={`rounded-xl border px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs min-w-0 ${
            workbench === 'test_hub'
              ? 'bg-[#11161f]/90 border-violet-500/25'
              : 'bg-[#11161f]/90 border-[#232c3d]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
            <span className="text-slate-300 font-medium truncate">
              Andon 止损绳就绪
            </span>
            <span className="hidden sm:inline text-[11px] text-slate-500 truncate">
              {andon?.cleared_at
                ? `上次解除：${andon.cleared_by ?? 'admin'} · ${formatRelativeTime(andon.cleared_at)}`
                : '当前允许正常派单与跑测领单'}
            </span>
          </div>

          <button
            type="button"
            data-testid="andon-raise-trigger-btn"
            onClick={() => setShowRaiseModal(true)}
            className="inline-flex items-center gap-1.5 min-h-[36px] md:min-h-[28px] px-3 py-1 rounded-lg bg-red-500/12 hover:bg-red-500/22 border border-red-500/40 text-xs font-semibold text-red-300 cursor-pointer whitespace-nowrap shrink-0"
          >
            <AlertOctagon className="w-3.5 h-3.5 shrink-0" />
            <span>一键拉闸 (Andon)</span>
          </button>
        </section>
      )}

      {/* Raise Andon Modal (required reason) */}
      {isAdmin && showRaiseModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/70 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowRaiseModal(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="andon-raise-modal-title"
            data-testid="andon-raise-modal"
            className="w-full max-w-lg rounded-2xl bg-[#11161f] border border-red-500/50 shadow-2xl overflow-hidden"
          >
            <div className="px-4 sm:px-5 py-3.5 bg-red-950/50 border-b border-red-500/35 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <AlertOctagon className="w-4 h-4 text-red-400 shrink-0" />
                <h2
                  id="andon-raise-modal-title"
                  className="text-sm font-bold text-red-100 truncate"
                >
                  拉响 Andon 止损绳（紧急停线）
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowRaiseModal(false)}
                className="inline-flex items-center justify-center min-h-[36px] min-w-[36px] rounded-lg text-slate-400 hover:text-slate-100 cursor-pointer"
                aria-label="关闭弹窗"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRaiseSubmit} className="p-4 sm:p-5 space-y-4">
              <p className="text-xs text-slate-300 leading-relaxed">
                拉闸后，新的 <code className="font-mono text-red-300">claim_task</code> 与{' '}
                <code className="font-mono text-red-300">claim_next_test_case</code>{' '}
                将被拦截（返回 <code className="font-mono text-red-300">409 ANDON_ACTIVE</code>
                ），正在运行中的 Worker 可继续完成并交卷。
              </p>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  止损作用域 (scope)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!project}
                    data-testid="andon-scope-option-project"
                    onClick={() => setRaiseScope('project')}
                    className={`min-h-[44px] px-3 py-2 rounded-xl border text-left text-xs cursor-pointer disabled:opacity-40 ${
                      raiseScope === 'project'
                        ? 'bg-red-500/18 border-red-400/70 text-red-100 font-semibold'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <div>当前项目 (project)</div>
                    <div className="font-mono text-[10px] opacity-80 truncate">
                      {project ? `${project.name} (${project.id})` : '无可用项目'}
                    </div>
                  </button>
                  <button
                    type="button"
                    data-testid="andon-scope-option-global"
                    onClick={() => setRaiseScope('global')}
                    className={`min-h-[44px] px-3 py-2 rounded-xl border text-left text-xs cursor-pointer ${
                      raiseScope === 'global'
                        ? 'bg-red-500/18 border-red-400/70 text-red-100 font-semibold'
                        : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <div>全局止损 (global)</div>
                    <div className="font-mono text-[10px] opacity-80">
                      覆盖全部项目与双工作台
                    </div>
                  </button>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="andon-reason-input"
                    className="text-xs font-medium text-slate-300"
                  >
                    止损原因 (reason) <span className="text-red-400">*</span>
                  </label>
                  <span className="font-mono text-[10px] text-slate-500">
                    {raiseReason.trim().length}/{ANDON_REASON_MAX_LENGTH}
                  </span>
                </div>
                <textarea
                  id="andon-reason-input"
                  data-testid="andon-reason-input"
                  rows={3}
                  value={raiseReason}
                  onChange={(e) => setRaiseReason(e.target.value)}
                  placeholder="必填：描述触发紧急停线的异常现象、影响面或止血措施（超过 500 字将自动截断）..."
                  className="w-full px-3 py-2 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-red-500/70"
                />
              </div>

              {raiseError && (
                <div
                  role="alert"
                  data-testid="andon-raise-error"
                  className="text-xs text-red-300 bg-red-500/12 border border-red-500/35 rounded-lg px-3 py-2"
                >
                  {raiseError}
                </div>
              )}

              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowRaiseModal(false)}
                  className="min-h-[44px] md:min-h-[36px] px-4 py-2 rounded-xl bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={raising}
                  data-testid="andon-raise-submit-btn"
                  className="min-h-[44px] md:min-h-[36px] px-4 py-2 rounded-xl bg-red-500 hover:bg-red-400 disabled:opacity-50 text-white font-bold text-xs cursor-pointer"
                >
                  {raising ? '拉闸中...' : '确认拉闸停线'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
