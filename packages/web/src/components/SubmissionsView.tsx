import { useState, useEffect, useCallback, useMemo, type FormEvent } from 'react';
import {
  Inbox,
  Plus,
  RefreshCw,
  Search,
  Paperclip,
  ExternalLink,
  Pencil,
  Undo2,
  X,
  Eye,
  Download,
  AlertCircle,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  User,
  FileText,
  Link2,
} from 'lucide-react';
import type {
  ProjectDTO,
  ReviewableSubmissionStatus,
  SubmissionAttachmentDTO,
  SubmissionDTO,
  SubmissionStatus,
  TaskDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  SUBMISSION_STATUS_META,
} from '../utils';
import { SubmissionCategoryBadge, SubmissionStatusBadge } from './Badges';

interface SubmissionsViewProps {
  project: ProjectDTO;
  tasks: TaskDTO[];
  currentUserId: string | null;
  isAdmin: boolean;
  initialSubmissionId?: string | null;
  refreshSignal: number;
  onOpenSubmitModal: () => void;
  onEditSubmission: (submission: SubmissionDTO) => void;
  onSelectTask: (taskKey: string) => void;
  onSubmissionsChanged: () => void;
  onClearInitialSubmission?: () => void;
}

const ALL_STATUSES: SubmissionStatus[] = [
  'pending_review',
  'in_review',
  'approved',
  'rejected',
  'already_resolved',
  'duplicate',
  'withdrawn',
];

const REVIEWABLE_STATUSES: ReviewableSubmissionStatus[] = [
  'pending_review',
  'in_review',
  'approved',
  'rejected',
  'already_resolved',
  'duplicate',
];

export function SubmissionsView({
  project,
  tasks,
  currentUserId,
  isAdmin,
  initialSubmissionId,
  refreshSignal,
  onOpenSubmitModal,
  onEditSubmission,
  onSelectTask,
  onSubmissionsChanged,
  onClearInitialSubmission,
}: SubmissionsViewProps) {
  const [submissions, setSubmissions] = useState<SubmissionDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [scopeTab, setScopeTab] = useState<'all' | 'mine'>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<SubmissionAttachmentDTO | null>(null);

  // Submitter withdraw confirmation
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);

  // Admin manual review form
  const [reviewStatus, setReviewStatus] = useState<ReviewableSubmissionStatus>('in_review');
  const [reviewNote, setReviewNote] = useState('');
  const [linkedKeysText, setLinkedKeysText] = useState('');
  const [dupTaskKey, setDupTaskKey] = useState('');
  const [dupSubId, setDupSubId] = useState('');
  const [savingReview, setSavingReview] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const loadSubmissions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.submissions.list({
        project_id: project.id,
        status: 'all',
        limit: 200,
      });
      setSubmissions(res.submissions);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载问题列表失败');
    } finally {
      setLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    void loadSubmissions();
  }, [loadSubmissions, refreshSignal]);

  useEffect(() => {
    if (initialSubmissionId) {
      setSelectedId(initialSubmissionId);
      onClearInitialSubmission?.();
    }
  }, [initialSubmissionId, onClearInitialSubmission]);

  useEffect(() => {
    if (!selectedId && !previewImage) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (previewImage) {
          setPreviewImage(null);
        } else {
          setSelectedId(null);
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedId, previewImage]);

  const selectedSubmission = useMemo(
    () => submissions.find((s) => s.id === selectedId) ?? null,
    [submissions, selectedId],
  );

  useEffect(() => {
    if (!selectedSubmission) return;
    setConfirmWithdraw(false);
    setReviewError(null);
    const initialReviewStatus: ReviewableSubmissionStatus =
      selectedSubmission.status === 'withdrawn'
        ? 'pending_review'
        : selectedSubmission.status;
    setReviewStatus(initialReviewStatus);
    setReviewNote(selectedSubmission.review_note ?? '');
    setLinkedKeysText(selectedSubmission.linked_task_keys.join(', '));
    setDupTaskKey(selectedSubmission.duplicate_of_task_key ?? '');
    setDupSubId(selectedSubmission.duplicate_of_submission_id ?? '');
  }, [selectedSubmission]);

  const scopedSubmissions = useMemo(() => {
    if (scopeTab === 'mine') {
      return submissions.filter((s) =>
        currentUserId ? s.submitted_by_user_id === currentUserId : false,
      );
    }
    return submissions;
  }, [submissions, scopeTab, currentUserId]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: scopedSubmissions.length };
    for (const st of ALL_STATUSES) counts[st] = 0;
    for (const s of scopedSubmissions) {
      counts[s.status] = (counts[s.status] ?? 0) + 1;
    }
    return counts;
  }, [scopedSubmissions]);

  const filteredSubmissions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scopedSubmissions.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (q) {
        const hay = `${s.id} ${s.title} ${s.description} ${s.submitted_by_name} ${s.review_note ?? ''} ${s.linked_task_keys.join(' ')} ${s.duplicate_of_task_key ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [scopedSubmissions, statusFilter, search]);

  async function handleWithdraw() {
    if (!selectedSubmission) return;
    setWithdrawing(true);
    setReviewError(null);
    try {
      await api.submissions.withdraw(selectedSubmission.id);
      setConfirmWithdraw(false);
      setBanner(`已撤回问题「${selectedSubmission.title}」`);
      await loadSubmissions();
      onSubmissionsChanged();
    } catch (err) {
      setReviewError(err instanceof ApiError ? err.message : '撤回失败');
    } finally {
      setWithdrawing(false);
    }
  }

  async function handleAdminReviewSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedSubmission) return;

    if (reviewStatus === 'rejected' && !reviewNote.trim()) {
      setReviewError('审核失败时必须填写审核说明（review_note）');
      return;
    }

    const parsedKeys = linkedKeysText
      .split(/[\s,，]+/)
      .map((k) => k.trim().toUpperCase())
      .filter(Boolean);

    setSavingReview(true);
    setReviewError(null);
    try {
      await api.submissions.review(selectedSubmission.id, {
        status: reviewStatus,
        review_note: reviewNote.trim() || null,
        linked_task_keys:
          reviewStatus === 'approved' || reviewStatus === 'already_resolved'
            ? parsedKeys
            : selectedSubmission.linked_task_keys,
        duplicate_of_task_key:
          reviewStatus === 'duplicate' ? dupTaskKey.trim().toUpperCase() || null : null,
        duplicate_of_submission_id:
          reviewStatus === 'duplicate' ? dupSubId.trim() || null : null,
      });
      setBanner(
        `已更新问题审核状态为「${SUBMISSION_STATUS_META[reviewStatus].label}」`,
      );
      await loadSubmissions();
      onSubmissionsChanged();
    } catch (err) {
      setReviewError(err instanceof ApiError ? err.message : '更新审核状态失败');
    } finally {
      setSavingReview(false);
    }
  }

  function appendLinkedKey(key: string) {
    const existing = linkedKeysText
      .split(/[\s,，]+/)
      .map((k) => k.trim().toUpperCase())
      .filter(Boolean);
    if (!existing.includes(key)) {
      setLinkedKeysText([...existing, key].join(', '));
    }
  }

  const isOwnerOfSelected =
    selectedSubmission !== null &&
    currentUserId !== null &&
    selectedSubmission.submitted_by_user_id === currentUserId;

  return (
    <div className="space-y-4">
      {banner && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-500/12 border border-emerald-500/35 text-xs text-emerald-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{banner}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Header & Controls */}
      <section className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[#232c3d] bg-[#0e131b]">
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg bg-[#0b0e14] border border-[#232c3d] p-0.5">
              <button
                type="button"
                onClick={() => setScopeTab('all')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition cursor-pointer ${
                  scopeTab === 'all'
                    ? 'bg-[#161c28] text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                全部问题 ({submissions.length})
              </button>
              <button
                type="button"
                onClick={() => setScopeTab('mine')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition cursor-pointer ${
                  scopeTab === 'mine'
                    ? 'bg-[#161c28] text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                我提交的 (
                {
                  submissions.filter((s) =>
                    currentUserId ? s.submitted_by_user_id === currentUserId : false,
                  ).length
                }
                )
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索标题 / 提交人 / 关联单号..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>
            <button
              type="button"
              onClick={() => void loadSubmissions()}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] border border-[#232c3d] transition cursor-pointer"
              title="刷新"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onOpenSubmitModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              提交问题
            </button>
          </div>
        </div>

        {/* 7-state Filter Pills */}
        <div className="flex items-center gap-1.5 px-4 py-2.5 border-b border-[#232c3d] overflow-x-auto bg-[#0b0e14]/40">
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition cursor-pointer ${
              statusFilter === 'all'
                ? 'bg-[#161c28] text-slate-100 border border-[#2d394f]'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <span>全部状态</span>
            <span className="font-mono text-[10px] text-slate-400">{statusCounts.all}</span>
          </button>
          {ALL_STATUSES.map((st) => {
            const meta = SUBMISSION_STATUS_META[st];
            const active = statusFilter === st;
            return (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                  active
                    ? `${meta.bg} ${meta.text} border ${meta.border}`
                    : 'text-slate-400 hover:text-slate-200 border border-transparent hover:bg-[#161c28]/50'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                <span>{meta.label}</span>
                <span className="font-mono text-[10px] opacity-80">{statusCounts[st]}</span>
              </button>
            );
          })}
        </div>

        {error && (
          <div className="m-4 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* List */}
        {loading && submissions.length === 0 ? (
          <div className="py-16 flex items-center justify-center text-slate-400 text-xs gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
            加载问题收件箱...
          </div>
        ) : filteredSubmissions.length === 0 ? (
          <div className="py-16 flex flex-col items-center justify-center text-center px-4">
            <div className="w-11 h-11 rounded-2xl bg-[#161c28] border border-[#232c3d] flex items-center justify-center mb-3">
              <Inbox className="w-5 h-5 text-slate-500" />
            </div>
            <p className="text-xs font-medium text-slate-300">当前筛选条件下暂无问题反馈</p>
            <p className="text-[11px] text-slate-500 mt-1">
              点击「提交问题」反馈缺陷或需求，AI 审核入库后可在此追踪状态与关联正式 Ticket
            </p>
            <button
              type="button"
              onClick={onOpenSubmitModal}
              className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              提交问题
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[#232c3d]/70">
            {filteredSubmissions.map((sub) => (
              <div
                key={sub.id}
                data-testid={`submission-row-${sub.id}`}
                onClick={() => setSelectedId(sub.id)}
                className="px-4 py-3.5 hover:bg-[#161c28] transition cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <SubmissionStatusBadge status={sub.status} />
                    <SubmissionCategoryBadge category={sub.category} />
                    <span className="text-xs font-semibold text-slate-100 truncate">
                      {sub.title}
                    </span>
                    {sub.attachments.length > 0 && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-[10px] text-slate-300 font-mono">
                        <Paperclip className="w-2.5 h-2.5 text-sky-400" />
                        {sub.attachments.length}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <User className="w-3 h-3 text-slate-500" />
                      <span className="text-slate-300">{sub.submitted_by_name}</span>
                      {sub.submitted_by_deleted && (
                        <span className="px-1 py-0.2 rounded bg-zinc-500/20 border border-zinc-600/40 text-[10px] text-zinc-400">
                          已删除
                        </span>
                      )}
                    </span>
                    <span className="font-mono text-slate-500">
                      {formatRelativeTime(sub.created_at)}
                    </span>
                    {sub.review_note && (
                      <span className="text-slate-300 truncate max-w-md">
                        审核说明：{sub.review_note}
                      </span>
                    )}
                  </div>
                </div>

                {/* Linked Formal Tasks / Duplicate Jump Links */}
                <div
                  className="flex flex-wrap items-center gap-1.5 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  {sub.linked_task_keys.map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => onSelectTask(key)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/35 text-[11px] font-mono font-semibold text-emerald-300 cursor-pointer"
                    >
                      <ExternalLink className="w-3 h-3" />
                      {key}
                    </button>
                  ))}
                  {sub.duplicate_of_task_key && (
                    <button
                      type="button"
                      onClick={() => onSelectTask(sub.duplicate_of_task_key!)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-[11px] font-mono font-semibold text-indigo-300 cursor-pointer"
                    >
                      <Link2 className="w-3 h-3" />
                      重复: {sub.duplicate_of_task_key}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Submission Detail Drawer */}
      {selectedSubmission && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/65 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelectedId(null);
          }}
        >
          <aside className="w-full max-w-3xl h-full bg-[#0b0e14] border-l border-[#232c3d] shadow-2xl flex flex-col">
            <header className="px-5 py-3.5 bg-[#11161f] border-b border-[#232c3d] flex items-center justify-between gap-3 shrink-0">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <SubmissionStatusBadge status={selectedSubmission.status} />
                <SubmissionCategoryBadge category={selectedSubmission.category} />
                <span className="font-mono text-[11px] text-slate-500">
                  #{selectedSubmission.id.slice(0, 8)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Title & Meta */}
              <div className="space-y-2.5">
                <h2 className="text-lg font-semibold text-slate-100 leading-snug">
                  {selectedSubmission.title}
                </h2>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <span>提交人:</span>
                    <strong className="text-slate-200 font-medium">
                      {selectedSubmission.submitted_by_name}
                    </strong>
                    {selectedSubmission.submitted_by_deleted && (
                      <span className="px-1.5 py-0.2 rounded bg-zinc-500/20 border border-zinc-600/40 text-[10px] text-zinc-400">
                        已删除
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    提交于 {formatDateTime(selectedSubmission.created_at)}
                  </span>
                </div>

                {/* Submitter Self-service actions while pending_review */}
                {isOwnerOfSelected && selectedSubmission.status === 'pending_review' && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onEditSubmission(selectedSubmission)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-medium text-sky-300 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      编辑问题
                    </button>
                    {!confirmWithdraw ? (
                      <button
                        type="button"
                        onClick={() => setConfirmWithdraw(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-red-500/15 border border-[#232c3d] hover:border-red-500/35 text-xs font-medium text-slate-300 hover:text-red-300 cursor-pointer"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        撤回问题
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-red-500/10 border border-red-500/35 text-xs">
                        <span className="text-red-200">确认撤回？撤回后将不再进入 AI 审核</span>
                        <button
                          type="button"
                          disabled={withdrawing}
                          onClick={handleWithdraw}
                          className="font-semibold text-red-200 underline cursor-pointer"
                        >
                          {withdrawing ? '撤回中...' : '确认撤回'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmWithdraw(false)}
                          className="text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Description */}
              <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-2">
                <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                  详细描述
                </h3>
                {selectedSubmission.description ? (
                  <pre className="text-xs text-slate-200 whitespace-pre-wrap font-sans leading-relaxed">
                    {selectedSubmission.description}
                  </pre>
                ) : (
                  <p className="text-xs text-slate-500">暂无详细描述</p>
                )}
              </section>

              {/* Attachments */}
              <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                    <Paperclip className="w-3.5 h-3.5 text-sky-400" />
                    附件 ({selectedSubmission.attachments.length})
                  </h3>
                </div>
                {selectedSubmission.attachments.length === 0 ? (
                  <p className="text-xs text-slate-500">未上传附件</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {selectedSubmission.attachments.map((att) => {
                      const isImage = att.mime_type.startsWith('image/');
                      return (
                        <div
                          key={att.id}
                          className="rounded-xl bg-[#0b0e14] border border-[#232c3d] overflow-hidden flex flex-col"
                        >
                          {isImage && (
                            <button
                              type="button"
                              onClick={() => setPreviewImage(att)}
                              className="relative group block w-full h-36 bg-[#11161f] overflow-hidden cursor-pointer"
                            >
                              <img
                                src={att.download_url}
                                alt={att.filename}
                                className="w-full h-full object-contain"
                              />
                              <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-1.5 text-xs text-white font-medium">
                                <Eye className="w-4 h-4" />
                                点击查看大图
                              </div>
                            </button>
                          )}
                          <div className="p-2.5 flex items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2 min-w-0">
                              {!isImage && (
                                <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                              )}
                              <div className="min-w-0">
                                <div className="font-mono text-[11px] text-slate-200 truncate">
                                  {att.filename}
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  {formatBytes(att.size_bytes)}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {isImage && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewImage(att)}
                                  className="p-1.5 rounded-md text-slate-400 hover:text-sky-300 hover:bg-[#161c28] cursor-pointer"
                                  title="预览图片"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <a
                                href={att.download_url}
                                download={att.filename}
                                className="p-1.5 rounded-md text-slate-400 hover:text-sky-300 hover:bg-[#161c28]"
                                title="下载附件"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Review Result Card */}
              {(selectedSubmission.reviewed_at ||
                selectedSubmission.review_note ||
                selectedSubmission.linked_task_keys.length > 0 ||
                selectedSubmission.duplicate_of_task_key ||
                selectedSubmission.duplicate_of_submission_id) && (
                <section className="bg-[#11161f] border border-[#232c3d] rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      审核结论
                    </h3>
                    {selectedSubmission.reviewed_by_name && (
                      <span className="text-[11px] text-slate-400">
                        审核者：{selectedSubmission.reviewed_by_name}
                        {selectedSubmission.reviewed_by_role
                          ? ` (${selectedSubmission.reviewed_by_role})`
                          : ''}
                        {selectedSubmission.reviewed_at
                          ? ` · ${formatDateTime(selectedSubmission.reviewed_at)}`
                          : ''}
                      </span>
                    )}
                  </div>

                  {selectedSubmission.review_note && (
                    <div className="p-3 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">
                      {selectedSubmission.review_note}
                    </div>
                  )}

                  {selectedSubmission.linked_task_keys.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] text-slate-400">关联正式 Ticket：</div>
                      <div className="flex flex-wrap gap-2">
                        {selectedSubmission.linked_task_keys.map((key) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setSelectedId(null);
                              onSelectTask(key);
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/35 text-xs font-mono font-semibold text-emerald-300 cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            打开 {key}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {(selectedSubmission.duplicate_of_task_key ||
                    selectedSubmission.duplicate_of_submission_id) && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] text-slate-400">重复指向：</div>
                      <div className="flex flex-wrap gap-2">
                        {selectedSubmission.duplicate_of_task_key && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedId(null);
                              onSelectTask(selectedSubmission.duplicate_of_task_key!);
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 text-xs font-mono font-semibold text-indigo-300 cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            原正式单 {selectedSubmission.duplicate_of_task_key}
                          </button>
                        )}
                        {selectedSubmission.duplicate_of_submission_id && (
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedId(selectedSubmission.duplicate_of_submission_id!)
                            }
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-xs font-mono text-slate-200 cursor-pointer"
                          >
                            <Link2 className="w-3.5 h-3.5" />
                            原问题 #{selectedSubmission.duplicate_of_submission_id.slice(0, 8)}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* Admin Manual Status Control (no direct Ticket creation) */}
              {isAdmin && selectedSubmission.status !== 'withdrawn' && (
                <section className="bg-[#11161f] border border-amber-500/35 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                      管理员手动变更审核状态
                    </h3>
                    <span className="text-[10px] text-slate-500">
                      不提供直接插正式 Ticket，仅维护审核状态与已有单据关联
                    </span>
                  </div>

                  <form onSubmit={handleAdminReviewSubmit} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="admin-review-status"
                          className="block text-[11px] text-slate-400 mb-1"
                        >
                          目标审核状态
                        </label>
                        <select
                          id="admin-review-status"
                          value={reviewStatus}
                          onChange={(e) =>
                            setReviewStatus(e.target.value as ReviewableSubmissionStatus)
                          }
                          className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-amber-500/70"
                        >
                          {REVIEWABLE_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {SUBMISSION_STATUS_META[st].label} ({st})
                            </option>
                          ))}
                        </select>
                      </div>

                      {(reviewStatus === 'approved' || reviewStatus === 'already_resolved') && (
                        <div>
                          <label
                            htmlFor="admin-review-linked-keys"
                            className="block text-[11px] text-slate-400 mb-1"
                          >
                            关联已有 Ticket Key（逗号分隔）
                          </label>
                          <input
                            id="admin-review-linked-keys"
                            value={linkedKeysText}
                            onChange={(e) => setLinkedKeysText(e.target.value)}
                            placeholder={`如 ${project.key_prefix}-1, ${project.key_prefix}-2`}
                            className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/70"
                          />
                        </div>
                      )}

                      {reviewStatus === 'duplicate' && (
                        <div>
                          <label
                            htmlFor="admin-review-dup-key"
                            className="block text-[11px] text-slate-400 mb-1"
                          >
                            重复的原正式单号 (duplicate_of_task_key)
                          </label>
                          <input
                            id="admin-review-dup-key"
                            value={dupTaskKey}
                            onChange={(e) => setDupTaskKey(e.target.value)}
                            placeholder={`如 ${project.key_prefix}-1`}
                            className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/70"
                          />
                        </div>
                      )}
                    </div>

                    {(reviewStatus === 'approved' ||
                      reviewStatus === 'already_resolved' ||
                      reviewStatus === 'duplicate') &&
                      tasks.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-[10px] text-slate-500 mr-1">快捷选择单号:</span>
                          {tasks.slice(0, 8).map((t) => (
                            <button
                              key={t.key}
                              type="button"
                              onClick={() =>
                                reviewStatus === 'duplicate'
                                  ? setDupTaskKey(t.key)
                                  : appendLinkedKey(t.key)
                              }
                              className="px-1.5 py-0.5 rounded bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-[10px] font-mono text-sky-300 cursor-pointer"
                            >
                              {t.key}
                            </button>
                          ))}
                        </div>
                      )}

                    <div>
                      <label
                        htmlFor="admin-review-note"
                        className="block text-[11px] text-slate-400 mb-1"
                      >
                        审核说明 {reviewStatus === 'rejected' ? '（必填）' : '（可选）'}
                      </label>
                      <textarea
                        id="admin-review-note"
                        rows={2}
                        value={reviewNote}
                        onChange={(e) => setReviewNote(e.target.value)}
                        placeholder={
                          reviewStatus === 'rejected'
                            ? '请说明拒绝原因，如信息不足 / 不可复现 / 不在范围...'
                            : '填写审核备注、拆单说明或解决情况...'
                        }
                        className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/70"
                      />
                    </div>

                    {reviewError && (
                      <div
                        role="alert"
                        className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2"
                      >
                        {reviewError}
                      </div>
                    )}

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={savingReview}
                        className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
                      >
                        {savingReview ? '保存中...' : '保存审核状态'}
                      </button>
                    </div>
                  </form>
                </section>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Image Preview Lightbox */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-6"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="max-w-4xl max-h-[90vh] flex flex-col bg-[#11161f] border border-[#232c3d] rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-[#232c3d] flex items-center justify-between gap-4">
              <span className="font-mono text-xs text-slate-200 truncate">
                {previewImage.filename} ({formatBytes(previewImage.size_bytes)})
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={previewImage.download_url}
                  download={previewImage.filename}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#161c28] hover:bg-[#1e2738] border border-[#232c3d] text-[11px] text-sky-300"
                >
                  <Download className="w-3 h-3" />
                  下载
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewImage(null)}
                  className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 overflow-auto flex items-center justify-center bg-[#0b0e14]">
              <img
                src={previewImage.download_url}
                alt={previewImage.filename}
                className="max-w-full max-h-[75vh] object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
