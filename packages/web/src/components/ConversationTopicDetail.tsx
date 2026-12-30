import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  GitMerge,
  History,
  Loader2,
  MessageSquareQuote,
  MessagesSquare,
  Sparkles,
  Ticket,
  Trash2,
} from 'lucide-react';
import type {
  ConversationMessageContextWindowDTO,
  ConversationTopicDetailDTO,
  ConversationTopicStatus,
  ProjectDTO,
} from '@agent-pm/shared';
import { api } from '../api';
import {
  CONVERSATION_CATEGORY_META,
  CONVERSATION_REVISION_ACTION_LABELS,
  CONVERSATION_SOURCE_META,
  CONVERSATION_STATUS_LIST,
  CONVERSATION_STATUS_META,
  formatConversationApiError,
} from '../conversationsClient';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import { formatDateTime, formatRelativeTime } from '../utils';
import { MarkdownRenderer } from './MarkdownRenderer';

interface ConversationTopicDetailProps {
  project: ProjectDTO;
  topic: ConversationTopicDetailDTO | null;
  loading: boolean;
  canWrite: boolean;
  onSelectTask: (taskKey: string) => void;
  onOpenMerge: () => void;
  onOpenConvertTicket: () => void;
  onOpenPromoteKnowledge: () => void;
  onStatusChanged: (updated: ConversationTopicDetailDTO) => void;
  onDeleted: (topicId: string) => void;
  onMobileBack?: () => void;
}

export function ConversationTopicDetail({
  project,
  topic,
  loading,
  canWrite,
  onSelectTask,
  onOpenMerge,
  onOpenConvertTicket,
  onOpenPromoteKnowledge,
  onStatusChanged,
  onDeleted,
  onMobileBack,
}: ConversationTopicDetailProps) {
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Per-message expanded full content & context window cache
  const [expandedFullIds, setExpandedFullIds] = useState<Record<string, boolean>>({});
  const [contextWindows, setContextWindows] = useState<
    Record<string, ConversationMessageContextWindowDTO>
  >({});
  const [loadingContextId, setLoadingContextId] = useState<string | null>(null);
  const [openContextIds, setOpenContextIds] = useState<Record<string, boolean>>({});

  // Revision snapshot expansion
  const [expandedRevisionIds, setExpandedRevisionIds] = useState<Record<string, boolean>>({});

  // Reset per-topic transient UI state when switching topic or project
  useEffect(() => {
    setActionError(null);
    setConfirmDelete(false);
    setExpandedFullIds({});
    setContextWindows({});
    setOpenContextIds({});
    setLoadingContextId(null);
    setExpandedRevisionIds({});
  }, [project.id, topic?.id]);

  async function handleStatusChange(nextStatus: ConversationTopicStatus) {
    if (!canWrite || !topic || nextStatus === topic.status) return;
    setUpdatingStatus(true);
    setActionError(null);
    try {
      const updated = await api.conversations.updateTopicStatus(project.id, topic.id, {
        status: nextStatus,
      });
      onStatusChanged(updated);
    } catch (err) {
      setActionError(formatConversationApiError(err, '更新议题状态失败').message);
    } finally {
      setUpdatingStatus(false);
    }
  }

  async function handleDelete() {
    if (!canWrite || !topic) return;
    setDeleting(true);
    setActionError(null);
    try {
      await api.conversations.deleteTopic(project.id, topic.id);
      setConfirmDelete(false);
      onDeleted(topic.id);
    } catch (err) {
      setActionError(formatConversationApiError(err, '删除议题失败').message);
    } finally {
      setDeleting(false);
    }
  }

  async function handleToggleContext(messageId: string) {
    if (openContextIds[messageId]) {
      setOpenContextIds((prev) => ({ ...prev, [messageId]: false }));
      return;
    }
    if (contextWindows[messageId]) {
      setOpenContextIds((prev) => ({ ...prev, [messageId]: true }));
      return;
    }
    setLoadingContextId(messageId);
    setActionError(null);
    try {
      const ctx = await api.conversations.getMessageContext(project.id, messageId, 3);
      setContextWindows((prev) => ({ ...prev, [messageId]: ctx }));
      setOpenContextIds((prev) => ({ ...prev, [messageId]: true }));
    } catch (err) {
      setActionError(formatConversationApiError(err, '加载消息前后文失败').message);
    } finally {
      setLoadingContextId((cur) => (cur === messageId ? null : cur));
    }
  }

  if (loading) {
    return (
      <div
        data-testid="conv-topic-detail-loading"
        className="flex-1 flex flex-col items-center justify-center py-16 text-xs text-slate-400 gap-2"
      >
        <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
        <span>按需加载议题详情、演进记录与摘录原文...</span>
      </div>
    );
  }

  if (!topic) {
    return (
      <div
        data-testid="conv-topic-detail-empty"
        className="flex-1 flex flex-col items-center justify-center text-center py-16 px-4"
      >
        <MessagesSquare className="w-8 h-8 text-slate-600 mb-2.5" />
        <p className="text-xs text-slate-400">
          在左侧选择一个议题查看精炼摘要、演进修订时间线与 N:M 交叉摘录
        </p>
      </div>
    );
  }

  const catMeta = CONVERSATION_CATEGORY_META[topic.category];
  const statusMeta = CONVERSATION_STATUS_META[topic.status];
  const isDeleteProtected =
    topic.status === 'ticketed' || topic.linked_task_keys.length > 0;

  return (
    <div data-testid="conv-topic-detail" className="space-y-4 min-w-0 max-w-full">
      {/* Header & Metadata */}
      <div className="space-y-3 pb-3.5 border-b border-[#232c3d]">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            {onMobileBack && (
              <button
                type="button"
                data-testid="conv-mobile-back-btn"
                onClick={onMobileBack}
                className="lg:hidden inline-flex items-center justify-center min-h-[44px] px-2.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-200 cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-4 h-4 mr-1" />
                返回
              </button>
            )}
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  data-testid="conv-detail-category"
                  className={`text-[11px] font-medium px-2 py-0.5 rounded border ${catMeta.bg} ${catMeta.border} ${catMeta.text}`}
                >
                  {catMeta.label}
                </span>
                <span
                  data-testid="conv-detail-status-badge"
                  className={`text-[11px] font-medium px-2 py-0.5 rounded border ${statusMeta.bg} ${statusMeta.border} ${statusMeta.text}`}
                >
                  {statusMeta.label}
                </span>
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-400">
                  v{topic.version}
                </span>
                {topic.sources.map((src) => {
                  const sMeta = CONVERSATION_SOURCE_META[src];
                  return (
                    <span
                      key={src}
                      className={`text-[10px] px-1.5 py-0.5 rounded border ${sMeta.bg} ${sMeta.border} ${sMeta.text}`}
                    >
                      {sMeta.label}
                    </span>
                  );
                })}
              </div>
              <h3
                data-testid="conv-detail-title"
                className="text-base font-semibold text-slate-100 break-words leading-snug"
              >
                {topic.title}
              </h3>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                <span>
                  更新人：{topic.updated_by_name} ({topic.updated_by_role})
                </span>
                <span>更新于 {formatRelativeTime(topic.updated_at)}</span>
                <span className="font-mono text-slate-500 truncate max-w-[200px]">
                  ID: {topic.id}
                </span>
              </div>
            </div>
          </div>

          {/* 4-State Status Selector (Write Role Only) */}
          {canWrite && (
            <div className="flex items-center gap-1.5 shrink-0">
              <label className="text-[11px] text-slate-400 hidden sm:inline">
                状态
              </label>
              <select
                data-testid="conv-detail-status-select"
                aria-label="切换议题状态"
                disabled={updatingStatus}
                value={topic.status}
                onChange={(e) =>
                  handleStatusChange(e.target.value as ConversationTopicStatus)
                }
                className="min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70 cursor-pointer"
              >
                {CONVERSATION_STATUS_LIST.map((st) => (
                  <option key={st} value={st}>
                    {CONVERSATION_STATUS_META[st].label} ({st})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Linked Tickets & Knowledge Proposal & Tags */}
        {(topic.linked_task_keys.length > 0 ||
          topic.linked_knowledge_proposal_id ||
          topic.tags.length > 0) && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {topic.linked_task_keys.map((key) => {
              const href = buildTaskHref(key);
              return (
                <a
                  key={key}
                  href={href}
                  data-testid={`conv-linked-task-${key}`}
                  onClick={(e) => {
                    if (isPlainLeftClick(e)) {
                      e.preventDefault();
                      onSelectTask(key);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/45 font-mono text-xs font-semibold text-emerald-200 transition"
                >
                  <Ticket className="w-3.5 h-3.5 shrink-0" />
                  <span>{key}</span>
                  <ExternalLink className="w-3 h-3 opacity-75" />
                </a>
              );
            })}

            {topic.linked_knowledge_proposal_id && (
              <span
                data-testid="conv-linked-knowledge-badge"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/15 border border-indigo-400/40 text-xs text-indigo-200"
              >
                <BookOpen className="w-3.5 h-3.5 shrink-0" />
                已沉淀知识库候选
                <span className="font-mono text-[10px] text-indigo-300/80">
                  ({topic.linked_knowledge_proposal_id.slice(0, 8)})
                </span>
              </span>
            )}

            {topic.tags.map((t) => (
              <span
                key={t}
                className="text-[11px] px-2 py-0.5 rounded-full bg-[#0b0e14] border border-[#232c3d] text-slate-300"
              >
                #{t}
              </span>
            ))}
          </div>
        )}

        {/* Action Toolbar (Hidden for Read-Only Member/Worker) */}
        {canWrite && (
          <div
            data-testid="conv-detail-write-actions"
            className="flex flex-wrap items-center gap-2 pt-1"
          >
            <button
              type="button"
              data-testid="conv-action-merge-btn"
              onClick={onOpenMerge}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#2d394f] text-xs font-medium text-slate-100 cursor-pointer"
            >
              <GitMerge className="w-3.5 h-3.5 text-sky-400" />
              增量合并/补充
            </button>

            <button
              type="button"
              data-testid="conv-action-convert-ticket-btn"
              onClick={onOpenConvertTicket}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/18 hover:bg-emerald-500/28 border border-emerald-400/50 text-xs font-semibold text-emerald-100 cursor-pointer"
            >
              <Ticket className="w-3.5 h-3.5 text-emerald-300" />
              转为 Ticket
            </button>

            <button
              type="button"
              data-testid="conv-action-promote-knowledge-btn"
              onClick={onOpenPromoteKnowledge}
              className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/18 hover:bg-indigo-500/28 border border-indigo-400/50 text-xs font-semibold text-indigo-100 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-indigo-300" />
              沉淀知识库候选
            </button>

            {!isDeleteProtected && (
              confirmDelete ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="conv-action-delete-confirm"
                    disabled={deleting}
                    onClick={handleDelete}
                    className="min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    {deleting ? '删除中...' : '确认删除'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="conv-action-delete-btn"
                  onClick={() => setConfirmDelete(true)}
                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] hover:bg-rose-500/12 border border-[#232c3d] hover:border-rose-500/40 text-xs text-slate-400 hover:text-rose-200 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  删除
                </button>
              )
            )}
          </div>
        )}
      </div>

      {actionError && (
        <div
          data-testid="conv-detail-action-error"
          className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="break-words">{actionError}</span>
        </div>
      )}

      {/* Distilled Summary (MarkdownRenderer 100% reused from Knowledge Base) */}
      <section
        data-testid="conv-detail-summary-section"
        className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2"
      >
        <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
          <BookOpen className="w-3.5 h-3.5 text-sky-400" />
          精炼议题摘要
        </div>
        <div className="text-xs text-slate-200 leading-relaxed min-w-0 break-words">
          <MarkdownRenderer content={topic.summary} />
        </div>
      </section>

      {/* N:M Linked Message Excerpts + One-Click Context Window */}
      <section data-testid="conv-detail-excerpts-section" className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <MessageSquareQuote className="w-3.5 h-3.5 text-indigo-400" />
            N:M 交叉关联摘录原文
            <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-[#161c28] border border-[#232c3d] text-slate-400 tabular-nums">
              {topic.messages.length}
            </span>
          </div>
        </div>

        {topic.messages.length === 0 ? (
          <div className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-500">
            暂未挂载原始对话消息，可在「原始时间线」视图中将单条消息交叉拆分挂入本议题。
          </div>
        ) : (
          <div className="space-y-2.5">
            {topic.messages.map((m) => {
              const sMeta = CONVERSATION_SOURCE_META[m.source];
              const isFullExpanded = Boolean(expandedFullIds[m.link_id]);
              const isContextOpen = Boolean(openContextIds[m.message_id]);
              const ctxWindow = contextWindows[m.message_id];
              const isLoadingCtx = loadingContextId === m.message_id;

              return (
                <div
                  key={m.link_id}
                  data-testid={`conv-excerpt-card-${m.external_msg_id}`}
                  className="p-3.5 rounded-xl bg-[#0e131b] border border-[#232c3d] space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] min-w-0">
                      <span
                        className={`px-1.5 py-0.2 rounded border ${sMeta.bg} ${sMeta.border} ${sMeta.text}`}
                      >
                        {sMeta.label}
                      </span>
                      <span className="font-semibold text-slate-200">{m.sender}</span>
                      <span className="font-mono text-slate-500">
                        {formatDateTime(m.sent_at)}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        #{m.external_msg_id}
                      </span>
                      {m.start_offset !== null && m.end_offset !== null && (
                        <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-400">
                          offset {m.start_offset}..{m.end_offset}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {m.content !== m.excerpt && (
                        <button
                          type="button"
                          data-testid={`conv-toggle-full-${m.external_msg_id}`}
                          onClick={() =>
                            setExpandedFullIds((prev) => ({
                              ...prev,
                              [m.link_id]: !prev[m.link_id],
                            }))
                          }
                          className="min-h-[36px] md:min-h-0 px-2 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px] text-slate-300 hover:text-sky-300 cursor-pointer"
                        >
                          {isFullExpanded ? '收起原消息' : '查看原消息全文'}
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid={`conv-expand-context-${m.external_msg_id}`}
                        disabled={isLoadingCtx}
                        onClick={() => handleToggleContext(m.message_id)}
                        className="min-h-[36px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/12 hover:bg-sky-500/20 border border-sky-500/35 text-[11px] text-sky-200 cursor-pointer"
                      >
                        {isLoadingCtx ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : isContextOpen ? (
                          <ChevronDown className="w-3 h-3" />
                        ) : (
                          <ChevronRight className="w-3 h-3" />
                        )}
                        {isContextOpen ? '收起前后文' : '展开前后文'}
                      </button>
                    </div>
                  </div>

                  {/* Highlighted Excerpt for This Topic */}
                  <div
                    data-testid={`conv-excerpt-text-${m.external_msg_id}`}
                    className="px-3 py-2 rounded-lg bg-indigo-500/10 border-l-2 border-l-indigo-400 text-xs text-slate-100 whitespace-pre-wrap break-words leading-relaxed"
                  >
                    {m.excerpt}
                  </div>

                  {/* Optional Full Message Content */}
                  {isFullExpanded && (
                    <div className="p-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        原消息完整内容
                      </div>
                      <div className="text-xs text-slate-300 whitespace-pre-wrap break-words leading-relaxed">
                        {m.content}
                      </div>
                    </div>
                  )}

                  {/* On-Demand Context Window (before / target / after) */}
                  {isContextOpen && ctxWindow && (
                    <div
                      data-testid={`conv-context-window-${m.external_msg_id}`}
                      className="p-3 rounded-lg bg-[#0b0e14] border border-[#2d394f] space-y-2"
                    >
                      <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                        <span>
                          前后文窗口（前 {ctxWindow.before.length} 条 / 后{' '}
                          {ctxWindow.after.length} 条 · thread:{' '}
                          {ctxWindow.thread_key || 'default'}）
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {ctxWindow.before.map((bm) => (
                          <div
                            key={bm.id}
                            className="px-2.5 py-1.5 rounded bg-[#11161f] border border-[#232c3d]/70 text-[11px] text-slate-400"
                          >
                            <span className="font-semibold text-slate-300 mr-1.5">
                              {bm.sender}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500 mr-2">
                              {formatDateTime(bm.sent_at)}
                            </span>
                            <span className="break-words">{bm.content}</span>
                          </div>
                        ))}
                        <div className="px-2.5 py-2 rounded bg-sky-500/12 border border-sky-400/45 text-xs text-slate-100">
                          <span className="font-mono text-[10px] px-1 py-0.2 rounded bg-sky-400 text-slate-950 font-bold mr-1.5">
                            当前
                          </span>
                          <span className="font-semibold text-sky-200 mr-1.5">
                            {ctxWindow.target.sender}
                          </span>
                          <span className="break-words">{ctxWindow.target.content}</span>
                        </div>
                        {ctxWindow.after.map((am) => (
                          <div
                            key={am.id}
                            className="px-2.5 py-1.5 rounded bg-[#11161f] border border-[#232c3d]/70 text-[11px] text-slate-400"
                          >
                            <span className="font-semibold text-slate-300 mr-1.5">
                              {am.sender}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500 mr-2">
                              {formatDateTime(am.sent_at)}
                            </span>
                            <span className="break-words">{am.content}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Evolution Revision Timeline */}
      <section data-testid="conv-detail-revisions-section" className="space-y-2.5">
        <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
          <History className="w-3.5 h-3.5 text-cyan-400" />
          演进修订时间线
          <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-[#161c28] border border-[#232c3d] text-slate-400 tabular-nums">
            {topic.revisions.length}
          </span>
        </div>

        {topic.revisions.length === 0 ? (
          <div className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-500">
            暂无演进记录
          </div>
        ) : (
          <div className="relative pl-4 border-l border-[#232c3d] space-y-2.5">
            {topic.revisions.map((rev) => {
              const actionMeta = CONVERSATION_REVISION_ACTION_LABELS[rev.action] ?? {
                label: rev.action,
                badgeClass: 'bg-slate-500/15 border-slate-500/40 text-slate-300',
              };
              const isExpanded = Boolean(expandedRevisionIds[rev.id]);
              return (
                <div
                  key={rev.id}
                  data-testid={`conv-revision-v${rev.version}`}
                  className="relative p-3 rounded-xl bg-[#0e131b] border border-[#232c3d] space-y-1.5"
                >
                  <span className="absolute -left-[21px] top-4 w-2.5 h-2.5 rounded-full bg-[#11161f] border-2 border-cyan-400" />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-mono font-bold text-cyan-300">
                        v{rev.version}
                      </span>
                      <span
                        className={`px-1.5 py-0.2 rounded border text-[10px] font-medium ${actionMeta.badgeClass}`}
                      >
                        {actionMeta.label}
                      </span>
                      <span className="text-slate-300">
                        {rev.actor_name} ({rev.actor_role})
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[10px] text-slate-500 font-mono">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatDateTime(rev.created_at)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedRevisionIds((prev) => ({
                            ...prev,
                            [rev.id]: !prev[rev.id],
                          }))
                        }
                        className="text-sky-400 hover:underline cursor-pointer"
                      >
                        {isExpanded ? '收起快照' : '查看快照'}
                      </button>
                    </div>
                  </div>
                  {rev.change_summary && (
                    <div className="text-xs text-slate-300 break-words">
                      {rev.change_summary}
                    </div>
                  )}
                  {isExpanded && (
                    <div className="mt-1.5 p-2.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-300 whitespace-pre-wrap break-words">
                      {rev.summary}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
