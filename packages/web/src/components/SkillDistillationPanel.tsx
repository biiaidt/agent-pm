import { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCode2,
  FolderGit2,
  Globe2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wand2,
  XCircle,
} from 'lucide-react';
import type {
  ProjectDTO,
  SkillDistillationCandidateCountsDTO,
  SkillDistillationCandidateDTO,
  SkillDistillationSignalType,
  SkillDistillationStatus,
  TaskDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import { formatRelativeTime } from '../utils';

interface SkillDistillationPanelProps {
  project: ProjectDTO;
  isAdmin: boolean;
  candidates: SkillDistillationCandidateDTO[];
  counts: SkillDistillationCandidateCountsDTO;
  statusFilter: string;
  onStatusFilterChange: (nextStatus: string) => void;
  loading: boolean;
  onRefresh: () => void;
  onSelectTask: (taskKey: string) => void;
  onMutated?: () => void;
  onBackToKnowledgeList?: () => void;
}

const STATUS_TABS: Array<{ value: string; label: string }> = [
  { value: 'pending', label: '待处理' },
  { value: 'approved', label: '已建单' },
  { value: 'ignored', label: '已忽略' },
  { value: 'rejected', label: '已驳回' },
  { value: 'all', label: '全部' },
];

const SIGNAL_META: Record<
  SkillDistillationSignalType,
  { label: string; badgeClass: string }
> = {
  repeated_script: {
    label: '重复脚本',
    badgeClass: 'bg-sky-500/15 border-sky-400/40 text-sky-200',
  },
  repeated_command: {
    label: '重复命令/踩坑',
    badgeClass: 'bg-amber-500/15 border-amber-400/40 text-amber-200',
  },
  worker_proposal: {
    label: 'Worker 提案',
    badgeClass: 'bg-indigo-500/15 border-indigo-400/40 text-indigo-200',
  },
};

const STATUS_META: Record<
  SkillDistillationStatus,
  { label: string; badgeClass: string }
> = {
  pending: {
    label: '待处理',
    badgeClass: 'bg-amber-500/15 border-amber-400/40 text-amber-200',
  },
  approved: {
    label: '已建单',
    badgeClass: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200',
  },
  ignored: {
    label: '已忽略 · 冷却中',
    badgeClass: 'bg-slate-500/15 border-slate-500/40 text-slate-300',
  },
  rejected: {
    label: '已驳回 · 冷却中',
    badgeClass: 'bg-rose-500/15 border-rose-500/40 text-rose-200',
  },
};

function formatCooldownDate(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

export function SkillDistillationPanel({
  project,
  isAdmin,
  candidates,
  counts,
  statusFilter,
  onStatusFilterChange,
  loading,
  onRefresh,
  onSelectTask,
  onMutated,
  onBackToKnowledgeList,
}: SkillDistillationPanelProps) {
  const [scanning, setScanning] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [actionBanner, setActionBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
    linkedTaskKey?: string | null;
  } | null>(null);

  async function handleScanNow() {
    if (!isAdmin || scanning) return;
    setScanning(true);
    setActionBanner(null);
    try {
      const res = await api.knowledge.skillDistillation.scan(project.id, {
        dry_run: false,
      });
      setActionBanner({
        type: 'success',
        text: `0-Token 嗅探完成（耗时 ${res.elapsed_ms}ms，扫描 ${res.scanned_tasks_count} 单 / ${res.scanned_proposals_count} 提案）：新增 ${res.created_count} 条，更新 ${res.updated_count} 条，冷却跳过 ${res.suppressed_count} 条。`,
      });
      onRefresh();
      onMutated?.();
    } catch (err) {
      setActionBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : '执行 0-Token 嗅探失败',
      });
    } finally {
      setScanning(false);
    }
  }

  async function handleApprove(candidate: SkillDistillationCandidateDTO) {
    if (!isAdmin || busyId) return;
    setBusyId(candidate.id);
    setActionBanner(null);
    try {
      const res: { candidate: SkillDistillationCandidateDTO; created_task: TaskDTO | null } =
        await api.knowledge.skillDistillation.review(project.id, candidate.id, {
          decision: 'approve',
        });
      const taskKey = res.created_task?.key ?? res.candidate.linked_task_key;
      setActionBanner({
        type: 'success',
        text: taskKey
          ? `已批准并原子创建项目级 Skill 提炼优化单 ${taskKey}（已内置 <=200行薄 Skill 与参数化积木硬验收红线）`
          : '已批准 Skill 提炼候选',
        linkedTaskKey: taskKey,
      });
      onRefresh();
      onMutated?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const details = err.details as Record<string, unknown> | undefined;
        const existingKey =
          typeof details?.linked_task_key === 'string' ? details.linked_task_key : null;
        setActionBanner({
          type: 'warning',
          text: existingKey
            ? `防重保护 (409 Conflict)：该候选已建单关联至 ${existingKey}，绝不重复创建优化单。`
            : `防重保护 (409 Conflict)：${err.message}`,
          linkedTaskKey: existingKey,
        });
        onRefresh();
      } else {
        setActionBanner({
          type: 'error',
          text: err instanceof ApiError ? err.message : '批准建单失败',
        });
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleDismiss(
    candidate: SkillDistillationCandidateDTO,
    decision: 'ignore' | 'reject',
    note?: string,
  ) {
    if (!isAdmin || busyId) return;
    setBusyId(candidate.id);
    setActionBanner(null);
    try {
      const res = await api.knowledge.skillDistillation.review(project.id, candidate.id, {
        decision,
        review_note: note?.trim() || undefined,
        cooldown_days: 14,
      });
      setRejectingId(null);
      setRejectNote('');
      setActionBanner({
        type: 'success',
        text:
          decision === 'ignore'
            ? `已忽略候选（进入 14 天冷却窗口，至 ${formatCooldownDate(res.candidate.cooldown_until)} 不再重复提醒）`
            : `已驳回候选（进入 14 天冷却窗口，至 ${formatCooldownDate(res.candidate.cooldown_until)}）`,
      });
      onRefresh();
      onMutated?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setActionBanner({
          type: 'warning',
          text: `状态冲突 (409)：${err.message}`,
        });
        onRefresh();
      } else {
        setActionBanner({
          type: 'error',
          text: err instanceof ApiError ? err.message : '操作失败',
        });
      }
    } finally {
      setBusyId(null);
    }
  }

  function getTabCount(tab: string): number {
    if (tab === 'pending') return counts.pending;
    if (tab === 'approved') return counts.approved;
    if (tab === 'ignored') return counts.ignored;
    if (tab === 'rejected') return counts.rejected;
    return counts.pending + counts.approved + counts.ignored + counts.rejected;
  }

  return (
    <div data-testid="kb-skill-distillation-panel" className="space-y-4 min-w-0 max-w-full">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-[#232c3d]">
        <div className="flex items-center gap-2 min-w-0">
          {onBackToKnowledgeList && (
            <button
              type="button"
              data-testid="skill-distill-mobile-back-btn"
              onClick={onBackToKnowledgeList}
              className="lg:hidden inline-flex items-center justify-center min-h-[44px] px-2.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-200 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              返回列表
            </button>
          )}
          <Wand2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              Skill 提炼候选（0-Token 自动嗅探）
            </h3>
            <p className="text-[11px] text-slate-400 truncate">
              默认锁定项目级薄 Skill（≤200 行）+ 仓库参数化 CLI 积木，合并优先，严禁污染全局目录
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isAdmin && (
            <button
              type="button"
              data-testid="skill-distill-scan-btn"
              disabled={scanning}
              onClick={() => void handleScanNow()}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#2d394f] text-xs font-medium text-emerald-300 cursor-pointer disabled:opacity-50"
            >
              {scanning ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              立即嗅探
            </button>
          )}
        </div>
      </div>

      {/* Status Filter Pills */}
      <div
        role="group"
        aria-label="Skill 候选状态筛选"
        className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#0b0e14] border border-[#232c3d]"
      >
        {STATUS_TABS.map((tab) => {
          const active = statusFilter === tab.value;
          const cnt = getTabCount(tab.value);
          return (
            <button
              key={tab.value}
              type="button"
              data-testid={`skill-distill-filter-${tab.value}`}
              onClick={() => onStatusFilterChange(tab.value)}
              className={`min-h-[40px] md:min-h-0 inline-flex items-center gap-1.5 px-3 md:px-2.5 py-1.5 md:py-1 rounded-lg text-xs md:text-[11px] font-medium cursor-pointer border ${
                active
                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/45'
                  : 'text-slate-400 hover:text-slate-200 border-transparent'
              }`}
            >
              <span>{tab.label}</span>
              <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-[#161c28] text-slate-300 tabular-nums">
                {cnt}
              </span>
            </button>
          );
        })}
      </div>

      {/* Action Feedback Banner */}
      {actionBanner && (
        <div
          data-testid="skill-distill-action-msg"
          className={`px-3.5 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
            actionBanner.type === 'success'
              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
              : actionBanner.type === 'warning'
                ? 'bg-amber-500/12 border-amber-500/40 text-amber-200'
                : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
          }`}
        >
          <span className="inline-flex items-center gap-2 min-w-0 break-words">
            {actionBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{actionBanner.text}</span>
          </span>
          {actionBanner.linkedTaskKey && (
            <a
              href={buildTaskHref(actionBanner.linkedTaskKey)}
              data-testid="skill-distill-banner-task-link"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onSelectTask(actionBanner.linkedTaskKey!);
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 font-mono text-[11px] font-semibold text-emerald-100 shrink-0"
            >
              <ExternalLink className="w-3 h-3" />
              查看 {actionBanner.linkedTaskKey}
            </a>
          )}
        </div>
      )}

      {/* Candidate List */}
      {loading ? (
        <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
          加载 Skill 提炼候选...
        </div>
      ) : candidates.length === 0 ? (
        <div
          data-testid="skill-distill-empty"
          className="py-12 px-4 rounded-xl bg-[#0b0e14] border border-dashed border-[#232c3d] text-center space-y-2"
        >
          <Sparkles className="w-6 h-6 text-slate-600 mx-auto" />
          <p className="text-xs text-slate-400">
            {statusFilter === 'pending'
              ? '当前没有待处理的 Skill 提炼候选（连续 >=2 单出现重复脚本或同类命令时会自动嗅探生成）'
              : '该状态下暂无 Skill 提炼候选'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {candidates.map((cand) => {
            const sigMeta = SIGNAL_META[cand.signal_type] ?? SIGNAL_META.repeated_script;
            const stMeta = STATUS_META[cand.status] ?? STATUS_META.pending;
            const isGlobal = cand.recommended_scope === 'global_candidate';
            const isBusy = busyId === cand.id;
            const showRejectBox = rejectingId === cand.id;

            return (
              <div
                key={cand.id}
                data-testid={`skill-candidate-card-${cand.id}`}
                data-pattern-key={cand.pattern_key}
                data-status={cand.status}
                className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-3 min-w-0"
              >
                {/* Top Badges */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${sigMeta.badgeClass}`}
                    >
                      {sigMeta.label}
                    </span>

                    <span
                      data-testid={`skill-candidate-scope-${cand.id}`}
                      className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                        isGlobal
                          ? 'bg-amber-500/18 border-amber-400/50 text-amber-200'
                          : 'bg-indigo-500/15 border-indigo-400/40 text-indigo-200'
                      }`}
                    >
                      {isGlobal ? (
                        <Globe2 className="w-3 h-3 shrink-0" />
                      ) : (
                        <FolderGit2 className="w-3 h-3 shrink-0" />
                      )}
                      {isGlobal
                        ? `跨项目全局候选 (${cand.matched_project_ids.join(', ')})`
                        : '项目级 Skill (≤200行)'}
                    </span>

                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${stMeta.badgeClass}`}
                    >
                      {stMeta.label}
                    </span>

                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-slate-300 tabular-nums">
                      命中 {cand.hit_count} 次
                    </span>
                  </div>

                  <span className="font-mono text-[10px] text-slate-500 shrink-0">
                    最近嗅探 {formatRelativeTime(cand.last_detected_at)}
                  </span>
                </div>

                {/* Pattern Summary & Pattern Key */}
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-slate-100 break-words">
                    {cand.pattern_summary}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                    <span className="font-mono px-1.5 py-0.5 rounded bg-[#11161f] border border-[#232c3d] text-sky-300 break-all">
                      {cand.pattern_key}
                    </span>
                    {cand.target_skill_hint && (
                      <span
                        data-testid={`skill-candidate-hint-${cand.id}`}
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-300"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                        建议落盘：.agents/skills/{cand.target_skill_hint}/SKILL.md
                      </span>
                    )}
                  </div>
                </div>

                {/* Global candidate caution banner */}
                {isGlobal && (
                  <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200 flex items-center gap-2">
                    <Globe2 className="w-3.5 h-3.5 shrink-0 text-amber-300" />
                    <span>
                      跨项目命中（{cand.matched_project_ids.join(' / ')}
                      ）：可供审慎评估晋升全局 Skill，默认仍优先项目级薄 Skill + 参数化积木落盘。
                    </span>
                  </div>
                )}

                {/* Hit Source Task Keys */}
                {cand.source_task_keys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-400">命中单号：</span>
                    {cand.source_task_keys.map((key) => (
                      <a
                        key={key}
                        href={buildTaskHref(key)}
                        data-testid={`skill-source-task-${key}`}
                        onClick={(e) => {
                          if (isPlainLeftClick(e)) {
                            e.preventDefault();
                            onSelectTask(key);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/12 hover:bg-sky-500/20 border border-sky-500/35 font-mono text-[11px] font-semibold text-sky-300"
                      >
                        <ExternalLink className="w-3 h-3" />
                        {key}
                      </a>
                    ))}
                  </div>
                )}

                {/* Repeated Script Paths Evidence */}
                {cand.repeated_paths.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-[#11161f] border border-[#232c3d] space-y-1.5">
                    <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      <FileCode2 className="w-3.5 h-3.5 text-sky-400" />
                      重复脚本 / 路径证据（{cand.repeated_paths.length}）
                    </div>
                    <ul className="space-y-1">
                      {cand.repeated_paths.map((p) => (
                        <li
                          key={p}
                          className="font-mono text-[11px] text-slate-200 break-all pl-2 border-l border-sky-500/40"
                        >
                          {p}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Repeated Commands / Retry Evidence */}
                {cand.repeated_commands.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-[#11161f] border border-[#232c3d] space-y-1.5">
                    <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      <Terminal className="w-3.5 h-3.5 text-amber-400" />
                      重复命令 / 踩坑重试证据（{cand.repeated_commands.length}）
                    </div>
                    <ul className="space-y-1">
                      {cand.repeated_commands.map((cmd) => (
                        <li
                          key={cmd}
                          className="font-mono text-[11px] text-amber-100/90 break-all pl-2 border-l border-amber-500/40"
                        >
                          {cmd}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Linked Ticket Status (Approved / Anti-Duplicate Guard) */}
                {cand.linked_task_key && (
                  <div
                    data-testid={`skill-linked-task-bar-${cand.id}`}
                    className="px-3 py-2 rounded-lg bg-emerald-500/12 border border-emerald-500/35 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2 text-emerald-200">
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                      <span>已自动创建项目级 Skill 提炼优化单：</span>
                      <a
                        href={buildTaskHref(cand.linked_task_key)}
                        data-testid={`skill-linked-task-${cand.id}`}
                        onClick={(e) => {
                          if (isPlainLeftClick(e)) {
                            e.preventDefault();
                            onSelectTask(cand.linked_task_key!);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 font-mono text-[11px] font-semibold text-emerald-100"
                      >
                        <ExternalLink className="w-3 h-3" />
                        {cand.linked_task_key}
                      </a>
                    </div>
                    <span className="text-[11px] text-emerald-300/80 font-mono">
                      已建单 · 409 防重已启用
                    </span>
                  </div>
                )}

                {/* Cooldown Status (Ignored / Rejected) */}
                {(cand.status === 'ignored' || cand.status === 'rejected') && (
                  <div
                    data-testid={`skill-cooldown-bar-${cand.id}`}
                    className="px-3 py-2 rounded-lg bg-[#11161f] border border-[#232c3d] text-[11px] text-slate-300 flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      冷却截止：{formatCooldownDate(cand.cooldown_until)}
                      {cand.reviewed_by_name ? ` · 处理人 ${cand.reviewed_by_name}` : ''}
                    </span>
                    {cand.review_note && (
                      <span className="text-slate-400 break-words">
                        原因：{cand.review_note}
                      </span>
                    )}
                  </div>
                )}

                {/* Admin Actions */}
                {isAdmin && cand.status === 'pending' && (
                  <div className="pt-2 border-t border-[#232c3d]/80 space-y-2.5">
                    {showRejectBox && (
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          data-testid={`skill-reject-note-${cand.id}`}
                          value={rejectNote}
                          onChange={(e) => setRejectNote(e.target.value)}
                          placeholder="可选填写驳回原因（将写入冷却记录）..."
                          className="flex-1 min-h-[40px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-rose-500/60"
                        />
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            data-testid={`skill-confirm-reject-btn-${cand.id}`}
                            disabled={isBusy}
                            onClick={() => void handleDismiss(cand, 'reject', rejectNote)}
                            className="min-h-[40px] md:min-h-0 px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/45 text-xs font-semibold text-rose-200 cursor-pointer disabled:opacity-50"
                          >
                            确认驳回
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRejectingId(null);
                              setRejectNote('');
                            }}
                            className="min-h-[40px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid={`skill-approve-btn-${cand.id}`}
                        disabled={isBusy}
                        onClick={() => void handleApprove(cand)}
                        className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3.5 py-2 md:py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        )}
                        批准并自动建单
                      </button>

                      <button
                        type="button"
                        data-testid={`skill-ignore-btn-${cand.id}`}
                        disabled={isBusy}
                        onClick={() => void handleDismiss(cand, 'ignore')}
                        className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-2 md:py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#2d394f] text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
                      >
                        <Ban className="w-3.5 h-3.5 text-slate-400" />
                        忽略（14天冷却）
                      </button>

                      {!showRejectBox && (
                        <button
                          type="button"
                          data-testid={`skill-reject-btn-${cand.id}`}
                          disabled={isBusy}
                          onClick={() => {
                            setRejectingId(cand.id);
                            setRejectNote('');
                          }}
                          className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-2 md:py-1.5 rounded-lg bg-rose-500/12 hover:bg-rose-500/20 border border-rose-500/35 text-xs font-medium text-rose-200 cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          驳回
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
