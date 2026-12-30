import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  GitMerge,
  History,
  Link2,
  Loader2,
  MessageSquareQuote,
  MessagesSquare,
  PowerOff,
  RefreshCw,
  Route,
  Sparkles,
  Ticket,
  Trash2,
  Unlink,
} from 'lucide-react';
import type {
  ConversationMessageContextWindowDTO,
  ConversationTopicChatBindingDTO,
  ConversationTopicDetailDTO,
  ConversationTopicStatus,
  ProjectDTO,
} from '@agent-pm/shared';
import { api } from '../api';
import {
  CONVERSATION_CATEGORY_META,
  CONVERSATION_CHAT_STATUS_META,
  CONVERSATION_REVISION_ACTION_LABELS,
  CONVERSATION_ROUTE_SCENARIO_META,
  CONVERSATION_SOURCE_META,
  CONVERSATION_STATUS_LIST,
  CONVERSATION_STATUS_META,
  applyBindingUpdateToTopicDetail,
  copyTextToClipboard,
  formatConversationApiError,
  getRouteActionMeta,
  getRouteStatusMeta,
  resolveDisplayTargetBot,
  resolveEffectiveChatStatus,
  shouldPromptLinkedChatClose,
} from '../conversationsClient';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import { formatDateTime, formatRelativeTime } from '../utils';
import { LinkedChatCloseModal } from './ConversationModals';
import { MarkdownRenderer } from './MarkdownRenderer';

interface ConversationTopicDetailProps {
  project: ProjectDTO;
  topic: ConversationTopicDetailDTO | null;
  loading: boolean;
  routesLoading?: boolean;
  canWrite: boolean;
  onSelectTask: (taskKey: string) => void;
  onOpenMerge: () => void;
  onOpenManageBinding: () => void;
  onOpenConvertTicket: () => void;
  onOpenPromoteKnowledge: () => void;
  onStatusChanged: (updated: ConversationTopicDetailDTO) => void;
  onBindingChanged: (binding: ConversationTopicChatBindingDTO, message: string) => void;
  onRefreshRoutes: () => void;
  onDeleted: (topicId: string) => void;
  onMobileBack?: () => void;
}

export function ConversationTopicDetail({
  project,
  topic,
  loading,
  routesLoading = false,
  canWrite,
  onSelectTask,
  onOpenMerge,
  onOpenManageBinding,
  onOpenConvertTicket,
  onOpenPromoteKnowledge,
  onStatusChanged,
  onBindingChanged,
  onRefreshRoutes,
  onDeleted,
  onMobileBack,
}: ConversationTopicDetailProps) {
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // APM-49: Independent conversation binding & route timeline UI state
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmBindingAction, setConfirmBindingAction] = useState<
    'unbind' | 'close' | null
  >(null);
  const [bindingActionBusy, setBindingActionBusy] = useState(false);
  const [pendingLinkedCloseStatus, setPendingLinkedCloseStatus] =
    useState<ConversationTopicStatus | null>(null);
  const [linkedCloseSubmitting, setLinkedCloseSubmitting] = useState(false);
  const [linkedCloseError, setLinkedCloseError] = useState<string | null>(null);
  const [routesCollapsed, setRoutesCollapsed] = useState(false);
  const [expandedHandoffIds, setExpandedHandoffIds] = useState<Record<string, boolean>>({});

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
    setCopiedKey(null);
    setConfirmBindingAction(null);
    setBindingActionBusy(false);
    setPendingLinkedCloseStatus(null);
    setLinkedCloseSubmitting(false);
    setLinkedCloseError(null);
    setRoutesCollapsed(false);
    setExpandedHandoffIds({});
    setExpandedFullIds({});
    setContextWindows({});
    setOpenContextIds({});
    setLoadingContextId(null);
    setExpandedRevisionIds({});
  }, [project.id, topic?.id]);

  async function handleCopyText(key: string, text: string) {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1800);
    }
  }

  async function handleStatusChange(nextStatus: ConversationTopicStatus) {
    if (!canWrite || !topic || nextStatus === topic.status) return;
    // AC-3: Prompt linked close confirmation when resolving/parking an active-bound topic
    if (shouldPromptLinkedChatClose(topic.status, nextStatus, topic.chat_status)) {
      setLinkedCloseError(null);
      setPendingLinkedCloseStatus(nextStatus);
      return;
    }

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

  async function handleConfirmLinkedClose(closeChat: boolean) {
    if (!canWrite || !topic || !pendingLinkedCloseStatus) return;
    setLinkedCloseSubmitting(true);
    setLinkedCloseError(null);
    try {
      let updated = await api.conversations.updateTopicStatus(project.id, topic.id, {
        status: pendingLinkedCloseStatus,
      });
      if (closeChat) {
        const binding = await api.conversations.manageTopicBinding(
          project.id,
          topic.id,
          {
            action: 'close',
            reason: `议题状态切换为 ${pendingLinkedCloseStatus}，同步标记独立对话已关闭`,
          },
        );
        updated = applyBindingUpdateToTopicDetail(updated, binding);
        setPendingLinkedCloseStatus(null);
        onStatusChanged(updated);
        onBindingChanged(
          binding,
          `议题已切换为「${CONVERSATION_STATUS_META[pendingLinkedCloseStatus].label}」，并同步将独立对话标记为已关闭`,
        );
      } else {
        setPendingLinkedCloseStatus(null);
        onStatusChanged(updated);
      }
    } catch (err) {
      setLinkedCloseError(
        formatConversationApiError(err, '更新状态或关闭独立对话失败').message,
      );
    } finally {
      setLinkedCloseSubmitting(false);
    }
  }

  async function handleQuickBindingAction(action: 'unbind' | 'close') {
    if (!canWrite || !topic) return;
    setBindingActionBusy(true);
    setActionError(null);
    try {
      const binding = await api.conversations.manageTopicBinding(project.id, topic.id, {
        action,
      });
      setConfirmBindingAction(null);
      onBindingChanged(
        binding,
        action === 'unbind'
          ? '已解绑独立对话（状态已置为 unbound）'
          : '已将独立对话标记为关闭（状态已置为 closed）',
      );
    } catch (err) {
      setActionError(
        formatConversationApiError(
          err,
          action === 'unbind' ? '解绑独立对话失败' : '标记独立对话关闭失败',
        ).message,
      );
    } finally {
      setBindingActionBusy(false);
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
  const effectiveChatStatus = resolveEffectiveChatStatus(topic.chat_status);
  const chatStatusMeta = CONVERSATION_CHAT_STATUS_META[effectiveChatStatus];
  const displayTargetBot = resolveDisplayTargetBot(project.id, topic.target_bot);
  const hasBoundChat = Boolean(topic.orca_chat_id);
  const canMarkClosed =
    effectiveChatStatus !== 'closed' &&
    (hasBoundChat ||
      effectiveChatStatus === 'active' ||
      effectiveChatStatus === 'failed');
  const canUnbindChat = hasBoundChat || effectiveChatStatus !== 'unbound';
  const safeRoutes = (topic.routes ?? []).filter(
    (r) => r.project_id === project.id,
  );
  const isDeleteProtected =
    topic.status === 'ticketed' || topic.linked_task_keys.length > 0;

  return (
    <div data-testid="conv-topic-detail" className="space-y-4 min-w-0 max-w-full">
      {/* Header & Metadata */}
      <div className="space-y-3 pb-3.5 border-b border-[#232c3d]">
        {onMobileBack && (
          <div className="flex lg:hidden items-center justify-between gap-2">
            <button
              type="button"
              data-testid="conv-mobile-back-btn"
              onClick={onMobileBack}
              className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-200 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              返回列表
            </button>
          </div>
        )}
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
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
              <span
                data-testid="conv-detail-chat-status-badge"
                data-chat-status={effectiveChatStatus}
                className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border ${chatStatusMeta.bg} ${chatStatusMeta.border} ${chatStatusMeta.text}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${chatStatusMeta.dot}`} />
                {chatStatusMeta.label} ({effectiveChatStatus})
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

          {/* 4-State Status Selector (Write Role Only) */}
          {canWrite && (
            <div className="flex items-center gap-1.5 shrink-0">
              <label className="text-[11px] text-slate-400">状态</label>
              <select
                data-testid="conv-detail-status-select"
                aria-label="切换议题状态"
                disabled={updatingStatus}
                value={topic.status}
                onChange={(e) =>
                  handleStatusChange(e.target.value as ConversationTopicStatus)
                }
                className="flex-1 sm:flex-initial min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70 cursor-pointer"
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

        {/* Independent Conversation Binding Card (APM-49 AC-1 & AC-3) */}
        <div
          data-testid="conv-binding-card"
          className="p-3.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-2.5 min-w-0 max-w-full"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <Bot className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span className="text-xs font-semibold text-slate-200">
                独立对话绑定
              </span>
              <span
                data-testid="conv-detail-target-bot"
                className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#161c28] border border-[#2d394f] text-sky-200 break-all"
              >
                {displayTargetBot}
              </span>
              {!topic.target_bot && (
                <span className="text-[10px] text-slate-500">(默认主总管)</span>
              )}
            </div>

            {canWrite && (
              <div
                data-testid="conv-binding-write-actions"
                className="flex flex-wrap items-center gap-1.5"
              >
                <button
                  type="button"
                  data-testid="conv-binding-rebind-btn"
                  disabled={bindingActionBusy}
                  onClick={() => {
                    setConfirmBindingAction(null);
                    onOpenManageBinding();
                  }}
                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 md:py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#2d394f] text-[11px] font-medium text-sky-200 cursor-pointer"
                >
                  <Link2 className="w-3 h-3 shrink-0" />
                  {hasBoundChat && effectiveChatStatus !== 'unbound'
                    ? '换绑会话'
                    : '手工绑定'}
                </button>

                {canMarkClosed &&
                  (confirmBindingAction === 'close' ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="conv-binding-close-confirm"
                        disabled={bindingActionBusy}
                        onClick={() => void handleQuickBindingAction('close')}
                        className="min-h-[44px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px] cursor-pointer"
                      >
                        {bindingActionBusy ? '处理中...' : '确认标记关闭'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmBindingAction(null)}
                        className="min-h-[44px] md:min-h-0 px-2 py-1.5 md:py-1 rounded-lg bg-[#161c28] border border-[#232c3d] text-[11px] text-slate-300 cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid="conv-binding-close-btn"
                      disabled={bindingActionBusy}
                      onClick={() => setConfirmBindingAction('close')}
                      className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 md:py-1 rounded-lg bg-[#11161f] hover:bg-amber-500/12 border border-[#232c3d] hover:border-amber-500/40 text-[11px] text-amber-200 cursor-pointer"
                    >
                      <PowerOff className="w-3 h-3 shrink-0" />
                      标记已关闭
                    </button>
                  ))}

                {canUnbindChat &&
                  (confirmBindingAction === 'unbind' ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="conv-binding-unbind-confirm"
                        disabled={bindingActionBusy}
                        onClick={() => void handleQuickBindingAction('unbind')}
                        className="min-h-[44px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 font-semibold text-[11px] cursor-pointer"
                      >
                        {bindingActionBusy ? '处理中...' : '确认解绑'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmBindingAction(null)}
                        className="min-h-[44px] md:min-h-0 px-2 py-1.5 md:py-1 rounded-lg bg-[#161c28] border border-[#232c3d] text-[11px] text-slate-300 cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid="conv-binding-unbind-btn"
                      disabled={bindingActionBusy}
                      onClick={() => setConfirmBindingAction('unbind')}
                      className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 md:py-1 rounded-lg bg-[#11161f] hover:bg-rose-500/12 border border-[#232c3d] hover:border-rose-500/40 text-[11px] text-slate-300 hover:text-rose-200 cursor-pointer"
                    >
                      <Unlink className="w-3 h-3 shrink-0" />
                      解绑
                    </button>
                  ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
            <div className="min-w-0 space-y-0.5">
              <div className="text-[10px] text-slate-500">独立对话标题</div>
              <div
                data-testid="conv-detail-chat-title"
                className="text-slate-200 font-medium break-words"
              >
                {topic.chat_title || '尚未绑定独立对话'}
              </div>
            </div>

            <div className="min-w-0 space-y-0.5">
              <div className="text-[10px] text-slate-500">orca_chat_id</div>
              {topic.orca_chat_id ? (
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <code
                    data-testid="conv-detail-orca-chat-id"
                    className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#11161f] border border-[#232c3d] text-slate-200 break-all"
                  >
                    {topic.orca_chat_id}
                  </code>
                  <button
                    type="button"
                    data-testid="conv-detail-copy-chat-id-btn"
                    data-copied={copiedKey === 'detail-chat-id' ? 'true' : 'false'}
                    onClick={() =>
                      void handleCopyText('detail-chat-id', topic.orca_chat_id!)
                    }
                    className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#2d394f] text-[11px] text-slate-200 cursor-pointer shrink-0"
                    title="一键复制 orca_chat_id"
                  >
                    {copiedKey === 'detail-chat-id' ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" />
                        <span className="text-emerald-300">已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3 text-slate-400" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                </div>
              ) : (
                <div
                  data-testid="conv-detail-orca-chat-id"
                  className="font-mono text-slate-500"
                >
                  未分配
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-slate-400 font-mono pt-1 border-t border-[#232c3d]/70">
            {topic.source_group_id && (
              <span className="break-all">来源群：{topic.source_group_id}</span>
            )}
            <span>
              最近路由：
              {topic.last_routed_at
                ? `${formatDateTime(topic.last_routed_at)} (${formatRelativeTime(topic.last_routed_at)})`
                : '尚无路由'}
            </span>
            {topic.chat_bound_at && (
              <span>绑定于：{formatDateTime(topic.chat_bound_at)}</span>
            )}
            {topic.chat_closed_at && (
              <span>关闭于：{formatDateTime(topic.chat_closed_at)}</span>
            )}
          </div>
        </div>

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

      {/* On-Demand Independent Chat & Group Route Timeline (APM-49 AC-2) */}
      <section
        data-testid="conv-detail-routes-section"
        className="space-y-2.5 min-w-0 max-w-full"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            data-testid="conv-routes-toggle-btn"
            onClick={() => setRoutesCollapsed((v) => !v)}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200 hover:text-sky-200 cursor-pointer"
          >
            {routesCollapsed ? (
              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            <Route className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>独立对话与群聊路由流水</span>
            <span
              data-testid="conv-routes-count"
              className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-[#161c28] border border-[#232c3d] text-slate-400 tabular-nums"
            >
              {safeRoutes.length}
            </span>
          </button>

          <button
            type="button"
            data-testid="conv-routes-refresh-btn"
            disabled={routesLoading}
            onClick={onRefreshRoutes}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-[11px] text-slate-300 cursor-pointer"
            title="按需刷新路由流水"
          >
            <RefreshCw
              className={`w-3 h-3 ${routesLoading ? 'animate-spin text-sky-400' : ''}`}
            />
            <span>刷新流水</span>
          </button>
        </div>

        {!routesCollapsed &&
          (routesLoading && safeRoutes.length === 0 ? (
            <div className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] flex items-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
              <span>按需拉取群聊路由投递流水...</span>
            </div>
          ) : safeRoutes.length === 0 ? (
            <div
              data-testid="conv-routes-empty"
              className="p-4 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-500"
            >
              该议题暂无群聊拆分路由投递记录。当项目群消息经路由引擎拆分并投递至{' '}
              <span className="font-mono text-slate-400">{displayTargetBot}</span>{' '}
              后，历次投递流水将在此展示。
            </div>
          ) : (
            <div className="relative pl-4 border-l border-[#232c3d] space-y-2.5">
              {safeRoutes.map((route) => {
                const actionMeta = getRouteActionMeta(route.action);
                const statusBadge = getRouteStatusMeta(route.status);
                const scenarioMeta = CONVERSATION_ROUTE_SCENARIO_META[route.scenario];
                const routeTime =
                  route.completed_at ?? route.dispatched_at ?? route.created_at;
                const handoffOpen = Boolean(expandedHandoffIds[route.id]);
                const copyIdKey = `route-chat-${route.id}`;

                return (
                  <div
                    key={route.id}
                    data-testid={`conv-route-item-${route.id}`}
                    data-route-action={route.action}
                    data-route-status={route.status}
                    className="relative p-3.5 rounded-xl bg-[#0e131b] border border-[#232c3d] space-y-2 min-w-0 max-w-full"
                  >
                    <span
                      className={`absolute -left-[21px] top-4 w-2.5 h-2.5 rounded-full bg-[#11161f] border-2 ${
                        route.status === 'failed'
                          ? 'border-rose-400'
                          : route.status === 'sent'
                            ? 'border-emerald-400'
                            : 'border-sky-400'
                      }`}
                    />

                    {/* Top badges & timestamp */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] min-w-0">
                        <span
                          data-testid={`conv-route-action-${route.id}`}
                          className={`px-2 py-0.5 rounded border text-[10px] font-medium ${actionMeta.badgeClass}`}
                        >
                          {actionMeta.label} ({actionMeta.shortCode})
                        </span>
                        {scenarioMeta && (
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] ${scenarioMeta.badgeClass}`}
                          >
                            {scenarioMeta.label}
                          </span>
                        )}
                        <span
                          data-testid={`conv-route-status-${route.id}`}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium ${statusBadge.bg} ${statusBadge.border} ${statusBadge.text}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dot}`} />
                          {statusBadge.label} ({route.status})
                        </span>
                        {route.retry_count > 0 && (
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-amber-500/12 border border-amber-500/35 text-amber-200">
                            重试 {route.retry_count} 次
                          </span>
                        )}
                      </div>

                      <span className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-400 shrink-0">
                        <Clock className="w-3 h-3" />
                        {formatDateTime(routeTime)}
                      </span>
                    </div>

                    {/* Metadata line: source group, source msg, target bot, chat id */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                      <span className="break-all">
                        源群聊：
                        <code className="font-mono text-slate-200 ml-0.5">
                          {route.source_group_id}
                        </code>
                      </span>
                      <span className="font-mono text-[10px] text-slate-500 break-all">
                        消息 #{route.source_message_id}
                      </span>
                      <span className="break-all">
                        Bot：
                        <code className="font-mono text-sky-300 ml-0.5">
                          {route.target_bot}
                        </code>
                      </span>
                      {route.orca_chat_id && (
                        <span className="inline-flex flex-wrap items-center gap-1 break-all">
                          <span>会话：</span>
                          <code className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-200">
                            {route.orca_chat_id}
                          </code>
                          <button
                            type="button"
                            data-testid={`conv-route-copy-chat-${route.id}`}
                            onClick={() =>
                              void handleCopyText(copyIdKey, route.orca_chat_id!)
                            }
                            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2 md:px-1.5 py-1 md:py-0.5 rounded bg-[#161c28] border border-[#232c3d] text-[10px] text-slate-300 hover:text-sky-200 cursor-pointer"
                            title="复制会话 ID"
                          >
                            {copiedKey === copyIdKey ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>{copiedKey === copyIdKey ? '已复制' : '复制'}</span>
                          </button>
                        </span>
                      )}
                      {route.previous_orca_chat_id && (
                        <span className="font-mono text-[10px] text-amber-300/90 break-all">
                          原关闭会话：{route.previous_orca_chat_id}
                        </span>
                      )}
                    </div>

                    {/* Clean split excerpt */}
                    <div
                      data-testid={`conv-route-excerpt-${route.id}`}
                      className="px-3 py-2 rounded-lg bg-indigo-500/10 border-l-2 border-l-indigo-400 text-xs text-slate-100 whitespace-pre-wrap break-words leading-relaxed"
                    >
                      {route.excerpt}
                    </div>

                    {/* Optional handoff summary on rebuild */}
                    {route.handoff_summary && (
                      <div className="space-y-1">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedHandoffIds((prev) => ({
                              ...prev,
                              [route.id]: !prev[route.id],
                            }))
                          }
                          className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 text-[11px] text-amber-300 hover:underline cursor-pointer"
                        >
                          {handoffOpen ? (
                            <ChevronDown className="w-3 h-3" />
                          ) : (
                            <ChevronRight className="w-3 h-3" />
                          )}
                          {handoffOpen ? '收起重建摘要上下文' : '查看重建摘要上下文 (handoff)'}
                        </button>
                        {handoffOpen && (
                          <div className="p-2.5 rounded-lg bg-[#0b0e14] border border-amber-500/30 text-xs text-slate-300 whitespace-pre-wrap break-words leading-relaxed">
                            {route.handoff_summary}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Failure error reason */}
                    {route.error_message && (
                      <div
                        data-testid={`conv-route-error-${route.id}`}
                        className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2"
                      >
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-300" />
                        <span className="break-words">
                          失败原因：{route.error_message}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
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

      {canWrite && (
        <LinkedChatCloseModal
          open={Boolean(pendingLinkedCloseStatus)}
          project={project}
          topic={topic}
          targetStatus={pendingLinkedCloseStatus}
          submitting={linkedCloseSubmitting}
          error={linkedCloseError}
          onConfirmCloseBoth={() => void handleConfirmLinkedClose(true)}
          onConfirmStatusOnly={() => void handleConfirmLinkedClose(false)}
          onCancel={() => {
            setPendingLinkedCloseStatus(null);
            setLinkedCloseError(null);
          }}
        />
      )}
    </div>
  );
}
