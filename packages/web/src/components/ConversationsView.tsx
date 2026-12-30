import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  MessagesSquare,
  Plus,
  RefreshCw,
  Search,
  Ticket,
  X,
} from 'lucide-react';
import type {
  ConversationArchiveStatusDTO,
  ConversationChatStatus,
  ConversationMessageContextWindowDTO,
  ConversationMessageDTO,
  ConversationMessageSnippetDTO,
  ConversationMessageSource,
  ConversationTopicCategory,
  ConversationTopicChatBindingDTO,
  ConversationTopicDetailDTO,
  ConversationTopicStatus,
  ConversationTopicSummaryDTO,
  ProjectDTO,
} from '@agent-pm/shared';
import { api } from '../api';
import {
  CONVERSATION_CATEGORY_LIST,
  CONVERSATION_CATEGORY_META,
  CONVERSATION_CHAT_STATUS_LIST,
  CONVERSATION_CHAT_STATUS_META,
  CONVERSATION_SOURCE_LIST,
  CONVERSATION_SOURCE_META,
  CONVERSATION_STATUS_LIST,
  CONVERSATION_STATUS_META,
  applyBindingUpdateToTopicDetail,
  applyBindingUpdateToTopicSummary,
  copyTextToClipboard,
  formatConversationApiError,
  isConversationResponseForActiveProject,
  mergeTopicDetailPreservingRoutes,
  resolveDisplayTargetBot,
  resolveEffectiveChatStatus,
} from '../conversationsClient';
import { isAbortError } from '../humanQueueState';
import { buildTaskHref, isPlainLeftClick } from '../routing';
import { formatDateTime, formatRelativeTime } from '../utils';
import {
  ConvertToTicketModal,
  CrossLinkMessageModal,
  ManageChatBindingModal,
  ManualIngestModal,
  PromoteToKnowledgeModal,
  UpsertTopicModal,
} from './ConversationModals';
import { ConversationTopicDetail } from './ConversationTopicDetail';

type ViewMode = 'topics' | 'timeline';
type MobilePane = 'list' | 'detail';

interface ConversationsViewProps {
  project: ProjectDTO;
  canWrite: boolean;
  currentUserName: string;
  routeTopicId: string | null;
  onSelectTopicRoute: (topicId: string | null, options?: { replace?: boolean }) => void;
  onSelectTask: (taskKey: string) => void;
  onDataMutated?: () => void;
}

export function ConversationsView({
  project,
  canWrite,
  currentUserName,
  routeTopicId,
  onSelectTopicRoute,
  onSelectTask,
  onDataMutated,
}: ConversationsViewProps) {
  const projectId = project.id;

  // Dual perspective & mobile pane
  const [viewMode, setViewMode] = useState<ViewMode>('topics');
  const [mobilePane, setMobilePane] = useState<MobilePane>(() =>
    routeTopicId ? 'detail' : 'list',
  );

  // Filters (NO 5s polling!)
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<ConversationTopicCategory | ''>('');
  const [statusFilter, setStatusFilter] = useState<ConversationTopicStatus | ''>('');
  const [chatStatusFilter, setChatStatusFilter] = useState<ConversationChatStatus | ''>('');
  const [sourceFilter, setSourceFilter] = useState<ConversationMessageSource | ''>('');
  const [unlinkedOnly, setUnlinkedOnly] = useState(false);

  // List-card copy feedback
  const [copiedListTopicId, setCopiedListTopicId] = useState<string | null>(null);

  // Archive overview counts
  const [archiveStatus, setArchiveStatus] = useState<ConversationArchiveStatusDTO | null>(
    null,
  );

  // Hop 1: Lightweight Topic Summaries
  const [topics, setTopics] = useState<ConversationTopicSummaryDTO[]>([]);
  const [topicsTotal, setTopicsTotal] = useState(0);
  const [loadingTopics, setLoadingTopics] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  // Hop 2: On-Demand Topic Detail & Route Timeline
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(routeTopicId);
  const [topicDetail, setTopicDetail] = useState<ConversationTopicDetailDTO | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadingRoutes, setLoadingRoutes] = useState(false);

  // Raw Timeline Messages & Search Snippets
  const [messages, setMessages] = useState<ConversationMessageDTO[]>([]);
  const [messagesTotal, setMessagesTotal] = useState(0);
  const [searchMessageHits, setSearchMessageHits] = useState<
    ConversationMessageSnippetDTO[]
  >([]);
  const [loadingMessages, setLoadingMessages] = useState(false);

  // Timeline context window expansion
  const [timelineContexts, setTimelineContexts] = useState<
    Record<string, ConversationMessageContextWindowDTO>
  >({});
  const [timelineOpenContextIds, setTimelineOpenContextIds] = useState<
    Record<string, boolean>
  >({});
  const [timelineLoadingCtxId, setTimelineLoadingCtxId] = useState<string | null>(null);

  // Modals (Write roles only)
  const [showManualIngest, setShowManualIngest] = useState(false);
  const [showUpsertTopic, setShowUpsertTopic] = useState(false);
  const [upsertExistingTopic, setUpsertExistingTopic] =
    useState<ConversationTopicDetailDTO | null>(null);
  const [crossLinkMessage, setCrossLinkMessage] =
    useState<ConversationMessageDTO | null>(null);
  const [showConvertTicket, setShowConvertTicket] = useState(false);
  const [showPromoteKnowledge, setShowPromoteKnowledge] = useState(false);
  const [showManageBinding, setShowManageBinding] = useState(false);

  // Feedback toast banner
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
    taskKey?: string;
  } | null>(null);

  // Strict APM-30 project isolation & anti-race guards
  const activeProjectIdRef = useRef<string>(projectId);
  const topicsAbortRef = useRef<AbortController | null>(null);
  const topicsSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const routesAbortRef = useRef<AbortController | null>(null);
  const routesSeqRef = useRef(0);
  const messagesAbortRef = useRef<AbortController | null>(null);
  const messagesSeqRef = useRef(0);
  const statusAbortRef = useRef<AbortController | null>(null);
  const statusSeqRef = useRef(0);

  // Debounce search query (250ms)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Sync routeTopicId changes (e.g. browser back/forward)
  useEffect(() => {
    if (routeTopicId && routeTopicId !== selectedTopicId) {
      setViewMode('topics');
      setSelectedTopicId(routeTopicId);
      setMobilePane('detail');
    } else if (!routeTopicId && selectedTopicId && topicDetail?.project_id !== projectId) {
      setSelectedTopicId(null);
      setTopicDetail(null);
    }
  }, [routeTopicId, projectId]);

  // Immediately clear all project-scoped state & abort in-flight requests on project change
  useEffect(() => {
    if (activeProjectIdRef.current === projectId) return;
    activeProjectIdRef.current = projectId;
    topicsAbortRef.current?.abort();
    detailAbortRef.current?.abort();
    routesAbortRef.current?.abort();
    messagesAbortRef.current?.abort();
    statusAbortRef.current?.abort();
    topicsSeqRef.current += 1;
    detailSeqRef.current += 1;
    routesSeqRef.current += 1;
    messagesSeqRef.current += 1;
    statusSeqRef.current += 1;

    setArchiveStatus(null);
    setTopics([]);
    setTopicsTotal(0);
    setSelectedTopicId(null);
    setTopicDetail(null);
    setLoadingRoutes(false);
    setMessages([]);
    setMessagesTotal(0);
    setSearchMessageHits([]);
    setTimelineContexts({});
    setTimelineOpenContextIds({});
    setTimelineLoadingCtxId(null);
    setListError(null);
    setNotice(null);
    setSearchInput('');
    setDebouncedQuery('');
    setCategoryFilter('');
    setStatusFilter('');
    setChatStatusFilter('');
    setSourceFilter('');
    setUnlinkedOnly(false);
    setCopiedListTopicId(null);
    setMobilePane('list');
    setShowManualIngest(false);
    setShowUpsertTopic(false);
    setUpsertExistingTopic(null);
    setCrossLinkMessage(null);
    setShowConvertTicket(false);
    setShowPromoteKnowledge(false);
    setShowManageBinding(false);
  }, [projectId]);

  // Abort all requests on unmount
  useEffect(() => {
    return () => {
      topicsAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      routesAbortRef.current?.abort();
      messagesAbortRef.current?.abort();
      statusAbortRef.current?.abort();
    };
  }, []);

  const loadArchiveStatus = useCallback(async () => {
    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;
    const seq = ++statusSeqRef.current;

    try {
      const res = await api.conversations.status(projectId, {
        signal: controller.signal,
      });
      if (
        !isConversationResponseForActiveProject({
          expectedProjectId: projectId,
          activeProjectId: activeProjectIdRef.current,
          responseProjectId: res.project_id,
          expectedSeq: seq,
          currentSeq: statusSeqRef.current,
          aborted: controller.signal.aborted,
        })
      ) {
        return;
      }
      setArchiveStatus(res);
    } catch (err) {
      if (isAbortError(err)) return;
    }
  }, [projectId]);

  const loadTopics = useCallback(async () => {
    topicsAbortRef.current?.abort();
    const controller = new AbortController();
    topicsAbortRef.current = controller;
    const seq = ++topicsSeqRef.current;

    setLoadingTopics(true);
    setListError(null);
    try {
      const res = await api.conversations.listTopics(
        projectId,
        {
          query: debouncedQuery || undefined,
          category: categoryFilter || undefined,
          status: statusFilter || undefined,
          chat_status: chatStatusFilter || undefined,
          source: sourceFilter || undefined,
          limit: 100,
        },
        { signal: controller.signal },
      );
      if (
        !isConversationResponseForActiveProject({
          expectedProjectId: projectId,
          activeProjectId: activeProjectIdRef.current,
          responseProjectId: res.project_id,
          expectedSeq: seq,
          currentSeq: topicsSeqRef.current,
          aborted: controller.signal.aborted,
        })
      ) {
        return;
      }
      setTopics(res.topics);
      setTopicsTotal(res.total);
    } catch (err) {
      if (isAbortError(err) || topicsSeqRef.current !== seq) return;
      setListError(formatConversationApiError(err, '加载议题档案失败').message);
    } finally {
      if (topicsSeqRef.current === seq && !controller.signal.aborted) {
        setLoadingTopics(false);
      }
    }
  }, [projectId, debouncedQuery, categoryFilter, statusFilter, chatStatusFilter, sourceFilter]);

  const loadTopicDetail = useCallback(
    async (topicId: string) => {
      detailAbortRef.current?.abort();
      routesAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const seq = ++detailSeqRef.current;

      setLoadingDetail(true);
      try {
        const detail = await api.conversations.getTopic(
          projectId,
          topicId,
          { include_messages: true, include_revisions: true, include_routes: true },
          { signal: controller.signal },
        );
        if (
          !isConversationResponseForActiveProject({
            expectedProjectId: projectId,
            activeProjectId: activeProjectIdRef.current,
            responseProjectId: detail.project_id,
            expectedSeq: seq,
            currentSeq: detailSeqRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        setTopicDetail(detail);
      } catch (err) {
        if (isAbortError(err) || detailSeqRef.current !== seq) return;
        setTopicDetail(null);
        setListError(formatConversationApiError(err, '加载议题详情失败').message);
      } finally {
        if (detailSeqRef.current === seq && !controller.signal.aborted) {
          setLoadingDetail(false);
        }
      }
    },
    [projectId],
  );

  const loadTopicRoutes = useCallback(
    async (topicId: string) => {
      routesAbortRef.current?.abort();
      const controller = new AbortController();
      routesAbortRef.current = controller;
      const seq = ++routesSeqRef.current;

      setLoadingRoutes(true);
      try {
        const res = await api.conversations.listRoutes(
          projectId,
          { topic_id: topicId, limit: 50 },
          { signal: controller.signal },
        );
        if (
          !isConversationResponseForActiveProject({
            expectedProjectId: projectId,
            activeProjectId: activeProjectIdRef.current,
            responseProjectId: res.project_id,
            expectedSeq: seq,
            currentSeq: routesSeqRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        setTopicDetail((prev) =>
          prev && prev.id === topicId && prev.project_id === projectId
            ? { ...prev, routes: res.routes }
            : prev,
        );
      } catch (err) {
        if (isAbortError(err) || routesSeqRef.current !== seq) return;
        setNotice({
          type: 'error',
          text: formatConversationApiError(err, '刷新路由流水失败').message,
        });
      } finally {
        if (routesSeqRef.current === seq && !controller.signal.aborted) {
          setLoadingRoutes(false);
        }
      }
    },
    [projectId],
  );

  const loadTimelineMessages = useCallback(async () => {
    messagesAbortRef.current?.abort();
    const controller = new AbortController();
    messagesAbortRef.current = controller;
    const seq = ++messagesSeqRef.current;

    setLoadingMessages(true);
    setListError(null);
    try {
      if (debouncedQuery) {
        const res = await api.conversations.search(
          projectId,
          {
            query: debouncedQuery,
            category: categoryFilter || undefined,
            status: statusFilter || undefined,
            source: sourceFilter || undefined,
            limit: 100,
          },
          { signal: controller.signal },
        );
        if (
          !isConversationResponseForActiveProject({
            expectedProjectId: projectId,
            activeProjectId: activeProjectIdRef.current,
            responseProjectId: res.project_id,
            expectedSeq: seq,
            currentSeq: messagesSeqRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        let hits = res.message_hits;
        if (unlinkedOnly) {
          hits = hits.filter((m) => m.topic_ids.length === 0);
        }
        if (categoryFilter) {
          hits = hits.filter(
            (m) =>
              m.auto_labels.primary_category === categoryFilter ||
              m.auto_labels.categories.includes(categoryFilter),
          );
        }
        setSearchMessageHits(hits);
        setMessagesTotal(hits.length);
      } else {
        const res = await api.conversations.listMessages(
          projectId,
          {
            source: sourceFilter || undefined,
            unlinked_only: unlinkedOnly || undefined,
            limit: 100,
          },
          { signal: controller.signal },
        );
        if (
          !isConversationResponseForActiveProject({
            expectedProjectId: projectId,
            activeProjectId: activeProjectIdRef.current,
            responseProjectId: res.project_id,
            expectedSeq: seq,
            currentSeq: messagesSeqRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        const filtered = categoryFilter
          ? res.messages.filter(
              (m) =>
                m.auto_labels.primary_category === categoryFilter ||
                m.auto_labels.categories.includes(categoryFilter),
            )
          : res.messages;
        setSearchMessageHits([]);
        setMessages(filtered);
        setMessagesTotal(categoryFilter ? filtered.length : res.total);
      }
    } catch (err) {
      if (isAbortError(err) || messagesSeqRef.current !== seq) return;
      setListError(formatConversationApiError(err, '加载原始时间线失败').message);
    } finally {
      if (messagesSeqRef.current === seq && !controller.signal.aborted) {
        setLoadingMessages(false);
      }
    }
  }, [
    projectId,
    debouncedQuery,
    categoryFilter,
    statusFilter,
    sourceFilter,
    unlinkedOnly,
  ]);

  // Initial status fetch per project (NO polling)
  useEffect(() => {
    void loadArchiveStatus();
  }, [loadArchiveStatus]);

  // Fetch topics list when filters change (NO polling)
  useEffect(() => {
    void loadTopics();
  }, [loadTopics]);

  // Fetch raw timeline messages when entering timeline view or filters change (NO polling)
  useEffect(() => {
    if (viewMode === 'timeline') {
      void loadTimelineMessages();
    }
  }, [viewMode, loadTimelineMessages]);

  // Two-hop on-demand detail fetch ONLY when selectedTopicId changes
  useEffect(() => {
    if (!selectedTopicId) {
      setTopicDetail(null);
      setLoadingDetail(false);
      return;
    }
    void loadTopicDetail(selectedTopicId);
  }, [selectedTopicId, loadTopicDetail]);

  // Auto-select first topic on desktop if nothing is selected yet
  useEffect(() => {
    if (viewMode === 'topics' && !selectedTopicId && topics.length > 0) {
      const firstId = topics[0].id;
      setSelectedTopicId(firstId);
      onSelectTopicRoute(firstId, { replace: true });
    }
  }, [viewMode, selectedTopicId, topics, onSelectTopicRoute]);

  function handleSelectTopic(topicId: string) {
    setViewMode('topics');
    setSelectedTopicId(topicId);
    setMobilePane('detail');
    onSelectTopicRoute(topicId);
  }

  function handleManualRefresh() {
    void loadArchiveStatus();
    void loadTopics();
    if (selectedTopicId) {
      void loadTopicDetail(selectedTopicId);
    }
    if (viewMode === 'timeline') {
      void loadTimelineMessages();
    }
  }

  function clearAllFilters() {
    setSearchInput('');
    setDebouncedQuery('');
    setCategoryFilter('');
    setStatusFilter('');
    setChatStatusFilter('');
    setSourceFilter('');
    setUnlinkedOnly(false);
  }

  async function handleCopyListChatId(topicId: string, chatId: string) {
    const ok = await copyTextToClipboard(chatId);
    if (ok) {
      setCopiedListTopicId(topicId);
      window.setTimeout(() => {
        setCopiedListTopicId((cur) => (cur === topicId ? null : cur));
      }, 1800);
    }
  }

  function handleBindingUpdated(
    binding: ConversationTopicChatBindingDTO,
    successText: string,
  ) {
    setTopics((prev) => prev.map((t) => applyBindingUpdateToTopicSummary(t, binding)));
    setTopicDetail((prev) =>
      prev ? applyBindingUpdateToTopicDetail(prev, binding) : prev,
    );
    setNotice({ type: 'success', text: successText });
    // Refresh topic detail & list so revisions and binding filter stay synchronized
    void loadTopics();
    if (selectedTopicId === binding.topic_id) {
      void loadTopicDetail(binding.topic_id);
    }
  }

  async function handleToggleTimelineContext(messageId: string) {
    if (timelineOpenContextIds[messageId]) {
      setTimelineOpenContextIds((prev) => ({ ...prev, [messageId]: false }));
      return;
    }
    if (timelineContexts[messageId]) {
      setTimelineOpenContextIds((prev) => ({ ...prev, [messageId]: true }));
      return;
    }
    setTimelineLoadingCtxId(messageId);
    try {
      const ctx = await api.conversations.getMessageContext(projectId, messageId, 3);
      if (activeProjectIdRef.current !== projectId) return;
      setTimelineContexts((prev) => ({ ...prev, [messageId]: ctx }));
      setTimelineOpenContextIds((prev) => ({ ...prev, [messageId]: true }));
    } catch (err) {
      setNotice({
        type: 'error',
        text: formatConversationApiError(err, '加载消息前后文失败').message,
      });
    } finally {
      setTimelineLoadingCtxId((cur) => (cur === messageId ? null : cur));
    }
  }

  async function handleOpenCrossLinkForSnippet(snippet: ConversationMessageSnippetDTO) {
    try {
      const ctx = await api.conversations.getMessageContext(projectId, snippet.id, 0);
      if (activeProjectIdRef.current !== projectId) return;
      setCrossLinkMessage(ctx.target);
    } catch (err) {
      setNotice({
        type: 'error',
        text: formatConversationApiError(err, '读取原消息全文失败').message,
      });
    }
  }

  async function handleOpenUpsertTopic(existing: ConversationTopicDetailDTO | null) {
    setUpsertExistingTopic(existing);
    setShowUpsertTopic(true);
    if (messages.length === 0) {
      try {
        const res = await api.conversations.listMessages(projectId, { limit: 40 });
        if (activeProjectIdRef.current === projectId) {
          setMessages(res.messages);
          setMessagesTotal(res.total);
        }
      } catch {
        // optional message picker
      }
    }
  }

  const hasActiveFilters = Boolean(
    debouncedQuery ||
      categoryFilter ||
      statusFilter ||
      chatStatusFilter ||
      sourceFilter ||
      unlinkedOnly,
  );

  // Guard against rendering stale project state during transition
  const safeTopics = topics.filter((t) => t.project_id === projectId);
  const safeMessages = messages.filter((m) => m.project_id === projectId);
  const safeMessageHits = searchMessageHits.filter((m) => m.project_id === projectId);
  const safeTopicDetail =
    topicDetail && topicDetail.project_id === projectId ? topicDetail : null;

  return (
    <div
      data-testid="conversations-view"
      data-project-id={projectId}
      className="space-y-4 min-w-0 max-w-full"
    >
      {/* Header matching ProjectContextView style */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <MessageSquareText className="w-4 h-4 text-sky-400 shrink-0" />
          <h2 className="text-sm font-semibold text-slate-100 truncate">对话留存</h2>
          {archiveStatus && archiveStatus.project_id === projectId && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
              <span
                data-testid="conv-stat-topics"
                className="px-2 py-0.5 rounded-full bg-[#11161f] border border-[#232c3d] text-slate-300 tabular-nums"
              >
                议题 {archiveStatus.total_topics}
              </span>
              <span
                data-testid="conv-stat-messages"
                className="px-2 py-0.5 rounded-full bg-[#11161f] border border-[#232c3d] text-slate-300 tabular-nums"
              >
                消息 {archiveStatus.total_messages}
              </span>
              {archiveStatus.unlinked_messages > 0 && (
                <span
                  data-testid="conv-stat-unlinked"
                  className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-200 tabular-nums"
                >
                  未归档 {archiveStatus.unlinked_messages}
                </span>
              )}
            </div>
          )}
        </div>

        <span className="font-mono text-xs text-slate-500 truncate">
          {project.id} · {project.key_prefix}
        </span>
      </div>

      {/* Read-only notice for member / worker */}
      {!canWrite && (
        <div
          data-testid="conv-readonly-banner"
          className="px-4 py-2 rounded-xl bg-sky-500/8 border border-sky-500/25 text-xs text-sky-200/85"
        >
          只读模式：当前角色仅可浏览与检索项目对话留存、独立对话绑定状态及群聊路由流水；管理员与编排者负责手工补录、独立对话换绑/解绑/关闭、转 Ticket 与知识库沉淀。
        </div>
      )}

      {/* Action feedback notice */}
      {notice && (
        <div
          data-testid="conv-notice-banner"
          className={`px-3.5 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs ${
            notice.type === 'success'
              ? 'bg-emerald-500/12 border-emerald-400/40 text-emerald-100'
              : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
          }`}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />
            )}
            <span className="break-words">{notice.text}</span>
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {notice.taskKey && (
              <button
                type="button"
                onClick={() => onSelectTask(notice.taskKey!)}
                className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                打开 {notice.taskKey}
              </button>
            )}
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
              aria-label="关闭提示"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Top Toolbar: Perspective Switch + Write Actions + Manual Refresh */}
      <div className="p-3 rounded-xl bg-[#11161f] border border-[#232c3d] space-y-3 min-w-0 max-w-full">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="对话留存视角切换"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#0b0e14] border border-[#232c3d]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'topics'}
              data-testid="conv-tab-topics"
              onClick={() => {
                setViewMode('topics');
                setMobilePane('list');
              }}
              className={`min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition cursor-pointer ${
                viewMode === 'topics'
                  ? 'bg-sky-500/20 text-sky-100 border border-sky-400/45'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <MessagesSquare className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              议题档案
              <span className="font-mono text-[10px] opacity-80 tabular-nums">
                ({topicsTotal})
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'timeline'}
              data-testid="conv-tab-timeline"
              onClick={() => setViewMode('timeline')}
              className={`min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition cursor-pointer ${
                viewMode === 'timeline'
                  ? 'bg-indigo-500/20 text-indigo-100 border border-indigo-400/45'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Clock className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              原始时间线
              {archiveStatus && archiveStatus.project_id === projectId && (
                <span className="font-mono text-[10px] opacity-80 tabular-nums">
                  ({archiveStatus.total_messages})
                </span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canWrite && (
              <>
                <button
                  type="button"
                  data-testid="conv-open-manual-ingest-btn"
                  onClick={() => setShowManualIngest(true)}
                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161c28] hover:bg-[#1e2636] border border-[#2d394f] text-xs font-medium text-slate-100 cursor-pointer whitespace-nowrap"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  手工补录讨论
                </button>
                <button
                  type="button"
                  data-testid="conv-new-topic-btn"
                  onClick={() => void handleOpenUpsertTopic(null)}
                  className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  新建议题
                </button>
              </>
            )}

            <button
              type="button"
              data-testid="conv-manual-refresh-btn"
              onClick={handleManualRefresh}
              className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 cursor-pointer"
              title="手动刷新（页内不启用高频轮询）"
              aria-label="手动刷新"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Search & Multi-Facet Filter Bar (Keyword + 6 Categories + 4 Statuses + 3 Sources) */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
          <div className="md:col-span-5 relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              data-testid="conv-search-input"
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setDebouncedQuery(searchInput.trim());
                }
              }}
              placeholder="全文检索（支持中文短词、议题标题、摘录、标签、单号）..."
              className="w-full min-h-[44px] md:min-h-0 pl-8 pr-8 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
            />
            {searchInput && (
              <button
                type="button"
                data-testid="conv-search-clear-btn"
                onClick={() => {
                  setSearchInput('');
                  setDebouncedQuery('');
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
                aria-label="清空搜索"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="md:col-span-7 flex flex-wrap items-center gap-2">
            <select
              data-testid="conv-category-filter"
              aria-label="按分类筛选"
              value={categoryFilter}
              onChange={(e) =>
                setCategoryFilter(e.target.value as ConversationTopicCategory | '')
              }
              className="flex-1 min-w-[110px] min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-200 focus:outline-none focus:border-sky-500/70"
            >
              <option value="">全部分类 (6)</option>
              {CONVERSATION_CATEGORY_LIST.map((cat) => (
                <option key={cat} value={cat}>
                  {CONVERSATION_CATEGORY_META[cat].label} ({cat})
                </option>
              ))}
            </select>

            {viewMode === 'topics' && (
              <>
                <select
                  data-testid="conv-status-filter"
                  aria-label="按状态筛选"
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(e.target.value as ConversationTopicStatus | '')
                  }
                  className="flex-1 min-w-[110px] min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-200 focus:outline-none focus:border-sky-500/70"
                >
                  <option value="">全部状态 (4)</option>
                  {CONVERSATION_STATUS_LIST.map((st) => (
                    <option key={st} value={st}>
                      {CONVERSATION_STATUS_META[st].label} ({st})
                    </option>
                  ))}
                </select>

                <select
                  data-testid="conv-chat-status-filter"
                  aria-label="按绑定状态筛选"
                  value={chatStatusFilter}
                  onChange={(e) =>
                    setChatStatusFilter(e.target.value as ConversationChatStatus | '')
                  }
                  className="flex-1 min-w-[125px] min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-200 focus:outline-none focus:border-sky-500/70"
                >
                  <option value="">全部绑定状态 (4)</option>
                  {CONVERSATION_CHAT_STATUS_LIST.map((cs) => (
                    <option key={cs} value={cs}>
                      {CONVERSATION_CHAT_STATUS_META[cs].label} ({cs})
                    </option>
                  ))}
                </select>
              </>
            )}

            <select
              data-testid="conv-source-filter"
              aria-label="按来源筛选"
              value={sourceFilter}
              onChange={(e) =>
                setSourceFilter(e.target.value as ConversationMessageSource | '')
              }
              className="flex-1 min-w-[110px] min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-sm md:text-xs text-slate-200 focus:outline-none focus:border-sky-500/70"
            >
              <option value="">全部来源 (3)</option>
              {CONVERSATION_SOURCE_LIST.map((src) => (
                <option key={src} value={src}>
                  {CONVERSATION_SOURCE_META[src].label} ({src})
                </option>
              ))}
            </select>

            {viewMode === 'timeline' && (
              <label className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-300 cursor-pointer select-none shrink-0">
                <input
                  data-testid="conv-unlinked-only-toggle"
                  type="checkbox"
                  checked={unlinkedOnly}
                  onChange={(e) => setUnlinkedOnly(e.target.checked)}
                  className="h-3.5 w-3.5 accent-sky-400 cursor-pointer"
                />
                <span>仅未归档</span>
              </label>
            )}

            {hasActiveFilters && (
              <button
                type="button"
                data-testid="conv-clear-filters-btn"
                onClick={clearAllFilters}
                className="min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-amber-500/35 text-xs text-amber-300 hover:bg-amber-500/10 cursor-pointer shrink-0"
              >
                清除筛选
              </button>
            )}
          </div>
        </div>
      </div>

      {listError && (
        <div
          data-testid="conv-list-error"
          className="px-3.5 py-2.5 rounded-xl bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="break-words">{listError}</span>
        </div>
      )}

      {/* Perspective 1: Topic Archive (Dual-Column Split reusing ProjectContextView pattern) */}
      {viewMode === 'topics' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[560px] min-w-0 max-w-full">
          {/* Left Pane: Lightweight Topic Summary List (Hop 1) */}
          <aside
            data-testid="conv-topics-left-pane"
            className={`${
              mobilePane === 'detail' ? 'hidden lg:flex' : 'flex'
            } lg:col-span-4 min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl flex-col overflow-hidden`}
          >
            <div className="px-3.5 py-2.5 border-b border-[#232c3d] bg-[#0e131b] flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                议题列表（轻量摘要）
              </span>
              <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-[#161c28] border border-[#232c3d] text-slate-400 tabular-nums">
                {safeTopics.length} / {topicsTotal}
              </span>
            </div>

            <div
              data-testid="conv-topics-list"
              className="flex-1 overflow-y-auto divide-y divide-[#232c3d]/70"
            >
              {loadingTopics ? (
                <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                  检索议题档案...
                </div>
              ) : safeTopics.length === 0 ? (
                <div
                  data-testid="conv-topics-empty"
                  className="py-12 px-4 text-center space-y-2.5"
                >
                  <p className="text-xs text-slate-400">
                    {hasActiveFilters
                      ? '没有匹配当前筛选条件的议题'
                      : '当前项目暂无归档议题'}
                  </p>
                  {hasActiveFilters ? (
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-sky-300 cursor-pointer"
                    >
                      重置筛选条件
                    </button>
                  ) : canWrite ? (
                    <button
                      type="button"
                      onClick={() => void handleOpenUpsertTopic(null)}
                      className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-sky-500/18 border border-sky-400/45 text-xs text-sky-200 cursor-pointer"
                    >
                      + 新建首个议题
                    </button>
                  ) : null}
                </div>
              ) : (
                safeTopics.map((topic) => {
                  const active = selectedTopicId === topic.id;
                  const catMeta = CONVERSATION_CATEGORY_META[topic.category];
                  const statusMeta = CONVERSATION_STATUS_META[topic.status];
                  const effectiveChatStatus = resolveEffectiveChatStatus(topic.chat_status);
                  const chatStatusMeta = CONVERSATION_CHAT_STATUS_META[effectiveChatStatus];
                  const displayBot = resolveDisplayTargetBot(projectId, topic.target_bot);
                  const isCopied = copiedListTopicId === topic.id;

                  return (
                    <div
                      key={topic.id}
                      role="button"
                      tabIndex={0}
                      data-testid={`conv-topic-card-${topic.id}`}
                      data-topic-title={topic.title}
                      data-chat-status={effectiveChatStatus}
                      onClick={() => handleSelectTopic(topic.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectTopic(topic.id);
                        }
                      }}
                      className={`w-full min-h-[44px] text-left p-3.5 transition cursor-pointer ${
                        active
                          ? 'bg-sky-500/12 border-l-2 border-l-sky-400'
                          : 'hover:bg-[#161c28]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5 mb-1">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span
                            className={`text-[10px] font-medium px-1.5 py-0.2 rounded border shrink-0 ${catMeta.bg} ${catMeta.border} ${catMeta.text}`}
                          >
                            {catMeta.label}
                          </span>
                          <span
                            className={`text-[10px] font-medium px-1.5 py-0.2 rounded border shrink-0 ${statusMeta.bg} ${statusMeta.border} ${statusMeta.text}`}
                          >
                            {statusMeta.label}
                          </span>
                          <span
                            data-testid={`conv-topic-chat-status-${topic.id}`}
                            data-chat-status={effectiveChatStatus}
                            className={`inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.2 rounded border shrink-0 ${chatStatusMeta.bg} ${chatStatusMeta.border} ${chatStatusMeta.text}`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${chatStatusMeta.dot}`}
                            />
                            {chatStatusMeta.label}
                          </span>
                        </div>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0 tabular-nums">
                          v{topic.version} · {topic.message_count}条
                        </span>
                      </div>

                      <div className="text-xs font-semibold text-slate-100 line-clamp-2 break-words">
                        {topic.title}
                      </div>

                      <div className="text-[11px] text-slate-400 line-clamp-2 mt-1 break-words">
                        {debouncedQuery && topic.snippet
                          ? topic.snippet
                          : topic.summary_preview}
                      </div>

                      {/* Independent conversation binding strip */}
                      <div className="mt-2 px-2 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d]/80 space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] min-w-0">
                          <span className="inline-flex items-center gap-1 font-mono text-sky-300/90 truncate max-w-full">
                            <Bot className="w-3 h-3 shrink-0 text-sky-400" />
                            <span className="truncate">{displayBot}</span>
                          </span>
                          {topic.last_routed_at && (
                            <span className="font-mono text-slate-500 shrink-0">
                              路由 {formatRelativeTime(topic.last_routed_at)}
                            </span>
                          )}
                        </div>
                        {(topic.chat_title || topic.orca_chat_id) && (
                          <div className="flex items-center justify-between gap-1.5 min-w-0">
                            <span className="text-[10px] text-slate-300 truncate min-w-0 flex-1">
                              {topic.chat_title || topic.orca_chat_id}
                            </span>
                            {topic.orca_chat_id && (
                              <button
                                type="button"
                                data-testid={`conv-list-copy-chat-id-${topic.id}`}
                                data-copied={isCopied ? 'true' : 'false'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleCopyListChatId(
                                    topic.id,
                                    topic.orca_chat_id!,
                                  );
                                }}
                                className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 px-2 md:px-1.5 py-1 md:py-0.5 rounded bg-[#161c28] hover:bg-[#1e2636] border border-[#232c3d] font-mono text-[10px] text-slate-300 hover:text-sky-200 cursor-pointer shrink-0"
                                title={`复制 ${topic.orca_chat_id}`}
                              >
                                {isCopied ? (
                                  <>
                                    <Check className="w-2.5 h-2.5 text-emerald-400" />
                                    <span className="text-emerald-300">已复制</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-2.5 h-2.5" />
                                    <span className="max-w-[84px] truncate">
                                      {topic.orca_chat_id}
                                    </span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1 min-w-0">
                          {topic.linked_task_keys.slice(0, 2).map((k) => (
                            <span
                              key={k}
                              className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/15 border border-emerald-400/35 text-emerald-300"
                            >
                              {k}
                            </span>
                          ))}
                          {topic.sources.slice(0, 2).map((src) => (
                            <span
                              key={src}
                              className="text-[10px] px-1.5 py-0.2 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-400"
                            >
                              {CONVERSATION_SOURCE_META[src].label}
                            </span>
                          ))}
                        </div>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0">
                          {formatRelativeTime(topic.updated_at)}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right Pane: On-Demand Topic Detail, Revisions & N:M Excerpts (Hop 2) */}
          <section
            data-testid="conv-topics-right-pane"
            className={`${
              mobilePane === 'list' ? 'hidden lg:flex' : 'flex'
            } lg:col-span-8 min-w-0 bg-[#11161f] border border-[#232c3d] rounded-xl p-4 sm:p-5 flex-col overflow-hidden`}
          >
            <ConversationTopicDetail
              project={project}
              topic={safeTopicDetail}
              loading={loadingDetail}
              routesLoading={loadingRoutes}
              canWrite={canWrite}
              onSelectTask={onSelectTask}
              onOpenMerge={() => {
                if (safeTopicDetail) {
                  void handleOpenUpsertTopic(safeTopicDetail);
                }
              }}
              onOpenManageBinding={() => {
                if (safeTopicDetail) {
                  setShowManageBinding(true);
                }
              }}
              onOpenConvertTicket={() => setShowConvertTicket(true)}
              onOpenPromoteKnowledge={() => setShowPromoteKnowledge(true)}
              onStatusChanged={(updated) => {
                setTopicDetail((prev) => mergeTopicDetailPreservingRoutes(prev, updated));
                setTopics((prev) =>
                  prev.map((t) =>
                    t.id === updated.id
                      ? {
                          ...t,
                          status: updated.status,
                          version: updated.version,
                          target_bot: updated.target_bot,
                          orca_chat_id: updated.orca_chat_id,
                          chat_title: updated.chat_title,
                          chat_status: updated.chat_status,
                          chat_closed_at: updated.chat_closed_at,
                          updated_at: updated.updated_at,
                        }
                      : t,
                  ),
                );
                void loadArchiveStatus();
                setNotice({
                  type: 'success',
                  text: `议题状态已切换为「${CONVERSATION_STATUS_META[updated.status].label}」`,
                });
              }}
              onBindingChanged={handleBindingUpdated}
              onRefreshRoutes={() => {
                if (safeTopicDetail) {
                  void loadTopicRoutes(safeTopicDetail.id);
                }
              }}
              onDeleted={(deletedId) => {
                setTopicDetail(null);
                setSelectedTopicId(null);
                onSelectTopicRoute(null, { replace: true });
                setTopics((prev) => prev.filter((t) => t.id !== deletedId));
                setTopicsTotal((n) => Math.max(0, n - 1));
                setMobilePane('list');
                void loadArchiveStatus();
                setNotice({ type: 'success', text: '议题已删除' });
              }}
              onMobileBack={() => setMobilePane('list')}
            />
          </section>
        </div>
      ) : (
        /* Perspective 2: Raw Message Timeline */
        <section
          data-testid="conv-timeline-view"
          className="bg-[#11161f] border border-[#232c3d] rounded-xl overflow-hidden min-w-0 max-w-full"
        >
          <div className="px-4 py-2.5 border-b border-[#232c3d] bg-[#0e131b] flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200">
              {debouncedQuery
                ? `原始消息检索命中（关键词：“${debouncedQuery}”）`
                : '原始对话时间线（按发送时间倒序）'}
            </span>
            <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[#161c28] border border-[#232c3d] text-slate-400 tabular-nums">
              共 {messagesTotal} 条
            </span>
          </div>

          {loadingMessages ? (
            <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              加载原始对话时间线...
            </div>
          ) : debouncedQuery ? (
            safeMessageHits.length === 0 ? (
              <div
                data-testid="conv-timeline-empty"
                className="py-14 px-4 text-center text-xs text-slate-400"
              >
                未在原始消息中检索到匹配「{debouncedQuery}」的记录
              </div>
            ) : (
              <div className="divide-y divide-[#232c3d]/70">
                {safeMessageHits.map((hit) => {
                  const sMeta = CONVERSATION_SOURCE_META[hit.source];
                  const autoCat =
                    CONVERSATION_CATEGORY_META[hit.auto_labels.primary_category];
                  const isCtxOpen = Boolean(timelineOpenContextIds[hit.id]);
                  const ctx = timelineContexts[hit.id];
                  const isLoadingCtx = timelineLoadingCtxId === hit.id;
                  return (
                    <div
                      key={hit.id}
                      data-testid={`conv-timeline-msg-${hit.external_msg_id}`}
                      className="p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span
                            className={`px-1.5 py-0.2 rounded border ${sMeta.bg} ${sMeta.border} ${sMeta.text}`}
                          >
                            {sMeta.label}
                          </span>
                          <span className="font-semibold text-slate-100">
                            {hit.sender}
                          </span>
                          <span className="font-mono text-slate-500">
                            {formatDateTime(hit.sent_at)}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            #{hit.external_msg_id}
                          </span>
                          <span
                            className={`text-[10px] px-1.5 py-0.2 rounded border ${autoCat.bg} ${autoCat.border} ${autoCat.text}`}
                          >
                            初标: {autoCat.label}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isLoadingCtx}
                            onClick={() => void handleToggleTimelineContext(hit.id)}
                            className="min-h-[36px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px] text-sky-300 hover:border-sky-500/40 cursor-pointer"
                          >
                            {isLoadingCtx ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : isCtxOpen ? (
                              <ChevronDown className="w-3 h-3" />
                            ) : (
                              <ChevronRight className="w-3 h-3" />
                            )}
                            {isCtxOpen ? '收起前后文' : '查看前后文'}
                          </button>

                          {canWrite && (
                            <button
                              type="button"
                              data-testid={`conv-crosslink-btn-${hit.external_msg_id}`}
                              onClick={() => void handleOpenCrossLinkForSnippet(hit)}
                              className="min-h-[36px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/18 hover:bg-indigo-500/28 border border-indigo-400/45 text-[11px] font-medium text-indigo-100 cursor-pointer"
                            >
                              <Link2 className="w-3 h-3" />
                              拆分挂载 (N:M)
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="text-xs text-slate-200 whitespace-pre-wrap break-words leading-relaxed bg-[#0b0e14] border border-[#232c3d] rounded-lg px-3 py-2">
                        {hit.snippet}
                      </div>

                      {hit.topic_ids.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="text-slate-500">已挂入议题：</span>
                          {hit.topic_ids.map((tid) => {
                            const found = safeTopics.find((t) => t.id === tid);
                            return (
                              <button
                                key={tid}
                                type="button"
                                onClick={() => handleSelectTopic(tid)}
                                className="px-2 py-0.5 rounded bg-sky-500/12 border border-sky-500/35 text-sky-200 hover:bg-sky-500/20 cursor-pointer truncate max-w-[240px]"
                              >
                                {found ? found.title : tid.slice(0, 8)}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {isCtxOpen && ctx && (
                        <div className="p-3 rounded-lg bg-[#0b0e14] border border-[#2d394f] space-y-1.5">
                          {ctx.before.map((bm) => (
                            <div key={bm.id} className="text-[11px] text-slate-400">
                              <strong className="text-slate-300 mr-1.5">
                                {bm.sender}:
                              </strong>
                              {bm.content}
                            </div>
                          ))}
                          <div className="p-2 rounded bg-sky-500/12 border border-sky-400/40 text-xs text-slate-100">
                            <strong className="text-sky-200 mr-1.5">
                              {ctx.target.sender}:
                            </strong>
                            {ctx.target.content}
                          </div>
                          {ctx.after.map((am) => (
                            <div key={am.id} className="text-[11px] text-slate-400">
                              <strong className="text-slate-300 mr-1.5">
                                {am.sender}:
                              </strong>
                              {am.content}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : safeMessages.length === 0 ? (
            <div
              data-testid="conv-timeline-empty"
              className="py-14 px-4 text-center space-y-2.5"
            >
              <p className="text-xs text-slate-400">
                {hasActiveFilters
                  ? '没有匹配当前筛选条件的原始消息'
                  : '当前项目暂无留存消息'}
              </p>
              {canWrite && !hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => setShowManualIngest(true)}
                  className="min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-sky-500/18 border border-sky-400/45 text-xs text-sky-200 cursor-pointer"
                >
                  + 手工粘贴补录讨论
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#232c3d]/70">
              {safeMessages.map((msg) => {
                const sMeta = CONVERSATION_SOURCE_META[msg.source];
                const autoCat =
                  CONVERSATION_CATEGORY_META[msg.auto_labels.primary_category];
                const isCtxOpen = Boolean(timelineOpenContextIds[msg.id]);
                const ctx = timelineContexts[msg.id];
                const isLoadingCtx = timelineLoadingCtxId === msg.id;

                return (
                  <div
                    key={msg.id}
                    data-testid={`conv-timeline-msg-${msg.external_msg_id}`}
                    className="p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] min-w-0">
                        <span
                          className={`px-1.5 py-0.2 rounded border ${sMeta.bg} ${sMeta.border} ${sMeta.text}`}
                        >
                          {sMeta.label}
                        </span>
                        <span className="font-semibold text-slate-100">{msg.sender}</span>
                        <span className="font-mono text-slate-500">
                          {formatDateTime(msg.sent_at)}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500">
                          #{msg.external_msg_id}
                        </span>
                        {msg.thread_key && (
                          <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-[#0b0e14] border border-[#232c3d] text-slate-400">
                            {msg.thread_key}
                          </span>
                        )}
                        <span
                          className={`text-[10px] px-1.5 py-0.2 rounded border ${autoCat.bg} ${autoCat.border} ${autoCat.text}`}
                        >
                          初标: {autoCat.label}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`conv-timeline-ctx-btn-${msg.external_msg_id}`}
                          disabled={isLoadingCtx}
                          onClick={() => void handleToggleTimelineContext(msg.id)}
                          className="min-h-[36px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-[11px] text-sky-300 hover:border-sky-500/40 cursor-pointer"
                        >
                          {isLoadingCtx ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : isCtxOpen ? (
                            <ChevronDown className="w-3 h-3" />
                          ) : (
                            <ChevronRight className="w-3 h-3" />
                          )}
                          {isCtxOpen ? '收起前后文' : '查看前后文'}
                        </button>

                        {canWrite && (
                          <button
                            type="button"
                            data-testid={`conv-crosslink-btn-${msg.external_msg_id}`}
                            onClick={() => setCrossLinkMessage(msg)}
                            className="min-h-[36px] md:min-h-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/18 hover:bg-indigo-500/28 border border-indigo-400/45 text-[11px] font-medium text-indigo-100 cursor-pointer"
                          >
                            <Link2 className="w-3 h-3" />
                            拆分挂载 (N:M)
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="text-xs text-slate-200 whitespace-pre-wrap break-words leading-relaxed bg-[#0b0e14] border border-[#232c3d] rounded-lg px-3 py-2">
                      {msg.content}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      {msg.auto_labels.task_keys.map((key) => (
                        <a
                          key={key}
                          href={buildTaskHref(key)}
                          onClick={(e) => {
                            if (isPlainLeftClick(e)) {
                              e.preventDefault();
                              onSelectTask(key);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/12 border border-emerald-400/35 font-mono text-emerald-300 hover:bg-emerald-500/20"
                        >
                          <Ticket className="w-3 h-3" />
                          {key}
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      ))}

                      {msg.topic_ids.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-slate-500">
                            已挂入 {msg.topic_ids.length} 个议题：
                          </span>
                          {msg.topic_ids.map((tid) => {
                            const found = safeTopics.find((t) => t.id === tid);
                            return (
                              <button
                                key={tid}
                                type="button"
                                onClick={() => handleSelectTopic(tid)}
                                className="px-2 py-0.5 rounded bg-sky-500/12 border border-sky-500/35 text-sky-200 hover:bg-sky-500/20 cursor-pointer truncate max-w-[240px]"
                              >
                                {found ? found.title : tid.slice(0, 8)}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/12 border border-amber-500/30 text-amber-300">
                          未归档到议题
                        </span>
                      )}
                    </div>

                    {isCtxOpen && ctx && (
                      <div
                        data-testid={`conv-timeline-ctx-window-${msg.external_msg_id}`}
                        className="p-3 rounded-lg bg-[#0b0e14] border border-[#2d394f] space-y-1.5"
                      >
                        <div className="text-[10px] font-mono text-slate-500">
                          前后文窗口（前 {ctx.before.length} 条 / 后 {ctx.after.length} 条）
                        </div>
                        {ctx.before.map((bm) => (
                          <div
                            key={bm.id}
                            className="px-2 py-1 rounded bg-[#11161f] text-[11px] text-slate-400"
                          >
                            <strong className="text-slate-300 mr-1.5">
                              {bm.sender}:
                            </strong>
                            {bm.content}
                          </div>
                        ))}
                        <div className="px-2.5 py-1.5 rounded bg-sky-500/12 border border-sky-400/40 text-xs text-slate-100">
                          <strong className="text-sky-200 mr-1.5">
                            {ctx.target.sender}:
                          </strong>
                          {ctx.target.content}
                        </div>
                        {ctx.after.map((am) => (
                          <div
                            key={am.id}
                            className="px-2 py-1 rounded bg-[#11161f] text-[11px] text-slate-400"
                          >
                            <strong className="text-slate-300 mr-1.5">
                              {am.sender}:
                            </strong>
                            {am.content}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Write-Only Modals */}
      {canWrite && (
        <>
          <ManualIngestModal
            open={showManualIngest}
            project={project}
            defaultSender={currentUserName}
            onClose={() => setShowManualIngest(false)}
            onIngested={(res) => {
              setShowManualIngest(false);
              setNotice({
                type: 'success',
                text: `手工补录完成：新增 ${res.inserted_count} 条，幂等跳过 ${res.skipped_count} 条`,
              });
              void loadArchiveStatus();
              if (viewMode === 'timeline') {
                void loadTimelineMessages();
              } else {
                setViewMode('timeline');
              }
            }}
          />

          <CrossLinkMessageModal
            open={Boolean(crossLinkMessage)}
            project={project}
            message={crossLinkMessage}
            topics={safeTopics}
            onClose={() => setCrossLinkMessage(null)}
            onCompleted={(affectedTopicIds) => {
              setCrossLinkMessage(null);
              setNotice({
                type: 'success',
                text: `已将消息交叉挂载到 ${affectedTopicIds.length} 个议题`,
              });
              void loadArchiveStatus();
              void loadTopics();
              if (viewMode === 'timeline') {
                void loadTimelineMessages();
              }
              if (
                selectedTopicId &&
                affectedTopicIds.includes(selectedTopicId)
              ) {
                void loadTopicDetail(selectedTopicId);
              }
            }}
          />

          <UpsertTopicModal
            open={showUpsertTopic}
            project={project}
            existingTopic={upsertExistingTopic}
            availableMessages={safeMessages}
            onClose={() => {
              setShowUpsertTopic(false);
              setUpsertExistingTopic(null);
            }}
            onSaved={(saved) => {
              setShowUpsertTopic(false);
              setUpsertExistingTopic(null);
              setTopicDetail((prev) => mergeTopicDetailPreservingRoutes(prev, saved));
              setSelectedTopicId(saved.id);
              onSelectTopicRoute(saved.id);
              setViewMode('topics');
              setMobilePane('detail');
              setNotice({
                type: 'success',
                text: `议题「${saved.title}」(v${saved.version}) 已保存`,
              });
              void loadArchiveStatus();
              void loadTopics();
            }}
          />

          {showManageBinding && safeTopicDetail && (
            <ManageChatBindingModal
              open={showManageBinding}
              project={project}
              topic={safeTopicDetail}
              onClose={() => setShowManageBinding(false)}
              onBound={(binding, action) => {
                setShowManageBinding(false);
                handleBindingUpdated(
                  binding,
                  action === 'rebind'
                    ? `已换绑独立对话至 ${binding.orca_chat_id} (${binding.target_bot ?? resolveDisplayTargetBot(projectId, null)})`
                    : `已绑定独立对话 ${binding.orca_chat_id} (${binding.target_bot ?? resolveDisplayTargetBot(projectId, null)})`,
                );
              }}
            />
          )}

          {showConvertTicket && safeTopicDetail && (
            <ConvertToTicketModal
              key={`convert-${safeTopicDetail.id}-${safeTopicDetail.version}`}
              open={showConvertTicket}
              project={project}
              topic={safeTopicDetail}
              onClose={() => setShowConvertTicket(false)}
              onConverted={(res) => {
                setShowConvertTicket(false);
                setTopicDetail((prev) => mergeTopicDetailPreservingRoutes(prev, res.topic));
                void loadArchiveStatus();
                void loadTopics();
                onDataMutated?.();
                // Direct redirect to /tasks/:key per AC-3
                onSelectTask(res.task.key);
              }}
            />
          )}

          {showPromoteKnowledge && safeTopicDetail && (
            <PromoteToKnowledgeModal
              key={`promote-${safeTopicDetail.id}-${safeTopicDetail.version}`}
              open={showPromoteKnowledge}
              project={project}
              topic={safeTopicDetail}
              onClose={() => setShowPromoteKnowledge(false)}
              onPromoted={(res) => {
                setShowPromoteKnowledge(false);
                setTopicDetail((prev) => mergeTopicDetailPreservingRoutes(prev, res.topic));
                void loadArchiveStatus();
                void loadTopics();
                onDataMutated?.();
                setNotice({
                  type: 'success',
                  text: `已沉淀知识库候选提案「${res.proposal.target_slug}」，请前往「项目知识库 → 待审提案」审阅入库`,
                });
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
