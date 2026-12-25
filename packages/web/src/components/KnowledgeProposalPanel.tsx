import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Edit3,
  ExternalLink,
  GitPullRequest,
  Loader2,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  ContextBlockDTO,
  ContextCategory,
  KnowledgeKind,
  KnowledgeProposalDTO,
  ProjectDTO,
} from '@agent-pm/shared';
import { api, ApiError } from '../api';
import {
  computeProposalMetadataChanges,
  KNOWLEDGE_KIND_META,
  KNOWLEDGE_PROPOSAL_ACTION_META,
  KNOWLEDGE_PROPOSAL_STATUS_META,
  type ProposalMetadataComparable,
} from '../knowledgeDiff';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import {
  CONTEXT_CATEGORY_LABELS,
  formatRelativeTime,
  PRIORITY_META,
} from '../utils';
import { KnowledgeDiffViewer } from './KnowledgeDiffViewer';
import { MarkdownRenderer } from './MarkdownRenderer';

interface KnowledgeProposalPanelProps {
  project: ProjectDTO;
  isAdmin: boolean;
  proposals: KnowledgeProposalDTO[];
  statusFilter: string;
  onStatusFilterChange: (nextStatus: string) => void;
  loading: boolean;
  selectedProposalId: string | null;
  onSelectProposal: (id: string | null) => void;
  onSelectTask: (taskKey: string) => void;
  onReviewed: (result: {
    proposal: KnowledgeProposalDTO;
    applied_context: ContextBlockDTO | null;
  }) => void;
  onBackToKnowledgeList?: () => void;
}

const STATUS_FILTERS: Array<{ value: string; label: string }> = [
  { value: 'pending', label: '待审阅' },
  { value: 'approved', label: '已采纳' },
  { value: 'rejected', label: '已驳回' },
  { value: 'all', label: '全部' },
];

const KNOWLEDGE_KINDS: KnowledgeKind[] = [
  'redline',
  'topology',
  'pitfall',
  'decision',
  'playbook',
  'glossary',
];

function splitCommaList(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function KnowledgeProposalPanel({
  project,
  isAdmin,
  proposals,
  statusFilter,
  onStatusFilterChange,
  loading,
  selectedProposalId,
  onSelectProposal,
  onSelectTask,
  onReviewed,
  onBackToKnowledgeList,
}: KnowledgeProposalPanelProps) {
  const selectedProposal = useMemo(
    () => proposals.find((p) => p.id === selectedProposalId) ?? null,
    [proposals, selectedProposalId],
  );

  // Mobile drill-down within proposal queue: list vs detail
  const [mobileDetailOpen, setMobileDetailOpen] = useState(Boolean(selectedProposalId));

  // Existing live context block for update/deprecate comparison
  const [currentTargetBlock, setCurrentTargetBlock] = useState<ContextBlockDTO | null>(null);
  const [loadingTargetBlock, setLoadingTargetBlock] = useState(false);

  // Admin review state
  const [reviewNote, setReviewNote] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const reviewNoteRef = useRef<HTMLTextAreaElement | null>(null);

  // Admin "编辑后采纳" draft state
  const [editTitle, setEditTitle] = useState('');
  const [editKind, setEditKind] = useState<KnowledgeKind>('playbook');
  const [editPriority, setEditPriority] = useState<number>(2);
  const [editCategory, setEditCategory] = useState<ContextCategory>('other');
  const [editOneLiner, setEditOneLiner] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editRepos, setEditRepos] = useState('');
  const [editModules, setEditModules] = useState('');
  const [editSourceTasks, setEditSourceTasks] = useState('');
  const [editContent, setEditContent] = useState('');

  // Reset edit/review draft whenever switching selected proposal (keep msg so
  // success toast remains visible after queue advances to next pending item)
  useEffect(() => {
    setEditMode(false);
    setReviewNote('');
    if (selectedProposal) {
      setEditTitle(selectedProposal.title);
      setEditKind(selectedProposal.kind);
      setEditPriority(selectedProposal.priority);
      setEditCategory(selectedProposal.category);
      setEditOneLiner(selectedProposal.one_liner);
      setEditSummary(selectedProposal.summary);
      setEditTags(selectedProposal.tags.join(', '));
      setEditRepos(selectedProposal.applies_to.repos.join(', '));
      setEditModules(selectedProposal.applies_to.modules.join(', '));
      setEditSourceTasks(selectedProposal.source_task_keys.join(', '));
      setEditContent(selectedProposal.content);
    }
  }, [selectedProposal?.id]);

  // Fetch current live context block when inspecting update/deprecate proposal
  useEffect(() => {
    if (
      !selectedProposal ||
      (selectedProposal.action !== 'update' && selectedProposal.action !== 'deprecate')
    ) {
      setCurrentTargetBlock(null);
      setLoadingTargetBlock(false);
      return;
    }
    let cancelled = false;
    setCurrentTargetBlock(null);
    setLoadingTargetBlock(true);
    api.contexts
      .list(project.id, {
        slugs: selectedProposal.target_slug,
        status: 'all',
        include_content: true,
      })
      .then((res) => {
        if (!cancelled) {
          setCurrentTargetBlock(res.contexts[0] ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCurrentTargetBlock(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingTargetBlock(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, selectedProposal?.id, selectedProposal?.action, selectedProposal?.target_slug]);

  const effectiveProposed = useMemo<ProposalMetadataComparable | null>(() => {
    if (!selectedProposal) return null;
    if (!editMode) {
      return {
        title: selectedProposal.title,
        kind: selectedProposal.kind,
        priority: selectedProposal.priority,
        category: selectedProposal.category,
        one_liner: selectedProposal.one_liner,
        summary: selectedProposal.summary,
        tags: selectedProposal.tags,
        applies_to: selectedProposal.applies_to,
        source_task_keys: selectedProposal.source_task_keys,
        superseded_by: selectedProposal.superseded_by,
      };
    }
    return {
      title: editTitle,
      kind: editKind,
      priority: editPriority,
      category: editCategory,
      one_liner: editOneLiner,
      summary: editSummary,
      tags: splitCommaList(editTags),
      applies_to: {
        repos: splitCommaList(editRepos),
        modules: splitCommaList(editModules),
        capabilities: selectedProposal.applies_to.capabilities,
      },
      source_task_keys: splitCommaList(editSourceTasks).map((k) => k.toUpperCase()),
      superseded_by: selectedProposal.superseded_by,
    };
  }, [
    selectedProposal,
    editMode,
    editTitle,
    editKind,
    editPriority,
    editCategory,
    editOneLiner,
    editSummary,
    editTags,
    editRepos,
    editModules,
    editSourceTasks,
  ]);

  const metadataChanges = useMemo(() => {
    if (!currentTargetBlock || !effectiveProposed) return [];
    return computeProposalMetadataChanges(currentTargetBlock, effectiveProposed);
  }, [currentTargetBlock, effectiveProposed]);

  async function handleApprove(withEdits: boolean) {
    if (!isAdmin || !selectedProposal || selectedProposal.status !== 'pending') return;
    if (withEdits) {
      if (!editTitle.trim() || !editContent.trim()) {
        setMsg({ type: 'error', text: '标题和正文内容不能为空' });
        return;
      }
    }
    setSubmitting(true);
    setMsg(null);
    try {
      const payload = withEdits
        ? {
            decision: 'approve' as const,
            review_note: reviewNote.trim() || undefined,
            title: editTitle.trim(),
            kind: editKind,
            priority: editPriority,
            category: editCategory,
            one_liner: editOneLiner.trim() || undefined,
            summary: editSummary.trim() || undefined,
            content: editContent,
            tags: splitCommaList(editTags),
            applies_to: {
              repos: splitCommaList(editRepos),
              modules: splitCommaList(editModules),
              capabilities: selectedProposal.applies_to.capabilities,
            },
            source_task_keys: splitCommaList(editSourceTasks).map((k) => k.toUpperCase()),
          }
        : {
            decision: 'approve' as const,
            review_note: reviewNote.trim() || undefined,
          };

      const result = await api.knowledge.proposals.review(
        project.id,
        selectedProposal.id,
        payload,
      );
      setEditMode(false);
      setReviewNote('');
      setMsg({
        type: 'success',
        text: withEdits
          ? `已按修改后内容采纳提案，条目 ${selectedProposal.target_slug} 已更新`
          : `已采纳提案，条目 ${selectedProposal.target_slug} 已生效`,
      });
      onReviewed(result);
    } catch (err) {
      setMsg({
        type: 'error',
        text: err instanceof ApiError ? err.message : '采纳提案失败',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReject() {
    if (!isAdmin || !selectedProposal || selectedProposal.status !== 'pending') return;
    if (!reviewNote.trim()) {
      setMsg({ type: 'error', text: '驳回提案时必须填写审阅原因 (review_note)' });
      reviewNoteRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setMsg(null);
    try {
      const result = await api.knowledge.proposals.review(project.id, selectedProposal.id, {
        decision: 'reject',
        review_note: reviewNote.trim(),
      });
      setEditMode(false);
      setReviewNote('');
      setMsg({
        type: 'success',
        text: `已驳回提案 ${selectedProposal.target_slug}`,
      });
      onReviewed(result);
    } catch (err) {
      setMsg({
        type: 'error',
        text: err instanceof ApiError ? err.message : '驳回提案失败',
      });
    } finally {
      setSubmitting(false);
    }
  }

  function handlePickProposal(id: string) {
    setMsg(null);
    onSelectProposal(id);
    setMobileDetailOpen(true);
  }

  return (
    <div data-testid="kb-proposals-panel" className="space-y-4 min-w-0 max-w-full">
      {/* Header & Status Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-[#232c3d]">
        <div className="flex items-center gap-2 min-w-0">
          {onBackToKnowledgeList && !mobileDetailOpen && (
            <button
              type="button"
              data-testid="kb-mobile-back-from-proposals-btn"
              onClick={onBackToKnowledgeList}
              className="lg:hidden inline-flex items-center justify-center min-h-[44px] px-2.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-200 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              返回列表
            </button>
          )}
          <div className="flex items-center gap-2 min-w-0">
            <GitPullRequest className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              候选提案审阅队列
            </h3>
          </div>
        </div>

        <div
          role="group"
          aria-label="提案状态筛选"
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#0b0e14] border border-[#232c3d]"
        >
          {STATUS_FILTERS.map((sf) => (
            <button
              key={sf.value}
              type="button"
              data-testid={`proposal-filter-${sf.value}`}
              onClick={() => {
                onStatusFilterChange(sf.value);
                setMobileDetailOpen(false);
              }}
              className={`min-h-[44px] md:min-h-0 px-3 md:px-2.5 py-1.5 md:py-1 rounded-lg text-xs md:text-[11px] font-medium cursor-pointer border ${
                statusFilter === sf.value
                  ? 'bg-indigo-500/20 text-indigo-200 border-indigo-400/45'
                  : 'text-slate-400 hover:text-slate-200 border-transparent'
              }`}
            >
              {sf.label}
            </button>
          ))}
        </div>
      </div>

      {msg && (
        <div
          data-testid="proposal-action-msg"
          className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center gap-2 ${
            msg.type === 'success'
              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
              : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
          }`}
        >
          {msg.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span className="min-w-0 break-words">{msg.text}</span>
        </div>
      )}

      {/* Proposal Queue List (hidden on mobile when drilled into a specific proposal) */}
      <div className={`${mobileDetailOpen && selectedProposal ? 'hidden lg:block' : 'block'} min-w-0`}>
        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
            加载候选提案...
          </div>
        ) : proposals.length === 0 ? (
          <div
            data-testid="kb-proposals-empty"
            className="py-12 px-4 rounded-xl bg-[#0b0e14] border border-dashed border-[#232c3d] text-center space-y-1.5"
          >
            <Sparkles className="w-6 h-6 text-slate-600 mx-auto" />
            <p className="text-xs text-slate-400">
              {statusFilter === 'pending'
                ? '当前没有待审阅的知识候选提案'
                : '该状态下暂无候选提案'}
            </p>
          </div>
        ) : (
          <div className="space-y-2 max-h-[240px] lg:max-h-[220px] overflow-y-auto pr-0.5">
            {proposals.map((prop) => {
              const active = prop.id === selectedProposal?.id;
              const actionMeta = KNOWLEDGE_PROPOSAL_ACTION_META[prop.action];
              const statusMeta = KNOWLEDGE_PROPOSAL_STATUS_META[prop.status];
              const kindMeta = KNOWLEDGE_KIND_META[prop.kind];
              return (
                <button
                  key={prop.id}
                  type="button"
                  data-testid={`proposal-item-${prop.id}`}
                  onClick={() => handlePickProposal(prop.id)}
                  className={`w-full min-h-[44px] text-left p-3 rounded-xl border transition cursor-pointer ${
                    active
                      ? 'bg-indigo-500/12 border-indigo-400/50'
                      : 'bg-[#0b0e14] border-[#232c3d] hover:bg-[#161c28]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${actionMeta.bg} ${actionMeta.border} ${actionMeta.text}`}
                      >
                        {actionMeta.label}
                      </span>
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${kindMeta.bg} ${kindMeta.border} ${kindMeta.text}`}
                      >
                        {kindMeta.tierLabel}
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-sky-300 truncate">
                        {prop.target_slug}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded border ${statusMeta.bg} ${statusMeta.border} ${statusMeta.text}`}
                      >
                        {statusMeta.label}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {formatRelativeTime(prop.created_at)}
                      </span>
                    </div>
                  </div>
                  <div className="text-xs font-medium text-slate-100 truncate">
                    {prop.title}
                  </div>
                  <div className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">
                    理由：{prop.rationale}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Proposal Detail & Review Workspace */}
      {selectedProposal && (
        <div
          data-testid="proposal-detail-workspace"
          className={`${!mobileDetailOpen ? 'hidden lg:block' : 'block'} space-y-4 pt-2 lg:border-t border-[#232c3d] min-w-0 max-w-full`}
        >
          {/* Mobile back button to proposal list */}
          <div className="lg:hidden flex items-center gap-2">
            <button
              type="button"
              data-testid="kb-mobile-back-to-proposals-list-btn"
              onClick={() => setMobileDetailOpen(false)}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs font-medium text-slate-200 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              返回提案列表
            </button>
          </div>

          {/* Proposal Metadata Summary */}
          <div className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${KNOWLEDGE_PROPOSAL_ACTION_META[selectedProposal.action].bg} ${KNOWLEDGE_PROPOSAL_ACTION_META[selectedProposal.action].border} ${KNOWLEDGE_PROPOSAL_ACTION_META[selectedProposal.action].text}`}
                >
                  {KNOWLEDGE_PROPOSAL_ACTION_META[selectedProposal.action].label}
                </span>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${KNOWLEDGE_KIND_META[selectedProposal.kind].bg} ${KNOWLEDGE_KIND_META[selectedProposal.kind].border} ${KNOWLEDGE_KIND_META[selectedProposal.kind].text}`}
                >
                  {KNOWLEDGE_KIND_META[selectedProposal.kind].tierLabel}
                </span>
                {PRIORITY_META[selectedProposal.priority] && (
                  <span
                    className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border ${PRIORITY_META[selectedProposal.priority].bg} ${PRIORITY_META[selectedProposal.priority].border} ${PRIORITY_META[selectedProposal.priority].text}`}
                  >
                    {PRIORITY_META[selectedProposal.priority].label}
                  </span>
                )}
                <span className="font-mono text-xs text-sky-300 break-all">
                  {selectedProposal.target_slug}
                </span>
              </div>
              <span
                className={`text-[11px] px-2 py-0.5 rounded-md border ${KNOWLEDGE_PROPOSAL_STATUS_META[selectedProposal.status].bg} ${KNOWLEDGE_PROPOSAL_STATUS_META[selectedProposal.status].border} ${KNOWLEDGE_PROPOSAL_STATUS_META[selectedProposal.status].text}`}
              >
                {KNOWLEDGE_PROPOSAL_STATUS_META[selectedProposal.status].label}
              </span>
            </div>

            <div>
              <h4 className="text-sm font-semibold text-slate-100 break-words">
                {selectedProposal.title}
              </h4>
              {selectedProposal.one_liner && (
                <p className="text-xs text-slate-300 mt-1 break-words">
                  {selectedProposal.one_liner}
                </p>
              )}
            </div>

            <div className="p-2.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs text-slate-200 space-y-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                变更理由 (Rationale)
              </div>
              <p className="whitespace-pre-wrap break-words leading-relaxed">
                {selectedProposal.rationale}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-400">
              <span>
                提案人：<strong className="text-slate-200">{selectedProposal.proposed_by_name}</strong> ({selectedProposal.proposed_by_role})
              </span>
              <span>提交时间：{formatRelativeTime(selectedProposal.created_at)}</span>
              {selectedProposal.applies_to.repos.length > 0 && (
                <span>
                  适用仓：
                  <span className="font-mono text-slate-200">
                    {selectedProposal.applies_to.repos.join(', ')}
                  </span>
                </span>
              )}
              {selectedProposal.tags.length > 0 && (
                <span className="inline-flex flex-wrap gap-1">
                  {selectedProposal.tags.map((t) => (
                    <span
                      key={t}
                      className="px-1.5 py-0.2 rounded bg-[#161c28] border border-[#232c3d] text-[10px] text-slate-300"
                    >
                      #{t}
                    </span>
                  ))}
                </span>
              )}
            </div>

            {selectedProposal.source_task_keys.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] text-slate-400">来源单号：</span>
                {selectedProposal.source_task_keys.map((key) => (
                  <a
                    key={key}
                    href={buildTaskHref(key)}
                    data-testid={`proposal-source-task-${key}`}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onSelectTask(key);
                      }
                    }}
                    className="inline-flex items-center gap-1 min-h-[44px] md:min-h-0 px-2 py-1 md:py-0.5 rounded-md bg-sky-500/12 hover:bg-sky-500/20 border border-sky-500/35 font-mono text-[11px] font-semibold text-sky-300"
                  >
                    <ExternalLink className="w-3 h-3" />
                    {key}
                  </a>
                ))}
              </div>
            )}

            {selectedProposal.redaction_reasons.length > 0 && (
              <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200 flex items-center gap-2">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                <span>
                  已自动触发脱敏护栏：{selectedProposal.redaction_reasons.join(', ')}
                </span>
              </div>
            )}

            {selectedProposal.status !== 'pending' && (
              <div className="px-3 py-2 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs text-slate-300 space-y-1">
                <div>
                  审阅人：<strong>{selectedProposal.reviewed_by_name ?? '-'}</strong> ·{' '}
                  {selectedProposal.reviewed_at
                    ? formatRelativeTime(selectedProposal.reviewed_at)
                    : '-'}
                  {selectedProposal.applied_version !== null && (
                    <span className="ml-2 font-mono text-emerald-300">
                      → 已应用至 v{selectedProposal.applied_version}
                    </span>
                  )}
                </div>
                {selectedProposal.review_note && (
                  <div className="text-slate-400 whitespace-pre-wrap">
                    审阅意见：{selectedProposal.review_note}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Content Comparison / Preview Area */}
          {selectedProposal.action === 'create' ? (
            <div
              data-testid="proposal-create-preview"
              className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] min-w-0 max-w-full"
            >
              <MarkdownRenderer
                content={editMode ? editContent : selectedProposal.content}
                title="新建条目正文预览"
                showToggle
                resetKey={selectedProposal.id}
              />
            </div>
          ) : selectedProposal.action === 'update' ? (
            loadingTargetBlock ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                加载现网版本以生成行级 Diff...
              </div>
            ) : currentTargetBlock &&
              currentTargetBlock.slug === selectedProposal.target_slug ? (
              <KnowledgeDiffViewer
                beforeContent={currentTargetBlock.content}
                afterContent={editMode ? editContent : selectedProposal.content}
                metadataChanges={metadataChanges}
                resetKey={selectedProposal.id}
                beforeVersionLabel={`现网 v${currentTargetBlock.version}`}
                afterLabel={editMode ? '编辑后拟采纳' : '提案内容'}
              />
            ) : (
              <div className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2">
                <p className="text-xs text-amber-300">
                  未找到目标条目 {selectedProposal.target_slug} 的当前正文，直接展示提案预览：
                </p>
                <MarkdownRenderer
                  content={editMode ? editContent : selectedProposal.content}
                  showToggle
                  resetKey={selectedProposal.id}
                />
              </div>
            )
          ) : (
            /* Deprecate Proposal */
            <div className="space-y-3 min-w-0">
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 space-y-1">
                <div className="font-semibold">
                  申请废弃条目 <span className="font-mono">{selectedProposal.target_slug}</span>
                </div>
                {selectedProposal.superseded_by && (
                  <div>
                    替代条目：<span className="font-mono text-sky-300">{selectedProposal.superseded_by}</span>
                  </div>
                )}
              </div>
              {currentTargetBlock && (
                <div className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d]">
                  <MarkdownRenderer
                    content={currentTargetBlock.content}
                    title={`将被废弃的当前正文 (v${currentTargetBlock.version})`}
                    showToggle
                    resetKey={selectedProposal.id}
                  />
                </div>
              )}
            </div>
          )}

          {/* Admin-only Review Controls (Strictly hidden for member!) */}
          {selectedProposal.status === 'pending' &&
            (isAdmin ? (
              <div
                data-testid="proposal-admin-review-box"
                className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-3 min-w-0"
              >
                {editMode && selectedProposal.action !== 'deprecate' && (
                  <div
                    data-testid="proposal-edit-approve-form"
                    className="space-y-3 pb-3 border-b border-[#232c3d]"
                  >
                    <div className="text-xs font-semibold text-sky-300">
                      编辑后采纳（上方 Diff / 预览实时联动）
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          层级 / 类型 (kind)
                        </label>
                        <select
                          data-testid="proposal-edit-kind"
                          value={editKind}
                          onChange={(e) => setEditKind(e.target.value as KnowledgeKind)}
                          className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100"
                        >
                          {KNOWLEDGE_KINDS.map((k) => (
                            <option key={k} value={k}>
                              {KNOWLEDGE_KIND_META[k].tierLabel} ({k})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          优先级
                        </label>
                        <select
                          data-testid="proposal-edit-priority"
                          value={editPriority}
                          onChange={(e) => setEditPriority(Number(e.target.value))}
                          className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100"
                        >
                          {[0, 1, 2, 3].map((p) => (
                            <option key={p} value={p}>
                              P{p}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          分类
                        </label>
                        <select
                          value={editCategory}
                          onChange={(e) =>
                            setEditCategory(e.target.value as ContextCategory)
                          }
                          className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100"
                        >
                          {(Object.keys(CONTEXT_CATEGORY_LABELS) as ContextCategory[]).map(
                            (cat) => (
                              <option key={cat} value={cat}>
                                {CONTEXT_CATEGORY_LABELS[cat]}
                              </option>
                            ),
                          )}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">标题</label>
                      <input
                        data-testid="proposal-edit-title"
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          一句话速查 (one_liner)
                        </label>
                        <input
                          value={editOneLiner}
                          onChange={(e) => setEditOneLiner(e.target.value)}
                          maxLength={140}
                          className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          标签（逗号分隔）
                        </label>
                        <input
                          value={editTags}
                          onChange={(e) => setEditTags(e.target.value)}
                          className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          适用仓库（逗号分隔）
                        </label>
                        <input
                          value={editRepos}
                          onChange={(e) => setEditRepos(e.target.value)}
                          placeholder={project.repos.map((r) => r.name).join(', ')}
                          className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          适用模块（逗号分隔）
                        </label>
                        <input
                          value={editModules}
                          onChange={(e) => setEditModules(e.target.value)}
                          className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          来源单号（逗号分隔）
                        </label>
                        <input
                          value={editSourceTasks}
                          onChange={(e) => setEditSourceTasks(e.target.value)}
                          placeholder="APM-25, APM-26"
                          className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs font-mono text-slate-100 focus:outline-none focus:border-sky-500/70"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        摘要 (summary)
                      </label>
                      <input
                        value={editSummary}
                        onChange={(e) => setEditSummary(e.target.value)}
                        className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Markdown 正文
                      </label>
                      <textarea
                        data-testid="proposal-edit-content"
                        rows={8}
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-[#11161f] border border-[#232c3d] text-xs font-mono text-slate-100 leading-relaxed focus:outline-none focus:border-sky-500/70 resize-y"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    审阅意见 (review_note，采纳可选、驳回必填)
                  </label>
                  <textarea
                    ref={reviewNoteRef}
                    data-testid="proposal-review-note-input"
                    rows={2}
                    value={reviewNote}
                    onChange={(e) => setReviewNote(e.target.value)}
                    placeholder="填写采纳说明或驳回原因..."
                    className="w-full px-3 py-2 rounded-lg bg-[#11161f] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    data-testid="proposal-reject-btn"
                    disabled={submitting}
                    onClick={() => void handleReject()}
                    className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-xs font-semibold text-rose-200 disabled:opacity-50 cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    驳回
                  </button>

                  {selectedProposal.action !== 'deprecate' &&
                    (!editMode ? (
                      <button
                        type="button"
                        data-testid="proposal-edit-approve-btn"
                        disabled={submitting}
                        onClick={() => setEditMode(true)}
                        className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#161c28] hover:bg-[#1e2738] border border-sky-500/40 text-xs font-semibold text-sky-200 disabled:opacity-50 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        编辑后采纳
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setEditMode(false)}
                        className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
                      >
                        取消编辑
                      </button>
                    ))}

                  {editMode ? (
                    <button
                      type="button"
                      data-testid="proposal-confirm-edit-approve-btn"
                      disabled={submitting}
                      onClick={() => void handleApprove(true)}
                      className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {submitting ? '提交中...' : '确认采纳修改'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="proposal-approve-btn"
                      disabled={submitting}
                      onClick={() => void handleApprove(false)}
                      className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {submitting ? '提交中...' : '直接采纳'}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div
                data-testid="proposal-member-readonly-notice"
                className="px-3.5 py-2.5 rounded-xl bg-sky-500/8 border border-sky-500/25 text-xs text-sky-200/85"
              >
                只读模式：普通成员仅可查看候选提案内容与差异，由管理员执行采纳或驳回。
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
